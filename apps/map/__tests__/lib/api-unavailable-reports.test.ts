/**
 * The filter keeps one "Could not reach the F3 Nation API" report per cause
 * per minute from each page, and none while the page is hidden or the browser
 * says it is offline. Every other event passes through untouched.
 */

import type { CaptureResult } from "posthog-js";
import { ORPCError } from "@orpc/client";
import posthog from "posthog-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createApiUnavailableReportFilter } from "~/lib/api-unavailable-reports";
import { API_UNAVAILABLE_MESSAGE } from "~/orpc/api-unavailable";

/**
 * The `$exception_list` posthog-js builds for an error with a `cause`: the
 * thrown error first, then its cause as a chained entry
 * (@posthog/core error-properties-builder, convertToExceptionList). The
 * "with the real posthog-js SDK" test checks this shape against posthog-js.
 */
function exceptionEvent(
  value: string,
  cause?: { type: string; value: string },
): CaptureResult {
  return {
    uuid: "0193",
    event: "$exception",
    properties: {
      $exception_level: "error",
      $exception_list: [
        {
          type: "Error",
          value,
          mechanism: { type: "generic", handled: true, exception_id: 0 },
        },
        ...(cause
          ? [
              {
                ...cause,
                mechanism: {
                  type: "chained",
                  source: "cause",
                  exception_id: 1,
                  parent_id: 0,
                },
              },
            ]
          : []),
      ],
    },
  };
}

const loadFailed = () =>
  exceptionEvent(API_UNAVAILABLE_MESSAGE, {
    type: "TypeError",
    value: "Load failed",
  });

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
}

function setOnline(online: boolean) {
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
}

describe("createApiUnavailableReportFilter", () => {
  let clock: number;
  let filter: ReturnType<typeof createApiUnavailableReportFilter>;

  beforeEach(() => {
    clock = 1_000_000;
    filter = createApiUnavailableReportFilter({ now: () => clock });
    setVisibility("visible");
    setOnline(true);
  });

  afterEach(() => {
    setVisibility("visible");
    setOnline(true);
  });

  it("sends the first API-unavailable report", () => {
    const event = loadFailed();
    expect(filter(event)).toBe(event);
  });

  it("drops repeats of the same cause within a minute", () => {
    filter(loadFailed());
    clock += 59_999;
    expect(filter(loadFailed())).toBeNull();
  });

  it("sends the same cause again once a minute has passed", () => {
    filter(loadFailed());
    clock += 60_000;
    expect(filter(loadFailed())).not.toBeNull();
  });

  it("counts the minute from the last report sent, not the last dropped", () => {
    filter(loadFailed());
    clock += 30_000;
    filter(loadFailed()); // dropped
    clock += 30_000;
    expect(filter(loadFailed())).not.toBeNull();
  });

  it("tells the next report how many repeats of its cause were dropped", () => {
    filter(loadFailed());
    clock += 10_000;
    filter(loadFailed()); // dropped
    clock += 10_000;
    filter(loadFailed()); // dropped
    clock += 60_000;
    expect(filter(loadFailed())?.properties.api_unavailable_suppressed).toBe(2);
    clock += 60_000;
    expect(filter(loadFailed())?.properties.api_unavailable_suppressed).toBe(0);
  });

  it("counts dropped repeats per cause and leaves hidden or offline drops out", () => {
    const timeout = () =>
      exceptionEvent(API_UNAVAILABLE_MESSAGE, {
        type: "TimeoutError",
        value: "API did not respond",
      });
    filter(loadFailed());
    filter(timeout());
    filter(loadFailed()); // dropped: rate limit
    setVisibility("hidden");
    filter(loadFailed()); // dropped: hidden, not counted
    setVisibility("visible");
    setOnline(false);
    filter(timeout()); // dropped: offline, not counted
    setOnline(true);
    clock += 60_000;
    expect(filter(loadFailed())?.properties.api_unavailable_suppressed).toBe(1);
    expect(filter(timeout())?.properties.api_unavailable_suppressed).toBe(0);
  });

  it("throttles each cause separately", () => {
    filter(loadFailed());
    const timeout = exceptionEvent(API_UNAVAILABLE_MESSAGE, {
      type: "TimeoutError",
      value: "API did not respond",
    });
    expect(filter(timeout)).toBe(timeout);
    const noCause = exceptionEvent(API_UNAVAILABLE_MESSAGE);
    expect(filter(noCause)).toBe(noCause);
    expect(filter(exceptionEvent(API_UNAVAILABLE_MESSAGE))).toBeNull();
  });

  it("drops API-unavailable reports while the page is hidden", () => {
    setVisibility("hidden");
    expect(filter(loadFailed())).toBeNull();
    // A dropped report doesn't use up the minute.
    setVisibility("visible");
    expect(filter(loadFailed())).not.toBeNull();
  });

  it("drops API-unavailable reports while the browser is offline", () => {
    setOnline(false);
    expect(filter(loadFailed())).toBeNull();
    setOnline(true);
    expect(filter(loadFailed())).not.toBeNull();
  });

  it("never drops other exceptions, even while hidden or offline", () => {
    setVisibility("hidden");
    setOnline(false);
    const bug = exceptionEvent("Cannot read properties of undefined", {
      type: "TypeError",
      value: "Load failed",
    });
    expect(filter(bug)).toBe(bug);
    expect(filter(bug)).toBe(bug);
  });

  it("never drops events that aren't exceptions", () => {
    const pageview = {
      uuid: "0194",
      event: "$pageview",
      properties: { $exception_list: [{ value: API_UNAVAILABLE_MESSAGE }] },
    } as unknown as CaptureResult;
    expect(filter(pageview)).toBe(pageview);
    expect(filter(pageview)).toBe(pageview);
    expect(filter(null)).toBeNull();
  });

  it("times the minute on the page's monotonic clock, not the wall clock", () => {
    // Moving the system clock back an hour must not hold a report back for an
    // hour; only time that really passed counts.
    let elapsed = 0;
    let wall = 1_000_000_000;
    const monotonic = vi
      .spyOn(performance, "now")
      .mockImplementation(() => elapsed);
    const dateNow = vi.spyOn(Date, "now").mockImplementation(() => wall);
    try {
      const realClock = createApiUnavailableReportFilter();
      expect(realClock(loadFailed())).not.toBeNull();
      elapsed += 60_000;
      wall -= 3_600_000;
      expect(realClock(loadFailed())).not.toBeNull();
    } finally {
      monotonic.mockRestore();
      dateNow.mockRestore();
    }
  });

  it("passes through an exception event without an exception list", () => {
    const bare = {
      uuid: "0195",
      event: "$exception",
      properties: {},
    } as CaptureResult;
    expect(filter(bare)).toBe(bare);
  });
});

describe("with the real posthog-js SDK", () => {
  const sent: CaptureResult[] = [];

  beforeEach(() => {
    sent.length = 0;
    setVisibility("visible");
    setOnline(true);
    // Nothing leaves the test: requests go nowhere.
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("{}", { status: 200 }))),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("drops a repeat of the error the map's API client throws", () => {
    const filter = createApiUnavailableReportFilter();
    posthog.init("phc_test", {
      api_host: "https://posthog.invalid",
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      capture_exceptions: false,
      disable_session_recording: true,
      advanced_disable_flags: true,
      persistence: "memory",
      before_send: (event) => {
        const kept = filter(event);
        if (kept) sent.push(kept);
        return kept;
      },
    });

    // Built the way apps/map/src/orpc/client.ts builds it.
    const unavailable = () =>
      new ORPCError("SERVICE_UNAVAILABLE", {
        status: 503,
        message: API_UNAVAILABLE_MESSAGE,
        cause: new TypeError("Load failed"),
      });
    posthog.captureException(unavailable());
    posthog.captureException(unavailable());
    posthog.captureException(new Error("a real bug"));

    const values = sent.map((e) =>
      (e.properties.$exception_list as { value: string }[]).map((x) => x.value),
    );
    expect(values).toEqual([
      [API_UNAVAILABLE_MESSAGE, "Load failed"],
      ["a real bug"],
    ]);
  });
});
