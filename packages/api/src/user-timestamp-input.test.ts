import { describe, expect, it } from "vitest";

import { CrupdateUserSchema, UserInsertSchema } from "@acme/validators";

describe.each(["created", "updated"] as const)("user %s input", (field) => {
  const parse = (value: unknown) =>
    CrupdateUserSchema.safeParse({ roles: [], [field]: value });

  it.each([
    "2026-01-02 03:04:05.678901",
    "2026-01-02 03:04:05",
    "2026-01-02T03:04:05Z",
    "2026-01-02T03:04:05.678Z",
    "2026-01-02T03:04:05.678901+05:30",
    "2026-01-02T03:04-0700",
    "2026-01-02 03:04:05+00",
    "2026-01-02",
    "2028-02-29 00:00:00",
  ])("accepts %j unchanged", (value) => {
    expect(parse(value).data?.[field]).toBe(value);
  });

  it.each([
    "",
    "not a date",
    "2026-01-02 not a time",
    "2026-01-02T",
    " 2026-01-02",
    "01/02/2026",
    "2026-02-30",
    "2026-02-30 03:04:05.678901",
    "2026-02-29T00:00:00Z",
    "2026-13-01",
    "0000-01-01 00:00:00",
    "2026-01-02 24:01:00",
    "2026-01-02 03:60:00",
    "2026-01-02 03:04:61",
    "2026-01-02T03:04:05+99:00",
    null,
    1767323045,
  ])("rejects %j", (value) => {
    expect(parse(value).error?.issues.map((issue) => issue.path)).toEqual([
      [field],
    ]);
  });

  it("may be omitted", () => {
    expect(CrupdateUserSchema.safeParse({ roles: [] }).success).toBe(true);
    expect(UserInsertSchema.shape[field].safeParse(undefined).success).toBe(
      true,
    );
  });
});
