import { OrgType as ORG_TYPES } from "@acme/shared/app/enums";

import type { LeaderEntry, Org, OrgType, PositionDef } from "./types";
import { LAYER_TYPES, orgTypeRank } from "./org-chart";

/** One table row: a person holding a position or role at an org. */
export interface LeaderRow extends LeaderEntry {
  key: string;
  org: Org;
  /**
   * Set for a nearest role holder (Show nearest roles): the ancestor whose
   * admin or editor this is, shown at `org` because `org` has none of its own.
   */
  via?: Org;
}

/**
 * A position an org can hold, or a role (admin, editor) it has, that nobody
 * fills there (Show open positions, Show open roles).
 */
export interface OpenRow {
  key: string;
  org: Org;
  kind: "position" | "role";
  /** The position's name, or the role ("admin", "editor"). */
  title: string;
  open: true;
}

export type TableRow = LeaderRow | OpenRow;

export function isOpenRow(row: TableRow): row is OpenRow {
  return "open" in row;
}

/** A row for a person (not a placeholder). */
export function isLeaderRow(row: TableRow): row is LeaderRow {
  return !isOpenRow(row);
}

/** A nearest role holder borrowed from an ancestor (Show nearest roles). */
export function isNearestRoleRow(
  row: TableRow,
): row is LeaderRow & { via: Org } {
  return isLeaderRow(row) && row.via != null;
}

const rowTitle = (row: TableRow) => row.title;
const rowName = (row: TableRow) => (isLeaderRow(row) ? (row.f3Name ?? "") : "");

/** The checked orgs per layer; a missing or empty layer means "All". */
export type LayerFilters = Partial<Record<OrgType, number[]>>;

export type SortColumn = "org" | "pax" | "title";
export interface SortState {
  column: SortColumn;
  direction: "asc" | "desc";
}

/** Navigable layers present in the data, broadest first. */
export function getPresentLayers(orgById: Map<number, Org>): OrgType[] {
  const present = new Set<OrgType>();
  for (const org of orgById.values()) present.add(org.orgType);
  return LAYER_TYPES.filter((t) => present.has(t)).reverse();
}

/**
 * Layers with an org filter, broadest first: the navigable layers present,
 * then AO when any AO is present.
 */
export function getFilterLayers(orgById: Map<number, Org>): OrgType[] {
  const layers = getPresentLayers(orgById);
  const hasAo = [...orgById.values()].some((o) => o.orgType === "ao");
  return hasAo ? [...layers, "ao"] : layers;
}

/** Every org level present in the data (Nation to AO), broadest first. */
export function getPresentTypes(orgById: Map<number, Org>): OrgType[] {
  const present = new Set<OrgType>();
  for (const org of orgById.values()) present.add(org.orgType);
  return ORG_TYPES.filter((t) => present.has(t)).reverse();
}

function parentOf(
  org: Org,
  orgById: ReadonlyMap<number, Org>,
): Org | undefined {
  return org.parentId == null ? undefined : orgById.get(org.parentId);
}

/** True when `org` is `ancestorId` or sits anywhere beneath it. */
export function isWithin(
  org: Org,
  ancestorId: number,
  orgById: Map<number, Org>,
): boolean {
  const seen = new Set<number>();
  for (
    let cur: Org | undefined = org;
    cur && !seen.has(cur.id);
    cur = parentOf(cur, orgById)
  ) {
    if (cur.id === ancestorId) return true;
    seen.add(cur.id);
  }
  return false;
}

/** The orgs above `org`, nearest first. */
export function ancestors(org: Org, orgById: ReadonlyMap<number, Org>): Org[] {
  const result: Org[] = [];
  const seen = new Set<number>([org.id]);
  for (
    let cur = parentOf(org, orgById);
    cur && !seen.has(cur.id);
    cur = parentOf(cur, orgById)
  ) {
    result.push(cur);
    seen.add(cur.id);
  }
  return result;
}

function compareDefault(a: TableRow, b: TableRow): number {
  return (
    orgTypeRank(b.org.orgType) - orgTypeRank(a.org.orgType) ||
    a.org.name.localeCompare(b.org.name) ||
    // Keep two same-named orgs' rows apart.
    a.org.id - b.org.id ||
    // An org's nearest role holders lead its rows.
    Number(!isNearestRoleRow(a)) - Number(!isNearestRoleRow(b)) ||
    rowTitle(a).localeCompare(rowTitle(b)) ||
    rowName(a).localeCompare(rowName(b))
  );
}

/**
 * Rows for every leader at an org in `orgById` (Nation to AO), in the default
 * order: broadest level first, then org name (and id), title, and F3 name.
 * Leaders at orgs outside `orgById` (unknown or inactive) are dropped.
 */
export function buildRows(
  leaders: LeaderEntry[],
  orgById: Map<number, Org>,
): LeaderRow[] {
  const rows: LeaderRow[] = [];
  for (const leader of leaders) {
    const org = orgById.get(leader.orgId);
    if (!org) continue;
    rows.push({
      ...leader,
      org,
      key: `${leader.kind}-${leader.id}-${leader.orgId}-${leader.userId}`,
    });
  }
  return rows.sort(compareDefault);
}

/**
 * Rows sorted by a column; ties (and no sort) keep the default order. Sorting
 * by PAX keeps open (placeholder) rows last in either direction; sorting by
 * Position/Role sorts them by name with the rest.
 */
export function sortRows<Row extends TableRow>(
  rows: Row[],
  sort: SortState | null,
): Row[] {
  if (!sort) return rows;
  const key = (row: TableRow) =>
    sort.column === "org"
      ? row.org.name
      : sort.column === "pax"
        ? rowName(row)
        : rowTitle(row);
  const emptyLast = (row: TableRow) =>
    sort.column === "pax" && !isLeaderRow(row) ? 1 : 0;
  const sign = sort.direction === "asc" ? 1 : -1;
  return [...rows].sort(
    (a, b) =>
      emptyLast(a) - emptyLast(b) ||
      sign * key(a).localeCompare(key(b), undefined, { sensitivity: "base" }) ||
      compareDefault(a, b),
  );
}

/** Next sort after clicking `column`'s header: asc → desc → default. */
export function nextSort(
  current: SortState | null,
  column: SortColumn,
): SortState | null {
  if (current?.column !== column) return { column, direction: "asc" };
  return current.direction === "asc" ? { column, direction: "desc" } : null;
}

/**
 * The orgs that define what is in view: each checked org (in `layers`) that
 * has no checked descendant in a narrower one of those layers.
 */
export function getScopeOrgs(
  filters: LayerFilters,
  layers: readonly OrgType[],
  orgById: Map<number, Org>,
): Org[] {
  const checked = layers.flatMap((l) =>
    (filters[l] ?? []).flatMap((id) => orgById.get(id) ?? []),
  );
  return checked.filter(
    (org) =>
      !checked.some(
        (other) => other !== org && isWithin(other, org.id, orgById),
      ),
  );
}

function inScope(org: Org, scope: Org[], orgById: Map<number, Org>): boolean {
  return scope.length === 0 || scope.some((s) => isWithin(org, s.id, orgById));
}

/**
 * Filter options for `layer`: its orgs inside the orgs checked in broader
 * filters, sorted by name.
 */
export function getLayerOptions(
  layer: OrgType,
  filters: LayerFilters,
  layers: readonly OrgType[],
  orgById: Map<number, Org>,
): Org[] {
  const scope = getScopeOrgs(
    filters,
    layers.slice(0, layers.indexOf(layer)),
    orgById,
  );
  return [...orgById.values()]
    .filter((o) => o.orgType === layer && inScope(o, scope, orgById))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Check or uncheck one org. Checking also checks its ancestors in broader
 * filters; unchecking also unchecks narrower choices inside it.
 */
export function toggleLayerFilter(
  filters: LayerFilters,
  orgId: number,
  layers: readonly OrgType[],
  orgById: Map<number, Org>,
): LayerFilters {
  const org = orgById.get(orgId);
  if (!org || !layers.includes(org.orgType)) return filters;
  const next: LayerFilters = {};
  for (const l of layers) next[l] = [...(filters[l] ?? [])];

  if (next[org.orgType]!.includes(org.id)) {
    for (const l of layers) {
      next[l] = next[l]!.filter((id) => {
        const picked = orgById.get(id);
        return !picked || !isWithin(picked, org.id, orgById);
      });
    }
  } else {
    for (const o of [org, ...ancestors(org, orgById)]) {
      const list = next[o.orgType];
      if (list && !list.includes(o.id)) list.push(o.id);
    }
  }
  for (const l of layers) if (next[l]!.length === 0) delete next[l];
  return next;
}

/** Uncheck everything in `layer` and in every narrower filter. */
export function clearLayerFilter(
  filters: LayerFilters,
  layer: OrgType,
  layers: readonly OrgType[],
): LayerFilters {
  const next: LayerFilters = {};
  for (const l of layers.slice(0, layers.indexOf(layer))) {
    if (filters[l]?.length) next[l] = filters[l];
  }
  return next;
}

/** Filters with `org` checked, as if it were checked in its own filter. */
export function checkOrg(
  filters: LayerFilters,
  org: Org,
  layers: readonly OrgType[],
  orgById: Map<number, Org>,
): LayerFilters {
  return filters[org.orgType]?.includes(org.id)
    ? filters
    : toggleLayerFilter(filters, org.id, layers, orgById);
}

/** The roles the Table lists, in filter order. */
export const TABLE_ROLES = ["admin", "editor"] as const;

/** A role at a level, as the Role filter picks it, e.g. "region.admin". */
export function roleKey(orgType: OrgType, role: string): string {
  return `${orgType}.${role}`;
}

/** Which of {@link TABLE_ROLES} a role title is, if any. */
function roleOf(title: string): (typeof TABLE_ROLES)[number] | undefined {
  const lower = title.toLowerCase();
  return TABLE_ROLES.find((role) => lower.includes(role));
}

/** The Table's Positions and Roles checkboxes and filters. */
export interface TableOptions {
  /** Show position rows (filled, and open with `showOpen`). */
  showPositions: boolean;
  /** Checked position ids; none means "All". */
  positionIds: readonly number[];
  showOpen: boolean;
  /** Show role rows (own, open with `showOpenRoles`, and nearest). */
  showRoles: boolean;
  /** Checked roles at a level ({@link roleKey}); none means "All". */
  roleKeys: readonly string[];
  showOpenRoles: boolean;
  showNearestRoles: boolean;
}

export const DEFAULT_TABLE_OPTIONS: TableOptions = {
  showPositions: true,
  positionIds: [],
  showOpen: false,
  showRoles: true,
  roleKeys: [],
  showOpenRoles: false,
  showNearestRoles: false,
};

/**
 * The positions `org` can hold: active ones at its level (or at no level)
 * that every such org shares, that belong to the org itself, or — for an AO —
 * that belong to its region.
 */
export function positionsForOrg(
  org: Org,
  positions: readonly PositionDef[],
): PositionDef[] {
  return positions.filter(
    (p) =>
      (p.orgType == null || p.orgType === org.orgType) &&
      (p.orgId == null ||
        p.orgId === org.id ||
        (org.orgType === "ao" && p.orgId === org.parentId)),
  );
}

/**
 * The rows in view. With org filters set: rows at each scope org and the orgs
 * beneath it, AOs included. With none: rows at the Nation org and the
 * broadest layer's orgs (e.g. sector positions, without their children) —
 * except that checked positions are listed at every org, and so are checked
 * roles. Show Positions and Show Roles turn each kind of row on or off; the
 * Position and Role filters keep only the checked ones. With Show open
 * positions on, each org in view gets an {@link OpenRow} per position it can
 * hold that nobody fills; with Show open roles on, one per role (admin,
 * editor) nobody holds there, for the checked roles only when any are
 * checked. With Show nearest roles on, each org in view
 * missing a role (admin, editor) gets the holders of that role at its nearest
 * ancestor that has any (rows with `via`), for the checked roles only when any
 * are checked. An unfilled position shows only as an open row, so an org with
 * nobody listed has no rows unless an open or nearest option gives it some.
 * All in the default order.
 */
export function filterRows(
  rows: LeaderRow[],
  filters: LayerFilters,
  layers: readonly OrgType[],
  orgById: Map<number, Org>,
  positions: readonly PositionDef[] = [],
  {
    showPositions,
    positionIds,
    showOpen,
    showRoles,
    roleKeys,
    showOpenRoles,
    showNearestRoles,
  }: TableOptions = DEFAULT_TABLE_OPTIONS,
): TableRow[] {
  const scope = getScopeOrgs(filters, layers, orgById);
  const pickedPositions = new Set(positionIds);
  const pickedRoles = new Set(roleKeys);
  const inViewWhen = (picked: boolean) => (org: Org) =>
    scope.length > 0
      ? inScope(org, scope, orgById)
      : picked || org.orgType === "nation" || org.orgType === layers[0];
  const positionInView = inViewWhen(pickedPositions.size > 0);
  const roleInView = inViewWhen(pickedRoles.size > 0);
  const positionPicked = (id: number) =>
    pickedPositions.size === 0 || pickedPositions.has(id);
  const rolePicked = (org: Org, role: string) =>
    pickedRoles.size === 0 || pickedRoles.has(roleKey(org.orgType, role));

  const filledAt = new Map<number, Set<number>>();
  const rolesAt = new Map<number, LeaderRow[]>();
  for (const row of rows) {
    if (row.kind === "role") {
      const list = rolesAt.get(row.org.id) ?? [];
      list.push(row);
      rolesAt.set(row.org.id, list);
      continue;
    }
    let ids = filledAt.get(row.org.id);
    if (!ids) filledAt.set(row.org.id, (ids = new Set()));
    ids.add(row.id);
  }
  const holders = (org: Org, role: string) =>
    (rolesAt.get(org.id) ?? []).filter((r) => roleOf(r.title) === role);

  /** The holders of `role` at `org`'s nearest ancestor that has any. */
  const nearestHolders = (org: Org, role: string): LeaderRow[] => {
    const seen = new Set([org.id]);
    for (
      let cur = parentOf(org, orgById);
      cur && !seen.has(cur.id);
      cur = parentOf(cur, orgById)
    ) {
      seen.add(cur.id);
      const found = holders(cur, role);
      if (found.length > 0) {
        const via = cur;
        return found.map((holder) => ({
          ...holder,
          org,
          orgId: org.id,
          via,
          key: `via-${org.id}-${holder.key}`,
        }));
      }
    }
    return [];
  };

  const shown = rows.filter((row) =>
    row.kind === "position"
      ? showPositions && positionInView(row.org) && positionPicked(row.id)
      : showRoles &&
        roleInView(row.org) &&
        rolePicked(row.org, roleOf(row.title) ?? row.title),
  );

  const extra: TableRow[] = [];
  for (const org of orgById.values()) {
    if (showPositions && showOpen && positionInView(org)) {
      for (const position of positionsForOrg(org, positions)) {
        if (!positionPicked(position.id)) continue;
        if (filledAt.get(org.id)?.has(position.id)) continue;
        extra.push({
          key: `open-${org.id}-${position.id}`,
          org,
          kind: "position",
          title: position.name,
          open: true,
        });
      }
    }
    if (showRoles && showOpenRoles && roleInView(org)) {
      for (const role of TABLE_ROLES) {
        if (!rolePicked(org, role) || holders(org, role).length > 0) continue;
        extra.push({
          key: `open-role-${org.id}-${role}`,
          org,
          kind: "role",
          title: role,
          open: true,
        });
      }
    }
    if (showRoles && showNearestRoles && roleInView(org)) {
      for (const role of TABLE_ROLES) {
        if (!rolePicked(org, role) || holders(org, role).length > 0) continue;
        extra.push(...nearestHolders(org, role));
      }
    }
  }
  return [...shown, ...extra].sort(compareDefault);
}

/** A checkable tier of options under a level, e.g. its SLT or its Roles. */
interface OptionTier<Id> {
  label: string;
  options: { id: Id; name: string }[];
}

/** One level's heading in the Position or Role filter, with its tier. */
export interface LevelOptions<Id> {
  /** The level's display label, or "All levels". */
  label: string;
  tiers: OptionTier<Id>[];
}

/**
 * The Position filter's options: a heading per level in org order (positions
 * at no level first), each with an **SLT** tier — its positions by name, a
 * shared position before org-owned ones of the same name, an org-owned
 * position's name ending with its org's name in parentheses.
 */
export function positionOptionGroups(
  positions: readonly PositionDef[],
  orgById: Map<number, Org>,
  levelLabel: (orgType: OrgType) => string,
): LevelOptions<number>[] {
  const levels: (OrgType | null)[] = [null, ...[...ORG_TYPES].reverse()];
  return levels.flatMap((level) => {
    const slt = positions
      .filter((p) => p.orgType === level)
      .map((p) => {
        const owner = p.orgId == null ? undefined : orgById.get(p.orgId);
        return {
          id: p.id,
          name: owner ? `${p.name} (${owner.name})` : p.name,
          base: p.name,
          own: p.orgId == null ? 0 : 1,
        };
      })
      .sort(
        (a, b) =>
          a.base.localeCompare(b.base) ||
          a.own - b.own ||
          a.name.localeCompare(b.name) ||
          a.id - b.id,
      )
      .map(({ id, name }) => ({ id, name }));
    if (slt.length === 0) return [];
    return [
      {
        label: level == null ? "All levels" : levelLabel(level),
        tiers: [{ label: "SLT", options: slt }],
      },
    ];
  });
}

/**
 * The Role filter's options: a heading per level in `types` (broadest first),
 * each with a **Roles** tier (Admin, Editor) whose ids are {@link roleKey}s.
 */
export function roleOptionGroups(
  types: readonly OrgType[],
  levelLabel: (orgType: OrgType) => string,
): LevelOptions<string>[] {
  return [...ORG_TYPES]
    .reverse()
    .filter((level) => types.includes(level))
    .map((level) => ({
      label: levelLabel(level),
      tiers: [
        {
          label: "Roles",
          options: TABLE_ROLES.map((role) => ({
            id: roleKey(level, role),
            name: role[0]!.toUpperCase() + role.slice(1),
          })),
        },
      ],
    }));
}

/** Every checked org id, broadest layer first (for the URL). */
export function checkedOrgIds(
  filters: LayerFilters,
  layers: readonly OrgType[],
): number[] {
  return layers.flatMap((l) => filters[l] ?? []);
}

/**
 * Filters with each of `orgIds` checked (and its ancestors, as when checked by
 * hand). Ids that aren't in a filter layer — unknown, nation, AO — are skipped.
 */
export function filtersFromOrgIds(
  orgIds: readonly number[],
  layers: readonly OrgType[],
  orgById: Map<number, Org>,
): LayerFilters {
  let filters: LayerFilters = {};
  for (const id of orgIds) {
    const org = orgById.get(id);
    if (org) filters = checkOrg(filters, org, layers, orgById);
  }
  return filters;
}

/**
 * The org the Map should open on for these filters: the one checked org in the
 * narrowest layer that has exactly one checked, or null (Nation) when no
 * layer does. E.g. one sector, one territory, and three areas → the territory.
 */
export function mapFocusOrgId(
  filters: LayerFilters,
  layers: readonly OrgType[],
): number | null {
  for (const layer of [...layers].reverse()) {
    const ids = filters[layer] ?? [];
    if (ids.length === 1) return ids[0]!;
  }
  return null;
}

/** The rows for one org, for the phone accordion. */
export interface OrgGroup {
  org: Org;
  rows: TableRow[];
  /** True when the org has nobody listed (only open position or role rows). */
  empty: boolean;
}

/** `rows` grouped by org, in the order each org first appears. */
export function groupRowsByOrg(rows: readonly TableRow[]): OrgGroup[] {
  const groups = new Map<number, OrgGroup>();
  for (const row of rows) {
    const group = groups.get(row.org.id);
    if (group) {
      group.rows.push(row);
      if (isLeaderRow(row)) group.empty = false;
    } else
      groups.set(row.org.id, {
        org: row.org,
        rows: [row],
        empty: !isLeaderRow(row),
      });
  }
  return [...groups.values()];
}
