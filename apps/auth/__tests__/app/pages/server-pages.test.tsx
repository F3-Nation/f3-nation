// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  getSession,
  readOnboardingProfile,
  listActiveRegions,
  saveOnboarding,
  dbRows,
} = vi.hoisted(() => ({
  getSession: vi.fn(),
  readOnboardingProfile: vi.fn(),
  listActiveRegions: vi.fn(),
  saveOnboarding: vi.fn(),
  dbRows: { value: [] as unknown[] },
}));

const db = {
  select: () => ({
    from: () => ({ where: async () => dbRows.value }),
  }),
};

vi.mock("~/lib/auth", () => ({ auth: { api: { getSession } } }));
vi.mock("~/lib/db", () => ({ db }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("~/lib/onboarding", () => ({
  readOnboardingProfile,
  listActiveRegions,
  saveOnboarding,
}));
vi.mock("~/app/onboarding/onboarding-form", () => ({
  OnboardingForm: (props: {
    accountId: string;
    initial: unknown;
    regions: unknown[];
  }) => <p>form {JSON.stringify(props)}</p>,
}));
vi.mock("~/app/consent/consent-form", () => ({
  ConsentForm: (props: { clientName: string | null; scopes: string[] }) => (
    <p>consent {JSON.stringify(props)}</p>
  ),
}));
vi.mock("~/app/sign-in/sign-in-form", () => ({
  SignInForm: () => <p>sign-in form</p>,
}));

const { default: OnboardingPage } = await import("~/app/onboarding/page");
const { default: ConsentPage } = await import("~/app/consent/page");
const { default: SignInPage } = await import("~/app/sign-in/page");
const { saveOnboardingAction } = await import("~/app/onboarding/actions");

beforeEach(() => {
  getSession.mockReset();
  dbRows.value = [];
});
afterEach(cleanup);

describe("onboarding page", () => {
  it("asks a signed-out visitor to sign in again", async () => {
    getSession.mockResolvedValue(null);
    render(await OnboardingPage());
    expect(screen.getByText("Sign in first")).toBeTruthy();
    expect(readOnboardingProfile).not.toHaveBeenCalled();
  });

  it("prefills the form with the user's profile and active regions", async () => {
    getSession.mockResolvedValue({ user: { id: "42" } });
    readOnboardingProfile.mockResolvedValue({ firstName: "Pat" });
    listActiveRegions.mockResolvedValue([{ id: 1, name: "Alpha" }]);
    render(await OnboardingPage());
    expect(readOnboardingProfile).toHaveBeenCalledWith(db, 42);
    expect(screen.getByText(/^form /).textContent).toBe(
      'form {"accountId":"42","initial":{"firstName":"Pat"},"regions":[{"id":1,"name":"Alpha"}]}',
    );
  });
});

describe("onboarding action", () => {
  it("refuses without a session", async () => {
    getSession.mockResolvedValue(null);
    expect(await saveOnboardingAction("42", {})).toEqual({
      ok: false,
      error: "Your sign-in expired. Sign in again.",
    });
    expect(saveOnboarding).not.toHaveBeenCalled();
  });

  it("saves for the signed-in user only", async () => {
    getSession.mockResolvedValue({ user: { id: "42" } });
    saveOnboarding.mockResolvedValue({ ok: true });
    expect(await saveOnboardingAction("42", { firstName: "Pat" })).toEqual({
      ok: true,
    });
    expect(saveOnboarding).toHaveBeenCalledWith(db, 42, { firstName: "Pat" });
  });
});

describe("consent page", () => {
  it("shows the registered client name and requested scopes", async () => {
    dbRows.value = [{ name: "Pax Vault" }];
    render(
      await ConsentPage({
        searchParams: Promise.resolve({
          client_id: ["abc", "ignored"],
          scope: "openid  email",
        }),
      }),
    );
    expect(screen.getByText(/^consent /).textContent).toBe(
      'consent {"clientName":"Pax Vault","scopes":["openid","email"]}',
    );
  });

  it.each([
    [{ client_id: "unknown" }, []],
    [{}, [{ name: "never read" }]],
  ])("leaves the name empty for %o", async (params, rows) => {
    dbRows.value = rows;
    render(await ConsentPage({ searchParams: Promise.resolve(params) }));
    expect(screen.getByText(/^consent /).textContent).toBe(
      'consent {"clientName":null,"scopes":[]}',
    );
  });
});

describe("sign-in page", () => {
  it("renders the form", () => {
    render(<SignInPage />);
    expect(screen.getByText("sign-in form")).toBeTruthy();
  });
});
