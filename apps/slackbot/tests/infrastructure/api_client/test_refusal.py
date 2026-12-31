import json
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", ".."))

from infrastructure.api_client.exceptions import F3ApiError
from infrastructure.api_client.refusal import describe_refusal, is_api_not_found

FALLBACK = "Synthetic fallback."


def _issues_error(*issues: dict) -> F3ApiError:
    return F3ApiError(400, json.dumps({"code": "BAD_REQUEST", "data": {"issues": list(issues)}}))


def test_refused_fields_are_named_by_the_callers_labels():
    error = _issues_error({"path": ["homeRegionId"], "code": "invalid_type"})

    message, summary, code = describe_refusal(error, {"homeRegionId": "Home Region"}, FALLBACK)

    assert message == "Home Region isn't valid."
    assert summary == "code=BAD_REQUEST issues=homeRegionId:invalid_type fallback=false"
    assert code == "BAD_REQUEST"


def test_a_field_the_caller_has_no_label_for_gets_the_callers_fallback():
    error = _issues_error({"path": ["homeRegionId"], "code": "invalid_type"})

    message, summary, _ = describe_refusal(error, {}, FALLBACK)

    assert message == FALLBACK
    assert summary == "code=BAD_REQUEST issues=homeRegionId:invalid_type fallback=true"


def test_an_unreadable_refusal_gets_the_callers_fallback():
    assert describe_refusal(F3ApiError(409, "not json"), {}, FALLBACK) == (FALLBACK, "code=? fallback=true", None)


def test_a_code_that_is_not_a_string_is_returned_as_none():
    error = F3ApiError(400, json.dumps({"code": 7, "message": "Synthetic reason"}))

    assert describe_refusal(error, {}, FALLBACK) == ("Synthetic reason", "code=? fallback=false", None)


@pytest.mark.parametrize(
    "status, body, expected",
    [
        (404, '{"code": "NOT_FOUND"}', True),
        (404, "404 Not Found", False),
        (404, '{"code": "OTHER"}', False),
        (400, '{"code": "NOT_FOUND"}', False),
    ],
)
def test_only_the_apis_own_404_means_the_record_is_missing(status, body, expected):
    assert is_api_not_found(F3ApiError(status, body)) is expected
