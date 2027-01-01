"""Who said yes to a phone call and to WhatsApp, and whom Start calling takes (27 Dec 2026).

Each person has two states, one per channel: not asked, asked, yes, no, stop. They are read
from what already stands in the lead's history, never kept a second time:

- WhatsApp: the answer the chat has always kept (``whatsapp_opt_in``), a message from them, or
  the yes on their form; only "asked" is a line of its own;
- a stop to calls: the outreach log's own stop (``outreach_opt_out``);
- a phone call's asked, yes and no: a line here (``call_permit``).

A stop they wrote inside a longer message (``outreach.FIRM``) is a stop here like any other until
a teammate who read it says that it was none.

A yes, a no to calls and an "asked" belong to the number they were given for (``to``): with
another number the person is not asked again yet, and with the old number back so is its
answer. A stop has no number: it stays, and a no noted after it doesn't soften it. Nobody in the
app takes a stop back; only the person's own later message does (ai_replies/gate.py). While this
is off, a yes a seller wrote down after a stop with where and when it was said counts, as the
chat has always had it (whatsapp/inbox.record_opt_in); it still counts once this is on.

``config["permission"]`` is off until the owner switches it on. While off nothing here changes
a list, a call or an answer. On, Start calling (To Call, Call next, Home's next lead) leaves
out a no and a stop, and with the "yes" rule everyone who hasn't said yes."""

from __future__ import annotations

import hashlib
import re
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from importlib import import_module
from typing import TYPE_CHECKING, Any, Final, Literal, cast
from uuid import UUID, uuid5

from pydantic import AwareDatetime, Field, field_validator
from sqlalchemy import ARRAY, Text, all_, and_, any_, case, func, literal, not_, or_, select
from sqlalchemy import cast as sql_cast
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from ac_platform.audit.service import AuditRepository
from ac_platform.lead_desk import enquiry_dates, outreach
from ac_platform.lead_desk.capture import ALIASES, Sheet, clean, phones_in
from ac_platform.lead_desk.capture import key as header_key
from ac_platform.lead_desk.contracts import (
    CallsClosed,
    Command,
    LeadPermit,
    Model,
    PermitLine,
    PermitState,
    RowPermit,
    TaskCommand,
)
from ac_platform.lead_desk.enquiry_dates import IST
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import (
    Lead,
    LeadEvent,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
)
from ac_platform.lead_desk.whatsapp import cloud, counts
from ac_platform.tenancy.roles import can

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

KEY: Final = "permission"
CALL: Final = "call_permit"
WHATSAPP: Final = "whatsapp_permit"  # "asked" only: yes and no are outreach.WHATSAPP_OPT_IN
ANSWER: Final = "answer"  # beside a WhatsApp no: "no" or "stop"
TO: Final = "to_number"
MERGED: Final = "permit_merge"
# They wrote that we may message them again, from the number of a merged lead, while a stop from
# another number stands: kept for that lead (``start``), a yes for nobody yet.
STARTED: Final = "whatsapp_started"
Channel = Literal["call", "whatsapp"]
Calls = Literal["open", "only_yes"]
Fate = Literal["new", "same", "stop", "second", "not_here", "nothing", "fault"]
STRICT: Final[dict[str, int]] = {"yes": 0, "asked": 1, "not_asked": 2, "no": 3, "stop": 4}
CHANNEL_WORDS: Final[dict[str, str]] = {"call": "Phone call", "whatsapp": "WhatsApp"}
STATE_WORDS: Final[dict[str, str]] = {
    "not_asked": "not asked",
    "asked": "asked",
    "yes": "said yes",
    "no": "said no",
    "stop": "said stop",
}
STOPPED: Final = "They asked to stop. Only their own message can change that."
CLOSED: Final = CallsClosed(
    words="A little more learning first. Your calls open as soon as you are ready.",
    href="/ask-dipak?view=train",
    label="Go on learning",
)
SECOND: Final = "This is their second number: a yes counts for the main one only"
FILE_ROWS: Final = 2000


# ----- the company's rule ----------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Rule:
    on: bool = False
    calls: Calls = "open"


def read(config: Mapping[str, Any]) -> Rule:
    raw = config.get(KEY)
    if not isinstance(raw, Mapping):
        return Rule()
    return Rule(
        on=raw.get("on") is True, calls="only_yes" if raw.get("calls") == "only_yes" else "open"
    )


class PermissionCommand(Command):
    """What is left out stays as it is."""

    on: bool | None = None
    calls: Calls | None = None


class PermissionView(Model):
    on: bool
    calls: Calls
    can_set: bool
    can_fill: bool


async def settings_view(desk: LeadDesk) -> PermissionView:
    rule = read((await desk.settings())[1])
    return PermissionView(
        on=rule.on,
        calls=rule.calls,
        can_set=desk.viewer.role == "owner",
        can_fill=rule.on and desk.viewer.can_manage,
    )


async def save_settings(desk: LeadDesk, command: PermissionCommand) -> PermissionView:
    if desk.viewer.role != "owner":
        raise DeskError(403, "Only the owner decides who may be called.")
    row = await desk.settings_for_edit()
    before = read(row.config or {})
    after = Rule(
        on=before.on if command.on is None else command.on, calls=command.calls or before.calls
    )
    if after != before:
        row.config = {**(row.config or {}), KEY: {"on": after.on, "calls": after.calls}}
        row.revision += 1
        row.updated_at, row.updated_by_person_id = desk.now, desk.viewer.person_id
        await AuditRepository(desk.db).append(
            tenant_id=desk.tenant_id,
            actor_person_id=desk.viewer.person_id,
            actor_type="person",
            action="lead_desk.permission.settings_saved",
            resource_type="lead_desk_settings",
            resource_id=desk.tenant_id,
            payload={"on": after.on, "calls": after.calls},
            now=desk.now,
        )
        await desk.db.flush()
    return await settings_view(desk)


# ----- a new seller ----------------------------------------------------------------------------


async def may_call(db: AsyncSession, tenant_id: UUID, person_id: UUID) -> bool:
    """Whether this seller may call yet: Ask Dipak's learning path says so
    (``ask_dipak/seller_path.may_call``). Without that part everyone may."""
    try:
        path = import_module("ac_platform.ask_dipak.seller_path")
    except ModuleNotFoundError:
        return True
    return cast(bool, await path.may_call(db, tenant_id, person_id))


async def closed(desk: LeadDesk, person: UUID | None = None) -> CallsClosed | None:
    """What a seller who may not call yet reads instead of Start calling. ``person``: somebody
    else, whose work is looked at."""
    who = person or desk.viewer.person_id
    if who == desk.viewer.person_id and desk.viewer.can_manage:
        return None
    return None if await may_call(desk.db, desk.tenant_id, who) else CLOSED


# ----- the two states, in SQL -------------------------------------------------------------------


def number_mark(phone: str | None) -> str | None:
    """The number an answer is for: enough to tell it from another, not the number itself."""
    if not phone:
        return None
    return hashlib.md5(phone.encode(), usedforsecurity=False).hexdigest()[:12]


def _to(phone: str | None) -> dict[str, str]:
    mark = number_mark(phone)
    return {TO: mark} if mark is not None else {}


def for_number(data: Mapping[str, Any], phone: str | None) -> bool:
    """Whether an answer's line is about this number (one that names none is about any)."""
    return data.get(TO) is None or data[TO] == number_mark(phone)


def _newest(value: Any, *where: Any, line: Any) -> Any:
    return (
        select(value)
        .where(
            line.tenant_id == Lead.tenant_id,
            line.lead_id == Lead.id,
            line.kind == "edited",
            *where,
        )
        .order_by(line.created_at.desc())
        .limit(1)
        .correlate(Lead)
        .scalar_subquery()
    )


def _this_number(line: Any, phone: Any) -> Any:
    mark = line.data[TO].as_string()
    return or_(mark.is_(None), mark == func.left(func.md5(phone), 12))


def _call_word(value: Any | None = None) -> Any:
    line = aliased(LeadEvent)
    word = line.data[CALL].as_string()
    return _newest(
        word if value is None else value(line),
        word.is_not(None),
        _this_number(line, Lead.phone),
        line=line,
    )


def call_state() -> Any:
    """SQL: this lead's phone call state."""
    line = aliased(LeadEvent)
    stop = _newest(
        func.coalesce(line.data["said"].as_string(), "true"),
        line.data[outreach.OPT_OUT].as_string() == "call",
        line=line,
    )
    return case((stop != "false", "stop"), else_=func.coalesce(_call_word(), "not_asked"))


def _whatsapp_word(line: Any) -> Any:
    """SQL, over a lead's lines: what they said of WhatsApp. A stop stands until a later yes,
    whatever no was noted in between; else the newest of yes and no. One said inside a longer
    message stands until a later "Not a stop" too."""
    agreed, answer = (
        line.data[outreach.WHATSAPP_OPT_IN].as_string(),
        func.coalesce(line.data[ANSWER].as_string(), ""),
    )
    # A seller's own "no", before the two were told apart.
    plain = or_(answer == "no", and_(answer == "", line.actor_person_id.is_not(None)))
    yes = func.max(line.created_at).filter(agreed == "true")
    no = func.max(line.created_at).filter(agreed == "false", plain)
    firm = line.data[outreach.FIRM].as_string()
    stop = func.max(line.created_at).filter(agreed == "false", not_(plain), firm.is_(None))
    inside = func.max(line.created_at).filter(agreed == "false", firm.is_not(None))
    lifted = func.max(line.created_at).filter(_lifts(line))
    return case(
        (and_(stop.is_not(None), or_(yes.is_(None), stop >= yes)), "stop"),
        (
            and_(
                inside.is_not(None),
                or_(yes.is_(None), inside >= yes),
                or_(lifted.is_(None), inside > lifted),
            ),
            "stop",
        ),
        (and_(no.is_not(None), or_(yes.is_(None), no >= yes)), "no"),
        (yes.is_not(None), "yes"),
    )


def _lifts(line: Any) -> Any:
    """SQL: a teammate's "Not a stop", for all that was said inside a longer message before it."""
    return and_(line.kind == "suggestion", line.data[outreach.LIFTS].as_string().is_not(None))


def _whatsapp_lines(line: Any, phone: Any) -> tuple[Any, ...]:
    agreed = line.data[outreach.WHATSAPP_OPT_IN].as_string()
    answers = and_(
        line.kind == "edited",
        agreed.in_(("true", "false")),
        or_(agreed == "false", _this_number(line, phone)),
    )
    return (or_(answers, _lifts(line)),)


def _wrote(wrote: Any, lead: Any) -> tuple[Any, ...]:
    """A message from this person, on the number they have now."""
    return (
        wrote.direction == "in",
        wrote.erased_at.is_(None),
        func.coalesce(wrote.media[cloud.ASIDE].as_string(), "").not_in(counts.SILENT),
        or_(
            lead.phone.is_(None),
            wrote.wa_id == func.ltrim(lead.phone, "+"),
            func.strpos(
                func.coalesce(sql_cast(lead.payload["phone_numbers"], Text), ""), wrote.wa_id
            )
            > 0,
        ),
    )


def whatsapp_state(form: Collection[UUID] = ()) -> Any:
    """SQL: this lead's WhatsApp state. ``form``: those whose lead form says yes."""
    line, asked, wrote = aliased(LeadEvent), aliased(LeadEvent), aliased(LeadWhatsAppMessage)
    said = (
        select(_whatsapp_word(line))
        .where(
            line.tenant_id == Lead.tenant_id,
            line.lead_id == Lead.id,
            *_whatsapp_lines(line, Lead.phone),
        )
        .correlate(Lead)
        .scalar_subquery()
    )
    came = (
        select(wrote.id)
        .where(wrote.tenant_id == Lead.tenant_id, wrote.lead_id == Lead.id, *_wrote(wrote, Lead))
        .correlate(Lead)
        .exists()
    )
    waits = _newest(
        asked.data[WHATSAPP].as_string(),
        asked.data[WHATSAPP].as_string().is_not(None),
        _this_number(asked, Lead.phone),
        line=asked,
    )
    return case(
        (said.is_not(None), said),
        (came, "yes"),
        *([(Lead.id.in_(list(form)), "yes")] if form else []),
        else_=func.coalesce(waits, "not_asked"),
    )


# ----- the same for a whole list -----------------------------------------------------------------
# A list of thousands doesn't ask lead by lead: the few lines that say anything are read once.


def _calls_said(tenant_id: UUID) -> tuple[Any, Any]:
    """SQL: the leads with a stop to calls, and each lead's newest other word on calls."""
    stop, line, lead = aliased(LeadEvent), aliased(LeadEvent), aliased(Lead)
    last = (
        select(stop.lead_id, stop.data["said"].as_string().label("said"))
        .where(
            stop.tenant_id == tenant_id,
            stop.kind == "edited",
            stop.data[outreach.OPT_OUT].as_string() == "call",
        )
        .order_by(stop.lead_id, stop.created_at.desc())
        .distinct(stop.lead_id)
        .subquery()
    )
    word = line.data[CALL].as_string()
    words = (
        select(line.lead_id, word.label("word"))
        .join(lead, lead.id == line.lead_id)
        .where(
            line.tenant_id == tenant_id,
            line.kind == "edited",
            word.is_not(None),
            _this_number(line, lead.phone),
        )
        .order_by(line.lead_id, line.created_at.desc())
        .distinct(line.lead_id)
        .subquery()
    )
    return select(last.c.lead_id).where(func.coalesce(last.c.said, "true") != "false"), words


def call_is(tenant_id: UUID, *states: str) -> Any:
    """SQL: whether a lead's phone call state is one of these."""
    stopped, words = _calls_said(tenant_id)
    found: list[Any] = [Lead.id.in_(stopped)] if "stop" in states else []
    others = [one for one in states if one not in ("stop", "not_asked")]
    more: list[Any] = []
    if others:
        more.append(Lead.id.in_(select(words.c.lead_id).where(words.c.word.in_(others))))
    if "not_asked" in states:
        more.append(Lead.id.not_in(select(words.c.lead_id)))
    if more:
        found.append(and_(Lead.id.not_in(stopped), or_(*more)))
    return or_(*found)


def whatsapp_is(tenant_id: UUID, state: PermitState, form: Collection[UUID] = ()) -> Any:
    """SQL: whether a lead's WhatsApp state is this one (``whatsapp_state``)."""
    line, lead = aliased(LeadEvent), aliased(Lead)
    wrote, writer = aliased(LeadWhatsAppMessage), aliased(Lead)
    asked, about = aliased(LeadEvent), aliased(Lead)
    said = (
        select(line.lead_id, _whatsapp_word(line).label("word"))
        .join(lead, lead.id == line.lead_id)
        .where(line.tenant_id == tenant_id, *_whatsapp_lines(line, lead.phone))
        .group_by(line.lead_id)
        .subquery()
    )
    stands = Lead.id.in_(select(said.c.lead_id).where(said.c.word == state))
    if state in ("no", "stop"):
        return stands
    came = Lead.id.in_(
        select(wrote.lead_id)
        .join(writer, writer.id == wrote.lead_id)
        .where(wrote.tenant_id == tenant_id, *_wrote(wrote, writer))
    )
    yes = or_(came, Lead.id.in_(list(form))) if form else came
    silent = Lead.id.not_in(select(said.c.lead_id).where(said.c.word.is_not(None)))
    if state == "yes":
        return or_(stands, and_(silent, yes))
    waits = Lead.id.in_(
        select(asked.lead_id)
        .join(about, about.id == asked.lead_id)
        .where(
            asked.tenant_id == tenant_id,
            asked.kind == "edited",
            asked.data[WHATSAPP].as_string() == "asked",
            _this_number(asked, about.phone),
        )
    )
    return and_(silent, not_(yes), waits if state == "asked" else not_(waits))


def callable_clause(rule: Rule, tenant_id: UUID) -> Any | None:
    """SQL for whom Start calling takes; None while the company hasn't switched this on."""
    if not rule.on:
        return None
    if rule.calls == "only_yes":
        return call_is(tenant_id, "yes")
    return call_is(tenant_id, "yes", "asked", "not_asked")


async def callable_now(db: AsyncSession, rule: Rule, tenant_id: UUID) -> tuple[Any, ...]:
    """``callable_clause``, its history read once: for a page that asks it in every count."""
    if not rule.on:
        return ()
    yes = rule.calls == "only_yes"
    states = ("yes",) if yes else ("no", "stop")
    found = await db.scalars(
        select(Lead.id).where(Lead.tenant_id == tenant_id, call_is(tenant_id, *states))
    )
    these = literal(list(found), ARRAY(Lead.id.type))
    return (Lead.id == any_(these) if yes else Lead.id != all_(these),)


def not_refused(config: Mapping[str, Any], tenant_id: UUID) -> tuple[Any, ...]:
    """SQL for whom a manager may still be told to have called: nobody who said no or stop to
    calls. Nothing more than ever while this is off."""
    return (not_(call_is(tenant_id, "no", "stop")),) if read(config).on else ()


def callable_state(rule: Rule, state: str) -> bool:
    return state == "yes" if rule.calls == "only_yes" else state not in ("no", "stop")


async def _questions(db: AsyncSession, tenant_id: UUID) -> tuple[str, ...]:
    """The WhatsApp question on the company's lead forms, as its numbers name it."""
    from ac_platform.lead_desk.whatsapp import inbox

    rows = (
        await db.scalars(
            select(LeadWhatsAppNumber).where(
                LeadWhatsAppNumber.tenant_id == tenant_id, LeadWhatsAppNumber.status == "active"
            )
        )
    ).all()
    asked = (inbox.number_config(row)["first_reply"].get("consent_question") for row in rows)
    return tuple(sorted({str(one).strip() for one in asked if one and str(one).strip()}))


async def _form_yes(
    db: AsyncSession, tenant_id: UUID, leads: Sequence[Lead] | None = None
) -> set[UUID]:
    from ac_platform.lead_desk.whatsapp.inbox import form_said_yes

    questions = await _questions(db, tenant_id)
    if not questions:
        return set()
    if leads is not None:
        rows = [(lead.id, lead.payload) for lead in leads]
    else:
        text = func.lower(sql_cast(Lead.payload, Text))
        rows = [
            (lead_id, payload)
            for lead_id, payload in (
                await db.execute(
                    select(Lead.id, Lead.payload).where(
                        Lead.tenant_id == tenant_id,
                        # Letters only: the text escapes the rest.
                        or_(
                            *(
                                text.contains(
                                    max(re.findall(r"\w+", one.lower()) or [""], key=len),
                                    autoescape=True,
                                )
                                for one in questions
                            )
                        )
                        if all(one.isascii() for one in questions)
                        else Lead.payload.is_not(None),
                    )
                )
            ).tuples()
        ]
    return {
        lead_id
        for lead_id, payload in rows
        if any(form_said_yes(payload, question) for question in questions)
    }


PermitFilter = Literal["not_asked", "asked", "yes", "no", "stop", "yes_not_called"]


async def filter_clauses(
    desk: LeadDesk, call: PermitFilter | None, whatsapp: PermitState | None
) -> list[Any]:
    """The list's filter: by the phone call state, by the WhatsApp state, and "said yes to a
    call, not called yet" (no call to them since that yes)."""
    if call is None and whatsapp is None:
        return []
    if not read((await desk.settings())[1]).on:
        raise DeskError(409, "Asking before calling isn't on in this workspace.")
    where: list[Any] = []
    if call == "yes_not_called":
        rang = aliased(LeadEvent)
        since = _call_word(lambda line: line.created_at)
        where += [
            call_is(desk.tenant_id, "yes"),
            ~select(rang.id)
            .where(
                rang.tenant_id == Lead.tenant_id,
                rang.lead_id == Lead.id,
                # A call, or only its answer where the phone sent none.
                rang.kind.in_(("call", "result")),
                rang.created_at > since,
                func.coalesce(rang.data["direction"].as_string(), "outgoing") == "outgoing",
            )
            .correlate(Lead)
            .exists(),
        ]
    elif call is not None:
        where.append(call_is(desk.tenant_id, call))
    if whatsapp is not None:
        # The form is asked for only where a yes on it changes the answer.
        form = set() if whatsapp in ("no", "stop") else await _form_yes(desk.db, desk.tenant_id)
        where.append(whatsapp_is(desk.tenant_id, whatsapp, form))
    return where


async def states(
    db: AsyncSession, tenant_id: UUID, leads: Sequence[Lead]
) -> dict[UUID, tuple[PermitState, PermitState]]:
    """Each lead's phone call and WhatsApp state."""
    if not leads:
        return {}
    form = await _form_yes(db, tenant_id, leads)
    found = await db.execute(
        select(Lead.id, call_state(), whatsapp_state(form)).where(
            Lead.tenant_id == tenant_id, Lead.id.in_([lead.id for lead in leads])
        )
    )
    return {lead_id: (call, whatsapp) for lead_id, call, whatsapp in found.tuples()}


async def rows(desk: LeadDesk, leads: Sequence[Lead]) -> dict[UUID, RowPermit]:
    """The states a list shows beside each lead; none while this is off."""
    rule = read((await desk.settings())[1])
    if not rule.on or not leads:
        return {}
    return {
        lead_id: RowPermit(call=call, whatsapp=whatsapp, may_call=callable_state(rule, call))
        for lead_id, (call, whatsapp) in (await states(desk.db, desk.tenant_id, leads)).items()
    }


# ----- one lead ----------------------------------------------------------------------------------


def _line_state(event: LeadEvent, channel: Channel) -> str | None:
    """What a history line says about this channel."""
    data = event.data if isinstance(event.data, Mapping) else {}
    if channel == "call":
        if data.get(outreach.OPT_OUT) == "call":
            return "stop" if data.get("said", True) is not False else None
        word = data.get(CALL)
        return word if isinstance(word, str) else None
    agreed = data.get(outreach.WHATSAPP_OPT_IN)
    if agreed is True:
        return "yes"
    if agreed is False:
        answer = data.get(ANSWER)
        if answer in ("no", "stop"):
            return str(answer)
        return "no" if event.actor_person_id is not None else "stop"
    word = data.get(WHATSAPP)
    return word if isinstance(word, str) else None


async def _unlifted(
    db: AsyncSession, tenant_id: UUID, lead_ids: Collection[UUID], lines: Sequence[LeadEvent]
) -> list[LeadEvent]:
    """These lines without the stops, said inside a longer message, that a teammate read and
    found to be none (``outreach.still_said``)."""
    if not any(line.data.get(outreach.FIRM) for line in lines):
        return list(lines)
    lifted = await db.scalar(
        select(func.max(LeadEvent.created_at)).where(
            LeadEvent.tenant_id == tenant_id, LeadEvent.lead_id.in_(lead_ids), _lifts(LeadEvent)
        )
    )
    return [
        line
        for line in lines
        if lifted is None or not line.data.get(outreach.FIRM) or line.created_at > lifted
    ]


async def of_lead(desk: LeadDesk, lead: Lead, *, can_note: bool) -> LeadPermit | None:
    """The two states on the lead's page: what stands, how, when, and who noted it."""
    found = (await rows(desk, [lead])).get(lead.id)
    if found is None:
        return None
    lines = (
        await desk.db.scalars(
            select(LeadEvent)
            .where(
                LeadEvent.tenant_id == desk.tenant_id,
                LeadEvent.lead_id == lead.id,
                LeadEvent.kind == "edited",
                or_(
                    LeadEvent.data[CALL].as_string().is_not(None),
                    LeadEvent.data[WHATSAPP].as_string().is_not(None),
                    LeadEvent.data[outreach.WHATSAPP_OPT_IN].as_string().is_not(None),
                    LeadEvent.data[outreach.OPT_OUT].as_string() == "call",
                ),
            )
            .order_by(LeadEvent.created_at.desc())
            .limit(200)
        )
    ).all()
    lines = await _unlifted(desk.db, desk.tenant_id, [lead.id], lines)
    names = await desk._names(line.actor_person_id for line in lines)

    def told(channel: Channel, state: PermitState) -> PermitLine:
        line = next(
            (
                one
                for one in lines
                if _line_state(one, channel) == state
                and (state in ("no", "stop") or for_number(one.data, lead.phone))
            ),
            None,
        )
        if line is None:
            how = "They wrote to you on WhatsApp" if (channel, state) == ("whatsapp", "yes") else ""
            return PermitLine(state=state, how=how or None)
        day, at = line.data.get("said_on"), line.data.get("call_at")
        return PermitLine(
            state=state,
            how=str(line.data.get("how") or "") or None,
            said_on=date.fromisoformat(day)
            if isinstance(day, str)
            else line.created_at.astimezone(IST).date(),
            noted_at=line.created_at,
            by=names.get(line.actor_person_id) if line.actor_person_id else None,
            call_at=datetime.fromisoformat(at) if isinstance(at, str) else None,
        )

    return LeadPermit(
        call=told("call", found.call),
        whatsapp=told("whatsapp", found.whatsapp),
        may_call=found.call not in ("no", "stop"),
        can_note=can_note,
    )


class PermitNote(Command):
    """What a person answered, as their seller notes it."""

    command_id: UUID
    channel: Channel
    state: Literal["asked", "yes", "no", "stop"]
    # Where and how they said it: "On Instagram, please call after 5".
    how: str | None = Field(default=None, max_length=200)
    said_on: date | None = None
    # A yes to a call with a time: the next call, as a task.
    call_at: AwareDatetime | None = None

    @field_validator("how")
    @classmethod
    def _plain(cls, value: str | None) -> str | None:
        return " ".join(value.split()) or None if value else None


def _data(
    lead: Lead,
    channel: Channel,
    state: str,
    how: str | None,
    said_on: date,
    call_at: datetime | None = None,
) -> dict[str, Any]:
    """The line of one answer, in the marker each channel already has."""
    base: dict[str, Any] = {
        "how": how,
        "said_on": said_on.isoformat(),
        "reason_text": f"{CHANNEL_WORDS[channel]}: {STATE_WORDS[state]}"
        + (f". {how}" if how else ""),
        **({"call_at": call_at.isoformat()} if call_at is not None else {}),
    }
    if channel == "call":
        if state == "stop":
            return {outreach.OPT_OUT: "call", "said": True, **base}
        return {CALL: state, **_to(lead.phone), **base}
    if state in ("no", "stop"):
        return {outreach.WHATSAPP_OPT_IN: False, ANSWER: state, **base}
    if state == "yes":
        return {outreach.WHATSAPP_OPT_IN: True, **_to(lead.phone), **base}
    return {WHATSAPP: state, **_to(lead.phone), **base}


async def note(desk: LeadDesk, lead_id: UUID, command: PermitNote) -> UUID:
    """Write one answer down; the lead it stands on."""
    if not read((await desk.settings())[1]).on:
        raise DeskError(409, "Asking before calling isn't on in this workspace.")
    seen = await desk._command_seen(command.command_id)
    if seen is not None:
        return seen.lead_id
    lead = await desk._lead(lead_id, lock=True)
    viewer = desk.viewer
    if not (
        viewer.can_manage
        or (can(viewer.role, "leads.work") and lead.owner_person_id == viewer.person_id)
    ):
        raise DeskError(403, "Only the lead's owner or a manager can change it.")
    call, whatsapp = (await states(desk.db, desk.tenant_id, [lead]))[lead.id]
    now = call if command.channel == "call" else whatsapp
    today = desk.now.astimezone(IST).date()
    said_on = command.said_on or today
    if now == "stop":
        if command.state != "stop":
            raise DeskError(409, STOPPED)
        if command.channel == "call" or await has_stopped(desk, lead):
            return lead.id
    if command.state == "yes" and len(command.how or "") < 4:
        raise DeskError(422, "Write where and how they said yes.")
    if command.state == "asked" and now in ("yes", "no"):
        raise DeskError(409, f"They {STATE_WORDS[now]} already.")
    if not today - timedelta(days=730) <= said_on <= today:
        raise DeskError(422, "Pick the day they said it.")
    if command.call_at is not None:
        if (command.channel, command.state) != ("call", "yes"):
            raise DeskError(422, "A call time goes with a yes to a call.")
        if not desk.now < command.call_at <= desk.now + timedelta(days=180):
            raise DeskError(422, "Pick a time from now to six months ahead.")
    desk._event(
        lead,
        "edited",
        _data(
            lead,
            command.channel,
            command.state,
            command.how,
            said_on,
            command.call_at.astimezone(UTC) if command.call_at else None,
        ),
        actor=viewer.person_id,
        command_id=command.command_id,
    )
    lead.revision += 1
    lead.updated_at = desk.now
    await desk.db.flush()
    if command.call_at is not None:
        from ac_platform.lead_desk.tasks import TaskBook

        await TaskBook(desk).create(
            lead.id,
            TaskCommand(
                command_id=uuid5(command.command_id, "permit-call"),
                kind="call_back",
                starts_at=command.call_at,
                title="Call at the time they gave",
                note=command.how,
            ),
        )
    return lead.id


async def no_call(desk: LeadDesk, lead: Lead) -> str | None:
    """Why this seller isn't told to call this person now, for an alert that would say so; an
    empty text where only their own calls are closed. None: they may."""
    rule = read((await desk.settings())[1])
    if rule.on:
        call, _ = (await states(desk.db, desk.tenant_id, [lead]))[lead.id]
        if call in ("no", "stop"):
            return f"They {STATE_WORDS[call]} to calls"
        if not callable_state(rule, call):
            return "No yes to a call yet"
    return "" if await closed(desk) is not None else None


async def refuse_call(desk: LeadDesk, lead: Lead) -> str | None:
    """Why the app itself may not ring this person (company calling), or None."""
    if not read((await desk.settings())[1]).on:
        return None
    call, _ = (await states(desk.db, desk.tenant_id, [lead]))[lead.id]
    if call in ("no", "stop"):
        return f"They {STATE_WORDS[call]} to calls."
    return None


async def refuses_calls(
    db: AsyncSession, config: Mapping[str, Any], tenant_id: UUID, lead: Lead
) -> bool:
    """Whether a no or a stop to calls stands here, so that the AI offers this person none. Never
    while this is off."""
    if not read(config).on:
        return False
    return (await states(db, tenant_id, [lead]))[lead.id][0] in ("no", "stop")


async def asked_for_a_call(desk: LeadDesk, lead: Lead, how: str) -> None:
    """In the chat they picked a time for a call, or want to be phoned instead of written to: their
    own yes to it. A stop to calls stands all the same. Nothing while this is off."""
    if not read((await desk.settings())[1]).on:
        return
    if (await states(desk.db, desk.tenant_id, [lead]))[lead.id][0] in ("yes", "stop"):
        return
    today = desk.now.astimezone(IST).date()
    desk._event(lead, "edited", _data(lead, "call", "yes", how, today), actor=None)
    await desk.db.flush()


# ----- whose stop it is --------------------------------------------------------------------------


async def _words(desk: LeadDesk, lead: Lead) -> list[tuple[LeadEvent, str]]:
    """What this lead's history says of WhatsApp, the oldest first, each with the lead whose
    number said it: one merged into it, by the line's own mark or as its history came along."""
    from ac_platform.lead_desk import merging

    lines = (
        await desk.db.scalars(
            select(LeadEvent)
            .where(
                LeadEvent.tenant_id == desk.tenant_id,
                LeadEvent.lead_id == lead.id,
                LeadEvent.kind == "edited",
                or_(
                    LeadEvent.data[outreach.WHATSAPP_OPT_IN].as_string().is_not(None),
                    LeadEvent.data[STARTED].as_string().is_not(None),
                ),
            )
            .order_by(LeadEvent.created_at, LeadEvent.id)
        )
    ).all()
    lines = await _unlifted(desk.db, desk.tenant_id, [lead.id], lines)
    merges = await merging._merges_into(desk, {lead.id}) if lines else {}
    came = {
        kept_id: [(row.merged_lead_id, set(row.moved.get("events", ()))) for row in rows]
        for kept_id, rows in merges.items()
    }

    def whose(event_id: str, lead_id: UUID) -> UUID:
        for from_id, events in came.get(lead_id, ()):
            if event_id in events:
                return whose(event_id, from_id)
        return lead_id

    return [
        (line, str(line.data.get(merging.MERGED_LEAD) or whose(str(line.id), lead.id)))
        for line in lines
    ]


def _then(standing: set[str], line: LeadEvent, who: str, lead: Lead) -> set[str]:
    """Whose stops stand after this line: a yes of the lead's own number lifts them all, one of
    a merged lead's number only that lead's."""
    state = _line_state(line, "whatsapp")
    if state == "stop":
        return standing | {who}
    if who != str(lead.id):
        return standing - {who} if state == "yes" or line.data.get(STARTED) else standing
    return set() if state == "yes" and for_number(line.data, lead.phone) else standing


async def _stops(desk: LeadDesk, lead: Lead, *, plain: bool = False) -> set[str]:
    """Whose stops to WhatsApp stand on this lead: its own, and those of leads merged into it.
    ``plain``: without those said inside a longer message."""
    standing: set[str] = set()
    for line, who in await _words(desk, lead):
        if not (plain and line.data.get(outreach.FIRM)):
            standing = _then(standing, line, who, lead)
    return standing


async def has_stopped(desk: LeadDesk, lead: Lead) -> bool:
    """Whether this lead's own plain stop to WhatsApp is written already. Once this is on, the
    stop of a lead merged into it is not its own: that one can be lifted alone."""
    from ac_platform.lead_desk import merging

    told = await told_stop(desk.db, await merging.spoken_on(desk.db, lead.id), lead.phone)
    if not told or lead.merged_into_id is not None or not read((await desk.settings())[1]).on:
        return told
    return str(lead.id) in await _stops(desk, lead, plain=True)


async def merged_from(desk: LeadDesk, lead: Lead, phone: str | None) -> UUID | None:
    """The merged lead this number came with, once this is on; None: the lead's own number."""
    from ac_platform.lead_desk import merging

    if phone is None or not read((await desk.settings())[1]).on:
        return None
    return (await merging.came_with(desk, {phone: lead})).get(phone)


async def start(desk: LeadDesk, lead: Lead, came_from: UUID, how: str) -> dict[str, Any] | None:
    """The line of a "you may message me again" from a merged lead's number: it lifts the stop
    that number said, and no other. While another one stands it is only kept, for the day the
    leads part again. None: that number said no stop."""
    from ac_platform.lead_desk import merging

    who, standing, theirs = str(came_from), set[str](), False
    for line, by in await _words(desk, lead):
        standing = _then(standing, line, by, lead)
        if by == who:
            state = _line_state(line, "whatsapp")
            theirs = state == "stop" or (theirs and state != "yes" and not line.data.get(STARTED))
    if not theirs:
        return None
    key = outreach.WHATSAPP_OPT_IN if standing == {who} else STARTED
    return {key: True, "how": how, **merging.mark(came_from)}


# ----- a merge keeps the stricter one --------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Before:
    """Two leads before their merge: their states, and whose stops to WhatsApp stood."""

    states: dict[UUID, tuple[PermitState, PermitState]]
    stops: set[str]
    plain: set[str]  # those of ``stops`` that hold a person back too (not only ``FIRM``)


async def before_merge(desk: LeadDesk, kept: Lead, gone: Lead) -> Before | None:
    if not read((await desk.settings())[1]).on:
        return None
    return Before(
        await states(desk.db, desk.tenant_id, [kept, gone]),
        await _stops(desk, kept) | await _stops(desk, gone),
        await _stops(desk, kept, plain=True) | await _stops(desk, gone, plain=True),
    )


async def after_merge(
    desk: LeadDesk, kept: Lead, gone: Lead, before: Before | None, merge_id: UUID
) -> None:
    """The stricter of the two answers stands on the one lead they are now. A WhatsApp yes is
    the chat's own, so there only a no or a stop wins over it."""
    from ac_platform.lead_desk import merging

    if before is None:
        return
    await desk.db.flush()
    was = before.states
    call, whatsapp = (await states(desk.db, desk.tenant_id, [kept]))[kept.id]
    today = desk.now.astimezone(IST).date()
    for at, channel, now in ((0, "call", call), (1, "whatsapp", whatsapp)):
        strict = max((was[kept.id][at], was[gone.id][at]), key=STRICT.__getitem__)
        if channel == "whatsapp" and strict not in ("no", "stop"):
            continue
        if strict == now and not (
            # A yes to the merged lead's number, noted later, lifts no stop of this one.
            (channel, strict) == ("whatsapp", "stop")
            and "whatsapp" not in await outreach.opt_outs(desk.db, desk.tenant_id, kept.id)
        ):
            continue
        # A stop to WhatsApp keeps whose it is: only that number's own yes lifts it (``start``).
        stopped = before.stops if (channel, strict) == ("whatsapp", "stop") else set[str]()
        for who in sorted(stopped) or [str(kept.id)]:
            desk._event(
                kept,
                "edited",
                {
                    **_data(
                        kept, cast(Channel, channel), strict, "The stricter of two merged", today
                    ),
                    MERGED: str(merge_id),
                    **({outreach.FIRM: True} if stopped and who not in before.plain else {}),
                    **(merging.mark(UUID(who)) if who != str(kept.id) else {}),
                },
                actor=desk.viewer.person_id,
            )
    await desk.db.flush()


async def after_unmerge(
    desk: LeadDesk, merge_id: UUID, kept: Lead, gone: Lead, merged_at: datetime
) -> None:
    """The merge's own lines go with it: each lead has its own answers again. A stop noted
    while they were one was said by a person who may be either: it stands on both."""
    for event in (
        await desk.db.scalars(
            select(LeadEvent).where(
                LeadEvent.tenant_id == desk.tenant_id,
                LeadEvent.kind == "edited",
                LeadEvent.data[MERGED].as_string() == str(merge_id),
            )
        )
    ).all():
        await desk.db.delete(event)
    # What the merged lead's own number wrote went back with it (``MERGED_LEAD``): a yes that
    # was only kept lifts its stop now.
    standing: set[str] = set()
    own_yes = merged_at
    for line, who in await _words(desk, gone):
        if line.data.get(STARTED) and (who == str(gone.id) or standing == {who}):
            data = {key: value for key, value in line.data.items() if key != STARTED}
            line.data = {**data, outreach.WHATSAPP_OPT_IN: True}
        standing = _then(standing, line, who, gone)
        if who == str(gone.id) and _line_state(line, "whatsapp") == "yes":
            own_yes = max(own_yes, line.created_at)
    await desk.db.flush()
    if not read((await desk.settings())[1]).on:
        return
    since = (
        await desk.db.scalars(
            select(LeadEvent)
            .where(
                LeadEvent.tenant_id == desk.tenant_id,
                LeadEvent.lead_id == kept.id,
                LeadEvent.kind == "edited",
                LeadEvent.created_at > merged_at,
            )
            .order_by(LeadEvent.created_at)
        )
    ).all()
    since = await _unlifted(desk.db, desk.tenant_id, [kept.id], since)
    call, whatsapp = (await states(desk.db, desk.tenant_id, [gone]))[gone.id]
    for channel, now in cast(
        tuple[tuple[Channel, PermitState], ...], (("call", call), ("whatsapp", whatsapp))
    ):
        # One before their own number's later yes is lifted by it.
        after = own_yes if channel == "whatsapp" else merged_at
        said = [
            one for one in since if one.created_at > after and _line_state(one, channel) == "stop"
        ]
        if said and now != "stop":
            data = {key: value for key, value in said[-1].data.items() if key != TO}
            desk._event(gone, "edited", data, actor=said[-1].actor_person_id)
    await desk.db.flush()


# ----- filled from a file --------------------------------------------------------------------

_CALL_HEADS: Final = (
    "call_permission",
    "phone_permission",
    "phone_call_permission",
    "phone_call",
    "call_ok",
    "may_call",
    "can_call",
    "call",
)
_WHATSAPP_HEADS: Final = (
    "whatsapp_permission",
    "whatsapp_ok",
    "may_whatsapp",
    "can_whatsapp",
    "whatsapp_yes_no",
)
_HOW_HEADS: Final = ("how", "how_they_said_it", "proof", "where", "note", "notes")
_DAY_HEADS: Final = ("when", "said_on", "date", "day")
_WORDS: Final[dict[str, str]] = {
    **dict.fromkeys(
        ("yes", "y", "ok", "agreed", "haan", "ha", "ho", "हाँ", "हां", "हो", "होय"), "yes"
    ),
    **dict.fromkeys(("no", "n", "nahi", "nako", "नहीं", "नाही", "नको"), "no"),
    **dict.fromkeys(("stop", "dnd", "never", "do not call", "don't call"), "stop"),
    **dict.fromkeys(("asked", "waiting", "pending"), "asked"),
    **dict.fromkeys(("", "not asked", "-", "na", "n/a"), ""),
}


class PermitRow(Model):
    row: int
    name: str
    fate: Fate
    call: PermitState | None = None
    whatsapp: PermitState | None = None
    note: str | None = None


class PermitFile(Model):
    """What a file says, before (``saved`` false) or after it is put in."""

    saved: bool
    digest: str
    rows: tuple[PermitRow, ...]
    counts: dict[str, int]


def _heads(table: Sheet) -> dict[str, str]:
    by_key = {header_key(header): header for header in reversed(table.headers)}
    found = {
        "phone": next(
            (by_key[a] for a in ALIASES["phone"] if a in by_key and a != "whatsapp"), None
        ),
        "call": next((by_key[a] for a in _CALL_HEADS if a in by_key), None),
        "whatsapp": next((by_key[a] for a in _WHATSAPP_HEADS if a in by_key), None),
        "how": next((by_key[a] for a in _HOW_HEADS if a in by_key), None),
        "day": next((by_key[a] for a in _DAY_HEADS if a in by_key), None),
    }
    heads = {name: header for name, header in found.items() if header is not None}
    if "phone" not in heads:
        raise DeskError(422, "The file needs a column with phone numbers.")
    if not {"call", "whatsapp"} & set(heads):
        raise DeskError(422, "The file needs a column “Call permission” or “WhatsApp permission”.")
    return heads


@dataclass(slots=True)
class _Said:
    """One row of a file, read."""

    phone: str | None
    day: date
    said: dict[Channel, PermitState]
    fault: str | None
    second: bool = False  # a yes or "asked" of a number that isn't the lead's main one


def _read_row(
    row: Mapping[str, Any],
    heads: Mapping[str, str],
    country: str,
    order: enquiry_dates.Order | None,
    now: datetime,
) -> _Said:
    today = now.astimezone(IST).date()
    found = phones_in(row.get(heads["phone"]), default_country=country)
    one = _Said(found[0] if found else None, today, {}, None)
    for channel in cast(tuple[Channel, ...], ("call", "whatsapp")):
        text = (clean(row.get(heads.get(channel, ""))) or "").strip(" .").casefold()
        if text not in _WORDS:
            one.fault = f"“{text[:40]}” is no yes, no, stop or asked"
        elif _WORDS[text]:
            one.said[channel] = cast(PermitState, _WORDS[text])
    cell = clean(row.get(heads.get("day", "")))
    when = enquiry_dates.read(cell, order, now=now)
    if when is not None:
        one.day = when.astimezone(IST).date()
    if one.fault is None and (
        (cell and when is None) or not today - timedelta(days=730) <= one.day <= today
    ):
        one.fault = f"“{(cell or '')[:40]}” is no day in the last two years"
    if one.fault is None and len(found) > 1:
        one.fault = "Two numbers in one cell. Give each its own row"
    return one


def _two_answers(rows: Sequence[_Said], leads: Sequence[Lead | None]) -> set[int]:
    """The rows that say different things of one person: none of them is put in, but a stop."""
    answers: dict[tuple[UUID, Channel], set[str]] = {}
    for one, lead in zip(rows, leads, strict=True):
        if one.fault is None and lead is not None:
            for channel, state in one.said.items():
                answers.setdefault((lead.id, channel), set()).add(state)
    return {
        at
        for at, (one, lead) in enumerate(zip(rows, leads, strict=True))
        if one.fault is None
        and lead is not None
        and any(
            len(answers[lead.id, channel]) > 1 and state != "stop"
            for channel, state in one.said.items()
        )
    }


async def from_file(
    desk: LeadDesk, name: str, digest: str, table: Sheet, *, command_id: UUID | None
) -> PermitFile:
    """Each row's answer put on the lead with that number; ``command_id`` None: only what it
    would do. People who aren't here are not made leads, and a stop here always stays."""
    desk._require_manager()
    _, config = await desk.settings()
    if not read(config).on:
        raise DeskError(409, "Asking before calling isn't on in this workspace.")
    if table.truncated or len(table.rows) > FILE_ROWS:
        raise DeskError(422, f"Up to {FILE_ROWS:,} rows at a time. Split the file.")
    heads, country = _heads(table), str(config["default_country"])
    order = enquiry_dates.order_of(row.get(heads.get("day", "")) for row in table.rows)
    read_rows = [_read_row(row, heads, country, order, desk.now) for row in table.rows]
    known = {one.phone for one in read_rows if one.phone}
    save = command_id is not None
    if command_id is not None and await desk.db.scalar(
        select(LeadEvent.id)
        .where(
            LeadEvent.tenant_id == desk.tenant_id,
            LeadEvent.command_id.in_(
                [
                    uuid5(command_id, f"{channel}:{at}")
                    for at in range(len(table.rows))
                    for channel in ("call", "whatsapp")
                ]
            ),
        )
        .limit(1)
    ):
        command_id = None  # the same request again: what it did stands
    named = await desk.number_leads(known, country, lock=save) if known else {}
    leads = {lead.id: lead for lead, _ in named.values()}
    now = {
        lead_id: {"call": call, "whatsapp": whatsapp}
        for lead_id, (call, whatsapp) in (
            await states(desk.db, desk.tenant_id, list(leads.values()))
        ).items()
    }
    whose = [named[one.phone][0] if one.phone in named else None for one in read_rows]
    for one, lead in zip(read_rows, whose, strict=True):
        if lead is not None and one.phone not in phones_in(lead.phone, default_country=country):
            # An answer is for the number it was given for. A no or a stop is taken from any.
            kept: dict[Channel, PermitState] = {
                c: state for c, state in one.said.items() if state in ("no", "stop")
            }
            one.second, one.said = len(kept) < len(one.said), kept
    unsure = _two_answers(read_rows, whose)
    done: list[PermitRow] = []
    for at, (row, one, lead) in enumerate(zip(table.rows, read_rows, whose, strict=True)):
        number = table.numbers[at] if at < len(table.numbers) else at + 2
        phone, said, fault = one.phone, one.said, one.fault
        if at in unsure:
            fault = "Two rows say different things of this person"
        fate: Fate
        why: str | None = None
        if fault is not None or phone is None:
            fate, why = "fault", fault or "No phone number"
        elif one.second and not said:
            fate = "second"
        elif not said:
            fate = "nothing"
        elif lead is None:
            fate = "not_here"
        else:
            stands = now[lead.id]
            if any(stands[c] == "stop" and state != "stop" for c, state in said.items()):
                fate, why = "stop", "They asked to stop: that stays"
                said = {c: state for c, state in said.items() if stands[c] != "stop"}
            else:
                fate = "new"
            said = {
                c: state
                for c, state in said.items()
                if stands[c] != state and not (state == "asked" and stands[c] in ("yes", "no"))
            }
            if fate == "new" and not said:
                fate = "same"
            how = clean(row.get(heads.get("how", ""))) or f"From the file {name}"
            for channel, state in said.items():
                stands[channel] = state
                if command_id is not None:
                    desk._event(
                        lead,
                        "edited",
                        _data(lead, channel, state, how[:200], one.day),
                        actor=desk.viewer.person_id,
                        command_id=uuid5(command_id, f"{channel}:{at}"),
                    )
                    lead.updated_at = desk.now
        if one.second and why is None:
            why = SECOND
        done.append(
            PermitRow(
                row=number,
                name=lead.name if lead is not None else phone or "",
                fate=fate,
                call=said.get("call"),
                whatsapp=said.get("whatsapp"),
                note=why,
            )
        )
    await desk.db.flush()
    tally: dict[str, int] = {}
    for each in done:
        tally[each.fate] = tally.get(each.fate, 0) + 1
    return PermitFile(saved=save, digest=digest, rows=tuple(done), counts=tally)


async def told_stop(db: AsyncSession, lead_ids: Collection[UUID], phone: str | None) -> bool:
    """Whether a plain stop to WhatsApp stands on one of these leads (a lead and the one it was
    merged into): a no noted after it, by somebody who asked again, doesn't take its place, nor
    does one that they said inside a longer message."""
    lines = await db.scalars(
        select(LeadEvent)
        .where(
            LeadEvent.lead_id.in_(lead_ids),
            LeadEvent.kind == "edited",
            LeadEvent.data[outreach.WHATSAPP_OPT_IN].as_string().is_not(None),
        )
        .order_by(LeadEvent.created_at.desc())
    )
    for line in lines:
        if line.data.get(outreach.FIRM):
            continue
        state = _line_state(line, "whatsapp")
        if state == "stop" or (state == "yes" and for_number(line.data, phone)):
            return state == "stop"
    return False


async def keep_stop(desk: LeadDesk, lead: Lead) -> None:
    """Neither a yes nor a no that somebody notes in the chat undoes a stop, once this is on."""
    if read((await desk.settings())[1]).on:
        await desk.db.execute(select(Lead.id).where(Lead.id == lead.id).with_for_update())
    if await stop_is_final(desk, lead):
        raise DeskError(409, STOPPED)


async def stop_is_final(desk: LeadDesk, lead: Lead) -> bool:
    """Whether their WhatsApp answer is a stop nobody here may take back."""
    if not read((await desk.settings())[1]).on:
        return False
    return (await states(desk.db, desk.tenant_id, [lead]))[lead.id][1] == "stop"


async def note_marks(desk: LeadDesk, lead: Lead, agreed: bool) -> dict[str, Any]:
    """What a yes or no noted in the chat also keeps, once this is on."""
    if not read((await desk.settings())[1]).on:
        return {}
    return _to(lead.phone) if agreed else {ANSWER: "no"}
