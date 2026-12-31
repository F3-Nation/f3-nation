// @vitest-environment node
import { describe, expect, it } from "vitest";

import { getQueryClient } from "./invalidate-queries";

describe("getQueryClient on the server", () => {
  it("builds a fresh client per call so requests never share a cache", () => {
    expect(typeof window).toBe("undefined");

    const first = getQueryClient();
    const second = getQueryClient();

    expect(first).not.toBe(second);
  });
});
