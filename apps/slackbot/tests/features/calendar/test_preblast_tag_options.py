"""The tags the preblast edit form offers, and which one it preselects."""

from unittest.mock import MagicMock, patch

import pytest

from application.event_instance import EventInstanceData
from application.event_tag import EventTagData
from features.calendar import event_preblast
from utilities.slack import actions

EVENT_ID, READER_REGION, EVENT_REGION, AREA, AO = 42, 9, 7, 6, 70


def _tag(tag_id, name, region=None):
    return EventTagData(id=tag_id, name=name, color="#000000", specific_org_id=region)


TAGS = {
    READER_REGION: [_tag(1, "Nationwide"), _tag(2, "Reader", READER_REGION)],
    EVENT_REGION: [_tag(1, "Nationwide"), _tag(3, "Host", EVENT_REGION)],
    AREA: [_tag(1, "Nationwide"), _tag(4, "Area", AREA)],
    AO: [_tag(1, "Nationwide"), _tag(5, "Own", AO)],
}


def _shown_tags(stored, org_id=AO, parent_id=EVENT_REGION, tags=TAGS):
    """Build the form and return the ids it offers and the ids it preselects."""
    event = EventInstanceData(
        id=EVENT_ID,
        name="The Grind",
        org_id=org_id,
        org_parent_id=parent_id,
        start_date="2026-11-02",
        event_type_ids=[5],
        event_tag_ids=[tag_id for tag_id, _ in stored],
        event_tag_names=[name for _, name in stored],
        meta={},
    )
    info = event_preblast.PreblastInfo(
        event_record=event, attendance_records=[], preblast_blocks=[], action_blocks=[], attendance_slack_dict={}
    )
    with (
        patch.object(event_preblast, "build_preblast_info", return_value=info),
        patch.object(event_preblast, "get_preblast_channel", return_value=None),
        patch.object(event_preblast, "_build_preblast_service"),
        patch.object(event_preblast, "_build_event_type_service") as event_type_svc,
        patch("application.location.service.LocationService") as location_svc,
        patch("application.event_tag.service.EventTagService") as tag_svc,
        patch("infrastructure.api_client.get_api_location_repository"),
        patch("infrastructure.api_client.get_api_event_tag_repository"),
        patch("utilities.slack.sdk_orm.SdkBlockView.update_modal", autospec=True) as update_modal,
    ):
        event_type_svc.return_value.get_all_event_types_for_org.return_value = []
        location_svc.return_value.get_org_locations.return_value = []
        tag_svc.return_value.get_all_tags_for_org.side_effect = tags.get
        event_preblast._build_and_show_preblast_form(
            body={},
            client=MagicMock(),
            logger=MagicMock(),
            context={},
            region_record=MagicMock(org_id=READER_REGION, preblast_moleskin_template=None),
            event_instance_id=EVENT_ID,
            loading_view_id="V_LOAD",
            update_view_id=None,
        )
    form = update_modal.call_args.args[0]
    picker = next(block for block in form.blocks if block.block_id == actions.EVENT_PREBLAST_TAG).element
    return [option.value for option in picker.options], [option.value for option in picker.initial_options or []]


@pytest.mark.parametrize(
    ("org_id", "parent_id", "offered"),
    [(AO, READER_REGION, ["1", "5", "2"]), (AO, EVENT_REGION, ["1", "5", "3"]), (AREA, None, ["1", "4"])],
    ids=["ao-in-reader-region", "ao-in-another-region", "area-event"],
)
def test_form_offers_the_tags_of_the_event_org_and_its_region(org_id, parent_id, offered):
    assert _shown_tags([], org_id, parent_id) == (offered, [])


@pytest.mark.parametrize("stored", [(2, "Reader"), (99, "Retired")])
def test_form_keeps_a_stored_tag_that_is_not_offered(stored):
    """Without its option the form would open with no tag selected, and saving would clear it."""
    assert _shown_tags([stored]) == (["1", "5", "3", str(stored[0])], [str(stored[0])])


def test_form_lists_a_stored_tag_once():
    assert _shown_tags([(3, "Host")]) == (["1", "5", "3"], ["3"])


@pytest.mark.parametrize("stored_id", [999, 101], ids=["not-offered", "offered-past-the-limit"])
def test_form_stays_within_the_slack_option_limit_and_keeps_the_stored_tag(stored_id):
    """Slack rejects a select with more than 100 options."""
    tags = {EVENT_REGION: [_tag(i, f"Tag {i}", EVENT_REGION) for i in range(1, 102)], AO: []}
    offered = [str(i) for i in range(1, 100)] + [str(stored_id)]
    assert _shown_tags([(stored_id, "Stored")], tags=tags) == (offered, [str(stored_id)])


def test_form_does_not_count_hidden_tags_towards_the_option_limit():
    tags = {EVENT_REGION: [_tag(1, "Open")] + [_tag(i, f"Tag {i}", EVENT_REGION) for i in range(2, 102)], AO: []}
    assert _shown_tags([], tags=tags) == ([str(i) for i in range(2, 102)], [])


def test_form_over_the_option_limit_drops_region_tags_before_the_events_own():
    tags = {EVENT_REGION: [_tag(i, f"Tag {i}", EVENT_REGION) for i in range(1, 101)], AO: [_tag(500, "Own", AO)]}
    assert _shown_tags([], tags=tags) == (["500"] + [str(i) for i in range(1, 100)], [])
