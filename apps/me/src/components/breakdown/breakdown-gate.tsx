import type { CSSProperties, ReactNode } from "react";

/**
 * The Breakdown's title page: dawn over the hills, the year and the name.
 * What stands at the foot of it is the caller's: the way in to a man's own
 * story, or the invitation to sign in for it.
 */
export function BreakdownGate({
  year,
  children,
}: {
  year: number;
  children: ReactNode;
}) {
  return (
    <section className="bb-gate">
      <div className="bb-sky" aria-hidden="true">
        <span className="bb-stars" />
        <span className="bb-sun" />
        <svg
          className="bb-hills"
          viewBox="0 0 400 120"
          preserveAspectRatio="none"
        >
          <path
            className="bb-hills-far"
            d="M0 70 L40 52 L78 64 L120 34 L160 58 L205 26 L250 55 L290 40 L335 62 L370 46 L400 58 L400 120 L0 120Z"
          />
          <path
            className="bb-hills-near"
            d="M0 96 L50 78 L95 92 L150 66 L200 88 L255 70 L310 92 L360 76 L400 90 L400 120 L0 120Z"
          />
        </svg>
      </div>

      <div className="bb-gate-top">
        <p className="bb-eyebrow bb-rise">F3 Nation presents</p>
        <h1 className="bb-wordmark">
          <span
            className="bb-wordmark-year bb-rise"
            style={{ "--i": 1 } as CSSProperties}
          >
            {year}
          </span>
          <span className="bb-rise" style={{ "--i": 2 } as CSSProperties}>
            Beatdown
          </span>
          <span className="bb-rise" style={{ "--i": 3 } as CSSProperties}>
            Breakdown
          </span>
        </h1>
        <p className="bb-lede bb-rise" style={{ "--i": 4 } as CSSProperties}>
          Every post, every Q, every man you stood beside. Your year in the
          gloom.
        </p>
      </div>

      <div
        className="bb-gate-bottom bb-rise"
        style={{ "--i": 6 } as CSSProperties}
      >
        {children}
      </div>
    </section>
  );
}
