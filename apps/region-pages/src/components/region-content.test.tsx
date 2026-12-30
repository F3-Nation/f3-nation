import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { Region, Workout } from "@/types/region";
import {
  OrphanedRegionContent,
  RegionContent,
} from "@/components/region-content";

// On an ISR page, components that read the query string can't render on the
// server: Next renders their Suspense fallback instead. Suspending forever
// here reproduces that, so the test sees exactly the server HTML's content.
vi.mock("next/navigation", async () => {
  const { use } = await import("react");
  const never = new Promise<never>(() => undefined);
  return {
    useSearchParams: () => use(never),
    useRouter: () => ({ push: vi.fn() }),
  };
});

const workout = {
  id: "1",
  regionId: "9",
  name: "South End Station Bootcamp",
  time: "5:30 AM - 6:15 AM",
  type: "Bootcamp",
  types: ["Bootcamp"],
  group: "monday",
  cadence: null,
  notes: null,
  latitude: 35.2,
  longitude: -80.8,
  location: "1 Main St, Charlotte, NC",
  city: "Charlotte",
  state: "NC",
  zip: "28203",
  country: "US",
} satisfies Workout;

const region: Region = {
  id: "9",
  name: "Charlotte",
  slug: "charlotte",
  description: "First line.\n\nSecond line.",
  website: null,
  email: null,
  facebook: null,
  twitter: null,
  instagram: null,
  image: null,
  city: null,
  state: null,
  zip: null,
  country: null,
  latitude: null,
  longitude: null,
  zoom: null,
  workoutCount: 0,
};

describe("RegionContent server HTML", () => {
  it("contains the workouts, not a loading placeholder", () => {
    const html = renderToString(
      <RegionContent
        regionSlug="charlotte"
        regionName="Charlotte"
        sortedWorkouts={[workout]}
        mapParams={{ center: { lat: 35.2, lng: -80.8 }, zoom: 11 }}
      />,
    );

    expect(html).toContain("South End Station Bootcamp");
    expect(html).toContain("5:30 AM - 6:15 AM");
    expect(html).not.toContain("Loading");
  });
});

describe("region description line breaks", () => {
  it.each([
    [
      "a region with workouts",
      <RegionContent
        key="workouts"
        regionSlug={region.slug}
        regionName={region.name}
        regionDescription={region.description ?? undefined}
        sortedWorkouts={[workout]}
        mapParams={{ center: { lat: 35.2, lng: -80.8 }, zoom: 11 }}
      />,
    ],
    [
      "a region with no workouts",
      <OrphanedRegionContent key="no-workouts" region={region} />,
    ],
  ])("shows them for %s", (_, page) => {
    const container = document.createElement("div");
    container.innerHTML = renderToString(page);
    const description = container.querySelector("h1 + p");

    expect(description?.textContent).toBe("First line.\n\nSecond line.");
    expect(description).toHaveClass("whitespace-pre-line");
  });
});
