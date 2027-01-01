import os
import sys
import unittest
from datetime import date
from types import SimpleNamespace
from unittest.mock import ANY, MagicMock, patch

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../../..")))

from application.event_instance import EventInstanceData
from application.event_instance.service import EventInstanceService
from application.preblast.service import PreblastService
from application.series import SeriesData
from features.calendar.event_instance import (
    CALENDAR_ADD_EVENT_INSTANCE_AO,
    CALENDAR_ADD_EVENT_INSTANCE_END_TIME,
    CALENDAR_ADD_EVENT_INSTANCE_LOCATION,
    CALENDAR_ADD_EVENT_INSTANCE_NAME,
    CALENDAR_ADD_EVENT_INSTANCE_PREBLAST,
    CALENDAR_ADD_EVENT_INSTANCE_PREBLAST_CHANNEL,
    CALENDAR_ADD_EVENT_INSTANCE_START_DATE,
    CALENDAR_ADD_EVENT_INSTANCE_START_TIME,
    CALENDAR_ADD_EVENT_INSTANCE_TYPE,
    CLEAR_LOCATION_OPTION_VALUE,
    META_PREBLAST_CHANNEL_ID,
    EventCreatorNotQError,
    _build_event_instance_service,
    build_event_instance_add_form,
    build_event_instance_list_form,
    handle_event_instance_add,
    handle_event_instance_close,
    handle_event_instance_edit_delete,
    manage_event_instances,
)
from infrastructure.api_client.event_instance_repository import (
    ApiEventInstanceRepository,
    get_api_event_instance_repository,
)
from infrastructure.api_client.exceptions import F3ApiError, F3ApiNotFoundError
from utilities.slack import actions
from utilities.slack_tokens.refresh import BotLookupError


def _make_instance(
    id: int = 1,
    name: str = "The Grind",
    org_id: int = 10,
    start_date: date = date(2026, 6, 1),
    start_time: str = "0600",
    end_time: str = "0700",
    series_exception: str | None = None,
    event_type_ids: list[int] | None = None,
    event_tag_ids: list[int] | None = None,
    meta: dict | None = None,
    is_private: bool = False,
    highlight: bool = False,
    preblast_ts: int | float | None = None,
    series_id: int | None = None,
) -> EventInstanceData:
    return EventInstanceData(
        id=id,
        name=name,
        org_id=org_id,
        start_date=start_date,
        start_time=start_time,
        end_time=end_time,
        series_exception=series_exception,
        series_id=series_id,
        event_type_ids=event_type_ids or [5],
        event_tag_ids=event_tag_ids or [],
        meta=meta,
        is_private=is_private,
        highlight=highlight,
        preblast_ts=preblast_ts,
    )


# ---------------------------------------------------------------------------
# EventInstanceService tests
# ---------------------------------------------------------------------------


class EventInstanceServiceTest(unittest.TestCase):
    def _mock_repo(self):
        return MagicMock()

    def test_get_region_instances_delegates_and_sorts(self):
        repo = self._mock_repo()
        repo.get_list.return_value = [
            _make_instance(id=2, name="Z Event", start_date=date(2026, 6, 2)),
            _make_instance(id=1, name="A Event", start_date=date(2026, 6, 1)),
        ]
        service = EventInstanceService(repository=repo)
        result = service.get_region_instances(region_org_id="10", start_date=date(2026, 6, 1))

        repo.get_list.assert_called_once_with(region_org_id=10, start_date=date(2026, 6, 1), ao_org_id=None)
        self.assertEqual(result[0].id, 1)  # A Event comes first after sort
        self.assertEqual(result[1].id, 2)

    def test_get_region_instances_passes_ao_filter(self):
        repo = self._mock_repo()
        repo.get_list.return_value = []
        service = EventInstanceService(repository=repo)
        service.get_region_instances(region_org_id=10, start_date=date(2026, 6, 1), ao_org_id="20")

        repo.get_list.assert_called_once_with(region_org_id=10, start_date=date(2026, 6, 1), ao_org_id=20)

    def test_get_region_instances_caps_at_limit(self):
        repo = self._mock_repo()
        repo.get_list.return_value = [_make_instance(id=i) for i in range(60)]
        service = EventInstanceService(repository=repo)
        result = service.get_region_instances(region_org_id=10, start_date=date(2026, 6, 1), limit=40)
        self.assertEqual(len(result), 40)

    def test_get_by_id(self):
        repo = self._mock_repo()
        repo.get_by_id.return_value = _make_instance(id=7)
        service = EventInstanceService(repository=repo)
        result = service.get_by_id(7)
        repo.get_by_id.assert_called_once_with(7)
        self.assertEqual(result.id, 7)

    def test_create_instance_coerces_types(self):
        repo = self._mock_repo()
        repo.create.return_value = _make_instance(id=99)
        service = EventInstanceService(repository=repo)
        service.create_instance(
            name="New Event",
            org_id="10",
            start_date=date(2026, 7, 4),
            start_time="0600",
            end_time="0700",
            location_id="5",
            event_type_ids=[1],
            event_tag_ids=[2],
        )
        _, kwargs = repo.create.call_args
        self.assertEqual(kwargs["org_id"], 10)
        self.assertEqual(kwargs["location_id"], 5)

    def test_create_instance_none_location_stays_none(self):
        repo = self._mock_repo()
        repo.create.return_value = _make_instance()
        service = EventInstanceService(repository=repo)
        service.create_instance(
            name="Event",
            org_id=10,
            start_date=date(2026, 7, 4),
            start_time="0600",
            end_time="0700",
            location_id=None,
        )
        _, kwargs = repo.create.call_args
        self.assertIsNone(kwargs["location_id"])

    def test_update_instance(self):
        repo = self._mock_repo()
        repo.update.return_value = _make_instance(id=5)
        service = EventInstanceService(repository=repo)
        service.update_instance(
            instance_id=5,
            name="Updated",
            org_id=10,
            start_date=date(2026, 7, 4),
            start_time="0600",
            end_time="0700",
        )
        _, kwargs = repo.update.call_args
        self.assertEqual(kwargs["instance_id"], 5)
        self.assertEqual(kwargs["name"], "Updated")

    def test_persist_posted_preblast_delegates(self):
        repo = self._mock_repo()
        repo.persist_posted_preblast.return_value = _make_instance(id=5, preblast_ts=1234567890)
        service = EventInstanceService(repository=repo)
        result = service.persist_posted_preblast(5, preblast_ts=1234567890, preblast_post_channel_id="C123")
        repo.persist_posted_preblast.assert_called_once_with(
            5,
            preblast_ts=1234567890,
            preblast_post_channel_id="C123",
            expected=None,
            existing_instance=None,
        )
        self.assertEqual(result.preblast_ts, 1234567890)

    def test_close_instance_fetches_meta_and_closes(self):
        repo = self._mock_repo()
        existing = _make_instance(id=3, meta={"existing_key": "val"})
        repo.get_by_id.return_value = existing
        service = EventInstanceService(repository=repo)
        service.close_instance(instance_id=3, close_reason="Weather")

        repo.get_by_id.assert_called_once_with(3)
        _, kwargs = repo.close.call_args
        self.assertEqual(kwargs["instance"], existing)
        self.assertEqual(kwargs["meta"]["series_exception_reason"], "Weather")
        self.assertEqual(kwargs["meta"]["existing_key"], "val")  # preserves existing meta

    def test_close_instance_no_reason_omits_key(self):
        repo = self._mock_repo()
        existing = _make_instance(id=3, meta={})
        repo.get_by_id.return_value = existing
        service = EventInstanceService(repository=repo)
        service.close_instance(instance_id=3, close_reason=None)

        _, kwargs = repo.close.call_args
        self.assertEqual(kwargs["instance"], existing)
        self.assertNotIn("series_exception_reason", kwargs["meta"])

    def test_reopen_instance(self):
        repo = self._mock_repo()
        existing = _make_instance(id=7)
        repo.get_by_id.return_value = existing
        service = EventInstanceService(repository=repo)
        service.reopen_instance(7)
        repo.get_by_id.assert_called_once_with(7)
        repo.reopen.assert_called_once_with(instance=existing)

    def test_close_instance_raises_when_instance_missing(self):
        repo = self._mock_repo()
        repo.get_by_id.return_value = None
        service = EventInstanceService(repository=repo)

        with self.assertRaisesRegex(ValueError, "Event instance 3 was not found"):
            service.close_instance(instance_id=3, close_reason="Weather")

        repo.close.assert_not_called()

    def test_delete_instance(self):
        repo = self._mock_repo()
        service = EventInstanceService(repository=repo)
        service.delete_instance(9)
        repo.delete.assert_called_once_with(9)


# ---------------------------------------------------------------------------
# ApiEventInstanceRepository tests
# ---------------------------------------------------------------------------


class ApiEventInstanceRepositoryTest(unittest.TestCase):
    def setUp(self):
        self.client = MagicMock()
        self.repo = ApiEventInstanceRepository(self.client)

    def _raw_instance(self, id: int = 1, series_exception=None):
        return {
            "id": id,
            "name": "The Grind",
            "orgId": 10,
            "startDate": "2026-06-01",
            "startTime": "0600",
            "endTime": "0700",
            "isActive": True,
            "isPrivate": False,
            "highlight": False,
            "eventTypes": [{"eventTypeId": 5}],
            "eventTags": [],
            "seriesException": series_exception,
            "preblastTs": 1234567890,
            "seriesId": 22,
        }

    def test_get_list_builds_correct_params(self):
        self.client.get.return_value = {"eventInstances": [self._raw_instance()]}
        result = self.repo.get_list(region_org_id=10, start_date=date(2026, 6, 1))

        self.client.get.assert_called_once_with(
            "/v1/event-instance",
            params={"regionOrgId": 10, "startDate": "2026-06-01", "pageSize": 100, "pageIndex": 0},
        )
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0].id, 1)

    def test_get_list_with_ao_filter(self):
        self.client.get.return_value = {"eventInstances": []}
        self.repo.get_list(region_org_id=10, start_date=date(2026, 6, 1), ao_org_id=20)

        _, kwargs = self.client.get.call_args
        self.assertIn("aoOrgId", kwargs["params"])
        self.assertEqual(kwargs["params"]["aoOrgId"], 20)

    def test_get_list_handles_results_fallback(self):
        self.client.get.return_value = {"results": [self._raw_instance(id=2)]}
        result = self.repo.get_list(region_org_id=10, start_date=date(2026, 6, 1))
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0].id, 2)

    def test_get_list_empty_on_unexpected_key(self):
        self.client.get.return_value = {"unexpected": []}
        result = self.repo.get_list(region_org_id=10, start_date=date(2026, 6, 1))
        self.assertEqual(result, [])

    def test_get_by_id_parses_payload(self):
        self.client.get.return_value = {"eventInstance": self._raw_instance(id=5)}
        result = self.repo.get_by_id(5)

        self.client.get.assert_called_once_with("/v1/event-instance/id/5")
        self.assertIsNotNone(result)
        self.assertEqual(result.id, 5)
        self.assertEqual(result.start_date, date(2026, 6, 1))
        self.assertEqual(result.event_type_ids, [5])
        self.assertEqual(result.preblast_ts, 1234567890)
        self.assertEqual(result.series_id, 22)

    def test_get_by_id_returns_none_on_not_found(self):
        self.client.get.side_effect = F3ApiNotFoundError(404, "not found")
        result = self.repo.get_by_id(999)
        self.assertIsNone(result)

    def test_get_by_id_supports_result_fallback(self):
        self.client.get.return_value = {"result": self._raw_instance(id=7)}
        result = self.repo.get_by_id(7)
        self.assertEqual(result.id, 7)

    def test_parse_instance_handles_snake_case_fields(self):
        """Raw payload uses snake_case field names (older API format)."""
        raw = {
            "id": 1,
            "name": "Snake",
            "org_id": 10,
            "start_date": "2026-07-01",
            "start_time": "0530",
            "end_time": "0630",
            "is_active": True,
            "is_private": False,
            "highlight": False,
            "event_types": [],
            "event_tags": [],
            "preblast_ts": 42,
            "series_id": 9,
        }
        self.client.get.return_value = {"eventInstance": raw}
        result = self.repo.get_by_id(1)
        self.assertEqual(result.start_time, "0530")
        self.assertEqual(result.org_id, 10)
        self.assertEqual(result.preblast_ts, 42)
        self.assertEqual(result.series_id, 9)

    def test_parse_instance_handles_singular_event_type_id(self):
        """API returns singular eventTypeId / eventTagId (not arrays)."""
        raw = {
            "id": 1,
            "name": "Singular",
            "orgId": 10,
            "startDate": "2026-07-01",
            "startTime": "0530",
            "endTime": "0630",
            "isActive": True,
            "isPrivate": False,
            "highlight": False,
            "eventTypeId": 3,
            "eventTagId": 7,
        }
        self.client.get.return_value = {"eventInstance": raw}
        result = self.repo.get_by_id(1)
        self.assertEqual(result.event_type_ids, [3])
        self.assertEqual(result.event_tag_ids, [7])

    def test_create_posts_without_id(self):
        self.client.post.return_value = {"eventInstance": self._raw_instance(id=99)}
        result = self.repo.create(
            name="New",
            org_id=10,
            start_date=date(2026, 7, 4),
            start_time="0600",
            end_time="0700",
            description=None,
            location_id=None,
            event_type_ids=[1],
            event_tag_ids=[],
            is_active=True,
            is_private=False,
            meta=None,
            highlight=False,
            preblast_rich=None,
            preblast=None,
        )
        _, kwargs = self.client.post.call_args
        self.assertEqual(kwargs["json"]["name"], "New")
        self.assertNotIn("id", kwargs["json"])
        # API expects singular eventTypeId / eventTagId (not arrays)
        self.assertEqual(kwargs["json"]["eventTypeId"], 1)
        self.assertIsNone(kwargs["json"]["eventTagId"])  # no tag selected
        self.assertEqual(result.id, 99)

    def test_update_posts_with_id(self):
        self.client.post.return_value = {"eventInstance": self._raw_instance(id=5)}
        self.repo.update(
            instance_id=5,
            name="Updated",
            org_id=10,
            start_date=date(2026, 7, 4),
            start_time="0600",
            end_time="0700",
            description=None,
            location_id=None,
            event_type_ids=[1],
            event_tag_ids=[],
            is_active=True,
            is_private=False,
            meta=None,
            highlight=False,
            preblast_rich=None,
            preblast=None,
            existing_instance=_make_instance(id=5, series_id=None),
        )
        self.client.get.assert_not_called()
        _, kwargs = self.client.post.call_args
        self.assertEqual(kwargs["json"]["id"], 5)
        self.assertEqual(kwargs["json"]["name"], "Updated")
        self.assertEqual(kwargs["json"]["eventTypeId"], 1)
        self.assertIsNone(kwargs["json"]["eventTagId"])  # empty list → clears tag
        self.assertNotIn("locationId", kwargs["json"])

    def test_update_writes_numeric_preblast_ts(self):
        self.client.post.return_value = {"eventInstance": self._raw_instance(id=5)}
        self.repo.update(
            instance_id=5,
            name="Updated",
            org_id=10,
            start_date=date(2026, 7, 4),
            start_time="0600",
            end_time="0700",
            description=None,
            location_id=None,
            event_type_ids=[1],
            event_tag_ids=[],
            is_active=True,
            is_private=False,
            meta=None,
            highlight=False,
            preblast_rich=None,
            preblast=None,
            preblast_ts=987654321,
            existing_instance=_make_instance(id=5, series_id=None),
        )
        self.client.get.assert_not_called()
        self.client.get.assert_not_called()
        _, kwargs = self.client.post.call_args
        self.assertEqual(kwargs["json"]["preblastTs"], 987654321)

    def test_series_time_exception_is_set_and_reverted(self):
        series_repo = MagicMock()
        series_repo.get_by_id.return_value = SeriesData(id=22, start_time="0600")
        repo = ApiEventInstanceRepository(self.client, series_repository=series_repo)
        existing = _make_instance(id=5, series_exception=None, series_id=22)
        self.client.post.return_value = {"eventInstance": self._raw_instance(id=5)}

        repo.update(
            5,
            "Updated",
            10,
            date(2026, 7, 4),
            "0615",
            "0715",
            None,
            None,
            [1],
            [],
            True,
            False,
            None,
            False,
            None,
            None,
            existing_instance=existing,
        )
        self.assertEqual(self.client.post.call_args.kwargs["json"]["seriesException"], "different-time")

        repo.update(
            5,
            "Updated",
            10,
            date(2026, 7, 4),
            "0600",
            "0700",
            None,
            None,
            [1],
            [],
            True,
            False,
            None,
            False,
            None,
            None,
            existing_instance=existing,
        )
        self.assertIsNone(self.client.post.call_args.kwargs["json"]["seriesException"])

    def test_reopen_recomputes_series_time_exception(self):
        series_repo = MagicMock()
        series_repo.get_by_id.return_value = SeriesData(id=22, start_time="0600")
        repo = ApiEventInstanceRepository(self.client, series_repository=series_repo)
        repo.reopen(_make_instance(id=4, start_time="0615", series_exception="closed", series_id=22))
        self.assertEqual(self.client.post.call_args.kwargs["json"]["seriesException"], "different-time")

    def test_reopen_clears_non_series_exception(self):
        repo = ApiEventInstanceRepository(self.client)
        repo.reopen(_make_instance(id=4, series_exception="closed", series_id=None))
        self.assertIsNone(self.client.post.call_args.kwargs["json"]["seriesException"])

    def test_update_preblast_fields_merges_meta_and_preserves_required_fields(self):
        self.client.get.return_value = {"eventInstance": {**self._raw_instance(id=10), "meta": {"keep": "yes"}}}
        self.client.post.return_value = {"eventInstance": self._raw_instance(id=10)}
        result = self.repo.update_preblast_fields(
            10,
            name="New Title",
            preblast="pb",
            meta_updates={"new": "value"},
            preblast_channel_id="CDEST",
        )
        _, kwargs = self.client.post.call_args
        self.assertEqual(kwargs["json"]["id"], 10)
        self.assertEqual(kwargs["json"]["name"], "New Title")
        self.assertEqual(kwargs["json"]["meta"], {"keep": "yes", "new": "value", "preblast_channel_id": "CDEST"})
        self.assertEqual(result.id, 10)
        self.assertEqual(self.client.get.call_count, 1)  # fetch before update; POST response supplies result

    def test_update_preblast_fields_can_reuse_existing_instance(self):
        existing = _make_instance(id=10, meta={"keep": "yes"})
        self.client.post.return_value = {"eventInstance": self._raw_instance(id=10)}
        result = self.repo.update_preblast_fields(
            10,
            name="New Title",
            meta_updates={"new": "value"},
            existing_instance=existing,
        )
        self.client.get.assert_not_called()
        _, kwargs = self.client.post.call_args
        self.assertEqual(kwargs["json"]["name"], "New Title")
        self.assertEqual(kwargs["json"]["meta"], {"keep": "yes", "new": "value"})
        self.assertEqual(result.id, 10)

    def test_update_preblast_fields_can_clear_location(self):
        self.client.get.return_value = {"eventInstance": {**self._raw_instance(id=10), "locationId": 99}}
        self.client.post.return_value = {"success": True}
        self.repo.update_preblast_fields(10, clear_location_id=True)
        _, kwargs = self.client.post.call_args
        self.assertIn("locationId", kwargs["json"])
        self.assertIsNone(kwargs["json"]["locationId"])

    def test_update_preblast_fields_preserves_location_when_not_clearing(self):
        self.client.get.return_value = {"eventInstance": {**self._raw_instance(id=10), "locationId": 99}}
        self.client.post.return_value = {"success": True}
        self.repo.update_preblast_fields(10)
        _, kwargs = self.client.post.call_args
        self.assertEqual(kwargs["json"]["locationId"], 99)

    def test_update_preblast_fields_raises_without_event_type(self):
        self.client.get.return_value = {"eventInstance": {**self._raw_instance(id=10), "eventTypes": []}}
        with self.assertRaisesRegex(ValueError, "missing required field 'event_type_ids'"):
            self.repo.update_preblast_fields(10)
        self.client.post.assert_not_called()

    def test_update_preblast_fields_can_clear_event_tag(self):
        self.client.get.return_value = {
            "eventInstance": {**self._raw_instance(id=10), "eventTags": [{"eventTagId": 7}]}
        }
        self.client.post.return_value = {"eventInstance": self._raw_instance(id=10)}
        self.repo.update_preblast_fields(10, event_tag_ids=[])
        _, kwargs = self.client.post.call_args
        self.assertIn("eventTagId", kwargs["json"])
        self.assertIsNone(kwargs["json"]["eventTagId"])

    def test_save_only_sends_the_post_and_returns_the_actual_predecessor(self):
        existing = _make_instance(id=11, meta={"keep": "yes"}, event_type_ids=[5, 8], preblast_ts=1700000000.0001)
        self.client.post.return_value = {"previousTs": 1700000001.0002, "previousChannel": "CMIDDLE"}
        result = self.repo.persist_posted_preblast(
            11, preblast_ts=1700000002.0003, preblast_post_channel_id="CPOST", existing_instance=existing
        )
        self.client.get.assert_not_called()
        self.client.post.assert_called_once_with(
            "/v1/slack/preblast", json={"eventInstanceId": 11, "channelId": "CPOST", "ts": "1700000002.000300"}
        )
        self.assertEqual(result.previous_preblast_ts, 1700000001.0002)
        self.assertEqual(result.previous_preblast_channel, "CMIDDLE")
        self.assertEqual(result.event_type_ids, [5, 8])
        self.assertEqual(result.meta, {"keep": "yes", "preblast_post_channel_id": "CPOST"})

    def test_fallback_sends_the_failed_destination_not_the_newly_loaded_pointer(self):
        self.client.get.return_value = {"eventInstance": self._raw_instance(id=11)}
        self.client.post.return_value = {"previousTs": 1700000000.0001, "previousChannel": None}
        service = PreblastService(event_instance_service=EventInstanceService(repository=self.repo))
        service.persist_posted_preblast(
            instance_id=11, preblast_ts=1700000002.0003, channel_id="CPOST", expected=(1700000000.0001, None)
        )
        self.assertEqual(
            self.client.post.call_args.kwargs["json"]["expected"], {"ts": "1700000000.000100", "channel": None}
        )

    def test_save_without_a_snapshot_loads_the_event(self):
        self.client.get.return_value = {"eventInstance": self._raw_instance(id=11)}
        self.client.post.return_value = {"previousTs": None, "previousChannel": None}
        result = self.repo.persist_posted_preblast(11, preblast_ts=1700000000.0001, preblast_post_channel_id="CPOST")
        self.assertEqual(result.id, 11)
        self.assertEqual(self.client.get.call_count, 1)
        self.assertIsNone(result.previous_preblast_ts)

    def test_close_posts_correct_payload(self):
        instance = _make_instance(id=3, meta={"existing_key": "val"})
        self.repo.close(instance=instance, meta={"series_exception_reason": "Rain", "existing_key": "val"})
        self.client.post.assert_called_once_with(
            "/v1/event-instance",
            json={
                "id": 3,
                "name": "The Grind",
                "orgId": 10,
                "startDate": "2026-06-01",
                "startTime": "0600",
                "endTime": "0700",
                "isPrivate": False,
                "highlight": False,
                "eventTypeId": 5,
                "eventTagId": None,
                "meta": {"series_exception_reason": "Rain", "existing_key": "val"},
                "seriesException": "closed",
            },
        )

    def test_reopen_posts_correct_payload(self):
        instance = _make_instance(id=4, series_exception="closed", meta={"existing_key": "val"})
        self.repo.reopen(instance=instance)
        self.client.post.assert_called_once_with(
            "/v1/event-instance",
            json={
                "id": 4,
                "name": "The Grind",
                "orgId": 10,
                "startDate": "2026-06-01",
                "startTime": "0600",
                "endTime": "0700",
                "isPrivate": False,
                "highlight": False,
                "eventTypeId": 5,
                "eventTagId": None,
                "meta": {"existing_key": "val"},
                "seriesException": None,
            },
        )

    def test_close_raises_when_existing_instance_is_missing_required_fields(self):
        instance = _make_instance(id=8)
        instance.org_id = 0

        with self.assertRaisesRegex(ValueError, "missing required field 'org_id'"):
            self.repo.close(instance=instance, meta={})

        self.client.post.assert_not_called()

    def test_delete_calls_correct_endpoint(self):
        self.repo.delete(instance_id=6)
        self.client.delete.assert_called_once_with("/v1/event-instance/id/6")

    @patch("infrastructure.api_client.event_instance_repository.get_f3_api_client")
    def test_singleton_returns_same_instance(self, mock_get_client):
        mock_get_client.return_value = MagicMock()
        with patch("infrastructure.api_client.event_instance_repository._repo", None):
            repo1 = get_api_event_instance_repository()
            repo2 = get_api_event_instance_repository()
        self.assertIs(repo1, repo2)


# ---------------------------------------------------------------------------
# Composition root test
# ---------------------------------------------------------------------------


class CompositionRootTest(unittest.TestCase):
    @patch("features.calendar.event_instance.get_api_event_instance_repository")
    @patch("features.calendar.event_instance.EventInstanceService")
    def test_build_event_instance_service_uses_api_repository(self, mock_svc_cls, mock_get_repo):
        result = _build_event_instance_service()
        mock_get_repo.assert_called_once()
        mock_svc_cls.assert_called_once_with(repository=mock_get_repo.return_value)
        self.assertIs(result, mock_svc_cls.return_value)


# ---------------------------------------------------------------------------
# Handler tests
# ---------------------------------------------------------------------------


class ManageEventInstancesTest(unittest.TestCase):
    def _region_record(self):
        r = MagicMock()
        r.org_id = 10
        return r

    @patch("features.calendar.event_instance.build_event_instance_add_form")
    def test_add_action_calls_add_form(self, mock_add_form):
        body = {"actions": [{"selected_option": {"value": "add"}}]}
        manage_event_instances(body, MagicMock(), MagicMock(), {}, self._region_record())
        mock_add_form.assert_called_once()

    @patch("features.calendar.event_instance.build_event_instance_list_form")
    def test_edit_action_calls_list_form(self, mock_list_form):
        body = {"actions": [{"selected_option": {"value": "edit"}}]}
        manage_event_instances(body, MagicMock(), MagicMock(), {}, self._region_record())
        mock_list_form.assert_called_once()


class HandleEventInstanceEditDeleteTest(unittest.TestCase):
    def _region_record(self):
        r = MagicMock()
        r.org_id = 10
        return r

    @patch("features.calendar.event_instance.build_event_instance_add_form")
    @patch("features.calendar.event_instance._build_event_instance_service")
    def test_edit_missing_workout_does_not_open_add_form(self, service, add_form):
        service.return_value.get_by_id.return_value = None
        body = {
            "actions": [{"action_id": "event-instance-edit-delete_3", "selected_option": {"value": "Edit"}}],
            "user": {"id": "U_ACTOR"},
            "view": {"id": "V_LIST"},
        }
        client = MagicMock()
        handle_event_instance_edit_delete(body, client, MagicMock(), {}, self._region_record())
        add_form.assert_not_called()
        client.chat_postMessage.assert_called_once_with(
            channel="U_ACTOR", text="This workout is no longer available.", blocks=ANY
        )

    @patch("features.calendar.event_instance.build_event_instance_add_form")
    @patch("features.calendar.event_instance._build_event_instance_service")
    def test_edit_fetches_instance_and_opens_form(self, mock_build_service, mock_add_form):
        mock_service = MagicMock()
        mock_build_service.return_value = mock_service
        mock_service.get_by_id.return_value = _make_instance(id=3)

        body = {
            "actions": [{"action_id": "event-instance-edit-delete_3", "selected_option": {"value": "Edit"}}],
            "view": {"id": "V1"},
        }
        handle_event_instance_edit_delete(body, MagicMock(), MagicMock(), {}, self._region_record())

        mock_service.get_by_id.assert_called_once_with(3)
        mock_add_form.assert_called_once()

    @patch("features.calendar.event_instance.build_event_instance_list_form")
    @patch("features.calendar.event_instance._build_event_instance_service")
    def test_reopen_calls_reopen_then_refreshes_list(self, mock_build_service, mock_list_form):
        mock_service = MagicMock()
        mock_build_service.return_value = mock_service

        body = {
            "actions": [{"action_id": "event-instance-edit-delete_7", "selected_option": {"value": "Reopen"}}],
            "view": {"id": "V2"},
        }
        handle_event_instance_edit_delete(body, MagicMock(), MagicMock(), {}, self._region_record())

        mock_service.reopen_instance.assert_called_once_with(7)
        mock_list_form.assert_called_once()

    @patch("features.calendar.event_instance.build_event_instance_list_form")
    @patch("features.calendar.event_instance._build_event_instance_service")
    def test_delete_calls_delete_then_refreshes_list(self, mock_build_service, mock_list_form):
        mock_service = MagicMock()
        mock_build_service.return_value = mock_service

        body = {
            "actions": [{"action_id": "event-instance-edit-delete_5", "selected_option": {"value": "Delete"}}],
            "view": {"id": "V3"},
        }
        handle_event_instance_edit_delete(body, MagicMock(), MagicMock(), {}, self._region_record())

        mock_service.delete_instance.assert_called_once_with(5)
        mock_list_form.assert_called_once()

    @patch("features.calendar.event_instance._build_event_instance_service")
    def test_close_opens_close_modal(self, mock_build_service):
        mock_service = MagicMock()
        mock_build_service.return_value = mock_service
        client = MagicMock()

        body = {
            "actions": [{"action_id": "event-instance-edit-delete_4", "selected_option": {"value": "Close"}}],
            "view": {"id": "V4"},
        }
        handle_event_instance_edit_delete(body, client, MagicMock(), {}, self._region_record())

        # Close action opens the close-reason modal — views_update IS called, close_instance is NOT
        client.views_update.assert_called_once()
        mock_service.close_instance.assert_not_called()


class EventInstancePreblastChannelTest(unittest.TestCase):
    def _region_record(self):
        r = MagicMock()
        r.org_id = 10
        return r

    def test_new_event_with_failed_app_lookup_tells_the_creator_by_dm(self):
        body = {
            "user": {"id": "U123"},
            "submission_view_id": "V_CLOSED",
            "view": {
                "private_metadata": '{"is_preblast": "True"}',
                "blocks": [
                    {"block_id": CALENDAR_ADD_EVENT_INSTANCE_LOCATION, "element": {}},
                    {"block_id": CALENDAR_ADD_EVENT_INSTANCE_TYPE, "element": {}},
                ],
                "state": {
                    "values": {
                        field: {field: value}
                        for field, value in (
                            (CALENDAR_ADD_EVENT_INSTANCE_NAME, {"type": "plain_text_input", "value": "Carpool"}),
                            (
                                CALENDAR_ADD_EVENT_INSTANCE_START_DATE,
                                {"type": "datepicker", "selected_date": "2026-07-25"},
                            ),
                            (CALENDAR_ADD_EVENT_INSTANCE_START_TIME, {"type": "timepicker", "selected_time": "06:00"}),
                        )
                    }
                },
            },
        }
        client = MagicMock()
        with (
            patch("features.calendar.event_instance.get_user", return_value=SimpleNamespace(user_id=99)),
            patch("features.calendar.event_instance._build_event_instance_service") as events,
            patch("features.calendar.event_instance.post_bot_log"),
            patch("features.calendar.event_preblast._build_attendance_service") as attendance,
            patch("features.calendar.event_preblast.build_preblast_info", side_effect=BotLookupError),
        ):
            events.return_value.create_instance.return_value = _make_instance(id=42)
            handle_event_instance_add(body, client, MagicMock(), {}, self._region_record())

        events.return_value.create_instance.assert_called_once()
        attendance.return_value.take_q.assert_called_once_with(42, 99)
        client.views_update.assert_not_called()
        client.chat_postMessage.assert_called_once()
        dm = client.chat_postMessage.call_args.kwargs
        assert dm["channel"] == "U123"
        assert "event was created" in dm["text"] and "not posted" in dm["text"]
        assert "Don't create" in dm["text"] and "calendar" in dm["text"]

    @patch("features.calendar.event_instance._build_event_tag_service")
    @patch("features.calendar.event_instance._build_event_type_service")
    @patch("features.calendar.event_instance._build_location_service")
    @patch("features.calendar.event_instance._build_ao_service")
    def test_unscheduled_preblast_orders_ao_and_location_options(
        self, mock_build_ao, mock_build_location, mock_build_event_type, mock_build_event_tag
    ):
        mock_build_ao.return_value.get_region_aos.return_value = [
            SimpleNamespace(id=1, name="Zulu"),
            SimpleNamespace(id=2, name="alpha"),
        ]
        mock_build_location.return_value.get_org_locations.return_value = [
            SimpleNamespace(id=3, name="Zebra park"),
            SimpleNamespace(id=4, name="", description="middle Park", address_street=None),
            SimpleNamespace(id=5, name="alpha park"),
        ]
        mock_build_event_type.return_value.get_all_event_types_for_org.return_value = []
        mock_build_event_tag.return_value.get_all_tags_for_org.return_value = []
        client = MagicMock()

        build_event_instance_add_form(
            {"trigger_id": "T1"}, client, MagicMock(), {}, self._region_record(), new_preblast=True
        )

        view = client.views_push.call_args.kwargs["view"]
        for action, expected in (
            (CALENDAR_ADD_EVENT_INSTANCE_AO, [("2", "alpha"), ("1", "Zulu")]),
            (
                CALENDAR_ADD_EVENT_INSTANCE_LOCATION,
                [
                    (CLEAR_LOCATION_OPTION_VALUE, "Clear selection"),
                    ("5", "alpha park"),
                    ("4", "middle Park"),
                    ("3", "Zebra park"),
                ],
            ),
        ):
            block = next(block for block in view["blocks"] if block.get("block_id") == action)
            self.assertEqual(
                [(option["value"], option["text"]["text"]) for option in block["element"]["options"]], expected
            )

    @patch("features.calendar.event_instance._build_event_tag_service")
    @patch("features.calendar.event_instance._build_event_type_service")
    @patch("features.calendar.event_instance._build_location_service")
    @patch("features.calendar.event_instance._build_ao_service")
    def test_existing_event_form_can_clear_location(
        self, mock_build_ao, mock_build_location, mock_build_event_type, mock_build_event_tag
    ):
        mock_build_ao.return_value.get_region_aos.return_value = [SimpleNamespace(id=10, name="Alpha")]
        mock_build_location.return_value.get_org_locations.return_value = [SimpleNamespace(id=20, name="Park")]
        mock_build_event_type.return_value.get_all_event_types_for_org.return_value = [
            SimpleNamespace(id=5, name="Bootcamp")
        ]
        mock_build_event_tag.return_value.get_all_tags_for_org.return_value = []
        client = MagicMock()
        event = _make_instance(id=42)
        event.location_id = 20

        build_event_instance_add_form(
            {"trigger_id": "T1"},
            client,
            MagicMock(),
            {},
            self._region_record(),
            edit_event_instance=event,
        )

        view = client.views_push.call_args.kwargs["view"]
        location = next(
            b["element"] for b in view["blocks"] if b.get("block_id") == CALENDAR_ADD_EVENT_INSTANCE_LOCATION
        )
        self.assertEqual(location["options"][0]["value"], CLEAR_LOCATION_OPTION_VALUE)
        self.assertEqual(location["initial_option"]["value"], "20")

    @patch("features.calendar.event_instance.post_bot_log")
    @patch("features.calendar.event_instance._build_event_instance_service")
    def test_edit_location_selection_is_persisted(self, mock_build_service, mock_post_bot_log):
        for selected_value, expected_location in [(CLEAR_LOCATION_OPTION_VALUE, None), ("21", 21), (None, 20)]:
            with self.subTest(selected_value=selected_value):
                stored = {
                    "id": 42,
                    "name": "Pop Up",
                    "orgId": 10,
                    "locationId": 20,
                    "eventTypes": [{"eventTypeId": 5}],
                    "startDate": "2026-07-25",
                    "startTime": "0600",
                    "endTime": "0700",
                }
                api = MagicMock()
                api.get.side_effect = lambda *args, stored=stored, **kwargs: {"eventInstance": dict(stored)}

                def save(*args, stored=stored, **kwargs):
                    stored.update(kwargs["json"])
                    return {"eventInstance": dict(stored)}

                api.post.side_effect = save
                mock_build_service.return_value = EventInstanceService(ApiEventInstanceRepository(api))
                body = {
                    "user": {"id": "U123"},
                    "view": {
                        "private_metadata": '{"event_instance_id": 42}',
                        "blocks": [
                            {
                                "block_id": CALENDAR_ADD_EVENT_INSTANCE_LOCATION,
                                "element": {"initial_option": {"value": "20"}},
                            },
                            {"block_id": CALENDAR_ADD_EVENT_INSTANCE_TYPE, "element": {}},
                        ],
                        "state": {
                            "values": {
                                CALENDAR_ADD_EVENT_INSTANCE_AO: {
                                    CALENDAR_ADD_EVENT_INSTANCE_AO: {"selected_option": {"value": "10"}}
                                },
                                CALENDAR_ADD_EVENT_INSTANCE_LOCATION: {
                                    CALENDAR_ADD_EVENT_INSTANCE_LOCATION: {
                                        "selected_option": {"value": selected_value} if selected_value else None
                                    }
                                },
                                CALENDAR_ADD_EVENT_INSTANCE_TYPE: {
                                    CALENDAR_ADD_EVENT_INSTANCE_TYPE: {"selected_option": {"value": "5"}}
                                },
                                CALENDAR_ADD_EVENT_INSTANCE_START_DATE: {
                                    CALENDAR_ADD_EVENT_INSTANCE_START_DATE: {"selected_date": "2026-07-25"}
                                },
                                CALENDAR_ADD_EVENT_INSTANCE_START_TIME: {
                                    CALENDAR_ADD_EVENT_INSTANCE_START_TIME: {"selected_time": "06:00"}
                                },
                                CALENDAR_ADD_EVENT_INSTANCE_NAME: {
                                    CALENDAR_ADD_EVENT_INSTANCE_NAME: {"value": "Pop Up"}
                                },
                            }
                        },
                    },
                }

                handle_event_instance_add(body, MagicMock(), MagicMock(), {}, self._region_record())

                payload = api.post.call_args.kwargs["json"]
                self.assertIn("locationId", payload)
                self.assertEqual(payload["locationId"], expected_location)
                self.assertEqual(stored["locationId"], expected_location)

    @patch("features.calendar.event_instance._build_event_tag_service")
    @patch("features.calendar.event_instance._build_event_type_service")
    @patch("features.calendar.event_instance._build_location_service")
    @patch("features.calendar.event_instance._build_ao_service")
    def test_unscheduled_preblast_form_includes_channel_selector(
        self,
        mock_build_ao,
        mock_build_location,
        mock_build_event_type,
        mock_build_event_tag,
    ):
        mock_build_ao.return_value.get_region_aos.return_value = [SimpleNamespace(id=10, name="Alpha")]
        mock_build_location.return_value.get_org_locations.return_value = []
        mock_build_event_type.return_value.get_all_event_types_for_org.return_value = [
            SimpleNamespace(id=5, name="Bootcamp")
        ]
        mock_build_event_tag.return_value.get_all_tags_for_org.return_value = []

        client = MagicMock()
        body = {"trigger_id": "T1", "view": {"private_metadata": "{}"}}
        build_event_instance_add_form(body, client, MagicMock(), {}, self._region_record(), new_preblast=True)

        view = client.views_push.call_args.kwargs["view"]
        channel_block = next(
            b for b in view["blocks"] if b.get("block_id") == CALENDAR_ADD_EVENT_INSTANCE_PREBLAST_CHANNEL
        )
        self.assertEqual(channel_block["element"]["type"], "channels_select")
        self.assertTrue(channel_block["optional"])
        location_block = next(b for b in view["blocks"] if b.get("block_id") == CALENDAR_ADD_EVENT_INSTANCE_LOCATION)
        clear_option = next(
            option for option in location_block["element"]["options"] if option["value"] == CLEAR_LOCATION_OPTION_VALUE
        )
        self.assertEqual(clear_option["text"]["text"], "Clear selection")

    @patch("features.calendar.event_instance._build_event_tag_service")
    @patch("features.calendar.event_instance._build_event_type_service")
    @patch("features.calendar.event_instance._build_location_service")
    @patch("features.calendar.event_instance._build_ao_service")
    def test_preblast_ao_change_keeps_clear_option_and_default_location(
        self, mock_build_ao, mock_build_location, mock_build_event_type, mock_build_event_tag
    ):
        mock_build_ao.return_value.get_region_aos.return_value = [SimpleNamespace(id=10, name="Alpha")]
        mock_build_ao.return_value.get_ao_by_id.return_value = SimpleNamespace(default_location_id=20)
        mock_build_location.return_value.get_org_locations.return_value = [SimpleNamespace(id=20, name="Park")]
        mock_build_event_type.return_value.get_all_event_types_for_org.return_value = []
        mock_build_event_tag.return_value.get_all_tags_for_org.return_value = []
        body = {
            "actions": [{"action_id": CALENDAR_ADD_EVENT_INSTANCE_AO}],
            "view": {
                "id": "V1",
                "private_metadata": '{"is_preblast": "True"}',
                "blocks": [],
                "state": {
                    "values": {
                        CALENDAR_ADD_EVENT_INSTANCE_AO: {
                            CALENDAR_ADD_EVENT_INSTANCE_AO: {"selected_option": {"value": "10"}}
                        }
                    }
                },
            },
        }
        client = MagicMock()

        build_event_instance_add_form(body, client, MagicMock(), {}, self._region_record())

        view = client.views_update.call_args.kwargs["view"]
        location = next(
            b["element"] for b in view["blocks"] if b.get("block_id") == CALENDAR_ADD_EVENT_INSTANCE_LOCATION
        )
        self.assertEqual(location["options"][0]["value"], CLEAR_LOCATION_OPTION_VALUE)
        self.assertEqual(location["initial_option"]["value"], "20")

    @patch("features.calendar.event_instance._build_event_tag_service")
    @patch("features.calendar.event_instance._build_event_type_service")
    @patch("features.calendar.event_instance._build_location_service")
    @patch("features.calendar.event_instance._build_ao_service")
    def test_preblast_with_100_locations_keeps_all_options(
        self, mock_build_ao, mock_build_location, mock_build_event_type, mock_build_event_tag
    ):
        mock_build_ao.return_value.get_region_aos.return_value = [SimpleNamespace(id=10, name="Alpha")]
        mock_build_ao.return_value.get_ao_by_id.return_value = SimpleNamespace(default_location_id=100)
        mock_build_location.return_value.get_org_locations.return_value = [
            SimpleNamespace(id=i, name=f"Park {i}") for i in range(1, 101)
        ]
        mock_build_event_type.return_value.get_all_event_types_for_org.return_value = []
        mock_build_event_tag.return_value.get_all_tags_for_org.return_value = []
        body = {
            "actions": [{"action_id": CALENDAR_ADD_EVENT_INSTANCE_AO}],
            "view": {
                "id": "V1",
                "private_metadata": '{"is_preblast": "True"}',
                "blocks": [],
                "state": {
                    "values": {
                        CALENDAR_ADD_EVENT_INSTANCE_AO: {
                            CALENDAR_ADD_EVENT_INSTANCE_AO: {"selected_option": {"value": "10"}}
                        }
                    }
                },
            },
        }
        client = MagicMock()

        build_event_instance_add_form(body, client, MagicMock(), {}, self._region_record())

        view = client.views_update.call_args.kwargs["view"]
        location = next(
            b["element"] for b in view["blocks"] if b.get("block_id") == CALENDAR_ADD_EVENT_INSTANCE_LOCATION
        )
        self.assertNotIn("options", location)
        groups = location["option_groups"]
        self.assertLessEqual(len(groups), 100)
        self.assertTrue(all(0 < len(group["options"]) <= 100 for group in groups))
        values = [option["value"] for group in groups for option in group["options"]]
        self.assertEqual(
            values, [CLEAR_LOCATION_OPTION_VALUE] + [str(i) for i in sorted(range(1, 101), key=lambda i: f"Park {i}")]
        )
        self.assertEqual(location["initial_option"]["value"], "100")

    @patch("features.calendar.event_instance.event_preblast.send_preblast")
    @patch("features.calendar.event_instance.get_user")
    @patch("features.calendar.event_instance.event_preblast._build_attendance_service")
    @patch("features.calendar.event_instance._build_event_instance_service")
    def test_unscheduled_preblast_channel_saved_and_location_can_be_cleared(
        self,
        mock_build_service,
        mock_attendance_service,
        mock_get_user,
        mock_send_preblast,
    ):
        service = MagicMock()
        service.create_instance.return_value = _make_instance(id=42)
        mock_build_service.return_value = service
        mock_get_user.return_value = SimpleNamespace(user_id=99)
        take_q = mock_attendance_service.return_value.take_q

        body = {
            "user": {"id": "U123"},
            "view": {
                "private_metadata": '{"is_preblast": "True"}',
                "blocks": [
                    {"block_id": CALENDAR_ADD_EVENT_INSTANCE_LOCATION, "element": {}},
                    {"block_id": CALENDAR_ADD_EVENT_INSTANCE_TYPE, "element": {}},
                ],
                "state": {
                    "values": {
                        CALENDAR_ADD_EVENT_INSTANCE_AO: {
                            CALENDAR_ADD_EVENT_INSTANCE_AO: {
                                "type": "static_select",
                                "selected_option": {"value": "10"},
                            }
                        },
                        CALENDAR_ADD_EVENT_INSTANCE_LOCATION: {
                            CALENDAR_ADD_EVENT_INSTANCE_LOCATION: {
                                "type": "static_select",
                                "selected_option": {"value": "20"},
                            }
                        },
                        CALENDAR_ADD_EVENT_INSTANCE_TYPE: {
                            CALENDAR_ADD_EVENT_INSTANCE_TYPE: {
                                "type": "static_select",
                                "selected_option": {"value": "5"},
                            }
                        },
                        CALENDAR_ADD_EVENT_INSTANCE_START_DATE: {
                            CALENDAR_ADD_EVENT_INSTANCE_START_DATE: {
                                "type": "datepicker",
                                "selected_date": "2026-07-25",
                            }
                        },
                        CALENDAR_ADD_EVENT_INSTANCE_START_TIME: {
                            CALENDAR_ADD_EVENT_INSTANCE_START_TIME: {"type": "timepicker", "selected_time": "06:00"}
                        },
                        CALENDAR_ADD_EVENT_INSTANCE_END_TIME: {
                            CALENDAR_ADD_EVENT_INSTANCE_END_TIME: {"type": "timepicker", "selected_time": "07:00"}
                        },
                        CALENDAR_ADD_EVENT_INSTANCE_NAME: {
                            CALENDAR_ADD_EVENT_INSTANCE_NAME: {"type": "plain_text_input", "value": "Pop Up"}
                        },
                        CALENDAR_ADD_EVENT_INSTANCE_PREBLAST: {
                            CALENDAR_ADD_EVENT_INSTANCE_PREBLAST: {
                                "type": "rich_text_input",
                                "rich_text_value": {"elements": []},
                            }
                        },
                        CALENDAR_ADD_EVENT_INSTANCE_PREBLAST_CHANNEL: {
                            CALENDAR_ADD_EVENT_INSTANCE_PREBLAST_CHANNEL: {
                                "type": "channels_select",
                                "selected_channel": "CSELECTED",
                            }
                        },
                    }
                },
            },
        }

        handle_event_instance_add(body, MagicMock(), MagicMock(), {}, self._region_record())

        self.assertEqual(
            service.create_instance.call_args.kwargs["meta"],
            {META_PREBLAST_CHANNEL_ID: "CSELECTED"},
        )
        self.assertEqual(service.create_instance.call_args.kwargs["location_id"], 20)
        take_q.assert_called_once_with(42, 99)
        mock_send_preblast.assert_called_once()

        service.reset_mock()
        take_q.reset_mock()
        mock_send_preblast.reset_mock()
        body["view"]["blocks"][0]["element"]["initial_option"] = {"value": "20"}
        body["view"]["state"]["values"][CALENDAR_ADD_EVENT_INSTANCE_LOCATION][CALENDAR_ADD_EVENT_INSTANCE_LOCATION][
            "selected_option"
        ] = {"value": CLEAR_LOCATION_OPTION_VALUE}
        handle_event_instance_add(body, MagicMock(), MagicMock(), {}, self._region_record())
        self.assertIsNone(service.create_instance.call_args.kwargs["location_id"])

        service.reset_mock()
        take_q.reset_mock()
        mock_send_preblast.reset_mock()
        with patch("features.calendar.event_instance.get_user", side_effect=ValueError("unlinked identity")):
            with self.assertRaisesRegex(ValueError, "unlinked identity"):
                handle_event_instance_add(body, MagicMock(), MagicMock(), {}, self._region_record())
        service.create_instance.assert_not_called()
        service.update_instance.assert_not_called()
        take_q.assert_not_called()
        mock_send_preblast.assert_not_called()

        failure = F3ApiError(500, "down")
        take_q.side_effect = failure
        with self.assertRaises(EventCreatorNotQError) as raised:
            handle_event_instance_add(body, MagicMock(), MagicMock(), {}, self._region_record())
        self.assertIs(raised.exception.failure, failure)
        service.create_instance.assert_called_once()
        mock_send_preblast.assert_not_called()


class HandleEventInstanceCloseTest(unittest.TestCase):
    @patch("features.calendar.event_instance._build_event_instance_service")
    def test_close_delegates_to_service(self, mock_build_service):
        mock_service = MagicMock()
        mock_build_service.return_value = mock_service

        import json

        body = {
            "view": {
                "private_metadata": json.dumps({"event_instance_id": 9}),
                # orm.BlockView.get_selected_values needs 'blocks' to walk form fields
                "blocks": [
                    {
                        "block_id": "event_close_reason",
                        "element": {"action_id": "event_close_reason", "type": "plain_text_input"},
                    }
                ],
                "state": {
                    "values": {
                        "event_close_reason": {"event_close_reason": {"type": "plain_text_input", "value": "Rain out"}}
                    }
                },
            }
        }
        handle_event_instance_close(body, MagicMock(), MagicMock(), {}, MagicMock())

        mock_service.close_instance.assert_called_once()
        call_kwargs = mock_service.close_instance.call_args
        self.assertEqual(call_kwargs.kwargs["instance_id"], 9)


class BuildEventInstanceListFormTest(unittest.TestCase):
    def _region_record(self):
        r = MagicMock()
        r.org_id = 10
        return r

    @patch("features.calendar.event_instance._build_ao_service")
    @patch("features.calendar.event_instance._build_event_instance_service")
    def test_list_emits_open_and_closed_event_confirmations(self, mock_build_service, mock_build_ao):
        mock_build_service.return_value.get_region_instances.return_value = [
            _make_instance(id=1, name="Workout"),
            _make_instance(id=2, name="Cancelled", series_exception="closed"),
        ]
        mock_build_ao.return_value.get_region_aos.return_value = []
        body = {"trigger_id": "T_TRIGGER"}

        for update_view_id in (None, "V_EVENTS"):
            with self.subTest(update_view_id=update_view_id):
                client = MagicMock()
                build_event_instance_list_form(
                    body, client, MagicMock(), {}, self._region_record(), update_view_id=update_view_id
                )
                if update_view_id:
                    client.views_update.assert_called_once()
                    client.views_push.assert_not_called()
                    self.assertEqual(client.views_update.call_args.kwargs["view_id"], update_view_id)
                    view = client.views_update.call_args.kwargs["view"]
                else:
                    client.views_push.assert_called_once()
                    client.views_update.assert_not_called()
                    self.assertEqual(client.views_push.call_args.kwargs["trigger_id"], "T_TRIGGER")
                    view = client.views_push.call_args.kwargs["view"]

                for event_id, label, placeholder, choices, warning in (
                    (
                        1,
                        "Workout (06/01/2026)",
                        "Edit, Close, or Delete",
                        ["Edit", "Close", "Delete"],
                        "Are you sure you want to edit / close / delete this event?",
                    ),
                    (
                        2,
                        "Cancelled (06/01/2026) [CLOSED]",
                        "Reopen, Edit, or Delete",
                        ["Reopen", "Edit", "Delete"],
                        "Are you sure you want to reopen / edit / delete this event?",
                    ),
                ):
                    action_id = f"{actions.EVENT_INSTANCE_EDIT_DELETE}_{event_id}"
                    block = next(b for b in view["blocks"] if b.get("block_id") == action_id)
                    self.assertEqual(block["text"]["text"], label)
                    selector = block["accessory"]
                    self.assertEqual(selector["action_id"], action_id)
                    self.assertEqual(selector["placeholder"]["text"], placeholder)
                    self.assertEqual(
                        [(o["text"]["text"], o["value"]) for o in selector["options"]],
                        [(c, c) for c in choices],
                    )
                    self.assertEqual(
                        selector["confirm"],
                        {
                            "title": {"type": "plain_text", "text": "Are you sure?"},
                            "text": {"type": "plain_text", "text": warning},
                            "confirm": {"type": "plain_text", "text": "Yes, I'm sure"},
                            "deny": {"type": "plain_text", "text": "Whups, never mind"},
                        },
                    )

    @patch("features.calendar.event_instance._build_ao_service")
    @patch("features.calendar.event_instance._build_event_instance_service")
    @patch("features.calendar.event_instance.add_loading_form")
    def test_list_form_empty_records_adds_notice(self, mock_loading, mock_build_service, mock_build_ao):
        mock_loading.return_value = "V_LOAD"
        mock_service = MagicMock()
        mock_build_service.return_value = mock_service
        mock_service.get_region_instances.return_value = []

        mock_ao_service = MagicMock()
        mock_build_ao.return_value = mock_ao_service
        mock_ao_service.get_region_aos.return_value = []

        client = MagicMock()
        body = {"actions": [{"action_id": None}], "trigger_id": "T1"}
        build_event_instance_list_form(body, client, MagicMock(), {}, self._region_record(), loading_form=True)

        client.views_update.assert_called_once()
        # The modal payload blocks should include the empty notice
        modal_payload = client.views_update.call_args.kwargs.get("view") or client.views_update.call_args[1].get("view")
        self.assertIsNotNone(modal_payload)

    @patch("features.calendar.event_instance._build_ao_service")
    @patch("features.calendar.event_instance._build_event_instance_service")
    @patch("features.calendar.event_instance.add_loading_form")
    def test_closed_event_label_marked(self, mock_loading, mock_build_service, mock_build_ao):
        mock_loading.return_value = "V_LOAD"
        mock_service = MagicMock()
        mock_build_service.return_value = mock_service
        closed_instance = _make_instance(id=1, name="Cancelled", series_exception="closed")
        mock_service.get_region_instances.return_value = [closed_instance]

        mock_ao_service = MagicMock()
        mock_build_ao.return_value = mock_ao_service
        mock_ao_service.get_region_aos.return_value = []

        client = MagicMock()
        body = {"actions": [{"action_id": None}], "trigger_id": "T1"}
        build_event_instance_list_form(body, client, MagicMock(), {}, self._region_record(), loading_form=True)

        call_kwargs = client.views_update.call_args[1]
        view_payload = call_kwargs["view"]
        # Find the section block for the closed event
        blocks = view_payload["blocks"]
        event_block = next((b for b in blocks if b.get("block_id", "").endswith("_1")), None)
        self.assertIsNotNone(event_block)
        self.assertIn("[CLOSED]", event_block.get("text", {}).get("text", ""))


if __name__ == "__main__":
    unittest.main()
