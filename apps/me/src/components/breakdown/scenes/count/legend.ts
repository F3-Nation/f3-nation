import type { BreakdownView } from "@/lib/breakdown/view";
import { formatDate } from "../../motion";

export interface LegendEntry {
  key: string;
  name: string;
  color: string;
  /** How many of the dots are this colour; null to leave the number off. */
  posts: number | null;
}

/** The colours worth naming: his top AOs, or the one post of a man with one. */
export function legendOf(data: BreakdownView): LegendEntry[] {
  const only = data.posts[0];
  if (data.totals.posts === 1 && only) {
    return [
      {
        key: only.aoKey,
        name: `${only.aoName}, ${formatDate(only.date, "long")}`,
        color: only.color,
        posts: null,
      },
    ];
  }
  return data.aos.slice(0, 3).map((ao) => ({
    key: ao.key,
    name: ao.name,
    color: ao.color,
    posts: ao.posts,
  }));
}

/**
 * Drop AOs off the end of the legend until it fits on its one line, and say
 * how many more there are than it names. The list is rendered with every
 * name in it; this hides the ones there is no room for.
 * @param list The legend: an item marked `data-ao` per name, then the
 *     "+N more" item if there is one
 * @param aos How many AOs he posted at; 0 when there are no more to speak of
 * @returns How many it names
 */
export function fitLegend(list: HTMLElement, aos: number): number {
  const names = Array.from(list.querySelectorAll<HTMLElement>("[data-ao]"));
  const more = list.querySelector<HTMLElement>(".bb-count-legend-more");
  let count = names.length;
  for (;;) {
    names.forEach((name, i) => {
      name.hidden = i >= count;
    });
    const left = aos - count;
    if (more) {
      more.hidden = left <= 0;
      more.textContent = `+${left} more`;
    }
    // the last name standing may be cut short; the rest never are
    list.classList.remove("bb-count-legend--alone");
    const over = list.scrollWidth > list.clientWidth + 1;
    if (count <= 1 || !over) {
      list.classList.toggle("bb-count-legend--alone", over);
      return count;
    }
    count--;
  }
}
