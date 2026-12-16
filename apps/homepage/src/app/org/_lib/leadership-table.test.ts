import { describe, it, expect } from "vitest";
import type { LeaderEntry, Org, PositionDef } from "./types";
import type {
  LayerFilters,
  LeaderRow,
  TableOptions,
  TableRow,
} from "./leadership-table";
import {
  buildRows,
  checkedOrgIds,
  checkOrg,
  clearLayerFilter,
  filterRows,
  filtersFromOrgIds,
  getFilterLayers,
  getLayerOptions,
  getPresentLayers,
  getScopeOrgs,
  groupRowsByOrg,
  isLeaderRow,
  isNearestRoleRow,
  isWithin,
  mapFocusOrgId,
  nextSort,
  positionOptionGroups,
  roleOptionGroups,
  DEFAULT_TABLE_OPTIONS,
  roleKey,
  positionsForOrg,
  sortRows,
  toggleLayerFilter,
} from "./leadership-table";

// Nation → Southeast (sector) → NC, FL (territories) → areas → regions.
// "Orphan Region" hangs directly off the sector (no territory or area).
const ORGS: Org[] = [
  { id: 1, name: "Nation", orgType: "nation", parentId: null },
  { id: 2, name: "Southeast", orgType: "sector", parentId: 1 },
  { id: 3, name: "North Carolina", orgType: "territory", parentId: 2 },
  { id: 4, name: "Florida", orgType: "territory", parentId: 2 },
  { id: 5, name: "Western NC", orgType: "area", parentId: 3 },
  { id: 6, name: "Miami", orgType: "area", parentId: 4 },
  { id: 7, name: "Boone", orgType: "region", parentId: 5 },
  { id: 8, name: "Coral Gables", orgType: "region", parentId: 6 },
  { id: 9, name: "Orphan Region", orgType: "region", parentId: 2 },
  { id: 10, name: "Some AO", orgType: "ao", parentId: 7 },
];
const orgById = new Map(ORGS.map((o) => [o.id, o]));
const layers = getPresentLayers(orgById);

let nextUserId = 100;
function leader(
  orgId: number,
  title: string,
  f3Name: string | null,
  kind: LeaderEntry["kind"] = "position",
): LeaderEntry {
  return {
    orgId,
    kind,
    id: title.length,
    title,
    userId: nextUserId++,
    f3Name,
    avatarUrl: null,
    homeRegionName: null,
  };
}

describe("getPresentLayers", () => {
  it("lists present navigable layers broadest first", () => {
    expect(layers).toEqual(["sector", "territory", "area", "region"]);
  });

  it("omits layers with no orgs", () => {
    const noTerritory = new Map(
      ORGS.filter((o) => o.orgType !== "territory").map((o) => [o.id, o]),
    );
    expect(getPresentLayers(noTerritory)).toEqual(["sector", "area", "region"]);
  });
});

describe("getFilterLayers", () => {
  it("adds AO after the navigable layers when there are AOs", () => {
    expect(getFilterLayers(orgById)).toEqual([
      "sector",
      "territory",
      "area",
      "region",
      "ao",
    ]);
    const noAo = new Map(
      ORGS.filter((o) => o.orgType !== "ao").map((o) => [o.id, o]),
    );
    expect(getFilterLayers(noAo)).toEqual([
      "sector",
      "territory",
      "area",
      "region",
    ]);
  });
});

describe("isWithin", () => {
  it("matches the org itself and its ancestors", () => {
    expect(isWithin(orgById.get(7)!, 7, orgById)).toBe(true);
    expect(isWithin(orgById.get(7)!, 3, orgById)).toBe(true);
    expect(isWithin(orgById.get(7)!, 4, orgById)).toBe(false);
  });

  it("stops on a parent cycle", () => {
    const a: Org = { id: 1, name: "A", orgType: "area", parentId: 2 };
    const b: Org = { id: 2, name: "B", orgType: "area", parentId: 1 };
    const cyclic = new Map([
      [1, a],
      [2, b],
    ]);
    expect(isWithin(a, 99, cyclic)).toBe(false);
  });
});

describe("buildRows", () => {
  it("keeps Nation and AO rows, drops unknown orgs, and sorts broadest level first", () => {
    const rows = buildRows(
      [
        leader(7, "Site Q", "Zed"),
        leader(7, "Site Q", "Abe"),
        leader(7, "Nant'an", null),
        leader(2, "admin", "Root", "role"),
        leader(10, "AO Q", "Skip"),
        leader(1, "admin", "Mainframe", "role"),
        leader(404, "Ghost", "Nobody"),
      ],
      orgById,
    );
    expect(rows.map((r) => `${r.org.name}:${r.title}:${r.f3Name}`)).toEqual([
      "Nation:admin:Mainframe",
      "Southeast:admin:Root",
      "Boone:Nant'an:null",
      "Boone:Site Q:Abe",
      "Boone:Site Q:Zed",
      "Some AO:AO Q:Skip",
    ]);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
  });

  it("keeps each of two same-named orgs' rows together", () => {
    const twins = new Map(orgById);
    twins.set(21, { id: 21, name: "Downtown", orgType: "region", parentId: 5 });
    twins.set(22, { id: 22, name: "Downtown", orgType: "region", parentId: 6 });
    const rows = buildRows(
      [
        leader(22, "A Title", "One"),
        leader(21, "B Title", "Two"),
        leader(22, "C Title", "Three"),
        leader(21, "D Title", "Four"),
      ],
      twins,
    );
    expect(rows.map((r) => `${r.orgId}:${r.title}`)).toEqual([
      "21:B Title",
      "21:D Title",
      "22:A Title",
      "22:C Title",
    ]);
  });
});

const names = (orgs: Org[]) => orgs.map((o) => o.name);
const toggle = (f: LayerFilters, id: number) =>
  toggleLayerFilter(f, id, layers, orgById);

describe("filters", () => {
  it("offers every org of a layer when nothing broader is checked", () => {
    expect(names(getLayerOptions("region", {}, layers, orgById))).toEqual([
      "Boone",
      "Coral Gables",
      "Orphan Region",
    ]);
  });

  it("narrows narrower filters to the checked territory", () => {
    const nc = toggle({}, 3);
    expect(nc).toEqual({ sector: [2], territory: [3] });
    expect(names(getLayerOptions("area", nc, layers, orgById))).toEqual([
      "Western NC",
    ]);
    expect(names(getLayerOptions("region", nc, layers, orgById))).toEqual([
      "Boone",
    ]);
    // Broader filters keep their full option list.
    expect(getLayerOptions("territory", nc, layers, orgById)).toHaveLength(2);
  });

  it("offers orgs inside any of several checked territories", () => {
    const both = toggle(toggle({}, 3), 4);
    expect(both.territory).toEqual([3, 4]);
    expect(names(getLayerOptions("region", both, layers, orgById))).toEqual([
      "Boone",
      "Coral Gables",
    ]);
  });

  it("checks every ancestor when a region is checked", () => {
    expect(toggle({}, 7)).toEqual({
      sector: [2],
      territory: [3],
      area: [5],
      region: [7],
    });
  });

  it("skips a tier an org has no ancestor in", () => {
    expect(toggle({}, 9)).toEqual({ sector: [2], region: [9] });
  });

  it("unchecks narrower choices inside an unchecked org", () => {
    const boone = toggle({}, 7);
    expect(toggle(boone, 3)).toEqual({ sector: [2] });
    expect(toggle(boone, 7)).toEqual({
      sector: [2],
      territory: [3],
      area: [5],
    });
  });

  it("ignores unknown and non-layer orgs", () => {
    expect(toggle({}, 404)).toEqual({});
    expect(toggle({}, 10)).toEqual({});
  });

  it("clears a filter and every narrower one", () => {
    const boone = toggle({}, 7);
    expect(clearLayerFilter(boone, "territory", layers)).toEqual({
      sector: [2],
    });
  });

  it("checks a searched org once", () => {
    const boone = checkOrg({}, orgById.get(7)!, layers, orgById);
    expect(boone.region).toEqual([7]);
    expect(checkOrg(boone, orgById.get(7)!, layers, orgById)).toBe(boone);
  });

  it("scopes to checked orgs without checked descendants", () => {
    // NC narrowed to Western NC; Florida left whole.
    const f = toggle(toggle({}, 5), 4);
    expect(names(getScopeOrgs(f, layers, orgById))).toEqual([
      "Florida",
      "Western NC",
    ]);
  });

  it("filters rows to the scope orgs and below", () => {
    const rows = buildRows(
      [
        leader(2, "admin", "Root", "role"),
        leader(7, "Site Q", "Abe"),
        leader(8, "Site Q", "Cal"),
        leader(9, "Site Q", "Dee"),
      ],
      orgById,
    );
    // No filters: only Nation and the broadest layer's (sector) positions.
    expect(
      filterRows(rows, {}, layers, orgById).map((r) => r.org.name),
    ).toEqual(["Southeast"]);
    const f = toggle(toggle({}, 5), 4);
    // Orgs in scope with nobody listed get no row at all.
    expect(
      filterRows(rows, f, layers, orgById).map(
        (r) => `${r.org.name}: ${(r as LeaderRow).f3Name}`,
      ),
    ).toEqual(["Boone: Abe", "Coral Gables: Cal"]);
  });

  it("never adds a placeholder for an org with nobody listed", () => {
    const rows = buildRows([leader(7, "Site Q", "Abe")], orgById);
    // No filters: Nation and the sector are in view but have nobody listed.
    expect(filterRows(rows, {}, layers, orgById)).toEqual([]);
    // Boone's AO is in view too, with nobody listed.
    expect(filterRows(rows, toggle({}, 7), layers, orgById)).toEqual(rows);
  });
});

describe("sorting", () => {
  const rows = buildRows(
    [
      leader(7, "Site Q", "zed"),
      leader(8, "ITQ", "Abe"),
      leader(3, "Territory Q", null),
    ],
    orgById,
  );

  it("keeps the default order without a sort", () => {
    expect(sortRows(rows, null)).toBe(rows);
  });

  it.each([
    ["org", "asc", ["Boone", "Coral Gables", "North Carolina"]],
    ["org", "desc", ["North Carolina", "Coral Gables", "Boone"]],
    ["title", "asc", ["Coral Gables", "Boone", "North Carolina"]],
  ] as const)("sorts by %s %s", (column, direction, expected) => {
    expect(
      sortRows(rows, { column, direction }).map((r) => r.org.name),
    ).toEqual(expected);
  });

  it("sorts PAX case-insensitively with missing names first", () => {
    expect(
      sortRows(rows, { column: "pax", direction: "asc" }).map((r) => r.f3Name),
    ).toEqual([null, "Abe", "zed"]);
  });

  it("cycles asc, desc, then default", () => {
    const asc = nextSort(null, "pax");
    expect(asc).toEqual({ column: "pax", direction: "asc" });
    const desc = nextSort(asc, "pax");
    expect(desc).toEqual({ column: "pax", direction: "desc" });
    expect(nextSort(desc, "pax")).toBeNull();
    expect(nextSort(desc, "org")).toEqual({ column: "org", direction: "asc" });
  });
});

describe("URL and Map hand-off", () => {
  it("round-trips checked orgs through their ids", () => {
    const filters = toggle(toggle({}, 7), 8);
    const ids = checkedOrgIds(filters, layers);
    expect(ids).toEqual([2, 3, 4, 5, 6, 7, 8]);
    expect(filtersFromOrgIds(ids, layers, orgById)).toEqual(filters);
  });

  it("checks an org and its ancestors, skipping ids outside the layers", () => {
    expect(filtersFromOrgIds([5, 1, 10, 999], layers, orgById)).toEqual({
      sector: [2],
      territory: [3],
      area: [5],
    });
    expect(filtersFromOrgIds([], layers, orgById)).toEqual({});
  });

  it("opens the Map on the narrowest layer with exactly one checked org", () => {
    // One sector, one territory, two areas → the territory.
    expect(
      mapFocusOrgId({ sector: [2], territory: [3], area: [5, 6] }, layers),
    ).toBe(3);
    // A single region wins over everything broader.
    expect(mapFocusOrgId(toggle({}, 7), layers)).toBe(7);
    // Two territories and nothing narrower → the sector.
    expect(mapFocusOrgId(toggle(toggle({}, 3), 4), layers)).toBe(2);
    expect(mapFocusOrgId({}, layers)).toBeNull();
    expect(mapFocusOrgId({ sector: [2, 99] }, layers)).toBeNull();
  });
});

describe("groupRowsByOrg", () => {
  it("groups rows by org in first-appearance order", () => {
    const rows = filterRows(
      buildRows(
        [
          leader(7, "Site Q", "Abe"),
          leader(8, "Site Q", "Cal"),
          leader(7, "IT Q", "Bo"),
        ],
        orgById,
      ),
      toggle(toggle({}, 5), 4),
      layers,
      orgById,
    );
    expect(
      groupRowsByOrg(rows).map((g) => [g.org.name, g.rows.length, g.empty]),
    ).toEqual([
      ["Boone", 2, false],
      ["Coral Gables", 1, false],
    ]);
  });
});

// Positions: Nant'an and Site Q for every region, AO Q for every AO, a
// sector-wide Sector Q, a position at no level, Boone's own Comz Q, and an AO
// position Boone defines for its AOs.
const POSITIONS: PositionDef[] = [
  { id: 1, name: "Nant'an", orgType: "region", orgId: null },
  { id: 2, name: "Site Q", orgType: "region", orgId: null },
  { id: 3, name: "AO Q", orgType: "ao", orgId: null },
  { id: 4, name: "Sector Q", orgType: "sector", orgId: null },
  { id: 5, name: "Chaplain", orgType: null, orgId: null },
  { id: 6, name: "Comz Q", orgType: "region", orgId: 7 },
  { id: 7, name: "Coffeeteria Q", orgType: "ao", orgId: 7 },
  { id: 8, name: "Comz Q", orgType: "region", orgId: null },
];

function positionLeader(orgId: number, positionId: number, f3Name: string) {
  return {
    ...leader(orgId, POSITIONS.find((p) => p.id === positionId)!.name, f3Name),
    id: positionId,
  };
}

const describeRow = (r: TableRow) =>
  isLeaderRow(r)
    ? `${r.org.name}: ${r.title} = ${r.f3Name}`
    : `${r.org.name}: ${r.title} = open`;

describe("positionsForOrg", () => {
  it("gives an org its level's shared positions, its own, and any-level ones", () => {
    const names = (orgId: number) =>
      positionsForOrg(orgById.get(orgId)!, POSITIONS).map((p) => p.id);
    // Boone: Nant'an, Site Q, Chaplain, its own Comz Q, and the shared Comz Q.
    expect(names(7)).toEqual([1, 2, 5, 6, 8]);
    // Coral Gables does not get Boone's Comz Q.
    expect(names(8)).toEqual([1, 2, 5, 8]);
    // Boone's AO gets the AO positions, including the one Boone defines.
    expect(names(10)).toEqual([3, 5, 7]);
    expect(names(2)).toEqual([4, 5]);
  });
});

describe("filterRows with positions", () => {
  const rows = buildRows(
    [
      positionLeader(7, 1, "Abe"),
      positionLeader(8, 1, "Cal"),
      positionLeader(10, 3, "Skip"),
      leader(7, "admin", "Root", "role"),
    ],
    orgById,
  );

  it("adds a row per open position when Show open positions is on", () => {
    const shown = filterRows(rows, toggle({}, 7), layers, orgById, POSITIONS, {
      showPositions: true,
      showRoles: true,
      positionIds: [],
      showOpen: true,
      roleKeys: [],
      showNearestRoles: false,
      showOpenRoles: false,
    });
    expect(shown.map(describeRow)).toEqual([
      "Boone: admin = Root",
      "Boone: Chaplain = open",
      "Boone: Comz Q = open",
      "Boone: Comz Q = open",
      "Boone: Nant'an = Abe",
      "Boone: Site Q = open",
      "Some AO: AO Q = Skip",
      "Some AO: Chaplain = open",
      "Some AO: Coffeeteria Q = open",
    ]);
  });

  it("shows an org with nobody listed only through its open positions", () => {
    const placeholders = filterRows(
      rows,
      toggle({}, 4),
      layers,
      orgById,
      POSITIONS,
      {
        showPositions: true,
        showRoles: true,
        positionIds: [],
        showOpen: true,
        roleKeys: [],
        showNearestRoles: false,
        showOpenRoles: false,
      },
    ).filter((r) => !isLeaderRow(r));
    expect(placeholders.map(describeRow)).toEqual([
      "Florida: Chaplain = open",
      "Miami: Chaplain = open",
      "Coral Gables: Chaplain = open",
      "Coral Gables: Comz Q = open",
      "Coral Gables: Site Q = open",
    ]);
    // With no positions defined, there is nothing open to show.
    expect(
      filterRows(rows, toggle({}, 4), layers, orgById, [], {
        showPositions: true,
        showRoles: true,
        positionIds: [],
        showOpen: true,
        roleKeys: [],
        showNearestRoles: false,
        showOpenRoles: false,
      }).filter((r) => !isLeaderRow(r)),
    ).toEqual([]);
  });

  it("leaves unfilled positions out when Show open positions is off", () => {
    // Florida and Miami have nobody listed, so they don't appear at all.
    expect(
      filterRows(rows, toggle({}, 4), layers, orgById, POSITIONS).map(
        describeRow,
      ),
    ).toEqual(["Coral Gables: Nant'an = Cal"]);
  });

  it("lists a checked position at every org nationwide when no org filter is set", () => {
    const shown = filterRows(rows, {}, layers, orgById, POSITIONS, {
      showPositions: true,
      showRoles: true,
      positionIds: [1],
      showOpen: false,
      roleKeys: [],
      showNearestRoles: false,
      showOpenRoles: false,
    });
    // No roles.
    expect(shown.map(describeRow)).toEqual([
      "Boone: Nant'an = Abe",
      "Coral Gables: Nant'an = Cal",
    ]);
    expect(
      filterRows(rows, {}, layers, orgById, POSITIONS, {
        showPositions: true,
        showRoles: true,
        positionIds: [1],
        showOpen: true,
        roleKeys: [],
        showNearestRoles: false,
        showOpenRoles: false,
      }).map(describeRow),
    ).toEqual([
      "Boone: Nant'an = Abe",
      "Coral Gables: Nant'an = Cal",
      "Orphan Region: Nant'an = open",
    ]);
  });

  it("filters positions without touching roles, even one whose id matches", () => {
    // The admin role's id is 5, the same as Chaplain's position id: checking
    // Chaplain doesn't pick or hide the admin, whose Role filter is "All".
    expect(
      filterRows(rows, toggle({}, 7), layers, orgById, POSITIONS, {
        showPositions: true,
        showRoles: true,
        positionIds: [5],
        showOpen: false,
        roleKeys: [],
        showNearestRoles: false,
        showOpenRoles: false,
      }).map(describeRow),
    ).toEqual(["Boone: admin = Root"]);
  });

  it("narrows a checked position to the org filters", () => {
    expect(
      filterRows(rows, toggle({}, 4), layers, orgById, POSITIONS, {
        showPositions: true,
        showRoles: true,
        positionIds: [1, 3],
        showOpen: false,
        roleKeys: [],
        showNearestRoles: false,
        showOpenRoles: false,
      }).map(describeRow),
    ).toEqual(["Coral Gables: Nant'an = Cal"]);
  });

  it("sorts open rows last by PAX and by name by Position/Role", () => {
    const shown = filterRows(rows, toggle({}, 8), layers, orgById, POSITIONS, {
      showPositions: true,
      showRoles: true,
      positionIds: [],
      showOpen: true,
      roleKeys: [],
      showNearestRoles: false,
      showOpenRoles: false,
    });
    expect(
      sortRows(shown, { column: "pax", direction: "asc" }).map(describeRow),
    ).toEqual([
      "Coral Gables: Nant'an = Cal",
      "Coral Gables: Chaplain = open",
      "Coral Gables: Comz Q = open",
      "Coral Gables: Site Q = open",
    ]);
    expect(
      sortRows(shown, { column: "title", direction: "desc" }).map(describeRow),
    ).toEqual([
      "Coral Gables: Site Q = open",
      "Coral Gables: Nant'an = Cal",
      "Coral Gables: Comz Q = open",
      "Coral Gables: Chaplain = open",
    ]);
  });

  it("does not count an org with only open rows as having anyone listed", () => {
    const shown = filterRows(rows, toggle({}, 4), layers, orgById, POSITIONS, {
      showPositions: true,
      showRoles: true,
      positionIds: [],
      showOpen: true,
      roleKeys: [],
      showNearestRoles: false,
      showOpenRoles: false,
    });
    expect(groupRowsByOrg(shown).map((g) => [g.org.name, g.empty])).toEqual([
      ["Florida", true],
      ["Miami", true],
      ["Coral Gables", false],
    ]);
  });
});

describe("positionOptionGroups and roleOptionGroups", () => {
  const shape = (
    groups: {
      label: string;
      tiers: {
        label: string;
        options: { id: number | string; name: string }[];
      }[];
    }[],
  ) =>
    groups.map((g) => [
      g.label,
      g.tiers.map((t) => [
        t.label,
        t.options.map((o) => `${String(o.id)}=${o.name}`),
      ]),
    ]);

  it("gives each level with positions an SLT tier, positions only", () => {
    expect(
      shape(positionOptionGroups(POSITIONS, orgById, (t) => t.toUpperCase())),
    ).toEqual([
      ["All levels", [["SLT", ["5=Chaplain"]]]],
      ["SECTOR", [["SLT", ["4=Sector Q"]]]],
      [
        "REGION",
        [["SLT", ["8=Comz Q", "6=Comz Q (Boone)", "1=Nant'an", "2=Site Q"]]],
      ],
      ["AO", [["SLT", ["3=AO Q", "7=Coffeeteria Q (Boone)"]]]],
    ]);
  });

  it("gives each present level a Roles tier, roles only", () => {
    expect(
      shape(
        roleOptionGroups(["nation", "sector", "region", "ao"], (t) =>
          t.toUpperCase(),
        ),
      ),
    ).toEqual([
      ["NATION", [["Roles", ["nation.admin=Admin", "nation.editor=Editor"]]]],
      ["SECTOR", [["Roles", ["sector.admin=Admin", "sector.editor=Editor"]]]],
      ["REGION", [["Roles", ["region.admin=Admin", "region.editor=Editor"]]]],
      ["AO", [["Roles", ["ao.admin=Admin", "ao.editor=Editor"]]]],
    ]);
  });
});

describe("filterRows with roles and nearest roles", () => {
  const options = (o: Partial<TableOptions>): TableOptions => ({
    ...DEFAULT_TABLE_OPTIONS,
    ...o,
  });
  const rows = buildRows(
    [
      leader(1, "admin", "Mainframe", "role"),
      leader(1, "editor", "Patch", "role"),
      leader(3, "admin", "Tarheel", "role"),
      leader(7, "editor", "Local", "role"),
      positionLeader(7, 1, "Abe"),
    ],
    orgById,
  );

  it("lists Nation's rows on the landing view, and its open roles", () => {
    // No org filter and nothing picked: Nation and the broadest layer.
    expect(
      filterRows(rows, {}, layers, orgById, POSITIONS).map(describeRow),
    ).toEqual(["Nation: admin = Mainframe", "Nation: editor = Patch"]);
    // With Show open roles: Nation's missing editor, and the sector's roles.
    const noEditor = buildRows(
      [leader(1, "admin", "Mainframe", "role")],
      orgById,
    );
    expect(
      filterRows(
        noEditor,
        {},
        layers,
        orgById,
        POSITIONS,
        options({ showOpenRoles: true }),
      ).map(describeRow),
    ).toEqual([
      "Nation: admin = Mainframe",
      "Nation: editor = open",
      "Southeast: admin = open",
      "Southeast: editor = open",
    ]);
  });

  it("keeps checked roles at the checked level only, with checked positions", () => {
    expect(
      filterRows(rows, {}, layers, orgById, POSITIONS, {
        ...DEFAULT_TABLE_OPTIONS,
        roleKeys: [roleKey("region", "editor"), roleKey("nation", "admin")],
        positionIds: [1],
      }).map(describeRow),
    ).toEqual([
      "Nation: admin = Mainframe",
      "Boone: editor = Local",
      "Boone: Nant'an = Abe",
    ]);
  });

  it("keeps the Role filter apart from positions and open positions", () => {
    expect(
      filterRows(
        rows,
        toggle({}, 7),
        layers,
        orgById,
        POSITIONS,
        options({ showOpen: true, roleKeys: [roleKey("region", "editor")] }),
      ).map(describeRow),
    ).toEqual([
      "Boone: Chaplain = open",
      "Boone: Comz Q = open",
      "Boone: Comz Q = open",
      "Boone: editor = Local",
      "Boone: Nant'an = Abe",
      "Boone: Site Q = open",
      "Some AO: AO Q = open",
      "Some AO: Chaplain = open",
      "Some AO: Coffeeteria Q = open",
    ]);
  });

  it("hides positions (and open ones) or roles (and nearest ones) when turned off", () => {
    const shown = (o: Partial<TableOptions>) =>
      filterRows(
        rows,
        toggle({}, 7),
        layers,
        orgById,
        POSITIONS,
        options({ showOpen: true, showNearestRoles: true, ...o }),
      ).map(describeRow);
    expect(shown({ showPositions: false })).toEqual([
      "Boone: admin = Tarheel",
      "Boone: editor = Local",
      "Some AO: admin = Tarheel",
      "Some AO: editor = Local",
    ]);
    expect(shown({ showRoles: false })).toEqual([
      "Boone: Chaplain = open",
      "Boone: Comz Q = open",
      "Boone: Comz Q = open",
      "Boone: Nant'an = Abe",
      "Boone: Site Q = open",
      "Some AO: AO Q = open",
      "Some AO: Chaplain = open",
      "Some AO: Coffeeteria Q = open",
    ]);
    expect(shown({ showPositions: false, showRoles: false })).toEqual([]);
  });

  it("adds the nearest ancestor's admins to orgs with no role holder", () => {
    const shown = filterRows(
      rows,
      toggle({}, 4),
      layers,
      orgById,
      POSITIONS,
      options({ showNearestRoles: true }),
    );
    // Florida, Miami and Coral Gables have no roles: Nation's admin and its
    // editor.
    expect(shown.map(describeRow)).toEqual([
      "Florida: admin = Mainframe",
      "Florida: editor = Patch",
      "Miami: admin = Mainframe",
      "Miami: editor = Patch",
      "Coral Gables: admin = Mainframe",
      "Coral Gables: editor = Patch",
    ]);
    const via = shown.find(
      (r) => isLeaderRow(r) && r.org.name === "Miami",
    ) as LeaderRow;
    expect(via.via?.name).toBe("Nation");
    expect(new Set(shown.map((r) => r.key)).size).toBe(shown.length);
  });

  it("adds an open row per role an org in view has nobody in", () => {
    const shown = (o: Partial<TableOptions>) =>
      filterRows(rows, toggle({}, 4), layers, orgById, POSITIONS, options(o))
        .filter((r) => !isLeaderRow(r))
        .map(describeRow);
    // Florida, Miami and Coral Gables have no admin and no editor.
    expect(shown({ showOpenRoles: true })).toEqual([
      "Florida: admin = open",
      "Florida: editor = open",
      "Miami: admin = open",
      "Miami: editor = open",
      "Coral Gables: admin = open",
      "Coral Gables: editor = open",
    ]);
    // Only the checked roles, and none while roles are hidden.
    expect(shown({ showOpenRoles: true, roleKeys: ["region.editor"] })).toEqual(
      ["Coral Gables: editor = open"],
    );
    expect(shown({ showOpenRoles: true, showRoles: false })).toEqual([]);
    expect(shown({})).toEqual([]);
  });

  it("puts an org's nearest admins before its other rows, whatever their titles", () => {
    const shown = filterRows(
      buildRows(
        [
          leader(1, "Zone admin", "Mainframe", "role"),
          positionLeader(8, 1, "Cal"),
        ],
        orgById,
      ),
      toggle({}, 8),
      layers,
      orgById,
      POSITIONS,
      options({ showNearestRoles: true }),
    );
    expect(shown.map(describeRow)).toEqual([
      "Coral Gables: Zone admin = Mainframe",
      "Coral Gables: Nant'an = Cal",
    ]);
    expect(shown.filter(isNearestRoleRow)).toHaveLength(1);
  });

  it("rolls up each role on its own, from the nearest ancestor that has it", () => {
    const shown = filterRows(
      rows,
      toggle({}, 7),
      layers,
      orgById,
      POSITIONS,
      options({ showNearestRoles: true }),
    );
    // Boone has an editor but no admin: it borrows North Carolina's admin
    // only. Its AO has neither: North Carolina's admin and Boone's editor.
    expect(shown.map(describeRow)).toEqual([
      "Boone: admin = Tarheel",
      "Boone: editor = Local",
      "Boone: Nant'an = Abe",
      "Some AO: admin = Tarheel",
      "Some AO: editor = Local",
    ]);
    // North Carolina has an admin of its own but no editor.
    const viaRows = filterRows(
      rows,
      toggle({}, 3),
      layers,
      orgById,
      POSITIONS,
      options({ showNearestRoles: true }),
    ).filter(isNearestRoleRow);
    expect(
      viaRows.map((r) => `${r.org.name}: ${r.title} via ${r.via.name}`),
    ).toEqual([
      "North Carolina: editor via Nation",
      "Western NC: admin via North Carolina",
      "Western NC: editor via Nation",
      "Boone: admin via North Carolina",
      "Some AO: admin via North Carolina",
      "Some AO: editor via Boone",
    ]);
  });

  it("rolls up only the checked roles, at the org in view's level", () => {
    const shown = filterRows(
      rows,
      toggle({}, 4),
      layers,
      orgById,
      POSITIONS,
      options({
        showNearestRoles: true,
        showOpenRoles: false,
        roleKeys: [roleKey("region", "admin")],
      }),
    );
    expect(shown.map(describeRow)).toEqual(["Coral Gables: admin = Mainframe"]);
  });
});
