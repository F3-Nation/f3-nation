import { runInNewContext } from "node:vm";
import type { ReactNode } from "react";
import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { GoogleAnalytics } from "~/app/_components/google-analytics";

vi.mock("next/script", () => ({
  default: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));

it("omits map query parameters from the initial Google Analytics page view", () => {
  const location = new URL(
    "https://example.test/map?lat=34&lng=-81&zoom=14&locationId=5&eventId=2",
  );
  const { container } = render(<GoogleAnalytics measurementId="G-TEST" />);
  const dataLayer: ArrayLike<unknown>[] = [];
  runInNewContext(container.textContent, {
    window: { location, dataLayer },
    dataLayer,
  });
  expect(dataLayer.map((call) => Array.from(call))).toContainEqual([
    "config",
    "G-TEST",
    { page_path: "/map", page_location: "https://example.test/map" },
  ]);
});
