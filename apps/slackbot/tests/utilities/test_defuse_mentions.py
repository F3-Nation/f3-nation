"""Slack turns a plainly typed @channel or @name in a mrkdwn block into a live mention."""

import pytest

from utilities.helper_functions import defuse_mentions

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
