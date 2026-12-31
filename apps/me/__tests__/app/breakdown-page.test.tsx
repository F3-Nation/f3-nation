import { ORPCError } from "@orpc/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import type * as ClientModule from "@/lib/api/client";
import { yearFixture } from "../lib/breakdown/year-fixture";

const { getMyBreakdown, redirect, notFound, checkSession, logError, logWarn } =
  vi.hoisted(() => ({
    getMyBreakdown: vi.fn(),
    redirect: vi.fn((url: string) => {
      throw new Error(`NEXT_REDIRECT ${url}`);
    }),
    notFound: vi.fn(() => {
      throw new Error("NEXT_NOT_FOUND");
    }),
    checkSession: vi.fn(),
    logError: vi.fn(),
    logWarn: vi.fn(),
  }));

vi.mock("@/lib/auth/server", () => ({ checkSession }));
vi.mock("@/lib/api/client", async () => {
  const { isProcedureNotFoundError } =
    await vi.importActual<typeof ClientModule>("@/lib/api/client");
  return { getMyBreakdown, isProcedureNotFoundError };
});
vi.mock("@/env", () => ({
  env: {
    F3_API_BASE_URL: "https://api.test/v1",
    NEXT_PUBLIC_SITE_URL: "https://me.test",
  },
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
    checkSession.mockResolvedValue({
      status: "signed_in",
      user: { userId: 42 },
    });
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

  it("invites a visitor who is not signed in, and asks the API for nothing", async () => {
    checkSession.mockResolvedValue({ status: "signed_out" });

    render(await renderPage("2025"));

    expect(
      screen.getByRole("region", { name: "2025 Beatdown Breakdown" }),
    ).toBeDefined();
    expect(
      screen.getByRole("link", { name: "Sign in" }).getAttribute("href"),
    ).toBe("/api/auth/login?returnTo=%2F2025");
    expect(screen.queryByRole("button", { name: "Let's roll" })).toBeNull();
    expect(getMyBreakdown).not.toHaveBeenCalled();
  });

  it("still finds nothing at a bad year for a visitor who is not signed in", async () => {
    checkSession.mockResolvedValue({ status: "signed_out" });

    await expect(renderPage("2099")).rejects.toThrow("NEXT_NOT_FOUND");
    expect(checkSession).not.toHaveBeenCalled();
  });

  it("reports an outage, not an invitation, when the session cannot be checked", async () => {
    checkSession.mockResolvedValue({ status: "unavailable" });

    render(await renderPage("2025"));

    expect(
      screen.getByRole("heading", { name: /temporarily unavailable/i }),
    ).toBeDefined();
    expect(screen.getByText(/F3 sign-in is not responding/)).toBeDefined();
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
    expect(getMyBreakdown).not.toHaveBeenCalled();
    expect(logWarn).toHaveBeenCalledWith(
      "me.breakdown.session_check_unavailable",
      { year: 2025 },
    );
  });

  it("tells the story what year it is today, for a year long gone", async () => {
    const page = (await renderPage("2023")) as React.ReactElement<{
      currentYear: number;
    }>;

    expect(page.props.currentYear).toBe(2026);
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

  it("logs a failed read of last year as an error when it is no outage", async () => {
    const err = new ORPCError("BAD_REQUEST", { status: 400 });
    getMyBreakdown
      .mockResolvedValueOnce(yearFixture())
      .mockRejectedValueOnce(err);

    render(await renderPage("2025"));

    expect(
      screen.getByRole("region", { name: "2025 Beatdown Breakdown" }),
    ).toBeDefined();
    expect(logError).toHaveBeenCalledWith(
      "me.breakdown.previous_year_failed",
      expect.objectContaining({ sessionUserId: 42, year: 2025 }),
      err,
    );
    expect(logWarn).not.toHaveBeenCalled();
  });

  it("logs a well-formed 500 from last year's read as an error too", async () => {
    const err = new ORPCError("INTERNAL_SERVER_ERROR", { status: 500 });
    getMyBreakdown
      .mockResolvedValueOnce(yearFixture())
      .mockRejectedValueOnce(err);

    render(await renderPage("2025"));

    expect(logError).toHaveBeenCalledWith(
      "me.breakdown.previous_year_failed",
      expect.objectContaining({ year: 2025 }),
      err,
    );
    expect(logWarn).not.toHaveBeenCalled();
  });

  it.each(["2099", "2010", "nope", "profile.php"])(
    "is not found for %j, before anything is asked of the API",
    async (segment) => {
      await expect(renderPage(segment)).rejects.toThrow("NEXT_NOT_FOUND");
      expect(checkSession).not.toHaveBeenCalled();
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

  it("does not take a 404 for the route itself for a missing user", async () => {
    // what the client makes of a bare "Not found" from an API without the read
    const err = new ORPCError("NOT_FOUND", {
      status: 404,
      data: { status: 404, headers: { "content-type": "text/plain" } },
    });
    getMyBreakdown.mockRejectedValue(err);

    await expect(renderPage()).rejects.toBe(err);
    expect(redirect).not.toHaveBeenCalled();
    expect(logError).toHaveBeenCalledWith(
      "me.breakdown.load_failed",
      expect.objectContaining({ year: 2025 }),
      err,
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

  it("selects the year named in the address", async () => {
    render(await renderPage("2024"));

    expect(screen.getByRole("combobox", { name: "Year" })).toHaveValue("2024");

    expect(getMyBreakdown).toHaveBeenCalledWith(2024);
  });

  it("keeps the year dropdown available when there are no posts", async () => {
    const empty = yearFixture({ postsBefore: 0 });
    empty.totals.posts = 0;
    empty.lifetime.postsThroughYear = 0;

    getMyBreakdown.mockResolvedValue(empty);

    render(await renderPage("2025"));

    expect(
      screen.getByRole("heading", {
        name: "No posts on record for 2025",
      }),
    ).toBeDefined();

    const select = screen.getByRole("combobox", {
      name: "Year",
    });

    expect(select).toHaveValue("2025");
    expect(screen.getAllByRole("option")).toHaveLength(16);
  });
});

describe("the Breakdown year layout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-15T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function layoutFor(year: string) {
    const { default: BreakdownYearLayout } =
      await import("@/app/[year]/layout");
    return BreakdownYearLayout({
      children: "the page",
      params: Promise.resolve({ year }),
    });
  }

  it.each(["2099", "2010", "nope"])(
    "is not found for %j, outside the loading screen",
    async (segment) => {
      await expect(layoutFor(segment)).rejects.toThrow("NEXT_NOT_FOUND");
    },
  );

  it("lets a valid year through to its page", async () => {
    expect(await layoutFor("2025")).toBe("the page");
    expect(notFound).not.toHaveBeenCalled();
  });
});

describe("the Breakdown page's link preview", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function metadataFor(year: string) {
    const { generateMetadata } = await import("@/app/[year]/page");
    return generateMetadata({ params: Promise.resolve({ year }) });
  }

  it("names the year and shows that year's card", async () => {
    const metadata = await metadataFor("2026");

    expect(metadata.title).toBe("Your 2026 Beatdown Breakdown — F3 Me");
    expect(String(metadata.metadataBase)).toBe("https://me.test/");
    expect(metadata.openGraph).toMatchObject({
      url: "/2026",
      title: "Your 2026 Beatdown Breakdown",
      siteName: "F3 Me",
      images: [{ url: "/breakdown-card-2026.png", width: 1200, height: 630 }],
    });
    expect(metadata.twitter).toMatchObject({ card: "summary_large_image" });
    expect(metadata.description).toContain("Sign in");
  });

  it("falls back to the card with no year on it", async () => {
    const metadata = await metadataFor("2019");

    expect(metadata.openGraph).toMatchObject({
      title: "Your 2019 Beatdown Breakdown",
      images: [{ url: "/breakdown-card.png" }],
    });
  });

  it("says nothing of its own for an address that is not a year", async () => {
    expect(await metadataFor("2099")).toEqual({});
    expect(await metadataFor("nope")).toEqual({});
  });
});
