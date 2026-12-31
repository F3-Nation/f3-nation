import type { CaptureResult } from "posthog-js";

// The chain escapes a quote inside a value as \" but leaves other backslashes
// alone, so a value ending in one hides its closing quote. The match then runs
// into the next attribute, which garbles that entry but never leaves any title.
const CHAIN_TITLE = /attr__title="(?:\\"|[^"])*"/g;

/**
 * Removes `title` from the elements PostHog attaches to click events, and
 * returns the same event. A dropdown's `title` repeats its selected names,
 * which can include a street address, and `mask_all_text` leaves attributes
 * alone. Dead clicks ignore autocapture's `element_attribute_ignorelist`, and
 * giving them their own list would turn them on whatever the project's
 * setting, so every event is cleaned here instead.
 */
export function withoutHoverText(
  event: CaptureResult | null,
): CaptureResult | null {
  if (!event) return event;
  const { $elements: elements, $elements_chain: chain } =
    event.properties as Record<string, unknown>;
  if (Array.isArray(elements)) {
    for (const element of elements as Record<string, unknown>[]) {
      delete element.attr__title;
    }
  }
  if (typeof chain === "string") {
    event.properties.$elements_chain = chain.replace(CHAIN_TITLE, "");
  }
  return event;
}
