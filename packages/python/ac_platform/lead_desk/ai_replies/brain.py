"""Whose turn a chat is: the one answer that the list, the chat, the bell, the phone and the
AI's own runner all read.

``decide`` is the rule, without a database: ``ai`` (the AI answers what waits), ``person``
(somebody of the company has the chat), ``waiting_for_person`` (it waits and only a person can
answer) or ``quiet`` (nothing waits). ``read`` collects what the rule needs for many chats in a
handful of queries, whatever their number.

- Somebody who writes, on the app or on the phone's own WhatsApp, has the chat. "Take over",
  "Give back to AI", "Keep it with me" and "No reply needed" are lines of the lead's history.
- Looking takes nothing. While somebody types, records or picks a file the AI waits.
- Once the buyer writes again and nobody opens, types or answers for the company's own time,
  the AI answers again; never for what only a person may answer (``rules.for_a_person``).
- What waits is what came in after the last real answer. A first or after-hours text answers
  nothing, nor does a reaction, nor a message that surely never went. What is no message of
  theirs, or was taken back, waits for nobody (``whatsapp/counts.py``).
- A tap on an answer under a message of ours waits for a person: what it asks for is sent, not
  told in words.
- A message they changed after it was answered waits again, for a person only (``changed.py``).
- The AI sells. Somebody in a list that is not Sales (``purposes.py``) is answered by people, as
  where the AI is off.

Nothing is kept in memory: a restart or a second server changes nothing.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from typing import Any, Final, Literal
from uuid import UUID

from sqlalchemy import and_, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk import merging, outreach, purposes
from ac_platform.lead_desk.ai_replies import admin_settings, here, intent, rules
from ac_platform.lead_desk.chats.models import LeadChatRead
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadDeskSettings,
    LeadEvent,
    LeadSocialMessage,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.whatsapp import cloud, counts, not_leads
from ac_platform.tenancy.models import Membership

State = Literal["ai", "person", "waiting_for_person", "quiet"]
Who = Literal["ai", "person"]

# The history line that carries the turn (its words are the line's own note).
LINE: Final = "suggestion"
TURN: Final = "ai_turn"  # "person" or "ai", with the line's "channel"
KEEP: Final = "ai_keep"  # with TURN "person": the AI never comes back by itself
WHY: Final = "ai_why"  # with TURN "person": one of ``STAYS``, when what they wrote says so
DONE: Final = "chat_done"  # "No reply needed" for all that came in before the line
TALK: Final = "ai_talk"  # what they said about being written to: "not_interested" or "open"
# With TALK "not_interested": they may want no more messages, and nobody is sure. What is
# automatic rests until they write something else, a person answers or lifts it (``gate``). A
# server that doesn't know the mark reads a plain no. It holds the message's id.
RESTS: Final = "ai_rests"
# On the line of a teammate's answer that has to reach them before that ends: its message.
ANSWER: Final = "ai_answer"
# Such a chat waits for a person under this word.
MAY_STOP: Final = "may_stop"
# The reasons of a hand-over after such words: nothing is said to them, a person reads it.
DOUBTS: Final[tuple[str, ...]] = (MAY_STOP, "call_only")
FIXED: Final[tuple[str, ...]] = ("first_reply", "out_of_hours")
INTERRUPTED: Final = "interrupted"  # whatsapp.INTERRUPTED: it may well have arrived
# What went out to many people, or on a plan, answers nobody's question.
TO_MANY: Final[tuple[str, ...]] = ("drip", "broadcast")
# After this long without a word, their next message starts a new conversation.
SILENCE: Final = timedelta(hours=24)
# The AI answers a message this long by itself (service.AUTO_WITHIN).
FRESH: Final = timedelta(minutes=10)
CROSSED: Final = timedelta(seconds=50)
# What only a person may answer still waits for one when they say hello days later.
TOPIC_FOR: Final = timedelta(days=7)
# They said yes to what was read back to them: a person finishes the sale.
CLOSE: Final = "close"
# A chat stays with a person once one of these was said, until somebody gives it back.
STAYS: Final[tuple[str, ...]] = ("complaint", "human", CLOSE)
# An answer the AI gave that leaves something to a person: a time to confirm, or something it
# said somebody will do. The reason of a "sent" row.
OWES: Final[tuple[str, ...]] = ("time", "promise")
# They tapped an answer a person put under a message (``whatsapp/things.py``): what it asks for
# goes with one tap, and only a person's.
TAPPED: Final = "tapped"
# They only said thanks, or ok: nobody needs to answer (the reason of a "handoff" row).
THANKS: Final = "thanks"
# Only a person answers these, whatever the settings.
ONLY_A_PERSON: Final[tuple[str, ...]] = (
    *STAYS,
    "payment",
    "child",
    "private",
    "papers",
    "price",
    "no_number",
    "order",
    "form",
    "changed",
    TAPPED,
)

Chat = tuple[UUID, str]  # the lead and the channel


@dataclass(frozen=True, slots=True)
class Turn:
    """``who`` answers the next message, ``state`` says how things stand now."""

    who: Who
    why: str | None = None
    by: UUID | None = None
    state: State = "quiet"
    since: datetime | None = None
    # When the AI answers by itself again, while a person has the chat.
    back_at: datetime | None = None
    keep: bool = False
    # Somebody has a finger on the keys (or records, or picks a file) in this chat now.
    writing: UUID | None = None
    # What waits: the first and the newest message, and since when they wait.
    first_id: UUID | None = None
    newest_id: UUID | None = None
    waiting_since: datetime | None = None
    said: str | None = None
    kind: str | None = None
    count: int = 0
    # They may want no more messages: nothing automatic goes, and a person reads it first.
    rests: bool = False
    # They wrote so inside a longer message: only their yes or one tap lifts it (``gate``).
    firm: bool = False
    # When the line that holds it was made: a tap names the one that was on the screen.
    held: datetime | None = None
    # A teammate answered it, and that ends the hold once it has reached them.
    answered: bool = False

    @property
    def ai_may(self) -> bool:
        """The AI may write here by itself right now."""
        return self.who == "ai" and self.writing is None and self.why not in ONLY_A_PERSON


AI_TURN: Final = Turn("ai")


@dataclass(frozen=True, slots=True)
class Message:
    id: UUID
    at: datetime  # when they wrote it
    arrived: datetime  # when it reached us (its own date for an old one brought in later)
    text: str | None
    kind: str
    # Why only a person can answer it, whatever it says: WhatsApp hides their number, or it is
    # an order or a form's answers.
    person: str | None = None
    stop: bool = False  # a tap on a button that says stop, whatever words it shows
    again: datetime | None = None  # when other words came for it
    was: str | None = None  # the words from before that
    changed: bool = False  # the words from before were answered: it waits since ``again``
    tapped: bool = False  # a tap on an answer under a message of ours


@dataclass(frozen=True, slots=True)
class Row:
    """What the AI did with the newest message."""

    outcome: str
    reason: str | None
    created_at: datetime


@dataclass(frozen=True, slots=True)
class Owed:
    """The buyer was told that a person will write (or do something), and nobody has yet."""

    message: Message
    why: str
    at: datetime


@dataclass(slots=True)
class Facts:
    waiting: list[Message] = field(default_factory=list)  # since the last answer, oldest first
    # (when, who, why, by, keep): everything that ever said whose chat it is.
    holds: list[tuple[datetime, Who, str | None, UUID | None, bool]] = field(default_factory=list)
    done_at: datetime | None = None
    row: Row | None = None
    owed: Owed | None = None
    opened_at: datetime | None = None
    touched_at: datetime | None = None  # the last sign of somebody typing
    writing: UUID | None = None
    # They stand in Sales (``purposes``): only then may the AI answer them by itself.
    buys: bool = True
    rests: bool = False  # their newest word may be a wish for no more messages (``RESTS``)
    firm: bool = False  # and it is one that an ordinary message doesn't lift (``outreach.FIRM``)
    held: datetime | None = None  # when the line of either was made
    answered: bool = False  # a teammate's answer to it is on its way (``ANSWER``)
    stopped_at: datetime | None = None  # a plain stop of theirs stands on this channel since then

    def about(self, turn: Turn) -> Sequence[Message]:
        """The messages this turn is about; never empty while ``turn.newest_id`` is set."""
        if self.waiting:
            return self.waiting[-turn.count :]
        return [self.owed.message] if self.owed is not None else []


@dataclass(frozen=True, slots=True)
class Company:
    """How this company set the AI up, for one channel."""

    on: bool  # it answers by itself here
    back_in: timedelta = timedelta(minutes=5)
    back_out: timedelta = timedelta(minutes=1)
    hours: work_hours.WorkHours | None = None
    # Who works here now: a hold ends with the person's last day. None: not known, all do.
    people: frozenset[UUID] | None = None
    leads: bool = False  # it leads the whole chat, and reads a doubtful stop itself, twice

    def back(self, at: datetime) -> timedelta:
        return self.back_in if work_hours.inside(self.hours, at) else self.back_out


def _holder(facts: Facts, company: Company) -> tuple[datetime | None, Turn]:
    """Who has the chat by what was done, before any clock."""
    here_still = [
        hold
        for hold in facts.holds
        if hold[1] == "ai" or hold[3] is None or company.people is None or hold[3] in company.people
    ]
    # An AI answer that crossed with "Take over" gives nothing back: the soonest it comes back
    # by itself is a minute.
    people = [hold[0] for hold in here_still if hold[1] == "person"]
    here_still = [
        hold
        for hold in here_still
        if hold[1] == "person"
        or hold[2] == "given"
        or not any(hold[0] - CROSSED <= at <= hold[0] for at in people)
    ]
    if not here_still:
        return None, AI_TURN
    at, who, why, by, keep = max(here_still, key=lambda hold: hold[0])
    if who == "ai":
        return at, AI_TURN
    # A complaint stays with people after their answer too, until the chat is given back.
    given = max((h[0] for h in here_still if h[1] == "ai" and h[2] == "given"), default=None)
    stays = [h for h in here_still if h[2] in STAYS and (given is None or h[0] > given)]
    # "Keep it with me" holds as long, also once they have answered from there.
    kept = [h for h in here_still if h[4] and (given is None or h[0] > given)]
    if (stays and why not in STAYS) or kept:
        keep = True
    return at, Turn("person", why, by, keep=keep or why in STAYS)


def _conversation(waiting: Sequence[Message]) -> Sequence[Message]:
    """What waits since the last silence of a day: an old question nobody answered does not
    make today's hello ten days late."""
    start = 0
    for place in range(1, len(waiting)):
        if waiting[place].at - waiting[place - 1].at >= SILENCE:
            start = place
    return waiting[start:]


def _asks(message: Message) -> str:
    """What waits, in one word: a price, a time for a call, a visit or a demo, or an answer."""
    if message.text and intent.asks_price(message.text):
        return "price"
    return "time" if intent.wants_time(message.text) else "reply"


def _owing(holder: Turn, facts: Facts) -> Turn:
    """Nothing new came in; what somebody of the company still owes them stays in sight until a
    person writes, gives the chat back to the AI or marks it as done."""
    owed = facts.owed
    if owed is None or (facts.done_at is not None and facts.done_at >= owed.at):
        return holder
    if any(at > owed.at and why in ("wrote", "given") for at, _, why, _, _ in facts.holds):
        return holder
    return replace(
        holder,
        why=owed.why,
        state="waiting_for_person",
        first_id=owed.message.id,
        newest_id=owed.message.id,
        waiting_since=owed.message.at,
        said=owed.message.text,
        kind=owed.message.kind,
        count=1,
    )


def decide(facts: Facts, company: Company, now: datetime) -> Turn:
    if not facts.buys and company.on:
        company = replace(company, on=False)
    at, holder = _holder(facts, company)
    holder = replace(holder, since=at, writing=facts.writing, rests=facts.rests, firm=facts.firm)
    holder = replace(holder, held=facts.held, answered=facts.answered)
    waiting = [m for m in facts.waiting if facts.done_at is None or m.arrived > facts.done_at]
    if not waiting:
        return _owing(holder, facts)
    talk = _conversation(waiting)
    newest = talk[-1]
    turn = replace(
        holder,
        first_id=talk[0].id,
        newest_id=newest.id,
        waiting_since=talk[0].at,
        said=newest.text,
        kind=newest.kind,
        count=len(talk),
    )
    asked = [m for m in waiting if newest.arrived - m.arrived <= TOPIC_FOR]
    topics = (message.person or rules.for_a_person(message.text) for message in reversed(asked))
    topic = next((found for found in topics if found), None)
    if topic is None and any(m.changed and not rules.opt_out(m.text) for m in asked):
        topic = "changed"  # answered once already: the AI writes no second answer by itself
    if topic is None and company.on and any(m.tapped for m in asked):
        topic = TAPPED
    row = facts.row
    # Its line on the lead says so too, whatever words made it: nobody may write to them, so
    # nothing waits that somebody could answer.
    ended = facts.stopped_at is not None and facts.stopped_at >= newest.arrived
    # One that a clock puts before their yes is only firm: a person reads which of them counts.
    stopped = ended or (not facts.firm and (newest.stop or rules.opt_out(newest.text)))
    gone = row is not None and row.outcome == "opted_out"
    if gone and row is not None and row.reason == "call_only":
        topic, gone = topic or "human", False  # no messages, but somebody calls them
    if stopped or gone:
        return replace(turn, why="opt_out", state="quiet")
    if topic is not None:
        return replace(turn, why=topic, state="waiting_for_person")
    doubt = "call_only" if rules.call_only(newest.text) else MAY_STOP
    asks = doubt if facts.rests else _asks(newest)
    if turn.who == "person":
        if turn.keep or not company.on:
            kept = "keep" if turn.keep and not facts.rests else asks
            why = turn.why if turn.why in STAYS else kept
            return replace(turn, why=why, state="waiting_for_person")
        moments = (talk[0].arrived, at, facts.opened_at, facts.touched_at)
        base = max(moment for moment in moments if moment is not None)
        back_at = base + company.back(base)
        if facts.writing is not None or now < back_at:
            return replace(turn, state="person", back_at=back_at)
        turn = replace(turn, who="ai", why="back", by=None, since=back_at, back_at=back_at)
        # Nobody took it up in time. An answer the AI had put aside is asked for again.
        if row is None or (row.outcome, row.reason) == ("failed", "person_turn"):
            late = now > back_at + FRESH
            return replace(turn, state="waiting_for_person" if late else "ai")
    if not company.on:
        return replace(turn, why=asks, state="waiting_for_person")
    if row is None:
        if now - newest.arrived > FRESH + timedelta(minutes=1):
            return replace(turn, why="late", state="waiting_for_person")
    elif (row.outcome, row.reason) == ("handoff", THANKS):
        if all(intent.acknowledges(m.text) for m in talk):
            return replace(turn, why=THANKS, state="quiet")
        return replace(turn, why=asks, state="waiting_for_person")
    elif row.reason == MAY_STOP and not facts.rests:
        # A person lifted it since: what they asked for is what waits.
        return replace(turn, why=asks, state="waiting_for_person")
    elif row.outcome in ("handoff", "waiting", "paused"):
        return replace(turn, why=row.reason or "unsure", state="waiting_for_person")
    elif row.outcome == "sent":
        # It left and never arrived: the message waits as if nobody had answered.
        return replace(turn, why="failed", state="waiting_for_person")
    elif row.outcome == "failed" and row.reason not in ("superseded", "answered"):
        why = "late" if row.reason == "person_turn" else row.reason or "failed"
        return replace(turn, why=why, state="waiting_for_person")
    elif row.outcome == "failed" and now - row.created_at > FRESH:
        # Put aside for an answer that isn't there any more.
        return replace(turn, why="late", state="waiting_for_person")
    elif facts.firm:
        # Put aside for a stop that no answer follows, whichever message it stands in.
        return replace(turn, why=MAY_STOP, state="waiting_for_person")
    return replace(turn, state="ai", since=turn.since or talk[0].arrived)


# ----- reading it ----------------------------------------------------------------------------

# One shape for both message tables. An answer counts from when it left; a message of theirs
# from when it reached us, so that one Meta brings late still waits (an import keeps its date).
# The line that says "a person will write to you" answers nothing: it counts as a fixed text. So
# does the goodbye that went after a stop until 27 December 2026.
_MESSAGES = """
    SELECT {lead} AS lead_id, {channel} AS channel, x.id, x.direction, x.kind, x.body,
           {person} AS person, {tapped} AS tapped, {stop} AS stop, {again} AS again, {was} AS was,
           CASE WHEN x.id IN (SELECT id FROM told) THEN 'first_reply' ELSE x.auto END AS auto,
           x.sent_by_person_id AS by_id,
           (x.status <> 'failed' OR x.error_code = 'interrupted') AS went,
           COALESCE(x.meta_time, x.created_at) AS at,
           CASE WHEN x.direction = 'out' THEN LEAST(COALESCE(x.meta_time, x.created_at),
                                                    x.created_at)
                WHEN x.created_at - x.meta_time > interval '1 day' THEN x.meta_time
                ELSE x.created_at END AS arrived
    FROM {table} x {join}
    WHERE x.tenant_id = :tenant AND x.erased_at IS NULL
      AND x.kind NOT IN ('reaction', 'comment') AND {mine} AND {counts}
"""
_WHATSAPP = _MESSAGES.format(
    table="lead_desk_whatsapp_messages",
    channel="CAST('whatsapp' AS text)",
    lead="COALESCE(CASE WHEN x.lead_id = ANY(:leads) THEN x.lead_id END, b.lead_id)",
    join="LEFT JOIN unnest(CAST(:phones AS text[]), CAST(:owners AS uuid[])) AS b(wa_id, lead_id)"
    " ON b.wa_id = x.wa_id",
    mine="(x.lead_id = ANY(:leads) OR b.lead_id IS NOT NULL)",
    counts=f"(x.direction = 'out' OR {counts.asks('x')})",
    person="CASE WHEN LEFT(x.wa_id, 1) = '0' THEN 'no_number'"
    " WHEN x.media ->> 'aside' IN ('order', 'form') THEN x.media ->> 'aside' END",
    tapped=f"COALESCE(SPLIT_PART(x.media ->> '{cloud.CHOICE}', ':', 1) IN ('thing', 'say'), FALSE)",
    stop=f"(x.media ->> '{cloud.STOPPED}' IS NOT NULL)",
    again=counts.again("x"),
    was=f"x.media -> '{counts.AGAIN}' ->> 'of'",
)
_SOCIAL = _MESSAGES.format(
    table="lead_desk_social_messages",
    channel="CAST(x.channel AS text)",
    lead="x.lead_id",
    join="",
    mine="x.lead_id = ANY(:leads)",
    counts="TRUE",
    person="CAST(NULL AS text)",
    tapped="FALSE",
    stop="FALSE",
    again="CAST(NULL AS timestamptz)",
    was="CAST(NULL AS text)",
)
_READ = f"""
    WITH told AS (
      SELECT sent_message_id AS id FROM lead_desk_ai_replies
      WHERE tenant_id = :tenant AND lead_id = ANY(:leads) AND outcome IN ('handoff', 'opted_out')
        AND sent_message_id IS NOT NULL
    ),
    m AS MATERIALIZED ({_WHATSAPP} UNION ALL {_SOCIAL}),
    said AS (
      SELECT lead_id, channel,
        MAX(arrived) FILTER (WHERE went AND COALESCE(auto, '') NOT IN ('first_reply',
          'out_of_hours', 'comment_reply', 'drip', 'broadcast')) AS answered_at,
        MAX(arrived) FILTER (WHERE went AND auto IS NULL AND kind <> 'template') AS wrote_at,
        (array_agg(by_id ORDER BY arrived DESC)
          FILTER (WHERE went AND auto IS NULL AND kind <> 'template'))[1] AS wrote_by,
        MAX(arrived) FILTER (WHERE went AND auto = 'ai_reply') AS ai_at
      FROM m WHERE direction = 'out' GROUP BY lead_id, channel
    )
    SELECT c.lead_id, c.channel, s.answered_at, s.wrote_at, s.wrote_by, s.ai_at,
           m.id, m.kind, m.body, m.at, m.arrived, m.person, m.tapped, m.stop, m.again,
           m.was,
           (m.again IS NOT NULL AND m.arrived <= s.answered_at) AS changed
    FROM (SELECT DISTINCT lead_id, channel FROM m) c
    LEFT JOIN said s ON s.lead_id = c.lead_id AND s.channel = c.channel
    LEFT JOIN m ON m.lead_id = c.lead_id AND m.channel = c.channel AND m.direction = 'in'
      AND GREATEST(m.arrived, m.again) > COALESCE(s.answered_at, '-infinity'::timestamptz)
    ORDER BY m.arrived, m.at, m.id
"""  # noqa: S608 - the two statements above, nothing from outside


async def company(
    db: AsyncSession, tenant_id: UUID, config: Mapping[str, Any] | None = None
) -> dict[str, Company]:
    """The AI's set-up on each channel. ``config``: the workspace's settings, when at hand."""
    if config is None:
        config = (
            await db.scalar(
                select(LeadDeskSettings.config).where(LeadDeskSettings.tenant_id == tenant_id)
            )
        ) or {}
    admin, _ = await admin_settings.read(db)
    value = rules.read(config)
    people = frozenset(
        (
            await db.scalars(
                select(Membership.person_id).where(
                    Membership.tenant_id == tenant_id,
                    Membership.status == "active",
                    Membership.ended_at.is_(None),
                )
            )
        ).all()
    )
    on = bool(admin["enabled"]) and value.mode == "auto" and value.has_profile
    return {
        channel: Company(
            on=on and channel in value.channels,
            back_in=timedelta(minutes=value.back_in),
            back_out=timedelta(minutes=value.back_out),
            hours=work_hours.parse(config),
            people=people,
            leads=on and channel in value.channels and value.leads,
        )
        for channel in rules.CHANNELS
    }


async def read(
    db: AsyncSession,
    tenant_id: UUID,
    leads: Iterable[Lead],
    now: datetime,
    *,
    config: Mapping[str, Any] | None = None,
) -> dict[Chat, Turn]:
    """Every chat of these leads that has a message, and whose turn it is."""
    facts, companies = await collect(db, tenant_id, leads, now, config=config)
    return {
        chat: decide(found, companies[chat[1]], now)
        for chat, found in facts.items()
        if chat[1] in companies
    }


async def collect(
    db: AsyncSession,
    tenant_id: UUID,
    leads: Iterable[Lead],
    now: datetime,
    *,
    config: Mapping[str, Any] | None = None,
) -> tuple[dict[Chat, Facts], dict[str, Company]]:
    every = {lead.id: lead for lead in leads if lead.tenant_id == tenant_id}
    if config is None:
        config = (
            await db.scalar(
                select(LeadDeskSettings.config).where(LeadDeskSettings.tenant_id == tenant_id)
            )
        ) or {}
    companies = await company(db, tenant_id, config)
    if not every:
        return {}, companies
    ids = list(every)
    facts: dict[Chat, Facts] = defaultdict(Facts)
    listed = await not_leads.ignored(db, tenant_id)
    book = {
        wa: lead.id
        for lead in every.values()
        if (wa := cloud.wa_id(lead.phone)) and cloud.e164(wa) not in listed
    }
    rows = await db.execute(
        text(_READ),
        {
            "tenant": tenant_id,
            "leads": ids,
            "phones": list(book),
            "owners": list(book.values()),
        },
    )
    for row in rows.all():
        found = facts[(row.lead_id, row.channel)]
        if not found.holds:
            if row.wrote_at is not None:
                found.holds.append((row.wrote_at, "person", "wrote", row.wrote_by, False))
            if row.ai_at is not None:
                found.holds.append((row.ai_at, "ai", None, None, False))
        if row.id is not None:
            theirs = Message(row.id, row.at, row.arrived, row.body, row.kind, row.person, row.stop)
            found.waiting.append(
                replace(
                    theirs,
                    tapped=row.tapped,
                    again=row.again,
                    was=row.was,
                    changed=row.changed,
                )
            )
    await _lines(db, tenant_id, every, facts)
    for found in facts.values():
        _changed(found)
    await _replies(db, ids, facts)
    await _owed(db, tenant_id, ids, facts, now)
    await _marks(db, tenant_id, facts)
    signs = here.read(config)
    for (lead_id, channel), found in facts.items():
        found.buys = purposes.buys(config, every[lead_id])
        found.touched_at = here.touched(signs, lead_id, channel)
        found.writing = here.writing(signs, lead_id, channel, now)
    return facts, companies


def _changed(facts: Facts) -> None:
    """What they changed after an answer, or after "No reply needed", waits since then."""
    done = facts.done_at
    waiting = [
        replace(one, at=one.again, arrived=one.again, changed=True)
        if one.again is not None and (one.changed or (done is not None and one.arrived <= done))
        else one
        for one in facts.waiting
    ]
    if any(one.changed for one in waiting):
        facts.waiting = sorted(waiting, key=lambda one: (one.arrived, one.at, one.id))


Word = Literal["stop", "firm", "rests", "not_interested", "open"]


def spoken(data: Any) -> Word | None:
    """What a history line says about writing to them; None: nothing."""
    if not isinstance(data, Mapping):
        return None
    talk = data.get(TALK)
    if talk in ("not_interested", "open"):
        if talk == "open":
            return "open"
        return "rests" if data.get(RESTS) else "not_interested"
    stop: Word = "firm" if data.get(outreach.FIRM) else "stop"
    agreed = data.get(outreach.WHATSAPP_OPT_IN)
    if isinstance(agreed, bool):
        return "open" if agreed else stop
    channel = data.get(outreach.OPT_OUT)
    if isinstance(channel, str) and channel != "call":  # "don't call" is not "don't write"
        return stop if data.get("said", True) is not False else "open"
    return None


Said = tuple[Any, datetime]  # a line's data, and when it was made


def newest(lines: Iterable[Said]) -> tuple[Word | None, Mapping[str, Any], datetime | None]:
    """The word that stands, with its line, from these lines, the newest first. A stop inside a
    longer message gives way only to a plain one from before it, and a doubt to either of the
    same moment."""
    found: tuple[Word, Mapping[str, Any], datetime] | None = None
    for data, when in lines:
        if found is not None and found[0] == "rests" and when < found[2] - timedelta(seconds=1):
            break
        word = spoken(data)
        if word is None:
            continue
        if word == "stop" or found is None:
            found = (word, data, when)
            if word not in ("firm", "rests"):
                break
        elif found[0] == "rests" and word == "firm":
            found = (word, data, when)
        elif found[0] == "firm" and word not in ("firm", "rests"):
            break
    return found or (None, {}, None)


def stands(
    lines: Sequence[Said], channel: str | None = None
) -> tuple[Word | None, Mapping[str, Any], datetime | None]:
    """The same for one channel: a yes on another doesn't undo the stop they said here."""
    word, data, at = newest(lines)
    if channel is not None and word != "stop":
        firm = outreach.decided(lines).get(channel)
        if firm is False:
            return "stop", {}, at
        if firm and word != "firm":
            return "firm", {}, at
    return word, data, at


def _stopped_at(lines: Iterable[Said], channel: str) -> datetime | None:
    """Since when a plain stop said on this channel stands, from these lines, the newest first."""
    for data, at in outreach.still_said(lines):
        agreed = data.get(outreach.WHATSAPP_OPT_IN) if channel == "whatsapp" else None
        if data.get(outreach.OPT_OUT) == channel:
            agreed = data.get("said", True) is False
        if not isinstance(agreed, bool) or data.get(outreach.FIRM):
            continue
        return None if agreed or data.get("how") == outreach.STOPPED_OFFERS else at
    return None


async def _lines(
    db: AsyncSession, tenant_id: UUID, every: Mapping[UUID, Lead], facts: dict[Chat, Facts]
) -> None:
    whose = {lead_id: lead_id for lead_id in every}
    for lead in every.values():
        if lead.merged_into_id is not None:
            for other in await merging.spoken_on(db, lead.id):
                whose.setdefault(other, lead.id)
    lines = await db.execute(
        select(LeadEvent.lead_id, LeadEvent.data, LeadEvent.created_at, LeadEvent.actor_person_id)
        .where(
            LeadEvent.tenant_id == tenant_id,
            LeadEvent.lead_id.in_(list(whose)),
            or_(
                and_(
                    LeadEvent.kind == LINE,
                    or_(
                        *(LeadEvent.data[key].as_string().is_not(None) for key in (TURN, DONE)),
                        *(LeadEvent.data[key].as_string().is_not(None) for key in (TALK, ANSWER)),
                    ),
                ),
                and_(
                    LeadEvent.kind == "edited",
                    or_(
                        LeadEvent.data[outreach.WHATSAPP_OPT_IN].as_string().is_not(None),
                        LeadEvent.data[outreach.OPT_OUT].as_string().is_not(None),
                    ),
                ),
            ),
        )
        .order_by(LeadEvent.created_at)
    )
    words: dict[UUID, list[Said]] = defaultdict(list)
    answers: list[tuple[UUID, datetime, str]] = []
    for lead_id, data, at, by in lines.tuples():
        if lead_id is None:
            continue
        if data.get(ANSWER):
            answers.append((whose[lead_id], at, str(data[ANSWER])))
            continue
        words[whose[lead_id]].append((data, at))
        if data.get(TURN) is None and data.get(DONE) is None:
            continue
        channel = str(data.get("channel"))
        if channel not in rules.CHANNELS:
            continue
        found = facts[(whose[lead_id], channel)]
        if data.get(DONE):
            found.done_at = max(found.done_at or at, at)
        elif data.get(TURN) == "ai":
            found.holds.append((at, "ai", "given", by, False))
        else:
            why = data.get(WHY)
            why = str(why) if why in STAYS else "took_over"
            found.holds.append((at, "person", why, by, bool(data.get(KEEP))))
    for (lead_id, channel), found in facts.items():
        said = words.get(lead_id, [])[::-1]
        word, _, at = stands(said, channel)
        found.rests, found.firm = word in ("rests", "firm"), word == "firm"
        found.held = at if found.rests else None
        found.stopped_at = _stopped_at(said, channel) if word == "stop" else None
    await _on_their_way(db, answers, facts)


async def _on_their_way(
    db: AsyncSession, answers: Sequence[tuple[UUID, datetime, str]], facts: dict[Chat, Facts]
) -> None:
    """The holds that a teammate has answered. An answer that failed ends none."""
    holds = {
        lead_id: found.held
        for (lead_id, _), found in facts.items()
        if found.held is not None and not found.firm
    }
    since = {
        UUID(message_id): lead_id
        for lead_id, at, message_id in answers
        if lead_id in holds and at >= holds[lead_id]
    }
    if not since:
        return
    going: set[UUID] = set()
    for table in (LeadWhatsAppMessage, LeadSocialMessage):
        rows = await db.scalars(
            select(table.id).where(table.id.in_(list(since)), table.status != "failed")
        )
        going |= {since[message_id] for message_id in rows}
    for (lead_id, _), found in facts.items():
        found.answered = lead_id in going and found.rests and not found.firm


async def _replies(db: AsyncSession, ids: Sequence[UUID], facts: dict[Chat, Facts]) -> None:
    newest = {found.waiting[-1].id: chat for chat, found in facts.items() if found.waiting}
    rows = await db.execute(
        select(
            LeadAiReply.lead_id,
            LeadAiReply.channel,
            LeadAiReply.message_id,
            LeadAiReply.outcome,
            LeadAiReply.reason,
            LeadAiReply.created_at,
        ).where(
            LeadAiReply.lead_id.in_(ids),
            LeadAiReply.mode == "auto",
            or_(
                LeadAiReply.message_id.in_(list(newest)),
                and_(
                    LeadAiReply.outcome.in_(("handoff", "failed")),
                    LeadAiReply.reason.in_(STAYS),
                ),
            ),
        )
    )
    for lead_id, channel, message_id, outcome, reason, at in rows.tuples():
        if lead_id is None:
            continue
        found = facts.get((lead_id, channel))
        if found is None:
            continue
        if reason in STAYS and outcome in ("handoff", "failed"):
            found.holds.append((at, "person", reason, None, True))
        if message_id in newest:
            found.row = Row(outcome, reason, at)


_OWED = f"""
    SELECT DISTINCT ON (r.lead_id, r.channel) r.lead_id, r.channel, r.reason,
           COALESCE(r.settled_at, r.created_at) AS said_at, r.message_id AS id,
           COALESCE(w.kind, s.kind, 'text') AS kind, COALESCE(w.body, s.body) AS body,
           COALESCE(w.meta_time, s.meta_time, w.created_at, s.created_at, r.created_at) AS at,
           COALESCE(w.created_at, s.created_at, r.created_at) AS arrived
    FROM lead_desk_ai_replies r
    LEFT JOIN lead_desk_whatsapp_messages w ON r.channel = 'whatsapp' AND w.id = r.message_id
    LEFT JOIN lead_desk_social_messages s ON r.channel <> 'whatsapp' AND s.id = r.message_id
    WHERE r.tenant_id = :tenant AND r.lead_id = ANY(:leads) AND r.mode = 'auto'
      AND r.message_id IS NOT NULL AND r.created_at >= :since
      AND ((r.outcome = 'handoff' AND r.sent_message_id IS NOT NULL)
        OR (r.outcome = 'sent' AND r.reason IN ('time', 'promise')))
      AND (w.id IS NULL OR {counts.asks("w")})
    ORDER BY r.lead_id, r.channel, r.created_at DESC
"""  # noqa: S608 - names from counts.py, nothing from outside
OWED_FOR: Final = timedelta(days=14)


def told(lead_id: UUID) -> Any:
    """The messages to this lead that only say a person will write (or, until 27 December 2026,
    goodbye): they answer nothing."""
    return select(LeadAiReply.sent_message_id).where(
        LeadAiReply.lead_id == lead_id,
        LeadAiReply.outcome.in_(("handoff", "opted_out")),
        LeadAiReply.sent_message_id.is_not(None),
    )


async def _owed(
    db: AsyncSession,
    tenant_id: UUID,
    ids: Sequence[UUID],
    facts: dict[Chat, Facts],
    now: datetime,
) -> None:
    rows = await db.execute(
        text(_OWED), {"tenant": tenant_id, "leads": ids, "since": now - OWED_FOR}
    )
    for row in rows.all():
        found = facts.get((row.lead_id, row.channel))
        if found is not None:
            message = Message(row.id, row.at, row.arrived, row.body, row.kind)
            found.owed = Owed(message, row.reason or "unsure", row.said_at)


async def _marks(db: AsyncSession, tenant_id: UUID, facts: dict[Chat, Facts]) -> None:
    """When somebody last opened a chat in which something waits."""
    open_ = {chat: found for chat, found in facts.items() if found.waiting}
    if not open_:
        return
    oldest = min(found.waiting[0].arrived for found in open_.values())
    marks = await db.execute(
        select(LeadChatRead.lead_id, LeadChatRead.channel, LeadChatRead.created_at).where(
            LeadChatRead.tenant_id == tenant_id,
            LeadChatRead.lead_id.in_({lead_id for lead_id, _ in open_}),
            LeadChatRead.created_at >= oldest,
        )
    )
    for lead_id, channel, at in marks.tuples():
        found = open_.get((lead_id, channel))
        if found is not None and at >= found.waiting[0].arrived:
            found.opened_at = max(found.opened_at or at, at)


async def one(db: AsyncSession, lead: Lead, channel: str, now: datetime | None = None) -> Turn:
    """This chat's turn; a lead who never wrote there has an empty one."""
    now = now or datetime.now(UTC)
    facts, companies = await collect(db, lead.tenant_id, [lead], now)
    return decide(facts.get((lead.id, channel), Facts()), companies[channel], now)


async def with_a_person(db: AsyncSession, lead: Lead, channel: str, now: datetime) -> bool:
    """Somebody of the company was talking to them here in the last day: whatever they write
    now, nothing is handed over. What the message itself asks for doesn't count."""
    facts, companies = await collect(db, lead.tenant_id, [lead], now)
    found = facts.get((lead.id, channel))
    if found is None:
        return False
    own = replace(found, holds=[hold for hold in found.holds if hold[2] not in STAYS])
    at, holder = _holder(own, companies[channel])
    return holder.who == "person" and at is not None and now - at < SILENCE
