import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from utilities.slack import actions, forms


def test_automated_preblast_choices_include_sending_only_when_no_one_has_the_q():
    block = next(
        block
        for block in forms.CONFIG_GENERAL_FORM.as_form_field()
        if block.get("block_id") == actions.CONFIG_AUTOMATED_PREBLAST
    )

    choices = [(option["value"], option["text"]["text"]) for option in block["element"]["options"]]

    assert choices == [
        ("q_only", "Send for Qs"),
        ("always", "Send even if no Q"),
        ("no_q_only", "Send only if no Q"),
        ("disable", "Disable"),
    ]


def test_default_channel_destination_labels_are_spelled_correctly():
    blocks_by_id = {
        block.get("block_id"): block for block in forms.CONFIG_GENERAL_FORM.as_form_field() if block.get("block_id")
    }

    assert (
        blocks_by_id[actions.CONFIG_DEFAULT_PREBLAST_DESTINATION]["label"]["text"]
        == "Default Slack channel destination for preblasts"
    )
    assert (
        blocks_by_id[actions.CONFIG_DEFAULT_DESTINATION]["label"]["text"]
        == "Default Slack channel destination for backblasts"
    )
