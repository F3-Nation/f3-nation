import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SparseF3Marker } from "~/utils/types";

const h = vi.hoisted(() => ({
  calls: [] as {
    input: string;
    cb: (results: unknown[]) => void;
    cleanup: ReturnType<typeof vi.fn>;
  }[],
  queryData: { regions: undefined as unknown[] | undefined },
  markers: { value: [] as SparseF3Marker[] },
}));

vi.mock("~/utils/place-autocomplete", () => ({
  debouncedPlacesAutocomplete: (
    input: string,
    _center: unknown,
    _zoom: unknown,
    cb: (results: unknown[]) => void,
  ) => {
    const cleanup = vi.fn();
    h.calls.push({ input, cb, cleanup });
    return cleanup;
  },
}));

vi.mock("~/orpc/react", () => ({
  orpc: new Proxy(
    {},
    {
      get: function get(): unknown {
        return new Proxy(() => ({}), { get });
      },
    },
  ),
  useQuery: () => ({
    data: { regionsWithLocation: h.queryData.regions, lookup: undefined },
  }),
}));

vi.mock("~/orpc/query-client", () => ({
  MAP_DATASET_STALE_TIME_MS: 0,
}));

vi.mock("~/app/_components/map/filtered-map-results-provider", () => ({
  useFilteredMapResults: () => ({
    filteredLocationMarkers: h.markers.value,
  }),
}));

vi.mock("~/utils/hooks/use-is-mobile-width", () => ({
  useIsMobileWidth: () => ({ isMobileWidth: false }),
}));

vi.mock("~/utils/on-click-place-row-map", () => ({
  onClickPlaceRowMap: vi.fn(),
}));

vi.mock("~/utils/store/map", () => ({
  mapStore: {
    get: (key: string) => (key === "zoom" ? 10 : { lat: 0, lng: 0 }),
  },
}));

import { MapSearchBox } from "~/app/_components/map/map-searchbox-desktop";
import { MapSearchBoxMobile } from "~/app/_components/map/map-searchbox-mobile";
import {
  TextSearchResultsProvider,
  useTextSearchResults,
} from "~/app/_components/map/search-results-provider";
import { searchStore } from "~/utils/store/search";

const place = (id: string) => ({
  placePrediction: {
    placeId: id,
    structuredFormat: { mainText: { text: id } },
  },
});

const type = (text: string) => {
  act(() => searchStore.setState({ text }));
};

const keys = (testId: string) => screen.getByTestId(testId).textContent;

const Probe = () => {
  const { f3RegionResults, f3LocationResults, geoResults, combinedResults } =
    useTextSearchResults();

  return (
    <>
      <div data-testid="regions">
        {f3RegionResults.map((result) => result.key).join(",")}
      </div>
      <div data-testid="locations">
        {f3LocationResults.map((result) => result.key).join(",")}
      </div>
      <div data-testid="geo">
        {geoResults.map((result) => result.key).join(",")}
      </div>
      <div data-testid="combined">
        {combinedResults.map((result) => result.key).join(",")}
      </div>
    </>
  );
};

const renderProvider = () =>
  render(
    <TextSearchResultsProvider>
      <Probe />
    </TextSearchResultsProvider>,
  );

afterEach(() => {
  act(() => searchStore.setState({ text: "" }));
  h.calls.length = 0;
  h.queryData.regions = undefined;
  h.markers.value = [];
  vi.clearAllMocks();
});

describe("TextSearchResultsProvider", () => {
  it("clears geo and combined results when the query changes", () => {
    renderProvider();

    type("abc");
    const abcCall = h.calls.find((call) => call.input === "abc");
    expect(abcCall).toBeDefined();
    act(() => abcCall?.cb([place("p1")]));
    expect(keys("geo")).toBe("geo-p1");

    type("abcd");
    expect(keys("geo")).toBe("");
    expect(keys("combined")).toBe("");
  });

  it("ignores stale autocomplete responses", () => {
    renderProvider();

    type("abc");
    type("abcd");

    const abcCall = h.calls.find((call) => call.input === "abc");
    const abcdCall = h.calls.find((call) => call.input === "abcd");
    expect(abcCall).toBeDefined();
    expect(abcdCall).toBeDefined();

    act(() => abcdCall?.cb([place("p2")]));
    act(() => abcCall?.cb([place("p1")]));

    expect(keys("geo")).toBe("geo-p2");
    expect(abcCall?.cleanup).toHaveBeenCalledTimes(1);
  });

  it("shows all result kinds at three characters and none below the threshold", () => {
    h.queryData.regions = [
      { id: 1, name: "Dark Region", lat: 1, lon: 1, logo: null, locationId: 1 },
    ];
    h.markers.value = [
      {
        id: 2,
        lat: 1,
        lon: 1,
        logo: null,
        aoName: "The Dark Tower",
        fullAddress: "x",
        events: [
          {
            id: 2,
            name: "Dark Tower Bootcamp",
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
      },
    ];
    renderProvider();

    type("dark");
    const darkCall = h.calls.find((call) => call.input === "dark");
    expect(darkCall).toBeDefined();
    act(() => darkCall?.cb([place("p1")]));

    for (const testId of ["regions", "locations", "geo", "combined"]) {
      expect(keys(testId)).not.toBe("");
    }

    h.calls.length = 0;
    type("da");
    for (const testId of ["regions", "locations", "geo", "combined"]) {
      expect(keys(testId)).toBe("");
    }
    expect(h.calls.some((call) => call.input === "da")).toBe(false);
  });
});

describe("search box place lookups", () => {
  const renderBox = (box: React.ReactNode) =>
    render(<TextSearchResultsProvider>{box}</TextSearchResultsProvider>);
  const typeInBox = (value: string) => {
    const input = screen.getByRole("textbox");
    act(() => input.focus());
    fireEvent.change(input, { target: { value } });
  };
  const answer = (input: string, results = [place("p1")]) => {
    const call = h.calls.filter((item) => item.input === input).at(-1);
    if (!call) throw new Error(`No place lookup for "${input}"`);
    act(() => call.cb(results));
  };

  it("spins on desktop only until places for the current text arrive", () => {
    renderBox(<MapSearchBox />);
    expect(screen.queryByRole("status")).toBeNull();

    typeInBox("ab");
    expect(screen.queryByRole("status")).toBeNull();

    typeInBox("abc");
    expect(screen.getByRole("status")).toBeInTheDocument();

    typeInBox("abcd");
    answer("abc");
    expect(screen.getByRole("status")).toBeInTheDocument();

    answer("abcd");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("stops spinning when no places match", () => {
    renderBox(<MapSearchBox />);

    typeInBox("abc");
    expect(screen.getByRole("status")).toBeInTheDocument();

    answer("abc", []);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("spins again when an earlier search is repeated, keeping its places", () => {
    renderBox(
      <>
        <MapSearchBox />
        <Probe />
      </>,
    );
    typeInBox("abc");
    answer("abc");
    typeInBox("abcd");

    typeInBox("abc");
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(keys("geo")).toBe("geo-p1");

    answer("abc", [place("p2")]);
    expect(screen.queryByRole("status")).toBeNull();
    expect(keys("geo")).toBe("geo-p2");
  });

  it("does not spin after Enter picks a result", () => {
    renderBox(<MapSearchBox />);
    typeInBox("aust");
    answer("aust", [place("Austin")]);

    const input = screen.getByRole("textbox");
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyPress(input, { key: "Enter", charCode: 13 });
    fireEvent.keyUp(input, { key: "Enter" });

    expect(input).toHaveValue("Austin");
    expect(input).not.toHaveFocus();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("stops spinning when the search is cleared before places arrive", () => {
    renderBox(<MapSearchBox />);

    typeInBox("abc");
    expect(screen.getByRole("status")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it.each([
    ["desktop", <MapSearchBox key="desktop" />],
    ["mobile", <MapSearchBoxMobile key="mobile" />],
  ])("requests places once per change from the %s box", (_name, box) => {
    renderBox(box);

    typeInBox("abc");

    expect(h.calls.map((call) => call.input)).toEqual(["abc"]);
  });
});
