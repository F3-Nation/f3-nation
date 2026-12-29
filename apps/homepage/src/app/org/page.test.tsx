// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import OrgPage, { metadata } from "./page";

vi.mock("./_components/org-map-loader", () => ({
  OrgMapLoader: () => <div>org map</div>,
}));

it("renders the org map under its own title", () => {
  render(<OrgPage />);
  expect(screen.getByText("org map")).toBeTruthy();
  expect(metadata.title).toBe("F3 Geographic Directory");
});
