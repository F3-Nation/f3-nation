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
    expect(JSON.stringify(serialized)).not.toContain(PII);
  });

  it("drops a stack whose header can't be matched to the message", () => {
    const error = queryError();
    error.stack = `Error: something else\n    at ${PII}`;
    expect(redactDatabaseError(error).stack).toBeUndefined();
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
