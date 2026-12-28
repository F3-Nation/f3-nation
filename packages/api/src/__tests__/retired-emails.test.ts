import { eq, RETIRED_EMAIL_SQLSTATE, schema, sql } from "@acme/db";
import type { AppDb } from "@acme/db/client";
import { describe, expect, it } from "vitest";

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
    ["a blank reason", sql`'  '`],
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

  it.each([
    ["wrong_code_count", sql`wrong_code_count = -1`],
    ["code_complete", sql`code_hash = 'hash'`],
    ["override_complete", sql`override_at = now()`],
    [
      "override_complete",
      sql`override_at = now(), override_hold_until = now(), override_reason = ' '`,
    ],
    ["override_hold", sql`status = 'override_hold'`],
    ["decline_cleared_complete", sql`decline_cleared_at = now()`],
    [
      "decline_cleared_complete",
      sql`decline_cleared_at = now(), decline_cleared_reason = ' '`,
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
