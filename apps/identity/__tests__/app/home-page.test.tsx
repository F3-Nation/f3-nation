// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const getSession = vi.fn();
vi.mock("~/lib/auth", () => ({ auth: { api: { getSession } } }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("~/app/components/SignOutButton", () => ({
  default: () => <button type="button">Sign out</button>,
}));

const { default: HomePage } = await import("~/app/page");

afterEach(() => {
  cleanup();
  getSession.mockReset();
});

describe("home page", () => {
  it("links to sign-in when signed out", async () => {
    getSession.mockResolvedValue(null);
    render(await HomePage());

    const link = screen.getByRole("link", { name: "Sign in" });
    expect(link.getAttribute("href")).toBe("/sign-in");
    expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
  });

  it("shows who is signed in with a sign-out button", async () => {
    getSession.mockResolvedValue({
      user: { name: "Pat Smith", email: "pat@example.com" },
    });
    render(await HomePage());

    expect(screen.getByText("Signed in as")).toBeTruthy();
    expect(screen.getByText("Pat Smith")).toBeTruthy();
    expect(screen.getByText("pat@example.com")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
  });
});
