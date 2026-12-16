import { describe, expect, it } from "vitest";

import { checkRestoreScript } from "./restore-script-check";

const manifest = {
  tables: {
    "public.orgs": { columns: ["id", "name"] },
    "public.users": { columns: ["id", "email"] },
  },
};

// The shape pg_restore 18 writes for `--data-only --disable-triggers`.
const realShape = (body: string[] = []) => [
  "--",
  "-- PostgreSQL database dump",
  "--",
  "",
  "\\restrict AbC123",
  "",
  "-- Dumped from database version 18.7",
  "SET statement_timeout = 0;",
  "SET client_encoding = 'UTF8';",
  "SET standard_conforming_strings = on;",
  "SELECT pg_catalog.set_config('search_path', '', false);",
  "SET check_function_bodies = false;",
  "SET xmloption = content;",
  "SET client_min_messages = warning;",
  "SET row_security = off;",
  "SET SESSION AUTHORIZATION DEFAULT;",
  "",
  "--",
  "-- Data for Name: orgs; Type: TABLE DATA; Schema: public; Owner: -",
  "--",
  "",
  "ALTER TABLE public.orgs DISABLE TRIGGER ALL;",
  "",
  "COPY public.orgs (id, name) FROM stdin;",
  "1\tF3 Nation",
  "2\t\\N",
  "\\.",
  "",
  "ALTER TABLE public.orgs ENABLE TRIGGER ALL;",
  ...body,
  "",
  "-- PostgreSQL database dump complete",
  "",
  "\\unrestrict AbC123",
  "",
];

// The first line `body` adds to realShape, counted from 1.
const BODY_LINE = 30;

const refusal = async (lines: Iterable<string>) => {
  const err = await checkRestoreScript(lines, manifest).catch(
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(Error);
  return (err as Error).message;
};

describe("checkRestoreScript", () => {
  it("accepts the script pg_restore writes for the manifest's tables", async () => {
    await expect(
      checkRestoreScript(realShape(), manifest),
    ).resolves.toBeUndefined();
  });

  it("reads quoted identifiers and lines from an async source", async () => {
    const quoted = {
      tables: { "public.order": { columns: ["id", "Name"] } },
    };
    async function* lines() {
      await Promise.resolve();
      yield "\\restrict k";
      yield 'ALTER TABLE ONLY public."order" DISABLE TRIGGER ALL;';
      yield 'COPY public."order" (id, "Name") FROM stdin;';
      yield "1\tx";
      yield "\\.";
      yield 'ALTER TABLE ONLY public."order" ENABLE TRIGGER ALL;';
      yield "\\unrestrict k";
    }
    await expect(checkRestoreScript(lines(), quoted)).resolves.toBeUndefined();
  });

  const injected: [string, string[], RegExp][] = [
    ["SQL after a block of rows", ["DROP TABLE public.users;"], /a statement/],
    [
      "a COPY from a program",
      ["COPY public.orgs (id) FROM PROGRAM 'id';"],
      /a COPY statement/,
    ],
    [
      "a COPY into another table",
      ["COPY public.roles (id) FROM stdin;", "\\."],
      /a COPY statement/,
    ],
    [
      "a COPY of an unlisted column",
      ["COPY public.orgs (id, x) FROM stdin;", "\\."],
      /a COPY statement/,
    ],
    [
      "a second statement on a SET line",
      ["SET row_security = off; DROP TABLE x;"],
      /the setting row_security/,
    ],
    [
      "an unlisted setting",
      ["SET session_replication_role = replica;"],
      /the setting session_replication_role/,
    ],
    [
      "another value for a listed setting",
      ["SET client_encoding = 'SJIS';"],
      /the setting client_encoding/,
    ],
    ["a DO block", ["DO $$ BEGIN PERFORM 1; END $$;"], /a statement/],
    ["a psql command", ["\\! touch /tmp/pwned"], /a psql command/],
    [
      "a trigger change on a table the manifest doesn't list",
      ["ALTER TABLE public.roles DISABLE TRIGGER ALL;"],
      /a trigger change/,
    ],
    [
      "rows for a table whose triggers are still on",
      ["COPY public.users (id) FROM stdin;", "\\."],
      /a COPY statement/,
    ],
  ];
  it.each(injected)(
    "refuses %s, describing the line without quoting it",
    async (_, body, kind) => {
      const message = await refusal(realShape(body));
      expect(message).toMatch(
        new RegExp(
          `^The snapshot's restore script has .* on line ${BODY_LINE}\\b`,
        ),
      );
      expect(message).toMatch(kind);
      expect(message).not.toContain(body[0]);
    },
  );

  // psql ends a line only at \n and reads \r as a space, so a \r would let
  // one physical line hide SQL from a checker that split there too.
  it.each([
    [
      "a carriage return after a COPY header",
      ["COPY public.orgs (id) FROM stdin;\rSELECT 1;"],
    ],
    ["a carriage return after a comment", ["-- note\rDROP TABLE public.orgs;"]],
    ["a carriage return in row data", ["3\tx\ry"]],
    ["a NUL byte", ["SET row_security = off;\0DROP TABLE public.orgs;"]],
  ])("refuses %s", async (_, body) => {
    const lines = realShape();
    lines.splice(25, 0, ...body);
    expect(await refusal(lines)).toMatch(
      /has a control character on line 26\b/,
    );
  });

  it("refuses a script that ends inside a block of rows", async () => {
    expect(
      await refusal([
        "\\restrict k",
        "ALTER TABLE public.orgs DISABLE TRIGGER ALL;",
        "COPY public.orgs (id) FROM stdin;",
        "1",
      ]),
    ).toMatch(/ends inside the rows for public\.orgs/);
  });

  it("refuses a script that leaves a table's triggers off", async () => {
    expect(
      await refusal([
        "\\restrict k",
        "ALTER TABLE public.orgs DISABLE TRIGGER ALL;",
        "COPY public.orgs (id) FROM stdin;",
        "\\.",
        "\\unrestrict k",
      ]),
    ).toMatch(/leaves the triggers of public\.orgs off/);
  });

  it.each([
    [
      "no restrict line",
      ["SET row_security = off;"],
      /does not start with \\restrict/,
    ],
    [
      "no unrestrict line",
      ["\\restrict k", "SET row_security = off;"],
      /has no matching \\unrestrict line/,
    ],
    [
      "an unrestrict line with another key",
      ["\\restrict k", "\\unrestrict other"],
      /has a psql command on line 2\b/,
    ],
    [
      "a second restrict line",
      ["\\restrict k", "\\restrict k", "\\unrestrict k"],
      /has a psql command on line 2\b/,
    ],
    [
      "lines after unrestrict",
      ["\\restrict k", "\\unrestrict k", "SET row_security = off;"],
      /has a line after \\unrestrict on line 3\b/,
    ],
  ])("refuses a script with %s", async (_, lines, message) => {
    expect(await refusal(lines)).toMatch(message);
  });
});
