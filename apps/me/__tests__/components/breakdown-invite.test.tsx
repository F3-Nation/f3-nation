import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { BreakdownInvite } from "@/components/breakdown/breakdown-invite";
import { breakdownCardFor } from "@/lib/breakdown/story";

vi.mock("next/font/google", () => ({
  Barlow_Condensed: () => ({ variable: "font-bb-display" }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("BreakdownInvite", () => {
  it("shows the title page for the year and the way to sign in", () => {
    render(<BreakdownInvite year={2026} />);

    expect(
      screen.getByRole("region", { name: "2026 Beatdown Breakdown" }),
    ).toBeDefined();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "2026BeatdownBreakdown",
    );
    expect(screen.getByText("Sign in to see your year")).toBeDefined();
  });

  it("signs him in and brings him back to the same year", () => {
    render(<BreakdownInvite year={2019} />);

    expect(
      screen.getByRole("link", { name: "Sign in" }).getAttribute("href"),
    ).toBe("/api/auth/login?returnTo=%2F2019");
  });

  it("sizes the title page from its stage, as the story does", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      width: 320,
      height: 560,
    } as DOMRect);
    render(<BreakdownInvite year={2026} />);

    const stage = screen.getByRole("region", {
      name: "2026 Beatdown Breakdown",
    });
    expect(stage.style.getPropertyValue("--bb-u")).toBe("3.2px");
    expect(stage.style.getPropertyValue("--bb-v")).toBe("5.6px");
  });

  it("names no one and offers no way into a story", () => {
    render(<BreakdownInvite year={2026} />);

    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(/Ready when you are/)).toBeNull();
  });
});

describe("the link-preview cards", () => {
  const inPublic = (path: string) => join(process.cwd(), "public", path);

  it("are both in public/, so a preview never points at nothing", () => {
    expect(existsSync(inPublic(breakdownCardFor(2026)))).toBe(true);
    expect(existsSync(inPublic(breakdownCardFor(2011)))).toBe(true);
  });
});
