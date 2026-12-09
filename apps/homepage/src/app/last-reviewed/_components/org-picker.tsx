"use client";

import { useEffect, useId, useState } from "react";

import type { OrgOption } from "../_lib/types";
import { searchOrgs } from "../_lib/api";
import { orgOptionLabel } from "../_lib/display";

const DEBOUNCE_MS = 300;
const MIN_SEARCH_LENGTH = 2;

/** A finished search, tagged with the text it was for. */
type SearchResult =
  | { term: string; status: "ok"; orgs: OrgOption[] }
  | { term: string; status: "error" };

interface OrgPickerProps {
  /** The picked org's label; null for the whole nation, undefined while it loads. */
  selectedLabel: string | null | undefined;
  /** Called with the chosen org, or null to go back to the whole nation. */
  onPick: (org: OrgOption | null) => void;
}

/**
 * Searches orgs by name or description. The API's signed-out org list holds
 * only active orgs in active branches, so only those can be picked.
 */
export function OrgPicker({ selectedLabel, onPick }: OrgPickerProps) {
  const inputId = useId();
  const [text, setText] = useState("");
  const [result, setResult] = useState<SearchResult | null>(null);
  const term = text.trim();
  const searching = term.length >= MIN_SEARCH_LENGTH;

  useEffect(() => {
    if (!searching) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      // An aborted search is out of date; its answer must not replace a newer one.
      searchOrgs(term, controller.signal).then(
        (orgs) => {
          if (!controller.signal.aborted)
            setResult({ term, status: "ok", orgs });
        },
        () => {
          if (!controller.signal.aborted) setResult({ term, status: "error" });
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [term, searching]);

  // Only the latest text's results show; an earlier search's never do.
  const current = searching && result?.term === term ? result : null;

  function pick(org: OrgOption) {
    setText("");
    onPick(org);
  }

  return (
    <div className="relative w-72 space-y-1 text-sm">
      <label htmlFor={inputId} className="block font-medium">
        Org
      </label>
      <div className="flex items-center gap-2">
        <span>
          {selectedLabel === undefined
            ? "Loading…"
            : (selectedLabel ?? "Whole nation")}
        </span>
        {selectedLabel !== null && (
          <button
            type="button"
            className="text-muted-foreground underline"
            onClick={() => onPick(null)}
          >
            Clear
          </button>
        )}
      </div>
      <input
        id={inputId}
        type="search"
        value={text}
        placeholder="Search orgs by name…"
        className="w-full rounded-md border px-3 py-1.5"
        onChange={(e) => setText(e.target.value)}
      />
      {current && (
        <div className="absolute z-10 mt-1 w-full rounded-md border bg-background shadow-sm">
          {current.status === "error" ? (
            <p className="px-3 py-2 text-destructive">
              Search failed. Try again.
            </p>
          ) : current.orgs.length === 0 ? (
            <p className="px-3 py-2 text-muted-foreground">
              No active org matches.
            </p>
          ) : (
            <ul role="listbox" aria-label="Matching orgs">
              {current.orgs.map((org) => (
                <li
                  key={org.id}
                  role="option"
                  aria-selected={false}
                  tabIndex={0}
                  className="cursor-pointer px-3 py-2 hover:bg-muted"
                  onClick={() => pick(org)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") pick(org);
                  }}
                >
                  {orgOptionLabel(org)}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
