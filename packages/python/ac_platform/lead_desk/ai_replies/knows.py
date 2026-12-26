"""What the AI may use beside what the company taught it: the company's own switches.

Three of them, in the Lead Desk settings under ``KEY``, and all off until an owner or admin
switches one on: what each customer said before (``memory``), the founder's own answers
(``founder_says``), and what the call reports hold (``from_calls``).
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Final, Literal, get_args

from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.lead_desk.store import LeadDesk

KEY: Final[str] = "ai_memory"
Source = Literal["chats", "brain", "calls"]
SOURCES: Final[tuple[Source, ...]] = get_args(Source)


def stored(config: Mapping[str, Any]) -> dict[str, Any]:
    raw = config.get(KEY)
    return dict(raw) if isinstance(raw, Mapping) else {}


def uses(config: Mapping[str, Any], source: Source) -> bool:
    return stored(config).get(source) is True


def switch(row: LeadDeskSettings, desk: LeadDesk, source: Source, on: bool) -> None:
    """One switch, with who set it last and when."""
    if uses(row.config or {}, source) == on:
        return
    kept = stored(row.config or {}).get("set")
    note = {"on": on, "by": str(desk.viewer.person_id), "at": desk.now.isoformat()}
    marks = {**(kept if isinstance(kept, Mapping) else {}), source: note}
    write(row, {source: on, "set": marks})


def write(row: LeadDeskSettings, fields: Mapping[str, Any]) -> None:
    """Some fields change on a row its caller holds; everything else in the settings stays."""
    config = dict(row.config or {})
    row.config = {**config, KEY: {**stored(config), **fields}}
