import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchDueRows, fetchOrgOption, searchOrgs } from "./api";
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
      hideInactiveBranches: "false",
      sortBy: "lastReviewed",
      sortDir: "asc",
      limit: String(PAGE_SIZE),
      offset: "0",
    });
  });

  it("sends the org, both toggles, the sort and the page's offset", async () => {
    const fetchMock = mockFetch(200, response);
    await fetchDueRows({
      orgId: 42,
      includeDescendants: false,
      hideInactiveBranches: true,
      sortBy: "owner",
      sortDir: "desc",
      page: 3,
    });
    expect(Object.fromEntries(requestedUrl(fetchMock).searchParams)).toEqual({
      orgId: "42",
      includeDescendants: "false",
      hideInactiveBranches: "true",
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
