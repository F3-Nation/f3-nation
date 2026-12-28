import { beforeEach, describe, expect, it, vi } from "vitest";

import { getDeclineUrl } from "./me-url";

const mockEnv = vi.hoisted(
  (): { NEXT_PUBLIC_CHANNEL: string; NEXT_PUBLIC_ME_URL?: string } => ({
    NEXT_PUBLIC_CHANNEL: "local",
  }),
);
vi.mock("@acme/env", () => ({ env: mockEnv }));

beforeEach(() => {
  delete mockEnv.NEXT_PUBLIC_ME_URL;
});

describe("getDeclineUrl", () => {
  it.each([
    ["prod", "https://me.f3nation.com"],
    ["staging", "https://staging.me.f3nation.com"],
    ["local", "http://localhost:3003"],
  ])("uses the %s host when none is configured", (channel, host) => {
    mockEnv.NEXT_PUBLIC_CHANNEL = channel;
    expect(getDeclineUrl("a+b")).toBe(
      `${host}/account-merge/decline#token=a%2Bb`,
    );
  });

  it("prefers the configured host", () => {
    mockEnv.NEXT_PUBLIC_ME_URL = "http://localhost:3053/";
    expect(getDeclineUrl("t")).toBe(
      "http://localhost:3053/account-merge/decline#token=t",
    );
  });
});
