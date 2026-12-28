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

  it("leaves other updates to a user alone", async () => {
    await fixture(async (tx) => {
      const kept = await insertUser(tx, "kept-other@example.test");
      await retire(tx, "old-other@example.test", kept);

      await tx
        .update(schema.users)
        .set({ f3Name: "Renamed" })
        .where(eq(schema.users.id, kept));

      const [row] = await tx
        .select({ f3Name: schema.users.f3Name })
        .from(schema.users)
        .where(eq(schema.users.id, kept));
      expect(row?.f3Name).toBe("Renamed");
    });
  });

  it("refuses a lift without a reason", async () => {
    await fixture(async (tx) => {
      const kept = await insertUser(tx, "kept-reason@example.test");
      await retire(tx, "old-reason@example.test", kept);

      const error = await refusal(tx, (inner) =>
        inner.execute(sql`
          UPDATE retired_emails SET lifted_at = timezone('utc', now())
          WHERE email = 'old-reason@example.test'`),
      );

      expect(error?.code).toBe("23514");
    });
  });
});
