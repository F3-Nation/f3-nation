"use client";

import type { ReactNode } from "react";

import { Button } from "@acme/ui/button";
import { Spinner } from "@acme/ui/spinner";

export const PAGE_SIZE = 20;

export const DateTime = ({ value }: { value: string }) => (
  <time dateTime={value}>
    {new Date(value).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    })}
  </time>
);

interface AdminAction {
  by: string | null;
  reason: string;
  at: string;
}

/** Who did something, when and why. */
export const ActionNote = ({
  what,
  action,
}: {
  what: string;
  action: AdminAction;
}) => (
  <p className="text-sm break-words text-muted-foreground">
    {what} by {action.by ?? "a deleted user"}, <DateTime value={action.at} />:{" "}
    {action.reason}
  </p>
);

/** Loading, failure, empty and paging states that both lists share. */
export const ListShell = ({
  query,
  empty,
  page,
  onPage,
  children,
}: {
  query: {
    data?: { totalCount: number };
    isError: boolean;
    refetch: () => unknown;
  };
  empty: string;
  page: number;
  onPage: (page: number) => void;
  children: ReactNode;
}) => {
  if (query.isError)
    return (
      <div role="alert" className="flex flex-col items-start gap-2 text-sm">
        <p>This list couldn&apos;t be loaded.</p>
        <Button variant="outline" onClick={() => void query.refetch()}>
          Try again
        </Button>
      </div>
    );
  if (!query.data) return <Spinner text="Loading" />;

  const { totalCount } = query.data;
  const pages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  return (
    <div className="flex flex-col gap-4">
      {totalCount === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        children
      )}
      {(pages > 1 || page > 0) && (
        <div className="flex items-center gap-3 text-sm">
          <Button
            variant="outline"
            disabled={page === 0}
            onClick={() => onPage(page - 1)}
          >
            Previous
          </Button>
          <span>
            Page {page + 1} of {pages}
          </span>
          <Button
            variant="outline"
            disabled={page + 1 >= pages}
            onClick={() => onPage(page + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </div>
  );
};
