-- `codex` mirrors the standalone Codex database's schema. Its tables are owned
-- by the app_codex role, not by the role that runs migrations, and a database
-- can be in one of three states when this runs:
--   * codex absent (fresh dev/CI/test, or a database never provisioned from the
--     Codex dump): the first block creates the schema, tables, indexes and
--     constraints, then hands ownership of the schema and tables to app_codex
--     when that role exists, matching how prod owns them. That needs CREATE on
--     the database and membership in app_codex for the migration role;
--     app_codex needs no database grant. Other roles reach the new tables
--     through default privileges, like any other object a migration creates
--     (docs/db-migrations.md, "Database roles"). Without an app_codex role the
--     migration role keeps ownership.
--   * codex present but missing a constraint or index (a database provisioned
--     from the Codex dump): the second block adds what is missing. ALTER TABLE
--     and CREATE INDEX need ownership of the codex tables, which the migration
--     role holds through membership in app_codex. Missing tables are never
--     created here: a table created by the migration role would lack the grants
--     the Codex app relies on, so the block raises and names them instead. An
--     existing constraint or index that has the expected name but a different
--     column list, type or table is also an error, never a pass.
--   * codex fully provisioned (prod): catalog reads only; no DDL runs.
-- Postgres checks privileges before the IF NOT EXISTS short-circuit for
-- CREATE SCHEMA and CREATE INDEX, so every statement is guarded by a catalog
-- lookup (pg_namespace, pg_class, pg_constraint, pg_index) rather than by
-- IF NOT EXISTS. The last block verifies, and never alters, that every key
-- audit history depends on is present with the right constraint type and
-- columns, and that both lookup indexes are valid, so the migration can never
-- be recorded as applied against a schema that lacks one. The repairs lock the
-- Codex tables, so the lock wait is bounded: on a timeout the migration rolls
-- back and can be rerun once the blocking transaction ends.
SET LOCAL lock_timeout = '3s';--> statement-breakpoint
DO $$
DECLARE
	tbl text;
BEGIN
	IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'codex') THEN
		RETURN;
	END IF;
	CREATE SCHEMA "codex";
	CREATE TABLE "codex"."admins" (
		"id" serial PRIMARY KEY NOT NULL,
		"email" varchar(255) NOT NULL,
		"created_at" timestamp DEFAULT now() NOT NULL,
		"updated_at" timestamp DEFAULT now() NOT NULL,
		CONSTRAINT "admins_email_unique" UNIQUE("email")
	);
	CREATE TABLE "codex"."entries" (
		"id" text PRIMARY KEY NOT NULL,
		"title" text NOT NULL,
		"definition" text NOT NULL,
		"type" text NOT NULL,
		"aliases" jsonb,
		"video_link" text,
		"created_at" timestamp NOT NULL,
		"updated_at" timestamp NOT NULL,
		"mentioned_entries" jsonb
	);
	CREATE TABLE "codex"."entry_references" (
		"id" integer PRIMARY KEY NOT NULL,
		"source_entry_id" text NOT NULL,
		"target_entry_id" text NOT NULL,
		"context" text,
		"created_at" timestamp,
		"updated_at" timestamp,
		CONSTRAINT "unique_source_target" UNIQUE("source_entry_id","target_entry_id")
	);
	CREATE TABLE "codex"."entry_tags" (
		"entry_id" text NOT NULL,
		"tag_id" text NOT NULL,
		CONSTRAINT "entry_tags_pkey" PRIMARY KEY("entry_id","tag_id")
	);
	CREATE TABLE "codex"."references" (
		"id" serial PRIMARY KEY NOT NULL,
		"from_entry_id" integer NOT NULL,
		"to_entry_id" integer NOT NULL,
		"context" varchar,
		"created" timestamp NOT NULL,
		"updated" timestamp NOT NULL
	);
	CREATE TABLE "codex"."tags" (
		"name" text NOT NULL,
		"id" varchar PRIMARY KEY NOT NULL,
		"createdAt" timestamp with time zone DEFAULT now(),
		"updatedAt" timestamp with time zone DEFAULT now(),
		CONSTRAINT "tags_name_unique" UNIQUE("name")
	);
	CREATE TABLE "codex"."user_submissions" (
		"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "codex"."user_submissions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
		"submission_type" text NOT NULL,
		"data" jsonb NOT NULL,
		"submitter_name" text,
		"submitter_email" text,
		"status" text NOT NULL,
		"timestamp" timestamp with time zone NOT NULL,
		"created_at" timestamp with time zone NOT NULL,
		"updated_at" timestamp with time zone NOT NULL,
		"rejection_reason" text,
		"admin_notes" text
	);
	CREATE INDEX "idx_entry_references_target_entry_id" ON "codex"."entry_references" USING btree ("target_entry_id");
	CREATE INDEX "idx_entry_tags_tag_id" ON "codex"."entry_tags" USING btree ("tag_id");

	IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_codex') THEN
		IF NOT pg_has_role(current_user, 'app_codex', 'MEMBER') THEN
			RAISE EXCEPTION 'role app_codex exists but % is not a member of it, so the new codex schema cannot be handed to it. Run GRANT app_codex TO % as an administrator and rerun.', current_user, current_user;
		END IF;
		ALTER SCHEMA "codex" OWNER TO "app_codex";
		FOREACH tbl IN ARRAY ARRAY['admins', 'entries', 'entry_references', 'entry_tags', 'references', 'tags', 'user_submissions'] LOOP
			EXECUTE format('ALTER TABLE codex.%I OWNER TO app_codex', tbl);
		END LOOP;
	END IF;
END $$;
--> statement-breakpoint
DO $$
DECLARE
	missing text;
	spec record;
	existing_cols text[];
	existing text;
	existing_is_constraint boolean;
	existing_deferrable boolean;
	existing_adoptable boolean;
	other_keys text;
	columns text;
	bad bigint;
BEGIN
	-- Every table the snapshot declares must already exist (see the header for
	-- why a missing one is an error rather than something to create).
	SELECT string_agg(t.relname, ', ' ORDER BY t.relname)
	INTO missing
	FROM unnest(ARRAY['admins', 'entries', 'entry_references', 'entry_tags', 'references', 'tags', 'user_submissions']) AS t(relname)
	WHERE NOT EXISTS (
		SELECT 1 FROM pg_class c
		JOIN pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = 'codex' AND c.relname = t.relname AND c.relkind = 'r'
	);
	IF missing IS NOT NULL THEN
		RAISE EXCEPTION 'codex schema exists but is missing tables: %. migration 0046 does not create tables inside an existing codex schema; restore them as the schema owner (app_codex) first.', missing;
	END IF;

	-- Add each primary key / unique constraint the snapshot declares when it
	-- is absent. A table whose primary key exists under another name is an
	-- error: adding a second one is impossible and silently skipping it would
	-- fail the verification below with a less specific message.
	FOR spec IN
		SELECT * FROM (VALUES
			('admins', 'admins_pkey', 'p', ARRAY['id']),
			('admins', 'admins_email_unique', 'u', ARRAY['email']),
			('entries', 'entries_pkey', 'p', ARRAY['id']),
			('entry_references', 'entry_references_pkey', 'p', ARRAY['id']),
			('entry_references', 'unique_source_target', 'u', ARRAY['source_entry_id', 'target_entry_id']),
			('entry_tags', 'entry_tags_pkey', 'p', ARRAY['entry_id', 'tag_id']),
			('references', 'references_pkey', 'p', ARRAY['id']),
			('tags', 'tags_pkey', 'p', ARRAY['id']),
			('tags', 'tags_name_unique', 'u', ARRAY['name']),
			('user_submissions', 'user_submissions_pkey', 'p', ARRAY['id'])
		) AS v(tbl, conname, contype, cols)
	LOOP
		existing := NULL;
		existing_cols := NULL;
		existing_deferrable := NULL;
		IF spec.contype = 'p' THEN
			SELECT c.conname, (
				SELECT array_agg(a.attname::text ORDER BY k.ord)
				FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
				JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
			), c.condeferrable INTO existing, existing_cols, existing_deferrable FROM pg_constraint c
			WHERE c.conrelid = (SELECT oid FROM pg_class WHERE relnamespace = 'codex'::regnamespace AND relname = spec.tbl) AND c.contype = 'p';
		ELSE
			SELECT c.conname, (
				SELECT array_agg(a.attname::text ORDER BY k.ord)
				FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
				JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
			), c.condeferrable INTO existing, existing_cols, existing_deferrable FROM pg_constraint c
			WHERE c.conrelid = (SELECT oid FROM pg_class WHERE relnamespace = 'codex'::regnamespace AND relname = spec.tbl) AND c.contype = 'u' AND c.conname = spec.conname;
		END IF;
		IF existing = spec.conname THEN
			IF existing_cols IS DISTINCT FROM spec.cols THEN
				RAISE EXCEPTION 'codex.%: constraint % covers (%) but migration 0046 expects (%). Drop it as the schema owner and rerun.',
					spec.tbl, existing, array_to_string(existing_cols, ', '), array_to_string(spec.cols, ', ');
			END IF;
			-- ON CONFLICT cannot use a deferrable key as its arbiter, so the Codex
			-- app's upserts would fail against it.
			IF existing_deferrable THEN
				RAISE EXCEPTION 'codex.%: constraint % is DEFERRABLE, but the Codex app''s ON CONFLICT writes need a NOT DEFERRABLE key. Recreate it without DEFERRABLE as the schema owner and rerun.',
					spec.tbl, existing;
			END IF;
			-- PostgreSQL infers every unique index on the conflict columns, so
			-- another DEFERRABLE key over them breaks the upserts just the same.
			SELECT string_agg(c.conname, ', ' ORDER BY c.conname) INTO other_keys
			FROM pg_constraint c
			WHERE c.conrelid = (SELECT oid FROM pg_class WHERE relnamespace = 'codex'::regnamespace AND relname = spec.tbl)
			  AND c.contype IN ('p', 'u') AND c.condeferrable AND c.conname <> spec.conname
			  -- The redundant pair constraint on entry_tags is dropped below.
			  AND NOT (spec.tbl = 'entry_tags' AND c.conname = 'unique_entry_tag')
			  AND (
				SELECT array_agg(a.attname::text ORDER BY a.attname::text)
				FROM unnest(c.conkey) AS k(attnum)
				JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
			  ) = (SELECT array_agg(x ORDER BY x) FROM unnest(spec.cols) AS x);
			IF other_keys IS NOT NULL THEN
				RAISE EXCEPTION 'codex.%: DEFERRABLE constraint(s) % also cover (%), and ON CONFLICT writes would infer them instead of %. Drop them as the schema owner and rerun.',
					spec.tbl, other_keys, array_to_string(spec.cols, ', '), spec.conname;
			END IF;
			CONTINUE;
		END IF;
		IF existing IS NOT NULL THEN
			-- A rename only helps when the key already has the declared columns
			-- in order and is NOT DEFERRABLE; otherwise the same-name check above
			-- would stop the rerun, so tell the operator to drop it instead.
			IF existing_cols = spec.cols AND NOT existing_deferrable THEN
				RAISE EXCEPTION 'codex.% has primary key % but migration 0046 expects %. Rename it as the schema owner (ALTER TABLE codex.% RENAME CONSTRAINT % TO %) and rerun.',
					spec.tbl, existing, spec.conname, format('%I', spec.tbl), format('%I', existing), format('%I', spec.conname);
			END IF;
			RAISE EXCEPTION 'codex.% has primary key % on (%)% but migration 0046 expects % on (%), NOT DEFERRABLE. As the schema owner drop it (ALTER TABLE codex.% DROP CONSTRAINT %) and rerun.',
				spec.tbl, existing, array_to_string(existing_cols, ', '),
				CASE WHEN existing_deferrable THEN ' DEFERRABLE' ELSE '' END,
				spec.conname, array_to_string(spec.cols, ', '), format('%I', spec.tbl), format('%I', existing);
		END IF;

		-- A unique constraint or index over the same columns under another name
		-- already enforces the key; adding a second one would be maintained on
		-- every write. The migration refuses, and its hint names the fix: rename
		-- a constraint, adopt a bare index with USING INDEX (renaming an index
		-- creates no constraint), or replace the key when neither works.
		IF spec.contype = 'u' THEN
			existing_is_constraint := NULL;
			existing_deferrable := NULL;
			SELECT ic.relname, EXISTS (
				SELECT 1 FROM pg_constraint c WHERE c.conindid = i.indexrelid AND c.contype = 'u'
			), (
				SELECT c.condeferrable FROM pg_constraint c WHERE c.conindid = i.indexrelid AND c.contype = 'u' LIMIT 1
			), oc.cols, NOT EXISTS (
				SELECT 1 FROM generate_series(0, i.indnkeyatts - 1) AS g(n)
				JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[g.n]
				JOIN pg_opclass o ON o.oid = i.indclass[g.n]
				WHERE i.indoption[g.n] <> 0 OR i.indcollation[g.n] <> a.attcollation OR NOT o.opcdefault
			) INTO existing, existing_is_constraint, existing_deferrable, existing_cols, existing_adoptable
			FROM pg_index i
			JOIN pg_class ic ON ic.oid = i.indexrelid
			CROSS JOIN LATERAL (
				SELECT array_agg(a.attname::text ORDER BY k.ord) AS cols
				FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
				JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
				WHERE k.ord <= i.indnkeyatts
			) AS oc
			WHERE i.indrelid = (SELECT oid FROM pg_class WHERE relnamespace = 'codex'::regnamespace AND relname = spec.tbl)
			  AND i.indisunique AND i.indisvalid AND NOT i.indisprimary
			  AND i.indpred IS NULL AND i.indexprs IS NULL
			  AND (SELECT array_agg(x ORDER BY x) FROM unnest(oc.cols) AS x)
			    = (SELECT array_agg(x ORDER BY x) FROM unnest(spec.cols) AS x)
			LIMIT 1;
			IF existing IS NOT NULL THEN
				-- The same columns in another order enforce the same rule, and so
				-- does a DEFERRABLE key, but the verification below needs the
				-- declared order and a NOT DEFERRABLE key, so a rename cannot fix
				-- either: install the declared key first, then drop the old one.
				-- The same goes for an index with non-default ordering, operator
				-- class or collation, which USING INDEX refuses.
				RAISE EXCEPTION 'codex.%: unique % % already covers (%) but migration 0046 expects constraint % on (%). As the schema owner run: % and rerun.%',
					spec.tbl,
					CASE WHEN existing_is_constraint THEN 'constraint' ELSE 'index' END,
					existing, array_to_string(existing_cols, ', '), spec.conname, array_to_string(spec.cols, ', '),
					CASE
						WHEN existing_cols = spec.cols AND existing_is_constraint AND NOT existing_deferrable
							THEN format('ALTER TABLE codex.%I RENAME CONSTRAINT %I TO %I', spec.tbl, existing, spec.conname)
						WHEN existing_cols = spec.cols AND NOT existing_is_constraint AND existing_adoptable
							THEN format('ALTER TABLE codex.%I ADD CONSTRAINT %I UNIQUE USING INDEX %I', spec.tbl, spec.conname, existing)
						ELSE format('BEGIN; ALTER TABLE codex.%I ADD CONSTRAINT %I UNIQUE (%s); %s; COMMIT',
							spec.tbl, spec.conname,
							(SELECT string_agg(format('%I', x), ', ') FROM unnest(spec.cols) AS x),
							CASE WHEN existing_is_constraint
								THEN format('ALTER TABLE codex.%I DROP CONSTRAINT %I', spec.tbl, existing)
								ELSE format('DROP INDEX codex.%I', existing)
							END)
					END,
					CASE WHEN existing_adoptable THEN ''
						ELSE ' The old index orders or compares differently, so check that nothing relies on that before dropping it.'
					END;
			END IF;
		END IF;

		-- ADD PRIMARY KEY / UNIQUE on duplicate values fails with an error whose
		-- detail quotes the duplicated key, which can be an email; check first so
		-- the operator gets the table, columns and a row count instead. The NULL
		-- check gives a primary key the same kind of message.
		SELECT string_agg(format('%I', c), ', ') INTO columns FROM unnest(spec.cols) AS c;
		IF spec.contype = 'p' THEN
			EXECUTE format('SELECT count(*) FROM codex.%I WHERE %s',
				spec.tbl, (SELECT string_agg(format('%I IS NULL', c), ' OR ') FROM unnest(spec.cols) AS c))
			INTO bad;
			IF bad > 0 THEN
				RAISE EXCEPTION 'codex.%: % row(s) have NULL in (%), so % cannot be added. Fill or delete them as the schema owner, then rerun migration 0046.',
					spec.tbl, bad, columns, spec.conname;
			END IF;
		END IF;
		EXECUTE format('SELECT count(*) FROM (SELECT 1 FROM codex.%I WHERE %s GROUP BY %s HAVING count(*) > 1) AS d',
			spec.tbl,
			(SELECT string_agg(format('%I IS NOT NULL', c), ' AND ') FROM unnest(spec.cols) AS c),
			columns)
		INTO bad;
		IF bad > 0 THEN
			RAISE EXCEPTION 'codex.%: % duplicate value(s) in (%), so % cannot be added. Deduplicate them as the schema owner, then rerun migration 0046.',
				spec.tbl, bad, columns, spec.conname;
		END IF;

		IF spec.contype = 'p' THEN
			EXECUTE format('ALTER TABLE codex.%I ADD CONSTRAINT %I PRIMARY KEY (%s)', spec.tbl, spec.conname, columns);
		ELSE
			EXECUTE format('ALTER TABLE codex.%I ADD CONSTRAINT %I UNIQUE (%s)', spec.tbl, spec.conname, columns);
		END IF;
	END LOOP;

	-- A UNIQUE (entry_id, tag_id) duplicates entry_tags_pkey: a second, identical
	-- index to maintain. The Codex app's ON CONFLICT (entry_id, tag_id) is
	-- satisfied by the primary key index alone, so drop the unique constraint
	-- once the primary key is in place.
	SELECT (
		SELECT array_agg(a.attname::text ORDER BY k.ord)
		FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
		JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
	) INTO existing_cols FROM pg_constraint c
	WHERE c.conrelid = (SELECT oid FROM pg_class WHERE relnamespace = 'codex'::regnamespace AND relname = 'entry_tags') AND c.conname = 'unique_entry_tag' AND c.contype = 'u';
	IF FOUND THEN
		-- Column order does not change what a unique constraint enforces.
		IF NOT (existing_cols @> ARRAY['entry_id', 'tag_id'] AND cardinality(existing_cols) = 2) THEN
			RAISE EXCEPTION 'codex.entry_tags: constraint unique_entry_tag covers (%) but migration 0046 only drops a duplicate of (entry_id, tag_id). Rename or drop it as the schema owner and rerun.',
				array_to_string(existing_cols, ', ');
		END IF;
		ALTER TABLE codex.entry_tags DROP CONSTRAINT unique_entry_tag;
	END IF;

	-- An index is only accepted when the named relation is a valid, plain
	-- single-column btree index on the expected table and column; any other
	-- relation holding the name is an error, never a pass.
	FOR spec IN
		SELECT * FROM (VALUES
			('idx_entry_references_target_entry_id', 'entry_references', 'target_entry_id'),
			('idx_entry_tags_tag_id', 'entry_tags', 'tag_id')
		) AS v(idx, tbl, col)
	LOOP
		IF EXISTS (
			SELECT 1 FROM pg_index i
			JOIN pg_class ic ON ic.oid = i.indexrelid
			JOIN pg_class tc ON tc.oid = i.indrelid
			JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = i.indkey[0]
			WHERE ic.relnamespace = 'codex'::regnamespace
			  AND tc.relnamespace = 'codex'::regnamespace
			  AND ic.relname = spec.idx AND tc.relname = spec.tbl
			  AND ic.relam = (SELECT oid FROM pg_am WHERE amname = 'btree')
			  AND i.indnatts = 1 AND i.indpred IS NULL AND i.indisvalid
			  AND NOT i.indisunique AND i.indoption[0] = 0 AND i.indcollation[0] = a.attcollation
			  AND (SELECT o.opcdefault FROM pg_opclass o WHERE o.oid = i.indclass[0])
			  AND a.attname = spec.col
		) THEN
			CONTINUE;
		END IF;
		IF EXISTS (
			SELECT 1 FROM pg_class c
			WHERE c.relnamespace = 'codex'::regnamespace AND c.relname = spec.idx
		) THEN
			RAISE EXCEPTION 'codex.% exists but is not a valid btree index on codex.%(%) that is non-unique with default ordering, operator class and collation. Drop or rename it as the schema owner and rerun.',
				spec.idx, spec.tbl, spec.col;
		END IF;
		EXECUTE format('CREATE INDEX %I ON codex.%I USING btree (%I)', spec.idx, spec.tbl, spec.col);
	END LOOP;
END $$;
--> statement-breakpoint
DO $$
DECLARE
	missing text;
BEGIN
	-- Verify (never alter) that every constraint the snapshot declares exists
	-- with the expected type and ordered columns: a same-named CHECK, foreign
	-- key or key over other columns must not pass. pg_constraint is readable
	-- without table privileges.
	SELECT string_agg(expected.conname, ', ' ORDER BY expected.conname)
	INTO missing
	FROM (VALUES
		('admins', 'admins_pkey', 'p', ARRAY['id']),
		('admins', 'admins_email_unique', 'u', ARRAY['email']),
		('entries', 'entries_pkey', 'p', ARRAY['id']),
		('entry_references', 'entry_references_pkey', 'p', ARRAY['id']),
		('entry_references', 'unique_source_target', 'u', ARRAY['source_entry_id', 'target_entry_id']),
		('entry_tags', 'entry_tags_pkey', 'p', ARRAY['entry_id', 'tag_id']),
		('references', 'references_pkey', 'p', ARRAY['id']),
		('tags', 'tags_pkey', 'p', ARRAY['id']),
		('tags', 'tags_name_unique', 'u', ARRAY['name']),
		('user_submissions', 'user_submissions_pkey', 'p', ARRAY['id'])
	) AS expected(tbl, conname, contype, cols)
	WHERE NOT EXISTS (
		SELECT 1 FROM pg_constraint c
		JOIN pg_class r ON r.oid = c.conrelid
		WHERE r.relnamespace = 'codex'::regnamespace
		  AND r.relname = expected.tbl
		  AND c.conname = expected.conname
		  AND c.contype = expected.contype
		  AND NOT c.condeferrable
		  AND (
			SELECT array_agg(a.attname::text ORDER BY k.ord)
			FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
			JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
		  ) = expected.cols
	);
	IF missing IS NOT NULL THEN
		RAISE EXCEPTION 'codex schema is missing constraints required by migration 0046: %', missing;
	END IF;

	SELECT string_agg(r.relname || '.' || c.conname, ', ' ORDER BY r.relname, c.conname)
	INTO missing
	FROM (VALUES
		('admins', 'admins_pkey', ARRAY['id']),
		('admins', 'admins_email_unique', ARRAY['email']),
		('entries', 'entries_pkey', ARRAY['id']),
		('entry_references', 'entry_references_pkey', ARRAY['id']),
		('entry_references', 'unique_source_target', ARRAY['source_entry_id', 'target_entry_id']),
		('entry_tags', 'entry_tags_pkey', ARRAY['entry_id', 'tag_id']),
		('references', 'references_pkey', ARRAY['id']),
		('tags', 'tags_pkey', ARRAY['id']),
		('tags', 'tags_name_unique', ARRAY['name']),
		('user_submissions', 'user_submissions_pkey', ARRAY['id'])
	) AS expected(tbl, conname, cols)
	JOIN pg_class r ON r.relnamespace = 'codex'::regnamespace AND r.relname = expected.tbl
	JOIN pg_constraint c ON c.conrelid = r.oid
	WHERE c.contype IN ('p', 'u') AND c.condeferrable AND c.conname <> expected.conname
	  AND (
		SELECT array_agg(a.attname::text ORDER BY a.attname::text)
		FROM unnest(c.conkey) AS k(attnum)
		JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
	  ) = (SELECT array_agg(x ORDER BY x) FROM unnest(expected.cols) AS x);
	IF missing IS NOT NULL THEN
		RAISE EXCEPTION 'codex schema has DEFERRABLE keys that ON CONFLICT writes would infer instead of the expected ones: %', missing;
	END IF;

	SELECT string_agg(expected.idx, ', ' ORDER BY expected.idx)
	INTO missing
	FROM (VALUES
		('idx_entry_references_target_entry_id', 'entry_references', 'target_entry_id'),
		('idx_entry_tags_tag_id', 'entry_tags', 'tag_id')
	) AS expected(idx, tbl, col)
	WHERE NOT EXISTS (
		SELECT 1 FROM pg_index i
		JOIN pg_class ic ON ic.oid = i.indexrelid
		JOIN pg_class tc ON tc.oid = i.indrelid
		JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = i.indkey[0]
		WHERE ic.relnamespace = 'codex'::regnamespace
		  AND tc.relnamespace = 'codex'::regnamespace
		  AND ic.relname = expected.idx AND tc.relname = expected.tbl
		  AND ic.relam = (SELECT oid FROM pg_am WHERE amname = 'btree')
		  AND i.indnatts = 1 AND i.indpred IS NULL AND i.indisvalid
		  AND NOT i.indisunique AND i.indoption[0] = 0 AND i.indcollation[0] = a.attcollation
		  AND (SELECT o.opcdefault FROM pg_opclass o WHERE o.oid = i.indclass[0])
		  AND a.attname = expected.col
	);
	IF missing IS NOT NULL THEN
		RAISE EXCEPTION 'codex schema is missing indexes required by migration 0046: %', missing;
	END IF;
END $$;
