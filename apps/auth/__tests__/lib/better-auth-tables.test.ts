import { getTableName } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import * as tables from "../../src/lib/better-auth-tables";

const all = Object.values(tables) as PgTable[];

describe("the AUTH_USE_BETTER_AUTH table definitions", () => {
  it("defines the twelve better_auth_* tables in the auth schema", () => {
    expect(all).toHaveLength(12);
    for (const table of all) {
      const config = getTableConfig(table);
      expect(config.schema).toBe("auth");
      expect(config.name).toMatch(/^better_auth_/);
    }
  });

  it("points every foreign key at another better_auth_* table or users", () => {
    const targets = all.flatMap((table) =>
      getTableConfig(table).foreignKeys.map((fk) =>
        getTableName(fk.reference().foreignTable),
      ),
    );
    expect(targets.length).toBeGreaterThan(0);
    for (const target of targets) {
      expect(target).toMatch(/^(better_auth_\w+|users)$/);
    }
    expect(targets).toContain("users");
  });

  it("keeps the user row's id a canonical integer tied to users.id", () => {
    const config = getTableConfig(tables.betterAuthUser);
    expect(config.checks.map((check) => check.name)).toEqual([
      "better_auth_user_id_is_canonical_integer",
    ]);
    expect(
      config.uniqueConstraints.map((constraint) => constraint.name).sort(),
    ).toEqual([
      "better_auth_user_email_key",
      "better_auth_user_f3_user_id_key",
    ]);
  });
});
