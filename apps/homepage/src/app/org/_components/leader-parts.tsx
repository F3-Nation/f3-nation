import type { ReactNode } from "react";

import { orgTypeDisplay } from "@acme/shared/app/org-hierarchy";

import type { LeaderRow } from "../_lib/leadership-table";
import type { Org } from "../_lib/types";

function initials(name: string | null): string {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  const letters = words.slice(0, 2).map((w) => w[0]!.toUpperCase());
  return letters.join("") || "?";
}

/** Placeholder text for an org with nobody listed. */
export function EmptyLabel({ children }: { children: ReactNode }) {
  return (
    <span className="text-xs font-semibold tracking-widest text-[#8a7f66] uppercase italic">
      {children}
    </span>
  );
}

/** The dashed, empty avatar of a placeholder row. */
export function EmptyAvatar() {
  return (
    <span
      aria-hidden="true"
      className="h-9 w-9 shrink-0 rounded-lg border border-dashed border-[#c9bfa6]"
    />
  );
}

/** The leader's photo, or their initials. `small` for the phone list. */
export function Avatar({ row, small }: { row: LeaderRow; small?: boolean }) {
  const size = small ? "h-7 w-7 rounded-md" : "h-9 w-9 rounded-lg";
  if (row.avatarUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={row.avatarUrl}
        alt=""
        className={`${size} shrink-0 object-cover`}
        loading="lazy"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`${size} flex shrink-0 items-center justify-center bg-[#f1ead7] text-xs font-semibold text-[#5b5341]`}
    >
      {initials(row.f3Name)}
    </span>
  );
}

/** After a nearest role holder's title: where the holder comes from. */
export function ViaNote({ via }: { via: Org }) {
  return (
    <span className="ml-2 text-xs text-muted-foreground">
      via {via.name} ({orgTypeDisplay[via.orgType].label})
    </span>
  );
}

/** The Position / Role tag after a title. */
export function KindTag({ kind }: { kind: LeaderRow["kind"] }) {
  return (
    <span className="ml-2 rounded-sm bg-muted px-1.5 py-0.5 text-[10px] tracking-widest text-muted-foreground uppercase">
      {kind}
    </span>
  );
}
