"""How the `postgres` marker selects, skips and guards database tests."""

import pytest

from tests import postgres_fixture

pytest_plugins = ["pytester"]

MARKED = """
import pytest
from tests.postgres_fixture import requires_postgres

pytestmark = requires_postgres

def test_marked(postgres_server):
    pass
"""
UNMARKED = """
import pytest

@pytest.fixture
def database(postgres_server):
    return postgres_server

def test_unmarked(database):
    pass
"""


@pytest.fixture
def run(pytester, monkeypatch):
    """Run pytest on the given modules, with a stand-in for the container."""
    pytester.makeini("[pytest]\nmarkers = postgres: needs the disposable database\naddopts = --strict-markers")
    pytester.makeconftest("""
import pytest
from tests.postgres_fixture import pytest_collection_modifyitems  # noqa: F401

@pytest.fixture(scope="session")
def postgres_server():
    return None
""")

    def run(*args, enabled, **modules):
        if enabled:
            monkeypatch.setenv("SLACKBOT_POSTGRES_TESTS", "1")
        else:
            monkeypatch.delenv("SLACKBOT_POSTGRES_TESTS", raising=False)
        pytester.makepyfile(test_plain="def test_plain():\n    pass\n", **modules)
        return pytester.runpytest_inprocess("-p", "no:cacheprovider", *args)

    return run


def test_marker_selects_only_database_tests(run):
    run("-m", "postgres", enabled=True, test_db=MARKED).assert_outcomes(passed=1, deselected=1)


def test_database_tests_are_skipped_in_an_ordinary_run(run):
    run(enabled=False, test_db=MARKED).assert_outcomes(passed=1, skipped=1)


def test_ordinary_tests_can_be_selected_without_enabling_the_database(run):
    run("-m", "not postgres", enabled=False, test_db=MARKED).assert_outcomes(passed=1, deselected=1)


@pytest.mark.parametrize("expression", ["postgres", "(postgres)", "postgres and not skipif"])
def test_selecting_only_database_tests_without_enabling_them_is_an_error(run, expression):
    result = run("-m", expression, enabled=False, test_db=MARKED)

    assert result.ret == pytest.ExitCode.USAGE_ERROR
    result.stderr.fnmatch_lines(["*SLACKBOT_POSTGRES_TESTS=1*"])


@pytest.mark.parametrize("args", [(), ("-m", "postgres")], ids=["ordinary", "postgres_only"])
def test_using_the_database_without_the_marker_is_an_error(run, args):
    result = run(*args, enabled=True, test_db=UNMARKED)

    assert result.ret == pytest.ExitCode.USAGE_ERROR
    result.stderr.fnmatch_lines(["*requires_postgres*test_db.py::test_unmarked*"])


def test_the_real_suite_registers_the_hook(pytestconfig):
    hooks = pytestconfig.hook.pytest_collection_modifyitems.get_hookimpls()

    assert any(hook.function is postgres_fixture.pytest_collection_modifyitems for hook in hooks)
