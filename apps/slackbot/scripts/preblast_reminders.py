import logging
import os
import sys

sys.path.append(os.path.join(os.path.dirname(__file__), ".."))

from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import List, Optional

import pytz
from f3_data_models.models import (
    Attendance,
    Attendance_Type,
    EventInstance,
    EventType,
    EventType_x_EventInstance,
    Org,
    Org_x_SlackSpace,
    Series_Exception,
    SlackSpace,
    SlackUser,
    User,
)
from f3_data_models.utils import get_session
from sqlalchemy import String, and_, func, or_, select
from sqlalchemy.orm import aliased

from features.calendar.event_instance import META_DO_NOT_SEND_AUTO_PREBLASTS
from utilities import constants
from utilities.database.orm import SlackSettings
from utilities.database.special_queries import planned_leader_exists
from utilities.helper_functions import current_date_cst, log_error_event, safe_get
from utilities.slack import actions, orm
from utilities.slack_tokens.client import slack_client_for_team

MSG_TEMPLATE = "Hey there, {q_name}! I see you have an upcoming {event_name} Q on {event_date} at {event_ao}. Please click the button below to fill out the preblast form below to let everyone know what to expect. Thanks for leading!"  # noqa
MSG_TEMPLATE_NOT_ABLE = " If you're not able to complete the form, I'll still send one out on your behalf."  # noqa


@dataclass
class PreblastItem:
    event: EventInstance
    event_type: EventType
    org: Org
    parent_org: Org
    q_name: str
    slack_user_id: str
    q_avatar_url: str
    slack_avatar_url: str
    slack_settings: SlackSettings
    q_user_id: Optional[int] = None  # the first Q signed up; set even when they have no name
    # Whether anyone is signed up to lead (Q or Co-Q), by the day-before job's own test, so under "Send only if no Q"
    # the DM never promises a fallback preblast that job will skip.
    has_planned_leader: bool = False
    # In Q-only mode, a Slack display name can identify the DM recipient but does not qualify the Q for a fallback.
    q_f3_name: Optional[str] = None


@dataclass
class PreblastList:
    items: List[PreblastItem] = field(default_factory=list)

    def pull_data(self, filters: List):
        session = get_session()
        ParentOrg = aliased(Org)

        firstq_subquery = (
            select(
                Attendance.event_instance_id,
                Attendance.user_id,
                func.row_number()
                .over(partition_by=Attendance.event_instance_id, order_by=Attendance.created)
                .label("rn"),
            )
            .select_from(Attendance)
            .filter(Attendance.attendance_type == Attendance_Type.q)
            .alias()
        )

        ranked_slack_users = select(
            SlackUser,
            func.row_number()
            .over(
                partition_by=(SlackUser.user_id, SlackUser.slack_team_id),
                order_by=(SlackUser.slack_updated.desc().nulls_last(), SlackUser.id.asc()),
            )
            .label("identity_rank"),
        ).subquery()
        SelectedSlackUser = aliased(SlackUser, ranked_slack_users)

        query = (
            session.query(
                EventInstance,
                EventType,
                Org,
                ParentOrg,
                func.coalesce(SelectedSlackUser.user_name, User.f3_name).label("q_name"),
                SelectedSlackUser.slack_id,
                func.coalesce(User.avatar_url, SelectedSlackUser.avatar_url).label("q_avatar_url"),
                SelectedSlackUser.avatar_url.label("slack_avatar_url"),
                SlackSpace.settings,
                firstq_subquery.c.user_id,
                planned_leader_exists(Attendance, EventInstance),
                User.f3_name.label("q_f3_name"),
            )
            .select_from(EventInstance)
            .join(Org, Org.id == EventInstance.org_id)
            .join(EventType_x_EventInstance, EventType_x_EventInstance.event_instance_id == EventInstance.id)
            .join(EventType, EventType.id == EventType_x_EventInstance.event_type_id)
            .join(ParentOrg, Org.parent_id == ParentOrg.id)
            .outerjoin(
                firstq_subquery,
                and_(EventInstance.id == firstq_subquery.c.event_instance_id, firstq_subquery.c.rn == 1),
            )
            .outerjoin(User, User.id == firstq_subquery.c.user_id)
            .join(Org_x_SlackSpace, ParentOrg.id == Org_x_SlackSpace.org_id)
            .join(SlackSpace, Org_x_SlackSpace.slack_space_id == SlackSpace.id)
            .outerjoin(
                SelectedSlackUser,
                and_(
                    User.id == SelectedSlackUser.user_id,
                    SelectedSlackUser.slack_team_id == SlackSpace.team_id,
                    ranked_slack_users.c.identity_rank == 1,
                ),
            )
            .filter(*filters)
            .order_by(ParentOrg.name, Org.name, EventInstance.start_time)
        )
        records = query.all()
        self.items = [
            PreblastItem(
                event=r[0],
                event_type=r[1],
                org=r[2],
                parent_org=r[3],
                q_name=r[4],
                slack_user_id=r[5],
                q_avatar_url=r[6],
                slack_avatar_url=r[7],
                slack_settings=SlackSettings.from_stored(r[8]),
                q_user_id=r[9],
                has_planned_leader=bool(r[10]),
                q_f3_name=r[11],
            )
            for r in records
        ]
        session.expunge_all()
        session.close()


def send_preblast_reminders(force: bool = False):
    """
    DM each Q a reminder to fill out tomorrow's preblast.

    A workspace with no installation is skipped. A workspace whose token lookup raises is logged
    and recorded, the remaining Qs are still reminded, and a ``RuntimeError`` afterward reports
    how many workspaces failed so the hourly runner records the incomplete run.
    """
    # get the current time in US/Central timezone
    current_time = datetime.now(pytz.timezone("US/Central"))
    preblast_list = PreblastList()
    preblast_list.pull_data(
        filters=[
            EventInstance.start_date == current_date_cst() + timedelta(days=1),  # eventually configurable
            EventInstance.preblast_ts.is_(None),  # not already sent
            or_(
                EventInstance.preblast_rich.is_(None), EventInstance.preblast_rich.cast(String) == "null"
            ),  # not already set
            EventInstance.is_active,  # not canceled
            or_(EventInstance.series_exception.is_(None), EventInstance.series_exception != Series_Exception.closed),  # noqa: E501
        ]
    )
    preblast_list.items = [
        item
        for item in preblast_list.items
        if item.q_name is not None and item.slack_settings.preblast_reminders_enabled is not False
    ]
    print(f"Found {len(preblast_list.items)} preblast reminders to send.")

    failed_team_ids: set[str] = set()
    for preblast in preblast_list.items:
        # check per-region configured reminder hour, defaulting to 10am CST
        reminder_hour = preblast.slack_settings.preblast_reminder_hour_cst
        if reminder_hour is None:
            reminder_hour = 10
        if current_time.hour != reminder_hour and not force:
            continue
        # TODO: add some handling for missing stuff
        msg = MSG_TEMPLATE.format(
            q_name=preblast.q_name,
            event_name=preblast.event_type.name,
            event_date=preblast.event.start_date.strftime("%m/%d"),
            event_ao=preblast.org.name,
        )
        if not (
            safe_get(preblast.event.meta, META_DO_NOT_SEND_AUTO_PREBLASTS)
            or preblast.slack_settings.automated_preblast_option == constants.AUTOMATED_PREBLAST_DISABLE
            or (
                preblast.slack_settings.automated_preblast_option == constants.AUTOMATED_PREBLAST_Q_ONLY
                and not preblast.q_f3_name
            )
            or (
                preblast.slack_settings.automated_preblast_option == constants.AUTOMATED_PREBLAST_NO_Q_ONLY
                and preblast.has_planned_leader
            )
        ):
            msg += MSG_TEMPLATE_NOT_ABLE

        slack_client = None
        if preblast.slack_user_id:
            try:
                slack_client = slack_client_for_team(preblast.slack_settings.team_id)
            except Exception as e:
                print(f"Error getting Slack client for team {preblast.slack_settings.team_id}: {type(e).__name__}")
                failed_team_ids.add(preblast.slack_settings.team_id)
                continue
        if slack_client:
            blocks: List[orm.BaseBlock] = [
                orm.SectionBlock(label=msg),
                orm.ActionsBlock(
                    elements=[
                        orm.ButtonElement(
                            label="Fill Out Preblast",
                            value=str(preblast.event.id),
                            style="primary",
                            action=actions.MSG_EVENT_PREBLAST_BUTTON,
                        ),
                    ],
                ),
            ]
            blocks = [b.as_form_field() for b in blocks]
            try:
                slack_client.chat_postMessage(channel=preblast.slack_user_id, text=msg, blocks=blocks)
            except Exception as e:
                log_error_event(
                    logging.getLogger(__name__),
                    "slack.preblast_reminders.dm_failed",
                    e,
                    team_id=preblast.slack_settings.team_id,
                    event_id=preblast.event.id,
                )
                continue

    if failed_team_ids:
        raise RuntimeError(f"Preblast reminders skipped for {len(failed_team_ids)} workspace(s)")


if __name__ == "__main__":
    send_preblast_reminders(force=True)
