import { describe, expect, it } from "vitest";

import { labeledPinIds, pickLabeledPins } from "~/utils/label-collisions";

// Degrees of longitude per CSS pixel at zoom 12 (about 0.000343°, at any
// latitude in Web Mercator).
const PX = 360 / (256 * 2 ** 12);

describe("pickLabeledPins", () => {
  it("shows one label at a shared point, preferring more days then the lower id", () => {
    const point = { lat: 33, lng: -80 };
    const pins = [
      { ...point, id: 1, segments: 1 },
      { ...point, id: 3, segments: 2 },
      { ...point, id: 2, segments: 2 },
    ];
    expect([...pickLabeledPins(pins, 14)]).toEqual([2]);
  });

  it("reserves distinct pins but permits subpixel overlap across the map seam", () => {
    const pins = [
      { id: 1, lat: 0, lng: 180 - PX / 4, segments: 1 },
      { id: 2, lat: 0, lng: -180 + PX / 4, segments: 1 },
    ] as const;
    expect([...pickLabeledPins(pins, 12)]).toEqual([1]);
    expect([...pickLabeledPins(pins, 13)]).toEqual([]);
    expect([
      ...pickLabeledPins([{ ...pins[0], lat: PX * 2 }, pins[1]], 12),
    ]).toEqual([]);
  });

  it("keeps a long label off a nearby pin until both labels fit", () => {
    const pins = [
      { id: 1, lat: 33, lng: -80, segments: 6 },
      { id: 2, lat: 33, lng: -80 + 35 * PX, segments: 1 },
    ];
    expect([...pickLabeledPins(pins, 12)]).toEqual([2]);
    expect([...pickLabeledPins(pins, 13)]).toEqual([2]);
    expect([...pickLabeledPins(pins, 14)]).toEqual([1, 2]);
  });

  it("labels pins whose labels don't touch", () => {
    const labeled = pickLabeledPins(
      [
        { id: 1, lat: 35.2, lng: -80.8, segments: 3 },
        { id: 2, lat: 35.2, lng: -80.8 + 200 * PX, segments: 3 },
      ],
      12,
    );
    expect([...labeled].sort()).toEqual([1, 2]);
  });

  it("keeps the second of two overlapping labels as a plain pin", () => {
    const labeled = pickLabeledPins(
      [
        { id: 1, lat: 35.2, lng: -80.8, segments: 3 },
        { id: 2, lat: 35.2, lng: -80.8 + 60 * PX, segments: 3 },
      ],
      12,
    );
    expect([...labeled]).toEqual([1]);
  });

  it("keeps both pins plain when neither label fits", () => {
    expect([
      ...pickLabeledPins(
        [
          { id: 1, lat: 35.2, lng: -80.8, segments: 3 },
          { id: 2, lat: 35.2, lng: -80.8 + 30 * PX, segments: 3 },
        ],
        12,
      ),
    ]).toEqual([]);
  });

  it("labels both once zoomed in far enough", () => {
    const pins = [
      { id: 1, lat: 35.2, lng: -80.8, segments: 3 },
      { id: 2, lat: 35.2, lng: -80.8 + 60 * PX, segments: 3 },
    ];
    expect(pickLabeledPins(pins, 12).size).toBe(1);
    expect(pickLabeledPins(pins, 14).size).toBe(2);
  });

  it("prefers the pin with more workout days, then the lower id", () => {
    const near = -80.8 + 66 * PX;
    expect([
      ...pickLabeledPins(
        [
          { id: 1, lat: 35.2, lng: -80.8, segments: 1 },
          { id: 2, lat: 35.2, lng: near, segments: 4 },
        ],
        12,
      ),
    ]).toEqual([2]);
    expect([
      ...pickLabeledPins(
        [
          { id: 9, lat: 35.2, lng: -80.8 + 45 * PX, segments: 2 },
          { id: 3, lat: 35.2, lng: -80.8, segments: 2 },
        ],
        12,
      ),
    ]).toEqual([3]);
  });

  it("always labels a pinned pin, even over another label", () => {
    const labeled = pickLabeledPins(
      [
        { id: 1, lat: 35.2, lng: -80.8, segments: 5 },
        { id: 2, lat: 35.2, lng: -80.8 + 10 * PX, segments: 1, pinRank: 0 },
      ],
      12,
    );
    expect(labeled.has(2)).toBe(true);
    expect(labeled.has(1)).toBe(false);
  });

  it("keeps only the higher-ranked of two overlapping pinned labels", () => {
    const pins = (openRank: number, hoveredRank: number) => [
      // The hovered pin has more days and the lower id, so only its rank
      // can put the open pin first.
      {
        id: 1,
        lat: 35.2,
        lng: -80.8 + 30 * PX,
        segments: 4,
        pinRank: hoveredRank,
      },
      { id: 2, lat: 35.2, lng: -80.8, segments: 1, pinRank: openRank },
    ];
    expect([...pickLabeledPins(pins(0, 1), 12)]).toEqual([2]);
    expect([...pickLabeledPins(pins(1, 0), 12)]).toEqual([1]);
  });

  it("keeps a label beside the open one when it is hovered", () => {
    // Hovering pins a label (rank 1). If that changed its box, a label that
    // fits beside the open one could drop on hover, ending the hover, which
    // brings it back: a flicker.
    const pins = (hoveredRank?: number) => [
      { id: 1, lat: 35.2, lng: -80.8, segments: 7, pinRank: 0, raised: true },
      {
        id: 2,
        lat: 35.2,
        lng: -80.8 + 123 * PX,
        segments: 1,
        pinRank: hoveredRank,
      },
    ];
    expect([...pickLabeledPins(pins(), 12)].sort()).toEqual([1, 2]);
    expect([...pickLabeledPins(pins(1), 12)].sort()).toEqual([1, 2]);
  });

  it("reserves the raised size of a pinned label", () => {
    // A 7-day label is 189px wide; raised it is 10% larger plus its outline,
    // so a 1-day label 115px away still touches it.
    const labeled = pickLabeledPins(
      [
        { id: 1, lat: 35.2, lng: -80.8, segments: 7, pinRank: 0, raised: true },
        { id: 2, lat: 35.2, lng: -80.8 + 115 * PX, segments: 1 },
      ],
      12,
    );
    expect([...labeled]).toEqual([1]);
    // Unpinned, the same two labels fit side by side.
    expect(
      pickLabeledPins(
        [
          { id: 1, lat: 35.2, lng: -80.8, segments: 7 },
          { id: 2, lat: 35.2, lng: -80.8 + 115 * PX, segments: 1 },
        ],
        12,
      ).size,
    ).toBe(2);
  });

  it("sees labels touching across the ±180° seam", () => {
    // 20px apart on the wrapped map, a whole world apart in raw longitude.
    const labeled = pickLabeledPins(
      [
        { id: 1, lat: -16.8, lng: 180 - 10 * PX, segments: 3 },
        { id: 2, lat: -16.8, lng: -180 + 10 * PX, segments: 3 },
      ],
      12,
    );
    expect([...labeled]).toEqual([]);
  });

  it("ignores labels stacked vertically far enough apart", () => {
    const labeled = pickLabeledPins(
      [
        { id: 1, lat: 35.2, lng: -80.8, segments: 3 },
        // ~50px south: below the first label's 32px height.
        {
          id: 2,
          lat: 35.2 - 50 * PX * Math.cos((35.2 * Math.PI) / 180),
          lng: -80.8,
          segments: 3,
        },
      ],
      12,
    );
    expect(labeled.size).toBe(2);
  });
});

describe("labeledPinIds", () => {
  const point = (id: number, lng: number) => ({
    id,
    geometry: { coordinates: [lng, 35.2] },
    properties: {},
  });
  const events = (
    id: number,
    days: readonly (
      | "sunday"
      | "monday"
      | "tuesday"
      | "wednesday"
      | "thursday"
      | "friday"
      | "saturday"
    )[],
  ) => ({
    id,
    events: days.map((dayOfWeek, i) => ({
      id: id * 10 + i,
      dayOfWeek,
      mapStatus: null,
    })),
  });

  it("skips clusters and sizes labels from each pin's workout days", () => {
    const labeled = labeledPinIds({
      clusters: [
        point(1, -80.8),
        point(2, -80.8 + 53 * PX),
        // Far from the pins, so only the cluster check can leave it out.
        {
          id: 99,
          geometry: { coordinates: [-80.0, 35.2] },
          properties: { cluster: true },
        },
      ],
      modifiedLocationMarkers: {},
      locationMarkers: [
        events(1, ["monday"]),
        events(2, ["monday", "tuesday", "friday"]),
      ],
      pinnedIds: [],
      zoom: 12,
    });
    expect([...labeled]).toEqual([2]);
  });

  it("uses a pin's edited position and keeps the selected pin labeled", () => {
    const labeled = labeledPinIds({
      clusters: [point(1, -80.8), point(2, -80.0)],
      // Pin 2 dragged right next to pin 1.
      modifiedLocationMarkers: { "2": { lat: 35.2, lng: -80.8 + 10 * PX } },
      locationMarkers: [events(1, ["monday", "friday"]), events(2, ["monday"])],
      pinnedIds: [2, null],
      zoom: 12,
    });
    expect([...labeled]).toEqual([2]);
  });

  it("labels pins from zoom 12 (DAY_LABEL_ZOOM) up, none below", () => {
    const at = (zoom: number) =>
      labeledPinIds({
        clusters: [point(1, -80.8)],
        modifiedLocationMarkers: {},
        locationMarkers: [events(1, ["monday"])],
        pinnedIds: [1],
        zoom,
      });
    expect([...at(12)]).toEqual([1]);
    expect([...at(11.9)]).toEqual([]);
  });

  it("ranks the open pin over the hovered one, in pinnedIds order", () => {
    const labeled = labeledPinIds({
      clusters: [point(1, -80.8), point(2, -80.8 + 30 * PX)],
      modifiedLocationMarkers: {},
      locationMarkers: [
        events(1, ["monday", "tuesday", "friday"]),
        events(2, ["monday"]),
      ],
      pinnedIds: [2, 1],
      zoom: 12,
    });
    expect([...labeled]).toEqual([2]);
  });

  it("ignores features without numeric coordinates", () => {
    const labeled = labeledPinIds({
      clusters: [{ id: 5, geometry: { coordinates: [] }, properties: {} }],
      modifiedLocationMarkers: {},
      locationMarkers: [],
      pinnedIds: [],
      zoom: 12,
    });
    expect(labeled.size).toBe(0);
  });

  it("keeps a plain box for a hover when nothing is open", () => {
    // 115px away fits beside a plain 7-day label and not beside a raised one.
    const days = [
      "sunday",
      "monday",
      "tuesday",
      "wednesday",
      "thursday",
      "friday",
      "saturday",
    ] as const;
    const labeled = labeledPinIds({
      clusters: [point(1, -80.8), point(2, -80.8 + 115 * PX)],
      modifiedLocationMarkers: {},
      locationMarkers: [events(1, [...days]), events(2, ["monday"])],
      pinnedIds: [null, 1],
      raisedIds: [],
      zoom: 12,
    });
    expect([...labeled].sort()).toEqual([1, 2]);
  });

  it("ignores a moved pin the current filters hide", () => {
    // Pin 1 is moved onto pin 2 and ranked first, but it has no workouts, so
    // it is not drawn and must not take pin 2's label.
    const labeled = labeledPinIds({
      clusters: [point(2, -80.8)],
      modifiedLocationMarkers: { "1": { lat: 35.2, lng: -80.8 + 10 * PX } },
      locationMarkers: [events(2, ["monday", "tuesday", "friday"])],
      pinnedIds: [1],
      zoom: 12,
    });
    expect([...labeled]).toEqual([2]);
  });
});
