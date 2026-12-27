"use client";

import type { CSSProperties } from "react";
import { useEffect, useMemo, useRef } from "react";
import type { SceneProps } from "../../scene";
import type { RaceRowEls } from "./race";
import { ease, reducedMotion, tween } from "../../motion";
import { useSceneTimers } from "../../scene";
import { planHome } from "./home-plan";
import { createRace } from "./race";
import { burst } from "./sparks";
import "./home.css";

/** Under this many pixels a row, the race is cramped. */
const ROW_MIN = 38;

/**
 * On the shortest stages six rows don't fit under everything else (nor does
 * one AO with a name four lines long), so the small print gives way: first
 * the caption, then the line of where and when. Looked at again when the
 * stage changes size, and once the fonts are in, which moves every line.
 * @returns A function that stops watching
 */
function makeRoom(root: HTMLElement, rows: number): () => void {
  const hero = root.querySelector<HTMLElement>(".bb-home-hero");
  const body = root.querySelector<HTMLElement>(".bb-home-body");
  if (!hero || !body) return () => undefined;
  const cramped = () =>
    rows === 1
      ? body.scrollHeight > body.clientHeight + 1
      : hero.clientHeight / rows < ROW_MIN;
  const measure = () => {
    root.classList.remove("bb-home-tight", "bb-home-tighter");
    // not laid out: nothing to go on
    if (!hero.clientHeight || !cramped()) return;
    root.classList.add("bb-home-tight");
    if (cramped()) root.classList.add("bb-home-tighter");
  };
  measure();

  let watching = true;
  if ("fonts" in document) {
    void document.fonts.ready.then(() => {
      if (watching) measure();
    });
  }
  const observer =
    typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
  observer?.observe(root);
  return () => {
    watching = false;
    observer?.disconnect();
  };
}

/**
 * Home base: his AOs race through the year as a bar chart, week by week,
 * and the one he posted at most gets the flag. A man with one AO has no
 * race, so his one bar charges up instead.
 */
export function HomeScene({ data }: SceneProps) {
  const { cleanup, later } = useSceneTimers();
  // The effect below runs the race once for a plan, so the plan has to be
  // the same one from render to render
  const plan = useMemo(() => planHome(data), [data]);
  const root = useRef<HTMLElement>(null);
  const month = useRef<HTMLSpanElement>(null);
  const flag = useRef<SVGSVGElement>(null);
  const sparks = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const scene = root.current;
    if (!scene) return;
    const els: RaceRowEls[] = [];
    for (const row of scene.querySelectorAll<HTMLElement>(".bb-home-ao")) {
      els.push({
        row,
        body: row.querySelector<HTMLElement>(".bb-home-body") ?? row,
        bar: row.querySelector<HTMLElement>(".bb-home-bar") ?? row,
        count: row.querySelector<HTMLElement>(".bb-home-count") ?? row,
      });
    }

    scene.classList.remove("bb-home-done");
    cleanup(makeRoom(scene, plan.rows.length));

    const frame = createRace({
      rows: plan.rows,
      els,
      weekStarts: data.aoRace.weekStarts,
      year: data.year,
      top: plan.top,
      solo: plan.solo,
      month: month.current,
    });

    // Sparks off the flag as it hits the bar
    const spark = () => {
      const canvas = sparks.current;
      const planted = flag.current;
      if (!canvas || !planted) return;
      const box = canvas.getBoundingClientRect();
      const at = planted.getBoundingClientRect();
      if (!box.width || !box.height) return;
      cleanup(
        burst(canvas, {
          x: at.left + at.width * 0.25 - box.left,
          y: at.bottom - at.height * 0.2 - box.top,
          count: plan.solo ? 46 : 34,
          velocity: plan.solo ? 26 : 20,
          colors: [
            data.home.color,
            data.home.color,
            "#f2c14e",
            "#ff7a3d",
            "#f6f2ea",
          ],
        }),
      );
    };

    cleanup(
      tween(plan.quick ? 2800 : 4800, frame, {
        delay: 350,
        ease: ease.linear,
        // The race is run: the flag goes in and the verdict lands
        done: () => {
          scene.classList.add("bb-home-done");
          if (!reducedMotion()) later(spark, 420);
        },
      }),
    );
  }, [data, plan, cleanup, later]);

  const titleClass = plan.titleSize
    ? `bb-title bb-home-title bb-home-title--${plan.titleSize}`
    : "bb-title bb-home-title";
  const raceClass = plan.solo
    ? "bb-home-race bb-home-race--solo"
    : plan.few
      ? "bb-home-race bb-home-race--few"
      : "bb-home-race";

  return (
    <section
      ref={root}
      className="bb-scene bb-home"
      style={{ "--bb-home-color": data.home.color } as CSSProperties}
    >
      <div className="bb-home-glow" aria-hidden="true" />
      <canvas ref={sparks} className="bb-home-sparks" aria-hidden="true" />

      <header className="bb-home-head">
        <p className="bb-eyebrow bb-rise">Home base</p>
        <p className="bb-note bb-rise" style={{ "--i": 1 } as CSSProperties}>
          {plan.caption}
        </p>
      </header>

      {/* The race: every row is moved to its place by its rank */}
      <div className="bb-home-hero">
        <ol
          className={raceClass}
          style={{ "--bb-home-n": plan.rows.length } as CSSProperties}
          aria-label={plan.chartLabel}
        >
          {plan.rows.map((row, i) => (
            <li
              key={row.key}
              className={[
                "bb-home-ao",
                i === 0 ? "bb-home-ao--home" : "",
                plan.solo ? "bb-home-in" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              style={
                {
                  "--bb-home-c": row.color,
                  "--bb-home-rank": i,
                } as CSSProperties
              }
            >
              <div className="bb-home-body">
                <div
                  className={
                    row.name.length > 12
                      ? "bb-home-name bb-home-name--long"
                      : "bb-home-name"
                  }
                >
                  <span>{row.name}</span>
                  {i === 0 && plan.crowned ? (
                    <svg
                      className="bb-home-crown"
                      viewBox="0 0 24 24"
                      aria-hidden="true"
                    >
                      <path d="M2.5 19.5 1.5 7.2l5.9 4.6L12 3.5l4.6 8.3 5.9-4.6-1 12.3Z" />
                    </svg>
                  ) : null}
                </div>
                <div className="bb-home-lane">
                  {i === 0 ? <span className="bb-home-halo" /> : null}
                  <div className="bb-home-track">
                    <span className="bb-home-bar" />
                    {plan.cells ? (
                      <span
                        className="bb-home-cells"
                        style={
                          { "--bb-home-cells": plan.cells } as CSSProperties
                        }
                      />
                    ) : null}
                  </div>
                  <div className="bb-home-tip">
                    <span className="bb-home-count">0</span>
                  </div>

                  {/* the shovel flag, for the one that wins */}
                  {i === 0 ? (
                    <svg
                      ref={flag}
                      className="bb-home-flag"
                      viewBox="0 0 36 48"
                      aria-hidden="true"
                    >
                      <defs>
                        <linearGradient
                          id="bb-home-cloth-fill"
                          x1="0"
                          y1="0"
                          x2="1"
                          y2="1"
                        >
                          <stop offset="0" stopColor="#ffb347" />
                          <stop offset="0.55" stopColor="#ff7a3d" />
                          <stop offset="1" stopColor="#d9481c" />
                        </linearGradient>
                      </defs>
                      <path
                        className="bb-home-flag-blade"
                        d="M3.2 37.5h9.6v4.2c0 3.4-2.1 5.6-4.8 6.3-2.7-.7-4.8-2.9-4.8-6.3Z"
                      />
                      <path className="bb-home-flag-shaft" d="M8 9v30" />
                      <path
                        className="bb-home-flag-grip"
                        d="M4.2 2.2h7.6L10 8.6H6Z"
                      />
                      <g className="bb-home-flag-cloth">
                        <path
                          fill="url(#bb-home-cloth-fill)"
                          d="M9.6 11.4c5.2-3.6 9.6 3.4 15 1.2 3-1.2 5.6-2.6 8.6-2.2v15.2c-3-.4-5.6 1-8.6 2.2-5.4 2.2-9.8-4.8-15-1.2Z"
                        />
                        <path
                          className="bb-home-flag-stripe"
                          d="M9.6 16.5c5.2-3.6 9.6 3.4 15 1.2 3-1.2 5.6-2.6 8.6-2.2M9.6 21.5c5.2-3.6 9.6 3.4 15 1.2 3-1.2 5.6-2.6 8.6-2.2"
                        />
                      </g>
                    </svg>
                  ) : null}
                </div>
              </div>
            </li>
          ))}
        </ol>
      </div>

      {/* The calendar while the race runs; then the verdict takes its place */}
      <div className="bb-home-foot">
        <div className="bb-home-ticker" aria-hidden="true">
          <div className="bb-home-ticker-in bb-fade">
            <span className="bb-home-ticker-year">{data.year}</span>
            <span ref={month} className="bb-home-ticker-month">
              January
            </span>
          </div>
        </div>

        <div className="bb-home-payoff">
          <h2 className={titleClass}>
            {plan.kind === "solo" ? (
              <>
                One AO. <span className="bb-fire">All in.</span>
              </>
            ) : plan.kind === "tie" ? (
              <>
                Too close <span className="bb-fire">to call.</span>
              </>
            ) : (
              <>
                <span className="bb-home-winner">{data.home.name}</span> is
                home.
              </>
            )}
          </h2>
          <p
            className="bb-lede bb-home-lede"
            style={{ "--i": 1 } as CSSProperties}
          >
            {plan.lede}
          </p>
          {plan.stats.length ? (
            <div
              className="bb-home-stats"
              style={{ "--i": 2 } as CSSProperties}
            >
              {plan.stats.map((stat) => (
                <div key={stat.label} className="bb-stat">
                  <b>{stat.value}</b>
                  <span>{stat.label}</span>
                </div>
              ))}
            </div>
          ) : null}
          {plan.region || plan.first ? (
            <p className="bb-home-meta" style={{ "--i": 3 } as CSSProperties}>
              {plan.region ? (
                <span>
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fillRule="evenodd"
                      d="M12 2a7.5 7.5 0 0 0-7.5 7.5C4.5 15 12 22.5 12 22.5s7.5-7.5 7.5-13A7.5 7.5 0 0 0 12 2Zm0 10.2a2.8 2.8 0 1 1 0-5.6 2.8 2.8 0 0 1 0 5.6Z"
                    />
                  </svg>
                  {plan.region}
                </span>
              ) : null}
              {plan.first ? (
                <span>
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M4.5 2.5h2.2V4H20l-3 4.6 3 4.6H6.7v8.3H4.5Z" />
                  </svg>
                  {plan.first}
                </span>
              ) : null}
            </p>
          ) : null}
        </div>
      </div>
    </section>
  );
}
