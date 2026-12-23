import type { RefObject } from "react";
import { useEffect } from "react";

/**
 * Keep `--bb-u` and `--bb-v` on the stage at 1% of its width and height, in
 * pixels, so everything on it is sized from the stage and not the window.
 */
export function useStageUnits(stage: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      el.style.setProperty("--bb-u", `${rect.width / 100}px`);
      el.style.setProperty("--bb-v", `${rect.height / 100}px`);
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [stage]);
}
