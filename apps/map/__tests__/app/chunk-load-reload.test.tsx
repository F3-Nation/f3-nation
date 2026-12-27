import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import RouteError from "../../src/app/error";
import GlobalError from "../../src/app/global-error";

const captureExceptionMock = vi.hoisted(() => vi.fn());

vi.mock("posthog-js", () => ({
  default: { captureException: captureExceptionMock },
}));
vi.mock("~/env", () => ({ env: { NEXT_PUBLIC_POSTHOG_KEY: "test-key" } }));
vi.mock("next/font/google", () => ({
  Montserrat: () => ({ variable: "montserrat" }),
}));
vi.mock("geist/font/mono", () => ({ GeistMono: { variable: "geist-mono" } }));

const MINUTE = 60_000;

// Turbopack's runtime sets the name on a plain Error.
function chunkLoadError() {
  const error = new Error(
    "Failed to load chunk /_next/static/chunks/1z9_vwhb10io3.js from module 397014",
  );
  error.name = "ChunkLoadError";
  return error;
}

// Like a real fetch the server never answers: rejects when its signal aborts.
const untilAborted: typeof fetch = (_url, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () =>
      reject(new DOMException("Aborted", "AbortError")),
    );
  });

describe.each([
  ["RouteError", RouteError],
  ["GlobalError", GlobalError],
])("%s with a chunk that failed to load", (_name, Boundary) => {
  const pageUrl = "https://map.example.com/help?back=%2Fmap";
  const reload = vi.fn();
  const retry = vi.fn();
  const fetchMock = vi.fn<typeof fetch>();

  const settle = () => vi.advanceTimersByTimeAsync(0);

  async function failToLoadChunk() {
    const error = chunkLoadError();
    const { unmount } = render(<Boundary error={error} retry={retry} />);
    await settle();
    return { error, unmount };
  }

  function expectReloadFailureReported() {
    expect(captureExceptionMock).toHaveBeenCalledOnce();
    const [reported, properties] = captureExceptionMock.mock.calls[0] as [
      Error,
      Record<string, unknown>,
    ];
    expect(reported.name).toBe("ChunkReloadError");
    expect(reported.message).toBe(
      "A code chunk failed to load again after reloading the page",
    );
    expect(reported.cause).toBeUndefined();
    expect(properties).toEqual({
      chunk_error_message:
        "Failed to load chunk /_next/static/chunks/1z9_vwhb10io3.js from module 397014",
    });
  }

  beforeEach(() => {
    vi.resetAllMocks();
    sessionStorage.clear();
    vi.useFakeTimers({ now: new Date("2026-01-01T12:00:00Z") });
    fetchMock.mockImplementation(() => Promise.resolve(new Response()));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("location", { href: pageUrl, reload });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("reloads once, without reporting, when the server answers", async () => {
    await failToLoadChunk();
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      pageUrl,
      expect.objectContaining({ method: "HEAD", cache: "no-store" }),
    );
    expect(reload).toHaveBeenCalledOnce();
    expect(captureExceptionMock).not.toHaveBeenCalled();
  });

  it("reports a distinct error and keeps the error screen when the reload didn't help", async () => {
    (await failToLoadChunk()).unmount();
    vi.advanceTimersByTime(4 * MINUTE);
    await failToLoadChunk();
    expect(reload).toHaveBeenCalledOnce();
    expectReloadFailureReported();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("reports the failed reload even when the connection has dropped since", async () => {
    (await failToLoadChunk()).unmount();
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await failToLoadChunk();
    expectReloadFailureReported();
  });

  it("reloads again for a later deploy in the same tab", async () => {
    (await failToLoadChunk()).unmount();
    vi.advanceTimersByTime(6 * MINUTE);
    await failToLoadChunk();
    expect(reload).toHaveBeenCalledTimes(2);
    expect(captureExceptionMock).not.toHaveBeenCalled();
  });

  it("reloads when the clock was set back after the last reload", async () => {
    (await failToLoadChunk()).unmount();
    vi.setSystemTime(new Date("2026-01-01T11:00:00Z"));
    (await failToLoadChunk()).unmount();
    expect(reload).toHaveBeenCalledTimes(2);
    expect(captureExceptionMock).not.toHaveBeenCalled();
    await failToLoadChunk();
    expect(reload).toHaveBeenCalledTimes(2);
    expectReloadFailureReported();
  });

  it.each([
    ["can't be reached", () => Promise.reject(new TypeError("Load failed"))],
    [
      "answers with an error",
      () => Promise.resolve(new Response(null, { status: 503 })),
    ],
  ])("reports instead of reloading when the server %s", async (_, answer) => {
    fetchMock.mockImplementation(answer);
    const { error } = await failToLoadChunk();
    expect(reload).not.toHaveBeenCalled();
    expect(captureExceptionMock).toHaveBeenCalledExactlyOnceWith(error);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("reports instead of reloading when the server never answers", async () => {
    fetchMock.mockImplementation(untilAborted);
    const { error } = await failToLoadChunk();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(captureExceptionMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(captureExceptionMock).toHaveBeenCalledExactlyOnceWith(error);
    expect(reload).not.toHaveBeenCalled();
  });

  it("still reloads once the server can be reached again", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Load failed"));
    (await failToLoadChunk()).unmount();
    await failToLoadChunk();
    expect(reload).toHaveBeenCalledOnce();
  });

  it("doesn't reload a page that recovered while the server was being checked", async () => {
    let answer: (response: Response) => void = () => undefined;
    fetchMock.mockImplementation(
      () => new Promise((resolve) => (answer = resolve)),
    );
    (await failToLoadChunk()).unmount();
    answer(new Response());
    await settle();
    expect(reload).not.toHaveBeenCalled();
    expect(captureExceptionMock).not.toHaveBeenCalled();
  });

  it("reports nothing when recovering cancels the server check", async () => {
    fetchMock.mockImplementation(untilAborted);
    (await failToLoadChunk()).unmount();
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(reload).not.toHaveBeenCalled();
    expect(captureExceptionMock).not.toHaveBeenCalled();
  });

  it("reloads once and reports nothing when Strict Mode runs the effect twice", async () => {
    render(
      <StrictMode>
        <Boundary error={chunkLoadError()} retry={retry} />
      </StrictMode>,
    );
    await settle();
    expect(reload).toHaveBeenCalledOnce();
    expect(captureExceptionMock).not.toHaveBeenCalled();
  });

  it.each(["getItem", "setItem"] as const)(
    "reports instead of reloading when sessionStorage.%s throws",
    async (method) => {
      vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new DOMException("denied", "SecurityError");
      });
      const { error } = await failToLoadChunk();
      expect(reload).not.toHaveBeenCalled();
      expect(captureExceptionMock).toHaveBeenCalledExactlyOnceWith(error);
    },
  );

  it("never reloads for any other error", async () => {
    const error = new Error("Failed to load chunk of data");
    render(<Boundary error={error} retry={retry} />);
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(captureExceptionMock).toHaveBeenCalledExactlyOnceWith(error);
  });
});
