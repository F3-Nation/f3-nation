"use client";

import type { CSSProperties, MouseEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { reducedMotion } from "../../motion";
import type { SceneProps } from "../../scene";
import { useSceneTimers } from "../../scene";
import { celebrate } from "./confetti";
import { TrophyIcon } from "./icons";
import type { TrophyTier } from "@/lib/breakdown/trophies";
import { buildTrophies } from "@/lib/breakdown/trophies";
import { yearAhead } from "@/lib/breakdown/view";
import { LAND, layCase } from "./trophies";
import "./trophies.css";

/** How long each caption stays up. */
const CAPTION = 2600;
/** How long a medal he picked himself stays up before the cycle resumes. */
const PICK_HOLD = 6500;

type TierTally = Record<TrophyTier, number>;

/**
 * Size the medals to the case: as big as its rows of them, with their
 * names under them, will go.
 */
function fitMedals(grid: HTMLElement | null): void {
  if (!grid?.clientHeight) return;
  const names = Array.from(
    grid.querySelectorAll<HTMLElement>(".bb-trophies-name"),
  );
  let nameRoom = 0;
  for (let row = 0; row * 3 < names.length; row++) {
    nameRoom += Math.max(
      ...names.slice(row * 3, row * 3 + 3).map((name) => name.offsetHeight),
    );
  }
  const rows = Math.max(1, Math.ceil(names.length / 3));
  // per row: room above for the lift, the medal, a gap, the name, air
  const byHeight = ((grid.clientHeight - nameRoom) / rows - 11) / 1.17;
  const byWidth = (grid.clientWidth / 3) * 0.74;
  const size = Math.floor(Math.max(30, Math.min(byHeight, byWidth, 96)));
  grid.style.setProperty("--m", `${size}px`);
}

/** Sweep light across a medal that has already landed. */
function glint(grid: HTMLElement | null, index: number, ms: number): void {
  if (reducedMotion()) return;
  const cell = grid?.querySelectorAll(".bb-trophies-cell")[index];
  const light = cell?.querySelector(".bb-trophies-glint");
  if (!light || typeof light.animate !== "function") return;
  light.animate(
    [
      { transform: "translateX(-130%) skewX(-16deg)" },
      { transform: "translateX(130%) skewX(-16deg)" },
    ],
    { duration: ms, easing: "ease-in-out" },
  );
}

/**
 * Trophy Case: a cabinet with a socket for every trophy. The medals he
 * earned drop into theirs one after another, the count ticking up with
 * them, and then a caption walks through what each one was for.
 */
export function TrophiesScene({ data }: SceneProps) {
  const { cleanup, later } = useSceneTimers();
  // His year doesn't change while the scene is up: lay the case out once
  const [shelf] = useState(() =>
    layCase(buildTrophies(data), data.year, data.complete, yearAhead(data)),
  );
  /** The medal whose caption is up, or -1 before the first. */
  const [active, setActive] = useState(-1);
  const grid = useRef<HTMLDivElement>(null);
  const count = useRef<HTMLSpanElement>(null);
  const tierList = useRef<HTMLUListElement>(null);
  const confetti = useRef<HTMLCanvasElement>(null);
  // Where the caption's walk has got to, which medal is up, and until when
  // (Date.now()) the walk leaves his own pick alone
  const walk = useRef({ at: -1, on: -1, heldUntil: 0 });

  const { medals, tiers, earned, total, done, tour } = shelf;

  useEffect(() => {
    const still = reducedMotion();
    const state = walk.current;
    state.at = -1;
    state.on = -1;
    state.heldUntil = 0;

    fitMedals(grid.current);
    if (grid.current && typeof ResizeObserver === "function") {
      const watcher = new ResizeObserver(() => fitMedals(grid.current));
      watcher.observe(grid.current);
      cleanup(() => watcher.disconnect());
    }

    const showCount = (n: number, tally: TierTally) => {
      if (count.current) count.current.textContent = String(n);
      tierList.current?.querySelectorAll("b").forEach((el, i) => {
        const tier = tiers[i]?.tier;
        if (tier) el.textContent = String(tally[tier]);
      });
    };

    /** A medal has hit its socket: count it. */
    const landed = (n: number, tally: TierTally) => {
      showCount(n, tally);
      const el = count.current;
      if (el && typeof el.animate === "function") {
        el.animate([{ transform: "scale(1.16)" }, { transform: "scale(1)" }], {
          duration: 260,
          easing: "cubic-bezier(0.16, 1, 0.3, 1)",
        });
      }
    };

    // the count goes up as each one lands
    let tally: TierTally = { gold: 0, silver: 0, bronze: 0 };
    let n = 0;
    if (!still) showCount(0, tally);
    for (const medal of medals) {
      if (!medal.trophy.earned) continue;
      const nth = ++n;
      const tier = medal.trophy.tier;
      const soFar = { ...tally, [tier]: tally[tier] + 1 };
      tally = soFar;
      if (!still) later(() => landed(nth, soFar), medal.delay + LAND);
    }
    if (still) showCount(n, tally);

    const show = (index: number) => {
      state.on = index;
      setActive(index);
      glint(grid.current, index, 850);
    };

    /** The next caption in the tour, unless he's reading one he picked. */
    const step = () => {
      if (Date.now() < state.heldUntil || !tour.length) return;
      state.at = (state.at + 1) % tour.length;
      const index = tour[state.at];
      if (index !== undefined) show(index);
    };

    // then the captions, one at a time, for as long as he stays
    later(
      () => {
        step();
        const timer = setInterval(step, CAPTION);
        cleanup(() => clearInterval(timer));
      },
      still ? 400 : done + 250,
    );

    // and, between captions, a glint on some other medal
    if (!still && earned > 1) {
      const wander = () => {
        const others = medals.filter(
          (medal) => medal.trophy.earned && medal.index !== state.on,
        );
        const other = others[Math.floor(Math.random() * others.length)];
        if (other) glint(grid.current, other.index, 1300);
      };
      later(
        () => {
          const timer = setInterval(wander, CAPTION * 2);
          cleanup(() => clearInterval(timer));
        },
        done + 250 + CAPTION * 1.5,
      );
    }

    // Every one of them: this doesn't happen quietly
    if (earned === total && total > 0 && !still) {
      later(() => {
        if (confetti.current) cleanup(celebrate(confetti.current));
      }, done - 150);
    }
  }, [medals, tiers, earned, total, done, tour, cleanup, later]);

  /** He tapped one: show what it's for, and leave it up a while. */
  const pick = (event: MouseEvent<HTMLButtonElement>) => {
    const index = Number(event.currentTarget.value);
    const state = walk.current;
    state.heldUntil = Date.now() + PICK_HOLD;
    const at = tour.indexOf(index);
    if (at >= 0) state.at = at;
    state.on = index;
    setActive(index);
    glint(grid.current, index, 850);
  };

  const shown = medals[active];
  const caseClass = [
    "bb-trophies-case",
    earned === total ? "bb-trophies-case--full" : "",
    earned === 0 ? "bb-trophies-case--empty" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <section className="bb-scene bb-trophies">
      <span className="bb-trophies-mood" aria-hidden="true" />

      <header className="bb-trophies-head">
        <h2 className="bb-eyebrow bb-rise">Trophy case</h2>
        <div
          className="bb-trophies-score bb-rise"
          style={{ "--i": 1 } as CSSProperties}
        >
          <p className="bb-trophies-count">
            <span className="bb-sr">
              {earned > 0
                ? `${shelf.countLabel}: ${shelf.tiersLabel}.`
                : `${shelf.countLabel}.`}
            </span>
            <span
              ref={count}
              className={
                earned > 0
                  ? "bb-trophies-count-n bb-fire"
                  : "bb-trophies-count-n"
              }
              aria-hidden="true"
            >
              0
            </span>
            <span className="bb-trophies-count-of" aria-hidden="true">
              of {total}
            </span>
          </p>
          {earned > 0 ? (
            <ul ref={tierList} className="bb-trophies-tiers" aria-hidden="true">
              {tiers.map((tier) => (
                <li key={tier.tier} data-tier={tier.tier}>
                  <b>0</b>
                  {tier.tier}
                  <span className="bb-trophies-dot" />
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <p
          className="bb-lede bb-trophies-line bb-fade"
          style={{ "--bb-delay": `${done - 200}ms` } as CSSProperties}
        >
          {shelf.line}
        </p>
      </header>

      <div
        className={caseClass}
        style={{ "--bb-trophies-done": `${done}ms` } as CSSProperties}
      >
        <div ref={grid} className="bb-trophies-grid">
          {medals.map((medal) => {
            const { trophy, index } = medal;
            const on = index === active;
            return (
              <button
                key={trophy.id}
                type="button"
                className={[
                  "bb-trophies-cell",
                  trophy.earned ? "bb-trophies-cell--earned" : "",
                  medal.starter ? "bb-trophies-cell--start" : "",
                  on ? "bb-trophies-cell--on" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                data-tier={trophy.tier}
                style={
                  { "--d": `${medal.delay}ms`, "--n": index } as CSSProperties
                }
                aria-label={medal.label}
                aria-pressed={on}
                value={index}
                onClick={pick}
              >
                <span className="bb-trophies-slot" aria-hidden="true">
                  <span className="bb-trophies-socket">
                    <TrophyIcon name={trophy.icon} ghost />
                  </span>
                  {trophy.earned ? (
                    <>
                      <span className="bb-trophies-ring" />
                      <span className="bb-trophies-medal">
                        <span className="bb-trophies-back" />
                        <span className="bb-trophies-front">
                          <TrophyIcon name={trophy.icon} />
                          <span className="bb-trophies-glint" />
                        </span>
                      </span>
                    </>
                  ) : null}
                </span>
                <span className="bb-trophies-name" aria-hidden="true">
                  {trophy.title}
                </span>
              </button>
            );
          })}
        </div>
        <span className="bb-trophies-glass" aria-hidden="true" />
      </div>

      <div className="bb-trophies-caption">
        {shown ? (
          <p
            // a new caption is a new element, so each one comes up afresh
            key={shown.trophy.id}
            className={
              shown.trophy.earned
                ? "bb-trophies-cap"
                : "bb-trophies-cap bb-trophies-cap--open"
            }
            data-tier={shown.trophy.tier}
          >
            <span className="bb-trophies-cap-head">
              <TrophyIcon name={shown.trophy.icon} />
              {shown.trophy.title}
              <span className="bb-trophies-cap-kicker">{shown.kicker}</span>
            </span>
            <span className="bb-trophies-cap-detail">
              {shown.trophy.detail}
            </span>
          </p>
        ) : null}
      </div>

      {earned === total ? (
        <canvas
          ref={confetti}
          className="bb-trophies-confetti"
          aria-hidden="true"
        />
      ) : null}
    </section>
  );
}
