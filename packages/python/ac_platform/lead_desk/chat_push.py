"""Who hears that a chat needs them, how, and how often.

``brain`` says whose turn each chat is; this says who is told. Three levels:

- it needs a person: their phone rings, or, while they are in the app, a line on top of the
  screen they are on; the line goes by itself once the chat is answered.
- the AI answers: one quiet word that it does, when a buyer starts to write, and one more when
  it has set a time with them (the last part below). While it still tries, the chat is
  remembered, so that somebody hears it when no answer comes after all.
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

What the AI does by itself is told once, not again after five minutes nor to a manager later:

- a chat starts with their first message after a day of silence (``brain.SILENCE``). It is told
  once the AI's first answer to it stands, never for the messages after it;
- to the same people as above, by the same rules: not while they look at the chat or once they
  opened it, not on a call, not outside the working hours unless it is urgent, and many at once
  are one notice, ten minutes apart. Who was given the lead meanwhile hears of a new lead only.
  It never holds back a chat that needs a person, and says nothing of a chat that needs one by
  then;
- each person's own choice for it is ``ai_chats`` (``notify_prefs``).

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
from typing import TYPE_CHECKING, Any, Final, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, func, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk import notify_prefs, purposes
from ac_platform.lead_desk.chats.models import LeadChatRead
from ac_platform.lead_desk.contracts import AlertText
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadDeskSettings,
    LeadDevice,
    LeadEvent,
    LeadSocialMessage,
    LeadWhatsAppMessage,
)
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
# What the AI did is told once its answer stood this long: one that could not be delivered, or a
# next question for a person, comes back within seconds, and then only that is told.
STANDS: Final = timedelta(seconds=20)
# After this long it is old news; what waited for the morning is not.
AI_NEWS_FOR: Final = timedelta(minutes=20)
# It asks nothing of them, so a stream of it (many answer one round) rings seldom. A time that
# was set waits no longer than a chat that needs them.
AI_CROWD: Final = timedelta(minutes=15)
AI_PAUSE: Final = timedelta(minutes=10)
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


Did = Literal["start", "set"]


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
    # What the AI did by itself ("start" or "set"); None: the chat needs a person.
    did: Did | None = None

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
            # For an iPhone, which shows the push's own plain words.
            **({"ai": self.did} if self.did else {}),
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


def told(config: Mapping[str, Any], part: str = "leads") -> dict[str, dict[str, Any]]:
    """Each chat's last notice, by ``key_of``: {"message", "at", "people", "heard", ...}.
    ``part`` "ai": what the AI did there, with "did", "since", "said" and "passed" too."""
    raw = config.get(KEY)
    leads = raw.get(part) if isinstance(raw, Mapping) else None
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


def _is_news(entry: Mapping[str, Any], now: datetime) -> bool:
    """What the AI did here may still be told to somebody."""
    at = _when(entry.get("at"))
    if at is None or entry.get("passed"):
        return False
    return now - at <= (HELD_FOR if entry.get("held") else AI_NEWS_FOR)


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
        select(LeadDeskSettings.tenant_id, LeadDeskSettings.config[KEY]).where(
            LeadDeskSettings.config[KEY]["leads"].as_string().is_not(None)
        )
    )
    for tenant_id, ledger in kept.tuples():
        config = {KEY: ledger}
        waits = [key for key, entry in told(config).items() if _open(entry, now)]
        waits += [key for key, entry in told(config, "ai").items() if _is_news(entry, now)]
        found[tenant_id].update(UUID(key.split(":")[0]) for key in waits)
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


# ----- what the AI did by itself --------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class _News:
    did: Did
    id: str  # of the conversation or of the time that was set: each is told once
    said: UUID  # the message the AI answered
    since: datetime  # who opened the chat after this knows it already
    at: datetime  # when the AI answered


# The newest answer of the AI in each chat, when the conversation it belongs to began (their
# first message after a day of silence) and when the AI first answered in it.
_THEIRS: Final = """
      SELECT a.lead_id, a.channel, x.id,
             CASE WHEN x.created_at - x.meta_time > interval '1 day' THEN x.meta_time
                  ELSE x.created_at END AS at
      FROM answers a {join}
      WHERE x.direction = 'in' AND x.kind NOT IN ('reaction', 'comment') AND {counts}
"""
_THEIRS_HERE: Final = _THEIRS.format(
    join="JOIN lead_desk_whatsapp_messages o ON a.channel = 'whatsapp' AND o.id = a.message_id"
    " JOIN lead_desk_whatsapp_messages x ON x.tenant_id = :tenant AND (x.lead_id = a.lead_id"
    " OR (x.number_id = o.number_id AND x.wa_id = o.wa_id))",
    counts=counts.came("x"),
)
_THEIRS_SOCIAL: Final = _THEIRS.format(
    join="JOIN lead_desk_social_messages x ON x.tenant_id = :tenant"
    " AND x.lead_id = a.lead_id AND x.channel = a.channel",
    counts="TRUE",
)
_ANSWERS: Final = f"""
    WITH sent AS (
      SELECT lead_id, channel, message_id, settled_at FROM lead_desk_ai_replies
      WHERE tenant_id = :tenant AND lead_id = ANY(:leads) AND mode = 'auto' AND outcome = 'sent'
        AND message_id IS NOT NULL AND settled_at IS NOT NULL
    ),
    answers AS (
      SELECT DISTINCT ON (lead_id, channel) * FROM sent
      WHERE settled_at > :since AND settled_at <= :now
      ORDER BY lead_id, channel, settled_at DESC
    ),
    theirs AS ({_THEIRS_HERE} UNION ALL {_THEIRS_SOCIAL}),
    gaps AS (
      SELECT *, at - LAG(at) OVER (PARTITION BY lead_id, channel ORDER BY at, id) AS gap
      FROM theirs
    ),
    began AS (
      SELECT DISTINCT ON (lead_id, channel) lead_id, channel, at FROM gaps
      WHERE gap IS NULL OR gap >= :silence ORDER BY lead_id, channel, at DESC
    )
    SELECT a.lead_id, a.channel, a.message_id, a.settled_at, b.at AS began,
           (SELECT MIN(s.settled_at) FROM sent s WHERE s.lead_id = a.lead_id
              AND s.channel = a.channel AND s.settled_at >= b.at) AS first_at
    FROM answers a JOIN began b ON b.lead_id = a.lead_id AND b.channel = a.channel
"""  # noqa: S608 - names from here and counts.py, nothing from outside


async def _ai_news(
    db: AsyncSession, tenant_id: UUID, leads: Collection[UUID], now: datetime
) -> dict[brain.Chat, _News]:
    """The chats in which the AI set a time, or answered a new conversation, just now."""
    from ac_platform.lead_desk.ai_replies import booking, brain

    if not leads:
        return {}
    since = now - WINDOW
    found: dict[brain.Chat, _News] = {}
    rows = await db.execute(
        text(_ANSWERS),
        {
            "tenant": tenant_id,
            "leads": list(leads),
            "since": since,
            "now": now,
            "silence": brain.SILENCE,
        },
    )
    answered: dict[brain.Chat, UUID] = {}
    for row in rows.all():
        chat = (row.lead_id, row.channel)
        answered[chat] = row.message_id
        if row.first_at is not None and row.first_at > since:
            found[chat] = _News(
                "start", row.began.isoformat(), row.message_id, row.began, row.first_at
            )
    if not answered:
        return {}
    times = await db.execute(
        select(LeadEvent.lead_id, LeadEvent.data["channel"].as_string(), LeadEvent)
        .where(
            LeadEvent.tenant_id == tenant_id,
            LeadEvent.lead_id.in_(list({lead_id for lead_id, _ in answered})),
            LeadEvent.kind == brain.LINE,
            LeadEvent.data[booking.STEP].as_string() == booking.SET,
            LeadEvent.created_at > since,
        )
        .order_by(LeadEvent.created_at)
    )
    for lead_id, channel, event in times.tuples():
        if lead_id is not None and (lead_id, channel) in answered:
            chat = (lead_id, channel)
            at = event.created_at
            found[chat] = _News("set", str(event.id), answered[chat], at, at)
    return found


def _is_known(known: Mapping[str, Any], one: _News) -> bool:
    """This is noted already. The start of another conversation is not, also while the last one
    is still kept; but a time that waits to be told goes before it."""
    if known.get("message") == one.id:
        return True
    if one.did == "set":
        return False
    if known.get("did") == "set" and known.get("held") and not known.get("passed"):
        return True
    from ac_platform.lead_desk.ai_replies import brain

    since = _when(known.get("since"))
    return since is not None and one.since - since < brain.SILENCE / 2


def _noted(
    was: Mapping[str, dict[str, Any]],
    news: Mapping[brain.Chat, _News],
    before: Mapping[str, dict[str, Any]],
    leads: Mapping[UUID, Lead],
    now: datetime,
) -> dict[str, dict[str, Any]]:
    """The ledger of what the AI did, with what is new in it."""
    out = dict(was)
    for chat, one in news.items():
        key = key_of(*chat)
        known = was.get(key)
        if known is not None and _is_known(known, one):
            continue
        rang = [_rang(known, UUID(person)) for person in (known or {}).get("heard") or {}]
        if any(at is not None and now - at < AGAIN_AFTER for at in rang):
            continue  # their phone rang for this chat a moment ago: at the next look
        # Who heard of this conversation as one that needs them knows of it.
        knows = {
            person: {"at": mine["at"], "rings": 1, "seen": True}
            for person, mine in ((before.get(key) or {}).get("heard") or {}).items()
            if (_when(mine.get("at")) or one.since) > one.since
        }
        made_it = leads[chat[0]].created_at >= one.since - NEW_LEAD
        out[key] = {
            "did": one.did,
            "message": one.id,
            "said": str(one.said),
            "since": one.since.isoformat(),
            "stood": one.at.isoformat(),
            "at": now.isoformat(),
            "people": [],
            "heard": knows,
            **({"passed": True} if one.did == "start" and made_it else {}),
        }
    return out


async def _message(
    db: AsyncSession, channel: str, message_id: object
) -> tuple[str | None, str | None]:
    """The words and the kind of one message of theirs; nothing once they took it back."""
    table: Any = LeadWhatsAppMessage if channel == "whatsapp" else LeadSocialMessage
    try:
        found = await db.get(table, UUID(str(message_id)))
    except ValueError:
        return None, None
    if found is None or (channel == "whatsapp" and (found.media or {}).get("deleted")):
        return None, None
    return found.body, found.kind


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


def _rang(entry: Mapping[str, Any] | None, person_id: UUID) -> datetime | None:
    """When this person's phone last rang for this."""
    raw = (entry or {}).get("heard")
    mine = raw.get(str(person_id)) if isinstance(raw, Mapping) else None
    if not isinstance(mine, Mapping) or mine.get("line") is True or mine.get("seen") is True:
        return None
    return _when(mine.get("at"))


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
    ai_was = {key: entry for key, entry in told(config, "ai").items() if _open(entry, now)}
    ai_did = _noted(ai_was, await _ai_news(db, tenant_id, leads, now), before, leads, now)
    news = {chat: ai_did[key] for chat in turns if (key := key_of(*chat)) in ai_did}
    for chat, entry in news.items():
        turn = turns[chat]
        if chat in open_ or turn.who == "person" or turn.why == "opt_out":
            # It needs a person, or has one, or they want no more: that is what counts now.
            ai_did[key_of(*chat)] = {**entry, "passed": True}
    news = {chat: ai_did[key_of(*chat)] for chat in news if _is_news(ai_did[key_of(*chat)], now)}
    if open_ or news:
        team = await _team(db, tenant_id)
        signs = here.read(config)
        looks = await _looks(db, tenant_id, {lead for lead, _ in (*open_, *news)}, now - HELD_FOR)
        _, settled = await _drafts(db, open_.values())
        hours = work_hours.parse(config)
        at_work = work_hours.inside(hours, now)
        ai = rules.read(config)
        suggests = ai.mode == "suggest" and ai.has_profile
        if suggests:
            suggests = bool((await admin_settings.read(db))[0]["enabled"])
        due: dict[UUID, list[_Due]] = defaultdict(list)
        overnight: list[tuple[dict[str, Any], UUID]] = []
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
            first = _first(lead, team)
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
                if not purposes.may_open(
                    config,
                    lead.pipeline_key,
                    manages=team[person_id].manager,
                    person_id=person_id,
                ):
                    continue
                if not notify_prefs.allows(config, person_id, "chats", now):
                    if not at_work and not opened:
                        overnight.append((entry, person_id))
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
                rang = _rang(ai_did.get(key), person_id)
                if rang is not None and now - rang < AGAIN_AFTER and not urgent:
                    continue  # their phone just said that the AI answers here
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
        for chat, entry in news.items():
            lead_id, channel = chat
            key = key_of(*chat)
            lead = leads[lead_id]
            said, _ = await _message(db, channel, entry.get("said"))
            # It asks nothing of anybody: a meeting later today is no reason to wake them.
            urgent = intent.urgent(said) or _meets_soon(lead, now)
            since = _when(entry.get("since")) or now
            stood = _when(entry.get("stood")) or now
            entry = ai_did[key] = dict(entry)
            later = False
            for person_id in _first(lead, team):
                if entry.get("did") == "start" and _just_got(config, lead, person_id, since):
                    continue
                if not at_work:
                    overnight.append((entry, person_id))
                if not notify_prefs.allows(config, person_id, "ai_chats", now):
                    continue
                sign = signs.get(person_id)
                look = looks.get(chat, {}).get(person_id)
                ears = Ears(
                    looking=here.looks_at(sign, lead_id, channel, now),
                    in_front=here.in_front(sign, now),
                    on_call=here.on_call(sign, now),
                    phone=bool(team[person_id].tokens),
                )
                if ears.looking or (look is not None and look[0] >= since):
                    if not _knows(entry, person_id):
                        entry["heard"] = {
                            **entry["heard"],
                            str(person_id): {"at": now.isoformat(), "rings": 1, "seen": True},
                        }
                    continue
                if now - stood < STANDS or (not at_work and not urgent):
                    continue
                if not ears.phone and not ears.in_front:
                    continue
                later = later or ears.on_call
                if rings_now(
                    entry,
                    person_id,
                    ears,
                    message_id=str(entry.get("message")),
                    message_at=stood,
                    now=now,
                    most=1,
                )[0]:
                    due[person_id].append(
                        _Due(
                            arrived=stood,
                            chat=chat,
                            message_id=str(entry.get("message")),
                            count=1,
                            late=False,
                            held=bool(entry.get("held")),
                            urgent=urgent,
                            phone=on_the_phone(entry, person_id, ears, now=now),
                            did=entry.get("did"),
                        )
                    )
                    later = True
            if not later:
                entry.pop("held", None)
        for person_id, chats in due.items():
            out += _tell(tenant_id, person_id, team[person_id].tokens, chats, kept, ai_did, now)
        for entry, person_id in overnight:
            # Whoever did not hear it by now, also for their own quiet, hears it in the morning.
            if _still_to_hear(entry, person_id):
                entry["held"] = True
    signs_kept = here.swept(config, now)
    if kept == before and ai_did == ai_was and signs_kept is None:
        return out
    # One that wrote just now is never forgotten: it would ring as new at every look.
    just_now = {
        key_of(*chat)
        for chat, turn in turns.items()
        if turn.newest_id is not None and facts[chat].about(turn)[-1].arrived > now - WINDOW
    }
    await _keep(db, tenant_id, kept, ai_did, now, always=just_now)
    return out


def _first(lead: Lead, team: Mapping[UUID, _Person]) -> list[UUID]:
    """The lead's seller; the owners and admins for one nobody has, or whose seller left."""
    seller = lead.owner_person_id
    if seller is not None and seller in team:
        return [seller]
    return [who for who, person in team.items() if person.manager]


def _just_got(config: Mapping[str, Any], lead: Lead, person_id: UUID, since: datetime) -> bool:
    """The lead was given to them in this very conversation: that alert says it."""
    given = lead.alerted_assigned_at
    return (
        person_id == lead.owner_person_id
        and given is not None
        and given >= since - NEW_LEAD
        and notify_prefs.read(config, person_id).on["new_enquiry"]
    )


def _still_to_hear(entry: Mapping[str, Any], person_id: UUID) -> bool:
    return heard(entry, person_id)[0] is None or _only_in_line(entry, person_id)


def _knows(entry: Mapping[str, Any], person_id: UUID) -> bool:
    """They saw it in the chat itself."""
    mine = (entry.get("heard") or {}).get(str(person_id))
    return isinstance(mine, Mapping) and mine.get("seen") is True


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
    did: Did | None = None  # what the AI did; None: the chat needs a person


def _tell(
    tenant_id: UUID,
    person_id: UUID,
    tokens: list[str],
    chats: list[_Due],
    kept: dict[str, dict[str, Any]],
    ai_did: dict[str, dict[str, Any]],
    now: datetime,
) -> list[ChatAlert]:
    """What one person hears in this pass, noted in ``kept`` and ``ai_did``: a notice per chat,
    or a single one for all of them when they are many or waited for the day to begin. What the
    AI did never makes a chat that needs them wait: it joins that notice, or comes after it."""
    me = str(person_id)
    out: list[ChatAlert] = []

    def note(one: _Due, **more: int) -> None:
        entry = (ai_did if one.did else kept)[key_of(*one.chat)]
        entry.pop("held", None)
        entry["heard"] = {
            **(entry.get("heard") or {}),
            me: {
                "at": now.isoformat(),
                "rings": one.count,
                **({"late": True} if one.late else {}),
                **({} if one.phone else {"line": True}),
                **{name: count for name, count in more.items() if count},
            },
        }
        entry["message"] = one.message_id
        entry["at"] = now.isoformat()
        entry["people"] = sorted({me, *(entry.get("people") or ())})

    def ring(one: _Due) -> None:
        lead_id, channel = one.chat
        out.append(ChatAlert(tenant_id, person_id, lead_id, tokens, channel, one.did))

    def lately(within: timedelta, *ledgers: Mapping[str, dict[str, Any]]) -> list[datetime]:
        rang = (_rang(entry, person_id) for ledger in ledgers for entry in ledger.values())
        return [at for at in rang if at is not None and now - at < within]

    heard_of, both = lately(CROWD, kept), lately(AI_CROWD, kept, ai_did)
    ringing = [one for one in chats if one.phone and one.did is None]
    crowd = len(ringing) + len(heard_of) > AT_ONCE
    if crowd and heard_of and now - max(heard_of) < CROWD_PAUSE:
        # They just heard of others: these come together, in a moment.
        ringing = [one for one in ringing if one.urgent]
    together = [one for one in ringing if crowd or one.held]
    if len(together) < 2:
        together = []

    ai = [one for one in chats if one.phone and one.did is not None]
    ai_crowd = len(ringing) + len(ai) + len(both) > AT_ONCE
    joined = [one for one in ai if ai_crowd or one.held]
    if not ringing:
        pause = CROWD_PAUSE if any(one.did == "set" for one in ai) else AI_PAUSE
        if ai_crowd and both and now - max(both) < pause:
            ai = [one for one in ai if one.urgent]
        joined = [one for one in ai if one in joined]
        if len(joined) < 2:
            joined = []

    # The newest is the one that is named, and what is urgent before all others.
    named = max(together, key=lambda one: (one.urgent, one.arrived), default=None)
    carries = named or max(ringing, key=lambda one: (one.urgent, one.arrived), default=None)
    ai_named = max(joined, key=lambda one: (one.did == "set", one.arrived), default=None)
    for one in chats:
        if not one.phone:
            note(one)
        elif one.did is None and one in ringing:
            note(
                one,
                more=len(together) - 1 if one is named else 0,
                ai=len(joined) if one is carries else 0,
            )
            if one is named or one not in together:
                ring(one)
        elif one.did is not None and one in ai:
            first = one is ai_named and carries is None
            note(one, more=len(joined) - 1 if first else 0)
            if first or one not in joined:
                ring(one)
    return out


async def _keep(
    db: AsyncSession,
    tenant_id: UUID,
    kept: dict[str, dict[str, Any]],
    ai_did: dict[str, dict[str, Any]],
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
    ledger = {"leads": _newest(kept, always)}
    if ai_did:
        just_told = {key for key, one in ai_did.items() if now - (_when(one["at"]) or now) < WINDOW}
        ledger["ai"] = _newest(ai_did, just_told)
    config = {**(row.config or {}), KEY: ledger}
    signs = here.swept(config, now)
    if signs is not None:
        config[here.KEY] = signs
    row.config = config
    await db.flush()


def _newest(
    entries: Mapping[str, dict[str, Any]], always: Collection[str]
) -> dict[str, dict[str, Any]]:
    newest = sorted(entries.items(), key=lambda item: str(item[1].get("at")))
    return {
        key: entry
        for place, (key, entry) in enumerate(newest, start=KEEP - len(newest))
        if place >= 0 or key in always
    }


async def _meets_today(db: AsyncSession, lead: Lead, now: datetime) -> bool:
    """A follow-up or a visit with them is planned for today, or in the next hours. Before six
    in the morning only the latter wakes anybody."""
    at = lead.next_action_at
    if at is None or at <= now:
        return False
    local = now.astimezone(work_hours.IST)
    same_day = at.astimezone(work_hours.IST).date() == local.date()
    return _meets_soon(lead, now) or (same_day and local.hour >= DAY_BEGINS)


def _meets_soon(lead: Lead, now: datetime) -> bool:
    at = lead.next_action_at
    return at is not None and timedelta(0) < at - now <= MEETS_SOON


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


# What the AI set, in the line that says so.
_SET: Final[dict[str, str]] = {
    "visit": "a visit",
    "survey": "a visit at their place",
    "demo": "a demo",
    "call": "a call",
}
AI_ANSWERS: Final = "AI is answering"


async def _ai_note(db: AsyncSession, entry: Mapping[str, Any]) -> str:
    """What the AI did: "AI set a visit on Sunday 27 Dec, 11:00 am"."""
    from ac_platform.lead_desk.ai_replies import closing

    if entry.get("did") != "set":
        return AI_ANSWERS
    line = await db.get(LeadEvent, UUID(str(entry.get("message"))))
    step = closing.load({**line.data, "does": "book"}) if line is not None else None
    if step is None:
        return "AI set a time with them"
    return f"AI set {_SET[step.what]} on {closing.spoken(step.times[0], 'en')}"


async def _ai_alert(
    desk: LeadDesk, lead: Lead, channel: str, entry: Mapping[str, Any], now: datetime
) -> InApp | None:
    """The line about what the AI did here; None once the chat needs a person, or has one."""
    from ac_platform.lead_desk.ai_replies import gate

    turn = await gate.turn(desk.db, lead, channel, now)
    if turn.state in ("person", "waiting_for_person") or turn.who == "person":
        return None
    key = key_of(lead.id, channel)
    return InApp(
        key=key,
        lead_id=lead.id,
        channel=channel,
        name=await _names(desk.db, lead),
        said=_said(*await _message(desk.db, channel, entry.get("said"))),
        note=await _ai_note(desk.db, entry),
        mark=f"{key}:ai:{entry.get('message')}",
    )


async def in_app(desk: LeadDesk, config: Mapping[str, Any], now: datetime) -> list[InApp]:
    """The chats this person was told of and that still wait, the newest notice first, then for
    five minutes those the AI answers; at most three, as the line on top shows one and how many
    more."""
    me = desk.viewer.person_id

    def mine(part: str, for_: timedelta) -> list[tuple[str, dict[str, Any]]]:
        found = [
            (at, key, entry)
            for key, entry in told(config, part).items()
            if (at := heard(entry, me)[0]) is not None
            and now - at <= for_
            and not _knows(entry, me)
        ]
        found.sort(key=lambda item: item[0], reverse=True)
        return [(key, entry) for _, key, entry in found]

    needs, ai_did = mine("leads", WORDS_FOR), mine("ai", SECOND)
    out: list[InApp] = []
    for place, (key, entry) in enumerate([*needs[:3], *ai_did[:3]]):
        lead_id, _, channel = key.partition(":")
        lead = await desk.db.get(Lead, UUID(lead_id))
        if lead is None or lead.tenant_id != desk.tenant_id or lead.binned_at is not None:
            continue
        if not desk.viewer.can_manage and (
            lead.owner_person_id != desk.viewer.person_id or not await desk.may_open(lead)
        ):
            continue  # it went to somebody else since
        if place < len(needs[:3]):
            alert = await _alert(desk, lead, channel or "whatsapp", entry, now)
        else:
            alert = await _ai_line(desk, lead, channel or "whatsapp", entry, now)
        if alert is not None and all(alert.key != other.key for other in out):
            out.append(alert)
    return out[:3]


async def _ai_line(
    desk: LeadDesk, lead: Lead, channel: str, entry: Mapping[str, Any], now: datetime
) -> InApp | None:
    """``_ai_alert`` for the open app: gone once this person opened the chat, on any screen."""
    since = _when(entry.get("since")) or now
    looks = await _looks(desk.db, desk.tenant_id, [lead.id], since)
    if desk.viewer.person_id in looks.get((lead.id, channel), {}):
        return None
    return await _ai_alert(desk, lead, channel, entry, now)


async def words(desk: LeadDesk, lead_id: UUID, *, now: datetime | None = None) -> AlertText | None:
    """What the alert just sent to this person says; None when another alert for this lead
    came after it, or none went."""
    from ac_platform.lead_desk import commitment_push, report_push

    now = now or desk.now
    _, config = await desk.settings()
    me = str(desk.viewer.person_id)
    found: list[tuple[datetime, bool, str, dict[str, Any]]] = []
    for part in ("ai", "leads"):
        ledger = told(config, part)
        for channel in CHANNELS:
            entry = ledger.get(key_of(lead_id, channel))
            at, _ = heard(entry, desk.viewer.person_id)
            if entry is None or at is None or _knows(entry, desk.viewer.person_id):
                continue
            if timedelta(0) <= now - at <= WORDS_FOR:
                found.append((at, part == "leads", channel, entry))
    if not found:
        return None
    at, needs, channel, entry = max(found, key=lambda item: item[:2])
    lead = await desk.db.scalar(
        select(Lead).where(Lead.tenant_id == desk.tenant_id, Lead.id == lead_id)
    )
    if lead is None:
        return None
    if not desk.viewer.can_manage and (
        lead.owner_person_id != desk.viewer.person_id or not await desk.may_open(lead)
    ):
        return None  # it went to somebody else since
    calls = (
        await report_push.latest_words(desk, lead_id, now=now),
        await commitment_push.latest_words(desk, lead_id, now=now),
    )
    later = [lead.alerted_due_at, lead.alerted_assigned_at, *(one[0] for one in calls if one)]
    if any(moment is not None and moment > at for moment in later):
        return None
    alert = None if needs else await _ai_alert(desk, lead, channel, entry, now)
    if alert is None:
        # Also what the AI answered and a person has to go on with by now.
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
    more, with_ai = (entry["heard"][me].get(name) for name in ("more", "ai"))
    title = alert.name or "New message"
    if isinstance(more, int) and more > 0:
        title = f"{title} and {more} more" + (" wait for you" if needs else "")
    parts = [f"“{alert.said}”", alert.note]
    if isinstance(with_ai, int) and with_ai > 0:
        parts.append(f"AI is answering {with_ai} more")
    return AlertText(
        title=title,
        body=" · ".join(part for part in parts if part),
        lead_id=lead.id,
        url=url(lead.id, channel),
    )
