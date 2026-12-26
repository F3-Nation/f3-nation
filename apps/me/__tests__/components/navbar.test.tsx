import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Navbar } from "@/components/navbar";

const auth = vi.hoisted(() => ({
  user: null as { sub: string; email: string } | null,
  loading: false,
}));

vi.mock("@/lib/auth/AuthProvider", () => ({
  useAuth: () => ({ ...auth, signOut: vi.fn() }),
}));
vi.mock("@/lib/save-context", () => ({
  useSave: () => ({ isDirty: false, saving: false, save: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  auth.user = null;
  auth.loading = false;
});

const breakdownLink = () => screen.queryByRole("link", { name: "Breakdown" });

describe("the Breakdown link in the navbar", () => {
  it("takes a signed-in man to his Breakdown", () => {
    auth.user = { sub: "7", email: "pax@example.com" };
    render(<Navbar />);

    // /breakdown forwards to the year worth telling
    expect(breakdownLink()?.getAttribute("href")).toBe("/breakdown");
  });

  it("is not offered to a visitor who is not signed in", () => {
    render(<Navbar />);

    expect(breakdownLink()).toBeNull();
  });

  it("waits until the session is known", () => {
    auth.user = { sub: "7", email: "pax@example.com" };
    auth.loading = true;
    render(<Navbar />);

    expect(breakdownLink()).toBeNull();
  });
});
