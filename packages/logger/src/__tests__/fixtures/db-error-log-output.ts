import { createLogger } from "@acme/logger";

// Shaped like drizzle-orm's DrizzleQueryError: the bound values appear in
// the message after `\nparams: ` and on an enumerable `params` field, and the
// driver error is an enumerable `cause`.
class DrizzleQueryError extends Error {
  constructor(
    public query: string,
    public params: unknown[],
    cause?: unknown,
  ) {
    super(`Failed query: ${query}\nparams: ${params.join(",")}`);
    if (cause) this.cause = cause;
  }
}

const sql = "select id from users where email = $1";
const queryError = () =>
  new DrizzleQueryError(
    sql,
    ["a@b.c"],
    Object.assign(new Error("canceling statement due to statement timeout"), {
      code: "57014",
    }),
  );

const instance = createLogger("db-error-serializer-test");
instance.logError("db.serializer.direct", {}, queryError());
instance.logError(
  "db.serializer.nested",
  {},
  new Error("Internal server error", { cause: queryError() }),
);
instance.logger
  .child({ requestId: "synthetic" })
  .warn({ err: queryError() }, "db.serializer.child");
