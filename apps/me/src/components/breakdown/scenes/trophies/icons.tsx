import type { TrophyIconName } from "@/lib/breakdown/trophies";

/**
 * How one path of an icon is drawn when the icon is solid:
 * - body: filled
 * - cut: a filled shape taken out of the body
 * - etch: a line taken out of the body
 * - bar: a heavy line
 * As a ghost, every path is the same thin line.
 */
type Part = "body" | "cut" | "etch" | "bar";

const PART_CLASS: Record<Part, string> = {
  body: "bb-trophies-icon-body",
  cut: "bb-trophies-icon-cut",
  etch: "bb-trophies-icon-etch",
  bar: "bb-trophies-icon-bar",
};

/** Each icon on a 24 by 24 grid. */
const ICONS: Record<TrophyIconName, [Part, string][]> = {
  shield: [
    [
      "body",
      "M12 2.6 4.6 5.4v5.9c0 4.7 3 8.5 7.4 10.1 4.4-1.6 7.4-5.4 7.4-10.1V5.4L12 2.6Z",
    ],
    ["etch", "M8.5 12.1l2.5 2.6 4.6-5.2"],
  ],
  barbell: [
    ["body", "M6.3 6h2.6v12H6.3z"],
    ["body", "M15.1 6h2.6v12h-2.6z"],
    ["body", "M3 8.6h2v6.8H3z"],
    ["body", "M19 8.6h2v6.8h-2z"],
    ["bar", "M10.2 12h3.6"],
  ],
  flame: [
    [
      "body",
      "M12.4 2.4c.5 3.1 2.1 4.8 3.6 6.6 1.5 1.7 2.6 3.6 2.6 6.1 0 3.7-2.9 6.5-6.6 6.5s-6.6-2.8-6.6-6.5c0-2.3 1-4.2 2.4-5.6.4 1.3 1.1 2.2 2 2.7-.3-3.5.6-7.3 2.6-9.8Z",
    ],
    [
      "cut",
      "M12 13.4c1.5 1.3 2.4 2.6 2.4 4.1a2.4 2.4 0 0 1-4.8 0c0-1.5.9-2.8 2.4-4.1Z",
    ],
  ],
  calendar: [
    [
      "body",
      "M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z",
    ],
    ["bar", "M7.5 2.8v3.4"],
    ["bar", "M16.5 2.8v3.4"],
    ["etch", "M3.6 10h16.8"],
    ["etch", "M7.5 13.7h.01"],
    ["etch", "M12 13.7h.01"],
    ["etch", "M16.5 13.7h.01"],
    ["etch", "M7.5 17.3h.01"],
    ["etch", "M12 17.3h.01"],
  ],
  map: [
    ["body", "M2.8 6.4 8.2 4v13.6L2.8 20Z"],
    ["body", "M9.4 4l5.2 2.4V20l-5.2-2.4Z"],
    ["body", "M15.8 6.4 21.2 4v13.6L15.8 20Z"],
  ],
  compass: [
    ["body", "M12 2.5a9.5 9.5 0 1 0 0 19 9.5 9.5 0 0 0 0-19Z"],
    ["cut", "M16.3 7.7l-2.7 5.9-5.9 2.7 2.7-5.9Z"],
  ],
  pulse: [
    [
      "body",
      "M12 20.8C6.9 16.8 3 13.5 3 9.3 3 6.6 5 4.5 7.6 4.5c1.7 0 3.3.9 4.4 2.4 1.1-1.5 2.7-2.4 4.4-2.4C19 4.5 21 6.6 21 9.3c0 4.2-3.9 7.5-9 11.5Z",
    ],
    ["etch", "M4.2 11.6h4.3l1.6-3 3 6.2 1.7-3.2h5"],
  ],
  repeat: [
    ["bar", "M16.8 2.8 20.3 6.3l-3.5 3.5"],
    ["bar", "M19.8 6.3H8.3a4.5 4.5 0 0 0-4.5 4.5v.9"],
    ["bar", "M7.2 21.2 3.7 17.7l3.5-3.5"],
    ["bar", "M4.2 17.7h11.5a4.5 4.5 0 0 0 4.5-4.5v-.9"],
  ],
  ribbon: [
    ["body", "M12 2.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Z"],
    ["cut", "M12 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z"],
    ["body", "M8.3 16 7 21.6l5-2.5 5 2.5L15.7 16a7.8 7.8 0 0 1-7.4 0Z"],
  ],
  megaphone: [
    [
      "body",
      "M3.2 9.3h3.3L15.8 4.3v15.4l-9.3-5H3.2a1 1 0 0 1-1-1v-3.4a1 1 0 0 1 1-1Z",
    ],
    ["body", "M5.6 16.2h2.9l1.2 4.6H6.8Z"],
    ["bar", "M18.9 8.9a4.4 4.4 0 0 1 0 6.2"],
  ],
  people: [
    ["body", "M9 4.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4Z"],
    ["body", "M2.5 19.5c0-3.6 2.9-6.1 6.5-6.1s6.5 2.5 6.5 6.1Z"],
    ["body", "M16.9 6.2a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2Z"],
    [
      "body",
      "M17.1 13.5c2.6.2 4.5 2.2 4.5 5v1h-4.3c0-2.4-.9-4.3-2.5-5.5.7-.3 1.5-.5 2.3-.5Z",
    ],
  ],
  globe: [
    ["body", "M12 2.5a9.5 9.5 0 1 0 0 19 9.5 9.5 0 0 0 0-19Z"],
    ["etch", "M2.9 12h18.2"],
    ["etch", "M12 2.7c-2.8 2.6-4.2 5.7-4.2 9.3s1.4 6.7 4.2 9.3"],
    ["etch", "M12 2.7c2.8 2.6 4.2 5.7 4.2 9.3s-1.4 6.7-4.2 9.3"],
  ],
};

/**
 * A trophy's icon, sized by the font size around it. Solid, it is struck
 * into a medal; as a ghost it is the line drawing in an empty socket.
 */
export function TrophyIcon({
  name,
  ghost = false,
}: {
  name: TrophyIconName;
  ghost?: boolean;
}) {
  return (
    <svg
      className={
        ghost ? "bb-trophies-icon bb-trophies-icon--ghost" : "bb-trophies-icon"
      }
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      {ICONS[name].map(([part, d]) => (
        <path key={d} className={PART_CLASS[part]} d={d} />
      ))}
    </svg>
  );
}
