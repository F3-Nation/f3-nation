import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import type { AppDb } from "@acme/db/client";
import { sql } from "@acme/db";

import { db } from "./test-utils";

type Tx = Parameters<Parameters<AppDb["transaction"]>[0]>[0];

const rollback = new Error("rollback review activity fixture");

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

const activity = sql`SELECT capture_missing, qualifying, with_edits, email_added, logistics, to_jsonb(weeks) AS weeks FROM public.review_activity(
  ARRAY[-101], '2000-01-01', '2000-02-12 00:00Z', '2000-02-19 00:00Z'
)`;

// Use the same id across kinds. Move their inserts before the first window
// to establish known coverage without relying on the seed's audit dates.
async function seed(tx: Tx) {
  await tx.execute(sql`INSERT INTO public.orgs (id, name, is_active, org_type, last_annual_review)
    VALUES (-101, 'Test region', true, 'region', NULL), (-102, 'Sibling', true, 'region', NULL)`);
  await tx.execute(sql`INSERT INTO public.locations (id, org_id, name, is_active, last_annual_review)
    VALUES (-101, -101, 'Park', true, '1999-12-31')`);
  await tx.execute(sql`INSERT INTO public.events (id, org_id, name, is_active, is_private, highlight, start_date, last_annual_review)
    VALUES (-101, -101, 'Workout', true, true, false, '1999-12-31', NULL)`);
  for (const table of ["orgs", "locations", "events"]) {
    await tx.execute(sql`UPDATE public_history.${sql.identifier(table)}
      SET changed_at = '2000-01-01 00:00Z' WHERE row_id = '-101' AND op = 'I'`);
  }
}

describe("annual review activity", () => {
  it("uses the audited tables' owner", async () => {
    expect(
      await db.execute(sql`SELECT proowner = relowner AS same_owner FROM pg_proc, pg_class
      WHERE pg_proc.oid='public.review_activity(integer[],date,timestamptz,timestamptz)'::regprocedure AND pg_class.oid='public.orgs'::regclass`),
    ).toEqual([{ same_owner: true }]);
  });
  it("requires audit access for the trigger owner and preserves only the dump reader's SELECT", async () =>
    fixture(async (tx) => {
      const migration = readFileSync(
        new URL(
          "../../../db/drizzle/0048_review_activity.sql",
          import.meta.url,
        ),
        "utf8",
      );
      const install = async (connection: Tx) => {
        for (const statement of migration.split("--> statement-breakpoint")) {
          await connection.execute(sql.raw(statement));
        }
      };
      await tx.execute(
        sql`DROP FUNCTION public.review_activity(integer[],date,timestamptz,timestamptz)`,
      );
      await tx.execute(sql`DROP TRIGGER review_activity_reload ON public.orgs`);
      await tx.execute(
        sql`DROP FUNCTION audit.mark_review_activity_boundary()`,
      );
      await tx.execute(sql`DROP TABLE audit.review_activity_boundary`);
      await tx.execute(sql`CREATE ROLE review_probe_owner NOLOGIN`);
      await tx.execute(sql`DO $$ BEGIN
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'staging_refresh') THEN
          CREATE ROLE staging_refresh NOLOGIN;
        END IF;
      END $$`);
      await tx.execute(
        sql`ALTER DEFAULT PRIVILEGES IN SCHEMA audit GRANT SELECT, UPDATE ON TABLES TO staging_refresh`,
      );
      for (const table of ["orgs", "locations", "events"]) {
        await tx.execute(
          sql`ALTER TABLE public.${sql.identifier(table)} OWNER TO review_probe_owner`,
        );
      }
      await expect(tx.transaction(install)).rejects.toMatchObject({
        cause: {
          message:
            "The public.orgs owner needs USAGE on schema audit to record review reloads",
        },
      });
      await tx.execute(
        sql`GRANT USAGE, CREATE ON SCHEMA audit TO review_probe_owner`,
      );
      await install(tx);
      await tx.execute(sql`TRUNCATE public.orgs CASCADE`);
      expect(
        await tx.execute(sql`SELECT
        has_table_privilege('staging_refresh', 'audit.review_activity_boundary', 'SELECT') AS can_read,
        has_table_privilege('staging_refresh', 'audit.review_activity_boundary', 'UPDATE') AS can_write
        FROM audit.review_activity_boundary`),
      ).toEqual([{ can_read: true, can_write: false }]);
    }));

  it("keeps weekly counts when the campaign has not started", async () =>
    fixture(async (tx) => {
      await seed(tx);
      expect(
        await tx.execute(
          sql`SELECT qualifying,with_edits,email_added,logistics,to_jsonb(weeks) AS weeks FROM public.review_activity(ARRAY[-101],'2000-01-01','2000-02-19 00:00Z','2000-02-19 00:00Z')`,
        ),
      ).toEqual([
        {
          qualifying: null,
          with_edits: null,
          email_added: null,
          logistics: null,
          weeks: [0, 0, 0, 0, 0, 0, 0],
        },
      ]);
    }));
  it("cannot attribute retained edits to replacement records after a staging reload", async () =>
    fixture(async (tx) => {
      await seed(tx);
      await tx.execute(
        sql`INSERT INTO public_history.orgs(row_id,op,changed_at,old_row,new_row) VALUES ('-101','U','2000-02-13','{"is_active":true}','{"name":"Other","last_annual_review":"2000-01-01"}')`,
      );
      expect(await tx.execute(activity)).toMatchObject([{ qualifying: 1 }]);
      await tx.execute(sql`TRUNCATE public.orgs CASCADE`);
      await seed(tx);
      expect(await tx.execute(activity)).toMatchObject([
        { qualifying: null, weeks: Array(7).fill(null) },
      ]);
      await tx.execute(
        sql`UPDATE audit.review_activity_boundary SET since='2000-02-14 00:00Z'`,
      );
      expect(
        await tx.execute(
          sql`SELECT qualifying,to_jsonb(weeks) AS weeks FROM public.review_activity(ARRAY[-101],'2000-01-01','2000-02-14','2000-02-26')`,
        ),
      ).toEqual([
        { qualifying: 0, weeks: [null, null, null, null, null, null, 0] },
      ]);
    }));
  it("requires explicit execute permission and does not grant raw history access", async () =>
    fixture(async (tx) => {
      await tx.execute(sql`CREATE ROLE review_activity_reader NOLOGIN`);
      await tx.execute(
        sql`GRANT USAGE ON SCHEMA public TO review_activity_reader`,
      );
      await expect(
        tx.transaction(async (sp) => {
          await sp.execute(sql`SET LOCAL ROLE review_activity_reader`);
          await sp.execute(activity);
        }),
      ).rejects.toMatchObject({ cause: { code: "42501" } });
      await tx.execute(
        sql`GRANT EXECUTE ON FUNCTION public.review_activity(integer[], date, timestamptz, timestamptz) TO review_activity_reader`,
      );
      await tx.execute(sql`SET LOCAL ROLE review_activity_reader`);
      await expect(tx.execute(activity)).resolves.toEqual([
        {
          capture_missing: false,
          qualifying: null,
          with_edits: null,
          email_added: null,
          logistics: null,
          weeks: [null, null, null, null, null, null, null],
        },
      ]);
      await expect(
        tx.transaction(async (sp) => {
          await sp.execute(
            sql`SELECT old_row FROM public_history.orgs LIMIT 1`,
          );
        }),
      ).rejects.toMatchObject({ cause: { code: "42501" } });
    }));
  it("reports a measured zero only in periods covered by every source", async () =>
    fixture(async (tx) => {
      await seed(tx);
      await tx.execute(
        sql`UPDATE public_history.locations SET changed_at = '2000-02-05 00:00Z' WHERE row_id = '-101'`,
      );
      await expect(tx.execute(activity)).resolves.toEqual([
        {
          capture_missing: false,
          qualifying: 0,
          with_edits: 0,
          email_added: 0,
          logistics: 0,
          weeks: [null, null, null, null, null, 0, 0],
        },
      ]);
      await tx.execute(
        sql`ALTER TABLE public.locations DISABLE TRIGGER zz_audit_locations`,
      );
      await expect(tx.execute(activity)).resolves.toMatchObject([
        {
          capture_missing: true,
          qualifying: null,
          weeks: [null, null, null, null, null, null, null],
        },
      ]);
    }));
  it("counts qualifying saves, not inserts or later edits, across distinct kinds in the current scope", async () =>
    fixture(async (tx) => {
      await seed(tx);
      await tx.execute(sql`UPDATE public.orgs SET last_annual_review = '2000-01-01'
        WHERE id IN (-101, -102)`);
      await tx.execute(
        sql`UPDATE public.orgs SET email = 'later@example.invalid' WHERE id = -101`,
      );
      await tx.execute(sql`UPDATE public.locations SET last_annual_review = '2000-01-02',
        email = 'added@example.invalid', latitude = 0, longitude = 0 WHERE id = -101`);
      await tx.execute(sql`UPDATE public.events SET last_annual_review = '2000-01-01',
        start_time = '05:00' WHERE id = -101`);
      await tx.execute(
        sql`UPDATE public.events SET last_annual_review = '1999-12-31' WHERE id = -101`,
      );
      await tx.execute(sql`UPDATE public.events SET last_annual_review = '2000-02-01',
        start_time = '06:00' WHERE id = -101`);
      for (const table of ["orgs", "locations", "events"]) {
        await tx.execute(sql`UPDATE public_history.${sql.identifier(table)}
          SET changed_at = '2000-02-12 00:00Z' WHERE row_id IN ('-101', '-102') AND op = 'U'`);
      }
      await expect(tx.execute(activity)).resolves.toEqual([
        {
          capture_missing: false,
          qualifying: 3,
          with_edits: 2,
          email_added: 1,
          logistics: 2,
          weeks: [0, 0, 0, 0, 0, 0, 3],
        },
      ]);
      await tx.execute(
        sql`UPDATE public.events SET is_active = false WHERE id = -101`,
      );
      expect(await tx.execute(activity)).toEqual([
        {
          capture_missing: false,
          qualifying: 2,
          with_edits: 1,
          email_added: 1,
          logistics: 1,
          weeks: [0, 0, 0, 0, 0, 0, 2],
        },
      ]);
      await tx.execute(
        sql`UPDATE public.events SET is_active = true, org_id = -102 WHERE id = -101`,
      );
      await tx.execute(
        sql`UPDATE public.locations SET is_active = false WHERE id = -101`,
      );
      await expect(tx.execute(activity)).resolves.toEqual([
        {
          capture_missing: false,
          qualifying: 1,
          with_edits: 0,
          email_added: 0,
          logistics: 0,
          weeks: [0, 0, 0, 0, 0, 0, 1],
        },
      ]);
    }));
  it("ignores bookkeeping and blank formatting but recognizes a new non-blank email", async () =>
    fixture(async (tx) => {
      await seed(tx);
      await tx.execute(sql`INSERT INTO public_history.orgs (row_id, op, changed_at, old_row, new_row)
        VALUES ('-101', 'U', '2000-02-12 10:00Z',
          '{"is_active":true,"name":"Test region","updated":"a","ao_count":0}',
          '{"is_active":false,"name":" Test   region ","updated":"b","ao_count":1,
            "meta":{"qLineup":"changed"},"email":"  ","last_annual_review":"2000-01-01"}')`);
      await expect(tx.execute(activity)).resolves.toEqual([
        {
          capture_missing: false,
          qualifying: 1,
          with_edits: 0,
          email_added: 0,
          logistics: 0,
          weeks: [0, 0, 0, 0, 0, 0, 0],
        },
      ]);
      await tx.execute(sql`INSERT INTO public_history.locations (row_id, op, changed_at, old_row, new_row)
        VALUES ('-101', 'U', '2000-02-13 10:00Z',
          '{"is_active":true,"email":"  "}',
          '{"is_active":true,"email":"added@example.invalid","last_annual_review":"2000-01-01"}')`);
      await expect(tx.execute(activity)).resolves.toEqual([
        {
          capture_missing: false,
          qualifying: 2,
          with_edits: 1,
          email_added: 1,
          logistics: 0,
          weeks: [0, 0, 0, 0, 0, 0, 1],
        },
      ]);
    }));
  it.each([
    "latitude",
    "longitude",
    "address_street",
    "start_time",
    "location_id",
    "day_of_week",
  ])(
    "counts a %s change once without treating email replacement as an addition",
    async (field) =>
      fixture(async (tx) => {
        await seed(tx);
        const source = ["latitude", "longitude", "address_street"].includes(
          field,
        )
          ? "locations"
          : "events";
        await tx.execute(sql`INSERT INTO public_history.${sql.identifier(source)} (row_id, op, changed_at, old_row, new_row)
          VALUES ('-101', 'U', '2000-02-13 00:00Z',
            '{"is_active":true,"email":"old@example.invalid"}',
            jsonb_build_object(${field}::text, 'changed', 'email', 'new@example.invalid', 'last_annual_review', '2000-01-01'))`);
        await expect(tx.execute(activity)).resolves.toMatchObject([
          {
            qualifying: 1,
            with_edits: 1,
            email_added: 0,
            logistics: 1,
          },
        ]);
      }),
  );

  it("uses half-open weeks and campaign bounds, with active status from before the update", async () =>
    fixture(async (tx) => {
      await seed(tx);
      await tx.execute(sql`INSERT INTO public_history.orgs (row_id, op, changed_at, old_row, new_row)
        SELECT '-101', 'U', t::timestamptz, jsonb_build_object('is_active',was_active),
          '{"name":"Changed","last_annual_review":"2000-01-01"}'
        FROM (VALUES
          ('2000-01-01 00:00Z', true),
          ('2000-01-07 23:59:59.999999Z', true),
          ('2000-01-08 00:00Z', true),
          ('2000-02-11 23:59:59.999999Z', true),
          ('2000-02-12 00:00Z', false),
          ('2000-02-19 00:00Z', true)
        ) AS dates(t, was_active)`);
      await tx.execute(sql`INSERT INTO public_history.events (row_id, op, changed_at, old_row, new_row)
        VALUES ('-101','U','2000-02-19 00:00Z','{"is_active":true}','{"name":"Outside"}'),
               ('-101','U','2000-02-14 00:00Z','{"is_active":true,"last_annual_review":"2000-01-01"}','{"last_annual_review":"2000-01-02"}')`);
      await expect(tx.execute(activity)).resolves.toEqual([
        {
          capture_missing: false,
          qualifying: 0,
          with_edits: 0,
          email_added: 0,
          logistics: 0,
          weeks: [1, 1, 0, 0, 0, 1, 1],
        },
      ]);
    }));
});
