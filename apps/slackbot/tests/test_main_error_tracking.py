import importlib
from unittest.mock import patch

import main


def test_service_attaches_the_posthog_handler_as_slackbot():
    with patch("infrastructure.error_tracking.install_error_tracking") as install:
        importlib.reload(main)
    install.assert_called_once_with(app="slackbot")
    importlib.reload(main)
