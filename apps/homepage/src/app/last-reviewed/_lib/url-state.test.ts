import { describe, expect, it } from "vitest";

import type { ViewState } from "./url-state";
import { PAGE_SIZE } from "./types";
import {
  DEFAULT_VIEW,
  MAX_PAGE,
  parseViewState,
  viewStateQuery,
} from "./url-state";

describe("parseViewState", () => {
  it("returns the defaults for an empty query", () => {
    expect(parseViewState("")).toEqual({
      orgId: null,
      includeDescendants: true,
      sortBy: "lastReviewed",
      sortDir: "asc",
      page: 1,
    });
  });

  it("reads every parameter", () => {
    expect(parseViewState("?org=42&subs=0&sort=owner&dir=desc&page=3")).toEqual(
      {
        orgId: 42,
        includeDescendants: false,
        sortBy: "owner",
        sortDir: "desc",
        page: 3,
      },
    );
  });

  it.each([
    ["org=0", "orgId"],
    ["org=-4", "orgId"],
    ["org=1.5", "orgId"],
    ["org=abc", "orgId"],
    ["org=2147483648", "orgId"],
    ["subs=maybe", "includeDescendants"],
    ["sort=created", "sortBy"],
    ["dir=up", "sortDir"],
    ["page=0", "page"],
    ["page=2.5", "page"],
    ["page=x", "page"],
    [`page=${MAX_PAGE + 1}`, "page"],
    ["page=9007199254740991", "page"],
  ] as const)("falls back to the default for %s", (query, key) => {
    expect(parseViewState(`?${query}`)[key]).toBe(DEFAULT_VIEW[key]);
  });

  it("reads subs=1 as including sub-orgs", () => {
    expect(parseViewState("?subs=1").includeDescendants).toBe(true);
  });

  it("ignores a hideInactive parameter", () => {
    expect(parseViewState("?hideInactive=1&org=5")).toEqual({
      ...DEFAULT_VIEW,
      orgId: 5,
    });
  });

  it("accepts the largest org id the API accepts", () => {
    expect(parseViewState("?org=2147483647").orgId).toBe(2147483647);
  });

  it("accepts the highest page whose offset is a safe integer", () => {
    const page = parseViewState(`?page=${MAX_PAGE}`).page;
    expect(page).toBe(MAX_PAGE);
    expect(Number.isSafeInteger((page - 1) * PAGE_SIZE)).toBe(true);
    expect(Number.isSafeInteger(MAX_PAGE * PAGE_SIZE)).toBe(false);
  });
});

describe("viewStateQuery", () => {
  it("is empty when every value is its default", () => {
    expect(viewStateQuery(DEFAULT_VIEW)).toBe("");
  });

  it("writes only the values that differ from the defaults", () => {
    expect(viewStateQuery({ ...DEFAULT_VIEW, orgId: 7, page: 2 })).toBe(
      "?org=7&page=2",
    );
  });

  it("round-trips every value through the URL", () => {
    const state: ViewState = {
      orgId: 9,
      includeDescendants: false,
      sortBy: "type",
      sortDir: "desc",
      page: 4,
    };
    expect(parseViewState(viewStateQuery(state))).toEqual(state);
  });
});

it("shares the comparison independently from the due list", () => {
  const query = "?org=42&page=3&view=org&group=region&since=dec";
  const state = parseViewState(query);
  expect(state.comparison).toEqual({ group: "region", december: true });
  expect(viewStateQuery(state)).toBe(query);
  expect(viewStateQuery({ ...state, comparison: undefined })).toBe(
    "?org=42&page=3",
  );
  expect(
    viewStateQuery(parseViewState("?view=org&group=nation&since=unknown")),
  ).toBe("?view=org");
  expect(parseViewState("?group=ao&since=dec")).toEqual(DEFAULT_VIEW);
});
