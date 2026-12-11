from f3_data_models.models import SlackSpace
from sqlalchemy import cast, func
from sqlalchemy.dialects.postgresql import JSONB


def settings_patch(record, keys):
    return func.coalesce(SlackSpace.settings, cast({}, JSONB)).op("||")(
        cast({key: getattr(record, key) for key in keys}, JSONB)
    )
