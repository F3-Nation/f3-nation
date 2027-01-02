"use client";

import type { MouseEvent, TouchEvent } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Breakdown } from "@/lib/breakdown/story";
import { buildBreakdownView } from "@/lib/breakdown/view";
import { breakdownDisplay } from "./breakdown-font";
import { BreakdownGate } from "./breakdown-gate";
import { BreakdownYearSelect } from "./breakdown-year-select";
import { Face } from "./face";
import type { SceneId } from "./scenes";
import { scenesFor } from "./scenes";
import { useStageUnits } from "./stage-units";
import "./breakdown.css";

/** A sideways drag this long, in pixels, is a swipe and not a tap. */
const SWIPE_PX = 44;
/** Anything a tap on the stage must leave alone. */
const OWN_TAPS = "button, a, input, select, textarea, label, [data-bb-hold]";

const Chevron = ({ back = false }: { back?: boolean }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={back ? "M15 5l-7 7 7 7" : "M9 5l7 7-7 7"} />
  </svg>
);

/**
 * A man's year, one scene at a time, on a fixed portrait stage. It opens on
 * a title page; from there a tap or click on the right of the stage, a swipe
 * left, the right arrow key or the space bar moves on, and a tap on the left
 * edge, a swipe right or the left arrow key goes back. Escape leaves.
 *
 * @param breakdown A year with at least one post
 * @param previous The year before, for the comparison scene, or null
 * @param currentYear The year it is today, worked out on the server so the
 *   first render in the browser agrees with it
 * @param initialScene Open straight at this scene, past the title page
 */
export function BreakdownStory({
  breakdown,
  previous = null,
  currentYear,
  initialScene,
}: {
  breakdown: Breakdown;
  previous?: Breakdown | null;
  currentYear: number;
  initialScene?: SceneId;
}) {
  const data = useMemo(
    () => buildBreakdownView(breakdown, previous, currentYear),
    [breakdown, previous, currentYear],
  );
  const scenes = useMemo(() => scenesFor(data), [data]);

  const [started, setStarted] = useState(initialScene !== undefined);
  const [index, setIndex] = useState(() =>
    Math.max(
      scenes.findIndex((each) => each.id === initialScene),
      0,
    ),
  );
  const router = useRouter();
  const [held, setHeld] = useState(false);
  const [moved, setMoved] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);

  const last = scenes.length - 1;
  const at = Math.min(index, last);
  const scene = scenes[at];

  const go = useCallback((to: number) => {
    setIndex(to);
    setHeld(false);
    setMoved(true);
  }, []);
  const next = useCallback(() => {
    if (at < last) go(at + 1);
  }, [at, last, go]);
  const back = useCallback(() => {
    if (at > 0) go(at - 1);
  }, [at, go]);

  // Scenes size themselves from the stage, not the window
  useStageUnits(stage);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // something else has dealt with it: a dialog closing on Escape, say
      if (event.defaultPrevented) return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      // a key pressed with nothing focused can arrive from the document
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, select, [role='dialog']")) return;
      if (event.key === "Escape") {
        router.push("/profile");
        return;
      }
      if (!started) return;
      // a part of a scene that scrolls keeps the keys that scroll it
      if (target?.closest("[data-bb-hold]")) return;
      if (event.key === "ArrowRight" || event.key === " ") {
        // a focused button takes the space bar for itself
        if (event.key === " " && target?.closest("button, a")) return;
        event.preventDefault();
        if (!held) next();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        back();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [started, held, next, back, router]);

  const onTap = (event: MouseEvent<HTMLDivElement>) => {
    if (!started) return;
    if (swiped.current) {
      swiped.current = false;
      return;
    }
    if ((event.target as HTMLElement).closest(OWN_TAPS)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const across = rect.width ? (event.clientX - rect.left) / rect.width : 1;
    if (across < 0.28) back();
    else if (!held) next();
  };

  const onTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    const touch = event.touches[0];
    touchStart.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
    swiped.current = false;
  };

  const onTouchEnd = (event: TouchEvent<HTMLDivElement>) => {
    const from = touchStart.current;
    touchStart.current = null;
    const touch = event.changedTouches[0];
    if (!from || !touch || !started) return;
    if ((event.target as HTMLElement).closest(OWN_TAPS)) return;
    const dx = touch.clientX - from.x;
    const dy = touch.clientY - from.y;
    if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    swiped.current = true;
    if (dx < 0) {
      if (!held) next();
    } else {
      back();
    }
  };

  if (!scene) return null;
  const Scene = scene.Scene;

  return (
    <div className={`bb-root ${breakdownDisplay.variable}`}>
      {started ? (
        <button
          className="bb-side"
          type="button"
          aria-label="Previous"
          disabled={at === 0}
          onClick={back}
        >
          <Chevron back />
        </button>
      ) : null}

      {/* The buttons and keys do everything a tap or swipe on the stage does */}
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions */}
      <div
        ref={stage}
        className="bb-stage"
        role="region"
        aria-label={`${data.year} Beatdown Breakdown`}
        onClick={onTap}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        <header className="bb-chrome">
          <BreakdownYearSelect year={data.year} currentYear={currentYear} />
          {started ? (
            <div
              className="bb-progress"
              role="progressbar"
              aria-label="Scene"
              aria-valuemin={1}
              aria-valuemax={scenes.length}
              aria-valuenow={at + 1}
              aria-valuetext={scene.label}
            >
              {scenes.map((each, i) => (
                <span
                  key={each.id}
                  className={
                    i < at
                      ? "bb-progress--done"
                      : i === at
                        ? "bb-progress--on"
                        : undefined
                  }
                />
              ))}
            </div>
          ) : null}
          <Link className="bb-close" href="/profile" aria-label="Close">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </Link>
        </header>

        {started ? (
          <>
            <p className="bb-sr" aria-live="polite">
              {scene.label}
            </p>
            <Scene key={scene.id} data={data} advance={next} hold={setHeld} />
            {!moved && at === 0 ? (
              <p className="bb-hint" aria-hidden="true">
                Tap to continue
                <Chevron />
              </p>
            ) : null}
          </>
        ) : (
          <BreakdownGate year={data.year}>
            <div className="bb-ready">
              <div className="bb-ready-who">
                <Face person={data.pax} />
                <span className="bb-ready-text">
                  <small>Ready when you are,</small>
                  <strong>{data.pax.displayName}</strong>
                </span>
              </div>
              <button
                className="bb-button bb-button--go"
                type="button"
                onClick={() => setStarted(true)}
              >
                Let&apos;s roll
              </button>
            </div>
          </BreakdownGate>
        )}
      </div>

      {started ? (
        <button
          className="bb-side"
          type="button"
          aria-label="Next"
          disabled={at === last || held}
          onClick={next}
        >
          <Chevron />
        </button>
      ) : null}
    </div>
  );
}
