import { DAY_LABEL_ZOOM } from "@acme/shared/app/constants";
import type { DayOfWeek } from "@acme/shared/app/enums";

import type { MapStatus } from "~/utils/types";
import { dayLabelSegments } from "~/utils/day-label-segments";

/** One pin that could show a day label. */
export interface LabelCandidate {
  id: number;
  lat: number;
  lng: number;
  /** Day segments the label would show ("Tu Th Sa" is 3). */
  segments: number;
  /**
   * Set for the open or hovered location: placed before every other pin, the
   * lowest rank first. The top-ranked pin is always labeled. A later one that
   * would cover it stays a plain pin.
   */
  pinRank?: number;
  /**
   * Reserves the raised label size. Set only for a pin that is actually drawn
   * raised, not for a hover that merely ranks first.
   */
  raised?: boolean;
}

/** Day label size in CSS pixels: 26px per segment, 24px pill + 8px tail. */
const LABEL_SEGMENT_WIDTH = 27;
const LABEL_HEIGHT = 32;
/** Space kept between two labels so their edges don't touch. */
const GAP = 2;
/**
 * The open location's label is drawn raised: `scale-110`, lifted 4px and
 * outlined with a 2px ring (`FeatureMarker`). Only a pin with `raised` set
 * reserves that size. A hovered label keeps its plain box, so hovering can't
 * drop a label that fit, which would end the hover and bring it back in a loop.
 */
const RAISED_SCALE = 1.1;
const RAISED_LIFT = 4;
const RAISED_RING = 2;

/** Web Mercator world pixel at `zoom` (256px tiles), as Google Maps uses. */
function toPixel(lat: number, lng: number, zoom: number) {
  const scale = 256 * 2 ** zoom;
  const sin = Math.min(
    Math.max(Math.sin((lat * Math.PI) / 180), -0.9999),
    0.9999,
  );
  return {
    x: ((lng + 180) / 360) * scale,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale,
  };
}

/**
 * Which pins get their day label at this zoom. A label that would overlap one
 * already placed stays a plain pin until the map is zoomed in far enough to
 * fit it, so labels never cover each other. Pinned pins go first, then pins
 * with more workout days, then by id so the result is stable.
 */
export function pickLabeledPins(
  candidates: readonly LabelCandidate[],
  zoom: number,
): Set<number> {
  const order = [...candidates].sort(
    (a, b) =>
      (a.pinRank ?? Infinity) - (b.pinRank ?? Infinity) ||
      b.segments - a.segments ||
      a.id - b.id,
  );
  const placed: { left: number; right: number; top: number; bottom: number }[] =
    [];
  const labeled = new Set<number>();
  for (const pin of order) {
    const { x, y } = toPixel(pin.lat, pin.lng, zoom);
    const raised = pin.raised === true;
    const scale = raised ? RAISED_SCALE : 1;
    const pad = raised ? RAISED_RING : 0;
    const halfWidth =
      (Math.max(pin.segments, 1) * LABEL_SEGMENT_WIDTH * scale) / 2 + pad;
    const halfHeight = (LABEL_HEIGHT * scale) / 2 + pad;
    // The label sits above its point, centered on it, and scales about its
    // own center.
    const centerY = y - LABEL_HEIGHT / 2 - (raised ? RAISED_LIFT : 0);
    const box = {
      left: x - halfWidth,
      right: x + halfWidth,
      top: centerY - halfHeight,
      bottom: centerY + halfHeight,
    };
    // The map repeats every world width, so a label just east of ±180° sits
    // beside one just west of it: check each placed label one world over too.
    const world = 256 * 2 ** zoom;
    const hits = placed.some((p) =>
      [-world, 0, world].some(
        (shift) =>
          box.left < p.right + shift + GAP &&
          box.right > p.left + shift - GAP &&
          box.top < p.bottom + GAP &&
          box.bottom > p.top - GAP,
      ),
    );
    // Pinned pins are placed first, so the top-ranked one never hits.
    if (hits) continue;
    placed.push(box);
    labeled.add(pin.id);
  }
  return labeled;
}

/**
 * The labeled pins among what the map draws: supercluster's point features
 * (clusters are skipped) plus pins moved in edit mode, with each pin's label
 * size taken from its workouts. Below DAY_LABEL_ZOOM every pin is plain.
 */
export function labeledPinIds({
  clusters,
  modifiedLocationMarkers,
  locationMarkers,
  pinnedIds,
  raisedIds,
  zoom,
}: {
  clusters: readonly {
    id?: string | number;
    geometry: { coordinates: number[] };
    properties: object;
  }[];
  modifiedLocationMarkers: Record<string, { lat: number; lng: number }>;
  locationMarkers: readonly {
    id: number;
    events: readonly {
      id: number;
      dayOfWeek: DayOfWeek | null;
      mapStatus: MapStatus;
    }[];
  }[];
  /**
   * The open, then the hovered location; see `LabelCandidate.pinRank`. Empty
   * entries are skipped, so with nothing open the hovered one ranks first.
   */
  pinnedIds: readonly (number | null | undefined)[];
  /**
   * Locations drawn raised: the one open in the panel, and on a touch device
   * the selected one too. A hover with nothing open is not raised.
   */
  raisedIds?: readonly (number | null | undefined)[];
  zoom: number;
}): Set<number> {
  if (zoom < DAY_LABEL_ZOOM) return new Set();
  const ranked = pinnedIds.filter((id) => id != null);
  const raised = new Set((raisedIds ?? []).filter((id) => id != null));
  const eventsById = new Map(locationMarkers.map((m) => [m.id, m.events]));
  const positions = new Map<number, { lat: number; lng: number }>();
  for (const feature of clusters) {
    if ("cluster" in feature.properties) continue;
    const [lng, lat] = feature.geometry.coordinates;
    if (typeof lng !== "number" || typeof lat !== "number") continue;
    positions.set(Number(feature.id), { lat, lng });
  }
  for (const [id, marker] of Object.entries(modifiedLocationMarkers)) {
    if (!eventsById.get(Number(id))?.length) continue;
    positions.set(Number(id), marker);
  }
  return pickLabeledPins(
    [...positions].map(([id, { lat, lng }]) => ({
      id,
      lat,
      lng,
      segments: dayLabelSegments(eventsById.get(id) ?? []).length,
      pinRank: ranked.includes(id) ? ranked.indexOf(id) : undefined,
      raised: raised.has(id),
    })),
    zoom,
  );
}
