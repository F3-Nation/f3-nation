import {
  authSchema,
  eq,
  like,
  RETIRED_EMAIL_SQLSTATE,
  schema,
  sql,
} from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { getPgError } from "../lib/user";
import { db } from "./test-utils";

// AC-21 and AC-23 of docs/specs/account-merge.md, at the database: the trigger
// on users refuses an email that was merged away, whichever app writes it.
type Tx = Parameters<Parameters<AppDb["transaction"]>[0]>[0];
const rollback = new Error("rollback retired email fixture");

async function fixture(run: (tx: Tx) => Promise<void>) {
  try {
    await db.transaction(async (tx) => {
      await run(tx);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

// A savepoint, so the refused write leaves the outer fixture usable.
async function refusal(tx: Tx, write: (inner: Tx) => Promise<unknown>) {
  try {
    await tx.transaction(async (inner) => {
      await write(inner);
    });
  } catch (error) {
    return getPgError(error);
  }
  return undefined;
}

async function insertUser(tx: Tx, email: string) {
  const [user] = await tx
    .insert(schema.users)
    .values({ email })
    .returning({ id: schema.users.id });
  if (!user) throw new Error("insert returned no row");
  return user.id;
}

async function retire(tx: Tx, email: string, keptUserId: number) {
  await tx.execute(sql`
    INSERT INTO retired_emails (email, retired_into_user_id)
    VALUES (${email}, ${keptUserId})`);
}

async function usersWithEmail(tx: Tx, email: string) {
  const rows = await tx
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(eq(schema.users.email, email));
  return rows.length;
}

describe("retired emails", () => {
  it("refuses a new user with a retired email, in any letter case", async () => {
    await fixture(async (tx) => {
      const kept = await insertUser(tx, "kept-insert@example.test");
      await retire(tx, "old-insert@example.test", kept);

      const error = await refusal(tx, (inner) =>
        insertUser(inner, "Old-Insert@Example.test"),
      );

      expect(error?.code).toBe(RETIRED_EMAIL_SQLSTATE);
      expect(await usersWithEmail(tx, "old-insert@example.test")).toBe(0);
    });
  });

  it("refuses changing a user's email to a retired one", async () => {
    await fixture(async (tx) => {
      const kept = await insertUser(tx, "kept-update@example.test");
      const other = await insertUser(tx, "other-update@example.test");
      await retire(tx, "old-update@example.test", kept);

      const error = await refusal(tx, (inner) =>
        inner
          .update(schema.users)
          .set({ email: "old-update@example.test" })
          .where(eq(schema.users.id, other)),
      );

      expect(error?.code).toBe(RETIRED_EMAIL_SQLSTATE);
      const [row] = await tx
        .select({ email: schema.users.email })
        .from(schema.users)
        .where(eq(schema.users.id, other));
      expect(row?.email).toBe("other-update@example.test");
    });
  });

  it("stores a user's email without the spaces around it", async () => {
    await fixture(async (tx) => {
      const user = await insertUser(tx, " New-Trim@example.test ");
      const email = async () => {
        const [row] = await tx
          .select({ email: schema.users.email })
          .from(schema.users)
          .where(eq(schema.users.id, user));
        return row?.email;
      };
      expect(await email()).toBe("New-Trim@example.test");

      await tx
        .update(schema.users)
        .set({ email: " changed-trim@example.test " })
        .where(eq(schema.users.id, user));
      expect(await email()).toBe("changed-trim@example.test");
    });
  });

  it("refuses a retired email with spaces around it", async () => {
    await fixture(async (tx) => {
      const kept = await insertUser(tx, "kept-padded@example.test");
      const other = await insertUser(tx, "other-padded@example.test");
      await tx.insert(authSchema.betterAuthUser).values({
        id: String(other),
        name: "Other",
        email: "other-padded@example.test",
      });
      await retire(tx, "old-padded@example.test", kept);
      const padded = "  Old-Padded@Example.test ";

      const updated = await refusal(tx, (inner) =>
        inner
          .update(schema.users)
          .set({ email: padded })
          .where(eq(schema.users.id, other)),
      );
      const inserted = await refusal(tx, (inner) => insertUser(inner, padded));

      expect(updated?.code).toBe(RETIRED_EMAIL_SQLSTATE);
      expect(inserted?.code).toBe(RETIRED_EMAIL_SQLSTATE);
      expect(await usersWithEmail(tx, "old-padded@example.test")).toBe(0);
      expect(await usersWithEmail(tx, "other-padded@example.test")).toBe(1);
      const [signIn] = await tx
        .select({ email: authSchema.betterAuthUser.email })
        .from(authSchema.betterAuthUser)
        .where(eq(authSchema.betterAuthUser.f3UserId, other));
      expect(signIn?.email).toBe("other-padded@example.test");
    });
  });

  it("refuses to retire an email with spaces around it", async () => {
    await fixture(async (tx) => {
      const kept = await insertUser(tx, "kept-key@example.test");

      const error = await refusal(tx, (inner) =>
        retire(inner, " old-key@example.test ", kept),
      );

      expect(error).toMatchObject({
        code: "23514",
        constraint_name: "retired_emails_email_trimmed",
      });
    });
  });

  it("names no email in the refusal", async () => {
    await fixture(async (tx) => {
      const kept = await insertUser(tx, "kept-message@example.test");
      await retire(tx, "old-message@example.test", kept);

      const error = await refusal(tx, (inner) =>
        insertUser(inner, "old-message@example.test"),
      );

      expect(error?.code).toBe(RETIRED_EMAIL_SQLSTATE);
      // postgres.js keeps `message` non-enumerable, so JSON alone misses it.
      const message = (error as Error | undefined)?.message ?? "";
      expect(message).toContain("merged into another account");
      expect(message).not.toContain("old-message");
      expect(JSON.stringify(error)).not.toContain("old-message");
    });
  });

  it("allows an email whose retirement was lifted", async () => {
    await fixture(async (tx) => {
      const kept = await insertUser(tx, "kept-lifted@example.test");
      const admin = await insertUser(tx, "admin-lifted@example.test");
      await retire(tx, "old-lifted@example.test", kept);
      await tx.execute(sql`
        UPDATE retired_emails
        SET lifted_by_user_id = ${admin}, lifted_at = timezone('utc', now()),
          lift_reason = 'The PAX asked to use it again'
        WHERE email = 'old-lifted@example.test'`);

      await insertUser(tx, "old-lifted@example.test");

      expect(await usersWithEmail(tx, "old-lifted@example.test")).toBe(1);
    });
  });

  it("lets a user who holds a retired email change anything else", async () => {
    await fixture(async (tx) => {
      const kept = await insertUser(tx, "kept-other@example.test");
      const holder = await insertUser(tx, "holder@example.test");
      await retire(tx, "holder@example.test", kept);

      await tx
        .update(schema.users)
        .set({ f3Name: "Renamed", email: "Holder@example.test" })
        .where(eq(schema.users.id, holder));

      const [row] = await tx
        .select({ f3Name: schema.users.f3Name, email: schema.users.email })
        .from(schema.users)
        .where(eq(schema.users.id, holder));
      expect(row).toEqual({ f3Name: "Renamed", email: "Holder@example.test" });
    });
  });

  // Commits its rows, because the second connection has to see them.
  it.each([
    ["insert", "", "commits"],
    ["email change", "", "commits"],
    ["insert", " ", "commits"],
    ["email change", " ", "commits"],
    ["insert", " ", "rolls back"],
    ["email change", " ", "rolls back"],
  ])(
    "makes an %s with padding '%s' wait until the merge %s",
    async (write, padding, outcome) => {
      const suffix = randomUUID();
      const old = `old-race-${suffix}@example.test`;
      const written = `${padding}${old.toUpperCase()}${padding}`;
      const [kept, other] = await db
        .insert(schema.users)
        .values([
          { email: `kept-race-${suffix}@example.test` },
          { email: `other-race-${suffix}@example.test` },
        ])
        .returning({ id: schema.users.id });
      if (!kept || !other) throw new Error("insert returned no rows");
      await db.insert(schema.users).values({ email: old });

      try {
        let waiting: Promise<unknown> | undefined;
        const merge = db.transaction(async (tx) => {
          await retire(tx, old, kept.id);
          await tx.delete(schema.users).where(eq(schema.users.email, old));
          const attempt =
            write === "insert"
              ? db.insert(schema.users).values({ email: written })
              : db
                  .update(schema.users)
                  .set({ email: written })
                  .where(eq(schema.users.id, other.id));
          waiting = attempt.then(
            () => undefined,
            (error: unknown) => getPgError(error),
          );
          // Commit only once the other connection is blocked by this one.
          await vi.waitFor(async () => {
            const [row] = await tx.execute<{ blocked: number }>(sql`
              SELECT count(*)::int AS blocked FROM pg_locks
              WHERE NOT granted
                AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`);
            expect(row?.blocked).toBeGreaterThan(0);
          }, 4000);
          if (outcome === "rolls back") throw rollback;
        });
        const storedUsers = () =>
          db
            .select({ email: sql<string>`${schema.users.email}::text` })
            .from(schema.users)
            .where(like(schema.users.email, `%old-race-${suffix}%`));

        if (outcome === "commits") {
          await merge;
          expect(await waiting).toMatchObject({ code: RETIRED_EMAIL_SQLSTATE });
          expect(await storedUsers()).toEqual([]);
        } else {
          // The old account is still there, so its email is still taken.
          await expect(merge).rejects.toBe(rollback);
          expect(await waiting).toMatchObject({ code: "23505" });
          expect(await storedUsers()).toEqual([{ email: old }]);
        }
      } finally {
        await db.execute(sql`DELETE FROM retired_emails WHERE email = ${old}`);
        await db
          .delete(schema.users)
          .where(like(schema.users.email, `%${suffix}@example.test%`));
      }
    },
  );

  it("applies to a role that cannot read retired_emails", async () => {
    await fixture(async (tx) => {
      const kept = await insertUser(tx, "kept-role@example.test");
      await retire(tx, "old-role@example.test", kept);
      await tx.execute(sql`CREATE ROLE retired_email_test_writer NOLOGIN`);
      await tx.execute(
        sql`GRANT USAGE ON SCHEMA public TO retired_email_test_writer`,
      );
      await tx.execute(
        sql`GRANT SELECT, INSERT, UPDATE ON users TO retired_email_test_writer`,
      );
      await tx.execute(
        sql`GRANT USAGE ON SEQUENCE users_id_seq TO retired_email_test_writer`,
      );
      await tx.execute(sql`SET LOCAL ROLE retired_email_test_writer`);

      const denied = await refusal(tx, (inner) =>
        inner.execute(sql`SELECT 1 FROM retired_emails`),
      );
      const refused = await refusal(tx, (inner) =>
        insertUser(inner, "old-role@example.test"),
      );
      await insertUser(tx, "new-role@example.test");

      expect(denied?.code).toBe("42501");
      expect(refused?.code).toBe(RETIRED_EMAIL_SQLSTATE);
      expect(await usersWithEmail(tx, "new-role@example.test")).toBe(1);
    });
  });

  it.each([
    ["no reason", sql`NULL`],
    ["a reason of only whitespace", sql`E' \\n\\t'`],
  ])("refuses a lift with %s", async (_name, reason) => {
    await fixture(async (tx) => {
      const kept = await insertUser(tx, "kept-reason@example.test");
      await retire(tx, "old-reason@example.test", kept);

      const error = await refusal(tx, (inner) =>
        inner.execute(sql`
          UPDATE retired_emails
          SET lifted_at = timezone('utc', now()), lift_reason = ${reason}
          WHERE email = 'old-reason@example.test'`),
      );

      expect(error).toMatchObject({
        code: "23514",
        constraint_name: "retired_emails_lift_complete",
      });
    });
  });
});

describe("admin actions on merges", () => {
  // Each records an action on the one row the fixture creates.
  const actions = [
    [
      "a lifted email",
      "retired_emails_lift_admin_update",
      (admin: number | null) => sql`
        UPDATE retired_emails
        SET lifted_at = now(), lift_reason = 'asked', lifted_by_user_id = ${admin}
        WHERE email = 'old-admin@example.test'`,
      sql`SELECT lifted_by_user_id AS admin, lift_reason AS reason
        FROM retired_emails WHERE email = 'old-admin@example.test'`,
      sql`UPDATE retired_emails SET lift_reason = 'rewritten'
        WHERE email = 'old-admin@example.test'`,
    ],
    [
      "an override",
      "account_merge_emails_override_admin_update",
      (admin: number | null) => sql`
        UPDATE account_merge_request_emails
        SET override_at = now(), override_hold_until = now(),
          override_reason = 'asked', override_by_user_id = ${admin}
        WHERE old_email = 'old-admin@example.test'`,
      sql`SELECT override_by_user_id AS admin, override_reason AS reason
        FROM account_merge_request_emails WHERE old_email = 'old-admin@example.test'`,
      sql`UPDATE account_merge_request_emails SET override_reason = 'rewritten'
        WHERE old_email = 'old-admin@example.test'`,
    ],
    [
      "a cleared decline",
      "account_merge_emails_decline_cleared_admin_update",
      (admin: number | null) => sql`
        UPDATE account_merge_request_emails
        SET decline_cleared_at = now(), decline_cleared_reason = 'asked',
          decline_cleared_by_user_id = ${admin}
        WHERE old_email = 'old-admin@example.test'`,
      sql`SELECT decline_cleared_by_user_id AS admin, decline_cleared_reason AS reason
        FROM account_merge_request_emails WHERE old_email = 'old-admin@example.test'`,
      sql`UPDATE account_merge_request_emails SET decline_cleared_reason = 'rewritten'
        WHERE old_email = 'old-admin@example.test'`,
    ],
  ] as const;

  const seed = async (tx: Tx) => {
    const kept = await insertUser(tx, "kept-admin@example.test");
    await retire(tx, "old-admin@example.test", kept);
    await tx.execute(sql`
      WITH request AS (
        INSERT INTO account_merge_requests (kept_user_id, expires_at)
        VALUES (${kept}, now()) RETURNING id
      )
      INSERT INTO account_merge_request_emails (request_id, old_email)
      SELECT id, 'old-admin@example.test' FROM request`);
    return kept;
  };

  it.each(actions)(
    "refuses %s that names no admin",
    async (_name, constraint, record) => {
      await fixture(async (tx) => {
        await seed(tx);

        const error = await refusal(tx, (inner) => inner.execute(record(null)));

        expect(error).toMatchObject({
          code: "23514",
          constraint_name: constraint,
        });
      });
    },
  );

  it.each(actions)(
    "keeps %s when the admin's account is deleted",
    async (_name, constraint, record, read, edit) => {
      await fixture(async (tx) => {
        await seed(tx);
        const admin = await insertUser(tx, "admin-deleted@example.test");
        await tx.execute(record(admin));
        expect(await tx.execute(read)).toEqual([{ admin, reason: "asked" }]);

        await tx.delete(schema.users).where(eq(schema.users.id, admin));

        expect(await tx.execute(read)).toEqual([
          { admin: null, reason: "asked" },
        ]);

        // Editing the action afterwards needs an admin again.
        const edited = await refusal(tx, (inner) => inner.execute(edit));
        expect(edited).toMatchObject({
          code: "23514",
          constraint_name: constraint,
        });
      });
    },
  );

  it("refuses rows inserted with an action that names no admin", async () => {
    await fixture(async (tx) => {
      const kept = await seed(tx);
      const inserts = {
        retired_emails_lift_admin_insert: sql`
          INSERT INTO retired_emails (email, retired_into_user_id, lifted_at, lift_reason)
          VALUES ('second-admin@example.test', ${kept}, now(), 'asked')`,
        account_merge_emails_override_admin_insert: sql`
          INSERT INTO account_merge_request_emails
            (request_id, old_email, override_at, override_hold_until, override_reason)
          SELECT id, 'second-admin@example.test', now(), now(), 'asked'
          FROM account_merge_requests WHERE kept_user_id = ${kept}`,
        account_merge_emails_decline_cleared_admin_insert: sql`
          INSERT INTO account_merge_request_emails
            (request_id, old_email, decline_cleared_at, decline_cleared_reason)
          SELECT id, 'second-admin@example.test', now(), 'asked'
          FROM account_merge_requests WHERE kept_user_id = ${kept}`,
      };
      for (const [constraint, insert] of Object.entries(inserts)) {
        const error = await refusal(tx, (inner) => inner.execute(insert));
        expect(error).toMatchObject({
          code: "23514",
          constraint_name: constraint,
        });
      }
    });
  });
});

describe("account merge requests", () => {
  const openRequest = async (tx: Tx, keptUserId: number) => {
    const [row] = await tx.execute<{ id: number }>(sql`
      INSERT INTO account_merge_requests (kept_user_id, expires_at)
      VALUES (${keptUserId}, timezone('utc', now()) + interval '14 days')
      RETURNING id`);
    if (!row) throw new Error("insert returned no row");
    return row.id;
  };

  it("allows one open request per user, and a new one once it is closed", async () => {
    await fixture(async (tx) => {
      const kept = await insertUser(tx, "kept-open@example.test");
      const first = await openRequest(tx, kept);

      const error = await refusal(tx, (inner) => openRequest(inner, kept));
      expect(error).toMatchObject({
        code: "23505",
        constraint_name: "account_merge_requests_one_open_per_user",
      });

      await tx.execute(sql`
        UPDATE account_merge_requests SET status = 'cancelled'
        WHERE id = ${first}`);
      expect(await openRequest(tx, kept)).not.toBe(first);
    });
  });

  it("allows an old email once per request, in any letter case or padding", async () => {
    await fixture(async (tx) => {
      const first = await openRequest(
        tx,
        await insertUser(tx, "kept-once-1@example.test"),
      );
      const second = await openRequest(
        tx,
        await insertUser(tx, "kept-once-2@example.test"),
      );
      const add = (on: Tx, request: number, email: string) =>
        on.execute(sql`
          INSERT INTO account_merge_request_emails (request_id, old_email)
          VALUES (${request}, ${email})`);
      await add(tx, first, "old-once@example.test");

      const error = await refusal(tx, (inner) =>
        add(inner, first, "Old-Once@example.test"),
      );
      expect(error).toMatchObject({
        code: "23505",
        constraint_name: "account_merge_request_emails_request_email_key",
      });

      const padded = await refusal(tx, (inner) =>
        add(inner, first, " old-once@example.test "),
      );
      expect(padded).toMatchObject({
        code: "23514",
        constraint_name: "account_merge_request_emails_old_email_trimmed",
      });

      await add(tx, second, "old-once@example.test");
      const rows = await tx.execute(sql`
        SELECT request_id, old_email FROM account_merge_request_emails
        WHERE request_id IN (${first}, ${second}) ORDER BY request_id`);
      expect(rows).toEqual([
        { request_id: first, old_email: "old-once@example.test" },
        { request_id: second, old_email: "old-once@example.test" },
      ]);
    });
  });

  it("gives a decline token to one old email only", async () => {
    await fixture(async (tx) => {
      const kept = await insertUser(tx, "kept-token@example.test");
      const request = await openRequest(tx, kept);
      const add = (on: Tx, email: string, hash: string | null) =>
        on.execute(sql`
          INSERT INTO account_merge_request_emails
            (request_id, old_email, decline_token_hash)
          VALUES (${request}, ${email}, ${hash})`);
      await add(tx, "old-token-1@example.test", "hash");

      const error = await refusal(tx, (inner) =>
        add(inner, "old-token-2@example.test", "hash"),
      );
      expect(error).toMatchObject({
        code: "23505",
        constraint_name: "account_merge_request_emails_decline_token_hash_key",
      });

      await add(tx, "old-token-3@example.test", null);
      await add(tx, "old-token-4@example.test", null);
      const [row] = await tx.execute<{ count: number }>(sql`
        SELECT count(*)::int AS count FROM account_merge_request_emails
        WHERE request_id = ${request} AND decline_token_hash IS NULL`);
      expect(row?.count).toBe(2);
    });
  });

  it("keeps the merged email when either account is deleted", async () => {
    await fixture(async (tx) => {
      const kept = await insertUser(tx, "kept-deleted@example.test");
      const old = await insertUser(tx, "old-deleted@example.test");
      const request = await openRequest(tx, kept);
      const [email] = await tx.execute<{ id: number }>(sql`
        INSERT INTO account_merge_request_emails
          (request_id, old_user_id, old_email)
        VALUES (${request}, ${old}, 'old-deleted@example.test')
        RETURNING id`);
      if (!email) throw new Error("insert returned no row");
      await tx.execute(sql`
        INSERT INTO retired_emails (email, retired_into_user_id, request_id)
        VALUES ('old-deleted@example.test', ${kept}, ${request})`);
      const requestEmails = () =>
        tx.execute(sql`
          SELECT id, request_id, old_user_id, old_email
          FROM account_merge_request_emails WHERE id = ${email.id}`);
      const retirement = () =>
        tx.execute(sql`
          SELECT retired_into_user_id, request_id
          FROM retired_emails WHERE email = 'old-deleted@example.test'`);
      const row = {
        id: email.id,
        request_id: request,
        old_email: "old-deleted@example.test",
      };
      expect(await requestEmails()).toEqual([{ ...row, old_user_id: old }]);

      // Deleting the old account keeps the proof that its email was merged.
      await tx.delete(schema.users).where(eq(schema.users.id, old));
      expect(await requestEmails()).toEqual([{ ...row, old_user_id: null }]);
      expect(await retirement()).toEqual([
        { retired_into_user_id: kept, request_id: request },
      ]);

      // Deleting the kept account takes its requests, never the retirement.
      await tx.delete(schema.users).where(eq(schema.users.id, kept));
      expect(await requestEmails()).toEqual([]);
      expect(
        await tx.execute(
          sql`SELECT id FROM account_merge_requests WHERE id = ${request}`,
        ),
      ).toEqual([]);
      expect(await retirement()).toEqual([
        { retired_into_user_id: null, request_id: null },
      ]);
      const error = await refusal(tx, (inner) =>
        insertUser(inner, "old-deleted@example.test"),
      );
      expect(error?.code).toBe(RETIRED_EMAIL_SQLSTATE);
    });
  });

  it("moves updated when a request or one of its emails changes", async () => {
    await fixture(async (tx) => {
      const kept = await insertUser(tx, "kept-updated@example.test");
      const request = await openRequest(tx, kept);
      await tx.execute(sql`
        INSERT INTO account_merge_request_emails (request_id, old_email, updated)
        VALUES (${request}, 'old-updated@example.test', '2020-01-01')`);
      await tx.execute(sql`
        UPDATE account_merge_requests SET status = 'cancelled', updated = '2020-01-01'
        WHERE id = ${request}`);
      await tx.execute(sql`
        UPDATE account_merge_request_emails SET status = 'verified'
        WHERE request_id = ${request}`);

      const [row] = await tx.execute<{ request: boolean; email: boolean }>(sql`
        SELECT r.updated > '2020-01-01' AS request, e.updated > '2020-01-01' AS email
        FROM account_merge_requests r
        JOIN account_merge_request_emails e ON e.request_id = r.id
        WHERE r.id = ${request}`);
      expect(row).toEqual({ request: true, email: true });
    });
  });

  it.each([
    ["wrong_code_count", sql`wrong_code_count = -1`],
    ["code_complete", sql`code_hash = 'hash'`],
    ["override_complete", sql`override_at = now()`],
    [
      "override_complete",
      sql`override_at = now(), override_hold_until = now(), override_reason = E' \\n'`,
    ],
    [
      "override_complete",
      sql`override_at = now(), override_reason = 'asked', override_by_user_id = (
        SELECT kept_user_id FROM account_merge_requests WHERE id = request_id)`,
    ],
    ["override_hold", sql`status = 'override_hold'`],
    ["decline_cleared_complete", sql`decline_cleared_at = now()`],
    [
      "decline_cleared_complete",
      sql`decline_cleared_at = now(), decline_cleared_reason = E' \\n'`,
    ],
  ])("refuses an old email that breaks %s", async (constraint, change) => {
    await fixture(async (tx) => {
      const kept = await insertUser(tx, "kept-check@example.test");
      const request = await openRequest(tx, kept);
      await tx.execute(sql`
        INSERT INTO account_merge_request_emails (request_id, old_email)
        VALUES (${request}, 'old-check@example.test')`);

      const error = await refusal(tx, (inner) =>
        inner.execute(sql`
          UPDATE account_merge_request_emails SET ${change}
          WHERE request_id = ${request}`),
      );

      expect(error).toMatchObject({
        code: "23514",
        constraint_name: `account_merge_request_emails_${constraint}`,
      });
    });
  });
});
