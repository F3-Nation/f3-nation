import { ORPCError } from "@orpc/server";
import { z } from "zod";

import { and, asc, eq, inArray, ne, schema } from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { ATTENDANCE_TYPE_IDS } from "@acme/shared/app/constants";
import { AttendanceType } from "@acme/shared/app/enums";
import { queryBooleanSchema } from "@acme/shared/app/functions";

import {
  assertEditorOnEventOrg,
  assertSelfOrEditorOnEventOrg,
} from "../lib/attendance-auth";
import { getPgError } from "../lib/user";
import { logError } from "../logger";
import { protectedProcedure } from "../shared";

/**
 * The `attendance_types` row each `attendance.attendance_type` value stands
 * for, reported in the deprecated `attendanceTypes` response field.
 */
const LEGACY_ATTENDANCE_TYPES = {
  pax: { id: ATTENDANCE_TYPE_IDS.PAX, type: "PAX" },
  q: { id: ATTENDANCE_TYPE_IDS.Q, type: "Q" },
  co_q: { id: ATTENDANCE_TYPE_IDS.COQ, type: "Co-Q" },
} as const satisfies Record<AttendanceType, { id: number; type: string }>;

/** What each attendance type means, for the API docs. */
const ATTENDANCE_TYPE_MEANINGS = {
  pax: "attendee",
  q: "leader",
  co_q: "co-leader",
} as const satisfies Record<AttendanceType, string>;

const ATTENDANCE_TYPE_DESCRIPTION = AttendanceType.map(
  (type) => `\`${type}\` (${ATTENDANCE_TYPE_MEANINGS[type]})`,
).join(", ");

/** Highest first: a legacy id list collapses to the first of these it names. */
const ATTENDANCE_TYPE_PRECEDENCE = [
  "q",
  "co_q",
  "pax",
] as const satisfies readonly AttendanceType[];

const ATTENDANCE_TYPE_BY_LEGACY_ID = new Map<number, AttendanceType>(
  AttendanceType.map((type) => [LEGACY_ATTENDANCE_TYPES[type].id, type]),
);

const LEGACY_IDS_DESCRIPTION = AttendanceType.map(
  (type) => `${LEGACY_ATTENDANCE_TYPES[type].id} = \`${type}\``,
).join(", ");

/** Request fields naming the type to write, by name or by legacy ids. */
const attendanceTypeInput = {
  attendanceType: z
    .enum(AttendanceType)
    .optional()
    .describe(
      `The capacity the user attends in: ${ATTENDANCE_TYPE_DESCRIPTION}. Wins over \`attendanceTypeIds\` when both are sent.`,
    ),
  attendanceTypeIds: z
    .array(z.coerce.number())
    .optional()
    .describe(
      `Deprecated: send \`attendanceType\` instead. Numeric type ids (${LEGACY_IDS_DESCRIPTION}), collapsed to one type by the precedence \`q\`, \`co_q\`, \`pax\`; an empty list means \`pax\`.`,
    ),
};

/**
 * The one type a request names: `attendanceType` when sent, otherwise the
 * highest type in `attendanceTypeIds`, or undefined when neither is sent.
 * Throws BAD_REQUEST for an id that names no type.
 */
function resolveAttendanceType(input: {
  attendanceType?: AttendanceType;
  attendanceTypeIds?: number[];
}): AttendanceType | undefined {
  if (input.attendanceType) return input.attendanceType;
  if (!input.attendanceTypeIds) return undefined;

  const types = input.attendanceTypeIds.map((id) => {
    const type = ATTENDANCE_TYPE_BY_LEGACY_ID.get(id);
    if (!type) {
      throw new ORPCError("BAD_REQUEST", {
        message: `Unknown attendance type id: ${id}`,
      });
    }
    return type;
  });
  return (
    ATTENDANCE_TYPE_PRECEDENCE.find((type) => types.includes(type)) ?? "pax"
  );
}

type AttendanceWriter = Pick<AppDb, "select" | "insert" | "update" | "delete">;

/**
 * Sets a record's type in `attendance.attendance_type` and leaves exactly one
 * matching `attendance_x_attendance_types` row, so the sync trigger, which
 * derives the column from the link rows, agrees with it (ADR 0007).
 *
 * Call it inside a transaction. It first locks the attendance row FOR
 * UPDATE, the one mode that conflicts with the FOR KEY SHARE lock a link-row
 * write takes on its parent, so concurrent type writes to one record run one
 * after another instead of interleaving their link inserts, deletes and
 * column update. Returns false, writing nothing, when the record no longer
 * exists.
 *
 * The new link row goes in before the others are deleted: deleting first
 * would leave no link rows, and the trigger would set the record to `pax`
 * and back again, writing extra audit-history entries. While the trigger
 * exists, it has set the column from the link rows by the time the delete
 * finishes, so the final UPDATE writes only when the link rows already
 * matched and the column was out of step with them.
 */
async function writeAttendanceType(
  db: AttendanceWriter,
  attendanceId: number,
  attendanceType: AttendanceType,
): Promise<boolean> {
  const [locked] = await db
    .select({ id: schema.attendance.id })
    .from(schema.attendance)
    .where(eq(schema.attendance.id, attendanceId))
    .for("update");
  if (!locked) return false;

  const linkTypeId = LEGACY_ATTENDANCE_TYPES[attendanceType].id;

  await db
    .insert(schema.attendanceXAttendanceTypes)
    .values({ attendanceId, attendanceTypeId: linkTypeId })
    .onConflictDoNothing();

  await db
    .delete(schema.attendanceXAttendanceTypes)
    .where(
      and(
        eq(schema.attendanceXAttendanceTypes.attendanceId, attendanceId),
        ne(schema.attendanceXAttendanceTypes.attendanceTypeId, linkTypeId),
      ),
    );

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
 * Returns the record's id.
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

  // A record deleted since the lookup gets a new one below.
  if (
    existing &&
    (await writeAttendanceType(db, existing.id, attendanceType))
  ) {
    return existing.id;
  }

  const [created] = await db
    .insert(schema.attendance)
    .values({ eventInstanceId, userId, isPlanned, attendanceType })
    .returning({ id: schema.attendance.id });

  if (!created) {
    throw new ORPCError("INTERNAL_SERVER_ERROR", {
      message: "Failed to create attendance record",
    });
  }

  await db.insert(schema.attendanceXAttendanceTypes).values({
    attendanceId: created.id,
    attendanceTypeId: LEGACY_ATTENDANCE_TYPES[attendanceType].id,
  });

  return created.id;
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

/**
 * Attendance Router
 * Manages attendance records for event instances.
 * Supports HC/Q/Co-Q operations for preblasts and backblasts.
 */
export const attendanceRouter = {
  /**
   * Get all attendance records for an event instance.
   * Includes user info (f3Name) and attendance types.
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
              attendanceType: z
                .enum(AttendanceType)
                .describe(
                  `The capacity the user attends in: ${ATTENDANCE_TYPE_DESCRIPTION}`,
                ),
              attendanceTypes: z
                .array(
                  z.object({
                    id: z.number().describe("Attendance type ID"),
                    type: z
                      .enum(
                        Object.values(LEGACY_ATTENDANCE_TYPES).map(
                          (t) => t.type,
                        ),
                      )
                      .describe("Attendance type name"),
                  }),
                )
                .describe(
                  "Deprecated: one entry naming `attendanceType` by its numeric type ID. Read `attendanceType` instead.",
                ),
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

      return {
        attendance: attendanceRecords.map((record) => ({
          ...record,
          attendanceTypes: [LEGACY_ATTENDANCE_TYPES[record.attendanceType]],
          user: record.user
            ? {
                id: record.user.id,
                f3Name: record.user.f3Name,
              }
            : record.user,
        })),
      };
    }),

  /**
   * Create planned attendance for a user on an event instance
   * Used for HC/Q/Co-Q sign-ups from preblast
   */
  createPlanned: protectedProcedure
    .meta({ actsForUser: true })
    .input(
      z.object({
        eventInstanceId: z.coerce.number(),
        userId: z.coerce.number(),
        ...attendanceTypeInput,
      }),
    )
    .route({
      method: "POST",
      path: "/",
      tags: ["attendance"],
      summary: "Create planned attendance",
      description:
        "Create a planned attendance record of the given type, or change the type of the user's existing one. With no type sent, the record is `pax`.",
    })
    .output(
      z.object({
        success: z.boolean().describe("Always true; a failure throws an error"),
        attendanceId: z
          .number()
          .describe("ID of the created or updated planned attendance record"),
      }),
    )
    .handler(async ({ context: ctx, input }) => {
      await assertSelfOrEditorOnEventOrg({
        ctx,
        eventInstanceId: input.eventInstanceId,
        targetUserId: input.userId,
        message: "You are not authorized to create planned attendance",
      });

      const attendanceType = resolveAttendanceType(input) ?? "pax";

      if (attendanceType === "q") {
        await assertNoOtherQ(ctx.db, {
          eventInstanceId: input.eventInstanceId,
          userId: input.userId,
          isPlanned: true,
        });
      }

      const attendanceId = await ctx.db
        .transaction((tx) =>
          upsertAttendance(tx, {
            eventInstanceId: input.eventInstanceId,
            userId: input.userId,
            isPlanned: true,
            attendanceType,
          }),
        )
        .catch(refuseSecondPlannedQ(input.eventInstanceId));

      return { success: true, attendanceId };
    }),

  /**
   * Create actual (non-planned) attendance for backblast submissions.
   * This creates attendance records with isPlanned=false.
   */
  createActual: protectedProcedure
    .input(
      z.object({
        eventInstanceId: z.coerce.number(),
        userId: z.coerce.number(),
        ...attendanceTypeInput,
      }),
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

      const attendanceType = resolveAttendanceType(input) ?? "pax";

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

      // Their attendance_x_attendance_types rows go with them by ON DELETE
      // CASCADE.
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
          ),
        )
        .returning({ id: schema.attendance.id });

      return {
        success: true,
        deletedCount: deleted.length,
      };
    }),

  /**
   * Update attendance types for an existing attendance record
   * Used for changing Q/Co-Q status without removing HC
   */
  updateAttendanceTypes: protectedProcedure
    .input(
      z.object({
        attendanceId: z.coerce.number(),
        ...attendanceTypeInput,
      }),
    )
    .route({
      method: "PATCH",
      path: "/{attendanceId}/types",
      tags: ["attendance"],
      summary: "Update attendance type",
      description:
        "Set the type of an existing attendance record. Send `attendanceType` or `attendanceTypeIds`; a request with neither is rejected.",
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

      await assertSelfOrEditorOnEventOrg({
        ctx,
        eventInstanceId: attendance.eventInstanceId,
        targetUserId: attendance.userId,
        message: "You are not authorized to update attendance types",
      });

      const attendanceType = resolveAttendanceType(input);
      if (!attendanceType) {
        throw new ORPCError("BAD_REQUEST", {
          message: "Send attendanceType or attendanceTypeIds",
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
        .transaction((tx) =>
          writeAttendanceType(tx, attendance.id, attendanceType),
        )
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

      await assertEditorOnEventOrg({
        ctx,
        eventInstanceId,
        message: "You are not authorized to assign Q and Co-Qs",
      });

      const assigned = ctx.db.transaction(async (tx) => {
        // Lock every existing planned record for this event up front, in id
        // order, so a concurrent call for the same event waits here instead
        // of locking the same rows in another order and deadlocking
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

        // Update event instance timestamp to trigger calendar refresh
        await tx
          .update(schema.eventInstances)
          .set({ updated: new Date().toISOString() })
          .where(eq(schema.eventInstances.id, eventInstanceId));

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
