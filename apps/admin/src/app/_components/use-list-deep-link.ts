"use client";

import type { ReadonlyURLSearchParams } from "next/navigation";
import { useEffect, useEffectEvent } from "react";
import { useSearchParams } from "next/navigation";

// These hooks let another app link straight to one row of an admin list
// page: `?search=<name>` seeds the list's search box, and `?id=<id>` opens
// that row's edit modal.

// Null when no App Router is mounted above the table.
function useParams(): ReadonlyURLSearchParams | null {
  return useSearchParams();
}

/** The `search` param, to start the list's search box with. */
export function useLinkedSearch(): string {
  return useParams()?.get("search")?.trim() ?? "";
}

/**
 * Opens the row named by the `id` param once, then drops `id` from the
 * address bar so a reload or the back button doesn't reopen a modal the
 * editor closed. `search` stays, so the filtered list survives a reload.
 *
 * Pass `ready` once the list's first data has arrived. The modal waits for
 * it because an open dialog marks the rest of the page `aria-hidden`, and
 * doing that while other parts of the page are still hydrating makes React
 * report a hydration mismatch.
 */
export function useOpenLinkedRow(
  openRow: (id: number) => void,
  ready: boolean,
): void {
  const idParam = useParams()?.get("id") ?? null;
  const open = useEffectEvent(openRow);

  useEffect(() => {
    if (!ready) return;
    const id = parseRowId(idParam);
    if (id == null) return;
    open(id);
    const url = new URL(window.location.href);
    url.searchParams.delete("id");
    // Null state, as Next documents: Next skips syncing its router for its
    // own state, and the router would then put `id` back on the next
    // `router.refresh()`, such as when the modal saves.
    window.history.replaceState(null, "", url);
  }, [idParam, ready]);
}

/** A positive integer id, or null for anything else. */
export function parseRowId(value: string | null): number | null {
  if (value == null || !/^\d+$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}
