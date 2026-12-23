import copy
import json
from logging import Logger
from typing import List

from slack_sdk.web import WebClient

from application.ao import AoData
from application.ao.service import AoService
from application.position import PositionData, PositionWithAssignmentsData
from application.position.service import PositionService
from infrastructure.api_client.ao_repository import get_api_ao_repository
from infrastructure.api_client.position_repository import get_api_position_repository
from utilities.builders import confirm_region_admin, send_error_response
from utilities.constants import FORM_OPENED_WITH
from utilities.database.orm import SlackSettings
from utilities.helper_functions import (
    _parse_view_private_metadata,
    get_linked_user_ids,
    get_user,
    is_form_out_of_date,
    opened_with_metadata,
    safe_convert,
    safe_get,
)
from utilities.slack import actions, forms, orm

FORM_OUT_OF_DATE = (
    "Your changes weren't saved because this form is out of date. Please reopen SLT Settings and try again."
)

# ---------------------------------------------------------------------------
# Composition root
# ---------------------------------------------------------------------------


def _build_position_service() -> PositionService:
    return PositionService(repository=get_api_position_repository())


def _build_ao_service() -> AoService:
    return AoService(repository=get_api_ao_repository())


# ---------------------------------------------------------------------------
# Views
# ---------------------------------------------------------------------------


class PositionViews:
    @staticmethod
    def build_slt_modal(
        position_assignments: List[PositionWithAssignmentsData],
        aos: List[AoData],
        org_id: int,
        region_org_id: int,
        user_id_to_slack_id: dict,
    ) -> orm.BlockView:
        level_options = [orm.SelectorOption(name="Region", value="0")]
        for a in aos:
            level_options.append(orm.SelectorOption(name=a.name, value=str(a.id)))

        blocks = [
            orm.InputBlock(
                label="Select the SLT positions for...",
                action=actions.SLT_LEVEL_SELECT,
                element=orm.StaticSelectElement(
                    options=level_options,
                    initial_value="0" if org_id == region_org_id else str(org_id),
                ),
                dispatch_action=True,
            ),
        ]

        for p in position_assignments:
            slack_user_ids = [user_id_to_slack_id[u.user_id] for u in p.users if u.user_id in user_id_to_slack_id]
            block = orm.InputBlock(
                label=p.name,
                action=actions.SLT_SELECT + str(p.id) + "_" + str(org_id),
                optional=True,
                element=orm.MultiUsersSelectElement(
                    placeholder="Select SLT Members...",
                ),
                hint=p.description,
            )
            if slack_user_ids:
                block.element.initial_value = slack_user_ids
            blocks.append(block)

        blocks.append(
            orm.ActionsBlock(
                elements=[
                    orm.ButtonElement(
                        label=":heavy_plus_sign: New Position",
                        action=actions.CONFIG_NEW_POSITION,
                    ),
                    orm.ButtonElement(
                        label=":pencil2: Edit Positions",
                        action=actions.CONFIG_EDIT_POSITIONS,
                    ),
                ]
            )
        )

        return orm.BlockView(blocks=blocks)

    @staticmethod
    def build_position_list_modal(positions: List[PositionData]) -> orm.BlockView:
        blocks = [
            orm.ContextBlock(
                element=orm.ContextElement(
                    initial_value="Only region-specific positions can be edited or deleted.",
                ),
            )
        ]

        if not positions:
            blocks.append(
                orm.SectionBlock(
                    label="No custom positions found. Use 'New Position' to create one.",
                )
            )
        else:
            for p in positions:
                blocks.append(
                    orm.SectionBlock(
                        label=p.name,
                        action=f"{actions.POSITION_EDIT_DELETE}_{p.id}",
                        element=orm.StaticSelectElement(
                            placeholder="Edit or Delete",
                            options=orm.as_selector_options(names=["Edit", "Delete"]),
                            confirm=orm.ConfirmObject(
                                title="Are you sure?",
                                text="Are you sure you want to edit / delete this Position? This cannot be undone.",
                                confirm="Yes, I am sure",
                                deny="Whups, never mind",
                            ),
                        ),
                    )
                )

        return orm.BlockView(blocks=blocks)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _slack_ids_by_user_id(linked_user_ids: dict[str, int]) -> dict[int, str]:
    # Sorted, so a user with several Slack accounts is shown by the same one each time.
    return {user_id: slack_id for slack_id, user_id in sorted(linked_user_ids.items())}


def _shown_holders(
    positions: List[PositionWithAssignmentsData], user_id_to_slack_id: dict[int, str]
) -> list[tuple[int, str, int]]:
    """Return the (position ID, Slack ID, F3 user ID) of each holder the SLT form shows."""
    return [
        (p.id, user_id_to_slack_id[u.user_id], u.user_id)
        for p in positions
        for u in p.users
        if u.user_id in user_id_to_slack_id
    ]


# ---------------------------------------------------------------------------
# Handler functions
# ---------------------------------------------------------------------------


def build_config_slt_form(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
    update_view_id: str = None,
    selected_org_id: int = None,
    opened_with: str = None,
):
    if safe_get(body, "actions", 0, "action_id") == actions.SLT_LEVEL_SELECT:
        org_id = safe_convert(safe_get(body, "actions", 0, "selected_option", "value"), int)
        org_id = org_id if org_id != 0 else region_record.org_id
        update_view_id = safe_get(body, "view", "id")
    elif update_view_id is None:
        update_view_id = safe_get(body, actions.LOADING_ID)
        org_id = selected_org_id or region_record.org_id
    else:
        org_id = selected_org_id or region_record.org_id

    service = _build_position_service()
    ao_service = _build_ao_service()
    position_assignments = service.get_positions_with_assignments(org_id, region_record.org_id)

    aos = ao_service.get_region_aos(region_record.org_id)

    user_id_to_slack_id = _slack_ids_by_user_id(get_linked_user_ids(region_record.team_id))

    form = PositionViews.build_slt_modal(
        position_assignments=position_assignments,
        aos=aos,
        org_id=org_id,
        region_org_id=region_record.org_id,
        user_id_to_slack_id=user_id_to_slack_id,
    )

    metadata = opened_with_metadata(_shown_holders(position_assignments, user_id_to_slack_id))
    if opened_with is not None:
        # Slack keeps the admin's selections when it updates an open form, so they still belong to what it opened with.
        metadata = {FORM_OPENED_WITH: opened_with}

    if update_view_id:
        form.update_modal(
            client=client,
            view_id=update_view_id,
            callback_id=actions.CONFIG_SLT_CALLBACK_ID,
            title_text="SLT Members",
            parent_metadata=metadata,
        )
    else:
        form.post_modal(
            client=client,
            trigger_id=safe_get(body, "trigger_id"),
            callback_id=actions.CONFIG_SLT_CALLBACK_ID,
            title_text="SLT Members",
            parent_metadata=metadata,
            new_or_add="add",
        )


def _slt_form_metadata(body: dict, region_record: SlackSettings) -> dict:
    """Return what a form opened from the SLT form needs to refresh it: the org it shows, and who it opened with.

    A missing record is passed on as an empty one, so the refreshed form is still refused.
    """
    selected_org_id = safe_get(
        body,
        "view",
        "state",
        "values",
        actions.SLT_LEVEL_SELECT,
        actions.SLT_LEVEL_SELECT,
        "selected_option",
        "value",
    )
    return {
        "org_id": safe_convert(selected_org_id, int) or region_record.org_id,
        FORM_OPENED_WITH: _parse_view_private_metadata(body).get(FORM_OPENED_WITH, ""),
    }


def build_new_position_form(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    form = copy.deepcopy(forms.CONFIG_NEW_POSITION_FORM)
    form.post_modal(
        client=client,
        trigger_id=safe_get(body, "trigger_id"),
        callback_id=actions.NEW_POSITION_CALLBACK_ID,
        title_text="New Position",
        new_or_add="add",
        parent_metadata=_slt_form_metadata(body, region_record),
    )


def handle_new_position_post(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    if not confirm_region_admin(body, client, logger, region_record):
        return

    form_data = forms.CONFIG_NEW_POSITION_FORM.get_selected_values(body)
    metadata = json.loads(safe_get(body, "view", "private_metadata") or "{}")
    org_id = metadata.get("org_id") or region_record.org_id
    org_type = "region" if org_id == region_record.org_id else "ao"

    service = _build_position_service()
    service.create_position(
        name=safe_get(form_data, actions.CONFIG_NEW_POSITION_NAME),
        description=safe_get(form_data, actions.CONFIG_NEW_POSITION_DESCRIPTION),
        org_id=region_record.org_id,
        org_type=org_type,
    )

    build_config_slt_form(
        body,
        client,
        logger,
        context,
        region_record,
        update_view_id=safe_get(body, "view", "previous_view_id"),
        selected_org_id=org_id,
        opened_with=metadata.get(FORM_OPENED_WITH, ""),
    )


def handle_config_slt_post(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    if not confirm_region_admin(body, client, logger, region_record):
        return

    form_data = body["view"]["state"]["values"]
    selected: dict[int, dict[int, list[str]]] = {}

    for key, value in form_data.items():
        if key.startswith(actions.SLT_SELECT):
            position_id, org_id = map(int, key.replace(actions.SLT_SELECT, "").split("_"))
            org_id = org_id if org_id != 0 else region_record.org_id
            selected.setdefault(org_id, {})[position_id] = value[key].get("selected_users", [])

    service = _build_position_service()
    linked_user_ids = get_linked_user_ids(region_record.team_id)
    user_id_to_slack_id = _slack_ids_by_user_id(linked_user_ids)
    for org_id, slack_ids_by_position in selected.items():
        positions = service.get_positions_with_assignments(org_id, region_record.org_id)
        # Checked before get_user, which can create an F3 user for a selected account that has none.
        if is_form_out_of_date(body, _shown_holders(positions, user_id_to_slack_id)):
            logger.warning("slackbot.positions.save_refused reason=form_out_of_date")
            send_error_response(body, client, FORM_OUT_OF_DATE)
            return
        # The save replaces every holder, so keep the ones the form cannot show because they have no Slack account here.
        hidden_holders = {p.id: [u.user_id for u in p.users if u.user_id not in user_id_to_slack_id] for p in positions}
        assignments = []
        for position_id, slack_ids in slack_ids_by_position.items():
            user_ids = [linked_user_ids.get(s) or get_user(s, region_record, client, logger).user_id for s in slack_ids]
            user_ids += hidden_holders.get(position_id, [])
            # A repeated user, such as a kept holder the admin also selected, fails the whole save.
            assignments.append({"positionId": position_id, "userIds": list(dict.fromkeys(user_ids))})
        service.update_org_assignments(org_id=org_id, assignments=assignments)


def build_position_list_form(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
    update_view_id: str = None,
):
    service = _build_position_service()
    positions = service.get_org_positions(region_record.org_id)

    form = PositionViews.build_position_list_modal(positions)

    if update_view_id:
        form.update_modal(
            client=client,
            view_id=update_view_id,
            callback_id=actions.EDIT_DELETE_POSITION_CALLBACK_ID,
            title_text="Edit/Delete Positions",
            submit_button_text="None",
            parent_metadata=_parse_view_private_metadata(body),
        )
    else:
        form.post_modal(
            client=client,
            trigger_id=safe_get(body, "trigger_id"),
            title_text="Edit/Delete Positions",
            callback_id=actions.EDIT_DELETE_POSITION_CALLBACK_ID,
            submit_button_text="None",
            parent_metadata=_slt_form_metadata(body, region_record),
            new_or_add="add",
        )


def handle_position_edit_delete(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    action = safe_get(body, "actions", 0, "selected_option", "value")
    position_id = int(safe_get(body, "actions", 0, "action_id").split("_")[-1])

    service = _build_position_service()

    if action == "Edit":
        position = service.get_by_id(position_id)
        if position:
            build_edit_position_form(body, client, logger, context, region_record, position)
    elif action == "Delete":
        if not confirm_region_admin(body, client, logger, region_record):
            return
        service.delete_position(position_id)
        build_position_list_form(
            body, client, logger, context, region_record, update_view_id=safe_get(body, "view", "id")
        )


def build_edit_position_form(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
    position: PositionData,
):
    form = copy.deepcopy(forms.CONFIG_NEW_POSITION_FORM)

    form.set_initial_values(
        {
            actions.CONFIG_NEW_POSITION_NAME: position.name,
            actions.CONFIG_NEW_POSITION_DESCRIPTION: position.description or "",
        }
    )

    form.update_modal(
        client=client,
        view_id=safe_get(body, "view", "id"),
        callback_id=actions.EDIT_POSITION_CALLBACK_ID,
        title_text="Edit Position",
        parent_metadata={**_parse_view_private_metadata(body), "position_id": position.id},
    )


def handle_edit_position_post(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    if not confirm_region_admin(body, client, logger, region_record):
        return

    form_data = forms.CONFIG_NEW_POSITION_FORM.get_selected_values(body)
    metadata = json.loads(safe_get(body, "view", "private_metadata") or "{}")
    position_id = metadata.get("position_id")

    if position_id:
        service = _build_position_service()
        service.update_position(
            position_id=position_id,
            name=safe_get(form_data, actions.CONFIG_NEW_POSITION_NAME),
            description=safe_get(form_data, actions.CONFIG_NEW_POSITION_DESCRIPTION),
        )

    build_config_slt_form(
        body,
        client,
        logger,
        context,
        region_record,
        update_view_id=safe_get(body, "view", "previous_view_id"),
        selected_org_id=metadata.get("org_id"),
        opened_with=metadata.get(FORM_OPENED_WITH, ""),
    )
