"use client";

import { Checkbox } from "@acme/ui/checkbox";

import { formatDateOrEmpty } from "~/utils/event-dates";

/**
 * The annual-review confirmation in an org, location or workout edit window.
 * The window owns `checked` and starts it unchecked for each record it shows; saving
 * with it checked records today as the last annual review, and saving with it
 * unchecked leaves the stored date alone.
 */
export function AnnualReviewField({
  checked,
  onCheckedChange,
  lastAnnualReview,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** The stored review date (YYYY-MM-DD), or null if never reviewed. */
  lastAnnualReview: string | null | undefined;
}) {
  return (
    <div className="flex items-start gap-2">
      <Checkbox
        id="annual-review-confirmed"
        checked={checked}
        onCheckedChange={(state) => onCheckedChange(state === true)}
      />
      <div className="grid gap-1">
        <label
          htmlFor="annual-review-confirmed"
          className="text-sm leading-none font-medium"
        >
          <mark className="rounded-sm bg-yellow-200 px-1 text-foreground dark:bg-yellow-700">
            Is everything accurate?
          </mark>
        </label>
        <p className="text-xs text-muted-foreground">
          If you&apos;ve reviewed every field in this window and confirm
          it&apos;s accurate, check this box. This counts toward this
          year&apos;s audit.
        </p>
        <p className="text-xs text-muted-foreground">
          {lastAnnualReview
            ? `Last reviewed: ${formatDateOrEmpty(lastAnnualReview)}`
            : "Never reviewed"}
        </p>
      </div>
    </div>
  );
}
