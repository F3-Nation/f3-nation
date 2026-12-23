import type { OrgType } from "./types";
import { orgTypeDisplay } from "@acme/shared/app/org-hierarchy";
import { LAYER_TYPES, normalizeOrgType } from "./org-chart";

/** Use stable public URL metadata for URL names, including irregular plurals. */
function toPlural(t: OrgType): string {
  return orgTypeDisplay[t].urlSegment;
}

/** Match navigable public URL names first; also accept singular and legacy plural names. */
function fromPlural(s: string): OrgType | null {
  const namedLayer = LAYER_TYPES.find(
    (type) => orgTypeDisplay[type].urlSegment === s.trim().toLowerCase(),
  );
  if (namedLayer) return namedLayer;
  const value = s.trim().toLowerCase();
  const singular = value.endsWith("s") ? value.slice(0, -1) : value;
  const normalized = normalizeOrgType(singular) ?? normalizeOrgType(value);
  return normalized && LAYER_TYPES.includes(normalized) ? normalized : null;
}

export function readLevelFromUrl(): OrgType | null {
  if (typeof window === "undefined") return null;
  const param = new URLSearchParams(window.location.search).get("level");
  if (!param) return null;
  return fromPlural(param);
}

export function readOrgIdFromUrl(): number | null {
  if (typeof window === "undefined") return null;
  const param = new URLSearchParams(window.location.search).get("org");
  if (!param) return null;
  const id = Number(param);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/**
 * Save the Map's level and org. A saved viewport (?at=) is kept: the map
 * rewrites it after its next move, and a refresh before then still restores.
 */
export function writeUrlState(level: OrgType, orgId: number | null): void {
  const at = new URLSearchParams(window.location.search).get("at");
  const params = new URLSearchParams();
  // Layers are ordered leaf → root; omit the configured broadest layer.
  if (level !== LAYER_TYPES[LAYER_TYPES.length - 1]) {
    params.set("level", toPlural(level));
  }
  if (orgId != null) params.set("org", String(orgId));
  if (at != null) params.set("at", at);
  const qs = params.toString();
  window.history.replaceState(null, "", qs ? queryWithCommas(params) : "./");
}

/** A query string with literal commas: they read better than %2C in a link. */
function queryWithCommas(params: URLSearchParams): string {
  return `?${params.toString().replace(/%2C/g, ",")}`;
}

// ── Map viewport (?at=lat,lng,zoom) ─────────────────────────────────────────

export interface MapViewport {
  lat: number;
  lng: number;
  zoom: number;
}

/** The saved map center and zoom, or null when absent or out of range. */
export function readViewportFromUrl(): MapViewport | null {
  if (typeof window === "undefined") return null;
  const param = new URLSearchParams(window.location.search).get("at");
  if (!param) return null;
  const parts = param.split(",");
  if (parts.length !== 3 || parts.some((p) => p.trim() === "")) return null;
  const [lat, lng, zoom] = parts.map(Number) as [number, number, number];
  if (![lat, lng, zoom].every(Number.isFinite)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (zoom < 2 || zoom > 20) return null;
  return { lat, lng, zoom };
}

/** Save the map center and zoom, keeping the org/level already in the URL. */
export function writeViewportToUrl({ lat, lng, zoom }: MapViewport): void {
  const params = new URLSearchParams(window.location.search);
  const round = (n: number) => Number(n.toFixed(5));
  params.set("at", `${round(lat)},${round(lng)},${round(zoom)}`);
  window.history.replaceState(null, "", queryWithCommas(params));
}

/** Point the Map at one org (or Nation), with its default level and fit. */
export function writeMapFocusUrl(orgId: number | null): void {
  window.history.replaceState(null, "", orgId == null ? "./" : `?org=${orgId}`);
}

// ── View and Table filters (?view=table&orgs=1,2,3) ──────────────────────────

export type DirectoryView = "map" | "table";

export function readViewFromUrl(): DirectoryView {
  if (typeof window === "undefined") return "map";
  const view = new URLSearchParams(window.location.search).get("view");
  return view === "table" ? "table" : "map";
}

/** Ids are 32-bit database serials; anything larger can't name a record. */
const MAX_ID = 2_147_483_647;

function readIdList(name: string): number[] {
  if (typeof window === "undefined") return [];
  const param = new URLSearchParams(window.location.search).get(name);
  if (!param) return [];
  const ids = param
    .split(",")
    .map(Number)
    .filter((id) => Number.isSafeInteger(id) && id > 0 && id <= MAX_ID);
  return [...new Set(ids)];
}

/** The Table's checked org ids; invalid entries are dropped. */
export function readTableOrgIdsFromUrl(): number[] {
  return readIdList("orgs");
}

/** The Table's Positions and Roles checkboxes and filters. */
export interface TableUrlOptions {
  showPositions: boolean;
  positionIds: readonly number[];
  showOpen: boolean;
  showRoles: boolean;
  /** Roles at a level, e.g. "region.admin". */
  roleKeys: readonly string[];
  showOpenRoles: boolean;
  showNearestRoles: boolean;
}

const DEFAULT_URL_OPTIONS: TableUrlOptions = {
  showPositions: true,
  positionIds: [],
  showOpen: false,
  showRoles: true,
  roleKeys: [],
  showOpenRoles: false,
  showNearestRoles: false,
};

/**
 * The Table's Positions and Roles settings: `hide=positions,roles` turns off
 * either default-on checkbox, `positions` and `roles` list the checked ones,
 * and `open=1` / `openRoles=1` / `nearest=1` turn on the show-more
 * checkboxes.
 */
export function readTableOptionsFromUrl(): TableUrlOptions {
  if (typeof window === "undefined") return DEFAULT_URL_OPTIONS;
  const params = new URLSearchParams(window.location.search);
  const hidden = new Set((params.get("hide") ?? "").split(","));
  const roleKeys = [
    ...new Set(
      (params.get("roles") ?? "")
        .split(",")
        .filter((k) => /^[a-z]+\.[a-z]+$/.test(k)),
    ),
  ];
  return {
    showPositions: !hidden.has("positions"),
    positionIds: readIdList("positions"),
    showOpen: params.get("open") === "1",
    showRoles: !hidden.has("roles"),
    roleKeys,
    showOpenRoles: params.get("openRoles") === "1",
    showNearestRoles: params.get("nearest") === "1",
  };
}

/**
 * Save the Table view, its checked orgs, and its Positions and Roles settings
 * (replacing any Map state).
 */
export function writeTableUrlState(
  orgIds: readonly number[],
  {
    showPositions,
    positionIds,
    showOpen,
    showRoles,
    roleKeys,
    showOpenRoles,
    showNearestRoles,
  }: TableUrlOptions = DEFAULT_URL_OPTIONS,
): void {
  const params = new URLSearchParams({ view: "table" });
  if (orgIds.length > 0) params.set("orgs", orgIds.join(","));
  const hidden = [
    ...(showPositions ? [] : ["positions"]),
    ...(showRoles ? [] : ["roles"]),
  ];
  if (hidden.length > 0) params.set("hide", hidden.join(","));
  if (positionIds.length > 0) params.set("positions", positionIds.join(","));
  if (showOpen) params.set("open", "1");
  if (roleKeys.length > 0) params.set("roles", roleKeys.join(","));
  if (showOpenRoles) params.set("openRoles", "1");
  if (showNearestRoles) params.set("nearest", "1");
  window.history.replaceState(null, "", queryWithCommas(params));
}
