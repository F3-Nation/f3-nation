// @vitest-environment jsdom
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import type { LeaderEntry, Org, OrgDetail, PositionDef } from "../_lib/types";
import { fetchLeadership, fetchLeadershipAos, fetchOrgById } from "../_lib/api";
import type { LeadershipData } from "../_lib/api";
import { downloadCsv } from "../_lib/leadership-csv";
import { useAoSearch } from "../_lib/use-ao-search";
import { DEFAULT_TABLE_OPTIONS } from "../_lib/leadership-table";
import { captureException } from "@acme/observability/browser";
import { MAX_AO_LOOKUPS, OrgTable } from "./org-table";

vi.mock("../_lib/api", () => ({
  fetchLeadership: vi.fn(),
  fetchLeadershipAos: vi.fn(),
  fetchOrgById: vi.fn(),
}));
vi.mock(import("../_lib/leadership-csv"), async (importOriginal) => ({
  ...(await importOriginal()),
  downloadCsv: vi.fn(),
}));
vi.mock("@acme/observability/browser", () => ({ captureException: vi.fn() }));
vi.mock("../_lib/use-ao-search", () => ({
  useAoSearch: vi.fn(() => ({ results: [], loading: false, error: false })),
}));

const org = (
  id: number,
  name: string,
  orgType: Org["orgType"],
  parentId: number | null,
): Org => ({ id, name, orgType, parentId });

// The API lists every active org, with or without locations.
const ORGS: Org[] = [
  org(1, "Nation", "nation", null),
  org(2, "Southeast", "sector", 1),
  org(3, "North Carolina", "territory", 2),
  org(4, "Florida", "territory", 2),
  org(5, "Western NC", "area", 3),
  org(6, "Miami", "area", 4),
  org(7, "Boone", "region", 5),
  org(8, "Coral Gables", "region", 6),
];

const LEADERS: LeaderEntry[] = [
  {
    orgId: 7,
    kind: "position",
    id: 1,
    title: "Nant'an",
    userId: 11,
    f3Name: "Switchback",
    avatarUrl: null,
    homeRegionName: "Boone",
  },
  {
    orgId: 8,
    kind: "position",
    id: 1,
    title: "Nant'an",
    userId: 12,
    f3Name: "Gator",
    avatarUrl: "https://example.com/g.png",
    homeRegionName: null,
  },
  {
    orgId: 2,
    kind: "role",
    id: 3,
    title: "admin",
    userId: 13,
    f3Name: null,
    avatarUrl: null,
    homeRegionName: null,
  },
];

beforeEach(() => {
  // No region has AOs unless a test says so.
  vi.mocked(fetchLeadershipAos).mockResolvedValue({
    orgs: [],
    positions: [],
    leaders: [],
  });
});

afterEach(() => {
  cleanup();
  vi.mocked(fetchLeadership).mockReset();
  vi.mocked(fetchLeadershipAos).mockReset();
  vi.mocked(fetchOrgById).mockReset();
  vi.mocked(captureException).mockClear();
  vi.mocked(downloadCsv).mockReset();
});

/**
 * Waits for checked regions' AO loads to finish, so the summary line no longer
 * ends in "Loading AOs…" (slow CI runners can still be loading when the table
 * first appears).
 */
async function aosSettled() {
  await waitFor(() => expect(screen.queryByText(/Loading AOs…/)).toBeNull());
}

function bodyRows() {
  return within(screen.getByRole("table")).getAllByRole("row").slice(1);
}

/** Body rows for people, leaving out open positions. */
function leaderRows() {
  return bodyRows().filter((r) => !r.hasAttribute("data-open"));
}

/** The table loaded; `initialOrgIds` pre-checks filters (none: sectors only). */
async function renderLoaded(initialOrgIds: number[] = []) {
  vi.mocked(fetchLeadership).mockResolvedValue({
    orgs: ORGS,
    positions: [],
    leaders: LEADERS,
  });
  render(
    <OrgTable
      viewSwitcher={<span>switcher</span>}
      initialOrgIds={initialOrgIds}
    />,
  );
  await screen.findByRole("table");
  await aosSettled();
}

const SOUTHEAST = 2;

const POSITIONS: PositionDef[] = [
  { id: 1, name: "Nant'an", orgType: "region", orgId: null },
  { id: 2, name: "Site Q", orgType: "region", orgId: null },
  { id: 4, name: "Sector Q", orgType: "sector", orgId: null },
  { id: 6, name: "Comz Q", orgType: "region", orgId: 7 },
];

async function renderWithPositions(
  props: Partial<React.ComponentProps<typeof OrgTable>> = {},
  { aosPending = false } = {},
) {
  vi.mocked(fetchLeadership).mockResolvedValue({
    orgs: ORGS,
    positions: POSITIONS,
    leaders: LEADERS,
  });
  render(<OrgTable viewSwitcher={<span>switcher</span>} {...props} />);
  await screen.findByRole("table");
  if (!aosPending) await aosSettled();
}

// jsdom role queries over the whole table run many times slower on CI runners
// than locally, so the default 5s per test is too tight there.
describe("OrgTable", { timeout: 20_000 }, () => {
  it("lists only Nation and sector positions, without children, when no filter is set", async () => {
    await renderLoaded();
    expect(screen.getByText("0 positions · 1 role")).toBeTruthy();
    // Nation has nobody listed, so it has no row.
    const [sectorRow, ...rest] = bodyRows();
    expect(rest).toHaveLength(0);
    expect(within(sectorRow!).getAllByRole("cell")[0]!.textContent).toBe(
      "Southeast (Sector)",
    );
    expect(sectorRow!.textContent).toContain("admin");
  });

  it("lists every leader with avatar, title, kind, level, and org", async () => {
    await renderLoaded([SOUTHEAST]);
    expect(screen.getByText("switcher")).toBeTruthy();
    expect(screen.getByText("2 positions · 1 role")).toBeTruthy();
    const [sectorRow, booneRow, gablesRow] = leaderRows();
    expect(sectorRow!.textContent).toContain("Unknown");
    expect(sectorRow!.textContent).toContain("role");
    expect(sectorRow!.textContent).toContain("Southeast (Sector)");
    const headers = within(screen.getByRole("table"))
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    expect(headers).toEqual(["Org↕", "PAX↕", "Position/Role↕"]);
    expect(within(booneRow!).getAllByRole("cell")[0]!.textContent).toBe(
      "Boone (Region)",
    );
    expect(within(booneRow!).getByRole("rowheader").textContent).toBe(
      "SSwitchback (Boone)",
    );
    // No home region: no parentheses.
    expect(within(gablesRow!).getByRole("rowheader").textContent).toBe("Gator");
    expect(booneRow!.textContent).toContain("S"); // initials avatar
    expect(gablesRow!.querySelector("img")?.getAttribute("src")).toBe(
      "https://example.com/g.png",
    );
  });

  const filterButton = (label: string) =>
    screen.getByRole("button", { name: new RegExp(`^${label} `) });

  function openFilter(label: string) {
    fireEvent.click(filterButton(label));
    return screen.getByRole("dialog", { name: `${label} filter` });
  }

  /** A checkbox pinned at the top of the Position or Role filter. */
  function pinnedBox(filter: "Position" | "Role", name: string) {
    const dialog =
      screen.queryByRole("dialog", { name: `${filter} filter` }) ??
      openFilter(filter);
    return within(dialog).getByRole<HTMLInputElement>("checkbox", { name });
  }

  /** Click a pinned checkbox, then close the filter. */
  function clickPinned(filter: "Position" | "Role", name: string) {
    fireEvent.click(pinnedBox(filter, name));
    fireEvent.click(document.body);
  }

  it("narrows the table when a territory is checked", async () => {
    await renderLoaded();
    const dialog = openFilter("Territory");
    fireEvent.click(within(dialog).getByLabelText("North Carolina"));

    expect(filterButton("Sector").textContent).toContain("Southeast");
    expect(filterButton("Territory").textContent).toContain("North Carolina");
    expect(leaderRows()).toHaveLength(1);
    expect(screen.getByText("1 position · 0 roles")).toBeTruthy();
  });

  it("keeps selections while searching territory options", async () => {
    await renderLoaded();
    const dialog = openFilter("Territory");
    fireEvent.click(within(dialog).getByLabelText("North Carolina"));
    const search = within(dialog).getByRole("searchbox");

    fireEvent.change(search, { target: { value: "flo" } });
    expect(within(dialog).queryByLabelText("North Carolina")).toBeNull();
    fireEvent.click(within(dialog).getByLabelText("Florida"));
    expect(filterButton("Territory").textContent).toContain("2 selected");
    expect(leaderRows()).toHaveLength(2);

    fireEvent.change(search, { target: { value: "zzz" } });
    expect(within(dialog).getByText("No matches")).toBeTruthy();
  });

  it("offers regions only from the selected territories", async () => {
    await renderLoaded();
    const regionNames = () =>
      within(openFilter("Region"))
        .getAllByRole("checkbox")
        .map((checkbox) => checkbox.parentElement!.textContent);

    const territoryDialog = openFilter("Territory");
    fireEvent.click(within(territoryDialog).getByLabelText("North Carolina"));
    fireEvent.click(filterButton("Territory"));
    expect(regionNames()).toEqual(["Boone"]);

    fireEvent.click(filterButton("Region"));
    fireEvent.click(within(openFilter("Territory")).getByLabelText("Florida"));
    fireEvent.click(filterButton("Territory"));
    expect(regionNames()).toEqual(["Boone", "Coral Gables"]);
  });

  it("closes the filter on Escape and returns focus to its button", async () => {
    await renderLoaded();
    openFilter("Territory");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(filterButton("Territory"));
  });

  it("keeps the filter open until focus moves outside it", async () => {
    await renderLoaded();
    const dialog = openFilter("Territory");
    const [firstBox, secondBox] = within(dialog).getAllByRole("checkbox");

    fireEvent.blur(firstBox!, { relatedTarget: secondBox });
    expect(screen.getByRole("dialog")).toBeTruthy();

    fireEvent.blur(secondBox!, { relatedTarget: filterButton("Area") });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes the filter on an outside click", async () => {
    await renderLoaded();
    openFilter("Region");

    fireEvent.click(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("restores the sector rows when territories are cleared", async () => {
    await renderLoaded();
    const dialog = openFilter("Territory");
    fireEvent.click(within(dialog).getByLabelText("North Carolina"));
    fireEvent.click(within(dialog).getByLabelText("Florida"));

    fireEvent.click(within(dialog).getByRole("button", { name: "Clear" }));
    expect(filterButton("Territory").textContent).toContain("All");
    expect(leaderRows()).toHaveLength(3);
  });

  it("closes the filter when its button is clicked again", async () => {
    await renderLoaded();
    openFilter("Territory");

    fireEvent.click(filterButton("Territory"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("sorts by a column header: asc, desc, then default", async () => {
    await renderLoaded([SOUTHEAST]);
    const paxHeader = () => screen.getByRole("columnheader", { name: /PAX/ });
    const names = () =>
      leaderRows().map((r) => within(r).getByRole("rowheader").textContent);
    fireEvent.click(within(paxHeader()).getByRole("button"));
    expect(paxHeader().getAttribute("aria-sort")).toBe("ascending");
    expect(paxHeader().textContent).toBe("PAX▲");
    // Missing names sort first; Gator has a photo, so no initials.
    expect(names()).toEqual(["?Unknown", "Gator", "SSwitchback (Boone)"]);
    fireEvent.click(within(paxHeader()).getByRole("button"));
    expect(paxHeader().getAttribute("aria-sort")).toBe("descending");
    expect(names()).toEqual(["SSwitchback (Boone)", "Gator", "?Unknown"]);
    fireEvent.click(within(paxHeader()).getByRole("button"));
    expect(paxHeader().getAttribute("aria-sort")).toBe("none");
    expect(names()).toEqual(["?Unknown", "SSwitchback (Boone)", "Gator"]);
  });

  it("downloads the filtered rows in the current sort as CSV", async () => {
    await renderLoaded();
    fireEvent.click(within(openFilter("Region")).getByLabelText("Boone"));
    // Not until the region's AOs are in.
    const download = () =>
      screen.getByRole<HTMLButtonElement>("button", { name: "Download CSV" });
    expect(download().disabled).toBe(true);
    await waitFor(() => expect(download().disabled).toBe(false));
    fireEvent.click(download());
    expect(downloadCsv).toHaveBeenCalledTimes(1);
    const [csv, filename] = vi.mocked(downloadCsv).mock.calls[0]!;
    expect(csv.split("\r\n")).toEqual([
      "Org,Level,PAX,Home Region,Position/Role,Type",
      "Boone,Region,Switchback,Boone,Nant'an,Position",
      "",
    ]);
    expect(filename).toMatch(/^f3-positions-and-roles-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  it("restores filters from initial ids and keeps the URL and Map focus current", async () => {
    window.history.replaceState(null, "", "?view=table&orgs=5");
    vi.mocked(fetchLeadership).mockResolvedValue({
      orgs: ORGS,
      positions: [],
      leaders: LEADERS,
    });
    const onMapFocusChange = vi.fn();
    render(
      <OrgTable initialOrgIds={[5]} onMapFocusChange={onMapFocusChange} />,
    );
    await screen.findByRole("table");
    // Western NC plus its ancestors are checked; only Boone's row is in scope.
    expect(filterButton("Area").textContent).toContain("Western NC");
    expect(filterButton("Territory").textContent).toContain("North Carolina");
    expect(leaderRows()).toHaveLength(1);
    // The URL is written in an effect just after the table first renders.
    await waitFor(() =>
      expect(window.location.search).toBe("?view=table&orgs=2,3,5"),
    );
    expect(onMapFocusChange).toHaveBeenLastCalledWith(5);

    // A second territory: the Map would open on the single sector.
    fireEvent.click(within(openFilter("Territory")).getByLabelText("Florida"));
    expect(window.location.search).toBe("?view=table&orgs=2,3,4,5");
    expect(onMapFocusChange).toHaveBeenLastCalledWith(5);
    fireEvent.click(
      within(openFilter("Area")).getByRole("button", { name: "Clear" }),
    );
    expect(window.location.search).toBe("?view=table&orgs=2,3,4");
    expect(onMapFocusChange).toHaveBeenLastCalledWith(2);
  });

  it("clears every filter and checkbox at once, shown only while one is off its default", async () => {
    await renderLoaded();
    const clearAll = () =>
      screen.queryByRole("button", { name: "Clear filters" });
    expect(clearAll()).toBeNull();

    fireEvent.click(within(openFilter("Region")).getByLabelText("Boone"));
    fireEvent.click(document.body);
    expect(bodyRows()).toHaveLength(1);
    fireEvent.click(clearAll()!);

    expect(clearAll()).toBeNull();
    for (const label of ["Sector", "Territory", "Area", "Region"]) {
      expect(filterButton(label).textContent).toContain("All");
    }
    // Back to Nation and sector positions only (Nation has nobody listed).
    expect(bodyRows()).toHaveLength(1);
    expect(window.location.search).toBe("?view=table");

    // The pinned checkboxes go back to their defaults too, and a checkbox off
    // its default is enough to offer Clear filters.
    clickPinned("Position", "Show Positions");
    clickPinned("Role", "Show open roles");
    clickPinned("Role", "Show nearest roles");
    expect(window.location.search).toBe(
      "?view=table&hide=positions&openRoles=1&nearest=1",
    );
    fireEvent.click(clearAll()!);
    expect(clearAll()).toBeNull();
    expect(window.location.search).toBe("?view=table");
    const state = (filter: "Position" | "Role", names: string[]) =>
      names.map((n) => pinnedBox(filter, n).checked);
    expect(
      state("Position", ["Show Positions", "Show open positions"]),
    ).toEqual([true, false]);
    fireEvent.click(document.body);
    expect(
      state("Role", ["Show Roles", "Show open roles", "Show nearest roles"]),
    ).toEqual([true, false, false]);
  });

  // The filter's group headings, and its options below the pinned settings.
  const headingsIn = (d: HTMLElement) =>
    [...d.querySelectorAll("[data-group-heading]")].map((h) => h.textContent);
  const labelsIn = (d: HTMLElement) =>
    within(d)
      .getAllByRole("checkbox")
      .filter((c) => !c.closest("[data-pinned]"))
      .map((c) => c.closest("label")!.textContent);
  // A checkbox under the filter's nth group heading.
  const inGroup = (d: HTMLElement, n: number, name: string) =>
    within(
      d.querySelectorAll("[data-group-heading]")[n]!.parentElement!,
    ).getByRole("checkbox", { name });

  it("offers positions in SLT tiers per level, and a tier checks all of it", async () => {
    window.history.replaceState(null, "", "./");
    await renderWithPositions();
    const dialog = openFilter("Position");
    // Positions only: a heading per level with positions, each an SLT tier.
    expect(headingsIn(dialog)).toEqual(["Sector", "Region"]);
    expect(labelsIn(dialog)).toEqual([
      "SLT",
      "Sector Q",
      "SLT",
      "Comz Q (Boone)",
      "Nant'an",
      "Site Q",
    ]);

    // Checking a tier checks all of it; unchecking clears it; some is "mixed".
    const regionTier = (name: string) => inGroup(dialog, 1, name);
    fireEvent.click(regionTier("SLT"));
    expect(filterButton("Position").textContent).toContain("3 selected");
    expect(window.location.search).toBe("?view=table&positions=6,1,2");
    fireEvent.click(regionTier("SLT"));
    expect(filterButton("Position").textContent).toContain("All");
    fireEvent.click(regionTier("Site Q"));
    expect(regionTier("SLT").getAttribute("aria-checked")).toBe("mixed");
    fireEvent.click(regionTier("Site Q"));

    // While searching, the tier checkbox still checks the whole tier.
    fireEvent.change(within(dialog).getByRole("searchbox"), {
      target: { value: "nant" },
    });
    fireEvent.click(inGroup(dialog, 0, "SLT"));
    expect(filterButton("Position").textContent).toContain("3 selected");
    expect(inGroup(dialog, 0, "SLT").getAttribute("aria-checked")).toBe("true");
  });

  it("offers roles in a Roles tier per level, and filters rows to the checked ones", async () => {
    window.history.replaceState(null, "", "./");
    await renderWithPositions();
    const roles = openFilter("Role");
    expect(headingsIn(roles)).toEqual([
      "Nation",
      "Sector",
      "Territory",
      "Area",
      "Region",
    ]);
    expect(labelsIn(roles).slice(0, 3)).toEqual(["Roles", "Admin", "Editor"]);
    // Region Roles: role rows at regions only. Southeast's admin stays out.
    fireEvent.click(inGroup(roles, 4, "Roles"));
    expect(window.location.search).toBe(
      "?view=table&roles=region.admin,region.editor",
    );
    expect(
      screen.getByText("No positions or roles match these filters."),
    ).toBeTruthy();
  });

  it("searches positions, and filters rows to the checked one nationwide", async () => {
    window.history.replaceState(null, "", "./");
    await renderWithPositions();
    const dialog = openFilter("Position");
    // Searching hides tiers and headings with no match.
    fireEvent.change(within(dialog).getByRole("searchbox"), {
      target: { value: "nant" },
    });
    expect(headingsIn(dialog)).toEqual(["Region"]);
    expect(labelsIn(dialog)).toEqual(["SLT", "Nant'an"]);

    fireEvent.click(within(dialog).getByLabelText("Nant'an"));
    fireEvent.click(document.body);
    // No org filter: the position at every region nationwide. Roles keep
    // their own (unfiltered) view: Southeast's admin.
    expect(filterButton("Position").textContent).toContain("Nant'an");
    expect(bodyRows().map((r) => r.textContent)).toEqual([
      expect.stringContaining("Southeast (Sector)"),
      expect.stringContaining("Boone (Region)"),
      expect.stringContaining("Coral Gables (Region)"),
    ]);
    expect(window.location.search).toBe("?view=table&positions=1");
  });

  it("clears the Position filter with its own Clear and with Clear filters", async () => {
    window.history.replaceState(null, "", "./");
    await renderWithPositions({
      initialTableOptions: { ...DEFAULT_TABLE_OPTIONS, positionIds: [1] },
    });
    expect(filterButton("Position").textContent).toContain("Nant'an");

    // Checking and unchecking another position, then the filter's own Clear.
    let dialog = openFilter("Position");
    fireEvent.click(within(dialog).getByLabelText("Site Q"));
    expect(filterButton("Position").textContent).toContain("2 selected");
    fireEvent.click(within(dialog).getByLabelText("Site Q"));
    expect(filterButton("Position").textContent).toContain("Nant'an");
    fireEvent.click(within(dialog).getByRole("button", { name: "Clear" }));
    expect(filterButton("Position").textContent).toContain("All");
    fireEvent.click(document.body);
    dialog = openFilter("Position");
    fireEvent.click(within(dialog).getByLabelText("Nant'an"));
    fireEvent.click(document.body);

    // Clear filters clears the Position filter too.
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(filterButton("Position").textContent).toContain("All");
    expect(window.location.search).toBe("?view=table");
  });

  it("shows open positions as placeholder rows when the option is on", async () => {
    window.history.replaceState(null, "", "./");
    const onTableOptionsChange = vi.fn();
    await renderWithPositions({
      initialOrgIds: [7],
      onTableOptionsChange,
    });
    expect(pinnedBox("Position", "Show open positions").checked).toBe(false);
    expect(document.querySelector("[data-open]")).toBeNull();

    clickPinned("Position", "Show open positions");
    const open = [...document.querySelectorAll("[data-open]")];
    expect(open.map((r) => r.textContent)).toEqual([
      "Boone (Region)NO PAX LISTEDComz Qposition",
      "Boone (Region)NO PAX LISTEDSite Qposition",
    ]);
    expect(
      screen.getByText("1 position · 2 open positions · 0 roles"),
    ).toBeTruthy();
    expect(window.location.search).toBe("?view=table&orgs=2,3,5,7&open=1");
    expect(onTableOptionsChange).toHaveBeenLastCalledWith({
      showPositions: true,
      showRoles: true,
      positionIds: [],
      showOpen: true,
      roleKeys: [],
      showNearestRoles: false,
      showOpenRoles: false,
    });
  });

  it("shows open roles at orgs in view missing them, when the option is on", async () => {
    window.history.replaceState(null, "", "./");
    await renderWithPositions({ initialOrgIds: [5] });
    expect(document.querySelector("[data-open]")).toBeNull();
    clickPinned("Role", "Show open roles");
    expect(window.location.search).toBe("?view=table&orgs=2,3,5&openRoles=1");
    // Western NC and Boone have no admin and no editor.
    const open = [...document.querySelectorAll("[data-open]")].map(
      (r) => r.textContent,
    );
    expect(open).toEqual([
      "Western NC (Area)NO PAX LISTEDadminrole",
      "Western NC (Area)NO PAX LISTEDeditorrole",
      "Boone (Region)NO PAX LISTEDadminrole",
      "Boone (Region)NO PAX LISTEDeditorrole",
    ]);
    expect(screen.getByText(/4 open roles/)).toBeTruthy();
    // Hidden with the roles, and disabled in the filter.
    clickPinned("Role", "Show Roles");
    expect(document.querySelector("[data-open]")).toBeNull();
    expect(pinnedBox("Role", "Show open roles").matches(":disabled")).toBe(
      true,
    );
  });

  it("shows the nearest roles at orgs missing them, marked with where they come from", async () => {
    window.history.replaceState(null, "", "./");
    await renderWithPositions({ initialOrgIds: [5] });
    expect(screen.queryByText(/via Southeast/)).toBeNull();
    clickPinned("Role", "Show nearest roles");
    // Western NC and Boone have no admin: Southeast's, the nearest, is
    // listed at the org in view, with the admin's own org beneath it. Other
    // rows (positions) get no arrow. Nobody above has an editor to borrow.
    const orgCells = bodyRows().map(
      (r) => within(r).getAllByRole("cell")[0]!.textContent,
    );
    const arrow = "↖Rolls up to the nearest admin: ";
    expect(orgCells).toEqual([
      `Western NC (Area)${arrow}Southeast (Sector)`,
      `Boone (Region)${arrow}Southeast (Sector)`,
      "Boone (Region)",
    ]);
    expect(bodyRows()[1]!.textContent).toBe(
      `Boone (Region)${arrow}Southeast (Sector)?Unknownadminrolevia Southeast (Sector)`,
    );
    // Nearest-role rows are marked (light blue) apart from the rest.
    expect(bodyRows().map((r) => r.hasAttribute("data-nearest-role"))).toEqual([
      true,
      true,
      false,
    ]);
    expect(
      screen.getByText("1 position · 0 roles · 2 nearest roles"),
    ).toBeTruthy();
    expect(window.location.search).toBe("?view=table&orgs=2,3,5&nearest=1");
  });

  it("starts from the given options, setting aside unknown positions and roles", async () => {
    window.history.replaceState(null, "", "./");
    await renderWithPositions({
      initialTableOptions: {
        showPositions: true,
        showRoles: true,
        positionIds: [2, 404],
        showOpen: true,
        // No AOs in this data, and no "bogus" level.
        roleKeys: ["sector.admin", "bogus.admin", "ao.admin"],
        showNearestRoles: false,
        showOpenRoles: false,
      },
    });
    expect(filterButton("Position").textContent).toContain("Site Q");
    expect(pinnedBox("Position", "Show open positions").checked).toBe(true);
    fireEvent.click(document.body);
    // Site Q is open at both regions.
    expect(document.querySelectorAll("[data-open]")).toHaveLength(2);
    // Picks that may be AO ones stay in the URL; a level that can't exist
    // ("bogus") is dropped.
    await waitFor(() =>
      expect(window.location.search).toBe(
        "?view=table&positions=2,404&open=1&roles=sector.admin,ao.admin",
      ),
    );

    // Check one more role, then the Role filter's own Clear.
    expect(filterButton("Role").textContent).toContain("Admin");
    const roles = openFilter("Role");
    const sector = within(
      roles.querySelectorAll("[data-group-heading]")[1]!.parentElement!,
    );
    fireEvent.click(sector.getByLabelText("Editor"));
    expect(filterButton("Role").textContent).toContain("2 selected");
    fireEvent.click(sector.getByLabelText("Editor"));
    expect(filterButton("Role").textContent).toContain("Admin");
    fireEvent.click(within(roles).getByRole("button", { name: "Clear" }));
    expect(filterButton("Role").textContent).toContain("All");
    expect(window.location.search).toBe("?view=table&positions=2,404&open=1");
  });

  it("leaves out in-scope orgs with nobody listed", async () => {
    await renderLoaded();
    fireEvent.click(
      within(openFilter("Territory")).getByLabelText("North Carolina"),
    );
    // North Carolina and Western NC have nobody listed; Boone has one.
    expect(screen.getByText("1 position · 0 roles")).toBeTruthy();
    const rows = bodyRows();
    expect(rows).toHaveLength(1);
    expect(within(rows[0]!).getAllByRole("cell")[0]!.textContent).toBe(
      "Boone (Region)",
    );
    expect(screen.queryByText("NO PAX LISTED")).toBeNull();
    expect(screen.queryByText("NO POSITIONS FILLED")).toBeNull();
  });

  it("shows orgs as an accordion on portrait phones", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query,
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    try {
      vi.mocked(fetchLeadership).mockResolvedValue({
        orgs: ORGS,
        positions: [
          { id: 20, name: "Territory Q", orgType: "territory", orgId: null },
        ],
        leaders: LEADERS,
      });
      render(
        <OrgTable
          initialOrgIds={[3]}
          initialTableOptions={{
            showPositions: true,
            showRoles: true,
            positionIds: [],
            roleKeys: [],
            showOpen: true,
            showNearestRoles: false,
            showOpenRoles: false,
          }}
        />,
      );
      const list = await screen.findByRole("list", {
        name: "Positions and roles by org",
      });
      expect(screen.queryByRole("table")).toBeNull();
      expect(screen.queryByRole("button", { name: "Download CSV" })).toBeNull();
      const headers = () =>
        within(list)
          .getAllByRole("button")
          .map((b) => `${b.textContent} ${b.getAttribute("aria-expanded")}`);
      // North Carolina has only an open position: Boone, the first org with
      // anyone listed, starts open. Western NC has nothing to show.
      expect(headers()).toEqual([
        "▶North Carolina (Territory) false",
        "▼Boone (Region) true",
      ]);
      expect(within(list).getByText("Switchback")).toBeTruthy();
      expect(within(list).getByText("Nant'an")).toBeTruthy();

      // Toggle: open the org with only an open position, close Boone.
      fireEvent.click(
        within(list).getByRole("button", { name: /North Carolina/ }),
      );
      fireEvent.click(within(list).getByRole("button", { name: /Boone/ }));
      expect(headers()).toEqual([
        "▼North Carolina (Territory) true",
        "▶Boone (Region) false",
      ]);
      expect(within(list).getByText("NO PAX LISTED")).toBeTruthy();
      expect(within(list).getByText("Territory Q")).toBeTruthy();
      expect(within(list).queryByText("Switchback")).toBeNull();

      // Changing the filters resets the sections: Florida's tree, with Coral
      // Gables the first org with anyone listed, opens on Coral Gables only.
      const dialog = openFilter("Territory");
      fireEvent.click(within(dialog).getByLabelText("Florida"));
      fireEvent.click(within(dialog).getByLabelText("North Carolina"));
      fireEvent.keyDown(document, { key: "Escape" });
      const after = screen.getByRole("list", {
        name: "Positions and roles by org",
      });
      expect(
        within(after)
          .getAllByRole("button")
          .map((b) => `${b.textContent} ${b.getAttribute("aria-expanded")}`),
      ).toEqual(["▶Florida (Territory) false", "▼Coral Gables (Region) true"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows an empty message when nothing matches", async () => {
    vi.mocked(fetchLeadership).mockResolvedValue({
      orgs: [],
      positions: [],
      leaders: [],
    });
    render(<OrgTable />);
    expect(
      await screen.findByText("No positions or roles match these filters."),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Download CSV" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("sets the filters from a search pick", async () => {
    await renderLoaded();
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "Coral" },
    });
    fireEvent.click(
      within(screen.getByRole("listbox")).getByRole("option", {
        name: /Coral Gables/,
      }),
    );
    expect(filterButton("Territory").textContent).toContain("Florida");
    expect(bodyRows()).toHaveLength(1);
  });

  it("has the org filters on the first line and Position and Role on the second", async () => {
    window.history.replaceState(null, "", "./");
    vi.mocked(fetchLeadership).mockResolvedValue({
      orgs: ORGS,
      positions: POSITIONS,
      leaders: LEADERS,
    });
    render(<OrgTable viewSwitcher={<span>switcher</span>} />);
    await screen.findByRole("table");

    // Org filters share one line; positions and roles the next.
    const rowOf = (el: HTMLElement) => el.closest("div.grid")!;
    const firstLine = rowOf(filterButton("Sector"));
    for (const label of ["Territory", "Area", "Region"]) {
      expect(rowOf(filterButton(label))).toBe(firstLine);
    }
    const secondLine = rowOf(filterButton("Position")) as HTMLElement;
    expect(secondLine).not.toBe(firstLine);
    expect(rowOf(filterButton("Role"))).toBe(secondLine);
    // Just the two filters: their settings are pinned inside them.
    expect(secondLine.querySelectorAll("input")).toHaveLength(0);

    // Each filter pins its two settings above its search box and options.
    const pinnedIn = (filter: "Position" | "Role") => {
      const dialog = openFilter(filter);
      const pinned = dialog.querySelector("[data-pinned]")!;
      expect(
        pinned.compareDocumentPosition(within(dialog).getByRole("searchbox")) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      const state = [...pinned.querySelectorAll("label")].map(
        (l) =>
          `[${l.querySelector("input")!.checked ? "x" : " "}${
            l.querySelector("input")!.disabled ? " disabled" : ""
          }] ${l.textContent}`,
      );
      fireEvent.click(document.body);
      return state;
    };
    expect(pinnedIn("Position")).toEqual([
      "[x] Show Positions",
      "[ ] Show open positions",
    ]);
    expect(pinnedIn("Role")).toEqual([
      "[x] Show Roles",
      "[ ] Show open roles",
      "[ ] Show nearest roles",
    ]);

    // Turning a kind off hides its rows, reads "Hidden", and disables the
    // rest of its filter.
    clickPinned("Position", "Show Positions");
    clickPinned("Role", "Show Roles");
    expect(filterButton("Position").textContent).toContain("Hidden");
    expect(filterButton("Role").textContent).toContain("Hidden");
    expect(pinnedIn("Position")).toEqual([
      "[ ] Show Positions",
      "[  disabled] Show open positions",
    ]);
    const hidden = openFilter("Role");
    expect(within(hidden).getByRole("searchbox").matches(":disabled")).toBe(
      true,
    );
    // Focus starts on the first setting while the search box is disabled.
    expect(document.activeElement).toBe(pinnedBox("Role", "Show Roles"));
    fireEvent.click(document.body);
    expect(window.location.search).toBe("?view=table&hide=positions,roles");
    expect(
      screen.getByText("Turn on Show Positions or Show Roles"),
    ).toBeTruthy();
    clickPinned("Position", "Show Positions");
    clickPinned("Role", "Show Roles");
  });

  it("loads AOs, their filter, and AO positions and roles only for checked regions", async () => {
    window.history.replaceState(null, "", "./");
    const onMapFocusChange = vi.fn();
    vi.mocked(fetchLeadership).mockResolvedValue({
      orgs: ORGS,
      positions: POSITIONS,
      leaders: LEADERS,
    });
    vi.mocked(fetchLeadershipAos).mockImplementation((regionIds) =>
      Promise.resolve({
        orgs: [
          org(20, "Duck Pond", "ao", 7),
          org(21, "Gator Run", "ao", 8),
          org(22, "Gator Pond", "ao", 8),
        ].filter((o) => regionIds.includes(o.parentId!)),
        positions: [{ id: 5, name: "AO Q", orgType: "ao", orgId: null }],
        leaders: [],
      }),
    );
    render(
      <OrgTable
        viewSwitcher={<span>switcher</span>}
        onMapFocusChange={onMapFocusChange}
      />,
    );
    await screen.findByRole("table");
    const levelsIn = (filter: "Position" | "Role") => {
      const d = openFilter(filter);
      const levels = [...d.querySelectorAll("[data-group-heading]")].map(
        (h) => h.textContent,
      );
      fireEvent.click(document.body);
      return levels;
    };

    // The Region label's "*" explains that regions load the AOs.
    const about = screen.getByLabelText("About Region");
    expect(about.textContent).toBe("*");
    expect(
      document.getElementById(about.getAttribute("aria-describedby")!)!
        .textContent,
    ).toBe("Choose a region or regions to load AO positions");
    expect(screen.queryByLabelText("About Sector")).toBeNull();
    const hintOf = (label: string) => {
      const button = screen.getByLabelText(`About ${label}`);
      return document.getElementById(button.getAttribute("aria-describedby")!)!
        .textContent;
    };
    expect(hintOf("Position")).toBe(
      "Filter by Org SLTs, Positions and show open positions",
    );
    expect(hintOf("Role")).toBe(
      "Filter by Org, Roles, show open roles and nearest roles",
    );

    // A tap opens a note (phones can't hover); tapping again, tapping
    // elsewhere, Escape, or leaving it closes it.
    const star = screen.getByLabelText("About Region");
    const note = () =>
      document.getElementById(star.getAttribute("aria-describedby")!)!;
    expect(note().hasAttribute("data-open")).toBe(false);
    fireEvent.click(star);
    expect(note().hasAttribute("data-open")).toBe(true);
    expect(star.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(star);
    expect(note().hasAttribute("data-open")).toBe(false);
    fireEvent.click(star);
    fireEvent.pointerDown(star);
    expect(note().hasAttribute("data-open")).toBe(true);
    fireEvent.pointerDown(document.body);
    expect(note().hasAttribute("data-open")).toBe(false);
    fireEvent.click(star);
    fireEvent.keyDown(star, { key: "Escape" });
    expect(note().hasAttribute("data-open")).toBe(false);
    fireEvent.keyDown(star, { key: "Escape" });
    // Escape hides a hover-shown note too, until the pointer comes back.
    const hoverable = () => note().classList.contains("group-hover:visible");
    expect(hoverable()).toBe(false);
    fireEvent.pointerLeave(star.parentElement!);
    expect(hoverable()).toBe(true);
    fireEvent.pointerEnter(star.parentElement!);
    fireEvent.keyDown(document, { key: "a" });
    expect(hoverable()).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(hoverable()).toBe(false);
    fireEvent.pointerLeave(star.parentElement!);
    expect(hoverable()).toBe(true);
    // A second tap closes it for good, even with the pointer still over it.
    fireEvent.click(star);
    fireEvent.click(star);
    expect(note().hasAttribute("data-open")).toBe(false);
    expect(hoverable()).toBe(false);
    fireEvent.pointerLeave(star.parentElement!);
    fireEvent.click(star);
    fireEvent.blur(star);
    expect(note().hasAttribute("data-open")).toBe(false);
    // Keyboard focus opens it; a tap's focus doesn't on its own.
    const focusVisible = vi
      .spyOn(star, "matches")
      .mockImplementation((sel) => sel === ":focus-visible");
    fireEvent.focus(star);
    expect(note().hasAttribute("data-open")).toBe(true);
    fireEvent.blur(star);
    focusVisible.mockReturnValue(false);
    fireEvent.focus(star);
    expect(note().hasAttribute("data-open")).toBe(false);
    focusVisible.mockRestore();

    // No region checked: no AO filter, no AO levels, nothing fetched.
    expect(screen.queryByRole("button", { name: /^AO / })).toBeNull();
    expect(levelsIn("Position")).not.toContain("AO");
    expect(levelsIn("Role")).not.toContain("AO");
    expect(fetchLeadershipAos).not.toHaveBeenCalled();

    // Checking a region loads its AOs: the AO filter and AO levels appear.
    clickPinned("Position", "Show open positions");
    fireEvent.click(within(openFilter("Region")).getByLabelText("Boone"));
    fireEvent.click(document.body);
    expect(fetchLeadershipAos).toHaveBeenLastCalledWith([7]);
    await waitFor(() => expect(filterButton("AO")).toBeTruthy());
    expect(levelsIn("Position")).toContain("AO");
    expect(levelsIn("Role")).toContain("AO");
    const rowOf = (el: HTMLElement) => el.closest("div.grid")!;
    expect(rowOf(filterButton("AO"))).toBe(rowOf(filterButton("Sector")));
    const aoDialog = openFilter("AO");
    expect(
      within(aoDialog)
        .getAllByRole("checkbox")
        .map((c) => c.closest("label")!.textContent),
    ).toEqual(["Duck Pond"]);
    fireEvent.click(within(aoDialog).getByLabelText("Duck Pond"));
    fireEvent.click(document.body);
    expect(window.location.search).toBe("?view=table&orgs=2,3,5,7,20&open=1");
    // The Map can't open on an AO: it opens on the AO's region.
    expect(onMapFocusChange).toHaveBeenLastCalledWith(7);
    // Nobody is listed there: just its open AO Q.
    expect(bodyRows().map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^Duck Pond \(AO\)NO PAX LISTEDAO Q/),
    ]);

    // Unchecking the region hides its AOs again; re-checking doesn't refetch.
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.queryByRole("button", { name: /^AO / })).toBeNull();
    expect(levelsIn("Position")).not.toContain("AO");
    fireEvent.click(within(openFilter("Region")).getByLabelText("Boone"));
    fireEvent.click(document.body);
    expect(filterButton("AO")).toBeTruthy();
    expect(fetchLeadershipAos).toHaveBeenCalledTimes(1);

    // An AO picked in search checks its region, then the AO once it loads.
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    vi.mocked(useAoSearch).mockImplementation((query) => ({
      results: query
        ? [
            {
              id: 21,
              name: "Gator Run",
              regionId: 8,
              regionName: "Coral Gables",
              locationId: 1,
              latitude: 0,
              longitude: 0,
              eventCount: 3,
            },
          ]
        : [],
      loading: false,
      error: false,
    }));
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "Gator" },
    });
    fireEvent.click(
      within(screen.getByRole("listbox")).getByRole("option", {
        name: /Gator Run/,
      }),
    );
    expect(filterButton("Region").textContent).toContain("Coral Gables");
    expect(fetchLeadershipAos).toHaveBeenLastCalledWith([8]);
    await waitFor(() =>
      expect(filterButton("AO").textContent).toContain("Gator Run"),
    );
    // Picking a loaded AO checks it straight away.
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "Gator" },
    });
    fireEvent.click(
      within(screen.getByRole("listbox")).getByRole("option", {
        name: /Gator Run/,
      }),
    );
    expect(filterButton("AO").textContent).toContain("Gator Run");
    expect(fetchLeadershipAos).toHaveBeenCalledTimes(2);

    // Several orgs match: orgs first, by score.
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "o" },
    });
    expect(
      within(screen.getByRole("listbox")).getAllByRole("option").length,
    ).toBeGreaterThan(3);
    vi.mocked(useAoSearch).mockImplementation(() => ({
      results: [],
      loading: false,
      error: false,
    }));
  });

  it("restores AOs from the URL once their region loads, and reports a failed AO load", async () => {
    vi.mocked(fetchLeadership).mockResolvedValue({
      orgs: ORGS,
      positions: POSITIONS,
      leaders: LEADERS,
    });
    let reject: (err: Error) => void = () => undefined;
    vi.mocked(fetchLeadershipAos)
      .mockResolvedValueOnce({
        orgs: [org(20, "Duck Pond", "ao", 7)],
        positions: [
          { id: 5, name: "AO Q", orgType: "ao", orgId: null },
          { id: 7, name: "Pond Q", orgType: "ao", orgId: 20 },
        ],
        leaders: [
          {
            orgId: 20,
            kind: "position",
            id: 5,
            title: "AO Q",
            userId: 31,
            f3Name: "Mallard",
            avatarUrl: null,
            homeRegionName: "Boone",
          },
        ],
      })
      .mockImplementationOnce(() => new Promise((_, r) => (reject = r)));
    render(
      <OrgTable
        initialOrgIds={[7, 20]}
        initialTableOptions={{ ...DEFAULT_TABLE_OPTIONS, positionIds: [5] }}
      />,
    );
    await screen.findByRole("table");
    await waitFor(() =>
      expect(filterButton("AO").textContent).toContain("Duck Pond"),
    );
    expect(filterButton("Position").textContent).toContain("AO Q");
    expect(leaderRows().map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^Duck Pond \(AO\)MMallard \(Boone\)AO Q/),
    ]);
    // The AO's own position is offered at the AO level.
    const positions = openFilter("Position");
    expect(within(positions).getByLabelText("Pond Q (Duck Pond)")).toBeTruthy();
    fireEvent.click(document.body);

    // A failed load says so, and checking the region again retries.
    fireEvent.click(within(openFilter("Territory")).getByLabelText("Florida"));
    fireEvent.click(document.body);
    fireEvent.click(
      within(openFilter("Region")).getByLabelText("Coral Gables"),
    );
    fireEvent.click(document.body);
    expect(screen.getByText(/Loading AOs…/)).toBeTruthy();
    reject(new Error("API 500"));
    await waitFor(() =>
      expect(screen.getByText(/Couldn't load AOs/)).toBeTruthy(),
    );
    vi.mocked(fetchLeadershipAos).mockResolvedValueOnce({
      orgs: [],
      positions: [],
      leaders: [],
    });
    const regions = openFilter("Region");
    fireEvent.click(within(regions).getByLabelText("Coral Gables"));
    fireEvent.click(within(regions).getByLabelText("Coral Gables"));
    fireEvent.click(document.body);
    expect(fetchLeadershipAos).toHaveBeenLastCalledWith([8]);
    await waitFor(() =>
      expect(screen.queryByText(/Couldn't load AOs/)).toBeNull(),
    );
  });

  it("keeps a link's AO picks in the URL while their region loads and after a failure", async () => {
    window.history.replaceState(null, "", "./");
    let reject: (err: Error) => void = () => undefined;
    vi.mocked(fetchLeadershipAos).mockImplementationOnce(
      () => new Promise((_, r) => (reject = r)),
    );
    vi.mocked(fetchLeadership).mockResolvedValue({
      orgs: ORGS,
      positions: POSITIONS,
      leaders: LEADERS,
    });
    render(
      <OrgTable
        initialOrgIds={[7, 20]}
        initialTableOptions={{ ...DEFAULT_TABLE_OPTIONS, positionIds: [5] }}
      />,
    );
    await screen.findByText(/Loading AOs…/);
    // An effect writes the URL, which can come after the text is on the page
    await waitFor(() =>
      expect(window.location.search).toBe(
        "?view=table&orgs=2,3,5,7,20&positions=5",
      ),
    );
    // The AO position (5) isn't in yet: no rows, rather than every position,
    // and no download.
    const noMatch = "No positions or roles match these filters.";
    const download = () =>
      screen.getByRole<HTMLButtonElement>("button", { name: "Download CSV" });
    expect(screen.getByText(noMatch)).toBeTruthy();
    expect(download().disabled).toBe(true);
    const err = new Error("API 500");
    reject(err);
    await waitFor(() =>
      expect(screen.getByText(/Couldn't load AOs/)).toBeTruthy(),
    );
    expect(captureException).toHaveBeenCalledWith(err, { regionIds: [7] });
    expect(screen.getByText(noMatch)).toBeTruthy();
    expect(download().disabled).toBe(true);
    expect(window.location.search).toBe(
      "?view=table&orgs=2,3,5,7,20&positions=5",
    );
    // Clearing drops them.
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(window.location.search).toBe("?view=table");
  });

  it("reports each region's AO load on its own", async () => {
    window.history.replaceState(null, "", "./");
    const pending = new Map<
      number,
      { resolve: (d: LeadershipData) => void; reject: (e: Error) => void }
    >();
    vi.mocked(fetchLeadershipAos).mockImplementation(
      (regionIds) =>
        new Promise((resolve, reject) =>
          pending.set(regionIds[0]!, { resolve, reject }),
        ),
    );
    await renderWithPositions({ initialOrgIds: [7] }, { aosPending: true });
    fireEvent.click(within(openFilter("Territory")).getByLabelText("Florida"));
    fireEvent.click(document.body);
    fireEvent.click(
      within(openFilter("Region")).getByLabelText("Coral Gables"),
    );
    fireEvent.click(document.body);
    // Coral Gables loads while Boone is still loading, then Boone fails.
    pending.get(8)!.resolve({
      orgs: [org(21, "Gator Run", "ao", 8)],
      positions: [],
      leaders: [],
    });
    await waitFor(() => expect(filterButton("AO")).toBeTruthy());
    expect(screen.getByText(/Loading AOs…/)).toBeTruthy();
    pending.get(7)!.reject(new Error("API 500"));
    await waitFor(() =>
      expect(screen.getByText(/Couldn't load AOs/)).toBeTruthy(),
    );
    expect(screen.queryByText(/Loading AOs…/)).toBeNull();
  });

  describe("an AO picked in search", () => {
    const pickAo = (id: number, name: string, regionId: number) => {
      vi.mocked(useAoSearch).mockImplementation((query) => ({
        results: query
          ? [
              {
                id,
                name,
                regionId,
                regionName: null,
                locationId: 1,
                latitude: 0,
                longitude: 0,
                eventCount: 3,
              },
            ]
          : [],
        loading: false,
        error: false,
      }));
      const box = screen.getByRole("searchbox");
      fireEvent.change(box, { target: { value: "" } });
      fireEvent.change(box, { target: { value: name } });
      fireEvent.click(
        within(screen.getByRole("listbox")).getByRole("option", {
          name: new RegExp(name),
        }),
      );
    };
    const AOS = [org(20, "Duck Pond", "ao", 7), org(21, "Gator Run", "ao", 8)];

    afterEach(() => {
      vi.mocked(useAoSearch).mockImplementation(() => ({
        results: [],
        loading: false,
        error: false,
      }));
    });

    it("isn't checked if Clear filters runs before its region loads", async () => {
      window.history.replaceState(null, "", "./");
      let resolve: (d: LeadershipData) => void = () => undefined;
      vi.mocked(fetchLeadershipAos).mockImplementationOnce(
        () => new Promise((r) => (resolve = r)),
      );
      await renderWithPositions();
      pickAo(21, "Gator Run", 8);
      expect(filterButton("Region").textContent).toContain("Coral Gables");
      fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
      resolve({ orgs: AOS.slice(1), positions: [], leaders: [] });
      await waitFor(() =>
        expect(screen.queryByText(/Loading AOs…/)).toBeNull(),
      );
      expect(filterButton("Region").textContent).toContain("All");
      expect(screen.queryByRole("button", { name: /^AO / })).toBeNull();
      expect(window.location.search).toBe("?view=table");
    });

    it("isn't checked if its region is unchecked and checked again while it loads", async () => {
      window.history.replaceState(null, "", "./");
      let resolve: (d: LeadershipData) => void = () => undefined;
      vi.mocked(fetchLeadershipAos).mockImplementationOnce(
        () => new Promise((r) => (resolve = r)),
      );
      await renderWithPositions();
      pickAo(21, "Gator Run", 8);
      const regions = openFilter("Region");
      fireEvent.click(within(regions).getByLabelText("Coral Gables"));
      fireEvent.click(within(regions).getByLabelText("Coral Gables"));
      fireEvent.click(document.body);
      resolve({ orgs: AOS.slice(1), positions: [], leaders: [] });
      await waitFor(() => expect(filterButton("AO")).toBeTruthy());
      // The whole region shows, not the old pick.
      expect(filterButton("AO").textContent).toContain("All");
      expect(fetchLeadershipAos).toHaveBeenCalledTimes(1);
    });

    it("retries its region's load if that failed", async () => {
      window.history.replaceState(null, "", "./");
      vi.mocked(fetchLeadershipAos)
        .mockRejectedValueOnce(new Error("API 500"))
        .mockResolvedValueOnce({
          orgs: AOS.slice(1),
          positions: [],
          leaders: [],
        });
      await renderWithPositions({ initialOrgIds: [8] });
      await screen.findByText(/Couldn't load AOs/);
      pickAo(21, "Gator Run", 8);
      expect(fetchLeadershipAos).toHaveBeenCalledTimes(2);
      expect(fetchLeadershipAos).toHaveBeenLastCalledWith([8]);
      await waitFor(() =>
        expect(filterButton("AO").textContent).toContain("Gator Run"),
      );
    });

    it("keeps the suggestions closed, and comes from the cache once loaded", async () => {
      window.history.replaceState(null, "", "./");
      vi.mocked(fetchLeadershipAos).mockImplementation((regionIds) =>
        Promise.resolve({
          orgs: AOS.filter((o) => regionIds.includes(o.parentId!)),
          positions: [],
          leaders: [],
        }),
      );
      await renderWithPositions();
      pickAo(21, "Gator Run", 8);
      await waitFor(() =>
        expect(filterButton("AO").textContent).toContain("Gator Run"),
      );
      // Its AOs loading doesn't reopen the suggestions.
      expect(screen.queryByRole("listbox")).toBeNull();

      // Its region unchecked, then the AO picked again: checked from the
      // cache, with no second load.
      fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
      pickAo(21, "Gator Run", 8);
      expect(filterButton("AO").textContent).toContain("Gator Run");
      expect(fetchLeadershipAos).toHaveBeenCalledTimes(1);
    });
  });

  it("doesn't offer Nation in search, as it isn't a filter", async () => {
    window.history.replaceState(null, "", "./");
    await renderWithPositions();
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "Nation" },
    });
    expect(screen.queryByRole("option", { name: /^Nation/ })).toBeNull();
  });

  it("splits one AO load for two regions between them", async () => {
    window.history.replaceState(null, "", "./");
    const leader = (orgId: number, userId: number, f3Name: string) => ({
      orgId,
      kind: "position" as const,
      id: 5,
      title: "AO Q",
      userId,
      f3Name,
      avatarUrl: null,
      homeRegionName: null,
    });
    vi.mocked(fetchLeadershipAos).mockResolvedValue({
      orgs: [org(20, "Duck Pond", "ao", 7), org(21, "Gator Run", "ao", 8)],
      positions: [
        { id: 5, name: "AO Q", orgType: "ao", orgId: null },
        { id: 7, name: "Pond Q", orgType: "ao", orgId: 7 },
      ],
      leaders: [leader(20, 31, "Mallard"), leader(21, 32, "Croc")],
    });
    await renderWithPositions({ initialOrgIds: [7, 8] });
    await waitFor(() => expect(filterButton("AO")).toBeTruthy());
    expect(fetchLeadershipAos).toHaveBeenCalledTimes(1);
    expect(fetchLeadershipAos).toHaveBeenCalledWith([7, 8]);
    const aoRows = () =>
      bodyRows()
        .map((r) => r.textContent)
        .filter((t) => t.includes("(AO)"));
    expect(aoRows()).toEqual([
      expect.stringMatching(/^Duck Pond \(AO\).*Mallard/),
      expect.stringMatching(/^Gator Run \(AO\).*Croc/),
    ]);
    // Boone's own AO position is offered for Boone's AO only.
    const positions = openFilter("Position");
    expect(within(positions).getByLabelText("Pond Q (Boone)")).toBeTruthy();
    fireEvent.click(document.body);
    clickPinned("Position", "Show open positions");
    const openAt = () =>
      [...document.querySelectorAll("[data-open]")]
        .map((r) => r.textContent)
        .filter((t) => t.includes("Pond Q"));
    expect(openAt()).toEqual([expect.stringMatching(/^Duck Pond \(AO\)/)]);

    // Unchecking Coral Gables hides its AO, with no new load.
    const regions = openFilter("Region");
    fireEvent.click(within(regions).getByLabelText("Coral Gables"));
    fireEvent.click(document.body);
    expect(aoRows()).toEqual([
      expect.stringMatching(/^Duck Pond \(AO\).*Mallard/),
      expect.stringMatching(/^Duck Pond \(AO\)NO PAX LISTEDPond Q/),
    ]);
    const aos = openFilter("AO");
    expect(within(aos).queryByLabelText("Gator Run")).toBeNull();
    fireEvent.click(document.body);
    expect(fetchLeadershipAos).toHaveBeenCalledTimes(1);
  });

  it("opens the accordion on the first person an AO load brings", async () => {
    window.history.replaceState(null, "", "./");
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query,
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    try {
      let resolve: (d: LeadershipData) => void = () => undefined;
      vi.mocked(fetchLeadershipAos).mockImplementationOnce(
        () => new Promise((r) => (resolve = r)),
      );
      vi.mocked(fetchLeadership).mockResolvedValue({
        orgs: ORGS,
        positions: POSITIONS,
        leaders: [],
      });
      render(
        <OrgTable
          initialOrgIds={[7]}
          initialTableOptions={{ ...DEFAULT_TABLE_OPTIONS, showOpen: true }}
        />,
      );
      const headers = () =>
        within(screen.getByRole("list", { name: "Positions and roles by org" }))
          .getAllByRole("button")
          .map((b) => `${b.textContent} ${b.getAttribute("aria-expanded")}`);
      // Only open positions: nothing starts open.
      await screen.findByRole("list", { name: "Positions and roles by org" });
      expect(headers()).toEqual(["▶Boone (Region) false"]);
      // `resolve` does nothing until the effect that asks for the AOs has run
      await waitFor(() => expect(fetchLeadershipAos).toHaveBeenCalled());
      resolve({
        orgs: [org(20, "Duck Pond", "ao", 7)],
        positions: [{ id: 5, name: "AO Q", orgType: "ao", orgId: null }],
        leaders: [
          {
            orgId: 20,
            kind: "position",
            id: 5,
            title: "AO Q",
            userId: 31,
            f3Name: "Mallard",
            avatarUrl: null,
            homeRegionName: null,
          },
        ],
      });
      await waitFor(() =>
        expect(headers()).toEqual([
          "▶Boone (Region) false",
          "▼Duck Pond (AO) true",
        ]),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("pages the rows, 20 at a time, going back to page 1 when the view changes", async () => {
    // 25 more admins at Southeast: 26 roles in the default view.
    const many: LeaderEntry[] = Array.from({ length: 25 }, (_, i) => ({
      orgId: 2,
      kind: "role",
      id: 3,
      title: "admin",
      userId: 100 + i,
      f3Name: `Pax ${String(i).padStart(2, "0")}`,
      avatarUrl: null,
      homeRegionName: null,
    }));
    vi.mocked(fetchLeadership).mockResolvedValue({
      orgs: ORGS,
      positions: [],
      leaders: [...LEADERS, ...many],
    });
    render(<OrgTable />);
    await screen.findByRole("table");
    const pages = () => screen.getByRole("navigation", { name: "Pages" });
    const button = (name: string) =>
      within(pages()).getByRole<HTMLButtonElement>("button", { name });

    expect(bodyRows()).toHaveLength(20);
    expect(pages().textContent).toContain("Page 1 of 2");
    expect(pages().textContent).toContain("Showing 1–20 of 26 rows");
    expect(button("First page").disabled).toBe(true);
    expect(button("Previous page").disabled).toBe(true);
    // The count line covers every page.
    expect(screen.getByText("0 positions · 26 roles")).toBeTruthy();

    fireEvent.click(button("Next page"));
    expect(bodyRows()).toHaveLength(6);
    expect(pages().textContent).toContain("Showing 21–26 of 26 rows");
    expect(button("Next page").disabled).toBe(true);
    expect(button("Last page").disabled).toBe(true);

    // The CSV has every page's rows.
    fireEvent.click(screen.getByRole("button", { name: "Download CSV" }));
    const [csv] = vi.mocked(downloadCsv).mock.calls[0]!;
    expect(csv.trim().split("\r\n")).toHaveLength(27);

    // Sorting goes back to page 1.
    fireEvent.click(
      within(screen.getByRole("columnheader", { name: /PAX/ })).getByRole(
        "button",
      ),
    );
    expect(pages().textContent).toContain("Page 1 of 2");
    fireEvent.click(button("Last page"));
    expect(pages().textContent).toContain("Page 2 of 2");
    fireEvent.click(button("Previous page"));
    expect(pages().textContent).toContain("Page 1 of 2");
    fireEvent.click(button("Last page"));
    fireEvent.click(button("First page"));
    expect(pages().textContent).toContain("Page 1 of 2");

    // A bigger page keeps the top row in view; a smaller one too.
    fireEvent.click(button("Next page"));
    fireEvent.change(within(pages()).getByLabelText("Page size"), {
      target: { value: "10" },
    });
    expect(pages().textContent).toContain("Page 3 of 3");
    expect(pages().textContent).toContain("Showing 21–26 of 26 rows");
    fireEvent.change(within(pages()).getByLabelText("Page size"), {
      target: { value: "50" },
    });
    expect(pages().textContent).toContain("Page 1 of 1");
    expect(bodyRows()).toHaveLength(26);
  });

  it("pages the accordion's rows on portrait phones too", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query,
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    try {
      vi.mocked(fetchLeadership).mockResolvedValue({
        orgs: ORGS,
        positions: [],
        leaders: Array.from({ length: 25 }, (_, i) => ({
          orgId: 2,
          kind: "role" as const,
          id: 3,
          title: "admin",
          userId: 100 + i,
          f3Name: `Pax ${i}`,
          avatarUrl: null,
          homeRegionName: null,
        })),
      });
      render(<OrgTable />);
      const list = await screen.findByRole("list", {
        name: "Positions and roles by org",
      });
      // Southeast starts open, with this page's 20 people.
      expect(within(list).getAllByRole("listitem")).toHaveLength(1 + 20);
      const pages = screen.getByRole("navigation", { name: "Pages" });
      fireEvent.click(within(pages).getByRole("button", { name: "Next page" }));
      const next = screen.getByRole("list", {
        name: "Positions and roles by org",
      });
      expect(within(next).getAllByRole("listitem")).toHaveLength(1 + 5);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reports a load failure", async () => {
    vi.mocked(fetchLeadership).mockRejectedValue(new Error("API 500"));
    render(<OrgTable />);
    await waitFor(() =>
      expect(screen.getByText("Failed to load: API 500")).toBeTruthy(),
    );
  });

  describe("a link naming an AO but not its region", () => {
    const detail = (
      id: number,
      orgType: Org["orgType"],
      parentId: number | null,
    ): OrgDetail => ({
      id,
      name: `Org ${id}`,
      orgType,
      parentId,
      email: null,
      phone: null,
      website: null,
      twitter: null,
      facebook: null,
      instagram: null,
      positions: [],
      roles: [],
    });

    beforeEach(() => {
      window.history.replaceState(null, "", "./");
    });

    afterEach(() => {
      vi.mocked(useAoSearch).mockImplementation(() => ({
        results: [],
        loading: false,
        error: false,
      }));
    });

    /** Picks AO `id` (in `regionId`) from the search box. */
    const pickAo = (id: number, regionId: number) => {
      vi.mocked(useAoSearch).mockImplementation((query) => ({
        results: query
          ? [
              {
                id,
                name: "Linked Pond",
                regionId,
                regionName: null,
                locationId: 1,
                latitude: 0,
                longitude: 0,
                eventCount: 3,
              },
            ]
          : [],
        loading: false,
        error: false,
      }));
      fireEvent.change(screen.getByRole("searchbox"), {
        target: { value: "Linked" },
      });
      fireEvent.click(
        within(screen.getByRole("listbox")).getByRole("option", {
          name: /Linked Pond/,
        }),
      );
    };

    /** Lets pending promise callbacks run. */
    const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));

    it("looks up the AO's region, checks it, then the AO", async () => {
      let resolve: (d: OrgDetail) => void = () => undefined;
      vi.mocked(fetchOrgById).mockImplementationOnce(
        () => new Promise((r) => (resolve = r)),
      );
      vi.mocked(fetchLeadershipAos).mockResolvedValueOnce({
        orgs: [org(20, "Duck Pond", "ao", 7)],
        positions: [],
        leaders: [],
      });
      await renderWithPositions({ initialOrgIds: [20] }, { aosPending: true });
      await waitFor(() => expect(fetchOrgById).toHaveBeenCalledWith(20));
      // The AO stays in the link while its region is looked up, and the
      // default rows shown meanwhile can't be downloaded as if they were it.
      expect(window.location.search).toBe("?view=table&orgs=20");
      await screen.findByText(/Loading AOs…/);
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Download CSV" })
          .disabled,
      ).toBe(true);

      resolve(detail(20, "ao", 7));
      await waitFor(() =>
        expect(filterButton("AO").textContent).toContain("Duck Pond"),
      );
      expect(filterButton("Region").textContent).toContain("Boone");
      expect(fetchLeadershipAos).toHaveBeenCalledWith([7]);
      expect(window.location.search).toBe("?view=table&orgs=2,3,5,7,20");
      expect(fetchOrgById).toHaveBeenCalledTimes(1);
    });

    it("drops an id that isn't found, or whose region isn't known", async () => {
      vi.mocked(fetchOrgById).mockImplementation((id) =>
        id === 98
          ? Promise.reject(new Error("API 404: /org-chart/98"))
          : Promise.resolve(detail(99, "ao", 999)),
      );
      await renderWithPositions({ initialOrgIds: [98, 99] });
      await waitFor(() => expect(window.location.search).toBe("?view=table"));
      expect(fetchOrgById).toHaveBeenCalledTimes(2);
      expect(fetchLeadershipAos).not.toHaveBeenCalled();
      expect(filterButton("Region").textContent).toContain("All");
      // A missing AO isn't an error worth reporting.
      expect(captureException).not.toHaveBeenCalled();
    });

    it("keeps an id whose lookup failed, so a refresh retries it", async () => {
      vi.mocked(fetchOrgById).mockRejectedValueOnce(
        new Error("API 500: /org-chart/97"),
      );
      await renderWithPositions({ initialOrgIds: [97] }, { aosPending: true });
      await screen.findByText(/Couldn't find a linked AO; refresh to retry/);
      expect(window.location.search).toBe("?view=table&orgs=97");
      expect(captureException).toHaveBeenCalledWith(expect.any(Error), {
        aoId: 97,
      });
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Download CSV" })
          .disabled,
      ).toBe(true);
      // Clear filters is offered, and drops it.
      fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
      expect(window.location.search).toBe("?view=table");
      expect(screen.queryByText(/Couldn't find a linked AO/)).toBeNull();
    });

    it("drops an id that isn't an AO", async () => {
      // Its parent is a real region, so only the AO check can drop it.
      vi.mocked(fetchOrgById).mockResolvedValueOnce(detail(30, "area", 7));
      await renderWithPositions({ initialOrgIds: [30] });
      await waitFor(() => expect(window.location.search).toBe("?view=table"));
      expect(fetchOrgById).toHaveBeenCalledWith(30);
      expect(fetchLeadershipAos).not.toHaveBeenCalled();
      expect(filterButton("Area").textContent).toContain("All");
      expect(filterButton("Region").textContent).toContain("All");
    });

    it("drops an AO whose parent isn't a region", async () => {
      // Its parent is listed, but it's the North Carolina territory.
      vi.mocked(fetchOrgById).mockResolvedValueOnce(detail(31, "ao", 3));
      await renderWithPositions({ initialOrgIds: [31] });
      await waitFor(() => expect(window.location.search).toBe("?view=table"));
      expect(fetchLeadershipAos).not.toHaveBeenCalled();
      expect(filterButton("Territory").textContent).toContain("All");
    });

    it("makes no lookup when the link also names the AO's region", async () => {
      vi.mocked(fetchLeadershipAos).mockResolvedValueOnce({
        orgs: [org(20, "Duck Pond", "ao", 7)],
        positions: [],
        leaders: [],
      });
      await renderWithPositions({ initialOrgIds: [7, 20] });
      await waitFor(() =>
        expect(filterButton("AO").textContent).toContain("Duck Pond"),
      );
      expect(fetchOrgById).not.toHaveBeenCalled();
    });

    it(`looks up at most ${MAX_AO_LOOKUPS} AOs from one link`, async () => {
      vi.mocked(fetchOrgById).mockImplementation((id) =>
        Promise.resolve(detail(id, "ao", 999)),
      );
      await renderWithPositions({
        initialOrgIds: [21, 22, 23, 24, 25, 26, 27],
      });
      await waitFor(() => expect(window.location.search).toBe("?view=table"));
      expect(fetchOrgById).toHaveBeenCalledTimes(MAX_AO_LOOKUPS);
    });

    it("drops a looked-up AO when Clear filters is used meanwhile", async () => {
      let resolve: (d: OrgDetail) => void = () => undefined;
      vi.mocked(fetchOrgById).mockImplementationOnce(
        () => new Promise((r) => (resolve = r)),
      );
      await renderWithPositions({ initialOrgIds: [20] }, { aosPending: true });
      await waitFor(() => expect(fetchOrgById).toHaveBeenCalledWith(20));
      // Nothing is checked yet, but the pending AO can still be cleared.
      fireEvent.click(
        await screen.findByRole("button", { name: "Clear filters" }),
      );
      resolve(detail(20, "ao", 7));
      // Let the lookup finish before checking it changed nothing.
      await settle();
      expect(window.location.search).toBe("?view=table");
      expect(fetchLeadershipAos).not.toHaveBeenCalled();
      expect(filterButton("Region").textContent).toContain("All");
    });

    it("ignores a lookup that a search pick of the same AO took over", async () => {
      let reject: (err: Error) => void = () => undefined;
      vi.mocked(fetchOrgById).mockImplementationOnce(
        () => new Promise((_, r) => (reject = r)),
      );
      // Boone's AOs never arrive, so nothing else settles the pick.
      vi.mocked(fetchLeadershipAos).mockImplementation(
        () => new Promise(() => undefined),
      );
      await renderWithPositions({ initialOrgIds: [20] }, { aosPending: true });
      await waitFor(() => expect(fetchOrgById).toHaveBeenCalledWith(20));
      fireEvent.click(
        await screen.findByRole("button", { name: "Clear filters" }),
      );
      pickAo(20, 7);
      expect(filterButton("Region").textContent).toContain("Boone");

      reject(new Error("API 500: /org-chart/20"));
      await settle();
      expect(screen.queryByText(/Couldn't find a linked AO/)).toBeNull();
      expect(window.location.search).toBe("?view=table&orgs=2,3,5,7,20");
    });

    it("keeps a lookup failure when a search pick can't restore the AO", async () => {
      vi.mocked(fetchOrgById).mockRejectedValueOnce(
        new Error("API 500: /org-chart/97"),
      );
      await renderWithPositions({ initialOrgIds: [97] }, { aosPending: true });
      await screen.findByText(/Couldn't find a linked AO; refresh to retry/);
      // Its region isn't in the data loaded with the page.
      pickAo(97, 999);
      await settle();
      expect(
        screen.getByText(/Couldn't find a linked AO; refresh to retry/),
      ).toBeTruthy();
      expect(window.location.search).toBe("?view=table&orgs=97");
    });

    it("keeps an AO for a retry when the API doesn't give its parent", async () => {
      // An API older than parentId.
      const { parentId: _, ...old } = detail(20, "ao", 7);
      vi.mocked(fetchOrgById).mockResolvedValueOnce(old);
      await renderWithPositions({ initialOrgIds: [20] }, { aosPending: true });
      await screen.findByText(/Couldn't find a linked AO; refresh to retry/);
      expect(window.location.search).toBe("?view=table&orgs=20");
      expect(fetchLeadershipAos).not.toHaveBeenCalled();
    });

    it("doesn't check again a region the visitor unchecked", async () => {
      // The link names Boone and its AO, but Boone's AOs fail to load, so
      // the AO stays unplaced; unchecking Boone then lets the lookup run.
      vi.mocked(fetchLeadershipAos).mockRejectedValueOnce(new Error("API 500"));
      vi.mocked(fetchOrgById).mockResolvedValueOnce(detail(20, "ao", 7));
      await renderWithPositions(
        { initialOrgIds: [7, 20] },
        { aosPending: true },
      );
      await screen.findByText(/Couldn't load AOs/);
      expect(fetchOrgById).not.toHaveBeenCalled();

      fireEvent.click(within(openFilter("Region")).getByLabelText("Boone"));
      fireEvent.click(document.body);
      await waitFor(() => expect(fetchOrgById).toHaveBeenCalledWith(20));
      await waitFor(() =>
        expect(window.location.search).toBe("?view=table&orgs=2,3,5"),
      );
      expect(filterButton("Region").textContent).toContain("All");
      expect(fetchLeadershipAos).toHaveBeenCalledTimes(1);
    });

    it("doesn't check again an org above the AO unchecked during its lookup", async () => {
      let resolve: (d: OrgDetail) => void = () => undefined;
      vi.mocked(fetchOrgById).mockImplementationOnce(
        () => new Promise((r) => (resolve = r)),
      );
      // The link names Western NC (Boone's area) and an AO of Boone's.
      await renderWithPositions(
        { initialOrgIds: [5, 20] },
        { aosPending: true },
      );
      await waitFor(() => expect(fetchOrgById).toHaveBeenCalledWith(20));
      fireEvent.click(within(openFilter("Area")).getByLabelText("Western NC"));
      fireEvent.click(document.body);
      resolve(detail(20, "ao", 7));
      await waitFor(() =>
        expect(window.location.search).toBe("?view=table&orgs=2,3"),
      );
      expect(filterButton("Area").textContent).toContain("All");
      expect(fetchLeadershipAos).not.toHaveBeenCalled();
    });

    it("stops showing a lookup as loading once the AO is restored through its region", async () => {
      // The lookup never answers; the region's AOs restore the AO first.
      vi.mocked(fetchOrgById).mockImplementationOnce(
        () => new Promise(() => undefined),
      );
      vi.mocked(fetchLeadershipAos).mockResolvedValueOnce({
        orgs: [org(20, "Duck Pond", "ao", 7)],
        positions: [{ id: 5, name: "AO Q", orgType: "ao", orgId: null }],
        leaders: [
          {
            orgId: 20,
            kind: "position",
            id: 5,
            title: "AO Q",
            userId: 31,
            f3Name: "Mallard",
            avatarUrl: null,
            homeRegionName: "Boone",
          },
        ],
      });
      await renderWithPositions({ initialOrgIds: [20] }, { aosPending: true });
      await waitFor(() => expect(fetchOrgById).toHaveBeenCalledWith(20));
      await screen.findByText(/Loading AOs…/);

      fireEvent.click(within(openFilter("Region")).getByLabelText("Boone"));
      fireEvent.click(document.body);
      await waitFor(() =>
        expect(filterButton("AO").textContent).toContain("Duck Pond"),
      );
      await waitFor(() =>
        expect(screen.queryByText(/Loading AOs…/)).toBeNull(),
      );
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Download CSV" })
          .disabled,
      ).toBe(false);
      expect(window.location.search).toBe("?view=table&orgs=2,3,5,7,20");
    });

    it("clears a lookup failure once the AO is restored through its region", async () => {
      vi.mocked(fetchOrgById).mockRejectedValueOnce(
        new Error("API 500: /org-chart/20"),
      );
      vi.mocked(fetchLeadershipAos).mockResolvedValueOnce({
        orgs: [org(20, "Duck Pond", "ao", 7)],
        positions: [{ id: 5, name: "AO Q", orgType: "ao", orgId: null }],
        leaders: [
          {
            orgId: 20,
            kind: "position",
            id: 5,
            title: "AO Q",
            userId: 31,
            f3Name: "Mallard",
            avatarUrl: null,
            homeRegionName: "Boone",
          },
        ],
      });
      await renderWithPositions({ initialOrgIds: [20] }, { aosPending: true });
      await screen.findByText(/Couldn't find a linked AO/);

      fireEvent.click(within(openFilter("Region")).getByLabelText("Boone"));
      fireEvent.click(document.body);
      await waitFor(() =>
        expect(filterButton("AO").textContent).toContain("Duck Pond"),
      );
      expect(screen.queryByText(/Couldn't find a linked AO/)).toBeNull();
      expect(window.location.search).toBe("?view=table&orgs=2,3,5,7,20");
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Download CSV" })
          .disabled,
      ).toBe(false);
    });

    it("shows no positions for an AO position while the AO's region is looked up, or after that fails", async () => {
      let reject: (err: Error) => void = () => undefined;
      vi.mocked(fetchOrgById).mockImplementationOnce(
        () => new Promise((_, r) => (reject = r)),
      );
      // Southeast has a Sector Q, which the default view would show.
      vi.mocked(fetchLeadership).mockResolvedValue({
        orgs: ORGS,
        positions: POSITIONS,
        leaders: [
          ...LEADERS,
          {
            orgId: SOUTHEAST,
            kind: "position",
            id: 4,
            title: "Sector Q",
            userId: 14,
            f3Name: "Compass",
            avatarUrl: null,
            homeRegionName: null,
          },
        ],
      });
      // Position 5 (AO Q) isn't in the base data, so it waits on the AO.
      render(
        <OrgTable
          initialOrgIds={[20]}
          initialTableOptions={{ ...DEFAULT_TABLE_OPTIONS, positionIds: [5] }}
        />,
      );
      await screen.findByText(/Loading AOs…/);
      expect(screen.getByText(/0 positions · 1 role/)).toBeTruthy();
      expect(screen.queryByText(/Compass/)).toBeNull();

      reject(new Error("API 500: /org-chart/20"));
      await screen.findByText(/Couldn't find a linked AO; refresh to retry/);
      expect(screen.getByText(/0 positions · 1 role/)).toBeTruthy();
      expect(screen.queryByText(/Compass/)).toBeNull();
      // An effect writes the URL, which can come after the text is on the page
      await waitFor(() =>
        expect(window.location.search).toBe("?view=table&orgs=20&positions=5"),
      );
    });

    it("looks each linked AO up only once", async () => {
      vi.mocked(fetchOrgById).mockRejectedValueOnce(
        new Error("API 500: /org-chart/97"),
      );
      await renderWithPositions({ initialOrgIds: [97] }, { aosPending: true });
      await screen.findByText(/Couldn't find a linked AO; refresh to retry/);

      // Checking another region reloads AOs, which re-runs the lookup step.
      vi.mocked(fetchLeadershipAos).mockResolvedValueOnce({
        orgs: [org(40, "Banyan", "ao", 8)],
        positions: [],
        leaders: [],
      });
      fireEvent.click(
        within(openFilter("Region")).getByLabelText("Coral Gables"),
      );
      fireEvent.click(document.body);
      await waitFor(() => expect(fetchLeadershipAos).toHaveBeenCalledWith([8]));
      await waitFor(() =>
        expect(screen.queryByText(/Loading AOs…/)).toBeNull(),
      );
      expect(fetchOrgById).toHaveBeenCalledTimes(1);
      expect(captureException).toHaveBeenCalledTimes(1);
      expect(window.location.search).toContain("97");
    });

    it("restores the AO when the visitor unchecks an org above it, then checks it again", async () => {
      let resolve: (d: OrgDetail) => void = () => undefined;
      vi.mocked(fetchOrgById).mockImplementationOnce(
        () => new Promise((r) => (resolve = r)),
      );
      vi.mocked(fetchLeadershipAos).mockResolvedValueOnce({
        orgs: [org(20, "Duck Pond", "ao", 7)],
        positions: [],
        leaders: [],
      });
      // The link names Western NC (Boone's area) and an AO of Boone's.
      await renderWithPositions(
        { initialOrgIds: [5, 20] },
        { aosPending: true },
      );
      await waitFor(() => expect(fetchOrgById).toHaveBeenCalledWith(20));
      fireEvent.click(within(openFilter("Area")).getByLabelText("Western NC"));
      fireEvent.click(document.body);
      fireEvent.click(within(openFilter("Area")).getByLabelText("Western NC"));
      fireEvent.click(document.body);
      resolve(detail(20, "ao", 7));
      await waitFor(() =>
        expect(filterButton("AO").textContent).toContain("Duck Pond"),
      );
      expect(window.location.search).toMatch(/,7,20$/);
    });
  });
});
