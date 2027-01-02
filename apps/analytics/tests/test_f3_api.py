from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from analytics.f3_api import F3ApiClient, F3ApiError


class Api:
    """A local HTTP server that answers from a script and records what it was sent."""

    def __init__(self):
        self.responses: list[tuple[int, object]] = []
        self.requests: list[tuple[str, str, dict[str, str], object]] = []
        api = self

        class Handler(BaseHTTPRequestHandler):
            def _answer(self):
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length)) if length else None
                api.requests.append((self.command, self.path, dict(self.headers), body))
                status, payload = api.responses.pop(0)
                content = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
                self.send_response(status)
                if status == 302:
                    self.send_header("Location", "/elsewhere")
                self.send_header("Content-Length", str(len(content)))
                self.end_headers()
                self.wfile.write(content)

            do_GET = do_POST = _answer

            def log_message(self, *_args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}"


@pytest.fixture
def api():
    api = Api()
    thread = threading.Thread(target=api.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
    thread.start()
    yield api
    api.server.shutdown()
    api.server.server_close()
    thread.join()


@pytest.fixture
def waits():
    return []


@pytest.fixture
def client(api, waits):
    return F3ApiClient(api.url, "test-key", sleep=waits.append)


AWARDED = {"awardedUserIds": [1], "alreadyAwardedUserIds": [2, 3], "skippedUserIds": [4]}


def test_rules_are_read_with_the_key_and_client_headers(api, client):
    api.responses = [(200, {"achievements": [{"id": 7}]})]

    assert client.automatic_achievements() == [{"id": 7}]
    ((method, path, headers, _),) = api.requests
    assert (method, path) == ("GET", "/v1/achievement/auto")
    assert headers["Authorization"] == "Bearer test-key"
    assert headers["Client"] == "f3-nation-award-achievements"


def test_awards_are_sent_and_counted(api, client):
    api.responses = [(200, AWARDED)]

    result = client.award_bulk(7, [1, 2, 3, 4], "2026-02-01", "auto")

    assert (result.awarded, result.already_awarded, result.skipped) == (1, 2, 1)
    ((method, path, _, body),) = api.requests
    assert (method, path) == ("POST", "/v1/achievement/id/7/award-bulk")
    assert body == {"userIds": [1, 2, 3, 4], "earnedOn": "2026-02-01", "source": "auto"}


@pytest.mark.parametrize("status", [408, 429, 500, 503])
def test_a_temporary_failure_is_retried_after_a_wait(api, client, waits, status):
    api.responses = [(status, {}), (200, AWARDED)]

    assert client.award_bulk(7, [1], "2026-02-01", "auto").awarded == 1
    assert len(api.requests) == 2
    assert len(waits) == 1


def test_a_lasting_failure_stops_after_the_last_retry(api, client, waits):
    api.responses = [(503, {})] * 10

    with pytest.raises(F3ApiError) as raised:
        client.award_bulk(7, [1], "2026-02-01", "auto")
    assert (raised.value.reason, raised.value.status) == ("http_error", 503)
    assert len(api.requests) == 4
    # The API limits requests per minute, so the waits together outlast that window.
    assert sum(waits) > 60


@pytest.mark.parametrize("status", [302, 400, 401, 403, 404])
def test_a_refusal_is_not_retried_or_followed(api, client, status):
    api.responses = [(status, {"message": "private detail"})]

    with pytest.raises(F3ApiError) as raised:
        client.award_bulk(7, [1], "2026-02-01", "auto")
    assert (raised.value.reason, raised.value.status) == ("http_error", status)
    assert "private detail" not in str(raised.value)
    assert len(api.requests) == 1


@pytest.mark.parametrize("payload", [b"<html>", [], {"awardedUserIds": [1]}, {**AWARDED, "skippedUserIds": None}])
def test_an_unreadable_answer_is_an_error(api, client, payload):
    api.responses = [(200, payload)]

    with pytest.raises(F3ApiError) as raised:
        client.award_bulk(7, [1], "2026-02-01", "auto")
    assert raised.value.reason == "invalid_response"


@pytest.mark.parametrize("payload", [{}, {"achievements": {}}, {"achievements": [3]}])
def test_an_unreadable_rule_list_is_an_error(api, client, payload):
    api.responses = [(200, payload)]

    with pytest.raises(F3ApiError) as raised:
        client.automatic_achievements()
    assert raised.value.reason == "invalid_response"


def test_an_unreachable_api_is_reported_without_its_address(api, waits):
    api.server.shutdown()
    api.server.server_close()
    client = F3ApiClient(api.url, "test-key", sleep=waits.append)

    with pytest.raises(F3ApiError) as raised:
        client.automatic_achievements()
    assert (raised.value.reason, raised.value.status) == ("network_error", None)
    assert "127.0.0.1" not in str(raised.value)
    assert len(waits) == 3
