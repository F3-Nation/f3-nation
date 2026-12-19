"use client";

import { useCallback, useRef, useState } from "react";
import dynamic from "next/dynamic";

import type { TableOptions } from "../_lib/leadership-table";
import type { DirectoryView } from "../_lib/url-state";
import {
  readOrgIdFromUrl,
  readTableOptionsFromUrl,
  readTableOrgIdsFromUrl,
  readViewFromUrl,
  writeMapFocusUrl,
  writeTableUrlState,
} from "../_lib/url-state";
import { DirectorySpinner } from "./directory-spinner";
import { OrgTable } from "./org-table";
import { ViewSwitcher } from "./view-switcher";

// Leaflet touches `window` on import, so the map loads client-side only.
const OrgMap = dynamic(() => import("./org-map"), {
  ssr: false,
  loading: () => <DirectorySpinner />,
});

/**
 * Hosts the Map (default) and Table views behind one switcher. The URL holds
 * each view's state, so a refresh reopens the same view and selections, and
 * switching carries the selection across: Map → Table checks the Map's org in
 * the filters; Table → Map opens the org chosen by `mapFocusOrgId`.
 */
export function OrgDirectory() {
  const [view, setView] = useState<DirectoryView>(readViewFromUrl);
  // The Table's ids to check on load: from the URL, or from the Map on switch.
  const [tableOrgIds, setTableOrgIds] = useState(readTableOrgIdsFromUrl);
  // The Table's Position and Role filters and pinned checkboxes: from the URL at
  // load, then kept current by the Table so a trip to the Map keeps them.
  const [initialOptions] = useState(readTableOptionsFromUrl);
  const tableOptionsRef = useRef<TableOptions>(initialOptions);
  const [tableOptions, setTableOptions] =
    useState<TableOptions>(initialOptions);
  const rememberOptions = useCallback((options: TableOptions) => {
    tableOptionsRef.current = options;
  }, []);
  // Where the Map should open when leaving the Table; kept current by it.
  const mapFocusRef = useRef<number | null>(null);
  // The Map's chosen org, reported by it. Not read from the URL when
  // switching, because hovering a region rewrites the URL's org.
  // Starts as the URL's org at page load (what the Map opens on).
  const [orgAtLoad] = useState(readOrgIdFromUrl);
  const mapSelectionRef = useRef<number | null>(orgAtLoad);

  function changeView(next: DirectoryView) {
    if (next === "table") {
      const orgId = mapSelectionRef.current;
      const ids = orgId == null ? [] : [orgId];
      // Start from the Map's org, so leaving before the Table publishes a
      // focus (still loading, or failed) returns there, not to an older visit.
      mapFocusRef.current = orgId;
      writeTableUrlState(ids, tableOptionsRef.current);
      setTableOrgIds(ids);
      setTableOptions(tableOptionsRef.current);
    } else {
      writeMapFocusUrl(mapFocusRef.current);
      // The Map reports again once it loads; until then this is its org.
      mapSelectionRef.current = mapFocusRef.current;
    }
    setView(next);
  }

  const switcher = <ViewSwitcher view={view} onChange={changeView} />;
  return view === "map" ? (
    <OrgMap
      viewSwitcher={switcher}
      onSelectionChange={(orgId) => {
        mapSelectionRef.current = orgId;
      }}
    />
  ) : (
    <OrgTable
      viewSwitcher={switcher}
      initialOrgIds={tableOrgIds}
      initialTableOptions={tableOptions}
      onTableOptionsChange={rememberOptions}
      onMapFocusChange={(orgId) => {
        mapFocusRef.current = orgId;
      }}
    />
  );
}
