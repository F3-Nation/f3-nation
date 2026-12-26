"use client";

import type { CSSProperties } from "react";
import { useEffect, useRef } from "react";
import type { ViewPerson } from "@/lib/breakdown/view";
import type { SceneProps } from "../../scene";
import type { FightStory, SoloStat, SoloStory } from "./versus-story";
import { Face } from "../../face";
import { countUp } from "../../motion";
import { useSceneTimers } from "../../scene";
import { buildVersusStory } from "./versus-story";
import "./versus.css";

/** Inline custom properties for the stylesheet's delays and bar lengths. */
const vars = (values: Record<`--${string}`, string | number>) =>
  values as CSSProperties;

const said = (stat: SoloStat) =>
  `${stat.value.toLocaleString("en-US")} ${stat.label}`;

/** A number that counts up into place once its turn comes. */
function Count({
  to,
  ms,
  delay,
  className,
}: {
  to: number;
  ms: number;
  delay: number;
  className?: string;
}) {
  const el = useRef<HTMLElement>(null);
  const { cleanup } = useSceneTimers();
  useEffect(() => {
    cleanup(countUp(el.current, to, ms, { delay }));
  }, [cleanup, to, ms, delay]);
  return (
    <b ref={el} className={className}>
      0
    </b>
  );
}

/** He posted last year too: the tale of the tape. */
function Fight({ story, pax }: { story: FightStory; pax: ViewPerson }) {
  const { verdict } = story;
  const after = vars({ "--d": `${story.verdictDelay}ms` });
  return (
    <>
      <p className="bb-eyebrow bb-versus-eyebrow bb-fade">
        You vs you <span>&middot; tale of the tape</span>
      </p>

      <div className="bb-versus-corners">
        <div className="bb-versus-corner bb-versus-corner--prev">
          <span className="bb-versus-ring bb-versus-ring--prev">
            <Face className="bb-versus-face" person={pax} />
            {verdict.kind === "loss" ? (
              <span
                className="bb-versus-belt bb-versus-belt--prev"
                style={after}
              >
                {verdict.belt}
              </span>
            ) : null}
          </span>
          <span className="bb-versus-corner-text">
            <b>{story.previousYear}</b>
            <small>you</small>
          </span>
        </div>
        <div className="bb-versus-vs" aria-hidden="true">
          <i className="bb-versus-vs-ring" />
          <span>VS</span>
        </div>
        <div className="bb-versus-corner bb-versus-corner--cur">
          <span className="bb-versus-ring bb-versus-ring--cur">
            <Face className="bb-versus-face" person={pax} />
            {verdict.kind === "win" ? (
              <span
                className="bb-versus-belt bb-versus-belt--cur"
                style={after}
              >
                {verdict.belt}
              </span>
            ) : null}
          </span>
          <span className="bb-versus-corner-text">
            <b>{story.year}</b>
            <small>you</small>
          </span>
        </div>
      </div>

      <ol className="bb-versus-tape">
        {story.rows.map((row) => (
          <li
            key={row.key}
            className={`bb-versus-bout bb-versus-bout--${row.winner}`}
            style={vars({
              "--d": `${row.delay}ms`,
              "--pw": row.prevW,
              "--cw": row.curW,
            })}
          >
            <span className="bb-sr">{row.said}</span>
            <div className="bb-versus-bout-head" aria-hidden="true">
              <Count
                className="bb-versus-num bb-versus-num--prev"
                to={row.previous}
                ms={800}
                delay={row.delay + 60}
              />
              <span className="bb-versus-label">{row.label}</span>
              <Count
                className="bb-versus-num bb-versus-num--cur"
                to={row.current}
                ms={800}
                delay={row.delay + 60}
              />
            </div>
            <div className="bb-versus-bout-bars" aria-hidden="true">
              <span className="bb-versus-track bb-versus-track--prev">
                <span className="bb-versus-bar">
                  <i className="bb-versus-fill" />
                  {row.winner === "prev" ? (
                    <i className="bb-versus-spark" />
                  ) : null}
                </span>
              </span>
              <span className={`bb-versus-delta bb-versus-delta--${row.tone}`}>
                {row.chip}
              </span>
              <span className="bb-versus-track bb-versus-track--cur">
                <span className="bb-versus-bar">
                  <i className="bb-versus-fill" />
                  {row.winner === "cur" ? (
                    <i className="bb-versus-spark" />
                  ) : null}
                </span>
              </span>
            </div>
          </li>
        ))}
      </ol>

      <div className="bb-versus-call">
        <h2
          className={
            verdict.kind === "win"
              ? "bb-versus-verdict"
              : "bb-versus-verdict bb-versus-verdict--long"
          }
          style={after}
        >
          {verdict.head} <span className="bb-fire">{verdict.tail}</span>
        </h2>
        <p className="bb-lede bb-versus-swing" style={after}>
          {story.swing.tag ? <small>{story.swing.tag}</small> : null}
          <strong>{story.swing.lead}</strong>
          {story.swing.rest}
        </p>
        {story.through ? (
          <p className="bb-note bb-versus-through" style={after}>
            {story.previousThrough ? (
              <>
                {story.year} counted through <b>{story.through}</b>,{" "}
                {story.previousYear} through <b>{story.previousThrough}</b>
              </>
            ) : (
              <>
                Both years counted through <b>{story.through}</b>
              </>
            )}
          </p>
        ) : null}
      </div>

      <div
        className={
          verdict.kind === "loss"
            ? "bb-versus-flash bb-versus-flash--loss"
            : "bb-versus-flash"
        }
        style={after}
        aria-hidden="true"
      />
    </>
  );
}

/** Nobody in the other corner: the line from day one, and where it has got to. */
function Solo({ story, pax }: { story: SoloStory; pax: ViewPerson }) {
  const line = story.timeline;
  return (
    <>
      <header>
        <p className="bb-eyebrow bb-rise">You vs you</p>
        <h2
          className="bb-title bb-versus-solo-title bb-rise"
          style={vars({ "--i": 1 })}
        >
          {story.titleLead} <span className="bb-fire">{story.titleFire}</span>
        </h2>
      </header>

      <div className="bb-versus-solo-ring">
        <div className="bb-versus-empty-corner">
          <span className="bb-versus-empty-cap">{story.emptyCaption}</span>
          <div className="bb-versus-placard-hang">
            <div className="bb-versus-placard">
              <small>Coming in {story.nextYear}</small>
              <b>
                You vs. this guy
                <svg
                  className="bb-versus-arrow"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M4 12h16M13 5l7 7-7 7" />
                </svg>
              </b>
            </div>
          </div>
        </div>
        <div className="bb-versus-champ">
          <span className="bb-versus-ring bb-versus-ring--cur">
            <Face className="bb-versus-face" person={pax} />
            <span className="bb-versus-champ-tag">{story.year} you</span>
          </span>
        </div>
      </div>

      <div className="bb-versus-story">
        <p className="bb-sr">{said(story.hero)}.</p>
        <div
          className="bb-versus-hero"
          style={vars({
            "--chars": story.hero.value.toLocaleString("en-US").length,
          })}
          aria-hidden="true"
        >
          <Count
            className="bb-num bb-versus-hero-num bb-fire"
            to={story.hero.value}
            ms={1500}
            delay={800}
          />
          <span className="bb-versus-hero-label">{story.hero.label}</span>
        </div>

        <div className="bb-versus-tl">
          <span className="bb-sr">{line.said}</span>
          <div className="bb-versus-tl-line" aria-hidden="true">
            <div className="bb-versus-tl-live">
              {line.ticks.map((tick, i) => (
                <i
                  key={i}
                  className={
                    tick.q
                      ? "bb-versus-tl-tick bb-versus-tl-tick--q"
                      : "bb-versus-tl-tick"
                  }
                  style={{
                    left: `${tick.x}%`,
                    background: tick.color,
                    ...vars({ "--t": `${tick.delay}ms` }),
                  }}
                />
              ))}
              <div className="bb-versus-tl-draw">
                {line.segments.map((seg) => (
                  <i
                    key={seg.kind}
                    className={`bb-versus-tl-seg bb-versus-tl-seg--${seg.kind}`}
                    style={{ left: `${seg.from}%`, width: `${seg.width}%` }}
                  />
                ))}
              </div>
              <i className="bb-versus-tl-origin" />
              <div className="bb-versus-tl-travel">
                <i className="bb-versus-tl-head" />
              </div>
            </div>
            <i className="bb-versus-tl-next" />
          </div>
          <div className="bb-versus-tl-marks" aria-hidden="true">
            {line.marks.map((mark) => (
              <span key={mark.label + mark.x} style={{ left: `${mark.x}%` }}>
                {mark.label}
              </span>
            ))}
          </div>
          <div className="bb-versus-tl-ends" aria-hidden="true">
            <div className="bb-versus-tl-start">
              <small>{line.startLabel}</small>
              <b>{line.startDate}</b>
            </div>
            <div className="bb-versus-tl-today">
              <small>{line.endLabel}</small>
              <b>{line.endDate}</b>
            </div>
            <div className="bb-versus-tl-then">
              <small>Next</small>
              <b>{story.nextYear}</b>
            </div>
          </div>
        </div>
      </div>

      <div className="bb-versus-stats">
        <p className="bb-sr">{story.stats.map(said).join(", ")}.</p>
        {story.stats.map((stat, i) => (
          <div
            key={stat.label}
            className="bb-stat"
            style={vars({ "--i": i })}
            aria-hidden="true"
          >
            <Count to={stat.value} ms={900} delay={3200 + i * 110} />
            <span>{stat.label}</span>
          </div>
        ))}
      </div>

      <div className="bb-versus-outro">
        <p className="bb-lede bb-versus-closing">{story.closing}</p>
      </div>
    </>
  );
}

/**
 * You vs you: this year's man against last year's, as a title fight. A tale
 * of the tape for a man with a last year to compare; for a rookie, or when
 * there are no numbers for last year, the other corner is empty and the line
 * from his first day runs to today instead.
 */
export function VersusScene({ data }: SceneProps) {
  const story = buildVersusStory(data);
  return (
    <section
      className={
        story.variant === "fight"
          ? "bb-scene bb-versus-scene"
          : "bb-scene bb-versus-scene bb-versus-scene--solo"
      }
    >
      <div className="bb-versus-arena" aria-hidden="true">
        <i className="bb-versus-beam bb-versus-beam--steel" />
        <i className="bb-versus-beam bb-versus-beam--ember" />
      </div>
      {story.variant === "fight" ? (
        <Fight story={story} pax={data.pax} />
      ) : (
        <Solo story={story} pax={data.pax} />
      )}
    </section>
  );
}
