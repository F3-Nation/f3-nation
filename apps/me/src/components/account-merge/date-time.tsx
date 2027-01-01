"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => undefined;

/**
 * A moment in the reader's own time zone. The server doesn't know it, so it
 * sends the time in UTC and the browser replaces that once the page is live.
 */
export function DateTime({
  value,
  timeOnly = false,
}: {
  value: string;
  timeOnly?: boolean;
}) {
  const inBrowser = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  const text = new Date(value).toLocaleString(inBrowser ? undefined : "en-US", {
    ...(timeOnly ? {} : { dateStyle: "medium" }),
    timeStyle: "short",
    ...(inBrowser ? {} : { timeZone: "UTC" }),
  });
  return <time dateTime={value}>{inBrowser ? text : `${text} UTC`}</time>;
}
