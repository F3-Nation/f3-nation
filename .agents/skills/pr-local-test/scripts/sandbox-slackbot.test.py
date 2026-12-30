"""Tests for sandbox-slackbot.py, with small stand-ins for the bot and the packages it needs."""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("sandbox-slackbot.py")
spec = importlib.util.spec_from_file_location("sandbox_slackbot", SCRIPT)
slackbot = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = slackbot
spec.loader.exec_module(slackbot)

# A bot that checks the signature, answers, and only then shows a window from its thread pool.
MODULES = {
    "dotenv.py": """
import os
def load_dotenv(path):
    os.environ.update(line.strip().split("=", 1) for line in open(path))
""",
    "slack_sdk/__init__.py": "",
    "slack_sdk/web/__init__.py": "",
    "slack_sdk/web/base_client.py": """
import json, urllib.parse, urllib.request
class BaseClient:
    def __init__(self):
        self.base_url, self.proxy = "https://slack.com/api/", "http://127.0.0.1:9"
    def call(self, method, **sent):
        assert self.proxy is None
        body = urllib.parse.urlencode({"token": "hidden", **sent}).encode()
        return json.load(urllib.request.urlopen(self.base_url + method, body))
""",
    "slack_bolt/__init__.py": "",
    "slack_bolt/request.py": """
class BoltRequest:
    def __init__(self, body, headers):
        self.body, self.headers = body, headers
""",
    "requests.py": """
from urllib3.exceptions import NewConnectionError
class RequestException(IOError):
    pass
class Failed(Exception):
    reason = NewConnectionError()
class Session:
    def request(self, method, url):
        if "unsent" in url:
            raise RequestException(Failed())
        if "silent" in url:
            raise RequestException("timed out")
        return 500
""",
    "urllib3/__init__.py": "",
    "urllib3/exceptions.py": """
class NewConnectionError(Exception):
    pass
""",
    "main.py": """
import hashlib, hmac, json, logging, os, time, types, urllib.parse
from concurrent.futures import ThreadPoolExecutor
import requests
from slack_sdk.web.base_client import BaseClient
SECRET = os.environ["SLACK_SIGNING_SECRET"]  # read on import, as the bot reads its settings
def work(command):
    time.sleep(60 if command == "/hangs" else 0.2)
    if command == "/breaks":
        raise ValueError("nobody asked")
    for url in command.split()[1:]:
        try:
            requests.Session().request("post", url)
        except requests.RequestException:
            pass
    view = {"type": "modal", "title": {"type": "plain_text", "text": command}, "blocks": []}
    reply = BaseClient().call("views.open", view=json.dumps(view))
    if not reply["ok"]:
        logging.getLogger().error("refused: %s", reply["error"])
class App:
    def dispatch(self, request):
        signed = f"v0:{request.headers['x-slack-request-timestamp']}:{request.body}".encode()
        good = "v0=" + hmac.new(SECRET.encode(), signed, hashlib.sha256).hexdigest()
        print("the bot prints this")
        if request.headers["x-slack-signature"] != good:
            return types.SimpleNamespace(status=401, body="")
        fields = dict(urllib.parse.parse_qsl(request.body))
        if "payload" in fields:
            form = json.loads(fields["payload"])["view"]
            changed = {"type": "modal", "title": {"type": "plain_text", "text": "Changed"}, "blocks": []}
            BaseClient().call("views.update", view_id=form["previous_view_id"], view=json.dumps(changed))
        else:
            ThreadPoolExecutor(1).submit(work, fields["command"])
        return types.SimpleNamespace(status=200, body="")
def get_slack_app():
    BaseClient().call("auth.test")
    return App()
""",
    ".env": "SLACK_SIGNING_SECRET=for-tests\n",
}


def text(words: str, kind: str = "plain_text") -> dict:
    return {"type": kind, "text": words}


def view(*blocks: dict, **fields: object) -> dict:
    return {"type": "modal", "title": text("Title"), "blocks": list(blocks), **fields}


def button(**fields: object) -> dict:
    return {"type": "button", "text": text("Go"), "action_id": "go", **fields}


class LimitsTest(unittest.TestCase):
    def pointers(self, sent: dict) -> list[str]:
        found = slackbot.problems(sent, sent["type"], "/view")
        return [message.split("[json-pointer:")[1].rstrip("]") for message in found]

    def test_each_limit(self):
        option = {"text": text("a"), "value": "a"}
        cases = [
            (24, "/title/text", lambda n: view(title=text("x" * n))),
            (3000, "/private_metadata", lambda n: view(private_metadata="x" * n)),
            (100, "/blocks", lambda n: view(*[{"type": "divider"}] * n)),
            (150, "/blocks/0/text/text", lambda n: view({"type": "header", "text": text("x" * n)})),
            (3000, "/blocks/0/text/text", lambda n: view({"type": "section", "text": text("x" * n, "mrkdwn")})),
            (2000, "/blocks/0/fields/0/text", lambda n: view({"type": "section", "fields": [text("x" * n)]})),
            (3000, "/blocks/0/elements/0/text", lambda n: view({"type": "context", "elements": [text("x" * n)]})),
            (25, "/blocks/0/elements", lambda n: view({"type": "actions", "elements": [button()] * n})),
            (
                75,
                "/blocks/0/elements/0/text/text",
                lambda n: view({"type": "actions", "elements": [button(text=text("x" * n))]}),
            ),
            (
                2000,
                "/blocks/0/accessory/value",
                lambda n: view({"type": "section", "accessory": button(value="x" * n)}),
            ),
            (
                100,
                "/blocks/0/element/options",
                lambda n: view({"type": "input", "element": {"type": "static_select", "options": [option] * n}}),
            ),
            (
                5,
                "/blocks/0/accessory/options",
                lambda n: view({"type": "section", "accessory": {"type": "overflow", "options": [option] * n}}),
            ),
            (
                75,
                "/blocks/0/element/option_groups/0/options/0/text/text",
                lambda n: view(
                    {
                        "type": "input",
                        "element": {
                            "type": "static_select",
                            "option_groups": [{"label": text("a"), "options": [{"text": text("x" * n), "value": "a"}]}],
                        },
                    }
                ),
            ),
            (
                30,
                "/blocks/0/accessory/confirm/deny/text",
                lambda n: view({"type": "section", "accessory": button(confirm={"deny": text("x" * n)})}),
            ),
        ]
        for limit, pointer, build in cases:
            with self.subTest(pointer=pointer, limit=limit):
                self.assertEqual(self.pointers(build(limit)), [])
                self.assertEqual(self.pointers(build(limit + 1)), [f"/view{pointer}"])

    def test_empty_text(self):
        self.assertEqual(self.pointers(view({"type": "header", "text": text("")})), ["/view/blocks/0/text/text"])
        self.assertEqual(
            self.pointers(view({"type": "context", "elements": [text("")]})), ["/view/blocks/0/elements/0/text"]
        )


class StandInTest(unittest.TestCase):
    def test_windows(self):
        slack = slackbot.Slack("T1")
        first = slack.answer("views.open", {"view": view()})["view"]
        slack.answer("views.push", {"view": view(title=text("Second"))})
        slack.answer("views.update", {"view_id": first["id"], "view": view(title=text("Changed"))})
        self.assertEqual([w["title"]["text"] for w in slack.windows], ["Changed", "Second"])
        refused = slack.answer("views.update", {"view_id": first["id"], "view": view(title=text("x" * 25))})
        self.assertEqual((refused["ok"], refused["error"]), (False, "invalid_arguments"))
        self.assertEqual(slack.windows[0]["title"]["text"], "Changed")
        self.assertEqual(slack.answer("views.update", {"view_id": "V0", "view": view()})["error"], "not_found")

    def test_windows_name_the_ones_below_them(self):
        slack = slackbot.Slack("T1")
        first = slack.answer("views.open", {"view": view()})["view"]
        second = slack.answer("views.push", {"view": view()})["view"]
        third = slack.answer("views.push", {"view": view()})["view"]
        changed = slack.answer("views.update", {"view_id": third["id"], "view": view()})["view"]
        self.assertEqual((first["previous_view_id"], first["root_view_id"]), (None, first["id"]))
        self.assertEqual((second["previous_view_id"], second["root_view_id"]), (first["id"], first["id"]))
        for shown in (third, changed):
            self.assertEqual((shown["previous_view_id"], shown["root_view_id"]), (second["id"], first["id"]))

    def test_a_call_that_is_set_to_fail(self):
        failure = {"ok": False, "error": "internal_error"}
        for method in ("views.open", "views.push", "views.update"):
            with self.subTest(method=method):
                slack = slackbot.Slack("T1", [{**view(), "id": "V1"}], {method: failure})
                self.assertEqual(slack.answer(method, {"view_id": "V1", "view": view(title=text("New"))}), failure)
                self.assertEqual([w["title"]["text"] for w in slack.windows], ["Title"])
                self.assertEqual([call["method"] for call in slack.calls], [method])

    def test_submitted_forms(self):
        def after(answer: object, change_it: bool = False) -> list[str]:
            slack = slackbot.Slack("T1")
            slack.answer("views.open", {"view": view(title=text("Below"))})
            form = slack.answer("views.push", {"view": view(title=text("Form"))})["view"]
            if change_it:
                slack.answer("views.update", {"view_id": form["id"], "view": view(title=text("Saved"))})
            slack.submitted(form, answer)
            return [w["title"]["text"] for w in slack.windows]

        wait = view(title=text("Wait"))
        self.assertEqual(after(""), ["Below"])
        self.assertEqual(after({"response_action": "errors", "errors": {}}), ["Below", "Form"])
        self.assertEqual(after({"response_action": "update", "view": wait}), ["Below", "Wait"])
        self.assertEqual(after({"response_action": "update", "view": wait}, change_it=True), ["Below", "Saved"])
        self.assertEqual(after({"response_action": "push", "view": wait}), ["Below", "Form", "Wait"])
        self.assertEqual(after({"response_action": "clear"}), [])

    def test_messages_and_other_methods(self):
        slack = slackbot.Slack("T1", answers={"users.list": {"members": [1]}, "files.list": {"files": []}})
        divider = {"type": "divider"}
        self.assertTrue(slack.answer("chat.postMessage", {"channel": "C1", "blocks": [divider] * 50})["ok"])
        self.assertEqual(slack.answer("chat.postMessage", {"blocks": [divider] * 51})["error"], "invalid_blocks")
        self.assertEqual(slack.answer("users.list", {}), {"ok": True, "members": [1]})
        self.assertEqual(slack.answer("files.list", {}), {"ok": True, "files": []})
        self.assertEqual(slack.answer("reactions.add", {})["error"], "unknown_method")
        self.assertEqual(len(slack.refused), 2)


class WholeRunTest(unittest.TestCase):
    def run_bot(self, command: str = "", seconds: int = 30, **asked: object) -> dict:
        with tempfile.TemporaryDirectory() as folder:
            for name, source in MODULES.items():
                path = Path(folder, name)
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(source)
            asked = {"team": "T1", "fields": {"command": command, "team_id": "T1"}, "seconds": seconds, **asked}
            env = {name: value for name, value in os.environ.items() if not name.lower().endswith("_proxy")}
            done = subprocess.run(
                [sys.executable, SCRIPT],
                input=json.dumps(asked),
                capture_output=True,
                text=True,
                cwd=folder,
                env=env,
                timeout=45,
            )
        self.assertEqual(done.returncode, 0, done.stderr)
        return json.loads(done.stdout)

    def test_a_window(self):
        seen = self.run_bot("/help")
        self.assertEqual((seen["status"], seen["window"]["title"]["text"]), (200, "/help"))
        self.assertEqual((seen["refused"], seen["errors"]), ([], []))
        self.assertEqual([call["method"] for call in seen["calls"]], ["views.open"])
        self.assertNotIn("token", seen["calls"][0]["sent"])

    def test_a_refused_window(self):
        seen = self.run_bot("/" + "x" * 24)
        self.assertIsNone(seen["window"])
        self.assertEqual(seen["refused"], ["[ERROR] must be less than 25 characters [json-pointer:/view/title/text]"])
        self.assertEqual(seen["errors"], ["refused: invalid_arguments"])

    def test_a_form_that_changes_the_window_below_it(self):
        slack = slackbot.Slack("T1")
        first = slack.answer("views.open", {"view": view()})["view"]
        form = slack.answer("views.push", {"view": view()})["view"]
        payload = json.dumps({"type": "view_submission", "view": form})
        seen = self.run_bot(fields={"payload": payload}, windows=slack.windows)
        self.assertEqual(seen["refused"], [])
        self.assertEqual([(w["id"], w["title"]["text"]) for w in seen["windows"]], [(first["id"], "Changed")])
        self.assertEqual(seen["window"], seen["windows"][-1])

    def test_a_job_that_never_ends(self):
        started = time.monotonic()
        seen = self.run_bot("/hangs", seconds=1)
        self.assertLess(time.monotonic() - started, 30)
        self.assertEqual((seen["finished"], seen["window"]), (False, None))

    def test_a_job_that_raises(self):
        seen = self.run_bot("/breaks")
        self.assertEqual(
            (seen["finished"], seen["errors"]), (True, ["a background job raised ValueError: nobody asked"])
        )

    def test_a_cancelled_job(self):
        job = slackbot.concurrent.futures.Future()
        job.cancel()
        self.assertEqual(slackbot.raised_in([job]), [])

    def test_requests_without_an_answer(self):
        here, there = "http://localhost:3001", "https://example.test"
        seen = self.run_bot(f"/save {here}/unsent {here}/fails {there}/silent {here}/silent?key=1")
        self.assertEqual((seen["finished"], seen["unanswered"]), (True, ["POST /silent"]))


if __name__ == "__main__":
    unittest.main()
