/**
 * A query that opts out of `throwOnError` is reported from an effect. When it
 * keeps failing — the outage banner refetches it on a timer — every attempt
 * rejects with a new `Error`, and a refetch of a query that never had data
 * resets it to pending with its error cleared until it settles. The report has
 * to be keyed on the query and released only by a success, or one outage turns
 * into one event per retry.
 */

import type { ReactNode } from "react";
import type { reportQueryError as FreshReportQueryError } from "~/utils/report-query-error";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { captureException } = vi.hoisted(() => ({
  captureException: vi.fn<() => { uuid: string } | undefined>(() => ({
    uuid: "captured-event",
  })),
}));

vi.mock("posthog-js", () => ({ default: { captureException } }));
vi.mock("~/env", () => ({ env: { NEXT_PUBLIC_POSTHOG_KEY: "phc_test" } }));

// The dedupe state lives in the module, so each test loads a fresh copy.
let reportQueryError: typeof FreshReportQueryError;
let clearQueryErrorReport: (queryKey: string) => void;

const EVENT = "map.test.fetch_failed";

/** A fetch the test settles by hand, so it can look at the pending state. */
function deferred() {
  let reject!: (error: Error) => void;
  let resolve!: (value: string) => void;
  const promise = new Promise<string>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Observes one query the way the map's hooks do: report from an effect. */
function useReportedQuery(queryFn: () => Promise<string>, eventKey?: string) {
  const query = useQuery({
    queryKey: ["query"],
    queryFn,
    retry: false,
    throwOnError: false,
  });
  useEffect(() => {
    reportQueryError(query.error, EVENT, eventKey);
  }, [query.error, eventKey]);
  useEffect(() => {
    if (query.isSuccess) clearQueryErrorReport(eventKey ?? EVENT);
  }, [query.isSuccess, eventKey]);
  return query;
}

function wrapperFor(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  };
}

describe("reportQueryError", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();
    ({ reportQueryError, clearQueryErrorReport } =
      await import("~/utils/report-query-error"));
  });

  it("reports a first load that keeps failing once, through every pending retry", async () => {
    const fetches = [deferred()];
    let call = 0;
    const queryFn = () => fetches[call++]!.promise;
    const { result } = renderHook(() => useReportedQuery(queryFn), {
      wrapper: wrapperFor(new QueryClient()),
    });
    fetches[0]!.reject(new Error("attempt 1"));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(captureException).toHaveBeenCalledTimes(1);

    for (const attempt of [2, 3, 4]) {
      const next = deferred();
      fetches.push(next);
      let refetched!: Promise<unknown>;
      act(() => {
        refetched = result.current.refetch();
      });

      // The retry leaves the query pending with no error, as the outage banner
      // sees it, before the next rejection arrives.
      await waitFor(() => expect(result.current.isPending).toBe(true));
      expect(result.current.error).toBeNull();

      next.reject(new Error(`attempt ${attempt}`));
      await act(async () => {
        await refetched;
      });
      await waitFor(() =>
        expect(result.current.error?.message).toBe(`attempt ${attempt}`),
      );
    }

    expect(call).toBe(4);
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(expect.any(Error), {
      event: EVENT,
    });
  });

  it("reports again when the query fails after it has recovered", async () => {
    let outcome: "fail" | "ok" = "fail";
    const queryFn = () =>
      outcome === "fail"
        ? Promise.reject(new Error("down"))
        : Promise.resolve("up");
    const { result } = renderHook(() => useReportedQuery(queryFn), {
      wrapper: wrapperFor(new QueryClient()),
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(captureException).toHaveBeenCalledTimes(1);

    outcome = "ok";
    await act(async () => {
      await result.current.refetch();
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(captureException).toHaveBeenCalledTimes(1);

    outcome = "fail";
    await act(async () => {
      await result.current.refetch();
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(captureException).toHaveBeenCalledTimes(2);
  });

  it("reports one event however many observers see the same failure", () => {
    const error = new Error("500");

    reportQueryError(error, EVENT);
    reportQueryError(error, EVENT);
    reportQueryError(error, EVENT);

    expect(captureException).toHaveBeenCalledTimes(1);
  });

  it("does not release a report when the error is missing", () => {
    reportQueryError(new Error("first"), EVENT);
    reportQueryError(null, EVENT);
    reportQueryError(undefined, EVENT);
    reportQueryError(new Error("second"), EVENT);

    expect(captureException).toHaveBeenCalledTimes(1);
  });

  it("keeps queries that share an event name apart when given a query key", () => {
    reportQueryError(new Error("a"), EVENT, `${EVENT}:1`);
    reportQueryError(new Error("b"), EVENT, `${EVENT}:2`);
    reportQueryError(new Error("a again"), EVENT, `${EVENT}:1`);

    expect(captureException).toHaveBeenCalledTimes(2);

    // Recovery of one query leaves the other's report in place.
    clearQueryErrorReport(`${EVENT}:1`);
    reportQueryError(new Error("b again"), EVENT, `${EVENT}:2`);
    expect(captureException).toHaveBeenCalledTimes(2);

    reportQueryError(new Error("a later"), EVENT, `${EVENT}:1`);
    expect(captureException).toHaveBeenCalledTimes(3);
  });

  it("does not report when posthog is not configured", async () => {
    const { env } = await import("~/env");
    const key = env.NEXT_PUBLIC_POSTHOG_KEY;
    (env as { NEXT_PUBLIC_POSTHOG_KEY?: string }).NEXT_PUBLIC_POSTHOG_KEY =
      undefined;
    try {
      reportQueryError(new Error("x"), EVENT);
      expect(captureException).not.toHaveBeenCalled();
    } finally {
      (env as { NEXT_PUBLIC_POSTHOG_KEY?: string }).NEXT_PUBLIC_POSTHOG_KEY =
        key;
    }
  });

  it("tries again on the next failure when the capture itself threw", () => {
    captureException.mockImplementationOnce(() => {
      throw new Error("ingest host blocked");
    });

    expect(() => reportQueryError(new Error("first"), EVENT)).not.toThrow();
    const retry = new Error("retry");
    reportQueryError(retry, EVENT);
    reportQueryError(new Error("later retry"), EVENT);

    expect(captureException).toHaveBeenCalledTimes(2);
    expect(captureException).toHaveBeenLastCalledWith(retry, { event: EVENT });
  });

  it("tries again on the next failure when captureException returns undefined", () => {
    captureException.mockReturnValueOnce(undefined);

    const dropped = new Error("rate limited");
    reportQueryError(dropped, EVENT);
    const retry = new Error("retry");
    reportQueryError(retry, EVENT);
    reportQueryError(new Error("later retry"), EVENT);

    expect(captureException).toHaveBeenCalledTimes(2);
    expect(captureException).toHaveBeenNthCalledWith(1, dropped, {
      event: EVENT,
    });
    expect(captureException).toHaveBeenNthCalledWith(2, retry, {
      event: EVENT,
    });
  });
});
