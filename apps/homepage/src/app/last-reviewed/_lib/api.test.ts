import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fetchDueRows,
  fetchOrgOption,
  searchOrgs,
  fetchReviewOrgs,
  fetchWorkouts,
  loadComparison,
  MissingOrganizationError,
} from "./api";
import { PAGE_SIZE } from "./types";
import { DEFAULT_VIEW } from "./url-state";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function mockFetch(status: number, body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function requestedUrl(fetchMock: ReturnType<typeof vi.fn>): URL {
  return new URL(String(fetchMock.mock.calls[0]?.[0]));
}

const response = {
  rows: [],
  total: 0,
  thresholdDate: "2026-01-01",
  deactivationDate: "2027-03-01",
};

describe("fetchDueRows", () => {
  it("asks for the first page of the whole nation by default", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test/");
    const fetchMock = mockFetch(200, response);
    await expect(fetchDueRows(DEFAULT_VIEW)).resolves.toEqual(response);
    const url = requestedUrl(fetchMock);
    expect(url.origin + url.pathname).toBe(
      "https://api.example.test/v1/last-reviewed",
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      includeDescendants: "true",
      sortBy: "lastReviewed",
      sortDir: "asc",
      limit: String(PAGE_SIZE),
      offset: "0",
    });
  });

  it("sends the org, the sub-org toggle, the sort and the page's offset", async () => {
    const fetchMock = mockFetch(200, response);
    await fetchDueRows({
      orgId: 42,
      includeDescendants: false,
      sortBy: "owner",
      sortDir: "desc",
      page: 3,
    });
    expect(Object.fromEntries(requestedUrl(fetchMock).searchParams)).toEqual({
      orgId: "42",
      includeDescendants: "false",
      sortBy: "owner",
      sortDir: "desc",
      limit: "100",
      offset: "200",
    });
  });

  it("sends no credential", async () => {
    const fetchMock = mockFetch(200, response);
    await fetchDueRows(DEFAULT_VIEW);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.headers).toEqual({ client: "https://apps.f3nation.com" });
  });

  it("uses local API in local dev and production API otherwise", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "");
    vi.stubEnv("NEXT_PUBLIC_LOCAL_DEV", "true");
    let fetchMock = mockFetch(200, response);
    await fetchDueRows(DEFAULT_VIEW);
    expect(requestedUrl(fetchMock).origin).toBe("http://localhost:3001");

    vi.stubEnv("NEXT_PUBLIC_LOCAL_DEV", "");
    fetchMock = mockFetch(200, response);
    await fetchDueRows(DEFAULT_VIEW);
    expect(requestedUrl(fetchMock).origin).toBe("https://api.f3nation.com");
  });

  it("rejects with the status on a failed response", async () => {
    mockFetch(500, {});
    await expect(fetchDueRows(DEFAULT_VIEW)).rejects.toThrow("API 500");
  });

  it("aborts a request that takes longer than ten seconds", async () => {
    vi.useFakeTimers();
    let seenSignal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        seenSignal = init.signal ?? undefined;
        return new Promise(() => undefined);
      }),
    );
    void fetchDueRows(DEFAULT_VIEW);
    vi.advanceTimersByTime(9_999);
    expect(seenSignal?.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(seenSignal?.aborted).toBe(true);
  });

  it("aborts a response whose body stalls past ten seconds", async () => {
    vi.useFakeTimers();
    let seenSignal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        seenSignal = init.signal ?? undefined;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => new Promise(() => undefined),
        });
      }),
    );
    void fetchDueRows(DEFAULT_VIEW);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(seenSignal?.aborted).toBe(true);
  });

  it("aborts when the caller's signal fires", async () => {
    let seenSignal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        seenSignal = init.signal ?? undefined;
        return new Promise(() => undefined);
      }),
    );
    const caller = new AbortController();
    void fetchDueRows(DEFAULT_VIEW, caller.signal);
    expect(seenSignal?.aborted).toBe(false);
    caller.abort();
    expect(seenSignal?.aborted).toBe(true);
  });

  it("aborts straight away when the caller's signal already fired", async () => {
    let seenSignal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        seenSignal = init.signal ?? undefined;
        return new Promise(() => undefined);
      }),
    );
    void fetchDueRows(DEFAULT_VIEW, AbortSignal.abort());
    expect(seenSignal?.aborted).toBe(true);
  });
});

describe("searchOrgs", () => {
  it("searches every org type by name, 20 at a time, with the match count", async () => {
    const fetchMock = mockFetch(200, {
      orgs: [{ id: 5, name: "Boone", orgType: "region", isActive: true }],
      total: 31,
    });
    await expect(searchOrgs("Boo & co")).resolves.toEqual({
      orgs: [{ id: 5, name: "Boone", orgType: "region" }],
      total: 31,
    });
    const url = requestedUrl(fetchMock);
    expect(url.pathname).toBe("/v1/org");
    expect(url.searchParams.get("searchTerm")).toBe("Boo & co");
    expect(url.searchParams.get("pageSize")).toBe("20");
    expect(JSON.parse(url.searchParams.get("sorting") ?? "null")).toEqual([
      { id: "name", desc: false },
    ]);
    expect(url.searchParams.getAll("orgTypes")).toEqual([
      "ao",
      "region",
      "area",
      "territory",
      "sector",
      "nation",
    ]);
  });

  it("rejects on a failed response", async () => {
    mockFetch(503, {});
    await expect(searchOrgs("x")).rejects.toThrow("API 503");
  });
});

describe("fetchOrgOption", () => {
  it("returns the org's name and type", async () => {
    const fetchMock = mockFetch(200, {
      org: { id: 9, name: "F3 Charlotte", orgType: "region", parentId: 2 },
    });
    await expect(fetchOrgOption(9)).resolves.toEqual({
      id: 9,
      name: "F3 Charlotte",
      orgType: "region",
    });
    expect(requestedUrl(fetchMock).pathname).toBe("/v1/org/id/9");
  });

  it("returns null when the API has no such public org", async () => {
    mockFetch(200, { org: null });
    await expect(fetchOrgOption(9)).resolves.toBeNull();
  });

  it("rejects on a 404, which means no route matched", async () => {
    mockFetch(404, {});
    await expect(fetchOrgOption(9)).rejects.toThrow("API 404");
  });

  it("rejects on a server error", async () => {
    mockFetch(500, {});
    await expect(fetchOrgOption(9)).rejects.toThrow("API 500");
  });
});

it("reads every public hierarchy page and refuses duplicate or missing rows", async () => {
  const signal = new AbortController().signal;
  const orgs = Array.from({ length: 100 }, (_, i) => ({ id: i + 1 }));
  const mock = mockFetch(200, { orgs, total: 101 });
  await expect(fetchReviewOrgs(["region"], signal)).rejects.toThrow(
    "Incomplete",
  );
  expect(requestedUrl(mock).searchParams.get("orgTypes")).toBe("region");
  expect(
    new URL(String(mock.mock.calls[1]?.[0])).searchParams.get("pageIndex"),
  ).toBe("1");
  const answer = (rows: unknown[], total = 101) => ({
    ok: true,
    json: () => ({ orgs: rows, total }),
  });
  for (const last of [
    answer([]),
    answer([{ id: 1 }]),
    answer([{ id: 101 }, { id: 102 }], 102),
  ]) {
    mock.mockResolvedValueOnce(answer(orgs)).mockResolvedValueOnce(last);
    await expect(fetchReviewOrgs(["region"], signal)).rejects.toThrow(
      "Incomplete",
    );
  }
  mock
    .mockResolvedValueOnce(answer(orgs))
    .mockResolvedValueOnce(answer([{ id: 101 }]));
  expect(await fetchReviewOrgs(["region"], signal)).toHaveLength(101);
});

it("limits AO reads to the selected parents and lists only public active workouts", async () => {
  const signal = new AbortController().signal;
  const mock = mockFetch(200, { orgs: [], total: 0 });
  expect(await fetchReviewOrgs(["ao"], signal, [3, 4])).toEqual([]);
  expect(requestedUrl(mock).searchParams.getAll("parentOrgIds")).toEqual([
    "3",
    "4",
  ]);
  const workout = {
    id: 2,
    name: "Sunrise",
    isPrivate: false,
    isActive: true,
    locationName: "Field",
  };
  const events = mockFetch(200, {
    events: [
      workout,
      { ...workout, id: 3, isPrivate: true },
      { ...workout, id: 4, isActive: false },
    ],
    totalCount: 3,
  });
  expect(await fetchWorkouts(123, signal)).toEqual([workout]);
  expect(requestedUrl(events).pathname).toBe("/v1/event");
  expect(requestedUrl(events).searchParams.get("aoIds")).toBe("123");
  expect(events.mock.calls[0]?.[1]).toMatchObject({ credentials: "omit" });
});

it("loads AOs on demand and follows skipped levels without pulling unrelated AOs", async () => {
  const signal = new AbortController().signal;
  const orgs = [
    { id: 1, parentId: null, orgType: "nation" },
    { id: 2, parentId: 1, orgType: "sector" },
    { id: 3, parentId: 2, orgType: "region" },
    { id: 4, parentId: 1, orgType: "region" },
  ];
  const mock = mockFetch(200, { orgs, total: 4 });
  expect((await loadComparison(2, false, signal)).orgs).toEqual(orgs);
  expect(mock).toHaveBeenCalledTimes(1);
  mock
    .mockResolvedValueOnce({ ok: true, json: () => ({ orgs, total: 4 }) })
    .mockResolvedValueOnce({
      ok: true,
      json: () => ({ orgs: [{ id: 5, orgType: "ao", parentId: 3 }], total: 1 }),
    });
  expect((await loadComparison(2, true, signal)).orgs).toHaveLength(5);
  expect(
    new URL(String(mock.mock.calls[2]?.[0])).searchParams.getAll(
      "parentOrgIds",
    ),
  ).toEqual(["3"]);
  mockFetch(200, {
    orgs: [...orgs, { id: 6, orgType: "area", parentId: 1 }],
    total: 5,
  });
  expect((await loadComparison(6, true, signal)).orgs).toHaveLength(5);
});

it("fetches an AO directly, rejecting missing orgs or a broken parent chain", async () => {
  const signal = new AbortController().signal;
  const region = { id: 2, orgType: "region", parentId: null };
  const ao = { id: 3, parentId: 2, orgType: "ao" };
  const mock = mockFetch(200, { orgs: [region], total: 1 });
  const respond = (org: unknown) =>
    mock
      .mockResolvedValueOnce({
        ok: true,
        json: () => ({ orgs: [region], total: 1 }),
      })
      .mockResolvedValueOnce({ ok: true, json: () => ({ org }) });
  respond(ao).mockResolvedValueOnce({
    ok: true,
    json: () => ({ events: [], totalCount: 0 }),
  });
  expect(await loadComparison(3, false, signal)).toMatchObject({
    selected: ao,
    workouts: [],
    orgs: [region, ao],
  });
  const controller = new AbortController();
  const cancelled = new Error("cancelled");
  respond(ao).mockImplementationOnce(() => {
    controller.abort();
    return Promise.reject(cancelled);
  });
  await expect(loadComparison(3, false, controller.signal)).rejects.toBe(
    cancelled,
  );
  respond(null);
  await expect(loadComparison(3, false, signal)).rejects.toBeInstanceOf(
    MissingOrganizationError,
  );
  for (const item of [region, { ...ao, parentId: 44 }]) {
    respond(item);
    await expect(loadComparison(3, false, signal)).rejects.toThrow(
      "Incomplete",
    );
  }
});

it("loads AOs across the 50-parent request boundary without gaps or overlap", async () => {
  const regions = Array.from({ length: 51 }, (_, i) => ({
    id: i + 2,
    parentId: 1,
    orgType: "region",
  }));
  const sector = { id: 1, parentId: null, orgType: "sector" };
  const ao = { id: 53, parentId: 52, orgType: "ao" };
  const mock = mockFetch(200, { orgs: [ao], total: 1 });
  mock
    .mockResolvedValueOnce({
      ok: true,
      json: () => ({ orgs: [sector, ...regions], total: 52 }),
    })
    .mockResolvedValueOnce({ ok: true, json: () => ({ orgs: [], total: 0 }) });
  const result = await loadComparison(1, true, new AbortController().signal);
  expect(
    mock.mock.calls
      .slice(1)
      .map(([url]) => new URL(String(url)).searchParams.getAll("parentOrgIds")),
  ).toEqual([regions.slice(0, 50).map((region) => String(region.id)), ["52"]]);
  expect(result.orgs).toContainEqual(ao);
});
