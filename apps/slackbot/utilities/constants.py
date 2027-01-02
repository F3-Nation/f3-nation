import os
from enum import StrEnum

import dotenv
from f3_data_models.models import Attendance_Type

dotenv.load_dotenv()

F3VERSARY_ACTIVITY_DAYS = (0, 30, 60, 90, 180, 360)
DEFAULT_F3VERSARY_ACTIVITY_DAYS = 90

# The attendance types that lead an event: the Q and any Co-Qs.
LEADER_ATTENDANCE_TYPES = (Attendance_Type.q, Attendance_Type.co_q)


def is_production_deployment() -> bool:
    """Return whether this process is explicitly configured for production."""
    deployment_environment = os.environ.get("SLACKBOT_ENV", "local")
    if deployment_environment not in {"local", "staging", "test", "production"}:
        raise ValueError(
            f"SLACKBOT_ENV must be one of: local, staging, test, production; got {deployment_environment!r}"
        )
    return deployment_environment == "production"


SLACK_BOT_TOKEN = "SLACK_BOT_TOKEN"
SLACK_CLIENT_ID = "SLACK_CLIENT_ID"
SLACK_CLIENT_SECRET = "SLACK_CLIENT_SECRET"
SLACK_SCOPES = "SLACK_SCOPES"
PASSWORD_ENCRYPT_KEY = "PASSWORD_ENCRYPT_KEY"
APP_URL = "APP_URL"

# Tables holding Slack-only state, which the bot may keep writing directly.
# Every other table is shared F3 data and is written through the F3 API.
# tests/shared_table_writes.py checks the bot's code against this list. The
# bot's database login can be limited to these tables once the baseline in
# tests/shared_table_writes_baseline.json is empty.
BOT_OWNED_TABLES = frozenset({"slack_spaces", "slack_users", "orgs_x_slack_spaces"})
BOT_OWNED_SCHEMA = "slackbot"

DATABASE_HOST = "DATABASE_HOST"
ADMIN_DATABASE_USER = "ADMIN_DATABASE_USER"
ADMIN_DATABASE_PASSWORD = "ADMIN_DATABASE_PASSWORD"
ADMIN_DATABASE_SCHEMA = "ADMIN_DATABASE_SCHEMA"
PAXMINER_DATABASE_HOST = "PAXMINER_DATABASE_HOST"
PAXMINER_DATABASE_USER = "PAXMINER_DATABASE_USER"
PAXMINER_DATABASE_PASSWORD = "PAXMINER_DATABASE_PASSWORD"
PAXMINER_DATABASE_SCHEMA = "PAXMINER_DATABASE_SCHEMA"
STRAVA_CLIENT_ID = "STRAVA_CLIENT_ID"
STRAVA_CLIENT_SECRET = "STRAVA_CLIENT_SECRET"
LOW_REZ_IMAGE_SIZE = 1000

# EventInstance.meta keys for the preblast photo. The URL keys point at copies in the
# event_instance_images bucket, and PREBLAST_IMAGE_SOURCE_FILE_ID records the Slack file
# they were copied from. PREBLAST_IMAGE_SLACK_FILE_ID_LEGACY is only read, as a fallback
# for preblasts whose photo exists only as a Slack file id.
PREBLAST_IMAGE_URL = "preblast_image_url"
PREBLAST_IMAGE_LOW_REZ_URL = "preblast_image_low_rez_url"
PREBLAST_IMAGE_SOURCE_FILE_ID = "preblast_image_source_slack_file_id"
PREBLAST_IMAGE_SLACK_FILE_ID_LEGACY = "preblast_image_slack_file_id"

LOCAL_DEVELOPMENT = os.environ.get("LOCAL_DEVELOPMENT", "").lower() in ("1", "true", "yes")
SOCKET_MODE = os.environ.get("SOCKET_MODE", "").lower() in ("1", "true", "yes")
ENABLE_DEBUGGING = os.environ.get("ENABLE_DEBUGGING", "false").lower() == "true"
ALL_USERS_ARE_ADMINS = os.environ.get("ALL_USERS_ARE_ADMINS", "false").lower() == "true"
FILE_BUCKET_PREFIX = os.environ.get("FILE_BUCKET_PREFIX", "f3nation")

# Stored values of a region's "Automated Preblast Options" setting (`automated_preblast_option`).
AUTOMATED_PREBLAST_Q_ONLY = "q_only"
AUTOMATED_PREBLAST_ALWAYS = "always"
# Sends the automated preblast only for events nobody has signed up to lead (as Q or Co-Q); a preblast the Q
# scheduled still goes out.
AUTOMATED_PREBLAST_NO_Q_ONLY = "no_q_only"
AUTOMATED_PREBLAST_DISABLE = "disable"

# Choices of the "Add weather to backblasts?" setting. The settings store them as
# `backblast_weather_enabled` and `backblast_gloom_index_enabled`, so they are never saved as is.
BACKBLAST_WEATHER_WITH_GLOOM_INDEX = "weather_and_gloom_index"
BACKBLAST_WEATHER_ONLY = "weather_only"
BACKBLAST_WEATHER_OFF = "no"

CONFIG_DESTINATION_AO = {"name": "The AO Channel", "value": "ao_channel"}
CONFIG_DESTINATION_CURRENT = {"name": "Current Channel", "value": "current_channel"}
CONFIG_DESTINATION_SPECIFIED = {"name": "Specified Channel:", "value": "specified_channel"}

DEFAULT_BACKBLAST_MOLESKINE_TEMPLATE = {
    "type": "rich_text",
    "elements": [
        {
            "type": "rich_text_section",
            "elements": [
                {
                    "type": "text",
                    "text": "\nWARMUP:",
                    "style": {"bold": True},
                },
                {
                    "type": "text",
                    "text": " \n",
                },
                {
                    "type": "text",
                    "text": "THE THANG:",
                    "style": {"bold": True},
                },
                {
                    "type": "text",
                    "text": " \n",
                },
                {
                    "type": "text",
                    "text": "MARY:",
                    "style": {"bold": True},
                },
                {
                    "type": "text",
                    "text": " \n",
                },
                {
                    "type": "text",
                    "text": "ANNOUNCEMENTS:",
                    "style": {"bold": True},
                },
                {
                    "type": "text",
                    "text": " \n",
                },
                {
                    "type": "text",
                    "text": "COT:",
                    "style": {"bold": True},
                },
                {
                    "type": "text",
                    "text": " ",
                },
            ],
        }
    ],
}

DEFAULT_PREBLAST_MOLESKINE_TEMPLATE = {
    "type": "rich_text",
    "elements": [
        {
            "type": "rich_text_section",
            "elements": [
                {
                    "type": "text",
                    "text": "\nWHAT:",
                    "style": {"bold": True},
                },
                {
                    "type": "text",
                    "text": " \n",
                },
                {
                    "type": "text",
                    "text": "WHY: ",
                    "style": {"bold": True},
                },
                {
                    "type": "text",
                    "text": " ",
                },
            ],
        }
    ],
}

STATE_METADATA = "STATE_METADATA"

HC_STANDARD_RESPONSE = "{user} has HC'd!"
UNHC_STANDARD_RESPONSE = "{user} has Un-HC'd"

HC_SNARKY_RESPONSES = [
    "{user} has HC'd and is locked and loaded!",
    "{user} just HC'd. The PAX just got better looking.",
    "Oh snap, {user} just dropped an HC! Better stretch now.",
    "{user} is IN. The gloom shall not be denied.",
    "Lock it up boys, {user} just HC'd. No backing out now!",
    "The legend himself, {user}, has HC'd. Shield your eyes.",
    "{user} just HC'd. Moleskin not required, courage is.",
    "HC ALERT: {user} is coming out to play. Hide your weinke.",
    "{user} has committed. The Q weeps tears of joy.",
    "Someone tell the Q — {user} just HC'd and they mean business.",
    "{user} just HC'd. The excuses stop here.",
    "An HC from {user}? The mumblechatter is going to be epic.",
    "{user} is in. Cancel the search party.",
    "HC confirmed for {user}. The fartsack has been defeated.",
    "Warning: {user} has HC'd. Expect heavy breathing and questionable form.",
    "{user} just HC'd. Bring your own coupon.",
    "The gloom beckons, and {user} answered the call. HC logged.",
    "Prepare the blacktop, {user} has officially HC'd.",
    "That’s an HC from {user}. See you in the gloom, brother.",
    "{user} just dropped an HC. Let the beatdown commence.",
    "Lock the gates! {user} has HC'd and is ready for the pain.",
    "{user} just HC'd. Time to double check the weinke.",
    "Boom! {user} is on the board. The PAX grows stronger.",
    "{user} HC'd. Get that man a coffee... after the COT.",
    "The EH worked! {user} just HC'd.",
    # F3 Fargo contributions follow
    "{user} is in. Fresh socks, undies, attitude - LETS GO!",
    "{user} has entered into a legally binding agreement with the gloom.",
    "Prepare the bear crawl, {user} is in.",
    "Huzzah! {user} is in! Thrusters for everyone!",
    "{user} has just punched their tickets to the Q's wild ride.",
    "Confirmed, {user} is in. Remind him of the disclosures!",
    "Excellent HC, {user}'s power grows stronger!",
    "{user} has HC'd. Give space during kettlebells!",
    "ARE WE LOCKING IN? {user} IS LOCKING IN!",
    "{user} has HC'd! Everyone act normal!",
    "{user} is coming - bring those good vibes and deodorant!",
    "No pain, no gain. {user} has HC'd!",
    "An HC from {user}?! The Mandalorian and the Q both know this is the way.",
    "An HC from {user}! If the world runs on Excel formulas, he's about to 'GET SUM'!",
    "Indy has the bullwhip, Solo has the Falcon, and {user} has the HC. Who's the hero now?!",
    "{user} is in with the HC! The dark may be scary, but he's ready to defeat the gloom!",
    "HC from {user}. His is not to reason why, his is but to do or die.",
    "Once more unto the AO, dear {user}, the gloomiest gloom you'll ever know. HC!",
    "HC from {user}? Get that guy a Band-Aid, after this workout he's going to be cut.",
    "HC from {user}? Gonna need some duct tape, because he's going to be ripped after this.",
    "HC from {user}! Put him in with the rest of the top-secret documents. After today, he'll be shredded.",
    "HC from {user}! Every man dies, not every man really lives.",
    "{user} is locking in. May his star shine bright.",
    "{user} just HC'd. Pack extra coupons!",
    "HC from {user}? Is that excellence I smell?",
    "HC from {user}! Stretch it out, wrap it up, and get out there!",
    "{user} is in. We ride at dawn...or slightly before.",
    "{user} is dropping the hammer with an HC.",
    "HC from {user}? I'm picking up what you're putting down. I'm diggin' it.",
    "Put some mustard on that hot dog. {user} just ordered an HC.",
    "Can you smell that? {user} just opened a fresh can of HC!",
    "HC! Who's awesome, {user}? You're awesome!",
    "{user} just dropped an HC. If you listen closely, you can hear the gloom.",
    "{user} just HC'd. You smell that? That's greatness.",
    "There's no I in team, but there is an HC from {user}. Maybe. Spelling is hard.",
    "It smells like Updog in here? HC from {user}?! What's up dog?!",
    "{user} just HC'd. Get out the fancy coupons.",
    "{user} takes his vitamins, says his prayers, and HCs like a good Hulkamaniac.",
    "HC! Sweep the leg {user}!",
    "HC from {user}. Will this morning be speed, or form?",
    "Hey {user}, is that an HC from you? Or are you just happy to see me?",
    "{user} HC'd. Pain heals, chicks dig scars, HCs last forever.",
    "{user} with an HC! He's jumping from the top rope!",
    "An HC from {user}. I wouldn't want to meet him in a dark alley.",
    "Mamma mia! It's {user} with an HC! That's a spicy meatball!",
    "{user} with the HC! It's a big room, come on in!",
    "GET IN HERE BROTHER. {user} IS IN.",
    "{user} just HC’d. Bobby Hurley slaps the ground with excitement.",
    "HC! {user} may not be filled with gloom, but the gloom will be filled with {user}.",
    "That’s a big HC from {user}. Does the Q feel dread? Maybe. Does Dredd feel joyful? Definitely.",
    "HC from {user}. Alert the mothership.",
    "HC from {user}?! Abe Vigoda feels young again!",
    "{user} HC’d. He’s ready to get on that sidestraddle and hop!",
    "HC from {user}. The Q doesn’t have to count cadence alone.",
    "Tell the Q no Manmakers today. {user} just HC’d, and he’s man enough for all of us.",
    "HC from {user}. That look in his eyes says bunnies beware.",
    "HC from {user}. The chatter will be... especially mummbly.",
    "HC from {user}. It must be coffeeteria day.",
    "THE HULK APPROVES THIS HC FROM {user}.",
    "{user} HC'd! Let's hope he's more gentle to his coupon, this time.",
    "HC from {user}. He's got that dog in him.",
    "HC from {user}. Let's hope he sets two alarms!",
    "{user} HC. The PAX is perfectly primed to prove his power.",
    "Peak Performance: maybe. {user} just HC'd.",
    "{user} just HC'd. Let the games commence!",
    "With this HC, all {user} needs is to work on his short, mid, and long game.",
    "With this HC, {user} will definitely deserve donuts.",
    "{user} has HC'd! Q, make sure to include stretching in the waramarama.",
    "An HC from {user}. Be careful with those neck stretches.",
    "WHY ARE WE YELLING? {user} JUST HC'D. THAT'S WHY WE'RE YELLING!",
    "Good, good, let the strength flow through you, young {user}.",
    "{user} has just HC'd! May the disclosures be disclosed and directions be... directed.",
    "An HC from {user}. Time to double check AO location!",
    "{user} has HC'd! Maybe this time they should bring coffee. Please, no decaf.",
    "{user} has HC'd! Lock in those gains with protein. Consider tinned sardines",
]

UNHC_SNARKY_RESPONSES = [
    "What?!? {user} has Un-HC'd. Guess they don't like you guys.",
    "{user} just Un-HC'd. The Q is not crying, you're crying.",
    "Breaking news: {user} has abandoned the PAX. Stay strong, men.",
    "{user} Un-HC'd. The weinke has been updated accordingly. :cry:",
    "Another one bites the dust. {user} is out. #EH them again.",
    "{user} Un-HC'd. Their parking spot has been reassigned.",
    "Thoughts and prayers for the Q — {user} just Un-HC'd.",
    "{user} has Un-HC'd. The downrange spirit is shaken but not stirred.",
    "Well well well, {user} Un-HC'd. The coffeeteria has been notified.",
    "{user} just Un-HC'd. The gloom misses them already.",
    "Oof. {user} just un-HC'd. The fartsack claims another victim.",
    "Sad clown alert! {user} has un-HC'd.",
    "{user} just un-HC'd. Someone check on their M, they might have chores.",
    "Un-HC from {user}. We’ll do an extra burpee in their honor.",
    "Alert the EH committee, {user} just un-HC'd.",
    "{user} un-HC'd. The gloom will have to wait.",
    "Looks like {user} hit snooze. Un-HC recorded.",
    "{user} just un-HC'd. Guess those coupons were too heavy.",
    "Tragic news: {user} un-HC'd. More respect for the rest of us.",
    "{user} un-HC'd. Keep them in your thoughts during the plank jacks.",
    "Well, this is awkward. {user} just un-HC'd.",
    "{user} backed out. Cue the tiny violin.",
    "Un-HC detected from {user}. The Q will remember this.",
    "{user} has left the chat (and the beatdown).",
    "Someone tag {user} tomorrow morning. The un-HC stings.",
]

AWS_ACCESS_KEY_ID = "AWS_ACCESS_KEY_ID"
AWS_SECRET_ACCESS_KEY = "AWS_SECRET_ACCESS_KEY"

WELCOME_MESSAGE_SUFFIX = " Welcome to {region}! We're glad you're here. Please take a moment to introduce yourself and let us know how we can help you get started. We're looking forward to seeing you in the gloom!"  # noqa: E501

WELCOME_MESSAGE_TEMPLATES = [
    "The man, the myth, the LEGEND, it's {user}!" + WELCOME_MESSAGE_SUFFIX,
    "Who's this?!? It's {user}!" + WELCOME_MESSAGE_SUFFIX,
    "Hey, it's {user}!" + WELCOME_MESSAGE_SUFFIX,
    "Sharkbait, ooh ha ha! It's {user}!" + WELCOME_MESSAGE_SUFFIX,
    "Could it be?!? It's {user}!" + WELCOME_MESSAGE_SUFFIX,
    "{user} is in the house!" + WELCOME_MESSAGE_SUFFIX,
    "Hold the phone, {user} just joined!" + WELCOME_MESSAGE_SUFFIX,
    "A wild {user} appears!" + WELCOME_MESSAGE_SUFFIX,
    "The fartsack is officially on notice. {user} has arrived!" + WELCOME_MESSAGE_SUFFIX,
    "Alert the Qs, {user} is on the roster!" + WELCOME_MESSAGE_SUFFIX,
    "Look who decided to step out of the sad clown car! It's {user}!" + WELCOME_MESSAGE_SUFFIX,
    "Drop your coupons and welcome {user}!" + WELCOME_MESSAGE_SUFFIX,
    "New blood in the brotherhood! Give it up for {user}!" + WELCOME_MESSAGE_SUFFIX,
]

MAX_HEIC_SIZE = 1000

ERROR_FORM_MESSAGE_TEMPLATE = ":warning: Sorry, the following error occurred:\n\n```{error}```"

PAXMINER_REPORT_DICT = {
    "send_pax_charts": "pax_charts",
    "send_ao_leaderboard": "ao_leaderboard",
    "send_q_charts": "q_charts",
    "send_region_leaderboard": "region_leaderboard",
    "send_region_stats": "region_stats",
}

FREQUENCY_OPTIONS = {
    "names": ["Week", "Month"],
    "values": ["Weekly", "Monthly"],
}
INTERVAL_OPTIONS = {
    "names": ["Every", "Every Other", "Every Third", "Every Fourth", "Every Fifth"],
    "values": ["1", "2", "3", "4", "5"],
}
WEEK_INDEX_OPTIONS = {
    "names": ["1st", "2nd", "3rd", "4th", "5th", "Last"],
    "values": ["1", "2", "3", "4", "5", "0"],
}

ORG_TYPES = {
    "AO": 1,
    "Region": 2,
    "Area": 3,
    "Sector": 4,
}


# Define colors for event tags
# first is background color, second is text color
EVENT_TAG_COLORS = {
    "Closed": ("#404040", "#888888"),  # Dark gray with muted text for closed events
    "Red": ("#FF0000", "#FFFFFF"),
    "Orange": ("#FFA500", "#FFFFFF"),
    "Yellow": ("#FFFF00", "#000000"),
    "Green": ("#008000", "#FFFFFF"),
    "Blue": ("#0000FF", "#FFFFFF"),
    "Purple": ("#800080", "#FFFFFF"),
    "Pink": ("#FFC0CB", "#000000"),
    "Black": ("#000000", "#FFFFFF"),
    "White": ("#FFFFFF", "#000000"),
    "Gray": ("#808080", "#FFFFFF"),
    "Brown": ("#A52A2A", "#FFFFFF"),
    "Cyan": ("#00FFFF", "#000000"),
    "Magenta": ("#FF00FF", "#000000"),
    "Lime": ("#00FF00", "#000000"),
    "Teal": ("#008080", "#FFFFFF"),
    "Indigo": ("#4B0082", "#FFFFFF"),
    "Maroon": ("#800000", "#FFFFFF"),
    "Navy": ("#000080", "#FFFFFF"),
    "Olive": ("#808000", "#FFFFFF"),
    "Silver": ("#C0C0C0", "#000000"),
    "Sky": ("#87CEEB", "#000000"),
    "Gold": ("#FFD700", "#000000"),
    "Coral": ("#FF7F50", "#000000"),
    "Salmon": ("#FA8072", "#000000"),
    "Turquoise": ("#40E0D0", "#000000"),
    "Lavender": ("#E6E6FA", "#000000"),
    "Beige": ("#F5F5DC", "#000000"),
    "Mint": ("#98FF98", "#000000"),
    "Peach": ("#FFDAB9", "#000000"),
}

ALL_PERMISSIONS = "All"
PERMISSIONS = {
    ALL_PERMISSIONS: "All",
}

ACHIEVEMENTS_ALPHA_TESTING_ORG_IDS = [
    int(org_id) for org_id in os.environ.get("ACHIEVEMENTS_ALPHA_TESTING_ORG_IDS", "").split(",") if org_id
]


class AlertLevel(StrEnum):
    DEFAULT = "default"
    INFO = "info"
    SUCCESS = "success"
    WARNING = "warning"
    ERROR = "error"


MAX_CALENDAR_WEEKS = 3
WEEK_LABELS = ["current", "next", "third"]
WEEK_ALT_TEXT = {
    "current": "This Week's Q Sheet",
    "next": "Next Week's Q Sheet",
    "third": "In Two Weeks' Q Sheet",
}
WEEK_SCHEDULE_LABELS = {
    "current": "This week's schedule",
    "next": "Next week's schedule",
    "third": "In two weeks' schedule",
}

# AO `orgs.meta` key: True when the AO turned off the monthly summary post to its channel.
AO_SKIP_MONTHLY_SUMMARY_META_KEY = "skip_monthly_summary"

# SQLSTATE the database raises when a write would put a retired email on a user
# (docs/specs/account-merge.md).
RETIRED_EMAIL_SQLSTATE = "F3R01"

# Slack rejects a select with more options than this.
SLACK_SELECT_OPTION_LIMIT = 100
