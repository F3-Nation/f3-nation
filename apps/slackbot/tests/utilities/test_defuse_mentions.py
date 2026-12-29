"""Slack turns a plainly typed @channel or @name in a mrkdwn block into a live mention."""

import pytest

from utilities.helper_functions import defuse_mentions


@pytest.mark.parametrize("typed", ["@channel", "@here", "@everyone", "@group", "@dredd"])
@pytest.mark.parametrize("around", ["{}", "all {} now", "({})", "*{}*,", "_{}_", "https://example.com/a {}"])
def test_a_typed_mention_gets_a_word_joiner(typed, around):
    assert defuse_mentions(around.format(typed)) == around.format("@\u2060" + typed[1:])


@pytest.mark.parametrize(
    "text", ["me@here.com", "https://example.com/@channel?x=1", "https://example.com/a,@b", "6 @ 0530", "no mention"]
)
def test_emails_links_and_a_bare_at_sign_are_unchanged(text):
    assert defuse_mentions(text) == text
