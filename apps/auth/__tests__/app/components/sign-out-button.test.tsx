// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SignOutButton from "~/app/components/SignOutButton";

const { signOut } = vi.hoisted(() => ({ signOut: vi.fn() }));
vi.mock("~/lib/auth-client", () => ({ authClient: { signOut } }));

const assign = vi.fn();
const errorMessage = "Couldn't sign out. Try again.";

function confirmSignOut() {
  render(<SignOutButton />);
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
}

beforeEach(() => {
  signOut.mockReset();
  assign.mockReset();
  vi.stubGlobal("location", { ...window.location, assign });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("sign out", () => {
  it("lets the user cancel", () => {
    render(<SignOutButton />);
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(
      screen.getByText(
        "Web apps sign you out within an hour. Mobile apps stay signed in until you sign out in the app.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(signOut).not.toHaveBeenCalled();
  });

  it("ends the session and reloads the home page", async () => {
    signOut.mockResolvedValue({ error: null });
    confirmSignOut();

    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/"));
    expect(signOut).toHaveBeenCalledOnce();
    expect(screen.queryByText(errorMessage)).toBeNull();
  });

  it.each([
    ["an error result", () => signOut.mockResolvedValueOnce({ error: {} })],
    ["a rejection", () => signOut.mockRejectedValueOnce(new Error("x"))],
  ])("shows a retryable error after %s", async (_, fail) => {
    fail();
    signOut.mockResolvedValue({ error: null });
    confirmSignOut();

    expect(await screen.findByText(errorMessage)).toBeTruthy();
    expect(assign).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/"));
  });
});
