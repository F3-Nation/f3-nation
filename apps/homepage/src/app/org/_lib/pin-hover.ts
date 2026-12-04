/**
 * After a region click drops AO pins, Leaflet fires mouseover on any pin that
 * landed under the cursor. That would swap the info panel from the region's
 * leadership to the location's AOQs before the visitor chose a pin (AC-17 vs
 * AC-18). Hover is armed only once the pointer has moved this far from the
 * click that dropped the pins.
 */
export const PIN_HOVER_ARM_DISTANCE_PX = 8;

export interface PointerXY {
  x: number;
  y: number;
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
