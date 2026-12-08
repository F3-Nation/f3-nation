/**
 * After a region click drops AO pins, Leaflet fires mouseover on any pin that
 * landed under the cursor. That would swap the info panel from the region's
 * leadership to the location's AOQs before the visitor chose a pin (AC-17,
 * AC-18). Only a pin whose hit box contains the click point is guarded.
 *
 * Hover stays blocked on that pin until the pointer leaves it (mouseout) or
 * moves `PIN_HOVER_ARM_DISTANCE_PX` from the click. The distance is the pin's
 * tap-target width (org-map.tsx derives `PIN_TAP_TARGET_PX` from it): a smaller
 * threshold lets ordinary jitter inside the pin's hit box open it. Leaving the
 * pin sooner still arms hover through mouseout.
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

/** Whether `point` lies inside the square hit box centered on `pinCenter`. */
export function isWithinTapTarget(
  point: PointerXY,
  pinCenter: PointerXY,
  sizePx = PIN_HOVER_ARM_DISTANCE_PX,
): boolean {
  return (
    Math.abs(point.x - pinCenter.x) <= sizePx / 2 &&
    Math.abs(point.y - pinCenter.y) <= sizePx / 2
  );
}

/**
 * Whether a pin mouseover should open that location in the info panel.
 * `current` is the cursor and `pinCenter` the pin's current position, both in
 * map-container pixels. A pin whose hit box does not contain the click point
 * was not under the cursor, so it is never blocked.
 */
export function shouldOpenPinOnHover(
  guard: PinHoverGuard,
  locationId: number,
  current: PointerXY | null,
  pinCenter: PointerXY | null,
): boolean {
  if (!guard.pending) return true;
  if (current != null && isPinHoverArmed(guard.origin, current)) {
    clearPinHoverGuard(guard);
    return true;
  }
  if (guard.blockedLocationId == null) {
    if (
      pinCenter != null &&
      guard.origin != null &&
      !isWithinTapTarget(guard.origin, pinCenter)
    ) {
      clearPinHoverGuard(guard);
      return true;
    }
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
  pinCenter: PointerXY | null,
): boolean {
  if (!guard.pending) return false;
  return shouldOpenPinOnHover(guard, locationId, current, pinCenter);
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
