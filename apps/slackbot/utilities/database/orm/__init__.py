from dataclasses import dataclass
from typing import Any, Optional


@dataclass
class SlackSettings:
    team_id: str
    db_id: Optional[int] = None
    workspace_name: Optional[str] = None
    bot_token: Optional[str] = None
    email_enabled: Optional[int] = None
    email_server: Optional[str] = None
    email_server_port: Optional[int] = None
    email_user: Optional[str] = None
    email_password: Optional[str] = None
    email_to: Optional[str] = None
    email_option_show: Optional[int] = None
    postie_format: Optional[int] = None
    editing_locked: Optional[int] = None
    default_backblast_destination: Optional[str] = None
    backblast_destination_channel: Optional[str] = None
    default_preblast_destination: Optional[str] = None
    preblast_destination_channel: Optional[str] = None
    backblast_moleskin_template: Optional[dict[str, Any]] = None
    preblast_moleskin_template: Optional[dict[str, Any]] = None
    strava_enabled: Optional[int] = None
    custom_fields: Optional[dict[str, Any]] = None
    welcome_dm_enable: Optional[int] = None
    welcome_dm_template: Optional[dict[str, Any]] = None
    welcome_channel_enable: Optional[int] = None
    welcome_channel: Optional[str] = None
    fng_reminder_days: Optional[int] = None  # 0 = off; None = fng.FNG_REMINDER_DEFAULT_DAYS
    send_achievements: Optional[int] = None
    send_aoq_reports: Optional[int] = None
    achievement_channel: Optional[str] = None
    achievement_send_option: Optional[str] = None  # Options: "post_individually", "post_summary", "send_in_dms_only"
    default_siteq: Optional[str] = None
    NO_POST_THRESHOLD: Optional[int] = None
    REMINDER_WEEKS: Optional[int] = None
    HOME_AO_CAPTURE: Optional[int] = None
    NO_Q_THRESHOLD_WEEKS: Optional[int] = None
    NO_Q_THRESHOLD_POSTS: Optional[int] = None
    org_id: Optional[int] = (
        None  # NOTE: down the road, we may not want this here, for example if we want a slack space to be associated with multiple orgs # noqa
    )
    calendar_image_current: Optional[str] = None
    calendar_image_next: Optional[str] = None
    calendar_image_third: Optional[str] = None
    calendar_weeks_shown: Optional[int] = None
    preblast_reminder_days: Optional[int] = None
    backblast_reminder_days: Optional[int] = None
    special_events_enabled: Optional[int] = None
    special_events_channel: Optional[str] = None
    special_events_post_days: Optional[int] = None
    canvas_channel: Optional[str] = None
    paxminer_schema: Optional[str] = None
    calendar_group_by_option: Optional[str] = None
    send_q_lineups: Optional[bool] = None
    send_q_lineups_method: Optional[str] = None
    send_q_lineups_channel: Optional[str] = None
    send_q_lineups_day: Optional[int] = None
    send_q_lineups_hour_cst: Optional[int] = None
    send_q_lineups_unfilled_only: Optional[bool] = None  # One Per AO only
    send_q_lineups_weeks: Optional[int] = None  # One Per AO only; None counts as 1
    migration_date: Optional[str] = None
    reporting_region_leaderboard_enabled: Optional[bool] = None
    reporting_region_channel: Optional[str] = None
    reporting_region_monthly_summary_enabled: Optional[bool] = None
    reporting_ao_leaderboard_enabled: Optional[bool] = None
    q_image_posting_enabled: Optional[bool] = None
    q_image_posting_channel: Optional[str] = None
    q_image_posting_ts: Optional[str] = None
    q_image_posted_channel: Optional[str] = None
    q_image_repost_on_changes: bool = False
    q_image_last_repost_at: Optional[str] = None
    q_image_repost_pending: bool = False
    q_image_posted_content_hash: Optional[str] = None
    q_image_pending_message_deletions: Optional[list[dict[str, str]]] = None
    q_image_deferred_file_deletions: Optional[list[str]] = None
    reporting_ao_monthly_summary_enabled: Optional[bool] = None
    automated_preblast_option: Optional[str] = None
    automated_preblast_hour_cst: Optional[int] = None
    scheduled_preblast_hour_cst: Optional[int] = None
    preblast_reminder_hour_cst: Optional[int] = None
    hc_announce_option: Optional[str] = None
    hc_announce_targets: Optional[str] = None
    downrange_invite_link: Optional[str] = None
    downrange_invite_sharing: Optional[str] = None  # "proactive" or "request_only"
    downrange_channel_posting: Optional[str] = None  # "off" or "enabled"
    downrange_channel: Optional[str] = None
    downrange_allow_take_q: Optional[bool] = None  # None counts as allowed
    open_event_color: Optional[str] = None
    bot_log_channel: Optional[str] = None
    calendar_config_special_days_out: Optional[int] = None
    kotter_reports_enabled: Optional[bool] = None
    backblast_weather_enabled: Optional[bool] = None  # None counts as on
    kotter_report_recipient_users: Optional[list[str]] = None
    kotter_report_include_admins: Optional[bool] = None
    kotter_report_include_site_qs: Optional[bool] = None
    kotter_report_send_mode: Optional[str] = None  # Options: "group", "individual"
    kotter_report_split_site_qs: Optional[bool] = None
    kotter_report_day: Optional[int] = None
    kotter_report_hour_cst: Optional[int] = None
    f3versary_announcements_enabled: Optional[bool] = None
    f3versary_announcements_channel: Optional[str] = None
    f3versary_announcements_lead_days: Optional[int] = None
    f3versary_announcements_activity_days: Optional[int] = None
    f3versary_announcements_last_processed_date: Optional[str] = None
