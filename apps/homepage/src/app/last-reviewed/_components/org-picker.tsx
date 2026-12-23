"use client";

import { useEffect, useId, useRef, useState } from "react";

import { captureException } from "@acme/observability/browser";

import type { OrgOption } from "../_lib/types";
import { searchOrgs } from "../_lib/api";
import { orgOptionLabel } from "../_lib/display";

const DEBOUNCE_MS = 300;
const MIN_SEARCH_LENGTH = 2;

/** A finished search, tagged with the text it was for. */
type SearchResult =
  | { term: string; status: "ok"; orgs: OrgOption[]; total: number }
  // `attempt`: the Retry count the failed search ran under.
  | { term: string; status: "error"; attempt: number };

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
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [result, setResult] = useState<SearchResult | null>(null);
  // Bumped by Retry, so an unchanged term can be searched again.
  const [attempt, setAttempt] = useState(0);
  // The highlighted option, and the term it belongs to: a new term starts with
  // nothing highlighted.
  const [active, setActive] = useState({ term: "", index: -1 });
  // Escape hides the results for the term it was pressed on.
  const [dismissedTerm, setDismissedTerm] = useState<string | null>(null);
  const term = text.trim();
  const searching = term.length >= MIN_SEARCH_LENGTH;

  useEffect(() => {
    if (!searching) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      // An aborted search is out of date; its answer must not replace a newer one.
      searchOrgs(term, controller.signal).then(
        ({ orgs, total }) => {
          if (!controller.signal.aborted)
            setResult({ term, status: "ok", orgs, total });
        },
        (err: unknown) => {
          if (controller.signal.aborted) return;
          captureException(err);
          setResult({ term, status: "error", attempt });
        },
      );
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [term, searching, attempt]);

  // Only the latest text's results show; an earlier search's never do.
  const current = searching && result?.term === term ? result : null;
  const open = current != null && dismissedTerm !== term;
  const options = open && current.status === "ok" ? current.orgs : [];
  const activeIndex =
    active.term === term && active.index < options.length ? active.index : -1;

  function pick(org: OrgOption) {
    setText("");
    setActive({ term: "", index: -1 });
    onPick(org);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape") {
      setDismissedTerm(term);
      return;
    }
    if (options.length === 0) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      const next = (activeIndex + step + options.length) % options.length;
      const index = activeIndex === -1 && step < 0 ? options.length - 1 : next;
      setActive({ term, index });
      // Focus stays in the input, so the browser won't scroll the list for us.
      document
        .getElementById(optionId(index))
        ?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      const org = options[activeIndex];
      if (org) {
        e.preventDefault();
        pick(org);
      }
    }
  }

  const optionId = (index: number) => `${listId}-${index}`;

  return (
    <div className="relative w-full max-w-full space-y-1 text-sm wrap-anywhere sm:w-72">
      <label htmlFor={inputId} className="sr-only">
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
        ref={inputRef}
        id={inputId}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={options.length > 0}
        aria-controls={listId}
        aria-activedescendant={
          activeIndex >= 0 ? optionId(activeIndex) : undefined
        }
        autoComplete="off"
        value={text}
        placeholder="Search orgs by name…"
        className="w-full rounded-lg border bg-white px-3 py-2.5"
        onChange={(e) => {
          setText(e.target.value);
          setDismissedTerm(null);
          // A highlight belongs to the results it was made on.
          setActive({ term: "", index: -1 });
        }}
        onKeyDown={onKeyDown}
      />
      {open && (
        <div className="absolute z-10 mt-1 w-full rounded-md border bg-background shadow-sm">
          {current.status === "error" ? (
            <p className="flex items-center justify-between px-3 py-2 text-destructive">
              Search failed.
              {current.attempt === attempt ? (
                <button
                  type="button"
                  className="underline"
                  onClick={() => {
                    setAttempt((n) => n + 1);
                    // The button goes away while the retry runs.
                    inputRef.current?.focus();
                  }}
                >
                  Retry
                </button>
              ) : (
                <span className="text-muted-foreground">Searching…</span>
              )}
            </p>
          ) : current.orgs.length === 0 ? (
            <p className="px-3 py-2 text-muted-foreground">
              No active org matches.
            </p>
          ) : (
            <>
              <ul
                id={listId}
                role="listbox"
                aria-label="Matching orgs"
                className="max-h-72 overflow-y-auto"
              >
                {current.orgs.map((org, index) => (
                  // Keyboard users pick through the input (arrow keys + Enter),
                  // the standard combobox pattern, so options aren't focusable.
                  // eslint-disable-next-line jsx-a11y/click-events-have-key-events
                  <li
                    key={org.id}
                    id={optionId(index)}
                    role="option"
                    aria-selected={index === activeIndex}
                    className={`cursor-pointer px-3 py-2 hover:bg-muted ${index === activeIndex ? "bg-muted" : ""}`}
                    // Keeps focus in the input; the pick happens on click.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick(org)}
                  >
                    {orgOptionLabel(org)}
                  </li>
                ))}
              </ul>
              {current.total > current.orgs.length && (
                <p className="border-t px-3 py-2 text-muted-foreground">
                  First {current.orgs.length} of {current.total} matches. Type
                  more to narrow them.
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
