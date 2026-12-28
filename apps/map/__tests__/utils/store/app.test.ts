import { beforeEach, describe, expect, it, vi } from "vitest";

describe("appStore saved state", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("restores saved values through the default merge", async () => {
    localStorage.setItem(
      "app-store",
      JSON.stringify({
        state: { mode: "edit", myEmail: "pax@example.com" },
        version: 1,
      }),
    );
    vi.resetModules();
    const { appStore } = await import("~/utils/store/app");

    expect(appStore.getState()).toMatchObject({
      mode: "edit",
      myEmail: "pax@example.com",
    });
  });
});
