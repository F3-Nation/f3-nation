import { describe, expect, it } from "vitest";
import { isPinHoverArmed, PIN_HOVER_ARM_DISTANCE_PX } from "./pin-hover";

describe("isPinHoverArmed", () => {
  it("is armed when there is no origin (pins were not just dropped by a click)", () => {
    expect(isPinHoverArmed(null, { x: 0, y: 0 })).toBe(true);
  });

  it("stays unarmed at the click point so a pin under the cursor cannot steal the panel", () => {
    const origin = { x: 100, y: 200 };
    expect(isPinHoverArmed(origin, origin)).toBe(false);
  });

  it("stays unarmed for a jitter smaller than the arm distance", () => {
    const origin = { x: 100, y: 200 };
    expect(
      isPinHoverArmed(origin, {
        x: origin.x + PIN_HOVER_ARM_DISTANCE_PX - 1,
        y: origin.y,
      }),
    ).toBe(false);
  });

  it("arms once the pointer has moved the arm distance from the click", () => {
    const origin = { x: 100, y: 200 };
    expect(
      isPinHoverArmed(origin, {
        x: origin.x + PIN_HOVER_ARM_DISTANCE_PX,
        y: origin.y,
      }),
    ).toBe(true);
    expect(
      isPinHoverArmed(origin, {
        x: origin.x,
        y: origin.y + PIN_HOVER_ARM_DISTANCE_PX,
      }),
    ).toBe(true);
  });

  it("arms for a diagonal move whose distance meets the threshold", () => {
    const origin = { x: 0, y: 0 };
    const step = Math.ceil(PIN_HOVER_ARM_DISTANCE_PX / Math.SQRT2);
    expect(isPinHoverArmed(origin, { x: step, y: step })).toBe(true);
  });
});
