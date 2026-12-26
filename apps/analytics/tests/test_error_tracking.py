from __future__ import annotations

import io
import json
import os
import select
import signal
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace

import pytest

import analytics.cli as cli
from analytics.error_tracking import flush_error_tracking, install_error_tracking, report_logged_error
from analytics.logging import JsonLogger


class _Client:
    def __init__(self, *_args, **_kwargs) -> None:
        self.calls: list[tuple[str, dict]] = []

    def capture(self, event, **kwargs) -> None:
        self.calls.append((event, kwargs))

    def flush(self) -> None:
        return None


@pytest.fixture
def client(monkeypatch):
    created: list[_Client] = []

    def factory(*args, **kwargs):
        made = _Client(*args, **kwargs)
        created.append(made)
        return made

    monkeypatch.setattr("analytics.error_tracking.Posthog", factory)
    monkeypatch.setattr("analytics.error_tracking._client", None)
    monkeypatch.setattr("analytics.error_tracking._enabled", False)
    return created


def test_install_is_a_noop_without_a_key(monkeypatch, client):
    monkeypatch.delenv("POSTHOG_KEY", raising=False)
    monkeypatch.setenv("ANALYTICS_ENVIRONMENT", "production")
    assert install_error_tracking() is False
    report_logged_error(event="analytics.etl.cli_failed", error=RuntimeError("secret row"), detail="runtime_error")
    assert client == []


def test_install_stays_off_when_the_client_cannot_start(monkeypatch, client, capsys):
    secret = "phc_test rejected by https://proxy.internal"
    registered: list[object] = []

    def boom(*_args, **_kwargs):
        raise RuntimeError(secret)

    monkeypatch.setattr("analytics.error_tracking.Posthog", boom)
    monkeypatch.setattr("analytics.error_tracking.atexit.register", registered.append)
    monkeypatch.setenv("POSTHOG_KEY", "phc_test")
    monkeypatch.setenv("ANALYTICS_ENVIRONMENT", "production")

    assert install_error_tracking() is False

    from analytics import error_tracking

    assert error_tracking._client is None
    assert error_tracking._enabled is False
    assert registered == []
    assert json.loads(capsys.readouterr().out) == {
        "severity": "WARNING",
        "level": "WARNING",
        "event": "analytics.error_tracking.install_failed",
        "context": {"error_type": "RuntimeError"},
    }
    report_logged_error(event="analytics.etl.cli_failed", error=RuntimeError("x"), detail="runtime_error")
    assert client == []


def test_cli_runs_the_command_when_startup_warning_cannot_be_written(monkeypatch, client, capsys):
    ran: list[str] = []

    def boom(*_args, **_kwargs):
        raise OSError("can't start new thread")

    def unwritable_warning(self, _event, **_context):
        raise BrokenPipeError("stdout closed")

    class _Connection:
        def close(self) -> None:
            ran.append("closed")

    def connect(_settings):
        ran.append("connected")
        return _Connection()

    monkeypatch.setattr("analytics.error_tracking.Posthog", boom)
    monkeypatch.setattr(JsonLogger, "warning", unwritable_warning)
    monkeypatch.setenv("POSTHOG_KEY", "phc_test")
    monkeypatch.setenv("ANALYTICS_ENVIRONMENT", "production")
    monkeypatch.setattr(cli, "Settings", SimpleNamespace(from_env=lambda: SimpleNamespace(environment="production")))
    monkeypatch.setattr(cli, "select_materializations", lambda *_args, **_kwargs: ())
    monkeypatch.setattr(cli, "connect", connect)
    monkeypatch.setattr(sys, "argv", ["analytics-etl", "preflight"])

    assert cli.main() == 0
    assert ran == ["connected", "closed"]
    events = [json.loads(line)["event"] for line in capsys.readouterr().out.splitlines()]
    assert events == ["analytics.etl.preflight_succeeded"]
    assert client == []


def test_cli_runs_the_command_when_the_client_cannot_start(monkeypatch, client, capsys):
    ran: list[str] = []

    def boom(*_args, **_kwargs):
        raise OSError("can't start new thread")

    class _Connection:
        def close(self) -> None:
            ran.append("closed")

    def connect(_settings):
        ran.append("connected")
        return _Connection()

    monkeypatch.setattr("analytics.error_tracking.Posthog", boom)
    monkeypatch.setenv("POSTHOG_KEY", "phc_test")
    monkeypatch.setenv("ANALYTICS_ENVIRONMENT", "production")
    monkeypatch.setattr(cli, "Settings", SimpleNamespace(from_env=lambda: SimpleNamespace(environment="production")))
    monkeypatch.setattr(cli, "select_materializations", lambda *_args, **_kwargs: ())
    monkeypatch.setattr(cli, "connect", connect)
    monkeypatch.setattr(sys, "argv", ["analytics-etl", "preflight"])

    assert cli.main() == 0
    assert ran == ["connected", "closed"]
    events = [json.loads(line)["event"] for line in capsys.readouterr().out.splitlines()]
    assert events == ["analytics.error_tracking.install_failed", "analytics.etl.preflight_succeeded"]


def _installed_sigterm_handler(monkeypatch, client, previous):
    installed: dict[int, object] = {}
    monkeypatch.setattr("analytics.error_tracking.signal.getsignal", lambda _signum: previous)
    monkeypatch.setattr("analytics.error_tracking.signal.signal", installed.__setitem__)
    monkeypatch.setattr("analytics.error_tracking.atexit.register", lambda _hook: None)
    monkeypatch.setenv("POSTHOG_KEY", "phc_test")
    monkeypatch.setenv("ANALYTICS_ENVIRONMENT", "production")
    assert install_error_tracking() is True
    flushed: list[float] = []
    monkeypatch.setattr(client[0], "flush", lambda timeout_seconds: flushed.append(timeout_seconds))
    return installed[signal.SIGTERM], flushed


def test_sigterm_flushes_then_exits_when_nothing_else_handles_it(monkeypatch, client):
    handler, flushed = _installed_sigterm_handler(monkeypatch, client, signal.SIG_DFL)
    with pytest.raises(SystemExit) as stopped:
        handler(signal.SIGTERM, None)
    assert stopped.value.code == 128 + signal.SIGTERM
    assert len(flushed) == 1


def test_sigterm_flushes_then_hands_over_to_an_earlier_handler(monkeypatch, client):
    seen: list[int] = []
    handler, flushed = _installed_sigterm_handler(monkeypatch, client, lambda signum, _frame: seen.append(signum))
    handler(signal.SIGTERM, None)
    assert len(flushed) == 1
    assert seen == [signal.SIGTERM]


def test_sigterm_exits_when_the_flush_does_not_return(monkeypatch, client, capsys):
    handler, _flushed = _installed_sigterm_handler(monkeypatch, client, signal.SIG_DFL)
    monkeypatch.setattr("analytics.error_tracking._FLUSH_TIMEOUT_SECONDS", 0.2)
    monkeypatch.setattr("analytics.error_tracking._stdout_accepts_a_write", lambda: True)
    release = threading.Event()

    def hang(*, timeout_seconds: float) -> None:
        release.wait(30)

    monkeypatch.setattr(client[0], "flush", hang)
    outcome: list[object] = []

    def run() -> None:
        try:
            handler(signal.SIGTERM, None)
        except SystemExit as stopped:
            outcome.append(stopped.code)

    worker = threading.Thread(target=run)
    worker.start()
    worker.join(2)
    try:
        assert not worker.is_alive()
        assert outcome == [128 + signal.SIGTERM]
        warning = json.loads(capsys.readouterr().out)
        assert warning["event"] == "analytics.error_tracking.flush_timeout"
        assert warning["severity"] == "WARNING"
        assert warning["context"] == {"error_type": "TimeoutError", "timeout_seconds": 0.2}
    finally:
        release.set()
        worker.join(1)


def test_sigterm_exits_when_the_timeout_warning_cannot_write(monkeypatch, client):
    handler, _flushed = _installed_sigterm_handler(monkeypatch, client, signal.SIG_DFL)
    monkeypatch.setattr("analytics.error_tracking._FLUSH_TIMEOUT_SECONDS", 0.2)
    release = threading.Event()

    def hang(*, timeout_seconds: float) -> None:
        release.wait(30)

    monkeypatch.setattr(client[0], "flush", hang)
    read_fd, write_fd = os.pipe()
    os.set_blocking(write_fd, False)
    try:
        while True:
            os.write(write_fd, b"x" * 4096)
    except BlockingIOError:
        pass
    os.set_blocking(write_fd, True)
    blocked = os.fdopen(write_fd, "w")
    monkeypatch.setattr(sys, "stdout", blocked)
    outcome: list[object] = []

    def run() -> None:
        try:
            handler(signal.SIGTERM, None)
        except SystemExit as stopped:
            outcome.append(stopped.code)

    worker = threading.Thread(target=run)
    worker.start()
    worker.join(2)
    try:
        assert not worker.is_alive()
        assert outcome == [128 + signal.SIGTERM]
    finally:
        release.set()
        worker.join(1)
        os.close(read_fd)
        blocked.close()


def test_sigterm_still_exits_when_the_flush_thread_cannot_start(monkeypatch, client):
    handler, flushed = _installed_sigterm_handler(monkeypatch, client, signal.SIG_DFL)

    def boom(self) -> None:
        raise RuntimeError("can't start new thread")

    monkeypatch.setattr("analytics.error_tracking.threading.Thread.start", boom)
    with pytest.raises(SystemExit) as stopped:
        handler(signal.SIGTERM, None)
    assert stopped.value.code == 128 + signal.SIGTERM
    assert flushed == []


def test_install_is_a_noop_outside_cloud_run(monkeypatch, client):
    monkeypatch.setenv("POSTHOG_KEY", "phc_test")
    monkeypatch.setenv("ANALYTICS_ENVIRONMENT", "local")
    assert install_error_tracking() is False
    assert client == []


def test_unknown_product_is_omitted_from_the_report_and_fingerprint(monkeypatch, client):
    monkeypatch.setenv("POSTHOG_KEY", "phc_test")
    monkeypatch.setenv("ANALYTICS_ENVIRONMENT", "production")
    assert install_error_tracking() is True
    unknown = "unlisted-test-product"
    report_logged_error(
        event="analytics.etl.cli_failed",
        error=RuntimeError("row"),
        detail="runtime_error",
        product=unknown,
    )
    assert len(client[0].calls) == 1
    _event_name, kwargs = client[0].calls[0]
    props = kwargs["properties"]
    assert "product" not in props
    assert unknown not in str(kwargs)
    assert unknown not in props["$exception_fingerprint"]


_CHILD = """
import sys
import threading
import time

from analytics.error_tracking import install_error_tracking, report_logged_error

install_error_tracking()
from analytics import error_tracking

if sys.argv[1] == "hold":
    ready = threading.Event()

    def hold_queue_lock() -> None:
        client = error_tracking._client
        assert client is not None
        client._lanes[0].queue.mutex.acquire()
        ready.set()
        time.sleep(60)

    threading.Thread(target=hold_queue_lock, daemon=True).start()
    if not ready.wait(5):
        raise SystemExit(2)
else:
    report_logged_error(
        event="analytics.etl.cli_failed",
        error=RuntimeError("row"),
        detail="runtime_error",
        product="analytics",
    )

print("READY", flush=True)
if sys.argv[1] == "exit":
    raise SystemExit(0)
time.sleep(30)
raise SystemExit(3)
"""


class _CaptureServer(ThreadingHTTPServer):
    bodies: list[bytes]


class _CaptureHandler(BaseHTTPRequestHandler):
    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        server = self.server
        assert isinstance(server, _CaptureServer)
        server.bodies.append(body)
        payload = b'{"results":{}}'
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, _format: str, *_args: object) -> None:
        return


def _start_capture_server() -> tuple[_CaptureServer, list[bytes]]:
    server = _CaptureServer(("127.0.0.1", 0), _CaptureHandler)
    server.bodies = []
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, server.bodies


def _child_env(port: int) -> dict[str, str]:
    env = os.environ.copy()
    env["POSTHOG_KEY"] = "phc_test"
    env["POSTHOG_HOST"] = f"http://127.0.0.1:{port}"
    env["ANALYTICS_ENVIRONMENT"] = "nonprod"
    return env


_READY_TIMEOUT_SECONDS = 8.0


def _stop_child(child: subprocess.Popen[str]) -> str:
    """Kill a live child, then read stderr. Reading a live child can block."""
    if child.poll() is None:
        child.kill()
        try:
            child.wait(timeout=2)
        except subprocess.TimeoutExpired:
            pass
    if child.stderr is None:
        return ""
    return child.stderr.read()


def _wait_ready(child: subprocess.Popen[str]) -> None:
    assert child.stdout is not None
    deadline = time.monotonic() + _READY_TIMEOUT_SECONDS
    line = ""
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            pytest.fail(f"child did not print READY within {_READY_TIMEOUT_SECONDS}s: {_stop_child(child)}")
        readable, _, _ = select.select([child.stdout], [], [], remaining)
        if readable or child.poll() is not None:
            line = child.stdout.readline()
            break
    if line.strip() == "READY":
        return
    pytest.fail(f"child printed {line!r} instead of READY: {_stop_child(child)}")


def _assert_readiness_failure_stops_the_child(script: str) -> None:
    child = subprocess.Popen(
        [sys.executable, "-c", script],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    started = time.monotonic()
    try:
        with pytest.raises(pytest.fail.Exception, match="READY"):
            _wait_ready(child)
        assert time.monotonic() - started < _READY_TIMEOUT_SECONDS + 2
        assert child.poll() is not None
    finally:
        if child.poll() is None:
            child.kill()
            child.wait(timeout=2)


def test_readiness_wait_fails_when_the_child_stays_silent() -> None:
    _assert_readiness_failure_stops_the_child("import time; time.sleep(30)")


def test_readiness_wait_fails_when_the_child_prints_the_wrong_line() -> None:
    _assert_readiness_failure_stops_the_child("import sys, time; print('NOPE', flush=True); time.sleep(30)")


def test_sigterm_exits_when_the_posthog_queue_lock_is_held() -> None:
    server, _bodies = _start_capture_server()
    child = subprocess.Popen(
        [sys.executable, "-c", _CHILD, "hold"],
        env=_child_env(server.server_address[1]),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        _wait_ready(child)
        child.send_signal(signal.SIGTERM)
        try:
            code = child.wait(timeout=8)
        except subprocess.TimeoutExpired:
            pytest.fail("SIGTERM shutdown stayed blocked on the PostHog queue lock")
        assert code == 128 + signal.SIGTERM
    finally:
        if child.poll() is None:
            child.kill()
            child.wait(timeout=2)
        server.shutdown()
        server.server_close()


def test_sigterm_still_flushes_when_the_queue_lock_is_free() -> None:
    server, bodies = _start_capture_server()
    child = subprocess.Popen(
        [sys.executable, "-c", _CHILD, "term"],
        env=_child_env(server.server_address[1]),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        _wait_ready(child)
        child.send_signal(signal.SIGTERM)
        code = child.wait(timeout=8)
        assert code == 128 + signal.SIGTERM
        assert any(b"analytics.etl.cli_failed" in body for body in bodies)
    finally:
        if child.poll() is None:
            child.kill()
            child.wait(timeout=2)
        server.shutdown()
        server.server_close()


def test_normal_exit_still_flushes_queued_reports() -> None:
    server, bodies = _start_capture_server()
    child = subprocess.Popen(
        [sys.executable, "-c", _CHILD, "exit"],
        env=_child_env(server.server_address[1]),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        code = child.wait(timeout=8)
        assert code == 0, _stop_child(child)
        assert any(b"analytics.etl.cli_failed" in body for body in bodies)
    finally:
        if child.poll() is None:
            child.kill()
            child.wait(timeout=2)
        server.shutdown()
        server.server_close()


def test_report_sends_the_event_and_type_not_the_message(monkeypatch, client):
    monkeypatch.setenv("POSTHOG_KEY", "phc_test")
    monkeypatch.setenv("ANALYTICS_ENVIRONMENT", "production")
    assert install_error_tracking() is True
    secret = "user=declan password=hunter2 SELECT * FROM people"
    report_logged_error(
        event="analytics.etl.cli_failed",
        error=RuntimeError(secret),
        detail="runtime_error",
        product="pax-vault",
    )
    event_name, kwargs = client[0].calls[0]
    blob = f"{event_name} {kwargs}"
    assert secret not in blob
    assert "hunter2" not in blob
    assert event_name == "$exception"
    assert kwargs["distinct_id"] == "analytics"
    props = kwargs["properties"]
    assert "stacktrace" not in props["$exception_list"][0]
    assert props["environment"] == "prod"
    assert props["service.name"] == "analytics"
    assert props["event"] == "analytics.etl.cli_failed"
    assert props["error_type"] == "RuntimeError"
    assert props["error_detail"] == "runtime_error"
    assert props["product"] == "pax-vault"
    assert props["$process_person_profile"] is False
    assert props["$exception_fingerprint"].endswith(":prod:pax-vault")


def test_capture_failure_warns_and_does_not_raise(monkeypatch, client, capsys):
    monkeypatch.setenv("POSTHOG_KEY", "phc_test")
    monkeypatch.setenv("ANALYTICS_ENVIRONMENT", "production")
    assert install_error_tracking() is True
    secret = "SELECT email FROM users WHERE id = 9"

    def boom(*_args, **_kwargs):
        raise RuntimeError(secret)

    monkeypatch.setattr(client[0], "capture", boom)
    report_logged_error(event="analytics.etl.cli_failed", error=RuntimeError("row"), detail="runtime_error")
    warning = json.loads(capsys.readouterr().out)
    assert warning == {
        "severity": "WARNING",
        "level": "WARNING",
        "event": "analytics.error_tracking.capture_failed",
        "context": {"error_type": "RuntimeError", "reported_event": "analytics.etl.cli_failed"},
    }
    assert secret not in json.dumps(warning)


def test_flush_failure_warns_and_does_not_raise(monkeypatch, client, capsys):
    monkeypatch.setenv("POSTHOG_KEY", "phc_test")
    monkeypatch.setenv("ANALYTICS_ENVIRONMENT", "production")
    assert install_error_tracking() is True

    def boom(*_args, **_kwargs):
        raise TimeoutError("posthog flush hung")

    monkeypatch.setattr(client[0], "flush", boom)
    flush_error_tracking()
    warning = json.loads(capsys.readouterr().out)
    assert warning == {
        "severity": "WARNING",
        "level": "WARNING",
        "event": "analytics.error_tracking.flush_failed",
        "context": {"error_type": "TimeoutError"},
    }
    assert "hung" not in json.dumps(warning)


def test_logger_report_failure_warns_after_the_error_line(monkeypatch, client):
    monkeypatch.setenv("POSTHOG_KEY", "phc_test")
    monkeypatch.setenv("ANALYTICS_ENVIRONMENT", "production")
    install_error_tracking()

    def boom(**_kwargs):
        raise ImportError("error_tracking unavailable")

    monkeypatch.setattr("analytics.error_tracking.report_logged_error", boom)
    stream = io.StringIO()
    JsonLogger(stream=stream).error("analytics.etl.cli_failed", RuntimeError("token=abc"), product="pax-vault")
    lines = [json.loads(line) for line in stream.getvalue().splitlines()]
    assert [line["event"] for line in lines] == [
        "analytics.etl.cli_failed",
        "analytics.error_tracking.report_failed",
    ]
    assert lines[1]["severity"] == "WARNING"
    assert lines[1]["context"] == {"error_type": "ImportError"}
    assert "token=abc" not in stream.getvalue()
    assert client[0].calls == []


def test_logger_error_does_not_report_when_tracking_is_off(monkeypatch, client):
    monkeypatch.delenv("POSTHOG_KEY", raising=False)
    stream = io.StringIO()
    JsonLogger(stream=stream).error("analytics.etl.cli_failed", RuntimeError("token=abc"), product="pax-vault")
    written = stream.getvalue()
    assert "analytics.etl.cli_failed" in written
    assert "token=abc" not in written
    assert client == []


def test_logger_error_reports_after_install(monkeypatch, client):
    monkeypatch.setenv("POSTHOG_KEY", "phc_test")
    monkeypatch.setenv("ANALYTICS_ENVIRONMENT", "nonprod")
    install_error_tracking()
    JsonLogger(stream=io.StringIO()).error(
        "analytics.etl.cli_failed", TimeoutError("slow query id=9"), product="analytics"
    )
    _event_name, kwargs = client[0].calls[0]
    assert kwargs["properties"]["environment"] == "staging"
    assert kwargs["properties"]["error_detail"] == "timeout_error"
    assert kwargs["properties"]["product"] == "analytics"
    assert kwargs["properties"]["$exception_fingerprint"].endswith(":staging:analytics")
    assert "slow query" not in str(kwargs)


@pytest.mark.parametrize("level", ["info", "warning", "error"])
def test_every_log_line_carries_the_cloud_logging_severity(level):
    stream = io.StringIO()
    getattr(JsonLogger(stream=stream), level)("analytics.etl.checked")
    record = json.loads(stream.getvalue())
    assert record["severity"] == level.upper()
    assert record["level"] == level.upper()


def test_real_client_queues_an_exception_with_no_frames(monkeypatch):
    monkeypatch.setenv("POSTHOG_KEY", "phc_test")
    monkeypatch.setenv("ANALYTICS_ENVIRONMENT", "production")
    monkeypatch.setattr("analytics.error_tracking._client", None)
    monkeypatch.setattr("analytics.error_tracking._enabled", False)
    assert install_error_tracking() is True
    from analytics import error_tracking

    queued: list[dict] = []
    assert error_tracking._client is not None

    def enqueue(msg, *_args, **_kwargs):
        queued.append(msg)
        return "id"

    monkeypatch.setattr(error_tracking._client, "_enqueue", enqueue)
    secret = "SELECT email FROM users WHERE id = 9"
    try:
        raise RuntimeError(secret)
    except RuntimeError as error:
        caught = error
    assert caught.__traceback__ is not None
    JsonLogger(stream=io.StringIO()).error("analytics.etl.cli_failed", caught, product="analytics")
    assert len(queued) == 1
    message = queued[0]
    blob = str(message)
    assert secret not in blob
    assert "email FROM" not in blob
    props = message["properties"]
    entry = props["$exception_list"][0]
    assert entry["type"] == "RuntimeError"
    assert "stacktrace" not in entry
    assert "abs_path" not in blob
    assert props["product"] == "analytics"
    assert props["$exception_fingerprint"].endswith(":prod:analytics")
