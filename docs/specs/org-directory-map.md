# Org geographic directory map

> Human designer: taterhead247 (@taterhead247)

## 1. Summary

Anyone — no account required — can open the **F3 Geographic Directory** at
`/org` on the homepage and browse F3 Nation's organizational hierarchy on an
interactive map. Orgs are drawn as polygons per layer (sectors → areas →
regions, with AOs as the leaf), and a visitor can drill down by clicking,
search for an org by name, and open a side panel showing an org's leadership,
descendant counts, footprint, and contact links. Clicking the leaf layer (a
region) reveals its **AOs** as location pins on the map; hovering or clicking a
pin opens a panel listing the AOs active at that location with their leadership
and contact links. The hierarchy is
**depth-agnostic**: the set of layers is derived from the shared `OrgType`
config, so inserting a new tier (e.g. a future "territory") or skipping an
unpopulated tier for one branch requires no per-level code.

## 2. Context & links

- App(s) affected: **homepage** (UI), **api** (`packages/api` org-chart router).
- Key code:
  - `apps/homepage/src/app/org/page.tsx`,
    `apps/homepage/src/app/org/_components/org-map-loader.tsx`
  - `apps/homepage/src/app/org/_components/org-map.tsx` (Leaflet map + state),
    `org-info-panel.tsx`, `location-info-panel.tsx` (AO location panel),
    `search-box.tsx`
  - `apps/homepage/src/app/org/_components/org-directory.tsx` (Map/Table
    host; carries selections across switches), `directory-spinner.tsx`,
    `view-switcher.tsx`, `org-table.tsx` (Table view), `org-accordion.tsx`
    (Table view on portrait phones), `leader-parts.tsx` (avatar, tags, and
    placeholder labels shared by both), and `_lib/leadership-table.ts` (Table
    rows, cascading filters, org grouping), `_lib/leadership-csv.ts` (Table
    CSV export), `_lib/use-media-query.ts` (portrait-phone detection),
    `_lib/viewport-restore.ts` (when a refresh's saved view is restored),
    `_lib/cancellable.ts` (drops the Map's first load when dev Strict Mode
    runs it twice)
  - `apps/homepage/src/app/org/_lib/`: `navigation.ts` (depth-agnostic drill
    logic), `org-chart.ts` (`LAYER_TYPES`, `orgTypeRank`, `buildOrgHierarchy`),
    `geo-utils.ts`, `url-state.ts`, `api.ts`, `use-ao-search.ts` (debounced
    server-side AO search), `types.ts`
  - `packages/api/src/router/org-chart/index.ts` (`publicReadProcedure` REST
    reads: `all`, `byId`, `byLocation` for AO location details, `aos`
    for AO name search, and `leadership` plus `leadershipAos` for the Table
    view)
  - `@acme/shared/app/enums` (`OrgType`),
    `@acme/shared/app/org-hierarchy` (`orgTypeDisplay`, `orgTypeRank`)

## 3. User stories

- As a **visitor (no account)**, I want to see either a Map view or a Table
  view of the directory, with the Map view loading by default.
- As a **visitor in the Table view**, I want to search for a sector,
  territory, area, or region.
- As a **visitor in the Table view**, I want to see all positions and roles
  with their related information in three columns: **Org** (the org's name and
  its level, e.g. "Boone (Region)"), **PAX** (avatar, name, and home region, e.g. "Gator (Coral Gables)"), and
  **Position/Role** (the position or role name and its type).
- As a **visitor in the Table view**, I want filter dropdowns for sector,
  territory, area, and region whose options update based on what else is
  selected — e.g. with the North Carolina territory selected, only areas and
  regions in North Carolina are offered.
- As a **visitor in the Table view**, I want to choose multiple orgs in each
  filter and search within a filter's options.
- As a **visitor in the Table view**, I want to sort the table by any column.
- As a **visitor in the Table view**, I want to download a CSV of the rows
  matching my current filter selections.
- As a **visitor**, when I switch from the Map to the Table view, I want the
  Map's current selection to set the Table's filter selections.
- As a **visitor**, when I switch from the Table to the Map view, I want the
  Table's filter selections to set the Map's selection; where a filter has
  several selections, the Map uses the lowest filter that has exactly one
  (e.g. one sector, one territory, and three areas selected → the territory).
- As a **visitor on the Map view**, I want a page refresh to keep my
  selections and zoom level.
- As a **visitor on the Table view**, I want a page refresh to keep my filter
  selections.
- As a **visitor in the Table view**, I want to clear all my filter selections
  at once when any are selected.
- As a **visitor in the Table view**, I want every row to name a position or
  role, never a "NO POSITIONS FILLED" placeholder: a position nobody fills is
  an open position, shown only when I turn on "Show open positions", so I can
  see where leadership is missing.
- As a **visitor in the Table view**, I want "Show Positions" and "Show
  Roles" checkboxes, both on by default, to list or hide each kind of row,
  each with its own filter that shows only while it is on: a **Position**
  filter listing every position from Nation down to the AO, in org order and
  then by name, under each level an **SLT** tier (the Shared Leadership
  Team's positions, e.g. Sector Q, Growth Q, IT Q) checkable as a whole; and
  a **Role** filter listing each level's **Roles** (Admin, Editor).
- As a **visitor in the Table view**, I want a "Show nearest roles" option
  that, for orgs missing an admin or an editor, lists that role's holders at
  the nearest org above them, showing which org each holder really belongs
  to and which org rolls up to it.
- As a **visitor in the Table view**, I want a "Show open positions" option,
  off by default: when on, every open position at each org in view gets a
  row with "NO PAX LISTED" and the position's name; when off, only positions
  with PAX in them are listed.
- As a **visitor on the Map view**, I want the breadcrumb directly above the
  search box.
- As a **visitor on desktop**, I want the Map / Table toggle at the top right
  in both views.
- As a **visitor on a portrait phone in the Table view**, I want the filters
  stacked vertically and the results grouped by org in an accordion — each
  person's PAX and position/role on one visible line, the first org with
  positions open, the rest closed, with an arrow showing each org's state.
- As a **visitor in the Table view** with no filters selected (opened directly,
  or switched from the Map with nothing selected), I want to see only the
  Nation and sector positions, without their child orgs.
- As a **visitor (no account)**, I want to browse F3's sectors, areas, and
  regions on a map so that I can understand how F3 is organized geographically.
- As a **PAX looking for a leader**, I want to open a region and see its
  leadership (or the nearest higher-level admins) so that I know who to contact.
- As a **PAX sharing a view**, I want the URL to encode the org I'm looking at
  so that a link reopens the same view.
- As a **visitor exploring a region**, I want to click a region to see its AOs
  as pins on the map and open a pin to view that location's AOs — their
  leadership, contact links, and active-event count.
- As a **maintainer**, I want the map to survive a new hierarchy tier (or a
  branch that skips a tier) without code changes per level.
- As an **F3 admin troubleshooting data**, I want to click an org or a leader in
  the info panel to log its database identifiers to the browser console so that
  I can look it up quickly.

## 4. Acceptance criteria (testable, non-contradictory)

### Load & render

- **AC-1** — GIVEN an anonymous visitor WHEN `/org` loads THEN the map renders
  with org polygons for the broadest present layer and no sign-in prompt or
  auth redirect.
- **AC-2** — GIVEN the map is loaded THEN the brand subtitle and the layer
  buttons list exactly the navigable layers present in the data, labeled with
  the plural display names from `@acme/shared` (so a newly added tier appears
  automatically and is pluralized correctly).
  The search placeholder lists those same present layers from broadest to most
  specific using their shared plural labels, followed by AOs, which are searched
  separately on the server.

### Views

- **AC-24** — GIVEN an anonymous visitor WHEN `/org` loads THEN the **Map**
  view is shown by default (unless the URL says `?view=table`, AC-36).
- **AC-25** — GIVEN either view THEN a Map / Table switcher is visible and
  marks the current view. On desktop (the side-by-side layout, including
  sideways phones) it sits at the top right of the header in both views; on
  phones it sits at the right of the title row; WHEN the visitor selects the other option THEN that
  view is shown without a full page reload.
- **AC-33** — GIVEN the Map view with an org selected (the org in `?org=`)
  WHEN the visitor switches to the Table THEN that org is checked in its
  layer's filter, along with its ancestors (as in AC-27), and the rows are
  scoped to it. An org outside the Table's layers is ignored. From the Nation
  view (no org), no filters are checked.
- **AC-34** — GIVEN the Table view WHEN the visitor switches to the Map THEN
  the Map opens on the checked org in the **narrowest** filter that has
  **exactly one** checked org, at that org's default level and fit (e.g. one
  sector, one territory, and three areas → the territory; one region → that
  region). The AO filter is not used for this: the Map can't open on an AO, so
  one checked AO opens its region (when that is the only region checked).
  When no filter has exactly one checked org, the Map opens at Nation.
- **AC-35** — GIVEN the Map view WHEN the visitor drills, pans, or zooms THEN
  the URL keeps the selection (`?level=` / `?org=`, AC-8) plus the center and
  zoom as `?at=<lat>,<lng>,<zoom>` (5 decimals), rewritten after each move
  without adding history entries; WHEN the page is refreshed THEN the same
  selection opens at the saved center and zoom instead of the default fit.
  The next navigation fits as usual, including clicking the current crumb or
  the active layer button. An `?at=` that is malformed or out of
  range (latitude beyond ±90, longitude beyond ±180, zoom outside 2–20) is
  ignored and the default fit applies.
- **AC-36** — GIVEN the Table view THEN the URL holds `?view=table`, the
  checked org ids as `?orgs=<id>,<id>,…` (broadest layer first), the checked
  position ids as `&positions=<id>,…` and roles as `&roles=<level>.<role>,…`
  (e.g. `region.admin`, AC-42), `&hide=positions`, `&hide=roles`, or
  `&hide=positions,roles` while Show Positions or Show Roles is off (AC-42),
  `&open=1` while Show open positions is on (AC-43), `&openRoles=1` while
  Show open roles is on (AC-48), and `&nearest=1` while Show nearest roles is
  on (AC-44), rewritten
  on every change without adding history entries; WHEN the page is refreshed
  THEN the Table view reopens with the same orgs, positions, and roles
  checked and the same settings. Ids
  that are invalid, unknown, or outside the Table's layers are ignored (not
  applied); position ids the base data lacks and AO roles may be AO picks, so
  they stay in the URL until cleared (AC-46), while roles at levels that
  can't exist are dropped. An org id the base data lacks may be an AO: it is
  restored with its region (AC-46), even when the link names the AO alone. A
  listed org's ancestors are checked as in AC-27. Switching to the Map and
  back keeps the Position and Role filters and their pinned checkboxes (AC-42)
  as they were (the org filters follow AC-33). Sort order is not kept.
  Because the view and selections come from the URL, `/org` renders in the
  browser only (a spinner shows until it loads).

### Table view

- **AC-26** — GIVEN the Table view WHEN it loads THEN the orgs from Nation to
  region and their leadership are fetched in a single request (AC-30), and
  AOs only for the regions checked (AC-46); the table lists one row per
  person per position or role held at a table org: Nation, every navigable
  layer (sector, territory, area, region), and the AOs of checked regions. Unlike the Map, the Table
  includes orgs with no active locations, so leaders at an org nobody meets at
  yet are still listed. The columns are, in order: **Org** — the
  org's name followed by its level in parentheses (the org type's display
  label, e.g. "Boone (Region)"); **PAX** — the person's avatar (initials when
  there is none), F3 name, and home region name in parentheses, e.g.
  "Gator (Coral Gables)" (the parentheses are omitted when the person has no
  active home region); and **Position/Role** — the position or role
  title with a tag saying whether it is a position or a role. Roles are limited to the same visible roles as the info panel (admin,
  editor). Rows are ordered broadest level first (Nation first, AOs last),
  then org name (orgs that share a name stay apart), then title, then F3 name.
  There is no Nation filter; AOs have their own filter while a region is
  checked (AC-27, AC-46) and appear as the orgs beneath a checked region
  (AC-28).
- **AC-27** — GIVEN the Table view THEN there is one multi-select filter per
  present navigable layer, plus one for AOs while at least one region is
  checked (AC-46), broadest first (Sector, Territory, Area, Region, AO), each
  showing "All" when nothing is
  chosen, the org's name when one is, and "N selected" otherwise. Opening a
  filter shows a search box that narrows its options by name and a checkbox
  per option. A filter's options are only the orgs of that layer inside the
  orgs chosen in broader filters (e.g. with the North Carolina territory
  chosen, the Area and Region filters offer only orgs in North Carolina; with
  North Carolina and Florida chosen, orgs in either). Checking an org also
  checks its ancestors in the broader filters; unchecking an org also unchecks
  any narrower choices inside it. Each filter has a "Clear" action that
  unchecks everything in it and in the narrower filters. Escape closes an open
  filter and returns focus to its button; moving focus out of the popup (e.g.
  tabbing past its last option) or clicking outside closes it.
- **AC-39** — GIVEN the Table view with no filter set (opened directly by
  URL, switched from the Map with nothing selected, or after Clear filters)
  THEN it lists only positions and roles at the Nation org and the
  broadest-layer orgs (sectors), without their child orgs — except that
  positions checked in the Position filter, and roles checked in the Role
  filter, are listed at every org (AC-42).
- **AC-28** — GIVEN one or more filters THEN the table shows rows for each
  chosen org that has no chosen descendant, plus every org beneath it, down
  to regions, and the AOs of checked regions (AC-46) (e.g. North Carolina and
  Florida chosen with only the Western NC area → rows in Western NC and in
  all of Florida, down to their regions; check the Boone region too → Boone's
  AOs as well), with a count of shown rows; WHEN no rows match THEN it says "No positions or roles
  match these filters."
- **AC-38** — GIVEN the Table view THEN every row names a position or role:
  there is no per-org placeholder row, and Position/Role never reads "NO
  POSITION FILLED". A position nobody fills at an org is an open position
  (AC-43), shown only while **Show open positions** is on. So an org in view
  with nobody listed has no rows unless Show open positions is on (then it
  shows its open positions), Show open roles (AC-48) or Show nearest roles
  (AC-44) gives it rows. The count reads "N positions · K open positions · M
  roles · L open roles · J nearest roles":
  the positions part while Show Positions is on, the roles part while Show
  Roles is on, and the open and nearest parts only when above 0; with both
  off it reads "Turn on Show Positions or Show Roles".
- **AC-42** — GIVEN the Table view THEN a second line below the org filters
  holds just two filters, **Position** and **Role**, then Clear filters
  (AC-37). Each label ends with a "\*" that, on hover, focus or tap, shows a
  note, as on the Region label (AC-46): Position "Filter by Org SLTs,
  Positions and show open positions"; Role "Filter by Org, Roles, show open
  roles and nearest roles". Each filter's popup pins two checkboxes at its top, above its
  search box and options, unaffected by search: the Position filter pins
  **Show Positions** (checked by default) then **Show open positions**
  (AC-43); the Role filter pins **Show Roles** (checked by default), **Show
  open roles** (AC-48), then **Show nearest roles** (AC-44). WHEN Show Positions is unchecked THEN no
  position rows (filled or open) show, the Position button reads "Hidden",
  and the rest of its popup (Show open positions, search, options, Clear) is
  greyed out and disabled; WHEN Show Roles is unchecked THEN likewise for
  role rows (own, open or nearest) and the Role filter. While the search box is
  disabled, opening the popup focuses its first pinned checkbox. Disabled
  settings keep their values for when they are enabled again.
  - The **Position** filter lists positions only, grouped under a heading per
    level in org order — Nation, Sector, Territory, Area, Region, and AO
    only while a region is checked (AC-46) (positions not tied to a level
    under "All levels", first) — each with an
    **SLT** (Shared Leadership Team) tier: every active position an org at
    that level can hold, filled or not, by name. A position that belongs to
    one org only is labelled with that org's name in parentheses, e.g. "Comz
    Q (Boone)", and sorts after the shared positions of the same name.
  - The **Role** filter lists roles only: a heading per level present (AO
    only while a region is checked, AC-46), each
    with a **Roles** tier of Admin and Editor, meaning those role holders at
    orgs of that level. Roles are technical support, not part of the SLT.

  In both, each tier has its own checkbox: checking it checks every option
  under it, unchecking it unchecks them all, and it shows as partly checked
  when only some are. Like the org filters the button shows "All", the
  option's name, or "N selected"; a search box narrows options by name
  (tiers and headings with no match hide); there is a Clear action and the
  same Escape/blur behaviour (AC-27). A tier's checkbox always acts on the
  whole tier, even while a search hides some of its options. WHEN positions
  are checked THEN only
  those positions' rows show, and WHEN roles are checked THEN only those
  roles at their levels show; each filter narrows its own kind of row only.
  WHEN no org filter is set THEN checked positions (or roles) are listed at
  every org, nationwide (e.g. checking Region SLT "Nant'an" lists every
  region's Nant'an; checking Region Roles "Admin" lists every region admin),
  while the other kind stays at the Nation and sector orgs (AC-39). Neither
  filter narrows the org filters' options, and Clear filters (AC-37) also
  clears both.

- **AC-43** — GIVEN the Table view THEN a **Show open positions** checkbox
  pinned in the Position filter under Show Positions, unchecked by default,
  and disabled while Show Positions is off (AC-42). WHEN it is checked THEN every
  org in view gets one **open-position row** per position the org can hold
  that nobody fills there: the Org column as usual, PAX reading **NO PAX
  LISTED** (with the empty dashed avatar), and Position/Role showing the
  position's name with its Position tag, in a placeholder style (tinted
  background, muted italic uppercase "NO PAX LISTED").
  A position an org can hold is an active position at the org's level, or at
  no level, that is shared by every org (no org of its own), belongs to that
  org, or — for an AO — belongs to the AO's region (a no-level position an
  AO owns loads with that AO, AC-47). With positions checked
  in the Position filter, only those positions' open rows show. Open rows
  sit in their
  default-order place (by title among that org's rows), sort by PAX after
  people rows in either direction, and sort by Position/Role with the rest.
  The count adds "· K open positions" when K > 0. WHEN it is unchecked THEN
  no open-position rows show. Download CSV includes open rows with PAX "NO
  PAX LISTED", blank Home Region, the position's name, and Type "Position".
- **AC-48** — GIVEN the Table view THEN a **Show open roles** checkbox pinned
  in the Role filter between Show Roles and Show nearest roles, unchecked by
  default, and disabled while Show Roles is off (AC-42). WHEN it is checked
  THEN every org in view gets one **open-role row** per role (admin, editor)
  nobody holds there, for the roles checked in the Role filter only when any
  are: the Org column as usual, PAX reading **NO PAX LISTED**, and
  Position/Role showing the role with its Role tag, in the same placeholder
  style as open positions (AC-43), and sorted the same way. The count adds
  "· L open roles" when L > 0. It works alongside Show nearest roles: an org
  missing an admin can show both its open admin row and the nearest admins
  (AC-44). WHEN it is unchecked THEN no open-role rows show. Download CSV
  includes them with PAX "NO PAX LISTED", blank Home Region, the role, and
  Type "Role".
- **AC-44** — GIVEN the Table view THEN a **Show nearest roles** checkbox
  pinned in the Role filter after Show open roles, unchecked by default, and
  disabled while Show Roles is off (AC-42). It concerns roles only — admins and editors — never
  positions. WHEN it is checked THEN, for each role (admin, editor) on its
  own, every org in view with no holder of that role gets that role's
  holders at its nearest ancestor (up to and including Nation) that has any
  (e.g. an org with an editor but no admin borrows only the nearest admin).
  With roles checked in the Role filter, only the checked roles at the org
  in view's level roll up. Each is one row, as a people row (avatar, F3
  name, home region) on a light-blue tint (the open-position rows' tan, in
  blue), whose Position/Role reads the role ("admin" or "editor") with its
  Role tag followed by "via <ancestor> (<level>)" in muted text, e.g. "admin
  ROLE via F3 Nation (Nation)". Its Org column shows the org in view and
  level (e.g. "Antartica (AO)") with the holder's own org on a second line
  after a ↖ arrow ("rolls up to the nearest <role>", also given as its
  tooltip and screen-reader text), e.g. "↖ F3 Nation (Nation)", so the name
  read first is the one sorting by Org uses. No other row
  (positions, open positions, the org's own roles) gets the arrow. In the
  default order they lead the org in view's rows; otherwise they sort like
  other people rows (sorting by Org uses the org in view); and they add "·
  J nearest roles" to the count when J > 0. On portrait phones (AC-41) they
  sit under the org in view's section. Download CSV includes them with
  Position/Role "<role> (via <ancestor>)" and Type "Role". WHEN it is
  unchecked THEN no such rows show.
- **AC-29** — GIVEN the Table view's search box WHEN the visitor types THEN it
  suggests matching sectors, territories, areas, and regions (up to 8; never
  Nation, which isn't a filter), and,
  separately below them under an **AOs** heading, matching AOs with each AO's
  region beneath its name; when both groups have matches the first is headed
  **Orgs**. AOs are searched on the server, as on the Map
  (`/org-chart/aos`: AOs with an active event), since the Table loads AOs only
  per region (AC-46). The placeholder lists AOs among the levels. WHEN the
  visitor selects an org THEN it is checked exactly as if it had been checked
  in its filter; WHEN they select an AO THEN its region is checked (loading
  its AOs) and then the AO itself. Enter picks the first org match, or the
  first AO match when no org matches.
- **AC-31** — GIVEN the Table view THEN each column header (Org, PAX,
  Position/Role) is a sort button: the first click sorts ascending by that
  column (Org by org name, PAX by F3 name, Position/Role by title), the second
  descending, and the third returns to the default order (AC-26). Every
  sortable header shows a neutral sort icon (↕) by default so it reads as
  sortable; the sorted header replaces it with its direction (▲ or ▼) and
  exposes it via `aria-sort`; ties keep the
  default order.
- **AC-37** — GIVEN the Table view WHEN at least one filter has a checked
  org, position or role, or a pinned checkbox (AC-42–AC-44, AC-48) is off
  its default, THEN a **Clear filters** button shows beside the filters;
  WHEN the visitor clicks it THEN every filter, the Position and Role filters
  (AC-42) included, returns to "All", every pinned checkbox returns to its
  default (Show Positions and Show Roles checked; Show open positions, Show
  open roles and Show nearest roles unchecked), the table lists the Nation
  and sector rows (AC-39), the URL drops its `orgs`, `positions`, `roles`,
  `hide`, `open`, `openRoles` and `nearest` (AC-36), and the button hides.
  It is hidden while everything is at its default. Each filter's own Clear
  works as in AC-27.
- **AC-41** — GIVEN the Table view on a portrait phone (the same viewports
  as AC-23's phone layout) THEN the filters stack in one column (search, then
  one filter per row, then Clear filters), and in place of the table the rows
  in view (AC-28, AC-38, AC-39) are grouped into an accordion with one section
  per org, in the table's order. Each section header shows the org's name and
  level, e.g. "Boone (Region)", with ▼ when open and ▶ when closed, and
  toggles on tap (`aria-expanded`). Inside an open section each person is one
  line: avatar, F3 name, home region in parentheses, then the position/role
  title and its Position/Role tag, cut short with an ellipsis rather than
  wrapping. An open position or role (AC-43, AC-48) shows one line, "NO PAX
  LISTED" then the position's or role's name and its Position or Role tag, in
  the AC-43 placeholder style; a nearest role (AC-44) is a person line on the light-blue tint whose
  title ends with "via <ancestor>". The Position and Role filters (AC-42)
  stack after the org filters, before Clear filters. When the rows load or the filters change, the first
  org with anyone listed is open and all others are closed, and the same when
  a region's AOs load. The count and Clear filters (AC-37) work as on desktop; Download CSV
  (AC-32) and the column sort (AC-31) are not shown. Landscape phones and wider
  screens keep the table.
- **AC-32** — GIVEN the Table view WHEN the visitor clicks **Download CSV**
  THEN the browser saves `f3-positions-and-roles-YYYY-MM-DD.csv` (the local
  date) containing exactly the rows in view on every page (AC-45) — the
  current filter selections applied, in the current sort order — with no
  extra request. The
  columns are, in order: Org (name), Level (e.g. Region), PAX (F3 name, or
  "Unknown"), Home Region (blank when none), Position/Role (title), and Type
  (Position or Role). The file is UTF-8 with a byte-order mark and CRLF line
  endings; fields containing commas, quotes, or line breaks are quoted, and
  any field starting with `=`, `+`, `-`, `@`, tab, or carriage return is
  prefixed with an apostrophe so spreadsheet apps don't run it as a formula.
  The button is disabled when no rows match, and is not shown on portrait
  phones (AC-41).
- **AC-45** — GIVEN the Table view with rows in view THEN they are shown a
  page at a time, with F3 Apps style pagination: below the table (or the portrait-phone
  accordion, AC-41) a footer has first (`<<`), previous (`<`), "Page n of m", next
  (`>`) and last (`>>`) buttons, "Showing a–b of N rows", and a **Page size**
  select of 10, 20 (the default), 50 or 100. First and previous are disabled
  on page 1, next and last on the last page. Only the current page's rows are
  rendered; the count (AC-38) and Download CSV (AC-32) cover every page. WHEN
  the filters, the pinned checkboxes (AC-42–AC-44) or the sort change THEN it
  returns to page 1. WHEN the page size changes THEN the page holding the
  previous page's first row is shown. The page and page size are not kept in
  the URL. The footer is hidden when no rows match. Paging limits what is
  drawn, not what is downloaded: rows down to regions load in one request
  (AC-30) and AO rows per checked region (AC-46).
- **AC-46** — GIVEN the Table view THEN AOs load only for checked regions, to
  keep the first load small: with no region checked there is no AO filter, no
  AO rows, and no AO level in the Position or Role filter. The Region label
  reads "Region \*"; hovering, focusing or tapping the \* shows "Choose a region or
  regions to load AO positions". Tapping the \* again, tapping elsewhere, Escape, or moving focus away closes the note (Escape hides a hover-shown note too, until the pointer leaves and returns); on touch screens, where nothing hovers, a tap is how it opens. WHEN one or more regions are checked THEN
  the AOs of the newly checked ones are fetched in one request (AC-47) while
  the count line adds "· Loading AOs…"; once loaded, the AO filter appears
  after Region on the first line, the Position and Role filters gain an AO
  level (AO positions, including ones owned by the region or one of its AOs,
  and AO Admin/Editor), and those AOs' rows show (AC-28). Unchecking a region
  hides its AOs again; checking it again reuses what was loaded, with no new
  request. WHEN the request fails THEN the count line says "Couldn't load
  AOs; check the region again to retry", and checking the region again
  retries, as does picking one of its AOs in search; each region's load is
  reported on its own, so "Loading AOs…" and the failure note show while any
  checked region is loading or has failed. Until every checked region's AOs
  are in, Download CSV is disabled, and Position or Role picks waiting on
  them match nothing rather than widening to every row. A link or URL naming
  AOs (AC-36) checks their regions first, then the AOs once loaded. When it
  names the regions too, as the page writes them, nothing more is needed;
  once every checked region's AOs are in, each AO id still not found (a link
  naming an AO without its region) is looked up to find its region, up to 5
  per link, and that region is checked, then the AO once loaded. An id that
  isn't found, isn't an AO, or whose region isn't listed is dropped, as are
  ids past the first 5, and one whose region, or an org above it, the
  visitor unchecked (so it isn't checked again). While a lookup runs (and the AO isn't yet restored another way), the count line
  shows "· Loading AOs…", Download CSV is disabled, and Clear filters is
  offered (it drops the pending AO). If a lookup fails (not a missing AO;
  an API too old to give the AO's parent counts as a failure), the count
  line adds "· Couldn't find a linked AO; refresh to retry" and Download CSV
  stays disabled, until the AO is restored another way (its region checked,
  or the AO picked in search, if its region is listed) or Clear filters,
  which is offered meanwhile, drops it. Until every checked region's AOs are in, and
  while an AO's region is being looked up or its lookup has failed, the URL
  keeps the link's AO ids, so a refresh or retry can still restore them. An AO picked in search (AC-29)
  checks its region, then the AO once loaded, unless the region is unchecked
  or Clear filters runs first; an AO of a region loaded earlier is checked at
  once, with no new request. AO positions or roles picked while no region is
  checked are set aside, not shown, and return when the region is checked
  again; they stay in the URL meanwhile.

### Navigation & drill-down (depth-agnostic)

- **AC-3** — GIVEN a drillable org polygon (e.g. a sector or area) WHEN the
  visitor clicks it THEN the map navigates to that org's next populated child
  layer, updates the breadcrumb, and writes the org's id to the URL.
- **AC-4** — GIVEN a leaf layer org (the most specific navigable layer, e.g. a
  region) WHEN the visitor clicks it THEN the map does **not** drill to a child
  layer; instead it reveals the region's AO location pins (see AC-17). Hovering
  the region still loads its info while no pins are shown.
- **AC-5** — GIVEN a branch whose intermediate tier is unpopulated (e.g. a
  region that hangs directly off a sector because its area tier is empty) WHEN
  the visitor drills from the parent THEN navigation skips the empty tier and
  lands on the next populated layer rather than an empty level.
- **AC-40** — GIVEN the Map view THEN the location breadcrumb (Nation, then
  the selected path) sits directly above the search box, inside the search
  card — in the sidebar on desktop and in the floating search card on phones
  — not in the header. It stays on one line and scrolls sideways when long,
  keeping the current crumb in view; the current crumb, other than Nation,
  is highlighted.
- **AC-6** — GIVEN a selected path WHEN the visitor clicks a breadcrumb crumb
  (or the "Nation" crumb) THEN the view returns to that ancestor's level (the
  Nation crumb returns to the broadest present layer) and the URL updates.
- **AC-7** — GIVEN the International sector is selected WHEN the visitor drills
  into any sub-level THEN every descendant org of that type is shown (not only
  direct children), because International's structure does not nest cleanly
  through the middle tiers.
- **AC-22** — GIVEN the API includes an intermediate org tier that the deployed
  homepage bundle does not recognize WHEN the homepage builds its hierarchy
  THEN it skips that tier and connects each recognized descendant to its nearest
  recognized ancestor, leaving no dangling parent references. For example, an
  area beneath an unknown territory remains reachable from its sector, along
  with its regions. Navigation and counts for recognized descendants continue
  working, and region AO pins and location panels retain the behavior specified
  in AC-17 and AC-18. Today's five-tier hierarchy behaves unchanged.

### URL state

- **AC-8** — GIVEN a deep link `?org=<id>` WHEN the map loads THEN it restores
  the view for that org; selecting a region via search writes the region's own
  id (not its parent area's) so the link reopens the region.
- **AC-9** — GIVEN a `?level=` value that names a navigable layer (e.g.
  `?level=regions`) THEN it is honored; a value naming a non-navigable type
  (`ao`/`nation`), an unrecognized name, or a numeric value is ignored rather
  than stranding the view.

### Search

- **AC-10** — GIVEN the visitor types a non-blank query THEN a result list
  opens combining instant client-side fuzzy matches across the navigable layers
  with server-searched **AO** matches (see AC-21); a blank query closes it; a
  non-blank query with no matches from either source shows a distinct "No
  matches" state.
- **AC-11** — GIVEN search results WHEN the visitor selects an org (click or
  Enter) THEN the map navigates to it and the list closes and stays closed —
  including after blurring and re-focusing the input, which must not resurface
  the prior partial-query matches. Selecting an **AO** result instead navigates
  to its region, shows that region's pins, and opens the AO's location panel
  (see AC-21).
- **AC-21** — GIVEN AOs are not part of the client dataset (the chart loads
  regions, not AOs) WHEN the visitor types (≥2 characters) THEN AO matches are
  fetched from `GET /v1/org-chart/aos?searchTerm=...` after a short debounce,
  superseded requests are aborted, and each hit shows the AO name with its
  region.
  Selecting one navigates to the AO's region, drops that region's pins, and
  opens the AO's busiest active location; only active AOs with active public
  events at active locations are returned.

### Org info panel

- **AC-12** — GIVEN an org WHEN the visitor hovers (debounced) or selects it
  THEN the panel shows its name, type, email/social links when present,
  descendant counts, footprint (for regions), and leadership.
- **AC-13** — GIVEN an org THEN the counts panel shows one row per navigable
  layer strictly below that org's rank, ordered root→leaf (depth-agnostic).
- **AC-14** — GIVEN an org with no admins on its own record THEN the panel
  surfaces the nearest ancestor **up to and including the nation** that has
  admins; IF an ancestor lookup fails so the result is inconclusive THEN a
  distinct "couldn't verify admins" message shows instead of "No admins
  listed"; AND switching between two admin-less orgs never shows the previously
  viewed org's admins while the new lookup runs.
- **AC-16** — GIVEN an F3 admin with browser devtools open WHEN they click an
  org's title, an AO's name, or a leader entry in either the org or the AO
  location panel THEN the corresponding identifiers (org/AO id/name/type, or
  user/position/role ids) are logged to the console as a quick lookup aid.

### AOs (leaf locations)

- **AC-17** — GIVEN the leaf layer (e.g. a region) WHEN the visitor clicks a
  region polygon THEN its active AO locations render as pins layered above the
  polygons and the panel shows that region's info (touch has no hover to load
  it first); while pins are shown, polygon-hover no longer swaps the info panel,
  and changing level, clicking a breadcrumb, or any polygon re-render clears the
  pins. A pin that lands under the cursor from that click does not open on its
  first hover, so the region's info stays shown; it opens when clicked, after
  the pointer leaves it, when another pin is hovered, or once the pointer moves
  a tap target's width (32px) from the click point. A pin that did not land
  under the cursor opens on its first hover.
- **AC-18** — GIVEN AO pins are shown WHEN the visitor hovers (except the pin
  dropped under the cursor, per AC-17) or clicks a pin THEN the side panel shows that location's active AOs — each with name,
  active-event count, email/social links, and leadership positions; a load
  failure shows "Failed to load details." and a location with no active AOs
  shows an empty state. A late-arriving pin response never overrides a newer org
  or pin selection.
- **AC-19** — GIVEN multiple distinct AO locations share identical coordinates
  THEN their pins are fanned out around a small circle so each remains
  individually hoverable and clickable.

### Phone layout

- **AC-23** — GIVEN a viewport narrower than 768px that is upright or taller
  than 500px WHEN `/org` loads THEN the map fills the screen below a compact
  header (the title and Map / Table switcher, then one swipeable row of layer
  buttons), the search card — the breadcrumb (AC-40) above the search box —
  floats over the top of the map, and the info panel is a bottom sheet that
  shows a peek of the selected org or location and expands from its handle.
  Tapping a pin expands the sheet; tapping the map, a breadcrumb, a layer
  button, or another org collapses it. Map fits keep the focused orgs clear of
  the search box and the collapsed sheet, and the tile attribution stays
  visible. Each pin has a 32px square tap target; co-located pins fan out so
  their targets do not overlap and each opens its own location. On any
  touch-capable screen the search input stays at 16px so iOS Safari does not
  zoom on focus. Landscape screens up to 500px tall (sideways phones, at any
  width) use the side-by-side layout with a one-row header instead, since a
  bottom sheet would leave almost no map.

### API

- **AC-15** — GIVEN the org-chart endpoints are `publicReadProcedure` WHEN
  any caller, with or without a credential, calls `GET /v1/org-chart`,
  `GET /v1/org-chart/{orgId}`, `GET /v1/org-chart/location/{locationId}`,
  `GET /v1/org-chart/aos`, `GET /v1/org-chart/leadership`, or
  `GET /v1/org-chart/leadership/aos` THEN it receives
  the directory data, and requests are subject to the per-IP rate limit. The
  homepage client sends the `client` header, and a role-less Bearer key only
  when `NEXT_PUBLIC_ORG_MAP_API_KEY` is set.
- **AC-20** — GIVEN the AO location endpoint WHEN the client calls
  `GET /v1/org-chart/location/{locationId}` THEN it returns the active
  location's active AOs (`orgType = "ao"`, active), their active-event counts,
  and active leadership only. A location returns NOT_FOUND, with no name or
  coordinates, unless it is active and hosts at least one active, non-private
  event. Across every org-chart read, inactive orgs, events and users,
  private events, and anything under an inactive ancestor org are excluded.
  Location/AO counts never double-count an AO across co-located records
  (records sharing coordinates merge, taking the max AO count).
- **AC-30** — GIVEN the leadership endpoint WHEN the client calls
  `GET /v1/org-chart/leadership` THEN it returns, in one response, every
  active non-AO org whose ancestors are all active, Nation included, whether
  or not it has active locations (id, name, type, parent id); every active
  position those orgs can hold (id, name, level or null, owning org id or
  null) — none at AO level, and none owned by an org not listed; and every position
  holder (active positions) and role holder at those orgs, each with its org
  id, kind (position or role), title, user id, F3 name, avatar URL, and home
  region name (null when the user has no home region or it is inactive);
  inactive orgs, orgs under an inactive ancestor, and inactive users are
  excluded.
- **AC-47** — GIVEN the AO leadership endpoint WHEN the client calls
  `GET /v1/org-chart/leadership/aos?regionIds=<id>&regionIds=<id>…` (1 to
  1000 regions) THEN it returns, in the same shape as AC-30, the active AOs
  of those regions (none for an inactive region or one under an inactive
  ancestor); the active AO-level positions shared by every AO or owned by one
  of those regions or AOs, and the active no-level positions owned by those
  AOs; and every position and admin/editor role holder at those AOs, with
  the same exclusions as AC-30. No regions, more than 1000, or an id outside
  1 to 2147483647 is a validation error, and the OpenAPI spec states those
  bounds. `GET /v1/org-chart/{orgId}` also returns the org's `parentId` (null
  at the top of the tree), which the Table uses to find an AO's region
  (AC-46); an `orgId` outside 1 to 2147483647 is a validation error.

## 5. Roles & authorization (RBAC)

The directory is **public, read-only, and requires no user account**. The
org-chart read procedures are **`publicReadProcedure`**, so the browser calls
them directly with no credential, plus a `client` header. The static bundle
carries an API key only when `NEXT_PUBLIC_ORG_MAP_API_KEY` is set, and then
only a role-less one: anything in it is visible in devtools.

| Action                                                                                                                                          | Allowed                       | Explicitly denied                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | -------------------------------------- |
| Browse the directory map, search, view details                                                                                                  | Everyone, anonymous included  | —                                      |
| Call `GET /v1/org-chart[/{id}]`, `/org-chart/location/{id}`, `/org-chart/aos`, `/org-chart/leadership`, or `/org-chart/leadership/aos` directly | Everyone, anonymous included  | —                                      |
| Create / edit / delete any org data here                                                                                                        | No one (feature is read-only) | All callers (no write endpoints exist) |

All callers are subject to the in-memory per-IP rate limit (~500 req/min per
instance in production) — a per-instance limit, not a global cap.

Every read procedure (`all`, `byId`, `byLocation`, `aos`) returns **active
records only** — inactive orgs, locations, events, and users are excluded, as
is anything under an inactive ancestor org, so the directory never surfaces
deactivated orgs, venues, or people. Every contact detail on an org (email,
phone, website, social links) is public by intent and returned to every
caller.

## 6. Out of scope / non-goals

- Any create/edit/delete of org data (this is a read-only directory).
- End-to-end (Playwright) coverage: the map component is browser/Leaflet-only;
  its pure navigation, search, geometry, and panel logic are unit-tested, and
  the Leaflet render layer is excluded from coverage.

## 7. Critical-path test cases

1. Anonymous `/org` load renders org polygons with no auth wall (AC-1).
2. Drill a sector → area → region: breadcrumb and URL update; deep-linking the
   resulting URL restores the same view (AC-3, AC-8).
3. Drilling a branch with an empty intermediate tier skips to the next
   populated layer (AC-5); the International sector shows descendants of the
   drilled sub-level (AC-7).
4. Search → select an org result → list closes and does not reopen on refocus
   with stale matches (AC-11). Typing also returns debounced AO matches from
   the server; selecting an AO navigates to its region and opens its location
   (AC-21).
5. An admin-less org surfaces the nearest ancestor admins; an inconclusive
   lookup shows the distinct "couldn't verify" message (AC-14).
6. The org-chart endpoints serve the directory to a caller with no credential,
   with every org contact detail returned (AC-15).
7. Clicking a region reveals its AO pins and keeps that region's info shown
   even when a pin lands under the cursor; hovering/clicking a pin opens the
   location panel listing the active AOs there (AC-17, AC-18); co-located pins
   fan out so each is selectable (AC-19); the location endpoint returns only
   active AOs and leadership (AC-20).
8. Load a hierarchy containing an unrecognized intermediate tier: its children
   reconnect to the nearest recognized ancestor with no dangling parent IDs;
   drilling from sector to area to region, descendant counts, and region AO
   pins continue working (AC-22, AC-17, AC-18).
9. `/org` opens on the Map; switching to Table (nothing selected) lists only
   sector position and role holders from one leadership request (AC-39); picking a territory narrows the Area
   and Region dropdowns and the rows to that territory, and picking a region
   from search checks it and its ancestors in their filters; sorting by PAX
   orders rows by F3 name (AC-24–AC-31). Download CSV saves exactly the
   filtered, sorted rows, with formula-like values neutralized (AC-32).
10. Drill the Map to a territory and switch to Table: the territory and its
    sector are checked. Check two of its areas and switch to Map: the Map
    opens on the territory. Zoom the Map and refresh: the same territory opens
    at the same zoom. Refresh on the Table: the same filters stay checked
    (AC-33–AC-36).
11. In the Table, pick a territory with an area or region that has no
    position or role holders and at least one position it can hold: with
    the open and nearest options off, that org has no rows, and no row reads
    "NO POSITIONS FILLED"; check Show open positions and it appears with a
    "NO PAX LISTED" row per unfilled position (AC-38, AC-43).
12. Open the Position filter: each level with positions has an SLT tier
    (positions sorted by name, org-only ones labelled by org) and no roles.
    Checking Region SLT checks all its positions, and unchecking it clears
    them. Check Region "Nant'an" with no org filter: every region's Nant'an
    is listed, with the Nation and sector roles still shown. Pick a region:
    the AOs beneath it appear too. Open the Role filter: each level has a
    Roles tier (Admin, Editor). Refresh: the checked positions and roles stay
    checked (AC-42, AC-28, AC-36).
13. Pick a region and check Show open positions: each unfilled position at
    the region and its AOs gets a "NO PAX LISTED" row with the position's
    name, including at orgs with nobody listed; the count adds "· K open
    positions"; the CSV includes them; unchecking removes them (AC-43).
    In the Position filter, uncheck the pinned Show Positions: every
    position row goes, the button reads "Hidden", and the rest of the popup
    is disabled; the same for Show Roles in the Role filter (AC-42).
14. Pick a region with an editor but no admin and check Show nearest roles:
    the nearest ancestor's admins are listed with "via <ancestor>" on the
    light-blue tint, their Org cell showing the region and "↖ <ancestor>"
    beneath it (sorting by Org keeps them with the region's rows), and the region's own editor and positions have no arrow; its
    AOs, with no roles, also borrow the region's editor; with Region Roles
    "Admin" checked only admins roll up; the CSV marks them "(via …)";
    unchecking removes them (AC-44).
15. Check enough orgs for more than 20 rows: 20 rows show with "Page 1 of
    m"; next shows the following rows; changing the page size to 50 keeps the
    top row in view; sorting or changing a filter returns to page 1; the
    count and the CSV cover every page (AC-45).
16. With no region checked, there is no AO filter and no AO level in the
    Position or Role filter, and hovering the Region "\*" explains why. Check
    a region: one `/leadership/aos` request loads its AOs, the AO filter and
    AO levels appear, and its AOs' rows show; uncheck and re-check it: no new
    request. Search an AO and pick it: its region, then the AO, are checked
    (AC-46, AC-47, AC-29). Open `/org?view=table&orgs=<an AO id>` (no region
    in the link): its region, then the AO, are checked (AC-46).
17. Pick a region with no editor and check Show open roles: it gets a "NO PAX
    LISTED" editor row with a Role tag; the count adds "· 1 open role" (more
    with other orgs missing roles); with Region "Admin" checked in the Role
    filter only open admin rows show; the CSV has Type "Role"; unchecking
    Show Roles hides them and disables Show open roles (AC-48).

## 8. Observability

- The `/org` client is a static export and does not emit server logs. Client
  fetch failures surface as UI states, not console noise: the map shows
  "Failed to load: …", an org detail failure shows "Failed to load details.",
  and an inconclusive nearest-admin climb shows the "couldn't verify admins"
  message.
- Server side, the org-chart procedures log through `@acme/logger` on error via
  the shared API handler (`api.openapi.handler_error`).
- The info panel intentionally logs org and user identifiers to the browser
  console on click (org title, AO name, or leader entry, in either the org or
  the AO location panel) as an admin troubleshooting aid; this is deliberate and
  exposes only already-public directory ids.
