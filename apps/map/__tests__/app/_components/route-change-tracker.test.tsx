import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RouteChangeTracker } from "~/app/_components/route-change-tracker";
import { trackPageView } from "~/utils/analytics/functions";
vi.mock("~/utils/analytics/functions", () => ({ trackPageView: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => location.pathname,
  useSearchParams: () => new URLSearchParams(location.search),
}));
it("tracks paths without reporting camera coordinates or extra views on zoom", () => {
  history.replaceState(null, "", "/?lat=1&lon=2&zoom=14");
  const { rerender } = render(<RouteChangeTracker />);
  expect(trackPageView).toHaveBeenCalledWith("/");
  history.replaceState(null, "", "/?lat=1&lng=2&zoom=15");
  rerender(<RouteChangeTracker />);
  expect(trackPageView).toHaveBeenCalledTimes(1);
  history.replaceState(null, "", "/nation/test");
  rerender(<RouteChangeTracker />);
  expect(trackPageView).toHaveBeenLastCalledWith("/nation/test");
});
