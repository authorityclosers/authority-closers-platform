"""Who hears that a chat needs them, how, and how often.

``brain`` says whose turn each chat is; this says who is told. Three levels:

- it needs a person: their phone rings, or, while they are in the app, a line on top of the
  screen they are on; the line goes by itself once the chat is answered.
- the AI answered: nothing rings. While it still tries, the chat is remembered, so that
  somebody hears it when no answer comes after all.
- they are looking at that very chat: nothing at all.

One notice per chat, which says the newest message, whatever was told before:

- To the lead's seller; a lead nobody has, or whose seller has left, goes to the owners and
  admins. A reaction, a lead in the Bin or a merged one tells nobody; nor does what is no
  message of theirs or was taken back (``whatsapp/counts.py``).
- Not opened after five minutes: it rings once more. After fifteen the owners and admins hear
  it, with who has it. Nobody hears one question more than twice; it is a new question once
  they looked at the chat, or after half an hour. What was only said on top of an open screen
  is said on the phone after five minutes: an open screen is no proof that somebody sits there.
- Many chats in the same few minutes are one notice, with how many more wait.
- A buyer who writes on is one notice: at least a minute between two rings.
- One who changes a message that was answered is one notice too, however often they do it. It
  rings once, tells no manager later, and at night only for what the new words make urgent.
- While somebody is on a call their ring waits for the end of it, ten minutes at most.
- Outside the team's working hours nothing rings, except for what is urgent; the first look in
  the morning tells it all in one notice, also when the day starts with a call. A person's own
  choices always hold.
- Nothing older than ten minutes rings first, so a deploy or a late pass floods nobody.
- A lead this message made is told as a new lead.

The push carries ids only, like every lead alert; the app reads the words on the person's own
session (``/leads/{id}/alert``), so they are true at that moment. What was told is kept in the
workspace's Lead Desk settings under ``chat_push`` (ids and times only, the row locked, merged,
its revision unchanged), before the pass commits and sends. It runs in the lead alerts' pass
(``push.tick``), under that pass's lock.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, func, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk import notify_prefs
from ac_platform.lead_desk.chats.models import LeadChatRead
from ac_platform.lead_desk.contracts import AlertText
from ac_platform.lead_desk.models import Lead, LeadAiReply, LeadDeskSettings, LeadDevice
from ac_platform.lead_desk.whatsapp import counts
from ac_platform.tenancy.models import Membership

if TYPE_CHECKING:
    from ac_platform.lead_desk.ai_replies import brain
    from ac_platform.lead_desk.store import LeadDesk

KEY: Final = "chat_push"
WINDOW: Final = timedelta(minutes=10)
AGAIN_AFTER: Final = timedelta(minutes=1)
SECOND: Final = timedelta(minutes=5)
MANAGERS_AFTER: Final = timedelta(minutes=15)
MOST_RINGS: Final = 2
# The ledger's name for messages they changed after an answer: many changes are one question.
CHANGED: Final = "changed"
# The same unanswered chat is a new question once they wrote again after this long.
NEW_QUESTION: Final = timedelta(minutes=30)
# A draft on its way is waited for this long, so that the notice can say it is ready.
DRAFT_IN: Final = timedelta(seconds=70)
# A lead this message made is told as a new lead.
NEW_LEAD: Final = timedelta(minutes=2)
# The app reads the words as the push arrives; they answer for this long.
WORDS_FOR: Final = timedelta(minutes=30)
# What waited overnight, or over a weekend with a holiday, is told when work starts.
HELD_FOR: Final = timedelta(days=4)
# A notice nobody acted on is let go after this; their next message starts a new one.
OPEN_FOR: Final = timedelta(hours=2)
# A meeting this near wakes somebody also at night; one later today only from this hour on.
MEETS_SOON: Final = timedelta(hours=3)
DAY_BEGINS: Final = 6
KEEP: Final = 300
# More chats than this for one person within a few minutes are one notice; the next one comes
# after a pause. What is urgent never waits for the pause.
AT_ONCE: Final = 3
CROWD: Final = timedelta(minutes=5)
CROWD_PAUSE: Final = timedelta(minutes=2)
SHOWN: Final = 140
CHANNELS: Final = ("whatsapp", "messenger", "instagram")

_KINDS: Final[dict[str, str]] = {
    "image": "Photo",
    "video": "Video",
    "audio": "Voice note",
    "document": "Document",
    "sticker": "Sticker",
    "location": "Location",
    "contacts": "Contact card",
}


def url(lead_id: object, channel: str = "whatsapp") -> str:
    return f"/leads#lead={lead_id}&chat={channel}"


def key_of(lead_id: object, channel: str) -> str:
    """A chat's place in the ledger; WhatsApp's is the lead alone, as it always was."""
    return str(lead_id) if channel == "whatsapp" else f"{lead_id}:{channel}"


@dataclass(slots=True)
class ChatAlert:
    """One push to one person about one chat: ids only, never names or words."""

    tenant_id: UUID
    person_id: UUID
    lead_id: UUID
    tokens: list[str] = field(default_factory=list)
    channel: str = "whatsapp"

    def data(self) -> dict[str, str]:
        return {
            "type": "lead_desk",
            "kind": "chat",
            "lead": str(self.lead_id),
            # Where the chat is, for an iPhone, whose tap opens what the push names.
            "channel": self.channel,
            "tenant": str(self.tenant_id),
            "alerts": "1",
            "count": "0",
        }


class InApp(BaseModel):
    """A chat that needs this person, for the line on top of the screen they are on. It
    changes in place: ``key`` is the chat's, ``mark`` new when it should sound again."""

    model_config = ConfigDict(populate_by_name=True)
    key: str
    lead_id: UUID = Field(alias="leadId")
    channel: str
    name: str
    said: str
    note: str
    mark: str
    # The newest message, for a tap that is checked again on the server.
    message_id: UUID | None = Field(default=None, alias="messageId")
    ready: bool = False
    # The answer that stands ready, so that nobody sends one they haven't read.
    answer: str | None = None
    can_ai: bool = Field(default=False, alias="canAi")


def _when(value: Any) -> datetime | None:
    try:
        parsed = datetime.fromisoformat(str(value))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else None


def told(config: Mapping[str, Any]) -> dict[str, dict[str, Any]]:
    """Each chat's last notice, by ``key_of``: {"message", "at", "people", "heard", ...}."""
    raw = config.get(KEY)
    leads = raw.get("leads") if isinstance(raw, Mapping) else None
    if not isinstance(leads, Mapping):
        return {}
    return {
        str(lead): dict(entry)
        for lead, entry in leads.items()
        if isinstance(entry, Mapping) and _when(entry.get("at")) is not None
    }


def _open(entry: Mapping[str, Any], now: datetime) -> bool:
    at = _when(entry.get("at"))
    return at is not None and now - at <= (HELD_FOR if entry.get("held") else OPEN_FOR)


# ----- which chats to look at -----------------------------------------------------------------

_NEW = """
    SELECT DISTINCT m.tenant_id, m.lead_id FROM {table} m
    WHERE m.direction = 'in' AND m.kind NOT IN ('reaction', 'comment') AND m.erased_at IS NULL
      AND m.lead_id IS NOT NULL AND {came} > :since AND {came} <= :now{only}
"""
_NEW_IN: Final = (
    _NEW.format(
        table="lead_desk_whatsapp_messages",
        only=f" AND m.created_at > :oldest AND {counts.asks('m')}",
        came=counts.last_came("m"),
    ),
    _NEW.format(table="lead_desk_social_messages", only="", came="m.created_at"),
)


async def _chats(db: AsyncSession, now: datetime) -> dict[UUID, set[UUID]]:
    """Leads that wrote just now, and those a notice is still open for, by workspace."""
    found: dict[UUID, set[UUID]] = defaultdict(set)
    whatsapp, social = _NEW_IN
    since = {"since": now - WINDOW, "now": now}
    oldest = {"oldest": now - WINDOW - counts.CHANGED_WITHIN}
    for query, more in ((whatsapp, oldest), (social, {})):
        rows = await db.execute(text(query), {**since, **more})
        for tenant_id, lead_id in rows.tuples():
            found[tenant_id].add(lead_id)
    kept = await db.execute(
        select(LeadDeskSettings.tenant_id, LeadDeskSettings.config[KEY]["leads"]).where(
            LeadDeskSettings.config[KEY]["leads"].as_string().is_not(None)
        )
    )
    for tenant_id, leads in kept.tuples():
        for key, entry in leads.items() if isinstance(leads, Mapping) else ():
            if isinstance(entry, Mapping) and _open(entry, now):
                found[tenant_id].add(UUID(str(key).split(":")[0]))
    return found


@dataclass(slots=True)
class _Person:
    tokens: list[str] = field(default_factory=list)
    manager: bool = False


async def _team(db: AsyncSession, tenant_id: UUID) -> dict[UUID, _Person]:
    """Everybody who works here now, with their phones."""
    from ac_platform.lead_desk.store import MANAGERS

    rows = await db.execute(
        select(Membership.person_id, Membership.role, LeadDevice.token)
        .outerjoin(
            LeadDevice,
            and_(
                LeadDevice.tenant_id == Membership.tenant_id,
                LeadDevice.person_id == Membership.person_id,
            ),
        )
        .where(
            Membership.tenant_id == tenant_id,
            Membership.status == "active",
            Membership.ended_at.is_(None),
        )
    )
    found: dict[UUID, _Person] = {}
    for person_id, role, token in rows.tuples():
        person = found.setdefault(person_id, _Person())
        person.manager = person.manager or role in MANAGERS
        if token:
            person.tokens.append(token)
    return found


async def _looks(
    db: AsyncSession, tenant_id: UUID, leads: Iterable[UUID], since: datetime
) -> dict[tuple[UUID, str], dict[UUID, tuple[datetime, datetime]]]:
    """Per chat: when each person last opened it, and up to which message they read."""
    found: dict[tuple[UUID, str], dict[UUID, tuple[datetime, datetime]]] = defaultdict(dict)
    rows = await db.execute(
        select(
            LeadChatRead.lead_id,
            LeadChatRead.channel,
            LeadChatRead.person_id,
            func.max(LeadChatRead.created_at),
            func.max(LeadChatRead.read_to),
        )
        .where(
            LeadChatRead.tenant_id == tenant_id,
            LeadChatRead.lead_id.in_(list(leads)),
            LeadChatRead.created_at > since,
        )
        .group_by(LeadChatRead.lead_id, LeadChatRead.channel, LeadChatRead.person_id)
    )
    for lead_id, channel, person_id, at, to in rows.tuples():
        found[(lead_id, channel)][person_id] = (at, to)
    return found


async def _drafts(
    db: AsyncSession, turns: Iterable[brain.Turn]
) -> tuple[frozenset[UUID], frozenset[UUID]]:
    """Of the messages that wait: those with an answer ready, and those the AI is done with
    (an answer still being written is neither)."""
    ids = [turn.newest_id for turn in turns if turn.newest_id is not None]
    if not ids:
        return frozenset(), frozenset()
    rows = await db.execute(
        select(LeadAiReply.message_id, LeadAiReply.outcome, LeadAiReply.draft.is_not(None)).where(
            LeadAiReply.message_id.in_(ids), LeadAiReply.mode.in_(("auto", "suggest"))
        )
    )
    ready, settled = set(), set()
    for message_id, outcome, has in rows.tuples():
        if message_id is None:
            continue
        if has:
            ready.add(message_id)
        if outcome != "queued":
            settled.add(message_id)
    return frozenset(ready), frozenset(settled)


# ----- the rule -------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Ears:
    """What is known about one person for one chat, when it is decided whether they hear it."""

    looking: bool = False
    in_front: bool = False
    on_call: bool = False
    phone: bool = False
    # When they last opened this chat, and whether they have read the newest message.
    opened_at: datetime | None = None
    read: bool = False


def heard(entry: Mapping[str, Any] | None, person_id: UUID) -> tuple[datetime | None, int]:
    """When this person last heard this chat, and how often for this question."""
    raw = (entry or {}).get("heard")
    mine = raw.get(str(person_id)) if isinstance(raw, Mapping) else None
    if not isinstance(mine, Mapping):
        return None, 0
    rings = mine.get("rings")
    return _when(mine.get("at")), rings if isinstance(rings, int) else 0


def _only_in_line(entry: Mapping[str, Any] | None, person_id: UUID) -> bool:
    """So far this question was only said on top of their open screen, never on the phone."""
    raw = (entry or {}).get("heard")
    mine = raw.get(str(person_id)) if isinstance(raw, Mapping) else None
    return isinstance(mine, Mapping) and mine.get("line") is True


def on_the_phone(
    entry: Mapping[str, Any] | None, person_id: UUID, ears: Ears, *, now: datetime
) -> bool:
    """Whether this ring goes to the phone: always when no screen of theirs is open, and when
    the line on that screen stood there for five minutes and nobody opened the chat."""
    if not ears.phone:
        return False
    if not ears.in_front:
        return True
    at, _ = heard(entry, person_id)
    return at is not None and _only_in_line(entry, person_id) and now - at >= SECOND


def rings_now(
    entry: Mapping[str, Any] | None,
    person_id: UUID,
    ears: Ears,
    *,
    message_id: str,
    message_at: datetime,
    now: datetime,
    most: int = MOST_RINGS,
) -> tuple[bool, int]:
    """Whether this person hears this chat now, and the how-manieth time it then is."""
    at, rings = heard(entry, person_id)
    if ears.looking or ears.on_call or ears.read:
        return False, rings
    if at is None:
        return True, 1
    fresh = (entry or {}).get("message") != message_id
    looked = ears.opened_at is not None and ears.opened_at > at
    if fresh and (looked or message_at - at >= NEW_QUESTION):
        rings = 0
    if rings >= most and not (
        _only_in_line(entry, person_id) and not looked and ears.phone and now - at >= SECOND
    ):
        return False, rings
    wait = AGAIN_AFTER if fresh else SECOND
    if not fresh and looked:
        return False, rings
    return now - at >= wait, min(rings + 1, most)


# ----- one pass -------------------------------------------------------------------------------


async def collect(db: AsyncSession, now: datetime) -> list[ChatAlert]:
    """The chat alerts to send now, noted first (the caller commits, then sends)."""
    out: list[ChatAlert] = []
    for tenant_id, lead_ids in (await _chats(db, now)).items():
        out += await _workspace(db, tenant_id, lead_ids, now)
    return out


async def _workspace(
    db: AsyncSession, tenant_id: UUID, lead_ids: set[UUID], now: datetime
) -> list[ChatAlert]:
    from ac_platform.lead_desk.ai_replies import admin_settings, brain, here, intent, rules

    config = (
        await db.scalar(
            select(LeadDeskSettings.config).where(LeadDeskSettings.tenant_id == tenant_id)
        )
        or {}
    )
    leads = {
        lead.id: lead
        for lead in (
            await db.scalars(
                select(Lead).where(
                    Lead.tenant_id == tenant_id,
                    Lead.id.in_(list(lead_ids)),
                    Lead.binned_at.is_(None),
                    Lead.merged_into_id.is_(None),
                )
            )
        ).all()
    }
    facts, companies = await brain.collect(db, tenant_id, leads.values(), now, config=config)
    turns = {
        chat: brain.decide(found, companies[chat[1]], now)
        for chat, found in facts.items()
        if chat[1] in CHANNELS
    }
    before = {key: entry for key, entry in told(config).items() if _open(entry, now)}
    open_ = {
        chat: turn
        for chat, turn in turns.items()
        if turn.state in ("person", "waiting_for_person") and turn.newest_id is not None
    }
    # The AI is at it: remembered, so that somebody hears it when no answer comes after all.
    # What was told of this question before counts on.
    kept: dict[str, dict[str, Any]] = {}
    for chat, turn in turns.items():
        if turn.state != "ai" or turn.newest_id is None:
            continue
        came = facts[chat].about(turn)[-1].arrived
        if (entry := before.get(key_of(*chat))) is not None:
            kept[key_of(*chat)] = entry
        elif came > now - WINDOW and leads[chat[0]].created_at < came - NEW_LEAD:
            kept[key_of(*chat)] = {"at": now.isoformat(), "people": [], "heard": {}}
    out: list[ChatAlert] = []
    if open_:
        team = await _team(db, tenant_id)
        signs = here.read(config)
        looks = await _looks(db, tenant_id, {lead for lead, _ in open_}, now - HELD_FOR)
        _, settled = await _drafts(db, open_.values())
        hours = work_hours.parse(config)
        at_work = work_hours.inside(hours, now)
        ai = rules.read(config)
        suggests = ai.mode == "suggest" and ai.has_profile
        if suggests:
            suggests = bool((await admin_settings.read(db))[0]["enabled"])
        due: dict[UUID, list[_Due]] = defaultdict(list)
        for chat, turn in open_.items():
            lead_id, channel = chat
            lead, key = leads[lead_id], key_of(*chat)
            talk = facts[chat].about(turn)
            newest = talk[-1]
            known = before.get(key)
            if known is None:
                if newest.arrived <= now - WINDOW or lead.created_at >= newest.arrived - NEW_LEAD:
                    continue
                if (
                    suggests
                    and channel in ai.channels
                    and newest.id not in settled
                    and turn.said
                    and now - newest.arrived < DRAFT_IN
                    and not intent.urgent(turn.said)
                ):
                    continue  # a moment more, then the notice can say it is ready
            entry = dict(known or {"at": now.isoformat(), "people": [], "heard": {}})
            only_changed = newest.changed and turn.why == "changed"
            if newest.changed:
                urgent = intent.urgent(newest.text) and not intent.urgent(newest.was)
            else:
                urgent = intent.urgent(turn.said) or await _meets_today(db, lead, now)
            if not at_work and not urgent:
                kept[key] = {**entry, "held": True}
                continue
            kept[key] = entry
            seller = lead.owner_person_id
            first = (
                [seller]
                if seller is not None and seller in team
                else [who for who, person in team.items() if person.manager]
            )
            hearing = list(first)
            asked_at = talk[0].arrived
            waited = (
                work_hours.working_minutes(hours, asked_at, now)
                if at_work
                else (now - asked_at).total_seconds() / 60
            )
            opened = any(look[0] >= newest.arrived for look in looks.get(chat, {}).values())
            if (
                waited >= MANAGERS_AFTER.total_seconds() / 60
                and not only_changed
                and (not opened or turn.why in brain.ONLY_A_PERSON)
            ):
                hearing += [
                    who
                    for who, person in team.items()
                    if person.manager
                    and who not in first
                    and (heard(entry, who)[0] is None or _only_in_line(entry, who))
                ]
            if opened:
                entry.pop("held", None)  # somebody saw it before the day began
            for person_id in hearing:
                if not notify_prefs.allows(config, person_id, "chats", now):
                    continue
                sign = signs.get(person_id)
                look = looks.get(chat, {}).get(person_id)
                ears = Ears(
                    looking=here.looks_at(sign, lead_id, channel, now),
                    in_front=here.in_front(sign, now),
                    on_call=here.on_call(sign, now),
                    phone=bool(team[person_id].tokens),
                    opened_at=look[0] if look else None,
                    read=look is not None and look[1] >= newest.at,
                )
                if not ears.phone and not ears.in_front:
                    continue
                rings, count = rings_now(
                    entry,
                    person_id,
                    ears,
                    message_id=CHANGED if newest.changed else str(newest.id),
                    message_at=newest.arrived,
                    now=now,
                    most=1 if only_changed else MOST_RINGS,
                )
                if rings:
                    due[person_id].append(
                        _Due(
                            arrived=newest.arrived,
                            chat=chat,
                            message_id=CHANGED if newest.changed else str(newest.id),
                            count=count,
                            late=person_id not in first,
                            held=bool(entry.get("held")) and person_id in first,
                            urgent=urgent,
                            phone=on_the_phone(entry, person_id, ears, now=now),
                        )
                    )
        for person_id, chats in due.items():
            out += _tell(tenant_id, person_id, team[person_id].tokens, chats, kept, now)
    signs_kept = here.swept(config, now)
    if kept == before and signs_kept is None:
        return out
    # One that wrote just now is never forgotten: it would ring as new at every look.
    just_now = {
        key_of(*chat)
        for chat, turn in turns.items()
        if turn.newest_id is not None and facts[chat].about(turn)[-1].arrived > now - WINDOW
    }
    await _keep(db, tenant_id, kept, now, always=just_now)
    return out


@dataclass(frozen=True, slots=True)
class _Due:
    """One chat that one person should hear of now."""

    arrived: datetime
    chat: brain.Chat
    message_id: str
    count: int
    late: bool  # as a manager, because nobody opened it
    held: bool  # it waited for the day to begin
    urgent: bool
    phone: bool  # their phone rings; else the line in the app says it (``in_app``)


def _tell(
    tenant_id: UUID,
    person_id: UUID,
    tokens: list[str],
    chats: list[_Due],
    kept: dict[str, dict[str, Any]],
    now: datetime,
) -> list[ChatAlert]:
    """What one person hears in this pass, noted in ``kept``: a notice per chat, or a single
    one for all of them when they are many or waited for the day to begin."""
    me = str(person_id)
    ringing = [one for one in chats if one.phone]
    lately = [
        at
        for entry in kept.values()
        if (at := heard(entry, person_id)[0]) is not None
        and now - at < CROWD
        and not _only_in_line(entry, person_id)
    ]
    crowd = len(ringing) + len(lately) > AT_ONCE
    if crowd and lately and now - max(lately) < CROWD_PAUSE:
        # They just heard of others: these come together, in a moment.
        ringing = [one for one in ringing if one.urgent]
    together = [one for one in ringing if crowd or one.held]
    if len(together) < 2:
        together = []
    # The newest is the one that is named, and what is urgent before all others.
    named = max(together, key=lambda one: (one.urgent, one.arrived), default=None)
    out = []
    for one in chats:
        if one.phone and one not in ringing:
            continue
        key = key_of(*one.chat)
        entry = kept[key]
        entry.pop("held", None)
        entry["heard"] = {
            **(entry.get("heard") or {}),
            me: {
                "at": now.isoformat(),
                "rings": one.count,
                **({"late": True} if one.late else {}),
                **({} if one.phone else {"line": True}),
                **({"more": len(together) - 1} if one is named else {}),
            },
        }
        entry["message"] = one.message_id
        entry["at"] = now.isoformat()
        entry["people"] = sorted({me, *(entry.get("people") or ())})
        if one.phone and (one is named or one not in together):
            out.append(ChatAlert(tenant_id, person_id, one.chat[0], tokens, one.chat[1]))
    return out


async def _keep(
    db: AsyncSession,
    tenant_id: UUID,
    kept: dict[str, dict[str, Any]],
    now: datetime,
    *,
    always: Collection[str],
) -> None:
    from ac_platform.lead_desk.ai_replies import here

    await db.execute(  # a workspace that never changed a setting has no row yet
        insert(LeadDeskSettings)
        .values(tenant_id=tenant_id, revision=1, config={}, updated_at=now)
        .on_conflict_do_nothing(index_elements=[LeadDeskSettings.tenant_id])
    )
    row = await db.get(LeadDeskSettings, tenant_id, with_for_update=True, populate_existing=True)
    if row is None:
        return
    newest = sorted(kept.items(), key=lambda item: str(item[1].get("at")))
    leads = {
        key: entry
        for place, (key, entry) in enumerate(newest, start=KEEP - len(newest))
        if place >= 0 or key in always
    }
    config = {**(row.config or {}), KEY: {"leads": leads}}
    signs = here.swept(config, now)
    if signs is not None:
        config[here.KEY] = signs
    row.config = config
    await db.flush()


async def _meets_today(db: AsyncSession, lead: Lead, now: datetime) -> bool:
    """A follow-up or a visit with them is planned for today, or in the next hours. Before six
    in the morning only the latter wakes anybody."""
    at = lead.next_action_at
    if at is None or at <= now:
        return False
    local = now.astimezone(work_hours.IST)
    same_day = at.astimezone(work_hours.IST).date() == local.date()
    return at - now <= MEETS_SOON or (same_day and local.hour >= DAY_BEGINS)


# ----- the words ------------------------------------------------------------------------------


def _said(body: str | None, kind: str | None) -> str:
    words = " ".join((body or "").split())
    if not words:
        return _KINDS.get(kind or "", "a message")
    return words if len(words) <= SHOWN else words[: SHOWN - 1].rstrip() + "…"


# What came is more than its words say.
CAME: Final[dict[str | None, str]] = {
    "order": "an order",
    "form": "their form's answers",
    "changed": "they changed a message",
}
# The AI answered, and something is left for a person; or they ask for a call or a visit.
OWED: Final[dict[str | None, str]] = {
    "time": "agree on a time",
    "promise": "AI said somebody will do this",
    "close": "ready to close",
}


def note(turn: brain.Turn, *, ready: bool, had_by: str | None = None) -> str:
    """What stands behind their words: "answer ready", "AI answers at 4:12 pm"."""
    from ac_platform.lead_desk.ai_replies import when

    parts = []
    if had_by:
        parts.append(f"{had_by} hasn't answered")
    if turn.state == "person" and turn.back_at is not None:
        parts.append(f"AI will answer at {when.clock(turn.back_at)}")
    elif turn.why in OWED:
        parts.append(OWED[turn.why])
        if ready and turn.why == "time":
            parts.append("answer ready")  # they ask for a time, and nobody has answered yet
    elif turn.why in CAME:
        parts.append(CAME[turn.why])
    elif ready:
        parts.append("answer ready")
    return " · ".join(parts)


async def _names(db: AsyncSession, lead: Lead) -> str:
    """Their name; WhatsApp's own one, marked as theirs, for somebody who is only a number."""
    from ac_platform.lead_desk.store import _proper, _short
    from ac_platform.lead_desk.whatsapp import inbox as whatsapp

    if whatsapp.named(lead):
        return _proper(_short(lead.name or "", 40))
    own = await whatsapp._profile(db, await whatsapp.lead_chat_filter(db, lead))
    return f"~{_short(own, 40)}" if own else (lead.name or "")


async def _alert(
    desk: LeadDesk, lead: Lead, channel: str, entry: Mapping[str, Any], now: datetime
) -> InApp | None:
    from ac_platform.lead_desk.ai_replies import brain, gate, service
    from ac_platform.lead_desk.store import owner_names

    turn = await gate.turn(desk.db, lead, channel, now)
    if turn.state not in ("person", "waiting_for_person") or turn.newest_id is None:
        return None
    stands = await service.ready_now(desk.db, lead, channel, turn, now=now)
    if stands is not None and not stands.alone:
        stands = None  # a thing goes with it: that is looked at in the chat
    mine = (entry.get("heard") or {}).get(str(desk.viewer.person_id)) or {}
    had_by = None
    if mine.get("late") and lead.owner_person_id is not None:
        names = await owner_names(desk.db, [lead.owner_person_id])
        had_by = names.get(lead.owner_person_id)
    key = key_of(lead.id, channel)
    return InApp(
        key=key,
        lead_id=lead.id,
        channel=channel,
        name=await _names(desk.db, lead),
        said=_said(turn.said, turn.kind),
        note=note(turn, ready=stands is not None, had_by=had_by),
        mark=f"{key}:{mine.get('at') or entry.get('at')}",
        message_id=turn.newest_id,
        ready=stands is not None,
        answer=stands.text if stands is not None else None,
        can_ai=turn.state == "person"
        and turn.back_at is not None
        and turn.why not in brain.ONLY_A_PERSON,
    )


async def in_app(desk: LeadDesk, config: Mapping[str, Any], now: datetime) -> list[InApp]:
    """The chats this person was told of and that still wait, the newest notice first; at most
    three, as the line on top shows one and how many more."""
    me = str(desk.viewer.person_id)
    mine = sorted(
        (
            (str(entry["heard"][me].get("at")), key, entry)
            for key, entry in told(config).items()
            if isinstance(entry.get("heard"), Mapping)
            and isinstance(entry["heard"].get(me), Mapping)
            and now - (_when(entry["heard"][me].get("at")) or now) <= WORDS_FOR
        ),
        key=lambda item: item[0],
        reverse=True,
    )[:3]
    out = []
    for _, key, entry in mine:
        lead_id, _, channel = key.partition(":")
        lead = await desk.db.get(Lead, UUID(lead_id))
        if lead is None or lead.tenant_id != desk.tenant_id or lead.binned_at is not None:
            continue
        if not desk.viewer.can_manage and lead.owner_person_id != desk.viewer.person_id:
            continue  # it went to somebody else since
        alert = await _alert(desk, lead, channel or "whatsapp", entry, now)
        if alert is not None:
            out.append(alert)
    return out


async def words(desk: LeadDesk, lead_id: UUID, *, now: datetime | None = None) -> AlertText | None:
    """What the alert just sent to this person says; None when another alert for this lead
    came after it, or none went."""
    from ac_platform.lead_desk import commitment_push, report_push

    now = now or desk.now
    _, config = await desk.settings()
    me = str(desk.viewer.person_id)
    found: list[tuple[datetime, str, dict[str, Any]]] = []
    ledger = told(config)
    for channel in CHANNELS:
        entry = ledger.get(key_of(lead_id, channel))
        raw = (entry or {}).get("heard")
        mine = raw.get(me) if isinstance(raw, Mapping) else None
        at = _when(mine.get("at")) if isinstance(mine, Mapping) else None
        if entry is not None and at is not None and timedelta(0) <= now - at <= WORDS_FOR:
            found.append((at, channel, entry))
    if not found:
        return None
    at, channel, entry = max(found, key=lambda item: item[0])
    lead = await desk.db.scalar(
        select(Lead).where(Lead.tenant_id == desk.tenant_id, Lead.id == lead_id)
    )
    if lead is None:
        return None
    if not desk.viewer.can_manage and lead.owner_person_id != desk.viewer.person_id:
        return None  # it went to somebody else since
    calls = (
        await report_push.latest_words(desk, lead_id, now=now),
        await commitment_push.latest_words(desk, lead_id, now=now),
    )
    later = [lead.alerted_due_at, lead.alerted_assigned_at, *(one[0] for one in calls if one)]
    if any(moment is not None and moment > at for moment in later):
        return None
    alert = await _alert(desk, lead, channel, entry, now)
    if alert is None:
        # Answered in the moment between the push and this read.
        name = await _names(desk.db, lead)
        return AlertText(
            title=name or "WhatsApp",
            body="Answered already",
            lead_id=lead.id,
            url=url(lead.id, channel),
        )
    more = entry["heard"][me].get("more")
    title = alert.name or "New message"
    if isinstance(more, int) and more > 0:
        title = f"{title} and {more} more wait for you"
    quoted = f"“{alert.said}”"
    return AlertText(
        title=title,
        body=f"{quoted} · {alert.note}" if alert.note else quoted,
        lead_id=lead.id,
        url=url(lead.id, channel),
    )
