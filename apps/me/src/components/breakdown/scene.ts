import { useEffect, useState } from "react";
import type { BreakdownView } from "@/lib/breakdown/view";

/**
 * What every scene of the Breakdown is given.
 *
 * A scene is mounted when the story reaches it and unmounted when the story
 * moves on, so its entrance is simply what it does when it appears: CSS
 * animations run on their own, and anything scripted starts in an effect.
 * Coming back to a scene plays it again from the top.
 *
 * The story puts the scene in a fixed, portrait stage and handles moving
 * between scenes: a tap or click anywhere moves on, except on a button, a
 * link, a field, or anything inside an element marked `data-bb-hold`.
 */
export interface SceneProps {
  /** His year. Never changes while the scene is mounted. */
  data: BreakdownView;
  /** Ask the story to move on, as if he had tapped. */
  advance: () => void;
  /**
   * Call with true to stop a tap from moving on while he has something to
   * do here first, and with false to let it again.
   */
  hold: (held: boolean) => void;
}

export interface SceneTimers {
  /**
   * Register something to undo when the scene goes: pass what `tween`,
   * `loop` and `countUp` return, and nothing outlives the scene.
   */
  cleanup: (teardown: () => void) => void;
  /** setTimeout that is cancelled if the scene goes first. */
  later: (fn: () => void, ms: number) => void;
}

/**
 * Timers and teardowns that end with the scene. Call `cleanup` and `later`
 * from inside an effect; everything registered is undone on unmount (and
 * between the two effect runs of React's Strict Mode in development).
 */
export function useSceneTimers(): SceneTimers {
  // One list for the life of the scene, made once and never re-rendered on
  const [scene] = useState(() => {
    const teardowns: (() => void)[] = [];
    const timers: SceneTimers = {
      cleanup: (teardown) => {
        teardowns.push(teardown);
      },
      later: (fn, ms) => {
        const timer = setTimeout(fn, ms);
        teardowns.push(() => clearTimeout(timer));
      },
    };
    return { teardowns, timers };
  });

  useEffect(
    () => () => {
      for (const teardown of scene.teardowns.splice(0)) {
        try {
          teardown();
        } catch {
          // one failed cleanup shouldn't strand the rest
        }
      }
    },
    [scene],
  );

  return scene.timers;
}
