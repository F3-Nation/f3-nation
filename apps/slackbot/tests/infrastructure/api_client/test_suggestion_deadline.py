import os
import sys
from concurrent.futures import ThreadPoolExecutor, wait
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from time import sleep

import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../../..")))

from infrastructure.api_client.client import F3ApiClient
from infrastructure.api_client.exceptions import F3ApiError


class _Suggestions(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if (
            self.headers.get("Authorization") != "Bearer synthetic"
            or self.headers.get("Client") != "f3-nation-slack-bot"
        ):
            self.send_error(401)
            return
        if self.path in ("/forbidden", "/malformed"):
            self.send_response(403 if self.path == "/forbidden" else 200)
            self.end_headers()
            self.wfile.write(b"private")
            return
        if self.path == "/silent":
            sleep(2)
            return
        if self.path == "/redirect":
            self.send_response(302)
            self.send_header("Location", "/fast")
            self.end_headers()
            return
        if self.path == "/fast":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"orgs":[]}')
            return
        prefix = {
            "/headers": b"HTTP/1.1 200 OK\r\nX-Slow: ",
            "/chunk": b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n1;",
            "/body": b"HTTP/1.1 200 OK\r\nContent-Length: 40\r\n\r\n",
        }[self.path]
        try:
            self.wfile.write(prefix)
            for _ in range(40):
                self.wfile.write(b"a")
                sleep(0.1)
        except ConnectionError:
            return


@pytest.fixture
def local_client(monkeypatch):
    with ThreadingHTTPServer(("127.0.0.1", 0), _Suggestions) as server:
        monkeypatch.setenv("F3_API_BASE_URL", f"http://127.0.0.1:{server.server_port}")
        monkeypatch.setenv("F3_API_KEY", "synthetic")
        monkeypatch.setenv("F3_API_TIMEOUT_SECONDS", "8")
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            yield F3ApiClient()
        finally:
            server.shutdown()
            thread.join()


def test_trickled_headers_chunk_framing_and_body_release_workers(local_client):
    with ThreadPoolExecutor(max_workers=4) as workers:
        slow = [
            workers.submit(local_client.get_suggestion_json, path)
            for path in ("/headers", "/chunk", "/body", "/headers")
        ]
        _, pending = wait(slow, timeout=2.5)
        assert not pending
        for request in slow:
            assert isinstance(request.exception(), TimeoutError)
        assert workers.submit(local_client.get_suggestion_json, "/fast").result(timeout=2) == {"orgs": []}
    for path, status in [("/redirect", 302), ("/forbidden", 403), ("/malformed", 200)]:
        with pytest.raises(F3ApiError) as error:
            local_client.get_suggestion_json(path)
        assert error.value.status_code == status
        assert "private" not in error.value.detail


def test_silent_socket_is_reported_as_a_timeout(local_client):
    with pytest.raises(TimeoutError):
        local_client.get_suggestion_json("/silent")


def test_blocked_dns_releases_all_workers(monkeypatch, tmp_path, local_client):
    from infrastructure.api_client import client

    # Stall the real child at name resolution, without relying on external DNS.
    script = tmp_path / "slow_resolver.py"
    script.write_text(f"""
import os, pathlib, runpy, socket, time
def blocked(*args, **kwargs):
    pathlib.Path({str(tmp_path)!r}, str(os.getpid()) + ".started").touch()
    time.sleep(4)
    raise OSError
socket.getaddrinfo = blocked
runpy.run_path({str(client._SUGGESTION_REQUEST)!r}, run_name="__main__")
""")
    with ThreadPoolExecutor(max_workers=4) as pool:
        with monkeypatch.context() as blocked:
            blocked.setattr(client, "_SUGGESTION_REQUEST", script)
            lookups = [pool.submit(local_client.get_suggestion_json, "/fast") for _ in range(4)]
            _, pending = wait(lookups, timeout=2.5)
            assert not pending
            assert all(isinstance(f.exception(), TimeoutError) for f in lookups)
            started = list(tmp_path.glob("*.started"))
            assert len(started) == 4
            for marker in started:
                with pytest.raises(ProcessLookupError):
                    os.kill(int(marker.stem), 0)
        assert pool.submit(local_client.get_suggestion_json, "/fast").result(timeout=2) == {"orgs": []}
