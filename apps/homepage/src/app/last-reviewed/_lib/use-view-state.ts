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
// The static export prerenders the default view; the browser then reads the
// URL's view after hydration.
const getServerSearch = () => "";

/** The view in the URL, and a setter that writes a new view back to it. */
export function useViewState(): [ViewState, (next: ViewState) => void] {
  const search = useSyncExternalStore(subscribe, getSearch, getServerSearch);
  const view = useMemo(() => parseViewState(search), [search]);
  const setView = useCallback((next: ViewState) => {
    const query = viewStateQuery(next);
    window.history.replaceState(null, "", query || window.location.pathname);
    window.dispatchEvent(new Event(VIEW_CHANGE_EVENT));
  }, []);
  return [view, setView];
}
