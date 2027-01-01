import { PGlite } from "@electric-sql/pglite";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { readOwnershipGaps } from "./migrate-remote";

// The preflight query takes no parameters, so a tag that joins the template
// is enough to run it as written against a real Postgres.
let db: PGlite;
const ro = (async (strings: TemplateStringsArray) =>
  (await db.query(strings.join(""))).rows) as unknown as postgres.Sql;

beforeAll(async () => {
  db = new PGlite();
  await db.waitReady;
  await db.exec(`
    CREATE ROLE app_codex;
    CREATE ROLE migrator;
    GRANT ALL ON SCHEMA public TO migrator;
    GRANT CREATE ON DATABASE postgres TO migrator;
  `);
}, 60_000);

afterAll(async () => {
  await db.close();
});

describe("readOwnershipGaps and the codex schema", () => {
  const createCodexOwnedByApp = () =>
    db.exec(`
      CREATE SCHEMA codex AUTHORIZATION app_codex;
      CREATE TABLE codex.entries (id text);
      ALTER TABLE codex.entries OWNER TO app_codex;
    `);

  const asMigrator = async () => {
    await db.exec("SET ROLE migrator");
    try {
      return await readOwnershipGaps(ro);
    } finally {
      await db.exec("RESET ROLE");
    }
  };

  beforeEach(async () => {
    await db.exec("RESET ROLE");
    await db.exec("DROP SCHEMA IF EXISTS codex CASCADE");
    await db.exec("REVOKE app_codex FROM migrator");
  });

  it("passes when there is no codex schema", async () => {
    expect(await asMigrator()).toMatchObject({ n: 0, missing: "" });
  });

  it("reports codex objects the login cannot own", async () => {
    await createCodexOwnedByApp();
    expect(await asMigrator()).toMatchObject({
      n: 1,
      owners: "app_codex",
      missing: "codex",
    });
  });

  it("passes once the login is a member of the owner role", async () => {
    await createCodexOwnedByApp();
    await db.exec("GRANT app_codex TO migrator");
    expect(await asMigrator()).toMatchObject({ n: 0, missing: "" });
  });
});

describe("readOwnershipGaps and the identity schema", () => {
  const asMigrator = async () => {
    await db.exec("SET ROLE migrator");
    try {
      return await readOwnershipGaps(ro);
    } finally {
      await db.exec("RESET ROLE");
    }
  };

  beforeEach(async () => {
    await db.exec("RESET ROLE");
    await db.exec("DROP SCHEMA IF EXISTS identity CASCADE");
    await db.exec("DROP SCHEMA IF EXISTS codex CASCADE");
  });

  it("reports identity tables the login cannot own", async () => {
    await db.exec(`
      CREATE ROLE app_auth;
      CREATE SCHEMA identity;
      GRANT ALL ON SCHEMA identity TO migrator;
      CREATE TABLE identity.session (id int);
      ALTER TABLE identity.session OWNER TO app_auth;
    `);
    try {
      expect(await asMigrator()).toMatchObject({ n: 1, owners: "app_auth" });
    } finally {
      await db.exec("DROP SCHEMA identity CASCADE; DROP ROLE app_auth");
    }
  });
});
