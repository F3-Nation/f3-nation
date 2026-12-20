import { afterEach, describe, expect, it, vi } from "vitest";

import type { DueRow } from "./types";
import {
  adminBaseUrl,
  adminHref,
  formatReviewDate,
  headingText,
  localDateString,
  orgOptionLabel,
  typeLabel,
} from "./display";

afterEach(() => {
  vi.unstubAllEnvs();
});

function row(overrides: Partial<DueRow>): DueRow {
  return {
    entityType: "org",
    id: 1,
    name: "Row",
    orgType: "region",
    ownerOrgId: null,
    ownerOrgName: null,
    lastAnnualReview: null,
    isPrivate: false,
    ...overrides,
  };
}

describe("formatReviewDate", () => {
  it("writes a calendar date in full, without shifting it by time zone", () => {
    expect(formatReviewDate("2026-01-01")).toBe("January 1, 2026");
    expect(formatReviewDate("2027-03-01")).toBe("March 1, 2027");
  });

  it("shows Never for a row with no review date", () => {
    expect(formatReviewDate(null)).toBe("Never");
  });
});

describe("headingText", () => {
  it("reads in the future tense up to and on the deactivation date", () => {
    const text =
      "Not reviewed since January 1, 2026: due for deactivation on March 1, 2027";
    expect(headingText("2026-01-01", "2027-03-01", "2026-12-09")).toBe(text);
    expect(headingText("2026-01-01", "2027-03-01", "2027-03-01")).toBe(text);
  });

  it("reads in the past tense once the deactivation date has passed", () => {
    expect(headingText("2026-01-01", "2027-03-01", "2027-03-02")).toBe(
      "Not reviewed since January 1, 2026: were due for deactivation on March 1, 2027",
    );
  });
});

describe("localDateString", () => {
  it("uses the local date where it differs from the UTC date", () => {
    vi.stubEnv("TZ", "America/Los_Angeles");
    expect(localDateString(new Date("2027-03-02T05:30:00Z"))).toBe(
      "2027-03-01",
    );
  });

  it("uses the viewer's local calendar date", () => {
    expect(localDateString(new Date(2027, 2, 2, 0, 30))).toBe("2027-03-02");
    expect(localDateString(new Date(2026, 11, 31, 23, 59))).toBe("2026-12-31");
  });
});

describe("typeLabel", () => {
  it("names an org's type, or Location or Event", () => {
    expect(typeLabel(row({ orgType: "ao" }))).toBe("AO");
    expect(typeLabel(row({ orgType: "nation" }))).toBe("Nation");
    expect(typeLabel(row({ entityType: "location", orgType: null }))).toBe(
      "Location",
    );
    expect(typeLabel(row({ entityType: "event", orgType: null }))).toBe(
      "Event",
    );
  });

  it("falls back to the raw type for an org type this page doesn't know", () => {
    expect(typeLabel(row({ orgType: "galaxy" as never }))).toBe("galaxy");
  });
});

describe("adminBaseUrl", () => {
  it("points at production admin by default", () => {
    vi.stubEnv("NEXT_PUBLIC_LOCAL_DEV", "");
    expect(adminBaseUrl()).toBe("https://admin.f3nation.com");
  });

  it("points at local admin in local dev", () => {
    vi.stubEnv("NEXT_PUBLIC_LOCAL_DEV", "true");
    expect(adminBaseUrl()).toBe("http://localhost:3002");
  });
});

describe("adminHref", () => {
  const base = "https://admin.f3nation.com";

  it("opens each org on its org type's admin list page", () => {
    const open = (orgType: DueRow["orgType"]) =>
      adminHref(row({ id: 7, name: "Boone", orgType }), base);
    expect(open("ao")).toBe(`${base}/aos?id=7&search=Boone`);
    expect(open("region")).toBe(`${base}/regions?id=7&search=Boone`);
    expect(open("area")).toBe(`${base}/areas?id=7&search=Boone`);
    expect(open("sector")).toBe(`${base}/sectors?id=7&search=Boone`);
    expect(open("nation")).toBe(`${base}/the-nation?id=7&search=Boone`);
  });

  it("opens a location on the locations list and an event on the workouts list", () => {
    expect(
      adminHref(
        row({
          entityType: "location",
          id: 49303,
          name: "Legends parking lot",
          orgType: null,
        }),
        base,
      ),
    ).toBe(`${base}/locations?id=49303&search=Legends+parking+lot`);
    expect(
      adminHref(
        row({
          entityType: "event",
          id: 33049,
          name: "Homestead",
          orgType: null,
        }),
        base,
      ),
    ).toBe(`${base}/workouts?id=33049&search=Homestead`);
  });

  it("keeps an AO and an event of the same name on their own pages", () => {
    const ao = adminHref(
      row({ id: 1, name: "Homestead", orgType: "ao" }),
      base,
    );
    const event = adminHref(
      row({ entityType: "event", id: 2, name: "Homestead", orgType: null }),
      base,
    );
    expect(new URL(ao).pathname).toBe("/aos");
    expect(new URL(event).pathname).toBe("/workouts");
  });

  it("encodes a name so it reads back unchanged", () => {
    const name = "Bee's Nest & Hive #2 / 100%";
    const href = adminHref(
      row({ entityType: "event", id: 5, name, orgType: null }),
      base,
    );
    const params = new URL(href).searchParams;
    expect(params.get("search")).toBe(name);
    expect(params.get("id")).toBe("5");
  });

  it("links a row with a blank name by id alone", () => {
    expect(
      adminHref(
        row({ entityType: "location", id: 52584, name: " ", orgType: null }),
        base,
      ),
    ).toBe(`${base}/locations?id=52584`);
  });

  it("sends an org with no type to the admin home page", () => {
    expect(adminHref(row({ entityType: "org", orgType: null }), base)).toBe(
      `${base}/`,
    );
  });

  it("sends an org of an unknown type to the admin home page", () => {
    expect(adminHref(row({ orgType: "galaxy" as never }), base)).toBe(
      `${base}/`,
    );
  });
});

describe("orgOptionLabel", () => {
  it("names an org with its type", () => {
    expect(orgOptionLabel({ id: 1, name: "Boone", orgType: "region" })).toBe(
      "Boone (Region)",
    );
  });

  it("falls back to the raw type for an org type this page doesn't know", () => {
    expect(
      orgOptionLabel({ id: 1, name: "Andromeda", orgType: "galaxy" as never }),
    ).toBe("Andromeda (galaxy)");
  });
});
