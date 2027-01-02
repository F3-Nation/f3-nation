"""Refresh every rotating Slack bot token that expires within the sweep window.

Slack access tokens last 12 hours. A quiet workspace sends no traffic that
would trigger a refresh, and the API only reads tokens, so the hourly job
refreshes them here before running its other scripts.
"""

import logging
import os
import sys
import time

sys.path.append(os.path.join(os.path.dirname(__file__), ".."))
from datetime import datetime, timezone

from f3_data_models.models import SlackSpace
from f3_data_models.utils import session_scope
from sqlalchemy import select

from utilities.slack_tokens.refresh import (
    SWEEP_WINDOW_MINUTES,
    _to_epoch,
    failure_already_logged,
    log_refresh_failure,
    refresh_if_needed,
)

logger = logging.getLogger(__name__)


def refresh_expiring_tokens() -> dict[str, int]:
    """Refresh each workspace whose token expires within `SWEEP_WINDOW_MINUTES`.

    Returns counts of workspaces processed:

    - `refreshed`: the expiry returned differs from the one selected, so the
      token was refreshed, by this sweep or by another process after the
      selection. Every refresh issues a new expiry, and comparing expiries
      rather than tokens keeps this script out of the token-access boundary.
    - `skipped`: the expiry is unchanged (the lock timed out, or the save guard
      refused the write, or renewal was no longer due), or the row no longer
      holds a token.
    - `blocked`: Slack had already rejected the credentials when the rows were
      selected, so no renewal is tried. A rejection this sweep receives counts
      as `failed`; a block another process records mid-sweep, as `skipped`.
    - `failed`: refreshing raised, including when Slack repeatedly returns the wrong
      token type. Failures are logged as `slack.token.refresh_failed` or `slack.token.decrypt_failed`.

    `slack.token.sweep_complete` carries the counts, at WARNING when any
    workspace failed.

    One workspace's failure never stops the others. Non-rotating rows have no
    expiry and are never selected.
    """
    cutoff = datetime.fromtimestamp(time.time() + SWEEP_WINDOW_MINUTES * 60, tz=timezone.utc)
    with session_scope() as session:
        rows = session.execute(
            select(
                SlackSpace.team_id,
                SlackSpace.bot_token_expires_at,
                SlackSpace.bot_refresh_blocked_at,
                SlackSpace.bot_refresh_error,
            )
            .where(SlackSpace.bot_token_expires_at.is_not(None), SlackSpace.bot_token_expires_at < cutoff)
            .order_by(SlackSpace.team_id)
        ).all()
        due = [(row.team_id, _to_epoch(row.bot_token_expires_at)) for row in rows if row.bot_refresh_blocked_at is None]
        for row in rows:
            if row.bot_refresh_blocked_at is not None:
                logger.warning(
                    "slack.token.still_blocked",
                    extra={
                        "json_fields": {
                            "event": "slack.token.still_blocked",
                            "team_id": row.team_id,
                            "error_code": row.bot_refresh_error,
                            "blocked_at": row.bot_refresh_blocked_at.isoformat(),
                        }
                    },
                )

    counts = {"refreshed": 0, "failed": 0, "skipped": 0, "blocked": len(rows) - len(due)}
    for team_id, old_expiry in due:
        try:
            bot = refresh_if_needed(team_id, minutes_before_expiration=SWEEP_WINDOW_MINUTES, path="sweep")
        except Exception as e:
            if not failure_already_logged(e):
                log_refresh_failure(team_id, e, path="sweep")
            counts["failed"] += 1
            continue
        if bot is not None and bot.bot_token_expires_at != old_expiry:
            counts["refreshed"] += 1
        else:
            counts["skipped"] += 1

    logger.log(
        logging.WARNING if counts["failed"] else logging.INFO,
        "slack.token.sweep_complete",
        extra={"json_fields": {"event": "slack.token.sweep_complete", **counts}},
    )
    return counts


def main() -> int:
    """Run the sweep once; exit 1 if any workspace failed."""
    counts = refresh_expiring_tokens()
    print(counts)
    return 1 if counts["failed"] else 0


if __name__ == "__main__":
    sys.exit(main())
