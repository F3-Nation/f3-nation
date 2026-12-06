"""A failure in the preblast form, image upload or attendance lookup is logged as a fixed event with IDs only.

Each test makes the step raise an error whose message carries synthetic sensitive markers, then checks that none of
them reached the output, that the caller still behaves as before, and that the event says where it failed.
"""

import logging
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from features.calendar import event_preblast
from tests import log_privacy

EVENT_ID = 42
LOGGER = logging.getLogger("test_preblast_error_logging")
ERRORS = [log_privacy.database_error, log_privacy.slack_error, lambda: RuntimeError(log_privacy.SENSITIVE_TEXT)]


@pytest.mark.parametrize("make_error", ERRORS)
def test_failed_form_build_logs_privately_and_shows_the_loading_view_an_error(make_error, caplog, capsys):
    error = make_error()
    with (
        patch.object(event_preblast, "_build_and_show_preblast_form", side_effect=error),
        patch("utilities.slack.sdk_orm.SdkBlockView.update_modal") as update_modal,
    ):
        event_preblast.build_event_preblast_form(
            {}, MagicMock(), LOGGER, {}, MagicMock(), event_instance_id=EVENT_ID, update_view_id="V_LOADING"
        )

    update_modal.assert_called_once()
    assert update_modal.call_args.kwargs["view_id"] == "V_LOADING"
    # The member's own error view still shows the message; only the log must not.
    assert all(marker not in repr(r.__dict__) for r in caplog.records for marker in log_privacy.SENSITIVE_MARKERS)
    assert all(record.exc_info is None for record in caplog.records)
    (record,) = log_privacy.error_events(caplog, "slack.preblast.form_build_failed")
    assert record.json_fields["event_instance_id"] == EVENT_ID
    assert record.json_fields["error_type"] == type(error).__name__


@pytest.mark.parametrize("make_error", ERRORS)
def test_failed_image_upload_logs_privately_and_returns_none(make_error, caplog, capsys):
    with patch.object(event_preblast, "upload_files_to_storage", side_effect=make_error()):
        meta = event_preblast._upload_preblast_image({"id": "F_NEW"}, EVENT_ID, MagicMock(), LOGGER)

    assert meta is None
    log_privacy.assert_private(caplog, capsys)
    (record,) = log_privacy.error_events(caplog, "slack.preblast.image_upload_failed")
    assert record.json_fields["event_instance_id"] == EVENT_ID


@pytest.mark.parametrize("make_error", ERRORS)
def test_failed_attendance_slack_lookup_logs_privately_and_raises_without_the_original_message(
    make_error, caplog, capsys
):
    event_service = MagicMock()
    event_service.get_by_id.return_value = SimpleNamespace(id=EVENT_ID)
    attendance_service = MagicMock()
    attendance_service.get_planned_for_event_instance.return_value = [SimpleNamespace(user_id=100)]
    with (
        patch.object(event_preblast, "_build_event_instance_service", return_value=event_service),
        patch.object(event_preblast, "_build_attendance_service", return_value=attendance_service),
        patch("f3_data_models.utils.DbManager.find_records", side_effect=make_error()),
        pytest.raises(RuntimeError) as raised,
    ):
        event_preblast.build_preblast_info(
            logger=LOGGER, region_record=MagicMock(team_id="T123"), event_instance_id=EVENT_ID
        )

    assert str(raised.value) == f"Failed to resolve Slack user IDs for attendance on event {EVENT_ID}"
    log_privacy.assert_private(caplog, capsys)
    (record,) = log_privacy.error_events(caplog, "slack.preblast.attendance_slack_ids_failed")
    assert record.json_fields["event_instance_id"] == EVENT_ID
