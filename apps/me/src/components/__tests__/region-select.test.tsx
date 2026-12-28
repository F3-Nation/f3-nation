import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { RegionSelect } from "../region-select";

afterEach(cleanup);

it.each([
  { isActive: true, label: "Unavailable" },
  { isActive: false, label: "Inactive" },
])("marks a saved ineligible region as $label", async ({ isActive, label }) => {
  const user = userEvent.setup();
  render(
    <RegionSelect
      regions={[
        { id: 1, name: "North", isActive, isHomeRegionEligible: false },
        { id: 3, name: "Hidden", isActive: true, isHomeRegionEligible: false },
        { id: 2, name: "South", isActive: true, isHomeRegionEligible: true },
      ]}
      value={1}
      onChange={vi.fn()}
    />,
  );
  await user.click(screen.getByRole("button", { name: "North" }));
  expect(screen.getByText(label).closest("button")).toBeEnabled();
  expect(screen.getByText(label).closest("button")).toHaveClass(
    "font-medium",
    "opacity-50",
  );
  expect(screen.queryByText("Hidden")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "South" })).toBeEnabled();
});
