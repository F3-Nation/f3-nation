"use client";

import Link from "next/link";
import { Maximize2, X } from "lucide-react";

import { getReadableDayOfWeek } from "@acme/shared/app/functions";
import { RERENDER_LOGS } from "@acme/shared/common/constants";
import { TestId } from "@acme/shared/common/enums";
import { cn } from "@acme/ui";

import type { ExceptionNotice as Notice } from "~/utils/event-status-map";
import type { F3Marker } from "~/utils/types";
import {
  clearSelectedItem,
  setSelectedItem,
} from "~/utils/store/selected-item";
import textLink from "~/utils/text-link";
import { isTouchDevice } from "~/utils/touch-device-provider";
import { ImageWithFallback } from "@acme/ui/image-with-fallback";
import { ExceptionNotice } from "../workout/exception-notice";
import { EventChip } from "./event-chip";

export const SelectedItem = (props: {
  device: "mobile" | "desktop";
  selectedLocation: NonNullable<F3Marker["location"]>;
  selectedEvent: NonNullable<F3Marker["location"]>["events"][number];
  additionalWorkouts?: number;
  nextException?: Notice;
  hideCloseButton?: boolean;
}) => {
  RERENDER_LOGS && console.log("SelectedItem rerender");

  const {
    additionalWorkouts = 0,
    device,
    hideCloseButton,
    selectedLocation,
    selectedEvent,
    nextException,
  } = props;

  // TODO: Styles need to be cleaned up a little and I need to come back as a perfectionist to make sure everything looks beautiful

  return (
    <>
      <button
        data-testid={
          device === "mobile"
            ? TestId.SELECTED_ITEM_MOBILE
            : TestId.SELECTED_ITEM_DESKTOP
        }
        className={cn(
          "text-left",
          "pointer-events-auto relative w-full md:w-[380px] lg:w-[450px]",
          "bg-background",
          "overflow-hidden overflow-y-auto rounded-lg p-2 text-sm text-foreground shadow-xl transition-all",
          "dark:border-[1px] dark:border-muted",
        )}
        onMouseEnter={() => {
          setSelectedItem({
            locationId: selectedLocation.id,
            eventId: selectedEvent.id,
            showPanel: false,
          });
        }}
        onMouseLeave={() => {
          if (!isTouchDevice()) {
            // This is caused a bug where clicking on a workout details modal on mobile
            // caused the selected item to be cleared
            clearSelectedItem();
          }
        }}
        onClick={() => {
          // There is a problem here where the selected item is clicked through
          // the search results when they are open. Needed e.stop() somewhere else to resolve
          setSelectedItem({
            locationId: selectedLocation.id,
            eventId: selectedEvent.id,
            showPanel: true,
          });
        }}
      >
        <div className="text-lg font-bold">{selectedEvent.name}</div>
        <div className="mt-2 flex flex-row items-start gap-2">
          <div className="flex shrink-0 flex-col items-center">
            <ImageWithFallback
              src={
                // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
                selectedLocation.parentLogo
                  ? selectedLocation.parentLogo
                  : "/f3_logo.png"
              }
              fallbackSrc="/f3_logo.png"
              loading="lazy"
              width={64}
              height={64}
              alt={selectedLocation.parentLogo ?? "F3 logo"}
              className="rounded-lg bg-black"
            />
          </div>
          {/* Use flex-col to stack items vertically */}
          <div className="flex flex-col overflow-hidden">
            <div className="flex flex-row items-center">
              <div className="mr-8 flex flex-row items-center gap-2">
                <EventChip
                  event={selectedEvent}
                  location={selectedLocation}
                  size="medium"
                  variant="non-interactive"
                  hideName
                />
              </div>
            </div>
            {nextException ? (
              <ExceptionNotice notice={nextException} className="mt-[2px]" />
            ) : null}
            <Link
              href={`https://www.google.com/maps/search/?api=1&query=${selectedLocation.lat},${selectedLocation.lon}`}
              target="_blank"
              className="mt-[2px] line-clamp-1 w-fit text-xs underline"
            >
              {selectedLocation.fullAddress ?? "Directions"}
            </Link>
            <div>
              <span className="font-semibold">Type: </span>
              {selectedEvent.eventTypes.map((type) => type.name).join(", ")}
            </div>
            {selectedEvent.description ? (
              <p className="leading-4">
                <span className="font-semibold">Notes: </span>
                {textLink(selectedEvent.description)}
              </p>
            ) : null}
          </div>
        </div>
        {additionalWorkouts > 0 && selectedEvent.dayOfWeek ? (
          <span className="mt-2 flex items-center gap-2 border-t pt-2 font-semibold">
            <span className="rounded-sm bg-primary px-2 py-0.5 text-primary-foreground">
              +{additionalWorkouts}
            </span>
            <span>
              more {additionalWorkouts === 1 ? "workout" : "workouts"} on{" "}
              {getReadableDayOfWeek(selectedEvent.dayOfWeek)}
            </span>
            <span className="ml-auto text-xs">
              Click to see all <span aria-hidden="true">→</span>
            </span>
          </span>
        ) : null}
        <div className="pointer-events-auto absolute top-3 right-3">
          <Maximize2 className="text-gray-700 transition-all hover:scale-110" />
        </div>
      </button>
      {hideCloseButton ? null : (
        <button
          className="pointer-events-auto absolute top-3 right-3"
          onClick={() =>
            setSelectedItem({
              locationId: null,
              eventId: null,
              showPanel: false,
            })
          }
        >
          <div className="rounded-full border-[1px] border-black">
            <X />
          </div>
        </button>
      )}
    </>
  );
};
