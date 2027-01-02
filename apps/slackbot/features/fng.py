"""
/fng: a battle buddy signs up a new PAX after his first workout.

The bot creates the FNG's F3 Nation user (home region = this region, ``meta.battle_buddy`` = the PAX running
/fng, ``meta.brought_by`` = whoever EH'd him, if given) and emails him the region's Slack invite link. The welcome
post is left to the existing ``team_join`` handler, which fires when he actually joins Slack (posting here too would
welcome him twice). That handler also DMs his battle buddy and whoever brought him; until he joins,
``scripts/fng_reminders.py`` reminds them every ``fng_reminder_days`` days, at most three times (0 turns them off).
"""

import html
import uuid
from logging import Logger

from f3_data_models.models import Org, SlackUser, User
from f3_data_models.utils import DbManager
from slack_sdk.errors import SlackApiError
from slack_sdk.web import WebClient

from features.user import USER_FORM_BROUGHT_BY, USER_META_BROUGHT_BY
from infrastructure.api_client.exceptions import F3ApiError
from infrastructure.f3_users import find_or_create_user, staging_sink_email
from utilities import constants
from utilities.builders import update_submission_wait_view
from utilities.constants import AlertLevel
from utilities.database.orm import SlackSettings
from utilities.helper_functions import (
    UnlinkedSlackIdentityError,
    error_stack,
    get_user,
    safe_convert,
    safe_get,
    usable_invite_link,
)
from utilities.sendmail import send_via_sendgrid
from utilities.slack import actions
from utilities.slack.orm import (
    BlockView,
    ContextBlock,
    ContextElement,
    EmailInputElement,
    ExternalSelectElement,
    InputBlock,
    PlainTextInputElement,
)

FNG_CALLBACK_ID = "fng-form"
FNG_FIRST_NAME = "fng_first_name"
FNG_LAST_NAME = "fng_last_name"
FNG_F3_NAME = "fng_f3_name"
FNG_EMAIL = "fng_email"
FNG_PHONE = "fng_phone"
FNG_META_BATTLE_BUDDY = "battle_buddy"
FNG_REMINDER_DEFAULT_DAYS = 3  # used until a region picks a frequency in Welcomebot settings
FNG_REMINDER_CHOICES = (0, 2, 3, 7)  # the Welcomebot settings radio; 0 = off
FNG_SET_INVITE_LINK = "Ask an admin to set one in /f3-nation-settings > Downrange."


def build_fng_form(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    """Open the /fng form: the FNG's name, contact details and, optionally, who brought him."""
    blocks = [
        InputBlock(label="First name", action=FNG_FIRST_NAME, optional=False, element=PlainTextInputElement()),
        InputBlock(label="Last name", action=FNG_LAST_NAME, optional=False, element=PlainTextInputElement()),
        InputBlock(
            label="F3 name",
            action=FNG_F3_NAME,
            element=PlainTextInputElement(),
            hint="Leave blank if he hasn't been named yet.",
        ),
        InputBlock(
            label="Email",
            action=FNG_EMAIL,
            optional=False,
            element=EmailInputElement(),
            hint="He'll get the Slack invite here, so double-check it.",
        ),
        InputBlock(label="Cell phone", action=FNG_PHONE, element=PlainTextInputElement()),
        InputBlock(
            label="Who brought him to F3?",
            action=USER_FORM_BROUGHT_BY,  # reuses the profile form's user search
            element=ExternalSelectElement(placeholder="Type to search..."),
            hint="The PAX who EH'd him, if you know. It may be you or someone else.",
        ),
        ContextBlock(
            element=ContextElement(
                initial_value="This emails him the Slack invite and makes sure he has an F3 Nation profile. "
                "He's welcomed in Slack once he joins."
                if usable_invite_link(region_record.downrange_invite_link)
                else ":warning: This region has no Slack invite link, so he won't get a welcome email. "
                f"{FNG_SET_INVITE_LINK} He still gets an F3 Nation profile."
            )
        ),
    ]

    BlockView(blocks=blocks).update_modal(
        client=client,
        view_id=safe_get(body, actions.LOADING_ID),
        title_text="Add an FNG",
        callback_id=FNG_CALLBACK_ID,
        submit_button_text="Create",
        close_button_text="Cancel",
    )


def handle_fng_form(body: dict, client: WebClient, logger: Logger, context: dict, region_record: SlackSettings):
    """Create the FNG's profile (create-only), email him the invite and report the outcome to the submitter."""
    values = safe_get(body, "view", "state", "values") or {}

    def text(action: str) -> str | None:
        value = safe_get(values, action, action, "value")
        return value.strip() if isinstance(value, str) and value.strip() else None

    first_name, last_name, f3_name = text(FNG_FIRST_NAME), text(FNG_LAST_NAME), text(FNG_F3_NAME)
    email = (text(FNG_EMAIL) or "").lower()
    phone = text(FNG_PHONE)
    brought_by = safe_convert(
        safe_get(values, USER_FORM_BROUGHT_BY, USER_FORM_BROUGHT_BY, "selected_option", "value"), int
    )
    display_name = f"{first_name} {(last_name or '')[:1]}."
    if f3_name:
        display_name = f"{f3_name} ({display_name})"
    display_name = html.escape(display_name, quote=False)  # Slack mrkdwn: neutralize <!channel> and friends

    def done(level: AlertLevel, message: str):
        update_submission_wait_view(
            client=client,
            logger=logger,
            title="Add an FNG",
            level=level,
            text=message,
            view_id=safe_get(body, "submission_view_id"),
        )

    if not region_record.org_id:
        done(AlertLevel.ERROR, "This workspace isn't linked to an F3 Nation region yet.")
        return
    if not (first_name and last_name and email):
        done(AlertLevel.ERROR, "First name, last name and email can't be blank.")
        return

    if not constants.is_production_deployment():
        # Like create_user: keep real contact details out of Staging/local and never email the real person.
        email, phone = staging_sink_email(f"fng-{uuid.uuid4().hex}"), None

    # Create-only: an existing user (maybe from another region) is left exactly as he is.
    existing = safe_get(DbManager.find_records(User, filters=[User.email == email]), 0)
    if not existing:
        try:
            try:
                buddy_user_id = get_user(safe_get(body, "user", "id"), region_record, client, logger).user_id
            except UnlinkedSlackIdentityError:
                buddy_user_id = None  # he can still add an FNG, but nobody is reminded to follow up with him
            saved = find_or_create_user(
                {
                    "email": email,
                    "firstName": first_name,
                    "lastName": last_name,
                    "f3Name": f3_name,
                    "phone": phone,
                    "homeRegionId": region_record.org_id,
                    "meta": {
                        k: v
                        for k, v in {FNG_META_BATTLE_BUDDY: buddy_user_id, USER_META_BROUGHT_BY: brought_by}.items()
                        if v
                    },
                }
            )
            if not saved["created"]:  # someone else added him since the lookup
                existing = safe_get(DbManager.find_records(User, filters=[User.email == email]), 0)
        except Exception as exc:
            if isinstance(exc, F3ApiError) and exc.status_code == 400 and "email_retired" in exc.detail:
                logger.info("fng.retired_email_refused", extra={"json_fields": {"event": "fng.retired_email_refused"}})
                done(
                    AlertLevel.ERROR,
                    "That email was merged into another F3 Nation account, so nothing was sent. "
                    "Use the email he has now.",
                )
                return
            logger.error(
                "fng.create_user_failed error_type=%s",
                type(exc).__name__,
                extra={
                    "json_fields": {
                        "event": "fng.create_user_failed",
                        "error_type": type(exc).__name__,
                        "error_stack": error_stack(exc),
                        **({"status": str(exc.status_code)} if isinstance(exc, F3ApiError) else {}),
                    }
                },
            )
            message = "I couldn't create his F3 Nation profile, so nothing was sent. Please try again."
            if isinstance(exc, F3ApiError) and exc.status_code == 400:
                message = "F3 Nation didn't accept his details, so nothing was sent. Please check his email address."
            elif isinstance(exc, F3ApiError) and not exc.refused:
                message = (
                    "I couldn't confirm his F3 Nation profile was saved, and no invite was sent. "
                    "Please submit the form again"
                )
                # Outside production each submission gets a new address, so a retry can add a second profile.
                message += "; it won't create him twice." if constants.is_production_deployment() else "."
            done(AlertLevel.ERROR, message)
            return

    region = safe_get(DbManager.get(Org, region_record.org_id), "name") or region_record.workspace_name or "F3"
    # An existing user may still need this region's Slack invite, but greet him by his profile name, not a typed one.
    greet = safe_get(existing, "first_name") if existing else first_name
    invite_link = usable_invite_link(region_record.downrange_invite_link)
    emailed = _send_welcome_email(email, greet, region, invite_link)

    lines = [
        f"*{display_name}* already had an F3 Nation profile, so I left it as is."
        if existing
        else f"Created *{display_name}*'s F3 Nation profile."
    ]
    if emailed:
        lines.append("I emailed him the Slack invite.")
    elif invite_link:
        # The result alert caps at 200 chars, which can cut off the link; a DM can't, and it's easy to forward.
        try:
            client.chat_postMessage(
                channel=safe_get(body, "user", "id"),
                text=f"I couldn't email *{display_name}* his Slack invite. Please text him this link: {invite_link}",
            )
            lines.append("I couldn't email him, so I DMed you his invite link to text him.")
        except SlackApiError as exc:
            logger.warning(
                "fng.invite_dm_failed error=%s",
                exc.response.get("error"),
                extra={"json_fields": {"event": "fng.invite_dm_failed", "error": exc.response.get("error")}},
            )
            lines.append(f"I couldn't email him; please text him {invite_link}")
    else:
        # First, so the 200-char alert cap can't cut off what the submitter needs to do.
        lines.insert(0, f"No welcome email was sent: this region has no Slack invite link. {FNG_SET_INVITE_LINK}")
    done(AlertLevel.SUCCESS if emailed else AlertLevel.WARNING, " ".join(lines))


def _send_welcome_email(email: str, first_name: str | None, region: str, invite_link: str | None) -> bool:
    if not invite_link:
        return False
    safe_region, link = html.escape(region), html.escape(invite_link)
    greeting = f", {html.escape(first_name)}" if first_name else ""
    return send_via_sendgrid(
        to_email=email,
        subject=f"Welcome to {region}",
        html_content=f"""
    <html>
    <body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333;">
        <p>Welcome to {safe_region}{greeting}!</p>
        <p>We use Slack to coordinate workouts, post backblasts and stay in touch.
        <a href="{link}">Join us here</a>, using this email address so we can link your account.</p>
        <p>See you in the gloom.</p>
    </body>
    </html>
    """,
        from_email="F3 Nation Slackbot Support <support.slackbot@f3nation.com>",
    )


def fng_reminder_days(region_record: SlackSettings) -> int:
    days = region_record.fng_reminder_days
    return days if days in FNG_REMINDER_CHOICES else FNG_REMINDER_DEFAULT_DAYS


def fng_display_name(user: User) -> str:
    name = f"{user.first_name or ''} {(user.last_name or '')[:1]}.".strip()
    return html.escape(f"{user.f3_name} ({name})" if user.f3_name else name, quote=False)


def fng_contact_ids(fng: User) -> list[int]:
    """The FNG's battle buddy and whoever brought him (once if they're the same PAX)."""
    return list(
        dict.fromkeys(filter(None, (safe_get(fng.meta, k) for k in (FNG_META_BATTLE_BUDDY, USER_META_BROUGHT_BY))))
    )


def dm_fng_contacts(
    client: WebClient, team_id: str, fng: User, text: str, logger: Logger, contact_ids: list[int] | None = None
) -> list[int]:
    """DM ``contact_ids`` (default: all of the FNG's contacts); returns the user ids that got it."""
    delivered = []
    for user_id in fng_contact_ids(fng) if contact_ids is None else contact_ids:
        slack_user = DbManager.find_first_record(
            SlackUser, filters=[SlackUser.user_id == user_id, SlackUser.slack_team_id == team_id]
        )
        if not slack_user:
            logger.info(
                "fng.contact_not_in_workspace",
                extra={
                    "json_fields": {
                        "event": "fng.contact_not_in_workspace",
                        "team_id": team_id,
                        "contact_user_id": user_id,
                    }
                },
            )
            continue
        try:
            client.chat_postMessage(channel=slack_user.slack_id, text=text)
            delivered.append(user_id)
        except SlackApiError as exc:
            logger.warning(
                "fng.contact_dm_failed error=%s",
                exc.response.get("error"),
                extra={"json_fields": {"event": "fng.contact_dm_failed", "error": exc.response.get("error")}},
            )
    return delivered


def notify_fng_joined(client: WebClient, region_record: SlackSettings, slack_user: dict, logger: Logger):
    """team_join: if the joiner was added with /fng, tell his battle buddy and whoever brought him."""
    email = (safe_get(slack_user, "profile", "email") or "").lower()  # /fng stores it lowercased
    fng = safe_get(DbManager.find_records(User, filters=[User.email == email]), 0) if email else None
    if not fng or fng.home_region_id != region_record.org_id or not safe_get(fng.meta, FNG_META_BATTLE_BUDDY):
        return
    dm_fng_contacts(
        client,
        region_record.team_id,
        fng,
        f"*{fng_display_name(fng)}* just joined Slack as <@{slack_user['id']}>. Go say hi!",
        logger,
    )
