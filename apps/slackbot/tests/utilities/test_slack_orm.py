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
    InputBlock,
    MultiStaticSelectElement,
    NumberInputElement,
    OptionGroup,
    OverflowElement,
    RadioButtonsElement,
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


@pytest.mark.parametrize("element_class", [StaticSelectElement, MultiStaticSelectElement, OverflowElement])
@pytest.mark.parametrize(
    ("name", "shown"),
    [
        ("n" * 75, "n" * 75),
        ("n" * 76, "n" * 74 + "…"),
        ("💪" * 76, "💪" * 74 + "…"),
    ],
    ids=["at_limit", "over_limit", "emoji_over_limit"],
)
def test_menu_option_text_fits_slacks_limit_and_keeps_its_value(element_class, name, shown):
    """Slack rejects the whole modal when one option is over 75 characters."""
    [option] = element_class(options=as_selector_options([name])).as_form_field(action="pick")["options"]

    assert option["text"]["text"] == shown
    assert option["value"] == name


def test_long_option_in_a_group_is_shortened_and_still_shows_as_selected():
    groups = [OptionGroup(label="Region", options=as_selector_options(["n" * 76], ["ao:1"]))]

    field = MultiStaticSelectElement(option_groups=groups, initial_value=["ao:1"]).as_form_field(action="pick")

    [option] = field["option_groups"][0]["options"]
    assert option["text"]["text"] == "n" * 74 + "…"
    assert field["initial_options"] == [option]


def test_long_selected_option_matches_the_shortened_option():
    options = as_selector_options(["n" * 76, "Short"], ["1", "2"])

    field = StaticSelectElement(options=options, initial_value="1").as_form_field(action="pick")

    assert field["initial_option"] == field["options"][0]
    assert field["initial_option"]["text"]["text"] == "n" * 74 + "…"


def test_set_options_marks_a_shortened_name_like_every_other_menu():
    form = BlockView(blocks=[InputBlock(label="AO", action="ao", element=StaticSelectElement())])

    form.set_options({"ao": as_selector_options(["n" * 76], ["1"])})

    [option] = form.as_form_field()[0]["element"]["options"]
    assert (option["text"]["text"], option["value"]) == ("n" * 74 + "…", "1")


@pytest.mark.parametrize("element_class", [RadioButtonsElement, CheckboxInputElement])
def test_radio_and_checkbox_text_keeps_slacks_longer_limit(element_class):
    """Slack allows 150 characters here, so the 75-character limit for menus must not cut it."""
    [option] = element_class(options=as_selector_options(["n" * 150])).as_form_field(action="pick")["options"]

    assert option["text"]["text"] == "n" * 150
