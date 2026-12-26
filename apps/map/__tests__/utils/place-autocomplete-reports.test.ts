import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as PlaceAutocomplete from "~/utils/place-autocomplete";

const { captureException, env } = vi.hoisted(() => {
  const env: { NEXT_PUBLIC_POSTHOG_KEY?: string } = {};
  return { captureException: vi.fn(), env };
});

vi.mock("posthog-js", () => ({ default: { captureException } }));
vi.mock("~/env", () => ({ env }));
vi.mock("~/utils/runtime-config", () => ({
  getGoogleApiKey: () => "test-key",
}));

const FAILED = {
  event: "map.places_lookup.failed",
  places_lookup_suppressed: 0,
};
const TIMED_OUT = {
  event: "map.places_lookup.timed_out",
  places_lookup_suppressed: 0,
};

const offline = () => Promise.reject(new TypeError("Failed to fetch"));
const status = (code: number) => () =>
  Promise.resolve({ ok: false, status: code });
const unreadable = (message: string) => () =>
  Promise.resolve({
    ok: true,
    json: () => Promise.reject(new SyntaxError(message)),
  });

describe("place lookup failure reports", () => {
  let debouncedPlacesAutocomplete: typeof PlaceAutocomplete.debouncedPlacesAutocomplete;
  let lookUp: (respond: () => Promise<unknown>) => Promise<unknown>;

  beforeEach(async () => {
    vi.useFakeTimers();
    // PostHog returns the event it captured, or undefined if it captured none.
    captureException.mockReset().mockReturnValue({});
    env.NEXT_PUBLIC_POSTHOG_KEY = "phc_test";
    // The module remembers what it reported, so each test loads a fresh copy.
    vi.resetModules();
    ({ debouncedPlacesAutocomplete } =
      await import("~/utils/place-autocomplete"));
    lookUp = async (respond) => {
      vi.stubGlobal("fetch", vi.fn(respond));
      const callback = vi.fn();
      debouncedPlacesAutocomplete("bos", { lat: 0, lng: 0 }, 10, callback);
      await vi.advanceTimersByTimeAsync(300);
      expect(callback).toHaveBeenCalledOnce();
      return callback.mock.calls[0]?.[0] as unknown;
    };
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("reports a request that can't reach Google", async () => {
    await lookUp(offline);

    expect(captureException).toHaveBeenCalledExactlyOnceWith(
      new TypeError("Failed to fetch"),
      FAILED,
    );
  });

  it("reports the status Google answered with", async () => {
    await lookUp(status(403));

    expect(captureException).toHaveBeenCalledExactlyOnceWith(
      new Error("Places Autocomplete API error: 403"),
      FAILED,
    );
  });

  // Browsers disagree on the error: Safari throws AbortError.
  it.each(["TimeoutError", "AbortError"])(
    "reports a timeout that throws %s under its own event",
    async (name) => {
      vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(), ms);
        return controller.signal;
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(
          (_url: string, { signal }: { signal: AbortSignal }) =>
            new Promise((_resolve, reject) => {
              signal.addEventListener("abort", () =>
                reject(new DOMException("too slow", name)),
              );
            }),
        ),
      );
      const callback = vi.fn();
      debouncedPlacesAutocomplete("bos", { lat: 0, lng: 0 }, 10, callback);

      await vi.advanceTimersByTimeAsync(300 + 9_999);
      expect(captureException).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(callback).toHaveBeenCalledExactlyOnceWith([]);
      expect(captureException).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ name }),
        TIMED_OUT,
      );
    },
  );

  it("reports nothing when the lookup works", async () => {
    await lookUp(() =>
      Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
    );

    expect(captureException).not.toHaveBeenCalled();
  });

  it("reports each cause at most once a minute, with the repeats it dropped", async () => {
    await lookUp(status(500));
    await lookUp(status(500));
    expect(captureException).toHaveBeenCalledTimes(1);

    await lookUp(status(403));
    expect(captureException).toHaveBeenCalledTimes(2);
    expect(captureException).toHaveBeenLastCalledWith(
      expect.any(Error),
      FAILED,
    );

    await vi.advanceTimersByTimeAsync(60_000);
    await lookUp(status(500));
    expect(captureException).toHaveBeenCalledTimes(3);
    expect(captureException).toHaveBeenLastCalledWith(expect.any(Error), {
      ...FAILED,
      places_lookup_suppressed: 1,
    });

    await vi.advanceTimersByTimeAsync(60_000);
    await lookUp(status(500));
    expect(captureException).toHaveBeenCalledTimes(4);
    expect(captureException).toHaveBeenLastCalledWith(
      expect.any(Error),
      FAILED,
    );
  });

  it("doesn't count failures while the page is hidden as repeats", async () => {
    await lookUp(status(500));
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    await lookUp(status(500));
    visibility.mockRestore();

    await vi.advanceTimersByTimeAsync(60_000);
    await lookUp(status(500));
    expect(captureException).toHaveBeenCalledTimes(2);
    expect(captureException).toHaveBeenLastCalledWith(
      expect.any(Error),
      FAILED,
    );
  });

  it.each([
    ["PostHog did not capture", () => undefined],
    [
      "captureException threw",
      () => {
        throw new Error("blocked");
      },
    ],
  ])(
    "counts a report %s, and keeps the dropped repeats",
    async (_name, send) => {
      await lookUp(status(500));
      await lookUp(status(500));

      captureException.mockImplementationOnce(send);
      await vi.advanceTimersByTimeAsync(60_000);
      await lookUp(status(500));
      expect(captureException).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(60_000);
      await lookUp(status(500));
      expect(captureException).toHaveBeenCalledTimes(3);
      expect(captureException).toHaveBeenLastCalledWith(expect.any(Error), {
        ...FAILED,
        places_lookup_suppressed: 2,
      });
    },
  );

  it("keeps the one-minute limit when the system clock changes", async () => {
    await lookUp(status(500));

    vi.setSystemTime(Date.now() + 3_600_000);
    await lookUp(status(500));
    expect(captureException).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() - 7_200_000);
    await vi.advanceTimersByTimeAsync(60_000);
    await lookUp(status(500));
    expect(captureException).toHaveBeenCalledTimes(2);
  });

  it("reports unreadable answers as one cause, without quoting them", async () => {
    // Browsers quote the answer in the message, and it can hold an address.
    await lookUp(
      unreadable(
        `Unexpected token 'E', ...{"text": Elm Street"... is not valid JSON`,
      ),
    );
    await lookUp(
      unreadable(
        `Unexpected token 'O', ...{"text": Oak Avenue"... is not valid JSON`,
      ),
    );

    expect(captureException).toHaveBeenCalledExactlyOnceWith(
      new SyntaxError("Places Autocomplete API answer is not valid JSON"),
      FAILED,
    );
  });

  it("still answers the search in a browser without AbortSignal.timeout", async () => {
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      throw new TypeError("AbortSignal.timeout is not a function");
    });

    expect(await lookUp(status(200))).toEqual([]);
    expect(captureException).toHaveBeenCalledExactlyOnceWith(
      expect.any(TypeError),
      FAILED,
    );
  });

  it.each([
    [
      "the page is hidden",
      () =>
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden"),
    ],
    [
      "the browser is offline",
      () => vi.spyOn(navigator, "onLine", "get").mockReturnValue(false),
    ],
    [
      "PostHog has no key",
      () => {
        env.NEXT_PUBLIC_POSTHOG_KEY = undefined;
      },
    ],
  ])("reports nothing when %s", async (_name, arrange) => {
    arrange();

    expect(await lookUp(status(500))).toEqual([]);
    expect(captureException).not.toHaveBeenCalled();
  });

  it("still answers the search when reporting throws", async () => {
    captureException.mockImplementation(() => {
      throw new Error("blocked");
    });

    expect(await lookUp(status(500))).toEqual([]);
    expect(captureException).toHaveBeenCalledOnce();
  });
});
