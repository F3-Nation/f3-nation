import json
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from features import paxminer_mapping
from infrastructure.api_client.exceptions import F3ApiError

AO_ID = 22
EVENT_TYPE_ID = 5
CHANNEL = "C0OLDAO"


def _state(action: str, element: dict) -> dict:
    return {action: {action: element}}


def _option(kind: str, value: str | None) -> dict:
    return {"type": kind, "selected_option": {"value": value} if value else None}


def _submission(ao: str | None = str(AO_ID)) -> dict:
    return {
        "type": "view_submission",
        "user": {"id": "U1"},
        "view": {
            "id": "V1",
            "callback_id": paxminer_mapping.PAXMINER_MAPPING_ID,
            "state": {
                "values": {
                    **_state(
                        paxminer_mapping.PAXMINER_ORIGINATING_CHANNEL,
                        {"type": "channels_select", "selected_channel": CHANNEL},
                    ),
                    **_state(paxminer_mapping.PAXMINER_REGION, _option("external_select", "7")),
                    **_state(paxminer_mapping.PAXMINER_AO, _option("static_select", ao)),
                    **_state(paxminer_mapping.PAXMINER_EVENT_TYPE, _option("static_select", str(EVENT_TYPE_ID))),
                }
            },
        },
    }


def _refusal(status: int = 400, message: str = "The AO is not active") -> F3ApiError:
    return F3ApiError(status, json.dumps({"code": "BAD_REQUEST", "message": message}))


@pytest.fixture
def bot(monkeypatch):
    """Drives the real submit handler; the API client and the event lookup are stand-ins."""
    api = MagicMock()
    event_ids = MagicMock(return_value=[11, 12])
    monkeypatch.setattr(paxminer_mapping, "get_f3_api_client", lambda: api)
    monkeypatch.setattr(paxminer_mapping, "_imported_event_instance_ids", event_ids)
    client = MagicMock()
    logger = MagicMock()

    def submit(body: dict):
        paxminer_mapping.handle_paxminer_mapping_post(body, client, logger, {}, SimpleNamespace(org_id=7))

    def told() -> str:
        assert client.chat_postMessage.call_count == 1
        assert client.chat_postMessage.call_args.kwargs["channel"] == "U1"
        return client.chat_postMessage.call_args.kwargs["text"]

    return SimpleNamespace(api=api, event_ids=event_ids, client=client, logger=logger, submit=submit, told=told)


def _sent_ids(bot) -> list[list[int]]:
    return [call.kwargs["json"]["eventInstanceIds"] for call in bot.api.post.call_args_list]


def test_submit_reassigns_the_channels_events_as_the_bot(bot):
    bot.submit(_submission())

    bot.event_ids.assert_called_once_with(CHANNEL)
    assert bot.api.post.call_count == 1
    call = bot.api.post.call_args
    assert call.args == ("/v1/event-instance/reassign",)
    assert call.kwargs["json"] == {"eventInstanceIds": [11, 12], "aoId": AO_ID, "eventTypeId": EVENT_TYPE_ID}
    assert "acting_user_id" not in call.kwargs
    bot.client.chat_postMessage.assert_not_called()


def test_a_channel_with_no_imported_events_calls_nothing(bot):
    bot.event_ids.return_value = []

    bot.submit(_submission())

    bot.api.post.assert_not_called()
    bot.client.chat_postMessage.assert_not_called()


def test_a_submission_without_an_ao_calls_nothing(bot):
    bot.submit(_submission(ao=None))

    bot.api.post.assert_not_called()


@pytest.mark.parametrize(("count", "sizes"), [(1000, [1000]), (1001, [1000, 1]), (2500, [1000, 1000, 500])])
def test_a_mapping_over_the_api_limit_is_split(bot, count, sizes):
    ids = list(range(1, count + 1))
    bot.event_ids.return_value = ids

    bot.submit(_submission())

    sent = _sent_ids(bot)
    assert [len(batch) for batch in sent] == sizes
    assert [event_id for batch in sent for event_id in batch] == ids


def test_a_refused_mapping_says_nothing_moved_and_why(bot):
    bot.api.post.side_effect = _refusal()

    bot.submit(_submission())

    message = bot.told()
    assert "None of the 2 events were reassigned" in message
    assert "The AO is not active" in message
    logged = bot.logger.warning.call_args
    assert logged.args == ("slack.paxminer_mapping.reassign_refused",)
    assert logged.kwargs["extra"]["json_fields"]["reason"] == "The AO is not active"


def test_a_later_refusal_stops_and_reports_what_moved(bot):
    bot.event_ids.return_value = list(range(2500))
    bot.api.post.side_effect = [{"reassignedCount": 1000}, _refusal(), {"reassignedCount": 500}]

    bot.submit(_submission())

    assert bot.api.post.call_count == 2
    message = bot.told()
    assert "1000 of 2500 events were reassigned" in message
    assert "The AO is not active" in message
    assert "submit the same mapping again" in message
    assert "nobody has mapped this channel again since" in message


@pytest.mark.parametrize("status", [0, 408, 500])
def test_an_unanswered_batch_is_reported_as_unknown(bot, status):
    bot.event_ids.return_value = list(range(1500))
    bot.api.post.side_effect = [{"reassignedCount": 1000}, F3ApiError(status, "upstream detail")]

    bot.submit(_submission())

    message = bot.told()
    assert "1000 of 1500 events were reassigned" in message
    assert "couldn't confirm" in message
    assert "submit the same mapping again" in message
    assert "nobody has mapped this channel again since" in message
    assert "upstream detail" not in message
    logged = bot.logger.error.call_args
    assert logged.args == ("slack.paxminer_mapping.reassign_outcome_unknown",)
    assert "reason" not in logged.kwargs["extra"]["json_fields"]


@pytest.mark.parametrize("status", [0, 408, 500])
def test_an_unanswered_only_batch_does_not_say_whether_events_moved(bot, status):
    bot.api.post.side_effect = F3ApiError(status, "upstream detail")

    bot.submit(_submission())

    message = bot.told()
    assert message.startswith("We couldn't confirm whether the events were reassigned.")
    assert "submit the same mapping again" in message


@pytest.mark.parametrize(
    ("status", "detail", "level"),
    [
        (401, json.dumps({"code": "UNAUTHORIZED", "message": "Not authorized"}), "error"),
        (403, json.dumps({"code": "FORBIDDEN", "message": "Not allowed"}), "error"),
        (404, "Not found", "error"),
        (404, json.dumps({"code": "NOT_FOUND", "message": "AO not found"}), "warning"),
    ],
)
def test_a_refusal_the_admin_cannot_fix_goes_to_the_dev_team(bot, status, detail, level):
    bot.api.post.side_effect = F3ApiError(status, detail)

    bot.submit(_submission())

    message = bot.told()
    assert "None of the 2 events were reassigned" in message
    assert ("contact the dev team" in message) == (level == "error")
    assert "nobody has mapped this channel again since" in message
    assert [call[0] for call in bot.logger.method_calls] == [level]


def _form_view(monkeypatch, event_types, aos=((AO_ID, "AO"),), region_name="R&D Region") -> dict:
    """The form for a region with these (id, name, is_active) event types and (id, name) active AOs."""
    region = SimpleNamespace(
        id=7,
        name=region_name,
        event_types=[SimpleNamespace(id=i, name=name, is_active=active) for i, name, active in event_types],
    )
    monkeypatch.setattr(paxminer_mapping.DbManager, "get", lambda *args, **kwargs: region)
    monkeypatch.setattr(
        paxminer_mapping.DbManager,
        "find_records",
        lambda *args, **kwargs: [SimpleNamespace(id=i, name=name) for i, name in aos],
    )
    monkeypatch.setattr(paxminer_mapping, "get_paxminer_mapping_text", lambda channel: "Current mapping")
    client = MagicMock()
    body = _submission()
    body["actions"] = [{"action_id": paxminer_mapping.PAXMINER_ORIGINATING_CHANNEL}]

    paxminer_mapping.build_paxminer_mapping_form(body, client, MagicMock(), {}, SimpleNamespace(org_id=7))

    return client.views_update.call_args.kwargs["view"]


def _event_type_element(monkeypatch, *event_types) -> dict:
    blocks = _form_view(monkeypatch, event_types)["blocks"]
    return next(b for b in blocks if b.get("block_id") == paxminer_mapping.PAXMINER_EVENT_TYPE)["element"]


def test_the_form_can_be_submitted_with_the_regions_aos(monkeypatch):
    view = _form_view(monkeypatch, ((3, "Run", True),), aos=((AO_ID, "AO"), (23, "Other AO")))

    picker = next(b for b in view["blocks"] if b.get("block_id") == paxminer_mapping.PAXMINER_AO)["element"]
    assert [option["value"] for option in picker["options"]] == [str(AO_ID), "23"]
    assert view["submit"]["text"] == "Submit"


def test_a_long_region_name_is_shortened_in_the_region_picker(monkeypatch):
    view = _form_view(monkeypatch, ((3, "Run", True),), region_name="n" * 76)

    picker = next(b for b in view["blocks"] if b.get("block_id") == paxminer_mapping.PAXMINER_REGION)["element"]
    assert picker["initial_option"]["text"]["text"] == "n" * 74 + "…"
    assert picker["initial_option"]["value"] == "7"


def test_long_ao_and_event_type_names_are_shortened_in_their_pickers(monkeypatch):
    view = _form_view(monkeypatch, ((3, "t" * 76, True),), aos=((AO_ID, "a" * 76),))

    options = {
        block["block_id"]: [(o["text"]["text"], o["value"]) for o in block["element"]["options"]]
        for block in view["blocks"]
        if block.get("block_id") in (paxminer_mapping.PAXMINER_AO, paxminer_mapping.PAXMINER_EVENT_TYPE)
    }
    assert options == {
        paxminer_mapping.PAXMINER_AO: [("a" * 74 + "…", str(AO_ID))],
        paxminer_mapping.PAXMINER_EVENT_TYPE: [("t" * 74 + "…", "3")],
    }


@pytest.mark.parametrize(
    ("event_types", "aos", "missing"),
    [
        (((2, "Retired", False),), ((AO_ID, "AO"),), "R&amp;D Region has no active event types"),
        (((3, "Run", True),), (), "R&amp;D Region has no active AOs"),
    ],
)
def test_a_region_with_nothing_to_pick_can_still_be_changed(monkeypatch, event_types, aos, missing):
    view = _form_view(monkeypatch, event_types, aos)

    block_ids = [block.get("block_id") for block in view["blocks"]]
    assert paxminer_mapping.PAXMINER_REGION in block_ids
    assert paxminer_mapping.PAXMINER_AO not in block_ids
    assert paxminer_mapping.PAXMINER_EVENT_TYPE not in block_ids
    assert missing in view["blocks"][-1]["text"]["text"]
    # Slack requires a submit button on a modal that has input blocks.
    assert view["submit"]["text"] == "Submit"


def test_a_submission_without_the_ao_and_event_type_pickers_calls_nothing(bot):
    body = _submission()
    del body["view"]["state"]["values"][paxminer_mapping.PAXMINER_AO]
    del body["view"]["state"]["values"][paxminer_mapping.PAXMINER_EVENT_TYPE]

    bot.submit(body)

    bot.api.post.assert_not_called()
    bot.client.chat_postMessage.assert_not_called()


def test_the_form_offers_only_active_event_types(monkeypatch):
    element = _event_type_element(monkeypatch, (3, "Run", True), (1, "Bootcamp", True), (2, "Retired", False))

    assert [option["value"] for option in element["options"]] == ["3", "1"]


def test_the_form_opens_when_bootcamp_is_inactive(monkeypatch):
    element = _event_type_element(monkeypatch, (1, "Bootcamp", False), (3, "Run", True))

    assert [option["value"] for option in element["options"]] == ["3"]
