"use client";

import type { CSSProperties } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Face } from "../../face";
import { countUp, ease, plural, reducedMotion, tween } from "../../motion";
import type { SceneProps } from "../../scene";
import { useSceneTimers } from "../../scene";
import { bestiePlan } from "./bestie-plan";
import type { Cannon } from "./confetti";
import { confettiCannon } from "./confetti";
import "./bestie.css";

/** How long the verdict sits before the reveal takes over. */
const BEAT = 1300;
/** After a wrong guess, how long before the right card lights up. */
const OWN_UP = 800;
/** With nobody to guess from: how long the question mark rattles. */
const DRUM_ROLL = 1500;
/** How long after the reveal opens a tap is allowed to move on. */
const LANDED = 2000;
/** How long the guess stays on stage, fading out under the reveal. */
const GUESS_OUT = 450;

interface Play {
  phase: "guess" | "reveal";
  /** The guess is still on stage (it stays a moment to fade out). */
  showGuess: boolean;
  picked: number | null;
  verdict: "" | "right" | "wrong";
  /** The right card is lit. */
  lit: boolean;
  leaving: boolean;
  /** The reveal is waiting behind its question mark. */
  drum: boolean;
  /** The reveal has started: everything in it may come in. */
  open: boolean;
  /** The face flips in from the question mark (it flies in from a card). */
  popIn: boolean;
}

/** A delay for the shared entrances, pushed back while the face flies up. */
const after = (ms: number): CSSProperties =>
  ({ "--bb-delay": `calc(${ms}ms + var(--lag))` }) as CSSProperties;

const classes = (...names: (string | false)[]): string =>
  names.filter(Boolean).join(" ");

const Check = () => (
  <svg viewBox="0 0 512 512">
    <path
      fill="none"
      stroke="currentColor"
      strokeLinecap="square"
      strokeMiterlimit="10"
      strokeWidth="44"
      d="M416 128L192 384l-96-96"
    />
  </svg>
);

const Fingerprint = () => (
  <svg viewBox="0 0 512 512" aria-hidden="true">
    <path d="M63.28 202a15.29 15.29 0 01-7.7-2 14.84 14.84 0 01-5.52-20.46C69.34 147.36 128 72.25 256 72.25c55.47 0 104.12 14.57 144.53 43.29 33.26 23.57 51.9 50.25 60.78 63.1a14.79 14.79 0 01-4 20.79 15.52 15.52 0 01-21.24-4C420 172.32 371 102 256 102c-112.25 0-163 64.71-179.53 92.46A15 15 0 0163.28 202z" />
    <path d="M320.49 496a15.31 15.31 0 01-3.79-.43c-92.85-23-127.52-115.82-128.93-119.68l-.22-.85c-.76-2.68-19.39-66.33 9.21-103.61 13.11-17 33.05-25.72 59.38-25.72 24.48 0 42.14 7.61 54.28 23.36 10 12.86 14 28.72 17.87 44 8.13 31.82 14 48.53 47.79 50.25 14.84.75 24.59-7.93 30.12-15.32 14.95-20.15 17.55-53 6.28-82C398 228.57 346.61 158 256 158c-38.68 0-74.22 12.43-102.72 35.79-23.59 19.35-42.28 46.67-51.28 74.75-16.69 52.28 5.2 134.46 5.41 135.21A14.83 14.83 0 0196.54 422a15.39 15.39 0 01-18.74-10.6c-1-3.75-24.38-91.4-5.1-151.82 21-65.47 85.81-131.47 183.33-131.47 45.07 0 87.65 15.32 123.19 44.25 27.52 22.5 50 52.72 61.76 82.93 14.95 38.57 10.94 81.86-10.19 110.14-14.08 18.86-34.13 28.72-56.34 27.65-57.86-2.9-68.26-43.29-75.84-72.75-7.8-30.22-12.79-44.79-42.58-44.79-16.36 0-27.85 4.5-35 13.82-9.75 12.75-10.51 32.68-9.43 47.14a152.44 152.44 0 005.1 29.79c2.38 6 33.37 82 107.59 100.39a14.88 14.88 0 0111 18.11 15.36 15.36 0 01-14.8 11.21z" />
    <path d="M201.31 489.14a15.5 15.5 0 01-11.16-4.71c-37.16-39-58.18-82.61-66.09-137.14V347c-4.44-36.1 2.06-87.21 33.91-122.35 23.51-25.93 56.56-39.11 98.06-39.11 49.08 0 87.65 22.82 111.7 65.89 17.45 31.29 20.91 62.47 21 63.75a15.07 15.07 0 01-13.65 16.4 15.26 15.26 0 01-16.79-13.29A154 154 0 00340.43 265c-18.64-32.89-47-49.61-84.51-49.61-32.4 0-57.75 9.75-75.19 29-25.14 27.75-30 70.5-26.55 98.78 6.93 48.22 25.46 86.58 58.18 120.86a14.7 14.7 0 01-.76 21.11 15.44 15.44 0 01-10.29 4z" />
    <path d="M372.5 446.18c-32.5 0-60.13-9-82.24-26.89-44.42-35.79-49.4-94.08-49.62-96.54a15.27 15.27 0 0130.45-2.36c.11.86 4.55 48.54 38.79 76 20.26 16.18 47.34 22.6 80.71 18.85a15.2 15.2 0 0116.91 13.18 14.92 14.92 0 01-13.44 16.5 187 187 0 01-21.56 1.26zM398.18 48.79C385.5 40.54 340.54 16 256 16c-88.74 0-133.81 27.11-143.78 34a11.59 11.59 0 00-1.84 1.4.36.36 0 01-.22.1 14.87 14.87 0 00-5.09 11.15 15.06 15.06 0 0015.31 14.85 15.56 15.56 0 008.88-2.79c.43-.32 39.22-28.82 126.77-28.82S382.58 74.29 383 74.5a15.25 15.25 0 009.21 3 15.06 15.06 0 0015.29-14.89 14.9 14.9 0 00-9.32-13.82z" />
  </svg>
);

/**
 * Carry the face from the card he was dealt up to where it ends.
 * @returns A function that cancels it
 */
function fly(el: HTMLElement, from: DOMRect): () => void {
  if (reducedMotion()) return () => undefined;
  const to = el.getBoundingClientRect();
  if (!to.width || !from.width) return () => undefined;
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  const scale = from.width / to.width;
  const place = (left: number) => {
    el.style.transform =
      left <= 0
        ? ""
        : `translate(${dx * left}px, ${dy * left}px) scale(${1 + (scale - 1) * left})`;
  };
  place(1);
  return tween(850, (progress) => place(1 - progress), {
    ease: ease.inOutCubic,
  });
}

/** Throw confetti from the middle of something on screen. */
function burstFrom(
  cannon: Cannon | null,
  canvas: HTMLCanvasElement | null,
  at: DOMRect,
  big: boolean,
): void {
  if (!cannon || !canvas || reducedMotion()) return;
  const box = canvas.getBoundingClientRect();
  if (!box.width || !box.height) return;
  cannon.burst(
    at.left + at.width / 2 - box.left,
    at.top + at.height / 2 - box.top,
    big,
  );
}

/**
 * Bestie: the man he posted with most. First a guess from three faces,
 * dealt like cards, then the reveal: the face, how many beatdowns together,
 * and the year with a mark on every day they shared.
 */
export function BestieScene({ data, hold }: SceneProps) {
  const { cleanup, later } = useSceneTimers();
  const confettiRef = useRef<HTMLCanvasElement>(null);
  const dealRef = useRef<HTMLDivElement>(null);
  const heroFaceRef = useRef<HTMLDivElement>(null);
  const numRef = useRef<HTMLSpanElement>(null);
  const cannonRef = useRef<Cannon | null>(null);
  /** The winning card's face, for the reveal to fly up from. */
  const flyFrom = useRef<DOMRect | null>(null);

  const plan = bestiePlan(data);
  const known = plan !== null;
  const game = (plan?.cards.length ?? 0) > 0;
  const together = plan?.man.together ?? 0;

  const [play, setPlay] = useState<Play>({
    phase: game ? "guess" : "reveal",
    showGuess: game,
    picked: null,
    verdict: "",
    lit: false,
    leaving: false,
    // with nobody to guess from, a drum roll stands in for the game
    drum: !game,
    open: false,
    popIn: !game,
  });

  useEffect(() => {
    const canvas = confettiRef.current;
    if (canvas) {
      const cannon = confettiCannon(canvas);
      cannonRef.current = cannon;
      cleanup(() => {
        cannon.reset();
        cannonRef.current = null;
      });
    }
    if (!known) return;
    if (game) {
      // his move: a stray tap shouldn't skip the game
      hold(true);
      return;
    }
    later(
      () => setPlay((was) => ({ ...was, drum: false, open: true })),
      reducedMotion() ? 0 : DRUM_ROLL,
    );
  }, [known, game, hold, cleanup, later]);

  // The reveal is on stage: bring the face up from its card, count the
  // number up, then let a tap move on. Before the first paint, so the face
  // is never seen anywhere but on the card it leaves from.
  useLayoutEffect(() => {
    if (!play.open || !known) return;
    const face = heroFaceRef.current;
    const from = flyFrom.current;
    flyFrom.current = null;
    if (face && from) cleanup(fly(face, from));

    // behind the face when it has to fly up from a card first
    const lag = play.popIn ? 0 : 300;
    const num = numRef.current;
    if (num && !reducedMotion()) num.textContent = "0";
    cleanup(countUp(num, together, 1200, { delay: 700 + lag }));
    later(() => hold(false), reducedMotion() ? 0 : LANDED);
    // a right guess has had its confetti; anyone else gets a few sparks
    // when the ring closes
    if (play.verdict !== "right") {
      later(() => {
        const at = heroFaceRef.current?.getBoundingClientRect();
        if (at) burstFrom(cannonRef.current, confettiRef.current, at, false);
      }, 1500 + lag);
    }
  }, [
    play.open,
    play.popIn,
    play.verdict,
    known,
    together,
    hold,
    cleanup,
    later,
  ]);

  if (!plan) {
    return (
      <section className="bb-scene bb-bestie-scene">
        <div className="bb-bestie-bg" aria-hidden="true" />
        <div className="bb-bestie-phase">
          <p className="bb-eyebrow bb-rise">Your bestie</p>
          <h2
            className="bb-title bb-rise"
            style={{ "--i": 1 } as CSSProperties}
          >
            Nobody <span className="bb-fire">yet.</span>
          </h2>
          <p
            className="bb-lede bb-bestie-nobody bb-rise"
            style={{ "--i": 3 } as CSSProperties}
          >
            Keep posting beside the same man and he&apos;ll turn up here.
          </p>
        </div>
      </section>
    );
  }

  const { man, cards, rightIndex, strip, runners } = plan;

  /** Where a card's face is on the screen right now. */
  const faceBox = (index: number): DOMRect | null =>
    dealRef.current
      ?.querySelectorAll(".bb-bestie-pick-face")
      [index]?.getBoundingClientRect() ?? null;

  const pick = (index: number) => {
    if (play.picked !== null || play.phase !== "guess") return;
    const right = index === rightIndex;
    // Less motion asked for: no staging. The right card is lit at once and
    // the guess doesn't linger to fade; the verdict still gets its beat
    const still = reducedMotion();
    const ownUp = right || still ? 0 : OWN_UP;
    setPlay((was) => ({
      ...was,
      picked: index,
      verdict: right ? "right" : "wrong",
      lit: right || still,
    }));
    // first, the way out: whatever else happens, the reveal follows
    later(() => {
      const from = faceBox(rightIndex);
      flyFrom.current = from;
      setPlay((was) => ({
        ...was,
        phase: "reveal",
        drum: false,
        open: true,
        popIn: !from,
        leaving: true,
      }));
      later(
        () => setPlay((was) => ({ ...was, showGuess: false })),
        still ? 0 : GUESS_OUT,
      );
    }, ownUp + BEAT);
    if (ownUp) {
      later(() => setPlay((was) => ({ ...was, lit: true })), ownUp);
    }
    if (right) {
      const from = faceBox(index);
      if (from) burstFrom(cannonRef.current, confettiRef.current, from, true);
    }
  };

  return (
    <section className="bb-scene bb-bestie-scene">
      <div
        className={classes("bb-bestie-bg", play.open && "bb-bestie-bg--warm")}
        aria-hidden="true"
      />

      {/* The guess: three faces, dealt like cards */}
      {play.showGuess ? (
        <div
          className={classes(
            "bb-bestie-phase",
            "bb-bestie-guess",
            play.leaving && "bb-bestie-guess--leaving",
            play.picked !== null && "bb-bestie-guess--answered",
          )}
        >
          <p className="bb-eyebrow bb-rise">Pop quiz</p>
          <h2
            className="bb-title bb-rise"
            style={{ "--i": 1 } as CSSProperties}
          >
            Who did you post with <span className="bb-fire">most?</span>
          </h2>

          <div ref={dealRef} className="bb-bestie-deal">
            {cards.map((mate, i) => (
              <button
                key={mate.key}
                type="button"
                className={classes(
                  "bb-bestie-pick",
                  play.lit && i === rightIndex && "bb-bestie-pick--right",
                  play.verdict === "right" &&
                    i === rightIndex &&
                    "bb-bestie-pick--spin",
                  play.verdict === "wrong" &&
                    i === play.picked &&
                    "bb-bestie-pick--wrong",
                  play.lit &&
                    i !== rightIndex &&
                    i !== play.picked &&
                    "bb-bestie-pick--out",
                )}
                disabled={play.picked !== null}
                onClick={() => pick(i)}
              >
                <span className="bb-bestie-pick-card">
                  <span className="bb-bestie-pick-face">
                    <Face person={mate} large={512} />
                  </span>
                  <span
                    className="bb-bestie-pick-name"
                    style={{ fontSize: plan.cardNameSizes[i] }}
                  >
                    {mate.displayName}
                  </span>
                </span>
                <span className="bb-bestie-pick-badge" aria-hidden="true">
                  <Check />
                </span>
              </button>
            ))}
          </div>

          <p className="bb-bestie-verdict" aria-live="polite">
            {play.verdict === "" ? (
              <span className="bb-bestie-verdict-hint">
                <Fingerprint />
                Tap your guess
              </span>
            ) : null}
            {play.verdict === "right" ? (
              <span className="bb-bestie-verdict-line bb-pop">
                You know <span className="bb-fire">your people.</span>
              </span>
            ) : null}
            {play.verdict === "wrong" && !play.lit ? (
              <span className="bb-bestie-verdict-line bb-pop">
                Close. Not him.
              </span>
            ) : null}
            {play.verdict === "wrong" && play.lit ? (
              <span
                className="bb-bestie-verdict-line bb-pop"
                style={{ fontSize: plan.ownUpSize }}
              >
                It&apos;s <span className="bb-fire">{man.displayName}.</span>
              </span>
            ) : null}
          </p>
        </div>
      ) : null}

      {/* The reveal */}
      {play.phase === "reveal" ? (
        <div
          className={classes(
            "bb-bestie-phase",
            "bb-bestie-reveal",
            play.open && "bb-bestie-reveal--open",
            !play.popIn && "bb-bestie-reveal--fly",
          )}
        >
          <p className="bb-eyebrow bb-fade bb-bestie-eyebrow">
            {play.open ? "Your bestie" : "You posted with him most"}
          </p>

          <div className="bb-bestie-body">
            <div className="bb-bestie-who">
              <div
                className={classes(
                  "bb-bestie-hero",
                  play.drum && "bb-bestie-hero--drum",
                  play.popIn && play.open && "bb-bestie-hero--pop",
                )}
              >
                <span
                  className="bb-bestie-hero-rays bb-bestie-late"
                  aria-hidden="true"
                >
                  <i />
                </span>
                <div ref={heroFaceRef} className="bb-bestie-hero-face">
                  <Face person={man} large={512} />
                </div>
                <svg
                  className="bb-bestie-hero-ring"
                  viewBox="0 0 100 100"
                  aria-hidden="true"
                >
                  <defs>
                    <linearGradient
                      id="bb-bestie-ring-fill"
                      x1="0"
                      y1="0"
                      x2="1"
                      y2="1"
                    >
                      <stop offset="0" stopColor="#ffb347" />
                      <stop offset="0.5" stopColor="#ff7a3d" />
                      <stop offset="1" stopColor="#f2c14e" />
                    </linearGradient>
                  </defs>
                  <circle
                    className="bb-bestie-hero-ring-track"
                    cx="50"
                    cy="50"
                    r="47"
                    pathLength="100"
                  />
                  <circle
                    className="bb-bestie-hero-ring-draw"
                    cx="50"
                    cy="50"
                    r="47"
                    pathLength="100"
                    stroke="url(#bb-bestie-ring-fill)"
                  />
                </svg>
                {play.drum ? (
                  <span className="bb-bestie-hero-coin" aria-hidden="true">
                    <span className="bb-fire">?</span>
                  </span>
                ) : null}
                <span
                  className="bb-bestie-hero-medal bb-bestie-late bb-pop"
                  style={after(1500)}
                  aria-hidden="true"
                >
                  <small>#</small>1
                </span>
              </div>
              <h2
                className={classes(
                  "bb-title",
                  "bb-bestie-name",
                  plan.nameClass,
                  "bb-bestie-late",
                  "bb-rise",
                )}
                style={
                  plan.nameSize
                    ? { ...after(350), fontSize: plan.nameSize }
                    : after(350)
                }
              >
                {man.displayName}
              </h2>
              {play.drum ? (
                <p
                  className="bb-lede bb-bestie-teaser bb-rise"
                  style={after(250)}
                >
                  One man stood beside you more than any other.
                </p>
              ) : null}
            </div>

            <div className="bb-bestie-told">
              <p
                className="bb-bestie-tally bb-bestie-late bb-rise"
                style={after(600)}
              >
                <span
                  ref={numRef}
                  className="bb-num bb-fire bb-bestie-tally-num"
                  aria-hidden="true"
                >
                  {man.together.toLocaleString("en-US")}
                </span>
                <span className="bb-bestie-tally-label" aria-hidden="true">
                  {man.together === 1 ? "Beatdown" : "Beatdowns"}{" "}
                  <span>together</span>
                </span>
                <span className="bb-sr">
                  {plural(man.together, "beatdown")} together
                </span>
              </p>
              <p
                className="bb-lede bb-bestie-share bb-bestie-late bb-rise"
                style={after(950)}
              >
                That&apos;s <b>{plan.share}</b> of your posts.
              </p>
            </div>

            <div className="bb-bestie-year-block">
              <div
                className={classes(
                  "bb-bestie-year",
                  "bb-bestie-late",
                  "bb-fade",
                  strip.sparse && "bb-bestie-year--sparse",
                )}
                style={after(1250)}
                role="img"
                aria-label={strip.label}
              >
                <div className="bb-bestie-year-track">
                  <div className="bb-bestie-year-ticks">
                    {strip.ahead !== null ? (
                      <span
                        className="bb-bestie-year-ahead"
                        style={{ left: `${strip.ahead}%` }}
                      />
                    ) : null}
                    {strip.ticks.map((tick) => (
                      <span
                        key={tick.day}
                        className={classes(
                          "bb-bestie-year-tick",
                          tick.first && "bb-bestie-year-tick--first",
                        )}
                        style={{
                          left: `${tick.left}%`,
                          animationDelay: `${tick.delay}ms`,
                        }}
                      />
                    ))}
                  </div>
                </div>
                <div className="bb-bestie-year-months" aria-hidden="true">
                  {strip.months.map((month) => (
                    <span
                      key={month.index}
                      className={
                        month.future ? "bb-bestie-year-month--ahead" : undefined
                      }
                      style={{ width: `${month.width}%` }}
                    >
                      {month.initial}
                    </span>
                  ))}
                </div>
              </div>
              {plan.firstDate || plan.storyTail ? (
                <p
                  className="bb-bestie-story bb-bestie-late bb-rise"
                  style={after(2000)}
                >
                  {plan.firstDate ? (
                    <>
                      <i aria-hidden="true" />
                      First one this year: <b>{plan.firstDate}.</b>
                    </>
                  ) : null}
                  {plan.storyTail ? (
                    <span className="bb-bestie-story-tail">
                      {plan.storyTail}
                    </span>
                  ) : null}
                </p>
              ) : null}
            </div>

            {runners.length ? (
              <div
                className="bb-bestie-corner bb-bestie-late bb-rise"
                style={after(2500)}
              >
                <p className="bb-bestie-corner-label">Also in your corner</p>
                <ul className="bb-bestie-corner-row">
                  {runners.map((mate, i) => (
                    <li key={mate.key} className="bb-card">
                      <Face person={mate} large={192} />
                      <span className="bb-bestie-corner-who">
                        <b style={{ fontSize: plan.runnerNameSizes[i] }}>
                          {mate.displayName}
                        </b>
                        <span>
                          {mate.together.toLocaleString("en-US")} together
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <p
              className="bb-bestie-closing bb-bestie-late bb-fade"
              style={after(3200)}
            >
              Iron sharpens iron.
            </p>
          </div>
        </div>
      ) : null}

      <canvas
        ref={confettiRef}
        className="bb-bestie-confetti"
        aria-hidden="true"
      />
    </section>
  );
}
