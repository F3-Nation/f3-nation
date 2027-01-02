import os

# Force deterministic values for env-driven feature flags before any app module
# (e.g. utilities.constants) loads the developer's local .env, so test outcomes
# don't depend on ambient dev settings like ENABLE_DEBUGGING=true.
os.environ["ENABLE_DEBUGGING"] = "false"
# An empty value keeps dotenv from loading the local GCS_EMULATOR_HOST, so storage
# tests use the /mnt path unless they set the emulator host themselves.
os.environ["GCS_EMULATOR_HOST"] = ""
# Importing main or the scripts installs PostHog error tracking. "test" keeps a
# developer's staging or production settings from attaching a real client during
# collection; the error-tracking tests set their own environment and a stub client.
os.environ["SLACKBOT_ENV"] = "test"
# Outside production, importing main or the job stops without an API base URL.
os.environ["F3_API_BASE_URL"] = "http://api.test"

# Registered here, not in each test module, so the session-scoped container
# starts once per run rather than once per module that imports the fixtures.
# The collection hook applies the `postgres` marker's rules to the whole suite.
from tests.postgres_fixture import postgres_server, pytest_collection_modifyitems  # noqa: E402, F401
