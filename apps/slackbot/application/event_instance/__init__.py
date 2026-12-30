from __future__ import annotations

from datetime import date
from typing import Any

from pydantic import BaseModel


class EventInstanceData(BaseModel):
    id: int
    name: str | None = None
    description: str | None = None
    org_id: int  # AO org
    location_id: int | None = None
    event_type_ids: list[int] = []
    event_tag_ids: list[int] = []
    start_date: date | None = None
    start_time: str | None = None  # "HHMM" format
    end_time: str | None = None  # "HHMM" format
    is_active: bool = True
    is_private: bool = False
    meta: dict | None = None
    highlight: bool = False
    preblast_rich: Any | None = None
    preblast: str | None = None
    preblast_ts: int | float | None = None
    # Returned only by a post save, never copied into event metadata.
    previous_preblast_ts: float | None = None
    previous_preblast_channel: str | None = None
    series_id: int | None = None
    series_exception: str | None = None  # "closed" | "different-time" | "miscellaneous" | None
    # Nested display data (populated from API by-id response, not crupdate)
    org_name: str | None = None
    org_meta: dict | None = None
    org_parent_id: int | None = None  # An AO's region; None for an event owned by a region or an area
    location_name: str | None = None
    location_latitude: float | None = None
    location_longitude: float | None = None
    event_type_names: list[str] = []
    event_tag_names: list[str] = []
