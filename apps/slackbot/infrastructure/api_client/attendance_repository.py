from __future__ import annotations

import logging

from f3_data_models.models import Attendance_Type

from application.attendance import AttendanceData
from infrastructure.api_client.client import F3ApiClient, get_f3_api_client
from infrastructure.api_client.exceptions import F3ApiError

_logger = logging.getLogger(__name__)

# Highest first: a record linked to several types reads as the first of these it has.
_TYPE_PRECEDENCE = (Attendance_Type.q, Attendance_Type.co_q, Attendance_Type.pax)


def _parse_attendance_type(raw: dict) -> Attendance_Type:
    named = raw.get("attendanceType")
    if named is not None:
        return Attendance_Type[named]
    # An API that predates the `attendanceType` field sends only the linked type ids.
    types_raw = raw.get("attendanceTypes") or []
    linked_ids = {int(t["id"]) if isinstance(t, dict) else int(t) for t in types_raw if t is not None}
    return next((t for t in _TYPE_PRECEDENCE if t.value in linked_ids), Attendance_Type.pax)


def _parse_attendance(raw: dict) -> AttendanceData:
    user_raw = raw.get("user") or {}
    return AttendanceData(
        id=int(raw["id"]),
        event_instance_id=int(raw["eventInstanceId"]),
        user_id=int(raw["userId"]),
        f3_name=raw.get("f3Name", raw.get("f3_name", user_raw.get("f3Name", user_raw.get("f3_name")))),
        is_planned=raw.get("isPlanned", raw.get("is_planned", True)),
        attendance_type=_parse_attendance_type(raw),
        meta=raw.get("meta"),
    )


class ApiAttendanceRepository:
    def __init__(self, client: F3ApiClient) -> None:
        self._client = client

    def get_planned_for_event_instance(self, event_instance_id: int) -> list[AttendanceData]:
        result = self._client.get(
            f"/v1/attendance/event-instance/{event_instance_id}",
            params={"isPlanned": "true"},
        )
        raw_list = result.get("attendance") or result.get("attendances") or result.get("results") or []
        return [_parse_attendance(raw) for raw in raw_list]

    def _find_planned(self, event_instance_id: int, user_id: int) -> AttendanceData | None:
        return next((a for a in self.get_planned_for_event_instance(event_instance_id) if a.user_id == user_id), None)

    def _create_planned(
        self, event_instance_id: int, user_id: int, acting_user_id: int | None = None
    ) -> AttendanceData:
        payload = {
            "eventInstanceId": event_instance_id,
            "userId": user_id,
            "attendanceType": Attendance_Type.pax.name,
            # The user may have become Q or Co-Q since their roster was read.
            "keepExisting": True,
        }
        if acting_user_id is None:
            result = self._client.post("/v1/attendance", json=payload)
        else:
            result = self._client.post("/v1/attendance", json=payload, acting_user_id=acting_user_id)
        raw = result.get("attendance") or result.get("result")
        if raw:
            return _parse_attendance(raw)
        return AttendanceData(
            id=int(result["attendanceId"]),
            event_instance_id=event_instance_id,
            user_id=user_id,
            is_planned=True,
            attendance_type=_parse_attendance_type(result),
        )

    def add_hc(self, event_instance_id: int, user_id: int, acting_user_id: int | None = None) -> AttendanceData:
        """HC the user. A user who already has a planned record, as a PAX, Q or Co-Q, keeps it unchanged."""
        existing = self._find_planned(event_instance_id, user_id)
        if existing is not None:
            return existing
        return self._create_planned(event_instance_id, user_id, acting_user_id=acting_user_id)

    def remove_hc(self, event_instance_id: int, user_id: int) -> AttendanceData | None:
        """Delete a PAX's planned record. A Q or Co-Q keeps theirs: stepping down is Take myself off Q."""
        existing = self._find_planned(event_instance_id, user_id)
        if existing is None:
            return None
        if existing.attendance_type != Attendance_Type.pax:
            return existing
        result = self._client.delete(
            f"/v1/attendance/event-instance/{event_instance_id}/user/{user_id}", json={"expectedType": "pax"}
        )
        if result.get("deletedCount") == 0:
            return self._find_planned(event_instance_id, user_id)
        return None

    def take_q(self, event_instance_id: int, user_id: int) -> AttendanceData:
        """Make the user the Q. An API refusal (4xx) is raised at once; after a network or server error, a roster read
        that shows them as the Q counts as success, and anything else raises the error."""
        try:
            result = self._client.post(
                "/v1/attendance/take-q",
                json={"eventInstanceId": event_instance_id, "userId": user_id},
            )
        except F3ApiError as error:
            # A network or server error can hide a write that was saved; a 4xx means the API refused it.
            if 400 <= error.status_code < 500:
                raise
            try:
                saved = self._find_planned(event_instance_id, user_id)
            except F3ApiError:
                saved = None
            if saved is None or saved.attendance_type != Attendance_Type.q:
                raise error
            _logger.warning(
                f"Take Q by user {user_id} on event instance {event_instance_id} failed with status "
                f"{error.status_code}, but it is saved; continuing"
            )
            return saved
        raw = result.get("attendance") or result.get("result")
        if raw:
            return _parse_attendance(raw)
        return AttendanceData(
            id=int(result["attendanceId"]),
            event_instance_id=event_instance_id,
            user_id=user_id,
            is_planned=True,
            attendance_type=Attendance_Type.q,
        )

    def remove_q(self, event_instance_id: int, user_id: int) -> AttendanceData | None:
        result = self._client.delete(
            "/v1/attendance/remove-q",
            json={"eventInstanceId": event_instance_id, "userId": user_id},
        )
        if not result:
            return None
        if result.get("success") and not (result.get("attendance") or result.get("result")):
            return None
        return _parse_attendance(result.get("attendance") or result.get("result") or result)

    def assign_qs(self, event_instance_id: int, q_user_id: int | None, co_q_user_ids: list[int]) -> None:
        payload = {"eventInstanceId": event_instance_id, "coQUserIds": co_q_user_ids}
        if q_user_id is not None:
            payload["qUserId"] = q_user_id

        self._client.put(
            "/v1/attendance/assign-q",
            json=payload,
        )

    def adjust_coqs(self, event_instance_id: int, add_user_ids: list[int], remove_user_ids: list[int]) -> None:
        self._client.patch(
            "/v1/attendance/co-qs",
            json={
                "eventInstanceId": event_instance_id,
                "addUserIds": add_user_ids,
                "removeUserIds": remove_user_ids,
            },
        )


_repo: ApiAttendanceRepository | None = None


def get_api_attendance_repository() -> ApiAttendanceRepository:
    global _repo
    if _repo is None:
        _repo = ApiAttendanceRepository(get_f3_api_client())
    return _repo
