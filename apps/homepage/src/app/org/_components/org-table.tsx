"use client";

import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { captureException } from "@acme/observability/browser";
import { orgTypeDisplay } from "@acme/shared/app/org-hierarchy";

import type {
  LayerFilters,
  LeaderRow,
  TableOptions,
  SortColumn,
  SortState,
} from "../_lib/leadership-table";
import type { LeadershipData } from "../_lib/api";
import type {
  AoSearchResult,
  LeaderEntry,
  Org,
  OrgType,
  PositionDef,
} from "../_lib/types";
import { fetchLeadership, fetchLeadershipAos, fetchOrgById } from "../_lib/api";
import { fuzzyScore } from "../_lib/geo-utils";
import {
  downloadCsv,
  leadershipCsv,
  leadershipCsvFilename,
  NO_PAX_LISTED,
} from "../_lib/leadership-csv";
import {
  ancestors,
  buildRows,
  checkedOrgIds,
  checkOrg,
  clearLayerFilter,
  filterRows,
  filtersFromOrgIds,
  getLayerOptions,
  getFilterLayers,
  getPresentTypes,
  DEFAULT_TABLE_OPTIONS,
  isLeaderRow,
  isNearestRoleRow,
  isOpenRow,
  mapFocusOrgId,
  nextSort,
  positionOptionGroups,
  roleKey,
  roleOptionGroups,
  TABLE_ROLES,
  sortRows,
  toggleLayerFilter,
} from "../_lib/leadership-table";
import {
  PHONE_PORTRAIT_MEDIA_QUERY,
  useMediaQuery,
} from "../_lib/use-media-query";
import { writeTableUrlState } from "../_lib/url-state";
import { FilterMultiSelect } from "./filter-multi-select";
import {
  Avatar,
  EmptyAvatar,
  EmptyLabel,
  KindTag,
  ViaNote,
} from "./leader-parts";
import { OrgAccordion } from "./org-accordion";
import { DEFAULT_PAGE_SIZE, TablePagination } from "./table-pagination";
import { SearchBox } from "./search-box";

const COLUMNS: { column: SortColumn; label: string }[] = [
  { column: "org", label: "Org" },
  { column: "pax", label: "PAX" },
  { column: "title", label: "Position/Role" },
];

interface TableData {
  orgById: Map<number, Org>;
  /** Layers with an org filter (navigable layers, then AO), broadest first. */
  layers: OrgType[];
  /** Every level with rows (Nation to AO), broadest first. */
  types: OrgType[];
  positions: PositionDef[];
  rows: LeaderRow[];
}

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "loaded"; base: LeadershipData };

/** `set` without `ids` (the same set when it has none of them). */
function withoutIds(
  set: ReadonlySet<number>,
  ids: readonly number[],
): ReadonlySet<number> {
  if (!ids.some((id) => set.has(id))) return set;
  return new Set([...set].filter((id) => !ids.includes(id)));
}

/**
 * Split one AO response by region, so each region's AOs (their positions and
 * leaders included) can be shown or left out on their own.
 */
function splitByRegion(
  regionIds: readonly number[],
  { orgs, positions, leaders }: LeadershipData,
): Map<number, LeadershipData> {
  const regionOf = new Map(orgs.map((o) => [o.id, o.parentId]));
  return new Map(
    regionIds.map((regionId) => {
      const mine = (orgId: number | null) =>
        orgId === regionId ||
        (orgId != null && regionOf.get(orgId) === regionId);
      return [
        regionId,
        {
          orgs: orgs.filter((o) => o.parentId === regionId),
          positions: positions.filter((p) => p.orgId == null || mine(p.orgId)),
          leaders: leaders.filter((l) => mine(l.orgId)),
        },
      ];
    }),
  );
}

/** The base data plus the AOs of `regionIds` that have loaded. */
function mergeData(
  base: LeadershipData,
  aoByRegion: ReadonlyMap<number, LeadershipData>,
  regionIds: readonly number[],
): TableData {
  const orgs = [...base.orgs];
  const positions = new Map(base.positions.map((p) => [p.id, p]));
  const leaders: LeaderEntry[] = [...base.leaders];
  for (const id of regionIds) {
    const ao = aoByRegion.get(id);
    if (!ao) continue;
    orgs.push(...ao.orgs);
    for (const p of ao.positions) positions.set(p.id, p);
    leaders.push(...ao.leaders);
  }
  // Every active org, not just those with locations (the map's chart), so
  // leaders at orgs nobody meets at yet are still listed.
  const orgById = new Map(orgs.map((org) => [org.id, org]));
  return {
    orgById,
    layers: getFilterLayers(orgById),
    types: getPresentTypes(orgById),
    positions: [...positions.values()],
    rows: buildRows(leaders, orgById),
  };
}

function OrgName({ org }: { org: Org }) {
  return (
    <>
      {org.name}{" "}
      <span className="text-muted-foreground">
        ({orgTypeDisplay[org.orgType].label})
      </span>
    </>
  );
}

/** "↖": this org rolls up to the nearest `role` at the org after it. */
function RollUpArrow({ role }: { role: string }) {
  const text = `Rolls up to the nearest ${role}`;
  return (
    <span title={text} className="mr-1.5 text-muted-foreground">
      <span aria-hidden="true">↖</span>
      <span className="sr-only">{text}: </span>
    </span>
  );
}

/**
 * The Org cell. A nearest role holder's row shows the org in view (the one
 * sorting by Org uses), then the holder's own org (`rollsUpTo`) on a second
 * line.
 */
function OrgCell({
  org,
  rollsUpTo,
}: {
  org: Org;
  rollsUpTo?: { org: Org; role: string };
}) {
  return (
    <td className="px-4 py-2 whitespace-nowrap">
      <OrgName org={org} />
      {rollsUpTo && (
        <span data-rolls-up-to="" className="mt-0.5 block text-sm">
          <RollUpArrow role={rollsUpTo.role} />
          <OrgName org={rollsUpTo.org} />
        </span>
      )}
    </td>
  );
}

interface OrgTableProps {
  viewSwitcher?: ReactNode;
  /** Orgs to check once the data loads (from the URL or the Map). */
  initialOrgIds?: readonly number[];
  /** Told the org the Map should open on whenever the filters change. */
  onMapFocusChange?: (orgId: number | null) => void;
  /** The Position and Role filters and their pinned checkboxes to start with. */
  initialTableOptions?: TableOptions;
  /** Told the Position and Role filters and their pinned checkboxes whenever they change. */
  onTableOptionsChange?: (options: TableOptions) => void;
}

const levelLabel = (t: OrgType) => orgTypeDisplay[t].label;

/** The checkboxes pinned in the Position and Role filters. */
const PINNED_OPTIONS = [
  "showPositions",
  "showOpen",
  "showRoles",
  "showOpenRoles",
  "showNearestRoles",
] as const;

/** The filter layers the Map and search use: all but AO. */
const mapLayers = (layers: readonly OrgType[]): OrgType[] =>
  layers.filter((t) => t !== "ao");

/** At most this many AO ids from one link are looked up to find their region. */
export const MAX_AO_LOOKUPS = 5;

/**
 * Resolve a linked AO's parent region, so a link can omit the region without
 * losing the AO: the region (from the base data), "missing" when the id isn't
 * an AO in a listed region, or "failed" when the lookup itself failed (worth
 * retrying).
 */
async function lookUpAoRegion(
  id: number,
  orgById: ReadonlyMap<number, Org>,
): Promise<Org | "missing" | "failed"> {
  try {
    const detail = await fetchOrgById(id);
    if (detail.orgType !== "ao") return "missing";
    // An API older than `parentId` can't say: keep the id for a retry.
    if (detail.parentId === undefined) return "failed";
    if (detail.parentId === null) return "missing";
    const region = orgById.get(detail.parentId);
    return region?.orgType === "region" ? region : "missing";
  } catch (err) {
    // A 404 is a link to an AO that doesn't exist (or is inactive).
    if (err instanceof Error && err.message.startsWith("API 404")) {
      return "missing";
    }
    captureException(err, { aoId: id });
    return "failed";
  }
}

const withIds = (set: ReadonlySet<number>, ids: readonly number[]) =>
  new Set([...set, ...ids]);

export function OrgTable({
  viewSwitcher,
  initialOrgIds = [],
  onMapFocusChange,
  initialTableOptions = DEFAULT_TABLE_OPTIONS,
  onTableOptionsChange,
}: OrgTableProps) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [filters, setFilters] = useState<LayerFilters>({});
  const [options, setOptions] = useState<TableOptions>(initialTableOptions);
  const [sort, setSort] = useState<SortState | null>(null);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [pageIndex, setPageIndex] = useState(0);
  // Portrait phones get an accordion of orgs instead of the table.
  const phonePortrait = useMediaQuery(PHONE_PORTRAIT_MEDIA_QUERY);

  // AOs load per region, only once a region is checked.
  const [aoByRegion, setAoByRegion] = useState<
    ReadonlyMap<number, LeadershipData>
  >(new Map());
  // Regions whose AOs failed to load; checking one again retries it.
  const [aoFailed, setAoFailed] = useState<ReadonlySet<number>>(new Set());
  // Regions asked for (loaded or loading), and AOs to check once theirs load:
  // AO id → its region (a search pick), or null (from the URL).
  const aoRequestedRef = useRef(new Set<number>());
  const pendingAoIdsRef = useRef(new Map<number, number | null>());
  // Bumped to retry a failed region the visitor asks for again.
  const [aoRetry, setAoRetry] = useState(0);
  // Link AO ids already looked up to find their region; those still being
  // looked up, and those whose lookup failed (both kept in the URL, so a
  // refresh retries them); and orgs the visitor unchecked (at any level),
  // which a lookup must not check again.
  const aoLookedUpRef = useRef(new Set<number>());
  const [aoLookingUp, setAoLookingUp] = useState<ReadonlySet<number>>(
    new Set(),
  );
  const [aoLookupFailed, setAoLookupFailed] = useState<ReadonlySet<number>>(
    new Set(),
  );
  // Mirrors aoLookingUp at once, for the URL write in the same render pass.
  const aoLookingUpRef = useRef(new Set<number>());
  const uncheckedOrgsRef = useRef(new Set<number>());
  const prevCheckedOrgsRef = useRef<ReadonlySet<number>>(new Set());

  useEffect(() => {
    let cancelled = false;
    fetchLeadership()
      .then((base) => {
        if (cancelled) return;
        const orgById = new Map(base.orgs.map((org) => [org.id, org]));
        // AOs aren't in the base data: check them once their regions load.
        for (const id of initialOrgIds) {
          if (!orgById.has(id)) pendingAoIdsRef.current.set(id, null);
        }
        setFilters(
          filtersFromOrgIds(initialOrgIds, getFilterLayers(orgById), orgById),
        );
        setState({ status: "loaded", base });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setState({
          status: "error",
          message: err instanceof Error ? err.message : String(err),
        });
      });
    return () => {
      cancelled = true;
    };
    // Load once; later initialOrgIds come with a remount (a view switch).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const base = state.status === "loaded" ? state.base : null;
  const regionIds = filters.region;
  const checkedRegionIds = useMemo(() => regionIds ?? [], [regionIds]);

  // Fetch the AOs of newly checked regions, then check any pending AOs.
  useEffect(() => {
    if (!base) return;
    const missing = checkedRegionIds.filter(
      (id) => !aoRequestedRef.current.has(id),
    );
    if (missing.length === 0) return;
    for (const id of missing) aoRequestedRef.current.add(id);
    setAoFailed((cur) => withoutIds(cur, missing));
    fetchLeadershipAos(missing)
      .then((aos) => {
        setAoByRegion(
          (cur) => new Map([...cur, ...splitByRegion(missing, aos)]),
        );
        const found = aos.orgs.filter((o) => pendingAoIdsRef.current.has(o.id));
        if (found.length === 0) return;
        for (const o of found) pendingAoIdsRef.current.delete(o.id);
        // A link AO whose own lookup failed, or is still running, is restored
        // all the same: that lookup no longer holds up loading or CSV.
        const foundIds = found.map((o) => o.id);
        setAoLookupFailed((cur) => withoutIds(cur, foundIds));
        for (const id of foundIds) aoLookingUpRef.current.delete(id);
        setAoLookingUp((cur) => withoutIds(cur, foundIds));
        const orgById = new Map(
          [...base.orgs, ...aos.orgs].map((o) => [o.id, o]),
        );
        const layers = getFilterLayers(orgById);
        // Only while the AO's region is still checked: unchecking it, or
        // Clear filters, while it loaded drops the pick.
        setFilters((f) =>
          found
            .filter((o) => o.parentId != null && f.region?.includes(o.parentId))
            .reduce((acc, o) => checkOrg(acc, o, layers, orgById), f),
        );
      })
      .catch((err: unknown) => {
        captureException(err, { regionIds: missing });
        // Let a later check of these regions try again.
        for (const id of missing) aoRequestedRef.current.delete(id);
        setAoFailed((cur) => new Set([...cur, ...missing]));
      });
  }, [base, checkedRegionIds, aoRetry]);

  // A search pick whose region is unchecked before its AOs load is dropped.
  useEffect(() => {
    for (const [id, regionId] of pendingAoIdsRef.current) {
      if (regionId != null && !checkedRegionIds.includes(regionId)) {
        pendingAoIdsRef.current.delete(id);
      }
    }
  }, [checkedRegionIds]);

  // Orgs the visitor unchecks, at any level (one by one or with a filter's
  // Clear), are remembered until checked again, so a link AO's region lookup
  // doesn't check that region, or an org above it, again.
  useEffect(() => {
    const checked = new Set(Object.values(filters).flat());
    for (const id of prevCheckedOrgsRef.current) {
      if (!checked.has(id)) uncheckedOrgsRef.current.add(id);
    }
    for (const id of checked) uncheckedOrgsRef.current.delete(id);
    prevCheckedOrgsRef.current = checked;
  }, [filters]);

  const data = useMemo(
    () => (base ? mergeData(base, aoByRegion, checkedRegionIds) : null),
    [base, aoByRegion, checkedRegionIds],
  );
  // Checked regions whose AOs aren't in yet: loading, or failed.
  const aoUnloaded = checkedRegionIds.filter((id) => !aoByRegion.has(id));
  const aoError = aoUnloaded.some((id) => aoFailed.has(id));
  const aoLoading =
    (!!base && aoUnloaded.some((id) => !aoFailed.has(id))) ||
    aoLookingUp.size > 0;
  const aoResolved = aoUnloaded.length === 0;

  // Resolve missing parent regions so the per-region AO load can restore an
  // AO-only link: a link AO id that no checked region's AOs hold gets its
  // region looked up and checked, and that region's AO load checks the AO.
  // Drop an id that isn't an AO in a listed region, or whose region the
  // visitor unchecked; keep one whose lookup failed, so a refresh retries it.
  useEffect(() => {
    if (!base || !aoResolved) return;
    const ids = [...pendingAoIdsRef.current]
      .filter(
        ([id, regionId]) => regionId == null && !aoLookedUpRef.current.has(id),
      )
      .map(([id]) => id);
    if (ids.length === 0) return;
    for (const id of ids) aoLookedUpRef.current.add(id);
    const lookups = ids.slice(0, MAX_AO_LOOKUPS);
    for (const id of ids.slice(MAX_AO_LOOKUPS))
      pendingAoIdsRef.current.delete(id);
    for (const id of lookups) aoLookingUpRef.current.add(id);
    setAoLookingUp((cur) => withIds(cur, lookups));
    const orgById = new Map(base.orgs.map((o) => [o.id, o]));
    void Promise.all(lookups.map((id) => lookUpAoRegion(id, orgById))).then(
      (results) => {
        const found: Org[] = [];
        const failed: number[] = [];
        lookups.forEach((id, i) => {
          // Clear filters while it was looked up dropped the pick, or a search
          // pick (which sets its region) has since taken it over.
          if (pendingAoIdsRef.current.get(id) !== null) return;
          const result = results[i]!;
          if (result === "failed") {
            failed.push(id);
          } else if (
            result === "missing" ||
            [result, ...ancestors(result, orgById)].some((o) =>
              uncheckedOrgsRef.current.has(o.id),
            )
          ) {
            pendingAoIdsRef.current.delete(id);
          } else {
            pendingAoIdsRef.current.set(id, result.id);
            found.push(result);
          }
        });
        for (const id of lookups) aoLookingUpRef.current.delete(id);
        setAoLookingUp((cur) => withoutIds(cur, lookups));
        if (failed.length > 0) {
          setAoLookupFailed((cur) => withIds(cur, failed));
        }
        if (found.length === 0) return;
        const layers = getFilterLayers(orgById);
        setFilters((f) =>
          found.reduce((acc, r) => checkOrg(acc, r, layers, orgById), f),
        );
      },
    );
  }, [base, aoResolved]);

  // Picks the data doesn't have (a stale link, or AO ones while no region is
  // checked) are set aside, not dropped: they return with their AOs.
  const shownOptions = useMemo((): TableOptions => {
    if (!data) return options;
    const known = new Set(data.positions.map((p) => p.id));
    const knownRoles = new Set(
      data.types.flatMap((t) => TABLE_ROLES.map((r) => roleKey(t, r))),
    );
    return {
      ...options,
      positionIds: options.positionIds.filter((id) => known.has(id)),
      roleKeys: options.roleKeys.filter((k) => knownRoles.has(k)),
    };
  }, [data, options]);
  // What the rows are filtered by. While AOs are loading or being looked up
  // (or either failed), picks set aside for them match nothing, rather than
  // widening to every row.
  const rowOptions = useMemo((): TableOptions => {
    if (aoResolved && aoLookingUp.size === 0 && aoLookupFailed.size === 0)
      return shownOptions;
    const narrow = <T,>(
      picked: readonly T[],
      shown: readonly T[],
      none: T,
    ): readonly T[] =>
      picked.length > 0 && shown.length === 0 ? [none] : shown;
    return {
      ...shownOptions,
      positionIds: narrow(options.positionIds, shownOptions.positionIds, -1),
      roleKeys: narrow(options.roleKeys, shownOptions.roleKeys, "ao.pending"),
    };
  }, [aoResolved, aoLookingUp, aoLookupFailed, options, shownOptions]);
  // What the URL keeps: every pick that may be an AO one (any position id the
  // base data lacks, any AO role) stays until cleared, so a refresh restores
  // it; only roles at levels that can't exist are dropped.
  const urlOptions = useMemo((): TableOptions => {
    if (!base) return options;
    const levels = new Set<string>([...base.orgs.map((o) => o.orgType), "ao"]);
    return {
      ...options,
      roleKeys: options.roleKeys.filter((k) => levels.has(k.split(".")[0]!)),
    };
  }, [base, options]);

  // Keep the URL and the Map's landing org in step with the filters, once the
  // filters have been restored (writing earlier would wipe the URL's orgs).
  useEffect(() => {
    if (!data) return;
    // Until every checked region's AOs are in, keep the link's AO picks (and
    // AO position or role picks) in it, so a refresh or retry can restore them;
    // likewise an AO whose region is still being looked up.
    const orgIds = checkedOrgIds(filters, data.layers);
    const pending = [...pendingAoIdsRef.current.keys()].filter(
      (id) =>
        !orgIds.includes(id) &&
        (!aoResolved ||
          aoLookingUpRef.current.has(id) ||
          aoLookupFailed.has(id)),
    );
    writeTableUrlState([...orgIds, ...pending], urlOptions);
    // The Map can't open on an AO, so its filter doesn't pick the Map's org.
    onMapFocusChange?.(mapFocusOrgId(filters, mapLayers(data.layers)));
  }, [
    data,
    filters,
    urlOptions,
    aoResolved,
    aoLookingUp,
    aoLookupFailed,
    onMapFocusChange,
  ]);

  useEffect(() => {
    onTableOptionsChange?.(options);
  }, [options, onTableOptionsChange]);

  const visibleRows = useMemo(
    () =>
      data
        ? sortRows(
            filterRows(
              data.rows,
              filters,
              data.layers,
              data.orgById,
              data.positions,
              rowOptions,
            ),
            sort,
          )
        : [],
    [data, filters, rowOptions, sort],
  );

  // Back to the first page whenever the filters, options or sort change.
  const pageResetKey = JSON.stringify([filters, shownOptions, sort]);
  const [pagedFor, setPagedFor] = useState(pageResetKey);
  if (pagedFor !== pageResetKey) {
    setPagedFor(pageResetKey);
    setPageIndex(0);
  }
  // Only this page's rows are rendered; the count line and CSV use them all.
  const pageRows = useMemo(
    () => visibleRows.slice(pageIndex * pageSize, (pageIndex + 1) * pageSize),
    [visibleRows, pageIndex, pageSize],
  );
  // Keep the page's first row in view when the page size changes.
  const changePageSize = (size: number) => {
    setPageIndex(Math.floor((pageIndex * pageSize) / size));
    setPageSize(size);
  };

  const positionGroups = useMemo(
    () =>
      data
        ? positionOptionGroups(data.positions, data.orgById, levelLabel)
        : [],
    [data],
  );
  const roleGroups = useMemo(
    () => (data ? roleOptionGroups(data.types, levelLabel) : []),
    [data],
  );

  // Check or uncheck positions, or roles, in their filters.
  const setPositions = useCallback(
    (ids: readonly number[], checked: boolean) =>
      setOptions((o) => {
        const next = new Set(o.positionIds);
        for (const id of ids) {
          if (checked) next.add(id);
          else next.delete(id);
        }
        return { ...o, positionIds: [...next] };
      }),
    [],
  );
  const setRoles = useCallback(
    (keys: readonly string[], checked: boolean) =>
      setOptions((o) => {
        const next = new Set(o.roleKeys);
        for (const key of keys) {
          if (checked) next.add(key);
          else next.delete(key);
        }
        return { ...o, roleKeys: [...next] };
      }),
    [],
  );
  const setOption = useCallback(
    (name: (typeof PINNED_OPTIONS)[number], checked: boolean) =>
      setOptions((o) => ({ ...o, [name]: checked })),
    [],
  );

  // From the base data, which has every non-AO org: loading AOs then doesn't
  // change the search and reopen its suggestions.
  const getSearchResults = useCallback(
    (query: string): Org[] => {
      if (!base) return [];
      return (
        base.orgs
          // AOs come from the server search; Nation isn't a filter.
          .filter((o) => o.orgType !== "ao" && o.orgType !== "nation")
          .map((org) => ({ org, score: fuzzyScore(query, org.name) }))
          .filter((x): x is { org: Org; score: number } => x.score != null)
          .sort(
            (a, b) => b.score - a.score || a.org.name.localeCompare(b.org.name),
          )
          .slice(0, 8)
          .map((x) => x.org)
      );
    },
    [base],
  );

  const selectOrg = useCallback(
    (org: Org) => {
      if (data) setFilters((f) => checkOrg(f, org, data.layers, data.orgById));
    },
    [data],
  );

  // AOs are searched on the server (they load per region). Picking one checks
  // its region, then the AO once the region's AOs load.
  const selectAo = useCallback(
    (ao: AoSearchResult): boolean => {
      if (!data) return false;
      // Picking a link AO whose lookup failed settles that failure, once the
      // pick can actually restore it.
      const settleFailure = () =>
        setAoLookupFailed((cur) => withoutIds(cur, [ao.id]));
      const loaded = data.orgById.get(ao.id);
      if (loaded) {
        settleFailure();
        selectOrg(loaded);
        return true;
      }
      const region = data.orgById.get(ao.regionId);
      if (!region) return false;
      // A region loaded before and since unchecked: its AOs are cached.
      const cached = aoByRegion.get(ao.regionId)?.orgs ?? [];
      const cachedAo = cached.find((o) => o.id === ao.id);
      if (cachedAo) {
        const orgById = new Map([
          ...data.orgById,
          ...cached.map((o): [number, Org] => [o.id, o]),
        ]);
        const layers = getFilterLayers(orgById);
        settleFailure();
        setFilters((f) => checkOrg(f, cachedAo, layers, orgById));
        return true;
      }
      settleFailure();
      pendingAoIdsRef.current.set(ao.id, ao.regionId);
      selectOrg(region);
      // Its region already checked, but failed: load it again.
      if (aoFailed.has(ao.regionId)) setAoRetry((n) => n + 1);
      return true;
    },
    [data, aoByRegion, aoFailed, selectOrg],
  );

  const openRows = visibleRows.filter(isOpenRow);
  const openCount = openRows.filter((r) => r.kind === "position").length;
  const openRoleCount = openRows.length - openCount;
  const nearestCount = visibleRows.filter(isNearestRoleRow).length;
  const positionCount = visibleRows.filter(
    (r) => isLeaderRow(r) && r.kind === "position",
  ).length;
  const roleCount =
    visibleRows.filter((r) => isLeaderRow(r) && r.kind === "role").length -
    nearestCount;
  const plural = (n: number, one: string, many: string) =>
    `${n} ${n === 1 ? one : many}`;
  const countParts = [
    ...(options.showPositions
      ? [plural(positionCount, "position", "positions")]
      : []),
    ...(options.showPositions && openCount > 0
      ? [plural(openCount, "open position", "open positions")]
      : []),
    ...(options.showRoles ? [plural(roleCount, "role", "roles")] : []),
    ...(options.showRoles && openRoleCount > 0
      ? [plural(openRoleCount, "open role", "open roles")]
      : []),
    ...(options.showRoles && nearestCount > 0
      ? [plural(nearestCount, "nearest role", "nearest roles")]
      : []),
  ];

  const layers = useMemo(() => data?.layers ?? [], [data]);
  // Clear filters also shows while a pinned checkbox is off its default.
  // A link AO still being looked up, or whose lookup failed, counts too.
  const hasFilters =
    aoLookingUp.size > 0 ||
    aoLookupFailed.size > 0 ||
    shownOptions.positionIds.length > 0 ||
    shownOptions.roleKeys.length > 0 ||
    PINNED_OPTIONS.some((k) => options[k] !== DEFAULT_TABLE_OPTIONS[k]) ||
    layers.some((l) => (filters[l]?.length ?? 0) > 0);
  // Local search lists layers leaf → root, like the map; AOs come from the server search.
  const searchLayers = useMemo(() => mapLayers(layers).reverse(), [layers]);

  return (
    <div className="flex min-h-dvh flex-col bg-[#f6f3ea]">
      <header className="flex flex-col gap-1 bg-[#0b0d12] px-3 py-2 text-[#f6f3ea] sm:px-6 sm:py-4">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-base font-bold sm:text-lg">
            F3 Geographic Directory
          </h1>
          {viewSwitcher}
        </div>
        <div className="hidden text-xs text-[rgba(215,38,56,0.85)] sm:block">
          Positions &amp; roles by{" "}
          {(data?.types ?? []).map(levelLabel).join(", ")}
        </div>
      </header>

      <main className="flex flex-1 flex-col gap-4 p-3 sm:p-4">
        <section
          aria-label="Filters"
          className="flex flex-col gap-3 rounded-2xl bg-white p-3 shadow-md sm:p-4"
        >
          <div className="max-w-md">
            <SearchBox
              presentLayers={searchLayers}
              getResults={getSearchResults}
              onSelectAo={selectAo}
              onSelect={selectOrg}
              disabled={!data}
            />
          </div>
          {/* Stacked on portrait phones and tablets; elsewhere two rows, the org
              filters then the Position and Role filters. Keyed to the same split as
              the accordion so the two can't disagree. */}
          <div className="org-wide:flex org-wide:flex-wrap grid grid-cols-1 gap-3">
            {data &&
              layers.map((layer) => {
                const options = getLayerOptions(
                  layer,
                  filters,
                  layers,
                  data.orgById,
                );
                return (
                  <FilterMultiSelect
                    key={layer}
                    label={orgTypeDisplay[layer].label}
                    hint={
                      layer === "region"
                        ? "Choose a region or regions to load AO positions"
                        : undefined
                    }
                    options={options}
                    selectedIds={filters[layer] ?? []}
                    onToggle={(orgId) =>
                      setFilters((f) =>
                        toggleLayerFilter(f, orgId, layers, data.orgById),
                      )
                    }
                    onClear={() =>
                      setFilters((f) => clearLayerFilter(f, layer, layers))
                    }
                  />
                );
              })}
          </div>
          <div className="org-wide:flex org-wide:flex-wrap grid grid-cols-1 gap-3">
            {data && (
              <FilterMultiSelect
                label="Position"
                hint="Filter by Org SLTs, Positions and show open positions"
                options={positionGroups}
                selectedIds={shownOptions.positionIds}
                onToggle={(id) =>
                  setPositions([id], !options.positionIds.includes(id))
                }
                onSetMany={setPositions}
                onClear={() => setPositions(options.positionIds, false)}
                pinned={[
                  {
                    label: "Show Positions",
                    checked: options.showPositions,
                    onChange: (c) => setOption("showPositions", c),
                  },
                  {
                    label: "Show open positions",
                    checked: options.showOpen,
                    onChange: (c) => setOption("showOpen", c),
                    disabled: !options.showPositions,
                  },
                ]}
                optionsDisabled={!options.showPositions}
                summaryOverride={options.showPositions ? undefined : "Hidden"}
              />
            )}
            {data && (
              <FilterMultiSelect
                label="Role"
                hint="Filter by Org, Roles, show open roles and nearest roles"
                options={roleGroups}
                selectedIds={shownOptions.roleKeys}
                onToggle={(key) =>
                  setRoles([key], !options.roleKeys.includes(key))
                }
                onSetMany={setRoles}
                onClear={() => setRoles(options.roleKeys, false)}
                pinned={[
                  {
                    label: "Show Roles",
                    checked: options.showRoles,
                    onChange: (c) => setOption("showRoles", c),
                  },
                  {
                    label: "Show open roles",
                    checked: options.showOpenRoles,
                    onChange: (c) => setOption("showOpenRoles", c),
                    disabled: !options.showRoles,
                  },
                  {
                    label: "Show nearest roles",
                    checked: options.showNearestRoles,
                    onChange: (c) => setOption("showNearestRoles", c),
                    disabled: !options.showRoles,
                  },
                ]}
                optionsDisabled={!options.showRoles}
                summaryOverride={options.showRoles ? undefined : "Hidden"}
              />
            )}
            {hasFilters && (
              <button
                type="button"
                onClick={() => {
                  pendingAoIdsRef.current.clear();
                  aoLookingUpRef.current.clear();
                  setAoLookingUp(new Set());
                  setAoLookupFailed(new Set());
                  setFilters({});
                  setOptions(DEFAULT_TABLE_OPTIONS);
                }}
                className="self-end rounded-lg px-3 py-2 text-left text-sm font-medium text-primary hover:bg-muted"
              >
                Clear filters
              </button>
            )}
          </div>
        </section>

        <section
          aria-label="Positions and roles"
          className="flex min-h-0 flex-1 flex-col rounded-2xl bg-white shadow-md"
        >
          {state.status === "loading" && (
            <p className="p-6 text-sm text-muted-foreground">
              Loading positions and roles…
            </p>
          )}
          {state.status === "error" && (
            <p className="p-6 text-sm text-muted-foreground">
              Failed to load: {state.message}
            </p>
          )}
          {data && (
            <>
              <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
                <p className="text-sm text-muted-foreground" aria-live="polite">
                  {countParts.join(" · ") ||
                    "Turn on Show Positions or Show Roles"}
                  {aoLoading && " · Loading AOs…"}
                  {aoError && (
                    <span className="text-[#b3261e]">
                      {" "}
                      · Couldn&apos;t load AOs; check the region again to retry
                    </span>
                  )}
                  {aoLookupFailed.size > 0 && (
                    <span className="text-[#b3261e]">
                      {" "}
                      · Couldn&apos;t find a linked AO; refresh to retry
                    </span>
                  )}
                </p>
                {/* Not offered in the portrait-phone accordion. */}
                {!phonePortrait && (
                  <button
                    type="button"
                    // Not until the AOs a link names are in (or while they
                    // failed): the rows would be missing them.
                    disabled={
                      visibleRows.length === 0 ||
                      aoLoading ||
                      aoError ||
                      aoLookupFailed.size > 0
                    }
                    onClick={() =>
                      downloadCsv(
                        leadershipCsv(visibleRows),
                        leadershipCsvFilename(new Date()),
                      )
                    }
                    className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Download CSV
                  </button>
                )}
              </div>
              {visibleRows.length === 0 ? (
                <p className="p-6 text-sm text-muted-foreground">
                  No positions or roles match these filters.
                </p>
              ) : phonePortrait ? (
                <OrgAccordion
                  key={[
                    checkedOrgIds(filters, layers).join(","),
                    JSON.stringify(shownOptions),
                    // New AO rows may give it its first person to open.
                    checkedRegionIds
                      .filter((id) => aoByRegion.has(id))
                      .join(","),
                    pageIndex,
                    pageSize,
                  ].join("|")}
                  rows={pageRows}
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="text-xs tracking-widest text-muted-foreground uppercase">
                      <tr>
                        {COLUMNS.map(({ column, label }) => {
                          const direction =
                            sort?.column === column ? sort.direction : null;
                          return (
                            <th
                              key={column}
                              scope="col"
                              aria-sort={
                                direction === "asc"
                                  ? "ascending"
                                  : direction === "desc"
                                    ? "descending"
                                    : "none"
                              }
                              className="px-4 py-2 font-medium"
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  setSort((cur) => nextSort(cur, column))
                                }
                                className="inline-flex items-center gap-1 tracking-widest uppercase hover:text-foreground"
                              >
                                {label}
                                <span
                                  aria-hidden="true"
                                  className={`w-3 text-center ${
                                    direction
                                      ? "text-foreground"
                                      : "text-muted-foreground/60"
                                  }`}
                                >
                                  {direction === "asc"
                                    ? "▲"
                                    : direction === "desc"
                                      ? "▼"
                                      : "↕"}
                                </span>
                              </button>
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {pageRows.map((row) =>
                        isOpenRow(row) ? (
                          <tr
                            key={row.key}
                            data-open=""
                            className="border-t border-border bg-[#faf7ef] text-muted-foreground"
                          >
                            <OrgCell org={row.org} />
                            <th scope="row" className="px-4 py-2 font-normal">
                              <span className="flex items-center gap-3">
                                <EmptyAvatar />
                                <EmptyLabel>{NO_PAX_LISTED}</EmptyLabel>
                              </span>
                            </th>
                            <td className="px-4 py-2 whitespace-nowrap">
                              {row.title}
                              <KindTag kind={row.kind} />
                            </td>
                          </tr>
                        ) : (
                          <tr
                            key={row.key}
                            data-nearest-role={row.via ? "" : undefined}
                            className={`border-t border-border ${
                              row.via ? "bg-[#eff5fa]" : ""
                            }`}
                          >
                            {row.via ? (
                              <OrgCell
                                org={row.org}
                                rollsUpTo={{ org: row.via, role: row.title }}
                              />
                            ) : (
                              <OrgCell org={row.org} />
                            )}
                            <th
                              scope="row"
                              className="px-4 py-2 font-semibold text-foreground"
                            >
                              <span className="flex items-center gap-3">
                                <Avatar row={row} />
                                <span className="whitespace-nowrap">
                                  {row.f3Name ?? "Unknown"}
                                  {row.homeRegionName && (
                                    <span className="font-normal text-muted-foreground">
                                      {" "}
                                      ({row.homeRegionName})
                                    </span>
                                  )}
                                </span>
                              </span>
                            </th>
                            <td className="px-4 py-2 whitespace-nowrap">
                              {row.title}
                              <KindTag kind={row.kind} />
                              {row.via && <ViaNote via={row.via} />}
                            </td>
                          </tr>
                        ),
                      )}
                    </tbody>
                  </table>
                </div>
              )}
              {visibleRows.length > 0 && (
                <TablePagination
                  pageIndex={pageIndex}
                  pageSize={pageSize}
                  total={visibleRows.length}
                  onPageChange={setPageIndex}
                  onPageSizeChange={changePageSize}
                />
              )}
            </>
          )}
        </section>
      </main>
    </div>
  );
}
