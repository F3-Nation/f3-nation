"""Who can open the Missing Backblasts list, and which row actions they get.

The handlers run against a database holding one missing backblast, and look the
viewer's admin role or Site Q position up in it.
"""

import copy
from datetime import date, timedelta
from http.client import RemoteDisconnected
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from f3_data_models import utils as data_model_utils
from f3_data_models.models import (
    EventInstance,
    Org,
    Org_Type,
    Position,
    Position_x_Org_x_User,
    Role,
    Role_x_User_x_Org,
    SlackSpace,
)
from slack_sdk import WebClient
from slack_sdk.errors import SlackApiError
from slack_sdk.http_retry import handler as retry_handler
from sqlalchemy.orm import Session

from features import backblast
from tests import postgres_fixture
from tests.attendance_type_db import (
    AO_ID,
    CO_Q_USER,
    PAX_USER,
    Q_USER,
    REGION_ID,
    SLACK_IDS,
    TEAM_ID,
    create_schema,
    dismiss,
    seed_event,
)
from utilities.database import special_queries
from utilities.database.orm import SlackSettings
from utilities.slack import actions

pytestmark = postgres_fixture.requires_postgres
isolated_postgres = postgres_fixture.isolated_postgres

EVENT_ID = 100
OTHER_REGION_ID = 9001
OTHER_AO_ID = 9002
ROW_ACTION_ID = f"{actions.MISSING_BACKBLASTS_EVENT}_{EVENT_ID}"
POSTED = {
    "backblast_ts": 1700000000.0001,
    "pax_count": 3,
    "backblast_rich": [{"type": "rich_text", "elements": []}],
}
# "Save and send later", or an AO with no Slack channel, saves without posting.
SAVED_UNPOSTED = {"pax_count": 3, "backblast_rich": [{"type": "rich_text", "elements": []}]}
MOLESKIN = {
    "type": "rich_text",
    "elements": [{"type": "rich_text_section", "elements": [{"type": "text", "text": "Hill repeats"}]}],
}
USER_BY_SLACK_ID = {slack_id: user_id for user_id, slack_id in SLACK_IDS.items()}


@pytest.fixture
def postgres_schema():
    return create_schema


@pytest.fixture
def db(isolated_postgres, monkeypatch):
    monkeypatch.setattr(special_queries, "get_session", data_model_utils.get_session)
    monkeypatch.setattr(
        backblast,
        "get_user",
        lambda slack_id, *args, **kwargs: SimpleNamespace(
            user_id=USER_BY_SLACK_ID[slack_id], slack_id=slack_id, user_name=slack_id, avatar_url=None
        ),
    )
    return isolated_postgres


@pytest.fixture
def region_record():
    return SlackSettings(team_id=TEAM_ID, org_id=REGION_ID, editing_locked=0)


def _seed_missing_backblast(engine, **event_fields) -> None:
    seed_event(engine, event_id=EVENT_ID, start_date=date.today() - timedelta(days=1), **event_fields)


def _update_event(engine, fields: dict) -> None:
    with Session(engine) as session:
        event = session.get(EventInstance, EVENT_ID)
        for field, value in fields.items():
            setattr(event, field, value)
        session.commit()


def _store_settings(engine, settings: dict | None) -> None:
    with Session(engine) as session:
        session.get(SlackSpace, 1).settings = settings
        session.commit()


def _view(client) -> dict:
    client.views_update.assert_called_once()
    return client.views_update.call_args.kwargs["view"]


def _open_list(user_id: int, region_record) -> dict:
    client = MagicMock()
    body = {"user": {"id": SLACK_IDS[user_id]}, actions.LOADING_ID: "V1"}
    backblast.build_missing_backblasts_form(body, client, MagicMock(), {}, region_record)
    return _view(client)


def test_a_pax_with_no_role_gets_the_missing_backblasts_button(db, region_record):
    _seed_missing_backblast(db)
    client = MagicMock()
    body = {"user": {"id": SLACK_IDS[PAX_USER]}, actions.LOADING_ID: "V1"}

    backblast.backblast_middleware(body, client, MagicMock(), {}, region_record)

    buttons = [element["action_id"] for block in _view(client)["blocks"] for element in block.get("elements", [])]
    assert actions.MISSING_BACKBLASTS_BUTTON in buttons


def test_a_pax_with_no_role_can_open_the_list(db, region_record):
    _seed_missing_backblast(db)

    view = _open_list(PAX_USER, region_record)

    assert view["callback_id"] == actions.MISSING_BACKBLASTS_CALLBACK_ID
    rows = [block["accessory"]["action_id"] for block in view["blocks"] if "accessory" in block]
    assert rows == [ROW_ACTION_ID]


def _make_admin(engine, user_id: int, org_id: int = REGION_ID) -> None:
    with Session(engine) as session:
        session.add(Role(id=1, name="admin"))
        session.flush()
        session.add(Role_x_User_x_Org(role_id=1, user_id=user_id, org_id=org_id))
        session.commit()


def _make_site_q(engine, user_id: int, org_id: int = AO_ID) -> None:
    with Session(engine) as session:
        session.add(Position(id=1, name="Site Q"))
        session.flush()
        session.add(Position_x_Org_x_User(position_id=1, org_id=org_id, user_id=user_id))
        session.commit()


ROLES = {"admin": _make_admin, "site_q": _make_site_q}


def _row(view: dict) -> dict:
    (row,) = [block for block in view["blocks"] if "Q: " in block.get("text", {}).get("text", "")]
    return row


def _row_actions(view: dict) -> list[str]:
    return [option["value"] for option in _row(view)["accessory"]["options"]]


@pytest.mark.parametrize(
    ("editing_locked", "expected"),
    [(0, ["Edit Backblast", "Notify Q"]), (None, ["Edit Backblast", "Notify Q"]), (1, ["Notify Q"])],
    ids=["unlocked", "never_set", "locked"],
)
def test_a_pax_is_offered_edit_only_when_the_region_leaves_editing_unlocked(
    db, region_record, editing_locked, expected
):
    _seed_missing_backblast(db)
    region_record.editing_locked = editing_locked

    assert _row_actions(_open_list(PAX_USER, region_record)) == expected


def test_a_pax_is_offered_notify_site_q(db, region_record):
    _seed_missing_backblast(db)
    _make_site_q(db, CO_Q_USER)

    assert _row_actions(_open_list(PAX_USER, region_record)) == ["Edit Backblast", "Notify Site Q", "Notify Q"]


@pytest.mark.parametrize("editing_locked", [0, 1], ids=["unlocked", "locked"])
@pytest.mark.parametrize("role", ROLES)
def test_an_admin_or_site_q_is_offered_every_action(db, region_record, role, editing_locked):
    _seed_missing_backblast(db)
    ROLES[role](db, PAX_USER)
    region_record.editing_locked = editing_locked

    offered = _row_actions(_open_list(PAX_USER, region_record))

    assert [name for name in offered if name != "Notify Site Q"] == ["Edit Backblast", "Remove from List", "Notify Q"]


def test_a_row_with_no_allowed_action_has_no_menu(db, region_record):
    """The Slack form builder turns an empty menu into one "Default" option that does nothing."""
    _seed_missing_backblast(db, leaders=False)
    region_record.editing_locked = 1

    assert "accessory" not in _row(_open_list(PAX_USER, region_record))


def _tap(user_id: int, action: str, region_record, client=None, logger=None) -> MagicMock:
    client = client or MagicMock()
    body = {
        "user": {"id": SLACK_IDS[user_id]},
        "view": {"id": "V1", "state": {"values": {}}, "blocks": []},
        "actions": [{"action_id": ROW_ACTION_ID, "selected_option": {"value": action}}],
    }
    backblast.handle_missing_backblasts_overflow(body, client, logger or MagicMock(), {}, region_record)
    return client


def _is_listed(region_record) -> bool:
    missing = special_queries.missing_backblasts_query(region_org_id=REGION_ID, slack_team_id=TEAM_ID)
    return EVENT_ID in [item.event.id for item in missing]


def _offers_send_later(view: dict) -> bool:
    return "Save and send later" in str(view["blocks"])


@pytest.mark.parametrize(
    ("user_id", "is_admin", "offered"),
    [(PAX_USER, False, False), (Q_USER, False, True), (CO_Q_USER, False, True), (PAX_USER, True, True)],
    ids=["pax", "q", "co_q", "admin"],
)
def test_only_someone_who_can_reopen_a_draft_may_save_one(db, region_record, user_id, is_admin, offered):
    _seed_missing_backblast(db)
    if is_admin:
        _make_admin(db, user_id)

    view = _view(_tap(user_id, "Edit Backblast", region_record))

    assert view["callback_id"] == actions.BACKBLAST_CALLBACK_ID
    assert _offers_send_later(view) is offered


def test_a_q_may_not_save_a_draft_of_a_workout_hidden_from_their_past_qs(db, region_record):
    _seed_missing_backblast(db)
    dismiss(db, EVENT_ID, "already_posted")

    view = _view(_tap(Q_USER, "Edit Backblast", region_record))

    assert view["callback_id"] == actions.BACKBLAST_CALLBACK_ID
    assert not _offers_send_later(view)


def test_a_q_may_still_save_a_draft_when_another_workout_was_dismissed(db, region_record):
    _seed_missing_backblast(db)
    seed_event(db, event_id=101, start_date=date.today() - timedelta(days=1))
    dismiss(db, 101, "already_posted")

    view = _view(_tap(Q_USER, "Edit Backblast", region_record))

    assert view["callback_id"] == actions.BACKBLAST_CALLBACK_ID
    assert _offers_send_later(view)


def test_a_pax_cannot_remove_a_workout_from_the_list(db, region_record):
    """A list drawn while the viewer had a role still offers the action after they lose it."""
    _seed_missing_backblast(db)

    view = _view(_tap(PAX_USER, "Remove from List", region_record))

    assert _is_listed(region_record)
    assert view["callback_id"] == actions.MISSING_BACKBLASTS_CALLBACK_ID
    assert "Only region admins and Site Qs can remove" in view["blocks"][1]["text"]["text"]


@pytest.mark.parametrize(("role", "org_id"), [("admin", OTHER_REGION_ID), ("site_q", OTHER_AO_ID)])
def test_a_role_in_another_region_does_not_allow_removal(db, region_record, role, org_id):
    _seed_missing_backblast(db)
    with Session(db) as session:
        session.add(Org(id=OTHER_REGION_ID, name="Other Region", org_type=Org_Type.region, is_active=True))
        session.flush()
        session.add(
            Org(id=OTHER_AO_ID, name="Other AO", org_type=Org_Type.ao, parent_id=OTHER_REGION_ID, is_active=True)
        )
        session.commit()
    ROLES[role](db, PAX_USER, org_id)

    view = _view(_tap(PAX_USER, "Remove from List", region_record))

    assert _is_listed(region_record)
    assert "Only region admins and Site Qs can remove" in view["blocks"][1]["text"]["text"]


@pytest.mark.parametrize("role", ROLES)
def test_an_admin_or_site_q_can_remove_a_workout_from_the_list(db, region_record, role, monkeypatch):
    _seed_missing_backblast(db)
    ROLES[role](db, PAX_USER)
    monkeypatch.setattr(backblast, "dismiss_backblast", lambda event_id, kind: dismiss(db, event_id, kind))

    view = _view(_tap(PAX_USER, "Remove from List", region_record))

    assert not _is_listed(region_record)
    assert "No missing backblasts" in view["blocks"][-1]["text"]["text"]


def test_a_pax_can_open_the_backblast_form_when_editing_is_unlocked(db, region_record):
    _seed_missing_backblast(db)

    view = _view(_tap(PAX_USER, "Edit Backblast", region_record))

    assert view["callback_id"] == actions.BACKBLAST_CALLBACK_ID
    assert f'"event_instance_id": {EVENT_ID}' in view["private_metadata"]


@pytest.mark.parametrize(
    ("cached_lock", "stored"),
    [
        (0, {"team_id": TEAM_ID, "org_id": REGION_ID, "editing_locked": 1}),
        (1, None),
    ],
    ids=["locked_through_another_process", "no_stored_settings"],
)
def test_a_pax_cannot_open_the_backblast_form_when_editing_is_locked(db, region_record, cached_lock, stored):
    """A list drawn before an admin locked editing still offers the action."""
    _seed_missing_backblast(db)
    _store_settings(db, stored)
    region_record.editing_locked = cached_lock

    view = _view(_tap(PAX_USER, "Edit Backblast", region_record))

    assert view["callback_id"] == actions.MISSING_BACKBLASTS_CALLBACK_ID
    assert "only region admins and Site Qs can edit" in view["blocks"][1]["text"]["text"]
    assert _row_actions(view) == ["Notify Q"]


@pytest.mark.parametrize("role", ROLES)
def test_an_admin_or_site_q_can_open_the_backblast_form_when_editing_is_locked(db, region_record, role):
    _seed_missing_backblast(db)
    ROLES[role](db, PAX_USER)
    _store_settings(db, {"team_id": TEAM_ID, "org_id": REGION_ID, "editing_locked": 1})

    view = _view(_tap(PAX_USER, "Edit Backblast", region_record))

    assert view["callback_id"] == actions.BACKBLAST_CALLBACK_ID


def test_a_pax_is_told_when_the_backblast_was_posted_after_the_list_was_drawn(db, region_record):
    """An edit from this list doesn't know the posted message, so saving it would post a second copy."""
    _seed_missing_backblast(db, **POSTED)

    view = _view(_tap(PAX_USER, "Edit Backblast", region_record))

    assert view["callback_id"] == actions.ALREADY_POSTED
    assert "already been posted" in view["blocks"][0]["text"]["text"]


def test_a_pax_is_told_when_a_backblast_was_saved_without_a_post_after_the_list_was_drawn(db, region_record):
    _seed_missing_backblast(db, **SAVED_UNPOSTED)

    view = _view(_tap(PAX_USER, "Edit Backblast", region_record))

    assert view["callback_id"] == actions.ALREADY_POSTED
    assert "already saved a backblast" in view["blocks"][0]["text"]["text"]


def test_a_pax_is_told_when_the_backblast_is_posted_while_the_form_is_being_built(db, region_record, monkeypatch):
    _seed_missing_backblast(db)
    get_event_region_id = backblast.get_event_region_id

    def post_then_look_up(event_instance_id):
        _update_event(db, POSTED)
        return get_event_region_id(event_instance_id)

    monkeypatch.setattr(backblast, "get_event_region_id", post_then_look_up)

    view = _view(_tap(PAX_USER, "Edit Backblast", region_record))

    assert view["callback_id"] == actions.ALREADY_POSTED


def _submit(form: dict, region_record, moleskin: dict, client=None, logger=None) -> MagicMock:
    client = client or MagicMock()
    pax = SLACK_IDS[PAX_USER]
    values = {
        actions.BACKBLAST_TITLE: {"value": "Second Copy"},
        actions.BACKBLAST_Q: {"selected_user": pax},
        actions.BACKBLAST_PAX: {"selected_users": [pax]},
        actions.BACKBLAST_MOLESKIN: {"rich_text_value": moleskin},
    }
    if _offers_send_later(form):
        values[actions.BACKBLAST_SEND_OPTIONS] = {"selected_option": {"value": "Save and send later"}}
    body = {
        "user": {"id": pax},
        "view": {
            "id": "V1",
            "callback_id": form["callback_id"],
            "private_metadata": form["private_metadata"],
            "blocks": form["blocks"],
            "state": {"values": {action: {action: value} for action, value in values.items()}},
        },
    }
    backblast.handle_backblast_post(body, client, logger or MagicMock(), {}, region_record)
    return client


@pytest.fixture
def save(monkeypatch):
    save = MagicMock(return_value={"eventInstanceId": EVENT_ID, "meta": {}})
    monkeypatch.setattr(backblast, "save_backblast", save)
    monkeypatch.setattr(backblast, "capture_backblast_weather", MagicMock(return_value=None))
    return save


@pytest.mark.parametrize(
    ("stored", "reason"),
    [(POSTED, "someone already posted one"), (SAVED_UNPOSTED, "someone already saved one")],
    ids=["posted", "saved_without_a_post"],
)
def test_a_backblast_stored_while_the_form_was_open_is_not_replaced(db, region_record, save, stored, reason):
    _seed_missing_backblast(db)
    form = _view(_tap(PAX_USER, "Edit Backblast", region_record))
    _update_event(db, stored)

    client = _submit(form, region_record, MOLESKIN)

    save.assert_not_called()
    refusal, copy_of_text = [call.kwargs for call in client.chat_postMessage.call_args_list]
    assert refusal["channel"] == copy_of_text["channel"] == SLACK_IDS[PAX_USER]
    assert reason in refusal["text"]
    assert MOLESKIN in copy_of_text["blocks"]


def test_a_saved_draft_posted_while_its_form_was_open_is_not_replaced(db, region_record, save):
    _seed_missing_backblast(db, **SAVED_UNPOSTED)
    _make_admin(db, PAX_USER)
    form = _view(_tap(PAX_USER, "Edit Backblast", region_record))
    assert form["callback_id"] == actions.BACKBLAST_CALLBACK_ID
    _update_event(db, POSTED)

    client = _submit(form, region_record, MOLESKIN)

    save.assert_not_called()
    refusal, copy_of_text = [call.kwargs for call in client.chat_postMessage.call_args_list]
    assert "someone already posted one" in refusal["text"]
    assert MOLESKIN in copy_of_text["blocks"]


def test_refused_text_is_sent_as_plain_text_when_slack_rejects_its_blocks(db, region_record, save):
    _seed_missing_backblast(db)
    form = _view(_tap(PAX_USER, "Edit Backblast", region_record))
    _update_event(db, POSTED)
    client = MagicMock()
    client.chat_postMessage.side_effect = [None, SlackApiError("refused", {"error": "invalid_blocks"}), None]

    _submit(form, region_record, MOLESKIN, client=client)

    assert client.chat_postMessage.call_count == 3
    plain = client.chat_postMessage.call_args.kwargs
    assert plain["channel"] == SLACK_IDS[PAX_USER]
    assert "Hill repeats" in plain["text"]
    assert "blocks" not in plain


def test_refused_text_loses_the_tag_slacks_android_app_adds(db, region_record, save):
    _seed_missing_backblast(db)
    form = _view(_tap(PAX_USER, "Edit Backblast", region_record))
    _update_event(db, POSTED)
    tagged = copy.deepcopy(MOLESKIN)
    tagged["elements"][0]["elements"][0]["from_llm"] = False

    client = _submit(form, region_record, tagged)

    assert MOLESKIN in client.chat_postMessage.call_args.kwargs["blocks"]


def test_a_refused_backblast_with_no_text_sends_only_the_refusal(db, region_record, save):
    _seed_missing_backblast(db)
    form = _view(_tap(PAX_USER, "Edit Backblast", region_record))
    _update_event(db, POSTED)

    client = _submit(form, region_record, {"type": "rich_text", "elements": []})

    client.chat_postMessage.assert_called_once()


def test_a_failure_to_return_the_text_is_logged_without_it(db, region_record, save):
    _seed_missing_backblast(db)
    form = _view(_tap(PAX_USER, "Edit Backblast", region_record))
    _update_event(db, POSTED)
    client, logger = MagicMock(), MagicMock()
    client.chat_postMessage.side_effect = [None, RuntimeError("Slack is down")]

    _submit(form, region_record, MOLESKIN, client=client, logger=logger)

    save.assert_not_called()
    logged = str(logger.log.call_args)
    assert "slack.backblast.refused_text_not_returned" in logged
    assert str(EVENT_ID) in logged
    assert "Hill repeats" not in logged


def test_a_saved_draft_can_be_reopened_and_submitted(db, region_record, save):
    _seed_missing_backblast(db, **SAVED_UNPOSTED)
    _make_admin(db, PAX_USER)
    form = _view(_tap(PAX_USER, "Edit Backblast", region_record))
    assert form["callback_id"] == actions.BACKBLAST_CALLBACK_ID

    _submit(form, region_record, MOLESKIN)

    save.assert_called_once()
    assert save.call_args.args[0]["eventInstanceId"] == EVENT_ID


def test_a_first_backblast_from_a_pax_is_posted_and_saved(db, region_record, save):
    """Their form has no "Save and send later", and leaving it out must not save a draft they can't reopen."""
    _seed_missing_backblast(db)
    with Session(db) as session:
        session.get(Org, AO_ID).meta = {"slack_channel_id": "C_AO"}
        session.commit()
    form = _view(_tap(PAX_USER, "Edit Backblast", region_record))
    client = MagicMock()
    client.chat_postMessage.return_value = {
        "ts": "1700000000.000100",
        "channel": "C_AO",
        "message": {"blocks": [MOLESKIN]},
    }

    _submit(form, region_record, MOLESKIN, client=client)

    assert "C_AO" in [call.kwargs["channel"] for call in client.chat_postMessage.call_args_list]
    save.assert_called_once()
    assert save.call_args.args[0]["eventInstanceId"] == EVENT_ID
    assert save.call_args.args[0]["backblastTs"] is not None


def test_an_admin_can_still_open_a_backblast_posted_after_the_list_was_drawn(db, region_record):
    _seed_missing_backblast(db, **POSTED)
    _make_admin(db, PAX_USER)

    view = _view(_tap(PAX_USER, "Edit Backblast", region_record))

    assert view["callback_id"] == actions.BACKBLAST_EDIT_CALLBACK_ID


@pytest.mark.parametrize(
    ("action", "recipients"),
    [("Notify Q", [Q_USER, CO_Q_USER]), ("Notify Site Q", [CO_Q_USER])],
)
def test_a_pax_can_send_reminders_when_editing_is_locked(db, region_record, action, recipients):
    _seed_missing_backblast(db)
    _make_site_q(db, CO_Q_USER)
    region_record.editing_locked = 1

    client = _tap(PAX_USER, action, region_record)

    messages = [call.kwargs for call in client.chat_postMessage.call_args_list]
    assert sorted(message["channel"] for message in messages) == [SLACK_IDS[user_id] for user_id in recipients]
    assert all(f"<@{SLACK_IDS[PAX_USER]}>" in str(message["blocks"]) for message in messages)
    assert _notice(_view(client)) is None


def _notice(view: dict) -> str | None:
    text = view["blocks"][1].get("text", {}).get("text", "")
    return text.removeprefix(":warning: ") if text.startswith(":warning: ") else None


REFUSED = SlackApiError("secret detail", {"error": "messages_tab_disabled"})
MAY_HAVE_POSTED = {
    "timeout": TimeoutError("secret detail"),
    "internal_error": SlackApiError("secret detail", {"error": "internal_error"}),
    "unreadable_response": SlackApiError(
        "secret detail", {"ok": False, "error": "Received a response in a non-JSON format: Bad Gateway"}
    ),
}


@pytest.mark.parametrize(
    ("failures", "expected"),
    [
        (
            {Q_USER: REFUSED, CO_Q_USER: REFUSED},
            "The reminder couldn't be sent. Try again, or message them directly.",
        ),
        (
            {Q_USER: REFUSED},
            "Slack confirmed 1 of 2 reminders. "
            f"The reminder didn't reach <@{SLACK_IDS[Q_USER]}>, so message them directly.",
        ),
        *(
            (
                {Q_USER: error},
                "Slack confirmed 1 of 2 reminders. "
                f"The reminder may have reached <@{SLACK_IDS[Q_USER]}>, so check with them before sending another.",
            )
            for error in MAY_HAVE_POSTED.values()
        ),
        (
            {Q_USER: REFUSED, CO_Q_USER: MAY_HAVE_POSTED["timeout"]},
            "Slack confirmed 0 of 2 reminders. "
            f"The reminder didn't reach <@{SLACK_IDS[Q_USER]}>, so message them directly. "
            f"The reminder may have reached <@{SLACK_IDS[CO_Q_USER]}>, so check with them before sending another.",
        ),
    ],
    ids=["all_refused", "some_refused", *MAY_HAVE_POSTED, "refused_and_unconfirmed"],
)
def test_a_reminder_slack_does_not_confirm_is_reported_and_logged(db, region_record, failures, expected):
    _seed_missing_backblast(db)
    errors = {SLACK_IDS[user_id]: error for user_id, error in failures.items()}
    client = MagicMock()

    def send(channel, **kwargs):
        if channel in errors:
            raise errors[channel]

    client.chat_postMessage.side_effect = send
    logger = MagicMock()

    _tap(PAX_USER, "Notify Q", region_record, client, logger)

    assert client.chat_postMessage.call_count == 2
    assert _notice(_view(client)) == expected
    logged = [call.kwargs["extra"]["json_fields"] for call in logger.log.call_args_list]
    assert {(fields["event"], fields["event_id"], fields["team_id"], fields["org_id"]) for fields in logged} == {
        ("slack.missing_backblasts.notify_failed", EVENT_ID, TEAM_ID, AO_ID)
    }
    assert sorted(fields["error_type"] for fields in logged) == sorted(
        type(error).__name__ for error in failures.values()
    )
    assert "secret detail" not in str(logger.mock_calls)


def test_a_reminder_is_not_retried_after_the_connection_drops(db, region_record, monkeypatch):
    """A rate-limited retry would read as a refusal, though Slack may have posted the first attempt."""
    _seed_missing_backblast(db)
    _make_site_q(db, CO_Q_USER)
    client = WebClient(token="synthetic-token", proxy="")
    rate_limited = {"status": 429, "headers": {}, "body": '{"ok": false, "error": "ratelimited"}'}
    send = MagicMock(side_effect=[RemoteDisconnected("response lost"), rate_limited])
    monkeypatch.setattr(client, "_perform_urllib_http_request_internal", send)
    monkeypatch.setattr(retry_handler.time, "sleep", lambda *_: None)
    monkeypatch.setattr(client, "views_update", MagicMock())

    _tap(PAX_USER, "Notify Site Q", region_record, client)

    assert send.call_count == 1
    assert _notice(_view(client)) == (
        "Slack confirmed 0 of 1 reminders. "
        f"The reminder may have reached <@{SLACK_IDS[CO_Q_USER]}>, so check with them before sending another."
    )
    assert client.retry_handlers


def test_a_site_q_with_two_matching_positions_is_reminded_once(db, region_record):
    _seed_missing_backblast(db)
    _make_site_q(db, CO_Q_USER)
    with Session(db) as session:
        session.add(Position(id=2, name="Site Q"))
        session.flush()
        session.add(Position_x_Org_x_User(position_id=2, org_id=AO_ID, user_id=CO_Q_USER))
        session.commit()

    client = _tap(PAX_USER, "Notify Site Q", region_record)

    assert [call.kwargs["channel"] for call in client.chat_postMessage.call_args_list] == [SLACK_IDS[CO_Q_USER]]


@pytest.mark.parametrize("action", ["Notify Q", "Notify Site Q"])
def test_a_reminder_with_nobody_left_to_remind_says_so(db, region_record, action):
    """A list drawn before the Q or Site Q was removed still offers the reminder."""
    _seed_missing_backblast(db, leaders=False)

    client = _tap(PAX_USER, action, region_record)

    client.chat_postMessage.assert_not_called()
    assert _notice(_view(client)) == "There's no one in this Slack workspace to remind, so no reminder was sent."


@pytest.mark.parametrize("pax_count", [0, 3])
@pytest.mark.parametrize("action", ["Notify Q", "Notify Site Q"])
def test_nobody_is_reminded_about_a_backblast_that_is_already_saved(db, region_record, action, pax_count):
    """A list drawn before the backblast was saved still offers the reminder."""
    _seed_missing_backblast(db, pax_count=pax_count)
    _make_site_q(db, CO_Q_USER)

    client = _tap(PAX_USER, action, region_record)

    client.chat_postMessage.assert_not_called()
    assert _notice(_view(client)) == "That backblast is already saved, so no reminder was sent."


def test_nobody_is_reminded_about_a_canceled_workout(db, region_record):
    _seed_missing_backblast(db, is_active=False)

    client = _tap(PAX_USER, "Notify Q", region_record)

    client.chat_postMessage.assert_not_called()
    assert _notice(_view(client)) == "That workout was canceled, so no reminder was sent."


def _remove_another_workout(engine) -> None:
    seed_event(engine, event_id=101, start_date=date.today() - timedelta(days=1))
    dismiss(engine, 101, "removed_from_list")


@pytest.mark.parametrize(
    "setup",
    [
        _remove_another_workout,
        lambda engine: dismiss(engine, EVENT_ID, "already_posted"),
        lambda engine: _update_event(engine, {"org_id": REGION_ID}),
    ],
    ids=["another_workout_removed", "dismissed_as_already_posted", "owned_by_the_region"],
)
def test_a_listed_workout_still_gets_its_reminder(db, region_record, setup):
    _seed_missing_backblast(db)
    setup(db)

    client = _tap(PAX_USER, "Notify Q", region_record)

    channels = [call.kwargs["channel"] for call in client.chat_postMessage.call_args_list]
    assert sorted(channels) == [SLACK_IDS[Q_USER], SLACK_IDS[CO_Q_USER]]
    assert _notice(_view(client)) is None


def test_nobody_is_reminded_about_a_workout_removed_from_the_list(db, region_record):
    _seed_missing_backblast(db)
    dismiss(db, EVENT_ID, "removed_from_list")

    client = _tap(PAX_USER, "Notify Q", region_record)

    client.chat_postMessage.assert_not_called()
    assert _notice(_view(client)) == "That workout was removed from this list, so no reminder was sent."


def test_nobody_is_reminded_about_a_workout_that_left_the_region(db, region_record):
    _seed_missing_backblast(db)
    with Session(db) as session:
        session.add(Org(id=OTHER_REGION_ID, name="Other Region", org_type=Org_Type.region, is_active=True))
        session.flush()
        session.get(Org, AO_ID).parent_id = OTHER_REGION_ID
        session.commit()

    client = _tap(PAX_USER, "Notify Q", region_record)

    client.chat_postMessage.assert_not_called()
    assert _notice(_view(client)) == "That workout is no longer in this region, so no reminder was sent."
