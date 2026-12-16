"""Recognises the database refusing a second planned Q on an event.

A sign-up's own check for an existing Q can't see one saved a moment later by another request, so two people
can both pass it. The one-planned-Q unique index then refuses the later write with an IntegrityError.
"""

from f3_data_models.models import PLANNED_Q_INDEX
from sqlalchemy.exc import IntegrityError


def is_second_planned_q(error: IntegrityError) -> bool:
    """Whether Postgres refused the write because the event already has a planned Q."""
    return getattr(getattr(error.orig, "diag", None), "constraint_name", None) == PLANNED_Q_INDEX
