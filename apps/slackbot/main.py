# Entrypoint for the F3 Slackbot service.

import logging
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Callable, Tuple

import functions_framework
from dotenv import load_dotenv
from flask import Request, Response
from google.cloud.logging_v2.handlers import StructuredLogHandler, setup_logging
from slack_bolt import Ack, App
from slack_bolt.adapter.google_cloud_functions import SlackRequestHandler
from slack_bolt.adapter.socket_mode import SocketModeHandler
from slack_sdk.errors import SlackApiError
from slack_sdk.web import WebClient

from features import strava
from features.calendar.event_instance import EventCreatorNotQError
from features.calendar.series import PartialSeriesCreateError, SeriesAccessError, SeriesEditError, series_date_errors
from features.region import region_social_errors
from infrastructure.api_client.exceptions import (
    F3ApiAuthError,
    F3ApiError,
    F3ApiNotFoundError,
)
from infrastructure.error_tracking import install_error_tracking, safe_exception, scrub
from infrastructure.strava_credentials import StravaNotConnectedError
from utilities.builders import SUBMISSION_WAIT_VIEW, add_debug_form, add_loading_form, send_error_response
from utilities.constants import ENABLE_DEBUGGING, LOCAL_DEVELOPMENT, SOCKET_MODE, is_production_deployment
from utilities.database.orm import SlackSettings
from utilities.helper_functions import (
    UnlinkedSlackIdentityError,
    get_oauth_settings,
    get_region_record,
    get_request_type,
    safe_get,
    update_local_region_records,
)
from utilities.routing import MAIN_MAPPER
from utilities.slack.actions import ADD_SERIES_CALLBACK_ID, EVENT_PREBLAST_HC_UN_HC, LOADING_ID, REGION_CALLBACK_ID
from utilities.slack_tokens.crypto import check_encryption_key


def setup_debugger():
    try:
        # Only ever enable debugger in local development
        if not (LOCAL_DEVELOPMENT and ENABLE_DEBUGGING):
            return

        import debugpy

        debugpy.listen(("127.0.0.1", 5678))
        logging.getLogger().info("Waiting for debugger attach on port 5678...")
        debugpy.wait_for_client()
    except Exception as exc:  # pragma: no cover - best-effort debug helper
        logging.getLogger().warning(f"Failed to initialize debugpy: {exc}")


load_dotenv()
is_production_deployment()
setup_debugger()


def get_user_facing_error_message(exc: Exception, request_id: str | None = None) -> str:
    if isinstance(exc, (SeriesAccessError, SeriesEditError, PartialSeriesCreateError, EventCreatorNotQError)):
        return str(exc)
    if request_id == ADD_SERIES_CALLBACK_ID and isinstance(exc, F3ApiError) and exc.status_code == 409:
        return "The series changed. Reopen Manage Series and try again."
    if isinstance(exc, (UnlinkedSlackIdentityError, StravaNotConnectedError)):
        return str(exc)
    if isinstance(exc, F3ApiAuthError):
        return "The Slackbot could not authenticate with the F3 Nation API."
    if isinstance(exc, F3ApiNotFoundError):
        return "The requested F3 Nation resource could not be found."
    if isinstance(exc, F3ApiError):
        return "Something went wrong while contacting the F3 Nation API. Please try again later."
    return "Something went wrong. Please try again later."


process_before_response = os.environ.get("PROCESS_BEFORE_RESPONSE", "false").lower() == "true"
logging_level = logging.DEBUG if os.environ.get("LOG_LEVEL", "INFO").upper() == "DEBUG" else logging.INFO
if LOCAL_DEVELOPMENT:
    logger = logging.getLogger()
    logger.setLevel(logging_level)
    handler = logging.StreamHandler()
    logger.addHandler(handler)
else:
    handler = StructuredLogHandler()
    setup_logging(handler, log_level=logging_level)
# Sends ERROR records to PostHog; does nothing without POSTHOG_KEY or when SLACKBOT_ENV is local/test.
install_error_tracking(app="slackbot")
check_encryption_key()

_app = None
_app_lock = threading.Lock()
# Slack Bolt's default ThreadPoolExecutor uses 5 workers, which starves ack()
# when several I/O-heavy handlers run concurrently on one Cloud Run instance.
LISTENER_MAX_WORKERS = 20


def create_slack_app() -> App:
    try:
        slack_app = App(
            process_before_response=process_before_response,
            oauth_settings=get_oauth_settings(),
            listener_executor=ThreadPoolExecutor(max_workers=LISTENER_MAX_WORKERS),
        )
    except Exception as exc:
        raise RuntimeError(
            "Error initializing Slackbot: you may need to set up your .env file with the appropriate Slack "
            "credentials. "
            f"Exception: {exc}"
        ) from exc

    try:
        args = [main_response]
        lazy_kwargs = {}

        match_all_pattern = re.compile(".*")
        slack_app.action(match_all_pattern)(*args, **lazy_kwargs)
        slack_app.view(match_all_pattern)(*args, **lazy_kwargs)
        slack_app.command(match_all_pattern)(*args, **lazy_kwargs)
        slack_app.view_closed(match_all_pattern)(*args, **lazy_kwargs)
        slack_app.event(match_all_pattern)(*args, **lazy_kwargs)
        slack_app.options(match_all_pattern)(*args, **lazy_kwargs)
        slack_app.shortcut(match_all_pattern)(*args, **lazy_kwargs)
    except Exception:
        pass

    return slack_app


def get_slack_app() -> App:
    global _app
    if _app is None:
        with _app_lock:
            if _app is None:
                _app = create_slack_app()
    return _app


# ----------------------------------------
# Production Mode: Google Cloud Function HTTP Handler
# (DISABLED in local development)
# ----------------------------------------
if not LOCAL_DEVELOPMENT:

    @functions_framework.http
    def handler(request: Request):
        if request.path == "/":
            return Response("Service is running", status=200, headers={"Access-Control-Allow-Origin": "*"})
        elif request.path == "/exchange_token":
            # The query string carries the OAuth code and state; never log the request.
            logging.info("slack.strava.token_exchange.received")
            return strava.strava_exchange_token(request)
        elif request.path[:6] == "/slack":
            slack_handler = SlackRequestHandler(app=get_slack_app())
            return slack_handler.handle(request)
        elif request.path == "/hourly-runner-complete":
            update_local_region_records()
            return Response("Hourly runner completion endpoint", status=200)
        else:
            return Response(f"Invalid path: {request.path}", status=404)


def _load_region_record(team_id, body, context, client, logger) -> SlackSettings:
    try:
        return get_region_record(team_id, body, context, client, logger)
    except Exception as exc:
        logger.warning(f"Error getting region record: {exc}")
        return SlackSettings(team_id=safe_get(body, "team_id") or safe_get(body, "team", "id"))


def main_response(body: dict, logger: logging.Logger, client: WebClient, ack: Ack, context: dict, req=None):
    request_type, request_id = get_request_type(body)

    logger.info("slack.request.received type=%s", request_type)

    team_id = safe_get(body, "team_id") or safe_get(body, "team", "id")

    lookup: Tuple[Callable, bool] = safe_get(safe_get(MAIN_MAPPER, request_type), request_id)

    if lookup:
        run_function, add_loading, has_submission_ack = lookup
        if request_type not in ("block_suggestion", "view_submission"):
            ack()
            # Replaying a toggle can reverse the first delivery's attendance change.
            if request_id == EVENT_PREBLAST_HC_UN_HC and req and req.headers.get("x-slack-retry-num"):
                return

        if ENABLE_DEBUGGING and request_type != "view_submission":
            body[LOADING_ID] = add_debug_form(body=body, client=client)
            # NOTE: do not put debugging breakpoints above this line
        elif add_loading:
            body[LOADING_ID] = add_loading_form(body=body, client=client)

        region_record: SlackSettings | None = None
        if request_type == "view_submission":
            submission_view_id = safe_get(body, "view", "id")
            if submission_view_id:
                body["submission_view_id"] = submission_view_id

            if request_id == ADD_SERIES_CALLBACK_ID and (errors := series_date_errors(body)):
                ack(response_action="errors", errors=errors)
                return
            if request_id == REGION_CALLBACK_ID:
                region_record = _load_region_record(team_id, body, context, client, logger)
                if errors := region_social_errors(body, region_record):
                    ack(response_action="errors", errors=errors)
                    return
            if has_submission_ack:
                logger.info("View submission received, sending loading modal...")
                ack(
                    response_action="update",
                    view=SUBMISSION_WAIT_VIEW,
                )
            else:
                ack()

        try:
            if region_record is None:
                region_record = _load_region_record(team_id, body, context, client, logger)
            # time the call
            start_time = time.time()
            resp = run_function(
                body=body,
                client=client,
                logger=logger,
                context=context,
                region_record=region_record,
            )
            if request_type == "block_suggestion":
                ack(options=resp if resp is not None else [])
            # elif request_type == "view_submission":
            #     update_submit_modal(
            #         client=client, logger=logger, text="Your data was saved successfully!"
            #     )  # TODO: handle errors
            end_time = time.time()
            logger.info(f"Function {run_function.__name__} took {end_time - start_time:.2f} seconds to run.")
        except Exception as exc:
            send_error_response(
                body=body,
                client=client,
                error=get_user_facing_error_message(exc, request_id),
            )
            if isinstance(exc, (PartialSeriesCreateError, EventCreatorNotQError)):
                exc = exc.failure
            if request_id == ADD_SERIES_CALLBACK_ID and isinstance(exc, F3ApiError) and exc.status_code == 409:
                logger.warning("slack.series.save_conflict status=%s", exc.status_code)
            elif isinstance(exc, (SeriesAccessError, SeriesEditError)):
                logger.warning("slack.series.save_rejected reason=%s", type(exc).__name__)
            elif isinstance(exc, F3ApiError):
                handler_name = getattr(run_function, "__name__", type(run_function).__name__)
                status = str(exc.status_code)
                # One ERROR record per failure: F3ApiError's own text is only the
                # status, so exc_info is safe for Cloud Logging and gives PostHog
                # the stack. The response body stays out of this record.
                logger.error(
                    "slack.f3_api.handler_failed type=%s handler=%s status=%s",
                    request_type,
                    handler_name,
                    status,
                    exc_info=exc,
                    extra={
                        "json_fields": {
                            "event": "slack.f3_api.handler_failed",
                            "handler": handler_name,
                            "status": status,
                        }
                    },
                )
                # The API's message, scrubbed of person data and credentials, at
                # WARNING so it stays in Cloud Logging and is not sent to PostHog.
                logger.warning("slack.f3_api.detail status=%s detail=%s", status, scrub(str(exc.detail))[:500])
            elif isinstance(exc, StravaNotConnectedError):
                logger.warning("strava.connection.not_found")
            elif isinstance(exc, SlackApiError):
                handler_name = getattr(run_function, "__name__", type(run_function).__name__)
                response = getattr(exc, "response", None)
                slack_code = response.get("error") if response is not None else None
                # Cloud Logging formats exc_info into the log message, and
                # SlackApiError's text is the response body. The record stays
                # code-only. PostHog gets a copy with the type and stack.
                logger.error(
                    "slack.api.handler_failed type=%s handler=%s error=%s",
                    request_type,
                    handler_name,
                    slack_code,
                    extra={
                        "json_fields": {
                            "event": "slack.api.handler_failed",
                            "handler": handler_name,
                            "error": slack_code,
                        },
                        "posthog_exception": safe_exception(exc, "slack.api.handler_failed"),
                    },
                )
            else:
                # exc_info keeps the full traceback in Cloud Logging and gives PostHog the real stack.
                logger.error(
                    "slack.handler.failed type=%s handler=%s",
                    request_type,
                    getattr(run_function, "__name__", type(run_function).__name__),
                    exc_info=exc,
                )
    else:
        ack()
        logger.warning(
            f"no handler for path: "
            f"{safe_get(safe_get(MAIN_MAPPER, request_type), request_id) or request_type + ', ' + request_id}"
        )


def start_local_health_server(port: int):
    class HealthHandler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.end_headers()
            self.wfile.write(b"f3 slackbot local socket mode is running")

        # Keep local dev logs focused on bot activity.
        def log_message(self, fmt, *args):
            return

    server = HTTPServer(("127.0.0.1", port), HealthHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server


if __name__ == "__main__":
    port = 8080
    local_http_port = int(os.environ.get("F3_SLACKBOT_PORT") or "3007")

    if LOCAL_DEVELOPMENT and not SOCKET_MODE:
        raise RuntimeError("Local development requires SOCKET_MODE=true.")

    # Ensure SLACK_APP_TOKEN is present
    app_token = os.environ.get("SLACK_APP_TOKEN")
    if not app_token:
        logging.getLogger().error("SLACK_APP_TOKEN is required to run the Slackbot. Please set it in your .env file.")
        exit(1)

    if not SOCKET_MODE:
        try:
            get_slack_app().start(port=port)
            update_local_region_records()
        except KeyboardInterrupt:
            # graceful shutdown during auto-reload
            pass
    else:
        if LOCAL_DEVELOPMENT:
            # The health page is a local convenience; a busy port must not stop the bot.
            try:
                start_local_health_server(local_http_port)
                logging.getLogger().info(f"Local HTTP health server listening on http://localhost:{local_http_port}")
            except OSError as exc:
                logging.getLogger().warning(f"Local HTTP health server could not bind port {local_http_port}: {exc}")

        logging.getLogger().info("Running in local Socket Mode.")

        handler = SocketModeHandler(get_slack_app(), app_token)
        handler.start()
