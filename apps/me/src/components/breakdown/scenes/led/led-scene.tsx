"use client";

import type { CSSProperties } from "react";
import { useEffect, useRef } from "react";
import type { SceneProps } from "../../scene";
import type { Stub } from "./telling";
import { Face } from "../../face";
import { countUp, reducedMotion } from "../../motion";
import { useSceneTimers } from "../../scene";
import { goldBurst } from "./burst";
import { startRanks } from "./ranks";
import { ledTelling, openTelling, scaleNote } from "./telling";
import "./led.css";

/** When the gold flies: just after his first Q is stamped. */
const STAMP_BURST_MS = 3650;

/** Custom properties for an inline style. */
const vars = (props: Record<`--${string}`, string | number>) =>
  props as CSSProperties;

/**
 * His Qs as ticket stubs. The roll needs them twice to come round without
 * a seam; the second set is for the eye only.
 */
function Stubs({ stubs, echo = false }: { stubs: Stub[]; echo?: boolean }) {
  return stubs.map((stub, index) => (
    <li
      key={index}
      className={echo ? "bb-led-stub bb-led-stub--echo" : "bb-led-stub"}
      aria-hidden={echo ? "true" : undefined}
      style={vars({ "--c": stub.color })}
    >
      <span className="bb-led-stub-main">
        <b>{stub.headline}</b>
        {stub.detail ? <span>{stub.detail}</span> : null}
      </span>
      <span className="bb-led-stub-date">
        <small>{stub.month}</small>
        {stub.day}
      </span>
    </li>
  ));
}

/** The shovel flag, planted beside the man out front. */
function ShovelFlag() {
  return (
    <svg className="bb-led-flag" viewBox="0 0 44 72">
      <path className="bb-led-flag-grip" d="M5 2.5 h8 l-1.6 6 h-4.8 Z" />
      <rect
        className="bb-led-flag-shaft"
        x="8"
        y="8"
        width="2"
        height="48"
        rx="1"
      />
      <path
        className="bb-led-flag-blade"
        d="M3.5 54 h11 v7 q0 6.5 -5.5 9 q-5.5 -2.5 -5.5 -9 Z"
      />
      <ellipse className="bb-led-flag-dirt" cx="9" cy="69.5" rx="10" ry="3" />
      <g className="bb-led-flag-cloth">
        <path d="M10 12 C17 8 24 16 31 12 S39 10 43 12 V31 C37 29 31 35 24 31 S16 29 10 33 Z" />
        <text x="26.5" y="26.5" textAnchor="middle">
          F3
        </text>
      </g>
    </svg>
  );
}

/**
 * You Led: the men at his Qs form up in ranks facing him and his shovel
 * flag, one figure for every man at every beatdown he led, with his set
 * list, his biggest crowd, where he leads most and the months he did it.
 * A man who didn't Q this year sees the same ranks facing an open, lit spot,
 * and a nudge to take it.
 */
export function LedScene({ data }: SceneProps) {
  const { cleanup, later } = useSceneTimers();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frontRef = useRef<HTMLDivElement>(null);
  const leaderRef = useRef<HTMLDivElement>(null);
  const countRef = useRef<HTMLSpanElement>(null);
  const tallyRef = useRef<HTMLElement>(null);
  const scaleRef = useRef<HTMLSpanElement>(null);
  const setViewRef = useRef<HTMLDivElement>(null);
  const stampRef = useRef<HTMLDivElement>(null);
  const confettiRef = useRef<HTMLCanvasElement>(null);

  const tell = ledTelling(data);
  const open = openTelling(data);
  const led = tell.count > 0;

  useEffect(() => {
    const told = ledTelling(data);
    // What this run starts is stopped when the scene goes, and here too,
    // so a year handed over afresh never leaves two sets of ranks running
    const stops: (() => void)[] = [];
    const own = (stop: () => void) => {
      stops.push(stop);
      cleanup(stop);
    };

    const count = countRef.current;
    if (count) {
      count.classList.remove("bb-led-count--done");
      count.textContent = "0";
      own(
        countUp(count, told.count, 1300, {
          delay: 150,
          done: () => count.classList.add("bb-led-count--done"),
        }),
      );
    }

    // Roll the stubs only when they don't all fit. The second set that
    // makes the roll seamless is there all along, hidden until it is needed.
    const view = setViewRef.current;
    const track = view?.firstElementChild;
    if (view && track instanceof HTMLElement) {
      const measure = () => {
        const once = track.scrollWidth / (track.dataset.run ? 2 : 1);
        // With less motion the row stays still, so it is his to scroll: by
        // a drag, which must not change the scene, or by the arrow keys
        const over = once > view.clientWidth + 1;
        if (over && reducedMotion()) {
          view.tabIndex = 0;
          view.setAttribute("role", "group");
          view.setAttribute("aria-label", "Your Qs, scroll sideways for more");
          view.dataset.bbHold = "";
        } else {
          view.removeAttribute("tabindex");
          view.removeAttribute("role");
          view.removeAttribute("aria-label");
          delete view.dataset.bbHold;
        }
        if (over && !reducedMotion()) {
          const seconds = Math.max(16, Math.round(once / 30));
          track.style.animationDuration = `${seconds}s`;
          track.dataset.run = "true";
        } else {
          track.style.animationDuration = "";
          delete track.dataset.run;
        }
      };
      measure();
      if (typeof ResizeObserver === "function") {
        const observer = new ResizeObserver(measure);
        observer.observe(view);
        own(() => observer.disconnect());
      }
    }

    const canvas = canvasRef.current;
    if (canvas) {
      const tally = tallyRef.current;
      const scale = scaleRef.current;
      own(
        startRanks(
          { canvas, front: frontRef.current, leader: leaderRef.current },
          {
            led: told.count > 0,
            total: told.paxLed,
            colors: told.colors,
            seed: told.count * 7919 + told.paxLed,
          },
          {
            onTally: (men) => {
              if (tally) tally.textContent = men.toLocaleString("en-US");
            },
            onScale: (per) => {
              if (scale) {
                scale.textContent = scaleNote(per, told.counted, told.count);
              }
            },
          },
        ),
      );
    }

    if (told.vq && !reducedMotion()) {
      let gone = false;
      own(() => {
        gone = true;
      });
      later(() => {
        const confetti = confettiRef.current;
        const stamp = stampRef.current;
        if (!gone && confetti && stamp) own(goldBurst(confetti, stamp));
      }, STAMP_BURST_MS);
    }

    return () => {
      for (const stop of stops.splice(0)) stop();
    };
  }, [data, cleanup, later]);

  return (
    <section className="bb-scene bb-led">
      <div className="bb-led-sky" aria-hidden="true" />

      {led ? (
        <>
          <p className="bb-eyebrow bb-rise">You led</p>
          <h2 className="bb-led-head">
            <span
              ref={countRef}
              className="bb-num bb-fire bb-led-count"
              style={{ minWidth: `${String(tell.count).length}ch` }}
            >
              {tell.count}
            </span>{" "}
            <span
              className="bb-led-head-text bb-rise"
              style={vars({ "--i": 2 })}
            >
              {tell.timesWord} you <br />
              took the Q
            </span>
          </h2>
          {tell.vq ? (
            <p
              className="bb-lede bb-led-vq-line bb-rise"
              style={vars({ "--bb-delay": "3000ms" })}
            >
              You took your first Q on <strong>{tell.vq.long}</strong>.{" "}
              {tell.vq.after}
            </p>
          ) : null}
        </>
      ) : (
        <>
          <p className="bb-eyebrow bb-rise">The Q</p>
          <h2
            className="bb-title bb-led-open-title bb-rise"
            style={vars({ "--i": 1 })}
          >
            The spot out front <span className="bb-fire">is open.</span>
          </h2>
        </>
      )}

      {/* The ranks, formed up on the man out front and his shovel flag */}
      <div
        className={
          !led
            ? "bb-led-hero bb-led-hero--open"
            : tell.paxLed === 0
              ? "bb-led-hero bb-led-hero--alone"
              : "bb-led-hero"
        }
      >
        <canvas ref={canvasRef} aria-hidden="true" />

        <div ref={frontRef} className="bb-led-front" aria-hidden="true">
          {led ? (
            <div ref={leaderRef} className="bb-led-q">
              <div className="bb-led-q-in bb-pop">
                <Face person={data.pax} className="bb-led-q-face" />
                <span className="bb-led-q-body" />
              </div>
            </div>
          ) : (
            <>
              <span className="bb-led-beam" />
              <span className="bb-led-you">You?</span>
              <svg className="bb-led-ghost" viewBox="0 0 40 66">
                <ellipse cx="20" cy="62" rx="19" ry="4" />
                <g className="bb-led-ghost-man">
                  <circle cx="20" cy="13" r="11" />
                  <path d="M7 61 V42 a13 13 0 0 1 26 0 V61 Z" />
                </g>
              </svg>
            </>
          )}
          <ShovelFlag />
        </div>

        {tell.vq ? (
          <div ref={stampRef} className="bb-led-vq" aria-hidden="true">
            <small>First Q</small>
            <b>VQ</b>
            <span>
              {tell.vq.month} {tell.vq.day}
            </span>
          </div>
        ) : null}
      </div>

      {led ? (
        <>
          {/* how many men that was */}
          {tell.paxLed > 0 ? (
            <div className="bb-led-tally bb-fade">
              <p className="bb-led-tally-line">
                <b
                  ref={tallyRef}
                  className="bb-fire"
                  style={{
                    minWidth: `${tell.paxLed.toLocaleString("en-US").length}ch`,
                  }}
                >
                  {tell.paxLed.toLocaleString("en-US")}
                </b>{" "}
                PAX led
              </p>
              <p className="bb-note">
                <span ref={scaleRef}>
                  {scaleNote(1, tell.counted, tell.count)}
                </span>{" "}
                {tell.average}
              </p>
            </div>
          ) : (
            <p className="bb-lede bb-led-solo bb-fade">
              {tell.counted === 0
                ? "The headcount wasn't recorded. You led all the same."
                : tell.counted === tell.count
                  ? "Nobody else made it out. You led anyway."
                  : "The headcount wasn't recorded for all of them. You led all the same."}
            </p>
          )}

          {/* every time he did it */}
          {tell.stubs.length ? (
            <div className="bb-led-set bb-fade">
              <p className="bb-led-label">
                {tell.stubs.some((stub) => stub.titled)
                  ? "Your set list"
                  : tell.count === 1
                    ? "Your Q"
                    : "Your Qs"}
              </p>
              <div ref={setViewRef} className="bb-led-set-view">
                <ul className="bb-led-set-track">
                  <Stubs stubs={tell.stubs} />
                  <Stubs stubs={tell.stubs} echo />
                </ul>
              </div>
            </div>
          ) : null}

          {tell.facts ? (
            <div className="bb-led-facts bb-rise">
              {tell.facts.biggest ? (
                <p className="bb-led-fact bb-led-fact--wide">
                  <b>{tell.facts.biggest.men}</b>
                  <span>Biggest crowd</span>
                  <small>{tell.facts.biggest.what}</small>
                </p>
              ) : null}
              {tell.facts.favorite ? (
                <p className="bb-led-fact">
                  <b style={{ color: tell.facts.favorite.color }}>
                    {tell.facts.favorite.count}
                  </b>
                  <span className="bb-led-fact-wrap">
                    {tell.facts.favorite.label}
                  </span>
                </p>
              ) : null}
              <div className="bb-led-fact bb-led-fact--months">
                <div
                  className="bb-led-bars"
                  role="img"
                  aria-label="Your Qs by month"
                >
                  {tell.facts.months.map((month, index) => (
                    <i
                      key={index}
                      className={month.peak ? "bb-led-bars-peak" : undefined}
                      style={{
                        height: `${month.height}%`,
                        ...vars({ "--i": index }),
                      }}
                    />
                  ))}
                </div>
                <span>Qs by month</span>
                {tell.facts.busiest ? (
                  <small>Most in {tell.facts.busiest}</small>
                ) : null}
              </div>
            </div>
          ) : null}
        </>
      ) : (
        /* The way to take it */
        <div className="bb-led-open bb-rise">
          <p className="bb-lede">
            Every man leads. {open.year}
            {open.still ? " still" : ""} has a Q with your name on it.
            {open.ledBefore ? " You've done it before." : ""}
          </p>
          <p className="bb-led-ask">
            <b>Take the Q.</b> Ask your Site Q for an open date.
          </p>
        </div>
      )}

      <canvas
        ref={confettiRef}
        className="bb-led-confetti"
        aria-hidden="true"
      />
    </section>
  );
}
