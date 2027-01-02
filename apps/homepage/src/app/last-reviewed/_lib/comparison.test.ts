import { expect, it } from "vitest";
import { compareOrgs } from "./comparison";
import type { ReviewOrg } from "./comparison";
const orgs: ReviewOrg[] = [
  {
    id: 1,
    parentId: null,
    name: "Nation",
    orgType: "nation",
    lastAnnualReview: null,
  },
  {
    id: 2,
    parentId: 1,
    name: "West",
    orgType: "sector",
    lastAnnualReview: null,
  },
  {
    id: 3,
    parentId: 2,
    name: "North",
    orgType: "area",
    lastAnnualReview: null,
  },
  {
    id: 4,
    parentId: 3,
    name: "Lake",
    orgType: "region",
    lastAnnualReview: "2026-12-15",
  },
  {
    id: 5,
    parentId: 2,
    name: "Park",
    orgType: "region",
    lastAnnualReview: null,
  },
  {
    id: 6,
    parentId: 1,
    name: "South",
    orgType: "area",
    lastAnnualReview: null,
  },
  {
    id: 7,
    parentId: 6,
    name: "Gate",
    orgType: "region",
    lastAnnualReview: "2026-12-14",
  },
  {
    id: 8,
    parentId: 2,
    name: "Empty",
    orgType: "area",
    lastAnnualReview: null,
  },
];
it("counts regions once, even when they skip the selected level", () => {
  const result = compareOrgs(orgs, 2, "area", "2026-12-15");
  expect(result).toMatchObject({
    total: 2,
    qualifying: 1,
    skipped: { total: 1, qualifying: 0 },
    rows: [
      { name: "North", parent: "West", total: 1, qualifying: 1 },
      { name: "Empty", total: 0, qualifying: 0 },
    ],
  });
  expect(compareOrgs(orgs, null, "sector", "2026-01-01")).toMatchObject({
    total: 3,
    qualifying: 2,
    skipped: { total: 1, qualifying: 1 },
  });
});

it("uses the AO's own date and real ancestor path", () => {
  const data = [
    ...orgs,
    {
      id: 9,
      parentId: 4,
      name: "Track",
      orgType: "ao" as const,
      lastAnnualReview: "2026-12-14",
    },
  ];
  expect(compareOrgs(data, 4, "ao", "2026-12-15")).toMatchObject({
    total: 1,
    qualifying: 0,
    rows: [{ name: "Track", total: 1, qualifying: 0, parent: "Lake" }],
    breadcrumbs: [{ id: 2 }, { id: 3 }, { id: 4 }],
  });
  expect(compareOrgs(data, 9, "ao", "2026-01-01").qualifying).toBe(1);
  expect(() => compareOrgs(data.slice(1), 4, "region", "2026-01-01")).toThrow(
    "Incomplete organization hierarchy: org 2, missing parent 1",
  );
});

it("rejects duplicate orgs across separate parent batches and cyclic paths", () => {
  expect(() =>
    compareOrgs([...orgs, ...orgs], null, "sector", "2026-01-01"),
  ).toThrow("Incomplete");
  expect(() =>
    compareOrgs(
      [
        {
          id: 1,
          parentId: 1,
          name: "Loop",
          orgType: "sector",
          lastAnnualReview: null,
        },
      ],
      null,
      "area",
      "2026-01-01",
    ),
  ).toThrow("Incomplete");
});
