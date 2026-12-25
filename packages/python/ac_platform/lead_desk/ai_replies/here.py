"""Who is where right now: the app in front, the chat on screen, a finger on the keys, a call.

A sign lives for seconds, so it is not history: one small entry per person in the workspace's
Lead Desk settings under ``chat_here``, written in one statement (no other setting is read or
written with it) and only when it says something new or the last one runs out. A phone that dies
leaves nothing behind: every sign ends by itself.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Final, Literal
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

KEY: Final = "chat_here"
Doing = Literal["typing", "recording", "choosing"]
DOING: Final[tuple[str, ...]] = ("typing", "recording", "choosing")
# The AI waits this long after the last sign of typing.
HOLD: Final = timedelta(seconds=45)
# The app says it is in front about every twenty seconds; written once a minute.
FRONT: Final = timedelta(seconds=90)
AGAIN: Final = timedelta(seconds=50)
# A teammate's typing shows for this long after its last sign (said about every 20 seconds).
SEEN_TYPING: Final = timedelta(seconds=25)
TYPING_AGAIN: Final = timedelta(seconds=15)
# A sound waits for a call to end, but not longer than this.
CALL: Final = timedelta(minutes=10)
KEPT: Final = timedelta(hours=1)


@dataclass(frozen=True, slots=True)
class Sign:
    at: datetime
    front: bool = False
    lead: str | None = None
    channel: str | None = None
    doing: str | None = None
    doing_at: datetime | None = None
    call_at: datetime | None = None  # when the call they are on began
    device: str | None = None  # which of their screens said it
    shown_at: datetime | None = None  # when the customer was last shown "typing…" for it


def _when(value: Any) -> datetime | None:
    try:
        found = datetime.fromisoformat(str(value))
    except ValueError:
        return None
    return found if found.tzinfo else None


def _sign(raw: Any) -> Sign | None:
    at = _when(raw.get("at")) if isinstance(raw, Mapping) else None
    if at is None:
        return None
    return Sign(
        at=at,
        front=raw.get("front") is True,
        lead=raw.get("lead") if isinstance(raw.get("lead"), str) else None,
        channel=raw.get("channel") if isinstance(raw.get("channel"), str) else None,
        doing=raw.get("doing") if raw.get("doing") in DOING else None,
        doing_at=_when(raw.get("doing_at")),
        call_at=_when(raw.get("call_at")),
        device=raw.get("device") if isinstance(raw.get("device"), str) else None,
        shown_at=_when(raw.get("shown_at")),
    )


def read(config: Mapping[str, Any]) -> dict[UUID, Sign]:
    raw = config.get(KEY)
    if not isinstance(raw, Mapping):
        return {}
    out: dict[UUID, Sign] = {}
    for person, entry in raw.items():
        try:
            key = UUID(str(person))
        except ValueError:
            continue
        if (sign := _sign(entry)) is not None:
            out[key] = sign
    return out


def writing(signs: Mapping[UUID, Sign], lead_id: UUID, channel: str, now: datetime) -> UUID | None:
    """Who types, records or picks a file in this chat now."""
    for person, sign in signs.items():
        if (sign.lead, sign.channel) != (str(lead_id), channel) or sign.doing is None:
            continue
        if sign.doing_at is not None and now - sign.doing_at < HOLD:
            return person
    return None


def types_now(
    signs: Mapping[UUID, Sign], lead_id: UUID, channel: str, now: datetime, *, but: UUID
) -> UUID | None:
    """Which teammate is at the keys in this chat, for the others to see; ``but``: who looks.
    Shorter than ``writing``: that one holds the AI back, also in a pause."""
    for person, sign in signs.items():
        if person == but or (sign.lead, sign.channel) != (str(lead_id), channel):
            continue
        if sign.doing == "typing" and sign.doing_at and now - sign.doing_at < SEEN_TYPING:
            return person
    return None


def shown(signs: Mapping[UUID, Sign], lead_id: UUID, channel: str) -> datetime | None:
    """When this chat's customer was last shown "typing…", whoever typed."""
    return max(
        (
            sign.shown_at
            for sign in signs.values()
            if (sign.lead, sign.channel) == (str(lead_id), channel) and sign.shown_at is not None
        ),
        default=None,
    )


def touched(signs: Mapping[UUID, Sign], lead_id: UUID, channel: str) -> datetime | None:
    """The last sign of somebody typing in this chat, also once it stopped."""
    return max(
        (
            sign.doing_at
            for sign in signs.values()
            if (sign.lead, sign.channel) == (str(lead_id), channel) and sign.doing_at is not None
        ),
        default=None,
    )


def in_front(sign: Sign | None, now: datetime) -> bool:
    return sign is not None and sign.front and now - sign.at < FRONT


def looks_at(sign: Sign | None, lead_id: UUID, channel: str, now: datetime) -> bool:
    return (
        in_front(sign, now)
        and sign is not None
        and ((sign.lead, sign.channel) == (str(lead_id), channel))
    )


def on_call(sign: Sign | None, now: datetime) -> bool:
    return sign is not None and sign.call_at is not None and now - sign.call_at < CALL


async def say(
    db: AsyncSession,
    tenant_id: UUID,
    person_id: UUID,
    before: Sign | None,
    now: datetime,
    *,
    front: bool,
    lead_id: UUID | None = None,
    channel: str | None = None,
    doing: str | None = None,
    call: bool | None = None,
    device: str | None = None,
    shown: datetime | None = None,
) -> bool:
    """Keep this sign when it says something new; True when it was written. While somebody
    types on one screen, another one of theirs that only stands open says nothing."""
    if (
        before is not None
        and before.doing is not None
        and before.doing_at is not None
        and now - before.doing_at < HOLD
        and doing is None
        and call is None
        and device is not None
        and before.device not in (None, device)
    ):
        return False
    lead = str(lead_id) if lead_id is not None and channel is not None else None
    channel = channel if lead is not None else None
    doing = doing if doing in DOING and lead is not None and front else None
    same_chat = before is not None and (before.lead, before.channel) == (lead, channel)
    call_at = before.call_at if before is not None else None
    if call is not None:
        call_at = (call_at if call_at and now - call_at < CALL else now) if call else None
    if before is not None:
        same = (
            same_chat
            and before.front == front
            and before.doing == doing
            and before.call_at == call_at
        )
        age = now - before.at
        if same and shown is None and (not front or age < (TYPING_AGAIN if doing else AGAIN)):
            return False
    doing_at = now if doing else (before.doing_at if before is not None and same_chat else None)
    if shown is None and before is not None and same_chat:
        shown = before.shown_at
    entry: dict[str, Any] = {"at": now.isoformat(), "front": front}
    for name, value in (
        ("lead", lead),
        ("channel", channel),
        ("doing", doing),
        ("doing_at", doing_at.isoformat() if doing_at else None),
        ("call_at", call_at.isoformat() if call_at else None),
        ("device", device),
        ("shown_at", shown.isoformat() if shown else None),
    ):
        if value is not None:
            entry[name] = value
    await db.execute(
        text(
            """
            INSERT INTO lead_desk_settings AS s (tenant_id, revision, config, updated_at)
            VALUES (:tenant, 1, CAST(:fresh AS json), :now)
            ON CONFLICT (tenant_id) DO UPDATE SET config = (
              s.config::jsonb || jsonb_build_object(CAST(:key AS text),
                COALESCE(CASE WHEN jsonb_typeof(s.config::jsonb -> :key) = 'object'
                              THEN s.config::jsonb -> :key END, '{}'::jsonb)
                || CAST(:entry AS jsonb)))::json
            """
        ),
        {
            "tenant": tenant_id,
            "key": KEY,
            "now": now,
            "fresh": json.dumps({KEY: {str(person_id): entry}}),
            "entry": json.dumps({str(person_id): entry}),
        },
    )
    return True


def swept(config: Mapping[str, Any], now: datetime) -> dict[str, Any] | None:
    """The signs without those of an hour ago; None when there is nothing to clear."""
    raw = config.get(KEY)
    if not isinstance(raw, Mapping):
        return None
    kept = {
        person: entry
        for person, entry in raw.items()
        if (sign := _sign(entry)) is not None and now - sign.at < KEPT
    }
    return kept if len(kept) != len(raw) else None
