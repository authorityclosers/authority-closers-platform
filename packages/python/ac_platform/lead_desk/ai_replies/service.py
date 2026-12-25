"""AI replies: drafting for a seller, answering by itself, and handing to a person.

Each reply runs in steps so no database lock is held while the model thinks, and so
only the AI replies runner (``ai_replies.cli``, inside ``infisical run``) ever holds a
model key:

1. ``prepare`` (in a transaction): the organisation's settings, the lead, this
   channel's last messages, and whether Meta's 24-hour window is open.
2. The rules (``rules.before``, ``decide``) settle what needs no model: a stop or a
   hand-off. Everything else is queued (``lead_desk_ai_replies``, outcome "queued").
3. The runner asks the model Admin chose (``Model.complete``) within Admin's cap, then
   ``rules.after`` checks the draft, and ``apply`` writes the outcome, model, tokens and
   cost onto the row.
4. The API acts on it (``runner``): a suggestion is shown to the seller; an automatic
   reply goes through the channel's own send (``auto="ai_reply"``) unless someone
   answered meanwhile; a hand-off alerts the lead's seller.

A stop marks the person's no (so no template goes to them either) and nothing automatic
goes to them again on any channel; whose chat it is and how much may go is ``gate``'s to
say, and ``notices`` tells a person whatever can't go. AI replies never stop the
first-response clock: they are automatic.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta
from decimal import Decimal
from itertools import takewhile
from typing import Any, Final, Protocol
from uuid import UUID, uuid4

from sqlalchemy import and_, case, exists, func, or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk.ai_replies import (
    admin_settings,
    brain,
    gate,
    holding,
    intent,
    prompt,
    rules,
)
from ac_platform.lead_desk.models import (
    Lead,
    LeadAiReply,
    LeadDeskSettings,
    LeadSocialMessage,
    LeadWhatsAppMessage,
)
from ac_platform.lead_desk.social import graph as social_graph
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer
from ac_platform.lead_desk.whatsapp import cloud, counts
from ac_platform.lead_desk.whatsapp import inbox as whatsapp_inbox

log = logging.getLogger(__name__)

AUTO_WITHIN: Final[timedelta] = timedelta(minutes=10)
AUTO_BATCH: Final[int] = 20
HANDOFF_LOOK_BACK: Final[timedelta] = timedelta(days=2)
# Hand-overs only because time or budget ran out: news to nobody once a person has answered.
TOO_LATE: Final[tuple[tuple[str, str], ...]] = (("handoff", "late"), ("handoff", "budget"))


class ModelUnavailable(Exception):
    """The model couldn't answer (``reason``: "budget" or "failed"); ``completion``: what the
    asking cost all the same."""

    def __init__(self, reason: str, message: str, completion: Completion | None = None) -> None:
        super().__init__(message)
        self.reason = reason
        self.completion = completion


@dataclass(frozen=True, slots=True)
class Completion:
    text: str
    provider: str
    model: str
    input_tokens: int
    output_tokens: int
    cost_inr: Decimal | None
    usage_ref: str | None = None


class Model(Protocol):
    """The text model Admin chose (``registry.ProviderModel``)."""

    async def complete(self, *, tenant_id: UUID, system: str, user: str) -> Completion: ...


# ----- one conversation -----------------------------------------------------------------


@dataclass(slots=True)
class Prepared:
    tenant_id: UUID
    lead_id: UUID | None  # None: "Try it", a sample message with no lead
    lead_name: str
    owner_person_id: UUID | None
    channel: str
    account_id: UUID | None
    settings: rules.Settings
    turns: list[prompt.Turn] = field(default_factory=list)
    last_in_id: UUID | None = None
    last_in_text: str | None = None
    window_open: bool = False
    stopped: bool = False  # their last message is a tap on a button that says stop
    answered: bool = False  # something went to them after their last message
    auto: bool = False  # it would go by itself, with nobody reading it first


async def _settings(db: AsyncSession, tenant_id: UUID) -> rules.Settings:
    row = await db.get(LeadDeskSettings, tenant_id)
    return rules.read((row.config if row else None) or {})


async def prepare(
    db: AsyncSession,
    lead: Lead,
    channel: str,
    *,
    account_id: UUID | None = None,
    now: datetime,
) -> Prepared:
    """What the reply needs, read in one go."""
    settings = await _settings(db, lead.tenant_id)
    out = Prepared(
        tenant_id=lead.tenant_id,
        lead_id=lead.id,
        # A name from Meta lead ads never goes to an AI provider (the Leads app's review).
        lead_name="" if lead.source == "meta" else lead.name,
        owner_person_id=lead.owner_person_id,
        channel=channel,
        account_id=account_id,
        settings=settings,
    )
    if channel == "whatsapp":
        # A reaction neither asks nor answers anything.
        wa_query = select(LeadWhatsAppMessage).where(
            await whatsapp_inbox.lead_chat_filter(db, lead),
            LeadWhatsAppMessage.kind != "reaction",
            # Nor does an order, a form's answers or a message they took back.
            LeadWhatsAppMessage.media["aside"].as_string().is_(None),
            LeadWhatsAppMessage.media["deleted"].as_string().is_(None),
        )
        rows: Sequence[Any] = (
            await db.scalars(wa_query.order_by(*_newest(LeadWhatsAppMessage)).limit(20))
        ).all()
        kinds_ok = {"text", "button", "interactive"}
    else:
        query = select(LeadSocialMessage).where(
            LeadSocialMessage.tenant_id == lead.tenant_id,
            LeadSocialMessage.lead_id == lead.id,
            LeadSocialMessage.channel == channel,
            LeadSocialMessage.erased_at.is_(None),
            LeadSocialMessage.kind != "comment",
        )
        if account_id is not None:
            query = query.where(LeadSocialMessage.account_id == account_id)
        rows = (await db.scalars(query.order_by(*_newest(LeadSocialMessage)).limit(20))).all()
        kinds_ok = {"text", "postback"}
    ordered = list(reversed(rows))
    if channel == "whatsapp":
        ordered = await _changed_last(db, lead, ordered)
    for row in ordered:
        # Filled-in templates can carry lead-ads details (a first reply's name): left out.
        if row.body and row.kind != "template":
            by_hand = row.direction == "out" and row.auto is None
            out.turns.append(prompt.Turn(row.direction, row.body, person=by_hand))
    last_in = next((row for row in reversed(ordered) if row.direction == "in"), None)
    out.answered = _answered(ordered)
    if last_in is not None:
        at = last_in.meta_time or last_in.created_at
        out.last_in_id = last_in.id
        out.last_in_text = last_in.body if last_in.kind in kinds_ok else None
        out.stopped = channel == "whatsapp" and bool((last_in.media or {}).get(cloud.STOPPED))
        out.window_open = (
            cloud.window_open(at, now)
            if channel == "whatsapp"
            else social_graph.window_open(at, now)
        )
        if account_id is None and channel != "whatsapp":
            out.account_id = getattr(last_in, "account_id", None)
    return out


def _newest(table: Any) -> tuple[Any, ...]:
    """The newest first, as ``brain`` reads them: messages of one delivery came in together."""
    written = func.coalesce(table.meta_time, table.created_at)
    return table.created_at.desc(), written.desc(), table.id.desc()


async def _changed_last(db: AsyncSession, lead: Lead, ordered: list[Any]) -> list[Any]:
    """What they changed after it was answered stands behind that answer, as ``brain`` has it."""
    theirs = [row for row in ordered if row.direction == "in"]
    came = {row.id: at for row in theirs if (at := counts.again_at(row)) is not None}
    if not came:
        return ordered
    told = set((await db.scalars(brain.told(lead.id))).all())
    answers = [
        row.created_at
        for row in ordered
        if row.direction == "out"
        and _answers(row)
        and row.auto not in brain.FIXED
        and row.id not in told
    ]
    last = max(answers, default=None)
    if last is None:
        return ordered
    places = {
        row.id: came[row.id] if row.id in came and row.created_at <= last else row.created_at
        for row in ordered
    }
    return sorted(ordered, key=lambda row: places[row.id])


def _answers(message: Any) -> bool:
    """It went, and to them alone: what failed or went to many people answers nothing."""
    went = message.status != "failed" or message.error_code == brain.INTERRUPTED
    return went and message.auto not in brain.TO_MANY


def _answered(ordered: Sequence[Any]) -> bool:
    """Something went to them after their last message. A fixed text (the first reply, the
    after-hours text) answers the message it was sent for, not one that came in behind it."""
    last = next((i for i in reversed(range(len(ordered))) if ordered[i].direction == "in"), None)
    after = [row for row in ordered[0 if last is None else last + 1 :] if _answers(row)]
    if last is None or not after:
        return bool(after)
    if any(row.auto not in brain.FIXED for row in after):
        return True
    before = ordered[last - 1] if last else None
    behind = (
        before is not None
        and before.direction == "in"
        and before.created_at >= ordered[last].created_at - gate.FIXED_LOOK_BACK
    )
    return not behind


@dataclass(slots=True)
class Outcome:
    outcome: str  # queued, drafted, sent, handoff, opted_out, failed, paused, waiting
    reason: str | None = None
    draft: str | None = None
    completion: Completion | None = None
    notes: list[str] = field(default_factory=list)


def decide(ready: Prepared) -> Outcome | None:
    """What the rules settle without any model: a stop or a hand-off (None: ask it)."""
    decided = rules.before(ready.last_in_text, ready.settings, window_open=ready.window_open)
    if decided.stop or ready.stopped:
        return Outcome("opted_out", "opt_out")
    if not decided.go:
        return Outcome("handoff", decided.reason)
    if ready.auto and _repeated(ready):
        return Outcome("handoff", "repeated")
    return None


def _question_before(ready: Prepared) -> bool:
    """A hello came right behind a question nobody answered: the question gets the answer."""
    behind = takewhile(lambda turn: turn.direction == "in", reversed(ready.turns))
    return any(not gate.greeting(turn.text) for turn in list(behind)[1:])


def _repeated(ready: Prepared) -> bool:
    """The same words from them a third time: another machine, or an answer that didn't help."""
    said = [turn.text.strip().casefold() for turn in ready.turns if turn.direction == "in"]
    return len(said) >= 3 and len(set(said[-3:])) == 1


async def think(model: Model, ready: Prepared) -> Outcome:
    """The rules, then (only if they allow) the model, then the rules on its draft."""
    settled = decide(ready)
    if settled is not None:
        return settled
    welcome = rules.greeting_reply(
        ready.last_in_text or "", names=(ready.lead_name, ready.settings.business_name)
    )
    if welcome and not _question_before(ready):
        return Outcome("drafted", draft=welcome)
    system, user = prompt.build(
        ready.settings,
        channel=ready.channel,
        lead_name=ready.lead_name,
        turns=ready.turns,
    )

    def check(said: str) -> rules.After:
        answer = prompt.read_answer(said)
        return rules.after(
            answer.reply, ready.settings, model_handoff=answer.handoff, model_reason=answer.reason
        )

    # A model with two levels asks at most twice and checks each draft itself.
    levels = getattr(model, "checked_draft", None)
    try:
        if levels is not None:
            completion, checked = await levels(ready, system=system, user=user, check=check)
        else:
            completion = await model.complete(tenant_id=ready.tenant_id, system=system, user=user)
            checked = check(completion.text)
    except ModelUnavailable as error:
        outcome = "paused" if error.reason in ("budget", "off") else "failed"
        return Outcome(outcome, error.reason, completion=error.completion)
    if not checked.ok:
        return Outcome("handoff", checked.reason, completion=completion, notes=checked.notes)
    if ready.auto and (intent.asks_price(ready.last_in_text or "") or intent.money(checked.reply)):
        # No amount goes out by itself: a person sends it, with the draft ready.
        return Outcome("handoff", "price", draft=checked.reply, completion=completion)
    return Outcome("drafted", None, draft=checked.reply, completion=completion)


def company_used_up(ready: Prepared) -> Outcome:
    """This company's part of the cap is used: a person answers, or the suggestion pauses."""
    settled = decide(ready)
    if settled is not None:
        return settled
    return Outcome("handoff" if ready.auto else "paused", "budget")


def audit(
    ready: Prepared,
    result: Outcome,
    *,
    mode: str,
    now: datetime,
    by: UUID | None = None,
    sent_message_id: UUID | None = None,
) -> LeadAiReply:
    done = result.completion
    return LeadAiReply(
        id=uuid4(),
        tenant_id=ready.tenant_id,
        lead_id=ready.lead_id,
        channel=ready.channel,
        message_id=ready.last_in_id,
        mode=mode,
        outcome=result.outcome,
        reason=result.reason[:24] if result.reason else None,
        draft=(result.draft or None) if result.outcome in ("drafted", "sent", "handoff") else None,
        sent_message_id=sent_message_id,
        provider=done.provider[:64] if done else None,
        model=done.model[:128] if done else None,
        input_tokens=done.input_tokens if done else None,
        output_tokens=done.output_tokens if done else None,
        cost_inr=done.cost_inr if done else None,
        usage_ref=done.usage_ref[:64] if done and done.usage_ref else None,
        requested_by_person_id=by,
        created_at=now,
    )


FIELDS: Final[tuple[str, ...]] = (
    "outcome",
    "reason",
    "draft",
    "sent_message_id",
    "provider",
    "model",
    "input_tokens",
    "output_tokens",
    "cost_inr",
    "usage_ref",
)


def apply(row: LeadAiReply, ready: Prepared, result: Outcome, *, now: datetime) -> None:
    """Write an outcome onto a queued row (its id, mode and requester stay)."""
    final = audit(ready, result, mode=row.mode, now=now)
    for name in FIELDS:
        setattr(row, name, getattr(final, name))


COSTS: Final[tuple[str, ...]] = (
    "provider",
    "model",
    "input_tokens",
    "output_tokens",
    "cost_inr",
    "usage_ref",
)


def costs(row: LeadAiReply, ready: Prepared, result: Outcome, *, now: datetime) -> None:
    """Only what an answer cost, on a row that keeps its outcome."""
    final = audit(ready, result, mode=row.mode, now=now)
    for name in COSTS:
        setattr(row, name, getattr(final, name))


def in_all(row: LeadAiReply, result: Outcome) -> Outcome:
    """The outcome with everything this row was asked for: an answer to words they changed
    since was paid for too."""
    if row.cost_inr is None and row.input_tokens is None:
        return result
    done = result.completion or Completion("", row.provider or "", row.model or "", 0, 0, None)
    known = [cost for cost in (row.cost_inr, done.cost_inr) if cost is not None]
    whole = replace(
        done,
        input_tokens=done.input_tokens + (row.input_tokens or 0),
        output_tokens=done.output_tokens + (row.output_tokens or 0),
        cost_inr=sum(known, Decimal(0)) if known else None,
        usage_ref=done.usage_ref or row.usage_ref,
    )
    return replace(result, completion=whole)


async def prepare_try(db: AsyncSession, tenant_id: UUID, channel: str, sample: str) -> Prepared:
    """ "Try it": the business's own sample message, as if a person had just sent it."""
    return Prepared(
        tenant_id=tenant_id,
        lead_id=None,
        lead_name="",
        owner_person_id=None,
        channel=channel,
        account_id=None,
        settings=await _settings(db, tenant_id),
        turns=[prompt.Turn("in", sample)],
        last_in_text=sample,
        window_open=True,
    )


async def prepare_row(db: AsyncSession, row: LeadAiReply, *, now: datetime) -> Prepared | None:
    """The reply a queued row asks for, read again (None: the lead has left)."""
    if row.mode == "try":
        if not row.sample:
            return None
        return await prepare_try(db, row.tenant_id, row.channel, row.sample)
    if row.lead_id is None:
        return None
    lead = await db.get(Lead, row.lead_id)
    if lead is None:
        return None
    account_id: UUID | None = None
    if row.channel != "whatsapp" and row.message_id is not None:
        message = await db.get(LeadSocialMessage, row.message_id)
        account_id = message.account_id if message is not None else None
    ready = await prepare(db, lead, row.channel, account_id=account_id, now=now)
    ready.auto = row.mode == "auto"
    return ready


def by_itself(row: LeadAiReply) -> bool:
    """Nobody asked for it: an automatic answer, or a draft prepared before anybody looked."""
    return row.mode == "auto" or (row.mode == "suggest" and row.requested_by_person_id is None)


def gone_by(row: LeadAiReply, ready: Prepared) -> str | None:
    """Why an answer nobody asked for must no longer go, or be paid for: answered meanwhile, or
    a newer message (which has its own row)."""
    if ready.answered:
        return "answered"
    if ready.last_in_id != row.message_id:
        return "superseded"
    return None


async def record_stop(desk: LeadDesk, lead: Lead, channel: str) -> None:
    """They said STOP: their recorded no, where every automatic message looks (``gate``)."""
    await gate.record_stop(desk, lead, channel, "They asked to stop (AI replies)")


async def drafted_before(
    db: AsyncSession, channel: str, message_id: UUID | None, *, but: UUID | None = None
) -> bool:
    """Somebody asked for a draft for this very message already and got one: now it is another
    one they want."""
    if message_id is None:
        return False
    query = select(LeadAiReply.id).where(
        LeadAiReply.channel == channel,
        LeadAiReply.message_id == message_id,
        LeadAiReply.mode == "suggest",
        LeadAiReply.requested_by_person_id.is_not(None),
        LeadAiReply.outcome == "drafted",
    )
    if but is not None:
        query = query.where(LeadAiReply.id != but)
    return bool(await db.scalar(select(query.exists())))


async def ready_draft(db: AsyncSession, ready: Prepared) -> Outcome | None:
    """The draft the AI already wrote for this very message and left to a person (a price,
    or one that waited too long): no need to ask again. The rules read it once more."""
    if ready.last_in_id is None:
        return None
    draft = await db.scalar(
        select(LeadAiReply.draft)
        .where(
            LeadAiReply.channel == ready.channel,
            LeadAiReply.message_id == ready.last_in_id,
            or_(
                and_(LeadAiReply.mode == "auto", LeadAiReply.outcome.in_(("handoff", "drafted"))),
                # Prepared by itself before anybody asked.
                and_(
                    LeadAiReply.mode == "suggest",
                    LeadAiReply.outcome == "drafted",
                    LeadAiReply.requested_by_person_id.is_(None),
                ),
            ),
            LeadAiReply.draft.is_not(None),
        )
        .order_by(LeadAiReply.created_at.desc())
        .limit(1)
    )
    if (
        draft is None
        or not rules.before(ready.last_in_text, ready.settings, window_open=ready.window_open).go
    ):
        return None
    checked = rules.after(draft, ready.settings, model_handoff=False, model_reason=None)
    return Outcome("drafted", draft=checked.reply) if checked.ok else None


# ----- suggest: a draft that is ready before anybody asks -----------------------------------

# Their last word is this old before a draft is written: five quick lines are one question.
BURST: Final[timedelta] = timedelta(seconds=25)
DRAFT_BATCH: Final[int] = 20
_TO_DRAFT = f"""
    SELECT * FROM (
    SELECT m.id, m.lead_id, m.channel, m.account_id, m.again,
           MAX(GREATEST(m.arrived, m.again)) OVER (PARTITION BY m.lead_id, m.channel) AS touched,
           ROW_NUMBER() OVER (PARTITION BY m.lead_id, m.channel ORDER BY m.arrived DESC,
                              m.written DESC, m.id DESC) AS place
    FROM (
      SELECT w.id, w.lead_id, CAST('whatsapp' AS text) AS channel, NULL::uuid AS account_id,
             w.kind, w.created_at AS arrived, COALESCE(w.meta_time, w.created_at) AS written,
             {counts.again("w")} AS again
      FROM lead_desk_whatsapp_messages w
      WHERE w.tenant_id = :tenant AND w.direction = 'in' AND w.lead_id IS NOT NULL
        AND w.erased_at IS NULL AND w.created_at > :oldest
        AND {counts.last_came("w")} >= :since AND {counts.for_ai("w")}
      UNION ALL
      SELECT s.id, s.lead_id, CAST(s.channel AS text), s.account_id, s.kind, s.created_at,
             COALESCE(s.meta_time, s.created_at), CAST(NULL AS timestamptz)
      FROM lead_desk_social_messages s
      WHERE s.tenant_id = :tenant AND s.direction = 'in' AND s.lead_id IS NOT NULL
        AND s.erased_at IS NULL AND s.created_at >= :since
    ) m
    WHERE m.kind NOT IN ('comment', 'reaction')
    ) x WHERE x.place = 1 OR x.again IS NOT NULL
    ORDER BY x.touched, x.lead_id, x.channel, x.place
"""  # noqa: S608 - names from counts.py, nothing from outside


async def _drafts_today(db: AsyncSession, lead_id: UUID, channel: str, now: datetime) -> int:
    found = await db.scalar(
        select(func.count())
        .select_from(LeadAiReply)
        .where(
            LeadAiReply.lead_id == lead_id,
            LeadAiReply.channel == channel,
            LeadAiReply.mode == "suggest",
            LeadAiReply.requested_by_person_id.is_(None),
            LeadAiReply.created_at >= admin_settings.period_start("daily", now),
        )
    )
    return int(found or 0)


async def prepare_drafts(db: AsyncSession, admin: Mapping[str, Any], *, now: datetime) -> int:
    """One draft for each new question of companies that let the AI suggest: written once the
    buyer has stopped typing, for the newest message only, and only where a person would send
    it. Nothing for somebody who is no lead, said stop or no, is in the Bin or whose 24 hours
    are over; nothing while somebody types; at most twelve a chat a day. At the cap only what
    costs nothing is written. Words they changed get a new one, and where the AI answers by
    itself that is all this writes: a person sends it."""
    made = 0
    for saved in (await db.scalars(select(LeadDeskSettings))).all():
        config = saved.config or {}
        settings = rules.read(config)
        if settings.mode not in ("suggest", "auto") or not settings.has_profile:
            continue
        only_changed = settings.mode == "auto"
        found = [
            row
            for row in (
                await db.execute(
                    text(_TO_DRAFT),
                    {
                        "tenant": saved.tenant_id,
                        "since": now - AUTO_WITHIN,
                        "oldest": now - AUTO_WITHIN - counts.CHANGED_WITHIN,
                    },
                )
            ).all()
            if row.channel in settings.channels
            and row.touched <= now - BURST
            and (row.again is not None or not only_changed)
        ]
        if not found:
            continue
        had: dict[UUID | None, datetime] = dict(
            (
                await db.execute(
                    select(LeadAiReply.message_id, func.max(LeadAiReply.created_at))
                    .where(
                        LeadAiReply.tenant_id == saved.tenant_id,
                        LeadAiReply.message_id.in_([row.id for row in found]),
                        LeadAiReply.mode == "suggest",
                        # Taken back, for words they changed.
                        func.coalesce(LeadAiReply.reason, "") != "superseded",
                    )
                    .group_by(LeadAiReply.message_id)
                )
            )
            .tuples()
            .all()
        )
        chats: dict[brain.Chat, dict[UUID, Any]] = {}
        for row in found:
            at = had.get(row.id)
            if at is None or (row.again is not None and at < row.again):
                chats.setdefault((row.lead_id, row.channel), {})[row.id] = row
        chats = dict(list(chats.items())[:DRAFT_BATCH])
        if not chats:
            continue
        leads = {
            lead.id: lead
            for lead in (
                await db.scalars(
                    select(Lead).where(
                        Lead.tenant_id == saved.tenant_id,
                        Lead.id.in_({lead_id for lead_id, _ in chats}),
                        Lead.binned_at.is_(None),
                        Lead.merged_into_id.is_(None),
                        Lead.stage != "junk",
                    )
                )
            ).all()
        }
        turns = await brain.read(db, saved.tenant_id, leads.values(), now, config=config)
        paused = await admin_settings.capped(db, admin, now) or await admin_settings.company_capped(
            db, admin, now, saved.tenant_id
        )
        for (lead_id, channel), theirs in chats.items():
            lead = leads.get(lead_id)
            turn = turns.get((lead_id, channel))
            newest = theirs.get(turn.newest_id) if turn and turn.newest_id else None
            if (
                lead is None
                or turn is None
                or newest is None
                or turn.state != "waiting_for_person"
                or (only_changed and turn.why != "changed")
                or turn.writing is not None
                or await gate.standing(db, lead, channel) is not None
                or await _drafts_today(db, lead.id, channel, now) >= admin_settings.CHAT_DAY
            ):
                continue
            ready = await prepare(db, lead, channel, account_id=newest.account_id, now=now)
            if not ready.window_open or ready.last_in_id != newest.id:
                continue
            settled = decide(ready)
            if settled is None and paused:
                continue
            made += 1
            draft = audit(ready, settled or Outcome("queued"), mode="suggest", now=now)
            if settled is not None:
                draft.settled_at = now
            db.add(draft)
            await db.flush()
    return made


async def come_back(db: AsyncSession, *, now: datetime) -> int:
    """A person has the chat, the buyer wrote again and nobody took it up: the answer is asked
    for shortly before the AI's time comes, so that it is ready then. It goes only when the
    time is over (``runner.settle``); whoever opens the chat first finds it as a draft."""
    asked = 0
    rows = (
        await db.scalars(
            select(LeadAiReply)
            .where(
                LeadAiReply.mode == "auto",
                LeadAiReply.outcome == "failed",
                LeadAiReply.reason == "person_turn",
                LeadAiReply.created_at >= now - COME_BACK_WITHIN,
                LeadAiReply.lead_id.is_not(None),
            )
            .order_by(LeadAiReply.created_at.desc())
            .limit(200)
        )
    ).all()
    by_tenant: dict[UUID, list[LeadAiReply]] = {}
    for row in rows:
        by_tenant.setdefault(row.tenant_id, []).append(row)
    for tenant_id, theirs in by_tenant.items():
        leads = {
            lead.id: lead
            for lead in (
                await db.scalars(
                    select(Lead).where(
                        Lead.id.in_({row.lead_id for row in theirs}), Lead.binned_at.is_(None)
                    )
                )
            ).all()
        }
        turns = await brain.read(db, tenant_id, leads.values(), now)
        for row in theirs:
            lead = leads.get(row.lead_id) if row.lead_id else None
            turn = turns.get((row.lead_id, row.channel)) if row.lead_id else None
            if lead is None or turn is None or turn.newest_id != row.message_id:
                continue
            soon = turn.back_at is not None and turn.back_at - ASK_BEFORE <= now
            if turn.writing is None and turn.state in ("person", "ai") and soon:
                asked += await gate.ask_again(db, lead, row.channel, now)
    return asked


# Shortly before the AI's time comes its answer is asked for.
ASK_BEFORE: Final[timedelta] = timedelta(minutes=1)
COME_BACK_WITHIN: Final[timedelta] = timedelta(hours=2)


@dataclass(frozen=True, slots=True)
class Ready:
    """The answer that stands ready for the newest message."""

    message_id: UUID
    text: str
    by_ai: bool  # False: one of the plain lines that promise nothing


async def ready_now(
    db: AsyncSession, lead: Lead, channel: str, turn: brain.Turn, *, now: datetime
) -> Ready | None:
    """What a person could send at once: the AI's draft for this very message, else, for what
    the AI may not answer, a plain line in the buyer's own language."""
    if turn.newest_id is None or turn.why == "opt_out":
        return None
    settings = await _settings(db, lead.tenant_id)
    if settings.mode == "off" or channel not in settings.channels:
        return None
    ready = await prepare(db, lead, channel, now=now)
    if not ready.window_open or ready.last_in_id != turn.newest_id:
        return None
    found = await ready_draft(db, ready)
    if found is not None and found.draft:
        return Ready(turn.newest_id, found.draft, True)
    row = (
        await db.execute(
            select(LeadAiReply.reason, LeadAiReply.sent_message_id)
            .where(
                LeadAiReply.channel == channel,
                LeadAiReply.message_id == turn.newest_id,
                LeadAiReply.outcome == "handoff",
            )
            .order_by(LeadAiReply.created_at.desc())
            .limit(1)
        )
    ).first()
    waits = turn.why if turn.why in brain.ONLY_A_PERSON else row.reason if row else None
    if row is not None and row.sent_message_id is not None and waits != "human":
        return None  # they were told already that somebody writes: not the same words again
    words = holding.words(waits, turn.said)
    return Ready(turn.newest_id, words, False) if words else None


# ----- suggest: a seller asks for a draft -------------------------------------------------


@dataclass(frozen=True, slots=True)
class Draft:
    reply_id: UUID
    draft: str | None
    handoff: bool
    reason: str | None


async def lead_for(desk: LeadDesk, lead_id: UUID) -> Lead:
    lead = await desk.db.get(Lead, lead_id)
    if lead is None or lead.tenant_id != desk.tenant_id:
        raise DeskError(404, "That lead isn't here.")
    if not (desk.viewer.can_manage or lead.owner_person_id == desk.viewer.person_id):
        raise DeskError(403, "Only the lead's owner or a manager can answer them.")
    return lead


# ----- auto: answering by itself -----------------------------------------------------------


_WAITING_WHATSAPP = f"""
    SELECT m.id, m.lead_id, 'whatsapp' AS channel, NULL::uuid AS account_id
    FROM lead_desk_whatsapp_messages m
    WHERE m.tenant_id = :tenant AND m.direction = 'in' AND m.lead_id IS NOT NULL
      AND m.kind <> 'reaction' AND m.created_at >= :since AND m.erased_at IS NULL
      AND {counts.for_ai("m")}
      AND NOT EXISTS (
        SELECT 1 FROM lead_desk_whatsapp_messages o
        WHERE o.tenant_id = m.tenant_id AND o.wa_id = m.wa_id AND o.direction = 'out'
          AND o.kind <> 'reaction' AND o.created_at >= m.created_at
          AND (o.status <> 'failed' OR o.error_code = 'interrupted')
          AND COALESCE(o.auto, '') NOT IN ('drip', 'broadcast'))
      AND NOT EXISTS (
        SELECT 1 FROM lead_desk_ai_replies r
        WHERE r.channel = 'whatsapp' AND r.message_id = m.id)
    ORDER BY m.created_at
    LIMIT :batch
"""  # noqa: S608 - names from counts.py, nothing from outside
_WAITING_SOCIAL = """
    SELECT m.id, m.lead_id, m.channel, m.account_id
    FROM lead_desk_social_messages m
    WHERE m.tenant_id = :tenant AND m.direction = 'in' AND m.lead_id IS NOT NULL
      AND m.kind <> 'comment' AND m.created_at >= :since AND m.erased_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM lead_desk_social_messages o
        WHERE o.account_id = m.account_id AND o.channel = m.channel
          AND o.user_id = m.user_id AND o.direction = 'out' AND o.created_at >= m.created_at
          AND (o.status <> 'failed' OR o.error_code = 'interrupted'))
      AND NOT EXISTS (
        SELECT 1 FROM lead_desk_ai_replies r
        WHERE r.channel = m.channel AND r.message_id = m.id)
    ORDER BY m.created_at
    LIMIT :batch
"""


# A message that came in behind another while a fixed text went out for that one: it still
# has no answer. ``{table}``'s rows ``m``, joined to ``o`` and ``e`` as one chat by ``{{same}}``.
_BEHIND = """
    SELECT m.id, m.lead_id, {channel} AS channel, {account} AS account_id
    FROM {table} m
    WHERE m.tenant_id = :tenant AND m.direction = 'in' AND m.lead_id IS NOT NULL
      AND m.kind NOT IN ('comment', 'reaction') AND m.created_at >= :since
      AND m.erased_at IS NULL{only}
      AND EXISTS (
        SELECT 1 FROM {table} o WHERE {same_o} AND o.direction = 'out'
          AND o.auto IN ('first_reply', 'out_of_hours') AND o.created_at >= m.created_at)
      AND NOT EXISTS (
        SELECT 1 FROM {table} o WHERE {same_o} AND o.direction = 'out' AND o.kind <> 'reaction'
          AND COALESCE(o.auto, '') NOT IN ('first_reply', 'out_of_hours')
          AND o.created_at >= m.created_at)
      AND EXISTS (
        SELECT 1 FROM {table} e WHERE {same_e} AND e.direction = 'in'
          AND e.kind NOT IN ('comment', 'reaction') AND e.created_at < m.created_at
          AND e.created_at >= m.created_at - interval '30 minutes'
          AND NOT EXISTS (
            SELECT 1 FROM {table} o WHERE {same_o} AND o.direction = 'out'
              AND o.created_at >= e.created_at AND o.created_at < m.created_at))
      AND NOT EXISTS (
        SELECT 1 FROM lead_desk_ai_replies r
        WHERE r.channel = {channel} AND r.message_id = m.id AND r.mode = 'auto')
    ORDER BY m.created_at
    LIMIT :batch
"""


def _behind(table: str, channel: str, account: str, *same: str, only: str = "") -> str:
    def join(name: str) -> str:
        return " AND ".join(f"{name}.{column} = m.{column}" for column in same)

    return _BEHIND.format(
        table=table, channel=channel, account=account, same_o=join("o"), same_e=join("e"), only=only
    )


_BEHIND_WHATSAPP = _behind(
    "lead_desk_whatsapp_messages",
    "'whatsapp'",
    "NULL::uuid",
    "tenant_id",
    "wa_id",
    only=f" AND {counts.for_ai('m')}",
)
_BEHIND_SOCIAL = _behind(
    "lead_desk_social_messages", "m.channel", "m.account_id", "account_id", "channel", "user_id"
)
LATE_LOOK_BACK: Final[timedelta] = timedelta(hours=1)


@dataclass(frozen=True, slots=True)
class Waiting:
    tenant_id: UUID
    message_id: UUID
    lead_id: UUID
    channel: str
    account_id: UUID | None
    behind: bool = False  # a fixed text already went out for the message before it


async def _found(
    db: AsyncSession, query: str, tenant_id: UUID, settings: rules.Settings, **params: Any
) -> list[Waiting]:
    rows = (
        await db.execute(text(query), {"tenant": tenant_id, "batch": AUTO_BATCH, **params})
    ).all()
    return [
        Waiting(tenant_id, row.id, row.lead_id, row.channel, row.account_id)
        for row in rows
        if row.channel in settings.channels
    ]


async def waiting(db: AsyncSession, *, now: datetime) -> list[Waiting]:
    """Messages from leads of organisations in auto mode that nobody (and no automation)
    has answered yet, newest ten minutes only."""
    out: list[Waiting] = []
    for row in (await db.scalars(select(LeadDeskSettings))).all():
        settings = rules.read(row.config or {})
        if settings.mode != "auto" or not settings.has_profile:
            continue
        since = now - AUTO_WITHIN
        for query in (_WAITING_WHATSAPP, _WAITING_SOCIAL):
            out += await _found(db, query, row.tenant_id, settings, since=since)
        for query in (_BEHIND_WHATSAPP, _BEHIND_SOCIAL):
            out += [
                replace(item, behind=True)
                for item in await _found(db, query, row.tenant_id, settings, since=since)
            ]
    return out


async def missed(db: AsyncSession, *, now: datetime) -> list[Waiting]:
    """Unanswered messages the AI came too late for: a person is told, nothing goes late."""
    out: list[Waiting] = []
    for row in (await db.scalars(select(LeadDeskSettings))).all():
        settings = rules.read(row.config or {})
        if settings.mode != "auto" or not settings.has_profile:
            continue
        for query in (_WAITING_WHATSAPP, _WAITING_SOCIAL):
            older = query.replace("ORDER BY", "AND m.created_at < :until ORDER BY")
            out += await _found(
                db,
                older,
                row.tenant_id,
                settings,
                since=now - LATE_LOOK_BACK,
                until=now - AUTO_WITHIN,
            )
    return out


async def without_profile(db: AsyncSession, *, now: datetime) -> list[UUID]:
    """Organisations in auto mode with leads waiting and nothing written about themselves."""
    out: list[UUID] = []
    for row in (await db.scalars(select(LeadDeskSettings))).all():
        settings = rules.read(row.config or {})
        if settings.mode != "auto" or settings.has_profile:
            continue
        for query in (_WAITING_WHATSAPP, _WAITING_SOCIAL):
            if await _found(db, query, row.tenant_id, settings, since=now - AUTO_WITHIN):
                out.append(row.tenant_id)
                break
    return out


async def close_stale(db: AsyncSession, *, now: datetime) -> int:
    """Automatic answers still not written after ten minutes go to a person: never a late
    answer, not even once there is budget again."""
    done = await db.execute(
        update(LeadAiReply)
        .where(
            LeadAiReply.mode == "auto",
            LeadAiReply.outcome.in_(("queued", "waiting")),
            LeadAiReply.created_at < now - AUTO_WITHIN,
            # Paid for already: its answer is settled where it was asked.
            func.coalesce(LeadAiReply.reason, "") != "route_reserved",
        )
        .values(
            reason=case((LeadAiReply.outcome == "waiting", "budget"), else_="late"),
            outcome="handoff",
        )
    )
    return int(getattr(done, "rowcount", 0) or 0)


def system_desk(db: AsyncSession, lead: Lead, now: datetime) -> LeadDesk:
    person = lead.owner_person_id or uuid4()
    return LeadDesk(
        db,
        Viewer(person_id=person, tenant_id=lead.tenant_id, role="system", name="AI replies"),
        now=now,
    )


_GONE = """
    UPDATE lead_desk_ai_replies r SET draft = NULL, erased_at = :now
    WHERE r.id IN (
      SELECT x.id FROM lead_desk_ai_replies x
      WHERE x.erased_at IS NULL AND x.draft IS NOT NULL AND x.mode <> 'try'
        AND NOT EXISTS (
          SELECT 1 FROM lead_desk_leads l WHERE l.tenant_id = x.tenant_id AND l.id = x.lead_id
        )
      LIMIT 500
    )
"""
_TRIED = """
    UPDATE lead_desk_ai_replies r SET draft = NULL, sample = NULL, erased_at = :now
    WHERE r.id IN (
      SELECT x.id FROM lead_desk_ai_replies x
      WHERE x.mode = 'try' AND x.erased_at IS NULL AND x.created_at < :before
      LIMIT 500
    )
"""
TRY_KEPT: Final[timedelta] = timedelta(days=1)


async def erasure_sweep(db: AsyncSession, now: datetime) -> int:
    """A lead that leaves Lead Desk takes the AI's drafts for them with it, and a "Try
    it" sample and its draft are emptied after a day."""
    gone = await db.execute(text(_GONE), {"now": now})
    tried = await db.execute(text(_TRIED), {"now": now, "before": now - TRY_KEPT})
    return int(getattr(gone, "rowcount", 0) or 0) + int(getattr(tried, "rowcount", 0) or 0)


async def recent_handoffs(db: AsyncSession, lead_id: UUID, *, now: datetime) -> list[LeadAiReply]:
    """The last two days' hand-offs on this lead, newest first, one per channel."""
    rows = (
        await db.scalars(
            select(LeadAiReply)
            .where(
                LeadAiReply.lead_id == lead_id,
                LeadAiReply.outcome.in_(("handoff", "opted_out", "paused")),
                LeadAiReply.created_at >= now - HANDOFF_LOOK_BACK,
            )
            .order_by(LeadAiReply.created_at.desc())
            .limit(20)
        )
    ).all()
    seen: set[str] = set()
    out: list[LeadAiReply] = []
    for row in rows:
        if row.channel in seen:
            continue
        seen.add(row.channel)
        if not await answered_since(db, row):
            out.append(row)
    return out


async def answered_since(db: AsyncSession, row: LeadAiReply) -> bool:
    """A person has written to the lead on this channel since the hand-off."""
    if row.channel == "whatsapp":
        table: Any = LeadWhatsAppMessage
        extra = [LeadWhatsAppMessage.kind != "reaction"]
    else:
        table = LeadSocialMessage
        extra = [LeadSocialMessage.channel == row.channel]
    return bool(
        await db.scalar(
            select(
                exists().where(
                    table.lead_id == row.lead_id,
                    table.direction == "out",
                    # Also from the phone's own WhatsApp or Meta's inbox: no person's id there.
                    table.auto.is_(None),
                    table.created_at > row.created_at,
                    *extra,
                )
            )
        )
    )
