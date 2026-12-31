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
    """Describe each validation issue using its field label; return no messages if any issue has no label."""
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


def describe_refusal(error: F3ApiError, field_labels: dict[str, str], fallback: str) -> tuple[str, str, str | None]:
    """For a refused write, return the message for the member, a log summary and the API's error code.

    Explain validation issues using member-facing field labels (``field_labels`` maps the API's field names to
    them), or use ``fallback`` if any issue cannot be explained. For other refusals, use the API's message when
    available. Keep submitted values out of the log summary. The code is None when the response has no string
    code."""
    try:
        payload = json.loads(error.detail)
    except ValueError:
        payload = None
    if not isinstance(payload, dict):
        return fallback, "code=? fallback=true", None
    raw_code = payload.get("code")
    code = raw_code if isinstance(raw_code, str) else None
    summary = f"code={_safe_token(raw_code)}"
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
        return fallback, f"{summary} fallback=true", code
    return message, f"{summary} fallback=false", code


def is_api_not_found(error: F3ApiError) -> bool:
    """Whether the API says the record doesn't exist. Any other 404 (wrong base URL, missing route) is a fault."""
    return error.status_code == 404 and describe_refusal(error, {}, "")[2] == "NOT_FOUND"
