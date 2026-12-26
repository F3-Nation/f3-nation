import copy
from logging import Logger
from typing import List

from f3_data_models.models import EventInstance, Org, Org_Type
from f3_data_models.utils import DbManager, get_session
from slack_sdk.models.blocks import (
    DividerBlock,
    InputBlock,
    SectionBlock,
)
from slack_sdk.models.blocks.basic_components import Option
from slack_sdk.models.blocks.block_elements import ChannelSelectElement, ExternalDataSelectElement, SelectElement
from slack_sdk.web import WebClient
from sqlalchemy import func, select

from infrastructure.api_client.client import get_f3_api_client
from infrastructure.api_client.exceptions import F3ApiError
from infrastructure.api_client.refusal import describe_refusal
from utilities.builders import send_error_response
from utilities.database.orm import SlackSettings
from utilities.helper_functions import escape_mrkdwn, safe_convert, safe_get
from utilities.slack.sdk_orm import SdkBlockView

# Action IDs
PAXMINER_ORIGINATING_CHANNEL = "paxminer-originating-channel"
PAXMINER_EVENT_TYPE = "paxminer-event-type"
PAXMINER_AO = "paxminer-assign-ao"
PAXMINER_MAPPING_ID = "paxminer-mapping-id"
PAXMINER_REGION = "paxminer-assign-region"
PAXMINER_CURRENT_MAPPING = "paxminer-current-mapping"

REASSIGN_PATH = "/v1/event-instance/reassign"
# Keep this at or below the API's reassign limit: it refuses a longer list.
REASSIGN_BATCH_SIZE = 1000
# Longer than the client's default: a batch that times out leaves its outcome unknown.
REASSIGN_TIMEOUT_SECONDS = 20.0


def get_paxminer_mapping_text(channel_id: str) -> str:
    session = get_session()
    query = (
        session.query(Org.name, func.count(EventInstance.id))
        .join(EventInstance, EventInstance.org_id == Org.id)
        .filter(EventInstance.meta.op("->>")("og_channel") == channel_id)
        .group_by(Org.name)
        .order_by(func.count(EventInstance.id).desc())
    )
    results = query.all()
    if not results:
        return "No paxminer import found from this channel. The migration may not have been run yet (check your migration date), or the migration may have been run before we started adding channel metadata. If this is the case, you can request a remigration from the dev team."  # noqa: E501
    output = "*Current Mapping:*\n"
    mapping_lines = [f"{count} Events -> *{org_name}*" for org_name, count in results]
    session.close()
    return output + "\n".join(mapping_lines)


def get_unmapped_channels_section(region_org_id: int) -> SectionBlock:
    session = get_session()
    query = (
        session.query(EventInstance.meta.op("->>")("og_channel"), func.count(EventInstance.id))
        .filter(
            EventInstance.meta.op("->>")("source") == "paxminer_import",
            EventInstance.is_active.is_(True),
            EventInstance.org_id == region_org_id,
        )
        .group_by(EventInstance.meta.op("->>")("og_channel"))
        .order_by(func.count(EventInstance.id).desc())
    )
    results = query.all()
    session.close()
    if not results:
        return SectionBlock(
            block_id="paxminer-unmapped-channels",
            text="No unmapped data found",  # noqa: E501
        )
    unmapped_channels = []
    for channel_id, count in results:
        if channel_id:
            unmapped_channels.append(f"<#{channel_id}> -> {count} Events")
        else:
            unmapped_channels.append(f"Unknown Channel -> {count} Events")
    return SectionBlock(
        block_id="paxminer-unmapped-channels",
        text="*Unmapped Channels:*\n" + "\n".join(unmapped_channels),
    )


def build_paxminer_mapping_form(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    if safe_get(body, "actions", 0, "action_id") in [PAXMINER_ORIGINATING_CHANNEL, PAXMINER_REGION]:
        initial_channel = safe_get(
            body,
            "view",
            "state",
            "values",
            PAXMINER_ORIGINATING_CHANNEL,
            PAXMINER_ORIGINATING_CHANNEL,
            "selected_channel",
        )
        initial_org = safe_convert(
            safe_get(body, "view", "state", "values", PAXMINER_REGION, PAXMINER_REGION, "selected_option", "value"), int
        )

        org_record = DbManager.get(Org, (initial_org or region_record.org_id), joinedloads=[Org.event_types])
        event_type_options = [Option(label=et.name, value=str(et.id)) for et in org_record.event_types if et.is_active]
        initial_region = {"text": org_record.name, "value": str(org_record.id)}
        current_mapping_text = get_paxminer_mapping_text(initial_channel)
        ao_records: List[Org] = DbManager.find_records(
            Org,
            [
                Org.parent_id == (initial_org or region_record.org_id),
                Org.org_type == Org_Type.ao,
                Org.is_active.is_(True),
            ],
        )
        form = copy.deepcopy(PAXMINER_MAPPING_FORM)
        # Slack requires a picker to have options. Without them the whole update fails, region picker included.
        missing = "active AOs" if not ao_records else "active event types" if not event_type_options else None
        if missing:
            form.delete_block(PAXMINER_AO)
            form.delete_block(PAXMINER_EVENT_TYPE)
            form.add_block(
                SectionBlock(
                    text=f"{escape_mrkdwn(org_record.name)} has no {missing}, so events can't be assigned to it. "
                    "Pick another region."
                )
            )
        else:
            form.set_options(
                {
                    PAXMINER_AO: [Option(label=ao.name, value=str(ao.id)) for ao in ao_records],
                    PAXMINER_EVENT_TYPE: event_type_options,
                }
            )
        form.set_initial_values(
            {
                PAXMINER_REGION: initial_region,
                PAXMINER_ORIGINATING_CHANNEL: initial_channel,
                PAXMINER_CURRENT_MAPPING: current_mapping_text,
            }
        )
        update_view_id = safe_get(body, "view", "id")
        submit_button_text = "None" if missing else "Submit"
    else:
        form = copy.deepcopy(PAXMINER_MAPPING_FORM)
        form.blocks = form.blocks[:2]  # only keep the channel select block
        form.blocks.append(get_unmapped_channels_section(region_record.org_id))
        initial_channel = None
        update_view_id = None

    if update_view_id:
        form.update_modal(
            client=client,
            view_id=update_view_id,
            title_text="Paxminer Data Mapping",
            callback_id=PAXMINER_MAPPING_ID,
            submit_button_text=submit_button_text,
        )
    else:
        form.post_modal(
            client=client,
            trigger_id=safe_get(body, "trigger_id"),
            title_text="Paxminer Data Mapping",
            callback_id=PAXMINER_MAPPING_ID,
            new_or_add="add",
            submit_button_text="None",
        )


PAXMINER_MAPPING_FORM = SdkBlockView(
    blocks=[
        SectionBlock(
            block_id="paxminer-mapping-instructions",
            text="Use this tool *after* your paxminer data has been migrated (ie after you migration date). The tool allows you to re-assign imported paxminer events to a different AO, as sometimes the migration script will get it wrong. Notes:\n - Include AOs that starfished prior to your migration, to preserve the historical data with the local AO that generated it\n - Updates to PAX Vault are not instant, please wait up to an hour for these changes to be reflected",  # noqa: E501
        ),
        InputBlock(
            label="Originating Channel",
            block_id=PAXMINER_ORIGINATING_CHANNEL,
            element=ChannelSelectElement(
                action_id=PAXMINER_ORIGINATING_CHANNEL,
            ),
            dispatch_action=True,
            hint="Unarchive the channel if you don't see it in the list.",
        ),
        DividerBlock(),
        SectionBlock(
            block_id=PAXMINER_CURRENT_MAPPING,
            text="Current mapping",
        ),  # Placeholder for current mapping text
        InputBlock(
            label="Assign to Region",
            block_id=PAXMINER_REGION,
            element=ExternalDataSelectElement(
                action_id=PAXMINER_REGION,
                placeholder="Select a region...",
            ),
            optional=False,
            dispatch_action=True,
        ),
        InputBlock(
            label="Assign to AO",
            block_id=PAXMINER_AO,
            element=SelectElement(
                action_id=PAXMINER_AO,
            ),
            optional=False,
        ),
        InputBlock(
            label="Assign to Event Type",
            block_id=PAXMINER_EVENT_TYPE,
            element=SelectElement(
                action_id=PAXMINER_EVENT_TYPE,
            ),
            optional=False,
        ),
    ]
)


def _imported_event_instance_ids(channel_id: str) -> List[int]:
    """Every event instance imported from the channel, in any org and whether or not it is active."""
    with get_session() as session:
        return list(
            session.scalars(
                select(EventInstance.id)
                .where(EventInstance.meta.op("->>")("og_channel") == channel_id)
                .order_by(EventInstance.id)
            )
        )


def reassign_event_instances(event_instance_ids: List[int], ao_id: int, event_type_id: int) -> dict:
    """Move up to REASSIGN_BATCH_SIZE event instances to the AO, with that one event type, or none of them."""
    return get_f3_api_client().post(
        REASSIGN_PATH,
        json={"eventInstanceIds": event_instance_ids, "aoId": ao_id, "eventTypeId": event_type_id},
        timeout_seconds=REASSIGN_TIMEOUT_SECONDS,
    )


def _is_refusal(error: F3ApiError) -> bool:
    """The API answered and refused the batch, so none of it was saved. Any other failure may have been saved."""
    return 400 <= error.status_code < 500


def _is_bot_fault(error: F3ApiError) -> bool:
    """The bot's access or the API's route is wrong, not the mapping, so the admin can't fix it."""
    if error.status_code == 404:
        return describe_refusal(error, {}, "")[2] != "NOT_FOUND"
    return error.status_code in (401, 403)


def _refusal_reason(error: F3ApiError) -> str:
    reason, _, _ = describe_refusal(error, {}, "The F3 Nation API refused the change.")
    return reason.rstrip(".")


def _reassign_failed_message(error: F3ApiError, reassigned: int, total: int) -> str:
    """What the user is told when a batch failed after `reassigned` of the `total` events were moved."""
    done = f"{reassigned} of {total}" if reassigned else f"None of the {total}"
    if _is_refusal(error):
        return (
            f"{done} events were reassigned. {_refusal_reason(error)}. "
            "Once that is fixed, if nobody has mapped this channel again since, "
            "submit the same mapping again to finish."
        )
    confirmed = f"{done} events were reassigned, but we" if reassigned else "We"
    return (
        f"{confirmed} couldn't confirm whether the {'rest' if reassigned else 'events'} were. "
        "If nobody has mapped this channel again since, it's safe to submit the same mapping again to finish."
    )


def handle_paxminer_mapping_post(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    data = PAXMINER_MAPPING_FORM.get_selected_values(body)
    if data.get(PAXMINER_ORIGINATING_CHANNEL) and data.get(PAXMINER_AO) and data.get(PAXMINER_EVENT_TYPE):
        ao_id = int(data[PAXMINER_AO])
        event_type_id = int(data[PAXMINER_EVENT_TYPE])
        event_instance_ids = _imported_event_instance_ids(data[PAXMINER_ORIGINATING_CHANNEL])
        total = len(event_instance_ids)
        for start in range(0, total, REASSIGN_BATCH_SIZE):
            try:
                reassign_event_instances(event_instance_ids[start : start + REASSIGN_BATCH_SIZE], ao_id, event_type_id)
            except F3ApiError as error:
                refused = _is_refusal(error)
                log = logger.warning if refused and not _is_bot_fault(error) else logger.error
                log(
                    "slack.paxminer_mapping.reassign_refused"
                    if refused
                    else "slack.paxminer_mapping.reassign_outcome_unknown",
                    extra={
                        "json_fields": {
                            "ao_id": ao_id,
                            "event_type_id": event_type_id,
                            "reassigned": start,
                            "total": total,
                            "status": error.status_code,
                            "cause": type(error.__cause__).__name__ if error.__cause__ else None,
                            # The API's refusal messages for this call hold no personal data.
                            **({"reason": _refusal_reason(error)[:200]} if refused else {}),
                        }
                    },
                )
                send_error_response(body=body, client=client, error=_reassign_failed_message(error, start, total))
                return
