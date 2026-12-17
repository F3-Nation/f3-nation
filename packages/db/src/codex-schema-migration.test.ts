import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// Migration 0046 has to behave differently depending on what it finds: no
// codex schema (bootstrap), a codex schema from the Codex dump that lacks keys
// (repair), or a fully provisioned one (no-op). A real Postgres runs each path
// so the catalog-guarded plpgsql is exercised as written. The ownership rules
// the header describes are driven with SET ROLE to a non-superuser that is, or
// is not, a member of app_codex.
const MIGRATION = readFileSync(
  new URL("../drizzle/0046_codex_schema.sql", import.meta.url),
  "utf8",
);
const STATEMENTS = MIGRATION.split("--> statement-breakpoint");

const EXPECTED_CONSTRAINTS = [
  ["admins", "admins_email_unique", "u"],
  ["admins", "admins_pkey", "p"],
  ["entries", "entries_pkey", "p"],
  ["entry_references", "entry_references_pkey", "p"],
  ["entry_references", "unique_source_target", "u"],
  ["entry_tags", "entry_tags_pkey", "p"],
  ["references", "references_pkey", "p"],
  ["tags", "tags_name_unique", "u"],
  ["tags", "tags_pkey", "p"],
  ["user_submissions", "user_submissions_pkey", "p"],
];
const EXPECTED_INDEXES = [
  "idx_entry_references_target_entry_id",
  "idx_entry_tags_tag_id",
];

// The codex schema as the Codex dump provisions it: every table, no primary
// keys, the historical UNIQUE on entry_tags, and a nullable tags.id.
const LEGACY_SCHEMA = `
  CREATE SCHEMA codex;
  CREATE TABLE codex.admins (
    id serial NOT NULL, email varchar(255) NOT NULL,
    created_at timestamp DEFAULT now() NOT NULL, updated_at timestamp DEFAULT now() NOT NULL
  );
  CREATE TABLE codex.entries (
    id text NOT NULL, title text NOT NULL, definition text NOT NULL, type text NOT NULL,
    aliases jsonb, video_link text, created_at timestamp NOT NULL, updated_at timestamp NOT NULL,
    mentioned_entries jsonb
  );
  CREATE TABLE codex.entry_references (
    id integer NOT NULL, source_entry_id text NOT NULL, target_entry_id text NOT NULL,
    context text, created_at timestamp, updated_at timestamp
  );
  CREATE TABLE codex.entry_tags (
    entry_id text NOT NULL, tag_id text NOT NULL,
    CONSTRAINT unique_entry_tag UNIQUE (entry_id, tag_id)
  );
  CREATE TABLE codex."references" (
    id serial NOT NULL, from_entry_id integer NOT NULL, to_entry_id integer NOT NULL,
    context varchar, created timestamp NOT NULL, updated timestamp NOT NULL
  );
  CREATE TABLE codex.tags (
    name text NOT NULL, id varchar,
    "createdAt" timestamptz DEFAULT now(), "updatedAt" timestamptz DEFAULT now()
  );
  CREATE TABLE codex.user_submissions (
    id integer GENERATED ALWAYS AS IDENTITY NOT NULL, submission_type text NOT NULL,
    data jsonb NOT NULL, submitter_name text, submitter_email text, status text NOT NULL,
    "timestamp" timestamptz NOT NULL, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL,
    rejection_reason text, admin_notes text
  );
`;

let db: PGlite;

const migrate = async () => {
  for (const statement of STATEMENTS) await db.exec(statement);
};

const constraints = async () =>
  (
    await db.query<{ tbl: string; conname: string; contype: string }>(`
      SELECT r.relname AS tbl, c.conname, c.contype
      FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid
      WHERE r.relnamespace = 'codex'::regnamespace AND c.contype IN ('p', 'u')
      ORDER BY 1, 2`)
  ).rows.map((r) => [r.tbl, r.conname, r.contype]);

const indexes = async () =>
  (
    await db.query<{ indexname: string }>(`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = 'codex' AND indexname LIKE 'idx_%' ORDER BY 1`)
  ).rows.map((r) => r.indexname);

const tables = async () =>
  (
    await db.query<{ relname: string }>(`
      SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'codex' AND c.relkind = 'r' ORDER BY 1`)
  ).rows.map((r) => r.relname);

beforeAll(async () => {
  db = new PGlite();
  await db.waitReady;
}, 60_000);

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.exec("RESET ROLE");
  await db.exec("DROP SCHEMA IF EXISTS codex CASCADE");
  // DROP OWNED also revokes the database-level CREATE grants the role tests
  // hand out, which would otherwise block DROP ROLE.
  await db.exec(`
    DO $$
    DECLARE r text;
    BEGIN
      FOREACH r IN ARRAY ARRAY['migrator', 'app_codex'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
          EXECUTE format('DROP OWNED BY %I CASCADE', r);
          EXECUTE format('DROP ROLE %I', r);
        END IF;
      END LOOP;
    END $$;
  `);
});

describe("migration 0046_codex_schema", () => {
  it("bootstraps a database without a codex schema", async () => {
    await migrate();
    expect(await tables()).toEqual([
      "admins",
      "entries",
      "entry_references",
      "entry_tags",
      "references",
      "tags",
      "user_submissions",
    ]);
    expect(await constraints()).toEqual(EXPECTED_CONSTRAINTS);
    expect(await indexes()).toEqual(EXPECTED_INDEXES);
  });

  it("bootstraps the column types and nullability the snapshot records", async () => {
    await migrate();
    const snapshot = JSON.parse(
      readFileSync(
        new URL("../drizzle/meta/0046_snapshot.json", import.meta.url),
        "utf8",
      ),
    ) as {
      tables: Record<
        string,
        {
          name: string;
          columns: Record<string, { type: string; notNull: boolean }>;
        }
      >;
    };
    // The snapshot spells types the way drizzle-kit does; format_type spells
    // them the way Postgres does.
    const postgresType = (type: string) =>
      type === "serial"
        ? "integer"
        : type === "timestamp"
          ? "timestamp without time zone"
          : type.replace(/^varchar/, "character varying");
    const expected = Object.entries(snapshot.tables)
      .filter(([key]) => key.startsWith("codex."))
      .map(([, t]) => t)
      .flatMap((t) =>
        Object.entries(t.columns).map(
          ([name, c]) =>
            `${t.name}.${name} ${postgresType(c.type)} ${c.notNull ? "NOT NULL" : "NULL"}`,
        ),
      )
      .sort();
    const { rows } = await db.query<{ col: string }>(`
      SELECT c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
        || CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE ' NULL' END AS col
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
      WHERE c.relnamespace = 'codex'::regnamespace AND c.relkind = 'r'
        AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY 1`);
    expect(rows.map((r) => r.col).sort()).toEqual(expected);
  });

  it("is a no-op on a second run", async () => {
    await migrate();
    await db.exec(
      `INSERT INTO codex.tags (name, id) VALUES ('ruck', 'ruck'), ('run', 'run')`,
    );
    await migrate();
    expect(await constraints()).toEqual(EXPECTED_CONSTRAINTS);
    expect(await indexes()).toEqual(EXPECTED_INDEXES);
    const { rows } = await db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM codex.tags",
    );
    expect(rows[0]?.n).toBe(2);
  });

  it("adds the missing keys and indexes to a schema provisioned from the Codex dump", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(`
      INSERT INTO codex.tags (name, id) VALUES ('ruck', 'ruck'), ('run', 'run');
      INSERT INTO codex.entry_tags VALUES ('e1', 'ruck'), ('e1', 'run');
    `);
    await migrate();
    expect(await constraints()).toEqual(EXPECTED_CONSTRAINTS);
    expect(await indexes()).toEqual(EXPECTED_INDEXES);
    // The historical UNIQUE on entry_tags is gone, and ADD PRIMARY KEY made
    // tags.id NOT NULL as the snapshot declares.
    const { rows } = await db.query<{ attnotnull: boolean }>(
      `SELECT attnotnull FROM pg_attribute
       WHERE attrelid = 'codex.tags'::regclass AND attname = 'id'`,
    );
    expect(rows[0]?.attnotnull).toBe(true);
  });

  it("refuses an existing codex schema that is missing a table", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec("DROP TABLE codex.entry_tags, codex.tags");
    await expect(migrate()).rejects.toThrow(
      /missing tables: entry_tags, tags\. migration 0046 does not create tables/,
    );
  });

  it("refuses a primary key that exists under another name", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(
      "ALTER TABLE codex.entries ADD CONSTRAINT entries_id_key PRIMARY KEY (id)",
    );
    await expect(migrate()).rejects.toThrow(
      /codex\.entries has primary key entries_id_key but migration 0046 expects entries_pkey\. Rename it/,
    );
    // Nothing else was touched: the first failure aborts the block.
    expect(await indexes()).toEqual([]);
  });

  it("says to drop, not rename, a primary key over other columns", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(
      "ALTER TABLE codex.tags ADD CONSTRAINT codex_tags_pkey PRIMARY KEY (name)",
    );
    const error = await migrate().then(
      () => null,
      (e: unknown) => String(e),
    );
    expect(error).toMatch(/DROP CONSTRAINT codex_tags_pkey/);
    expect(error).toMatch(
      /on \(name\) but migration 0046 expects tags_pkey on \(id\)/,
    );
    expect(error).not.toMatch(/RENAME CONSTRAINT/);
  });

  it("says to drop, not rename, a DEFERRABLE primary key under another name", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(
      "ALTER TABLE codex.entries ADD CONSTRAINT entries_id_key PRIMARY KEY (id) DEFERRABLE",
    );
    const error = await migrate().then(
      () => null,
      (e: unknown) => String(e),
    );
    expect(error).toMatch(/entries_id_key on \(id\) DEFERRABLE/);
    expect(error).toMatch(/DROP CONSTRAINT entries_id_key/);
    expect(error).not.toMatch(/RENAME CONSTRAINT/);
  });

  it("says to drop, not rename, a primary key in the other column order", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(
      "ALTER TABLE codex.entry_tags ADD CONSTRAINT entry_tags_key PRIMARY KEY (tag_id, entry_id)",
    );
    const error = await migrate().then(
      () => null,
      (e: unknown) => String(e),
    );
    expect(error).toMatch(
      /entry_tags_key on \(tag_id, entry_id\) but migration 0046 expects entry_tags_pkey on \(entry_id, tag_id\)/,
    );
    expect(error).toMatch(/DROP CONSTRAINT entry_tags_key/);
    expect(error).not.toMatch(/RENAME CONSTRAINT/);
  });

  it("names the table and column when NULLs block a primary key", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(
      `INSERT INTO codex.tags (name, id) VALUES ('ruck', 'ruck'), ('orphan', NULL)`,
    );
    await expect(migrate()).rejects.toThrow(
      /codex\.tags: 1 row\(s\) have NULL in \(id\), so tags_pkey cannot be added/,
    );
  });

  it("names the table and columns when duplicates block a key", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(`
      INSERT INTO codex.entries (id, title, definition, type, created_at, updated_at)
      VALUES ('dup', 'a', 'a', 'term', now(), now()), ('dup', 'b', 'b', 'term', now(), now())
    `);
    await expect(migrate()).rejects.toThrow(
      /codex\.entries: 1 duplicate value\(s\) in \(id\), so entries_pkey cannot be added/,
    );
  });

  it("refuses a same-named CHECK where a UNIQUE key is expected", async () => {
    await db.exec(LEGACY_SCHEMA);
    // The repair guard does not count a CHECK as the key, so adding the UNIQUE
    // collides with the name.
    await db.exec(
      "ALTER TABLE codex.tags ADD CONSTRAINT tags_name_unique CHECK (name <> '')",
    );
    await expect(migrate()).rejects.toThrow(/tags_name_unique.*already exists/);
  });

  it("refuses a unique constraint over the same columns under another name", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(
      "ALTER TABLE codex.tags ADD CONSTRAINT tags_name_key UNIQUE (name)",
    );
    await expect(migrate()).rejects.toThrow(
      /codex\.tags: unique constraint tags_name_key already covers \(name\).*RENAME CONSTRAINT tags_name_key TO tags_name_unique/,
    );
  });

  it("refuses a bare unique index and names the statement that adopts it", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(
      "CREATE UNIQUE INDEX admins_email_idx ON codex.admins (email)",
    );
    await expect(migrate()).rejects.toThrow(
      /codex\.admins: unique index admins_email_idx already covers \(email\).*ADD CONSTRAINT admins_email_unique UNIQUE USING INDEX admins_email_idx/,
    );
    await db.exec(
      "ALTER TABLE codex.admins ADD CONSTRAINT admins_email_unique UNIQUE USING INDEX admins_email_idx",
    );
    await migrate();
    expect(await constraints()).toEqual(EXPECTED_CONSTRAINTS);
  });

  it("gives a replacement procedure for a key in the other column order", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(
      "ALTER TABLE codex.entry_references ADD CONSTRAINT refs_pair_key UNIQUE (target_entry_id, source_entry_id)",
    );
    // A rename would keep the reversed order, which the verification rejects,
    // so the hint installs the declared key before dropping the old one.
    const error = await migrate().then(
      () => undefined,
      (e: unknown) => e as Error,
    );
    expect(error?.message).toMatch(
      /already covers \(target_entry_id, source_entry_id\).*BEGIN; ALTER TABLE codex\.entry_references ADD CONSTRAINT unique_source_target UNIQUE \(source_entry_id, target_entry_id\); ALTER TABLE codex\.entry_references DROP CONSTRAINT refs_pair_key; COMMIT/,
    );
    expect(error?.message).not.toMatch(/RENAME CONSTRAINT/);
    await db.exec(
      "BEGIN; ALTER TABLE codex.entry_references ADD CONSTRAINT unique_source_target UNIQUE (source_entry_id, target_entry_id); ALTER TABLE codex.entry_references DROP CONSTRAINT refs_pair_key; COMMIT",
    );
    await migrate();
    expect(await constraints()).toEqual(EXPECTED_CONSTRAINTS);
  });

  it("gives a replacement, not a rename, for a DEFERRABLE key under another name", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(
      "ALTER TABLE codex.tags ADD CONSTRAINT tags_name_key UNIQUE (name) DEFERRABLE",
    );
    const error = await migrate().then(
      () => undefined,
      (e: unknown) => e as Error,
    );
    expect(error?.message).toMatch(
      /BEGIN; ALTER TABLE codex\.tags ADD CONSTRAINT tags_name_unique UNIQUE \(name\); ALTER TABLE codex\.tags DROP CONSTRAINT tags_name_key; COMMIT/,
    );
    expect(error?.message).not.toMatch(/RENAME CONSTRAINT/);
    await db.exec(
      "BEGIN; ALTER TABLE codex.tags ADD CONSTRAINT tags_name_unique UNIQUE (name); ALTER TABLE codex.tags DROP CONSTRAINT tags_name_key; COMMIT",
    );
    await migrate();
    expect(await constraints()).toEqual(EXPECTED_CONSTRAINTS);
    await db.exec(`
      INSERT INTO codex.tags (name, id) VALUES ('ruck', 'a')
      ON CONFLICT (name) DO UPDATE SET id = excluded.id;
      INSERT INTO codex.tags (name, id) VALUES ('ruck', 'b')
      ON CONFLICT (name) DO UPDATE SET id = excluded.id;
    `);
    const rows = await db.query<{ id: string }>(
      "SELECT id FROM codex.tags WHERE name = 'ruck'",
    );
    expect(rows.rows).toEqual([{ id: "b" }]);
  });

  it("refuses a second DEFERRABLE key that replacing one would leave behind", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(`
      ALTER TABLE codex.tags ADD CONSTRAINT tags_name_a UNIQUE (name) DEFERRABLE;
      ALTER TABLE codex.tags ADD CONSTRAINT tags_name_b UNIQUE (name) DEFERRABLE;
    `);
    await expect(migrate()).rejects.toThrow(/DROP CONSTRAINT tags_name_a/);
    await db.exec(
      "BEGIN; ALTER TABLE codex.tags ADD CONSTRAINT tags_name_unique UNIQUE (name); ALTER TABLE codex.tags DROP CONSTRAINT tags_name_a; COMMIT",
    );
    await expect(migrate()).rejects.toThrow(
      /codex\.tags: DEFERRABLE constraint\(s\) tags_name_b also cover \(name\)/,
    );
    await db.exec("ALTER TABLE codex.tags DROP CONSTRAINT tags_name_b");
    await migrate();
    expect(await constraints()).toEqual(EXPECTED_CONSTRAINTS);
  });

  it("drops a reversed bare index with DROP INDEX in the replacement", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(
      "CREATE UNIQUE INDEX refs_pair_idx ON codex.entry_references (target_entry_id, source_entry_id)",
    );
    await expect(migrate()).rejects.toThrow(/DROP INDEX codex\.refs_pair_idx/);
  });

  it.each([
    ["tags", "tags_name_unique", "UNIQUE (name)", "name"],
    [
      "entry_tags",
      "entry_tags_pkey",
      "PRIMARY KEY (entry_id, tag_id)",
      "entry_id, tag_id",
    ],
  ])(
    "refuses a DEFERRABLE %s key, which ON CONFLICT cannot use",
    async (table, name, definition) => {
      await db.exec(LEGACY_SCHEMA);
      if (table === "entry_tags") {
        await db.exec(
          "ALTER TABLE codex.entry_tags DROP CONSTRAINT unique_entry_tag",
        );
      }
      await db.exec(
        `ALTER TABLE codex.${table} ADD CONSTRAINT ${name} ${definition} DEFERRABLE INITIALLY IMMEDIATE`,
      );
      await expect(migrate()).rejects.toThrow(
        new RegExp(`codex\\.${table}: constraint ${name} is DEFERRABLE`),
      );
    },
  );

  it("does not count NULLs as duplicates of a unique key", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(`
      ALTER TABLE codex.tags ALTER COLUMN name DROP NOT NULL;
      INSERT INTO codex.tags (name, id) VALUES (NULL, 'a'), (NULL, 'b');
    `);
    await migrate();
    expect(await constraints()).toEqual(EXPECTED_CONSTRAINTS);
  });

  it("quotes identifiers in the rename hint", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(
      'ALTER TABLE codex."references" ADD CONSTRAINT references_id_key PRIMARY KEY (id)',
    );
    await expect(migrate()).rejects.toThrow(
      /ALTER TABLE codex\."references" RENAME CONSTRAINT references_id_key TO references_pkey/,
    );
  });

  it("refuses a primary key with the expected name over other columns", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(
      "ALTER TABLE codex.tags ADD CONSTRAINT tags_pkey PRIMARY KEY (name)",
    );
    await expect(migrate()).rejects.toThrow(
      /codex\.tags: constraint tags_pkey covers \(name\) but migration 0046 expects \(id\)/,
    );
  });

  it("refuses a unique key with the expected name over other columns", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(
      "ALTER TABLE codex.entry_references ADD CONSTRAINT unique_source_target UNIQUE (source_entry_id)",
    );
    await expect(migrate()).rejects.toThrow(
      /constraint unique_source_target covers \(source_entry_id\) but migration 0046 expects \(source_entry_id, target_entry_id\)/,
    );
  });

  it("keeps a unique_entry_tag that covers other columns", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(`
      ALTER TABLE codex.entry_tags DROP CONSTRAINT unique_entry_tag;
      ALTER TABLE codex.entry_tags ADD CONSTRAINT unique_entry_tag UNIQUE (entry_id);
    `);
    await expect(migrate()).rejects.toThrow(
      /constraint unique_entry_tag covers \(entry_id\)/,
    );
    expect(await constraints()).toContainEqual([
      "entry_tags",
      "unique_entry_tag",
      "u",
    ]);
  });

  it("refuses a wider unique_entry_tag and keeps it", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(`
      ALTER TABLE codex.entry_tags ADD COLUMN note text;
      ALTER TABLE codex.entry_tags DROP CONSTRAINT unique_entry_tag;
      ALTER TABLE codex.entry_tags ADD CONSTRAINT unique_entry_tag UNIQUE (entry_id, tag_id, note);
    `);
    await expect(migrate()).rejects.toThrow(
      /constraint unique_entry_tag covers \(entry_id, tag_id, note\)/,
    );
    expect(await constraints()).toContainEqual([
      "entry_tags",
      "unique_entry_tag",
      "u",
    ]);
  });

  it("drops a unique_entry_tag declared in the other column order", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(`
      ALTER TABLE codex.entry_tags DROP CONSTRAINT unique_entry_tag;
      ALTER TABLE codex.entry_tags ADD CONSTRAINT unique_entry_tag UNIQUE (tag_id, entry_id);
    `);
    await migrate();
    expect(await constraints()).toEqual(EXPECTED_CONSTRAINTS);
  });

  // Each of these holds the expected name on the expected column but is not the
  // plain single-column btree the migration requires.
  const WRONG_SHAPE_INDEXES = [
    ["partial", "(tag_id) WHERE tag_id <> ''"],
    ["multi-column", "(tag_id, entry_id)"],
    ["hash", "USING hash (tag_id)"],
    ["descending", "(tag_id DESC)"],
    ["non-default operator class", "(tag_id text_pattern_ops)"],
    ["non-default collation", '(tag_id COLLATE "C")'],
  ] as const;
  const createTagIndex = (definition: string) =>
    db.exec(
      `CREATE INDEX idx_entry_tags_tag_id ON codex.entry_tags ${definition}`,
    );

  it.each(WRONG_SHAPE_INDEXES)(
    "refuses a %s index under an expected name",
    async (_shape, definition) => {
      await db.exec(LEGACY_SCHEMA);
      await createTagIndex(definition);
      await expect(migrate()).rejects.toThrow(
        /codex\.idx_entry_tags_tag_id exists but is not a valid btree index/,
      );
    },
  );

  it("refuses a unique index under a lookup index name", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(
      "CREATE UNIQUE INDEX idx_entry_tags_tag_id ON codex.entry_tags (tag_id)",
    );
    await expect(migrate()).rejects.toThrow(
      /codex\.idx_entry_tags_tag_id exists but is not a valid btree index/,
    );
  });

  it("bounds how long the repairs wait for a lock", async () => {
    await db.transaction(async (tx) => {
      await tx.exec(STATEMENTS[0]!);
      const { rows } = await tx.query("SHOW lock_timeout");
      expect(rows).toEqual([{ lock_timeout: "3s" }]);
    });
  });

  it("replaces a descending unique index instead of adopting it", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(
      "CREATE UNIQUE INDEX tags_name_idx ON codex.tags (name DESC)",
    );
    const error = await migrate().then(
      () => undefined,
      (e: unknown) => e as Error,
    );
    const repair =
      "BEGIN; ALTER TABLE codex.tags ADD CONSTRAINT tags_name_unique UNIQUE (name); DROP INDEX codex.tags_name_idx; COMMIT";
    expect(error?.message).toContain(repair);
    expect(error?.message).not.toContain("USING INDEX");
    await db.exec(repair);
    await migrate();
    expect(await constraints()).toEqual(EXPECTED_CONSTRAINTS);
  });

  it("drops a DEFERRABLE unique_entry_tag beside the declared primary key", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(`
      ALTER TABLE codex.entry_tags DROP CONSTRAINT unique_entry_tag;
      ALTER TABLE codex.entry_tags ADD CONSTRAINT entry_tags_pkey PRIMARY KEY (entry_id, tag_id);
      ALTER TABLE codex.entry_tags ADD CONSTRAINT unique_entry_tag UNIQUE (entry_id, tag_id) DEFERRABLE;
    `);
    await migrate();
    expect(await constraints()).toEqual(EXPECTED_CONSTRAINTS);
  });

  it("refuses an expected index name that sits on another column", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec(
      "CREATE INDEX idx_entry_tags_tag_id ON codex.entry_tags (entry_id)",
    );
    await expect(migrate()).rejects.toThrow(
      /codex\.idx_entry_tags_tag_id exists but is not a valid btree index on codex\.entry_tags\(tag_id\)/,
    );
  });

  it("refuses an expected index name held by a non-index relation", async () => {
    await db.exec(LEGACY_SCHEMA);
    await db.exec("CREATE SEQUENCE codex.idx_entry_references_target_entry_id");
    await expect(migrate()).rejects.toThrow(
      /codex\.idx_entry_references_target_entry_id exists but is not a valid btree index/,
    );
  });

  describe("final verification on its own", () => {
    const verify = () => db.exec(STATEMENTS.at(-1) ?? "");

    it("passes on a fully provisioned schema", async () => {
      await migrate();
      await expect(verify()).resolves.toBeDefined();
    });

    it("fails when a key covers the wrong columns", async () => {
      await migrate();
      await db.exec(`
        ALTER TABLE codex.tags DROP CONSTRAINT tags_pkey;
        ALTER TABLE codex.tags ADD CONSTRAINT tags_pkey PRIMARY KEY (name);
      `);
      await expect(verify()).rejects.toThrow(
        /missing constraints required by migration 0046: tags_pkey/,
      );
    });

    it("fails when a key is DEFERRABLE", async () => {
      await migrate();
      await db.exec(`
        ALTER TABLE codex.tags DROP CONSTRAINT tags_name_unique;
        ALTER TABLE codex.tags ADD CONSTRAINT tags_name_unique UNIQUE (name) DEFERRABLE;
      `);
      await expect(verify()).rejects.toThrow(
        /missing constraints required by migration 0046: tags_name_unique/,
      );
    });

    it("fails when another DEFERRABLE key covers the same columns", async () => {
      await migrate();
      await db.exec(
        "ALTER TABLE codex.tags ADD CONSTRAINT tags_name_extra UNIQUE (name) DEFERRABLE",
      );
      await expect(verify()).rejects.toThrow(
        /DEFERRABLE keys that ON CONFLICT writes would infer.*tags\.tags_name_extra/,
      );
    });

    it("fails when a key's name is held by another constraint type", async () => {
      await migrate();
      await db.exec(`
        ALTER TABLE codex.tags DROP CONSTRAINT tags_name_unique;
        ALTER TABLE codex.tags ADD CONSTRAINT tags_name_unique CHECK (name <> '');
      `);
      await expect(verify()).rejects.toThrow(
        /missing constraints required by migration 0046: tags_name_unique/,
      );
    });

    it.each(WRONG_SHAPE_INDEXES)(
      "fails on a %s index under an expected name",
      async (_shape, definition) => {
        await migrate();
        await db.exec("DROP INDEX codex.idx_entry_tags_tag_id");
        await createTagIndex(definition);
        await expect(verify()).rejects.toThrow(
          /missing indexes required by migration 0046: idx_entry_tags_tag_id/,
        );
      },
    );

    it("fails when an index name sits on another column", async () => {
      await migrate();
      await db.exec(`
        DROP INDEX codex.idx_entry_tags_tag_id;
        CREATE INDEX idx_entry_tags_tag_id ON codex.entry_tags (entry_id);
      `);
      await expect(verify()).rejects.toThrow(
        /missing indexes required by migration 0046: idx_entry_tags_tag_id/,
      );
    });
  });

  describe("as a non-superuser migration role", () => {
    // A superuser passes every ownership check, so these drive the paths the
    // header describes with a role that has no special rights of its own.
    const asMigrator = async (member: boolean) => {
      await db.exec(`
        CREATE ROLE app_codex;
        CREATE ROLE migrator LOGIN;
        GRANT CREATE ON DATABASE postgres TO migrator;
      `);
      if (member) await db.exec("GRANT app_codex TO migrator");
      await db.exec("SET ROLE migrator");
    };
    const owners = async () => {
      await db.exec("RESET ROLE");
      const { rows } = await db.query<{ owner: string }>(`
        SELECT DISTINCT pg_get_userbyid(relowner) AS owner FROM pg_class
        WHERE relnamespace = 'codex'::regnamespace AND relkind IN ('r', 'S')
        UNION ALL
        SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'codex'`);
      return [...new Set(rows.map((r) => r.owner))];
    };

    it("hands a bootstrapped schema, its tables and sequences to app_codex", async () => {
      await asMigrator(true);
      await migrate();
      expect(await owners()).toEqual(["app_codex"]);
    });

    it("keeps the migration role as owner when no app_codex role exists", async () => {
      await db.exec(`
        CREATE ROLE migrator LOGIN;
        GRANT CREATE ON DATABASE postgres TO migrator;
        SET ROLE migrator;
      `);
      await migrate();
      expect(await owners()).toEqual(["migrator"]);
    });

    it("fails the bootstrap when app_codex exists but the migrator is not a member", async () => {
      await asMigrator(false);
      await expect(migrate()).rejects.toThrow(
        /role app_codex exists but migrator is not a member of it/,
      );
    });

    it("repairs an app_codex-owned schema through membership alone", async () => {
      await db.exec("CREATE ROLE app_codex; CREATE ROLE migrator LOGIN;");
      await db.exec("GRANT CREATE ON DATABASE postgres TO app_codex");
      await db.exec(LEGACY_SCHEMA);
      await db.exec(`
        ALTER SCHEMA codex OWNER TO app_codex;
        ALTER TABLE codex.admins OWNER TO app_codex;
        ALTER TABLE codex.entries OWNER TO app_codex;
        ALTER TABLE codex.entry_references OWNER TO app_codex;
        ALTER TABLE codex.entry_tags OWNER TO app_codex;
        ALTER TABLE codex."references" OWNER TO app_codex;
        ALTER TABLE codex.tags OWNER TO app_codex;
        ALTER TABLE codex.user_submissions OWNER TO app_codex;
        GRANT app_codex TO migrator;
        SET ROLE migrator;
      `);
      await migrate();
      await db.exec("RESET ROLE");
      expect(await constraints()).toEqual(EXPECTED_CONSTRAINTS);
      expect(await indexes()).toEqual(EXPECTED_INDEXES);
    });

    // Prod's state. Postgres checks privileges before IF NOT EXISTS
    // short-circuits, so this fails if a catalog guard is replaced by one.
    it("runs no DDL on a fully provisioned schema", async () => {
      await asMigrator(true);
      await migrate();
      await db.exec(`
        RESET ROLE;
        REVOKE app_codex FROM migrator;
        REVOKE CREATE ON DATABASE postgres FROM migrator;
        SET ROLE migrator;
      `);
      await migrate();
      await db.exec("RESET ROLE");
      expect(await constraints()).toEqual(EXPECTED_CONSTRAINTS);
      expect(await indexes()).toEqual(EXPECTED_INDEXES);
    });

    it("fails the repair when the migrator can read codex but owns none of it", async () => {
      await db.exec("CREATE ROLE migrator LOGIN");
      await db.exec(LEGACY_SCHEMA);
      await db.exec(
        `GRANT USAGE ON SCHEMA codex TO migrator;
         GRANT SELECT ON ALL TABLES IN SCHEMA codex TO migrator;
         SET ROLE migrator;`,
      );
      await expect(migrate()).rejects.toThrow(/must be owner of table/);
    });
  });
});
