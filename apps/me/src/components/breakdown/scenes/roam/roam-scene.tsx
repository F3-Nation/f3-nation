"use client";

import type { CSSProperties } from "react";
import { useEffect, useMemo, useRef } from "react";
import type { SceneProps } from "../../scene";
import type { MapLabel, Measure, RegionMark, Sky } from "./roam-model";
import { fitCanvas, loop, plural, reducedMotion } from "../../motion";
import { useSceneTimers } from "../../scene";
import { paintSky } from "./roam-draw";
import { textWidth } from "./roam-layout";
import { buildRoam, countShown, layoutRoam, STILL } from "./roam-model";
import "./roam.css";

/** The display face, when the page's own can't be read off an element. */
const FALLBACK_FONT = '"Arial Narrow"';

/** A stagger step for `.bb-pop`. */
const step = (i: number) => ({ "--i": i }) as CSSProperties;

/**
 * Keep one element per name on the map: made the first time it is asked
 * for, moved after that, and taken away when it has no place any more.
 */
function keepNames<T>(
  parent: HTMLElement,
  pool: Map<string, HTMLElement>,
  items: T[],
  keyOf: (item: T) => string,
  make: (item: T) => HTMLElement,
  place: (el: HTMLElement, item: T) => void,
): void {
  const wanted = new Set(items.map(keyOf));
  for (const [key, el] of pool) {
    if (wanted.has(key)) continue;
    el.remove();
    pool.delete(key);
  }
  for (const item of items) {
    const key = keyOf(item);
    let el = pool.get(key);
    if (!el) {
      el = make(item);
      pool.set(key, el);
      parent.append(el);
    }
    place(el, item);
  }
}

function makeLabel(label: MapLabel): HTMLElement {
  const el = document.createElement("span");
  el.className = label.home
    ? "bb-roam-label bb-roam-label--home"
    : "bb-roam-label";
  el.textContent = label.name;
  if (label.color) el.style.color = label.color;
  return el;
}

function placeLabel(el: HTMLElement, label: MapLabel): void {
  el.style.left = `${label.x}px`;
  el.style.top = `${label.y}px`;
  el.style.setProperty("--bb-roam-shift", label.shift);
}

function makeRegion(mark: RegionMark): HTMLElement {
  const el = document.createElement("span");
  el.className = "bb-roam-region bb-fade";
  el.textContent = mark.label;
  return el;
}

function placeRegion(el: HTMLElement, mark: RegionMark): void {
  el.style.left = `${mark.x}px`;
  el.style.top = `${mark.y}px`;
}

/**
 * Where You Roamed: the AOs he posted at as a night sky, drawn from their
 * coordinates alone, with his way between them traced like a constellation
 * in the order he first got to each.
 */
export function RoamScene({ data }: SceneProps) {
  // One telling for the life of the scene, so the effect below runs once
  const roam = useMemo(() => buildRoam(data), [data]);
  const { cleanup } = useSceneTimers();

  const rootRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mapRef = useRef<HTMLDivElement>(null);
  const countRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    const canvas = canvasRef.current;
    const mapEl = mapRef.current;
    const countEl = countRef.current;
    if (!root || !canvas || !mapEl || !countEl) return;

    const still = reducedMotion();
    // The display face alone, without the faces behind it: asked about the
    // whole list, the browser says "not loaded" for a fallback it never used
    const [first = ""] = getComputedStyle(countEl).fontFamily.split(",");
    const face = first.trim() || FALLBACK_FONT;
    const measure: Measure = (text, weight, size, tracking) =>
      textWidth(text, `${weight} ${size}px ${face}`, size, tracking);

    let ctx: CanvasRenderingContext2D | null = null;
    let sky: Sky | null = null;
    let now = 0;
    let shown = -1;
    const labels = new Map<string, HTMLElement>();
    const regions = new Map<string, HTMLElement>();

    // What a frame changes outside the canvas: the count, and the names
    const sync = (t: number) => {
      if (!sky) return;
      for (const s of sky.stars) {
        labels
          .get(s.key)
          ?.classList.toggle("bb-roam-label--on", t >= s.litAt + 80);
      }
      const count = countShown(sky, t, roam.aosCount);
      if (count === shown) return;
      const first = shown < 0;
      shown = count;
      countEl.textContent = String(count);
      if (!first && t < STILL && typeof countEl.animate === "function") {
        countEl.animate(
          [{ transform: "scale(1.09)" }, { transform: "scale(1)" }],
          { duration: 220, easing: "ease-out" },
        );
      }
    };

    const frame = (t: number) => {
      now = t;
      if (ctx && sky) paintSky(ctx, sky, t);
      sync(t);
    };

    // Where every star and every name goes, for the room there is now
    const layout = () => {
      // Layout sizes, not bounding boxes: the scene is still fading in
      const stage = {
        w: root.clientWidth,
        h: root.clientHeight,
        ox: mapEl.offsetLeft,
        oy: mapEl.offsetTop,
        mw: mapEl.offsetWidth,
        mh: mapEl.offsetHeight,
      };
      if (!stage.w || !stage.h || !stage.mw || !stage.mh) return;
      if (
        sky?.w === stage.w &&
        sky.h === stage.h &&
        sky.oy === stage.oy &&
        sky.mh === stage.mh
      ) {
        return;
      }
      ctx = fitCanvas(canvas)?.ctx ?? null;
      sky = layoutRoam(roam, stage, measure);
      keepNames(
        mapEl,
        regions,
        sky.regions,
        (mark) => mark.label,
        makeRegion,
        placeRegion,
      );
      keepNames(
        mapEl,
        labels,
        sky.labels,
        (label) => label.key,
        makeLabel,
        placeLabel,
      );
      frame(still ? STILL : now);
    };

    layout();
    cleanup(() => mapEl.replaceChildren());
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(layout);
      observer.observe(root);
      observer.observe(mapEl);
      cleanup(() => observer.disconnect());
    }

    if (!still) cleanup(loop((_dt, elapsed) => frame(elapsed)));
  }, [roam, cleanup]);

  const { aosCount, chips, moreRegions, offMap, regionLine, spanMiles } = roam;

  return (
    <section className="bb-scene bb-roam" ref={rootRef}>
      <div className="bb-roam-sky" aria-hidden="true" />
      <canvas className="bb-roam-stars" ref={canvasRef} aria-hidden="true" />

      <header className="bb-roam-head">
        <p className="bb-eyebrow bb-fade">Where you roamed</p>
        <h2 className="bb-roam-count bb-rise">
          <span className="bb-sr">
            {plural(aosCount, "AO")} in {roam.year}
          </span>
          <span
            className="bb-roam-count-n bb-fire"
            ref={countRef}
            aria-hidden="true"
          >
            {aosCount}
          </span>
          <span className="bb-roam-count-of" aria-hidden="true">
            <span>{aosCount === 1 ? "AO" : "AOs"}</span>
            <span>in {roam.year}</span>
          </span>
        </h2>
      </header>

      {/* The stars' and regions' names are put here once the map is laid out */}
      <div className="bb-roam-map" ref={mapRef} aria-hidden="true" />
      <p className="bb-sr">{roam.inWords}</p>

      <footer
        className="bb-roam-foot"
        style={{ "--bb-delay": `${roam.factsDelay}ms` } as CSSProperties}
      >
        {regionLine || spanMiles ? (
          <p className="bb-lede bb-roam-lede bb-rise">
            {regionLine ? <b>{regionLine}</b> : null}
            {spanMiles ? (
              <>
                {" "}
                <b>{spanMiles.toLocaleString("en-US")} miles</b> between your
                two farthest flags.
              </>
            ) : null}
          </p>
        ) : null}
        {chips.length || offMap ? (
          <div className="bb-roam-chips">
            {chips.map((region, i) => (
              <span
                key={region.label}
                className="bb-chip bb-roam-chip bb-pop"
                style={step(i + 2)}
              >
                <span>{region.label}</span>
                <b>&times;{region.posts}</b>
              </span>
            ))}
            {moreRegions ? (
              <span
                className="bb-chip bb-roam-chip bb-pop"
                style={step(chips.length + 2)}
              >
                +{moreRegions} more
              </span>
            ) : null}
            {offMap ? (
              <span
                className="bb-chip bb-roam-chip bb-roam-chip--off bb-pop"
                style={step(chips.length + (moreRegions ? 3 : 2))}
              >
                <span>{offMap}</span>
              </span>
            ) : null}
          </div>
        ) : null}
      </footer>
    </section>
  );
}
