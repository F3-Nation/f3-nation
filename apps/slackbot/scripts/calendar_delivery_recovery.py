"""Inspect or explicitly resolve an uncertain calendar delivery; previews do not write."""

import argparse
import json
import logging
import os
import sys
from copy import deepcopy

sys.path.append(os.path.join(os.path.dirname(__file__), ".."))

from f3_data_models.models import Org, Org_Type, Org_x_SlackSpace, SlackSpace
from f3_data_models.utils import get_session
from sqlalchemy import cast, func, select
from sqlalchemy.dialects.postgresql import JSONB

from scripts.calendar_images import _adopt_calendar_delivery, _calendar_settings_update, calendar_region_lock_key
from utilities.helper_functions import log_error_event
from utilities.slack_tokens.client import slack_client_for_team

logger = logging.getLogger(__name__)


class RecoveryInputError(ValueError):
    pass


def recover_delivery(session, team_id, action, attempt_id=None, message_ts=None, confirm_unsent=False, apply=False):
    session.connection(execution_options={"isolation_level": "READ COMMITTED"})
    if apply:
        region_ids = session.scalars(
            select(Org.id)
            .join(Org_x_SlackSpace, Org_x_SlackSpace.org_id == Org.id)
            .join(SlackSpace, SlackSpace.id == Org_x_SlackSpace.slack_space_id)
            .where(SlackSpace.team_id == team_id, Org.org_type == Org_Type.region)
        ).all()
        if len(region_ids) != 1:
            raise RecoveryInputError("Recovery requires exactly one associated region")
        session.execute(select(func.pg_advisory_xact_lock(calendar_region_lock_key(region_ids[0]))))
    original = session.scalar(select(SlackSpace.settings).where(SlackSpace.team_id == team_id))
    if original is None:
        raise RecoveryInputError("Workspace settings not found")
    attempt = original.get("q_image_delivery_attempt")
    if not attempt:
        raise RecoveryInputError("No unresolved delivery attempt")
    report = {
        "team_id": team_id,
        "attempt_id": attempt["id"],
        "channel": attempt["channel"],
        "action": action,
        "applied": False,
    }
    if action == "inspect":
        if apply:
            raise RecoveryInputError("Inspect is read-only")
        return report
    if attempt_id != attempt["id"]:
        raise RecoveryInputError("Attempt ID changed; inspect again")
    updated = deepcopy(original)
    if action == "adopt":
        if not message_ts:
            raise RecoveryInputError("Adoption requires --message-ts")
        client = slack_client_for_team(team_id, read_only=not apply)
        if client is None:
            raise RecoveryInputError("No Slack client available")
        response = client.conversations_history(
            channel=attempt["channel"],
            oldest=message_ts,
            latest=message_ts,
            inclusive=True,
            limit=1,
            include_all_metadata=True,
        )
        matches = [
            message
            for message in response.get("messages", [])
            if message.get("ts") == message_ts
            and message.get("metadata", {}).get("event_type") == "f3_calendar_replacement"
            and message.get("metadata", {}).get("event_payload", {}).get("delivery_id") == attempt_id
        ]
        if response.get("ok") is not True or len(matches) != 1:
            raise RecoveryInputError("Message does not match the recorded delivery attempt")
        _adopt_calendar_delivery(updated, attempt, message_ts)
    elif action == "clear":
        if not confirm_unsent:
            raise RecoveryInputError("Clearing requires explicit --confirm-unsent after independent verification")
        updated["q_image_delivery_attempt"] = None
        updated["q_image_repost_pending"] = bool(original.get("q_image_repost_on_changes"))
        updated["q_image_deferred_file_deletions"] = list(
            dict.fromkeys(
                [
                    *(original.get("q_image_deferred_file_deletions") or []),
                    *(value for key, value in attempt["images"].items() if key.startswith("calendar_image_")),
                ]
            )
        )
    else:
        raise RecoveryInputError("Unknown recovery action")
    if apply:
        count = (
            session.query(SlackSpace)
            .filter(SlackSpace.team_id == team_id, SlackSpace.settings == cast(original, JSONB))
            .update({"settings": _calendar_settings_update(original, updated)}, synchronize_session=False)
        )
        if count != 1:
            raise RecoveryInputError("Settings changed during recovery; inspect again")
        session.commit()
        report["applied"] = True
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("inspect", "adopt", "clear"), nargs="?", default="inspect")
    parser.add_argument("--team", required=True)
    parser.add_argument("--attempt")
    parser.add_argument("--message-ts")
    parser.add_argument("--confirm-unsent", action="store_true")
    parser.add_argument("--apply", action="store_true", help="Apply the previewed change")
    args = parser.parse_args(argv)
    try:
        with get_session() as session:
            report = recover_delivery(
                session, args.team, args.action, args.attempt, args.message_ts, args.confirm_unsent, args.apply
            )
        print(json.dumps(report))
        return 0
    except RecoveryInputError as error:
        print(str(error), file=sys.stderr)
    except Exception as error:
        log_error_event(logger, "slack.calendar_images.operator_recovery_failed", error, team_id=args.team)
        print("Calendar recovery failed; see logs", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
