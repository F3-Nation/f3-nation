// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConsentForm } from "~/app/consent/consent-form";

const { consent } = vi.hoisted(() => ({ consent: vi.fn() }));
vi.mock("~/lib/auth-client", () => ({ authClient: { oauth2: { consent } } }));

beforeEach(() => {
  consent.mockReset().mockResolvedValue({ data: {}, error: null });
});
afterEach(cleanup);

describe("consent form", () => {
  it("names the app and labels each scope", () => {
    render(
      <ConsentForm
        clientName="Pax Vault"
        scopes={["openid", "email", "custom"]}
      />,
    );
    expect(screen.getByText("Pax Vault")).toBeTruthy();
    expect(screen.getByText("Know who you are")).toBeTruthy();
    expect(screen.getByText("See your email address")).toBeTruthy();
    expect(screen.getByText("custom")).toBeTruthy();
  });

  it("falls back to a generic name", () => {
    render(<ConsentForm clientName={null} scopes={[]} />);
    expect(screen.getByText("An app")).toBeTruthy();
  });

  it.each([
    ["Allow", true],
    ["Deny", false],
  ])(
    "sends the answer for %s and stays disabled while leaving",
    async (label, accept) => {
      render(<ConsentForm clientName="App" scopes={["openid"]} />);
      fireEvent.click(screen.getByRole("button", { name: label }));
      await vi.waitFor(() => expect(consent).toHaveBeenCalledWith({ accept }));
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Allow" })
          .disabled,
      ).toBe(true);
    },
  );

  it("explains an expired request", async () => {
    consent.mockResolvedValueOnce({ data: null, error: { message: "x" } });
    render(<ConsentForm clientName="App" scopes={["openid"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "This request expired.",
    );
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Allow" }).disabled,
    ).toBe(false);
  });

  it("shows a generic error when the request throws", async () => {
    consent.mockRejectedValueOnce(new Error("network"));
    render(<ConsentForm clientName="App" scopes={["openid"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Something went wrong. Try again.",
    );
  });
});
