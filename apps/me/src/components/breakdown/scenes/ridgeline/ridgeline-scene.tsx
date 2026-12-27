"use client";

import type { CSSProperties } from "react";
import { useEffect, useMemo, useRef } from "react";
import { ease, fitCanvas, tween } from "../../motion";
import type { SceneProps } from "../../scene";
import { useSceneTimers } from "../../scene";
import { readMonths, readWeek } from "./ridge-model";
import { paintRidge, ridgeBox, summitPoint } from "./ridge-paint";
import "./ridgeline.css";

/**
 * Your rhythm: his twelve months as a ridgeline before dawn, a shovel flag
 * planted on the best of them, and his week as seven bars standing in the
 * same ground.
 */
export function RidgelineScene({ data }: SceneProps) {
  const { cleanup } = useSceneTimers();
  const root = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const head = useRef<HTMLElement>(null);
  const summit = useRef<HTMLDivElement>(null);
  const glow = useRef<HTMLDivElement>(null);
  const flag = useRef<HTMLDivElement>(null);
  const tag = useRef<HTMLParagraphElement>(null);

  // One range for the life of the scene: the rise below starts over
  // whenever it is handed a new one
  const months = useMemo(() => readMonths(data), [data]);
  const week = useMemo(() => readWeek(data), [data]);
  const range = months.range;

  useEffect(() => {
    const host = root.current;
    const canvasEl = canvas.current;
    const headEl = head.current;
    const summitEl = summit.current;
    const glowEl = glow.current;
    const flagEl = flag.current;
    const tagEl = tag.current;
    if (
      !host ||
      !canvasEl ||
      !headEl ||
      !summitEl ||
      !glowEl ||
      !flagEl ||
      !tagEl
    ) {
      return;
    }

    let ctx: CanvasRenderingContext2D | null = null;
    let box = ridgeBox(1, 1, 0);
    let progress = 0;

    // Measure the stage, and put the flag and the light where the summit is
    const layout = () => {
      ctx = fitCanvas(canvasEl)?.ctx ?? null;
      const width = canvasEl.offsetWidth || 1;
      const height = canvasEl.offsetHeight || 1;
      box = ridgeBox(width, height, headEl.offsetTop + headEl.offsetHeight);

      const { x, y } = summitPoint(range, box);
      summitEl.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      glowEl.style.left = `${x.toFixed(1)}px`;
      glowEl.style.top = `${y.toFixed(1)}px`;
      // the cloth flies right, unless that would take it off the edge
      flagEl.classList.toggle("bb-ridgeline-flag--left", x > width - 40);
      const tagWidth = tagEl.offsetWidth;
      const tagLeft = Math.max(
        12,
        Math.min(x - tagWidth / 2, width - 12 - tagWidth),
      );
      tagEl.style.left = `${(tagLeft - x).toFixed(1)}px`;
      host.style.setProperty(
        "--bb-ridgeline-summit",
        `${((x / width) * 100).toFixed(1)}%`,
      );
    };
    const draw = (t: number) => {
      progress = t;
      if (ctx) paintRidge(ctx, range, box, t);
    };

    layout();
    draw(0);
    cleanup(tween(2100, draw, { delay: 150, ease: ease.linear }));

    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(() => {
        layout();
        draw(progress);
      });
      observer.observe(canvasEl);
      // these two change size when the display face arrives
      observer.observe(headEl);
      observer.observe(tagEl);
      cleanup(() => observer.disconnect());
    }
  }, [cleanup, range]);

  return (
    <section ref={root} className="bb-scene bb-ridgeline">
      {/* His months, as a range of hills before dawn */}
      <div className="bb-ridgeline-range">
        <div className="bb-ridgeline-sky" aria-hidden="true">
          <span className="bb-ridgeline-stars" />
          <span className="bb-ridgeline-meteor" />
        </div>
        <div ref={glow} className="bb-ridgeline-glow" aria-hidden="true" />
        <canvas
          ref={canvas}
          className="bb-ridgeline-canvas"
          aria-hidden="true"
        />

        <header ref={head} className="bb-ridgeline-head">
          <p className="bb-eyebrow bb-rise">Your rhythm</p>
          <h2
            className="bb-title bb-rise"
            style={{ "--bb-delay": "2300ms" } as CSSProperties}
          >
            {months.sparse ? (
              <>
                One peak <span className="bb-fire">on the map.</span>
              </>
            ) : (
              <>
                <span className="bb-fire">{months.bestMonth}</span> was your
                summit.
              </>
            )}
          </h2>
          <p
            className="bb-lede bb-rise"
            style={{ "--bb-delay": "2700ms" } as CSSProperties}
          >
            {months.lede}
          </p>
          <p className="bb-sr">{months.spoken}</p>
        </header>

        {/* The shovel flag, planted where he peaked */}
        <div ref={summit} className="bb-ridgeline-summit">
          <p ref={tag} className="bb-ridgeline-tag">
            {months.bestMonth}: <span>{months.bestMonthPosts}</span>
          </p>
          <div ref={flag} className="bb-ridgeline-flag" aria-hidden="true">
            <svg viewBox="0 0 30 46">
              <defs>
                <linearGradient
                  id="bb-ridgeline-cloth"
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
              {/* the shovel's handle, its grip on top */}
              <path
                d="M4 5.5V46"
                stroke="#f6f2ea"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
              <rect
                x="1.1"
                y="0.9"
                width="5.8"
                height="4.6"
                rx="1.6"
                fill="none"
                stroke="#f6f2ea"
                strokeWidth="1.5"
              />
              <path
                className="bb-ridgeline-cloth"
                fill="url(#bb-ridgeline-cloth)"
                d="M5 8.5c4-2.4 7.4 1.6 11.6 0 4-1.5 7.4-2.6 11.4-.6v12.6c-4-2-7.4-.9-11.4.6-4.2 1.6-7.6-2.4-11.6 0z"
              />
            </svg>
          </div>
        </div>
      </div>

      {/* The ground they stand on, and his week standing in it */}
      <div className="bb-ridgeline-land">
        <ol className="bb-ridgeline-months" aria-hidden="true">
          {months.marks.map((month, i) => (
            <li
              key={month.label}
              className={
                month.best
                  ? "bb-ridgeline-month--best"
                  : month.future
                    ? "bb-ridgeline-month--future"
                    : month.flat
                      ? "bb-ridgeline-month--flat"
                      : undefined
              }
              style={{ "--i": i } as CSSProperties}
            >
              {month.initial}
            </li>
          ))}
        </ol>

        <div className="bb-ridgeline-week">
          <h3
            className="bb-ridgeline-week-title bb-rise"
            style={{ "--bb-delay": "3900ms" } as CSSProperties}
          >
            {week.before}
            <span className="bb-accent">{week.day}</span>
            {week.after}
          </h3>
          <p
            className="bb-ridgeline-week-sub bb-rise"
            style={{ "--bb-delay": "4100ms" } as CSSProperties}
          >
            {week.sub}
          </p>

          <ol className="bb-ridgeline-eq">
            {week.bars.map((bar, i) => (
              <li
                key={bar.label}
                className={
                  bar.best
                    ? "bb-ridgeline-slot--best"
                    : bar.posts === 0
                      ? "bb-ridgeline-slot--zero"
                      : undefined
                }
                style={
                  {
                    "--i": i,
                    "--bb-ridgeline-level": bar.fill,
                    "--bb-ridgeline-j1": bar.jumps[0],
                    "--bb-ridgeline-j2": bar.jumps[1],
                    "--bb-ridgeline-j3": bar.jumps[2],
                    "--bb-ridgeline-j4": bar.jumps[3],
                  } as CSSProperties
                }
              >
                <span className="bb-ridgeline-col" aria-hidden="true">
                  {bar.best ? <span className="bb-ridgeline-halo" /> : null}
                  {bar.posts > 0 ? (
                    <>
                      <span className="bb-ridgeline-track">
                        <span className="bb-ridgeline-bar" />
                      </span>
                      <span className="bb-ridgeline-count">{bar.posts}</span>
                    </>
                  ) : (
                    <span className="bb-ridgeline-stub" />
                  )}
                </span>
                <span className="bb-ridgeline-day" aria-hidden="true">
                  {bar.label}
                </span>
                <span className="bb-sr">{bar.spoken}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
