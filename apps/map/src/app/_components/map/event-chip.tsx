// Must disable these since we can't use a button in a button
/* eslint-disable jsx-a11y/no-static-element-interactions */
/* eslint-disable jsx-a11y/click-events-have-key-events */

"use client";

import { useCallback } from "react";

import { Ban } from "lucide-react";

import type { DayOfWeek } from "@acme/shared/app/enums";
import { cn } from "@acme/ui";

import type { MapStatus } from "~/utils/types";
import { getWhenFromWorkout } from "~/utils/date";
import { getSelectedChipBg } from "~/utils/map-status-colors";
import { setView } from "~/utils/set-view";
import { setSelectedItem } from "~/utils/store/selected-item";
import BootSvgComponent from "../SVGs/boot-camp";
import RuckSvgComponent from "../SVGs/ruck";
import RunSvgComponent from "../SVGs/run";

export const EventChip = (props: {
  variant?: "interactive" | "non-interactive";
  size?: "small" | "medium" | "large";
  selected?: boolean;
  mapStatus?: MapStatus;
  onClick?: (e?: React.MouseEvent<HTMLButtonElement>) => void;
  event: {
    name?: string;
    datedLabel?: string | null;
    dayOfWeek: DayOfWeek | null;
    startTime: string | null;
    endTime?: string | null;
    id: number;
    locationId?: number | null;
    eventTypes: { id: number; name: string }[];
  };
  location: {
    id: number | null;
    lat: number | null;
    lon: number | null;
  };
  hideName?: boolean;
}) => {
  const {
    event,
    location,
    size = "medium",
    selected,
    variant = "interactive",
  } = props;

  const iconSize = size === "small" ? 16 : size === "medium" ? 16 : 24;

  const isInteractive = variant === "interactive";

  const name =
    event.name && !props.hideName ? (
      <>
        <b>{event.name}</b> -
      </>
    ) : null;

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (props.onClick) {
        props.onClick();
      } else {
        setSelectedItem({
          locationId: event.locationId,
          eventId: event.id,
          showPanel: true,
        });
        if (location.lat !== null && location.lon !== null) {
          setView({ lat: location.lat, lng: location.lon });
        }
      }
      e.stopPropagation();
    },
    [event.id, event.locationId, location.lat, location.lon, props],
  );

  const handleHover = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      setSelectedItem({
        locationId: event.locationId,
        eventId: event.id,
        showPanel: false,
      });
      e.stopPropagation();
    },
    [event.id, event.locationId],
  );

  const when = getWhenFromWorkout({
    dayOfWeek: event.datedLabel ? null : event.dayOfWeek,
    startTime: event.startTime,
    endTime: event.endTime,
    condensed: true,
  });

  return (
    <div
      key={event.id}
      className={cn(
        "flex flex-row items-center",
        "rounded-sm",
        "text-xs text-white",
        "px-2 shadow-sm",
        "cursor-pointer",
        { "pointer-events-none bg-muted": !isInteractive },
        isInteractive && !selected && "bg-muted",
        isInteractive && selected && getSelectedChipBg(props.mapStatus ?? null),
        { "gap-1 py-[1px]": size === "small" },
        { "gap-1 py-[2px]": size === "medium" },
        { "gap-2 py-[3px]": size === "large" },
      )}
      onMouseEnter={handleHover}
      onClick={handleClick}
    >
      <div
        className={cn("flex flex-1 gap-2 text-foreground", {
          "text-base": size === "large",
          "text-background": selected && isInteractive,
          "justify-start": size === "small",
          "justify-center": size !== "small",
        })}
      >
        {name ? (
          <div className="line-clamp-1 text-left whitespace-break-spaces">
            {name}
          </div>
        ) : null}
        <div className="line-clamp-1 shrink-0 text-left">
          {event.datedLabel
            ? [event.datedLabel, event.startTime ? when : null]
                .filter(Boolean)
                .join(" · ")
            : when || "No time"}
        </div>
      </div>
      {props.mapStatus === "closed" && (
        <Ban
          className={cn("shrink-0 text-foreground", {
            "text-background": selected && isInteractive,
            "h-3 w-3": size === "small",
            "h-4 w-4": size === "medium",
            "h-5 w-5": size === "large",
          })}
        />
      )}
      <div>
        {event.eventTypes.some((et) => et.name === "Bootcamp") ? (
          <BootSvgComponent
            height={iconSize}
            width={iconSize}
            fill={selected && isInteractive ? "background" : undefined}
          />
        ) : event.eventTypes.some((et) => et.name === "Ruck") ? (
          <RuckSvgComponent
            height={iconSize}
            width={iconSize}
            fill={selected && isInteractive ? "background" : undefined}
          />
        ) : event.eventTypes.some((et) => et.name === "Run") ? (
          <RunSvgComponent
            height={iconSize}
            width={iconSize}
            fill={selected && isInteractive ? "background" : undefined}
          />
        ) : null}
      </div>
      {/* Show a +badge if there are more than 1 event type */}
      {event.eventTypes.length > 1 ? (
        <div
          className={cn(
            "flex size-3 items-center justify-center rounded-full bg-background text-foreground",
            { "-mt-3 -ml-4 size-4 text-sm": size === "large" },
            { "-mt-[6px] -ml-[10px] size-3 text-xs": size === "medium" },
            { "-mt-[6px] -ml-[8px] size-[10px] text-xs": size === "small" },
          )}
        >
          +
        </div>
      ) : null}
    </div>
  );
};
