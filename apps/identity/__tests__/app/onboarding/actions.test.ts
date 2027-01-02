// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

const { getSession, saveOnboarding } = vi.hoisted(() => ({
  getSession: vi.fn(),
  saveOnboarding: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));
vi.mock("~/lib/auth", () => ({ auth: { api: { getSession } } }));
vi.mock("~/lib/db", () => ({ db: "the-db" }));
vi.mock("~/lib/onboarding", () => ({ saveOnboarding }));

import { saveOnboardingAction } from "~/app/onboarding/actions";

describe("saveOnboardingAction", () => {
  beforeEach(() => {
    getSession.mockReset();
    saveOnboarding.mockReset();
  });

  it("refuses without a session and saves nothing", async () => {
    getSession.mockResolvedValue(null);
    expect(await saveOnboardingAction("42", { firstName: "Pat" })).toEqual({
      ok: false,
      error: "Your sign-in expired. Sign in again.",
    });
    expect(saveOnboarding).not.toHaveBeenCalled();
  });

  it("saves for the signed-in user", async () => {
    getSession.mockResolvedValue({ user: { id: "42" } });
    saveOnboarding.mockResolvedValue({ ok: true });
    const input = { firstName: "Pat", lastName: "Smith" };
    expect(await saveOnboardingAction("42", input)).toEqual({ ok: true });
    expect(saveOnboarding).toHaveBeenCalledWith("the-db", 42, input);
  });

  it("saves nothing when another account signed in after the form loaded", async () => {
    getSession.mockResolvedValue({ user: { id: "43" } });
    expect(
      await saveOnboardingAction("42", {
        firstName: "Pat",
        emergencyContact: "Sam",
      }),
    ).toEqual({
      ok: false,
      error: "You signed in as someone else. Reload this page to continue.",
    });
    expect(saveOnboarding).not.toHaveBeenCalled();
  });
});
