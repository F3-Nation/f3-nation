import { describe, expect, it } from "vitest";

import { SQL } from "@acme/db";

import {
  getPgError,
  isDuplicateEmailError,
  isForeignKeyViolationError,
  withTimestampWrites,
} from "./user";

describe("isForeignKeyViolationError", () => {
  it.each([
    ["top-level 23503", { code: "23503" }, true],
    [
      "23503 wrapped in cause",
      new Error("x", { cause: { code: "23503" } }),
      true,
    ],
    ["unique violation", { code: "23505" }, false],
    [
      "wrapped unique violation",
      new Error("x", { cause: { code: "23505" } }),
      false,
    ],
    ["plain Error", new Error("x"), false],
    ["null", null, false],
    ["undefined", undefined, false],
    ["string", "str", false],
    ["string cause", new Error("x", { cause: "23503" }), false],
  ])("%s -> %s", (_label, error, expected) => {
    expect(isForeignKeyViolationError(error)).toBe(expected);
  });
});

describe("isDuplicateEmailError", () => {
  it.each([
    [
      "unique violation on users_email_key",
      { code: "23505", constraint_name: "users_email_key" },
      true,
    ],
    [
      "unique violation on users_email_key wrapped in cause",
      new Error("x", {
        cause: { code: "23505", constraint_name: "users_email_key" },
      }),
      true,
    ],
    [
      "unique violation on another constraint",
      { code: "23505", constraint_name: "users_f3_name_key" },
      false,
    ],
    [
      "wrapped unique violation on another constraint",
      new Error("x", {
        cause: { code: "23505", constraint_name: "users_f3_name_key" },
      }),
      false,
    ],
    ["unique violation without a constraint", { code: "23505" }, false],
    ["foreign key violation", { code: "23503" }, false],
    ["null", null, false],
  ])("%s -> %s", (_label, error, expected) => {
    expect(isDuplicateEmailError(error)).toBe(expected);
  });
});

describe("getPgError", () => {
  it("returns the top-level error when it carries a code", () => {
    const error = { code: "23503", constraint_name: "attendance_user_id_fkey" };
    expect(getPgError(error)).toBe(error);
  });

  it("returns the cause when the driver wraps the Postgres error", () => {
    const cause = { code: "23503", constraint_name: "attendance_user_id_fkey" };
    expect(getPgError(new Error("x", { cause }))?.constraint_name).toBe(
      "attendance_user_id_fkey",
    );
  });

  it("returns undefined when there is no Postgres code", () => {
    expect(getPgError(new Error("x"))).toBeUndefined();
    expect(getPgError({ code: 23503 })).toBeUndefined();
  });
});

describe("withTimestampWrites", () => {
  it("has Postgres parse caller-supplied timestamps", () => {
    const row = withTimestampWrites({
      email: "pax@example.com",
      created: "2026-01-02 03:04:05.678901",
      updated: "2026-01-03 00:00:00",
    });
    expect(row.email).toBe("pax@example.com");
    expect(row.created).toBeInstanceOf(SQL);
    expect(row.updated).toBeInstanceOf(SQL);
    expect(row.created!.queryChunks).toContain("2026-01-02 03:04:05.678901");
    expect(row.updated!.queryChunks).toContain("2026-01-03 00:00:00");
  });

  it("leaves out timestamps the caller didn't send", () => {
    const input: { email: string; created?: string } = {
      email: "pax@example.com",
    };
    const row = withTimestampWrites(input);
    expect(row).toEqual({ email: "pax@example.com" });
    expect(row).not.toHaveProperty("created");
    expect(row).not.toHaveProperty("updated");
  });
});
