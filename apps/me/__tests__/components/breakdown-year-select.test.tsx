import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { BreakdownYearSelect } from "@/components/breakdown/breakdown-year-select";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
}));

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("BreakdownYearSelect", () => {
  it("offers supported years in descending order", () => {
    render(<BreakdownYearSelect year={2025} currentYear={2026} />);

    const options = screen.getAllByRole("option");

    expect(options.map((option) => option.textContent)).toEqual(
      Array.from({ length: 16 }, (_, index) => String(2026 - index)),
    );
  });

  it("selects the year being viewed", () => {
    render(<BreakdownYearSelect year={2025} currentYear={2026} />);

    expect(screen.getByRole("combobox", { name: "Year" })).toHaveValue("2025");
  });

  it("navigates to the selected year", () => {
    render(<BreakdownYearSelect year={2026} currentYear={2026} />);

    fireEvent.change(screen.getByRole("combobox", { name: "Year" }), {
      target: { value: "2025" },
    });

    expect(push).toHaveBeenCalledWith("/2025");
    expect(push).toHaveBeenCalledTimes(1);
  });

  it("includes new years automatically", () => {
    render(<BreakdownYearSelect year={2027} currentYear={2027} />);

    const options = screen.getAllByRole("option");

    expect(options).toHaveLength(17);
    expect(options[0]?.textContent).toBe("2027");
    expect(options[16]?.textContent).toBe("2011");
  });
});
