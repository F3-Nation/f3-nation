import { ORPCError } from "@orpc/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import type * as ClientModule from "@/lib/api/client";
import { yearFixture } from "../lib/breakdown/year-fixture";

const { getMyBreakdown, redirect, notFound, requireAuth, logError, logWarn } =
  vi.hoisted(() => ({
    getMyBreakdown: vi.fn(),
    redirect: vi.fn((url: string) => {
      throw new Error(`NEXT_REDIRECT ${url}`);
    }),
    notFound: vi.fn(() => {
      throw new Error("NEXT_NOT_FOUND");
    }),
    requireAuth: vi.fn(),
    logError: vi.fn(),
    logWarn: vi.fn(),
  }));

vi.mock("@/lib/auth/server", () => ({ requireAuth }));
vi.mock("@/lib/api/client", async () => {
  const { isNotFoundApiError } =
    await vi.importActual<typeof ClientModule>("@/lib/api/client");
  return { getMyBreakdown, isNotFoundApiError };
});
vi.mock("@/env", () => ({
  env: { F3_API_BASE_URL: "https://api.test/v1" },
}));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect,
  notFound,
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("next/font/google", () => ({
  Barlow_Condensed: () => ({ variable: "font-bb-display" }),
}));
vi.mock("next/image", () => ({
  default: (props: { alt: string }) => <span>{props.alt}</span>,
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
  }: {
    href: string;
    children: React.ReactNode;
  }) => <a href={href}>{children}</a>,
}));
vi.mock("@/lib/logging", () => ({ logError, logWarn }));

async function renderPage(year = "2025") {
  const { default: BreakdownPage } = await import("@/app/[year]/page");
  return BreakdownPage({ params: Promise.resolve({ year }) });
}

describe("BreakdownPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-15T12:00:00Z"));
    requireAuth.mockResolvedValue({ userId: 42 });
    getMyBreakdown.mockImplementation((year: number) =>
      Promise.resolve(yearFixture({ year })),
    );
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("tells the story of the year in the address", async () => {
    render(await renderPage("2025"));

    expect(getMyBreakdown).toHaveBeenCalledWith(2025);
    expect(
      screen.getByRole("region", { name: "2025 Beatdown Breakdown" }),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "Let's roll" })).toBeDefined();
  });

  it("fetches last year too, for the comparison", async () => {
    await renderPage("2025");

    expect(getMyBreakdown.mock.calls).toEqual([[2025], [2024, undefined]]);
  });

  it("asks for last year as it stood on the same day while this one runs", async () => {
    getMyBreakdown.mockImplementation((year: number, through?: string) =>
      Promise.resolve(
        yearFixture({ year, throughDate: through ?? "2026-06-15" }),
      ),
    );

    await renderPage("2026");

    expect(getMyBreakdown.mock.calls).toEqual([[2026], [2025, "2025-06-15"]]);
  });

  it("does not ask for last year when there was none", async () => {
    getMyBreakdown.mockResolvedValue(yearFixture({ postsBefore: 0 }));
    await renderPage("2025");
    expect(getMyBreakdown.mock.calls).toEqual([[2025]]);

    // nor for a year before the first the API will answer for
    getMyBreakdown.mockClear();
    getMyBreakdown.mockResolvedValue(yearFixture({ year: 2011 }));
    await renderPage("2011");
    expect(getMyBreakdown.mock.calls).toEqual([[2011]]);
  });

  it("tells the story without last year when that cannot be had", async () => {
    const err = new TypeError("fetch failed");
    getMyBreakdown
      .mockResolvedValueOnce(yearFixture())
      .mockRejectedValueOnce(err);

    render(await renderPage("2025"));

    expect(
      screen.getByRole("region", { name: "2025 Beatdown Breakdown" }),
    ).toBeDefined();
    expect(logWarn).toHaveBeenCalledWith(
      "me.breakdown.previous_year_failed",
      expect.objectContaining({ sessionUserId: 42, year: 2025, err }),
    );
    expect(logError).not.toHaveBeenCalled();
  });

  it.each(["2099", "2010", "nope", "profile.php"])(
    "is not found for %j, before anything is asked of the API",
    async (segment) => {
      await expect(renderPage(segment)).rejects.toThrow("NEXT_NOT_FOUND");
      expect(requireAuth).not.toHaveBeenCalled();
      expect(getMyBreakdown).not.toHaveBeenCalled();
    },
  );

  it("/breakdown sends a man to last year, or to this year in December", async () => {
    const { default: BreakdownIndexPage } =
      await import("@/app/breakdown/page");

    expect(() => BreakdownIndexPage()).toThrow("NEXT_REDIRECT /2025");
    vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));
    expect(() => BreakdownIndexPage()).toThrow("NEXT_REDIRECT /2026");
  });

  it("says so when the year has no posts, and points at last year", async () => {
    const empty = yearFixture({ postsBefore: 310 });
    empty.totals.posts = 0;
    empty.lifetime.postsThroughYear = 310;
    getMyBreakdown.mockResolvedValue(empty);

    render(await renderPage());

    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "No posts on record for 2025",
      }),
    ).toBeDefined();
    expect(
      screen.getByText("You have 310 on record before this."),
    ).toBeDefined();
    expect(
      screen.getByRole("link", { name: "See 2024" }).getAttribute("href"),
    ).toBe("/2024");
    expect(
      screen
        .getByRole("link", { name: "Back to your profile" })
        .getAttribute("href"),
    ).toBe("/profile");
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("offers no earlier year to a man with nothing on record", async () => {
    const empty = yearFixture({ postsBefore: 0 });
    empty.totals.posts = 0;
    empty.lifetime.postsThroughYear = 0;
    getMyBreakdown.mockResolvedValue(empty);

    render(await renderPage());

    expect(screen.queryByRole("link", { name: /See/ })).toBeNull();
    expect(screen.queryByText(/on record before this/)).toBeNull();
  });

  it("shows the outage screen when the API cannot be reached", async () => {
    const err = new TypeError("fetch failed");
    getMyBreakdown.mockRejectedValue(err);

    render(await renderPage());

    expect(
      screen.getByRole("heading", {
        level: 1,
        name: /temporarily unavailable/i,
      }),
    ).toBeDefined();
    expect(logWarn).toHaveBeenCalledWith(
      "me.breakdown.api_unavailable",
      expect.objectContaining({ sessionUserId: 42, year: 2025, err }),
    );
  });

  it("logs a well-formed API 500 at error level, since it may be a bug", async () => {
    const err = new ORPCError("INTERNAL_SERVER_ERROR", { status: 500 });
    getMyBreakdown.mockRejectedValue(err);

    render(await renderPage());

    expect(
      screen.getByRole("heading", { name: /temporarily unavailable/i }),
    ).toBeDefined();
    expect(logError).toHaveBeenCalledWith(
      "me.breakdown.api_unavailable",
      expect.objectContaining({ year: 2025 }),
      err,
    );
    expect(logWarn).not.toHaveBeenCalled();
  });

  it("sends a missing user to the sign-in screen", async () => {
    getMyBreakdown.mockRejectedValue(
      new ORPCError("NOT_FOUND", { status: 404 }),
    );

    await expect(renderPage()).rejects.toThrow(
      "NEXT_REDIRECT /?error=user_not_found",
    );
    expect(logWarn).toHaveBeenCalledWith(
      "me.breakdown.user_not_found",
      expect.objectContaining({ sessionUserId: 42 }),
    );
  });

  it("throws errors that are not outages", async () => {
    const err = new Error("boom");
    getMyBreakdown.mockRejectedValue(err);

    await expect(renderPage()).rejects.toThrow("boom");
    expect(logError).toHaveBeenCalledWith(
      "me.breakdown.load_failed",
      expect.objectContaining({ year: 2025 }),
      err,
    );
  });
});
