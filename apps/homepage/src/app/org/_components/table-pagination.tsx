"use client";

/** Rows per page the Table offers, and its default (F3 Apps style pagination). */
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;
export const DEFAULT_PAGE_SIZE = 20;

/** The number of pages `total` rows fill (at least one). */
const pageCountOf = (total: number, pageSize: number) =>
  Math.max(1, Math.ceil(total / pageSize));

interface TablePaginationProps {
  /** Zero-based. */
  pageIndex: number;
  pageSize: number;
  /** Rows across every page; at least one. */
  total: number;
  onPageChange: (pageIndex: number) => void;
  onPageSizeChange: (pageSize: number) => void;
}

const navButton =
  "h-8 w-8 rounded-sm border border-border text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50";

/**
 * The footer under the Table: first, previous, "Page n of m", next and last,
 * how many rows are shown, and the page size: F3 Apps style pagination.
 */
export function TablePagination({
  pageIndex,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
}: TablePaginationProps) {
  const pageCount = pageCountOf(total, pageSize);
  const first = pageIndex === 0;
  const last = pageIndex >= pageCount - 1;
  const from = pageIndex * pageSize + 1;
  const to = Math.min((pageIndex + 1) * pageSize, total);

  return (
    <nav
      aria-label="Pages"
      className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3"
    >
      <div className="flex items-center gap-1 sm:gap-2">
        <button
          type="button"
          aria-label="First page"
          className={navButton}
          disabled={first}
          onClick={() => onPageChange(0)}
        >
          {"<<"}
        </button>
        <button
          type="button"
          aria-label="Previous page"
          className={navButton}
          disabled={first}
          onClick={() => onPageChange(pageIndex - 1)}
        >
          {"<"}
        </button>
        <span className="px-1 text-sm sm:px-2">
          <span className="hidden sm:inline">Page </span>
          <strong>
            {pageIndex + 1} of {pageCount}
          </strong>
        </span>
        <button
          type="button"
          aria-label="Next page"
          className={navButton}
          disabled={last}
          onClick={() => onPageChange(pageIndex + 1)}
        >
          {">"}
        </button>
        <button
          type="button"
          aria-label="Last page"
          className={navButton}
          disabled={last}
          onClick={() => onPageChange(pageCount - 1)}
        >
          {">>"}
        </button>
      </div>
      <p className="text-sm text-muted-foreground">
        Showing {from.toLocaleString()}–{to.toLocaleString()} of{" "}
        {total.toLocaleString()} rows
      </p>
      <label className="flex items-center gap-2 text-sm">
        Page size
        <select
          value={pageSize}
          onChange={(e) => onPageSizeChange(Number(e.target.value))}
          className="rounded-md border border-border bg-transparent px-1 py-1 font-semibold"
        >
          {PAGE_SIZE_OPTIONS.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </select>
      </label>
    </nav>
  );
}
