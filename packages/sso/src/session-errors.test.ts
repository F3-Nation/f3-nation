import type * as Jose from "jose";
import { describe, expect, it, vi } from "vitest";

import { unsealSession } from "./session.ts";

vi.mock("jose", async (importOriginal) => ({
  ...(await importOriginal<typeof Jose>()),
  jwtDecrypt: vi.fn().mockRejectedValue(new RangeError("unexpected failure")),
}));

describe("unsealSession", () => {
  it("rethrows a failure that isn't a jose refusal", async () => {
    await expect(
      unsealSession("x.y.z.w.v", "a-session-secret-that-is-32-bytes!"),
    ).rejects.toThrow(RangeError);
  });
});
