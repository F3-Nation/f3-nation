"use client";

import type { CSSProperties } from "react";
import { useEffect, useRef } from "react";
import type { SceneProps } from "../../scene";
import { countUp, loop, reducedMotion } from "../../motion";
import { useSceneTimers } from "../../scene";
import { factsOf, ledeOf } from "./copy";
import { EmberPile, landingTimes } from "./ember-pile";
import { fitLegend, legendOf } from "./legend";
import "./count.css";

/**
 * The Count: every post of his year drops in as an ember and stacks into a
 * pile, and the number counts up as they land.
 */
export function CountScene({ data }: SceneProps) {
  const { cleanup } = useSceneTimers();
  const host = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const pit = useRef<HTMLDivElement>(null);
  const num = useRef<HTMLSpanElement>(null);
  const first = useRef<HTMLElement>(null);
  const key = useRef<HTMLUListElement>(null);

  const n = data.totals.posts;
  const posted = data.complete ? "You posted" : "You've posted";
  const times = `${n === 1 ? "time" : "times"} in ${data.year}`;
  const lede = ledeOf(data);
  const facts = factsOf(data);
  const legend = legendOf(data);
  // a man with one post has one AO: there are no more to count
  const aos = n > 1 ? data.aos.length : 0;
  const more = aos - legend.length;
  const legendLabel = `One ember for every post, coloured by AO: ${legend
    .map((ao) => (ao.posts === null ? ao.name : `${ao.name} ${ao.posts}`))
    .join(", ")}`;

  // One ember per post on the list. When the last one lands is when the
  // words come in.
  const dots = data.posts.length;
  const lands = landingTimes(dots)[dots - 1] ?? 0;
  const counted = facts[0]?.value ?? null;

  useEffect(() => {
    const hostEl = host.current;
    const canvasEl = canvas.current;
    const pitEl = pit.current;
    const numEl = num.current;
    const keyEl = key.current;
    if (!hostEl || !canvasEl || !pitEl || !numEl || !keyEl) return;

    const show = (landed: number) => {
      numEl.textContent = landed.toLocaleString("en-US");
    };
    numEl.classList.remove(
      "bb-count-num--on",
      "bb-count-num--landed",
      "bb-count-num--only",
    );

    const pile = new EmberPile({
      canvas: canvasEl,
      pit: pitEl,
      colors: data.posts.map((post) => post.color),
      // one dot per post, so the number is just how many have landed (or
      // that share of a count too long for the list); it isn't there at
      // all until the first one has
      onCount: (landed) => {
        show(landed >= dots ? n : Math.round((landed / dots) * n));
        numEl.classList.add("bb-count-num--on");
      },
      // a man's only one arrives and lands in the same moment
      onLanded: () =>
        numEl.classList.add(
          dots === 1 ? "bb-count-num--only" : "bb-count-num--landed",
        ),
    });
    const still = reducedMotion() || !dots;
    const draw = () => {
      fitLegend(keyEl, aos);
      if (pile.layout() && still) pile.still();
    };

    // (hidden or not, it holds its place, so nothing moves when it shows)
    show(n);
    if (still) numEl.classList.add("bb-count-num--on", "bb-count-num--landed");
    draw();
    if (!still) cleanup(loop((dt, elapsed) => pile.frame(dt, elapsed)));

    // the pit is whatever room the words leave, so it moves when they do
    if (typeof ResizeObserver === "function") {
      const watch = new ResizeObserver(draw);
      watch.observe(hostEl);
      watch.observe(pitEl);
      cleanup(() => watch.disconnect());
    }
    // the legend is measured in whatever font is there: again once it's in
    let here = true;
    cleanup(() => {
      here = false;
    });
    const fonts = (document as { fonts?: { ready?: Promise<unknown> } }).fonts;
    void fonts?.ready?.then(() => {
      if (here) draw();
    });

    if (counted !== null && counted > 1) {
      cleanup(countUp(first.current, counted, 1100, { delay: lands + 420 }));
    }
  }, [data, cleanup, n, dots, aos, lands, counted]);

  return (
    <section
      ref={host}
      className="bb-scene bb-count-scene"
      style={{ "--bb-count-reveal": `${lands + 260}ms` } as CSSProperties}
    >
      {/* one ember per post, falling through the whole stage into a pile */}
      <canvas ref={canvas} className="bb-count-canvas" aria-hidden="true" />

      <p className="bb-eyebrow bb-rise">{posted}</p>
      <h2
        className="bb-count-head"
        aria-label={`${n.toLocaleString("en-US")} ${times}`}
      >
        <span
          ref={num}
          className="bb-num bb-fire bb-count-num"
          aria-hidden="true"
        >
          {n.toLocaleString("en-US")}
        </span>
        <span
          className="bb-title bb-rise bb-count-times bb-count-late"
          aria-hidden="true"
        >
          {times}
        </span>
      </h2>

      <p
        className="bb-lede bb-rise bb-count-lede bb-count-late"
        style={{ "--i": 2 } as CSSProperties}
      >
        {lede.lead}
        <strong>{lede.loud}</strong>
        {lede.tail}
      </p>

      {facts.length > 0 ? (
        <div
          className="bb-count-facts bb-rise bb-count-late"
          style={{ "--i": 4 } as CSSProperties}
        >
          {facts.map((fact, i) => (
            <div key={fact.label} className="bb-stat">
              <b ref={i === 0 ? first : undefined}>{fact.text}</b>
              <span>{fact.label}</span>
            </div>
          ))}
        </div>
      ) : null}

      <div ref={pit} className="bb-count-pit" aria-hidden="true" />

      <ul
        ref={key}
        className="bb-count-legend bb-fade bb-count-late"
        style={{ "--i": 7 } as CSSProperties}
        aria-label={legendLabel}
      >
        {legend.map((ao) => (
          <li key={ao.key} data-ao="">
            <i style={{ color: ao.color }} />
            <span>{ao.name}</span>
            {ao.posts !== null ? <b>{ao.posts}</b> : null}
          </li>
        ))}
        {aos > 0 ? (
          <li className="bb-count-legend-more" hidden={more <= 0}>
            {`+${more} more`}
          </li>
        ) : null}
      </ul>
    </section>
  );
}
