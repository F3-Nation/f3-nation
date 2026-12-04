/**
 * After a region click drops AO pins, Leaflet fires mouseover on any pin that
 * landed under the cursor. That would swap the info panel from the region's
 * leadership to the location's AOQs before the visitor chose a pin (AC-17 vs
 * AC-18).
 *
 * Hover stays blocked on that pin until the pointer leaves it (mouseout) or
 * moves a full tap-target away from the click. `PIN_HOVER_ARM_DISTANCE_PX`
 * matches `PIN_TAP_TARGET_PX` in org-map.tsx (32): an 8px threshold was still
 * inside the 32px hit box, so ordinary jitter reopened the bug. 32px is enough
 * to leave the box no matter where in it the click landed (a shorter move can
 * still arm via mouseout once the pointer actually leaves the pin).
 */
export const PIN_HOVER_ARM_DISTANCE_PX = 32;

export interface PointerXY {
  x: number;
  y: number;
}

export interface PinHoverGuard {
  /** Cursor position of the click that dropped the pins, if known. */
  origin: PointerXY | null;
  /** Pin that appeared under the cursor, blocked until mouseout or a full move. */
  blockedLocationId: number | null;
  /** When true, hover must pass the guard before loading a location. */
  pending: boolean;
}

export function createPinHoverGuard(): PinHoverGuard {
  return { origin: null, blockedLocationId: null, pending: false };
}

export function beginPinHoverGuard(
  guard: PinHoverGuard,
  origin: PointerXY | null,
): void {
  guard.origin = origin;
  guard.blockedLocationId = null;
  guard.pending = true;
}

export function clearPinHoverGuard(guard: PinHoverGuard): void {
  guard.origin = null;
  guard.blockedLocationId = null;
  guard.pending = false;
}

/**
 * Map-container point of a native mouse/pointer event. Prefer this (or
 * Leaflet's `map.mouseEventToContainerPoint(originalEvent)`) over
 * `event.containerPoint` on a marker, which is the marker's position, not the
 * cursor's.
 */
export function pointerFromNativeEvent(
  nativeEvent: { clientX: number; clientY: number },
  containerRect: { left: number; top: number },
): PointerXY {
  return {
    x: nativeEvent.clientX - containerRect.left,
    y: nativeEvent.clientY - containerRect.top,
  };
}

export function isPinHoverArmed(
  origin: PointerXY | null,
  current: PointerXY,
  thresholdPx = PIN_HOVER_ARM_DISTANCE_PX,
): boolean {
  if (origin == null) return true;
  const dx = current.x - origin.x;
  const dy = current.y - origin.y;
  return dx * dx + dy * dy >= thresholdPx * thresholdPx;
}

/** Whether a pin mouseover should open that location in the info panel. */
export function shouldOpenPinOnHover(
  guard: PinHoverGuard,
  locationId: number,
  current: PointerXY | null,
): boolean {
  if (!guard.pending) return true;
  if (
    current != null &&
    guard.origin != null &&
    isPinHoverArmed(guard.origin, current)
  ) {
    clearPinHoverGuard(guard);
    return true;
  }
  if (guard.blockedLocationId == null) {
    guard.blockedLocationId = locationId;
    return false;
  }
  if (guard.blockedLocationId === locationId) return false;
  // A different pin: the pointer has left the one that appeared under the click.
  clearPinHoverGuard(guard);
  return true;
}

/**
 * Whether a pin mousemove should open that location. Returns false once the
 * guard is no longer pending so a later move does not reload the panel.
 */
export function shouldOpenPinOnMove(
  guard: PinHoverGuard,
  locationId: number,
  current: PointerXY | null,
): boolean {
  if (!guard.pending) return false;
  return shouldOpenPinOnHover(guard, locationId, current);
}

/** Arm the guard when the pointer leaves the pin that appeared under the click. */
export function releaseBlockedPin(
  guard: PinHoverGuard,
  locationId: number,
): void {
  if (guard.pending && guard.blockedLocationId === locationId) {
    clearPinHoverGuard(guard);
  }
}
