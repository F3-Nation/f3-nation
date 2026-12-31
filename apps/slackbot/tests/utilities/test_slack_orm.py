import logging
import os
import sys
from unittest.mock import MagicMock

import pytest
from slack_sdk.errors import SlackApiError

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from utilities.slack.orm import (
    BlockView,
    ButtonElement,
    DividerBlock,
    NumberInputElement,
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


@pytest.mark.parametrize(
    ("label", "shown"),
    [
        ("x" * 75, "x" * 75),
        ("x" * 76, "x" * 74 + "…"),
        ("💪" * 76, "💪" * 74 + "…"),
    ],
    ids=["at the limit", "one over", "emoji count as one character"],
)
def test_button_text_is_cut_to_the_length_slack_accepts(label, shown):
    button = ButtonElement(label=label, action="pick", value="42").as_form_field()
    assert button["text"]["text"] == shown
    assert button["value"] == "42"


def test_button_without_a_value_sends_its_full_label_as_the_value():
    assert ButtonElement(label="x" * 76, action="pick").as_form_field()["value"] == "x" * 76
