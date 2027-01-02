import type { OrgOption } from "./types";
import type { Level } from "./url-state";

export interface ReviewOrg extends OrgOption {
  parentId: number | null;
  lastAnnualReview: string | null;
}

export function hierarchy(orgs: ReviewOrg[], scope: number | null) {
  const index = new Map(orgs.map((o) => [o.id, o]));
  if (index.size !== orgs.length)
    throw new Error("Incomplete organization hierarchy: duplicate ID");
  function path(org: ReviewOrg) {
    const chain = [org];
    let parent = org.parentId;
    while (parent != null) {
      const next = index.get(parent);
      if (!next || chain.includes(next))
        throw new Error(
          `Incomplete organization hierarchy: org ${org.id}, ${next ? "cycle at" : "missing"} parent ${parent}`,
        );
      chain.push(next);
      parent = next.parentId;
    }
    return chain;
  }
  const scoped = orgs.filter((o) =>
    path(o).some((item) => scope === null || item.id === scope),
  );
  const selected = scope === null ? undefined : index.get(scope);
  const breadcrumbs = selected
    ? path(selected)
        .reverse()
        .filter((o) => o.orgType !== "nation")
    : [];
  return { scoped, breadcrumbs, path };
}

export function compareOrgs(
  orgs: ReviewOrg[],
  scope: number | null,
  level: Level,
  cutoff: string,
) {
  const { scoped, breadcrumbs, path } = hierarchy(orgs, scope);
  const groups = new Map(
    scoped
      .filter((o) => o.orgType === level)
      .map((o) => [
        o.id,
        { ...o, parent: path(o)[1]?.name, total: 0, qualifying: 0 },
      ]),
  );
  const skipped = { total: 0, qualifying: 0 };
  let total = 0,
    qualifying = 0;
  for (const org of scoped) {
    if (org.orgType !== (level === "ao" ? "ao" : "region")) continue;
    const ancestor = path(org).find((item) => item.orgType === level);
    const row = (ancestor && groups.get(ancestor.id)) ?? skipped;
    row.total++;
    total++;
    if (org.lastAnnualReview !== null && org.lastAnnualReview >= cutoff) {
      row.qualifying++;
      qualifying++;
    }
  }
  return {
    breadcrumbs,
    rows: [...groups.values()],
    skipped,
    total,
    qualifying,
  };
}
