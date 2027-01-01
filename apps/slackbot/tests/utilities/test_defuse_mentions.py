"""Slack turns a plainly typed @channel or @name in a mrkdwn block into a live mention."""

import pytest

from utilities.helper_functions import defuse_mentions, defuse_typed_text

URL = "https://example.com/a"
AROUND_TEXT = ["{}", "all {} now", "({})", "*{}*,", "_{}_", "_{}", "é{}", "&gt;{}", "http://{}", "me@here.com{}"]
AFTER_A_URL = [
    f"{URL} {{}}",
    f"({URL}){{}}",
    f"*{URL}*{{}}",
    f"~{URL}~{{}}",
    f"[{URL}]{{}}",
    f"{URL}…{{}}",
    f"{URL}&amp;{{}}",
    "youtube.com {}",
    "youtube.com/a,{}",
    "(youtube.com/){}",
    "results.txt/{}",
    "x.com/{}",
    "-example.com/{}",
]


@pytest.mark.parametrize("typed", ["@channel", "@here", "@everyone", "@group", "@dredd"])
@pytest.mark.parametrize("around", AROUND_TEXT + AFTER_A_URL)
def test_a_typed_mention_gets_a_word_joiner(typed, around):
    assert defuse_mentions(around.format(typed)) == around.format("@\u2060" + typed[1:])


@pytest.mark.parametrize("typed", ["@channel", "@here", "@everyone", "@group"])
@pytest.mark.parametrize(
    "around", [f"{URL}!{{}}", f"{URL}/{{}}", f"{URL}/({{}})", "www.example.com={}'s", "youtube.com/{}"]
)
def test_a_word_that_notifies_a_channel_gets_a_word_joiner_even_in_a_url(typed, around):
    assert defuse_mentions(around.format(typed)) == around.format("@\u2060" + typed[1:])


@pytest.mark.parametrize(
    "text",
    [
        "me@here.com",
        "pax_@example.com",
        "https://example.com/@dredd?x=1&amp;y=2",
        "https://example.com/@hereford",
        "https://example.com/~q/@dredd",
        "https://example.com/café/@dredd",
        "https://example.com/(route)/@35.2,-80.8",
        "www.example.com/@dredd",
        "HTTPS://example.com/@dredd",
        "youtube.com/@dredd",
        "see (m.youtube.com/c/@dredd)",
        "medium.com/@dredd/my-post",
        "6 @ 0530",
        "no mention",
    ],
)
def test_emails_links_and_a_bare_at_sign_are_unchanged(text):
    assert defuse_mentions(text) == text


@pytest.mark.parametrize("typed", ["<!channel>", "<!here|here>", "<!subteam^S1>", "<{}!channel>", "a <"])
def test_a_typed_bracket_gets_a_word_joiner(typed):
    assert defuse_typed_text(f"Hills {typed}") == f"Hills {typed}".replace("<", "<\u2060")


def test_typed_text_loses_its_plain_mentions_too():
    assert defuse_typed_text("Hills <@U123>") == "Hills <\u2060@\u2060U123>"
    assert defuse_typed_text("Hills @channel <!here>") == "Hills @\u2060channel <\u2060!here>"


def test_links_the_bot_wrote_are_unchanged():
    assert defuse_mentions("<https://example.com|a link> <slack://channel?id=C1|b>") == (
        "<https://example.com|a link> <slack://channel?id=C1|b>"
    )


@pytest.mark.parametrize("text", ["<!channel> @here", "<@U123>", "a <", "<<!here>"])
def test_defusing_twice_changes_nothing_more(text):
    assert defuse_typed_text(defuse_typed_text(text)) == defuse_typed_text(text)


def test_a_typed_link_with_an_ampersand_keeps_the_name_in_it():
    link = "https://a.com/?x=1&u=@bob"

    assert defuse_typed_text(link) == link
    assert defuse_mentions(link.replace("&", "&amp;")) == link.replace("&", "&amp;")


@pytest.mark.parametrize("before", ["&", "&amp;", "&lt;", "&gt;"])
def test_a_name_right_after_an_ampersand_or_escape_in_a_url_is_defused(before):
    assert defuse_mentions(f"https://a.com/x{before}@bob") == f"https://a.com/x{before}@\u2060bob"


def test_a_channel_mention_after_an_ampersand_in_a_url_is_defused():
    assert defuse_mentions("https://a.com/?x=1&u=@here") == "https://a.com/?x=1&u=@\u2060here"
