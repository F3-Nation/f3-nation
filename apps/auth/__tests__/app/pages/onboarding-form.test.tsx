// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OnboardingForm } from "~/app/onboarding/onboarding-form";
import type { OnboardingProfile } from "~/lib/onboarding";

const { saveOnboardingAction, continueAuthorization } = vi.hoisted(() => ({
  saveOnboardingAction: vi.fn(),
  continueAuthorization: vi.fn(),
}));
vi.mock("~/app/onboarding/actions", () => ({ saveOnboardingAction }));
vi.mock("~/lib/auth-client", () => ({
  authClient: { oauth2: { continue: continueAuthorization } },
}));

const assign = vi.fn();
const regions = [
  { id: 7, name: "Alpha" },
  { id: 9, name: "Bravo" },
];
const profile: OnboardingProfile = {
  f3Name: "Hambone",
  firstName: "Pat",
  lastName: "Smith",
  phone: "",
  emergencyContact: "",
  emergencyPhone: "",
  emergencyNotes: "",
  homeRegionId: 9,
};

beforeEach(() => {
  saveOnboardingAction.mockReset().mockResolvedValue({ ok: true });
  continueAuthorization
    .mockReset()
    .mockResolvedValue({ data: { redirect: true, url: "x" }, error: null });
  assign.mockReset();
  vi.stubGlobal("location", { ...window.location, assign });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const submit = () =>
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));

describe("onboarding form", () => {
  it("requires first and last name before saving", () => {
    render(<OnboardingForm accountId="7" initial={null} regions={regions} />);
    fireEvent.change(screen.getByLabelText("First name"), {
      target: { value: "Pat" },
    });
    submit();
    expect(screen.getByRole("alert").textContent).toBe(
      "Enter your first and last name.",
    );
    expect(saveOnboardingAction).not.toHaveBeenCalled();
  });

  it("saves the prefilled profile and resumes the authorization request", async () => {
    render(
      <OnboardingForm accountId="7" initial={profile} regions={regions} />,
    );
    expect(screen.getByLabelText<HTMLInputElement>(/F3 name/).value).toBe(
      "Hambone",
    );
    fireEvent.change(screen.getByLabelText(/^Phone/), {
      target: { value: "555-0100" },
    });
    submit();
    await vi.waitFor(() =>
      expect(continueAuthorization).toHaveBeenCalledWith({ created: true }),
    );
    expect(saveOnboardingAction).toHaveBeenCalledWith("7", {
      ...profile,
      phone: "555-0100",
      homeRegionId: 9,
    });
    expect(assign).not.toHaveBeenCalled();
    expect(
      screen.getByText("Who can see your emergency details is set in Me."),
    ).toBeTruthy();
  });

  it("sends an empty region as null and goes home without a redirect", async () => {
    continueAuthorization.mockResolvedValueOnce({ data: {}, error: null });
    render(
      <OnboardingForm
        accountId="7"
        initial={{ ...profile, homeRegionId: null }}
        regions={[]}
      />,
    );
    submit();
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/"));
    expect(saveOnboardingAction.mock.lastCall?.[1]).toMatchObject({
      homeRegionId: null,
    });
  });

  it("clears a region the server refused and shows why", async () => {
    saveOnboardingAction.mockResolvedValueOnce({
      ok: false,
      error: "That region is no longer available. Choose another.",
      field: "homeRegionId",
    });
    render(
      <OnboardingForm accountId="7" initial={profile} regions={regions} />,
    );
    submit();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "That region is no longer available. Choose another.",
    );
    expect(continueAuthorization).not.toHaveBeenCalled();
    submit();
    await vi.waitFor(() => expect(continueAuthorization).toHaveBeenCalled());
    expect(saveOnboardingAction.mock.lastCall?.[1]).toMatchObject({
      homeRegionId: null,
    });
  });

  it("shows another field error and keeps the region", async () => {
    saveOnboardingAction.mockResolvedValueOnce({
      ok: false,
      error: "Enter your last name.",
      field: "lastName",
    });
    render(
      <OnboardingForm accountId="7" initial={profile} regions={regions} />,
    );
    submit();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Enter your last name.",
    );
    submit();
    await vi.waitFor(() => expect(continueAuthorization).toHaveBeenCalled());
    expect(saveOnboardingAction.mock.lastCall?.[1]).toMatchObject({
      homeRegionId: 9,
    });
  });

  it("explains an expired authorization request", async () => {
    continueAuthorization.mockResolvedValueOnce({
      data: null,
      error: { message: "expired" },
    });
    render(
      <OnboardingForm accountId="7" initial={profile} regions={regions} />,
    );
    submit();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Your details are saved.",
    );
  });

  it("shows a generic error when saving throws", async () => {
    saveOnboardingAction.mockRejectedValueOnce(new Error("network"));
    render(
      <OnboardingForm accountId="7" initial={profile} regions={regions} />,
    );
    submit();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Something went wrong. Try again.",
    );
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Continue" })
        .disabled,
    ).toBe(false);
  });
});
