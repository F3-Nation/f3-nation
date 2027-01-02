// @vitest-environment jsdom
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DueRow, DueRowsResponse } from "../_lib/types";
import { LastReviewedPage } from "./last-reviewed-page";

const { captureException } = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock("@acme/observability/browser", () => ({ captureException }));

function row(overrides: Partial<DueRow>): DueRow {
  return {
    entityType: "org",
    id: 1,
    name: "Row",
    orgType: "ao",
    ownerOrgId: 5,
    ownerOrgName: "Boone",
    lastAnnualReview: null,
    isPrivate: false,
    ...overrides,
  };
}

function dueResponse(
  overrides: Partial<DueRowsResponse> = {},
): DueRowsResponse {
  return {
    rows: [],
    total: 0,
    thresholdDate: "2026-01-01",
    deactivationDate: "2027-03-01",
    ...overrides,
  };
}

type DueAnswer = DueRowsResponse | number;

const asOf = new Date(2026, 11, 19, 16).toISOString();
const cycle = { thresholdDate: "2026-01-01", deactivationDate: "2027-03-01" };
const emptyProgress = { ...cycle, asOf, groups: [] };
const activity = {
  ...cycle,
  asOf,
  campaignStart: "2026-12-19T04:39:19Z",
  campaign: { qualifying: 393, withEdits: 89, emailAdded: 63, logistics: 3 },
  weeks: [65, 84, 61, 92, 75, 86, 198],
};
interface Routes {
  activity?: (url: URL) => unknown;
  progress?: (url: URL) => unknown;
  dueRows?: (url: URL) => DueAnswer | Promise<DueAnswer>;
  events?: (url: URL) => unknown;
  orgSearch?: (url: URL) => unknown;
  orgById?: (url: URL) => unknown;
}

let fetchMock: ReturnType<typeof vi.fn>;

function mockApi(routes: Routes) {
  fetchMock = vi.fn(async (input: string) => {
    const url = new URL(input);
    let body: unknown = 404;
    if (url.pathname === "/v1/last-reviewed")
      body = (await routes.dueRows?.(url)) ?? dueResponse();
    else if (url.pathname === "/v1/last-reviewed/progress")
      body = (await routes.progress?.(url)) ?? emptyProgress;
    else if (url.pathname === "/v1/last-reviewed/activity")
      body = (await routes.activity?.(url)) ?? activity;
    else if (url.pathname === "/v1/event") body = routes.events?.(url);
    else if (url.pathname === "/v1/org") body = await routes.orgSearch?.(url);
    else if (url.pathname.startsWith("/v1/org/id/"))
      body = routes.orgById?.(url);
    const status = typeof body === "number" ? body : 200;
    return {
      ok: status === 200,
      status,
      json: () => Promise.resolve(body),
    };
  });
  vi.stubGlobal("fetch", fetchMock);
}

/** The query of the latest due-rows request, as a plain object. */
function lastDueQuery(): Record<string, string> {
  const calls = fetchMock.mock.calls
    .map((call) => new URL(String(call[0])))
    .filter((url) => url.pathname === "/v1/last-reviewed");
  const last = calls[calls.length - 1];
  if (!last) throw new Error("no due-rows request");
  return Object.fromEntries(last.searchParams);
}

/**
 * Let every pending promise callback and the React updates they cause run.
 * A macrotask starts only once the microtask queue is empty, so this waits
 * for whole promise chains, however long, with no timing involved.
 */
async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function setUrl(search: string) {
  window.history.replaceState(null, "", `/last-reviewed${search}`);
}

beforeEach(() => {
  captureException.mockReset();
  setUrl("");
  vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.test");
  vi.stubEnv("NEXT_PUBLIC_LOCAL_DEV", "");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("LastReviewedPage heading", () => {
  it("shows the API's dates in the future tense before the deactivation date", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2027, 2, 1, 23, 59));
    mockApi({});
    render(<LastReviewedPage />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Annual Map Review",
    );
    expect(await screen.findByText("March 1, 2027")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Learn how to update your region’s data" })
        .getAttribute("href"),
    ).toBe("https://help.f3nation.com/admin/annual-review/");
    expect(
      screen.getByText("Make sure every man can find his next workout."),
    ).toBeTruthy();
    expect(screen.getByText("2026 review cycle")).toBeTruthy();
    expect(
      screen.getByText(
        "Unreviewed items will be deactivated. SectorQs make the final decision.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(/These records need a review date of January 1, 2026/),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: /View records due/ })
        .getAttribute("href"),
    ).toBe("#records");
  });

  it("judges the tense by the viewer's local date, not UTC", async () => {
    vi.stubEnv("TZ", "America/Los_Angeles");
    vi.useFakeTimers({ toFake: ["Date"] });
    // 9:30pm on March 1 in Los Angeles, already March 2 in UTC.
    vi.setSystemTime(new Date("2027-03-02T05:30:00Z"));
    mockApi({});
    render(<LastReviewedPage />);
    expect(
      await screen.findByText(/^Unreviewed items will be deactivated/),
    ).toBeTruthy();
  });

  it("switches to the past tense once the deactivation date has passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2027, 2, 2, 0, 1));
    mockApi({
      dueRows: () =>
        dueResponse({
          thresholdDate: "2025-06-01",
          deactivationDate: "2027-03-01",
        }),
    });
    render(<LastReviewedPage />);
    expect(
      await screen.findByText(
        "The review deadline has passed. SectorQs make the final decision.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("2025 review cycle")).toBeTruthy();
    expect(
      screen.getByText(/These records need a review date of June 1, 2025/),
    ).toBeTruthy();
  });
});

describe("LastReviewedPage table", () => {
  it("shows each row's name, type, owner, review date, badges and admin link", async () => {
    mockApi({
      dueRows: () =>
        dueResponse({
          total: 3,
          rows: [
            row({ id: 11, name: "The Grind", orgType: "ao" }),
            row({
              entityType: "location",
              id: 12,
              name: "Park Lot",
              orgType: null,
              lastAnnualReview: "2025-04-15",
              isPrivate: true,
            }),
            row({
              entityType: "event",
              id: 13,
              name: "Tuesday Ruck",
              orgType: null,
            }),
          ],
        }),
    });
    render(<LastReviewedPage />);

    const grind = await screen.findByRole("row", { name: /The Grind/ });
    expect(within(grind).getByText("AO")).toBeTruthy();
    expect(within(grind).getByText("Boone")).toBeTruthy();
    expect(within(grind).getByText("Never")).toBeTruthy();
    expect(
      within(grind)
        .getByRole("link", { name: "The Grind" })
        .getAttribute("href"),
    ).toBe("https://admin.f3nation.com/aos?id=11&search=The+Grind");

    const lot = screen.getByRole("row", { name: /Park Lot/ });
    expect(within(lot).getByText("Location")).toBeTruthy();
    expect(within(lot).getByText("April 15, 2025")).toBeTruthy();
    expect(within(lot).getByText("Private")).toBeTruthy();
    expect(
      within(lot).getByRole("link", { name: "Park Lot" }).getAttribute("href"),
    ).toBe("https://admin.f3nation.com/locations?id=12&search=Park+Lot");

    const ruck = screen.getByRole("row", { name: /Tuesday Ruck/ });
    expect(within(ruck).getByText("Event")).toBeTruthy();
    expect(within(ruck).queryByText("Private")).toBeNull();
    expect(
      within(ruck)
        .getByRole("link", { name: "Tuesday Ruck" })
        .getAttribute("href"),
    ).toBe("https://admin.f3nation.com/workouts?id=13&search=Tuesday+Ruck");
  });

  it("shows a dash for a row with no owning org", async () => {
    mockApi({
      dueRows: () =>
        dueResponse({
          total: 1,
          rows: [
            row({ name: "F3 Nation", orgType: "nation", ownerOrgName: null }),
          ],
        }),
    });
    render(<LastReviewedPage />);
    const nation = await screen.findByRole("row", { name: /F3 Nation/ });
    expect(within(nation).getByText("—")).toBeTruthy();
  });

  it("says so when nothing is due", async () => {
    mockApi({});
    render(<LastReviewedPage />);
    expect(
      await screen.findByText("Nothing here is due for review."),
    ).toBeTruthy();
  });

  it("shows an error and reports it when the API fails", async () => {
    mockApi({ dueRows: () => 500 });
    render(<LastReviewedPage />);
    expect(
      await screen.findByText("Couldn't load the list. Try again later."),
    ).toBeTruthy();
    expect(captureException).toHaveBeenCalledTimes(1);
  });

  it("doesn't promise a retry will help when the API rejects the request", async () => {
    mockApi({ dueRows: () => 400 });
    render(<LastReviewedPage />);
    expect(
      await screen.findByText(
        "This view couldn't be loaded. Clear the filters or reload the page.",
      ),
    ).toBeTruthy();
    expect(captureException).toHaveBeenCalledTimes(1);
  });

  it("suggests waiting, and reports nothing, when the API rate-limits", async () => {
    mockApi({ dueRows: () => 429 });
    render(<LastReviewedPage />);
    expect(
      await screen.findByText("Couldn't load the list. Try again later."),
    ).toBeTruthy();
    expect(captureException).not.toHaveBeenCalled();
  });

  it("shows the error when the API doesn't answer within ten seconds", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_input: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            );
          }),
      ),
    );
    render(<LastReviewedPage />);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(screen.getByRole("alert").textContent).toBe(
      "Couldn't load the list. Try again later.",
    );
  });

  it("keeps the request's own sort order for the rows", async () => {
    mockApi({
      dueRows: () =>
        dueResponse({
          total: 2,
          rows: [row({ id: 2, name: "Zulu" }), row({ id: 1, name: "Alpha" })],
        }),
    });
    render(<LastReviewedPage />);
    await screen.findByRole("row", { name: /Zulu/ });
    const names = within(screen.getByRole("table"))
      .getAllByRole("link")
      .map((link) => link.textContent);
    expect(names).toEqual(["Zulu", "Alpha"]);
  });
});

describe("LastReviewedPage filters", () => {
  it("asks for only the org's own rows when Include sub-orgs is turned off", async () => {
    setUrl("?org=5");
    mockApi({
      orgById: () => ({ org: { id: 5, name: "Boone", orgType: "region" } }),
      dueRows: (url) =>
        dueResponse({
          total: 1,
          rows: [
            row({
              name:
                url.searchParams.get("includeDescendants") === "false"
                  ? "Boone only"
                  : "Boone and AOs",
            }),
          ],
        }),
    });
    render(<LastReviewedPage />);
    await screen.findByRole("row", { name: /Boone and AOs/ });
    expect(lastDueQuery()).toMatchObject({
      orgId: "5",
      includeDescendants: "true",
    });

    fireEvent.click(screen.getByRole("checkbox", { name: "Include sub-orgs" }));

    await screen.findByRole("row", { name: /Boone only/ });
    expect(lastDueQuery()).toMatchObject({
      orgId: "5",
      includeDescendants: "false",
    });
    expect(window.location.search).toBe("?org=5&subs=0");
  });

  it("offers no inactive-branch filter", async () => {
    mockApi({
      dueRows: () => dueResponse({ rows: [row({ name: "Live AO" })] }),
    });
    render(<LastReviewedPage />);
    await screen.findByRole("row", { name: /Live AO/ });

    expect(screen.queryByRole("checkbox", { name: /inactive/i })).toBeNull();
    expect(screen.queryByText("Inactive branch")).toBeNull();
    expect(lastDueQuery()).not.toHaveProperty("hideInactiveBranches");
  });

  it("restores the org, sub-org toggle, sort and page from the URL, ignoring hideInactive", async () => {
    setUrl("?org=5&subs=0&hideInactive=1&sort=owner&dir=desc&page=2");
    mockApi({
      orgById: () => ({ org: { id: 5, name: "Boone", orgType: "region" } }),
      dueRows: () =>
        dueResponse({ total: 150, rows: [row({ name: "On page 2" })] }),
    });
    render(<LastReviewedPage />);
    await screen.findByRole("row", { name: /On page 2/ });

    expect(lastDueQuery()).toEqual({
      orgId: "5",
      includeDescendants: "false",
      sortBy: "owner",
      sortDir: "desc",
      limit: "100",
      offset: "100",
    });
    expect(
      screen.getByRole<HTMLInputElement>("checkbox", {
        name: "Include sub-orgs",
      }).checked,
    ).toBe(false);
    expect(
      screen
        .getByRole("columnheader", { name: /Owning org/ })
        .getAttribute("aria-sort"),
    ).toBe("descending");
    expect(screen.getByText("Page 2 of 2 · 150 rows")).toBeTruthy();
    expect(await screen.findByText("Boone (Region)")).toBeTruthy();
  });

  it("asks for a picked org's rows and keeps its name without looking it up", async () => {
    mockApi({
      orgSearch: () => ({
        orgs: [{ id: 5, name: "Boone", orgType: "region", isActive: true }],
        total: 1,
      }),
    });
    render(<LastReviewedPage />);
    await screen.findByText("Nothing here is due for review.");
    fireEvent.change(screen.getByRole("combobox", { name: "Org" }), {
      target: { value: "Boo" },
    });
    fireEvent.click(
      await screen.findByRole("option", { name: "Boone (Region)" }),
    );

    await waitFor(() => {
      expect(lastDueQuery().orgId).toBe("5");
    });
    expect(window.location.search).toBe("?org=5");
    expect(screen.getByText("Boone (Region)")).toBeTruthy();
    const lookedUp = fetchMock.mock.calls.some((call) =>
      String(call[0]).includes("/v1/org/id/"),
    );
    expect(lookedUp).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => {
      expect(lastDueQuery().orgId).toBeUndefined();
    });
    expect(screen.getByText("Whole nation")).toBeTruthy();
    expect(window.location.pathname + window.location.search).toBe(
      "/last-reviewed",
    );
  });

  it("names an org by its id when looking up its name fails", async () => {
    setUrl("?org=77");
    mockApi({ orgById: () => 500 });
    render(<LastReviewedPage />);
    expect(await screen.findByText("Org 77 (name unavailable)")).toBeTruthy();
    expect(captureException).toHaveBeenCalledTimes(1);
  });

  it("only offers Include sub-orgs once an org is picked", async () => {
    mockApi({});
    render(<LastReviewedPage />);
    await screen.findByText("Nothing here is due for review.");
    expect(
      screen.getByRole<HTMLInputElement>("checkbox", {
        name: "Include sub-orgs",
      }).disabled,
    ).toBe(true);
    cleanup();

    setUrl("?org=5");
    mockApi({
      orgById: () => ({ org: { id: 5, name: "Boone", orgType: "region" } }),
    });
    render(<LastReviewedPage />);
    await screen.findByText("Nothing here is due for review.");
    expect(
      screen.getByRole<HTMLInputElement>("checkbox", {
        name: "Include sub-orgs",
      }).disabled,
    ).toBe(false);
  });

  it("names an org it can't look up by its id", async () => {
    setUrl("?org=77");
    mockApi({ orgById: () => ({ org: null }) });
    render(<LastReviewedPage />);
    expect(
      await screen.findByText("Org 77 (not found or not public)"),
    ).toBeTruthy();
    expect(await screen.findByText("No public org has this id.")).toBeTruthy();
    expect(screen.queryByText("Nothing here is due for review.")).toBeNull();
  });

  it("goes back to sub-orgs on when the org is cleared", async () => {
    setUrl("?org=5&subs=0");
    mockApi({
      orgById: () => ({ org: { id: 5, name: "Boone", orgType: "region" } }),
    });
    render(<LastReviewedPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Clear" }));
    await waitFor(() => {
      expect(window.location.search).toBe("");
    });
    expect(
      screen.getByRole<HTMLInputElement>("checkbox", {
        name: "Include sub-orgs",
      }).checked,
    ).toBe(true);
  });
});

describe("LastReviewedPage sorting", () => {
  it("sorts by a column ascending, then descending on a second click", async () => {
    mockApi({});
    render(<LastReviewedPage />);
    await screen.findByText("Nothing here is due for review.");

    const lastReviewed = screen.getByRole("columnheader", {
      name: /Last reviewed/,
    });
    expect(lastReviewed.getAttribute("aria-sort")).toBe("ascending");

    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    await waitFor(() => {
      expect(lastDueQuery()).toMatchObject({ sortBy: "name", sortDir: "asc" });
    });
    expect(
      screen
        .getByRole("columnheader", { name: /Name/ })
        .getAttribute("aria-sort"),
    ).toBe("ascending");
    expect(lastReviewed.getAttribute("aria-sort")).toBe("none");
    expect(window.location.search).toBe("?sort=name");

    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    await waitFor(() => {
      expect(lastDueQuery()).toMatchObject({ sortBy: "name", sortDir: "desc" });
    });
    expect(window.location.search).toBe("?sort=name&dir=desc");
  });

  it.each([
    ["Type", "type"],
    ["Owning org", "owner"],
  ])("sorts by %s with the API's %s key", async (label, key) => {
    mockApi({});
    render(<LastReviewedPage />);
    await screen.findByText("Nothing here is due for review.");
    fireEvent.click(screen.getByRole("button", { name: label }));
    await waitFor(() => {
      expect(lastDueQuery()).toMatchObject({ sortBy: key, sortDir: "asc" });
    });
  });

  it("goes back to the first page when the sort changes", async () => {
    setUrl("?page=3");
    mockApi({ dueRows: () => dueResponse({ total: 300, rows: [row({})] }) });
    render(<LastReviewedPage />);
    await screen.findByText("Page 3 of 3 · 300 rows");
    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    await screen.findByText("Page 1 of 3 · 300 rows");
    expect(lastDueQuery().offset).toBe("0");
  });
});

describe("LastReviewedPage pagination", () => {
  it("pages through the total 100 rows at a time", async () => {
    mockApi({ dueRows: () => dueResponse({ total: 250, rows: [row({})] }) });
    render(<LastReviewedPage />);
    await screen.findByText("Page 1 of 3 · 250 rows");
    const previous = screen.getByRole<HTMLButtonElement>("button", {
      name: "Previous",
    });
    const next = screen.getByRole<HTMLButtonElement>("button", {
      name: "Next",
    });
    expect(previous.disabled).toBe(true);

    fireEvent.click(next);
    await screen.findByText("Page 2 of 3 · 250 rows");
    expect(lastDueQuery().offset).toBe("100");
    expect(window.location.search).toBe("?page=2");

    fireEvent.click(next);
    await screen.findByText("Page 3 of 3 · 250 rows");
    expect(next.disabled).toBe(true);

    fireEvent.click(previous);
    await screen.findByText("Page 2 of 3 · 250 rows");
    expect(lastDueQuery().offset).toBe("100");
  });

  it("goes back to the first page when a filter changes", async () => {
    setUrl("?org=5&page=2");
    mockApi({
      orgById: () => ({ org: { id: 5, name: "Boone", orgType: "region" } }),
      dueRows: () => dueResponse({ total: 150, rows: [row({})] }),
    });
    render(<LastReviewedPage />);
    await screen.findByText("Page 2 of 2 · 150 rows");
    fireEvent.click(screen.getByRole("checkbox", { name: "Include sub-orgs" }));
    await screen.findByText("Page 1 of 2 · 150 rows");
    expect(window.location.search).toBe("?org=5&subs=0");
  });

  it("follows the browser's back and forward buttons", async () => {
    mockApi({ dueRows: () => dueResponse({ total: 250, rows: [row({})] }) });
    render(<LastReviewedPage />);
    await screen.findByText("Page 1 of 3 · 250 rows");
    window.history.pushState(null, "", "/last-reviewed?page=3");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await screen.findByText("Page 3 of 3 · 250 rows");
    expect(lastDueQuery().offset).toBe("200");
  });
});

describe("LastReviewedPage prerender", () => {
  it("renders the default view whatever the URL, as the static export does", async () => {
    setUrl("?org=5&sort=name&dir=desc&page=3");
    const { renderToString } = await import("react-dom/server");
    const html = renderToString(<LastReviewedPage />);
    expect(html).toContain("Annual Map Review");
    expect(html).toContain("Whole nation");
    expect(html).not.toContain('aria-sort="descending"');
    expect(html).toContain('aria-sort="ascending"');
  });
});

describe("LastReviewedPage page past the end", () => {
  it("moves a link to a page past the end to the last page", async () => {
    setUrl("?page=5");
    mockApi({
      dueRows: (url) =>
        dueResponse({
          total: 120,
          rows:
            url.searchParams.get("offset") === "100"
              ? [row({ name: "Last page row" })]
              : [],
        }),
    });
    render(<LastReviewedPage />);
    // Two requests one after the other (the page asked for, then the last
    // page), so allow more than the default second on a busy runner
    await screen.findByRole(
      "row",
      { name: /Last page row/ },
      { timeout: 5000 },
    );
    expect(lastDueQuery().offset).toBe("100");
    expect(window.location.search).toBe("?page=2");
    expect(screen.queryByText("Nothing here is due for review.")).toBeNull();
  });
});

describe("LastReviewedPage overlapping requests", () => {
  it("keeps the heading and page bar while a page loads, and shows only the latest page", async () => {
    const pages = new Map<string, ReturnType<typeof deferred<DueAnswer>>>();
    mockApi({
      dueRows: (url) => {
        const offset = url.searchParams.get("offset") ?? "0";
        if (offset === "0")
          return dueResponse({ total: 250, rows: [row({ name: "Page one" })] });
        const answer = deferred<DueAnswer>();
        pages.set(offset, answer);
        return answer.promise;
      },
    });
    render(<LastReviewedPage />);
    await screen.findByRole("row", { name: /Page one/ });

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Loading…")).toBeTruthy();
    expect(screen.getByText("March 1, 2027")).toBeTruthy();
    expect(screen.getByText("Page 2 of 3 · 250 rows")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => {
      expect(pages.has("200")).toBe(true);
    });
    pages
      .get("200")
      ?.resolve(
        dueResponse({ total: 250, rows: [row({ name: "Page three" })] }),
      );
    await screen.findByRole("row", { name: /Page three/ });
    pages
      .get("100")
      ?.resolve(dueResponse({ total: 250, rows: [row({ name: "Page two" })] }));
    await flush();
    expect(screen.queryByRole("row", { name: /Page two/ })).toBeNull();
    expect(screen.getByRole("row", { name: /Page three/ })).toBeTruthy();
  });

  it("ignores a cancelled request that fails late", async () => {
    const slow = deferred<DueAnswer>();
    mockApi({
      dueRows: (url) =>
        url.searchParams.get("sortBy") === "name"
          ? dueResponse({ total: 1, rows: [row({ name: "Sorted" })] })
          : slow.promise,
    });
    render(<LastReviewedPage />);
    fireEvent.click(screen.getByRole("button", { name: "Name" }));
    await screen.findByRole("row", { name: /Sorted/ });
    slow.resolve(500);
    await flush();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(captureException).not.toHaveBeenCalled();
    expect(screen.getByRole("row", { name: /Sorted/ })).toBeTruthy();
  });

  it("keeps the heading and page bar after a page fails to load", async () => {
    mockApi({
      dueRows: (url) =>
        url.searchParams.get("offset") === "100"
          ? 500
          : dueResponse({ total: 250, rows: [row({})] }),
    });
    render(<LastReviewedPage />);
    await screen.findByText("Page 1 of 3 · 250 rows");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("March 1, 2027")).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Previous" })
        .disabled,
    ).toBe(false);
  });
});

describe("LastReviewedPage hydration", () => {
  it("asks for the list once, for the URL's view, when the prerendered page hydrates", async () => {
    setUrl("?org=5");
    mockApi({
      orgById: () => ({ org: { id: 5, name: "Boone", orgType: "region" } }),
    });
    const { renderToString } = await import("react-dom/server");
    const { hydrateRoot } = await import("react-dom/client");
    const { act } = await import("@testing-library/react");
    const container = document.createElement("div");
    container.innerHTML = renderToString(<LastReviewedPage />);
    document.body.appendChild(container);
    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      root = hydrateRoot(container, <LastReviewedPage />);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(lastDueQuery().orgId).toBe("5");
    });
    const dueCalls = fetchMock.mock.calls.filter(
      (call) => new URL(String(call[0])).pathname === "/v1/last-reviewed",
    );
    expect(dueCalls).toHaveLength(1);
    act(() => root?.unmount());
    container.remove();
  });
});

describe("LastReviewedPage counts per filter", () => {
  it("counts a single row in the singular", async () => {
    mockApi({ dueRows: () => dueResponse({ total: 1, rows: [row({})] }) });
    render(<LastReviewedPage />);
    expect(await screen.findByText("Page 1 of 1 · 1 row")).toBeTruthy();
  });

  it("moves a link past the end to the first page when nothing is due", async () => {
    setUrl("?page=5");
    mockApi({ dueRows: () => dueResponse({ total: 0, rows: [] }) });
    render(<LastReviewedPage />);
    await waitFor(() => {
      expect(window.location.search).toBe("");
    });
    expect(await screen.findByText("Page 1 of 1 · 0 rows")).toBeTruthy();
  });

  it("hides the page bar when another filter's rows fail to load", async () => {
    setUrl("?org=5");
    mockApi({
      orgById: () => ({ org: { id: 5, name: "Boone", orgType: "region" } }),
      dueRows: (url) =>
        url.searchParams.get("includeDescendants") === "false"
          ? 500
          : dueResponse({ total: 250, rows: [row({})] }),
    });
    render(<LastReviewedPage />);
    await screen.findByText("Page 1 of 3 · 250 rows");
    fireEvent.click(screen.getByRole("checkbox", { name: "Include sub-orgs" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText(/250 rows/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    expect(screen.getByText("March 1, 2027")).toBeTruthy();
  });
});

describe("LastReviewedPage org lookups", () => {
  it.each([
    ["succeeds", { org: { id: 5, name: "Boone", orgType: "region" } }],
    ["fails", 500],
  ] as const)(
    "keeps the current org's name when a lookup the URL moved past %s late",
    async (_outcome, lateAnswer) => {
      let answerFirst: () => void = () => undefined;
      setUrl("?org=5");
      vi.stubGlobal(
        "fetch",
        vi.fn((input: string) => {
          const url = new URL(input);
          if (url.pathname === "/v1/org/id/5")
            return new Promise((resolve) => {
              answerFirst = () =>
                resolve({
                  ok: lateAnswer !== 500,
                  status: lateAnswer === 500 ? 500 : 200,
                  json: () => Promise.resolve(lateAnswer),
                });
            });
          const body =
            url.pathname === "/v1/org/id/6"
              ? { org: { id: 6, name: "Metrolina", orgType: "region" } }
              : url.pathname.endsWith("/progress")
                ? emptyProgress
                : url.pathname.endsWith("/activity")
                  ? activity
                  : dueResponse();
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve(body),
          });
        }),
      );
      render(<LastReviewedPage />);
      await screen.findByText("Loading…");
      await act(async () => {
        window.history.pushState(null, "", "/last-reviewed?org=6");
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      await screen.findByText("Metrolina (Region)");
      answerFirst();
      await flush();
      expect(screen.getByText("Metrolina (Region)")).toBeTruthy();
    },
  );
});

describe("Review progress", () => {
  it("reserves 100% for fully qualifying scopes and groups", async () => {
    mockApi({
      progress: () => ({
        ...emptyProgress,
        groups: [{ type: "ao", total: 20000, qualifying: 19999 }],
      }),
    });
    render(<LastReviewedPage />);
    const card = within(
      await screen.findByRole("region", { name: "Review progress" }),
    );
    expect(await card.findByText("99.9%")).toBeTruthy();
    fireEvent.click(card.getByRole("button", { name: "By type" }));
    expect(card.getByText("AOs").closest("li")?.textContent).toContain(
      "1 due · 99.9%",
    );
    expect(card.getByText("Area & Above").closest("li")?.textContent).toContain(
      "0 of 0 · 0 due · —",
    );
  });

  it("explains an empty filtered breakdown", async () => {
    setUrl("?org=7");
    mockApi({
      orgById: () => ({ org: { id: 7, name: "Prairie", orgType: "area" } }),
    });
    render(<LastReviewedPage />);
    fireEvent.click(await screen.findByRole("button", { name: "By type" }));
    expect(screen.getByText("No active records in this scope.")).toBeTruthy();
    expect(
      screen.queryByRole("list", {
        name: /Meets requirement out of total active/,
      }),
    ).toBeNull();
  });

  it("shows a completed Area without empty categories when filtered", async () => {
    setUrl("?org=7");
    mockApi({
      orgById: () => ({ org: { id: 7, name: "Prairie", orgType: "area" } }),
      progress: () => ({
        ...emptyProgress,
        groups: [{ type: "other", total: 1, qualifying: 1 }],
      }),
    });
    render(<LastReviewedPage />);
    const card = within(
      await screen.findByRole("region", { name: "Review progress" }),
    );
    fireEvent.click(await card.findByRole("button", { name: "By type" }));
    expect(card.getByRole("listitem").textContent).toContain("Area & Above");
    expect(card.getByRole("listitem").textContent).toContain(
      "1 of 1 · 0 due · 100.0%",
    );
  });

  it("reports the entire scope and switches between totals and type breakdowns without fetching a page", async () => {
    setUrl("?org=5&subs=0&sort=name&page=2");
    const progress = vi.fn(() => ({
      ...cycle,
      asOf,
      groups: [
        { type: "region", total: 1, qualifying: 1 },
        { type: "ao", total: 399, qualifying: 79 },
        { type: "location", total: 100, qualifying: 0 },
        { type: "event", total: 500, qualifying: 250 },
      ],
    }));
    mockApi({
      progress,
      orgById: () => ({ org: { id: 5, name: "Prairie", orgType: "region" } }),
      dueRows: () =>
        dueResponse({ total: 670, rows: [row({ name: "One row" })] }),
    });
    render(<LastReviewedPage />);
    const card = within(
      await screen.findByRole("region", { name: "Review progress" }),
    );
    expect(await card.findByText("33.0%")).toBeTruthy();
    for (const n of ["330", "670", "1,000"])
      expect(card.getByText(n)).toBeTruthy();
    expect(card.getByText(/stored review date/).textContent).toMatch(
      /manual verification/,
    );
    const url = fetchMock.mock.calls
      .map(([input]) => new URL(String(input)))
      .find((u) => u.pathname.endsWith("/progress"));
    expect(Object.fromEntries(url!.searchParams)).toEqual({
      orgId: "5",
      includeDescendants: "false",
    });
    fireEvent.click(card.getByRole("button", { name: "By type" }));
    expect(
      card.getByRole("button", { name: "By type", pressed: true }),
    ).toBeTruthy();
    expect(card.getByText("AOs").closest("li")?.textContent).toContain(
      "79 of 399 · 320 due · 19.7%",
    );
    expect(card.getByText("Workouts").closest("li")?.textContent).toContain(
      "250 of 500 · 250 due · 50.0%",
    );
    expect(card.queryByText("Area & Above")).toBeNull();
    expect(card.getAllByRole("listitem")).toHaveLength(4);
    expect(card.getByText("Regions").closest("li")?.textContent).toContain(
      "1 of 1 · 0 due · 100.0%",
    );
    fireEvent.click(card.getByRole("button", { name: "Overview" }));
    expect(card.getByText("33.0%")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Page 3 of 7 · 670 rows");
    expect(progress).toHaveBeenCalledTimes(1);
  });
});

describe("Review activity", () => {
  it("distinguishes the last week from the six-week mean and explains same-save changes", async () => {
    setUrl("?org=8&subs=0&sort=owner");
    mockApi({
      orgById: () => ({ org: { id: 8, name: "Hill", orgType: "ao" } }),
    });
    render(<LastReviewedPage />);
    const weekly = within(
      await screen.findByRole("region", { name: "Records edited per week" }),
    );
    expect(
      (await weekly.findByText(/Prior six-week average/)).textContent,
    ).toContain("77.2 records per week");
    expect(weekly.getAllByRole("listitem").map((el) => el.textContent)).toEqual(
      [
        "65Nov 7",
        "84Nov 14",
        "61Nov 21",
        "92Nov 28",
        "75Dec 5",
        "86Dec 12",
        "198Dec 19",
      ],
    );
    expect(weekly.getByText(/most recent week/).textContent).toContain("198");
    const url = fetchMock.mock.calls
      .map(([input]) => new URL(String(input)))
      .find((u) => u.pathname.endsWith("/activity"));
    expect(Object.fromEntries(url!.searchParams)).toEqual({
      orgId: "8",
      includeDescendants: "false",
    });
    const campaign = within(
      screen.getByRole("region", { name: "Changes during review" }),
    );
    expect(
      campaign.getByText("Newly qualifying records").nextElementSibling
        ?.textContent,
    ).toBe("393");
    expect(
      campaign.getByText("Reviews with edits").nextElementSibling?.textContent,
    ).toBe("89 22.6%");
    expect(
      campaign.getByText("Email addresses added").nextElementSibling
        ?.textContent,
    ).toBe("63");
    expect(
      campaign.getByText("Location or schedule edits").nextElementSibling
        ?.textContent,
    ).toBe("3");
    expect(campaign.getByText(/counts overlap/)).toBeTruthy();
    const explain = campaign.getByText("How we count");
    fireEvent.click(explain);
    expect(explain.closest("details")?.open).toBe(true);
    expect(campaign.getByText(/same save/).textContent).toMatch(
      /name or description/,
    );
    expect(campaign.getByText(/not necessarily corrections/)).toBeTruthy();
    expect(campaign.getByText(/January 1, 2026/)).toBeTruthy();
  });
});

describe("Independent dashboard requests", () => {
  it("marks missing weeks, suppresses an incomplete mean and distinguishes no reviews from a measured zero", async () => {
    mockApi({
      activity: () => ({
        ...activity,
        campaign: null,
        weeks: [null, 0, 0, 0, 0, 0, 0],
      }),
    });
    render(<LastReviewedPage />);
    expect(
      await screen.findByText("Campaign history unavailable."),
    ).toBeTruthy();
    expect(screen.getByText(/Prior six-week average/).textContent).toContain(
      "Unavailable",
    );
    expect(screen.getByText(/most recent week/).textContent).toContain("0");
    expect(screen.getByText("— = history unavailable")).toBeTruthy();
    expect(screen.getByText("No active records in this scope.")).toBeTruthy();
    expect(screen.queryByText(/0.0%/)).toBeNull();
  });

  it("refreshes the list and hides mismatched figures across a cycle change", async () => {
    vi.useFakeTimers();
    const next = {
      thresholdDate: "2027-01-01",
      deactivationDate: "2028-03-01",
    };
    const dueRows = vi
      .fn()
      .mockResolvedValueOnce(dueResponse())
      .mockResolvedValue(dueResponse(next));
    mockApi({
      dueRows,
      progress: vi
        .fn()
        .mockResolvedValueOnce(emptyProgress)
        .mockResolvedValue({
          ...emptyProgress,
          ...next,
          groups: [{ type: "ao", total: 2, qualifying: 1 }],
        }),
    });
    render(<LastReviewedPage />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText("2026 review cycle")).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(300000));
    expect(dueRows).toHaveBeenCalledTimes(2);
    expect(screen.getByText("2027 review cycle")).toBeTruthy();
    expect(screen.getByText("50.0%")).toBeTruthy();
    expect(screen.queryByText("393")).toBeNull();
  });

  it("keeps same-query rows when automatic cycle reconciliation fails", async () => {
    vi.useFakeTimers();
    const dueRows = vi
      .fn()
      .mockResolvedValueOnce(
        dueResponse({ total: 1, rows: [row({ name: "Still due" })] }),
      )
      .mockResolvedValue(503);
    mockApi({
      dueRows,
      progress: vi
        .fn()
        .mockResolvedValueOnce(emptyProgress)
        .mockResolvedValue({
          ...emptyProgress,
          thresholdDate: "2027-01-01",
          groups: [{ type: "ao", total: 2, qualifying: 1 }],
        }),
    });
    render(<LastReviewedPage />);
    await act(() => vi.advanceTimersByTimeAsync(300000));
    expect(dueRows).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Still due")).toBeTruthy();
    expect(screen.getByText(/List refresh failed/)).toBeTruthy();
    expect(screen.queryByText("50.0%")).toBeNull();
    expect(screen.getByText("2026 review cycle")).toBeTruthy();
  });

  it("keeps figures marked stale after refresh failure until recovery", async () => {
    vi.useFakeTimers();
    mockApi({
      progress: vi
        .fn()
        .mockResolvedValueOnce(emptyProgress)
        .mockResolvedValueOnce(429)
        .mockResolvedValue(emptyProgress),
      activity: vi
        .fn()
        .mockResolvedValueOnce(activity)
        .mockResolvedValueOnce(500)
        .mockResolvedValue(activity),
    });
    render(<LastReviewedPage />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(300000));
    expect(screen.getByText("393")).toBeTruthy();
    expect(screen.getByText("No active records in this scope.")).toBeTruthy();
    expect(screen.getAllByText(/refresh failed/i)).toHaveLength(2);
    expect(captureException).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(300000));
    expect(screen.queryByText(/refresh failed/i)).toBeNull();
  });

  it("refreshes both cards without waiting for history or blocking records", async () => {
    vi.useFakeTimers();
    const progress = vi.fn(() => ({
      ...cycle,
      asOf,
      groups: [{ type: "ao", total: 8, qualifying: 5 }],
    }));
    const history = vi
      .fn()
      .mockResolvedValueOnce(429)
      .mockResolvedValue({
        ...activity,
        campaign: { qualifying: 0, withEdits: 0, emailAdded: 0, logistics: 0 },
        weeks: [0, 0, 0, 0, 0, 0, null],
      });
    mockApi({
      activity: history,
      progress,
      dueRows: () => dueResponse({ total: 3, rows: [row({ name: "Track" })] }),
    });
    render(<LastReviewedPage />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText("62.5%")).toBeTruthy();
    expect(screen.getByText("Weekly history unavailable.")).toBeTruthy();
    expect(screen.getByRole("row", { name: /Track/ })).toBeTruthy();
    expect(captureException).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(300000));
    expect(history).toHaveBeenCalledTimes(2);
    expect(progress).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/most recent week/).textContent).toContain(
      "Unavailable",
    );
    expect(screen.getByText(/Prior six-week average/).textContent).toContain(
      "0.0 records per week",
    );
    expect(
      screen.getByText("Reviews with edits").nextElementSibling?.textContent,
    ).toBe("0 —");
  });

  it("reports progress errors without hiding campaign results", async () => {
    mockApi({ progress: () => 500 });
    render(<LastReviewedPage />);
    expect(await screen.findByText("Progress unavailable.")).toBeTruthy();
    expect(screen.getByText("22.6%")).toBeTruthy();
    expect(captureException).toHaveBeenCalledTimes(1);
  });

  it("never displays late results from another geography", async () => {
    const slowProgress = deferred<unknown>();
    const slowActivity = deferred<unknown>();
    mockApi({
      orgById: () => ({ org: { id: 5, name: "Hill", orgType: "region" } }),
      progress: (url) =>
        url.searchParams.has("orgId") ? emptyProgress : slowProgress.promise,
      activity: (url) =>
        url.searchParams.has("orgId") ? activity : slowActivity.promise,
    });
    render(<LastReviewedPage />);
    await screen.findByText("Nothing here is due for review.");
    expect(screen.getByText("Loading progress…")).toBeTruthy();
    expect(screen.getByText("Loading activity…")).toBeTruthy();
    await act(async () => {
      window.history.pushState(null, "", "/last-reviewed?org=5");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await screen.findByText("22.6%");
    slowActivity.resolve(500);
    slowProgress.resolve({
      ...cycle,
      asOf,
      groups: [{ type: "ao", total: 8, qualifying: 5 }],
    });
    await flush();
    expect(screen.getByText("No active records in this scope.")).toBeTruthy();
    expect(screen.getByText("22.6%")).toBeTruthy();
    expect(captureException).not.toHaveBeenCalled();
  });
});

const tree = [
  {
    id: 1,
    parentId: null,
    name: "Nation",
    orgType: "nation",
    lastAnnualReview: null,
  },
  {
    id: 2,
    parentId: 1,
    name: "Southwest",
    orgType: "sector",
    lastAnnualReview: null,
  },
  {
    id: 3,
    parentId: 2,
    name: "Kansas",
    orgType: "area",
    lastAnnualReview: null,
  },
  {
    id: 4,
    parentId: 3,
    name: "Lake",
    orgType: "region",
    lastAnnualReview: "2026-12-14",
  },
  {
    id: 5,
    parentId: 1,
    name: "Park",
    orgType: "region",
    lastAnnualReview: null,
  },
  {
    id: 6,
    parentId: 1,
    name: "Empty",
    orgType: "sector",
    lastAnnualReview: null,
  },
];
const hierarchyPage = { orgs: tree, total: tree.length };
function choose(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
it("ranks groups by percentage, not count, with empty groups last", async () => {
  setUrl("?view=org");
  const org = (
    id: number,
    name: string,
    orgType: string,
    parentId: number | null,
    lastAnnualReview: string | null = null,
  ) => ({ id, name, orgType, parentId, lastAnnualReview });
  const orgs = [
    org(1, "Aardvark", "sector", null),
    org(2, "Big", "sector", null),
    org(3, "Small", "sector", null),
    org(4, "R1", "region", 2, "2026-02-01"),
    org(5, "R2", "region", 2, "2026-02-01"),
    org(6, "R3", "region", 2),
    org(7, "R4", "region", 2),
    org(8, "R5", "region", 3, "2026-02-01"),
  ];
  mockApi({ orgSearch: () => ({ orgs, total: orgs.length }) });
  render(<LastReviewedPage />);
  const list = await screen.findByRole("list", {
    name: "Organization standings",
  });
  const names = () =>
    within(list)
      .getAllByRole("button")
      .map((b) => /Aardvark|Big|Small/.exec(b.textContent)?.[0]);
  expect(names()).toEqual(["Small", "Big", "Aardvark"]);
  choose("Sort standings", "lowest");
  expect(names()).toEqual(["Big", "Small", "Aardvark"]);
});

it("keeps the annual list's sort, page and total while comparing", async () => {
  setUrl("?sort=name&page=2");
  mockApi({
    orgSearch: () => hierarchyPage,
    dueRows: () => dueResponse({ total: 670, rows: [row({})] }),
  });
  render(<LastReviewedPage />);
  await screen.findByText("Page 2 of 7 · 670 rows");
  fireEvent.click(screen.getByText("By organization"));
  await screen.findByLabelText("Group by");
  choose("Review cutoff", "dec");
  expect(screen.getByText("Page 2 of 7 · 670 rows")).toBeTruthy();
  expect(window.location.search).toBe("?sort=name&page=2&view=org&since=dec");
});

it("offers a retry and reports a server error", async () => {
  setUrl("?view=org");
  mockApi({ orgSearch: () => 500 });
  render(<LastReviewedPage />);
  expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
  expect(captureException).toHaveBeenCalledWith(
    expect.objectContaining({ status: 500 }),
  );
});

it("loads Sectors on demand, keeps skipped records in totals and leaves annual rows unchanged", async () => {
  const orgSearch = vi.fn(() => hierarchyPage);
  const dueRows = vi.fn(() => dueResponse());
  mockApi({ orgSearch, dueRows });
  render(<LastReviewedPage />);
  await flush();
  expect(orgSearch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("By organization"));
  expect(
    (await screen.findByLabelText<HTMLSelectElement>("Group by")).value,
  ).toBe("sector");
  expect(
    screen.getByText("1 of 2 region records meet the cutoff"),
  ).toBeTruthy();
  expect(
    screen.getByText(/0 of 1 region records outside this level/),
  ).toBeTruthy();
  expect(screen.getByText("No eligible records")).toBeTruthy();
  choose("Review cutoff", "dec");
  expect(
    screen.getByText("0 of 2 region records meet the cutoff"),
  ).toBeTruthy();
  expect(window.location.search).toBe("?view=org&since=dec");
  expect(screen.getByText("March 1, 2027")).toBeTruthy();
  expect(dueRows).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("Overview"));
  expect(window.location.search).toBe("");
});

it("drills to the AO record and returns via actual parents with the comparison cutoff", async () => {
  setUrl("?view=org&since=dec");
  const ao = {
    id: 7,
    parentId: 4,
    orgType: "ao",
    name: "Track",
    lastAnnualReview: "2026-12-15",
  };
  mockApi({
    orgSearch: (url) =>
      url.searchParams.get("orgTypes") === "ao"
        ? { orgs: [ao], total: 1 }
        : hierarchyPage,
    orgById: () => ({ org: ao }),
    events: () => ({
      events: [
        {
          id: 99,
          name: "Dawn",
          isActive: true,
          isPrivate: false,
          locationName: "Field",
        },
      ],
      totalCount: 1,
    }),
  });
  render(<LastReviewedPage />);
  const drill = async (name: RegExp) =>
    fireEvent.click(await screen.findByRole("button", { name }));
  await drill(/^Southwest/);
  expect(await screen.findByText("Territories")).toBeTruthy();
  expect(
    screen.getByText("No active organizations at this level."),
  ).toBeTruthy();
  choose("Group by", "area");
  await drill(/^Kansas/);
  await drill(/^Lake/);
  await drill(/^Track/);
  expect(await screen.findByText("Dawn")).toBeTruthy();
  expect(screen.getByText("Field")).toBeTruthy();
  expect(screen.getByText("1 of 1 AO record meets the cutoff")).toBeTruthy();
  expect(screen.getByText(/Last reviewed: December 15, 2026/)).toBeTruthy();
  expect(window.location.search).toBe("?org=7&view=org&since=dec");
  await drill(/^Kansas/);
  expect(await screen.findByRole("button", { name: /^Lake/ })).toBeTruthy();
  expect(window.location.search).toBe("?org=3&view=org&since=dec");
  await drill(/^F3 Nation/);
  expect(await screen.findByText("Sectors")).toBeTruthy();
});

it("sorts and searches all pages without narrowing totals", async () => {
  setUrl("?view=org&group=region");
  const orgs = [
    ...tree,
    ...Array.from({ length: 25 }, (_, i) => ({
      ...tree[4],
      id: i + 10,
      name: "River " + i,
    })),
  ];
  mockApi({ orgSearch: () => ({ orgs, total: orgs.length }) });
  render(<LastReviewedPage />);
  const list = await screen.findByRole("list", {
    name: "Organization standings",
  });
  const first = () => within(list).getAllByRole("button")[0]?.textContent;
  expect(first()).toContain("Lake");
  fireEvent.click(screen.getByRole("button", { name: "Next comparisons" }));
  expect(document.activeElement === screen.getByText("26–27 of 27")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Previous comparisons" }));
  choose("Sort standings", "lowest");
  expect(first()).toContain("Park");
  choose("Sort standings", "name");
  expect(first()).toContain("Lake");
  choose("Find by name or parent", "kansas");
  expect(screen.getByText("1–1 of 1")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Incomplete only"));
  expect(screen.getByText("No matching organizations.")).toBeTruthy();
  choose("Find by name or parent", "");
  expect(screen.getByText("1–25 of 26")).toBeTruthy();
  expect(
    screen.getByText("1 of 27 region records meet the cutoff"),
  ).toBeTruthy();
  choose("Group by", "sector");
  expect(screen.getByText("Southwest")).toBeTruthy();
});

it("withholds incomplete standings and recovers without blocking the dashboard", async () => {
  setUrl("?org=2&subs=0&view=org");
  const orgSearch = vi
    .fn()
    .mockReturnValueOnce({ ...hierarchyPage, total: 101 })
    .mockReturnValue(hierarchyPage);
  mockApi({ orgSearch, orgById: () => ({ org: tree[1] }) });
  render(<LastReviewedPage />);
  expect(await screen.findByText(/Enable “Include sub-orgs”/)).toBeTruthy();
  expect(orgSearch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText("Include sub-orgs"));
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(screen.queryByText(/records meet the cutoff/)).toBeNull();
  expect(screen.getByText("Records edited per week")).toBeTruthy();
  fireEvent.click(retry);
  expect(await screen.findByText("Territories")).toBeTruthy();
  expect(captureException).toHaveBeenCalledOnce();
});
it("ignores campaign parameters after rollover and defaults invalid groupings to the next level", async () => {
  setUrl("?org=3&view=org&group=sector&since=dec");
  const future = {
    thresholdDate: "2027-01-01",
    deactivationDate: "2028-03-01",
  };
  mockApi({
    orgById: () => ({ org: tree[2] }),
    orgSearch: () => hierarchyPage,
    dueRows: () => dueResponse(future),
    progress: () => ({ ...emptyProgress, ...future }),
    activity: () => ({ ...activity, ...future }),
  });
  render(<LastReviewedPage />);
  expect(await screen.findByText("2027 review cycle")).toBeTruthy();
  expect(await screen.findByText("Regions")).toBeTruthy();
  expect(screen.queryByLabelText("Review cutoff")).toBeNull();
  expect(
    screen.getByText("0 of 1 region record meets the cutoff"),
  ).toBeTruthy();
  expect(screen.getByText(/January 1, 2027 or later ·/)).toBeTruthy();
});

it("discards a late load and retries rate limits without reporting them", async () => {
  setUrl("?view=org");
  const late = deferred<typeof hierarchyPage | number>();
  const orgSearch = vi
    .fn()
    .mockReturnValueOnce(late.promise)
    .mockReturnValueOnce(429)
    .mockReturnValue(hierarchyPage);
  mockApi({ orgSearch });
  render(<LastReviewedPage />);
  await screen.findByText("Loading organizations…");
  fireEvent.click(screen.getByText("By type"));
  late.resolve(500);
  await flush();
  expect(screen.queryByLabelText("Group by")).toBeNull();
  fireEvent.click(screen.getByText("By organization"));
  fireEvent.click(await screen.findByText("Retry"));
  expect(captureException).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByText("Refresh standings"));
  expect(await screen.findByText("Sectors")).toBeTruthy();
});

it("loads all nationwide AOs, preserving the selected comparison on a repeat click", async () => {
  setUrl("?view=org&group=ao&since=dec");
  const ao = {
    id: 7,
    parentId: 4,
    orgType: "ao",
    name: "Track",
    lastAnnualReview: null,
  };
  const orgSearch = vi.fn((url: URL) =>
    url.searchParams.get("orgTypes") === "ao"
      ? { orgs: [ao], total: 1 }
      : hierarchyPage,
  );
  mockApi({
    orgSearch,
    orgById: () => ({ org: ao }),
    events: () => ({ events: [], totalCount: 0 }),
  });
  render(<LastReviewedPage />);
  const track = await screen.findByRole("button", { name: /^Track/ });
  expect(track.textContent).toContain("Last reviewed: Never");
  fireEvent.click(screen.getByText("By organization"));
  expect(window.location.search).toBe("?view=org&group=ao&since=dec");
  expect(orgSearch.mock.calls[1]?.[0].searchParams.has("parentOrgIds")).toBe(
    false,
  );
  fireEvent.click(track);
  expect(await screen.findByText("No active public workouts.")).toBeTruthy();
  expect(screen.getByText(/Last reviewed: Never · Below cutoff/)).toBeTruthy();
});

it("shows workouts without locations without counting them", async () => {
  setUrl("?org=10&view=org");
  mockApi({
    orgSearch: () => hierarchyPage,
    orgById: () => ({
      org: {
        id: 10,
        name: "Track",
        orgType: "ao",
        parentId: 4,
        lastAnnualReview: null,
      },
    }),
    events: () => ({
      events: [
        {
          id: 11,
          name: "Run",
          isActive: true,
          isPrivate: false,
          dayOfWeek: "monday",
          startTime: "0530",
          locationName: null,
        },
      ],
      totalCount: 1,
    }),
  });
  render(<LastReviewedPage />);
  expect(await screen.findByText("No location listed")).toBeTruthy();
  expect(screen.getByText("Monday 05:30")).toBeTruthy();
  expect(screen.getByText("0 of 1 AO record meets the cutoff")).toBeTruthy();
});

it("returns to the first comparison page when the cutoff changes eligibility", async () => {
  setUrl("?view=org&group=region&since=dec");
  const orgs = Array.from({ length: 26 }, (_, i) => ({
    id: i + 1,
    name: "Group " + i,
    orgType: "region",
    parentId: null,
    lastAnnualReview: i === 0 ? null : "2026-02-01",
  }));
  mockApi({ orgSearch: () => ({ orgs, total: 26 }) });
  render(<LastReviewedPage />);
  fireEvent.click(await screen.findByLabelText("Incomplete only"));
  fireEvent.click(screen.getByLabelText("Next comparisons"));
  expect(screen.getByText("26–26 of 26")).toBeTruthy();
  choose("Review cutoff", "annual");
  expect(screen.getByText("1–1 of 1")).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Group 0/ })).toBeTruthy();
});

it("reports a rejected comparison without suggesting a retry", async () => {
  setUrl("?view=org");
  mockApi({ orgSearch: () => 400 });
  render(<LastReviewedPage />);
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("The API rejected this comparison");
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(captureException).toHaveBeenCalledWith(
    expect.objectContaining({ status: 400 }),
  );
});

it("keeps standings and controls through refresh, failure and retry", async () => {
  setUrl("?view=org&since=dec");
  const pending = deferred<typeof hierarchyPage>();
  const orgSearch = vi
    .fn()
    .mockReturnValueOnce(hierarchyPage)
    .mockReturnValueOnce(pending.promise)
    .mockReturnValueOnce(500)
    .mockReturnValue(hierarchyPage);
  mockApi({ orgSearch });
  render(<LastReviewedPage />);
  const refresh = await screen.findByText("Refresh standings");
  choose("Sort standings", "lowest");
  choose("Find by name or parent", "south");
  fireEvent.click(screen.getByLabelText("Incomplete only"));
  fireEvent.click(refresh);
  expect(screen.getByText("Refreshing…")).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Southwest/ })).toBeTruthy();
  pending.resolve(hierarchyPage);
  await flush();
  expect(screen.queryByText("Refreshing…")).toBeNull();
  expect(screen.getByLabelText("Sort standings")).toHaveProperty(
    "value",
    "lowest",
  );
  expect(screen.getByLabelText("Incomplete only")).toHaveProperty(
    "checked",
    true,
  );
  fireEvent.click(screen.getByText("Refresh standings"));
  expect(
    await screen.findByText(/Showing the last available standings/),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Southwest/ })).toBeTruthy();
  fireEvent.click(screen.getByText("Retry"));
  await flush();
  expect(screen.queryByText(/Showing the last available standings/)).toBeNull();
  expect(screen.getByLabelText("Find by name or parent")).toHaveProperty(
    "value",
    "south",
  );
  expect(orgSearch).toHaveBeenCalledTimes(4);
});

it("reuses the hierarchy across drill-down and breadcrumbs until refresh", async () => {
  setUrl("?view=org");
  const orgSearch = vi.fn(() => hierarchyPage);
  mockApi({ orgSearch });
  render(<LastReviewedPage />);
  const row = await screen.findByRole("button", { name: /^Southwest/ });
  const dashboard = screen.getByRole("region", { name: "Review dashboard" });
  row.focus();
  fireEvent.click(row);
  const back = await screen.findByRole("button", { name: /^F3 Nation/ });
  expect(document.activeElement).toBe(dashboard);
  back.focus();
  fireEvent.click(back);
  await screen.findByText("Sectors");
  expect(document.activeElement).toBe(dashboard);
  expect(orgSearch).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("Refresh standings"));
  await flush();
  expect(orgSearch).toHaveBeenCalledTimes(2);
});

it("does not retry or report a missing public organization", async () => {
  setUrl("?org=99&view=org");
  mockApi({ orgSearch: () => hierarchyPage, orgById: () => ({ org: null }) });
  render(<LastReviewedPage />);
  expect(
    await screen.findByText("Organization not found or not public."),
  ).toBeTruthy();
  expect(screen.queryByText("Retry")).toBeNull();
  expect(captureException).not.toHaveBeenCalled();
});

it.each([429, 500])(
  "keeps AO status when workouts return %i",
  async (status) => {
    setUrl("?org=10&view=org");
    mockApi({
      orgSearch: () => hierarchyPage,
      orgById: () => ({
        org: {
          id: 10,
          name: "Track",
          orgType: "ao",
          parentId: 4,
          lastAnnualReview: "2026-12-15",
        },
      }),
      events: () => status,
    });
    render(<LastReviewedPage />);
    expect(
      await screen.findByText("Workouts could not be loaded."),
    ).toBeTruthy();
    expect(screen.getByText(/Last reviewed: December 15, 2026/)).toBeTruthy();
    expect(screen.queryByText("No active public workouts.")).toBeNull();
    expect(captureException).toHaveBeenCalledTimes(status === 429 ? 0 : 1);
  },
);

it("discards a late successful hierarchy rather than reusing it after cancellation", async () => {
  setUrl("?view=org");
  const late = deferred<typeof hierarchyPage>();
  const orgSearch = vi
    .fn()
    .mockReturnValueOnce(late.promise)
    .mockReturnValue({ orgs: [], total: 0 });
  mockApi({ orgSearch });
  render(<LastReviewedPage />);
  await screen.findByText("Loading organizations…");
  fireEvent.click(screen.getByText("By type"));
  late.resolve(hierarchyPage);
  await flush();
  fireEvent.click(screen.getByText("By organization"));
  expect(
    await screen.findByText("No active organizations at this level."),
  ).toBeTruthy();
  expect(orgSearch).toHaveBeenCalledTimes(2);
});

it("keeps the focused grouping and cutoff usable during a failed AO switch", async () => {
  setUrl("?view=org");
  const aos = deferred<number>();
  mockApi({
    orgSearch: (url) =>
      url.searchParams.get("orgTypes") === "ao" ? aos.promise : hierarchyPage,
  });
  render(<LastReviewedPage />);
  await screen.findByText("1 of 2 region records meet the cutoff");
  const group = screen.getByLabelText("Group by");
  const cutoff = screen.getByLabelText("Review cutoff");
  group.focus();
  choose("Group by", "ao");
  expect(document.activeElement).toBe(group);
  expect(screen.getByText("Loading organizations…")).toBeTruthy();
  expect(screen.queryByText(/records meet the cutoff/)).toBeNull();
  expect(screen.queryByLabelText("Organization standings")).toBeNull();
  aos.resolve(500);
  await screen.findByText("Retry");
  expect(document.activeElement).toBe(group);
  expect(screen.getByLabelText("Review cutoff")).toBe(cutoff);
  expect(screen.queryByText(/records meet the cutoff/)).toBeNull();
  expect(screen.queryByLabelText("Organization standings")).toBeNull();
  choose("Review cutoff", "dec");
  choose("Group by", "region");
  expect(
    await screen.findByText("0 of 2 region records meet the cutoff"),
  ).toBeTruthy();
  expect(document.activeElement).toBe(group);
  expect(screen.queryByText("Retry")).toBeNull();
});

it("never shows AO figures under a region grouping when switching back", async () => {
  setUrl("?view=org&group=ao");
  const ao = {
    id: 7,
    name: "Track",
    parentId: 4,
    orgType: "ao",
    lastAnnualReview: null,
  };
  mockApi({
    orgSearch: (url) =>
      url.searchParams.get("orgTypes") === "ao"
        ? { orgs: [ao], total: 1 }
        : hierarchyPage,
  });
  render(<LastReviewedPage />);
  await screen.findByText("0 of 1 AO record meets the cutoff");
  const group = screen.getByLabelText("Group by");
  group.focus();
  choose("Group by", "region");
  expect(document.activeElement).toBe(group);
  expect(screen.queryByText(/record meets the cutoff/)).toBeNull();
  expect(screen.queryByText(/records meet the cutoff/)).toBeNull();
  expect(
    await screen.findByText("1 of 2 region records meet the cutoff"),
  ).toBeTruthy();
  expect(document.activeElement).toBe(group);
});
