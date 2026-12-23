"use client";

import { useEffect, useId, useRef, useState } from "react";

import { fuzzyScore } from "../_lib/geo-utils";

export interface FilterOption<Id extends number | string> {
  id: Id;
  name: string;
}

/** A checkable tier of options, e.g. a level's SLT or its Roles. */
interface FilterOptionTier<Id extends number | string> {
  label: string;
  options: FilterOption<Id>[];
}

/** A heading (e.g. a level) over one or more tiers. */
export interface FilterOptionGroup<Id extends number | string> {
  label: string;
  tiers: FilterOptionTier<Id>[];
}

/** A setting pinned above a filter's options (e.g. "Show Positions"). */
interface PinnedToggle {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}

interface FilterMultiSelectProps<Id extends number | string> {
  label: string;
  /** The options: a flat list, or headings each with checkable tiers. */
  options: FilterOption<Id>[] | FilterOptionGroup<Id>[];
  selectedIds: readonly Id[];
  onToggle: (id: Id) => void;
  /** Check (`checked`) or uncheck every id in a tier at once. */
  onSetMany?: (ids: readonly Id[], checked: boolean) => void;
  onClear: () => void;
  /** Checkboxes pinned at the top of the popup, above the search box. */
  pinned?: readonly PinnedToggle[];
  /** Grey out and disable the search and options (e.g. while hidden). */
  optionsDisabled?: boolean;
  /** Shown on the button in place of the selection summary. */
  summaryOverride?: string;
  /** A note shown by a "*" after the label, on hover or focus. */
  hint?: string;
}

function isGrouped<Id extends number | string>(
  options: FilterOption<Id>[] | FilterOptionGroup<Id>[],
): options is FilterOptionGroup<Id>[] {
  return options.length > 0 && "tiers" in options[0]!;
}

/**
 * A "*" after a filter's label that shows `hint` in a small popup: on mouse
 * hover, on keyboard focus, and on tap (phones can't hover, and iOS doesn't
 * focus a tapped button). Tapping again, tapping elsewhere, Escape, or moving
 * focus away closes it.
 */
function LabelHint({
  id,
  label,
  hint,
}: {
  id: string;
  label: string;
  hint: string;
}) {
  const [open, setOpen] = useState(false);
  // Escape hides a hover-shown note too, until the pointer leaves and returns.
  const [dismissed, setDismissed] = useState(false);
  const [hovered, setHovered] = useState(false);
  const wrapperRef = useRef<HTMLSpanElement>(null);

  // Escape anywhere hides a hover-shown note (focus may be elsewhere).
  useEffect(() => {
    if (!hovered || dismissed) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDismissed(true);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [hovered, dismissed]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!wrapperRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  return (
    <span
      ref={wrapperRef}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => {
        setHovered(false);
        setDismissed(false);
      }}
      className="group relative tracking-normal normal-case"
    >
      <button
        type="button"
        aria-label={`About ${label}`}
        aria-describedby={id}
        aria-expanded={open}
        onClick={() => {
          // Closing it by a tap keeps a hover from showing it straight back.
          setDismissed(open);
          setOpen(!open);
        }}
        onFocus={(e) => {
          // Keyboard focus opens it; a tap's focus is left to the click.
          if (e.currentTarget.matches(":focus-visible")) setOpen(true);
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && open) {
            e.stopPropagation();
            setOpen(false);
            setDismissed(true);
          }
        }}
        className="cursor-help font-semibold text-[#b3261e]"
      >
        *
      </button>
      <span
        id={id}
        role="tooltip"
        data-open={open ? "" : undefined}
        className={`pointer-events-none absolute top-full left-0 z-30 mt-1 w-56 rounded-md bg-[#0b0d12] px-2 py-1 text-xs text-[#f6f3ea] shadow-md ${
          open
            ? "visible"
            : dismissed
              ? "invisible"
              : "invisible group-hover:visible"
        }`}
      >
        {hint}
      </span>
    </span>
  );
}

/** A checkbox that can show "partly checked". */
function TriStateCheckbox({
  checked,
  indeterminate,
  onChange,
}: {
  checked: boolean;
  indeterminate: boolean;
  onChange: () => void;
}) {
  return (
    <input
      type="checkbox"
      checked={checked}
      aria-checked={indeterminate ? "mixed" : checked}
      ref={(el) => {
        if (el) el.indeterminate = indeterminate;
      }}
      onChange={onChange}
    />
  );
}

/**
 * A filter dropdown with a search box and one checkbox per option. Grouped
 * options sit under a heading per group, each tier with its own checkbox that
 * checks or unchecks the whole tier. Searching hides tiers and headings with
 * no match.
 */
export function FilterMultiSelect<Id extends number | string>({
  label,
  options,
  selectedIds,
  onToggle,
  onSetMany,
  onClear,
  pinned = [],
  optionsDisabled = false,
  summaryOverride,
  hint,
}: FilterMultiSelectProps<Id>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const id = useId();

  function close(restoreFocus = false) {
    setOpen(false);
    setQuery("");
    if (restoreFocus) buttonRef.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    // The search box, or (while it's disabled) the first pinned checkbox.
    // (Inside a disabled fieldset an input matches :disabled.)
    if (searchRef.current?.matches(":disabled")) {
      popupRef.current?.querySelector<HTMLInputElement>("input")?.focus();
    } else {
      searchRef.current?.focus();
    }
    function onClickOutside(e: MouseEvent) {
      if (!containerRef.current?.contains(e.target as Node)) close();
    }
    function onEscape(e: KeyboardEvent) {
      if (e.key === "Escape") close(true);
    }
    document.addEventListener("click", onClickOutside);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("click", onClickOutside);
      document.removeEventListener("keydown", onEscape);
    };
  }, [open]);

  const selected = new Set<Id>(selectedIds);
  const grouped = isGrouped(options);
  const groups: FilterOptionGroup<Id>[] = grouped
    ? options
    : [{ label: "", tiers: [{ label: "", options }] }];
  const matches = (name: string) =>
    !query.trim() || fuzzyScore(query, name) != null;
  const visibleGroups = groups
    .map((g) => ({
      ...g,
      tiers: g.tiers
        .map((t) => ({
          ...t,
          // The tier checkbox acts on the whole tier, not just the matches.
          allIds: t.options.map((o) => o.id),
          // A tier whose own name matches keeps all its options.
          options:
            t.label && matches(t.label) && query.trim()
              ? t.options
              : t.options.filter((o) => matches(o.name)),
        }))
        .filter((t) => t.options.length > 0),
    }))
    .filter((g) => g.tiers.length > 0);

  const firstSelected = groups
    .flatMap((g) => g.tiers.flatMap((t) => t.options))
    .find((o) => selected.has(o.id));
  const summary =
    summaryOverride ??
    (selectedIds.length === 0
      ? "All"
      : selectedIds.length === 1 && firstSelected
        ? firstSelected.name
        : `${selectedIds.length} selected`);

  const optionItem = (option: FilterOption<Id>, indent: boolean) => (
    <li key={String(option.id)}>
      <label
        className={`flex cursor-pointer items-center gap-2 rounded-md py-1.5 pr-2 text-sm hover:bg-muted ${
          indent ? "pl-7" : "pl-2"
        }`}
      >
        <input
          type="checkbox"
          checked={selected.has(option.id)}
          onChange={() => onToggle(option.id)}
        />
        {/* Wrap, not truncate: a long name's "(Org)" suffix tells options apart. */}
        <span className="min-w-0 [overflow-wrap:anywhere]">{option.name}</span>
      </label>
    </li>
  );

  return (
    <div
      ref={containerRef}
      // Close once keyboard focus moves past the popup to the next control.
      onBlur={(e) => {
        if (open && !containerRef.current?.contains(e.relatedTarget)) close();
      }}
      className="org-wide:w-48 relative flex min-w-0 flex-col"
    >
      <span className="mb-1 flex items-center gap-1 text-xs tracking-widest text-muted-foreground uppercase">
        <span id={`${id}-label`}>{label}</span>
        {hint && <LabelHint id={`${id}-hint`} label={label} hint={hint} />}
      </span>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-labelledby={`${id}-label ${id}-value`}
        onClick={() => (open ? close() : setOpen(true))}
        className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-background px-2 py-2 text-left text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 [@media(any-pointer:coarse)]:text-base"
      >
        <span id={`${id}-value`} className="truncate">
          {summary}
        </span>
        <span aria-hidden="true" className="text-muted-foreground">
          ▾
        </span>
      </button>
      {open && (
        <div
          ref={popupRef}
          role="dialog"
          aria-label={`${label} filter`}
          // Focusable, so a click on the popup's padding keeps focus inside.
          tabIndex={-1}
          className="absolute top-full z-30 mt-1 w-full min-w-56 rounded-xl border border-border bg-card p-2 shadow-lg"
        >
          {pinned.length > 0 && (
            <ul
              data-pinned=""
              className="mb-2 border-b border-border pb-2"
              aria-label={`${label} settings`}
            >
              {pinned.map((toggle) => (
                <li key={toggle.label}>
                  <label
                    className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium ${
                      toggle.disabled
                        ? "cursor-not-allowed text-muted-foreground opacity-60"
                        : "cursor-pointer hover:bg-muted"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={toggle.checked}
                      disabled={toggle.disabled}
                      onChange={(e) => toggle.onChange(e.target.checked)}
                    />
                    {toggle.label}
                  </label>
                </li>
              ))}
            </ul>
          )}
          {/* min-w-0: a fieldset otherwise defaults to its content's min-content
              width and can grow past the popup's edge. */}
          <fieldset
            disabled={optionsDisabled}
            className={optionsDisabled ? "min-w-0 opacity-50" : "min-w-0"}
          >
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search ${label.toLowerCase()}…`}
              aria-label={`Search ${label}`}
              autoComplete="off"
              className="mb-2 w-full rounded-lg border border-border bg-background px-2 py-1.5 text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 [@media(any-pointer:coarse)]:text-base"
            />
            <ul className="max-h-72 overflow-y-auto">
              {visibleGroups.map((group, gi) => (
                <li key={group.label || gi}>
                  {group.label && (
                    <div
                      id={`${id}-group-${gi}`}
                      data-group-heading=""
                      className="sticky top-0 z-10 bg-card px-2 pt-2 pb-1 text-[10px] font-semibold tracking-widest text-muted-foreground uppercase"
                    >
                      {group.label}
                    </div>
                  )}
                  <ul
                    aria-labelledby={
                      group.label ? `${id}-group-${gi}` : undefined
                    }
                  >
                    {group.tiers.map((tier, ti) => {
                      if (!grouped) {
                        return tier.options.map((o) => optionItem(o, false));
                      }
                      const ids = tier.allIds;
                      const count = ids.filter((x) => selected.has(x)).length;
                      const all = count === ids.length;
                      return (
                        <li key={tier.label || ti}>
                          <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium hover:bg-muted">
                            <TriStateCheckbox
                              checked={all}
                              indeterminate={count > 0 && !all}
                              onChange={() => onSetMany?.(ids, !all)}
                            />
                            <span className="truncate">{tier.label}</span>
                          </label>
                          <ul>
                            {tier.options.map((o) => optionItem(o, true))}
                          </ul>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))}
              {visibleGroups.length === 0 && (
                <li className="px-2 py-1.5 text-sm text-muted-foreground">
                  No matches
                </li>
              )}
            </ul>
            {selectedIds.length > 0 && (
              <button
                type="button"
                onClick={onClear}
                className="mt-2 w-full rounded-md px-2 py-1 text-left text-xs font-medium text-primary hover:bg-muted"
              >
                Clear
              </button>
            )}
          </fieldset>
        </div>
      )}
    </div>
  );
}
