import { ORPCError } from "@orpc/server";
import { z } from "zod";

import { and, asc, eq, inArray, ne, schema, sql } from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { AttendanceType } from "@acme/shared/app/enums";
import { queryBooleanSchema } from "@acme/shared/app/functions";

import {
  assertCanAssignCoQ,
  assertEditorOnEventOrg,
  assertSelfOrEditorOnEventOrg,
} from "../lib/attendance-auth";
import { getPgError, isForeignKeyViolationError } from "../lib/user";
import { logError, logWarn } from "../logger";
import { protectedProcedure } from "../shared";
import type { Context } from "../shared";

/** What each attendance type means, for the API docs. */
const ATTENDANCE_TYPE_MEANINGS = {
  pax: "attendee",
  q: "leader",
  co_q: "co-leader",
} as const satisfies Record<AttendanceType, string>;

const ATTENDANCE_TYPE_DESCRIPTION = AttendanceType.map(
  (type) => `\`${type}\` (${ATTENDANCE_TYPE_MEANINGS[type]})`,
).join(", ");

const attendanceTypeSchema = z
  .enum(AttendanceType)
  .describe(`The capacity the user attends in: ${ATTENDANCE_TYPE_DESCRIPTION}`);

/**
 * Wraps a write endpoint's input so a request that sends `attendanceTypeIds`,
 * a list of numeric type ids the API does not accept, fails with BAD_REQUEST.
 * Without this, the object schema would drop the unknown field: where
 * `attendanceType` is optional the endpoint would write `pax` in place of the
 * type the caller meant, and elsewhere the caller would get no sign the field
 * was ignored.
 */
function rejectAttendanceTypeIds<T extends z.ZodObject>(schema: T) {
  // Typing the parameter as the schema's input keeps typed clients checked
  // against the contract; at runtime it is whatever the request sent.
  return z.preprocess((value: z.input<T>, ctx) => {
    const sent: unknown = value;
    if (
      typeof sent === "object" &&
      sent !== null &&
      "attendanceTypeIds" in sent
    ) {
      ctx.issues.push({
        code: "custom",
        message:
          "attendanceTypeIds is no longer accepted: send attendanceType instead",
        path: ["attendanceTypeIds"],
        input: value,
      });
    }
    return value;
  }, schema);
}

type AttendanceWriter = Pick<AppDb, "select" | "insert" | "update" | "delete">;

/**
 * Sets a record's type in `attendance.attendance_type`, writing only when it
 * changes, so an unchanged type keeps its row and `updated` timestamp.
 *
 * Call it inside a transaction. It locks the attendance row FOR UPDATE, so
 * the record can't be deleted before the transaction ends. Returns false,
 * writing nothing, when the record no longer exists.
 *
 * Pass `leaderAttendanceId`, the caller's own Q or Co-Q record, when that
 * record is their only authority for the write: replacing someone else's Q
 * then throws UNAUTHORIZED. Omitting it skips that check.
 */
async function writeAttendanceType(
  db: AttendanceWriter,
  attendanceId: number,
  attendanceType: AttendanceType,
  leaderAttendanceId?: number,
): Promise<boolean> {
  const [locked] = await db
    .select({
      id: schema.attendance.id,
      attendanceType: schema.attendance.attendanceType,
    })
    .from(schema.attendance)
    .where(eq(schema.attendance.id, attendanceId))
    .for("update");
  if (!locked) return false;
  if (
    leaderAttendanceId !== undefined &&
    locked.id !== leaderAttendanceId &&
    locked.attendanceType === "q"
  ) {
    throw new ORPCError("UNAUTHORIZED", {
      message: "You are not authorized to replace another Q",
    });
  }

  await db
    .update(schema.attendance)
    .set({ attendanceType })
    .where(
      and(
        eq(schema.attendance.id, attendanceId),
        ne(schema.attendance.attendanceType, attendanceType),
      ),
    );

  return true;
}

/**
 * Gives `userId` a planned or actual record of `attendanceType` on the event
 * instance, changing the type of their existing record or creating one.
 * Returns the record's id. Call it inside a transaction.
 *
 * Another request can create the same record between the lookup and the
 * insert. The insert then waits for that request to commit and is skipped, and
 * the second lookup finds the record.
 */
async function upsertAttendance(
  db: AttendanceWriter,
  {
    eventInstanceId,
    userId,
    isPlanned,
    attendanceType,
  }: {
    eventInstanceId: number;
    userId: number;
    isPlanned: boolean;
    attendanceType: AttendanceType;
  },
): Promise<number> {
  const updateExisting = async (): Promise<number | undefined> => {
    const [existing] = await db
      .select({ id: schema.attendance.id })
      .from(schema.attendance)
      .where(
        and(
          eq(schema.attendance.eventInstanceId, eventInstanceId),
          eq(schema.attendance.userId, userId),
          eq(schema.attendance.isPlanned, isPlanned),
        ),
      );
    // A record deleted since the lookup counts as missing.
    return existing &&
      (await writeAttendanceType(db, existing.id, attendanceType))
      ? existing.id
      : undefined;
  };
  const insert = () =>
    db
      .insert(schema.attendance)
      .values({ eventInstanceId, userId, isPlanned, attendanceType });

  const existingId = await updateExisting();
  if (existingId !== undefined) return existingId;

  // No conflict target: with one on only the per-user key, a second first-time
  // Q for the same person can hit the one-planned-Q index and look like
  // someone else took the spot.
  const [created] = await insert()
    .onConflictDoNothing()
    .returning({ id: schema.attendance.id });
  if (created) return created.id;

  const concurrentId = await updateExisting();
  if (concurrentId !== undefined) return concurrentId;

  // Either someone else holds planned Q, or the record that skipped the insert
  // has since been deleted. A plain insert covers both: a held Q raises the
  // unique violation that callers report as a conflict, and otherwise the
  // record is created.
  const [retried] = await insert().returning({ id: schema.attendance.id });
  if (!retried) {
    throw new ORPCError("INTERNAL_SERVER_ERROR", {
      message: "Failed to create attendance record",
    });
  }
  return retried.id;
}

/**
 * Refuses a write that would give `userId` the Q type on an event instance
 * where a different user already holds Q in the same (planned or actual)
 * attendance set. A user who already holds Q there may keep it. Editors
 * move planned Q with `assignQAndCoQs`; for actual attendance, remove Q from
 * the current holder first.
 */
async function assertNoOtherQ(
  db: Pick<AppDb, "select">,
  {
    eventInstanceId,
    userId,
    isPlanned,
  }: {
    eventInstanceId: number;
    userId: number;
    isPlanned: boolean;
  },
) {
  const existingQ = await db
    .select({ userId: schema.attendance.userId })
    .from(schema.attendance)
    .where(
      and(
        eq(schema.attendance.eventInstanceId, eventInstanceId),
        eq(schema.attendance.isPlanned, isPlanned),
        eq(schema.attendance.attendanceType, "q"),
      ),
    );

  if (existingQ.some((q) => q.userId === userId)) return;
  if (existingQ.length > 0) {
    throw qTakenError();
  }
}

const qTakenError = (message = "Event already has a Q assigned") =>
  new ORPCError("CONFLICT", { message });

// The unique index allowing one planned Q per event instance.
const PLANNED_Q_INDEX = "attendance_planned_q_event_instance_id_key";

/**
 * Postgres SQLSTATEs after which createPlanned runs its transaction again:
 * deadlock_detected, and lock_not_available (its own lock_timeout expired).
 */
const RETRIED_SQLSTATES = new Set(["40P01", "55P03"]);

/**
 * How long createPlanned waits for a row lock. A wait longer than this fails
 * the attempt and is retried once, so a sign-up does not sit on a row another
 * transaction is holding. Two timeouts fail the request.
 */
const PLANNED_ATTENDANCE_LOCK_TIMEOUT = "500ms";

/**
 * Bounds the retries, so a record that keeps deadlocking or disappearing
 * fails the request rather than looping.
 */
const PLANNED_ATTENDANCE_ATTEMPTS = 2;

/**
 * Creates or updates a user's planned attendance and sets `attendance_type`.
 * Returns the record's id and stored type. With `keepExisting`, a record that
 * already exists keeps its type.
 *
 * A double tap can send the same sign-up twice at once. The insert tolerates
 * a row another request has just written, then this transaction locks that
 * row FOR NO KEY UPDATE and sets the type on the locked row. The second
 * request waits there until the first commits, so the two never both insert.
 * A lock wait past the timeout fails the attempt and is retried once, as is
 * a deadlock. A row deleted between the insert and the lock is retried once
 * too.
 */
async function upsertPlannedAttendance(
  { db, session }: Context,
  input: {
    eventInstanceId: number;
    userId: number;
    attendanceType: AttendanceType;
    keepExisting?: boolean;
  },
): Promise<{ id: number; attendanceType: AttendanceType }> {
  for (let attempt = 1; ; attempt++) {
    const isLastAttempt = attempt >= PLANNED_ATTENDANCE_ATTEMPTS;
    let saved: { id: number; attendanceType: AttendanceType } | null;
    try {
      saved = await db.transaction(async (tx) => {
        await tx.execute(
          sql.raw(
            `SET LOCAL lock_timeout = '${PLANNED_ATTENDANCE_LOCK_TIMEOUT}'`,
          ),
        );

        const leaderAttendanceId =
          input.attendanceType === "co_q"
            ? await assertCanAssignCoQ(tx, session, {
                ...input,
                isPlanned: true,
              })
            : undefined;

        // No conflict target: both the per-user key and the one-planned-Q
        // index skip the insert. A target on only the per-user key lets a
        // second first-time Q for the same person hit the Q index and look
        // like someone else took the spot.
        await tx
          .insert(schema.attendance)
          .values({
            eventInstanceId: input.eventInstanceId,
            userId: input.userId,
            isPlanned: true,
            attendanceType: input.attendanceType,
          })
          .onConflictDoNothing();

        const [attendance] = await tx
          .select({
            id: schema.attendance.id,
            attendanceType: schema.attendance.attendanceType,
          })
          .from(schema.attendance)
          .where(
            and(
              eq(schema.attendance.eventInstanceId, input.eventInstanceId),
              eq(schema.attendance.userId, input.userId),
              eq(schema.attendance.isPlanned, true),
            ),
          )
          .for("no key update");

        if (!attendance) {
          if (input.attendanceType === "q") {
            const otherQ = await tx
              .select({ userId: schema.attendance.userId })
              .from(schema.attendance)
              .where(
                and(
                  eq(schema.attendance.eventInstanceId, input.eventInstanceId),
                  eq(schema.attendance.isPlanned, true),
                  eq(schema.attendance.attendanceType, "q"),
                ),
              );
            if (otherQ.some((row) => row.userId !== input.userId)) {
              throw qTakenError();
            }
          }
          return null;
        }

        if (input.keepExisting) return attendance;

        const wrote = await writeAttendanceType(
          tx,
          attendance.id,
          input.attendanceType,
          leaderAttendanceId,
        );
        if (!wrote) return null;
        return { id: attendance.id, attendanceType: input.attendanceType };
      });
    } catch (error) {
      if (
        !isLastAttempt &&
        RETRIED_SQLSTATES.has(getPgError(error)?.code ?? "")
      ) {
        logWarn("api.attendance.create_planned_retry", {
          eventInstanceId: input.eventInstanceId,
          userId: input.userId,
          attempt,
          code: getPgError(error)?.code,
        });
        continue;
      }
      if (error instanceof ORPCError) throw error;
      const pgError = getPgError(error);
      if (
        pgError?.code === "23505" &&
        pgError.constraint_name === PLANNED_Q_INDEX
      ) {
        throw qTakenError();
      }
      if (isForeignKeyViolationError(error)) {
        logWarn("api.attendance.create_planned_missing_reference", {
          eventInstanceId: input.eventInstanceId,
          userId: input.userId,
          constraint: pgError?.constraint_name,
        });
        throw new ORPCError("CONFLICT", {
          message: "The user or event instance does not exist",
        });
      }
      logError("api.attendance.create_planned_failed", {
        eventInstanceId: input.eventInstanceId,
        userId: input.userId,
        attempt,
        code: pgError?.code,
        constraint: pgError?.constraint_name,
        errorName: error instanceof Error ? error.name : typeof error,
      });
      throw new ORPCError("INTERNAL_SERVER_ERROR", {
        message: "Failed to create attendance record",
      });
    }

    if (saved !== null) return saved;
    if (isLastAttempt) {
      logError("api.attendance.create_planned_record_vanished", {
        eventInstanceId: input.eventInstanceId,
        userId: input.userId,
        attempt,
      });
      throw new ORPCError("INTERNAL_SERVER_ERROR", {
        message: "The attendance record was deleted while it was being saved",
      });
    }
  }
}

/**
 * Error handler for a write that may give someone planned Q, for its
 * `.catch()`. `assertNoOtherQ` can't see a Q another request has not
 * committed yet, so two requests can both pass it; the index then refuses
 * the later write, which this reports as the same CONFLICT the pre-check
 * gives. Any other database failure is logged and reported as
 * INTERNAL_SERVER_ERROR. `conflictMessage` replaces the CONFLICT's message.
 */
const refuseSecondPlannedQ =
  (eventInstanceId: number, conflictMessage?: string) =>
  (error: unknown): never => {
    if (error instanceof ORPCError) throw error;
    const pgError = getPgError(error);
    if (
      pgError?.code === "23505" &&
      pgError.constraint_name === PLANNED_Q_INDEX
    ) {
      throw qTakenError(conflictMessage);
    }
    logError("api.attendance.write_failed", { eventInstanceId }, error);
    throw new ORPCError("INTERNAL_SERVER_ERROR", {
      message: "Failed to save attendance",
    });
  };

// The event row serializes roster writers; lock it before attendance to match cascading deletion.
async function lockPlannedRoster(
  db: Pick<AppDb, "select">,
  eventInstanceId: number,
  authorizedOrgId: number,
): Promise<void> {
  // NO KEY UPDATE leaves foreign-key checks free to take KEY SHARE.
  const [event] = await db
    .select({ orgId: schema.eventInstances.orgId })
    .from(schema.eventInstances)
    .where(eq(schema.eventInstances.id, eventInstanceId))
    .for("no key update");
  if (event?.orgId !== authorizedOrgId) {
    throw new ORPCError("CONFLICT", {
      message:
        "Event ownership changed while saving attendance; reopen the form and try again",
    });
  }
}

async function finishRosterEdit(
  db: Pick<AppDb, "update">,
  eventInstanceId: number,
  authorizedOrgId: number,
): Promise<void> {
  await db
    .update(schema.eventInstances)
    .set({ updated: new Date().toISOString() })
    .where(
      and(
        eq(schema.eventInstances.id, eventInstanceId),
        eq(schema.eventInstances.orgId, authorizedOrgId),
      ),
    );
}

/**
 * Attendance Router
 * Manages attendance records for event instances.
 * Supports HC/Q/Co-Q operations for preblasts and backblasts.
 */
export const attendanceRouter = {
  /**
   * Get all attendance records for an event instance.
   * Includes user info (f3Name) and each record's attendance type.
   */
  getForEventInstance: protectedProcedure
    .input(
      z.object({
        eventInstanceId: z.coerce.number(),
        // Preserve Python Boolean spellings for existing attendance callers.
        isPlanned: queryBooleanSchema
          .or(z.enum(["True", "False"]).transform((value) => value === "True"))
          .optional()
          .default(true),
      }),
    )
    .route({
      method: "GET",
      path: "/event-instance/{eventInstanceId}",
      tags: ["attendance"],
      summary: "Get attendance for event instance",
      description:
        "Get all attendance records for an event instance with user info and types",
    })
    .output(
      z.object({
        attendance: z
          .array(
            z.object({
              id: z.number().describe("Attendance record ID"),
              userId: z.number().describe("Attending user ID"),
              eventInstanceId: z.number().describe("Event instance ID"),
              isPlanned: z
                .boolean()
                .describe(
                  "True for planned attendance (preblast), false for actual attendance (backblast)",
                ),
              meta: z
                .record(z.string(), z.unknown())
                .nullable()
                .describe("Free-form attendance metadata"),
              created: z.string().describe("When the record was created (UTC)"),
              user: z
                .object({
                  id: z.number().describe("User ID"),
                  f3Name: z.string().nullable().describe("User's F3 name"),
                })
                .nullable()
                .describe("The attending user"),
              attendanceType: attendanceTypeSchema,
            }),
          )
          .describe("Attendance records for the event instance"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      // Get attendance records with user info
      const attendanceRecords = await ctx.db
        .select({
          id: schema.attendance.id,
          userId: schema.attendance.userId,
          eventInstanceId: schema.attendance.eventInstanceId,
          isPlanned: schema.attendance.isPlanned,
          meta: schema.attendance.meta,
          created: schema.attendance.created,
          user: {
            id: schema.users.id,
            f3Name: schema.users.f3Name,
          },
          attendanceType: schema.attendance.attendanceType,
        })
        .from(schema.attendance)
        .leftJoin(schema.users, eq(schema.users.id, schema.attendance.userId))
        .where(
          and(
            eq(schema.attendance.eventInstanceId, input.eventInstanceId),
            eq(schema.attendance.isPlanned, input.isPlanned),
          ),
        );

      return { attendance: attendanceRecords };
    }),

  /**
   * Create planned attendance for a user on an event instance
   * Used for HC/Q/Co-Q sign-ups from preblast
   */
  createPlanned: protectedProcedure
    .meta({ actsForUser: true })
    .input(
      rejectAttendanceTypeIds(
        z.object({
          eventInstanceId: z.coerce.number(),
          userId: z.coerce.number(),
          attendanceType: attendanceTypeSchema.optional(),
          keepExisting: z
            .boolean()
            .optional()
            .describe(
              "True keeps the type of a planned record the user already has",
            ),
        }),
      ),
    )
    .route({
      method: "POST",
      path: "/",
      tags: ["attendance"],
      summary: "Create planned attendance",
      description:
        "Create a planned attendance record of the given type, or change the type of the user's existing one unless `keepExisting` is true, which leaves that record's type unchanged. An omitted type defaults to `pax`, so omitting it without `keepExisting` changes an existing Q or Co-Q to `pax`. Assigning `co_q` requires a Q or Co-Q on the event's planned roster or an editor of the event's org. Only editors can replace another Q.",
    })
    .output(
      z.object({
        success: z.boolean().describe("Always true; a failure throws an error"),
        attendanceId: z
          .number()
          .describe("ID of the created or updated planned attendance record"),
        attendanceType: attendanceTypeSchema,
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      if (input.attendanceType !== "co_q") {
        await assertSelfOrEditorOnEventOrg({
          ctx,
          eventInstanceId: input.eventInstanceId,
          targetUserId: input.userId,
          message: "You are not authorized to create planned attendance",
        });
      }

      const attendanceType = input.attendanceType ?? "pax";

      if (attendanceType === "q") {
        await assertNoOtherQ(ctx.db, {
          eventInstanceId: input.eventInstanceId,
          userId: input.userId,
          isPlanned: true,
        });
      }

      const saved = await upsertPlannedAttendance(ctx, {
        eventInstanceId: input.eventInstanceId,
        userId: input.userId,
        attendanceType,
        keepExisting: input.keepExisting,
      });

      return {
        success: true,
        attendanceId: saved.id,
        attendanceType: saved.attendanceType,
      };
    }),

  /**
   * Create actual (non-planned) attendance for backblast submissions.
   * This creates attendance records with isPlanned=false.
   */
  createActual: protectedProcedure
    .input(
      rejectAttendanceTypeIds(
        z.object({
          eventInstanceId: z.coerce.number(),
          userId: z.coerce.number(),
          attendanceType: attendanceTypeSchema.optional(),
        }),
      ),
    )
    .route({
      method: "POST",
      path: "/actual",
      tags: ["attendance"],
      summary: "Create actual attendance",
      description:
        "Create an actual attendance record of the given type (for backblast submissions), or change the type of the user's existing one. With no type sent, the record is `pax`.",
    })
    .output(
      z.object({
        success: z.boolean().describe("Always true; a failure throws an error"),
        attendanceId: z
          .number()
          .describe("ID of the created or updated actual attendance record"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      await assertEditorOnEventOrg({
        ctx,
        eventInstanceId: input.eventInstanceId,
        message: "You are not authorized to create actual attendance",
      });

      const attendanceType = input.attendanceType ?? "pax";

      const attendanceId = await ctx.db.transaction((tx) =>
        upsertAttendance(tx, {
          eventInstanceId: input.eventInstanceId,
          userId: input.userId,
          isPlanned: false,
          attendanceType,
        }),
      );

      return { success: true, attendanceId };
    }),

  /**
   * Delete all actual (non-planned) attendance for an event instance.
   * Used before re-submitting a backblast.
   */
  deleteActualForEvent: protectedProcedure
    .input(
      z.object({
        eventInstanceId: z.coerce.number(),
      }),
    )
    .route({
      method: "DELETE",
      path: "/event-instance/{eventInstanceId}/actual",
      tags: ["attendance"],
      summary: "Delete actual attendance for event",
      description:
        "Delete all actual attendance records for an event (for backblast re-submission)",
    })
    .output(
      z.object({
        success: z.boolean().describe("Always true; a failure throws an error"),
        deletedCount: z
          .number()
          .describe(
            "Number of actual attendance records deleted; 0 when the event had none",
          ),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      await assertEditorOnEventOrg({
        ctx,
        eventInstanceId: input.eventInstanceId,
        message: "You are not authorized to delete actual attendance",
      });

      // Get all actual attendance IDs for this event
      const actualAttendance = await ctx.db
        .select({ id: schema.attendance.id })
        .from(schema.attendance)
        .where(
          and(
            eq(schema.attendance.eventInstanceId, input.eventInstanceId),
            eq(schema.attendance.isPlanned, false),
          ),
        );

      if (actualAttendance.length === 0) {
        return { success: true, deletedCount: 0 };
      }

      const attendanceIds = actualAttendance.map((a) => a.id);

      const deleted = await ctx.db
        .delete(schema.attendance)
        .where(inArray(schema.attendance.id, attendanceIds))
        .returning({ id: schema.attendance.id });

      return {
        success: true,
        deletedCount: deleted.length,
      };
    }),

  /**
   * Remove planned attendance for a user on an event instance
   */
  removePlanned: protectedProcedure
    .input(
      z.object({
        eventInstanceId: z.coerce.number(),
        userId: z.coerce.number(),
        expectedType: attendanceTypeSchema
          .optional()
          .describe("Only remove attendance still matching this role"),
      }),
    )
    .output(
      z.object({
        success: z.boolean().describe("True when the request completed"),
        deletedCount: z
          .number()
          .describe("Number of matching planned records removed"),
      }),
    )
    .route({
      method: "DELETE",
      path: "/event-instance/{eventInstanceId}/user/{userId}",
      tags: ["attendance"],
      summary: "Remove planned attendance",
      description: "Remove planned attendance record for a user",
    })
    .handler(async ({ context: ctx, input }) => {
      await assertSelfOrEditorOnEventOrg({
        ctx,
        eventInstanceId: input.eventInstanceId,
        targetUserId: input.userId,
        message: "You are not authorized to remove planned attendance",
      });

      // Find and delete the attendance record
      const deleted = await ctx.db
        .delete(schema.attendance)
        .where(
          and(
            eq(schema.attendance.eventInstanceId, input.eventInstanceId),
            eq(schema.attendance.userId, input.userId),
            eq(schema.attendance.isPlanned, true),
            input.expectedType
              ? eq(schema.attendance.attendanceType, input.expectedType)
              : undefined,
          ),
        )
        .returning({ id: schema.attendance.id });

      return {
        success: true,
        deletedCount: deleted.length,
      };
    }),

  /**
   * Set the type of an existing attendance record
   * Used for changing Q/Co-Q status without removing HC
   */
  updateAttendanceTypes: protectedProcedure
    .input(
      rejectAttendanceTypeIds(
        z.object({
          attendanceId: z.coerce.number(),
          attendanceType: attendanceTypeSchema,
        }),
      ),
    )
    .route({
      method: "PATCH",
      path: "/{attendanceId}/types",
      tags: ["attendance"],
      summary: "Update attendance type",
      description:
        "Set the type of an existing attendance record. Assigning `co_q` requires a Q or Co-Q on the event's same planned or actual roster or an editor of the event's org. Only editors can replace another Q.",
    })
    .output(
      z.object({
        success: z.boolean().describe("Always true; a failure throws an error"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const [attendance] = await ctx.db
        .select({
          id: schema.attendance.id,
          userId: schema.attendance.userId,
          eventInstanceId: schema.attendance.eventInstanceId,
          isPlanned: schema.attendance.isPlanned,
        })
        .from(schema.attendance)
        .where(eq(schema.attendance.id, input.attendanceId));

      if (!attendance) {
        throw new ORPCError("NOT_FOUND", {
          message: "Attendance record not found",
        });
      }

      const { attendanceType } = input;
      if (attendanceType !== "co_q") {
        await assertSelfOrEditorOnEventOrg({
          ctx,
          eventInstanceId: attendance.eventInstanceId,
          targetUserId: attendance.userId,
          message: "You are not authorized to update attendance types",
        });
      }

      if (attendanceType === "q") {
        await assertNoOtherQ(ctx.db, {
          eventInstanceId: attendance.eventInstanceId,
          userId: attendance.userId,
          isPlanned: attendance.isPlanned,
        });
      }

      const written = await ctx.db
        .transaction(async (tx) => {
          const leaderAttendanceId =
            attendanceType === "co_q"
              ? await assertCanAssignCoQ(tx, ctx.session, attendance)
              : undefined;
          return writeAttendanceType(
            tx,
            attendance.id,
            attendanceType,
            leaderAttendanceId,
          );
        })
        .catch(refuseSecondPlannedQ(attendance.eventInstanceId));
      if (!written) {
        throw new ORPCError("NOT_FOUND", {
          message: "Attendance record not found",
        });
      }

      return { success: true };
    }),

  /**
   * Take Q for an event - adds user as Q (primary leader)
   * Convenience endpoint that handles Q attendance type specifically
   */
  takeQ: protectedProcedure
    .input(
      z.object({
        eventInstanceId: z.coerce.number(),
        userId: z.coerce.number(),
      }),
    )
    .route({
      method: "POST",
      path: "/take-q",
      tags: ["attendance"],
      summary: "Take Q for event",
      description: "Sign up as Q (primary workout leader) for an event",
    })
    .output(
      z.object({
        success: z.boolean().describe("Always true; a failure throws an error"),
        attendanceId: z
          .number()
          .describe("ID of the user's planned attendance record"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      await assertSelfOrEditorOnEventOrg({
        ctx,
        eventInstanceId: input.eventInstanceId,
        targetUserId: input.userId,
        message: "You are not authorized to take Q for this event",
      });

      await assertNoOtherQ(ctx.db, {
        eventInstanceId: input.eventInstanceId,
        userId: input.userId,
        isPlanned: true,
      });

      const attendanceId = await ctx.db
        .transaction((tx) =>
          upsertAttendance(tx, {
            eventInstanceId: input.eventInstanceId,
            userId: input.userId,
            isPlanned: true,
            attendanceType: "q",
          }),
        )
        .catch(refuseSecondPlannedQ(input.eventInstanceId));

      return { success: true, attendanceId };
    }),

  /**
   * Remove Q or Co-Q status for a user on an event.
   * Keeps the planned attendance record, as type `pax`.
   */
  removeQ: protectedProcedure
    .input(
      z.object({
        eventInstanceId: z.coerce.number(),
        userId: z.coerce.number(),
      }),
    )
    .route({
      method: "DELETE",
      path: "/remove-q",
      tags: ["attendance"],
      summary: "Remove Q status",
      description: "Remove Q status from attendance (keeps HC status)",
    })
    .output(
      z.object({
        success: z.boolean().describe("Always true; a failure throws an error"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      await assertSelfOrEditorOnEventOrg({
        ctx,
        eventInstanceId: input.eventInstanceId,
        targetUserId: input.userId,
        message: "You are not authorized to remove Q status",
      });

      // Find the attendance record
      const [attendance] = await ctx.db
        .select({ id: schema.attendance.id })
        .from(schema.attendance)
        .where(
          and(
            eq(schema.attendance.eventInstanceId, input.eventInstanceId),
            eq(schema.attendance.userId, input.userId),
            eq(schema.attendance.isPlanned, true),
          ),
        );

      if (!attendance) {
        throw new ORPCError("NOT_FOUND", {
          message: "Attendance record not found",
        });
      }

      // A Q or Co-Q who steps down stays signed up as PAX. A record withdrawn
      // since the lookup is reported as missing, as it would be had the
      // withdrawal come first.
      const written = await ctx.db.transaction((tx) =>
        writeAttendanceType(tx, attendance.id, "pax"),
      );
      if (!written) {
        throw new ORPCError("NOT_FOUND", {
          message: "Attendance record not found",
        });
      }

      return { success: true };
    }),

  adjustCoQs: protectedProcedure
    .input(
      z
        .object({
          eventInstanceId: z.coerce.number().int().min(1).max(2147483647),
          addUserIds: z
            .array(z.coerce.number().int().min(1).max(2147483647))
            .max(100),
          removeUserIds: z
            .array(z.coerce.number().int().min(1).max(2147483647))
            .max(100),
        })
        .refine(
          (input) =>
            !input.addUserIds.some((id) => input.removeUserIds.includes(id)),
          {
            error: "A user cannot be both added and removed",
          },
        ),
    )
    .route({
      method: "PATCH",
      path: "/co-qs",
      tags: ["attendance"],
      summary: "Adjust planned Co-Qs",
      description:
        "Apply explicit planned Co-Q additions and removals without replacing the Q or unrelated attendance",
    })
    .output(
      z.object({
        success: z.boolean().describe("Always true; a failure throws an error"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const { orgId: authorizedOrgId } = await assertEditorOnEventOrg({
        ctx,
        eventInstanceId: input.eventInstanceId,
      });
      return ctx.db
        .transaction(async (tx) => {
          await lockPlannedRoster(tx, input.eventInstanceId, authorizedOrgId);
          const additions = [...new Set(input.addUserIds)].sort(
            (a, b) => a - b,
          );
          if (additions.length) {
            const users = await tx
              .select({ id: schema.users.id })
              .from(schema.users)
              .where(
                and(
                  inArray(schema.users.id, additions),
                  eq(schema.users.status, "active"),
                ),
              )
              .orderBy(asc(schema.users.id))
              .for("share");
            if (users.length !== additions.length) {
              throw new ORPCError("NOT_FOUND", {
                message: "An added user is missing or inactive",
              });
            }
          }
          const removed = new Set(input.removeUserIds);
          const affected = [...new Set([...additions, ...removed])].sort(
            (a, b) => a - b,
          );
          for (const userId of affected) {
            if (removed.has(userId)) {
              await tx
                .update(schema.attendance)
                .set({ attendanceType: "pax" })
                .where(
                  and(
                    eq(
                      schema.attendance.eventInstanceId,
                      input.eventInstanceId,
                    ),
                    eq(schema.attendance.userId, userId),
                    eq(schema.attendance.isPlanned, true),
                    eq(schema.attendance.attendanceType, "co_q"),
                  ),
                );
            } else {
              // Check the current role in the write; a concurrent Q must never be demoted.
              await tx
                .insert(schema.attendance)
                .values({
                  eventInstanceId: input.eventInstanceId,
                  userId,
                  isPlanned: true,
                  attendanceType: "co_q",
                })
                .onConflictDoUpdate({
                  target: [
                    schema.attendance.userId,
                    schema.attendance.isPlanned,
                    schema.attendance.eventInstanceId,
                  ],
                  set: { attendanceType: "co_q" },
                  setWhere: ne(schema.attendance.attendanceType, "q"),
                });
            }
          }
          await finishRosterEdit(tx, input.eventInstanceId, authorizedOrgId);
          return { success: true };
        })
        .catch((error: unknown) => {
          if (error instanceof ORPCError) throw error;
          if (isForeignKeyViolationError(error)) {
            throw new ORPCError("CONFLICT", {
              message: "Attendance references a missing event or user",
            });
          }
          logError(
            "api.attendance.coqs_adjust_failed",
            { eventInstanceId: input.eventInstanceId },
            error,
          );
          throw new ORPCError("INTERNAL_SERVER_ERROR", {
            message: "Failed to adjust Co-Qs",
          });
        });
    }),

  /**
   * Assign Q and Co-Qs for an event instance
   * Replaces existing Q/Co-Q assignments with the provided users.
   * Existing Q/Co-Qs are demoted to regular HC (PAX).
   */
  assignQAndCoQs: protectedProcedure
    .input(
      z.object({
        eventInstanceId: z.coerce.number(),
        qUserId: z.coerce.number().optional(),
        coQUserIds: z.array(z.coerce.number()).optional().default([]),
      }),
    )
    .route({
      method: "PUT",
      path: "/assign-q",
      tags: ["attendance"],
      summary: "Assign Q and Co-Qs",
      description:
        "Assign a Q and optional Co-Qs to an event, demoting existing Q/Co-Qs to HC",
    })
    .output(
      z.object({
        success: z.boolean().describe("Always true; a failure throws an error"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      const { eventInstanceId, qUserId, coQUserIds } = input;

      const { orgId: authorizedOrgId } = await assertEditorOnEventOrg({
        ctx,
        eventInstanceId,
        message: "You are not authorized to assign Q and Co-Qs",
      });

      const assigned = ctx.db.transaction(async (tx) => {
        await lockPlannedRoster(tx, eventInstanceId, authorizedOrgId);
        // Keep the replacement roster stable until all assignments are written.
        const existingAttendance = await tx
          .select({
            id: schema.attendance.id,
            userId: schema.attendance.userId,
            attendanceType: schema.attendance.attendanceType,
          })
          .from(schema.attendance)
          .where(
            and(
              eq(schema.attendance.eventInstanceId, eventInstanceId),
              eq(schema.attendance.isPlanned, true),
            ),
          )
          .orderBy(asc(schema.attendance.id))
          .for("update");

        const assignedUserIds = new Set([
          ...(qUserId ? [qUserId] : []),
          ...coQUserIds.filter((coQUserId) => coQUserId !== qUserId),
        ]);

        // Demote current Q/Co-Q holders who aren't reassigned to PAX
        for (const attendance of existingAttendance) {
          if (
            !assignedUserIds.has(attendance.userId) &&
            attendance.attendanceType !== "pax"
          ) {
            await writeAttendanceType(tx, attendance.id, "pax");
          }
        }

        // Co-Qs first: a current Q moving to Co-Q is demoted before the new Q
        // is written, so the event never holds two Q records at once.
        for (const coQUserId of assignedUserIds) {
          if (coQUserId === qUserId) continue;
          await upsertAttendance(tx, {
            eventInstanceId,
            userId: coQUserId,
            isPlanned: true,
            attendanceType: "co_q",
          });
        }

        if (qUserId) {
          await upsertAttendance(tx, {
            eventInstanceId,
            userId: qUserId,
            isPlanned: true,
            attendanceType: "q",
          });
        }

        await finishRosterEdit(tx, eventInstanceId, authorizedOrgId);

        return { success: true };
      });

      // The editor's assignment replaces the Q, so a retry, which sees the
      // new Q and demotes it, succeeds.
      return assigned.catch(
        refuseSecondPlannedQ(
          eventInstanceId,
          "Someone else took Q while you were assigning it; try again",
        ),
      );
    }),
};
