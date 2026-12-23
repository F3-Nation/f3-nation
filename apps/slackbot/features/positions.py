import copy
import json
from logging import Logger
from typing import List

from f3_data_models.models import SlackUser
from f3_data_models.utils import DbManager
from slack_sdk.web import WebClient

from application.ao import AoData
from application.ao.service import AoService
from application.position import PositionData, PositionWithAssignmentsData
from application.position.service import PositionService
from infrastructure.api_client.ao_repository import get_api_ao_repository
from infrastructure.api_client.position_repository import get_api_position_repository
from utilities.builders import send_error_response
from utilities.database.orm import SlackSettings
from utilities.helper_functions import get_user, safe_convert, safe_get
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


def _linked_user_ids(team_id: str) -> dict[str, int]:
    """Return the F3 user ID linked to each Slack account in the workspace.

    Reads the database instead of the SLACK_USERS cache: a save replaces the holders the SLT form shows, so an
    outdated link would remove or swap one.
    """
    slack_users = DbManager.find_records(
        SlackUser, filters=[SlackUser.slack_team_id == team_id, SlackUser.user_id.is_not(None)]
    )
    return {su.slack_id: su.user_id for su in slack_users}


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

    user_id_to_slack_id = {user_id: slack_id for slack_id, user_id in _linked_user_ids(region_record.team_id).items()}

    form = PositionViews.build_slt_modal(
        position_assignments=position_assignments,
        aos=aos,
        org_id=org_id,
        region_org_id=region_record.org_id,
        user_id_to_slack_id=user_id_to_slack_id,
    )

    if update_view_id:
        form.update_modal(
            client=client,
            view_id=update_view_id,
            callback_id=actions.CONFIG_SLT_CALLBACK_ID,
            title_text="SLT Members",
        )
    else:
        form.post_modal(
            client=client,
            trigger_id=safe_get(body, "trigger_id"),
            callback_id=actions.CONFIG_SLT_CALLBACK_ID,
            title_text="SLT Members",
            new_or_add="add",
        )


def build_new_position_form(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    form = copy.deepcopy(forms.CONFIG_NEW_POSITION_FORM)
    selected_org_id = safe_convert(
        safe_get(
            body,
            "view",
            "state",
            "values",
            actions.SLT_LEVEL_SELECT,
            actions.SLT_LEVEL_SELECT,
            "selected_option",
            "value",
        ),
        int,
    )
    selected_org_id = selected_org_id if selected_org_id != 0 else region_record.org_id

    form.post_modal(
        client=client,
        trigger_id=safe_get(body, "trigger_id"),
        callback_id=actions.NEW_POSITION_CALLBACK_ID,
        title_text="New Position",
        new_or_add="add",
        parent_metadata={"org_id": selected_org_id},
    )


def handle_new_position_post(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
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
    )


def handle_config_slt_post(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    form_data = body["view"]["state"]["values"]
    linked_user_ids = _linked_user_ids(region_record.team_id)
    # Slack sends each block back as the form opened with it, whatever the admin selected since.
    opened_with = {
        block.get("block_id"): safe_get(block, "element", "initial_users") or []
        for block in safe_get(body, "view", "blocks") or []
    }
    org_assignments: dict = {}

    for key, value in form_data.items():
        if key.startswith(actions.SLT_SELECT):
            position_id, org_id = map(int, key.replace(actions.SLT_SELECT, "").split("_"))
            org_id = org_id if org_id != 0 else region_record.org_id
            slack_user_ids = value[key].get("selected_users", [])
            user_ids = [
                linked_user_ids.get(u) or get_user(u, region_record, client, logger).user_id for u in slack_user_ids
            ]

            if org_id not in org_assignments:
                org_assignments[org_id] = {}
            org_assignments[org_id][position_id] = user_ids

    service = _build_position_service()
    shown_user_ids = set(linked_user_ids.values())
    for org_id, position_map in org_assignments.items():
        for position in service.get_positions_with_assignments(org_id, region_record.org_id):
            if position.id not in position_map:
                continue
            holder_ids = [u.user_id for u in position.users]
            # If a holder was relinked or replaced while the form was open, saving would add someone the admin did not
            # choose, or keep someone they removed.
            opened_user_ids = {
                linked_user_ids.get(u) for u in opened_with.get(f"{actions.SLT_SELECT}{position.id}_{org_id}", [])
            }
            if opened_user_ids != shown_user_ids.intersection(holder_ids):
                logger.warning("slackbot.positions.save_refused reason=form_out_of_date")
                send_error_response(body, client, FORM_OUT_OF_DATE)
                return
            # The save replaces every holder, so keep the ones the form cannot show because they have no Slack account
            # here.
            position_map[position.id] += [u for u in holder_ids if u not in shown_user_ids]
        # A repeated user fails the whole save, such as a kept holder the admin also selected by a new Slack account.
        assignments = [
            {"positionId": pos_id, "userIds": list(dict.fromkeys(uid_list))}
            for pos_id, uid_list in position_map.items()
        ]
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
        )
    else:
        form.post_modal(
            client=client,
            trigger_id=safe_get(body, "trigger_id"),
            title_text="Edit/Delete Positions",
            callback_id=actions.EDIT_DELETE_POSITION_CALLBACK_ID,
            submit_button_text="None",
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
        parent_metadata={"position_id": position.id},
    )


def handle_edit_position_post(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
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
    )
