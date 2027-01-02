import os
import re
from logging import Logger

from f3_data_models.models import Org, Org_x_SlackSpace, SlackSpace, SlackUser
from f3_data_models.utils import DbManager
from slack_sdk.models.blocks import (
    ActionsBlock,
    HeaderBlock,
    InputBlock,
    RichTextBlock,
    RichTextListElement,
    RichTextSectionElement,
    SectionBlock,
)
from slack_sdk.models.blocks.block_elements import (
    ButtonElement,
    DatePickerElement,
    ExternalDataSelectElement,
    PlainTextInputElement,
)
from slack_sdk.models.views import View, ViewState
from slack_sdk.web import WebClient

# from features.calendar.series import create_events
from infrastructure.api_client.client import get_f3_api_client
from infrastructure.api_client.exceptions import F3ApiError
from infrastructure.api_client.refusal import describe_refusal
from utilities.builders import send_error_response
from utilities.constants import LOCAL_DEVELOPMENT
from utilities.database.orm import SlackSettings
from utilities.database.settings import settings_patch
from utilities.database.special_queries import get_admin_users
from utilities.helper_functions import (
    get_region_record,
    get_user,
    inactive_user_names,
    safe_convert,
    safe_get,
    update_local_region_records,
)
from utilities.slack.actions import LOADING_ID
from utilities.slack_tokens.client import slack_client_for_team

CONNECT_EXISTING_REGION = "connect_existing_region"
CREATE_NEW_REGION = "create_new_region"
CONNECT_EXISTING_REGION_CALLBACK_ID = "connect_existing_region"
CREATE_NEW_REGION_CALLBACK_ID = "create_new_region"
SELECT_REGION = "select_region"
NEW_REGION_NAME = "new_region_name"
STARFISH_EXISTING_REGION = "connect_region_starfish"
SEARCH_REGION = "search_region"
MIGRATION_DATE = "connect_migration_date"
APPROVE_CONNECTION = "approve_connection"
DENY_CONNECTION = "deny_connection"
APPROVER_NOT_ADMIN = (
    "The connection wasn't approved because your F3 account isn't an admin of this region or of an organization "
    "above it. Nothing was connected."
)
APPROVER_INACTIVE = "The connection wasn't approved because your F3 account isn't active. Nothing was connected."
REQUESTER_INACTIVE = (
    "The connection wasn't approved because the requester's F3 account isn't active. Nothing was connected. "
    "Have them reactivate their account, then approve the request again."
)
APPROVAL_CONFLICT = (
    "The connection wasn't approved because the region was being changed at the same time. Nothing was connected. "
    "Please approve the request again."
)
SLACK_TEAM_ID_PATTERN = re.compile(r"T[A-Z0-9]+\Z")


def _get_requester_slack_space(team_id):
    """Resolve the installed workspace from the DB, never from Slack metadata."""
    if not isinstance(team_id, str) or not SLACK_TEAM_ID_PATTERN.fullmatch(team_id):
        return None
    slack_space = DbManager.find_first_record(SlackSpace, [SlackSpace.team_id == team_id])
    return slack_space or None


def _admin_client(logger: Logger):
    """Client for the admin workspace named by ADMIN_TEAM_ID, or None when admin notifications aren't configured."""
    admin_team_id = os.environ.get("ADMIN_TEAM_ID")
    if not admin_team_id:
        logger.warning(
            "slack.token.admin_team_missing",
            extra={"json_fields": {"event": "slack.token.admin_team_missing", "reason": "unset"}},
        )
        return None
    admin_client = slack_client_for_team(admin_team_id)
    if admin_client is None:
        logger.warning(
            "slack.token.admin_team_missing",
            extra={
                "json_fields": {
                    "event": "slack.token.admin_team_missing",
                    "reason": "no_token",
                    "team_id": admin_team_id,
                }
            },
        )
    return admin_client


def _notify_admin_request_unverified(body: dict, logger: Logger):
    channel_id = (
        safe_get(body, "container", "channel_id")
        or safe_get(body, "channel", "id")
        or safe_get(body, "channel", "channel_id")
    )
    user_id = safe_get(body, "user", "id") or safe_get(body, "user_id")
    if not channel_id or not user_id:
        return
    admin_client = _admin_client(logger)
    if admin_client is None:
        return
    try:
        admin_client.chat_postEphemeral(
            channel=channel_id,
            user=user_id,
            text=(
                "The requester workspace could not be verified. Please ask them to resubmit; this request needs review."
            ),
        )
    except Exception:
        logger.info("Could not display unverified connection request feedback")


def grant_region_admin(region_id: int, acting_user_id: int, user_id: int) -> None:
    """Makes the user an admin of the region through the API, on the acting user's authority. Leaves every other admin
    alone, and succeeds if the user already is one."""
    get_f3_api_client().patch(
        f"/v1/org/region/{region_id}",
        json={"admins": {"managedUserIds": [user_id], "adminUserIds": [user_id]}},
        acting_user_id=acting_user_id,
    )


def claim_first_admin(region_id: int, acting_user_id: int) -> None:
    """Makes the acting user the region's admin, and succeeds if they already are one. The API refuses with 409 if
    someone else is, or if another change held the region too long, so a 409 doesn't prove the region has an admin."""
    get_f3_api_client().post(f"/v1/org/region/{region_id}/first-admin", json={}, acting_user_id=acting_user_id)


def _grant_refusal_message(error: F3ApiError, requester: SlackUser) -> str | None:
    """Why the API refused to make the requester an admin, or None for a fault the approver can't act on."""
    _, _, code = describe_refusal(error, {}, "")
    if error.status_code == 401:
        # Under the bot's own key the API refuses every approver, so the refusal says nothing about this one.
        if not get_f3_api_client().acts_for_users:
            return None
        return {"UNAUTHORIZED": APPROVER_NOT_ADMIN, "ACTING_USER_INVALID": APPROVER_INACTIVE}.get(code)
    if error.status_code == 400 and inactive_user_names([requester]):
        return REQUESTER_INACTIVE
    return APPROVAL_CONFLICT if error.status_code == 409 else None


def build_connect_options_form(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    # Create the form
    # should start with text saying "Connect your workspace to a F3 region"
    # then two buttons: "Connect to an existing region" and "Create a new region"
    form: View = View(
        type="modal",
        title="Connect your workspace",
        blocks=[
            SectionBlock(
                text="This Slack workspace is not currently connected to a F3 region. Please select an option below to request a connection.",  # noqa
            ),
            ActionsBlock(
                elements=[
                    ButtonElement(
                        text="Connect to an existing region",
                        action_id=CONNECT_EXISTING_REGION,
                    ),
                    # ButtonElement(
                    #     text="Create a new region",
                    #     action_id=CREATE_NEW_REGION,
                    # ),
                    # ButtonElement(
                    #     text="Starfish from an exisiting region",
                    #     action_id=STARFISH_EXISTING_REGION,
                    # ),
                ]
            ),
        ],
    )
    if safe_get(body, LOADING_ID):
        client.views_update(view_id=safe_get(body, LOADING_ID), view=form)
    else:
        client.views_push(trigger_id=safe_get(body, "trigger_id"), view=form)
    # client.views_push(interactivity_pointer=safe_get(body, "trigger_id"), view=form)


def handle_connect_options(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    action_id = safe_get(body, "actions", 0, "action_id")
    if action_id == CONNECT_EXISTING_REGION:
        build_existing_region_form(body, client, logger, context)
    elif action_id == CREATE_NEW_REGION:
        build_new_region_form(body, client, logger, context)
    elif not action_id:
        if safe_get(body, "view", "callback_id") == CONNECT_EXISTING_REGION_CALLBACK_ID:
            handle_existing_region_selection(body, client, logger, context)
        else:
            build_connect_options_form(body, client, logger, context)
    elif action_id == SEARCH_REGION:
        build_existing_region_form(body, client, logger, context)


def build_existing_region_form(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    form: View = View(
        type="modal",
        callback_id=CONNECT_EXISTING_REGION_CALLBACK_ID,
        title="Connect existing region",
        blocks=[
            InputBlock(
                label="Search for a region",
                block_id=SELECT_REGION,
                element=ExternalDataSelectElement(
                    action_id=SELECT_REGION,
                    placeholder="Start typing to search...",
                    min_query_length=3,
                ),
                optional=False,
            ),
            InputBlock(
                label="Start Date",
                block_id=MIGRATION_DATE,
                element=DatePickerElement(
                    action_id=MIGRATION_DATE,
                    placeholder="Select a start date",
                ),
                optional=False,
                hint="Event instances will be created for this day forward in the system.",  # noqa
            ),
            SectionBlock(
                text="If your region is not appearing in the search, it's likely because it hasn't been set up yet. Please submit a new region request at https://f3nation.com/start-region. Once your Expansion Q has reached out and approved your request, you can come back here to connect the app.",  # noqa
            ),
        ],
        submit="Request Connection",
    )

    client.views_update(view_id=safe_get(body, "view", "id"), view=form)


def build_new_region_form(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    form: View = View(
        type="modal",
        callback_id=CREATE_NEW_REGION_CALLBACK_ID,
        title="Create a new region",
        blocks=[
            InputBlock(
                label="Region Name",
                block_id=NEW_REGION_NAME,
                element=PlainTextInputElement(
                    placeholder="Enter the region name",
                    action_id=NEW_REGION_NAME,
                ),
            ),
        ],
        submit="Request Creation",
    )
    client.views_update(view_id=safe_get(body, "view", "id"), view=form)


def handle_existing_region_selection(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    state = ViewState(**safe_get(body, "view", "state"))
    region_select = state.values.get(SELECT_REGION).get(SELECT_REGION)
    date_select = state.values.get(MIGRATION_DATE).get(MIGRATION_DATE)
    user_id = safe_get(body, "user", "id")
    user_info = client.users_info(user=user_id)
    team_id = safe_get(body, "team", "id")
    user_name = safe_get(user_info, "user", "profile", "display_name") or safe_get(user_info, "user", "name")
    region_record = region_record or get_region_record(team_id, body, context, client, logger)
    region_id = region_select.selected_option.get("value")
    # The option's text may be shortened, and the admins approve by the name they read.
    org = DbManager.find_first_record(Org, [Org.id == safe_convert(region_id, int)])
    region_name = org.name if org else region_select.selected_option.get("text").get("text")
    metadata = {
        "event_type": "region_connection_request",
        "event_payload": {
            "user_id": safe_get(body, "user", "id"),
            "region_id": region_id,
            "region_name": region_name,
            "migration_date": date_select.selected_date,
            "team_id": team_id,
        },
    }

    if LOCAL_DEVELOPMENT:
        body["message"] = {"metadata": metadata}
        handle_approve_connection(body, client, logger, context, region_record, auto_approved=True)
        view: View = View(
            type="modal",
            title="Connect existing region",
            blocks=[
                SectionBlock(
                    text="Since this is a local development environment, the connection request has been automatically approved. You can close this window!",  # noqa
                )
            ],
        )
        client.views_update(view_id=safe_get(body, "view", "previous_view_id"), view=view)
        return

    blocks = [
        HeaderBlock(text="Region Connection Request"),
        RichTextBlock(
            elements=[
                RichTextListElement(
                    style="bullet",
                    indent=0,
                    elements=[
                        RichTextSectionElement(
                            elements=[
                                {
                                    "type": "text",
                                    "text": f"Region: {region_name}",
                                }
                            ]
                        ),
                        RichTextSectionElement(
                            elements=[
                                {
                                    "type": "text",
                                    "text": f"Workspace Domain: {safe_get(body, 'team', 'domain')}",
                                }
                            ]
                        ),
                        RichTextSectionElement(
                            elements=[
                                {
                                    "type": "text",
                                    "text": f"Requestor: {user_name}",
                                }
                            ]
                        ),
                        RichTextSectionElement(
                            elements=[
                                {
                                    "type": "text",
                                    "text": f"PAXMiner Region: {region_record.paxminer_schema or 'No PAXMiner connection'}",  # noqa
                                }
                            ]
                        ),
                        RichTextSectionElement(
                            elements=[
                                {
                                    "type": "text",
                                    "text": f"Selected Migration Date: {date_select.selected_date}",
                                }
                            ]
                        ),
                    ],
                ),
            ]
        ),
        ActionsBlock(
            elements=[
                ButtonElement(
                    text="Approve",
                    action_id=APPROVE_CONNECTION,
                    value=region_select.selected_option.get("value"),
                    style="primary",
                ),
                ButtonElement(
                    text="Deny",
                    action_id=DENY_CONNECTION,
                    value=region_select.selected_option.get("value"),
                    style="danger",
                ),
            ]
        ),
    ]
    admin_channel_id = os.environ.get("ADMIN_CHANNEL_ID")
    send_client = _admin_client(logger) if admin_channel_id else None
    if send_client is not None:
        try:
            send_client.chat_postMessage(
                channel=admin_channel_id,
                text="Region Connection Request",
                blocks=blocks,
                metadata=metadata,
            )
        except Exception as e:
            logger.error(f"Error sending region connection request: {e}")

    # update modal to indicate that the request has been submitted and is pending review

    form: View = View(
        type="modal",
        title="Connect existing region",
        blocks=[
            SectionBlock(
                text="Your connection request has been submitted and is pending review by the F3 Nation Admins. I will send you a direct message when the review is complete.",  # noqa
            ),
        ],
    )
    client.views_update(view_id=safe_get(body, "view", "previous_view_id"), view=form)


def handle_new_region_creation(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    state = ViewState(**safe_get(body, "view", "state"))
    _region_name = state.values.get(NEW_REGION_NAME).get(NEW_REGION_NAME)


def handle_approve_connection(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
    auto_approved: bool = False,
):
    """``auto_approved`` is for local development, where the requester stands in for the approver."""
    approver_workspace = region_record
    metadata = safe_get(body, "message", "metadata") or {}
    metadata = metadata.get("event_payload") or {}
    team_id = metadata.get("team_id")
    slack_space_record = _get_requester_slack_space(team_id)
    if not slack_space_record:
        logger.warning("Unable to resolve requester workspace credentials for connection approval.")
        _notify_admin_request_unverified(body, logger)
        return
    workspace_settings = safe_get(slack_space_record, "settings")
    if not isinstance(workspace_settings, dict) or workspace_settings.get("team_id") != team_id:
        logger.warning("Unable to resolve requester workspace settings for connection approval.")
        _notify_admin_request_unverified(body, logger)
        return
    try:
        region_record = SlackSettings.from_stored(workspace_settings)
    except (TypeError, ValueError):
        logger.warning("Unable to parse requester workspace settings for connection approval.")
        _notify_admin_request_unverified(body, logger)
        return
    requester_client = slack_client_for_team(team_id)
    if requester_client is None:
        logger.warning("Unable to resolve requester workspace credentials for connection approval.")
        _notify_admin_request_unverified(body, logger)
        return
    org_record = DbManager.get(Org, metadata.get("region_id"))
    region_record.org_id = org_record.id
    slack_user_id = metadata.get("user_id")
    requester = get_user(slack_user_id, region_record, requester_client, logger)

    # Granted before connecting, so a refused approval leaves nothing half done.
    if not auto_approved:
        approver = get_user(safe_get(body, "user", "id"), approver_workspace, client, logger)
        try:
            grant_region_admin(org_record.id, approver.user_id, requester.user_id)
        except F3ApiError as error:
            message = _grant_refusal_message(error, requester)
            if message is None:
                raise
            _, summary, _ = describe_refusal(error, {}, "")
            logger.warning(
                f"slackbot.region_connection.approval_refused status={error.status_code} {summary} "
                f"region_id={org_record.id}"
            )
            send_error_response(body, client, message)
            return

    # Ignoring an existing link lets an approval that failed partway be retried.
    DbManager.create_or_ignore(
        Org_x_SlackSpace, [Org_x_SlackSpace(org_id=org_record.id, slack_space_id=slack_space_record.id)]
    )
    region_record.migration_date = metadata.get("migration_date")
    DbManager.update_records(
        cls=SlackSpace,
        filters=[SlackSpace.team_id == region_record.team_id],
        fields={SlackSpace.settings: settings_patch(region_record, ["migration_date", "org_id"])},
    )

    # No approver can grant the role here, so it comes from the first-admin rule, which needs the workspace connected.
    if auto_approved:
        # The workspace is connected whatever happens to the claim, so the cached settings must say so.
        update_local_region_records()
        try:
            claim_first_admin(org_record.id, requester.user_id)
        except F3ApiError as error:
            if error.status_code != 409 or not get_admin_users(org_record.id, region_record.team_id):
                raise
            logger.warning("slackbot.region_connection.first_admin_refused status=409")

    # Create events from the migration date forward
    # event_records = DbManager.find_records(
    #     Event,
    #     filters=[
    #         Event.is_active,
    #         or_(Event.org_id == region_record.org_id, Event.org.has(Org.parent_id == region_record.org_id)),
    #         or_(Event.end_date >= current_date_cst(), Event.end_date.is_(None)),
    #     ],
    #     joinedloads="all",
    # )
    # start_date = (
    #     safe_convert(metadata.get("migration_date"), datetime.strptime, args=["%Y-%m-%d"]) or datetime.now()
    # ).date()
    # create_events(event_records, clear_first=True, start_date=start_date)

    blocks = [
        HeaderBlock(text="Region Connection Request Approved"),
        SectionBlock(
            text=f"Your region connection request was approved by the F3 Nation Admins! Your slack space is now connected to {metadata.get('region_name')}. Your PAX can start signing up to Q through the `/f3-calendar` command."  # noqa
        ),
    ]
    if metadata.get("user_id"):
        try:
            requester_client.chat_postMessage(
                channel=metadata.get("user_id"),
                text="Region Connection Request Approved",
                blocks=blocks,
            )
        except Exception as e:
            logger.error(f"Error sending region connection approval: {e}")

    # Update the original admin message to remove action buttons and indicate completion
    try:
        channel_id = (
            safe_get(body, "container", "channel_id")
            or safe_get(body, "channel", "id")
            or safe_get(body, "channel", "channel_id")
        )
        message_ts = safe_get(body, "container", "message_ts") or safe_get(body, "message", "ts")

        admin_client = _admin_client(logger) if channel_id and message_ts else None
        if admin_client is not None:
            admin_blocks = [
                HeaderBlock(text="Region Connection Request - Approved"),
                SectionBlock(
                    text=(
                        f"Approved by <@{safe_get(body, 'user', 'id')}>. "
                        f"This request is complete. Region: {metadata.get('region_name')} | "
                        f"Migration Date: {metadata.get('migration_date')}"
                    )
                ),
            ]
            admin_client.chat_update(
                channel=channel_id,
                ts=message_ts,
                text="Region Connection Request - Approved",
                blocks=admin_blocks,
            )
    except Exception as e:
        logger.error(f"Error updating original admin message: {e}")

    update_local_region_records()


def handle_deny_connection(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    metadata = safe_get(body, "message", "metadata") or {}
    metadata = metadata.get("event_payload") or {}
    slack_space_record = _get_requester_slack_space(metadata.get("team_id"))
    send_client = slack_client_for_team(metadata.get("team_id")) if slack_space_record else None
    if send_client is None:
        logger.warning("Unable to resolve requester workspace credentials for connection denial.")
        return
    blocks = [
        HeaderBlock(text="Region Connection Request Denied"),
        SectionBlock(
            text="Your region connection request was denied by the F3 Nation Admins. Please reach out to it@f3nation.com for more information."  # noqa
        ),
    ]
    if metadata.get("user_id"):
        try:
            send_client.chat_postMessage(
                channel=metadata.get("user_id"),
                text="Region Connection Request Denied",
                blocks=blocks,
            )
        except Exception as e:
            logger.error(f"Error sending region connection denial: {e}")
