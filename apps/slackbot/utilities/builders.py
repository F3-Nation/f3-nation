import copy
import time
from logging import Logger
from typing import Any, Dict, Optional

from slack_sdk.models.blocks import (
    ContextBlock,
    DividerBlock,
    SectionBlock,
)
from slack_sdk.models.blocks.basic_components import PlainTextObject
from slack_sdk.models.views import View
from slack_sdk.web import WebClient

from utilities import constants
from utilities.database.orm import SlackSettings
from utilities.database.special_queries import get_admin_users
from utilities.helper_functions import safe_get
from utilities.slack import actions, forms

SUBMISSION_WAIT_VIEW = View(
    type="modal",
    title="Submitting...",
    blocks=[
        {
            "type": "alert",
            "text": {
                "type": "mrkdwn",
                "text": "Submitting your form, please wait... :hourglass_flowing_sand:",
                "verbatim": False,
            },
            "level": "info",
        },
        {"type": "divider"},
        {
            "type": "context",
            "elements": [
                {
                    "type": "mrkdwn",
                    "text": "If this takes longer than 10 seconds, please check back later or contact support.",
                }
            ],
        },
    ],
)


def update_submission_wait_view(
    client: WebClient,
    logger: Logger,
    title: str,
    level: constants.AlertLevel,
    text: str,
    view_id: Optional[str] = None,
    detail_sections: Optional[list[str]] = None,
) -> None:
    """
    Update the submission wait view with a new title, level, and text.
    """
    # truncate text to 200 characters
    if len(text) > 200:
        text = text[:197] + "..."

    view = View(
        type="modal",
        title=title,
        blocks=[
            {"type": "alert", "text": {"type": "mrkdwn", "text": text, "verbatim": False}, "level": level.value},
            *[SectionBlock(text={"type": "mrkdwn", "text": section}) for section in detail_sections or []],
            {"type": "divider"},
            {"type": "context", "elements": [{"type": "mrkdwn", "text": "You can close this form now."}]},
        ],
    )
    if not view_id:
        logger.error("Failed to update submission wait view: missing view_id")
        return

    try:
        client.views_update(
            view_id=view_id,
            view=view,
        )
    except Exception as e:
        logger.error(f"Failed to update submission wait view: {e}")


def submit_modal() -> Dict[str, Any]:
    return {
        "response_action": "update",
        "view": View(
            type="modal",
            title="Submitting...",
            external_id=actions.SUBMIT_MODAL_EXTERNAL_ID,
            blocks=[
                SectionBlock(
                    text=PlainTextObject(text="Submitting your form, please wait... :hourglass_flowing_sand:")
                ),
                DividerBlock(),
                ContextBlock(
                    elements=[
                        PlainTextObject(
                            text="If this takes longer than 10 seconds, please check back later or contact support."
                        )
                    ]
                ),
            ],
        ),
    }


def submit_modal_success() -> Dict[str, Any]:
    return {
        "response_action": "update",
        "view": View(
            type="modal",
            title="Submitting...",
            external_id=actions.SUBMIT_MODAL_EXTERNAL_ID,
            blocks=[
                SectionBlock(
                    text=PlainTextObject(
                        text=":white_check_mark: Your data was saved successfully! You can close this form now."
                    )  # noqa: E501
                ),
            ],
        ),
    }


def update_submit_modal(client: WebClient, logger: Logger, text: str) -> Dict[str, Any]:
    view = View(
        type="modal",
        title="Success!",
        external_id=actions.SUBMIT_MODAL_EXTERNAL_ID,
        blocks=[
            SectionBlock(text=f":white_check_mark: {text} You can close this form now."),
        ],
    )
    try:
        client.views_update(
            external_id=actions.SUBMIT_MODAL_EXTERNAL_ID,
            view=view.to_dict(),
        )
    except Exception as e:
        logger.error(f"Failed to update submit modal: {e}")


def add_loading_form(body: dict, client: WebClient, new_or_add: str = "new") -> str:
    trigger_id = safe_get(body, "trigger_id")
    if safe_get(body, "view", "id"):
        loading_form_response = forms.LOADING_FORM.update_modal(
            client=client,
            view_id=safe_get(body, "view", "id"),
            title_text="Loading...",
            submit_button_text="None",
            callback_id="loading-id",
        )
    else:
        loading_form_response = forms.LOADING_FORM.post_modal(
            client=client,
            trigger_id=trigger_id,
            title_text="Loading...",
            submit_button_text="None",
            callback_id="loading-id",
            new_or_add=new_or_add,
        )
    # wait 0.3 seconds
    time.sleep(0.3)
    return safe_get(loading_form_response, "view", "id")


def add_debug_form(body: dict, client: WebClient, new_or_add: str = "new") -> str:
    trigger_id = safe_get(body, "trigger_id")

    form = View(
        type="modal",
        title="Debug Mode",
        external_id=actions.DEBUG_FORM_EXTERNAL_ID,
        blocks=[
            SectionBlock(text=":beetle: Debug Mode"),
        ],
    )

    view_id = safe_get(body, "view", "id")
    view_hash = safe_get(body, "view", "hash")

    if view_id:
        # We are already in a modal context (e.g., view_submission). Update that modal by id.
        res = client.views_update(
            view_id=view_id,
            hash=view_hash,
            view=form.to_dict(),
        )
    else:
        # We have a trigger_id (e.g., block_actions/shortcuts). Open a new modal.
        res = client.views_open(
            trigger_id=trigger_id,
            view=form.to_dict(),
        )

    return safe_get(res, "view", "id")


def ignore_event(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    logger.debug("Ignoring event")


NOT_REGION_ADMIN = (
    "Your changes weren't saved because your Slack account isn't linked to a region admin. "
    "Please ask one of your region's admins for help."
)


def confirm_region_admin(body: dict, client: WebClient, logger: Logger, region_record: SlackSettings) -> bool:
    """Whether the submitter is a region admin right now. If not, tell them nothing was saved.

    The settings menu checks this too, but a form can still be submitted after its user loses the role or their Slack
    account is relinked. This reads the link from the database, because a cached one can still name the old F3 user.
    """
    if constants.ALL_USERS_ARE_ADMINS:
        return True
    submitter_id = safe_get(body, "user", "id")
    admin_users = get_admin_users(region_record.org_id, slack_team_id=region_record.team_id)
    if any(slack_user and slack_user.slack_id == submitter_id for _, slack_user in admin_users):
        return True
    logger.warning("slackbot.settings.save_refused reason=not_region_admin")
    send_error_response(body, client, NOT_REGION_ADMIN)
    return False


def send_error_response(body: dict, client: WebClient, error: str) -> None:
    error_form = copy.deepcopy(forms.ERROR_FORM)
    error_msg = constants.ERROR_FORM_MESSAGE_TEMPLATE.format(error=error)
    error_form.set_initial_values({actions.ERROR_FORM_MESSAGE: error_msg})

    loading_view_id = safe_get(body, actions.LOADING_ID)
    if loading_view_id:
        try:
            error_form.update_modal(
                client=client,
                view_id=loading_view_id,
                title_text="F3 Nation Error",
                submit_button_text="None",
                callback_id="error-id",
                raise_on_error=True,
            )
            current_view_id = safe_get(body, "view", "id")
            if current_view_id is None or current_view_id == loading_view_id:
                return
        except Exception:
            # BlockView.update_modal records a sanitized failure. Fall through to a DM.
            pass

    blocks = [block.as_form_field() for block in error_form.blocks]
    user_id = safe_get(body, "user", "id") or safe_get(body, "user_id") or safe_get(body, "event", "user")
    client.chat_postMessage(channel=user_id, text=error, blocks=blocks)
