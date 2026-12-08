import { describe, expect, it } from "vitest";
import {
  beginPinHoverGuard,
  clearPinHoverGuard,
  createPinHoverGuard,
  isPinHoverArmed,
  isWithinTapTarget,
  PIN_HOVER_ARM_DISTANCE_PX,
  releaseBlockedPin,
  shouldOpenPinOnHover,
  shouldOpenPinOnMove,
} from "./pin-hover";

describe("PIN_HOVER_ARM_DISTANCE_PX", () => {
  it("is 32px, the pin tap target's width", () => {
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

  it("measures straight-line distance: a 22,22 move is short of 32px and 23,23 reaches it", () => {
    const origin = { x: 0, y: 0 };
    expect(isPinHoverArmed(origin, { x: 22, y: 22 })).toBe(false);
    expect(isPinHoverArmed(origin, { x: 23, y: 23 })).toBe(true);
  });
});

describe("isWithinTapTarget", () => {
  const pin = { x: 100, y: 200 };

  it("includes points up to half the tap target from the pin center", () => {
    expect(isWithinTapTarget({ x: 116, y: 200 }, pin)).toBe(true);
    expect(isWithinTapTarget({ x: 84, y: 184 }, pin)).toBe(true);
  });

  it("excludes points beyond half the tap target on either axis", () => {
    expect(isWithinTapTarget({ x: 117, y: 200 }, pin)).toBe(false);
    expect(isWithinTapTarget({ x: 100, y: 183 }, pin)).toBe(false);
  });
});

describe("shouldOpenPinOnHover / shouldOpenPinOnMove", () => {
  const origin = { x: 100, y: 200 };
  const underCursor = { x: 105, y: 205 };

  it("blocks the pin that appears under the click", () => {
    const guard = createPinHoverGuard();
    beginPinHoverGuard(guard, origin);
    expect(shouldOpenPinOnHover(guard, 1, origin, underCursor)).toBe(false);
    expect(guard.pending).toBe(true);
    expect(guard.blockedLocationId).toBe(1);
  });

  it("keeps the blocked pin closed on mousemove under 32px", () => {
    const guard = createPinHoverGuard();
    beginPinHoverGuard(guard, origin);
    expect(shouldOpenPinOnHover(guard, 1, origin, underCursor)).toBe(false);
    expect(shouldOpenPinOnMove(guard, 1, { x: 110, y: 200 }, underCursor)).toBe(
      false,
    );
    expect(shouldOpenPinOnMove(guard, 1, { x: 131, y: 200 }, underCursor)).toBe(
      false,
    );
    expect(guard.pending).toBe(true);
    expect(guard.blockedLocationId).toBe(1);
  });

  it("opens a pin that was not under the click on its first hover", () => {
    const guard = createPinHoverGuard();
    beginPinHoverGuard(guard, origin);
    expect(shouldOpenPinOnHover(guard, 1, origin, { x: 120, y: 200 })).toBe(
      true,
    );
    expect(guard.pending).toBe(false);
  });

  it("opens a different pin once another pin has been blocked", () => {
    const guard = createPinHoverGuard();
    beginPinHoverGuard(guard, origin);
    expect(shouldOpenPinOnHover(guard, 1, origin, underCursor)).toBe(false);
    expect(
      shouldOpenPinOnHover(guard, 2, { x: 110, y: 200 }, { x: 105, y: 205 }),
    ).toBe(true);
    expect(guard.pending).toBe(false);
  });

  it("opens the blocked pin after a 32px move", () => {
    const guard = createPinHoverGuard();
    beginPinHoverGuard(guard, origin);
    expect(shouldOpenPinOnHover(guard, 1, origin, underCursor)).toBe(false);
    expect(shouldOpenPinOnMove(guard, 1, { x: 132, y: 200 }, underCursor)).toBe(
      true,
    );
    expect(guard.pending).toBe(false);
  });

  it("opens on the first hover when the click point is unknown", () => {
    const guard = createPinHoverGuard();
    beginPinHoverGuard(guard, null);
    expect(shouldOpenPinOnHover(guard, 1, origin, underCursor)).toBe(true);
    expect(guard.pending).toBe(false);
  });

  it("does not open again on mousemove once the guard is no longer pending", () => {
    const guard = createPinHoverGuard();
    beginPinHoverGuard(guard, origin);
    expect(shouldOpenPinOnMove(guard, 1, { x: 132, y: 200 }, underCursor)).toBe(
      true,
    );
    expect(shouldOpenPinOnMove(guard, 1, { x: 140, y: 200 }, underCursor)).toBe(
      false,
    );
    expect(
      shouldOpenPinOnHover(guard, 1, { x: 140, y: 200 }, underCursor),
    ).toBe(true);
  });

  it("arms on mouseout of the blocked pin so a later hover can open it", () => {
    const guard = createPinHoverGuard();
    beginPinHoverGuard(guard, origin);
    expect(shouldOpenPinOnHover(guard, 1, origin, underCursor)).toBe(false);
    releaseBlockedPin(guard, 99);
    expect(guard.pending).toBe(true);
    releaseBlockedPin(guard, 1);
    expect(guard.pending).toBe(false);
    expect(shouldOpenPinOnHover(guard, 1, origin, underCursor)).toBe(true);
  });

  it("opens immediately on hover when no guard is pending", () => {
    const guard = createPinHoverGuard();
    expect(shouldOpenPinOnHover(guard, 1, { x: 0, y: 0 }, underCursor)).toBe(
      true,
    );
    expect(shouldOpenPinOnMove(guard, 1, { x: 0, y: 0 }, underCursor)).toBe(
      false,
    );
  });

  it("clearPinHoverGuard drops a pending block", () => {
    const guard = createPinHoverGuard();
    beginPinHoverGuard(guard, origin);
    shouldOpenPinOnHover(guard, 1, origin, underCursor);
    clearPinHoverGuard(guard);
    expect(guard).toEqual({
      origin: null,
      blockedLocationId: null,
      pending: false,
    });
  });
});
