"use client";

import { TriangleAlert } from "lucide-react";

import { cn } from "@acme/ui";

import { useUpcomingInstances } from "~/utils/hooks/use-upcoming-instances";

// A failed feed can hide entire dated workouts as well as changes to weekly ones.
export const ScheduleChangesNotice = ({
  className,
}: {
  className?: string;
}) => {
  const { isUnavailable } = useUpcomingInstances();

  if (!isUnavailable) return null;

  return (
    <div
      role="status"
      className={cn(
        "z-10 m-2 flex w-max max-w-[calc(100vw-1rem)] items-center gap-1.5 rounded-md border border-border bg-background/90 p-1 px-2 text-xs text-foreground shadow-xs",
        className,
      )}
    >
      <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
      <span>Some workouts and schedule changes may be missing</span>
    </div>
  );
};
