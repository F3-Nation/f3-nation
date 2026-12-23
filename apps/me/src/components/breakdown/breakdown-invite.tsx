import { breakdownDisplay } from "./breakdown-font";
import { BreakdownGate } from "./breakdown-gate";
import "./breakdown.css";

/**
 * What a visitor who is not signed in finds at a Breakdown address: the
 * title page, and the way to sign in and come straight back. It holds
 * nothing about any man, so it is safe to show anyone the link reaches.
 */
export function BreakdownInvite({ year }: { year: number }) {
  const signIn = `/api/auth/login?returnTo=${encodeURIComponent(`/${year}`)}`;
  return (
    <div className={`bb-root ${breakdownDisplay.variable}`}>
      <div
        className="bb-stage"
        role="region"
        aria-label={`${year} Beatdown Breakdown`}
      >
        <BreakdownGate year={year}>
          <div className="bb-ready">
            <div className="bb-ready-who">
              <span className="bb-ready-text">
                <small>Built from your own backblasts.</small>
                <strong>Sign in to see your year</strong>
              </span>
            </div>
            {/* An API route that redirects to the sign-in server, not a page */}
            <a className="bb-button bb-button--go" href={signIn}>
              Sign in
            </a>
          </div>
        </BreakdownGate>
      </div>
    </div>
  );
}
