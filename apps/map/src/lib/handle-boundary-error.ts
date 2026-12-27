import { reportClientError } from "~/lib/report-client-error";

const RELOADED_AT_KEY = "chunk-error-reloaded-at";

// A chunk that fails within this window of a reload counts as a reload that
// didn't help. After it, the tab may reload again, so one left open across
// several deploys recovers from each of them.
const RELOAD_WINDOW_MS = 5 * 60 * 1000;

const SERVER_CHECK_TIMEOUT_MS = 10_000;

// The page stays usable until the new one arrives. A chunk error in that gap
// says nothing about whether the reload helped.
let reloading = false;

/**
 * Handles an error caught by one of the map's error boundaries: reports it,
 * or reloads the page when that is likely to fix it. Returns a cleanup for
 * the boundary's effect, so a page that recovers first isn't reloaded.
 *
 * A tab left open across a deploy can ask for a code chunk that no longer
 * exists, and reloading gets the current build. A chunk error that leads to a
 * reload isn't reported, since an event captured just before the page reloads
 * may never arrive. If a chunk fails again soon after, that is reported as
 * its own error and the error screen stays up.
 */
export function handleBoundaryError(error: unknown): () => void {
  const controller = new AbortController();
  if (error instanceof Error && error.name === "ChunkLoadError") {
    void recoverFromChunkError(error, controller.signal);
  } else {
    reportClientError(error);
  }
  return () => controller.abort();
}

async function recoverFromChunkError(error: Error, signal: AbortSignal) {
  if (reloading) return;
  const serverCheck = new AbortController();
  const cancelServerCheck = () => serverCheck.abort();
  signal.addEventListener("abort", cancelServerCheck);
  const timeout = setTimeout(cancelServerCheck, SERVER_CHECK_TIMEOUT_MS);
  let reloadSkipped: string;
  try {
    const reloadedAt = Number(sessionStorage.getItem(RELOADED_AT_KEY));
    const sinceReload = Date.now() - reloadedAt;
    // Negative when the device's clock was set back after the reload.
    if (sinceReload >= 0 && sinceReload < RELOAD_WINDOW_MS) {
      reportFailedReload(error);
      return;
    }

    // A chunk also fails to load on a bad connection, where reloading would
    // replace the error screen and its "Try again" with the browser's own
    // error page. navigator.onLine stays true on a weak signal, so ask the
    // server.
    const response = await fetch(window.location.href, {
      method: "HEAD",
      cache: "no-store",
      signal: serverCheck.signal,
    });
    if (signal.aborted) return;
    if (response.ok) {
      sessionStorage.setItem(RELOADED_AT_KEY, String(Date.now()));
      reloading = true;
      window.location.reload();
      return;
    }
    reloadSkipped = `HTTP ${response.status}`;
  } catch (checkError) {
    // The server can't be reached, or storage is blocked and nothing would
    // stop the page from reloading forever.
    if (signal.aborted) return;
    reloadSkipped =
      checkError instanceof Error ? checkError.name : String(checkError);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", cancelServerCheck);
  }
  reportClientError(error, { reload_skipped: reloadSkipped });
}

function reportFailedReload(error: Error) {
  // A new error rather than `error` or one that has it as its cause, so
  // PostHog doesn't group it with chunk errors that never caused a reload.
  const reloadError = new Error(
    "A code chunk failed to load again after reloading the page",
  );
  reloadError.name = "ChunkReloadError";
  reportClientError(reloadError, { chunk_error_message: error.message });
}
