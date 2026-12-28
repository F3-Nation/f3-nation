import { cn } from "@acme/ui";

import type { ScheduleDay } from "~/utils/ao-schedule-summary";
import { STRIP_DAYS } from "~/utils/ao-schedule-summary";
import { statusLabel } from "~/utils/event-status-map";
import { getStatusSolidBg } from "~/utils/map-status-colors";

/**
 * S M T W T F S with the meeting days filled in F3 red. A day with an upcoming
 * change takes its status color instead, and a dot marks a day that meets at
 * a time other than the row's.
 */
export const DayStrip = ({
  days,
  className,
}: {
  days: ScheduleDay[];
  className?: string;
}) => {
  const short = (d: ScheduleDay) =>
    STRIP_DAYS.find((s) => s.day === d.day)?.short ?? d.day;
  const meetingDays = days.filter((d) => d.meets).map(short);
  // The colors and dots, spelled out for screen readers.
  const label = [
    meetingDays.length ? `Meets ${meetingDays.join(", ")}` : "No weekly days",
    ...days.flatMap((d) =>
      d.status
        ? [`${short(d)}: ${statusLabel(d.status, d.cadence).toLowerCase()}`]
        : [],
    ),
    ...days.flatMap((d) => (d.differs ? [`${short(d)} at another time`] : [])),
  ].join(". ");
  return (
    <div
      className={cn("flex flex-row items-center gap-[3px]", className)}
      role="img"
      aria-label={label}
    >
      {days.map((d) => (
        <span
          key={d.day}
          data-day={d.day}
          data-meets={d.meets}
          data-status={d.status ?? undefined}
          className={cn(
            "relative flex size-4 items-center justify-center rounded-[2px] text-[9px] leading-none font-bold",
            d.status
              ? [getStatusSolidBg(d.status), "text-white"]
              : d.meets
                ? "bg-primary text-primary-foreground"
                : "bg-muted text-muted-foreground",
            { "line-through": d.status === "closed" },
          )}
        >
          {d.letter}
          {d.differs ? (
            <span
              data-testid="day-differs"
              className="absolute -top-[3px] -right-[3px] size-[6px] rounded-full bg-white ring-1 ring-primary"
            />
          ) : null}
        </span>
      ))}
    </div>
  );
};
