import copy
import os
from logging import Logger

from cryptography.fernet import Fernet
from f3_data_models.models import (
    Org,
    Org_Type,
    Org_x_SlackSpace,
    Role,
    Role_x_User_x_Org,
    SlackSpace,
    SlackUser,
    User,
    User_Status,
)
from f3_data_models.utils import DbManager, session_scope
from slack_sdk.web import WebClient
from sqlalchemy import and_, case, cast, false, select
from sqlalchemy.dialects.postgresql import JSONB

from features import connect, db_admin
from infrastructure.api_client.exceptions import F3ApiError
from infrastructure.api_client.refusal import describe_refusal
from infrastructure.error_tracking import scrub
from utilities import constants
from utilities.builders import send_error_response, update_submission_wait_view
from utilities.constants import ALL_USERS_ARE_ADMINS
from utilities.database.orm import SlackSettings
from utilities.database.settings import settings_patch
from utilities.database.special_queries import get_admin_users
from utilities.helper_functions import (
    _parse_view_private_metadata,
    get_stored_workspace_settings,
    get_user,
    log_error_event,
    safe_convert,
    safe_get,
    update_local_region_records,
)
from utilities.slack import actions, forms

NO_ADMIN_ACCOUNT_INACTIVE = (
    " Your region has no admin. You can't become one because your F3 account isn't active. Reactivate it, then open "
    "settings again."
)
NO_ADMIN_CLAIM_REFUSED = " Your region has no admin, and you couldn't be made one. Ask the F3 Nation admins for help."
NO_ADMIN_CLAIM_FAILED = (
    " Your region has no admin, and you couldn't be made one right now. Try again later, and ask the F3 Nation admins "
    "for help if it keeps happening."
)


def build_config_form(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    user_id = safe_get(body, "user_id") or safe_get(body, "user", "id")
    update_view_id = safe_get(body, actions.LOADING_ID)
    if body.get("text") == os.environ.get("SECRET_ADMIN_PASSWORD"):
        db_admin.build_db_admin_form(body, client, logger, context, region_record, update_view_id)
    else:
        no_admin_reason = None
        if ALL_USERS_ARE_ADMINS:
            user_is_admin = True
        else:
            slack_user = get_user(user_id, region_record, client, logger)
            # user_permissions = [p.name for p in get_user_permission_list(slack_user.user_id, region_record.org_id)]
            # user_is_admin = constants.PERMISSIONS[constants.ALL_PERMISSIONS] in user_permissions
            admin_users = get_admin_users(region_record.org_id, region_record.team_id)
            user_is_admin = any(u[0].id == slack_user.user_id for u in admin_users)
            if region_record.org_id is not None and not admin_users:
                try:
                    connect.claim_first_admin(region_record.org_id, slack_user.user_id)
                    user_is_admin = True
                except F3ApiError as error:
                    reason, summary, code = describe_refusal(error, {}, "")
                    if error.status_code == 401:
                        # The member still gets their own settings, which need no role. Only an inactive account is
                        # theirs to fix: any other refusal is a missing workspace link or a fault in the bot's setup.
                        inactive = code == "ACTING_USER_INVALID"
                        log = logger.warning if inactive else logger.error
                        log(
                            f"slackbot.region_settings.first_admin_refused status=401 {summary} "
                            f"region_id={region_record.org_id}"
                        )
                        if not inactive:
                            # Several causes share a code, so only the API's message says which one to fix.
                            logger.warning(f"slackbot.region_settings.first_admin_refused_detail {scrub(reason)[:200]}")
                        no_admin_reason = NO_ADMIN_ACCOUNT_INACTIVE if inactive else NO_ADMIN_CLAIM_REFUSED
                    else:
                        # Someone else may have become the first admin, or a claim that timed out may have been saved.
                        admin_users = get_admin_users(region_record.org_id, region_record.team_id)
                        user_is_admin = any(u[0].id == slack_user.user_id for u in admin_users)
                        if error.status_code != 409 or not admin_users:
                            logger.error(
                                f"slackbot.region_settings.first_admin_failed status={error.status_code} {summary} "
                                f"region_id={region_record.org_id}",
                                exc_info=error,
                            )
                            logger.warning(
                                f"slackbot.region_settings.first_admin_failed_detail {scrub(str(error.detail))[:200]}"
                            )
                        if not admin_users:
                            no_admin_reason = NO_ADMIN_CLAIM_FAILED

        if user_is_admin:
            config_form = copy.deepcopy(forms.CONFIG_FORM)
            if region_record.org_id in constants.ACHIEVEMENTS_ALPHA_TESTING_ORG_IDS:
                config_form.blocks[0].elements.append(copy.deepcopy(forms.ACHIEVEMENT_BUTTON))
        else:
            if region_record.org_id is None:
                config_form = copy.deepcopy(forms.CONFIG_NO_ORG_FORM)
            elif no_admin_reason:
                config_form = copy.deepcopy(forms.CONFIG_NO_PERMISSIONS_FORM)
                config_form.blocks[1].label += no_admin_reason
            else:
                config_form = copy.deepcopy(forms.CONFIG_NO_PERMISSIONS_FORM)
                config_form.blocks[1].label += " Your region's admin users are: "
                user_labels = []
                for admin_user in admin_users:
                    if admin_user[1]:
                        user_labels.append(f" <@{admin_user[1].slack_id}>")
                    else:
                        user_labels.append(admin_user[0].f3_name or "")
                config_form.blocks[1].label += ", ".join(user_labels)

        config_form.update_modal(
            client=client,
            view_id=update_view_id,
            callback_id=actions.CONFIG_CALLBACK_ID,
            title_text="F3 Nation Settings",
            submit_button_text="None",
        )


def build_config_email_form(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    config_form = copy.deepcopy(forms.CONFIG_EMAIL_FORM)

    if region_record.email_password:
        fernet = Fernet(os.environ[constants.PASSWORD_ENCRYPT_KEY].encode())
        email_password_decrypted = fernet.decrypt(region_record.email_password.encode()).decode()
    else:
        email_password_decrypted = "SamplePassword123!"

    config_form.set_initial_values(
        {
            actions.CONFIG_EMAIL_ENABLE: "enable" if region_record.email_enabled == 1 else "disable",
            actions.CONFIG_EMAIL_SHOW_OPTION: "yes" if region_record.email_option_show == 1 else "no",
            actions.CONFIG_EMAIL_FROM: region_record.email_user or "example_sender@gmail.com",
            actions.CONFIG_EMAIL_TO: region_record.email_to or "example_destination@gmail.com",
            actions.CONFIG_EMAIL_SERVER: region_record.email_server or "smtp.gmail.com",
            actions.CONFIG_EMAIL_PORT: str(region_record.email_server_port or 587),
            actions.CONFIG_EMAIL_PASSWORD: email_password_decrypted,
            actions.CONFIG_POSTIE_ENABLE: "yes" if region_record.postie_format == 1 else "no",
        }
    )

    config_form.post_modal(
        client=client,
        trigger_id=safe_get(body, "trigger_id"),
        callback_id=actions.CONFIG_EMAIL_CALLBACK_ID,
        title_text="Email Settings",
        new_or_add="add",
    )


def _backblast_weather_choice(region_record: SlackSettings) -> str:
    """The "Add weather to backblasts?" choice for the saved settings: weather counts as on and the
    Gloom Misery Index as off until saved otherwise."""
    if region_record.backblast_weather_enabled is False:
        return constants.BACKBLAST_WEATHER_OFF
    if region_record.backblast_gloom_index_enabled is True:
        return constants.BACKBLAST_WEATHER_WITH_GLOOM_INDEX
    return constants.BACKBLAST_WEATHER_ONLY


def _reminder_admin_scope(body: dict, team_id: str, org_id: int | None):
    """Check the form's region against the live workspace binding and role in the read or update itself."""
    actor = safe_get(body, "user", "id") or safe_get(body, "user_id")
    if not actor or type(org_id) is not int or org_id <= 0:
        return false()
    admin = (
        select(1)
        .select_from(Org_x_SlackSpace)
        .join(Org, Org.id == Org_x_SlackSpace.org_id)
        .join(Role_x_User_x_Org, Role_x_User_x_Org.org_id == Org.id)
        .join(Role, Role.id == Role_x_User_x_Org.role_id)
        .join(User, User.id == Role_x_User_x_Org.user_id)
        .join(SlackUser, SlackUser.user_id == User.id)
        .where(
            Org_x_SlackSpace.slack_space_id == SlackSpace.id,
            Org.id == org_id,
            Org.org_type == Org_Type.region,
            Org.is_active,
            Role.name == "admin",
            User.status == User_Status.active,
            SlackUser.slack_team_id == team_id,
            SlackUser.slack_id == actor,
        )
        .exists()
    )
    return and_(SlackSpace.settings.contains({"team_id": team_id, "org_id": org_id}), admin)


_POSTING_FIELDS = {
    actions.CONFIG_AUTOMATED_PREBLAST: "automated_preblast_option",
    actions.CONFIG_AUTOMATED_PREBLAST_TIME: "automated_preblast_hour_cst",
    actions.CONFIG_SCHEDULED_PREBLAST_TIME: "scheduled_preblast_hour_cst",
}


def build_config_general_form(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    stored = get_stored_workspace_settings(region_record.team_id)
    if stored is None:
        send_error_response(body, client, "Could not load workspace settings. Reopen Backblast & Preblast Settings.")
        return
    region_record = stored
    config_form = copy.deepcopy(forms.CONFIG_GENERAL_FORM)
    can_edit_reminders = (
        DbManager.find_first_record(
            SlackSpace,
            filters=[
                SlackSpace.team_id == stored.team_id,
                _reminder_admin_scope(body, stored.team_id, stored.org_id),
            ],
        )
        is not None
    )
    if not can_edit_reminders:
        config_form.blocks = [b for b in config_form.blocks if b.action != actions.CONFIG_PREBLAST_REMINDERS_ENABLED]

    automatic_time = (
        f"{stored.automated_preblast_hour_cst:02}:00" if stored.automated_preblast_hour_cst is not None else "12:00"
    )
    initial = {
        actions.CONFIG_EDITING_LOCKED: "yes" if region_record.editing_locked == 1 else "no",
        actions.CONFIG_DEFAULT_DESTINATION: region_record.default_backblast_destination
        or constants.CONFIG_DESTINATION_AO["value"],
        actions.CONFIG_DESTINATION_CHANNEL: region_record.backblast_destination_channel,
        actions.CONFIG_DEFAULT_PREBLAST_DESTINATION: region_record.default_preblast_destination
        or constants.CONFIG_DESTINATION_AO["value"],
        actions.CONFIG_PREBLAST_DESTINATION_CHANNEL: region_record.preblast_destination_channel,
        actions.CONFIG_BACKBLAST_MOLESKINE_TEMPLATE: region_record.backblast_moleskin_template
        or constants.DEFAULT_BACKBLAST_MOLESKINE_TEMPLATE,
        actions.CONFIG_PREBLAST_MOLESKINE_TEMPLATE: region_record.preblast_moleskin_template
        or constants.DEFAULT_PREBLAST_MOLESKINE_TEMPLATE,
        actions.CONFIG_ENABLE_STRAVA: "enable" if region_record.strava_enabled == 1 else "disable",
        actions.CONFIG_BACKBLAST_WEATHER: _backblast_weather_choice(region_record),
        actions.CONFIG_PREBLAST_REMINDER_DAYS: region_record.preblast_reminder_days,
        actions.CONFIG_BACKBLAST_REMINDER_DAYS: region_record.backblast_reminder_days,
        actions.CONFIG_AUTOMATED_PREBLAST: region_record.automated_preblast_option
        or constants.AUTOMATED_PREBLAST_DISABLE,
        actions.CONFIG_AUTOMATED_PREBLAST_TIME: automatic_time,
        actions.CONFIG_SCHEDULED_PREBLAST_TIME: f"{stored.scheduled_preblast_hour_cst:02}:00"
        if stored.scheduled_preblast_hour_cst is not None
        else automatic_time,
        actions.CONFIG_PREBLAST_REMINDERS_ENABLED: "off" if region_record.preblast_reminders_enabled is False else "on",
        actions.CONFIG_PREBLAST_REMINDER_TIME: f"{str(region_record.preblast_reminder_hour_cst).zfill(2)}:00"
        if region_record.preblast_reminder_hour_cst is not None
        else "10:00",
        actions.CONFIG_HC_ANNOUNCE_OPTION: region_record.hc_announce_option or "off",
        actions.CONFIG_HC_ANNOUNCE_TARGETS: region_record.hc_announce_targets or "both",
        actions.CONFIG_BOT_LOG_CHANNEL: region_record.bot_log_channel,
    }
    config_form.set_initial_values(initial)
    metadata = {action: initial[action] for action in _POSTING_FIELDS}
    if can_edit_reminders:
        metadata["reminder_org_id"] = stored.org_id
        metadata["reminder_choice"] = initial[actions.CONFIG_PREBLAST_REMINDERS_ENABLED]

    config_form.post_modal(
        client=client,
        trigger_id=safe_get(body, "trigger_id"),
        callback_id=actions.CONFIG_GENERAL_CALLBACK_ID,
        title_text="General Settings",
        parent_metadata=metadata,
        new_or_add="add",
    )


def _kotter_enabled(region_record: SlackSettings) -> bool:
    if region_record.kotter_reports_enabled is not None:
        return bool(region_record.kotter_reports_enabled)
    return bool(region_record.send_aoq_reports)


def _kotter_include_admins(region_record: SlackSettings) -> bool:
    return region_record.kotter_report_include_admins is not None and bool(region_record.kotter_report_include_admins)


def _kotter_ao_reports_enabled(region_record: SlackSettings) -> bool:
    if region_record.kotter_report_include_site_qs is not None:
        return bool(region_record.kotter_report_include_site_qs)
    if region_record.kotter_report_split_site_qs is not None:
        return bool(region_record.kotter_report_split_site_qs)
    return bool(region_record.kotter_reports_enabled is None and region_record.send_aoq_reports)


def build_kotter_report_config_form(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    config_form = copy.deepcopy(forms.KOTTER_REPORT_CONFIG_FORM)

    config_form.set_initial_values(
        {
            actions.KOTTER_REPORT_ENABLE: "enable" if _kotter_enabled(region_record) else "disable",
            actions.KOTTER_REPORT_NO_POST_WEEKS: region_record.NO_POST_THRESHOLD,
            actions.KOTTER_REPORT_REMOVE_WEEKS: region_record.REMINDER_WEEKS,
            actions.KOTTER_REPORT_HOME_AO_WEEKS: region_record.HOME_AO_CAPTURE,
            actions.KOTTER_REPORT_NO_Q_WEEKS: region_record.NO_Q_THRESHOLD_WEEKS,
            actions.KOTTER_REPORT_NO_Q_POSTS: region_record.NO_Q_THRESHOLD_POSTS,
            actions.KOTTER_REPORT_RECIPIENT_USERS: region_record.kotter_report_recipient_users or [],
            actions.KOTTER_REPORT_INCLUDE_ADMINS: "yes" if _kotter_include_admins(region_record) else "no",
            actions.KOTTER_REPORT_INCLUDE_SITE_QS: "yes" if _kotter_ao_reports_enabled(region_record) else "no",
            actions.KOTTER_REPORT_SEND_MODE: region_record.kotter_report_send_mode or "group",
            actions.KOTTER_REPORT_DAY: str(
                region_record.kotter_report_day if region_record.kotter_report_day is not None else 0
            ),
            actions.KOTTER_REPORT_HOUR_CST: region_record.kotter_report_hour_cst
            if region_record.kotter_report_hour_cst is not None
            else 8,
        }
    )

    config_form.post_modal(
        client=client,
        trigger_id=safe_get(body, "trigger_id"),
        callback_id=actions.KOTTER_REPORT_CONFIG_CALLBACK_ID,
        title_text="Kotter Reports",
        new_or_add="add",
    )


def handle_kotter_report_config_post(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    config_data = forms.KOTTER_REPORT_CONFIG_FORM.get_selected_values(body)
    submission_view_id = safe_get(body, "submission_view_id") or safe_get(body, "view", "id")

    enabled = safe_get(config_data, actions.KOTTER_REPORT_ENABLE) == "enable"
    recipient_users = safe_get(config_data, actions.KOTTER_REPORT_RECIPIENT_USERS) or []
    include_admins = safe_get(config_data, actions.KOTTER_REPORT_INCLUDE_ADMINS) == "yes"
    include_site_qs = safe_get(config_data, actions.KOTTER_REPORT_INCLUDE_SITE_QS) == "yes"

    if enabled and not include_site_qs and not include_admins and not recipient_users:
        update_submission_wait_view(
            client=client,
            title="Destination required",
            text="Select at least one delivery destination before enabling Kotter Reports.",
            level=constants.AlertLevel.ERROR,
            logger=logger,
            view_id=submission_view_id,
        )
        return

    region_record.kotter_reports_enabled = enabled
    region_record.send_aoq_reports = 1 if enabled else 0
    region_record.kotter_report_recipient_users = recipient_users
    region_record.kotter_report_include_admins = include_admins
    region_record.kotter_report_include_site_qs = include_site_qs
    region_record.kotter_report_send_mode = safe_get(config_data, actions.KOTTER_REPORT_SEND_MODE) or "group"
    region_record.kotter_report_split_site_qs = False
    region_record.kotter_report_day = safe_convert(safe_get(config_data, actions.KOTTER_REPORT_DAY), int)
    region_record.kotter_report_hour_cst = safe_convert(safe_get(config_data, actions.KOTTER_REPORT_HOUR_CST), int)
    region_record.NO_POST_THRESHOLD = safe_convert(safe_get(config_data, actions.KOTTER_REPORT_NO_POST_WEEKS), int)
    region_record.REMINDER_WEEKS = safe_convert(safe_get(config_data, actions.KOTTER_REPORT_REMOVE_WEEKS), int)
    region_record.HOME_AO_CAPTURE = safe_convert(safe_get(config_data, actions.KOTTER_REPORT_HOME_AO_WEEKS), int)
    region_record.NO_Q_THRESHOLD_WEEKS = safe_convert(safe_get(config_data, actions.KOTTER_REPORT_NO_Q_WEEKS), int)
    region_record.NO_Q_THRESHOLD_POSTS = safe_convert(safe_get(config_data, actions.KOTTER_REPORT_NO_Q_POSTS), int)

    DbManager.update_records(
        cls=SlackSpace,
        filters=[SlackSpace.team_id == region_record.team_id],
        fields={
            SlackSpace.settings: settings_patch(
                region_record,
                [
                    "HOME_AO_CAPTURE",
                    "NO_POST_THRESHOLD",
                    "NO_Q_THRESHOLD_POSTS",
                    "NO_Q_THRESHOLD_WEEKS",
                    "REMINDER_WEEKS",
                    "kotter_report_day",
                    "kotter_report_hour_cst",
                    "kotter_report_include_admins",
                    "kotter_report_include_site_qs",
                    "kotter_report_recipient_users",
                    "kotter_report_send_mode",
                    "kotter_report_split_site_qs",
                    "kotter_reports_enabled",
                    "send_aoq_reports",
                ],
            )
        },
    )

    update_local_region_records()
    update_submission_wait_view(
        client=client,
        title="Complete!",
        text="Kotter Reports settings saved successfully!",
        level=constants.AlertLevel.SUCCESS,
        logger=logger,
        view_id=submission_view_id,
    )


def handle_config_email_post(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    config_data = forms.CONFIG_EMAIL_FORM.get_selected_values(body)

    if safe_get(config_data, actions.CONFIG_EMAIL_ENABLE) == "enable":
        fernet = Fernet(os.environ[constants.PASSWORD_ENCRYPT_KEY].encode())
        email_password_decrypted = safe_get(config_data, actions.CONFIG_EMAIL_PASSWORD)
        if email_password_decrypted:
            email_password_encrypted = fernet.encrypt(
                safe_get(config_data, actions.CONFIG_EMAIL_PASSWORD).encode()
            ).decode()
        else:
            email_password_encrypted = None
    else:
        email_password_encrypted = None

    region_record.email_enabled = 1 if safe_get(config_data, actions.CONFIG_EMAIL_ENABLE) == "enable" else 0
    region_record.email_option_show = 1 if safe_get(config_data, actions.CONFIG_EMAIL_SHOW_OPTION) == "yes" else 0
    region_record.email_server = safe_get(config_data, actions.CONFIG_EMAIL_SERVER)
    region_record.email_server_port = safe_convert(safe_get(config_data, actions.CONFIG_EMAIL_PORT), int)
    region_record.email_user = safe_get(config_data, actions.CONFIG_EMAIL_FROM)
    region_record.email_to = safe_get(config_data, actions.CONFIG_EMAIL_TO)
    region_record.email_password = email_password_encrypted
    region_record.postie_format = 1 if safe_get(config_data, actions.CONFIG_POSTIE_ENABLE) == "yes" else 0

    DbManager.update_records(
        cls=SlackSpace,
        filters=[SlackSpace.team_id == region_record.team_id],
        fields={
            SlackSpace.settings: settings_patch(
                region_record,
                [
                    "email_enabled",
                    "email_option_show",
                    "email_password",
                    "email_server",
                    "email_server_port",
                    "email_to",
                    "email_user",
                    "postie_format",
                ],
            )
        },
    )

    update_local_region_records()


def handle_config_general_post(
    body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings
):
    config_data = forms.CONFIG_GENERAL_FORM.get_selected_values(body)
    region_record = copy.copy(region_record)

    region_record.editing_locked = 1 if safe_get(config_data, actions.CONFIG_EDITING_LOCKED) == "yes" else 0
    region_record.default_backblast_destination = safe_get(config_data, actions.CONFIG_DEFAULT_DESTINATION)
    region_record.backblast_destination_channel = safe_get(config_data, actions.CONFIG_DESTINATION_CHANNEL)
    region_record.default_preblast_destination = safe_get(config_data, actions.CONFIG_DEFAULT_PREBLAST_DESTINATION)
    region_record.preblast_destination_channel = safe_get(config_data, actions.CONFIG_PREBLAST_DESTINATION_CHANNEL)
    region_record.backblast_moleskin_template = safe_get(config_data, actions.CONFIG_BACKBLAST_MOLESKINE_TEMPLATE)
    region_record.preblast_moleskin_template = safe_get(config_data, actions.CONFIG_PREBLAST_MOLESKINE_TEMPLATE)
    region_record.strava_enabled = 1 if safe_get(config_data, actions.CONFIG_ENABLE_STRAVA) == "enable" else 0
    weather_choice = safe_get(config_data, actions.CONFIG_BACKBLAST_WEATHER)
    region_record.backblast_weather_enabled = weather_choice != constants.BACKBLAST_WEATHER_OFF
    region_record.backblast_gloom_index_enabled = weather_choice == constants.BACKBLAST_WEATHER_WITH_GLOOM_INDEX
    region_record.preblast_reminder_days = safe_convert(
        safe_get(config_data, actions.CONFIG_PREBLAST_REMINDER_DAYS), int
    )
    region_record.backblast_reminder_days = safe_convert(
        safe_get(config_data, actions.CONFIG_BACKBLAST_REMINDER_DAYS), int
    )
    # Slack submits untouched controls too. Preserve inherited posting times and concurrent opt-outs.
    metadata = _parse_view_private_metadata(body)
    enabling_posts = metadata.get(
        actions.CONFIG_AUTOMATED_PREBLAST
    ) == constants.AUTOMATED_PREBLAST_DISABLE and safe_get(config_data, actions.CONFIG_AUTOMATED_PREBLAST) in (
        constants.AUTOMATED_PREBLAST_ALWAYS,
        constants.AUTOMATED_PREBLAST_Q_ONLY,
        constants.AUTOMATED_PREBLAST_NO_Q_ONLY,
    )
    posting_keys = []
    posting_defaults = {}
    for action, key in _POSTING_FIELDS.items():
        value = safe_get(config_data, action)
        if action == actions.CONFIG_AUTOMATED_PREBLAST:
            if not value or value == metadata.get(action):
                continue
            region_record.automated_preblast_option = value
        else:
            # Clearing a timepicker explicitly resets it to noon.
            cleared = not value and action in body["view"]["state"]["values"]
            if not cleared and (not value or value == metadata.get(action)):
                if enabling_posts:
                    posting_defaults[key] = int((metadata.get(action) or "12:00").split(":")[0])
                continue
            time = "12:00" if cleared else value
            setattr(region_record, key, int(time.split(":")[0]))
        posting_keys.append(key)
    reminder_choice = safe_get(config_data, actions.CONFIG_PREBLAST_REMINDERS_ENABLED)
    reminder_keys = []
    if reminder_choice in ("on", "off") and reminder_choice != metadata.get("reminder_choice"):
        region_record.preblast_reminders_enabled = reminder_choice == "on"
        reminder_keys.append("preblast_reminders_enabled")
    region_record.preblast_reminder_hour_cst = safe_convert(
        (safe_get(config_data, actions.CONFIG_PREBLAST_REMINDER_TIME) or "10:00").split(":")[0], int
    )
    region_record.hc_announce_option = safe_get(config_data, actions.CONFIG_HC_ANNOUNCE_OPTION) or "off"
    region_record.hc_announce_targets = safe_get(config_data, actions.CONFIG_HC_ANNOUNCE_TARGETS) or "both"
    region_record.bot_log_channel = safe_get(config_data, actions.CONFIG_BOT_LOG_CHANNEL)

    patch = settings_patch(
        region_record,
        [
            *posting_keys,
            "backblast_destination_channel",
            "backblast_moleskin_template",
            "backblast_reminder_days",
            "backblast_gloom_index_enabled",
            "backblast_weather_enabled",
            "bot_log_channel",
            "default_backblast_destination",
            "default_preblast_destination",
            "editing_locked",
            "hc_announce_option",
            "hc_announce_targets",
            "preblast_destination_channel",
            "preblast_moleskin_template",
            "preblast_reminder_days",
            *reminder_keys,
            "preblast_reminder_hour_cst",
            "strava_enabled",
        ],
    )
    # Changing the automatic hour must not move an inherited schedule or overwrite a concurrent explicit edit.
    scheduled_key = "scheduled_preblast_hour_cst"
    displayed = metadata.get(actions.CONFIG_SCHEDULED_PREBLAST_TIME)
    if "automated_preblast_hour_cst" in posting_keys and scheduled_key not in posting_keys and displayed:
        posting_defaults[scheduled_key] = int(displayed.split(":")[0])
    # Materialize defaults only for hours still unset when the update runs.
    for key, hour in posting_defaults.items():
        patch = patch.op("||")(
            case(
                (SlackSpace.settings[key].astext.is_(None), cast({key: hour}, JSONB)),
                else_=cast({}, JSONB),
            )
        )
    filters = [SlackSpace.team_id == region_record.team_id]
    if reminder_keys or "reminder_org_id" in metadata:
        org_id = metadata.get("reminder_org_id")
        filters.append(_reminder_admin_scope(body, region_record.team_id, org_id))
    try:
        with session_scope() as session:
            saved = (
                session.query(SlackSpace)
                .filter(*filters)
                .update({SlackSpace.settings: patch}, synchronize_session=False)
            )
    except Exception as exc:
        log_error_event(logger, "slack.config.general_save_failed", exc, team_id=region_record.team_id)
        send_error_response(body, client, "Could not confirm the save. Reopen settings to check before retrying.")
        return
    if not saved:
        logger.warning("slack.config.general_save_rejected team_id=%s", region_record.team_id)
        send_error_response(body, client, "Settings not saved. Check your region admin access and reopen the form.")
        return

    update_local_region_records()
