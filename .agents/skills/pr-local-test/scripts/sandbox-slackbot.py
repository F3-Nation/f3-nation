"""Sends the Slackbot one signed Slack request and prints what it answered and showed, as JSON.

`runner.sh slackbot` runs it from apps/slackbot on the throwaway machine. The bot's own code runs
unchanged, except that its Slack client talks to the stand-in below. Standard input holds the
request that slackbot() in sandbox-checks.mjs built: {team, fields, windows, answers}.
The tests also set `seconds`, how long the bot gets.
"""

from __future__ import annotations

import concurrent.futures
import hashlib
import hmac
import json
import logging
import os
import secrets
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

WAIT_SECONDS = 150

# The most characters or items Slack's documentation allows in each field:
# https://docs.slack.dev/reference/views and https://docs.slack.dev/reference/block-kit
ANY_TEXT = 3000
ANYWHERE = {"action_id": 255, "block_id": 255, "option_groups": 100, "options": 100, "placeholder": 150}
LIMITS = {
    "modal": {"blocks": 100, "callback_id": 255, "close": 24, "private_metadata": 3000, "submit": 24, "title": 24},
    "home": {"blocks": 100, "callback_id": 255, "private_metadata": 3000},
    "message": {"blocks": 50},
    "actions": {"elements": 25},
    "context": {"elements": 10},
    "header": {"text": 150},
    "image": {"alt_text": 2000, "image_url": 3000, "title": 2000},
    "input": {"hint": 2000, "label": 2000},
    "section": {"fields": 10},
    "field": {"text": 2000},
    "video": {"author_name": 49, "description": 199, "title": 199},
    "button": {"accessibility_label": 75, "text": 75, "url": 3000, "value": 2000},
    "checkboxes": {"options": 10},
    "radio_buttons": {"options": 10},
    "overflow": {"options": 5},
    "option": {"description": 75, "text": 75, "url": 3000, "value": 150},
    "option_group": {"label": 75},
    "confirm": {"confirm": 30, "deny": 30, "text": 300, "title": 100},
    "mrkdwn": {"text": ANY_TEXT},
    "plain_text": {"text": ANY_TEXT},
}
# What the things in these fields are, where they don't say it in a `type` of their own.
KINDS = {
    "confirm": "confirm",
    "fields": "field",
    "initial_option": "option",
    "initial_options": "option",
    "option_groups": "option_group",
    "options": "option",
}


def problems(node: dict, kind: str, where: str) -> list[str]:
    """Slack's error message for everything in `node` that is longer than its documentation allows."""
    found = []
    limits = {**ANYWHERE, **LIMITS.get(kind, {})}
    for key, value in node.items():
        at = f"{where}/{key}"
        # A text is an object that holds the words, or the words themselves.
        text = isinstance(value, dict) and isinstance(value.get("text"), str)
        size = value["text"] if text else value
        pointer = f"{at}/text" if text else at
        most = limits.get(key, ANY_TEXT if text else None)
        if most is not None and isinstance(size, (str, list)) and len(size) > most:
            if isinstance(size, list):
                found.append(f"[ERROR] no more than {most} items allowed [json-pointer:{at}]")
            else:
                found.append(f"[ERROR] must be less than {most + 1} characters [json-pointer:{pointer}]")
        elif size == "" and (text or key == "text"):
            found.append(f"[ERROR] must be more than 0 characters [json-pointer:{pointer}]")
        if text:
            continue
        children = [(f"{at}/{i}", child) for i, child in enumerate(value)] if isinstance(value, list) else [(at, value)]
        for path, child in children:
            if isinstance(child, dict):
                found.extend(problems(child, KINDS.get(key) or child.get("type", ""), path))
    return found


class Slack:
    """What the stand-in was asked, and the windows it shows, with the one on top last."""

    def __init__(self, team: str, windows: list[dict] | None = None, answers: dict | None = None):
        self.team = team
        self.windows = list(windows or [])
        self.answers = answers or {}
        self.calls: list[dict] = []
        self.refused: list[str] = []
        self.lock = threading.Lock()

    def answer(self, method: str, sent: dict) -> dict:
        with self.lock:
            self.calls.append({"method": method, "sent": sent})
            chosen = self.answers.get(method, {})
            # A call that fails changes no window.
            if chosen.get("ok") is False:
                return chosen
            if method.startswith("views."):
                reply = self.show(method, sent)
            else:
                reply = self.known(method, sent)
            return {**reply, **chosen}

    def refuse(self, error: str, messages: list[str]) -> dict:
        self.refused.extend(messages)
        return {"ok": False, "error": error, "response_metadata": {"messages": messages}}

    def show(self, method: str, sent: dict) -> dict:
        view = sent.get("view") or {}
        found = problems(view, view.get("type", ""), "/view")
        if found:
            return self.refuse("invalid_arguments", found)
        ids = ("view_id", "id"), ("external_id", "external_id")
        old = [w for w in self.windows for key, own in ids if sent.get(key) and w.get(own) == sent[key]]
        if method == "views.update" and not old:
            return self.refuse("not_found", [f"views.update: no window {sent.get('view_id')}"])
        # A window can be sent back in a later run, so its id must not repeat.
        own = old[0]["id"] if old else f"V{secrets.token_hex(5).upper()}"
        # The window below it, and the lowest one. Only a pushed window has another below it.
        if old:
            previous, root = old[0].get("previous_view_id"), old[0].get("root_view_id")
        elif method == "views.push" and self.windows:
            previous = self.windows[-1].get("id")
            root = self.windows[-1].get("root_view_id") or previous
        else:
            previous, root = None, own
        shown = {
            **view,
            "id": own,
            "previous_view_id": previous,
            "root_view_id": root,
            "team_id": self.team,
            "hash": secrets.token_hex(5),
            "state": {"values": {}},
        }
        if old:
            self.windows[self.windows.index(old[0])] = shown
        else:
            self.windows.append(shown)
        return {"ok": True, "view": shown}

    def submitted(self, form: dict, answer: object) -> None:
        """Does with a submitted form what Slack does on the bot's answer: by default, it closes."""
        action = answer.get("response_action") if isinstance(answer, dict) else None
        with self.lock:
            if action == "clear":
                self.windows.clear()
            elif action == "push":
                self.show("views.push", answer)
            elif action == "update":
                # The bot answers before it works on, so a change it made itself came later.
                if form in self.windows:
                    self.show("views.update", {**answer, "view_id": form.get("id")})
            elif action != "errors":
                self.windows = [window for window in self.windows if window.get("id") != form.get("id")]

    def known(self, method: str, sent: dict) -> dict:
        channel = sent.get("channel") or "CSANDBOX"
        if method in ("chat.postMessage", "chat.postEphemeral", "chat.update"):
            found = problems({"blocks": sent.get("blocks") or []}, "message", "")
            if found:
                return self.refuse("invalid_blocks", found)
            ts = sent.get("ts") or f"1700000000.{len(self.calls):06}"
            return {"ok": True, "channel": channel, "ts": ts, "message_ts": ts, "message": {**sent, "ts": ts}}
        known = {
            "auth.test": {"team_id": self.team, "team": "Sandbox", "user_id": "UBOT", "user": "bot", "bot_id": "BBOT"},
            "chat.delete": {},
            "conversations.history": {"messages": []},
            "conversations.info": {"channel": {"id": channel, "name": "sandbox"}},
            "conversations.join": {"channel": {"id": channel, "name": "sandbox"}},
            "conversations.list": {"channels": [{"id": "CSANDBOX", "name": "sandbox"}]},
            "conversations.open": {"channel": {"id": "DSANDBOX"}},
            "team.info": {"team": {"id": self.team, "name": "Sandbox", "domain": "sandbox"}},
            "users.list": {"members": []},
        }
        if method not in known and method not in self.answers:
            return self.refuse("unknown_method", [f"{method}: the stand-in has no answer; pass one in `answers`"])
        return {"ok": True, **known.get(method, {})}


def sent_fields(content_type: str, raw: str) -> dict:
    """What a Slack client sent, with the parts it sends as JSON text decoded and its token left out."""
    fields = json.loads(raw or "{}") if "json" in content_type else dict(urllib.parse.parse_qsl(raw))
    for key in ("view", "blocks", "attachments", "metadata"):
        if isinstance(fields.get(key), str):
            fields[key] = json.loads(fields[key])
    fields.pop("token", None)
    return fields


def listen(slack: Slack) -> str:
    """Starts the stand-in. Returns the address its Slack methods are at."""

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            path, _, query = self.path.partition("?")
            raw = self.rfile.read(int(self.headers.get("content-length") or 0)).decode(errors="replace")
            sent = sent_fields(self.headers.get("content-type") or "", raw or query)
            body = json.dumps(slack.answer(path.rsplit("/", 1)[-1], sent)).encode()
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        do_GET = do_POST

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{server.server_port}/api/"


def signed(fields: dict) -> tuple[str, dict]:
    body = urllib.parse.urlencode(fields)
    now = str(int(time.time()))
    secret = os.environ["SLACK_SIGNING_SECRET"].encode()
    signature = hmac.new(secret, f"v0:{now}:{body}".encode(), hashlib.sha256).hexdigest()
    return body, {
        "content-type": "application/x-www-form-urlencoded",
        "x-slack-request-timestamp": now,
        "x-slack-signature": f"v0={signature}",
    }


class Errors(logging.Handler):
    """Keeps what the bot logs as an error."""

    def __init__(self):
        super().__init__(logging.ERROR)
        self.seen: list[str] = []

    def emit(self, record):
        raised = record.exc_info and record.exc_info[1]
        self.seen.append(record.getMessage()[:600] + (f" ({type(raised).__name__}: {raised})"[:600] if raised else ""))


def track_jobs() -> list[concurrent.futures.Future]:
    """The bot answers Slack first and works on in a thread pool, so what it starts there is waited for."""
    jobs = []
    submit = concurrent.futures.ThreadPoolExecutor.submit

    def tracked(self, *args, **kwargs):
        job = submit(self, *args, **kwargs)
        jobs.append(job)
        return job

    concurrent.futures.ThreadPoolExecutor.submit = tracked
    return jobs


def track_unanswered() -> list[str]:
    """The bot's requests to this machine that got no answer. The API may still be working on them."""
    import requests
    from urllib3.exceptions import NewConnectionError

    unanswered = []
    request = requests.Session.request

    def tracked(self, method, url, *args, **kwargs):
        try:
            return request(self, method, url, *args, **kwargs)
        except requests.RequestException as error:
            to = urllib.parse.urlsplit(url)
            # Without a connection, nothing was sent.
            unsent = isinstance(getattr(error.args[0], "reason", None) if error.args else None, NewConnectionError)
            if to.hostname in ("localhost", "127.0.0.1") and not unsent:
                unanswered.append(f"{method.upper()} {to.path}")
            raise

    requests.Session.request = tracked
    return unanswered


def wait_for(jobs: list[concurrent.futures.Future], seconds: float) -> bool:
    """Whether every job ended in time."""
    end = time.monotonic() + seconds
    # A job can start another one.
    while running := [job for job in jobs if not job.done()]:
        if time.monotonic() > end:
            return False
        concurrent.futures.wait(running, timeout=min(1, seconds))
    return True


def raised_in(jobs: list[concurrent.futures.Future]) -> list[str]:
    """What ended jobs raised. A pool keeps it to itself unless the bot asks for the job's result."""
    raised = [job.exception() for job in jobs if job.done() and not job.cancelled()]
    return [f"a background job raised {type(error).__name__}: {error}"[:600] for error in raised if error]


def main() -> None:
    asked = json.load(sys.stdin)
    # The bot can print to standard output, which has to hold only the result.
    result = os.fdopen(os.dup(1), "w")
    os.dup2(2, 1)
    slack = Slack(asked["team"], asked.get("windows"), asked.get("answers"))
    address = listen(slack)
    jobs = track_jobs()

    sys.path.insert(0, os.getcwd())
    from dotenv import load_dotenv

    # The bot reads most of its settings when it is imported.
    load_dotenv(".env")
    from slack_sdk.web.base_client import BaseClient

    start = BaseClient.__init__

    def to_the_stand_in(self, *args, **kwargs):
        start(self, *args, **kwargs)
        self.base_url = address
        self.proxy = None

    BaseClient.__init__ = to_the_stand_in
    unanswered = track_unanswered()

    from main import get_slack_app
    from slack_bolt.request import BoltRequest

    errors = Errors()
    logging.getLogger().addHandler(errors)
    app = get_slack_app()
    slack.calls.clear()
    body, headers = signed(asked["fields"])
    response = app.dispatch(BoltRequest(body=body, headers=headers))
    finished = wait_for(jobs, asked.get("seconds", WAIT_SECONDS))
    try:
        answer = json.loads(response.body)
    except ValueError:
        answer = response.body
    payload = json.loads(asked["fields"].get("payload") or "{}")
    if payload.get("type") == "view_submission" and response.status == 200:
        slack.submitted(payload["view"], answer)
    # A job that didn't end in time can still be calling the stand-in.
    with slack.lock:
        shown = json.dumps(
            {
                "status": response.status,
                "answer": answer,
                "window": slack.windows[-1] if slack.windows else None,
                "windows": slack.windows,
                "refused": slack.refused,
                "errors": errors.seen + raised_in(jobs),
                "calls": slack.calls,
                "unanswered": unanswered,
                "finished": finished,
            }
        )
    print(shown, file=sys.stderr)
    with result:
        result.write(shown)
    # A normal exit waits for threads that the bot leaves running.
    sys.stderr.flush()
    os._exit(0)


if __name__ == "__main__":
    main()
