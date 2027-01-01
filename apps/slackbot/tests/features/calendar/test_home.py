import datetime
import json
import os
import sys
from types import SimpleNamespace
from unittest.mock import ANY, MagicMock, patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../../..")))

import pytest
from f3_data_models.models import (
    Attendance,
    Attendance_Type,
    EventType,
    Location,
    Org,
    Org_Type,
    Series_Exception,
)
from slack_sdk.errors import SlackApiError

from application.attendance import AttendanceData
from features.calendar import home, other_region_preblast
from features.calendar.home import (
    HOME_PAGE_SIZE,
    SLACK_MODAL_BLOCK_LIMIT,
    _append_calendar_event_group,
    build_home_form,
)
from infrastructure.api_client.exceptions import F3ApiError
from utilities.slack import actions, orm
from utilities.slack_tokens.refresh import BotLookupError


@pytest.mark.parametrize("unlinked_coq", [False, True])
def test_assign_q_does_not_delete_existing_attendance_for_unlinked_selection(monkeypatch, unlinked_coq):
    from features.calendar import home
    from utilities import helper_functions

    monkeypatch.setattr(helper_functions.constants, "is_production_deployment", lambda: True)
    monkeypatch.setattr(helper_functions, "SLACK_USERS", {})
    monkeypatch.setattr(helper_functions, "update_local_slack_users", lambda: None)
    identity = SimpleNamespace(user_id=None, slack_id="U_HIDDEN", slack_team_id="T_TEST")
    monkeypatch.setattr(
        helper_functions,
        "create_user",
        lambda profile, *_a, **_k: identity if profile["id"] == "U_HIDDEN" else SimpleNamespace(user_id=42),
    )
    field = actions.CALENDAR_HOME_ASSIGN_Q_USER
    body = {
        "user": {"id": "U_ACTOR"},
        "view": {
            "private_metadata": '{"event_instance_id":7}',
            "blocks": [],
            "state": {"values": {field: {field: {"type": "multi_users_select", "selected_users": ["U_HIDDEN"]}}}},
        },
    }
    client = MagicMock()
    if unlinked_coq:
        body["view"]["state"]["values"][field][field]["selected_users"] = ["U_LINKED"]
        coq_field = actions.CALENDAR_HOME_ASSIGN_Q_CO_QS
        body["view"]["state"]["values"][coq_field] = {
            coq_field: {"type": "multi_users_select", "selected_users": ["U_HIDDEN"]}
        }
    client.users_info.side_effect = lambda user: {"user": {"id": user, "profile": {}}}
    with pytest.raises(helper_functions.UnlinkedSlackIdentityError):
        home.handle_assign_q_form(body, client, MagicMock(), {}, SimpleNamespace(team_id="T_TEST", org_id=1))
    assert _attendance_writes() == []
    client.chat_postMessage.assert_not_called()


USER_IDS = {"U_ACTOR": 41, "U_Q": 42, "U_CO_Q": 43, "U_CO_Q_2": 44}


def _assign_q_body(q: list[str], co_qs: list[str]) -> dict:
    """The Assign Q form's submission, as Slack sends it."""
    q_field, co_q_field = actions.CALENDAR_HOME_ASSIGN_Q_USER, actions.CALENDAR_HOME_ASSIGN_Q_CO_QS
    metadata = {
        "event_instance_id": 7,
        "update_view_id": "V_HOME",
        "event_instance_name": "The Forge",
        "event_instance_date": "Monday, September 07",
    }
    return {
        "type": "view_submission",
        "user": {"id": "U_ACTOR"},
        "view": {
            "id": "V_ASSIGN",
            "callback_id": actions.HOME_ASSIGN_Q_CALLBACK_ID,
            "private_metadata": json.dumps(metadata),
            "blocks": [],
            "state": {
                "values": {
                    q_field: {q_field: {"type": "multi_users_select", "selected_users": q}},
                    co_q_field: {co_q_field: {"type": "multi_users_select", "selected_users": co_qs}},
                }
            },
        },
    }


@pytest.fixture
def assign_q(monkeypatch):
    monkeypatch.setattr(home, "get_user", lambda slack_id, *_a, **_k: SimpleNamespace(user_id=USER_IDS[slack_id]))
    monkeypatch.setattr(home, "build_home_form", MagicMock())
    monkeypatch.setattr(home, "send_error_response", MagicMock())
    database = MagicMock()
    monkeypatch.setattr(home, "DbManager", database)
    return database


@pytest.mark.parametrize(
    ("q", "co_qs", "expected"),
    [
        (["U_Q"], ["U_CO_Q", "U_CO_Q_2"], (42, [43, 44])),
        ([], ["U_CO_Q"], (None, [43])),
        ([], [], (None, [])),
        # A user picked as both Q and Co-Q is the Q.
        (["U_Q"], ["U_Q", "U_CO_Q"], (42, [43])),
    ],
)
def test_assign_q_saves_the_q_and_co_qs_in_one_api_call(assign_q, q, co_qs, expected):
    client = MagicMock()

    home.handle_assign_q_form(_assign_q_body(q, co_qs), client, MagicMock(), {}, SimpleNamespace(team_id="T", org_id=1))

    home._build_attendance_service.return_value.assign_qs.assert_called_once_with(7, *expected)
    assert _attendance_writes() == ["assign_qs"]
    assert not [c for c in assign_q.mock_calls if c[0] in ("create_record", "update_record", "delete_records")]
    assert home.build_home_form.call_args.kwargs["update_view_id"] == "V_HOME"


def test_assign_q_tells_the_picked_users_after_saving(assign_q):
    client = MagicMock()

    home.handle_assign_q_form(
        _assign_q_body(["U_Q"], ["U_CO_Q", "U_ACTOR"]), client, MagicMock(), {}, SimpleNamespace(team_id="T", org_id=1)
    )

    # The admin who picked themself isn't messaged.
    assert [c.kwargs["channel"] for c in client.chat_postMessage.call_args_list] == ["U_Q", "U_CO_Q"]
    assert "assigned you to Q The Forge" in client.chat_postMessage.call_args_list[0].kwargs["text"]


def test_assign_q_the_api_refuses_because_someone_took_q_asks_the_admin_to_try_again(assign_q):
    home._build_attendance_service.return_value.assign_qs.side_effect = F3ApiError(
        409, '{"message":"Someone else took Q while you were assigning it; try again"}'
    )
    client = MagicMock()
    body = _assign_q_body(["U_Q"], ["U_CO_Q"])

    home.handle_assign_q_form(body, client, MagicMock(), {}, SimpleNamespace(team_id="T", org_id=1))

    home.send_error_response.assert_called_once_with(body=body, client=client, error=home.ASSIGN_Q_TAKEN_TEXT)
    assert "try again" in home.ASSIGN_Q_TAKEN_TEXT
    client.chat_postMessage.assert_not_called()
    home.build_home_form.assert_not_called()


def test_assign_q_api_failure_reaches_the_admin_and_tells_no_one(assign_q):
    home._build_attendance_service.return_value.assign_qs.side_effect = F3ApiError(500, "Failed to save attendance")
    client = MagicMock()

    with pytest.raises(F3ApiError):
        home.handle_assign_q_form(
            _assign_q_body(["U_Q"], ["U_CO_Q"]), client, MagicMock(), {}, SimpleNamespace(team_id="T", org_id=1)
        )

    client.chat_postMessage.assert_not_called()
    home.build_home_form.assert_not_called()
    home.send_error_response.assert_not_called()


def _calendar_event(
    event_id: int,
    start_date: datetime.date,
    *,
    closed: bool = False,
    planned_qs: str | None = "Chip",
    user_attending: bool = False,
    user_q: bool = False,
    hc_count: int | None = 3,
    preblast: bool = False,
    highlight: bool = False,
    event_types: tuple[str, ...] = ("Bootcamp",),
    region_id: int = 25273,
) -> SimpleNamespace:
    event = SimpleNamespace(
        id=event_id,
        name=f"Event {event_id}",
        start_date=start_date,
        start_time="0530",
        series_exception=Series_Exception.closed if closed else None,
        highlight=highlight,
        preblast_rich={"blocks": []} if preblast else None,
        backblast_ts=None,
    )
    return SimpleNamespace(
        event=event,
        org=SimpleNamespace(id=10, name="The Forge", parent_id=region_id, org_type=Org_Type.ao),
        event_types=[SimpleNamespace(name=name) for name in event_types],
        series=None,
        planned_qs=planned_qs,
        user_q=user_q,
        user_attending=user_attending,
        hc_count=hc_count,
    )


FUTURE = datetime.date(2099, 9, 7)
# The event-menu tests below act as region 1's workspace; an event's region is looked up when its action arrives.
HANDLER_HOME_REGION = 1


@pytest.fixture(autouse=True)
def _events_belong_to_the_handler_home_region(monkeypatch):
    monkeypatch.setattr(home, "get_event_region_id", lambda _event_id: HANDLER_HOME_REGION)
    # Database lookups covered by the Postgres tests: no other region is known or nearby, every event is public and
    # every selection in scope. Tests that need regions patch them over these.
    monkeypatch.setattr(home, "get_active_regions", lambda _ids: [])
    monkeypatch.setattr(home, "get_nearby_regions", lambda _org_id: [])
    monkeypatch.setattr(home, "is_event_open_to_other_regions", lambda _event_id: True)
    monkeypatch.setattr(home, "has_other_planned_q", lambda _event_id, _user_id: False)
    # No saved Calendar Home view unless a test supplies one.
    monkeypatch.setattr(home, "get_calendar_home_view", lambda _slack_user_pk: None)
    # Attendance writes go through the F3 API's attendance service. The event has no planned attendance, and Un-HC
    # deletes a PAX's record.
    attendance_service = MagicMock()
    attendance_service.return_value.get_planned_for_event_instance.return_value = []
    attendance_service.return_value.remove_hc.return_value = None
    attendance_service.return_value.add_hc.return_value = AttendanceData(
        id=9, event_instance_id=7, user_id=42, attendance_type=Attendance_Type.pax
    )
    monkeypatch.setattr(home, "_build_attendance_service", attendance_service)
    # Saving a replacement preblast goes through the F3 API too.
    monkeypatch.setattr(home, "_build_preblast_service", MagicMock())
    home._build_preblast_service.return_value.persist_posted_preblast.return_value = SimpleNamespace(
        id=7, previous_preblast_ts=1700000000.0001, previous_preblast_channel=None
    )
    monkeypatch.setattr(home, "_build_event_instance_service", MagicMock())
    monkeypatch.setattr(
        home, "selections_in_scope", lambda _scope, aos, locations, types, *_grouped: (aos, locations, types)
    )


def _region(org_id: int, name: str, **settings) -> SimpleNamespace:
    """A region as Calendar Home sees it: its org record and its Slack settings."""
    return SimpleNamespace(
        org=SimpleNamespace(id=org_id, name=name, org_type=Org_Type.region),
        settings=SimpleNamespace(team_id=f"T_{org_id}", **settings),
    )


HOME_REGION = _region(25273, "Home", calendar_group_by_option="ao")
# The `slack_users` row id of the member viewing the calendar.
SLACK_USER_PK = 77


def _render(
    events,
    body=None,
    *,
    admin=False,
    update_view_id="V_TEST",
    regions=(),
    nearby=(),
    records=None,
    saved_view=None,
    write_ok=True,
):
    """Render Calendar Home with `events` as the query result; return (view payload, schedule query mock).

    `regions` are the other regions the database knows, `nearby` the regions offered as nearby, and `records` maps
    a model class to the rows `DbManager.find_records` returns for it. `saved_view` is the member's saved Calendar
    Home view, and `write_ok` whether saving or clearing it succeeds; the returned mock carries the save and clear
    mocks as `.save_view` and `.clear_view`.
    """
    client = MagicMock()
    client.views_update.return_value = {"ok": True}
    client.views_open.return_value = {"ok": True}
    region_record = SimpleNamespace(org_id=25273, team_id="T_TEST", calendar_group_by_option="ao")
    known = {r.org.id: r for r in (HOME_REGION, *regions)}
    records = records or {}
    with (
        patch("features.calendar.home.get_user", return_value=SimpleNamespace(id=SLACK_USER_PK, user_id=1)),
        patch("features.calendar.home.get_admin_users", return_value=[]),
        patch("features.calendar.home.get_aoq_users", return_value=[]),
        patch("features.calendar.home.constants.ALL_USERS_ARE_ADMINS", admin),
        patch("features.calendar.home.get_calendar_home_view", return_value=saved_view) as saved_view_lookup,
        patch("features.calendar.home.save_calendar_home_view", return_value=write_ok) as save_view,
        patch("features.calendar.home.clear_calendar_home_view", return_value=write_ok) as clear_view,
        patch(
            "features.calendar.home.DbManager.find_records",
            side_effect=lambda cls, *args, **kwargs: list(records.get(cls, [])),
        ) as find_records,
        patch(
            "features.calendar.home.DbManager.find_join_records2",
            side_effect=lambda cls, *args, **kwargs: list(records.get("ao_locations", [])),
        ),
        patch(
            "features.calendar.home.get_active_regions",
            side_effect=lambda ids: [known[i].org for i in ids if i in known],
        ),
        patch(
            "features.calendar.home.get_target_settings",
            side_effect=lambda org_id, stored=False: known[org_id].settings if org_id in known else None,
        ),
        patch("features.calendar.home.get_nearby_regions", return_value=list(nearby)) as nearby_lookup,
        patch("features.calendar.home.home_schedule_query", return_value=events) as schedule_query,
    ):
        build_home_form(
            body=body or {"user": {"id": "U_TEST"}, "trigger_id": "TRIGGER"},
            client=client,
            logger=MagicMock(),
            context={},
            region_record=region_record,
            update_view_id=update_view_id,
        )
    schedule_query.nearby_lookup = nearby_lookup
    schedule_query.find_records = find_records
    schedule_query.saved_view_lookup = saved_view_lookup
    schedule_query.save_view = save_view
    schedule_query.clear_view = clear_view
    call = client.views_update.call_args or client.views_open.call_args
    return call.kwargs["view"], schedule_query


def _legend_index(view):
    return next(
        i
        for i, b in enumerate(view["blocks"])
        if b["type"] == "context" and b["elements"][0]["text"].startswith("Showing:")
    )


def _summary(view) -> str:
    return view["blocks"][_legend_index(view)]["elements"][0]["text"].split("\n")[0]


def _menu(block) -> list[str]:
    return [o["value"] for o in block["accessory"]["options"]]


def _event_blocks(view):
    """Blocks after the fixed header area (top buttons, any filter inputs, summary and legend)."""
    return view["blocks"][_legend_index(view) + 1 :]


def _slack_block_count(blocks):
    return len(blocks)


FILTER_BLOCK_IDS = [
    actions.CALENDAR_HOME_AO_FILTER,
    actions.CALENDAR_HOME_EVENT_TYPE_FILTER,
    actions.CALENDAR_HOME_DATE_FILTER,
    actions.CALENDAR_HOME_Q_FILTER,
]


def _filter_inputs(view, extra_ids=()):
    return [b for b in view["blocks"] if b.get("block_id") in (*extra_ids, *FILTER_BLOCK_IDS)]


def _filters_button(view):
    return next(e for e in view["blocks"][0]["elements"] if e["action_id"] == actions.CALENDAR_HOME_FILTERS)


def _filter_body(state: dict, *, action_id: str, view_id="V_TEST", private_metadata=None, value=None) -> dict:
    """A block_actions payload from inside Calendar Home, with filter `state` keyed by block id."""
    values = {}
    for block_id, selected in state.items():
        if block_id == actions.CALENDAR_HOME_DATE_FILTER:
            values[block_id] = {block_id: {"type": "datepicker", "selected_date": selected}}
        else:
            values[block_id] = {
                block_id: {
                    "type": "checkboxes" if block_id == actions.CALENDAR_HOME_Q_FILTER else "multi_static_select",
                    "selected_options": [{"value": v} for v in selected],
                }
            }
    action = {"action_id": action_id}
    if value is not None:
        action["value"] = value
    return {
        "user": {"id": "U_TEST"},
        "actions": [action],
        "view": {
            "id": view_id,
            "callback_id": actions.CALENDAR_HOME_CALLBACK_ID,
            "private_metadata": private_metadata or "{}",
            "blocks": [],
            "state": {"values": values},
        },
    }


def test_new_date_group_is_not_partially_appended_when_it_would_exceed_limit():
    blocks = [orm.DividerBlock() for _ in range(SLACK_MODAL_BLOCK_LIMIT - 1)]
    original_blocks = list(blocks)
    active_date = datetime.date(2026, 9, 6)

    returned_date, appended = _append_calendar_event_group(
        blocks=blocks,
        event_blocks=[orm.SectionBlock(label="Next event")],
        event_date=datetime.date(2026, 9, 7),
        active_date=active_date,
        block_limit=SLACK_MODAL_BLOCK_LIMIT,
    )

    assert not appended
    assert returned_date == active_date
    assert blocks == original_blocks


def test_event_group_that_reaches_exact_limit_is_appended():
    blocks = [orm.DividerBlock() for _ in range(SLACK_MODAL_BLOCK_LIMIT - 2)]
    event_date = datetime.date(2026, 9, 7)

    returned_date, appended = _append_calendar_event_group(
        blocks=blocks,
        event_blocks=[orm.SectionBlock(label="Next event")],
        event_date=event_date,
        active_date=datetime.date(2026, 9, 6),
        block_limit=SLACK_MODAL_BLOCK_LIMIT,
    )

    assert appended
    assert returned_date == event_date
    assert len(blocks) == SLACK_MODAL_BLOCK_LIMIT
    assert isinstance(blocks[-2], orm.HeaderBlock)
    assert isinstance(blocks[-1], orm.SectionBlock)


def test_event_is_one_section_with_time_first_title_details_and_menu():
    view, _ = _render([_calendar_event(7, FUTURE, preblast=True, hc_count=4, event_types=("Bootcamp", "Ruck"))])

    header, section = _event_blocks(view)
    assert header == {
        "type": "header",
        "text": {"type": "plain_text", "text": ":calendar: Monday, September 07", "emoji": True},
    }
    assert section["text"]["text"] == "`0530` *The Forge* — Bootcamp / Ruck\nQ: Chip · 4 HC · :pencil:"
    assert section["accessory"]["action_id"] == f"{actions.CALENDAR_HOME_EVENT}_7"
    assert _menu(section) == ["HC", "View Preblast"]


def test_open_q_slot_is_bold_and_take_q_leads_the_menu():
    view, _ = _render([_calendar_event(7, FUTURE, planned_qs=None, hc_count=None)])

    section = _event_blocks(view)[1]
    assert section["text"]["text"] == "`0530` *The Forge* — Bootcamp\nQ: *Open!* · 0 HC"
    assert _menu(section) == ["Take Q", "HC", "View Preblast"]


def test_going_and_q_show_icons_and_offer_edit_preblast_without_un_hc():
    # A Q or Co-Q steps down with Take myself off Q, so the menu offers no Un-HC.
    view, _ = _render([_calendar_event(7, FUTURE, user_attending=True, user_q=True)])

    section = _event_blocks(view)[1]
    assert section["text"]["text"].endswith("Q: Chip · 3 HC · :muscle: :white_check_mark:")
    assert _menu(section) == ["Edit Preblast"]


def test_going_as_pax_offers_un_hc():
    view, _ = _render([_calendar_event(7, FUTURE, user_attending=True)])

    assert _menu(_event_blocks(view)[1]) == ["Un-HC", "View Preblast"]


def test_admin_menu_leads_with_hc_then_admin_actions():
    view, _ = _render([_calendar_event(7, FUTURE)], admin=True)

    assert _menu(_event_blocks(view)[1]) == ["HC", "Assign Q", "Close Event", "Edit Preblast"]


def test_closed_event_shows_closed_and_only_its_menu_option():
    view, _ = _render([_calendar_event(7, FUTURE, closed=True), _calendar_event(8, FUTURE)])

    closed, next_event = _event_blocks(view)[1:3]
    assert closed["text"]["text"] == "`0530` *The Forge* — Bootcamp\n:no_entry: Closed"
    assert _menu(closed) == ["Event Closed"]
    assert _menu(next_event) == ["HC", "View Preblast"]


def test_admin_can_reopen_a_closed_event():
    view, _ = _render([_calendar_event(7, FUTURE, closed=True)], admin=True)

    assert _menu(_event_blocks(view)[1]) == ["Reopen Event"]


def test_special_event_title_shows_star_and_event_name():
    view, _ = _render([_calendar_event(7, FUTURE, highlight=True)])

    assert _event_blocks(view)[1]["text"]["text"].startswith("`0530` :star: *Event 7* — The Forge\n")


def test_mrkdwn_in_org_supplied_names_is_escaped():
    event = _calendar_event(7, FUTURE, planned_qs="<!channel>")
    event.org.name = "<@U123>"

    view, _ = _render([event])

    text = _event_blocks(view)[1]["text"]["text"]
    assert "<" not in text
    assert "&lt;@U123&gt;" in text and "&lt;!channel&gt;" in text


def test_mrkdwn_in_event_series_and_type_names_is_escaped():
    special = _calendar_event(1, FUTURE, highlight=True)
    special.event.name = "<!channel> Convergence"
    series = _calendar_event(2, FUTURE)
    series.series = SimpleNamespace(name="<!here> Ruck Club")
    typed = _calendar_event(3, FUTURE, event_types=("<!everyone>",))

    view, _ = _render([special, series, typed])

    titles = [b["text"]["text"].split("\n")[0] for b in _event_blocks(view)[1:]]
    assert titles == [
        "`0530` :star: *&lt;!channel&gt; Convergence* — The Forge",
        "`0530` *&lt;!here&gt; Ruck Club* — The Forge",
        "`0530` *The Forge* — &lt;!everyone&gt;",
    ]


def test_days_are_separated_by_date_headers_without_dividers():
    view, _ = _render([_calendar_event(1, FUTURE), _calendar_event(2, FUTURE + datetime.timedelta(days=1))])

    assert [b["type"] for b in _event_blocks(view)] == ["header", "section", "header", "section"]


def test_top_row_summary_with_legend_and_hidden_filters_on_open():
    view, _ = _render([], update_view_id=None)

    top, summary = view["blocks"][:2]
    assert [e["action_id"] for e in top["elements"]] == [
        actions.OPEN_CALENDAR_IMAGE_BUTTON,
        actions.CALENDAR_HOME_FILTERS,
    ]
    assert _filters_button(view)["text"]["text"] == ":gear: Filters"
    assert _filter_inputs(view) == []
    assert summary["elements"][0]["text"] == (
        "Showing: all upcoming events\n"
        ":muscle: you're Q · :white_check_mark: you're going · :pencil: preblast · :star: special event"
    )
    assert _event_blocks(view) == [
        {"type": "section", "text": {"type": "mrkdwn", "text": "No upcoming events match these filters."}}
    ]


def test_calendar_uses_only_block_types_slack_allows_in_modals():
    # Slack rejects a modal containing a container block with invalid_arguments.
    view, _ = _render(_busy_schedule(5), _filter_body({}, action_id=actions.CALENDAR_HOME_FILTERS))

    allowed = {"actions", "context", "divider", "header", "image", "input", "section"}
    assert {b["type"] for b in view["blocks"]} <= allowed


def test_filters_button_shows_the_filter_inputs_below_the_top_row():
    view, _ = _render([], _filter_body({}, action_id=actions.CALENDAR_HOME_FILTERS))

    # With no region nearby, the nearby picker is left out and the region search leads.
    assert [b["block_id"] for b in view["blocks"][1:6]] == [actions.CALENDAR_HOME_REGION_SEARCH, *FILTER_BLOCK_IDS]
    assert _filters_button(view)["text"]["text"] == ":gear: Hide filters"
    assert '"filters_open": true' in client_metadata(view)


def test_hiding_filters_keeps_them_applied_and_counts_them_on_the_button():
    body = _filter_body(
        {actions.CALENDAR_HOME_Q_FILTER: [actions.FILTER_OPEN_Q]},
        action_id=actions.CALENDAR_HOME_FILTERS,
        private_metadata='{"filters_open": true}',
    )

    view, schedule_query = _render([], body)

    assert _filter_inputs(view) == []
    assert _filters_button(view)["text"]["text"] == ":gear: Filters (1 active)"
    assert _summary(view) == "Showing: Open Q only"
    assert schedule_query.call_args.kwargs["open_q_only"] is True


def test_filters_button_hides_inputs_that_metadata_says_are_shown():
    """The stored flag alone marks the inputs as on screen, as when no input has a value in the view state yet."""
    body = _filter_body({}, action_id=actions.CALENDAR_HOME_FILTERS, private_metadata='{"filters_open": true}')

    view, _ = _render([], body)

    assert _filter_inputs(view) == []


def test_filters_button_hides_inputs_that_the_view_state_shows():
    """Filter values in the view state alone mark the inputs as on screen, as when the stored flag is missing."""
    body = _filter_body(
        {actions.CALENDAR_HOME_Q_FILTER: [actions.FILTER_OPEN_Q]}, action_id=actions.CALENDAR_HOME_FILTERS
    )

    view, schedule_query = _render([], body)

    assert _filter_inputs(view) == []
    assert schedule_query.call_args.kwargs["open_q_only"] is True


def test_hidden_filters_carry_through_show_more_and_refill_the_inputs_when_shown_again():
    """Each step feeds the previous render's private_metadata into the next action, as Slack does."""
    hide = _filter_body(
        {actions.CALENDAR_HOME_Q_FILTER: [actions.FILTER_OPEN_Q], actions.CALENDAR_HOME_DATE_FILTER: "2099-09-07"},
        action_id=actions.CALENDAR_HOME_FILTERS,
        private_metadata='{"filters_open": true}',
    )
    hidden_view, _ = _render([], hide)
    assert _filter_inputs(hidden_view) == []

    more = _filter_body(
        {}, action_id=actions.CALENDAR_HOME_SHOW_MORE, value="5", private_metadata=hidden_view["private_metadata"]
    )
    paged_view, schedule_query = _render(_busy_schedule(5), more)
    assert schedule_query.call_args.kwargs["open_q_only"] is True
    assert _summary(paged_view) == "Showing: Open Q only · from Mon, Sep 07"

    show = _filter_body({}, action_id=actions.CALENDAR_HOME_FILTERS, private_metadata=paged_view["private_metadata"])
    shown_view, _ = _render([], show)
    inputs = {b["block_id"]: b["element"] for b in _filter_inputs(shown_view)}
    assert [o["value"] for o in inputs[actions.CALENDAR_HOME_Q_FILTER]["initial_options"]] == [actions.FILTER_OPEN_Q]
    assert inputs[actions.CALENDAR_HOME_DATE_FILTER]["initial_date"] == "2099-09-07"


def test_hidden_filters_still_apply_on_show_more():
    metadata = json.dumps({"filters_open": False, "filters": {actions.CALENDAR_HOME_Q_FILTER: [actions.FILTER_OPEN_Q]}})
    body = _filter_body({}, action_id=actions.CALENDAR_HOME_SHOW_MORE, value="37", private_metadata=metadata)

    view, schedule_query = _render(_busy_schedule(5), body)

    assert schedule_query.call_args.kwargs["open_q_only"] is True
    assert schedule_query.call_args.kwargs["offset"] == 37
    assert _filter_inputs(view) == []


def test_filters_stay_shown_and_count_active_filters_after_a_filter_change():
    body = _filter_body(
        {
            actions.CALENDAR_HOME_AO_FILTER: ["11", "12"],
            actions.CALENDAR_HOME_Q_FILTER: [actions.FILTER_OPEN_Q, actions.FILTER_SPECIAL_EVENTS],
            actions.CALENDAR_HOME_DATE_FILTER: "2099-09-07",
        },
        action_id=actions.CALENDAR_HOME_Q_FILTER,
    )

    view, schedule_query = _render([], body)

    assert [b["block_id"] for b in _filter_inputs(view)] == FILTER_BLOCK_IDS
    assert _filters_button(view)["text"]["text"] == ":gear: Hide filters"
    assert _summary(view) == "Showing: 2 AOs · Open Q only · Special events only · from Mon, Sep 07"
    assert schedule_query.call_args.kwargs["open_q_only"] is True
    compiled = [str(f) for f in schedule_query.call_args.args[1]]
    assert "event_instances.highlight IS true" in compiled


HOME_FILTERS = {
    actions.CALENDAR_HOME_AO_FILTER: ["11"],
    actions.CALENDAR_HOME_Q_FILTER: [actions.FILTER_SPECIAL_EVENTS],
}


def _home_body(action_id: str, *, filters_open: bool) -> dict:
    """An event-menu action taken in a Calendar Home whose saved filters are HOME_FILTERS."""
    return {
        "user": {"id": "U_TEST"},
        "trigger_id": "TRIGGER",
        "actions": [{"action_id": action_id, "selected_option": {"value": action_id}}],
        "view": {
            "id": "V_TEST",
            "private_metadata": json.dumps({"filters": HOME_FILTERS, "filters_open": filters_open, "offset": 0}),
            "state": {"values": {}},
        },
    }


def test_close_event_modal_carries_the_calendar_filters():
    body = _home_body("Close Event", filters_open=True)
    body["actions"][0]["action_id"] = "home_7"
    client = MagicMock()

    with patch("features.calendar.home.get_user", return_value=SimpleNamespace(id=SLACK_USER_PK, user_id=1)):
        home.handle_home_event(body, client, MagicMock(), {}, SimpleNamespace(org_id=1, team_id="T_TEST"))

    metadata = json.loads(client.views_push.call_args.kwargs["view"]["private_metadata"])
    assert metadata == {"event_instance_id": 7, "home_state": {"filters": HOME_FILTERS, "filters_open": True}}


def test_assign_q_modal_carries_the_calendar_filters():
    event = SimpleNamespace(name="Event 7", start_date=FUTURE, start_time="0530", org=SimpleNamespace(name="The Forge"))
    client = MagicMock()

    with patch.object(home, "DbManager") as database:
        database.get.return_value = event
        database.find_records.return_value = []
        home.build_assign_q_form(
            _home_body("Assign Q", filters_open=False),
            client,
            MagicMock(),
            {},
            SimpleNamespace(org_id=1, team_id="T_TEST"),
            event_instance_id=7,
            update_view_id="V_TEST",
        )

    metadata = json.loads(client.views_push.call_args.kwargs["view"]["private_metadata"])
    assert metadata["home_state"] == {"filters": HOME_FILTERS, "filters_open": False}


@pytest.mark.parametrize("filters_open", [False, True])
def test_redraw_from_a_stacked_modal_keeps_the_calendar_filters(filters_open):
    # Assign Q and Close Event submit from their own view, which carries the calendar's state in its metadata.
    child_body = {
        "user": {"id": "U_TEST"},
        "view": {
            "id": "V_CHILD",
            "previous_view_id": "V_TEST",
            "private_metadata": json.dumps(
                {"event_instance_id": 7, "home_state": {"filters": HOME_FILTERS, "filters_open": filters_open}}
            ),
            "state": {"values": {}},
        },
    }

    view, schedule_query = _render([], child_body, update_view_id="V_TEST")

    assert _summary(view) == "Showing: 1 AO · Special events only"
    assert "event_instances.highlight IS true" in [str(f) for f in schedule_query.call_args.args[1]]
    assert bool(_filter_inputs(view)) is filters_open
    saved = json.loads(view["private_metadata"])
    # The bare AO id is saved back tagged with this region's grouping.
    expected = {**HOME_FILTERS, actions.CALENDAR_HOME_AO_FILTER: ["ao:11"]}
    assert (saved["filters"], saved["filters_open"]) == (expected, filters_open)


def test_other_options_offer_special_events_and_not_nearby_regions():
    view, _ = _render([], _filter_body({}, action_id=actions.CALENDAR_HOME_FILTERS))

    options = _filter_inputs(view)[3]["element"]["options"]
    assert [o["value"] for o in options] == [
        actions.FILTER_OPEN_Q,
        actions.FILTER_MY_EVENTS,
        actions.FILTER_SPECIAL_EVENTS,
    ]
    assert [o["text"]["text"] for o in options] == [
        "Show only open Q slots",
        "Show only my events",
        "Special events only",
    ]


def test_event_type_filter_matches_events_having_any_selected_type():
    body = _filter_body(
        {actions.CALENDAR_HOME_EVENT_TYPE_FILTER: ["3"]}, action_id=actions.CALENDAR_HOME_EVENT_TYPE_FILTER
    )

    _, schedule_query = _render([], body)

    compiled = [str(f) for f in schedule_query.call_args.args[1]]
    assert any("EXISTS" in f and "event_instances_x_event_types" in f for f in compiled)


def _busy_schedule(count: int):
    return [_calendar_event(i, FUTURE + datetime.timedelta(days=i // 3)) for i in range(count)]


def test_full_page_stays_under_the_block_limit_and_offers_show_more():
    view, schedule_query = _render(_busy_schedule(HOME_PAGE_SIZE))

    assert _slack_block_count(view["blocks"]) <= SLACK_MODAL_BLOCK_LIMIT
    rendered = [b for b in view["blocks"] if b["type"] == "section" and "accessory" in b]
    paging = view["blocks"][-1]
    assert [e["action_id"] for e in paging["elements"]] == [actions.CALENDAR_HOME_SHOW_MORE]
    assert paging["elements"][0]["value"] == str(len(rendered))
    assert schedule_query.call_args.kwargs["limit"] == HOME_PAGE_SIZE
    assert schedule_query.call_args.kwargs["offset"] == 0


def test_full_page_that_fits_still_offers_show_more():
    """A page of HOME_PAGE_SIZE events that all fit may not be the last one, so Show more is still offered."""
    view, _ = _render([_calendar_event(i, FUTURE) for i in range(HOME_PAGE_SIZE)])

    rendered = [b for b in view["blocks"] if b["type"] == "section" and "accessory" in b]
    assert len(rendered) == HOME_PAGE_SIZE
    show_more = view["blocks"][-1]["elements"][-1]
    assert show_more["action_id"] == actions.CALENDAR_HOME_SHOW_MORE
    assert show_more["value"] == str(HOME_PAGE_SIZE)


def test_show_more_on_a_later_page_continues_from_that_page():
    body = _filter_body({}, action_id=actions.CALENDAR_HOME_SHOW_MORE, value="90")

    view, _ = _render(_busy_schedule(HOME_PAGE_SIZE), body)

    rendered = [b for b in view["blocks"] if b["type"] == "section" and "accessory" in b]
    assert 0 < len(rendered) < HOME_PAGE_SIZE
    show_more = view["blocks"][-1]["elements"][-1]
    assert show_more["action_id"] == actions.CALENDAR_HOME_SHOW_MORE
    assert show_more["value"] == str(90 + len(rendered))


def test_show_more_loads_the_next_page_and_offers_back_to_start():
    body = _filter_body({}, action_id=actions.CALENDAR_HOME_SHOW_MORE, value="37")

    view, schedule_query = _render(_busy_schedule(5), body)

    assert schedule_query.call_args.kwargs["offset"] == 37
    paging = view["blocks"][-1]
    assert [e["action_id"] for e in paging["elements"]] == [actions.CALENDAR_HOME_SHOW_FIRST]
    assert '"offset": 37' in client_metadata(view)


def client_metadata(view) -> str:
    return view["private_metadata"]


def test_refresh_after_an_event_action_keeps_the_current_page():
    body = _filter_body({}, action_id=f"{actions.CALENDAR_HOME_EVENT}_7", private_metadata='{"offset": 37}')

    _, schedule_query = _render(_busy_schedule(5), body)

    assert schedule_query.call_args.kwargs["offset"] == 37


def test_changing_a_filter_returns_to_the_first_page():
    body = _filter_body(
        {actions.CALENDAR_HOME_Q_FILTER: [actions.FILTER_OPEN_Q]},
        action_id=actions.CALENDAR_HOME_Q_FILTER,
        private_metadata='{"offset": 37}',
    )

    _, schedule_query = _render(_busy_schedule(5), body)

    assert schedule_query.call_args.kwargs["offset"] == 0
    compiled = [str(f) for f in schedule_query.call_args.args[1]]
    assert "event_instances.highlight IS true" not in compiled


def test_last_page_has_no_show_more_button():
    view, _ = _render(_busy_schedule(5))

    assert view["blocks"][-1]["type"] != "actions" or not any(
        e["action_id"] == actions.CALENDAR_HOME_SHOW_MORE for e in view["blocks"][-1]["elements"]
    )


def test_page_that_fills_the_limit_keeps_room_for_show_more():
    # 2 fixed blocks (filters hidden) + 1 date header + 96 events reach 99, so without the reserved block a
    # 97th event would reach 100 and the paging row would be the 101st.
    events = [_calendar_event(i, FUTURE) for i in range(SLACK_MODAL_BLOCK_LIMIT)]

    view, _ = _render(events)

    assert _slack_block_count(view["blocks"]) == SLACK_MODAL_BLOCK_LIMIT
    show_more = view["blocks"][-1]["elements"][-1]
    assert show_more["action_id"] == actions.CALENDAR_HOME_SHOW_MORE
    assert show_more["value"] == str(SLACK_MODAL_BLOCK_LIMIT - 4)


def test_back_to_start_returns_to_the_first_page():
    body = _filter_body({}, action_id=actions.CALENDAR_HOME_SHOW_FIRST, private_metadata='{"offset": 37}', value="0")

    _, schedule_query = _render(_busy_schedule(5), body)

    assert schedule_query.call_args.kwargs["offset"] == 0


def test_offset_saved_on_another_view_is_ignored():
    body = _filter_body(
        {}, action_id=f"{actions.CALENDAR_HOME_EVENT}_7", view_id="V_OTHER", private_metadata='{"offset": 37}'
    )

    _, schedule_query = _render(_busy_schedule(5), body)

    assert schedule_query.call_args.kwargs["offset"] == 0


def test_empty_later_page_points_back_to_the_first_page():
    body = _filter_body({}, action_id=actions.CALENDAR_HOME_SHOW_MORE, value="60")

    view, _ = _render([], body)

    assert view["blocks"][-2]["text"]["text"] == "No more events. Use Back to start to see the first page."
    assert [e["action_id"] for e in view["blocks"][-1]["elements"]] == [actions.CALENDAR_HOME_SHOW_FIRST]


@pytest.mark.parametrize(
    "action_id",
    [
        actions.CALENDAR_HOME_SHOW_MORE,
        actions.CALENDAR_HOME_SHOW_FIRST,
        actions.CALENDAR_HOME_FILTERS,
        actions.CALENDAR_HOME_AO_FILTER,
        actions.CALENDAR_HOME_EVENT_TYPE_FILTER,
        actions.CALENDAR_HOME_Q_FILTER,
    ],
)
def test_rejected_in_place_redraw_reaches_the_dispatcher(action_id):
    client = MagicMock()
    client.views_update.side_effect = SlackApiError("Slack rejected modal", {"error": "invalid_blocks"})
    body = _filter_body({}, action_id=action_id, value="45")

    with (
        patch("features.calendar.home.get_user", return_value=SimpleNamespace(id=SLACK_USER_PK, user_id=1)),
        patch("features.calendar.home.get_admin_users", return_value=[]),
        patch("features.calendar.home.get_aoq_users", return_value=[]),
        patch("features.calendar.home.DbManager.find_records", return_value=[]),
        patch("features.calendar.home.DbManager.find_join_records2", return_value=[]),
        patch("features.calendar.home.home_schedule_query", return_value=[]),
        pytest.raises(SlackApiError),
    ):
        build_home_form(
            body=body,
            client=client,
            logger=MagicMock(),
            context={},
            region_record=SimpleNamespace(org_id=1, team_id="T_TEST", calendar_group_by_option="ao"),
        )


@pytest.mark.parametrize(("option", "expected"), [("HC", "create"), ("Un-HC", "delete")])
def test_event_menu_hc_and_un_hc(option, expected):
    body = {
        "user": {"id": "U_TEST"},
        "actions": [
            {"action_id": f"{actions.CALENDAR_HOME_EVENT}_7", "type": "overflow", "selected_option": {"value": option}}
        ],
        "view": {"id": "V_TEST"},
    }
    with (
        patch("features.calendar.home.get_user", return_value=SimpleNamespace(user_id=42)),
        patch("features.calendar.home.DbManager") as database,
        patch("features.calendar.home.build_home_form"),
        patch(
            "features.calendar.home.build_preblast_info",
            return_value=SimpleNamespace(event_record=SimpleNamespace(preblast_ts=None)),
        ),
    ):
        home.handle_home_event(body, MagicMock(), MagicMock(), {}, SimpleNamespace(team_id="T_TEST", org_id=1))

    database.create_record.assert_not_called()
    database.delete_records.assert_not_called()
    if expected == "create":
        home._build_attendance_service.return_value.add_hc.assert_called_once_with(7, 42, acting_user_id=42)
    else:
        # The API client deletes a PAX's record; a Q or Co-Q keeps theirs.
        home._build_attendance_service.return_value.remove_hc.assert_called_once_with(7, 42)


def test_internal_calendar_refresh_preserves_legacy_modal_error_suppression():
    client = MagicMock()
    client.views_update.side_effect = SlackApiError("Slack rejected modal", {"error": "not_found"})
    region_record = SimpleNamespace(org_id=1, team_id="T_TEST", calendar_group_by_option="ao")

    with (
        patch("features.calendar.home.get_user", return_value=SimpleNamespace(id=SLACK_USER_PK, user_id=1)),
        patch("features.calendar.home.get_admin_users", return_value=[]),
        patch("features.calendar.home.get_aoq_users", return_value=[]),
        patch("features.calendar.home.DbManager.find_records", return_value=[]),
        patch("features.calendar.home.DbManager.find_join_records2", return_value=[]),
        patch("features.calendar.home.home_schedule_query", return_value=[]),
    ):
        build_home_form(
            body={"user": {"id": "U_TEST"}},
            client=client,
            logger=MagicMock(),
            context={},
            region_record=region_record,
            update_view_id="V_EXISTING",
        )


def test_loading_calendar_update_propagates_modal_error_to_dispatcher():
    client = MagicMock()
    client.views_update.side_effect = SlackApiError("Slack rejected modal", {"error": "invalid_arguments"})
    region_record = SimpleNamespace(org_id=1, team_id="T_TEST", calendar_group_by_option="ao")

    with (
        patch("features.calendar.home.get_user", return_value=SimpleNamespace(id=SLACK_USER_PK, user_id=1)),
        patch("features.calendar.home.get_admin_users", return_value=[]),
        patch("features.calendar.home.get_aoq_users", return_value=[]),
        patch("features.calendar.home.DbManager.find_records", return_value=[]),
        patch("features.calendar.home.DbManager.find_join_records2", return_value=[]),
        patch("features.calendar.home.home_schedule_query", return_value=[]),
        pytest.raises(SlackApiError),
    ):
        build_home_form(
            body={"user": {"id": "U_TEST"}, actions.LOADING_ID: "V_LOADING"},
            client=client,
            logger=MagicMock(),
            context={},
            region_record=region_record,
            update_view_id="V_LOADING",
        )


def _attendance(slack_id, attendance_type):
    return SimpleNamespace(
        attendance_type=attendance_type,
        slack_users=[SimpleNamespace(slack_id=slack_id, slack_team_id="T_TEST")],
    )


def test_assign_q_form_prefills_the_current_q_and_co_qs():
    from features.calendar import home

    event = SimpleNamespace(
        name="Workout", org=SimpleNamespace(name="AO"), start_date=datetime.date(2026, 9, 30), start_time="0530"
    )
    client = MagicMock()
    with patch.object(home, "DbManager") as database:
        database.get.return_value = event
        database.find_records.return_value = [
            _attendance("U_PAX", Attendance_Type.pax),
            _attendance("U_COQ", Attendance_Type.co_q),
            _attendance("U_Q", Attendance_Type.q),
        ]
        home.build_assign_q_form(
            {"trigger_id": "T"}, client, MagicMock(), {}, SimpleNamespace(team_id="T_TEST"), event_instance_id=7
        )

    view = client.views_push.call_args.kwargs["view"]
    elements = {block["block_id"]: block.get("element", {}) for block in view["blocks"] if block.get("block_id")}
    assert elements[actions.CALENDAR_HOME_ASSIGN_Q_USER].get("initial_users") == ["U_Q"]
    assert elements[actions.CALENDAR_HOME_ASSIGN_Q_CO_QS].get("initial_users") == ["U_COQ"]


def test_assign_q_form_reads_only_planned_leaders():
    """Assign Q saves planned attendance, so a backblast's actual Q and Co-Qs must not prefill it."""
    from features.calendar import home

    event = SimpleNamespace(
        name="Workout", org=SimpleNamespace(name="AO"), start_date=datetime.date(2026, 9, 30), start_time="0530"
    )
    with patch.object(home, "DbManager") as database:
        database.get.return_value = event
        database.find_records.return_value = []
        home.build_assign_q_form(
            {"trigger_id": "T"}, MagicMock(), MagicMock(), {}, SimpleNamespace(team_id="T_TEST"), event_instance_id=7
        )

    filters = [str(f) for f in database.find_records.call_args.kwargs["filters"]]
    assert str(Attendance.is_planned) in filters


def _home_event_body(action: str) -> dict:
    return {
        "user": {"id": "U_ACTOR"},
        "view": {"id": "V_HOME"},
        "actions": [{"action_id": f"{actions.CALENDAR_HOME_EVENT}_7", "selected_option": {"value": action}}],
    }


def _patch_home_event(monkeypatch, home, preblast_info=None):
    monkeypatch.setattr(home, "get_user", lambda *_a, **_k: SimpleNamespace(user_id=42))
    monkeypatch.setattr(home, "build_home_form", MagicMock())
    monkeypatch.setattr(home, "get_preblast_channel", lambda *_a: "C_PREBLAST")
    monkeypatch.setattr(home, "post_hc_thread_reply", MagicMock())
    info = preblast_info or SimpleNamespace(
        event_record=SimpleNamespace(preblast_ts=None), attendance_records=[], preblast_blocks=[]
    )
    home._build_event_instance_service.return_value.get_by_id.return_value = info.event_record
    monkeypatch.setattr(home, "build_preblast_info", lambda *_a, **_k: info)


def _attendance_writes() -> list[str]:
    """The attendance writes the handler asked the F3 API for."""
    writes = ("add_hc", "remove_hc", "take_q", "remove_q", "assign_qs")
    return [name for name, *_ in home._build_attendance_service.return_value.mock_calls if name in writes]


def test_take_q_signs_the_user_up_through_the_api(monkeypatch):
    _patch_home_event(monkeypatch, home)

    home.handle_home_event(_home_event_body("Take Q"), MagicMock(), MagicMock(), {}, SimpleNamespace(org_id=1))

    home._build_attendance_service.return_value.take_q.assert_called_once_with(7, 42)
    assert _attendance_writes() == ["take_q"]
    home.build_home_form.assert_called_once()


def test_take_q_the_api_refuses_as_taken_shows_the_taken_notice(monkeypatch):
    # The pre-check found no other Q, but one was saved before this write.
    _patch_home_event(monkeypatch, home)
    monkeypatch.setattr(home, "build_preblast_info", MagicMock())
    home._build_attendance_service.return_value.take_q.side_effect = F3ApiError(409, "Event already has a Q assigned")
    client = MagicMock()

    home.handle_home_event(_home_event_body("Take Q"), client, MagicMock(), {}, SimpleNamespace(org_id=1))

    assert "already taken" in json.dumps(client.views_push.call_args.kwargs["view"]["blocks"])
    home.build_home_form.assert_called_once()
    home.build_preblast_info.assert_not_called()


@pytest.mark.parametrize("action", ["HC", "Un-HC", "Take Q"])
def test_an_api_failure_reaches_the_user_and_leaves_the_home_tab_as_it_was(monkeypatch, action):
    _patch_home_event(monkeypatch, home)
    monkeypatch.setattr(home, "build_preblast_info", MagicMock())
    service = home._build_attendance_service.return_value
    for write in (service.add_hc, service.remove_hc, service.take_q):
        write.side_effect = F3ApiError(500, "Failed to save attendance")
    client = MagicMock()

    with pytest.raises(F3ApiError):
        home.handle_home_event(_home_event_body(action), client, MagicMock(), {}, SimpleNamespace(org_id=1))

    client.views_push.assert_not_called()
    home.build_home_form.assert_not_called()
    home.build_preblast_info.assert_not_called()


def test_home_hc_reports_the_saved_change_when_the_app_lookup_fails(monkeypatch):
    _patch_home_event(monkeypatch, home)
    monkeypatch.setattr(home, "build_preblast_info", MagicMock(side_effect=BotLookupError))
    client = MagicMock()

    home.handle_home_event(_home_event_body("HC"), client, MagicMock(), {}, SimpleNamespace(org_id=1))

    home._build_attendance_service.return_value.add_hc.assert_called_once_with(7, 42, acting_user_id=42)
    client.chat_update.assert_not_called()
    home.post_hc_thread_reply.assert_not_called()
    client.chat_postMessage.assert_called_once()
    dm = client.chat_postMessage.call_args.kwargs
    assert dm["channel"] == "U_ACTOR"
    assert "change was saved" in dm["text"] and "preblast" in dm["text"] and "couldn't be updated" in dm["text"]


def test_hc_signs_the_user_up_as_themself(monkeypatch):
    _patch_home_event(monkeypatch, home)

    home.handle_home_event(_home_event_body("HC"), MagicMock(), MagicMock(), {}, SimpleNamespace(org_id=1))

    home._build_attendance_service.return_value.add_hc.assert_called_once_with(7, 42, acting_user_id=42)
    home.build_home_form.assert_called_once()


@pytest.mark.parametrize("attendance_type", [Attendance_Type.pax, Attendance_Type.q, Attendance_Type.co_q])
def test_a_repeat_hc_writes_redraws_and_announces_nothing(monkeypatch, attendance_type):
    _patch_home_event(monkeypatch, home)
    monkeypatch.setattr(home, "build_preblast_info", MagicMock())
    home._build_attendance_service.return_value.get_planned_for_event_instance.return_value = [
        AttendanceData(id=9, event_instance_id=7, user_id=42, attendance_type=attendance_type)
    ]

    home.handle_home_event(_home_event_body("HC"), MagicMock(), MagicMock(), {}, SimpleNamespace(org_id=1))

    home._build_attendance_service.return_value.get_planned_for_event_instance.assert_called_once_with(7)
    assert _attendance_writes() == []
    home.build_home_form.assert_not_called()
    home.build_preblast_info.assert_not_called()


def _hc_saved_but_its_response_lost() -> None:
    """The HC write fails as a network error, but the API saved it: the follow-up read finds the record."""
    service = home._build_attendance_service.return_value
    saved = AttendanceData(id=9, event_instance_id=7, user_id=42, attendance_type=Attendance_Type.pax)
    service.get_planned_for_event_instance.side_effect = [[], [saved]]
    service.add_hc.side_effect = F3ApiError(0, "Network error calling F3 API POST /v1/attendance")


def test_an_hc_saved_despite_a_lost_response_refreshes_the_home_tab_and_preblast(monkeypatch):
    preblast_info = SimpleNamespace(
        event_record=SimpleNamespace(preblast_ts="1700000000.000100", meta={}),
        attendance_records=[{"user_id": 42, "attendance_type": Attendance_Type.pax}],
        preblast_blocks=[],
    )
    _patch_home_event(monkeypatch, home, preblast_info)
    _hc_saved_but_its_response_lost()
    client = MagicMock()
    with patch.object(home, "DbManager"):
        home.handle_home_event(_home_event_body("HC"), client, MagicMock(), {}, SimpleNamespace(org_id=1))

    assert _attendance_writes() == ["add_hc"]
    home.build_home_form.assert_called_once()
    assert client.chat_update.call_args.kwargs["ts"] == "1700000000.000100"
    assert home.post_hc_thread_reply.call_args.kwargs["is_hc"] is True


@pytest.mark.parametrize("other_region", [False, True])
@pytest.mark.parametrize("hc_fails", [False, True])
@pytest.mark.parametrize("new_type", [Attendance_Type.q, Attendance_Type.co_q])
def test_an_hc_by_a_member_just_made_a_leader_redraws_without_announcing(monkeypatch, new_type, hc_fails, other_region):
    _patch_home_event(monkeypatch, home, SimpleNamespace(event_record=SimpleNamespace(preblast_ts="1.0", meta={})))
    update_own, update_other = MagicMock(), MagicMock()
    monkeypatch.setattr(home, "_update_preblast_post", update_own)
    monkeypatch.setattr(home, "update_other_region_preblast_post", update_other)
    service = home._build_attendance_service.return_value
    leader = AttendanceData(id=9, event_instance_id=7, user_id=42, attendance_type=new_type)
    service.get_planned_for_event_instance.side_effect = [[], [leader]]
    service.add_hc.return_value = leader
    service.add_hc.side_effect = F3ApiError(0, "timeout") if hc_fails else None
    if other_region:
        monkeypatch.setattr(home, "get_event_region_id", lambda _event_id: 2)

    home.handle_home_event(_home_event_body("HC"), MagicMock(), MagicMock(), {}, SimpleNamespace(org_id=1))

    home.build_home_form.assert_called_once()
    update, unused = (update_other, update_own) if other_region else (update_own, update_other)
    update.assert_called_once()
    assert None in update.call_args.args and True not in update.call_args.args
    unused.assert_not_called()


def test_home_hc_updates_preblast_post_from_attendance_dicts(monkeypatch):
    from features.calendar import get_preblast_action_blocks, home
    from utilities import constants

    summary = {"type": "section", "text": {"type": "mrkdwn", "text": "PRTEST preblast"}}
    preblast_info = SimpleNamespace(
        event_record=SimpleNamespace(
            preblast_ts="1700000000.000100", meta={constants.PREBLAST_IMAGE_SLACK_FILE_ID_LEGACY: "F_PHOTO"}
        ),
        attendance_records=[
            {"user_id": 42, "attendance_type": Attendance_Type.pax},
            {"user_id": 43, "attendance_type": Attendance_Type.q},
            {"user_id": 44, "attendance_type": Attendance_Type.co_q},
        ],
        preblast_blocks=[summary],
    )
    _patch_home_event(monkeypatch, home, preblast_info)
    client = MagicMock()
    logger = MagicMock()
    with patch.object(home, "DbManager"):
        home.handle_home_event(_home_event_body("HC"), client, logger, {}, SimpleNamespace(org_id=1))

    logger.error.assert_not_called()
    client.chat_postMessage.assert_not_called()
    sent = client.chat_update.call_args.kwargs
    assert sent["metadata"]["event_payload"] == {"event_instance_id": 7, "attendees": [42, 43, 44], "qs": [43, 44]}
    buttons = [b.as_form_field() for b in get_preblast_action_blocks(has_q=True, event_instance_id=7)]
    photo = {"type": "image", "slack_file": {"id": "F_PHOTO"}, "alt_text": "Preblast Image"}
    assert sent["blocks"] == [summary, *buttons[:-1], photo, buttons[-1]]


def test_home_hc_updates_preblast_in_the_channel_it_was_posted_to(monkeypatch):
    from features.calendar import home

    preblast_info = SimpleNamespace(
        event_record=SimpleNamespace(preblast_ts="1700000000.000100", meta={"preblast_post_channel_id": "C_POSTED"}),
        attendance_records=[{"user_id": 42, "attendance_type": Attendance_Type.pax}],
        preblast_blocks=[],
    )
    _patch_home_event(monkeypatch, home, preblast_info)
    client = MagicMock()
    with patch.object(home, "DbManager"):
        home.handle_home_event(_home_event_body("HC"), client, MagicMock(), {}, SimpleNamespace(org_id=1))

    assert client.chat_update.call_args.kwargs["channel"] == "C_POSTED"
    assert home.post_hc_thread_reply.call_args.args[3] == "C_POSTED"


def test_home_hc_retries_preblast_update_without_photo_on_invalid_blocks(monkeypatch):
    from features.calendar import home
    from utilities import constants

    summary = {"type": "section", "text": {"type": "mrkdwn", "text": "PRTEST preblast"}}
    preblast_info = SimpleNamespace(
        event_record=SimpleNamespace(
            preblast_ts="1700000000.000100", meta={constants.PREBLAST_IMAGE_SLACK_FILE_ID_LEGACY: "F_PHOTO"}
        ),
        attendance_records=[{"user_id": 42, "attendance_type": Attendance_Type.pax}],
        preblast_blocks=[summary],
    )
    _patch_home_event(monkeypatch, home, preblast_info)
    client = MagicMock()
    client.chat_update.side_effect = [SlackApiError("invalid_blocks", {"error": "invalid_blocks"}), {"ok": True}]
    logger = MagicMock()
    with patch.object(home, "DbManager"):
        home.handle_home_event(_home_event_body("HC"), client, logger, {}, SimpleNamespace(org_id=1))

    assert client.chat_update.call_count == 2
    client.chat_postMessage.assert_not_called()
    first_blocks = client.chat_update.call_args_list[0].kwargs["blocks"]
    second_blocks = client.chat_update.call_args_list[1].kwargs["blocks"]
    assert any(b.get("alt_text") == "Preblast Image" for b in first_blocks)
    assert all(b.get("alt_text") != "Preblast Image" for b in second_blocks)


def test_home_hc_fallback_post_retries_without_photo_on_invalid_blocks(monkeypatch):
    from features.calendar import home
    from utilities import constants

    summary = {"type": "section", "text": {"type": "mrkdwn", "text": "PRTEST preblast"}}
    preblast_info = SimpleNamespace(
        event_record=SimpleNamespace(
            preblast_ts="1700000000.000100", meta={constants.PREBLAST_IMAGE_SLACK_FILE_ID_LEGACY: "F_PHOTO"}
        ),
        attendance_records=[{"user_id": 42, "attendance_type": Attendance_Type.pax}],
        preblast_blocks=[summary],
    )
    _patch_home_event(monkeypatch, home, preblast_info)
    client = MagicMock()
    client.chat_update.side_effect = SlackApiError("message_not_found", {"error": "message_not_found"})
    client.chat_postMessage.side_effect = [SlackApiError("invalid_blocks", {"error": "invalid_blocks"}), {"ok": True}]
    logger = MagicMock()
    with patch.object(home, "DbManager"):
        home.handle_home_event(_home_event_body("HC"), client, logger, {}, SimpleNamespace(org_id=1))

    assert client.chat_update.call_count == 1
    assert client.chat_postMessage.call_count == 2
    first_blocks = client.chat_postMessage.call_args_list[0].kwargs["blocks"]
    second_blocks = client.chat_postMessage.call_args_list[1].kwargs["blocks"]
    assert any(b.get("alt_text") == "Preblast Image" for b in first_blocks)
    assert all(b.get("alt_text") != "Preblast Image" for b in second_blocks)


# ── Other regions ──────────────────────────────────────────────────────────────────────────────────────────────

BROOK = _region(200, "Brook", calendar_group_by_option="location")
CEDAR = _region(300, "Cedar")
REGION_FILTER_IDS = [actions.CALENDAR_HOME_NEARBY_REGIONS, actions.CALENDAR_HOME_REGION_SEARCH]


def _compiled_filters(schedule_query) -> list[str]:
    return [str(f.compile(compile_kwargs={"literal_binds": True})) for f in schedule_query.call_args.args[1]]


def _events_at_or_under(ids: str) -> str:
    """The compiled scope condition for events of the orgs `ids` (as listed in SQL) and their child orgs."""
    return (
        f"event_instances.org_id IN (SELECT orgs_1.id \nFROM orgs AS orgs_1 \n"
        f"WHERE orgs_1.id IN ({ids}) OR orgs_1.parent_id IN ({ids}))"
    )


def _region_body(state: dict, *, action_id: str) -> dict:
    """A filter change with the region pickers in `state`; the search picker is an external select."""
    body = _filter_body(
        {k: v for k, v in state.items() if k != actions.CALENDAR_HOME_REGION_SEARCH}, action_id=action_id
    )
    if actions.CALENDAR_HOME_REGION_SEARCH in state:
        block_id = actions.CALENDAR_HOME_REGION_SEARCH
        body["view"]["state"]["values"][block_id] = {
            block_id: {
                "type": "multi_external_select",
                "selected_options": [{"value": v} for v in state[block_id]],
            }
        }
    return body


def test_other_regions_event_names_its_region_and_offers_no_admin_actions():
    view, _ = _render([_calendar_event(7, FUTURE, planned_qs=None, region_id=200)], admin=True, regions=[BROOK])

    section = _event_blocks(view)[1]
    assert section["text"]["text"] == "`0530` *The Forge* — Bootcamp\nBrook · Q: *Open!* · 3 HC"
    assert _menu(section) == ["Take Q", "HC", "View Preblast"]


@pytest.mark.parametrize(
    ("start_date", "user_q", "expected"),
    [
        (datetime.date(2026, 7, 1), True, ["Edit Preblast", "Edit Backblast"]),
        (datetime.date(2026, 7, 2), True, ["Edit Preblast"]),
        (datetime.date(2026, 7, 1), False, ["HC", "View Preblast"]),
    ],
    ids=["q_on_the_day", "q_before_the_day", "not_the_q"],
)
def test_another_regions_q_gets_edit_backblast_from_the_events_date_on(monkeypatch, start_date, user_q, expected):
    monkeypatch.setattr(home, "current_date_cst", lambda: datetime.date(2026, 7, 1))
    event = _calendar_event(7, start_date, planned_qs="Chip", user_q=user_q, region_id=200)

    view, _ = _render([event], admin=True, regions=[BROOK])

    assert _menu(_event_blocks(view)[1]) == expected


def test_another_regions_posted_backblast_is_not_offered_for_editing(monkeypatch):
    monkeypatch.setattr(home, "current_date_cst", lambda: datetime.date(2026, 7, 1))
    event = _calendar_event(7, datetime.date(2026, 6, 30), planned_qs="Chip", user_q=True, region_id=200)
    event.event.backblast_ts = 1700000000.0001

    view, _ = _render([event], admin=True, regions=[BROOK])

    assert _menu(_event_blocks(view)[1]) == ["Edit Preblast"]


def test_region_level_events_belong_to_the_region_they_are_on():
    home_event = _calendar_event(7, FUTURE, planned_qs=None)
    home_event.org = SimpleNamespace(id=25273, name="Home", parent_id=None, org_type=Org_Type.region)
    brook_event = _calendar_event(8, FUTURE, planned_qs=None)
    brook_event.org = SimpleNamespace(id=200, name="Brook", parent_id=None, org_type=Org_Type.region)

    view, _ = _render([home_event, brook_event], admin=True, regions=[BROOK])

    sections = [b for b in _event_blocks(view) if b.get("accessory")]
    assert "Brook ·" not in sections[0]["text"]["text"]
    assert {"Assign Q", "Close Event"} <= set(_menu(sections[0]))
    assert "\nBrook · " in sections[1]["text"]["text"]
    assert _menu(sections[1]) == ["Take Q", "HC", "View Preblast"]


def test_selecting_the_home_region_in_the_search_adds_nothing():
    body = _region_body({actions.CALENDAR_HOME_REGION_SEARCH: ["25273"]}, action_id=actions.CALENDAR_HOME_REGION_SEARCH)

    view, schedule_query = _render([], body)

    assert _events_at_or_under("25273") in _compiled_filters(schedule_query)
    assert "more region" not in _summary(view)


def test_q_of_another_regions_event_is_offered_edit_preblast_without_un_hc():
    view, _ = _render(
        [_calendar_event(7, FUTURE, user_attending=True, user_q=True, region_id=200)], admin=True, regions=[BROOK]
    )

    assert _menu(_event_blocks(view)[1]) == ["Edit Preblast"]


@pytest.mark.parametrize(
    ("allow_take_q", "expected"), [(False, ["HC", "View Preblast"]), (None, ["Take Q", "HC", "View Preblast"])]
)
def test_take_q_on_another_regions_event_follows_that_regions_setting(allow_take_q, expected):
    region = _region(200, "Brook", downrange_allow_take_q=allow_take_q)

    view, _ = _render([_calendar_event(7, FUTURE, planned_qs=None, region_id=200)], regions=[region])

    assert _menu(_event_blocks(view)[1]) == expected


def test_take_q_is_offered_on_a_region_that_is_not_on_slack():
    region = _region(200, "Brook")
    region.settings = None

    view, _ = _render([_calendar_event(7, FUTURE, planned_qs=None, region_id=200)], regions=[region])

    assert _menu(_event_blocks(view)[1])[0] == "Take Q"


def test_closed_event_in_another_region_cannot_be_reopened_by_a_home_admin():
    view, _ = _render([_calendar_event(7, FUTURE, closed=True, region_id=200)], admin=True, regions=[BROOK])

    section = _event_blocks(view)[1]
    assert section["text"]["text"].endswith("\nBrook · :no_entry: Closed")
    assert _menu(section) == ["Event Closed"]


def test_home_region_only_by_default_and_region_pickers_lead_the_shown_filters():
    body = _filter_body({}, action_id=actions.CALENDAR_HOME_FILTERS)
    nearby = [SimpleNamespace(org_id=300, name="Cedar", distance_miles=6.9)]

    view, schedule_query = _render([], body, nearby=nearby, regions=[CEDAR])

    assert [b["block_id"] for b in _filter_inputs(view, REGION_FILTER_IDS)] == [*REGION_FILTER_IDS, *FILTER_BLOCK_IDS]
    nearby_input = next(b for b in view["blocks"] if b.get("block_id") == actions.CALENDAR_HOME_NEARBY_REGIONS)
    assert [(o["text"]["text"], o["value"]) for o in nearby_input["element"]["options"]] == [("Cedar (7 mi)", "300")]
    assert "initial_options" not in nearby_input["element"]
    search = next(b for b in view["blocks"] if b.get("block_id") == actions.CALENDAR_HOME_REGION_SEARCH)
    assert search["element"]["type"] == "multi_external_select"
    assert _events_at_or_under("25273") in _compiled_filters(schedule_query)


def test_hidden_filters_skip_the_nearby_region_lookup():
    _, schedule_query = _render([])

    schedule_query.nearby_lookup.assert_not_called()


def test_no_nearby_regions_leaves_out_the_nearby_picker():
    view, _ = _render([], _filter_body({}, action_id=actions.CALENDAR_HOME_FILTERS))

    assert actions.CALENDAR_HOME_NEARBY_REGIONS not in [b.get("block_id") for b in view["blocks"]]


def test_selected_regions_join_the_schedule_and_survive_hidden_filters():
    nearby = [SimpleNamespace(org_id=300, name="Cedar", distance_miles=6.9)]
    body = _region_body(
        {actions.CALENDAR_HOME_NEARBY_REGIONS: ["300"], actions.CALENDAR_HOME_REGION_SEARCH: ["200", "999"]},
        action_id=actions.CALENDAR_HOME_REGION_SEARCH,
    )

    view, schedule_query = _render([], body, nearby=nearby, regions=[BROOK, CEDAR])

    # 999 is not an active region, so it is dropped.
    assert _events_at_or_under("25273, 200, 300") in _compiled_filters(schedule_query)
    assert _summary(view) == "Showing: 2 more regions"
    search = next(b for b in view["blocks"] if b.get("block_id") == actions.CALENDAR_HOME_REGION_SEARCH)
    assert search["element"]["initial_options"] == [
        {"text": {"type": "plain_text", "text": "Brook", "emoji": True}, "value": "200"}
    ]
    metadata = json.loads(view["private_metadata"])
    assert metadata["filters"][actions.CALENDAR_HOME_REGION_SEARCH] == ["200"]

    hidden = _filter_body(
        {},
        action_id=actions.CALENDAR_HOME_SHOW_MORE,
        value="0",
        private_metadata=json.dumps({**metadata, "filters_open": False}),
    )
    _, schedule_query = _render([], hidden, nearby=nearby, regions=[BROOK, CEDAR])
    assert _events_at_or_under("25273, 200, 300") in _compiled_filters(schedule_query)


def test_my_events_cover_every_region():
    body = _region_body(
        {actions.CALENDAR_HOME_REGION_SEARCH: ["200"], actions.CALENDAR_HOME_Q_FILTER: [actions.FILTER_MY_EVENTS]},
        action_id=actions.CALENDAR_HOME_Q_FILTER,
    )

    view, schedule_query = _render([], body, regions=[BROOK])

    assert schedule_query.call_args.kwargs["only_users_events"] is True
    # The selected region doesn't narrow the list here, so the summary doesn't count it.
    assert _summary(view) == "Showing: My events only"
    filters = _compiled_filters(schedule_query)
    assert not [f for f in filters if "parent_id IN (25273" in f]
    # Bounded to the user's own planned attendance instead.
    assert any("attendance.user_id = 1 AND attendance.is_planned" in f for f in filters)


def test_other_regions_private_events_are_left_out():
    body = _region_body({actions.CALENDAR_HOME_REGION_SEARCH: ["200"]}, action_id=actions.CALENDAR_HOME_REGION_SEARCH)

    _, schedule_query = _render([], body, regions=[BROOK])

    private_filter = next(f for f in _compiled_filters(schedule_query) if "is_private" in f)
    assert private_filter.startswith(
        "event_instances.org_id = 25273 OR orgs.parent_id = 25273 OR event_instances.is_private IS false AND NOT"
    )
    assert "events.is_private IS true" in private_filter


def test_selections_from_a_region_that_left_the_scope_stop_filtering(monkeypatch):
    # Brook's AO 20 and event type 9 were picked while Brook was selected; Brook is now deselected.
    def in_scope(scope, aos, locations, types, location_grouped=None):
        assert scope == [25273]
        assert location_grouped == []
        return [a for a in aos if a != 20], locations, [t for t in types if t != 9]

    monkeypatch.setattr(home, "selections_in_scope", in_scope)
    body = _region_body(
        {actions.CALENDAR_HOME_AO_FILTER: ["ao:10", "ao:20"], actions.CALENDAR_HOME_EVENT_TYPE_FILTER: ["1", "9"]},
        action_id=actions.CALENDAR_HOME_AO_FILTER,
    )

    view, schedule_query = _render([], body, regions=[BROOK])

    filters = _compiled_filters(schedule_query)
    assert _events_at_or_under("10") in filters
    assert _summary(view) == "Showing: 1 AO · 1 event type"
    saved = json.loads(view["private_metadata"])["filters"]
    assert saved[actions.CALENDAR_HOME_AO_FILTER] == ["ao:10"]
    assert saved[actions.CALENDAR_HOME_EVENT_TYPE_FILTER] == ["1"]


def test_ao_and_location_options_are_grouped_by_region_with_each_regions_grouping():
    body = _region_body(
        {actions.CALENDAR_HOME_REGION_SEARCH: ["200"], actions.CALENDAR_HOME_AO_FILTER: ["loc:50"]},
        action_id=actions.CALENDAR_HOME_AO_FILTER,
    )
    records = {
        Org: [SimpleNamespace(id=10, name="The Forge", parent_id=25273), SimpleNamespace(id=20, name="Brook AO",
                                                                                         parent_id=200)],
        Location: [SimpleNamespace(id=50, org_id=200, name="Brook Park")],
        # A location on Brook's AO is listed under Brook.
        "ao_locations": [(SimpleNamespace(id=51, org_id=20, name="Brook AO field"), SimpleNamespace(parent_id=200))],
        EventType: [SimpleNamespace(id=1, name="Bootcamp")],
    }  # fmt: skip

    view, _ = _render([], body, regions=[BROOK], records=records)

    group_filter = next(b for b in view["blocks"] if b.get("block_id") == actions.CALENDAR_HOME_AO_FILTER)
    assert group_filter["label"]["text"] == "Filter AOs / Locations"
    assert [
        (g["label"]["text"], [(o["text"]["text"], o["value"]) for o in g["options"]])
        for g in group_filter["element"]["option_groups"]
    ] == [("Home", [("The Forge", "ao:10")]), ("Brook", [("Brook AO field", "loc:51"), ("Brook Park", "loc:50")])]
    # A selection inside a group still shows as selected.
    assert [o["value"] for o in group_filter["element"]["initial_options"]] == ["loc:50"]


def test_selected_aos_and_locations_narrow_the_schedule_and_are_counted():
    body = _region_body(
        {actions.CALENDAR_HOME_REGION_SEARCH: ["200"], actions.CALENDAR_HOME_AO_FILTER: ["ao:10", "loc:50"]},
        action_id=actions.CALENDAR_HOME_AO_FILTER,
    )

    view, schedule_query = _render([], body, regions=[BROOK])

    assert _events_at_or_under("10") + " OR event_instances.location_id IN (50)" in _compiled_filters(schedule_query)
    assert _summary(view) == "Showing: 1 more region · 1 AO · 1 location"


def test_a_bare_ao_id_saved_before_grouping_tags_reads_as_the_home_regions_grouping():
    metadata = json.dumps({"filters": {actions.CALENDAR_HOME_AO_FILTER: ["11"]}, "filters_open": False})
    body = _filter_body({}, action_id=actions.CALENDAR_HOME_SHOW_MORE, value="0", private_metadata=metadata)

    _, schedule_query = _render([], body)

    assert _events_at_or_under("11") in _compiled_filters(schedule_query)


def test_ao_options_stop_at_slacks_limit_home_region_first():
    body = _region_body({actions.CALENDAR_HOME_REGION_SEARCH: ["300"]}, action_id=actions.CALENDAR_HOME_REGION_SEARCH)
    aos = [SimpleNamespace(id=i, name=f"AO {i:03}", parent_id=25273) for i in range(1, 91)]
    aos += [SimpleNamespace(id=i, name=f"AO {i:03}", parent_id=300) for i in range(101, 131)]

    view, _ = _render([], body, regions=[CEDAR], records={Org: aos})

    groups = next(b for b in view["blocks"] if b.get("block_id") == actions.CALENDAR_HOME_AO_FILTER)["element"][
        "option_groups"
    ]
    assert [(g["label"]["text"], len(g["options"])) for g in groups] == [("Home", 90), ("Cedar", 10)]


def test_a_selected_place_past_slacks_limit_keeps_its_option():
    # Cedar's AO 130 was selected; the home region's 90 AOs and Cedar's others would push it past the limit.
    body = _region_body(
        {actions.CALENDAR_HOME_REGION_SEARCH: ["300"], actions.CALENDAR_HOME_AO_FILTER: ["ao:130"]},
        action_id=actions.CALENDAR_HOME_AO_FILTER,
    )
    aos = [SimpleNamespace(id=i, name=f"AO {i:03}", parent_id=25273) for i in range(1, 91)]
    aos += [SimpleNamespace(id=i, name=f"AO {i:03}", parent_id=300) for i in range(101, 131)]

    view, _ = _render([], body, regions=[CEDAR], records={Org: aos})

    element = next(b for b in view["blocks"] if b.get("block_id") == actions.CALENDAR_HOME_AO_FILTER)["element"]
    cedar = [o["value"] for o in element["option_groups"][1]["options"]]
    assert sum(len(g["options"]) for g in element["option_groups"]) == 100
    assert cedar == [f"ao:{i}" for i in range(101, 110)] + ["ao:130"]
    assert [o["value"] for o in element["initial_options"]] == ["ao:130"]


def test_event_type_options_stop_at_slacks_limit():
    types = [SimpleNamespace(id=i, name=f"Type {i:03}") for i in range(1, 131)]
    body = _filter_body({}, action_id=actions.CALENDAR_HOME_FILTERS, value="show")

    view, _ = _render([], body, records={EventType: types})

    element = next(b for b in view["blocks"] if b.get("block_id") == actions.CALENDAR_HOME_EVENT_TYPE_FILTER)
    assert len(element["element"]["options"]) == 100


def test_filters_shorten_every_long_name_and_keep_the_selection():
    """Slack rejects the whole calendar when one option is over 75 characters, so Filters would do nothing."""
    long_region = _region(200, "R" * 76, calendar_group_by_option="location")
    body = _region_body(
        {
            actions.CALENDAR_HOME_NEARBY_REGIONS: ["300"],
            actions.CALENDAR_HOME_REGION_SEARCH: ["200"],
            actions.CALENDAR_HOME_AO_FILTER: ["ao:10", "loc:50"],
            actions.CALENDAR_HOME_EVENT_TYPE_FILTER: ["1"],
        },
        action_id=actions.CALENDAR_HOME_AO_FILTER,
    )
    records = {
        Org: [SimpleNamespace(id=10, name="A" * 76, parent_id=25273)],
        Location: [SimpleNamespace(id=50, org_id=200, name="L" * 76)],
        EventType: [SimpleNamespace(id=1, name="T" * 76)],
    }
    nearby = [SimpleNamespace(org_id=300, name="N" * 76, distance_miles=6.9)]

    view, _ = _render([], body, nearby=nearby, regions=[long_region, CEDAR], records=records)

    elements = {b["block_id"]: b["element"] for b in view["blocks"] if b.get("block_id") and b.get("element")}

    def shown(options: list[dict]) -> list[str]:
        return [o["text"]["text"] for o in options]

    places = elements[actions.CALENDAR_HOME_AO_FILTER]
    assert [shown(g["options"]) for g in places["option_groups"]] == [["A" * 74 + "…"], ["L" * 74 + "…"]]
    assert shown(places["initial_options"]) == ["A" * 74 + "…", "L" * 74 + "…"]
    assert shown(elements[actions.CALENDAR_HOME_EVENT_TYPE_FILTER]["initial_options"]) == ["T" * 74 + "…"]
    assert shown(elements[actions.CALENDAR_HOME_NEARBY_REGIONS]["initial_options"]) == ["N" * 67 + "… (7 mi)"]
    assert shown(elements[actions.CALENDAR_HOME_REGION_SEARCH]["initial_options"]) == ["R" * 74 + "…"]


def test_another_regions_take_q_option_follows_its_saved_settings(monkeypatch):
    # This instance's cache says Not allowed; the region has since saved Allowed through another instance.
    cached, saved = _brook_settings(downrange_allow_take_q=False), _brook_settings(downrange_allow_take_q=True)
    monkeypatch.setattr(home, "get_target_settings", lambda org_id, stored=False: saved if stored else cached)

    visiting = home._Regions(SimpleNamespace(org_id=1)).visiting(200)

    assert visiting.allow_take_q is True


def _event_type_filters(schedule_query) -> list[str]:
    """The SQL of each filter Calendar Home passed when it looked up the event types to offer."""
    filters = next(
        call.kwargs.get("filters") or call.args[1]
        for call in schedule_query.find_records.call_args_list
        if call.args[0] is EventType
    )
    return [str(f.compile(compile_kwargs={"literal_binds": True})) for f in filters]


def test_event_types_cover_every_region_in_scope():
    body = _region_body({actions.CALENDAR_HOME_REGION_SEARCH: ["200"]}, action_id=actions.CALENDAR_HOME_REGION_SEARCH)

    _, schedule_query = _render([], body, regions=[BROOK])

    assert "event_types.specific_org_id IN (25273, 200) OR event_types.specific_org_id IS NULL" in (
        _event_type_filters(schedule_query)
    )


def test_event_type_filter_offers_only_active_types():
    # A type a region admin deleted is inactive; the filter must not offer it.
    body = _filter_body({}, action_id=actions.CALENDAR_HOME_FILTERS, value="show")

    _, schedule_query = _render([], body)

    active_only = str(EventType.is_active.is_(True).compile(compile_kwargs={"literal_binds": True}))
    assert active_only in _event_type_filters(schedule_query)


# ── Acting on another region's event ────────────────────────────────────────────────────────────────────────────

PREBLAST_SUMMARY = {"type": "section", "text": {"type": "mrkdwn", "text": "Brook preblast"}}


def _brook_settings(**settings):
    return SimpleNamespace(**{"org_id": 200, "team_id": "T_200", "hc_announce_option": "standard", **settings})


@pytest.fixture
def brook_event(monkeypatch):
    """Event 7 belongs to Brook (region 200), whose workspace has its own bot client and preblast post."""
    state = SimpleNamespace(settings=_brook_settings(), target_client=MagicMock())
    monkeypatch.setattr(home, "get_event_region_id", lambda _event_id: 200)
    monkeypatch.setattr(
        home, "get_target_settings", lambda org_id, stored=False: state.settings if org_id == 200 else None
    )
    monkeypatch.setattr(
        home, "slack_client_for_team", lambda team_id: state.target_client if team_id == "T_200" else None
    )
    monkeypatch.setattr(home, "get_user", lambda *_a, **_k: SimpleNamespace(user_id=42))
    monkeypatch.setattr(home, "build_home_form", MagicMock())
    monkeypatch.setattr(home, "build_event_preblast_form", MagicMock())
    monkeypatch.setattr(home, "open_other_region_preblast_form", MagicMock())
    monkeypatch.setattr(home, "open_other_region_backblast_form", MagicMock())
    monkeypatch.setattr(home, "get_preblast_channel", lambda settings, _info: f"C_{settings.team_id}")
    monkeypatch.setattr(home, "post_hc_thread_reply", MagicMock())
    state.preblast_info = SimpleNamespace(
        # Stored as a number, which drops the timestamp's trailing zeros.
        event_record=SimpleNamespace(preblast_ts=1700000000.0001, meta={}),
        attendance_records=[{"user_id": 42, "attendance_type": Attendance_Type.pax}],
        preblast_blocks=[PREBLAST_SUMMARY],
    )
    home._build_event_instance_service.return_value.get_by_id.return_value = state.preblast_info.event_record
    state.build_preblast_info = MagicMock(side_effect=lambda *_a, **_k: state.preblast_info)
    monkeypatch.setattr(home, "build_preblast_info", state.build_preblast_info)
    state.database = MagicMock()
    state.database.find_first_record.return_value = None
    state.database.get.return_value = SimpleNamespace(f3_name="Pickle <!here>")
    state.database.find_records.return_value = []
    monkeypatch.setattr(home, "DbManager", state.database)
    # Naming PAX across workspaces reads the same database.
    monkeypatch.setattr(other_region_preblast, "DbManager", state.database)
    return state


def test_hc_on_another_regions_event_updates_its_preblast_and_names_the_user_there(brook_event):
    client = MagicMock()
    region_record = SimpleNamespace(org_id=1, team_id="T_TEST")

    home.handle_home_event(_home_event_body("HC"), client, MagicMock(), {}, region_record)

    home._build_attendance_service.return_value.add_hc.assert_called_once_with(7, 42, acting_user_id=42)
    home.build_home_form.assert_called_once()
    # The preblast is rebuilt for Brook's workspace without looking the viewer up there.
    args = brook_event.build_preblast_info.call_args.args
    assert (args[0], args[4]) == (None, brook_event.settings)
    client.chat_update.assert_not_called()
    sent = brook_event.target_client.chat_update.call_args.kwargs
    assert (sent["channel"], sent["ts"]) == ("C_T_200", "1700000000.000100")
    reply = home.post_hc_thread_reply.call_args
    assert reply.args[:6] == (
        brook_event.target_client,
        reply.args[1],
        brook_event.settings,
        "C_T_200",
        "1700000000.000100",
        "U_ACTOR",
    )
    assert reply.kwargs == {"is_hc": True, "event_instance_id": 7, "user_label": "Pickle &lt;!here&gt;"}


@pytest.mark.parametrize(
    ("action", "app_id", "has_host"),
    [
        ("HC", 43, True),
        ("Un-HC", 43, True),
        ("View Preblast", 43, True),
        ("View Preblast", None, True),
        pytest.param("View Preblast", 43, False, id="no-host-workspace"),
    ],
)
def test_home_redraw_uses_the_posting_workspaces_app_for_the_preblast(
    action, app_id, has_host, brook_event, monkeypatch
):
    from application.event_instance import EventInstanceData
    from features.calendar import event_preblast

    if not has_host:
        brook_event.settings = None
    event = EventInstanceData(id=7, org_id=20, org_parent_id=200, preblast_ts=1700000000.0001, preblast="Ride")
    home._build_event_instance_service.return_value.get_by_id.return_value = event
    monkeypatch.setattr(home, "build_preblast_info", event_preblast.build_preblast_info)
    monkeypatch.setattr(event_preblast, "_build_event_instance_service", home._build_event_instance_service)
    client = MagicMock()
    roster = [AttendanceData(id=1, event_instance_id=7, user_id=43, attendance_type=Attendance_Type.q)]
    accounts = [SimpleNamespace(user_id=43, slack_id="UAPP")]
    if action == "HC":
        roster.append(AttendanceData(id=2, event_instance_id=7, user_id=42, f3_name="Rider"))
    elif action == "View Preblast":
        client.views_push.return_value = {"ok": True, "view": {"id": "V_PREBLAST"}}
        roster.extend(AttendanceData(id=i, event_instance_id=7, user_id=i) for i in range(44, 48))
        accounts = [SimpleNamespace(user_id=i, slack_id=f"UVIEW{i}") for i in range(43, 48)]
    with (
        patch.object(event_preblast, "_build_attendance_service") as attendance,
        patch("f3_data_models.utils.DbManager.find_records", return_value=accounts) as mentions,
        patch("utilities.slack_tokens.refresh.session_scope") as sessions,
    ):
        attendance.return_value.get_planned_for_event_instance.return_value = roster
        query = sessions.return_value.__enter__.return_value.execute
        query.return_value.one_or_none.return_value = ("UAPP", app_id)
        home.handle_home_event(
            _home_event_body(action), client, MagicMock(), {}, SimpleNamespace(org_id=1, team_id="T_TEST")
        )

    if action == "View Preblast":
        view = client.views_update.call_args.kwargs["view"]
        lines = view["blocks"][0]["text"]["text"].splitlines()
        assert "slack_users.slack_team_id = 'T_TEST'" in _compiled_filters(mentions)
        assert "*Q:* <@UVIEW43>" in lines
        exclude_app = has_host and app_id is not None
        assert ("*HC Count:* 4" if exclude_app else "*HC Count:* 5") in lines
        humans = "<@UVIEW44> <@UVIEW45> <@UVIEW46> <@UVIEW47>"
        assert (f"*HCs:* {humans}" if exclude_app else f"*HCs:* <@UVIEW43> {humans}") in lines
        assert "submit" not in view
        assert _attendance_writes() == []
    else:
        sent = brook_event.target_client.chat_update.call_args.kwargs
        lines = sent["blocks"][0]["text"]["text"].splitlines()
        assert "*Q:* <@UAPP>" in lines
        assert ("*HC Count:* 1" if action == "HC" else "*HC Count:* 0") in lines
        assert ("*HCs:* @Rider" if action == "HC" else "*HCs:* None") in lines
        assert sent["metadata"]["event_payload"]["qs"] == [43]
        assert sent["metadata"]["event_payload"]["attendees"] == ([42] if action == "HC" else [])
    if not has_host:
        query.assert_not_called()
        return
    query.assert_called_once()
    lookup = query.call_args.args[0]
    assert set(lookup.selected_columns.keys()) == {"bot_user_id", "user_id"}
    sql = str(lookup.compile(compile_kwargs={"literal_binds": True}))
    assert "slack_spaces.team_id = 'T_200'" in sql
    assert "slack_users.slack_team_id = 'T_200'" in sql
    assert "slack_users.slack_id = slack_spaces.bot_user_id" in sql
    assert "slack_spaces.bot_token != ''" in sql


def test_an_hc_on_another_regions_event_saved_despite_a_lost_response_updates_its_preblast(brook_event):
    _hc_saved_but_its_response_lost()

    home.handle_home_event(
        _home_event_body("HC"), MagicMock(), MagicMock(), {}, SimpleNamespace(org_id=1, team_id="T_TEST")
    )

    home.build_home_form.assert_called_once()
    brook_event.target_client.chat_update.assert_called_once()
    assert home.post_hc_thread_reply.call_args.kwargs["is_hc"] is True


def test_un_hc_by_a_leader_of_another_regions_event_changes_and_announces_nothing(brook_event):
    # The API client keeps a Q's or Co-Q's record and returns it.
    home._build_attendance_service.return_value.remove_hc.return_value = SimpleNamespace(id=1)

    home.handle_home_event(_home_event_body("Un-HC"), MagicMock(), MagicMock(), {}, SimpleNamespace(org_id=1))

    brook_event.target_client.chat_update.assert_not_called()
    home.post_hc_thread_reply.assert_not_called()
    home.build_home_form.assert_called_once()


def test_another_regions_hc_thread_mentions_the_user_when_they_are_in_that_workspace(brook_event):
    brook_event.database.find_first_record.return_value = SimpleNamespace(slack_id="U_THERE")

    home.handle_home_event(_home_event_body("Un-HC"), MagicMock(), MagicMock(), {}, SimpleNamespace(org_id=1))

    home._build_attendance_service.return_value.remove_hc.assert_called_once_with(7, 42)
    assert home.post_hc_thread_reply.call_args.kwargs == {
        "is_hc": False,
        "event_instance_id": 7,
        "user_label": "<@U_THERE>",
    }


@pytest.mark.parametrize("action", ["Assign Q", "Close Event", "Reopen Event"])
def test_admin_actions_on_another_regions_event_are_refused(brook_event, action):
    client = MagicMock()

    home.handle_home_event(_home_event_body(action), client, MagicMock(), {}, SimpleNamespace(org_id=1))

    assert _attendance_writes() == []
    brook_event.database.create_record.assert_not_called()
    brook_event.database.update_record.assert_not_called()
    brook_event.database.delete_records.assert_not_called()
    client.views_push.assert_not_called()
    home.build_home_form.assert_not_called()
    brook_event.target_client.chat_update.assert_not_called()


def test_take_q_on_another_regions_event_is_refused_when_that_region_turned_it_off(brook_event):
    brook_event.settings = _brook_settings(downrange_allow_take_q=False)
    client = MagicMock()

    home.handle_home_event(_home_event_body("Take Q"), client, MagicMock(), {}, SimpleNamespace(org_id=1))

    assert _attendance_writes() == []
    brook_event.target_client.chat_update.assert_not_called()
    notice = client.views_push.call_args.kwargs["view"]
    assert "in its own Slack" in json.dumps(notice["blocks"])
    home.build_home_form.assert_called_once()


def test_take_q_on_another_regions_event_follows_the_saved_setting_over_this_instances_cache(brook_event, monkeypatch):
    # Saved as "Not allowed" through another instance; this instance still caches "Allowed".
    saved = _brook_settings(downrange_allow_take_q=False)
    monkeypatch.setattr(
        home, "get_target_settings", lambda org_id, stored=False: saved if stored else brook_event.settings
    )
    logger = MagicMock()

    home.handle_home_event(_home_event_body("Take Q"), MagicMock(), logger, {}, SimpleNamespace(org_id=1))

    assert _attendance_writes() == []
    assert "event instance 7" in logger.warning.call_args.args[0]


@pytest.mark.parametrize("action", ["HC", "Take Q", "View Preblast"])
def test_actions_on_another_regions_private_or_inactive_event_are_refused(brook_event, monkeypatch, action):
    monkeypatch.setattr(home, "is_event_open_to_other_regions", lambda _event_id: False)
    client = MagicMock()
    logger = MagicMock()

    home.handle_home_event(_home_event_body(action), client, logger, {}, SimpleNamespace(org_id=1))

    assert _attendance_writes() == []
    brook_event.build_preblast_info.assert_not_called()
    client.views_push.assert_not_called()
    # Redrawn, so the stale row disappears.
    home.build_home_form.assert_called_once()
    assert logger.warning.call_args.args[0] == (
        "Calendar Home refused an action on event instance 7: private or inactive"
    )


def test_event_closed_on_another_regions_event_does_nothing_quietly(brook_event):
    logger = MagicMock()

    home.handle_home_event(_home_event_body("Event Closed"), MagicMock(), logger, {}, SimpleNamespace(org_id=1))

    logger.warning.assert_not_called()
    assert _attendance_writes() == []


def test_hc_on_another_regions_event_is_kept_when_that_workspace_rejects_the_update(brook_event):
    brook_event.target_client.chat_update.side_effect = RuntimeError("not_in_channel")
    brook_event.target_client.chat_postMessage.side_effect = RuntimeError("not_in_channel")
    logger = MagicMock()

    home.handle_home_event(_home_event_body("HC"), MagicMock(), logger, {}, SimpleNamespace(org_id=1))

    home._build_attendance_service.return_value.add_hc.assert_called_once_with(7, 42, acting_user_id=42)
    home.build_home_form.assert_called_once()
    assert "event instance 7 in the workspace of region 200" in logger.error.call_args.args[0]


def test_take_q_on_another_regions_event_already_taken_by_someone_else_is_refused(brook_event, monkeypatch):
    monkeypatch.setattr(home, "has_other_planned_q", lambda event_id, user_id: (event_id, user_id) == (7, 42))
    client = MagicMock()

    home.handle_home_event(_home_event_body("Take Q"), client, MagicMock(), {}, SimpleNamespace(org_id=1))

    assert _attendance_writes() == []
    brook_event.target_client.chat_update.assert_not_called()
    assert "already taken" in json.dumps(client.views_push.call_args.kwargs["view"]["blocks"])
    home.build_home_form.assert_called_once()


def test_take_q_on_another_regions_event_refused_by_the_one_planned_q_index_is_refused(brook_event):
    # The pre-check found no other Q, but one was saved before this write.
    home._build_attendance_service.return_value.take_q.side_effect = F3ApiError(409, "Event already has a Q assigned")
    client = MagicMock()

    home.handle_home_event(_home_event_body("Take Q"), client, MagicMock(), {}, SimpleNamespace(org_id=1))

    brook_event.target_client.chat_update.assert_not_called()
    brook_event.build_preblast_info.assert_not_called()
    assert "already taken" in json.dumps(client.views_push.call_args.kwargs["view"]["blocks"])
    home.build_home_form.assert_called_once()


def test_hc_on_another_regions_event_posts_no_copy_when_its_preblast_cant_be_updated(brook_event):
    brook_event.target_client.chat_update.side_effect = RuntimeError("message_not_found")
    logger = MagicMock()

    home.handle_home_event(_home_event_body("HC"), MagicMock(), logger, {}, SimpleNamespace(org_id=1))

    home._build_attendance_service.return_value.add_hc.assert_called_once()
    brook_event.target_client.chat_postMessage.assert_not_called()
    home.post_hc_thread_reply.assert_not_called()
    assert logger.error.call_args.args[0] == (
        "Error updating the preblast of event instance 7 in the workspace of region 200: message_not_found"
    )


def test_hc_announcement_goes_to_the_replacement_post_when_the_old_one_is_gone(brook_event):
    client = MagicMock()
    client.chat_update.side_effect = SlackApiError("message_not_found", {"error": "message_not_found"})
    client.chat_postMessage.return_value = {"ok": True, "channel": "C_NEW", "ts": "1800000000.000100"}
    settings = _brook_settings()

    home._update_preblast_post(
        client, MagicMock(), settings, brook_event.preblast_info, 7, "U_ACTOR", True, user_label=None
    )

    client.chat_postMessage.assert_called_once()
    assert home.post_hc_thread_reply.call_args.args[3:5] == ("C_NEW", "1800000000.000100")


def test_replacement_post_is_saved_as_the_events_preblast(brook_event, monkeypatch):
    service = MagicMock()
    service.persist_posted_preblast.return_value.previous_preblast_ts = None
    monkeypatch.setattr(home, "_build_preblast_service", lambda: service)
    client = MagicMock()
    client.chat_update.side_effect = SlackApiError("message_not_found", {"error": "message_not_found"})
    client.chat_postMessage.return_value = {"ok": True, "channel": "C_NEW", "ts": "1800000000.000100"}

    home._update_preblast_post(
        client, MagicMock(), _brook_settings(), brook_event.preblast_info, 7, "U_ACTOR", True, user_label=None
    )

    service.persist_posted_preblast.assert_called_once_with(
        instance_id=7,
        preblast_ts=1800000000.0001,
        channel_id="C_NEW",
        expected=(1700000000.0001, None),
    )


def test_hc_reply_still_goes_to_the_replacement_post_when_saving_it_fails(brook_event, monkeypatch):
    service = MagicMock()
    service.persist_posted_preblast.side_effect = RuntimeError("api down")
    monkeypatch.setattr(home, "_build_preblast_service", lambda: service)
    client = MagicMock()
    client.chat_update.side_effect = SlackApiError("message_not_found", {"error": "message_not_found"})
    client.chat_postMessage.return_value = {"ok": True, "channel": "C_NEW", "ts": "1800000000.000100"}
    logger = MagicMock()

    home._update_preblast_post(
        client, logger, _brook_settings(), brook_event.preblast_info, 7, "U_ACTOR", True, user_label=None
    )

    assert home.post_hc_thread_reply.call_args.args[3:5] == ("C_NEW", "1800000000.000100")
    fields = logger.log.call_args.kwargs["extra"]["json_fields"]
    assert fields["event_instance_id"] == 7 and fields["error_type"] == "RuntimeError"
    assert "api down" not in str(logger.log.call_args)
    notice = client.chat_postEphemeral.call_args.kwargs
    assert (notice["channel"], notice["user"]) == ("C_NEW", "U_ACTOR")
    assert "couldn't be linked to the event" in notice["text"]


def test_hc_reply_still_goes_out_when_the_not_saved_notice_fails(brook_event, monkeypatch):
    service = MagicMock()
    service.persist_posted_preblast.side_effect = RuntimeError("api down")
    monkeypatch.setattr(home, "_build_preblast_service", lambda: service)
    client = MagicMock()
    client.chat_update.side_effect = SlackApiError("message_not_found", {"error": "message_not_found"})
    client.chat_postMessage.return_value = {"ok": True, "channel": "C_NEW", "ts": "1800000000.000100"}
    client.chat_postEphemeral.side_effect = RuntimeError("user_not_in_channel")

    home._update_preblast_post(
        client, MagicMock(), _brook_settings(), brook_event.preblast_info, 7, "U_ACTOR", True, user_label=None
    )

    assert home.post_hc_thread_reply.call_args.args[3:5] == ("C_NEW", "1800000000.000100")


def test_replacement_post_is_not_saved_when_the_update_works(brook_event, monkeypatch):
    service = MagicMock()
    service.persist_posted_preblast.return_value.previous_preblast_ts = None
    monkeypatch.setattr(home, "_build_preblast_service", lambda: service)

    home._update_preblast_post(
        MagicMock(), MagicMock(), _brook_settings(), brook_event.preblast_info, 7, "U_ACTOR", True, user_label=None
    )

    service.persist_posted_preblast.assert_not_called()


def test_take_q_on_this_regions_event_already_taken_by_someone_else_is_refused(brook_event, monkeypatch):
    monkeypatch.setattr(home, "get_event_region_id", lambda _event_id: 1)
    monkeypatch.setattr(home, "has_other_planned_q", lambda event_id, user_id: (event_id, user_id) == (7, 42))
    client = MagicMock()

    home.handle_home_event(_home_event_body("Take Q"), client, MagicMock(), {}, SimpleNamespace(org_id=1))

    assert _attendance_writes() == []
    assert "already taken" in json.dumps(client.views_push.call_args.kwargs["view"]["blocks"])
    home.build_home_form.assert_called_once()


def test_take_q_on_another_regions_event_signs_the_user_up_as_q(brook_event):
    home.handle_home_event(_home_event_body("Take Q"), MagicMock(), MagicMock(), {}, SimpleNamespace(org_id=1))

    home._build_attendance_service.return_value.take_q.assert_called_once_with(7, 42)
    assert brook_event.target_client.chat_update.call_args.kwargs["channel"] == "C_T_200"
    home.post_hc_thread_reply.assert_not_called()


def test_edit_preblast_on_another_regions_event_opens_the_form_its_q_can_submit(brook_event):
    client = MagicMock()
    region_record = SimpleNamespace(org_id=1, team_id="T_TEST")
    body = _home_event_body("Edit Preblast")

    home.handle_home_event(body, client, MagicMock(), {}, region_record)

    home.open_other_region_preblast_form.assert_called_once_with(body, client, ANY, region_record, 7)
    home.build_event_preblast_form.assert_not_called()
    client.views_push.assert_not_called()
    assert _attendance_writes() == []


def test_edit_backblast_on_another_regions_event_opens_the_form_its_q_can_submit(brook_event, monkeypatch):
    monkeypatch.setattr(home, "build_backblast_form", MagicMock())
    client = MagicMock()
    region_record = SimpleNamespace(org_id=1, team_id="T_TEST")
    body = _home_event_body("Edit Backblast")

    home.handle_home_event(body, client, MagicMock(), {}, region_record)

    home.open_other_region_backblast_form.assert_called_once_with(body, client, ANY, region_record, 7)
    home.build_backblast_form.assert_not_called()
    client.views_push.assert_not_called()
    assert _attendance_writes() == []


def test_another_regions_preblast_opens_read_only_with_the_viewers_mentions(brook_event):
    action = "View Preblast"
    client = MagicMock()
    client.views_push.return_value = {"ok": True, "view": {"id": "V_PREBLAST"}}
    region_record = SimpleNamespace(org_id=1, team_id="T_TEST", preblast_moleskin_template={"home": "template"})
    brook_event.settings = _brook_settings(preblast_moleskin_template={"brook": "template"})
    brook_event.database.get.return_value = None

    home.handle_home_event(_home_event_body(action), client, MagicMock(), {}, region_record)

    home.build_event_preblast_form.assert_not_called()
    args = brook_event.build_preblast_info.call_args.args
    # Mentions resolve against the viewer's workspace; an unwritten preblast shows Brook's template, not the viewer's.
    assert (args[0], args[4].team_id, args[4].preblast_moleskin_template) == (None, "T_TEST", {"brook": "template"})
    assert region_record.preblast_moleskin_template == {"home": "template"}
    # The modal opens on a loading view before the preblast is fetched, then shows it.
    assert "Loading" in json.dumps(client.views_push.call_args.kwargs["view"]["blocks"])
    update = client.views_update.call_args.kwargs
    assert update["view_id"] == "V_PREBLAST"
    view = update["view"]
    assert view["blocks"][0] == PREBLAST_SUMMARY
    assert "another region" in json.dumps(view["blocks"][-1])
    assert "submit" not in view
    assert _attendance_writes() == []


def test_another_regions_preblast_shows_its_mentions_and_channel_links_as_text(brook_event):
    client = MagicMock()
    client.views_push.return_value = {"ok": True, "view": {"id": "V_PREBLAST"}}
    brook_event.preblast_info.event_record.org_name = "Brook AO"
    brook_event.preblast_info.preblast_blocks = [
        {"type": "section", "text": {"type": "mrkdwn", "text": "*Where:* <#C_BROOK> - Park"}},
        {
            "type": "rich_text",
            "elements": [
                {
                    "type": "rich_text_section",
                    "elements": [
                        {"type": "user", "user_id": "U_BROOK_Q"},
                        {"type": "user", "user_id": "U_UNKNOWN"},
                        {"type": "channel", "channel_id": "C_OTHER"},
                    ],
                }
            ],
        },
    ]
    brook_event.database.find_join_records2.return_value = [
        (SimpleNamespace(slack_id="U_BROOK_Q"), SimpleNamespace(f3_name="Pickle"))
    ]

    home.handle_home_event(_home_event_body("View Preblast"), client, MagicMock(), {}, SimpleNamespace(org_id=1))

    update = client.views_update.call_args.kwargs
    assert update["view_id"] == "V_PREBLAST"
    blocks = update["view"]["blocks"]
    assert blocks[0]["text"]["text"] == "*Where:* Brook AO - Park"
    assert blocks[1]["elements"][0]["elements"] == [
        {"type": "text", "text": "Pickle"},
        {"type": "text", "text": "a PAX"},
        {"type": "text", "text": "a channel in that region's Slack"},
    ]
    # Names are looked up among Brook's workspace members only.
    filters = brook_event.database.find_join_records2.call_args.args[2]
    assert "T_200" in str(filters[2].compile(compile_kwargs={"literal_binds": True}))


def test_another_regions_preblast_that_slack_rejects_leaves_no_loading_view(brook_event):
    client = MagicMock()
    client.views_push.return_value = {"ok": True, "view": {"id": "V_PREBLAST"}}
    client.views_update.side_effect = [SlackApiError("rejected", {"error": "invalid_blocks"}), {"ok": True}]

    home.handle_home_event(_home_event_body("View Preblast"), client, MagicMock(), {}, SimpleNamespace(org_id=1))

    last = client.views_update.call_args.kwargs
    assert last["view_id"] == "V_PREBLAST"
    assert "couldn't load" in json.dumps(last["view"]["blocks"])


def test_another_regions_preblast_that_fails_to_load_says_so(brook_event):
    client = MagicMock()
    client.views_push.return_value = {"ok": True, "view": {"id": "V_PREBLAST"}}
    brook_event.build_preblast_info.side_effect = RuntimeError("api down")
    logger = MagicMock()

    home.handle_home_event(_home_event_body("View Preblast"), client, logger, {}, SimpleNamespace(org_id=1))

    update = client.views_update.call_args.kwargs
    assert update["view_id"] == "V_PREBLAST"
    assert "couldn't load" in json.dumps(update["view"]["blocks"])
    assert "event instance 7" in logger.error.call_args.args[0]


def test_hc_on_an_event_in_a_region_not_on_slack_only_records_the_hc(brook_event):
    brook_event.settings = None
    logger = MagicMock()

    home.handle_home_event(_home_event_body("HC"), MagicMock(), logger, {}, SimpleNamespace(org_id=1))

    home._build_attendance_service.return_value.add_hc.assert_called_once()
    brook_event.build_preblast_info.assert_not_called()
    logger.error.assert_not_called()


def test_action_on_a_missing_event_does_nothing(brook_event, monkeypatch):
    monkeypatch.setattr(home, "get_event_region_id", lambda _event_id: None)
    client = MagicMock()

    home.handle_home_event(_home_event_body("HC"), client, MagicMock(), {}, SimpleNamespace(org_id=1))

    assert _attendance_writes() == []
    # Redrawn, so the stale row disappears.
    home.build_home_form.assert_called_once()


# Saved view: a member's default filters, stored per Slack workspace.

SAVED_VIEW = {
    actions.CALENDAR_HOME_AO_FILTER: ["ao:11"],
    actions.CALENDAR_HOME_EVENT_TYPE_FILTER: ["3"],
    actions.CALENDAR_HOME_Q_FILTER: [actions.FILTER_OPEN_Q],
}


def _top_row_actions(view) -> list[str]:
    return [e["action_id"] for e in view["blocks"][0]["elements"]]


def test_a_newly_opened_calendar_starts_from_the_saved_view():
    view, schedule_query = _render([], saved_view=SAVED_VIEW, update_view_id=None)

    schedule_query.saved_view_lookup.assert_called_once_with(SLACK_USER_PK)
    assert _summary(view) == "Showing: 1 AO · 1 event type · Open Q only"
    assert schedule_query.call_args.kwargs["open_q_only"] is True
    compiled = " ".join(str(f) for f in schedule_query.call_args.args[1])
    assert "event_types" in compiled
    # The filter inputs stay hidden; the saved view applies all the same.
    assert _filter_inputs(view) == []
    assert _filters_button(view)["text"]["text"] == ":gear: Filters (3 active)"
    assert json.loads(view["private_metadata"])["filters"] == SAVED_VIEW


def test_a_saved_view_ignores_a_stored_date_and_unknown_options():
    saved = {
        actions.CALENDAR_HOME_DATE_FILTER: "2099-09-07",
        actions.CALENDAR_HOME_Q_FILTER: ["not_an_option", actions.FILTER_SPECIAL_EVENTS],
        "unexpected-key": ["1"],
    }

    view, _ = _render([], saved_view=saved, update_view_id=None)

    assert _summary(view) == "Showing: Special events only"
    assert json.loads(view["private_metadata"])["filters"] == {
        actions.CALENDAR_HOME_Q_FILTER: [actions.FILTER_SPECIAL_EVENTS]
    }


def test_a_saved_view_drops_regions_and_selections_no_longer_in_scope(monkeypatch):
    saved = {
        actions.CALENDAR_HOME_REGION_SEARCH: ["900"],
        actions.CALENDAR_HOME_AO_FILTER: ["ao:11", "ao:12"],
        actions.CALENDAR_HOME_EVENT_TYPE_FILTER: ["3", "4"],
    }
    # Region 900 is inactive, so get_active_regions leaves it out; AO 12 and event type 4 were deactivated.
    monkeypatch.setattr(home, "selections_in_scope", lambda _scope, aos, locations, types, *_g: ([11], locations, [3]))

    view, schedule_query = _render([], saved_view=saved, update_view_id=None)

    assert _summary(view) == "Showing: 1 AO · 1 event type"
    assert json.loads(view["private_metadata"])["filters"] == {
        actions.CALENDAR_HOME_AO_FILTER: ["ao:11"],
        actions.CALENDAR_HOME_EVENT_TYPE_FILTER: ["3"],
    }
    schedule_query.save_view.assert_not_called()
    # The view is fingerprinted as it applies now, so the dropped ids don't make it look changed.
    assert _top_row_actions(view)[2:] == [actions.CALENDAR_HOME_RESET_VIEW]


def _no_type_in_scope(_scope, aos, locations, _types, *_grouped):
    """`selections_in_scope` when it drops every selected event type."""
    return aos, locations, []


def test_a_saved_view_whose_types_are_all_dropped_shows_every_type(monkeypatch):
    monkeypatch.setattr(home, "selections_in_scope", _no_type_in_scope)

    view, schedule_query = _render([], saved_view={actions.CALENDAR_HOME_EVENT_TYPE_FILTER: ["4"]}, update_view_id=None)

    assert _summary(view) == "Showing: all upcoming events"
    assert not any("event_instances_x_event_types" in str(f) for f in schedule_query.call_args.args[1])
    assert json.loads(view["private_metadata"])["filters"] == {}


def test_a_dropped_type_selected_on_screen_is_not_an_initial_option(monkeypatch):
    monkeypatch.setattr(home, "selections_in_scope", _no_type_in_scope)
    body = _filter_body(
        {actions.CALENDAR_HOME_EVENT_TYPE_FILTER: ["4"]}, action_id=actions.CALENDAR_HOME_EVENT_TYPE_FILTER
    )

    view, schedule_query = _render([], body, records={EventType: [SimpleNamespace(id=3, name="Ruck")]})

    type_input = next(b for b in view["blocks"] if b.get("block_id") == actions.CALENDAR_HOME_EVENT_TYPE_FILTER)
    assert [o["value"] for o in type_input["element"]["options"]] == ["3"]
    assert "initial_options" not in type_input["element"]
    assert not any("event_instances_x_event_types" in str(f) for f in schedule_query.call_args.args[1])


def test_a_redraw_inside_an_open_calendar_keeps_its_own_filters():
    metadata = json.dumps({"filters_open": False, "filters": {}, "offset": 0})
    body = _filter_body({}, action_id=actions.CALENDAR_HOME_SHOW_MORE, value="5", private_metadata=metadata)

    view, schedule_query = _render(_busy_schedule(5), body, saved_view=SAVED_VIEW)

    schedule_query.saved_view_lookup.assert_not_called()
    assert _summary(view) == "Showing: all upcoming events"


def _calendar_body(action_id: str, filters: dict, *, saved_view_digest: str | None = None, offset: int = 0) -> dict:
    """A button press inside an open Calendar Home whose hidden filters are `filters`."""
    metadata = {"filters": filters, "filters_open": False, "offset": offset}
    if saved_view_digest:
        metadata[home.SAVED_VIEW_DIGEST_KEY] = saved_view_digest
    return _filter_body({}, action_id=action_id, private_metadata=json.dumps(metadata))


def _notes(view) -> list[str]:
    """The lines between the summary and the legend."""
    return view["blocks"][_legend_index(view)]["elements"][0]["text"].split("\n")[1:-1]


def test_no_saved_view_buttons_without_filters_or_a_saved_view():
    view, _ = _render([], _calendar_body(actions.CALENDAR_HOME_SHOW_FIRST, {}))

    assert _top_row_actions(view) == [actions.OPEN_CALENDAR_IMAGE_BUTTON, actions.CALENDAR_HOME_FILTERS]


def test_active_filters_offer_save_view():
    view, _ = _render([], _calendar_body(actions.CALENDAR_HOME_SHOW_FIRST, SAVED_VIEW))

    assert _top_row_actions(view) == [
        actions.OPEN_CALENDAR_IMAGE_BUTTON,
        actions.CALENDAR_HOME_FILTERS,
        actions.CALENDAR_HOME_SAVE_VIEW,
    ]
    assert view["blocks"][0]["elements"][2]["text"]["text"] == ":pushpin: Save view"


def test_opened_on_the_saved_view_offers_only_reset():
    view, _ = _render([], saved_view=SAVED_VIEW, update_view_id=None)

    assert _top_row_actions(view) == [
        actions.OPEN_CALENDAR_IMAGE_BUTTON,
        actions.CALENDAR_HOME_FILTERS,
        actions.CALENDAR_HOME_RESET_VIEW,
    ]
    assert view["blocks"][0]["elements"][2]["text"]["text"] == ":leftwards_arrow_with_hook: Reset to default"


def test_changing_a_filter_away_from_the_saved_view_offers_save_again():
    opened, _ = _render([], saved_view=SAVED_VIEW, update_view_id=None)
    body = _filter_body(
        {actions.CALENDAR_HOME_Q_FILTER: [actions.FILTER_MY_EVENTS]},
        action_id=actions.CALENDAR_HOME_Q_FILTER,
        private_metadata=opened["private_metadata"],
    )

    view, _ = _render([], body)

    assert _top_row_actions(view)[2:] == [actions.CALENDAR_HOME_SAVE_VIEW, actions.CALENDAR_HOME_RESET_VIEW]


def test_save_view_stores_the_filters_without_the_start_date():
    filters = {**SAVED_VIEW, actions.CALENDAR_HOME_DATE_FILTER: "2099-09-07"}

    view, schedule_query = _render([], _calendar_body(actions.CALENDAR_HOME_SAVE_VIEW, filters))

    schedule_query.save_view.assert_called_once_with(SLACK_USER_PK, SAVED_VIEW)
    assert _notes(view) == [":white_check_mark: Saved as your default view."]
    # Saved, so Save view gives way to Reset to default, and the date still applies to this calendar.
    assert _top_row_actions(view)[2:] == [actions.CALENDAR_HOME_RESET_VIEW]
    assert _summary(view) == "Showing: 1 AO · 1 event type · Open Q only · from Mon, Sep 07"


def test_save_view_is_remembered_across_redraws():
    saved, _ = _render([], _calendar_body(actions.CALENDAR_HOME_SAVE_VIEW, SAVED_VIEW))
    body = _filter_body({}, action_id=actions.CALENDAR_HOME_SHOW_FIRST, private_metadata=saved["private_metadata"])

    view, _ = _render([], body)

    assert _top_row_actions(view)[2:] == [actions.CALENDAR_HOME_RESET_VIEW]
    assert _notes(view) == []


def test_a_failed_save_says_so_and_offers_save_again():
    view, schedule_query = _render([], _calendar_body(actions.CALENDAR_HOME_SAVE_VIEW, SAVED_VIEW), write_ok=False)

    schedule_query.save_view.assert_called_once()
    assert _notes(view) == [":warning: Couldn't save your view. Try again."]
    assert _top_row_actions(view)[2:] == [actions.CALENDAR_HOME_SAVE_VIEW]


def test_a_save_that_raises_says_so():
    with patch("features.calendar.home.save_calendar_home_view", side_effect=RuntimeError("db down")):
        client = MagicMock()
        client.views_update.return_value = {"ok": True}
        with (
            patch("features.calendar.home.get_user", return_value=SimpleNamespace(id=SLACK_USER_PK, user_id=1)),
            patch("features.calendar.home.get_admin_users", return_value=[]),
            patch("features.calendar.home.get_aoq_users", return_value=[]),
            patch("features.calendar.home.DbManager.find_records", return_value=[]),
            patch("features.calendar.home.DbManager.find_join_records2", return_value=[]),
            patch("features.calendar.home.home_schedule_query", return_value=[]),
        ):
            build_home_form(
                body=_calendar_body(actions.CALENDAR_HOME_SAVE_VIEW, SAVED_VIEW),
                client=client,
                logger=MagicMock(),
                context={},
                region_record=SimpleNamespace(org_id=25273, team_id="T_TEST", calendar_group_by_option="ao"),
            )

    assert _notes(client.views_update.call_args.kwargs["view"]) == [":warning: Couldn't save your view. Try again."]


def test_reset_clears_the_saved_view_and_the_filters_and_returns_to_the_first_page():
    body = _calendar_body(actions.CALENDAR_HOME_RESET_VIEW, SAVED_VIEW, saved_view_digest="abc", offset=37)

    view, schedule_query = _render([], body)

    schedule_query.clear_view.assert_called_once_with(SLACK_USER_PK)
    assert _summary(view) == "Showing: all upcoming events"
    assert _notes(view) == [":leftwards_arrow_with_hook: Your default view is cleared."]
    assert _top_row_actions(view) == [actions.OPEN_CALENDAR_IMAGE_BUTTON, actions.CALENDAR_HOME_FILTERS]
    assert schedule_query.call_args.kwargs["offset"] == 0
    metadata = json.loads(view["private_metadata"])
    assert metadata["filters"] == {}
    assert home.SAVED_VIEW_DIGEST_KEY not in metadata


def test_a_failed_reset_keeps_the_saved_view_the_filters_and_the_page():
    body = _calendar_body(actions.CALENDAR_HOME_RESET_VIEW, SAVED_VIEW, saved_view_digest="abc", offset=37)

    view, schedule_query = _render([], body, write_ok=False)

    assert schedule_query.call_args.kwargs["offset"] == 37

    assert _notes(view) == [":warning: Couldn't reset your view. Try again."]
    assert _summary(view) == "Showing: 1 AO · 1 event type · Open Q only"
    assert actions.CALENDAR_HOME_RESET_VIEW in _top_row_actions(view)


def test_a_stacked_modal_hands_back_the_saved_view_fingerprint():
    body = _home_body("Close Event", filters_open=False)
    body["actions"][0]["action_id"] = "home_7"
    metadata = json.loads(body["view"]["private_metadata"])
    body["view"]["private_metadata"] = json.dumps({**metadata, home.SAVED_VIEW_DIGEST_KEY: "abc"})
    client = MagicMock()

    with patch("features.calendar.home.get_user", return_value=SimpleNamespace(id=SLACK_USER_PK, user_id=1)):
        home.handle_home_event(body, client, MagicMock(), {}, SimpleNamespace(org_id=1, team_id="T_TEST"))

    home_state = json.loads(client.views_push.call_args.kwargs["view"]["private_metadata"])["home_state"]
    child_body = {
        "user": {"id": "U_TEST"},
        "view": {"id": "V_CHILD", "private_metadata": json.dumps({"home_state": home_state}), "state": {"values": {}}},
    }
    view, schedule_query = _render([], child_body, update_view_id="V_TEST", saved_view=SAVED_VIEW)

    schedule_query.saved_view_lookup.assert_not_called()
    assert actions.CALENDAR_HOME_RESET_VIEW in _top_row_actions(view)


def test_reset_with_the_filter_inputs_open_hides_them():
    """Slack keeps what was entered in an input block redrawn under the same block id, so the cleared filters are
    hidden rather than redrawn with their old selections still showing."""
    body = _filter_body(
        {actions.CALENDAR_HOME_Q_FILTER: [actions.FILTER_OPEN_Q]},
        action_id=actions.CALENDAR_HOME_RESET_VIEW,
        private_metadata=json.dumps({"filters": SAVED_VIEW, "filters_open": True, "saved_view": "abc"}),
    )

    view, schedule_query = _render([], body)

    assert _filter_inputs(view) == []
    assert _filters_button(view)["text"]["text"] == ":gear: Filters"
    assert schedule_query.call_args.kwargs["open_q_only"] is False
    assert json.loads(view["private_metadata"])["filters_open"] is False


def test_save_view_with_no_filters_says_so():
    view, schedule_query = _render([], _calendar_body(actions.CALENDAR_HOME_SAVE_VIEW, {}))

    schedule_query.save_view.assert_not_called()
    assert _notes(view) == [":information_source: Set a filter to save a view."]


def test_an_unreadable_saved_view_opens_the_calendar_unfiltered():
    with patch("features.calendar.home.get_calendar_home_view", side_effect=RuntimeError("db down")):
        client = MagicMock()
        client.views_update.return_value = {"ok": True}
        with (
            patch("features.calendar.home.get_user", return_value=SimpleNamespace(id=SLACK_USER_PK, user_id=1)),
            patch("features.calendar.home.get_admin_users", return_value=[]),
            patch("features.calendar.home.get_aoq_users", return_value=[]),
            patch("features.calendar.home.DbManager.find_records", return_value=[]),
            patch("features.calendar.home.DbManager.find_join_records2", return_value=[]),
            patch("features.calendar.home.home_schedule_query", return_value=[]),
        ):
            build_home_form(
                body={"user": {"id": "U_TEST"}, "trigger_id": "TRIGGER"},
                client=client,
                logger=MagicMock(),
                context={},
                region_record=SimpleNamespace(org_id=25273, team_id="T_TEST", calendar_group_by_option="ao"),
                update_view_id="V_TEST",
            )

    view = client.views_update.call_args.kwargs["view"]
    assert _summary(view) == "Showing: all upcoming events"
    assert _top_row_actions(view) == [actions.OPEN_CALENDAR_IMAGE_BUTTON, actions.CALENDAR_HOME_FILTERS]
    assert home.SAVED_VIEW_DIGEST_KEY not in json.loads(view["private_metadata"])


def test_a_saved_nearby_region_no_longer_nearby_shows_under_other_regions():
    saved = {actions.CALENDAR_HOME_NEARBY_REGIONS: ["300"]}
    body = _calendar_body(actions.CALENDAR_HOME_FILTERS, saved, saved_view_digest=home._view_digest(saved))

    # Cedar is still active but no longer offered as nearby.
    view, schedule_query = _render([], body, nearby=[], regions=[CEDAR])

    assert actions.CALENDAR_HOME_NEARBY_REGIONS not in [b.get("block_id") for b in view["blocks"]]
    search = next(b for b in view["blocks"] if b.get("block_id") == actions.CALENDAR_HOME_REGION_SEARCH)
    assert [o["value"] for o in search["element"]["initial_options"]] == ["300"]
    assert json.loads(view["private_metadata"])["filters"][actions.CALENDAR_HOME_REGION_SEARCH] == ["300"]
    assert _events_at_or_under("25273, 300") in _compiled_filters(schedule_query)
    # Moving the region doesn't make the view look changed, now or on a later redraw that sees it as searched for.
    assert _top_row_actions(view)[2:] == [actions.CALENDAR_HOME_RESET_VIEW]
    metadata = {**json.loads(view["private_metadata"]), "filters_open": False}
    again = _filter_body({}, action_id=actions.CALENDAR_HOME_SHOW_FIRST, private_metadata=json.dumps(metadata))
    view, _ = _render([], again, nearby=[], regions=[CEDAR])
    assert _top_row_actions(view)[2:] == [actions.CALENDAR_HOME_RESET_VIEW]


def test_a_moved_nearby_region_joins_the_regions_already_searched_for():
    saved = {actions.CALENDAR_HOME_NEARBY_REGIONS: ["300"], actions.CALENDAR_HOME_REGION_SEARCH: ["200"]}
    body = _calendar_body(actions.CALENDAR_HOME_FILTERS, saved, saved_view_digest=home._view_digest(saved))

    view, _ = _render([], body, nearby=[], regions=[BROOK, CEDAR])

    search = next(b for b in view["blocks"] if b.get("block_id") == actions.CALENDAR_HOME_REGION_SEARCH)
    assert [o["value"] for o in search["element"]["initial_options"]] == ["200", "300"]
    assert json.loads(view["private_metadata"])["filters"][actions.CALENDAR_HOME_REGION_SEARCH] == ["200", "300"]


REGION_VIEW = {actions.CALENDAR_HOME_NEARBY_REGIONS: ["300"], actions.CALENDAR_HOME_REGION_SEARCH: ["200"]}
CEDAR_NEARBY = [SimpleNamespace(org_id=300, name="Cedar", distance_miles=6.9)]


def test_save_view_stores_nearby_and_searched_regions():
    _, schedule_query = _render(
        [], _calendar_body(actions.CALENDAR_HOME_SAVE_VIEW, REGION_VIEW), nearby=CEDAR_NEARBY, regions=[BROOK, CEDAR]
    )

    schedule_query.save_view.assert_called_once_with(SLACK_USER_PK, REGION_VIEW)


def test_a_newly_opened_calendar_applies_saved_regions():
    view, schedule_query = _render(
        [], saved_view=REGION_VIEW, update_view_id=None, nearby=CEDAR_NEARBY, regions=[BROOK, CEDAR]
    )

    assert _events_at_or_under("25273, 200, 300") in _compiled_filters(schedule_query)
    assert _summary(view) == "Showing: 2 more regions"


DB_ERROR = RuntimeError("[parameters: ao:11 U_SECRET]")


def _assert_logs_only_the_row_id(logger):
    (message,), _ = logger.error.call_args
    assert str(SLACK_USER_PK) in message
    assert message.endswith(": RuntimeError")
    assert "ao:11" not in message and "U_SECRET" not in message


def test_a_failed_saved_view_read_logs_the_row_id_but_not_the_error_text(monkeypatch):
    monkeypatch.setattr(home, "get_calendar_home_view", MagicMock(side_effect=DB_ERROR))
    logger = MagicMock()

    assert home._load_saved_view(SLACK_USER_PK, logger) is None

    _assert_logs_only_the_row_id(logger)


def test_a_failed_saved_view_write_logs_the_row_id_but_not_the_error_text():
    logger = MagicMock()

    assert home._write_saved_view(MagicMock(side_effect=DB_ERROR), SLACK_USER_PK, logger, SAVED_VIEW) is False

    _assert_logs_only_the_row_id(logger)


def test_a_settings_lookup_that_fails_after_an_action_is_logged_not_raised(brook_event, monkeypatch):
    def fail(*_a, **_k):
        raise RuntimeError("db down")

    monkeypatch.setattr(home, "get_target_settings", fail)
    logger = MagicMock()

    home.update_other_region_preblast_post(logger, {}, 7, 200, "U_ACTOR", 42, None)

    assert "event instance 7" in logger.error.call_args.args[0]
    brook_event.target_client.chat_update.assert_not_called()


def _open_calendar_images(
    monkeypatch, image_names, special_events="1. *Convergence* - Saturday, June 06 - 0600 @ Home AO\n"
):
    """Open Calendar Images for a region with these week images, all reachable; return the Slack client."""
    region_record = SimpleNamespace(
        org_id=1, team_id="T_TEST", calendar_weeks_shown=1, calendar_config_special_days_out=None, **image_names
    )
    client = MagicMock()
    client.views_push.return_value = {"view": {"id": "V_IMAGES"}}

    def lookup(_settings):
        # Slack's trigger is spent first, so a slow lookup can't expire it.
        client.views_push.assert_called_once()
        return special_events

    text_lookup = MagicMock(side_effect=lookup)
    monkeypatch.setattr(home, "special_events_text", text_lookup)
    monkeypatch.setattr(home.requests, "head", lambda *_a, **_k: SimpleNamespace(status_code=200))
    monkeypatch.setattr(home.storage, "public_url", lambda _bucket, name: f"https://images.example/{name}")
    monkeypatch.setattr(orm.storage, "is_publicly_reachable", lambda _url: True)

    home.build_calendar_image_form({"trigger_id": "TRIGGER"}, client, MagicMock(), {}, region_record)

    text_lookup.assert_called_once()
    assert text_lookup.call_args.args[0]["org_id"] == 1
    return client


def _calendar_images_view(monkeypatch, image_names, **kwargs):
    """The Calendar Images view as the reader ends up seeing it."""
    client = _open_calendar_images(monkeypatch, image_names, **kwargs)
    if client.views_update.called:
        assert client.views_update.call_args.kwargs["view_id"] == "V_IMAGES"
        return client.views_update.call_args.kwargs["view"]
    return client.views_push.call_args.kwargs["view"]


def _action_ids(view):
    return [element["action_id"] for b in view["blocks"] if b["type"] == "actions" for element in b["elements"]]


def test_calendar_images_show_the_channel_posts_special_events_and_nearby_button(monkeypatch):
    view = _calendar_images_view(monkeypatch, {"calendar_image_current": "1-current.png"})

    assert [b["type"] for b in view["blocks"]] == ["image", "actions", "header", "section"]
    assert view["blocks"][0]["image_url"] == "https://images.example/1-current.png"
    assert _action_ids(view) == [actions.NEARBY_EVENTS_OPEN]
    assert actions.OPEN_CALENDAR_BUTTON not in json.dumps(view)
    assert view["blocks"][2]["text"]["text"] == ":tada: Special Events:"
    assert "*Convergence*" in view["blocks"][3]["text"]["text"]


def test_calendar_images_open_before_the_special_events_are_looked_up(monkeypatch):
    client = _open_calendar_images(monkeypatch, {"calendar_image_current": "1-current.png"})

    # The trigger is used before the lookup, which can be slow; the events follow in an update.
    pushed = client.views_push.call_args.kwargs
    assert pushed["trigger_id"] == "TRIGGER"
    assert [b["type"] for b in pushed["view"]["blocks"]] == ["image", "actions"]


def test_calendar_images_without_images_still_offer_special_events(monkeypatch):
    view = _calendar_images_view(monkeypatch, {})

    assert "No calendar images available" in view["blocks"][0]["text"]["text"]
    assert _action_ids(view) == [actions.NEARBY_EVENTS_OPEN]
    assert "*Convergence*" in view["blocks"][-1]["text"]["text"]


def test_calendar_images_leave_out_an_empty_special_events_list(monkeypatch):
    client = _open_calendar_images(monkeypatch, {"calendar_image_current": "1-current.png"}, special_events="")

    assert [b["type"] for b in client.views_push.call_args.kwargs["view"]["blocks"]] == ["image", "actions"]
    client.views_update.assert_not_called()


def test_a_long_special_events_list_is_split_into_sections_slack_accepts(monkeypatch):
    lines = [f"{i}. *{'Convergence ' * 30}* - <slack://channel?team=T&id=C&ts=1.0|Click here>\n" for i in range(1, 11)]
    view = _calendar_images_view(
        monkeypatch, {"calendar_image_current": "1-current.png"}, special_events="".join(lines)
    )

    sections = [b["text"]["text"] for b in view["blocks"][3:]]
    assert len(sections) > 1
    assert all(len(text) <= 3000 for text in sections)
    # Each section ends on a whole line, so no link is cut in two.
    assert "".join(sections) == "".join(lines)


def test_calendar_images_still_open_when_the_special_events_lookup_fails(monkeypatch):
    def broken_lookup(*_a, **_k):
        raise RuntimeError("database unavailable")

    monkeypatch.setattr(home.requests, "head", lambda *_a, **_k: SimpleNamespace(status_code=200))
    monkeypatch.setattr(home.storage, "public_url", lambda _bucket, name: f"https://images.example/{name}")
    monkeypatch.setattr(orm.storage, "is_publicly_reachable", lambda _url: True)
    monkeypatch.setattr(home, "special_events_text", broken_lookup)
    region_record = SimpleNamespace(
        org_id=1, team_id="T_TEST", calendar_weeks_shown=1, calendar_image_current="1-current.png"
    )
    client = MagicMock()
    client.views_push.return_value = {"view": {"id": "V_IMAGES"}}
    logger = MagicMock()

    home.build_calendar_image_form({"trigger_id": "TRIGGER"}, client, logger, {}, region_record)

    view = client.views_push.call_args.kwargs["view"]
    assert [b["type"] for b in view["blocks"]] == ["image", "actions"]
    client.views_update.assert_not_called()
    assert (
        logger.log.call_args.kwargs["extra"]["json_fields"]["event"]
        == "slack.calendar_images.view_special_events_failed"
    )


def _images_then_failed_update(monkeypatch, slack_error):
    """Open Calendar Images and have Slack reject the update that adds the special events with `slack_error`."""
    monkeypatch.setattr(home.requests, "head", lambda *_a, **_k: SimpleNamespace(status_code=200))
    monkeypatch.setattr(home.storage, "public_url", lambda _bucket, name: f"https://images.example/{name}")
    monkeypatch.setattr(orm.storage, "is_publicly_reachable", lambda _url: True)
    monkeypatch.setattr(home, "special_events_text", lambda _settings: "1. *Convergence*\n")
    region_record = SimpleNamespace(org_id=1, team_id="T_TEST", calendar_weeks_shown=1, calendar_image_current="1.png")
    client = MagicMock()
    client.views_push.return_value = {"view": {"id": "V_IMAGES"}}
    client.views_update.side_effect = SlackApiError("update failed", {"ok": False, "error": slack_error})
    home.build_calendar_image_form({"trigger_id": "TRIGGER"}, client, MagicMock(), {}, region_record)


def test_a_failed_special_events_update_is_raised_for_the_dispatcher(monkeypatch):
    with pytest.raises(SlackApiError):
        _images_then_failed_update(monkeypatch, "invalid_blocks")


def test_calendar_images_closed_before_the_special_events_load_is_not_an_error(monkeypatch):
    # The reader closed the view before the update reached it.
    _images_then_failed_update(monkeypatch, "not_found")


@pytest.mark.parametrize("case", ["confirmed", "missing", "different_request"])
def test_home_joins_only_slack_confirmed_ao_after_repost(brook_event, monkeypatch, case):
    monkeypatch.setattr(
        "utilities.helper_functions.DbManager.find_first_record",
        MagicMock(return_value=SimpleNamespace(settings={"team_id": "T_200"})),
    )
    client = MagicMock()
    client.chat_update.side_effect = [RuntimeError("temporary"), {"ok": True}]
    client.chat_postMessage.return_value = {"ts": "1800000000.000100"}
    if case == "different_request":
        monkeypatch.setattr(home, "get_preblast_channel", lambda *_: "C_OTHER")
    if case != "missing":
        client.chat_postMessage.return_value["channel"] = "C_T_200"
    brook_event.preblast_info.event_record.org_meta = {"slack_channel_id": "C_T_200"}
    events = MagicMock()
    events.get_by_id.return_value = SimpleNamespace(id=7, org_meta={"slack_channel_id": "C_T_200"})
    monkeypatch.setattr("features.calendar.event_preblast._build_event_instance_service", lambda: events)
    saved = home._build_preblast_service.return_value.persist_posted_preblast.return_value
    saved.previous_preblast_channel = "C_T_200"
    client.conversations_info.return_value = {
        "channel": {
            "id": "C_T_200",
            "is_channel": True,
            "is_archived": False,
            "is_private": False,
            "is_shared": False,
            "is_ext_shared": False,
        }
    }
    client.conversations_history.side_effect = [
        SlackApiError("Not a member", {"error": "not_in_channel"}),
        {
            "messages": [
                {
                    "ts": "1700000000.000100",
                    "metadata": {"event_type": "preblast", "event_payload": {"event_instance_id": 7}},
                }
            ]
        },
    ]
    home._update_preblast_post(
        client,
        MagicMock(),
        _brook_settings(default_preblast_destination="ao_channel"),
        brook_event.preblast_info,
        7,
        "U_ACTOR",
        True,
    )
    if case == "confirmed":
        client.conversations_join.assert_called_once_with(channel="C_T_200")
        assert client.chat_update.call_args.kwargs["blocks"] == []
        assert "C_T_200&ts=1800000000.000100" in client.chat_update.call_args.kwargs["text"]
        client.chat_postEphemeral.assert_not_called()
    else:
        client.conversations_join.assert_not_called()
        client.chat_update.assert_called_once()
        assert "previous preblast" in client.chat_postEphemeral.call_args.kwargs["text"]


def test_home_retires_verified_previous_post_after_transient_failure(brook_event):
    client = MagicMock()
    client.chat_update.side_effect = [RuntimeError("temporary"), {"ok": True}]
    client.chat_postMessage.return_value = {"channel": "C_NEW", "ts": "1800000000.000100"}
    client.conversations_history.return_value = {
        "messages": [
            {
                "ts": "1700000000.000100",
                "metadata": {"event_type": "preblast", "event_payload": {"event_instance_id": 7}},
            }
        ]
    }
    home._update_preblast_post(
        client, MagicMock(), _brook_settings(), brook_event.preblast_info, 7, "U_ACTOR", True, user_label=None
    )
    assert client.chat_update.call_count == 2
    retired = client.chat_update.call_args.kwargs
    assert retired["ts"] == "1700000000.000100"
    assert retired["blocks"] == []
    assert "C_NEW&ts=1800000000.000100" in retired["text"]


@pytest.mark.parametrize("notice_fails", [False, True])
def test_failed_retirement_notice_does_not_interrupt_the_new_thread(brook_event, notice_fails):
    client = MagicMock()
    client.chat_update.side_effect = RuntimeError("temporary")
    client.chat_postMessage.side_effect = [{"channel": "C_NEW", "ts": "1800000000.000100"}, RuntimeError("DM disabled")]
    client.conversations_history.return_value = {"messages": []}
    if notice_fails:
        client.chat_postEphemeral.side_effect = RuntimeError("not a member")
    home._update_preblast_post(client, MagicMock(), _brook_settings(), brook_event.preblast_info, 7, "U_ACTOR", True)
    notice = client.chat_postEphemeral.call_args.kwargs
    assert (notice["channel"], notice["user"]) == ("C_NEW", "U_ACTOR")
    assert "previous preblast" in notice["text"]
    if notice_fails:
        assert client.chat_postMessage.call_args.kwargs == {"channel": "U_ACTOR", "text": notice["text"]}
    assert home.post_hc_thread_reply.call_args.args[3:5] == ("C_NEW", "1800000000.000100")


def test_home_repairs_a_late_update_and_announces_on_the_repost(brook_event, monkeypatch):
    client = MagicMock()
    fresh = SimpleNamespace(preblast_ts=1800000000.0001, meta={"preblast_post_channel_id": "C_NEW"})
    home._build_event_instance_service.return_value.get_by_id.return_value = fresh
    brook_event.build_preblast_info.side_effect = lambda *args: SimpleNamespace(
        event_record=fresh, attendance_records=[], preblast_blocks=[]
    )
    repair = MagicMock()
    monkeypatch.setattr(home, "reconcile_post", repair)
    home._update_preblast_post(client, MagicMock(), _brook_settings(), brook_event.preblast_info, 7, "U_ACTOR", True)
    assert repair.call_args.args[5] == "1700000000.000100"
    assert client.chat_update.call_args.kwargs["channel"] == "C_NEW"
    assert home.post_hc_thread_reply.call_args.args[3:5] == ("C_NEW", "1800000000.000100")


def test_home_warns_when_the_destination_check_fails(brook_event):
    client = MagicMock()
    home._build_event_instance_service.return_value.get_by_id.side_effect = TimeoutError()
    home._update_preblast_post(client, MagicMock(), _brook_settings(), brook_event.preblast_info, 7, "U_ACTOR", True)
    client.chat_update.assert_called_once()
    home.post_hc_thread_reply.assert_not_called()
    assert "saved" in client.chat_postEphemeral.call_args.kwargs["text"]


def test_home_fallback_lost_to_an_editor(brook_event, monkeypatch):
    client = MagicMock()
    client.chat_update.side_effect = [TimeoutError(), {}]
    client.chat_postMessage.return_value = {"channel": "C_COPY", "ts": "1800000002.000300"}
    home._build_preblast_service.return_value.persist_posted_preblast.side_effect = home.F3ApiError(409, "conflict")
    fresh = SimpleNamespace(preblast_ts=1800000000.0001, meta={"preblast_post_channel_id": "C_NEW"})
    home._build_event_instance_service.return_value.get_by_id.return_value = fresh
    brook_event.build_preblast_info.side_effect = lambda *args: SimpleNamespace(
        event_record=fresh, attendance_records=[], preblast_blocks=[]
    )
    repair = MagicMock()
    monkeypatch.setattr(home, "reconcile_post", repair)
    home._update_preblast_post(client, MagicMock(), _brook_settings(), brook_event.preblast_info, 7, "U_ACTOR", True)
    assert repair.call_args.args[4:] == ("C_COPY", "1800000002.000300", fresh)
    assert client.chat_update.call_args.kwargs["channel"] == "C_NEW"
    assert home.post_hc_thread_reply.call_args.args[3:5] == ("C_NEW", "1800000000.000100")


@pytest.mark.parametrize("case", ["confirmed", "missing_response", "missing_winner", "other_winner", "changed_ao"])
def test_home_conflict_joins_only_for_confirmed_same_ao_copy(brook_event, monkeypatch, case):
    monkeypatch.setattr(
        "utilities.helper_functions.DbManager.find_first_record",
        MagicMock(return_value=SimpleNamespace(settings={"team_id": "T_200"})),
    )
    client = MagicMock()
    channel = "C_T_200"
    client.chat_update.side_effect = [TimeoutError(), {}, {}]
    client.chat_postMessage.return_value = {"ts": "1800000002.000300"}
    if case != "missing_response":
        client.chat_postMessage.return_value["channel"] = channel
    brook_event.preblast_info.event_record.org_meta = {"slack_channel_id": channel}
    home._build_preblast_service.return_value.persist_posted_preblast.side_effect = home.F3ApiError(409, "conflict")
    winner = SimpleNamespace(
        id=7,
        preblast_ts=1800000000.0001,
        meta={}
        if case == "missing_winner"
        else {"preblast_post_channel_id": "C_OTHER" if case == "other_winner" else channel},
        org_meta={"slack_channel_id": "C_OTHER" if case == "changed_ao" else channel},
    )
    home._build_event_instance_service.return_value.get_by_id.return_value = winner
    monkeypatch.setattr(
        "features.calendar.event_preblast._build_event_instance_service", home._build_event_instance_service
    )
    brook_event.build_preblast_info.side_effect = lambda *args: SimpleNamespace(
        event_record=winner, attendance_records=[], preblast_blocks=[]
    )
    client.conversations_info.return_value = {
        "channel": {
            "id": channel,
            "is_channel": True,
            "is_private": False,
            "is_archived": False,
            "is_shared": False,
            "is_ext_shared": False,
        }
    }
    client.conversations_history.side_effect = [
        SlackApiError("Not a member", {"error": "not_in_channel"}),
        {
            "messages": [
                {
                    "ts": "1800000002.000300",
                    "metadata": {"event_type": "preblast", "event_payload": {"event_instance_id": 7}},
                }
            ]
        },
    ]
    home._update_preblast_post(
        client,
        MagicMock(),
        _brook_settings(default_preblast_destination="ao_channel"),
        brook_event.preblast_info,
        7,
        "U_ACTOR",
        True,
    )
    if case == "confirmed":
        client.conversations_join.assert_called_once_with(channel=channel)
        copy = client.chat_update.call_args_list[1].kwargs
        assert copy["ts"] == "1800000002.000300" and copy["blocks"] == []
        assert "C_T_200&ts=1800000000.000100" in copy["text"]
        client.chat_postEphemeral.assert_not_called()
    else:
        client.conversations_join.assert_not_called()
        assert "previous preblast" in client.chat_postEphemeral.call_args.kwargs["text"]


@pytest.fixture
def home_state_write(monkeypatch):
    from infrastructure.api_client.event_instance_repository import ApiEventInstanceRepository

    http = MagicMock()
    http.get.return_value = {
        "id": 7,
        "orgId": 12,
        "startDate": "2027-01-04",
        "seriesId": 8,
        "meta": {"keep": True, "series_exception_reason": "Old reason"},
        "eventTypes": [{"eventTypeId": 1}, {"eventTypeId": 2}],
        "eventTags": [{"eventTagId": 3}, {"eventTagId": 4}],
    }
    monkeypatch.setattr(home, "get_api_event_instance_repository", lambda: ApiEventInstanceRepository(http))
    monkeypatch.setattr(home, "get_user", lambda *_a, **_k: SimpleNamespace(user_id=42))
    monkeypatch.setattr(home.constants, "ALL_USERS_ARE_ADMINS", False)
    monkeypatch.setattr(home, "get_admin_users", lambda *_a: [(SimpleNamespace(id=42),)])
    monkeypatch.setattr(home, "get_aoq_users", lambda *_a: [])
    for name in (
        "log_error_event",
        "DbManager",
        "build_home_form",
        "build_preblast_info",
        "_update_preblast_post",
        "send_error_response",
    ):
        monkeypatch.setattr(home, name, MagicMock())
    return http


def _submit_home_close(reason="Ice", region_id=1, *, logger=None):
    field = home.event_instance.EVENT_CLOSE_REASON
    body = {
        "type": "view_submission",
        "user": {"id": "U_ACTOR"},
        "view": {
            "blocks": [],
            "callback_id": actions.EVENT_CLOSE_HOME_CALLBACK_ID,
            "previous_view_id": "V_HOME",
            "private_metadata": json.dumps({"event_instance_id": 7}),
            "state": {"values": {field: {field: {"type": "plain_text_input", "value": reason}}}},
        },
    }
    home.handle_event_instance_close(
        body, MagicMock(), logger or MagicMock(), {}, SimpleNamespace(org_id=region_id, team_id="T_TEST")
    )


def test_home_state_write_close(home_state_write):
    _submit_home_close()
    home_state_write.get.assert_called_once_with("/v1/event-instance/id/7")
    home_state_write.post.assert_called_once_with(
        "/v1/event-instance/id/7/closure",
        json={
            "expectedOrgId": 12,
            "regionId": 1,
            "closed": True,
            "reason": "Ice",
        },
    )
    assert home.build_home_form.call_args.kwargs["update_view_id"] == "V_HOME"


def _reopen_home_event(*, logger=None):
    home.handle_home_event(
        _home_event_body("Reopen Event"),
        MagicMock(),
        logger or MagicMock(),
        {},
        SimpleNamespace(org_id=1, team_id="T_TEST"),
    )


def test_home_state_write_reopen_clears_exception_without_rewriting_schedule(home_state_write):
    home_state_write.get.return_value.update(seriesException="closed", startTime="0600")
    _reopen_home_event()
    home_state_write.get.assert_called_once_with("/v1/event-instance/id/7")
    home_state_write.post.assert_called_once_with(
        "/v1/event-instance/id/7/closure",
        json={
            "expectedOrgId": 12,
            "regionId": 1,
            "closed": False,
        },
    )
    assert home.build_home_form.call_args.kwargs["update_view_id"] == "V_HOME"
    home._update_preblast_post.assert_called_once()


@pytest.mark.parametrize("submit", [_submit_home_close, _reopen_home_event])
@pytest.mark.parametrize(
    "denial", ["not_admin", "other_region", "inactive", "wrong_id", "missing", "read", "bad_response", "write"]
)
def test_home_state_write_failure_leaves_home_unchanged(home_state_write, monkeypatch, submit, denial):
    if denial == "not_admin":
        monkeypatch.setattr(home, "get_admin_users", lambda *_a: [])
    elif denial == "other_region":
        monkeypatch.setattr(
            home, "get_event_region_id", MagicMock(side_effect=[1, 2] if submit is _reopen_home_event else [2])
        )
    elif denial == "inactive":
        home_state_write.get.return_value["isActive"] = False
    elif denial == "wrong_id":
        home_state_write.get.return_value["id"] = 8
    elif denial == "missing":
        home_state_write.get.return_value = None
    elif denial == "bad_response":
        home_state_write.get.return_value["startDate"] = "not-a-date"
    elif denial == "read":
        home_state_write.get.side_effect = F3ApiError(503, "Unavailable")
    else:
        home_state_write.get.return_value["seriesException"] = "closed" if submit is _reopen_home_event else None
        home_state_write.post.side_effect = F3ApiError(503, "Unavailable")
    logger = MagicMock()
    submit(logger=logger)
    if denial in ("read", "bad_response", "write"):
        event = "slack.calendar.state_change_unconfirmed" if denial == "write" else "slack.calendar.state_change_failed"
        home.log_error_event.assert_called_once_with(
            logger, event, ANY, event_instance_id=7, status=None if denial == "bad_response" else 503
        )
        message = home.send_error_response.call_args.kwargs["error"]
        if denial == "bad_response":
            assert "Contact your region admin" in message
        elif denial == "read":
            assert "Please try again" in message
    else:
        home.log_error_event.assert_not_called()
    if denial in ("missing", "inactive", "other_region", "wrong_id"):
        logger.warning.assert_called_once_with(
            "slack.calendar.state_change_refused event_instance_id=%s region_id=%s found=%s active=%s",
            7,
            1,
            denial != "missing",
            None if denial == "missing" else denial != "inactive",
        )
    if denial == "write":
        home_state_write.post.assert_called_once()
    else:
        home_state_write.post.assert_not_called()
    home.send_error_response.assert_called_once()
    if denial == "missing":
        assert (
            home.send_error_response.call_args.kwargs["error"] == "This workout is no longer available in your region."
        )
    home.build_home_form.assert_not_called()
    home._update_preblast_post.assert_not_called()


def test_home_state_write_site_q_can_close_without_reusing_an_old_reason(home_state_write, monkeypatch):
    monkeypatch.setattr(home, "get_admin_users", lambda *_a: [])
    monkeypatch.setattr(home, "get_aoq_users", lambda *_a: [SimpleNamespace(id=42)])
    _submit_home_close(None)
    assert home_state_write.post.call_args.kwargs["json"]["reason"] is None


def test_home_state_write_unmapped_workspace_cannot_close(home_state_write, monkeypatch):
    monkeypatch.setattr(home.constants, "ALL_USERS_ARE_ADMINS", True)
    monkeypatch.setattr(home, "get_event_region_id", lambda *_a: None)
    _submit_home_close(region_id=None)
    home_state_write.get.assert_not_called()
    home_state_write.post.assert_not_called()
    home.send_error_response.assert_called_once()
    home.build_home_form.assert_not_called()


@pytest.mark.parametrize("submit", [_submit_home_close, _reopen_home_event])
@pytest.mark.parametrize("status", [400, 401, 403, 404, 409])
def test_home_state_write_refusal_does_not_read_back(home_state_write, submit, status):
    home_state_write.post.side_effect = F3ApiError(status, "Refused")
    submit()
    home.log_error_event.assert_called_once_with(
        ANY, "slack.calendar.state_change_failed", ANY, event_instance_id=7, status=status
    )
    message = home.send_error_response.call_args.kwargs["error"]
    if status == 409:
        assert "Reload Home" in message
        assert "try again" in message
    else:
        assert "try again" not in message
    assert ("Contact your region admin" in message) == (status != 409)
    home_state_write.get.assert_called_once()
    home_state_write.post.assert_called_once()
    home.send_error_response.assert_called_once()
    home.build_home_form.assert_not_called()
    home._update_preblast_post.assert_not_called()


@pytest.mark.parametrize("submit", [_submit_home_close, _reopen_home_event])
@pytest.mark.parametrize(
    "outcome", ["saved", "timeout", "different", "unavailable", "moved", "region", "inactive", "wrong_id"]
)
def test_home_state_write_lost_reply_reads_back_without_retrying(home_state_write, submit, outcome, monkeypatch):
    reopening = submit is _reopen_home_event
    before = dict(home_state_write.get.return_value, seriesException="closed" if reopening else None)
    after = dict(before, seriesException=None if reopening else "closed", meta={"series_exception_reason": "Ice"})
    if outcome == "different":
        after.update(seriesException="closed", meta={"series_exception_reason": "Later reason"})
    if outcome == "moved":
        after["orgId"] = 99
    if outcome == "region":
        monkeypatch.setattr(home, "get_event_region_id", MagicMock(side_effect=[1, 1, 2] if reopening else [1, 2]))
    if outcome == "inactive":
        after["isActive"] = False
    if outcome == "wrong_id":
        after["id"] = 8
    home_state_write.get.side_effect = [before, F3ApiError(503, "Unavailable") if outcome == "unavailable" else after]
    home_state_write.post.side_effect = F3ApiError(408 if outcome == "timeout" else 0, "Lost reply")
    submit()
    home_state_write.post.assert_called_once()
    assert home_state_write.get.call_count == 2
    expected_logs = [("slack.calendar.state_change_unconfirmed", 408 if outcome == "timeout" else 0)]
    if outcome == "unavailable":
        expected_logs.append(("slack.calendar.state_check_failed", 503))
    assert [(c.args[1], c.kwargs) for c in home.log_error_event.call_args_list] == [
        (event, {"event_instance_id": 7, "status": status}) for event, status in expected_logs
    ]
    if outcome in ("saved", "timeout"):
        home.send_error_response.assert_not_called()
        home.build_home_form.assert_called_once()
        assert home._update_preblast_post.call_count == int(reopening)
    else:
        assert "could not confirm" in home.send_error_response.call_args.kwargs["error"].lower()
        home.build_home_form.assert_not_called()
        home._update_preblast_post.assert_not_called()
