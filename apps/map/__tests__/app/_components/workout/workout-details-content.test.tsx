/**
 * `WorkoutDetailsContent` resolves the selected event from three async sources
 * (the location's own events, the upcoming-instance list, and the
 * parent-series fallback). The panel must only warn about a broken link once
 * every source that could still supply an event has settled — and it must
 * warn, rather than render a near-empty panel, when none of them does.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RouterOutputs } from "~/orpc/types";
import { clearQueryErrorReport } from "~/utils/report-query-error";
import * as modal from "~/utils/store/modal";
import * as selectedItem from "~/utils/store/selected-item";

type UpcomingInstance =
  RouterOutputs["map"]["location"]["upcomingInstances"][number];
type LocationWorkout = RouterOutputs["map"]["location"]["locationWorkout"];
type EventById = RouterOutputs["event"]["byId"];
interface QueryState {
  data?: unknown;
  isLoading?: boolean;
  isError?: boolean;
  isSuccess?: boolean;
  error?: Error | null;
}

const { queryStates, enabledCalls, captureException } = vi.hoisted(() => ({
  queryStates: new Map<string, QueryState>(),
  enabledCalls: [] as {
    key: string;
    enabled?: boolean;
    throwOnError?: boolean;
  }[],
  captureException: vi.fn(() => ({ uuid: "captured-event" })),
}));

// One fake query per oRPC procedure the panel calls, keyed by the tag its
// `queryOptions` stub returns. `enabled: false` mirrors react-query: a disabled
// query never produces data.
vi.mock("~/orpc/react", () => {
  const queryOptions =
    (key: string) =>
    (options: { enabled?: boolean; throwOnError?: boolean } = {}) => ({
      key,
      ...options,
    });
  return {
    useQuery: ({
      key,
      enabled,
      throwOnError,
    }: {
      key: string;
      enabled?: boolean;
      throwOnError?: boolean;
    }) => {
      enabledCalls.push({ key, enabled, throwOnError });
      return {
        data: undefined,
        isLoading: false,
        isError: false,
        error: null,
        ...(enabled === false ? {} : queryStates.get(key)),
      };
    },
    useMutation: vi.fn(),
    getQueryData: vi.fn(),
    invalidateQueries: vi.fn(),
    orpc: {
      map: {
        location: {
          locationWorkout: { queryOptions: queryOptions("locationWorkout") },
          upcomingInstances: {
            queryOptions: queryOptions("upcomingInstances"),
          },
        },
      },
      event: { byId: { queryOptions: queryOptions("eventById") } },
    },
  };
});

// The URL sync is exercised elsewhere; stubbing it keeps this suite on the
// event-resolution branches.
vi.mock("~/utils/hooks/use-update-event-search-params", () => ({
  useUpdateEventSearchParams: vi.fn(),
}));
// The exception-list hook reports failures to PostHog; the report itself is
// covered in `__tests__/utils/hooks/use-upcoming-instances.test.ts`.
vi.mock("posthog-js", () => ({ default: { captureException } }));
vi.mock("~/env", () => ({ env: { NEXT_PUBLIC_POSTHOG_KEY: "phc_test" } }));

import { useUpdateEventSearchParams } from "~/utils/hooks/use-update-event-search-params";
import {
  createWorkoutEventFromInstance,
  WorkoutDetailsContent,
} from "~/app/_components/workout/workout-details-content";

const locationEvent = (
  overrides: Partial<
    NonNullable<LocationWorkout["location"]>["events"][number]
  > = {},
) => ({
  id: 1,
  name: "Monday Bootcamp",
  description: null,
  dayOfWeek: "monday" as const,
  startTime: "0530",
  endTime: "0615",
  startDate: null,
  endDate: null,
  eventTypes: [{ id: 1, name: "Bootcamp" }],
  aoId: 5,
  aoLogo: null,
  aoWebsite: null,
  aoName: "Alpha AO",
  recurrencePattern: null,
  recurrenceInterval: null,
  indexWithinInterval: null,
  ...overrides,
});

type InstanceOrgs = NonNullable<
  LocationWorkout["location"]
>["instanceOrgs"][number];

const locationWorkout = (
  events: NonNullable<LocationWorkout["location"]>["events"],
  instanceOrgs: InstanceOrgs[] = [],
  orgs: Partial<Omit<InstanceOrgs, "instanceId">> = {},
): LocationWorkout => ({
  location: {
    id: 10,
    name: "The Park",
    description: null,
    lat: 35.5,
    lon: -80.5,
    orgId: 5,
    locationName: "The Park",
    locationMeta: null,
    locationAddress: "123 Main St",
    locationAddress2: null,
    locationCity: "Charlotte",
    locationState: "NC",
    locationZip: null,
    locationCountry: "US",
    isActive: true,
    created: "2026-01-01",
    updated: "2026-01-01",
    locationDescription: null,
    parentId: 5,
    parentLogo: null,
    parentName: "Alpha AO",
    parentWebsite: null,
    parentEmail: null,
    parentPhone: null,
    parentTwitter: null,
    parentFacebook: null,
    parentInstagram: null,
    regionId: 2,
    regionName: "Metro",
    regionLogo: null,
    regionWebsite: null,
    regionEmail: null,
    regionPhone: null,
    regionTwitter: null,
    regionFacebook: null,
    regionInstagram: null,
    regionType: "region",
    ...orgs,
    instanceOrgs,
    fullAddress: "123 Main St, Charlotte, NC",
    events,
  },
  message: undefined,
});

const renderPanel = (providedEventId: number | null) =>
  render(
    <WorkoutDetailsContent locationId={10} providedEventId={providedEventId} />,
  );

const warning = () => screen.queryByText("Event is unavailable.");

const wasEverEnabled = (key: string) =>
  enabledCalls.some((call) => call.key === key && call.enabled !== false);

describe("WorkoutDetailsContent event resolution", () => {
  beforeEach(() => {
    queryStates.clear();
    enabledCalls.length = 0;
    captureException.mockClear();
    // Reports are remembered per series id for the life of the page, so start
    // each test from recovered queries.
    for (const id of [998, 999]) {
      clearQueryErrorReport(`map.event_by_id.fetch_failed:${id}`);
    }
    clearQueryErrorReport("map.location_workout.fetch_failed:10");
    // Most locations carry a series event. An empty events array alongside a
    // non-null location means the location's only workouts are upcoming
    // instances; that case has its own describe block below.
    queryStates.set("locationWorkout", {
      data: locationWorkout([locationEvent()]),
    });
  });

  it("renders the workout when the provided id is one of the location's events", () => {
    renderPanel(1);

    expect(warning()).toBeNull();
    expect(
      screen.getByRole("heading", { level: 2, name: "Alpha AO" }),
    ).toBeTruthy();
    expect(screen.getByText("Monday Bootcamp")).toBeTruthy();
    expect(screen.getByText("Bootcamp · F3 Metro")).toBeTruthy();
    expect(screen.getByText("MON · 5:30–6:15 AM")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: /get directions/i })
        .getAttribute("href"),
    ).toBe("https://www.google.com/maps/search/?api=1&query=35.5,-80.5");
    expect(screen.getByText("Copy Link to Event")).toBeTruthy();
    // One workout here, so there is no list to choose from.
    expect(screen.queryByText(/workouts at this location/i)).toBeNull();
  });

  // The fallback is a multi-join lookup behind an authenticated endpoint. It
  // must stay dormant for the overwhelmingly common case, where the location
  // query already carries the selected event.
  it("skips the parent-series fallback when the location already supplies the event", () => {
    queryStates.set("upcomingInstances", { data: [] });

    renderPanel(1);

    expect(wasEverEnabled("eventById")).toBe(false);
    expect(warning()).toBeNull();
  });

  it("enables the parent-series fallback for an id the location does not carry", () => {
    queryStates.set("upcomingInstances", { data: [] });

    renderPanel(999);

    expect(wasEverEnabled("eventById")).toBe(true);
  });

  it("skips the parent-series fallback for an instance the location list already covers", () => {
    const instance = {
      id: 5,
      seriesId: 7,
      locationId: 10,
      startDate: "2026-05-18",
      startTime: "0530",
      endTime: "0615",
      seriesException: null,
      highlight: false,
      description: null,
      name: "Monday Bootcamp",
      lat: 35.5,
      lon: -80.5,
      aoName: "Alpha AO",
      aoLogo: null,
      locationAddress: "123 Main St",
      locationAddress2: null,
      locationCity: "Charlotte",
      locationState: "NC",
      locationCountry: "US",
      fullAddress: "123 Main St, Charlotte, NC",
      eventTypes: [{ id: 1, name: "Bootcamp" }],
    } satisfies UpcomingInstance;
    queryStates.set("upcomingInstances", { data: [instance] });

    // The series is not among the location's events, so the instance is
    // synthesized into the chip list under its own negative id — no fallback
    // fetch is needed to render it.
    renderPanel(-5);

    expect(wasEverEnabled("eventById")).toBe(false);
    expect(warning()).toBeNull();
  });

  it("warns when the provided id resolves to no event anywhere", () => {
    queryStates.set("upcomingInstances", { data: [] });
    const noSuchEvent: EventById = { event: null };
    queryStates.set("eventById", { data: noSuchEvent });

    renderPanel(999);

    expect(warning()).toBeTruthy();
  });

  it("warns when the parent-series fallback query fails", () => {
    queryStates.set("upcomingInstances", { data: [] });
    queryStates.set("eventById", { isError: true });

    renderPanel(999);

    expect(warning()).toBeTruthy();
  });

  it("opts the parent-series fallback out of the app-wide throwOnError", () => {
    queryStates.set("upcomingInstances", { data: [] });

    renderPanel(999);

    // Under the app-wide default a failed fallback throws into global-error.tsx
    // and replaces the whole map instead of reaching the warning below.
    const calls = enabledCalls.filter((call) => call.key === "eventById");
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((call) => call.throwOnError === false)).toBe(true);
  });

  it("reports a failed parent-series fallback to PostHog once", () => {
    const error = new Error("boom");
    queryStates.set("upcomingInstances", { data: [] });
    queryStates.set("eventById", { isError: true, error });

    const { rerender } = renderPanel(999);
    rerender(<WorkoutDetailsContent locationId={10} providedEventId={999} />);

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(error, {
      event: "map.event_by_id.fetch_failed",
    });
  });

  it("reports a failed parent-series fallback for each series id", () => {
    const first = new Error("first series");
    const second = new Error("second series");
    queryStates.set("upcomingInstances", { data: [] });

    queryStates.set("eventById", { isError: true, error: first });
    renderPanel(999);
    queryStates.set("eventById", { isError: true, error: second });
    renderPanel(998);

    expect(captureException).toHaveBeenCalledTimes(2);
    expect(captureException).toHaveBeenNthCalledWith(1, first, {
      event: "map.event_by_id.fetch_failed",
    });
    expect(captureException).toHaveBeenNthCalledWith(2, second, {
      event: "map.event_by_id.fetch_failed",
    });
  });

  it("reports a parent-series fallback that fails again after it succeeded", () => {
    queryStates.set("upcomingInstances", { data: [] });

    queryStates.set("eventById", { isError: true, error: new Error("first") });
    renderPanel(999);
    queryStates.set("eventById", { isError: true, error: new Error("retry") });
    renderPanel(999);
    expect(captureException).toHaveBeenCalledTimes(1);

    queryStates.set("eventById", { isSuccess: true });
    renderPanel(999);
    queryStates.set("eventById", { isError: true, error: new Error("later") });
    renderPanel(999);

    expect(captureException).toHaveBeenCalledTimes(2);
  });

  it("opts the location lookup out of the app-wide throwOnError", () => {
    queryStates.set("upcomingInstances", { data: [] });

    renderPanel(999);

    // A 4xx such as a rate limit would otherwise throw into the error boundary
    // and replace the whole map instead of reaching the warning below.
    const calls = enabledCalls.filter((call) => call.key === "locationWorkout");
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((call) => call.throwOnError === false)).toBe(true);
  });

  it("warns and reports once when the location lookup fails", () => {
    const error = new Error("Too many requests");
    queryStates.set("upcomingInstances", { data: [] });
    queryStates.set("locationWorkout", { isError: true, error });

    const { rerender } = renderPanel(999);
    rerender(<WorkoutDetailsContent locationId={10} providedEventId={999} />);

    expect(screen.getByText("Location not found or unavailable.")).toBeTruthy();
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(error, {
      event: "map.location_workout.fetch_failed",
    });
  });

  it("holds off warning while the parent-series fallback is still in flight", () => {
    queryStates.set("upcomingInstances", { data: [] });

    renderPanel(999);

    expect(warning()).toBeNull();
  });

  it("holds off warning while the instance list backing a negative id loads", () => {
    renderPanel(-5);

    expect(warning()).toBeNull();
  });

  it("warns when a negative id is absent from the loaded instance list", () => {
    queryStates.set("upcomingInstances", { data: [] });

    renderPanel(-5);

    expect(warning()).toBeTruthy();
  });

  // A failed exception list must not read as "nothing has changed here" — the
  // panel's "upcoming changes" callout is absent either way.
  it("says so in the panel when the schedule-change list is unavailable", () => {
    queryStates.set("upcomingInstances", { isError: true });

    renderPanel(1);

    expect(
      screen.getByText("Some workouts and schedule changes may be missing"),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Add to calendar" }),
    ).toBeNull();
  });

  it("shows no such notice once the schedule-change list loads", () => {
    queryStates.set("upcomingInstances", { data: [] });

    renderPanel(1);

    expect(
      screen.queryByText("Some workouts and schedule changes may be missing"),
    ).toBeNull();
  });

  it("warns when the instance list fails and a negative id has nowhere else to resolve", () => {
    queryStates.set("upcomingInstances", { isError: true });

    renderPanel(-5);
    expect(warning()).toBeNull();
    expect(
      screen.getByText("Some workouts and schedule changes may be missing"),
    ).toBeTruthy();
    const notice = screen.getByRole("status");
    expect(notice.className).toContain("w-full");
    expect(notice.className).toContain("m-0");
    expect(notice.className).toContain("mt-2");
    expect(notice.className).not.toContain("w-max");
  });
});

describe("WorkoutDetailsContent with one-off workouts", () => {
  // A one-off workout: no series, so the API returns the location with no
  // events and the panel synthesizes the event from the instance list.
  const oneOff = {
    id: 5,
    seriesId: null,
    locationId: 10,
    startDate: "2026-05-17",
    startTime: "0001",
    endTime: "0100",
    seriesException: null,
    highlight: false,
    description: null,
    name: "Third F Gathering",
    lat: 35.5,
    lon: -80.5,
    aoName: "Alpha AO",
    aoLogo: null,
    locationAddress: "123 Main St",
    locationAddress2: null,
    locationCity: "Charlotte",
    locationState: "NC",
    locationCountry: "US",
    fullAddress: "123 Main St, Charlotte, NC",
    eventTypes: [{ id: 3, name: "3rd F" }],
  } satisfies UpcomingInstance;

  beforeEach(() => {
    queryStates.clear();
    enabledCalls.length = 0;
    queryStates.set("locationWorkout", { data: locationWorkout([]) });
  });

  it.each([
    ["monthly", 1, "Monthly"],
    ["weekly", 2, "Every 2 weeks"],
  ] as const)(
    "does not render a moved %s parent at interval %i as weekly at its former pin",
    (recurrencePattern, recurrenceInterval, cadence) => {
      queryStates.set("locationWorkout", {
        data: locationWorkout([locationEvent()]),
      });
      queryStates.set("upcomingInstances", {
        data: [{ ...oneOff, locationId: 11, seriesId: 42, cadence }],
      });
      queryStates.set("eventById", {
        data: {
          event: {
            ...locationEvent({ id: 42, recurrencePattern, recurrenceInterval }),
            aos: [],
            eventTypes: [],
          },
        },
      });
      renderPanel(42);
      expect(warning()).toBeTruthy();
      expect(screen.queryByText("Add to calendar")).toBeNull();
    },
  );

  it("waits for a monthly link before declaring it unavailable", () => {
    queryStates.set("eventById", {
      data: {
        event: {
          ...locationEvent({ id: 42, recurrencePattern: "monthly" }),
          aos: [],
          eventTypes: [],
        },
      },
    });
    renderPanel(42);
    expect(warning()).toBeNull();
  });
  it("shows a note on a routine monthly date", () => {
    queryStates.set("upcomingInstances", {
      data: [
        {
          ...oneOff,
          seriesId: 42,
          cadence: "Monthly",
          seriesDescription: "Home",
          description: "Bring a ruck this month",
        },
      ],
    });
    renderPanel(-5);
    expect(screen.getByText("Bring a ruck this month")).toBeTruthy();
  });
  it("shares a home date by its stable series id", () => {
    const data = locationWorkout([]);
    if (!data.location) throw new Error("No location");
    data.location.datedSeries = [
      locationEvent({ id: 42, recurrencePattern: "monthly" }),
    ];
    queryStates.set("locationWorkout", { data });
    queryStates.set("upcomingInstances", {
      data: [{ ...oneOff, seriesId: 42, cadence: "Monthly" }],
    });
    renderPanel(-5);
    expect(useUpdateEventSearchParams).toHaveBeenLastCalledWith(10, 42);
  });
  it.each([null, 42])(
    "shows a dated monthly workout instead of a weekly slot for selection %s",
    (id) => {
      queryStates.set("upcomingInstances", {
        data: [
          {
            ...oneOff,
            seriesId: 42,
            cadence: "Monthly · 3rd Sunday",
            seriesDescription: "Meet at the gate",
          },
        ],
      });
      renderPanel(id);
      expect(screen.getAllByText("Meet at the gate")).toHaveLength(1);
      expect(screen.getByText("Monthly · 3rd Sunday")).toBeTruthy();
      expect(screen.getByText(/Sun May 17 ·/i)).toBeTruthy();
      expect(screen.queryByText(/special|upcoming change/i)).toBeNull();
    },
  );

  it("keeps the cancellation visible on a closed monthly date", () => {
    queryStates.set("upcomingInstances", {
      data: [
        {
          ...oneOff,
          seriesId: 42,
          cadence: "Monthly · 3rd Sunday",
          seriesException: "closed",
        },
      ],
    });
    renderPanel(null);
    expect(screen.getByText("Closed Sun May 17")).toBeTruthy();
    expect(screen.getByText("Sun May 17")).toBeTruthy();
    expect(screen.queryByText("Add to calendar")).toBeNull();
  });

  it("renders the instance when the sidebar chip supplies its negative id", () => {
    queryStates.set("upcomingInstances", { data: [oneOff] });

    renderPanel(-5);

    expect(warning()).toBeNull();
    expect(screen.getAllByText("Third F Gathering").length).toBeGreaterThan(0);
    expect(screen.getByText("Copy Link to Event")).toBeTruthy();
  });

  // A map pin click opens the panel with no event id; the default selection
  // can't come from the (empty) series list.
  it("selects the instance by default when no event id is provided", () => {
    queryStates.set("upcomingInstances", { data: [oneOff] });

    renderPanel(null);

    expect(warning()).toBeNull();
    expect(screen.getByText("Copy Link to Event")).toBeTruthy();
  });

  it("holds off warning while the instance list backing the default selection loads", () => {
    renderPanel(null);

    expect(warning()).toBeNull();
  });

  // Instances at one location can come from different orgs. The location-level
  // org fields only describe the soonest, so the panel must take the selected
  // instance's AO and region from its own `instanceOrgs` entry.
  describe("with workouts from different orgs", () => {
    const orgsFor = (
      instanceId: number,
      ao: string,
      region: string,
    ): InstanceOrgs => ({
      instanceId,
      parentId: instanceId * 100,
      parentLogo: null,
      parentName: ao,
      parentWebsite: `https://${ao.toLowerCase().replace(/ /g, "-")}.example`,
      parentEmail: null,
      parentPhone: null,
      parentTwitter: null,
      parentFacebook: null,
      parentInstagram: null,
      regionId: instanceId * 1000,
      regionName: region,
      regionLogo: null,
      regionWebsite: null,
      regionEmail: null,
      regionPhone: null,
      regionTwitter: null,
      regionFacebook: null,
      regionInstagram: null,
      regionType: "region",
    });
    const laterOneOff = {
      ...oneOff,
      id: 6,
      startDate: "2026-05-20",
      name: "Bravo Convergence",
      aoName: "Bravo AO",
    } satisfies UpcomingInstance;

    beforeEach(() => {
      queryStates.set("locationWorkout", {
        data: locationWorkout(
          [],
          [orgsFor(5, "Alpha AO", "Metro"), orgsFor(6, "Bravo AO", "Uptown")],
        ),
      });
      queryStates.set("upcomingInstances", { data: [oneOff, laterOneOff] });
    });

    const regionHeading = (region: string) =>
      screen.queryByText(`F3 ${region}`);
    const aoContactLink = (ao: string) =>
      document.querySelector(
        `a[href^="https://${ao.toLowerCase().replace(/ /g, "-")}.example"]`,
      );

    it("shows the later workout's own AO and region when it is selected", () => {
      renderPanel(-6);

      expect(screen.getByAltText("Logo for Bravo AO")).toBeTruthy();
      expect(regionHeading("Uptown")).toBeTruthy();
      expect(regionHeading("Metro")).toBeNull();
      expect(aoContactLink("Bravo AO")).toBeTruthy();
      expect(aoContactLink("Alpha AO")).toBeNull();
    });

    it("follows the selection when switching between the workouts' chips", () => {
      const { rerender } = renderPanel(-5);
      expect(screen.getByAltText("Logo for Alpha AO")).toBeTruthy();
      expect(regionHeading("Metro")).toBeTruthy();

      rerender(<WorkoutDetailsContent locationId={10} providedEventId={-6} />);
      expect(screen.getByAltText("Logo for Bravo AO")).toBeTruthy();
      expect(regionHeading("Uptown")).toBeTruthy();
      expect(aoContactLink("Bravo AO")).toBeTruthy();

      rerender(<WorkoutDetailsContent locationId={10} providedEventId={-5} />);
      expect(screen.getByAltText("Logo for Alpha AO")).toBeTruthy();
      expect(regionHeading("Metro")).toBeTruthy();
      expect(aoContactLink("Alpha AO")).toBeTruthy();
    });

    // The instance list arrives unordered; the default must still be the
    // soonest, matching the API's location-level fallback.
    it("defaults to the soonest workout regardless of list order", () => {
      queryStates.set("upcomingInstances", { data: [laterOneOff, oneOff] });

      renderPanel(null);

      expect(screen.getByAltText("Logo for Alpha AO")).toBeTruthy();
      expect(regionHeading("Metro")).toBeTruthy();
    });

    // Same day: the earlier start time wins even when it has the higher id,
    // so an id-only tie-break would pick the wrong workout.
    it("defaults to the earlier start time on the same day", () => {
      const later = { ...oneOff, id: 5, startTime: "0600" };
      const earlier = {
        ...laterOneOff,
        startDate: oneOff.startDate,
        startTime: "0500",
      };
      queryStates.set("upcomingInstances", { data: [later, earlier] });

      renderPanel(null);

      expect(screen.getByAltText("Logo for Bravo AO")).toBeTruthy();
      expect(regionHeading("Uptown")).toBeTruthy();
    });

    // Postgres ASC puts a null startTime last, like the API's ordering.
    it("ranks a workout with no start time last on the same day", () => {
      const untimed = { ...oneOff, id: 5, startTime: null };
      const timed = {
        ...laterOneOff,
        startDate: oneOff.startDate,
        startTime: "2300",
      };
      queryStates.set("upcomingInstances", { data: [untimed, timed] });

      renderPanel(null);

      expect(screen.getByAltText("Logo for Bravo AO")).toBeTruthy();
      expect(regionHeading("Uptown")).toBeTruthy();
    });

    // The cached instance list can be newer than locationWorkout. Showing no
    // AO or region beats showing another workout's contact links.
    it("shows no AO or region when the selected workout has no orgs entry", () => {
      queryStates.set("locationWorkout", {
        data: locationWorkout([], [orgsFor(5, "Alpha AO", "Metro")]),
      });

      renderPanel(-6);

      expect(screen.getAllByText("Bravo Convergence").length).toBeGreaterThan(
        0,
      );
      expect(screen.queryByAltText("Logo for Alpha AO")).toBeNull();
      expect(aoContactLink("Alpha AO")).toBeNull();
      expect(regionHeading("Metro")).toBeNull();
    });

    describe("at a location that also has a recurring workout", () => {
      const recurringOrgs = {
        ...orgsFor(1, "Alpha AO", "Metro"),
        // The location's AO is its recurring workout's (`locationEvent`).
        parentId: 5,
        parentName: "Alpha AO",
        regionName: "Metro",
        parentLogo: "https://alpha-ao.example/logo.png",
        parentEmail: "alpha@ao.example",
        regionLogo: "https://metro.example/logo.png",
        regionWebsite: "https://metro.example",
        regionEmail: "metro@region.example",
      };
      const oneOffOrgs = {
        ...orgsFor(6, "Bravo AO", "Uptown"),
        parentName: "Bravo AO",
        regionName: "Uptown",
        parentLogo: "https://bravo-ao.example/logo.png",
        parentEmail: "bravo@ao.example",
        regionLogo: "https://uptown.example/logo.png",
        regionWebsite: "https://uptown.example",
        regionEmail: "uptown@region.example",
      };
      const { instanceId: _recurringInstanceId, ...recurringLocationOrgs } =
        recurringOrgs;
      const recurringEventResponse: EventById = {
        event: {
          id: 1,
          name: "Monday Bootcamp",
          description: null,
          isActive: true,
          isPrivate: false,
          location: "Alpha AO",
          locationId: 10,
          startDate: null,
          endDate: null,
          dayOfWeek: "monday",
          startTime: "0530",
          endTime: "0615",
          email: null,
          highlight: false,
          created: "2026-01-01",
          meta: null,
          lastAnnualReview: null,
          aos: [{ aoId: 5, aoName: "Alpha AO" }],
          regions: [{ regionId: 2, regionName: "Metro" }],
          eventTypes: [{ eventTypeId: 1, eventTypeName: "Bootcamp" }],
          eventTagIds: [],
        },
      };
      const recurringException = {
        ...laterOneOff,
        seriesId: 1,
        name: "Monday Exception",
      } satisfies UpcomingInstance;

      beforeEach(() => {
        queryStates.set("locationWorkout", {
          data: locationWorkout(
            [locationEvent()],
            [{ ...oneOffOrgs, instanceId: 5 }, oneOffOrgs],
            recurringLocationOrgs,
          ),
        });
      });

      const expectOrgs = (
        selected: typeof oneOffOrgs,
        other: typeof oneOffOrgs,
      ) => {
        expect(
          screen
            .getByAltText(`Logo for ${selected.parentName}`)
            .getAttribute("src"),
        ).toBe(selected.parentLogo);
        expect(
          screen.getByAltText(selected.regionName).getAttribute("src"),
        ).toBe(selected.regionLogo);
        expect(regionHeading(selected.regionName)).toBeTruthy();
        expect(regionHeading(other.regionName)).toBeNull();
        for (const orgs of [selected, other]) {
          for (const href of [
            orgs.parentWebsite,
            orgs.regionWebsite,
            `mailto:${orgs.parentEmail}`,
            `mailto:${orgs.regionEmail}`,
          ]) {
            const link = document.querySelector(`a[href="${href}"]`);
            if (orgs === selected) expect(link).toBeTruthy();
            else expect(link).toBeNull();
          }
        }
      };

      it("uses the recurring workout's orgs for the default selection", () => {
        renderPanel(null);

        expectOrgs(recurringOrgs, oneOffOrgs);
      });

      it.each([
        { name: "empty", instanceOrgs: [] },
        {
          name: "missing the selected instance",
          instanceOrgs: [{ ...oneOffOrgs, instanceId: 5 }],
        },
      ])(
        "keeps recurring orgs for an exception when instance metadata is $name",
        ({ instanceOrgs }) => {
          queryStates.set("locationWorkout", {
            data: locationWorkout(
              [locationEvent()],
              instanceOrgs,
              recurringLocationOrgs,
            ),
          });
          queryStates.set("upcomingInstances", {
            data: [oneOff, recurringException],
          });
          queryStates.set("eventById", { data: recurringEventResponse });

          renderPanel(-6);

          expect(warning()).toBeNull();
          expectOrgs(recurringOrgs, oneOffOrgs);
          expect(screen.getByText("Copy Link to Event")).toBeTruthy();
        },
      );

      it("uses matching exception metadata before the recurring org fallback", () => {
        queryStates.set("upcomingInstances", {
          data: [oneOff, recurringException],
        });
        queryStates.set("eventById", { data: recurringEventResponse });

        renderPanel(-6);

        expect(warning()).toBeNull();
        expectOrgs(oneOffOrgs, recurringOrgs);
      });

      it.each([1, 7])(
        "rejects another location's instance even when its series id is %i",
        (seriesId) => {
          queryStates.set("upcomingInstances", {
            data: [oneOff, { ...laterOneOff, locationId: 20, seriesId }],
          });
          queryStates.set("eventById", { data: recurringEventResponse });

          renderPanel(-6);

          expect(warning()).toBeTruthy();
          expect(wasEverEnabled("eventById")).toBe(false);
          expect(screen.queryByText("Copy Link to Event")).toBeNull();
        },
      );

      it("switches AO, region, logos and contacts with the selected workout", () => {
        const { rerender } = renderPanel(-6);

        expectOrgs(oneOffOrgs, recurringOrgs);
        expect(screen.getByTestId("workout-1")).toBeTruthy();
        expect(screen.getByTestId("workout--6")).toBeTruthy();

        for (const providedEventId of [1, -6]) {
          rerender(
            <WorkoutDetailsContent
              locationId={10}
              providedEventId={providedEventId}
            />,
          );
          expectOrgs(
            providedEventId === 1 ? recurringOrgs : oneOffOrgs,
            providedEventId === 1 ? oneOffOrgs : recurringOrgs,
          );
        }
      });

      it("opens the selected workout's AO and region logos at full size", () => {
        const openModal = vi
          .spyOn(modal, "openModal")
          .mockImplementation(() => undefined);
        try {
          const { rerender } = renderPanel(-6);

          for (const [providedEventId, orgs] of [
            [-6, oneOffOrgs],
            [1, recurringOrgs],
          ] as const) {
            rerender(
              <WorkoutDetailsContent
                locationId={10}
                providedEventId={providedEventId}
              />,
            );
            fireEvent.click(
              screen.getByRole("button", {
                name: `Logo for ${orgs.parentName}`,
              }),
            );
            expect(openModal).toHaveBeenLastCalledWith(
              modal.ModalType.FULL_IMAGE,
              {
                title: `${orgs.parentName} logo`,
                src: orgs.parentLogo,
                fallbackSrc: "/f3_logo.png",
                alt: `Logo for ${orgs.parentName}`,
              },
            );

            fireEvent.click(
              screen.getByRole("button", { name: orgs.regionName }),
            );
            expect(openModal).toHaveBeenLastCalledWith(
              modal.ModalType.FULL_IMAGE,
              {
                title: orgs.regionName,
                src: orgs.regionLogo,
                fallbackSrc: "/f3_logo.png",
                alt: orgs.regionName,
              },
            );
          }
          expect(openModal).toHaveBeenCalledTimes(4);
        } finally {
          openModal.mockRestore();
        }
      });

      it.each([
        { kind: "one-off", seriesId: null, name: "empty", instanceOrgs: [] },
        {
          kind: "one-off",
          seriesId: null,
          name: "missing the selected instance",
          instanceOrgs: [{ ...oneOffOrgs, instanceId: 5 }],
        },
        { kind: "away", seriesId: 7, name: "empty", instanceOrgs: [] },
        {
          kind: "away",
          seriesId: 7,
          name: "missing the selected instance",
          instanceOrgs: [{ ...oneOffOrgs, instanceId: 5 }],
        },
      ])(
        "does not substitute recurring orgs for a $kind when instance metadata is $name",
        ({ instanceOrgs, seriesId }) => {
          queryStates.set("locationWorkout", {
            data: locationWorkout(
              [locationEvent()],
              instanceOrgs,
              recurringLocationOrgs,
            ),
          });
          queryStates.set("upcomingInstances", {
            data: [oneOff, { ...laterOneOff, seriesId }],
          });

          renderPanel(-6);

          expect(warning()).toBeNull();
          expect(screen.getByAltText("Logo for F3")).toBeTruthy();
          expect(regionHeading("Metro")).toBeNull();
          expect(screen.queryByAltText("Metro")).toBeNull();
          expect(aoContactLink("Alpha AO")).toBeNull();
          expect(
            document.querySelector('a[href="https://metro.example"]'),
          ).toBeNull();
        },
      );
    });
  });
});

describe("WorkoutDetailsContent panel content", () => {
  const urlCreate = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
  const urlRevoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
  const clipboardDescriptor = Object.getOwnPropertyDescriptor(
    navigator,
    "clipboard",
  );

  const restoreUrlAndClipboard = () => {
    if (urlCreate) Object.defineProperty(URL, "createObjectURL", urlCreate);
    else Reflect.deleteProperty(URL, "createObjectURL");
    if (urlRevoke) Object.defineProperty(URL, "revokeObjectURL", urlRevoke);
    else Reflect.deleteProperty(URL, "revokeObjectURL");
    if (clipboardDescriptor) {
      Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
    } else {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  };

  /** Replaces URL.createObjectURL without mutating the real URL. */
  const stubDownloadUrl = (
    createObjectURL: (blob: Blob) => string,
    revokeObjectURL: (url: string) => void,
  ) => {
    const RealURL = globalThis.URL;
    class DownloadURL extends RealURL {
      static override createObjectURL(blob: Blob) {
        return createObjectURL(blob);
      }

      static override revokeObjectURL(url: string) {
        revokeObjectURL(url);
      }
    }
    vi.stubGlobal("URL", DownloadURL);
  };

  beforeEach(() => {
    queryStates.clear();
    enabledCalls.length = 0;
    queryStates.set("upcomingInstances", { data: [] });
  });

  afterEach(() => {
    restoreUrlAndClipboard();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const roost = (id: number, dayOfWeek: "tuesday" | "thursday" | "saturday") =>
    locationEvent({
      id,
      name: "The Roost",
      dayOfWeek,
      startTime: "0515",
      endTime: "0600",
      aoName: "The Roost",
    });
  const havoc = locationEvent({
    id: 3,
    name: "Havoc",
    dayOfWeek: "saturday",
    startTime: "0600",
    endTime: "0700",
    aoName: "Havoc",
  });

  it("lists each workout here once, folding days, and marks the one on view", () => {
    queryStates.set("locationWorkout", {
      data: locationWorkout([roost(1, "tuesday"), roost(2, "thursday"), havoc]),
    });

    renderPanel(2);

    expect(screen.getByText("2 workouts at this location")).toBeTruthy();
    const viewing = screen.getByTestId("workout-1");
    expect(viewing.getAttribute("aria-current")).toBe("true");
    expect(viewing.textContent).toContain("Tuesday / Thursday · 5:15–6:00 AM");
    expect(viewing.textContent).toContain("Bootcamp · 45 min");
    expect(viewing.textContent).toContain("Viewing");
    expect(
      screen.getByTestId("workout-3").getAttribute("aria-current"),
    ).toBeNull();
    expect(screen.getByText("TUE / THU · 5:15–6:00 AM")).toBeTruthy();
  });

  const roostDate = (
    overrides: Partial<UpcomingInstance>,
  ): UpcomingInstance => ({
    id: 50,
    seriesId: 2,
    locationId: 10,
    startDate: "2026-11-26",
    startTime: "0515",
    endTime: "0600",
    seriesException: "closed",
    highlight: false,
    description: null,
    name: "The Roost",
    lat: 35.5,
    lon: -80.5,
    aoName: "The Roost",
    aoLogo: null,
    locationAddress: "123 Main St",
    locationAddress2: null,
    locationCity: "Charlotte",
    locationState: "NC",
    locationCountry: "US",
    fullAddress: "123 Main St, Charlotte, NC",
    eventTypes: [{ id: 1, name: "Bootcamp" }],
    ...overrides,
  });

  it("shows a schedule change on any day folded into the workout on view", () => {
    queryStates.set("locationWorkout", {
      data: locationWorkout([roost(1, "tuesday"), roost(2, "thursday")]),
    });
    queryStates.set("upcomingInstances", { data: [roostDate({})] });

    // Tuesday is selected; the closure is Thursday's.
    renderPanel(1);

    expect(screen.getByText("Closed Thu Nov 26")).toBeTruthy();
    expect(screen.getByText("1 upcoming change")).toBeTruthy();
  });

  it("dates a closure on another workout's card, not a bare Closed", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-18T12:00:00"));
    queryStates.set("locationWorkout", {
      data: locationWorkout([roost(1, "tuesday"), havoc]),
    });
    // Havoc is closed on one Saturday and meets the rest.
    queryStates.set("upcomingInstances", {
      data: [
        roostDate({
          id: 60,
          seriesId: 3,
          startDate: "2026-11-21",
          startTime: "0600",
          endTime: "0700",
          name: "Havoc",
        }),
      ],
    });

    renderPanel(1);

    const card = screen.getByTestId("workout-3");
    expect(card.textContent).toContain("Closed Sat Nov 21");
    expect(card.textContent).not.toMatch(/Closed$/);
    expect(screen.getByTestId("workout-1").textContent).not.toContain("Closed");
  });

  it("names the closure its bar shows, not an earlier time change", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-18T12:00:00"));
    queryStates.set("locationWorkout", {
      data: locationWorkout([roost(1, "tuesday"), roost(2, "thursday"), havoc]),
    });
    // Tuesday moves to 6:00 on the 24th; Thursday is closed on the 26th.
    queryStates.set("upcomingInstances", {
      data: [
        roostDate({
          id: 61,
          seriesId: 1,
          startDate: "2026-11-24",
          startTime: "0600",
          seriesException: "different-time",
        }),
        roostDate({}),
      ],
    });

    renderPanel(3);

    const card = screen.getByTestId("workout-1");
    expect(card.textContent).toContain("Closed Thu Nov 26");
    expect(card.textContent).not.toContain("Tue Nov 24");
  });

  it("switches the panel to another workout here when it is picked", () => {
    queryStates.set("locationWorkout", {
      data: locationWorkout([roost(1, "tuesday"), havoc]),
    });
    const select = vi
      .spyOn(selectedItem, "setSelectedItem")
      .mockImplementation(() => undefined);
    try {
      renderPanel(1);
      fireEvent.click(screen.getByTestId("workout-3"));
      expect(select).toHaveBeenCalledWith({
        locationId: 10,
        eventId: 3,
        showPanel: true,
      });
    } finally {
      select.mockRestore();
    }
  });

  it("links an AO page only when the AO has a website", () => {
    queryStates.set("locationWorkout", {
      data: locationWorkout([locationEvent()]),
    });
    const { unmount } = renderPanel(1);
    expect(screen.queryByRole("link", { name: /alpha ao page/i })).toBeNull();
    unmount();

    queryStates.set("locationWorkout", {
      data: locationWorkout([locationEvent()], [], {
        parentWebsite: "alpha.example",
      }),
    });
    renderPanel(1);
    expect(
      screen.getByRole("link", { name: /alpha ao page/i }).getAttribute("href"),
    ).toBe("https://alpha.example/");
  });

  describe("at a location shared by two AOs", () => {
    // The location's AO fields come from whichever workout the API joined
    // first: Alpha's here.
    const shared = (bravoWebsite: string | null) =>
      locationWorkout(
        [
          locationEvent(),
          locationEvent({
            id: 2,
            name: "Bravo Run",
            dayOfWeek: "wednesday",
            aoId: 6,
            aoName: "Bravo AO",
            aoLogo: "https://img.example/bravo.png",
            aoWebsite: bravoWebsite,
          }),
        ],
        [],
        {
          parentWebsite: "alpha.example",
          parentEmail: "alpha@example.com",
          parentLogo: "https://img.example/alpha.png",
        },
      );

    it("heads another AO's workout with that AO, not the location's first", () => {
      queryStates.set("locationWorkout", { data: shared(null) });
      renderPanel(2);
      expect(
        screen.getByRole("heading", { level: 2, name: "Bravo AO" }),
      ).toBeTruthy();
      expect(
        screen.getByAltText("Logo for Bravo AO").getAttribute("src"),
      ).toContain("bravo.png");
      // Alpha's website and contacts aren't Bravo's.
      expect(screen.queryByRole("link", { name: /ao page/i })).toBeNull();
      expect(screen.queryByText(/^Contact /)).toBeNull();
    });

    it("links the selected AO's own website", () => {
      queryStates.set("locationWorkout", { data: shared("bravo.example") });
      renderPanel(2);
      expect(
        screen
          .getByRole("link", { name: /bravo ao page/i })
          .getAttribute("href"),
      ).toBe("https://bravo.example/");
    });

    it("keeps the location's AO fields for that AO's own workout", () => {
      queryStates.set("locationWorkout", { data: shared(null) });
      renderPanel(1);
      expect(
        screen.getByRole("heading", { level: 2, name: "Alpha AO" }),
      ).toBeTruthy();
      expect(
        screen
          .getByRole("link", { name: /alpha ao page/i })
          .getAttribute("href"),
      ).toBe("https://alpha.example/");
      expect(screen.getByText("Contact Alpha AO")).toBeTruthy();
    });
  });

  it("points first-timers at f3nation.com's what-to-expect page", () => {
    queryStates.set("locationWorkout", {
      data: locationWorkout([locationEvent()]),
    });
    renderPanel(1);
    expect(screen.getByText("First time? Just show up.")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: /what to expect/i })
        .getAttribute("href"),
    ).toBe("https://f3nation.com/what-to-expect");
  });

  it("downloads a weekly calendar file for the workout", async () => {
    queryStates.set("locationWorkout", {
      data: locationWorkout([roost(1, "tuesday"), roost(2, "thursday")]),
    });
    const blobs: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return "blob:ics";
    });
    const revokeObjectURL = vi.fn();
    stubDownloadUrl(createObjectURL, revokeObjectURL);
    const attachedOnClick: boolean[] = [];
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        attachedOnClick.push(this.isConnected);
      });
    try {
      renderPanel(1);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      fireEvent.click(screen.getByRole("button", { name: "Add to calendar" }));

      expect(click).toHaveBeenCalledOnce();
      // Safari and Firefox ignore clicks on a detached link.
      expect(attachedOnClick).toEqual([true]);
      const ics = await blobs[0]?.text();
      expect(ics).toContain("RRULE:FREQ=WEEKLY;BYDAY=TU,TH");
      expect(ics).toContain("SUMMARY:The Roost");
      // Revoking right away can cancel the download; it happens later.
      expect(revokeObjectURL).not.toHaveBeenCalled();
      vi.advanceTimersByTime(40_000);
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:ics");
    } finally {
      vi.useRealTimers();
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  /** Clicks Add to calendar on 2026-11-18 and returns the file's lines. */
  const downloadedIcs = async () => {
    const blobs: Blob[] = [];
    stubDownloadUrl((blob) => {
      blobs.push(blob);
      return "blob:ics";
    }, vi.fn());
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date("2026-11-18T12:00:00"));
    try {
      fireEvent.click(screen.getByRole("button", { name: "Add to calendar" }));
      return ((await blobs[0]?.text()) ?? "").trimEnd().split("\r\n");
    } finally {
      vi.useRealTimers();
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  };

  it("puts every schedule of the workout and its known changes in the file", async () => {
    queryStates.set("locationWorkout", {
      data: locationWorkout([
        roost(1, "tuesday"),
        roost(2, "thursday"),
        { ...roost(3, "saturday"), startTime: "0630", endTime: "0730" },
      ]),
    });
    queryStates.set("upcomingInstances", {
      data: [
        roostDate({}),
        roostDate({
          id: 51,
          seriesId: 3,
          startDate: "2026-11-28",
          startTime: "0700",
          endTime: "0800",
          seriesException: "different-time",
        }),
      ],
    });
    renderPanel(1);

    const ics = await downloadedIcs();

    expect(ics).toContain("RRULE:FREQ=WEEKLY;BYDAY=TU,TH");
    expect(ics).toContain("RRULE:FREQ=WEEKLY;BYDAY=SA");
    // Thursday Nov 26 is closed; Saturday Nov 28 moves to 7:00.
    expect(ics).toContain("EXDATE:20261126T051500");
    expect(ics).toContain("RECURRENCE-ID:20261128T063000");
    expect(ics).toContain("DTSTART:20261128T070000");
  });

  it("puts dates held elsewhere and dates with a note in the file", async () => {
    queryStates.set("locationWorkout", {
      data: locationWorkout([roost(1, "tuesday"), roost(2, "thursday")]),
    });
    queryStates.set("upcomingInstances", {
      data: [
        // Tuesday Nov 24 meets at another location.
        roostDate({
          id: 52,
          seriesId: 1,
          startDate: "2026-11-24",
          seriesException: null,
          locationId: 20,
          fullAddress: "9 Elm St, Charlotte, NC",
        }),
        roostDate({
          id: 53,
          startDate: "2026-12-03",
          seriesException: "miscellaneous",
          description: "Bring a ruck",
        }),
      ],
    });
    renderPanel(1);

    const ics = await downloadedIcs();

    expect(ics).toContain("RECURRENCE-ID:20261124T051500");
    expect(ics).toContain("LOCATION:9 Elm St\\, Charlotte\\, NC");
    expect(ics).toContain("RECURRENCE-ID:20261203T051500");
    expect(ics.some((l) => l.startsWith("DESCRIPTION:Bring a ruck\\n"))).toBe(
      true,
    );
  });

  const roostThursdaySeries: EventById = {
    event: {
      id: 2,
      name: "The Roost",
      description: null,
      isActive: true,
      isPrivate: false,
      location: "The Roost",
      locationId: 10,
      startDate: null,
      endDate: null,
      dayOfWeek: "thursday",
      startTime: "0515",
      endTime: "0600",
      email: null,
      highlight: false,
      created: "2026-01-01",
      meta: null,
      lastAnnualReview: null,
      aos: [{ aoId: 5, aoName: "The Roost" }],
      regions: [{ regionId: 2, regionName: "Metro" }],
      eventTypes: [{ eventTypeId: 1, eventTypeName: "Bootcamp" }],
      eventTagIds: [],
    },
  };

  it("downloads a selected date as that one date at its own time", async () => {
    queryStates.set("locationWorkout", {
      data: locationWorkout([roost(1, "tuesday"), roost(2, "thursday")]),
    });
    queryStates.set("upcomingInstances", {
      data: [
        roostDate({
          startTime: "0600",
          endTime: "0645",
          seriesException: "different-time",
        }),
      ],
    });
    queryStates.set("eventById", { data: roostThursdaySeries });
    renderPanel(-50);

    const ics = await downloadedIcs();

    expect(ics).toContain("DTSTART:20261126T060000");
    expect(ics).toContain("DTEND:20261126T064500");
    expect(ics.some((l) => l.startsWith("RRULE"))).toBe(false);
    // The link opens that date, not its series.
    expect(ics.find((l) => l.startsWith("URL:"))).toMatch(
      /\?locationId=10&eventId=-50$/,
    );
  });

  it("shows an end date only on the schedule that has one", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-18T15:00:00Z"));
    queryStates.set("locationWorkout", {
      data: locationWorkout([
        roost(1, "tuesday"),
        roost(2, "thursday"),
        { ...roost(4, "saturday"), endDate: "2026-12-15" },
      ]),
    });
    try {
      renderPanel(1);
      const label = screen.getByText("Through Dec 15, 2026");
      expect(label.previousElementSibling?.textContent).toContain("SA");
      expect(screen.getAllByText("Through Dec 15, 2026")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves a different workout, another AO and a one-off out of the calendar file", async () => {
    queryStates.set("locationWorkout", {
      data: locationWorkout([
        roost(1, "tuesday"),
        roost(2, "thursday"),
        { ...roost(4, "saturday"), startTime: "0630", endTime: "0730" },
        locationEvent({
          id: 5,
          name: "Havoc",
          dayOfWeek: "monday",
          aoName: "The Roost",
          startTime: "0515",
          endTime: "0600",
        }),
        locationEvent({
          id: 6,
          name: "The Roost",
          dayOfWeek: "wednesday",
          aoName: "Other AO",
          startTime: "0515",
          endTime: "0600",
        }),
        locationEvent({
          id: -7,
          name: "The Roost",
          dayOfWeek: "friday",
          aoName: "The Roost",
          startTime: "0515",
          endTime: "0600",
        }),
      ]),
    });
    renderPanel(1);
    const ics = await downloadedIcs();
    expect(ics.filter((line) => line.startsWith("RRULE"))).toEqual([
      "RRULE:FREQ=WEEKLY;BYDAY=TU,TH",
      "RRULE:FREQ=WEEKLY;BYDAY=SA",
    ]);
    expect(ics.join("\n")).not.toContain("Havoc");
    expect(screen.getByText("TUE / THU · 5:15–6:00 AM")).toBeTruthy();
    expect(screen.getByText("SAT · 6:30–7:30 AM")).toBeTruthy();
    expect(screen.queryByText("MON · 5:15–6:00 AM")).toBeNull();
    expect(screen.queryByText("WED · 5:15–6:00 AM")).toBeNull();
    expect(screen.queryByText("FRI · 5:15–6:00 AM")).toBeNull();
  });

  it("hides Add to calendar while schedule changes are still loading", () => {
    queryStates.set("upcomingInstances", {});
    queryStates.set("locationWorkout", {
      data: locationWorkout([roost(1, "tuesday")]),
    });
    renderPanel(1);

    expect(
      screen.queryByRole("button", { name: "Add to calendar" }),
    ).toBeNull();
    expect(screen.getByText("Copy Link to Event")).toBeTruthy();
  });

  it("hides Add to calendar for a monthly series with no start date", () => {
    queryStates.set("locationWorkout", {
      data: locationWorkout([
        locationEvent({
          id: 1,
          name: "The Roost",
          dayOfWeek: "saturday",
          startTime: "0630",
          endTime: "0730",
          aoName: "The Roost",
          startDate: null,
          recurrencePattern: "monthly",
          indexWithinInterval: 1,
        }),
      ]),
    });
    renderPanel(1);

    expect(
      screen.queryByRole("button", { name: "Add to calendar" }),
    ).toBeNull();
  });

  it.each([
    ["closed", "0515", "5:15AM"],
    ["different-time", "0715", "7:15AM"],
    ["different-time", "0515", "5:15AM"],
  ] as const)(
    "shows a later %s date at %s and adjusts the biweekly download",
    async (seriesException, startTime, displayTime) => {
      const data = locationWorkout([]);
      if (!data.location) throw new Error("Missing fixture");
      data.location.datedSeries = [
        {
          ...roost(2, "thursday"),
          startDate: "2026-12-31",
          recurrencePattern: "weekly",
          recurrenceInterval: 2,
        },
      ];
      data.location.datedChanges = [
        {
          ...roostDate({
            id: 51,
            startDate: "2027-01-14",
            seriesException,
            startTime,
            endTime: "0800",
            description: seriesException === "closed" ? "Park closed" : null,
          }),
          seriesId: 2,
          movedTo: null,
        },
      ];
      queryStates.set("locationWorkout", { data });
      queryStates.set("upcomingInstances", {
        data: [
          roostDate({
            cadence: "Every 2 weeks",
            seriesException: null,
            startDate: "2026-12-31",
          }),
        ],
      });
      renderPanel(-50);
      const ics = await downloadedIcs();
      if (seriesException === "closed") {
        expect(ics).toContain("EXDATE:20270114T051500");
        expect(screen.getByText("Park closed")).toBeInTheDocument();
      } else {
        expect(ics).toContain("RECURRENCE-ID:20270114T051500");
        expect(ics).toContain(`DTSTART:20270114T${startTime}00`);
        expect(ics).toContain("DTEND:20270114T080000");
        expect(screen.getByRole("alert")).toHaveTextContent(
          `${displayTime}–8:00AM`,
        );
        expect(screen.getByText("Different time")).toBeInTheDocument();
      }
      expect(screen.getByText(/1\/14/)).toBeInTheDocument();
    },
  );

  it("shows the destination of a later move without a note", () => {
    const data = locationWorkout([]);
    if (!data.location) throw new Error("Missing fixture");
    data.location.datedChanges = [
      {
        ...roostDate({
          id: 52,
          startDate: "2027-01-14",
          locationId: 13,
          seriesException: null,
        }),
        seriesId: 2,
        movedTo: "42 Trail Road",
      },
    ];
    queryStates.set("locationWorkout", { data });
    queryStates.set("upcomingInstances", {
      data: [
        roostDate({
          cadence: "Every 2 weeks",
          seriesException: null,
          startDate: "2026-12-31",
        }),
      ],
    });
    renderPanel(-50);
    expect(screen.getByText("Moved")).toBeInTheDocument();
    expect(screen.getByText(/42 Trail Road/)).toBeInTheDocument();
  });

  it("copies the series and starts its repeat rule on the first visible home date", async () => {
    const data = locationWorkout([]);
    if (!data.location) throw new Error("Missing fixture");
    data.location.datedSeries = [
      {
        ...roost(2, "thursday"),
        startDate: "2026-10-22",
        recurrencePattern: "monthly",
        recurrenceInterval: 1,
        indexWithinInterval: 4,
      },
    ];
    queryStates.set("locationWorkout", { data });
    queryStates.set("upcomingInstances", {
      data: [
        roostDate({
          cadence: "Monthly",
          seriesException: null,
          startDate: "2026-12-24",
        }),
      ],
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    renderPanel(-50);
    fireEvent.click(screen.getByText("Copy Link to Event"));
    expect(writeText).toHaveBeenCalledWith(
      expect.stringMatching(/locationId=10&eventId=2$/),
    );
    const ics = await downloadedIcs();
    expect(ics).toContain("RRULE:FREQ=MONTHLY;BYDAY=4TH");
    expect(ics).toContain("DTSTART:20261224T051500");
  });
  it("does not offer an empty repeating download when the parent has no time", () => {
    const data = locationWorkout([]);
    if (!data.location) throw new Error("Missing fixture");
    data.location.datedSeries = [
      {
        ...roost(2, "thursday"),
        startTime: null,
        startDate: "2026-10-22",
        recurrencePattern: "monthly",
        recurrenceInterval: 1,
        indexWithinInterval: 4,
      },
    ];
    queryStates.set("locationWorkout", { data });
    queryStates.set("upcomingInstances", {
      data: [roostDate({ cadence: "Monthly", seriesException: null })],
    });
    renderPanel(-50);
    expect(
      screen.queryByRole("button", { name: "Add to calendar" }),
    ).toBeNull();
  });
  it("starts a first-Saturday download on the next first Saturday", async () => {
    queryStates.set("locationWorkout", {
      data: locationWorkout([
        locationEvent({
          id: 1,
          name: "The Roost",
          dayOfWeek: "saturday",
          startTime: "0630",
          endTime: "0730",
          aoName: "The Roost",
          startDate: "2026-11-07",
          recurrencePattern: "monthly",
          recurrenceInterval: 1,
          indexWithinInterval: 1,
        }),
      ]),
    });
    renderPanel(1);

    const ics = await downloadedIcs();

    expect(ics).toContain("RRULE:FREQ=MONTHLY;BYDAY=1SA");
    expect(ics).toContain("DTSTART:20261205T063000");
    expect(ics.some((line) => line.startsWith("DTSTART:20261121"))).toBe(false);
  });

  it("starts a biweekly download on the series' own Tuesday", async () => {
    queryStates.set("locationWorkout", {
      data: locationWorkout([
        locationEvent({
          id: 1,
          name: "The Roost",
          dayOfWeek: "tuesday",
          startTime: "0515",
          endTime: "0600",
          aoName: "The Roost",
          startDate: "2026-11-03",
          recurrencePattern: "weekly",
          recurrenceInterval: 2,
        }),
      ]),
    });
    renderPanel(1);

    const ics = await downloadedIcs();

    // downloadedIcs pins today to 2026-11-18. Nov 24 is the skipped week.
    expect(ics).toContain("RRULE:FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=TU");
    expect(ics).toContain("DTSTART:20261201T051500");
    expect(ics.some((line) => line.startsWith("DTSTART:20261124"))).toBe(false);
  });

  it("hides Add to calendar when a first-Saturday series has no dates left", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T15:00:00Z"));
    queryStates.set("upcomingInstances", { data: [] });
    queryStates.set("locationWorkout", {
      data: locationWorkout([
        locationEvent({
          id: 1,
          name: "The Roost",
          dayOfWeek: "saturday",
          startTime: "0630",
          endTime: "0730",
          aoName: "The Roost",
          startDate: "2026-11-07",
          endDate: "2026-12-20",
          recurrencePattern: "monthly",
          recurrenceInterval: 1,
          indexWithinInterval: 1,
        }),
      ]),
    });
    try {
      renderPanel(1);
      expect(
        screen.queryByRole("button", { name: "Add to calendar" }),
      ).toBeNull();
      expect(screen.getByText("Copy Link to Event")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("still offers a calendar when one banner series has ended and another meets", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T15:00:00Z"));
    queryStates.set("upcomingInstances", { data: [] });
    queryStates.set("locationWorkout", {
      data: locationWorkout([
        locationEvent({
          id: 1,
          name: "The Roost",
          dayOfWeek: "saturday",
          startTime: "0630",
          endTime: "0730",
          aoName: "The Roost",
          startDate: "2026-11-07",
          endDate: "2026-12-20",
          recurrencePattern: "monthly",
          recurrenceInterval: 1,
          indexWithinInterval: 1,
        }),
        locationEvent({
          id: 2,
          name: "The Roost",
          dayOfWeek: "tuesday",
          startTime: "0515",
          endTime: "0600",
          aoName: "The Roost",
          startDate: "2026-11-03",
          recurrencePattern: "weekly",
          recurrenceInterval: 1,
        }),
      ]),
    });
    const blobs: Blob[] = [];
    stubDownloadUrl((blob) => {
      blobs.push(blob);
      return "blob:ics";
    }, vi.fn());
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    try {
      renderPanel(2);
      fireEvent.click(screen.getByRole("button", { name: "Add to calendar" }));
      const ics = (await blobs[0]?.text()) ?? "";
      expect(ics).toContain("RRULE:FREQ=WEEKLY;BYDAY=TU");
      expect(ics).not.toContain("FREQ=MONTHLY");
    } finally {
      vi.useRealTimers();
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("downloads a moved meeting after the series has no dates left", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T15:00:00Z"));
    queryStates.set("upcomingInstances", {
      data: [
        roostDate({
          id: 80,
          seriesId: 1,
          startDate: "2026-12-13",
          startTime: "0700",
          endTime: "0800",
          seriesException: "different-time",
          locationId: 99,
          fullAddress: "The Gym",
        }),
      ],
    });
    queryStates.set("locationWorkout", {
      data: locationWorkout([
        locationEvent({
          id: 1,
          name: "The Roost",
          dayOfWeek: "saturday",
          startTime: "0630",
          endTime: "0730",
          aoName: "The Roost",
          startDate: "2026-11-07",
          endDate: "2026-12-20",
          recurrencePattern: "monthly",
          recurrenceInterval: 1,
          indexWithinInterval: 1,
        }),
      ]),
    });
    const blobs: Blob[] = [];
    stubDownloadUrl((blob) => {
      blobs.push(blob);
      return "blob:ics";
    }, vi.fn());
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    try {
      renderPanel(1);
      fireEvent.click(screen.getByRole("button", { name: "Add to calendar" }));
      const ics = (await blobs[0]?.text()) ?? "";
      expect(ics).toContain("DTSTART:20261213T070000");
      expect(ics).not.toContain("RRULE:");
      expect(ics).not.toContain("DTSTART:20261212");
    } finally {
      vi.useRealTimers();
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("offers no calendar file for a selected date that is closed", () => {
    queryStates.set("locationWorkout", {
      data: locationWorkout([roost(1, "tuesday"), roost(2, "thursday")]),
    });
    queryStates.set("upcomingInstances", { data: [roostDate({})] });
    queryStates.set("eventById", { data: roostThursdaySeries });
    renderPanel(-50);

    expect(screen.getByText("Copy Link to Event")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Add to calendar" }),
    ).toBeNull();
  });

  it("copies a link to the selected date, not its series", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    queryStates.set("locationWorkout", {
      data: locationWorkout([roost(1, "tuesday"), roost(2, "thursday")]),
    });
    queryStates.set("upcomingInstances", {
      data: [
        roostDate({
          startTime: "0600",
          endTime: "0645",
          seriesException: "different-time",
        }),
      ],
    });
    queryStates.set("eventById", { data: roostThursdaySeries });
    renderPanel(-50);

    fireEvent.click(screen.getByText("Copy Link to Event"));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));

    expect(writeText.mock.calls[0]?.[0]).toMatch(
      /\?locationId=10&eventId=-50$/,
    );
  });
});

describe("createWorkoutEventFromInstance", () => {
  it("maps an upcoming instance into a selectable workout-details event", () => {
    const instance: UpcomingInstance = {
      id: 42,
      seriesId: null,
      locationId: 10,
      startDate: "2026-05-16",
      startTime: "0630",
      endTime: "0730",
      seriesException: null,
      highlight: true,
      description: null,
      name: "Roving Saturday Beatdown",
      lat: 35.5,
      lon: -80.5,
      aoName: "Alpha AO",
      aoLogo: "alpha.png",
      locationAddress: "123 Main St",
      locationAddress2: null,
      locationCity: "Charlotte",
      locationState: "NC",
      locationCountry: "US",
      fullAddress: "123 Main St, Charlotte, NC",
      eventTypes: [{ id: 1, name: "Bootcamp" }],
    };

    expect(createWorkoutEventFromInstance(instance)).toEqual(
      expect.objectContaining({
        id: -42,
        name: "Roving Saturday Beatdown",
        dayOfWeek: "saturday",
        startTime: "0630",
        endTime: "0730",
        aoName: "Alpha AO",
        aoLogo: "alpha.png",
        eventTypes: [{ id: 1, name: "Bootcamp" }],
      }),
    );
  });

  it("uses a one-off's description as its Notes, but not a series date's", () => {
    const base: UpcomingInstance = {
      id: 43,
      seriesId: null,
      locationId: 10,
      startDate: "2026-11-26",
      startTime: "0700",
      endTime: "0800",
      seriesException: null,
      highlight: false,
      name: "Thanksgiving Turkey Bowl",
      description: "Annual Turkey Bowl",
      lat: 35.5,
      lon: -80.5,
      aoName: "Alpha AO",
      aoLogo: null,
      locationAddress: null,
      locationAddress2: null,
      locationCity: null,
      locationState: null,
      locationCountry: null,
      fullAddress: null,
      eventTypes: [],
    };

    expect(createWorkoutEventFromInstance(base).description).toBe(
      "Annual Turkey Bowl",
    );
    // A series date's note belongs beside its change in the updates callout.
    expect(
      createWorkoutEventFromInstance({ ...base, seriesId: 9 }).description,
    ).toBeNull();
  });
});
