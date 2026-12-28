import {
  START_END_TIME_DB_FORMAT,
  START_END_TIME_DISPLAY_FORMAT,
} from "~/map-constants";
import { CalendarClock } from "lucide-react";

import type { SeriesException } from "@acme/shared/app/enums";
import { cn } from "@acme/ui";

import { dayjs } from "~/utils/frontendDayjs";
import { instanceMapStatus, statusLabel } from "~/utils/event-status-map";
import { getStatusSolidBg } from "~/utils/map-status-colors";
import { calloutNote } from "~/utils/instance-notes";
import textLink from "~/utils/text-link";

/** The instance fields a row reads. */
export interface UpdateInstance {
  id: number;
  seriesId: number | null;
  cadence?: string | null;
  movedTo?: string | null;
  startDate: string;
  startTime: string | null;
  endTime?: string | null;
  seriesException: SeriesException | null;
  /** Null unless someone wrote this date its own description. */
  description: string | null;
}

function formatUpdateRow(instance: UpdateInstance) {
  const date = dayjs(instance.startDate).format("M/D");
  // A closure has no meaningful time — the row still carries whatever the
  // instance stored, and printing it would read as "come at 6:15" for a workout
  // that is not happening.
  const time =
    instance.seriesException !== "closed" && instance.startTime
      ? dayjs(instance.startTime, START_END_TIME_DB_FORMAT).format(
          START_END_TIME_DISPLAY_FORMAT,
        )
      : null;
  // The workout name is deliberately absent: every row carries the same one, and
  // it is already the modal's title a line above.
  if (!time) return date;
  const end =
    instance.seriesException === "different-time" && instance.endTime
      ? dayjs(instance.endTime, START_END_TIME_DB_FORMAT).format(
          START_END_TIME_DISPLAY_FORMAT,
        )
      : null;
  return `${date} at ${time}${end ? "–" + end : ""}`;
}

/**
 * The upcoming exceptions for the selected workout, as a callout rather than a
 * data section — this is an interruption to the schedule shown below it, not
 * another field describing the schedule.
 *
 * The card itself is deliberately neutral. Tinting it to one of the changes
 * would make the whole block read as that status, when the list can hold
 * several; the per-row swatches carry the status color, matching the pins.
 *
 * `instances` must be sorted soonest-first.
 */
export function UpdatesCallout({
  instances,
}: {
  instances: readonly UpdateInstance[];
}) {
  if (instances.length === 0) return null;

  const heading =
    instances.length === 1
      ? "1 upcoming change"
      : `${instances.length} upcoming changes`;

  return (
    <div
      role="alert"
      className="mt-2 rounded-lg border border-muted bg-muted/30 p-3 text-foreground"
    >
      <div className="flex items-start gap-3">
        <CalendarClock className="mt-0.5 size-4 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">{heading}</div>
          <div className="mt-2 flex flex-col gap-1">
            {instances.map((instance) => {
              const status = instanceMapStatus(instance.seriesException);
              const note = calloutNote(instance);
              return (
                <div key={instance.id} className="text-sm">
                  <div className="flex items-center gap-2">
                    {/* Decorative: the label beside it names the status. The
                        swatch is the row's tie back to its map pin color. */}
                    <div
                      aria-hidden
                      className={cn(
                        "h-3 w-3 shrink-0 rounded-sm",
                        getStatusSolidBg(status),
                      )}
                    />
                    <span>
                      <span className="font-semibold">
                        {instance.movedTo
                          ? "Moved"
                          : statusLabel(status, instance.cadence)}
                      </span>
                      {" — "}
                      {formatUpdateRow(instance)}
                      {instance.movedTo ? ` · ${instance.movedTo}` : null}
                    </span>
                  </div>
                  {note ? (
                    <div className="ml-5 break-words whitespace-pre-line">
                      {textLink(note)}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
