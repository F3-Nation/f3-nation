import { createLogger, setErrorReporter } from "./index";
import { redactDatabaseError } from "./redact";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  setErrorReporter(() => undefined);
  vi.restoreAllMocks();
});

const SQL = "select id from users where email = $1";
const PII = "a@b.c";

const queryError = (cause?: unknown) =>
  Object.assign(new Error(`Failed query: ${SQL}\nparams: ${PII}`, { cause }), {
    query: SQL,
    params: [PII],
  });

describe("redactDatabaseError", () => {
  it("redacts the params from the message, stack and fields", () => {
    const original = queryError();
    const safe = redactDatabaseError(original) as Error & {
      query: string;
      params?: unknown;
    };
    expect(safe.message).toBe(`Failed query: ${SQL}\nparams: [redacted]`);
    expect(safe.stack).toContain(`params: [redacted]`);
    expect(safe.query).toBe(SQL);
    expect(safe).not.toHaveProperty("params");
    expect(safe).toBeInstanceOf(Error);
    expect(JSON.stringify({ ...safe, stack: safe.stack })).not.toContain(PII);
    // The caller's error is untouched.
    expect(original.message).toContain(PII);
    expect(original.params).toEqual([PII]);
  });

  it("redacts every query error in the cause chain and keeps the chain", () => {
    const driver = Object.assign(
      new Error('invalid input syntax for type uuid: "a@b.c"'),
      { code: "22P02" },
    );
    const wrapper = new Error("Internal server error", {
      cause: queryError(driver),
    });
    const safe = redactDatabaseError(wrapper);
    expect(safe.message).toBe("Internal server error");
    const safeQuery = safe.cause as Error;
    expect(safeQuery.message).toBe(`Failed query: ${SQL}\nparams: [redacted]`);
    const safeDriver = safeQuery.cause as Error & { code: string };
    expect(safeDriver.message).toBe(
      'invalid input syntax for type uuid: "[redacted]"',
    );
    expect(safeDriver.code).toBe("22P02");
    expect(safeDriver.stack).not.toContain(PII);
    // pino joins every cause's message and stack into the log line.
    const serialized = pino.stdSerializers.err(safe);
    expect(serialized.message).toContain("invalid input syntax for type uuid");
    expect(JSON.stringify(serialized)).not.toContain(PII);
  });

  it("drops postgres.js parameters and args fields", () => {
    const driver = Object.assign(new Error("boom"), {
      name: "PostgresError",
      parameters: [PII],
      args: [PII],
      code: "XX000",
    });
    const safe = redactDatabaseError(driver);
    expect(safe).not.toHaveProperty("parameters");
    expect(safe).not.toHaveProperty("args");
    expect(safe).toMatchObject({ code: "XX000", message: "boom" });
  });

  it("returns errors with nothing to redact unchanged", () => {
    const plain = new Error('Validation failed: "name"', {
      cause: new Error("inner"),
    });
    expect(redactDatabaseError(plain)).toBe(plain);
    expect(redactDatabaseError("not an error")).toBe("not an error");
    const nonErrorCause = new Error("outer", { cause: `params: ${PII}` });
    expect(redactDatabaseError(nonErrorCause)).toBe(nonErrorCause);
  });

  it("drops a cyclic cause instead of logging it raw", () => {
    const cyclic = queryError();
    cyclic.cause = new Error("wrapper", { cause: cyclic });
    const serialized = pino.stdSerializers.err(redactDatabaseError(cyclic));
    expect(serialized.message).toContain("params: [redacted]: wrapper");
    expect(JSON.stringify(serialized)).not.toContain(PII);
  });

  it("drops causes past the depth bound instead of logging them raw", () => {
    let deep: Error = queryError();
    for (let i = 0; i < 12; i++)
      deep = new Error(`level ${i}`, { cause: deep });
    const serialized = pino.stdSerializers.err(redactDatabaseError(deep));
    expect(serialized.message).toMatch(/^level 11: level 10/);
    expect(serialized.message).not.toContain("level 0");
    expect(serialized.message).not.toContain("Failed query");
    expect(JSON.stringify(serialized)).not.toContain(PII);
  });

  it("drops a missing stack instead of inventing one", () => {
    const error = queryError();
    error.stack = undefined;
    const safe = redactDatabaseError(error);
    expect(safe.message).toBe(`Failed query: ${SQL}\nparams: [redacted]`);
    expect(safe.stack).toBeUndefined();
    expect(JSON.stringify({ ...safe })).not.toContain(PII);
  });

  it("drops a stack whose header can't be matched to the message", () => {
    const error = queryError();
    error.stack = `Error: something else\n    at ${PII}`;
    expect(redactDatabaseError(error).stack).toBeUndefined();
  });

  const postgresError = (code: string, detail: string) =>
    Object.assign(new Error("violation"), {
      name: "PostgresError",
      code,
      detail,
      table_name: "users",
      column_name: "phone",
      constraint_name: "users_email_key",
    });

  it.each([
    [
      "23502",
      `Failing row contains (12, null, ${PII}).`,
      "Failing row contains [redacted]",
    ],
    [
      "23514",
      `Failing row contains (12, ${PII}, x).`,
      "Failing row contains [redacted]",
    ],
    [
      "23505",
      `Key (email)=(${PII}) already exists.`,
      "Key (email)=[redacted] already exists.",
    ],
    [
      "23505",
      `Key (org_id, email)=(7, x) already exists.) ${PII}) already exists.`,
      "Key (org_id, email)=[redacted] already exists.",
    ],
    [
      "23503",
      `Key (home_region_id)=(${PII}) is not present in table "orgs".`,
      'Key (home_region_id)=[redacted] is not present in table "orgs".',
    ],
    [
      "23503",
      `Key (org_id)=(${PII}) already exists. ${PII}) is not present in table "orgs".`,
      'Key (org_id)=[redacted] is not present in table "orgs".',
    ],
    ["23505", `Key (email)=(${PII}`, "Key (email)=[redacted]"],
    ["XX000", `${PII} )=(x) already exists.`, "[redacted]"],
    ["XX000", `Something about ${PII}`, "[redacted]"],
  ])(
    "redacts the values in a %s detail when the driver error is logged itself",
    (code, detail, expected) => {
      const error = postgresError(code, detail);
      const serialized = pino.stdSerializers.err(redactDatabaseError(error));
      expect(serialized).toMatchObject({
        detail: expected,
        code,
        table_name: "users",
        column_name: "phone",
        constraint_name: "users_email_key",
      });
      expect(JSON.stringify(serialized)).not.toContain(PII);
      expect(error.detail).toBe(detail);
    },
  );

  it("redacts detail below a failed query even without a SQLSTATE", () => {
    const driver = Object.assign(new Error("violation"), {
      detail: `Failing row contains (${PII}).`,
    });
    // pino logs only a cause's message and stack, but the copy is what an
    // error reporter given it would see, so its detail is redacted too.
    const safe = redactDatabaseError(queryError(driver));
    expect((safe.cause as { detail: string }).detail).toBe(
      "Failing row contains [redacted]",
    );
  });

  it("redacts a driver error matched only by its SQLSTATE", () => {
    const error = Object.assign(new Error("violation"), {
      code: "23505",
      detail: `Key (email)=(${PII}) already exists.`,
    });
    expect((redactDatabaseError(error) as { detail: string }).detail).toBe(
      "Key (email)=[redacted] already exists.",
    );
  });

  it("redacts a driver error matched only by the PostgresError name", () => {
    const error = Object.assign(new Error("violation"), {
      name: "PostgresError",
      detail: `Key (email)=(${PII}) already exists.`,
    });
    expect((redactDatabaseError(error) as { detail: string }).detail).toBe(
      "Key (email)=[redacted] already exists.",
    );
  });

  it("does not treat a non-SQLSTATE code as a database error", () => {
    const error = Object.assign(new Error("not a database error"), {
      code: "ERR_SOMETHING",
      detail: "kept",
    });
    expect(redactDatabaseError(error)).toBe(error);
  });

  it("redacts an error stored on another property", () => {
    const error = Object.assign(new Error("save failed"), {
      original: queryError(),
    });
    const serialized = pino.stdSerializers.err(redactDatabaseError(error));
    expect(serialized.original).toMatchObject({
      message: `Failed query: ${SQL}\nparams: [redacted]`,
    });
    expect(JSON.stringify(serialized)).not.toContain(PII);
  });

  it("redacts a cause that is a function", () => {
    const error = Object.assign(new Error("outer"), {
      cause: () => queryError(),
    });
    const serialized = pino.stdSerializers.err(redactDatabaseError(error));
    expect(serialized.message).toBe(
      `outer: Failed query: ${SQL}\nparams: [redacted]`,
    );
    expect(JSON.stringify(serialized)).not.toContain(PII);
  });

  it("does not call a prototype cause method while serializing", () => {
    class Wrapped extends Error {}
    // A method, not an own property: the copy has no private state, so
    // calling the inherited method while writing the line would throw.
    Object.defineProperty(Wrapped.prototype, "cause", {
      value(): never {
        throw new Error(`params: ${PII}`);
      },
    });
    const serialized = pino.stdSerializers.err(
      redactDatabaseError(new Wrapped("outer")),
    );
    expect(serialized.message).toBe("outer");
    expect(JSON.stringify(serialized)).not.toContain(PII);
  });

  it("redacts a query error stored on a non-array errors property", () => {
    const error = Object.assign(new Error("outer"), { errors: queryError() });
    const serialized = pino.stdSerializers.err(redactDatabaseError(error));
    expect(serialized.errors).toMatchObject({
      message: `Failed query: ${SQL}\nparams: [redacted]`,
    });
    expect(JSON.stringify(serialized)).not.toContain(PII);
  });

  it("leaves a nested array and record unchanged when they hold no query values", () => {
    const meta = Object.create(null) as Record<string, unknown>;
    meta.tag = "kept";
    const error = Object.assign(new Error("outer"), {
      failures: [new Error("plain"), "note"],
      context: { note: "kept" },
      meta,
    });
    expect(redactDatabaseError(error)).toBe(error);
  });

  it("redacts a query error nested one level down", () => {
    const error = Object.assign(new Error("outer"), {
      failures: [queryError()],
      context: { inner: queryError() },
    });
    const serialized = pino.stdSerializers.err(redactDatabaseError(error));
    const failures: unknown = serialized.failures;
    const context: unknown = serialized.context;
    expect(Array.isArray(failures) ? failures[0] : undefined).toMatchObject({
      message: `Failed query: ${SQL}\nparams: [redacted]`,
    });
    expect(
      context !== null &&
        typeof context === "object" &&
        "inner" in context &&
        context.inner,
    ).toMatchObject({
      message: `Failed query: ${SQL}\nparams: [redacted]`,
    });
    expect(JSON.stringify(serialized)).not.toContain(PII);
  });

  it("drops a cause function that throws", () => {
    const error = Object.assign(new Error("outer"), {
      cause: () => {
        throw new Error(`params: ${PII}`);
      },
    });
    const serialized = pino.stdSerializers.err(redactDatabaseError(error));
    expect(serialized.message).toBe("outer");
    expect(JSON.stringify(serialized)).not.toContain(PII);
  });

  it("leaves detail alone outside a database error", () => {
    const error = Object.assign(new Error("not a database error"), {
      detail: "kept",
    });
    expect(redactDatabaseError(error)).toBe(error);
  });

  it("redacts the members of an AggregateError", () => {
    const aggregate = new AggregateError(
      [queryError(), new Error("unrelated"), "not an error"],
      "all attempts failed",
    );
    const safe = redactDatabaseError(aggregate);
    expect(safe).toBeInstanceOf(AggregateError);
    const serialized = pino.stdSerializers.err(safe);
    expect(serialized.aggregateErrors).toHaveLength(3);
    expect(JSON.stringify(serialized)).toContain("unrelated");
    expect(JSON.stringify(serialized)).not.toContain(PII);
    expect(aggregate.errors[0]).toMatchObject({ params: [PII] });
  });

  it("drops an AggregateError member that is already in the chain", () => {
    const aggregate = new AggregateError([], "retry failed");
    Object.assign(aggregate, { errors: [queryError(), aggregate] });
    const safe = redactDatabaseError(aggregate) as AggregateError;
    expect(safe.errors).toHaveLength(1);
    expect(JSON.stringify(pino.stdSerializers.err(safe))).not.toContain(PII);
  });

  it("returns an AggregateError with nothing to redact unchanged", () => {
    const aggregate = new AggregateError([new Error("a")], "b");
    expect(redactDatabaseError(aggregate)).toBe(aggregate);
  });

  it("redacts error-like causes that aren't Error instances", () => {
    const message = `Failed query: ${SQL}\nparams: ${PII}`;
    const cause = {
      message,
      stack: `Error: ${message}\n    at somewhere`,
      params: [PII],
    };
    const wrapper = new Error("Internal server error", { cause });
    const serialized = pino.stdSerializers.err(redactDatabaseError(wrapper));
    expect(serialized.message).toContain("params: [redacted]");
    expect(serialized.stack).toContain("params: [redacted]");
    expect(JSON.stringify(serialized)).not.toContain(PII);
    // A logged error-like value (not an Error) is redacted too.
    expect(JSON.stringify(redactDatabaseError(cause))).not.toContain(PII);
    expect(cause.params).toEqual([PII]);
  });

  it("redacts a failed query partway through a message", () => {
    const error = new Error(
      `Internal server error: Failed query: ${SQL}\nparams: ${PII}`,
      { cause: new Error('invalid input syntax for type uuid: "x@y.z"') },
    );
    const serialized = pino.stdSerializers.err(redactDatabaseError(error));
    expect(serialized.message).toContain(
      `Internal server error: Failed query: ${SQL}\nparams: [redacted]`,
    );
    expect(JSON.stringify(serialized)).not.toContain(PII);
    // Its cause sits below the failed query, so Postgres's echo is redacted.
    expect(JSON.stringify(serialized)).not.toContain("x@y.z");
  });

  it("leaves the reporter's copy to the reporter", () => {
    const instance = createLogger("db-error-test");
    vi.spyOn(instance.logger, "error").mockImplementation(() => undefined);
    const reporter = vi.fn();
    setErrorReporter(reporter);
    const error = queryError();
    instance.logError("api.db.failed", {}, error);
    expect(reporter.mock.lastCall?.[2]).toBe(error);
  });
});

describe("database errors in production log output", () => {
  it("keeps the SQL and the cause but never the bound values", async () => {
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      ["--import", "tsx", "src/__tests__/fixtures/db-error-log-output.ts"],
      { env: { ...process.env, NODE_ENV: "production" }, timeout: 10000 },
    );
    expect(stderr).toBe("");
    expect(stdout).not.toContain(PII);
    const records = stdout
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            event: string;
            severity: string;
            err: { type: string; message: string; stack: string } & Record<
              string,
              unknown
            >;
          },
      );
    expect(records.map((record) => record.event)).toEqual([
      "db.serializer.direct",
      "db.serializer.nested",
      "db.serializer.child",
    ]);
    for (const { err } of records) {
      expect(err.message).toContain(`Failed query: ${SQL}`);
      expect(err.message).toContain("params: [redacted]");
      // The real reason, from the driver error, is still there.
      expect(err.message).toContain("statement timeout");
      expect(err.stack).toContain("params: [redacted]");
      expect(err).not.toHaveProperty("params");
    }
    expect(records[0]?.err.type).toBe("DrizzleQueryError");
    expect(records[0]?.err.query).toBe(SQL);
  });
});
