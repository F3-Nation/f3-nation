"use client";

import type { CSSProperties } from "react";
import { useEffect, useRef, useState } from "react";
import { Face } from "../../face";
import { countUp, fitCanvas, loop, reducedMotion } from "../../motion";
import type { SceneProps } from "../../scene";
import { useSceneTimers } from "../../scene";
import type { DustView } from "./orbit-system";
import { drawDust, orbitDust, orbitSystem } from "./orbit-system";
import "./orbit.css";

/** How long a tapped man's name stays up, in milliseconds. */
const PICKED_MS = 2800;

/**
 * Keep a tapped man's chip on the stage when he is out at its edge.
 * @param button The man
 * @param field The layer the system is drawn on: the size of the stage
 * @param d Diameter of the system, in pixels
 */
function nudge(button: HTMLElement, field: HTMLElement, d: number): void {
  const chip = button.querySelector<HTMLElement>(".bb-orbit-chip");
  if (!chip) return;
  const bounds = field.getBoundingClientRect();
  const face = button.getBoundingClientRect();
  // the width it opens to, not the clipped one it has now; and he keeps
  // drifting while it shows
  const name = chip.querySelector<HTMLElement>(".bb-orbit-chip-name");
  const full =
    chip.offsetWidth +
    (name ? Math.max(name.scrollWidth - name.clientWidth, 0) : 0);
  const half = Math.min(full, d * 0.4) / 2 + 22;
  const x = face.left + face.width / 2;
  const shift =
    Math.max(bounds.left + half - x, 0) + Math.min(bounds.right - half - x, 0);
  button.style.setProperty("--nx", `${Math.round(shift)}px`);
}

/**
 * Your orbit: the men he posted with as a solar system around him. He is
 * the sun, the men he saw most ride the closest orbits, and every other
 * man he met is a spark in the belt beyond them. When there is one clear
 * bestie, the closest orbit of all holds a man with no face yet: the next
 * scene says who. A tap on a face brings its name and count up for a
 * moment.
 */
export function OrbitScene({ data }: SceneProps) {
  const { cleanup } = useSceneTimers();
  const dustRef = useRef<HTMLCanvasElement>(null);
  const headRef = useRef<HTMLParagraphElement>(null);
  const spaceRef = useRef<HTMLDivElement>(null);
  const sayRef = useRef<HTMLDivElement>(null);
  const sysRef = useRef<HTMLDivElement>(null);
  const metRef = useRef<HTMLSpanElement>(null);
  /** The face he tapped, showing its name for a moment. */
  const [picked, setPicked] = useState<string | null>(null);

  const { crew, pax, year, isFirstYear } = data;
  const system = orbitSystem(crew.top, crew.bestieClear ? crew.bestie : null);
  const sparks = crew.totalMet > system.shown;
  const men = crew.totalMet === 1 ? "man" : "men";

  useEffect(() => {
    const canvas = dustRef.current;
    const space = spaceRef.current;
    const sys = sysRef.current;
    if (!canvas || !space || !sys) return;

    const { shown, sun } = orbitSystem(
      crew.top,
      crew.bestieClear ? crew.bestie : null,
    );
    const dust = orbitDust(
      `${pax.displayName}:${year}`,
      crew.totalMet - shown,
      sun,
    );
    const still = reducedMotion();
    let view: DustView | null = null;

    // Size the system to the room it has, and the canvas to the stage
    const measure = () => {
      const d = Math.max(
        160,
        Math.floor(Math.min(space.clientWidth, space.clientHeight)),
      );
      const cx = space.offsetLeft + space.clientWidth / 2;
      const cy = space.offsetTop + space.clientHeight / 2;
      sys.style.setProperty("--od", `${d}px`);
      sys.style.left = `${cx}px`;
      sys.style.top = `${cy}px`;

      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      const fitted = w && h ? fitCanvas(canvas) : null;
      if (!fitted) {
        view = null;
        return;
      }
      const { ctx } = fitted;
      ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
      const head = headRef.current;
      view = {
        ctx,
        w,
        h,
        d,
        cx,
        cy,
        dimAbove: head ? head.offsetTop + head.offsetHeight + 10 : 10,
        dimBelow: sayRef.current?.offsetTop ?? h,
      };
    };
    const draw = (elapsed: number) => {
      if (view) drawDust(view, dust, elapsed, still);
    };

    measure();
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(() => {
        measure();
        if (still) draw(0);
      });
      observer.observe(space);
      cleanup(() => observer.disconnect());
    }

    const met = metRef.current;
    if (still) {
      draw(0);
    } else {
      cleanup(loop((_dt, elapsed) => draw(elapsed)));
      if (met) met.textContent = "0";
    }
    cleanup(countUp(met, crew.totalMet, 1700, { delay: 500 }));
  }, [crew, pax, year, cleanup]);

  // The name he brought up goes away again on its own
  useEffect(() => {
    if (picked === null) return;
    const timer = setTimeout(() => setPicked(null), PICKED_MS);
    return () => clearTimeout(timer);
  }, [picked]);

  const pick = (key: string, button: HTMLElement) => {
    if (picked === key) {
      setPicked(null);
      return;
    }
    const sys = sysRef.current;
    if (sys?.parentElement) nudge(button, sys.parentElement, sys.offsetWidth);
    setPicked(key);
  };

  return (
    <section className="bb-scene bb-orbit-scene">
      <canvas ref={dustRef} className="bb-orbit-dust" aria-hidden="true" />

      <p ref={headRef} className="bb-eyebrow bb-fade bb-orbit-head">
        Your orbit
      </p>

      {/* the room the system gets, between the words */}
      <div ref={spaceRef} className="bb-orbit-space" />

      <div ref={sayRef} className="bb-orbit-say">
        <h2
          className="bb-orbit-headline bb-rise"
          style={{ "--bb-delay": "350ms" } as CSSProperties}
          aria-label={`${crew.totalMet.toLocaleString("en-US")} ${men} stood in the gloom with you.`}
        >
          <span ref={metRef} className="bb-num bb-fire bb-orbit-met">
            {crew.totalMet.toLocaleString("en-US")}
          </span>{" "}
          <span className="bb-orbit-words">
            {men} stood in the gloom with you.
          </span>
        </h2>

        {isFirstYear ? (
          <p
            className="bb-lede bb-rise"
            style={{ "--bb-delay": "2300ms" } as CSSProperties}
          >
            <b>Every one of them</b> new to you a year ago.
          </p>
        ) : null}

        {system.secret ? (
          <p
            className="bb-orbit-tease"
            style={{ "--d": `${system.landed + 500}ms` } as CSSProperties}
          >
            One man was closer than all of them&hellip;
          </p>
        ) : null}

        {sparks ? (
          <p
            className="bb-note bb-fade bb-orbit-legend"
            style={{ "--bb-delay": "3200ms" } as CSSProperties}
          >
            <span>
              <i className="bb-orbit-key" />
              Every spark, another man
            </span>
          </p>
        ) : null}
      </div>

      {/* the system itself: on a layer the size of the stage, centred on that room */}
      <div
        className="bb-orbit-field"
        role="group"
        aria-label="The men you posted with most"
      >
        <div
          ref={sysRef}
          className="bb-orbit-sys"
          style={{ "--sun": system.sun } as CSSProperties}
        >
          <span className="bb-orbit-glow" aria-hidden="true" />
          <span className="bb-orbit-fire" aria-hidden="true">
            <span className="bb-orbit-corona" />
            <span className="bb-orbit-halo" />
          </span>

          {system.rings.map((ring) => (
            <span
              key={ring.key}
              className={
                ring.mystery
                  ? "bb-orbit-trace bb-orbit-trace--mystery"
                  : "bb-orbit-trace"
              }
              style={{ "--r": ring.r } as CSSProperties}
              aria-hidden="true"
            />
          ))}

          {system.rings.map((ring) => (
            <div
              key={ring.key}
              className={[
                "bb-orbit-ring",
                ring.back ? "bb-orbit-ring--back" : "",
                ring.mystery ? "bb-orbit-ring--mystery" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              style={
                {
                  "--r": ring.r,
                  "--s": ring.size,
                  "--dur": ring.dur,
                  // the orbit of the man he tapped comes to the front
                  zIndex: ring.bodies.some((body) => body.key === picked)
                    ? 7
                    : ring.z,
                } as CSSProperties
              }
            >
              {ring.bodies.map((body) => (
                <div
                  key={body.key}
                  className="bb-orbit-slot"
                  style={
                    {
                      "--a": `${body.angle}deg`,
                      "--d": `${body.delay}ms`,
                    } as CSSProperties
                  }
                >
                  <div className="bb-orbit-unslot">
                    <div className="bb-orbit-upright">
                      <button
                        type="button"
                        className={[
                          "bb-orbit-body",
                          body.label ? "bb-orbit-body--label" : "",
                          body.mystery ? "bb-orbit-body--mystery" : "",
                          picked === body.key ? "bb-orbit-body--on" : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        aria-label={body.aria}
                        onClick={(event) => pick(body.key, event.currentTarget)}
                      >
                        {body.mate ? (
                          <>
                            <Face
                              person={body.mate}
                              className="bb-orbit-face"
                            />
                            <span className="bb-orbit-chip" aria-hidden="true">
                              <span className="bb-orbit-chip-name">
                                {body.mate.displayName}
                              </span>
                              <b>
                                {body.mate.together.toLocaleString("en-US")}
                              </b>
                            </span>
                          </>
                        ) : (
                          <>
                            <span className="bb-orbit-who" aria-hidden="true">
                              <svg viewBox="0 0 40 40">
                                <circle
                                  className="bb-orbit-who-man"
                                  cx="20"
                                  cy="15.5"
                                  r="6.8"
                                />
                                <path
                                  className="bb-orbit-who-man"
                                  d="M5 41 C5 29 12 24.5 20 24.5 C28 24.5 35 29 35 41Z"
                                />
                                <text
                                  x="20"
                                  y="22"
                                  textAnchor="middle"
                                  dominantBaseline="middle"
                                >
                                  ?
                                </text>
                              </svg>
                            </span>
                            <span
                              className="bb-orbit-ping"
                              aria-hidden="true"
                            />
                            <span className="bb-orbit-chip" aria-hidden="true">
                              <span className="bb-orbit-chip-name">
                                Not yet
                              </span>
                            </span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ))}

          <div
            className="bb-orbit-sun"
            role="img"
            aria-label={`${pax.displayName}, at the centre`}
          >
            <Face person={pax} className="bb-orbit-sun-face" />
          </div>
        </div>
      </div>
    </section>
  );
}
