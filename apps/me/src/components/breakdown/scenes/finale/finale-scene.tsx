"use client";

import type { CSSProperties } from "react";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { SceneProps } from "../../scene";
import type { SunCanvas } from "./sunrise";
import { ease, reducedMotion, tween } from "../../motion";
import { useSceneTimers } from "../../scene";
import { cardFacts, nameSize } from "./card";
import { confettiBurst } from "./confetti";
import { drawSunrise, sizeSunrise } from "./sunrise";
import "./finale.css";

/** What the share button last did, said briefly over the card. */
interface Toast {
  text: string;
  ok: boolean;
}

/** The card's height for a width of 1: near enough a trading card's. */
const RATIO = 1.45;
/** The widest the card is drawn, in CSS pixels. */
const MAX_WIDTH = 440;
/** When the card has been dealt and turned over, in ms: the payoff starts. */
const FACE_UP_MS = 1350;
/** How long a toast stays up, in ms. */
const TOAST_MS = 3600;

const TIGHT = "bb-finale-scene--tight";
const NAME_WRAP = "bb-finale-name--wrap";
const META_BRIEF = "bb-finale-meta--brief";
const META_SQUEEZED = "bb-finale-meta--squeezed";

const ShareIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12 15V3.5M7.5 7.5 12 3l4.5 4.5M8 11H6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-2" />
  </svg>
);

const ToastIcon = ({ ok }: { ok: boolean }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="10" fill="currentColor" />
    <path
      d={ok ? "M7.5 12.5l3 3 6-6.5" : "M12 7v6M12 16.6v.4"}
      fill="none"
      stroke="#f6f2ea"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/**
 * The finale: his whole year on one card, and the story's last words.
 *
 * The card is dealt face down, turns over, and its sunrise fills in: a half
 * ring of one ray for every day of the year, lit in the AO's colour on the
 * mornings he posted, so no two men's cards look alike.
 *
 * Everything on the card is sized in multiples of `--bb-finale-c` (1% of
 * the card's width, set here in pixels), so it is the same card at any
 * size. Each wrapper around it moves it one way: lean, float, deal, turn
 * over.
 */
export function FinaleScene({ data }: SceneProps) {
  const { cleanup, later } = useSceneTimers();
  const facts = cardFacts(data);
  const [toast, setToast] = useState<Toast | null>(null);

  const host = useRef<HTMLElement>(null);
  const slot = useRef<HTMLDivElement>(null);
  const rig = useRef<HTMLDivElement>(null);
  const tilt = useRef<HTMLDivElement>(null);
  const nameBox = useRef<HTMLHeadingElement>(null);
  const nameText = useRef<HTMLSpanElement>(null);
  const meta = useRef<HTMLDivElement>(null);
  const fan = useRef<HTMLCanvasElement>(null);
  const confetti = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const hostEl = host.current;
    const slotEl = slot.current;
    const rigEl = rig.current;
    const tiltEl = tilt.current;
    const nameEl = nameBox.current;
    const textEl = nameText.current;
    const metaEl = meta.current;
    const fanEl = fan.current;
    const confettiEl = confetti.current;
    if (
      !hostEl ||
      !slotEl ||
      !rigEl ||
      !tiltEl ||
      !nameEl ||
      !textEl ||
      !metaEl ||
      !fanEl ||
      !confettiEl
    ) {
      return;
    }

    /** 1% of the card's width, in pixels. */
    let unit = 0;
    /** How much of the sunrise has filled in, 0 to 1. */
    let progress = 0;
    let sun: SunCanvas | null = null;
    let gone = false;
    cleanup(() => {
      gone = true;
    });

    const draw = () => {
      if (sun) drawSunrise(sun, unit, data.days, data.totals.posts, progress);
    };

    /** His name as big as the card's width allows, on one line if it can. */
    const fitName = () => {
      const max = 21 * unit;
      const min = 11.5 * unit;
      nameEl.classList.remove(NAME_WRAP);
      nameEl.style.fontSize = `${max}px`;
      const room = nameEl.clientWidth;
      const wide = textEl.offsetWidth;
      if (!room || !wide) return;
      const fit = nameSize(
        room,
        wide,
        max,
        min,
        /\s/.test(data.pax.displayName.trim()),
      );
      nameEl.style.fontSize = `${fit.size}px`;
      if (!fit.wrap) return;
      nameEl.classList.add(NAME_WRAP);
      // Wrapped: smaller still while a word is too wide for the card, or
      // the name runs past two lines
      let size = fit.size;
      for (
        let i = 0;
        i < 12 &&
        (textEl.offsetWidth > room || nameEl.offsetHeight > size * 2.2);
        i++
      ) {
        size *= 0.94;
        nameEl.style.fontSize = `${size}px`;
      }
    };

    /**
     * The line under his name on one row, whole: long names get smaller
     * type, past that the first post gives up its place, and only then is
     * the AO's name cut short.
     */
    const fitMeta = () => {
      metaEl.classList.remove(META_BRIEF, META_SQUEEZED);
      const room = metaEl.clientWidth;
      if (!room) return;
      const fit = (smallest: number) => {
        let scale = 1;
        metaEl.style.setProperty("--bb-finale-m", "1");
        for (let i = 0; i < 4 && metaEl.scrollWidth > room; i++) {
          scale = Math.max(
            smallest,
            ((scale * room) / metaEl.scrollWidth) * 0.985,
          );
          metaEl.style.setProperty("--bb-finale-m", scale.toFixed(3));
          if (scale === smallest) break;
        }
        return metaEl.scrollWidth <= room;
      };
      if (fit(0.84)) return;
      metaEl.classList.add(META_BRIEF);
      if (fit(0.7)) return;
      metaEl.classList.add(META_SQUEEZED);
    };

    /**
     * Size the card to the room there is, in whole pixels: everything on
     * it is a multiple of its width.
     */
    const layout = (force = false) => {
      hostEl.classList.remove(TIGHT);
      // Not room for the full width: give up the heading for it
      if (slotEl.clientHeight < slotEl.clientWidth * RATIO) {
        hostEl.classList.add(TIGHT);
      }
      const width = Math.floor(
        Math.min(slotEl.clientWidth, slotEl.clientHeight / RATIO, MAX_WIDTH),
      );
      if (width <= 0) return;
      if (width / 100 === unit && !force) return;
      unit = width / 100;
      rigEl.style.width = `${width}px`;
      rigEl.style.height = `${Math.round(width * RATIO)}px`;
      rigEl.style.setProperty("--bb-finale-c", `${unit}px`);
      fitName();
      fitMeta();
      sun = sizeSunrise(fanEl);
      draw();
    };

    layout();
    // The name is fitted to the card by measuring it, which is only right
    // once its typeface has arrived
    const fonts = (document as { fonts?: FontFaceSet }).fonts;
    void fonts?.ready.then(() => {
      if (!gone) layout(true);
    });
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(() => layout());
      observer.observe(hostEl);
      cleanup(() => observer.disconnect());
    }

    // Under a mouse, the card leans a little toward the pointer
    if (!reducedMotion()) {
      const move = (event: PointerEvent) => {
        if (event.pointerType !== "mouse") return;
        const box = rigEl.getBoundingClientRect();
        if (!box.width || !box.height) return;
        const x = (event.clientX - box.left) / box.width - 0.5;
        const y = (event.clientY - box.top) / box.height - 0.5;
        tiltEl.style.transform = `rotateY(${(x * 9).toFixed(2)}deg) rotateX(${(-y * 7).toFixed(2)}deg)`;
      };
      const leave = () => {
        tiltEl.style.transform = "";
      };
      rigEl.addEventListener("pointermove", move);
      rigEl.addEventListener("pointerleave", leave);
      cleanup(() => {
        rigEl.removeEventListener("pointermove", move);
        rigEl.removeEventListener("pointerleave", leave);
      });
    }

    // Face up: the sunrise fills in from January, and the confetti goes
    cleanup(
      tween(
        1700,
        (eased) => {
          progress = eased;
          draw();
        },
        { delay: FACE_UP_MS, ease: ease.inOutCubic },
      ),
    );
    if (!reducedMotion()) {
      later(() => {
        const box = confettiEl.getBoundingClientRect();
        const from = slotEl.getBoundingClientRect();
        if (!box.height) return;
        cleanup(
          confettiBurst(confettiEl, {
            x: box.width / 2,
            y: from.top + from.height * 0.42 - box.top,
          }),
        );
      }, FACE_UP_MS + 120);
    }
  }, [data, cleanup, later]);

  // A toast says its piece and goes
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  /** Hand the link to the device's share sheet, or copy it without one. */
  const share = async () => {
    setToast(null);
    const url = window.location.href;
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: facts.shareTitle,
          text: facts.shareText,
          url,
        });
        return;
      } catch (error) {
        // He closed the share sheet: that's an answer, not a failure.
        // Anything else, and he gets the link copied instead.
        if ((error as { name?: string } | null)?.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setToast({ text: "Link copied", ok: true });
    } catch {
      setToast({ text: "Couldn't copy the link", ok: false });
    }
  };

  return (
    <section ref={host} className="bb-scene bb-finale-scene">
      <span className="bb-finale-glow" aria-hidden="true" />

      <header className="bb-finale-head">
        <p className="bb-eyebrow bb-rise">
          {data.complete ? "That's a wrap" : "The story so far"}
        </p>
        <h2
          className="bb-title bb-finale-head-title bb-rise"
          style={{ "--i": 1 } as CSSProperties}
        >
          {data.complete
            ? "Your year, in one card"
            : "Your year so far, in one card"}
        </h2>
      </header>

      <div ref={slot} className="bb-finale-slot">
        <div ref={rig} className="bb-finale-rig">
          <div ref={tilt} className="bb-finale-tilt">
            <div className="bb-finale-float">
              <div className="bb-finale-deal">
                <div className="bb-finale-flip">
                  <div className="bb-finale-back" aria-hidden="true">
                    <span className="bb-finale-back-frame">
                      <span className="bb-finale-back-year">{data.year}</span>
                      <span className="bb-finale-back-mark">F3</span>
                      <span className="bb-finale-back-name">
                        Beatdown Breakdown
                      </span>
                    </span>
                  </div>

                  <div className="bb-finale-front">
                    <article
                      className="bb-finale-card"
                      aria-label={facts.summary}
                    >
                      <header className="bb-finale-band">
                        <span className="bb-finale-band-org">F3 Nation</span>
                        <span className="bb-finale-band-title">
                          {data.year} Beatdown Breakdown
                        </span>
                      </header>

                      <div className="bb-finale-body">
                        <div className="bb-finale-who">
                          <div className="bb-finale-who-top">
                            <span className="bb-finale-kicker">
                              The year of
                            </span>
                            {facts.badge ? (
                              <span
                                className={
                                  facts.rookie
                                    ? "bb-finale-tag bb-finale-tag--rookie"
                                    : "bb-finale-tag"
                                }
                              >
                                {facts.badge}
                              </span>
                            ) : null}
                          </div>
                          <h3 ref={nameBox} className="bb-finale-name">
                            <span ref={nameText}>{data.pax.displayName}</span>
                          </h3>
                          <div ref={meta} className="bb-finale-meta">
                            <div className="bb-finale-meta-item">
                              <span className="bb-finale-kicker">Home AO</span>
                              <span className="bb-finale-meta-value">
                                <i
                                  className="bb-finale-dot"
                                  style={{ background: data.home.color }}
                                />
                                {data.home.name}
                              </span>
                            </div>
                            {facts.bestie ? (
                              <div className="bb-finale-meta-item">
                                <span className="bb-finale-kicker">Bestie</span>
                                <span className="bb-finale-meta-value">
                                  {facts.bestie}
                                </span>
                              </div>
                            ) : null}
                            {facts.debut ? (
                              <div className="bb-finale-meta-item bb-finale-meta-item--debut">
                                <span className="bb-finale-kicker">
                                  First post
                                </span>
                                <span className="bb-finale-meta-value">
                                  {facts.debut}
                                </span>
                              </div>
                            ) : null}
                          </div>
                        </div>

                        <div className="bb-finale-sun">
                          <canvas ref={fan} aria-hidden="true" />
                          <p
                            className={
                              facts.postsDigits > 2
                                ? "bb-finale-posts bb-finale-posts--long"
                                : "bb-finale-posts"
                            }
                          >
                            <b>{facts.posts}</b>
                            <span>{facts.postsLabel}</span>
                          </p>
                          <p className="bb-finale-horizon">
                            <span>Jan</span>
                            <span>One ray for every morning he posted</span>
                            <span>Dec</span>
                          </p>
                        </div>

                        {facts.stats.length ? (
                          <ul
                            className="bb-finale-stats"
                            data-n={facts.stats.length}
                          >
                            {facts.stats.map((stat) => (
                              <li key={stat.label}>
                                <b>{stat.value}</b>
                                <span>{stat.label}</span>
                              </li>
                            ))}
                          </ul>
                        ) : null}

                        <p className="bb-finale-foot">
                          <span>F3 Nation · {data.year}</span>
                          <span>Fitness · Fellowship · Faith</span>
                        </p>
                      </div>
                    </article>
                    <span className="bb-finale-sheen" aria-hidden="true" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <p className="bb-finale-toast" role="status" aria-live="polite">
          {toast ? (
            <span
              className={
                toast.ok
                  ? "bb-finale-toast-chip"
                  : "bb-finale-toast-chip bb-finale-toast-chip--bad"
              }
            >
              <ToastIcon ok={toast.ok} />
              {toast.text}
            </span>
          ) : null}
        </p>
      </div>

      <footer className="bb-finale-foot-out">
        <div
          className="bb-finale-actions bb-rise"
          style={{ "--bb-delay": "1900ms" } as CSSProperties}
        >
          <button
            className="bb-button bb-button--go bb-finale-share"
            type="button"
            onClick={() => void share()}
          >
            <ShareIcon />
            Share
          </button>
          <Link className="bb-button bb-finale-out" href="/profile">
            Back to your profile
          </Link>
        </div>

        <p
          className="bb-finale-sign bb-fade"
          style={{ "--bb-delay": "2700ms" } as CSSProperties}
        >
          <span className="bb-finale-sign-words bb-fire">
            See you in the gloom.
          </span>
        </p>
      </footer>

      <canvas
        ref={confetti}
        className="bb-finale-confetti"
        aria-hidden="true"
      />
    </section>
  );
}
