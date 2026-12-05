"""The bot stores a record's type only in `attendance.attendance_type`.

The `attendance_types` and `attendance_x_attendance_types` tables are being dropped, so no bot code outside the
tests may import their models: a writer that adds link rows would bring back the sync trigger's view of the type.
"""

import ast
from pathlib import Path

SLACKBOT_DIR = Path(__file__).resolve().parents[1]
SKIPPED_DIRS = frozenset({"tests", "node_modules", ".venv"})
TYPE_TABLE_MODELS = frozenset({"AttendanceType", "Attendance_x_AttendanceType"})


def _bot_sources():
    for path in sorted(SLACKBOT_DIR.rglob("*.py")):
        if SKIPPED_DIRS.isdisjoint(path.relative_to(SLACKBOT_DIR).parts):
            yield path


def _type_table_names(path: Path) -> list[str]:
    tree = ast.parse(path.read_text(), filename=str(path))
    names = [alias.name for node in ast.walk(tree) if isinstance(node, ast.ImportFrom) for alias in node.names]
    names += [node.attr for node in ast.walk(tree) if isinstance(node, ast.Attribute)]
    return sorted({name for name in names if name in TYPE_TABLE_MODELS})


def test_no_bot_code_uses_the_attendance_type_tables():
    sources = list(_bot_sources())
    # Proves the scan reached the bot's code: an empty scan would find no offenders and pass.
    assert SLACKBOT_DIR / "features" / "calendar" / "home.py" in sources
    offenders = {str(path.relative_to(SLACKBOT_DIR)): names for path in sources if (names := _type_table_names(path))}

    assert offenders == {}
