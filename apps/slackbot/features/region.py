import copy
import re
from collections.abc import Callable
from logging import Logger
from urllib.parse import urlsplit

import requests
from f3_data_models.models import Org, SlackUser
from f3_data_models.utils import DbManager
from slack_sdk.web import WebClient

from features import connect
from infrastructure.api_client.client import get_f3_api_client
from infrastructure.api_client.exceptions import F3ApiError
from infrastructure.api_client.refusal import describe_refusal
from utilities.builders import send_error_response
from utilities.database.orm import SlackSettings
from utilities.database.special_queries import get_admin_users
from utilities.helper_functions import get_user, inactive_user_names, listed_names, safe_get, upload_files_to_storage
from utilities.slack import actions, orm

SAVE_FAILED = "Your changes weren't saved. Please try again."
NOT_REGION_ADMIN = "Your changes weren't saved because you aren't an admin of this region."
INACTIVE_ACCOUNT = "Your changes weren't saved because your F3 account isn't active."

# Form labels for the API fields this form sends, so a refused field is named the way the member sees it.
REGION_FIELD_LABELS = {
    "name": "Region Title",
    "description": "Region Description",
    "website": "Region Website",
    "email": "Region email",
    "twitter": "Region Twitter",
    "facebook": "Region Facebook",
    "instagram": "Region Instagram",
    "logoUrl": "Region Logo",
    "meta": "Default PAX Vault Filters",
    "admins": "Region Admins",
}


def _valid_facebook_url(host: str, path: str) -> bool:
    is_facebook = host in {"facebook.com", "www.facebook.com", "m.facebook.com"}
    return is_facebook and not path.startswith(("/share", "/sharer"))


def _valid_instagram_url(host: str, path: str) -> bool:
    is_instagram = host in {"instagram.com", "www.instagram.com"}
    return is_instagram and not path.startswith(("/reel", "/p/", "/explore", "/stories"))


def _valid_twitter_url(host: str, path: str) -> bool:
    is_twitter = host in {"twitter.com", "www.twitter.com", "x.com", "www.x.com"}
    return is_twitter and not path.startswith("/intent") and "/status/" not in path


LEGACY_HANDLE = re.compile(r"@[A-Za-z0-9_](?:[A-Za-z0-9_.]{0,28}[A-Za-z0-9_])?")

SOCIAL_URL_FIELDS = (
    (
        actions.REGION_TWITTER,
        "twitter",
        "Region Twitter",
        _valid_twitter_url,
        "Please enter a valid X/Twitter URL (e.g. https://x.com/f3nation)",
        "https://x.com/",
    ),
    (
        actions.REGION_FACEBOOK,
        "facebook",
        "Region Facebook",
        _valid_facebook_url,
        "Please enter a valid Facebook URL (e.g. https://www.facebook.com/f3nation)",
        "https://www.facebook.com/",
    ),
    (
        actions.REGION_INSTAGRAM,
        "instagram",
        "Region Instagram",
        _valid_instagram_url,
        "Please enter a valid Instagram URL (e.g. https://www.instagram.com/f3nation)",
        "https://www.instagram.com/",
    ),
)


def _resolved_path(path: str) -> str:
    """Resolve dot segments the way the Admin portal's URL parser does before checking the path."""
    if not path:
        return ""
    absolute = path.startswith("/")
    segments = path.split("/")[1:] if absolute else path.split("/")
    resolved: list[str] = []
    for index, segment in enumerate(segments):
        lower = segment.lower()
        if lower in {".", "%2e"}:
            if index == len(segments) - 1:
                resolved.append("")
        elif lower in {"..", ".%2e", "%2e.", "%2e%2e"}:
            if resolved:
                resolved.pop()
            if index == len(segments) - 1:
                resolved.append("")
        else:
            resolved.append(segment)
    joined = "/".join(resolved)
    return f"/{joined}" if absolute else joined


def _clean_social_url(value: str | None, is_valid: Callable[[str, str], bool]) -> tuple[str | None, bool]:
    """Trim a social link and check it against the same rules as the Admin portal's URL schemas."""
    trimmed = value.strip() if isinstance(value, str) else ""
    if not trimmed:
        return None, True
    if not trimmed.startswith(("http://", "https://")):
        return trimmed, False
    # The URL standard ignores ASCII tabs and newlines and treats backslashes as slashes in http(s) URLs.
    parse_value = trimmed.replace("\\", "/").replace("\t", "").replace("\r", "").replace("\n", "")
    try:
        parsed = urlsplit(parse_value)
        _ = parsed.port
    except ValueError:
        return trimmed, False
    host = (parsed.hostname or "").lower()
    if not host:
        return trimmed, False
    path = _resolved_path(parsed.path).rstrip("/")
    return trimmed, is_valid(host, path)


def _legacy_handle_url(value: str, url_prefix: str) -> str | None:
    """Turn a recognizable stored legacy @handle into the matching profile URL."""
    if not LEGACY_HANDLE.fullmatch(value):
        return None
    return f"{url_prefix}{value[1:]}"


def _stored_social_values(region_record: SlackSettings | None) -> dict[str, str | None]:
    org_id = safe_get(region_record, "org_id")
    if not org_id:
        return {}
    org_record: Org | None = DbManager.get(Org, org_id)
    if not org_record:
        return {}
    return {field: getattr(org_record, field, None) for _, field, *_ in SOCIAL_URL_FIELDS}


def _resolve_social_value(
    value: str | None,
    stored: str | None,
    is_valid: Callable[[str, str], bool],
    handle_prefix: str,
    error: str,
) -> tuple[str | None, str | None]:
    cleaned, valid = _clean_social_url(value, is_valid)
    if valid:
        return cleaned, None
    trimmed = value.strip() if isinstance(value, str) else ""
    if isinstance(stored, str) and trimmed and trimmed == stored.strip():
        normalized = _legacy_handle_url(trimmed, handle_prefix)
        if normalized:
            normalized_url, normalized_valid = _clean_social_url(normalized, is_valid)
            if normalized_valid:
                return normalized_url, None
        # An unchanged stored value that isn't a URL mustn't block unrelated edits.
        return stored, None
    return None, error


def _resolve_social_fields(
    form_data: dict, region_record: SlackSettings | None
) -> tuple[dict[str, str | None], dict[str, str]]:
    values: dict[str, str | None] = {}
    errors: dict[str, str] = {}
    stored_values: dict[str, str | None] | None = None
    for action, field, label, is_valid, guidance, handle_prefix in SOCIAL_URL_FIELDS:
        submitted = safe_get(form_data, action)
        cleaned, valid = _clean_social_url(submitted, is_valid)
        if valid:
            values[field] = cleaned
            continue
        if stored_values is None:
            stored_values = _stored_social_values(region_record)
        resolved, error = _resolve_social_value(
            submitted,
            stored_values.get(field),
            is_valid,
            handle_prefix,
            f"{label} isn't valid. {guidance}.",
        )
        if error:
            errors[action] = error
        else:
            values[field] = resolved
    return values, errors


def region_social_errors(body: dict, region_record: SlackSettings | None = None) -> dict[str, str]:
    """Inline errors for invalid social values; unchanged stored legacy values pass."""
    form_data = REGION_FORM.get_selected_values(body)
    return _resolve_social_fields(form_data, region_record)[1]


def build_region_form(
    body: dict,
    client: WebClient,
    logger: Logger,
    context: dict,
    region_record: SlackSettings,
):
    form = copy.deepcopy(REGION_FORM)
    org_record: Org = DbManager.get(Org, region_record.org_id)
    org_meta = org_record.meta if org_record else {}

    if not org_record:
        connect.build_connect_options_form(body, client, logger, context)
    else:
        # Get current admin users, only those with slack ids
        admin_users = get_admin_users(region_record.org_id, slack_team_id=region_record.team_id)
        admin_user_ids = [u[1].slack_id for u in admin_users if safe_get(u[1], "slack_id")]

        if safe_get(org_meta, actions.REGION_DEFAULT_PV_FILTERS):
            full_pv_filter_url = f"https://pax-vault.f3nation.com/stats/region/{org_record.id}?{org_meta[actions.REGION_DEFAULT_PV_FILTERS]}"
        else:
            full_pv_filter_url = f"https://pax-vault.f3nation.com/stats/region/{org_record.id}"

        form.set_initial_values(
            {
                actions.REGION_NAME: org_record.name,
                actions.REGION_DESCRIPTION: org_record.description,
                actions.REGION_LOGO: org_record.logo_url,
                actions.REGION_DEFAULT_PV_FILTERS: full_pv_filter_url,
                actions.REGION_WEBSITE: org_record.website,
                actions.REGION_EMAIL: org_record.email,
                actions.REGION_TWITTER: org_record.twitter,
                actions.REGION_FACEBOOK: org_record.facebook,
                actions.REGION_INSTAGRAM: org_record.instagram,
                actions.REGION_ADMINS: admin_user_ids,
            }
        )

        if org_record.logo_url:
            try:
                if requests.head(org_record.logo_url).status_code == 200:
                    logo_block = orm.image_or_link_block(image_url=org_record.logo_url, alt_text="Region Logo")
                    form.blocks.insert(2, logo_block)
            except requests.RequestException as e:
                logger.error(f"Error fetching region logo: {e}")

        form.post_modal(
            client=client,
            trigger_id=safe_get(body, "trigger_id"),
            title_text="Edit Region",
            callback_id=actions.REGION_CALLBACK_ID,
            new_or_add="add",
        )


def save_region_details(region_id: int, acting_user_id: int, fields: dict) -> dict:
    """Saves the region's details and admins through the API in one step, on the member's behalf."""
    return get_f3_api_client().patch(f"/v1/org/region/{region_id}", json=fields, acting_user_id=acting_user_id)


def _refusal_message(error: F3ApiError, logger: Logger) -> str | None:
    """Why the API refused the save, or None for a fault that isn't about the member or what they typed."""
    message, summary, code = describe_refusal(error, REGION_FIELD_LABELS, SAVE_FAILED)
    if error.status_code == 401:
        # Under the bot's own key the API refuses every member, so the refusal says nothing about this one.
        if not get_f3_api_client().acts_for_users:
            return None
        message = {"UNAUTHORIZED": NOT_REGION_ADMIN, "ACTING_USER_INVALID": INACTIVE_ACCOUNT}.get(code)
    elif error.status_code not in (400, 409) and code != "NOT_FOUND":
        message = None
    if message:
        logger.warning(f"slackbot.region.save_refused status={error.status_code} {summary}")
    return message


def handle_region_edit(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    form_data = REGION_FORM.get_selected_values(body)

    acting_user_id = get_user(safe_get(body, "user", "id"), region_record, client, logger).user_id
    admin_users_slack = safe_get(form_data, actions.REGION_ADMINS)
    admin_users: list[SlackUser] = [get_user(user_id, region_record, client, logger) for user_id in admin_users_slack]
    admin_user_ids = {u.user_id for u in admin_users}
    # The form shows only admins with a Slack account in this workspace, so only they can be removed here.
    # The others are managed in the admin portal.
    existing_admin_users = get_admin_users(region_record.org_id, slack_team_id=region_record.team_id)
    shown_admin_user_ids = {u[1].user_id for u in existing_admin_users if safe_get(u[1], "user_id")}

    # The API's refusal doesn't say who is inactive. It accepts current admins who are, so only new ones are checked.
    inactive_names = inactive_user_names([u for u in admin_users if u.user_id not in shown_admin_user_ids])
    if inactive_names:
        send_error_response(
            body,
            client,
            f"Your changes weren't saved: these members' F3 accounts are inactive: {listed_names(inactive_names)}. "
            "Remove them from Region Admins, or have them reactivate their account, then try again.",
        )
        return

    social_fields, social_errors = _resolve_social_fields(form_data, region_record)
    if social_errors:
        send_error_response(
            body,
            client,
            "Your changes weren't saved: " + " ".join(social_errors.values()) + " Leave a field blank to clear it.",
        )
        return

    file = safe_get(form_data, actions.REGION_LOGO, 0)
    if file:
        file_list, file_send_list, file_ids, low_rez_file_ids = upload_files_to_storage(
            files=[file],
            logger=logger,
            client=client,
            enforce_square=True,
            max_height=512,
            bucket_name="org-logos",
            file_name=str(region_record.org_id),
            enforce_png=True,
        )
        logo_url = file_list[0] if file_list else None
    else:
        logo_url = None

    email = safe_get(form_data, actions.REGION_EMAIL)
    if email and not re.match(r"[^@]+@[^@]+\.[^@]+", email):
        email = None

    website = safe_get(form_data, actions.REGION_WEBSITE) or ""
    if not re.match(
        r"https?://(?:www\.)?[-a-zA-Z0-9@:%._\+~#=]{2,256}\.[a-z]{2,6}\b([-a-zA-Z0-9@:%_\+.~#?&//=]*)", website
    ):
        website = None

    default_pv_filters = safe_get(form_data, actions.REGION_DEFAULT_PV_FILTERS)
    if default_pv_filters and not re.match(
        r"https?://pax-vault\.f3nation\.com/stats/region/\d+\?.+", default_pv_filters
    ):
        default_pv_filters = None
    else:
        default_pv_filters = default_pv_filters.split("?")[1] if default_pv_filters else None

    fields = {
        "name": safe_get(form_data, actions.REGION_NAME),
        "description": safe_get(form_data, actions.REGION_DESCRIPTION),
        "website": website,
        "email": email,
        "twitter": social_fields["twitter"],
        "facebook": social_fields["facebook"],
        "instagram": social_fields["instagram"],
        "admins": {
            "managedUserIds": sorted(shown_admin_user_ids | admin_user_ids),
            "adminUserIds": sorted(admin_user_ids),
        },
    }
    if logo_url:
        fields["logoUrl"] = logo_url
    if default_pv_filters:
        fields["meta"] = {actions.REGION_DEFAULT_PV_FILTERS: default_pv_filters}

    try:
        save_region_details(region_record.org_id, acting_user_id, fields)
    except F3ApiError as error:
        message = _refusal_message(error, logger)
        if message is None:
            raise
        send_error_response(body, client, message)
        return

    if file and not logo_url:
        send_error_response(
            body, client, "The region settings were saved, but the logo couldn't be uploaded. Please try again."
        )


REGION_FORM = orm.BlockView(
    blocks=[
        orm.InputBlock(
            label="Region Title",
            action=actions.REGION_NAME,
            element=orm.PlainTextInputElement(placeholder="Enter the Region name"),
            optional=False,
        ),
        orm.InputBlock(
            label="Region Description",
            action=actions.REGION_DESCRIPTION,
            element=orm.PlainTextInputElement(placeholder="Enter a description for the Region", multiline=True),
            optional=True,
        ),
        orm.InputBlock(
            label="Region Logo",
            action=actions.REGION_LOGO,
            optional=True,
            element=orm.FileInputElement(
                max_files=1,
                filetypes=[
                    "png",
                    "jpg",
                    "heic",
                    "bmp",
                ],
            ),
        ),
        orm.InputBlock(
            label="Region Admins",
            action=actions.REGION_ADMINS,
            element=orm.MultiUsersSelectElement(placeholder="Select the Region admins"),
            hint="These users will have admin permissions for the Region (modify schedules, backblasts, etc.)",
            optional=False,
        ),
        orm.InputBlock(
            label="Default PAX Vault Filters",
            action=actions.REGION_DEFAULT_PV_FILTERS,
            element=orm.PlainTextInputElement(),
            hint="Apply the filters you want defaulted in PV, then paste the URL here",
            optional=True,
        ),
        orm.InputBlock(
            label="Region Website",
            action=actions.REGION_WEBSITE,
            element=orm.PlainTextInputElement(placeholder="Enter the Region website"),
            optional=True,
        ),
        orm.InputBlock(
            label="Region email",
            action=actions.REGION_EMAIL,
            element=orm.EmailInputElement(placeholder="Enter the Region email"),
            optional=True,
        ),
        orm.InputBlock(
            label="Region Twitter",
            action=actions.REGION_TWITTER,
            element=orm.PlainTextInputElement(placeholder="https://x.com/f3nation"),
            optional=True,
        ),
        orm.InputBlock(
            label="Region Facebook",
            action=actions.REGION_FACEBOOK,
            element=orm.PlainTextInputElement(placeholder="https://www.facebook.com/f3nation"),
            optional=True,
        ),
        orm.InputBlock(
            label="Region Instagram",
            action=actions.REGION_INSTAGRAM,
            element=orm.PlainTextInputElement(placeholder="https://www.instagram.com/f3nation"),
            optional=True,
        ),
    ]
)
