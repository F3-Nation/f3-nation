import json
import re

from infrastructure.api_client.exceptions import F3ApiError


def _safe_token(value) -> str:
    """``value`` when it is an API error or issue code (letters and underscores only), else ``?``."""
    return value if isinstance(value, str) and re.fullmatch(r"[A-Za-z_]{1,40}", value) else "?"


def _first(path) -> object:
    """The top-level field name of an issue's ``path``, or None."""
    return path[0] if isinstance(path, list) and path else None


def _field_issue_messages(issues: list, field_labels: dict[str, str]) -> list[str]:
    """One message per refused field, named by its form label, or none when any refused field has no label."""
    messages = []
    for issue in issues:
        field = _first(issue.get("path")) if isinstance(issue, dict) else None
        label = field_labels.get(field) if isinstance(field, str) else None
        if label is None:
            return []
        if issue.get("code") == "too_big" and isinstance(issue.get("maximum"), int):
            messages.append(f"{label} can be at most {issue['maximum']} characters.")
        else:
            messages.append(f"{label} isn't valid.")
    return messages


def describe_refusal(error: F3ApiError, field_labels: dict[str, str], fallback: str) -> tuple[str, str]:
    """For a refused write: the API's own reason for the member, or ``fallback`` when it gives none, and a log
    summary that names fields and error codes but never an input value. ``field_labels`` maps the API's field
    names to the labels the member sees."""
    try:
        payload = json.loads(error.detail)
    except ValueError:
        payload = None
    if not isinstance(payload, dict):
        return fallback, "code=? fallback=true"
    summary = f"code={_safe_token(payload.get('code'))}"
    data = payload.get("data")
    issues = data.get("issues") if isinstance(data, dict) else None
    if isinstance(issues, list) and issues:
        fields = [
            f"{_safe_token(_first(issue.get('path')))}:{_safe_token(issue.get('code'))}"
            for issue in issues
            if isinstance(issue, dict)
        ]
        summary += f" issues={','.join(fields)}"
        message = " ".join(_field_issue_messages(issues, field_labels))
    else:
        reason = payload.get("message")
        message = reason if isinstance(reason, str) else ""
    if not message:
        return fallback, f"{summary} fallback=true"
    return message, f"{summary} fallback=false"
