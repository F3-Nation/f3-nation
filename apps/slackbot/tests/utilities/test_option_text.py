import pytest

from utilities.slack.orm import (
    BlockView,
    CheckboxInputElement,
    ExternalSelectElement,
    InputBlock,
    MultiStaticSelectElement,
    OptionGroup,
    OverflowElement,
    RadioButtonsElement,
    StaticSelectElement,
    as_selector_options,
)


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


def test_long_saved_choice_in_a_search_box_is_shortened():
    field = ExternalSelectElement(initial_value={"text": "n" * 76, "value": "7"}).as_form_field(action="pick")

    assert field["initial_option"]["text"]["text"] == "n" * 74 + "…"
    assert field["initial_option"]["value"] == "7"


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
