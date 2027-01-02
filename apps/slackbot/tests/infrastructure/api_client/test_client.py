import os
import subprocess
import sys
import unittest
from unittest.mock import MagicMock, patch

import requests

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../../..")))

from infrastructure.api_client.client import F3ApiClient, get_f3_api_client
from infrastructure.api_client.exceptions import F3ApiAuthError, F3ApiError, F3ApiNotFoundError


class F3ApiClientTest(unittest.TestCase):
    def _make_response(self, status_code: int = 200, ok: bool = True, json_payload=None, text: str = ""):
        response = MagicMock()
        response.status_code = status_code
        response.ok = ok
        response.text = text
        if json_payload is None:
            response.json.side_effect = ValueError("no json")
        else:
            response.json.return_value = json_payload
        return response

    def test_requires_api_key(self):
        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaisesRegex(ValueError, "F3_API_KEY"):
                F3ApiClient()

    def _assert_requires_base_url(self, env):
        with patch.dict(os.environ, {"F3_API_KEY": "test-key", **env}, clear=True):
            with self.assertRaisesRegex(ValueError, "F3_API_BASE_URL"):
                F3ApiClient()

    def test_requires_base_url_in_staging(self):
        self._assert_requires_base_url({"SLACKBOT_ENV": "staging"})

    def test_requires_base_url_in_local_and_test(self):
        self._assert_requires_base_url({"SLACKBOT_ENV": "local"})
        self._assert_requires_base_url({"SLACKBOT_ENV": "test"})

    def test_requires_base_url_when_env_unset(self):
        self._assert_requires_base_url({})

    def test_rejects_blank_base_url_outside_production(self):
        self._assert_requires_base_url({"SLACKBOT_ENV": "staging", "F3_API_BASE_URL": ""})
        self._assert_requires_base_url({"SLACKBOT_ENV": "staging", "F3_API_BASE_URL": "   "})

    def test_uses_configured_base_url_outside_production(self):
        with patch.dict(
            os.environ,
            {
                "F3_API_KEY": "test-key",
                "SLACKBOT_ENV": "staging",
                "F3_API_BASE_URL": "https://staging.api.f3nation.com/",
            },
            clear=True,
        ):
            client = F3ApiClient()

        self.assertEqual(client._base_url, "https://staging.api.f3nation.com")

    def test_defaults_to_production_api_in_production(self):
        with patch.dict(os.environ, {"F3_API_KEY": "test-key", "SLACKBOT_ENV": "production"}, clear=True):
            client = F3ApiClient()

        self.assertEqual(client._base_url, "https://api.f3nation.com")

    def test_blank_base_url_defaults_to_production_api_in_production(self):
        with patch.dict(
            os.environ,
            {"F3_API_KEY": "test-key", "SLACKBOT_ENV": "production", "F3_API_BASE_URL": "   "},
            clear=True,
        ):
            client = F3ApiClient()

        self.assertEqual(client._base_url, "https://api.f3nation.com")

    def test_invalid_key_is_rejected_without_exposing_the_header(self):
        for key in ("synthetic\n", "synthetic\r injected"):
            with patch.dict(os.environ, {"F3_API_KEY": key}, clear=True):
                with self.assertRaisesRegex(ValueError, "^Invalid F3_API_KEY$"):
                    F3ApiClient()

    def test_get_uses_base_url_params_and_timeout(self):
        with patch("infrastructure.api_client.client.requests.Session") as mock_session_cls:
            mock_session = MagicMock()
            mock_session_cls.return_value = mock_session
            mock_session.get.return_value = self._make_response(json_payload={"ok": True})

            with patch.dict(
                os.environ,
                {
                    "F3_API_KEY": "test-key",
                    "F3_API_BASE_URL": "http://api.local",
                    "F3_API_TIMEOUT_SECONDS": "12.5",
                },
                clear=True,
            ):
                client = F3ApiClient()
                result = client.get("/v1/event-tag", params={"pageSize": 1})

        self.assertEqual(result, {"ok": True})
        mock_session.get.assert_called_once_with(
            "http://api.local/v1/event-tag",
            timeout=12.5,
            params={"pageSize": 1},
        )

    def test_post_timeout_replaces_the_default_for_that_call(self):
        with patch("infrastructure.api_client.client.requests.Session") as mock_session_cls:
            mock_session = MagicMock()
            mock_session_cls.return_value = mock_session
            mock_session.post.return_value = self._make_response(json_payload={"ok": True})

            with patch.dict(os.environ, {"F3_API_KEY": "test-key", "F3_API_BASE_URL": "http://api.local"}, clear=True):
                client = F3ApiClient()
                client.post("/v1/slow", json={"a": 1}, timeout_seconds=12.0)
                client.post("/v1/fast", json={"a": 1})

        self.assertEqual(
            [call.kwargs["timeout"] for call in mock_session.post.call_args_list],
            [12.0, 8.0],
        )

    def test_post_timeout_never_shortens_a_longer_configured_timeout(self):
        with patch("infrastructure.api_client.client.requests.Session") as mock_session_cls:
            mock_session = MagicMock()
            mock_session_cls.return_value = mock_session
            mock_session.post.return_value = self._make_response(json_payload={"ok": True})

            with patch.dict(
                os.environ,
                {"F3_API_KEY": "test-key", "F3_API_BASE_URL": "http://api.local", "F3_API_TIMEOUT_SECONDS": "30"},
                clear=True,
            ):
                F3ApiClient().post("/v1/slow", json={"a": 1}, timeout_seconds=12.0)

        self.assertEqual(mock_session.post.call_args.kwargs["timeout"], 30.0)

    def test_get_timeout_replaces_the_default_when_it_is_longer(self):
        with patch("infrastructure.api_client.client.requests.Session") as mock_session_cls:
            mock_session = MagicMock()
            mock_session_cls.return_value = mock_session
            mock_session.get.return_value = self._make_response(json_payload={"ok": True})

            with patch.dict(
                os.environ,
                {
                    "F3_API_KEY": "test-key",
                    "F3_API_BASE_URL": "http://api.local",
                    "F3_API_TIMEOUT_SECONDS": "12.5",
                },
                clear=True,
            ):
                client = F3ApiClient()
                client.get("/v1/x", timeout_seconds=20.0)
                mock_session.get.assert_called_once_with(
                    "http://api.local/v1/x",
                    timeout=20.0,
                    params=None,
                )

                mock_session.get.reset_mock()
                client.get("/v1/x", timeout_seconds=5.0)
                mock_session.get.assert_called_once_with(
                    "http://api.local/v1/x",
                    timeout=12.5,
                    params=None,
                )

    def test_suggestion_timeout_does_not_shorten_ordinary_requests(self):
        with (
            patch("infrastructure.api_client.client.subprocess.run") as run,
            patch("infrastructure.api_client.client.requests.Session") as session,
            patch.dict(
                os.environ,
                {"F3_API_KEY": "test-key", "F3_API_BASE_URL": "http://api.local", "F3_API_TIMEOUT_SECONDS": "8"},
                clear=True,
            ),
        ):
            client = F3ApiClient()
            run.side_effect = subprocess.TimeoutExpired("lookup", 1)
            with self.assertRaises(TimeoutError):
                client.get_suggestion_json("/v1/me/regions")
            self.assertNotIn("test-key", str(run.call_args.args))
            self.assertNotIn("F3_API_KEY", run.call_args.kwargs["env"])
            self.assertEqual(run.call_args.kwargs["stderr"], subprocess.DEVNULL)
            self.assertEqual(run.call_args.kwargs["timeout"], 1.0)
            client.get("/v1/me/regions")
            self.assertEqual(session.return_value.get.call_args.kwargs["timeout"], 8.0)

    def test_suggestion_network_failure_does_not_include_details(self):
        with (
            patch("infrastructure.api_client.client.subprocess.run") as run,
            patch.dict(os.environ, {"F3_API_KEY": "test-key", "F3_API_BASE_URL": "http://api.local"}, clear=True),
        ):
            run.side_effect = OSError("private")
            with self.assertRaises(F3ApiError) as error:
                F3ApiClient().get_suggestion_json("/v1/me/regions")
            self.assertEqual(error.exception.status_code, 0)
            self.assertNotIn("private", error.exception.detail)

    def test_invalid_timeout_falls_back_to_default(self):
        with patch("infrastructure.api_client.client.requests.Session") as mock_session_cls:
            mock_session = MagicMock()
            mock_session_cls.return_value = mock_session
            mock_session.get.return_value = self._make_response(json_payload={"ok": True})

            with patch.dict(
                os.environ,
                {
                    "F3_API_KEY": "test-key",
                    "SLACKBOT_ENV": "production",
                    "F3_API_TIMEOUT_SECONDS": "not-a-number",
                },
                clear=True,
            ):
                client = F3ApiClient()
                client.get("/v1/event-tag")

        self.assertEqual(client._timeout_seconds, 8.0)
        mock_session.get.assert_called_once_with(
            "https://api.f3nation.com/v1/event-tag",
            timeout=8.0,
            params=None,
        )

    def test_raises_not_found_error(self):
        with patch("infrastructure.api_client.client.requests.Session") as mock_session_cls:
            mock_session = MagicMock()
            mock_session_cls.return_value = mock_session
            mock_session.get.return_value = self._make_response(status_code=404, ok=False, text="missing")

            with patch.dict(os.environ, {"F3_API_KEY": "test-key", "F3_API_BASE_URL": "http://api.local"}, clear=True):
                client = F3ApiClient()
                with self.assertRaises(F3ApiNotFoundError):
                    client.get("/v1/event-tag/id/1")

    def test_raises_auth_error(self):
        with patch("infrastructure.api_client.client.requests.Session") as mock_session_cls:
            mock_session = MagicMock()
            mock_session_cls.return_value = mock_session
            mock_session.get.return_value = self._make_response(status_code=401, ok=False, text="unauthorized")

            with patch.dict(os.environ, {"F3_API_KEY": "test-key", "F3_API_BASE_URL": "http://api.local"}, clear=True):
                client = F3ApiClient()
                with self.assertRaises(F3ApiAuthError):
                    client.get("/v1/event-tag/id/1")

    def test_raises_generic_api_error(self):
        with patch("infrastructure.api_client.client.requests.Session") as mock_session_cls:
            mock_session = MagicMock()
            mock_session_cls.return_value = mock_session
            mock_session.get.return_value = self._make_response(status_code=500, ok=False, text="server error")

            with patch.dict(os.environ, {"F3_API_KEY": "test-key", "F3_API_BASE_URL": "http://api.local"}, clear=True):
                client = F3ApiClient()
                with self.assertRaises(F3ApiError) as context:
                    client.get("/v1/event-tag/id/1")

        self.assertEqual(context.exception.status_code, 500)
        self.assertEqual(context.exception.detail, "server error")
        self.assertNotIn("server error", str(context.exception))

    def test_wraps_network_errors(self):
        with patch("infrastructure.api_client.client.requests.Session") as mock_session_cls:
            mock_session = MagicMock()
            mock_session_cls.return_value = mock_session
            mock_session.get.side_effect = requests.RequestException("network down")

            with patch.dict(os.environ, {"F3_API_KEY": "test-key", "F3_API_BASE_URL": "http://api.local"}, clear=True):
                client = F3ApiClient()
                with self.assertRaises(F3ApiError) as context:
                    client.get("/v1/event-tag")

        self.assertEqual(context.exception.status_code, 0)
        self.assertIn("network down", context.exception.detail)
        self.assertNotIn("network down", str(context.exception))

    def test_handles_204_and_non_json_success(self):
        with patch("infrastructure.api_client.client.requests.Session") as mock_session_cls:
            mock_session = MagicMock()
            mock_session_cls.return_value = mock_session

            response_204 = self._make_response(status_code=204, ok=True, text="")
            response_text = self._make_response(status_code=200, ok=True, json_payload=None, text="ok")
            mock_session.delete.return_value = response_204
            mock_session.post.return_value = response_text

            with patch.dict(os.environ, {"F3_API_KEY": "test-key", "F3_API_BASE_URL": "http://api.local"}, clear=True):
                client = F3ApiClient()
                delete_result = client.delete("/v1/event-tag/id/1")
                post_result = client.post("/v1/event-tag", json={"name": "Tag"})

        self.assertIsNone(delete_result)
        self.assertEqual(post_result, "ok")

    def _post_with_acting_user(self, env: dict[str, str], acting_user_id):
        with patch("infrastructure.api_client.client.requests.Session") as mock_session_cls:
            mock_session = MagicMock()
            mock_session_cls.return_value = mock_session
            mock_session.post.return_value = self._make_response(json_payload={"ok": True})

            with patch.dict(
                os.environ, {"F3_API_KEY": "test-key", "F3_API_BASE_URL": "http://api.local", **env}, clear=True
            ):
                client = F3ApiClient()
                client.post("/v1/attendance", json={"userId": 20}, acting_user_id=acting_user_id)
        return mock_session.post.call_args

    def test_sends_the_acting_user_when_acting_for_users_is_on(self):
        call = self._post_with_acting_user({"F3_API_ACT_FOR_USERS": "true"}, 20)
        self.assertEqual(call.kwargs["headers"], {"acting-user-id": "20"})

    def test_omits_the_acting_user_when_acting_for_users_is_off(self):
        for env in ({}, {"F3_API_ACT_FOR_USERS": "false"}, {"F3_API_ACT_FOR_USERS": "TRUE"}):
            call = self._post_with_acting_user(env, 20)
            self.assertNotIn("headers", call.kwargs, env)

    def test_omits_the_header_when_no_acting_user_is_given(self):
        call = self._post_with_acting_user({"F3_API_ACT_FOR_USERS": "true"}, None)
        self.assertNotIn("headers", call.kwargs)

    def test_patch_sends_the_acting_user_and_body(self):
        with patch("infrastructure.api_client.client.requests.Session") as mock_session_cls:
            mock_session = MagicMock()
            mock_session_cls.return_value = mock_session
            mock_session.patch.return_value = self._make_response(json_payload={"user": {"id": 20}})

            with patch.dict(
                os.environ,
                {"F3_API_KEY": "test-key", "SLACKBOT_ENV": "production", "F3_API_ACT_FOR_USERS": "true"},
                clear=True,
            ):
                result = F3ApiClient().patch("/v1/me/profile", json={"f3Name": "Pax"}, acting_user_id=20)

        self.assertEqual(result, {"user": {"id": 20}})
        call = mock_session.patch.call_args
        self.assertEqual(call.args[0], "https://api.f3nation.com/v1/me/profile")
        self.assertEqual(call.kwargs["json"], {"f3Name": "Pax"})
        self.assertEqual(call.kwargs["headers"], {"acting-user-id": "20"})

    def test_put_sends_the_acting_user_and_body(self):
        with patch("infrastructure.api_client.client.requests.Session") as mock_session_cls:
            mock_session = MagicMock()
            mock_session_cls.return_value = mock_session
            mock_session.put.return_value = self._make_response(json_payload={"user": {"id": 20}})

            with patch.dict(
                os.environ,
                {
                    "F3_API_KEY": "test-key",
                    "F3_API_BASE_URL": "https://api.f3nation.com",
                    "F3_API_ACT_FOR_USERS": "true",
                },
                clear=True,
            ):
                result = F3ApiClient().put("/v1/me/preferences/k", json={"value": False}, acting_user_id=20)

        self.assertEqual(result, {"user": {"id": 20}})
        call = mock_session.put.call_args
        self.assertEqual(call.args[0], "https://api.f3nation.com/v1/me/preferences/k")
        self.assertEqual(call.kwargs["json"], {"value": False})
        self.assertEqual(call.kwargs["headers"], {"acting-user-id": "20"})

    def test_get_f3_api_client_returns_singleton(self):
        with patch("infrastructure.api_client.client.F3ApiClient") as mock_client_cls:
            first_client = MagicMock()
            second_client = MagicMock()
            mock_client_cls.side_effect = [first_client, second_client]

            with patch("infrastructure.api_client.client._client", None):
                result_one = get_f3_api_client()
                result_two = get_f3_api_client()

        self.assertIs(result_one, first_client)
        self.assertIs(result_two, first_client)
        mock_client_cls.assert_called_once()


if __name__ == "__main__":
    unittest.main()
