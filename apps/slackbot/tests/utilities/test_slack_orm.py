import logging
import os
import sys
from unittest.mock import MagicMock

import pytest
from slack_sdk.errors import SlackApiError

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from utilities.slack.orm import (
    BlockView,
    CheckboxInputElement,
    DividerBlock,
    MultiStaticSelectElement,
    NumberInputElement,
    StaticSelectElement,
    as_selector_options,
)


def _slack_rejection() -> SlackApiError:
    return SlackApiError(
        "Slack rejected modal",
        {
            "error": "invalid_arguments",
            "response_metadata": {
                "messages": ["[ERROR] no more than 100 items allowed [json-pointer:/view/blocks]"],
            },
            "view": {"id": "V_SECRET"},
        },
    )


def test_stale_modal_update_warns_without_reporting_failure(caplog):
    client = MagicMock()
    client.views_update.side_effect = SlackApiError("stale", {"error": "hash_conflict"})
    with caplog.at_level(logging.WARNING):
        result = BlockView(blocks=[DividerBlock()]).update_modal(client, "V1", "Calendar", "calendar", view_hash="old")
    assert result is None
    assert "hash_conflict" in caplog.text
    assert max(record.levelno for record in caplog.records) == logging.WARNING


def test_update_modal_logs_sanitized_slack_error_and_preserves_legacy_suppression(caplog):
    client = MagicMock()
    client.views_update.side_effect = _slack_rejection()

    with caplog.at_level(logging.ERROR):
        result = BlockView(blocks=[DividerBlock()]).update_modal(
            client=client,
            view_id="V_SECRET",
            title_text="Calendar",
            callback_id="calendar",
        )

    assert result is None
    assert "slack.modal.update_failed error=invalid_arguments" in caplog.text
    assert "V_SECRET" not in caplog.text
    assert "pointers=['/view/blocks']" in caplog.text
    assert "no more than 100 items allowed" not in caplog.text


def test_update_modal_can_propagate_after_logging(caplog):
    client = MagicMock()
    client.views_update.side_effect = _slack_rejection()

    with caplog.at_level(logging.ERROR), pytest.raises(SlackApiError):
        BlockView(blocks=[DividerBlock()]).update_modal(
            client=client,
            view_id="V_SECRET",
            title_text="Calendar",
            callback_id="calendar",
            raise_on_error=True,
        )

    assert "slack.modal.update_failed error=invalid_arguments" in caplog.text
    assert "V_SECRET" not in caplog.text


@pytest.mark.parametrize(
    ("stored", "shown"),
    [
        ("3", "3"),
        ("3.0", "3"),
        ("100", "100"),
        ("0", "0"),
        ("-2", "-2"),
        ("3.5", "3.5"),
        ("3.00001", "3"),
        ("0.1234", "0.1234"),
        (3, "3"),
        (3.0, "3"),
        (3.5, "3.5"),
    ],
)
def test_decimal_number_input_shows_whole_numbers_without_a_decimal_part(stored, shown):
    field = NumberInputElement(initial_value=stored).as_form_field(action="miles")
    assert field["initial_value"] == shown


@pytest.mark.parametrize("values", [["1", "2"], []], ids=["values", "names-as-values"])
@pytest.mark.parametrize("element", [StaticSelectElement, MultiStaticSelectElement, CheckboxInputElement])
@pytest.mark.parametrize("missing", [None, "", "   ", "\n"])
def test_an_option_without_a_description_is_sent_without_one(values, element, missing):
    options = as_selector_options(["Badge", "Ironman"], values, ["Monthly award", missing])
    badge, ironman = element(options=options).as_form_field(action="pick")["options"]

    assert badge["description"] == {"type": "plain_text", "text": "Monthly award", "emoji": True}
    assert ironman == {
        "text": {"type": "plain_text", "text": "Ironman", "emoji": True},
        "value": values[1] if values else "Ironman",
    }


@pytest.mark.parametrize("values", [["1", "2"], []], ids=["values", "names-as-values"])
def test_options_can_all_lack_a_description(values):
    options = as_selector_options(["Badge", "Ironman"], values, [None, None])

    assert [(option.name, option.value, option.description) for option in options] == [
        ("Badge", values[0] if values else "Badge", None),
        ("Ironman", values[1] if values else "Ironman", None),
    ]


@pytest.mark.parametrize("values", [["1"], []], ids=["values", "names-as-values"])
@pytest.mark.parametrize(
    ("description", "shown"),
    [("x" * 75, "x" * 75), ("x" * 76, "x" * 75), (" " * 75 + "Monthly award", "Monthly award")],
)
def test_an_option_description_is_cut_to_75_characters(values, description, shown):
    assert [option.description for option in as_selector_options(["Badge"], values, [description])] == [shown]
