/**
 * The check `pnpm db:load:snapshot` runs on the restore script it builds from
 * a snapshot's dump, before psql applies it as a superuser. The dump is
 * untrusted, so every line must have one of the shapes
 * `pg_restore --data-only --disable-triggers` writes, and the rows may only
 * go to the manifest's own tables and columns. CI's obfuscate-db verify
 * (tooling/scripts) runs the same check on a snapshot it builds with its own
 * pg_restore, so a pg_restore change that CI's client picks up fails CI
 * instead of every load. Upgrade that client and the Postgres image the
 * loader runs in together.
 *
 * Feed it lines split only at "\n", as psql splits them (see `readLines` in
 * load-snapshot-io.ts).
 */

/** The part of a snapshot manifest the check reads. */
export interface RestoreScriptManifest {
  tables: Record<string, { columns: string[] }>;
}

/** The session settings pg_restore writes at the top of a data-only script. */
const RESTORE_SETTINGS = new Set([
  "SET check_function_bodies = false;",
  "SET client_encoding = 'UTF8';",
  "SET client_min_messages = warning;",
  "SET default_table_access_method = heap;",
  "SET default_tablespace = '';",
  "SET idle_in_transaction_session_timeout = 0;",
  "SET lock_timeout = 0;",
  "SET row_security = off;",
  "SET SESSION AUTHORIZATION DEFAULT;",
  "SET standard_conforming_strings = on;",
  "SET statement_timeout = 0;",
  "SET transaction_timeout = 0;",
  "SET xmloption = content;",
  "SELECT pg_catalog.set_config('search_path', '', false);",
]);

const IDENT = String.raw`(?:[a-z_][a-z0-9_$]*|"(?:[^"]|"")+")`;
const TRIGGERS_LINE = new RegExp(
  String.raw`^ALTER TABLE (?:ONLY )?public\.(${IDENT}) (DISABLE|ENABLE) TRIGGER ALL;$`,
);
const COPY_LINE = new RegExp(
  String.raw`^COPY public\.(${IDENT}) \((${IDENT}(?:, ${IDENT})*)\) FROM stdin;$`,
);

const unquote = (ident: string) =>
  ident.startsWith('"') ? ident.slice(1, -1).replaceAll('""', '"') : ident;

/** The manifest key for a table named in the script, if the manifest lists it. */
function tableOf(
  ident: string | undefined,
  manifest: RestoreScriptManifest,
): string | null {
  const key = `public.${unquote(ident ?? "")}`;
  return key in manifest.tables ? key : null;
}

function columnsFit(
  list: string,
  table: { columns: string[] } | undefined,
): boolean {
  const names = list.match(new RegExp(IDENT, "g")) ?? [];
  return names.every((c) => table?.columns.includes(unquote(c)) ?? false);
}

/** What kind of line was refused. Never quotes it: it may hold row data. */
function kindOf(line: string): string {
  if (line.startsWith("\\")) return "a psql command";
  const setting = /^SET ([a-z_]+) /.exec(line);
  if (setting) return `the setting ${setting[1]}`;
  if (line.startsWith("ALTER TABLE ")) return "a trigger change";
  if (line.startsWith("COPY ")) return "a COPY statement";
  return "a statement";
}

export async function checkRestoreScript(
  lines: Iterable<string> | AsyncIterable<string>,
  manifest: RestoreScriptManifest,
): Promise<void> {
  const refuse = (why: string) =>
    new Error(`The snapshot's restore script ${why}; not loading it.`);
  // psql refuses every backslash command between \restrict and \unrestrict
  // with the same key, which the dump can't know.
  let key: string | null = null;
  let unrestricted = false;
  // Each table's rows sit between DISABLE and ENABLE of its own triggers.
  let disabled: string | null = null;
  let copying = false;
  let n = 0;
  for await (const line of lines) {
    n++;
    // psql reads \r as a space inside a line, and pg_dump's text format
    // escapes both \r and NUL, so either one means a line psql would read
    // differently from this check.
    if (/[\r\0]/.test(line))
      throw refuse(`has a control character on line ${n}`);
    if (copying) {
      if (line === "\\.") copying = false;
      continue;
    }
    if (line === "" || /^--(?: .*)?$/.test(line)) continue;
    if (unrestricted)
      throw refuse(`has a line after \\unrestrict on line ${n}`);
    if (key === null) {
      const restrict = /^\\restrict ([A-Za-z0-9]+)$/.exec(line);
      if (!restrict) throw refuse("does not start with \\restrict");
      key = restrict[1] ?? "";
      continue;
    }
    if (line === `\\unrestrict ${key}`) {
      if (disabled) throw refuse(`leaves the triggers of ${disabled} off`);
      unrestricted = true;
      continue;
    }
    if (disabled === null && RESTORE_SETTINGS.has(line)) continue;
    const triggers = TRIGGERS_LINE.exec(line);
    const toggled = triggers && tableOf(triggers[1], manifest);
    if (toggled && triggers[2] === "DISABLE" && disabled === null) {
      disabled = toggled;
      continue;
    }
    if (toggled && triggers[2] === "ENABLE" && disabled === toggled) {
      disabled = null;
      continue;
    }
    const copy = COPY_LINE.exec(line);
    const table = copy && tableOf(copy[1], manifest);
    if (
      table &&
      table === disabled &&
      columnsFit(copy[2] ?? "", manifest.tables[table])
    ) {
      copying = true;
      continue;
    }
    throw refuse(`has ${kindOf(line)} on line ${n}`);
  }
  if (copying) throw refuse(`ends inside the rows for ${disabled}`);
  if (key === null) throw refuse("does not start with \\restrict");
  if (!unrestricted) throw refuse("has no matching \\unrestrict line");
}
