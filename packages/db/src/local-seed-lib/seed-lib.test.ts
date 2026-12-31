import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";

import { LOCAL_API_KEYS, LOCAL_OAUTH_CLIENTS } from "./data";
import { resetAllSequences, resetSequences } from "./sequences";
import { POSITIONS } from "./data";
import { seedPositions } from "./positions";
import { seedApiKeys, seedDevUsers, seedOAuthClients } from "./users";

describe("resetAllSequences", () => {
  it("sets each owned sequence and skips columns without one", async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce([
        { seq: "public.orgs_id_seq", table_name: "orgs", column_name: "id" },
        { seq: null, table_name: "orgs", column_name: "name" },
        { seq: "public.users_id_seq", table_name: "users", column_name: "id" },
      ])
      .mockResolvedValue([]);
    await expect(resetAllSequences({ execute } as never)).resolves.toBe(2);
    // One catalog query, then a setval per sequence.
    expect(execute).toHaveBeenCalledTimes(3);
    const setvals = execute.mock.calls
      .slice(1)
      .map(([q]) => new PgDialect().sqlToQuery(q as SQL));
    expect(setvals).toHaveLength(2);
    for (const [q, table] of [
      [setvals[0], "orgs"],
      [setvals[1], "users"],
    ] as const) {
      expect(q?.sql).toMatch(
        new RegExp(
          `setval\\(\\s*\\$1::regclass,\\s*coalesce\\(max\\("id"\\), 1\\),\\s*max\\("id"\\) IS NOT NULL\\s*\\) FROM "${table}"`,
        ),
      );
      expect(q?.params).toEqual([`public.${table}_id_seq`]);
    }
  });
});

describe("seedApiKeys", () => {
  const roleIds = {
    adminId: 1,
    editorId: 2,
    actForUsersId: 9,
    stravaCredentialsId: 8,
  };
  const scoped = LOCAL_API_KEYS.filter((k) => k.regionName);

  // A db whose inserts record the keys they were given.
  const fakeDb = () => {
    const inserted: string[] = [];
    const grants: unknown[] = [];
    const chain = (rows: unknown[]) => {
      const q: Record<string, unknown> = {};
      q.values = (v: { key?: string; roleId?: number }) => {
        if (v.key) inserted.push(v.key);
        if (v.roleId !== undefined) grants.push(v);
        return q;
      };
      q.onConflictDoNothing = () => q;
      q.returning = () => Promise.resolve(rows);
      q.then = (res: (v: unknown) => void) => res(rows);
      return q;
    };
    return {
      inserted,
      grants,
      db: { insert: () => chain([{ id: 7 }]) } as never,
    };
  };

  it("lets only the keys marked actsForUsers act for users, on their org", async () => {
    const { db, grants } = fakeDb();
    await seedApiKeys(db, 1, 1, roleIds, { Boone: 5 });
    const actingKeys = LOCAL_API_KEYS.filter((k) => k.actsForUsers);
    expect(actingKeys.map((k) => k.key)).toEqual(["local-slackbot-key"]);
    expect(
      grants.filter((g) => (g as { roleId: number }).roleId === 9),
    ).toEqual([{ apiKeyId: 7, roleId: 9, orgId: 1 }]);
    expect(
      grants.filter((g) => (g as { roleId: number }).roleId === 8),
    ).toEqual([{ apiKeyId: 7, roleId: 8, orgId: 1 }]);
  });

  it("throws on a missing region by default", async () => {
    const { db } = fakeDb();
    await expect(seedApiKeys(db, 1, 1, roleIds, {})).rejects.toThrow(
      /unknown region/,
    );
  });

  it("skips region-scoped keys without inserting them when asked to", async () => {
    const { db, inserted } = fakeDb();
    const skipped = await seedApiKeys(
      db,
      1,
      1,
      roleIds,
      {},
      { skipMissingRegions: true },
    );
    expect(skipped).toEqual(scoped.map((k) => k.key));
    expect(inserted).not.toContain(scoped[0]?.key);
    expect(inserted).toContain("local-api-key");
  });

  it("seeds region-scoped keys when the region exists", async () => {
    const { db, inserted } = fakeDb();
    const skipped = await seedApiKeys(
      db,
      1,
      1,
      roleIds,
      { Boone: 5 },
      { skipMissingRegions: true },
    );
    expect(skipped).toEqual([]);
    expect(inserted).toContain("local-boone-editor-key");
  });
});

describe("LOCAL_API_KEYS", () => {
  // The staging obfuscator's --preserve-local-seed mode deletes api_keys rows
  // whose key does not match local-% (tooling/scripts/src/obfuscate-db.ts), so
  // a seed key without the prefix is silently dropped on a sandbox refresh and
  // the app configured with it loses its credential.
  it("gives every seed key the local- prefix the obfuscator preserves", () => {
    const unprefixed = LOCAL_API_KEYS.filter(
      (k) => !k.key.startsWith("local-"),
    );
    expect(unprefixed.map((k) => k.key)).toEqual([]);
  });
});

// A drizzle-like fake: every builder step returns the same thenable, and each
// `select()` resolves with the next queued result.
function fakeDb(selectResults: unknown[][] = []) {
  const queue = [...selectResults];
  const inserts: unknown[] = [];
  const conflictUpdates: unknown[] = [];
  const execute = vi.fn().mockResolvedValue([]);
  const chain = (rows: () => unknown[]) => {
    const q: Record<string, unknown> = {};
    for (const step of ["from", "where", "limit", "onConflictDoNothing"]) {
      q[step] = () => q;
    }
    q.onConflictDoUpdate = (c: unknown) => {
      conflictUpdates.push(c);
      return q;
    };
    q.values = (v: unknown) => {
      inserts.push(v);
      return q;
    };
    q.returning = () => Promise.resolve([{ id: 1 }]);
    q.then = (res: (v: unknown) => void) => res(rows());
    return q;
  };
  const db = {
    select: () => chain(() => queue.shift() ?? []),
    insert: () => chain(() => []),
    execute,
  };
  return { db: db as never, inserts, conflictUpdates, execute };
}

describe("seedDevUsers", () => {
  // Every role seedDevUsers seeds, so a test that passes these as existing
  // rows sees no role insert.
  const roles = [
    { id: 1, name: "admin" },
    { id: 2, name: "editor" },
    { id: 3, name: "password_manager" },
    { id: 4, name: "password_reader" },
    { id: 5, name: "act_for_users" },
    { id: 6, name: "strava_credentials" },
    { id: 7, name: "achievement_awards" },
  ];

  it("inserts missing roles, upserts each dev user and attaches roles", async () => {
    const { db, inserts } = fakeDb([
      [],
      roles,
      [{ id: 10 }],
      [{ id: 11 }],
      [{ id: 12 }],
      [{ id: 13 }],
    ]);
    const result = await seedDevUsers(db, 1, { Boone: 5 });
    expect(result).toEqual({
      adminUserId: 10,
      roleIds: {
        adminId: 1,
        editorId: 2,
        actForUsersId: 5,
        stravaCredentialsId: 6,
      },
    });
    // roles, 4 users, and a role link for every user but the role-less one.
    expect(inserts).toHaveLength(1 + 4 + 3);
    expect(inserts[0]).toEqual([
      { name: "editor" },
      { name: "admin" },
      { name: "password_manager" },
      { name: "password_reader" },
      { name: "act_for_users" },
      { name: "strava_credentials" },
      { name: "achievement_awards" },
    ]);
  });

  it("gives a region-scoped dev user no role when its region is missing", async () => {
    const { db, inserts } = fakeDb([
      roles,
      roles,
      [{ id: 10 }],
      [{ id: 11 }],
      [{ id: 12 }],
      [{ id: 13 }],
    ]);
    await seedDevUsers(db, 1);
    // 4 users, and role links for the nation admin and editor only.
    expect(inserts).toHaveLength(4 + 2);
  });

  it("skips role inserts when every role exists and users that can't be read back", async () => {
    const { db, inserts } = fakeDb([roles, roles, [{ id: 10 }], [], [], []]);
    await seedDevUsers(db, 1);
    expect(inserts).toHaveLength(4 + 1);
  });

  it("throws when the roles are missing after the insert", async () => {
    const { db } = fakeDb([[], []]);
    await expect(seedDevUsers(db, 1)).rejects.toThrow(/Roles missing/);
  });

  it("throws when the admin dev user can't be found", async () => {
    const { db } = fakeDb([roles, roles, [], [], [], []]);
    await expect(seedDevUsers(db, 1)).rejects.toThrow(/Admin dev user missing/);
  });
});

describe("seedOAuthClients", () => {
  it("inserts every local OAuth client", async () => {
    const { db, inserts } = fakeDb();
    await seedOAuthClients(db);
    expect(inserts).toHaveLength(LOCAL_OAUTH_CLIENTS.length);
  });

  it("refreshes redirect URIs and origin when a client already exists", async () => {
    const { db, conflictUpdates } = fakeDb();
    await seedOAuthClients(db);
    expect(conflictUpdates).toHaveLength(LOCAL_OAUTH_CLIENTS.length);
    expect(conflictUpdates[0]).toMatchObject({
      set: {
        redirectUris: LOCAL_OAUTH_CLIENTS[0]?.redirectUris,
        allowedOrigin: LOCAL_OAUTH_CLIENTS[0]?.allowedOrigin,
      },
    });
  });
});

describe("resetSequences", () => {
  it("sets a sequence for each table that has rows", async () => {
    const { db, execute } = fakeDb(
      Array.from({ length: 6 }, () => [{ max: 5 }]),
    );
    await resetSequences(db);
    expect(execute).toHaveBeenCalledTimes(6);
  });

  it("leaves sequences alone for empty tables", async () => {
    const { db, execute } = fakeDb(
      Array.from({ length: 6 }, () => [{ max: 0 }]),
    );
    await resetSequences(db);
    expect(execute).not.toHaveBeenCalled();
  });
});

describe("seedPositions", () => {
  // Records every lookup and answers it from the fixtures the test supplies.
  const fakeDb = (
    rowsFor: (
      name: string,
    ) => { id: number; name: string; orgId: number | null }[] = () => [],
  ) => {
    const where: SQL[] = [];
    const inserted: unknown[] = [];
    const deletes: unknown[] = [];
    const updates: unknown[] = [];
    const db = {
      select: () => ({
        from: () => ({
          where: (query: SQL) => {
            where.push(query);
            const { params } = new PgDialect().sqlToQuery(query);
            return Promise.resolve(rowsFor(String(params[0])));
          },
        }),
      }),
      insert: () => ({
        values: (row: unknown) => {
          inserted.push(row);
          return Promise.resolve();
        },
      }),
      delete: () => ({
        where: (row: unknown) => {
          deletes.push(row);
          return Promise.resolve();
        },
      }),
      update: () => ({
        set: () => ({
          where: (row: unknown) => {
            updates.push(row);
            return Promise.resolve();
          },
        }),
      }),
    };
    return { db, where, inserted, deletes, updates };
  };

  it("inserts the global rows and never touches an org's own row", async () => {
    const { db, where, inserted, deletes, updates } = fakeDb();
    await seedPositions(db as never);

    expect(inserted).toHaveLength(POSITIONS.length);
    expect(deletes).toHaveLength(0);
    expect(updates).toHaveLength(0);
    expect(inserted).toEqual(
      POSITIONS.map((position) => ({
        name: position.name,
        description: position.description,
        orgId: null,
        orgType: position.orgType,
        isActive: true,
      })),
    );

    // Every lookup asks for this position by name and requires a global row, so a
    // lookup reusing one name, or an OR that lets a regional row answer for a
    // global one, fails here rather than in production.
    const lookups = where.map((query) => new PgDialect().sqlToQuery(query));
    expect(lookups).toHaveLength(POSITIONS.length);
    lookups.forEach(({ sql, params }, index) => {
      expect(sql).toMatch(
        /"positions"\."name" = \$1 and "positions"\."org_id" is null/,
      );
      expect(params).toEqual([POSITIONS[index]!.name]);
    });
  });

  it("skips only the names that already have a global row", async () => {
    const existing = POSITIONS[0]!;
    const { db, inserted } = fakeDb((name) =>
      name === existing.name ? [{ id: 1, name, orgId: null }] : [],
    );
    await seedPositions(db as never);

    expect(inserted.map((row) => (row as { name: string }).name)).toEqual(
      POSITIONS.slice(1).map((position) => position.name),
    );
  });

  it("keeps a region's own row with a nation position's name out of the way", async () => {
    // Both rows answer the first lookup if the org predicate is dropped, so the
    // fixture has to be named exactly: only the global row may suppress an insert.
    const existing = POSITIONS[1]!;
    const { db, inserted, where } = fakeDb((name) =>
      name === existing.name
        ? [
            { id: 2, name, orgId: 7 },
            { id: 3, name, orgId: null },
          ]
        : [],
    );
    await seedPositions(db as never);

    expect(inserted.map((row) => (row as { name: string }).name)).toEqual(
      POSITIONS.filter((position) => position.name !== existing.name).map(
        (position) => position.name,
      ),
    );
    expect(where).toHaveLength(POSITIONS.length);
  });
});
