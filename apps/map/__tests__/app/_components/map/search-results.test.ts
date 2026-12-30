import { describe, expect, it } from "vitest";

import type { SparseF3Marker } from "~/utils/types";

import { buildF3LocationSearchResults } from "~/app/_components/map/search-results";

const locationMarker: SparseF3Marker = {
  id: 2,
  lat: 35.5,
  lon: -80.5,
  logo: null,
  aoName: "The Dark Tower",
  fullAddress: "123 Main St",
  events: [
    {
      id: 2,
      name: "The Dark Tower Bootcamp",
      dayOfWeek: "monday",
      startTime: "0530",
      eventTypes: [],
      aoName: "The Dark Tower",
      aoLogo: null,
      startDate: "2026-01-01",
      endDate: null,
      mapStatus: null,
    },
  ],
};

describe("buildF3LocationSearchResults", () => {
  it("returns no results while location data is unavailable", () => {
    expect(
      buildF3LocationSearchResults({ locationMarkers: undefined, text: "The" }),
    ).toEqual([]);
  });

  it.each([null, ""])(
    "uses the default logo when a workout has no AO name: %s",
    (aoName) => {
      const results = buildF3LocationSearchResults({
        locationMarkers: [
          {
            ...locationMarker,
            logo: "tower.png",
            events: [{ ...locationMarker.events[0]!, aoName }],
          },
        ],
        text: "Bootcamp",
      });

      expect(results).toEqual([
        {
          key: "event-2",
          type: "location",
          header: "The Dark Tower Bootcamp",
          destination: {
            id: 2,
            lat: 35.5,
            lng: -80.5,
            logo: "",
            item: { eventId: 2, locationId: 2 },
            placeId: null,
            regionName: null,
          },
        },
      ]);
    },
  );

  it("gives a location and an event with the same id unique keys", () => {
    const results = buildF3LocationSearchResults({
      locationMarkers: [locationMarker],
      text: "The",
      eventIdToRegionNameLookup: {},
      locationIdToRegionNameLookup: {},
    });

    expect(results.map((result) => result.destination.id)).toEqual([2, 2]);
    expect(results.map((result) => result.key)).toEqual([
      "ao-2-The Dark Tower",
      "event-2",
    ]);
    expect(new Set(results.map((result) => result.key)).size).toBe(
      results.length,
    );
  });

  it("keys each AO at a shared location uniquely and collapses repeated AO names", () => {
    const baseEvent = locationMarker.events[0]!;
    const sharedLocation: SparseF3Marker = {
      ...locationMarker,
      id: 7,
      events: [
        { ...baseEvent, id: 70, name: "Tower Mon", aoName: "The Dark Tower" },
        { ...baseEvent, id: 71, name: "Tower Wed", aoName: "The Dark Tower" },
        {
          ...baseEvent,
          id: 72,
          name: "Gunslinger Run",
          aoName: "The Gunslinger",
        },
      ],
    };

    const results = buildF3LocationSearchResults({
      locationMarkers: [sharedLocation],
      text: "the",
    });

    expect(results.map((result) => result.header)).toEqual([
      "The Dark Tower",
      "The Gunslinger",
    ]);
    expect(results.map((result) => result.destination.id)).toEqual([7, 7]);
    const keys = results.map((result) => result.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each([
    {
      aLogo: "a.png",
      bLogo: null,
      search: "AO B",
      header: "AO B",
      logo: "",
    },
    {
      aLogo: "a.png",
      bLogo: "",
      search: "AO B",
      header: "AO B",
      logo: "",
    },
    {
      aLogo: "a.png",
      bLogo: null,
      search: "B Workout",
      header: "B Workout",
      logo: "",
    },
    {
      aLogo: "a.png",
      bLogo: "",
      search: "B Workout",
      header: "B Workout",
      logo: "",
    },
    {
      aLogo: null,
      bLogo: "b.png",
      search: "AO A",
      header: "AO A",
      logo: "location.png",
    },
    {
      aLogo: "",
      bLogo: "b.png",
      search: "AO A",
      header: "AO A",
      logo: "location.png",
    },
    {
      aLogo: null,
      bLogo: "b.png",
      search: "A Workout",
      header: "A Workout",
      logo: "location.png",
    },
    {
      aLogo: "",
      bLogo: "b.png",
      search: "A Workout",
      header: "A Workout",
      logo: "location.png",
    },
    {
      aLogo: "a.png",
      bLogo: "b.png",
      search: "AO A",
      header: "AO A",
      logo: "a.png",
    },
    {
      aLogo: "a.png",
      bLogo: "b.png",
      search: "A Workout",
      header: "A Workout",
      logo: "a.png",
    },
  ])(
    "uses resolveAoLogo for $search when AO A logo is $aLogo and AO B logo is $bLogo",
    ({ aLogo, bLogo, search, header, logo }) => {
      const baseEvent = locationMarker.events[0]!;
      const sharedLocation: SparseF3Marker = {
        ...locationMarker,
        id: 9,
        aoName: "AO A",
        logo: "location.png",
        events: [
          {
            ...baseEvent,
            id: 90,
            name: "A Workout",
            aoName: "AO A",
            aoLogo: aLogo,
          },
          {
            ...baseEvent,
            id: 91,
            name: "B Workout",
            aoName: "AO B",
            aoLogo: bLogo,
          },
        ],
      };

      const results = buildF3LocationSearchResults({
        locationMarkers: [sharedLocation],
        text: search,
      });

      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        header,
        destination: { logo },
      });
    },
  );
});

it("opens the matching dated AO on a mixed pin and preserves its region", () => {
  const dated = {
    ...locationMarker.events[0]!,
    id: -42,
    aoName: "Ruck",
    name: "Ruck Club",
    cadence: "Monthly",
    regionName: "Metro",
  };
  const results = buildF3LocationSearchResults({
    locationMarkers: [
      { ...locationMarker, events: [...locationMarker.events, dated] },
    ],
    text: "Ruck",
    eventIdToRegionNameLookup: { "99": "Former region" },
    locationIdToRegionNameLookup: { "2": "Other AO" },
  });
  expect(results.map((r) => r.destination)).toMatchObject([
    { item: { eventId: -42 }, regionName: "Metro" },
    { item: { eventId: -42 }, regionName: "Metro" },
  ]);
});

it("shows the hosting region for a moved weekly workout without a cadence", () => {
  const moved = {
    ...locationMarker.events[0]!,
    id: -42,
    aoName: "Away AO",
    name: "Away workout",
    regionName: "Metro",
  };
  const results = buildF3LocationSearchResults({
    locationMarkers: [{ ...locationMarker, events: [moved] }],
    text: "Away",
    locationIdToRegionNameLookup: { [locationMarker.id]: "Other AO" },
  });
  expect(results.map((r) => r.destination.regionName)).toEqual([
    "Metro",
    "Metro",
  ]);
});
