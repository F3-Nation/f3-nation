import { render, renderHook } from "@testing-library/react";
import { flexRender, useTable } from "@tanstack/react-table";
import type { ColumnDef } from "@tanstack/react-table";
import { describe, expect, it, vi } from "vitest";

import type * as MDTableModule from "@acme/ui/md-table";
import type { MdTableFeatures } from "@acme/ui/table-features";
import { mdTableFeatures } from "@acme/ui/table-features";

import { WorkoutsTable } from "./workouts-table";

const mocks = vi.hoisted((): { props: Record<string, unknown> } => ({
  props: {},
}));
vi.mock("~/orpc/react", () => ({
  orpc: {
    map: { event: { all: { queryOptions: (options: unknown) => options } } },
  },
  useQuery: () => ({ data: undefined }),
}));
vi.mock("@acme/ui/md-table", async (importOriginal) => ({
  ...(await importOriginal<typeof MDTableModule>()),
  MDTable: (props: Record<string, unknown>) => {
    mocks.props = props;
    return null;
  },
}));

type Row = Record<string, unknown>;

function reviewCell(review: { lastAnnualReview: string | null }) {
  render(<WorkoutsTable />);
  const table = renderHook(() =>
    useTable({
      features: mdTableFeatures,
      data: [
        {
          id: 1,
          name: "The Grind",
          created: "2024-01-01T00:00:00Z",
          regions: [],
          eventTypes: [],
          ...review,
        },
      ] as Row[],
      columns: mocks.props.columns as ColumnDef<MdTableFeatures, Row>[],
      state: { sorting: [] },
      renderFallbackValue: null,
    }),
  ).result.current;
  const cell = table
    .getRowModel()
    .rows[0]!.getAllCells()
    .find((item) => item.column.id === "lastAnnualReview");
  if (!cell) throw new Error("no Last Annual Review column");
  return {
    text: render(flexRender(cell.column.columnDef.cell, cell.getContext()))
      .container.textContent,
    column: cell.column,
  };
}

describe("WorkoutsTable Last Annual Review column", () => {
  it("shows a workout's review date as a local date", () => {
    const { text, column } = reviewCell({ lastAnnualReview: "2025-03-05" });

    expect(text).toBe(new Date(2025, 2, 5).toLocaleDateString());
    expect(column.columnDef.meta).toMatchObject({
      name: "Last Annual Review",
    });
    expect(column.getCanSort()).toBe(true);
  });

  it("is blank for a workout never reviewed", () => {
    expect(reviewCell({ lastAnnualReview: null }).text).toBe("");
  });
});
