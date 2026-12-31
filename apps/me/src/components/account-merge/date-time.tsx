/** A moment in the reader's own time zone, which the server doesn't know. */
export function DateTime({
  value,
  timeOnly = false,
}: {
  value: string;
  timeOnly?: boolean;
}) {
  const date = new Date(value);
  return (
    <time dateTime={value} suppressHydrationWarning>
      {timeOnly
        ? date.toLocaleTimeString(undefined, { timeStyle: "short" })
        : date.toLocaleString(undefined, {
            dateStyle: "medium",
            timeStyle: "short",
          })}
    </time>
  );
}
