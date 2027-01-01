"""One line of a lead's history about messages: they asked us to stop, they said yes again, or a
teammate read their words and tapped "Not a stop". Read from what the line holds already
(``outreach``, ``ai_replies.gate``), so the ones from before read the same."""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any, Final, Literal

from ac_platform.lead_desk.contracts import StopLine

CHANNELS: Final[dict[str, str]] = {
    "whatsapp": "WhatsApp",
    "messenger": "Messenger",
    "instagram": "Instagram",
    "email": "Email",
    "sms": "SMS",
}
# As ``outreach`` and ``ai_replies.gate`` write them; a test holds them together.
_WHATSAPP, _OTHER, _EMAIL, _FIRM = "whatsapp_opt_in", "outreach_opt_out", "email_opt_in", "ai_firm"
_READ: Final = "ai_read"
_READ_WORDS: Final = "read it: automatic messages may go again"
# The note of a teammate is told in their name; its marker for the campaigns says nothing new.
_BY_SELLER: Final = "recorded_by_seller"
# From before the channel was written: WhatsApp's line, whichever chat they said it in.
_NO_PLACE: Final = "They asked to stop (AI replies)"
_OFFERS: Final = "They stopped our offers on WhatsApp"
# "They wrote of no more messages on Instagram": where they said it.
_WHERE: Final = re.compile(r"\bon (WhatsApp|Messenger|Instagram)\b")


def told_already(kind: str, data: Mapping[str, Any]) -> bool:
    """The second line of one note ("wants no emails"): the first one tells it."""
    return kind == "edited" and isinstance(data.get(_OTHER), str) and data.get("how") == _BY_SELLER


def stop_line(kind: str, data: Mapping[str, Any], *, by_person: bool) -> StopLine | None:
    """None for every other line."""
    if kind == "suggestion":
        note = data.get("note")
        # Lines from before ``_READ`` have the words alone.
        if _READ in data or (by_person and isinstance(note, str) and note.endswith(_READ_WORDS)):
            return StopLine(did="not_a_stop", channel=CHANNELS.get(str(data.get("channel"))))
        return None
    if kind != "edited":
        return None
    how = data.get("how") if isinstance(data.get("how"), str) else None
    if isinstance(data.get(_WHATSAPP), bool):
        channel, stopped = "WhatsApp", data[_WHATSAPP] is False
    elif isinstance(data.get(_OTHER), str):
        channel, stopped = CHANNELS.get(data[_OTHER], data[_OTHER]), data.get("said") is not False
    elif isinstance(data.get(_EMAIL), bool):
        channel, stopped = "Email", data[_EMAIL] is False
        how = data.get("evidence") if isinstance(data.get("evidence"), str) else None
    else:
        return None
    did: Literal["stopped", "yes_again"] = "stopped" if stopped else "yes_again"
    if by_person:
        return StopLine(did=did, channel=channel, noted=True, how=(how or "")[:200] or None)
    if how == _OFFERS:
        return StopLine(did="stopped_offers", channel=channel)
    if stopped and channel == "WhatsApp":
        # A stop said elsewhere is kept for WhatsApp too; an old one doesn't always say where.
        if how == _NO_PLACE:
            return StopLine(did=did, auto_only=_FIRM in data)
        where = _WHERE.search(how or "")
        if where is not None and where[1] != channel:
            return StopLine(did=did, channel=channel, said_on=where[1], auto_only=_FIRM in data)
    return StopLine(did=did, channel=channel, auto_only=stopped and _FIRM in data)
