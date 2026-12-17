import { useCallback, useMemo, useSyncExternalStore } from "react";

import type { ViewState } from "./url-state";
import { parseViewState, viewStateQuery } from "./url-state";

// history.replaceState fires no event, so writes announce themselves with this
// one; popstate covers the browser's back and forward buttons.
const VIEW_CHANGE_EVENT = "last-reviewed:view-change";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("popstate", onChange);
  window.addEventListener(VIEW_CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener(VIEW_CHANGE_EVENT, onChange);
  };
}

const getSearch = () => window.location.search;
// The static export prerenders with no URL; null tells the page the URL hasn't
// been read yet, so it doesn't fetch a default view it's about to replace.
const getServerSearch = () => null;

/**
 * The view in the URL (null until the browser has read it), and a setter that
 * writes a new view back to the URL.
 */
export function useViewState(): [ViewState | null, (next: ViewState) => void] {
  const search = useSyncExternalStore<string | null>(
    subscribe,
    getSearch,
    getServerSearch,
  );
  const view = useMemo(
    () => (search == null ? null : parseViewState(search)),
    [search],
  );
  const setView = useCallback((next: ViewState) => {
    const query = viewStateQuery(next);
    window.history.replaceState(null, "", query || window.location.pathname);
    window.dispatchEvent(new Event(VIEW_CHANGE_EVENT));
  }, []);
  return [view, setView];
}
