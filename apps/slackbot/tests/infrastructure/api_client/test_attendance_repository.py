import os
import sys
import unittest
from unittest.mock import MagicMock

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../../..")))

from f3_data_models.models import Attendance_Type

from infrastructure.api_client.attendance_repository import ApiAttendanceRepository
from infrastructure.api_client.exceptions import F3ApiError


def _attendance(**overrides):
    return {"id": 1, "eventInstanceId": 10, "userId": 20, "isPlanned": True, **overrides}


class ApiAttendanceRepositoryTest(unittest.TestCase):
    def setUp(self):
        self.client = MagicMock()
        self.repo = ApiAttendanceRepository(self.client)

    def test_get_planned_for_event_instance_calls_endpoint(self):
        self.client.get.return_value = {
            "attendance": [
                {
                    "id": 1,
                    "eventInstanceId": 10,
                    "userId": 20,
                    "user": {"id": 20, "f3Name": "Dredd"},
                    "isPlanned": True,
                    "attendanceType": "co_q",
                    "attendanceTypes": [{"id": 1}],
                }
            ]
        }
        result = self.repo.get_planned_for_event_instance(10)
        self.client.get.assert_called_once_with("/v1/attendance/event-instance/10", params={"isPlanned": "true"})
        self.assertEqual(result[0].attendance_type, Attendance_Type.co_q)
        self.assertEqual(result[0].f3_name, "Dredd")

    def test_add_hc_keeps_an_existing_record_without_writing(self):
        for attendance_type in ("pax", "q", "co_q"):
            with self.subTest(attendance_type=attendance_type):
                self.client.reset_mock()
                self.client.get.return_value = {"attendance": [_attendance(attendanceType=attendance_type)]}
                result = self.repo.add_hc(10, 20, acting_user_id=20)
                self.client.post.assert_not_called()
                self.client.patch.assert_not_called()
                self.client.delete.assert_not_called()
                self.assertEqual(result.id, 1)
                self.assertEqual(result.attendance_type, Attendance_Type[attendance_type])

    def test_add_hc_creates_when_no_existing_attendance(self):
        self.client.get.return_value = {"attendances": []}
        self.client.post.return_value = {
            "attendance": {"id": 2, "eventInstanceId": 10, "userId": 20, "attendanceTypes": [{"id": 1}]}
        }
        self.repo.add_hc(10, 20)
        self.client.post.assert_called_once_with(
            "/v1/attendance",
            json={"eventInstanceId": 10, "userId": 20, "attendanceType": "pax", "keepExisting": True},
        )

    def test_add_hc_creates_on_behalf_of_the_acting_user(self):
        self.client.get.return_value = {"attendances": []}
        self.client.post.return_value = {
            "attendance": {"id": 2, "eventInstanceId": 10, "userId": 20, "attendanceTypes": [{"id": 1}]}
        }
        self.repo.add_hc(10, 20, acting_user_id=20)
        self.client.post.assert_called_once_with(
            "/v1/attendance",
            json={"eventInstanceId": 10, "userId": 20, "attendanceType": "pax", "keepExisting": True},
            acting_user_id=20,
        )

    def test_add_hc_reports_the_type_the_api_kept(self):
        self.client.get.return_value = {"attendance": []}
        for response, expected in (
            ({"success": True, "attendanceId": 7, "attendanceType": "co_q"}, Attendance_Type.co_q),
            ({"success": True, "attendanceId": 7}, Attendance_Type.pax),
        ):
            with self.subTest(expected=expected):
                self.client.post.return_value = response
                self.assertEqual(self.repo.add_hc(10, 20).attendance_type, expected)

    def test_remove_hc_deletes_a_pax_record(self):
        self.client.get.return_value = {
            "attendance": [
                {
                    "id": 1,
                    "eventInstanceId": 10,
                    "userId": 20,
                    "isPlanned": True,
                    "attendanceTypes": [{"id": 1}],
                }
            ]
        }
        result = self.repo.remove_hc(10, 20)
        self.assertIsNone(result)
        self.client.patch.assert_not_called()
        self.client.delete.assert_called_once_with(
            "/v1/attendance/event-instance/10/user/20", json={"expectedType": "pax"}
        )

    def test_promotion_between_read_and_delete_keeps_the_leader(self):
        self.client.get.side_effect = [{"attendance": [_attendance(attendanceType=role)]} for role in ("pax", "co_q")]
        self.client.delete.return_value = {"deletedCount": 0}
        assert self.repo.remove_hc(10, 20).attendance_type == Attendance_Type.co_q

    def test_parse_falls_back_to_highest_linked_type_without_attendance_type(self):
        cases = [
            ([{"id": 1}, {"id": 3}], Attendance_Type.co_q),
            ([{"id": 3}, {"id": 2}, {"id": 1}], Attendance_Type.q),
            ([{"id": 1}], Attendance_Type.pax),
            ([], Attendance_Type.pax),
        ]
        for types, expected in cases:
            with self.subTest(types=types):
                self.client.get.return_value = {"attendance": [_attendance(attendanceTypes=types)]}
                self.assertEqual(self.repo.get_planned_for_event_instance(10)[0].attendance_type, expected)

    def test_remove_hc_leaves_a_leader_record_untouched(self):
        for attendance_type in ("q", "co_q"):
            with self.subTest(attendance_type=attendance_type):
                self.client.reset_mock()
                self.client.get.return_value = {"attendance": [_attendance(attendanceType=attendance_type)]}
                result = self.repo.remove_hc(10, 20)
                self.client.patch.assert_not_called()
                self.client.delete.assert_not_called()
                self.assertEqual(result.attendance_type, Attendance_Type[attendance_type])

    def test_remove_hc_without_a_record_writes_nothing(self):
        self.client.get.return_value = {"attendance": []}
        self.assertIsNone(self.repo.remove_hc(10, 20))
        self.client.delete.assert_not_called()

    def test_take_q_without_attendance_body_returns_a_q(self):
        self.client.post.return_value = {"success": True, "attendanceId": 7}
        self.assertEqual(self.repo.take_q(10, 20).attendance_type, Attendance_Type.q)

    def test_take_q_saved_despite_a_lost_response_returns_the_q(self):
        for status in (0, 408, 502):
            with self.subTest(status=status):
                self.client.post.side_effect = F3ApiError(status, "timeout")
                self.client.get.return_value = {"attendance": [_attendance(attendanceType="q")]}
                with self.assertLogs("infrastructure.api_client.attendance_repository", "WARNING") as logs:
                    self.assertEqual(self.repo.take_q(10, 20).attendance_type, Attendance_Type.q)
                self.assertIn(f"status {status}", logs.output[0])

    def test_take_q_that_was_not_saved_raises_the_original_failure(self):
        failure = F3ApiError(0, "timeout")
        self.client.post.side_effect = failure
        for name, read in {
            "no sign-up": {"return_value": {"attendance": []}},
            "still a Co-Q": {"return_value": {"attendance": [_attendance(attendanceType="co_q")]}},
            "read fails too": {"side_effect": F3ApiError(500, "down")},
        }.items():
            with self.subTest(name):
                self.client.get.configure_mock(**{"side_effect": None, **read})
                with self.assertRaises(F3ApiError) as raised:
                    self.repo.take_q(10, 20)
                self.assertIs(raised.exception, failure)

    def test_take_q_the_api_refuses_is_not_read_back(self):
        self.client.post.side_effect = F3ApiError(409, "Event already has a Q assigned")
        with self.assertRaises(F3ApiError):
            self.repo.take_q(10, 20)
        self.client.get.assert_not_called()

    def test_q_endpoint_payloads(self):
        self.client.post.return_value = {"success": True, "attendanceId": 1}
        self.repo.take_q(10, 20)
        self.client.post.assert_called_with("/v1/attendance/take-q", json={"eventInstanceId": 10, "userId": 20})
        self.repo.assign_qs(10, 20, [30, 40])
        self.client.put.assert_called_with(
            "/v1/attendance/assign-q",
            json={"eventInstanceId": 10, "qUserId": 20, "coQUserIds": [30, 40]},
        )

    def test_assign_qs_omits_null_q_user_id(self):
        self.repo.assign_qs(10, None, [30])
        self.client.put.assert_called_once_with(
            "/v1/attendance/assign-q",
            json={"eventInstanceId": 10, "coQUserIds": [30]},
        )

    def test_remove_q_returns_none_for_success_only_response(self):
        self.client.delete.return_value = {"success": True}
        result = self.repo.remove_q(10, 20)
        self.assertIsNone(result)
        self.client.delete.assert_called_once_with(
            "/v1/attendance/remove-q",
            json={"eventInstanceId": 10, "userId": 20},
        )


if __name__ == "__main__":
    unittest.main()


def test_adjust_coqs_sends_only_explicit_delta():
    client = MagicMock()
    ApiAttendanceRepository(client).adjust_coqs(10, [30], [40])
    client.patch.assert_called_once_with(
        "/v1/attendance/co-qs",
        json={
            "eventInstanceId": 10,
            "addUserIds": [30],
            "removeUserIds": [40],
        },
    )
    client.get.assert_not_called()
    client.put.assert_not_called()
