/**
 * The map switches from the phone layout to the left-panel layout at
 * `BreakPoints.PANEL` (768px), and narrows the panel below `BreakPoints.LG`.
 */

import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { getSidebarWidth } from "@acme/shared/app/constants";

const { windowWidth } = vi.hoisted(() => ({ windowWidth: { value: 0 } }));
vi.mock("@react-hook/window-size", () => ({
  useWindowSize: () => [windowWidth.value, 600],
}));

import { useIsMobileWidth } from "~/utils/hooks/use-is-mobile-width";

const layoutAt = (width: number) => {
  windowWidth.value = width;
  return renderHook(() => useIsMobileWidth()).result.current;
};

describe("useIsMobileWidth", () => {
  it.each([
    [375, true],
    [767, true],
    [768, false],
    [900, false],
    [1023, false],
    [1440, false],
  ])("at %ipx the phone layout is %s", (width, mobile) => {
    expect(layoutAt(width)).toEqual({
      isMobileWidth: mobile,
      isDesktopWidth: !mobile,
    });
  });
});

describe("getSidebarWidth", () => {
  it.each([
    [767, 0],
    [768, 280],
    [1023, 280],
    [1024, 360],
  ])("at %ipx the panel is %ipx wide", (width, panel) => {
    expect(getSidebarWidth(width)).toBe(panel);
  });
});
