/**
 * user.findOrCreate and user.findOrCreateMany: docs/specs/user-find-or-create.md
 *
 * These tests require TEST_DATABASE_URL to point at the seeded test database.
 */

import { vi } from "vitest";

vi.mock("@orpc/experimental-ratelimit/memory", () => ({
  MemoryRatelimiter: vi.fn(function () {
    return { limit: vi.fn().mockResolvedValue({ success: true }) };
  }),
}));

vi.mock("../logger", { spy: true });

import { eq, inArray, schema, sql } from "@acme/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cleanup,
  createAdminSession,
  createEditorSession,
  createOrgTree,
  createTestClient,
  db,
  getOrCreateF3NationOrg,
  mockAuthWithSession,
  uniqueId,
} from "../__tests__/test-utils";
import type { HierarchyOrgs, OrgTree } from "../__tests__/test-utils";

import { logError } from "../logger";

const MISSING_ID = 2147483647;

describe("finding or creating users", () => {
  let tree: OrgTree;
  let orgs: HierarchyOrgs;
  let nationId: number;
  const emails: string[] = [];

  /** A fresh lowercase address, removed with its user after the test. */
  const newEmail = () => {
    const email = `find-or-create-${uniqueId()}@example.com`.toLowerCase();
    emails.push(email);
    return email;
  };

  const usersWith = (email: string) =>
    db.select().from(schema.users).where(eq(schema.users.email, email));

  const findOrCreate = (
    input: Parameters<
      ReturnType<typeof createTestClient>["user"]["findOrCreate"]
    >[0],
  ) => createTestClient().user.findOrCreate(input);

  const findOrCreateMany = (
    users: Parameters<
      ReturnType<typeof createTestClient>["user"]["findOrCreateMany"]
    >[0]["users"],
  ) => createTestClient().user.findOrCreateMany({ users });

  const createExisting = async (email: string) => {
    const [user] = await db
      .insert(schema.users)
      .values({
        email,
        f3Name: "Original",
        firstName: "First",
        lastName: "Last",
        phone: "555-0100",
        avatarUrl: "https://example.com/original.png",
        homeRegionId: orgs.region.id,
        meta: { battle_buddy: 1 },
      })
      .returning();
    return user!;
  };

  /** Resolves once another backend waits for a lock `holder` has. */
  const waitForBlockedBy = async (holder: Pick<typeof db, "execute">) => {
    const [self] = await holder.execute<{ pid: number }>(
      sql`SELECT pg_backend_pid() AS pid`,
    );
    await vi.waitFor(
      async () =>
        expect(
          await db.execute(
            sql`SELECT pid FROM pg_stat_activity WHERE ${self!.pid}::int = ANY(pg_blocking_pids(pid))`,
          ),
        ).toHaveLength(1),
      { timeout: 5000 },
    );
  };

  /** Runs `start` while another transaction holds an uncommitted user with `email`. */
  const whileEmailIsBeingInserted = async <T>(
    email: string,
    start: () => Promise<T>,
  ) => {
    let running: Promise<T> | undefined;
    const holderId = await db.transaction(async (holder) => {
      const [held] = await holder
        .insert(schema.users)
        .values({ email, f3Name: "Winner" })
        .returning({ id: schema.users.id });
      running = start();
      await waitForBlockedBy(holder);
      return held!.id;
    });
    return { holderId, result: await running! };
  };

  beforeEach(async () => {
    nationId = (await getOrCreateF3NationOrg()).id;
    tree = createOrgTree();
    orgs = await tree.hierarchy({ parentId: nationId });
    await mockAuthWithSession(await createAdminSession());
  });

  afterEach(async () => {
    vi.mocked(logError).mockClear();
    if (emails.length > 0) {
      const rows = await db
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(inArray(schema.users.email, emails.splice(0)));
      for (const { id } of rows) await cleanup.user(id);
    }
    await tree.cleanup();
  });

  describe("user.findOrCreate", () => {
    it("stores every field of a new user", async () => {
      const email = newEmail();

      const result = await findOrCreate({
        email: ` ${email.toUpperCase()} `,
        f3Name: " Dredd ",
        firstName: "Joe",
        lastName: "Law",
        phone: "555-0101",
        avatarUrl: "https://example.com/a.png",
        homeRegionId: orgs.region.id,
        meta: { battle_buddy: 7, brought_by: 8 },
      });

      const rows = await usersWith(email);
      expect(rows).toHaveLength(1);
      expect(result).toEqual({ userId: rows[0]!.id, created: true });
      expect(rows[0]).toMatchObject({
        email,
        f3Name: "Dredd",
        firstName: "Joe",
        lastName: "Law",
        phone: "555-0101",
        avatarUrl: "https://example.com/a.png",
        homeRegionId: orgs.region.id,
        meta: { battle_buddy: 7, brought_by: 8 },
        emailVerified: null,
        isEmailVerified: false,
        status: "active",
      });
    });

    it("stores omitted, blank and null details as null", async () => {
      const email = newEmail();

      await findOrCreate({ email, f3Name: "  ", phone: null });

      expect((await usersWith(email))[0]).toMatchObject({
        f3Name: null,
        firstName: null,
        lastName: null,
        phone: null,
        avatarUrl: null,
        homeRegionId: null,
        meta: null,
      });
    });

    it("returns an existing user and leaves every column unchanged", async () => {
      const email = newEmail();
      const before = await createExisting(email);

      const result = await findOrCreate({
        email: email.toUpperCase(),
        f3Name: "Changed",
        firstName: "Changed",
        lastName: "Changed",
        phone: "555-9999",
        avatarUrl: "https://example.com/changed.png",
        homeRegionId: MISSING_ID,
        meta: { battle_buddy: 99 },
      });

      expect(result).toEqual({ userId: before.id, created: false });
      expect(await usersWith(email)).toEqual([before]);
    });

    it("finds a user whose stored email has capital letters", async () => {
      const email = newEmail();
      const before = await createExisting(email.toUpperCase());

      expect(await findOrCreate({ email })).toEqual({
        userId: before.id,
        created: false,
      });
      expect(await usersWith(email)).toEqual([before]);
    });

    it("returns CONFLICT and stores nothing when the home region moves meanwhile", async () => {
      const email = newEmail();
      const newArea = await tree.create({
        orgType: "area",
        parentId: orgs.sector.id,
      });
      let outcome: Promise<unknown> | undefined;

      await db.transaction(async (mover) => {
        await mover
          .update(schema.orgs)
          .set({ parentId: newArea.id })
          .where(eq(schema.orgs.id, orgs.region.id));
        outcome = findOrCreate({ email, homeRegionId: orgs.region.id }).catch(
          (error: unknown) => error,
        );
        await waitForBlockedBy(mover);
      });

      expect(await outcome).toMatchObject({ code: "CONFLICT" });
      expect(await usersWith(email)).toEqual([]);
    });

    it("returns the user another transaction is creating with the same email", async () => {
      const email = newEmail();

      const { holderId, result } = await whileEmailIsBeingInserted(email, () =>
        findOrCreate({ email, f3Name: "Loser" }),
      );

      expect(result).toEqual({ userId: holderId, created: false });
      expect(await usersWith(email)).toMatchObject([
        { id: holderId, f3Name: "Winner" },
      ]);
    });

    it("creates one user for concurrent calls", async () => {
      const email = newEmail();

      const results = await Promise.all(
        Array.from({ length: 5 }, () => findOrCreate({ email })),
      );

      const rows = await usersWith(email);
      expect(rows).toHaveLength(1);
      expect(results.map(({ userId }) => userId)).toEqual(
        Array.from({ length: 5 }, () => rows[0]!.id),
      );
      expect(results.filter(({ created }) => created)).toHaveLength(1);
    });

    it("stores no home region when it isn't an active region with active ancestors", async () => {
      const inactive = await tree.create({
        orgType: "region",
        parentId: orgs.area.id,
        isActive: false,
      });
      const closedArea = await tree.create({
        orgType: "area",
        parentId: orgs.sector.id,
        isActive: false,
      });
      const underClosedArea = await tree.create({
        orgType: "region",
        parentId: closedArea.id,
      });

      for (const homeRegionId of [
        inactive.id,
        underClosedArea.id,
        orgs.ao.id,
      ]) {
        const email = newEmail();
        const { created } = await findOrCreate({ email, homeRegionId });
        expect(created).toBe(true);
        expect((await usersWith(email))[0]!.homeRegionId).toBeNull();
      }
    });

    it("refuses a home region that doesn't exist and stores nothing", async () => {
      const email = newEmail();

      await expect(
        findOrCreate({ email, homeRegionId: MISSING_ID }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await usersWith(email)).toEqual([]);
    });

    it("refuses reserved Strava metadata and stores nothing", async () => {
      const email = newEmail();

      await expect(
        findOrCreate({ email, meta: { strava_access_token: "x" } }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(await usersWith(email)).toEqual([]);
    });

    it.each(["", "no-at-sign", "two words@example.com", "a@b@example.com"])(
      "refuses the email %j",
      async (email) => {
        await expect(findOrCreate({ email })).rejects.toMatchObject({
          code: "BAD_REQUEST",
        });
      },
    );

    it("accepts every email character a mailbox may use", async () => {
      const email = `o'brien&sons/${newEmail()}`;
      emails.push(email);

      const { userId } = await findOrCreate({ email });

      expect(await usersWith(email)).toMatchObject([{ id: userId }]);
    });

    it("refuses a caller without the permission on the nation and stores nothing", async () => {
      const email = newEmail();
      for (const session of [
        null,
        createEditorSession({ orgId: orgs.region.id, orgName: "Region" }),
      ]) {
        await mockAuthWithSession(session);
        await expect(
          findOrCreate({ email, homeRegionId: orgs.region.id }),
        ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
        await expect(findOrCreateMany([{ email }])).rejects.toMatchObject({
          code: "UNAUTHORIZED",
        });
      }
      expect(await usersWith(email)).toEqual([]);
    });

    it("lets an editor of the nation create a user", async () => {
      await mockAuthWithSession(
        createEditorSession({ orgId: nationId, orgName: "Test Nation" }),
      );
      const email = newEmail();

      const { userId } = await findOrCreate({ email });

      expect(await usersWith(email)).toMatchObject([{ id: userId }]);
    });
  });

  describe("user.findOrCreateMany", () => {
    it("answers in request order, creating only the missing users", async () => {
      const existing = await createExisting(newEmail());
      const [first, last] = [`z-${newEmail()}`, `a-${newEmail()}`];
      emails.push(first, last);

      const { users } = await findOrCreateMany([
        { email: first, f3Name: "Zed", homeRegionId: orgs.region.id },
        { email: existing.email.toUpperCase(), f3Name: "Changed" },
        { email: last, f3Name: "Ace" },
      ]);

      const [zed] = await usersWith(first);
      const [ace] = await usersWith(last);
      expect(users).toEqual([
        { userId: zed!.id, created: true },
        { userId: existing.id, created: false },
        { userId: ace!.id, created: true },
      ]);
      expect(zed).toMatchObject({
        f3Name: "Zed",
        homeRegionId: orgs.region.id,
      });
      expect(ace).toMatchObject({ f3Name: "Ace", homeRegionId: null });
      expect(await usersWith(existing.email)).toEqual([existing]);
    });

    it("creates one user, from the first entry, for an email listed twice", async () => {
      const email = newEmail();

      const { users } = await findOrCreateMany([
        { email, f3Name: "First" },
        { email: email.toUpperCase(), f3Name: "Second" },
      ]);

      const rows = await usersWith(email);
      expect(rows).toMatchObject([{ f3Name: "First" }]);
      expect(users).toEqual([
        { userId: rows[0]!.id, created: true },
        { userId: rows[0]!.id, created: false },
      ]);
    });

    it("returns users another transaction is creating", async () => {
      const [contested, other] = [newEmail(), newEmail()];

      const { holderId, result } = await whileEmailIsBeingInserted(
        contested,
        () => findOrCreateMany([{ email: other }, { email: contested }]),
      );

      const [created] = await usersWith(other);
      expect(result.users).toEqual([
        { userId: created!.id, created: true },
        { userId: holderId, created: false },
      ]);
    });

    it("refuses an email merged into another account, and stores nobody", async () => {
      const [retired, other] = [newEmail(), newEmail()];
      const kept = await createExisting(newEmail());
      await db.execute(
        sql`INSERT INTO retired_emails (email, retired_into_user_id) VALUES (${retired}, ${kept.id})`,
      );
      try {
        const refusal = {
          code: "BAD_REQUEST",
          message: "An email was merged into another account",
          data: { reason: "email_retired" },
        };
        await expect(
          findOrCreate({ email: retired.toUpperCase() }),
        ).rejects.toMatchObject(refusal);
        await expect(
          findOrCreateMany([{ email: other }, { email: retired }]),
        ).rejects.toMatchObject(refusal);

        expect(await usersWith(retired)).toEqual([]);
        expect(await usersWith(other)).toEqual([]);
        expect(vi.mocked(logError)).not.toHaveBeenCalled();
      } finally {
        await db.execute(
          sql`DELETE FROM retired_emails WHERE email = ${retired}`,
        );
      }
    });

    it("stores nobody when one entry is refused", async () => {
      const email = newEmail();
      for (const [refused, code] of [
        [{ email: newEmail(), homeRegionId: MISSING_ID }, "NOT_FOUND"],
        [{ email: newEmail(), meta: { strava_id: 1 } }, "BAD_REQUEST"],
        [{ email: "not-an-email" }, "BAD_REQUEST"],
      ] as const)
        await expect(
          findOrCreateMany([{ email }, refused]),
        ).rejects.toMatchObject({ code });
      expect(await usersWith(email)).toEqual([]);
    });

    it("takes 500 users and refuses 501 without storing any", async () => {
      const prefix = `bulk-${uniqueId()}`.toLowerCase();
      const entries = Array.from({ length: 501 }, (_, i) => ({
        email: `${prefix}-${i}@example.com`,
      }));
      const stored = () =>
        db.$count(
          schema.users,
          sql`${schema.users.email}::text LIKE ${`${prefix}-%`}`,
        );
      try {
        await expect(findOrCreateMany(entries)).rejects.toMatchObject({
          code: "PAYLOAD_TOO_LARGE",
        });
        expect(await stored()).toBe(0);

        const { users } = await findOrCreateMany(entries.slice(0, 500));
        expect(new Set(users.map(({ userId }) => userId)).size).toBe(500);
        expect(await stored()).toBe(500);
      } finally {
        await db
          .delete(schema.users)
          .where(sql`${schema.users.email}::text LIKE ${`${prefix}-%`}`);
      }
    });

    it("returns CONFLICT when a deadlock stops the save", async () => {
      const id = uniqueId().toLowerCase();
      const [first, second] = [`a-${id}@example.com`, `b-${id}@example.com`];
      emails.push(first, second);
      let outcome: Promise<unknown> | undefined;

      await db.transaction(async (holder) => {
        await holder.insert(schema.users).values({ email: second });
        // Handled here so the rejection can't surface before it is asserted.
        outcome = findOrCreateMany([{ email: first }, { email: second }]).catch(
          (error: unknown) => error,
        );
        await waitForBlockedBy(holder);
        // Only the call may be cancelled as the deadlock's victim.
        await holder.execute(sql`SET LOCAL deadlock_timeout = '30s'`);
        await holder.insert(schema.users).values({ email: first });
      });

      expect(await outcome).toMatchObject({ code: "CONFLICT" });
      expect(await usersWith(first)).toHaveLength(1);
      expect(await usersWith(second)).toHaveLength(1);
    });

    it("waits for overlapping emails in one order, whatever order they are sent in", async () => {
      const id = uniqueId().toLowerCase();
      const [first, second] = [`a-${id}@example.com`, `b-${id}@example.com`];
      emails.push(first, second);
      let running: ReturnType<typeof findOrCreateMany> | undefined;

      const held = await db.transaction(async (holder) => {
        const insert = async (email: string) => {
          const [user] = await holder
            .insert(schema.users)
            .values({ email })
            .returning({ id: schema.users.id });
          return user!.id;
        };
        const firstId = await insert(first);
        running = findOrCreateMany([{ email: second }, { email: first }]);
        // The assertion below reports a rejection.
        running.catch(() => undefined);
        await waitForBlockedBy(holder);
        // Deadlocks if the call has already inserted this email.
        return { firstId, secondId: await insert(second) };
      });

      expect(await running!).toEqual({
        users: [
          { userId: held.secondId, created: false },
          { userId: held.firstId, created: false },
        ],
      });
    });

    it.each(["40P01", "55P03"])(
      "returns CONFLICT and logs the code for database error %s",
      async (code) => {
        const spy = vi
          .spyOn(globalThis.db!, "transaction")
          .mockRejectedValueOnce(
            new Error("query failed", {
              cause: Object.assign(new Error("lock"), { code }),
            }),
          );
        try {
          await expect(
            findOrCreateMany([{ email: newEmail() }]),
          ).rejects.toMatchObject({ code: "CONFLICT" });
        } finally {
          spy.mockRestore();
        }
        expect(vi.mocked(logError).mock.calls).toEqual([
          [
            "api.user.find_or_create_failed",
            { count: 1, code, errorClass: "Error" },
          ],
        ]);
      },
    );

    it.each([
      [
        "an error",
        (email: string) => new Error(`failed for ${email}`),
        "Error",
      ],
      ["a non-error", (email: string) => `failed for ${email}`, "unknown"],
    ])(
      "hides the details when the database fails with %s",
      async (_label, failure, errorClass) => {
        const email = newEmail();
        const spy = vi
          .spyOn(globalThis.db!, "transaction")
          .mockRejectedValueOnce(failure(email));
        try {
          await expect(findOrCreateMany([{ email }])).rejects.toMatchObject({
            code: "INTERNAL_SERVER_ERROR",
            message: "Unable to save users",
          });
        } finally {
          spy.mockRestore();
        }
        expect(vi.mocked(logError).mock.calls).toEqual([
          [
            "api.user.find_or_create_failed",
            { count: 1, code: undefined, errorClass },
          ],
        ]);
        expect(await usersWith(email)).toEqual([]);
      },
    );

    it("answers an empty list with an empty list", async () => {
      expect(await findOrCreateMany([])).toEqual({ users: [] });
    });
  });
});
