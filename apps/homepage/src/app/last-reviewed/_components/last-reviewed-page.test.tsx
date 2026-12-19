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
    inInactiveBranch: false,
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

interface Routes {
  dueRows?: (url: URL) => DueAnswer | Promise<DueAnswer>;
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
    else if (url.pathname === "/v1/org") body = routes.orgSearch?.(url);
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
    expect(
      await screen.findByRole("heading", {
        name: "Not reviewed since January 1, 2026: due for deactivation on March 1, 2027",
      }),
    ).toBeTruthy();
  });

  it("judges the tense by the viewer's local date, not UTC", async () => {
    vi.stubEnv("TZ", "America/Los_Angeles");
    vi.useFakeTimers({ toFake: ["Date"] });
    // 9:30pm on March 1 in Los Angeles, already March 2 in UTC.
    vi.setSystemTime(new Date("2027-03-02T05:30:00Z"));
    mockApi({});
    render(<LastReviewedPage />);
    expect(
      await screen.findByRole("heading", {
        name: "Not reviewed since January 1, 2026: due for deactivation on March 1, 2027",
      }),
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
      await screen.findByRole("heading", {
        name: "Not reviewed since June 1, 2025: were due for deactivation on March 1, 2027",
      }),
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
              inInactiveBranch: true,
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
    expect(within(lot).queryByText("Inactive branch")).toBeNull();
    expect(
      within(lot).getByRole("link", { name: "Park Lot" }).getAttribute("href"),
    ).toBe("https://admin.f3nation.com/locations?id=12&search=Park+Lot");

    const ruck = screen.getByRole("row", { name: /Tuesday Ruck/ });
    expect(within(ruck).getByText("Event")).toBeTruthy();
    expect(within(ruck).getByText("Inactive branch")).toBeTruthy();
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
    const names = screen.getAllByRole("link").map((link) => link.textContent);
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

  it("asks the API to leave out inactive branches when the box is checked", async () => {
    mockApi({
      dueRows: (url) =>
        dueResponse({
          total: 2,
          rows:
            url.searchParams.get("hideInactiveBranches") === "true"
              ? [row({ id: 1, name: "Live AO" })]
              : [
                  row({ id: 1, name: "Live AO" }),
                  row({ id: 2, name: "Orphan AO", inInactiveBranch: true }),
                ],
        }),
    });
    render(<LastReviewedPage />);
    await screen.findByRole("row", { name: /Orphan AO/ });

    const box = screen.getByRole<HTMLInputElement>("checkbox", {
      name: "Hide inactive branches",
    });
    expect(box.checked).toBe(false);
    fireEvent.click(box);

    await waitFor(() => {
      expect(screen.queryByRole("row", { name: /Orphan AO/ })).toBeNull();
    });
    expect(screen.getByRole("row", { name: /Live AO/ })).toBeTruthy();
    expect(screen.queryByText("Inactive branch")).toBeNull();
    expect(lastDueQuery().hideInactiveBranches).toBe("true");
    expect(window.location.search).toBe("?hideInactive=1");
  });

  it("restores the org, toggles, sort and page from the URL", async () => {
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
      hideInactiveBranches: "true",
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
      screen.getByRole<HTMLInputElement>("checkbox", {
        name: "Hide inactive branches",
      }).checked,
    ).toBe(true);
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
    setUrl("?page=2");
    mockApi({ dueRows: () => dueResponse({ total: 150, rows: [row({})] }) });
    render(<LastReviewedPage />);
    await screen.findByText("Page 2 of 2 · 150 rows");
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Hide inactive branches" }),
    );
    await screen.findByText("Page 1 of 2 · 150 rows");
    expect(window.location.search).toBe("?hideInactive=1");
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
    expect(html).toContain("Rows due for annual review");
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
    await screen.findByRole("row", { name: /Last page row/ });
    expect(lastDueQuery().offset).toBe("100");
    expect(window.location.search).toBe("?page=2");
    expect(screen.queryByText("Nothing here is due for review.")).toBeNull();
  });
});

describe("LastReviewedPage overlapping requests", () => {
  function deferred<T>() {
    let resolve: (value: T) => void = () => undefined;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  }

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
    expect(screen.getByRole("heading").textContent).toMatch(/^Not reviewed/);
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
    expect(screen.getByRole("heading").textContent).toMatch(/^Not reviewed/);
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
    const dueCalls = fetchMock.mock.calls.filter((call) =>
      String(call[0]).includes("/v1/last-reviewed"),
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
    mockApi({
      dueRows: (url) =>
        url.searchParams.get("hideInactiveBranches") === "true"
          ? 500
          : dueResponse({ total: 250, rows: [row({})] }),
    });
    render(<LastReviewedPage />);
    await screen.findByText("Page 1 of 3 · 250 rows");
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Hide inactive branches" }),
    );
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText(/250 rows/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    expect(screen.getByRole("heading").textContent).toMatch(/^Not reviewed/);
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
      window.history.pushState(null, "", "/last-reviewed?org=6");
      window.dispatchEvent(new PopStateEvent("popstate"));
      await screen.findByText("Metrolina (Region)");
      answerFirst();
      await flush();
      expect(screen.getByText("Metrolina (Region)")).toBeTruthy();
    },
  );
});
