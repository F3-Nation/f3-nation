// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LeaderRow } from "../_lib/leadership-table";
import type { Org } from "../_lib/types";
import { OrgAccordion } from "./org-accordion";

afterEach(cleanup);

const nation: Org = {
  id: 1,
  name: "F3 Nation",
  orgType: "nation",
  parentId: null,
};
const ao: Org = { id: 9, name: "Antarctica", orgType: "ao", parentId: 1 };

const person = (key: string, title: string, f3Name: string): LeaderRow => ({
  key,
  org: ao,
  orgId: ao.id,
  kind: "role",
  id: 1,
  title,
  userId: 1,
  f3Name,
  avatarUrl: null,
  homeRegionName: null,
});

describe("OrgAccordion", () => {
  it("marks a nearest admin apart from the org's own people", () => {
    render(
      <OrgAccordion
        rows={[
          { ...person("via", "admin", "Mainframe"), via: nation },
          person("own", "editor", "Patch"),
        ]}
      />,
    );
    const line = (name: string) => screen.getByText(name).closest("li")!;
    expect(line("Mainframe").hasAttribute("data-nearest-role")).toBe(true);
    expect(line("Mainframe").textContent).toContain("via F3 Nation (Nation)");
    expect(line("Patch").hasAttribute("data-nearest-role")).toBe(false);
  });
});
