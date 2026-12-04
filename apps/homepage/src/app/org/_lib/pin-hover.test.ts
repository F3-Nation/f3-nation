import { describe, expect, it } from "vitest";
import {
  beginPinHoverGuard,
  clearPinHoverGuard,
  createPinHoverGuard,
  isPinHoverArmed,
  PIN_HOVER_ARM_DISTANCE_PX,
  pointerFromNativeEvent,
  releaseBlockedPin,
  shouldOpenPinOnHover,
  shouldOpenPinOnMove,
} from "./pin-hover";

describe("PIN_HOVER_ARM_DISTANCE_PX", () => {
  it("matches the 32px pin tap target in org-map.tsx", () => {
    expect(PIN_HOVER_ARM_DISTANCE_PX).toBe(32);
  });
});

describe("isPinHoverArmed", () => {
  it("is armed when there is no origin (pins were not just dropped by a click)", () => {
    expect(isPinHoverArmed(null, { x: 0, y: 0 })).toBe(true);
  });

  it("stays unarmed at the click point so a pin under the cursor cannot steal the panel", () => {
    const origin = { x: 100, y: 200 };
    expect(isPinHoverArmed(origin, origin)).toBe(false);
  });

  it("stays unarmed for a 31px move, which can still be inside the 32px hit box", () => {
    const origin = { x: 100, y: 200 };
    expect(isPinHoverArmed(origin, { x: 131, y: 200 })).toBe(false);
  });

  it("arms once the pointer has moved 32px from the click", () => {
    const origin = { x: 100, y: 200 };
    expect(isPinHoverArmed(origin, { x: 132, y: 200 })).toBe(true);
    expect(isPinHoverArmed(origin, { x: 100, y: 232 })).toBe(true);
  });

  it("arms for a diagonal move of 23,23 (at least 32px) but not 22,22", () => {
    const origin = { x: 0, y: 0 };
    expect(isPinHoverArmed(origin, { x: 22, y: 22 })).toBe(false);
    expect(isPinHoverArmed(origin, { x: 23, y: 23 })).toBe(true);
  });
});

describe("pointerFromNativeEvent", () => {
  it("returns the cursor point relative to the map container", () => {
    expect(
      pointerFromNativeEvent(
        { clientX: 150, clientY: 80 },
        { left: 50, top: 20 },
      ),
    ).toEqual({ x: 100, y: 60 });
  });
});

describe("shouldOpenPinOnHover / shouldOpenPinOnMove", () => {
  it("blocks the pin that appears under the click until the pointer leaves or moves 32px", () => {
    const guard = createPinHoverGuard();
    beginPinHoverGuard(guard, { x: 100, y: 200 });
    expect(shouldOpenPinOnHover(guard, 1, { x: 100, y: 200 })).toBe(false);
    expect(shouldOpenPinOnHover(guard, 1, { x: 110, y: 200 })).toBe(false);
    expect(guard.blockedLocationId).toBe(1);
  });

  it("opens a different pin even before the 32px move, because the pointer has left the first one", () => {
    const guard = createPinHoverGuard();
    beginPinHoverGuard(guard, { x: 100, y: 200 });
    expect(shouldOpenPinOnHover(guard, 1, { x: 100, y: 200 })).toBe(false);
    expect(shouldOpenPinOnHover(guard, 2, { x: 110, y: 200 })).toBe(true);
    expect(guard.pending).toBe(false);
  });

  it("opens the same pin after a 32px move", () => {
    const guard = createPinHoverGuard();
    beginPinHoverGuard(guard, { x: 100, y: 200 });
    expect(shouldOpenPinOnHover(guard, 1, { x: 100, y: 200 })).toBe(false);
    expect(shouldOpenPinOnMove(guard, 1, { x: 132, y: 200 })).toBe(true);
    expect(guard.pending).toBe(false);
  });

  it("does not open again on mousemove once the guard is no longer pending", () => {
    const guard = createPinHoverGuard();
    beginPinHoverGuard(guard, { x: 100, y: 200 });
    expect(shouldOpenPinOnMove(guard, 1, { x: 132, y: 200 })).toBe(true);
    expect(shouldOpenPinOnMove(guard, 1, { x: 140, y: 200 })).toBe(false);
    expect(shouldOpenPinOnHover(guard, 1, { x: 140, y: 200 })).toBe(true);
  });

  it("arms on mouseout of the blocked pin so a later hover can open it", () => {
    const guard = createPinHoverGuard();
    beginPinHoverGuard(guard, { x: 100, y: 200 });
    expect(shouldOpenPinOnHover(guard, 1, { x: 100, y: 200 })).toBe(false);
    releaseBlockedPin(guard, 99);
    expect(guard.pending).toBe(true);
    releaseBlockedPin(guard, 1);
    expect(guard.pending).toBe(false);
    expect(shouldOpenPinOnHover(guard, 1, { x: 100, y: 200 })).toBe(true);
  });

  it("opens immediately on hover when no guard is pending", () => {
    const guard = createPinHoverGuard();
    expect(shouldOpenPinOnHover(guard, 1, { x: 0, y: 0 })).toBe(true);
    expect(shouldOpenPinOnMove(guard, 1, { x: 0, y: 0 })).toBe(false);
  });

  it("clearPinHoverGuard drops a pending block", () => {
    const guard = createPinHoverGuard();
    beginPinHoverGuard(guard, { x: 1, y: 2 });
    shouldOpenPinOnHover(guard, 1, { x: 1, y: 2 });
    clearPinHoverGuard(guard);
    expect(guard).toEqual({
      origin: null,
      blockedLocationId: null,
      pending: false,
    });
  });
});
