import { PGlite } from "@electric-sql/pglite";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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
  const asMigrator = async () => {
    await db.exec("SET ROLE migrator");
    const gaps = await readOwnershipGaps(ro);
    await db.exec("RESET ROLE");
    return gaps;
  };

  it("passes when there is no codex schema", async () => {
    expect(await asMigrator()).toMatchObject({ n: 0, missing: "" });
  });

  it("reports codex objects the login cannot own", async () => {
    await db.exec(`
      CREATE SCHEMA codex AUTHORIZATION app_codex;
      CREATE TABLE codex.entries (id text);
      ALTER TABLE codex.entries OWNER TO app_codex;
    `);
    expect(await asMigrator()).toMatchObject({ n: 1, owners: "app_codex" });
  });

  it("passes once the login is a member of the owner role", async () => {
    await db.exec("GRANT app_codex TO migrator");
    expect(await asMigrator()).toMatchObject({ n: 0, missing: "" });
  });
});
