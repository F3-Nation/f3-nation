"use client";

import type { CSSProperties } from "react";
import { useEffect, useMemo, useRef } from "react";
import { captureException } from "@acme/observability/browser";
import { ease, fitCanvas, loop, reducedMotion, tween } from "../../motion";
import type { SceneProps } from "../../scene";
import { useSceneTimers } from "../../scene";
import type { RingSurface } from "./ring-draw";
import { paintDial, paintStreak } from "./ring-draw";
import {
  buildRing,
  clamp01,
  handDay,
  SETTLED,
  SWEEP_AT,
  SWEEP_END,
} from "./ring-model";
import "./ring.css";

/** The display face, until the page's own can be read off an element. */
const FALLBACK_FONT = '"Arial Narrow", sans-serif';

/** A stagger step for `.bb-rise`. */
const step = (i: number) => ({ "--i": i }) as CSSProperties;

const Flame = () => (
  <svg className="bb-ring-flame" viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="currentColor"
      d="M12 2c.6 3.2-1 5.1-2.7 7.1C7.7 11 6 13 6 16a6 6 0 0 0 12 0c0-2.3-.8-4.2-2-5.8-.2 1.3-.8 2.2-1.8 2.8C14.5 9 13.2 5 12 2Z"
    />
  </svg>
);

/**
 * Year Ring: his whole year as one dial, a spoke for every day, January 1
 * at twelve o'clock. A hand sweeps once round it, lighting the days he
 * posted in their AO's colour; then his longest streak draws on outside.
 */
export function RingScene({ data }: SceneProps) {
  // One layout for the life of the scene, so the effect below runs once
  const ring = useMemo(() => buildRing(data), [data]);
  const { cleanup } = useSceneTimers();

  const wrapRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const bloomRef = useRef<HTMLCanvasElement>(null);
  const dialRef = useRef<HTMLCanvasElement>(null);
  const streakRef = useRef<HTMLCanvasElement>(null);
  const hubRef = useRef<HTMLDivElement>(null);
  const numRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    const box = boxRef.current;
    const bloomCanvas = bloomRef.current;
    const dialCanvas = dialRef.current;
    const streakCanvas = streakRef.current;
    const hub = hubRef.current;
    const num = numRef.current;
    if (
      !wrap ||
      !box ||
      !bloomCanvas ||
      !dialCanvas ||
      !streakCanvas ||
      !hub ||
      !num
    ) {
      return;
    }

    // When each day was lit, in ms on the scene's clock; -1 while dark
    const litAt = new Float32Array(ring.n).fill(-1);
    const font = getComputedStyle(num).fontFamily || FALLBACK_FONT;
    let surface: RingSurface | null = null;
    let boxSize = 0;
    let clock = 0;
    let streakDrawn = 0;
    let streakLabelAlpha = 0;
    let shown = -1;

    const repaint = () => {
      if (!surface) return;
      paintDial(surface, ring, clock, litAt);
      paintStreak(surface, ring, streakDrawn, streakLabelAlpha);
    };

    // Fit the ring to the room it has: the biggest square, in whole px
    const layout = () => {
      // The box may run past the stage's sides: only its empty corners and
      // whatever the streak's name doesn't need are out there.
      const across = ((wrap.clientWidth / 2 - 8) * 1000) / ring.reach;
      const size = Math.floor(Math.min(across, wrap.clientHeight) / 2) * 2;
      if (size <= 0 || size === boxSize) return;
      boxSize = size;
      box.style.setProperty("--bb-ring-size", `${size}px`);
      const dial = fitCanvas(dialCanvas);
      if (!dial) return;
      surface = {
        dial: dial.ctx,
        bloom: fitCanvas(bloomCanvas)?.ctx ?? null,
        over: fitCanvas(streakCanvas)?.ctx ?? null,
        side: dial.width,
        font,
      };
      repaint();
    };
    layout();
    if (typeof ResizeObserver === "function") {
      const watcher = new ResizeObserver(layout);
      watcher.observe(wrap);
      cleanup(() => watcher.disconnect());
    }

    // The month labels are drawn, so they need the face to have arrived
    let gone = false;
    cleanup(() => {
      gone = true;
    });
    if ("fonts" in document) {
      document.fonts
        .load(`700 12px ${font}`)
        .then(() => {
          if (!gone) repaint();
        })
        // drawn in the fallback face, which is no reason to keep quiet
        .catch((err: unknown) => captureException(err));
    }

    if (reducedMotion()) {
      for (const spoke of ring.spokes) litAt[spoke.day] = -1e6;
      clock = 1e6;
      hub.classList.add("bb-ring-hub--lit");
      streakDrawn = streakLabelAlpha = 1;
      repaint();
      return;
    }

    const setCount = (count: number) => {
      if (ring.hub.isDate || count === shown) return;
      shown = count;
      num.textContent = String(count);
    };

    // Light what the hand has passed, and keep the middle's count in step
    const sweep = (t: number) => {
      if (t < SWEEP_AT) return;
      const reached = handDay(t, ring.sweepTo);
      for (const spoke of ring.spokes) {
        if (spoke.day + 0.5 > reached) break;
        if ((litAt[spoke.day] ?? 0) < 0) {
          litAt[spoke.day] = t;
          if (ring.hub.waits) hub.classList.add("bb-ring-hub--lit");
        }
      }
      let count = 0;
      for (const day of ring.countDays) {
        if (day + 0.5 > reached) break;
        count++;
      }
      setCount(Math.min(count, ring.countTo));
    };

    hub.classList.remove("bb-ring-hub--lit");
    setCount(0);
    const stop = loop((_dt, elapsed) => {
      clock = elapsed;
      sweep(elapsed);
      if (surface) paintDial(surface, ring, clock, litAt);
      if (elapsed >= SETTLED) {
        stop();
        setCount(ring.countTo);
      }
    });
    cleanup(stop);

    if (ring.streak) {
      const total = 1500;
      cleanup(
        tween(
          total,
          (progress) => {
            const ms = progress * total;
            streakDrawn = ease.inOutCubic(clamp01(ms / 950));
            streakLabelAlpha = clamp01((ms - 800) / 600);
            if (surface) {
              paintStreak(surface, ring, streakDrawn, streakLabelAlpha);
            }
          },
          { delay: SWEEP_END + 150, ease: ease.linear },
        ),
      );
    }
  }, [ring, cleanup]);

  const { hub, facts } = ring;
  const hubClass = [
    "bb-ring-hub",
    hub.isDate ? "bb-ring-hub--date" : "",
    hub.waits ? "bb-ring-hub--waits" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <section className="bb-scene bb-ring">
      <div className="bb-ring-sky" aria-hidden="true" />

      <header className="bb-ring-head">
        <p className="bb-eyebrow bb-rise">{ring.eyebrow}</p>
        <h2 className="bb-title bb-ring-title bb-rise" style={step(1)}>
          {ring.title}
        </h2>
        {ring.key ? (
          <p className="bb-note bb-ring-key bb-rise" style={step(2)}>
            {ring.key}
          </p>
        ) : (
          <p
            className="bb-note bb-ring-key bb-ring-key--legend bb-rise"
            style={step(2)}
          >
            <span>
              <i
                className="bb-ring-mark"
                style={{ background: ring.homeColor }}
                aria-hidden="true"
              />
              A post, in its AO&apos;s color
            </span>
            {ring.hasQs ? (
              <span>
                <i
                  className="bb-ring-mark bb-ring-mark--q"
                  style={{ background: ring.homeColor }}
                  aria-hidden="true"
                />
                You had the Q
              </span>
            ) : null}
          </p>
        )}
      </header>

      {/* The dial is drawn and its middle counts up: say it once, whole */}
      <p className="bb-sr">{ring.summary}</p>

      <div className="bb-ring-wrap" ref={wrapRef}>
        <div className="bb-ring-box" ref={boxRef}>
          <span className="bb-ring-glow" aria-hidden="true" />
          <canvas
            className="bb-ring-layer bb-ring-layer--bloom"
            ref={bloomRef}
            aria-hidden="true"
          />
          <canvas className="bb-ring-layer" ref={dialRef} aria-hidden="true" />
          <canvas
            className="bb-ring-layer bb-ring-layer--streak"
            ref={streakRef}
            aria-hidden="true"
          />
          {ring.beacons.map((beacon) => (
            <span
              key={beacon.at}
              className="bb-ring-ping"
              aria-hidden="true"
              style={
                {
                  left: `${beacon.left}%`,
                  top: `${beacon.top}%`,
                  "--bb-ring-c": beacon.color,
                  "--bb-ring-at": beacon.at,
                } as CSSProperties
              }
            />
          ))}

          <div className={hubClass} ref={hubRef} aria-hidden="true">
            <span className="bb-ring-hub-label">{hub.label}</span>
            <b className="bb-ring-hub-num bb-fire" ref={numRef}>
              {hub.value}
            </b>
            <span
              className="bb-ring-hub-of"
              style={hub.ofColor ? { color: hub.ofColor } : undefined}
            >
              {hub.of}
            </span>
            {hub.note ? (
              <span className="bb-ring-hub-note">{hub.note}</span>
            ) : null}
          </div>
        </div>
      </div>

      <footer className="bb-ring-foot">
        {facts.length ? (
          <ul
            className={
              facts.length === 1
                ? "bb-ring-facts bb-ring-facts--solo"
                : "bb-ring-facts"
            }
          >
            {facts.map((fact, i) => (
              <li
                key={fact.label}
                className="bb-ring-fact bb-rise"
                style={step(i)}
              >
                <b>{fact.value}</b>
                <span>{fact.label}</span>
                {fact.note ? (
                  <em className={fact.alive ? "bb-ring-fact-alive" : undefined}>
                    {fact.alive ? <Flame /> : null}
                    {fact.note}
                  </em>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        <p className="bb-lede bb-ring-lede bb-rise" style={step(facts.length)}>
          <b>{ring.ledeLead}</b> {ring.ledeRest}
        </p>
      </footer>
    </section>
  );
}
