import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";

import { useUpdateEventSearchParams } from "~/utils/hooks/use-update-event-search-params";

it("replaces the viewport with the workout in place, preserving the rest of the link", () => {
  history.replaceState(null, "", "/?lat=1&lng=2&lon=3&zoom=14&embed=1#map");
  const length = history.length;
  const { rerender } = renderHook<void, number | null>(
    (eventId: number | null) => useUpdateEventSearchParams(1, eventId),
    { initialProps: 2 },
  );
  expect(location.search).toBe("?embed=1&eventId=2&locationId=1");
  expect(location.hash).toBe("#map");
  expect(history.length).toBe(length);
  rerender(null);
  expect(location.search).toBe("?embed=1&locationId=1");
});
