import { vi } from "vitest";

/**
 * Make the scene land on its end state at once, as it does for a viewer who
 * asked for less motion: `tween` and `countUp` call their frame once with 1,
 * so what a test reads is the finished scene. Call in `beforeEach`.
 */
export function stubReducedMotion(reduce = true): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: reduce && query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
      onchange: null,
    })),
  );
}
