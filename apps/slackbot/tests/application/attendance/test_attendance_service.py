import os
import sys
import unittest
from unittest.mock import MagicMock

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../../..")))

from application.attendance.service import AttendanceService


class AttendanceServiceAddHcTest(unittest.TestCase):
    def setUp(self):
        self.repository = MagicMock()
        self.service = AttendanceService(self.repository)

    def test_passes_the_acting_user_on_as_an_int(self):
        self.service.add_hc("55", "20", acting_user_id="20")
        self.repository.add_hc.assert_called_once_with(55, 20, acting_user_id=20)

    def test_sends_no_acting_user_when_none_is_given(self):
        self.service.add_hc("55", "20")
        self.repository.add_hc.assert_called_once_with(55, 20)


if __name__ == "__main__":
    unittest.main()
