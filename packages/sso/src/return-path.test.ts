import { describe, expect, it } from "vitest";

import { isSafeReturnPath } from "./return-path.ts";

describe("isSafeReturnPath", () => {
  it.each(["/", "/events", "/events?id=1&x=%2F#top", "/a/b/../c"])(
    "accepts %s",
    (path) => {
      expect(isSafeReturnPath(path)).toBe(true);
    },
  );

  it.each([
    "",
    "events",
    "https://evil.example/",
    "//evil.example",
    "/\\evil.example",
    "/\tevil",
    "/a\nb",
    "javascript:alert(1)",
    undefined,
    null,
    42,
  ])("refuses %j", (path) => {
    expect(isSafeReturnPath(path)).toBe(false);
  });
});
