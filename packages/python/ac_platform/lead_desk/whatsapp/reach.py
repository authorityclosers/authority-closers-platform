"""Whether a number's automatic messages can reach leads, and who missed theirs.

- ``cause``: why one message didn't go, as a key; ``plain``: the same in words a seller or a
  manager understands. Both read what is stored on the message, so older messages get them too.
- ``blocks``: what keeps a number's automatic replies from leads right now, the first thing to
  cure first, each with the screen (or Meta's page) where a person cures it.
- ``missed``: new leads of the last days who got no first message, and why.

Nothing here sends a message or changes a setting.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from typing import Any, Final
from urllib.parse import quote
from uuid import UUID, uuid5

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk import outreach, purposes
from ac_platform.lead_desk.models import (
    Lead,
    LeadDeskSettings,
    LeadEvent,
    LeadSocialMessage,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
)
from ac_platform.lead_desk.store import ARRIVED
from ac_platform.lead_desk.whatsapp import budget, cloud, dispatch, inbox, not_leads

MISSED_DAYS: Final[int] = 7
MISSED_LIMIT: Final[int] = 500
LISTED: Final[int] = 50
SENDING: Final[str] = "/settings/apps/whatsapp/sending"
LIMIT: Final[str] = "/settings/apps/whatsapp/limit"
REPLIES: Final[str] = "/settings/apps/whatsapp/replies"
WORK_HOURS: Final[str] = "/settings/lead-rules"
MANAGER: Final[str] = "https://business.facebook.com/wa/manage/home/"

_POLICY: Final[dict[str, str]] = {
    dispatch.STOPPED: "stopped",
    dispatch.UNCLEAR: "stopped",
    dispatch.TEST_ONLY: "dry_run",
    dispatch.PAUSED: "paused",
    dispatch.PEOPLE_ONLY: "people_only",
    dispatch.TEST_PHONES: "test_phones",
    budget.REACHED: "budget",
    budget.CHANGED: "budget",
}
# What a person chose in the send controls (or Sales XRay's stop), not a fault of WhatsApp's.
CHOICES: Final[frozenset[str]] = frozenset(_POLICY.values())
_PAYMENT: Final[frozenset[int]] = frozenset({131042})
_NOT_ON_WHATSAPP: Final[frozenset[int]] = frozenset({131026, 131021})
_TEST_MODE: Final[frozenset[int]] = frozenset({131030})
_LIMITED: Final[frozenset[int]] = frozenset({131048, 131049, 131056, 131064, 130429, 130472, 80007})
_TEMPLATE: Final[frozenset[int]] = frozenset({132000, 132001, 132007, 132012, 132015, 132016})

# The same message again can't work, whenever it is tried: they have no WhatsApp or want no
# offers, the words or the file are refused, the template is switched off or doesn't fit.
_USELESS: Final[frozenset[int]] = (
    _NOT_ON_WHATSAPP
    | cloud.REFUSED_FILES
    | frozenset({131050, 131058, 132000, 132007, 132012, 132016})
)


def useless(status: str, error_code: str | None) -> bool:
    """A failed message that nobody should be offered to send again as it is."""
    return status == "failed" and _code(error_code) in _USELESS


# What to do when one person can't be reached with a template: they write first, a call, the
# company's payment at WhatsApp, or a number that has left its test mode.
WAYS: Final[dict[int, str]] = {
    **{int(code): "write_first" for code in inbox.OFFERS_HELD},
    **dict.fromkeys(_NOT_ON_WHATSAPP, "call"),
    **dict.fromkeys(_PAYMENT, "payment"),
    **dict.fromkeys(_TEST_MODE, "test_mode"),
}


def way(
    messages: Sequence[LeadWhatsAppMessage], to: str | None
) -> tuple[str, LeadWhatsAppMessage] | None:
    """The way on after the newest message didn't go, and that message; None when it did, when
    they wrote since, when the lead has another number by now, or when sending it again is the
    way."""
    for message in reversed(messages):
        if message.kind == "reaction" or (message.media or {}).get(inbox.RETRIED):
            continue
        if message.direction != "out" or message.status != "failed" or message.wa_id != to:
            return None
        found = WAYS.get(_code(message.error_code) or 0)
        return (found, message) if found else None
    return None


def write_to(number: LeadWhatsAppNumber, business: str | None) -> tuple[str, str] | None:
    """The link that opens a chat with this number, their first words ready in it, and those
    words. They send them; nothing goes from here."""
    digits = "".join(sign for sign in number.display_number or "" if sign.isdigit())
    if not 8 <= len(digits) <= 15:
        return None
    words = f"Hi {business}, I'd like to know more." if business else "Hi, I'd like to know more."
    return f"https://wa.me/{digits}?text={quote(words)}", words


def _connection(code: int) -> bool:
    return code in (3, 10, 102, 190) or 200 <= code < 300


def _code(raw: str | None) -> int | None:
    return int(raw) if raw and raw.isascii() and raw.isdigit() and len(raw) <= 10 else None


def cause(error_code: str | None, error_title: str | None) -> str:
    """Why a message didn't go, from what is kept on it."""
    if error_code == inbox.INTERRUPTED:
        return "not_confirmed"
    code = _code(error_code)
    if code is None:
        return _POLICY.get(error_title or "", "refused")
    if code in _PAYMENT:
        return "payment"
    if _connection(code):
        return "connection"
    if code in _NOT_ON_WHATSAPP:
        return "not_on_whatsapp"
    if code in _LIMITED:
        return "limited"
    if code in _TEMPLATE:
        return "template"
    return "refused"


_PLAIN: Final[dict[str, str]] = {
    "stopped": "Sales XRay has stopped all WhatsApp messages for now.",
    "dry_run": "This number only tests; it sends to nobody. An owner or admin can change it"
    " in WhatsApp settings.",
    "paused": "This number is paused. An owner or admin can start it in WhatsApp settings.",
    "people_only": "This number sends only what people write. An owner or admin can change it"
    " in WhatsApp settings.",
    "test_phones": "This number sends only to its test phones. An owner or admin can change it"
    " in WhatsApp settings.",
    "budget": f"{budget.REACHED} An owner or admin can raise it in WhatsApp settings.",
}


def plain(message: LeadWhatsAppMessage) -> str | None:
    """Why this message didn't go, in plain words; None for one that did."""
    if message.status != "failed":
        return None
    return plain_words(message.error_code, message.error_title)


def plain_words(error_code: str | None, error_title: str | None) -> str:
    key = cause(error_code, error_title)
    if key in _PLAIN:
        return _PLAIN[key]
    if key != "not_confirmed" and _code(error_code) is not None:
        return cloud.delivery_failure(error_code)
    return error_title or "WhatsApp couldn't send the message."


def held(config: Mapping[str, Any] | None, to: str) -> tuple[str, str] | None:
    """What keeps a person's message to this number from going right now, before they write
    it: (key, plain words), or None when it may go. Only reads the send controls."""
    try:
        dispatch.check(config, to=to, automatic=False)
    except cloud.WhatsAppError as error:
        key = _POLICY.get(str(error), "refused")
        return key, _PLAIN.get(key, str(error))
    return None


def over_limit() -> tuple[str, str]:
    """As ``held``, for a number whose month has no room left (budget.py)."""
    key = _POLICY[budget.REACHED]
    return key, _PLAIN[key]


# ----- what keeps automatic messages from leads right now ------------------------------------


@dataclass(frozen=True, slots=True)
class Block:
    key: str
    short: str  # the one line
    reason: str
    fix: str
    page: str | None = None
    action: str | None = None


_FIRST: Final = "New leads get no first message"
_LATE: Final = "After-hours replies don't go out"


def _block(key: str, what: str) -> Block:
    choose = "Choose who gets messages"
    if key == "stopped":
        return Block(
            key,
            f"{what}. Sales XRay has stopped all sending for now.",
            "Sending is stopped for every number, not only yours.",
            "Nothing to change here. Ask us when it starts again.",
        )
    if key == "paused":
        return Block(
            key,
            f"{what}. This number is paused.",
            "While a number is paused, nothing goes out from it.",
            "Turn the pause off when you are ready.",
            SENDING,
            "Go to the pause",
        )
    if key == "dry_run":
        return Block(
            key,
            f"{what}. This number sends to nobody.",
            "The number is set to test without sending.",
            "Choose Everyone when you are ready.",
            SENDING,
            choose,
        )
    if key == "test_phones":
        return Block(
            key,
            f"{what}. Only your test phones do."
            if what == _FIRST
            else f"{what}. This number sends only to your test phones.",
            "The number sends only to the test phones saved here.",
            "Choose Everyone when you are ready.",
            SENDING,
            choose,
        )
    if key == "people_only":
        return Block(
            key,
            f"{what}. This number sends only what people write.",
            "Automatic messages are switched off for the number.",
            "Choose Everyone when you are ready.",
            SENDING,
            choose,
        )
    if key == "budget":
        return Block(
            key,
            f"{what}. {budget.REACHED}",
            "Nothing more goes out from this number this month.",
            "Raise the limit, or wait for next month.",
            LIMIT,
            "Go to the limit",
        )
    if key == "connection":
        return Block(
            key,
            f"{what}. WhatsApp ended the connection.",
            "WhatsApp no longer lets Sales XRay send from this number.",
            "Message us and we'll connect it again with you.",
        )
    if key == "payment":
        return Block(
            key,
            f"{what}. WhatsApp has no payment method for you.",
            "WhatsApp bills your business for its messages and refused the last one.",
            "Add a payment method in WhatsApp Manager, then send yourself a test.",
            MANAGER,
            "Add a payment method",
        )
    if key == "template":
        return Block(
            key,
            f"{what}. Its message isn't approved by WhatsApp.",
            "A first message must be a template that WhatsApp has approved.",
            "Pick an approved message.",
            REPLIES,
            "Pick another message",
        )
    if key == "blanks":
        return Block(
            key,
            f"{what}. Its message has blanks we can't fill.",
            "We can fill in their name and your business, nothing more.",
            "Pick a message with those two blanks or fewer.",
            REPLIES,
            "Pick another message",
        )
    return Block(
        "hours",
        f"{what}. Your work hours aren't set.",
        "Without work hours, no time counts as after hours.",
        "Set the days and hours your team works.",
        WORK_HOURS,
        "Set work hours",
    )


def policy_key(config: Mapping[str, Any] | None) -> str | None:
    """What the send controls hold back from an ordinary lead, as ``dispatch.check`` does."""
    try:
        # No lead has this address: a test phone is always a full number.
        dispatch.check(config, to="0", automatic=True)
    except cloud.WhatsAppError as error:
        return _POLICY.get(str(error), "stopped")
    return None


def _moment(value: object) -> datetime | None:
    """A time kept in a number's settings; None when there is none."""
    try:
        at = datetime.fromisoformat(str(value))
    except ValueError:
        return None
    return at if at.tzinfo is not None else None


async def _refused_by_meta(db: AsyncSession, row: LeadWhatsAppNumber) -> str | None:
    """ "payment" or "connection" when that was WhatsApp's last word on this number; a
    message delivered since means it is cured, and so does connecting the number again for
    an ended connection."""
    refusal = LeadWhatsAppMessage.error_code.regexp_match("^(131042|190|102|10|3|2..)$")
    connected = _moment((row.config or {}).get(inbox.CONNECTED_AT))
    if connected is not None:
        refusal = and_(
            refusal,
            or_(
                LeadWhatsAppMessage.error_code == "131042",
                LeadWhatsAppMessage.created_at > connected,
            ),
        )
    newest = (
        await db.execute(
            select(LeadWhatsAppMessage.error_code, LeadWhatsAppMessage.status)
            .where(
                LeadWhatsAppMessage.tenant_id == row.tenant_id,
                LeadWhatsAppMessage.number_id == row.id,
                LeadWhatsAppMessage.direction == "out",
                or_(
                    LeadWhatsAppMessage.status.in_(("delivered", "read")),
                    and_(LeadWhatsAppMessage.status == "failed", refusal),
                ),
            )
            .order_by(LeadWhatsAppMessage.created_at.desc())
            .limit(1)
        )
    ).first()
    if newest is None or newest.status != "failed":
        return None
    return cause(newest.error_code, None)


# WhatsApp's no to the whole number: a speed limit, or an account it has stopped.
_NUMBER: Final[frozenset[int]] = frozenset({368, 80007, 130429, 131031, 131048, 131064, 133010})


async def trouble(db: AsyncSession, row: LeadWhatsAppNumber) -> LeadWhatsAppMessage | None:
    """The newest refusal that says something about this number, while nothing has reached
    anybody since. What concerns one person (not on WhatsApp, a wrong number, their own
    limits) stands in that person's chat; a no without a clear reason counts once two people
    got it."""
    mine = and_(
        LeadWhatsAppMessage.tenant_id == row.tenant_id,
        LeadWhatsAppMessage.number_id == row.id,
        LeadWhatsAppMessage.direction == "out",
    )
    reached = await db.scalar(
        select(func.max(LeadWhatsAppMessage.created_at)).where(
            mine, LeadWhatsAppMessage.status.in_(("delivered", "read"))
        )
    )
    query = select(LeadWhatsAppMessage).where(mine, LeadWhatsAppMessage.status == "failed")
    if reached is not None:
        query = query.where(LeadWhatsAppMessage.created_at > reached)
    connected = _moment((row.config or {}).get(inbox.CONNECTED_AT))
    unclear: dict[str, LeadWhatsAppMessage] = {}
    for message in await db.scalars(
        query.order_by(LeadWhatsAppMessage.created_at.desc()).limit(100)
    ):
        key, code = cause(message.error_code, message.error_title), _code(message.error_code)
        if key == "connection" and connected is not None and message.created_at <= connected:
            continue
        if key in ("payment", "connection") or code in _NUMBER:
            return message
        # A message written after the 24 hours, or to somebody who said no, is theirs.
        if key in ("refused", "template") and code not in (None, 131047, 131050):
            unclear.setdefault(message.wa_id, message)
            if len(unclear) > 1:
                return next(iter(unclear.values()))
    return None


# Stays so until somebody cures it; a speed limit passes by itself.
_LASTING: Final[frozenset[int]] = frozenset({368, 131031, 133010})


def lasting(message: LeadWhatsAppMessage) -> bool:
    """Whether what this refusal says is so until a message arrives again."""
    return (
        cause(message.error_code, message.error_title) in ("payment", "connection")
        or _code(message.error_code) in _LASTING
    )


def cure(message: LeadWhatsAppMessage) -> tuple[str | None, str | None]:
    """The page where what this refusal says is cured, and the button's words."""
    if cause(message.error_code, message.error_title) == "payment":
        return MANAGER, "Add a payment method"
    return None, None


async def _no_room(
    db: AsyncSession, row: LeadWhatsAppNumber, first: Mapping[str, Any], now: datetime
) -> bool:
    """The month's limit has no room for this number's next automatic message."""
    if budget.setting(row.config)["limit"] is None:
        return False
    cost = budget.price("service", "91")
    if first["on"]:
        cost = await budget.template_cost(
            db, row, str(first["template"] or ""), str(first["language"] or ""), ["91"]
        )
    return not (await budget.month(db, row, now)).takes(cost)


async def blocks(
    db: AsyncSession, row: LeadWhatsAppNumber, *, now: datetime | None = None
) -> list[Block]:
    """What keeps this number's automatic replies from leads, the first to cure first; none
    while no automatic reply is on."""
    rules = inbox.number_config(row)
    first, late = rules["first_reply"], rules["out_of_hours"]
    if not (first["on"] or late["on"]):
        return []
    what = _FIRST if first["on"] else _LATE
    found: list[Block] = []
    held = policy_key(row.config)
    if held is not None:
        found.append(_block(held, what))
    if await _no_room(db, row, first, now or datetime.now(UTC)):
        found.append(_block("budget", what))
    refused = await _refused_by_meta(db, row)
    if refused in ("payment", "connection"):
        found.append(_block(refused, what))
    if first["on"]:
        chosen = next(
            (
                t
                for t in await inbox.approved_templates(db, row)
                if (t.name, t.language) == (first["template"], first["language"])
            ),
            None,
        )
        if chosen is None:
            found.append(_block("template", _FIRST))
        elif cloud.template_parts(chosen.components) > inbox.AUTO_BLANKS:
            found.append(_block("blanks", _FIRST))
    if late["on"]:
        settings = await db.get(LeadDeskSettings, row.tenant_id)
        if work_hours.parse((settings.config if settings else None) or {}) is None:
            found.append(_block("hours", _LATE))
    return found


# ----- who missed the first message ----------------------------------------------------------

REASONS: Final[dict[str, str]] = {
    "test_phones": "Only test phones got messages",
    "people_only": "Only people could send",
    "dry_run": "The number sent to nobody",
    "paused": "The number was paused",
    "stopped": "Sending was stopped",
    "budget": "The month's limit was reached",
    "payment": "No payment method at WhatsApp",
    "connection": "WhatsApp ended the connection",
    "template": "The message wasn't approved",
    "not_on_whatsapp": "Not on WhatsApp",
    "limited": "WhatsApp limited messages",
    "no_phone": "No phone number",
    "late": "Not sent in time",
    "refused": "WhatsApp didn't take it",
}


@dataclass(frozen=True, slots=True)
class Missed:
    lead_id: UUID
    name: str
    at: datetime
    reason: str
    contacted: bool
    ready: bool = False
    needs_yes: bool = False
    values: list[str] = field(default_factory=list)
    command_id: UUID | None = None


def _since(rule: Mapping[str, Any], now: datetime) -> tuple[datetime, bool]:
    """From when leads count, and whether the switch-on is known: a lead from before the
    first message was switched on missed nothing."""
    start = now - timedelta(days=MISSED_DAYS)
    known = False
    marks = [rule.get("on_since")]
    if rule.get("who") == "every_lead":
        marks.append(rule.get("agreed_at"))
    for mark in marks:
        at = _moment(mark)
        if at is not None:
            start, known = max(start, at), True
    return start, known


async def _said_no(db: AsyncSession, tenant_id: UUID, lead_ids: Sequence[UUID]) -> set[UUID]:
    """Those whose latest recorded WhatsApp answer is no (``inbox.said_no``, many at once)."""
    lines: dict[UUID, list[tuple[Any, datetime]]] = {}
    for lead_id, data, at in (
        await db.execute(
            select(LeadEvent.lead_id, LeadEvent.data, LeadEvent.created_at)
            .where(
                LeadEvent.tenant_id == tenant_id,
                LeadEvent.lead_id.in_(lead_ids),
                outreach.said_lines(),
            )
            .order_by(LeadEvent.created_at.desc())
        )
    ).tuples():
        if lead_id is not None:
            lines.setdefault(lead_id, []).append((data, at))
    return {
        lead_id
        for lead_id, said in lines.items()
        if next(
            (
                data[inbox.OPT_IN] is False
                for data, _ in outreach.still_said(said)
                if isinstance(data.get(inbox.OPT_IN), bool)
            ),
            False,
        )
    }


async def missed(db: AsyncSession, row: LeadWhatsAppNumber, *, now: datetime) -> list[Missed]:
    """New leads this number should have greeted and didn't, newest first. Real leads only: no
    test lead, import, old lead brought in late, or one in the Bin. Whoever wrote to us (on
    Messenger or Instagram too), got a message since, said no, or may have got the message (a
    restart cut it off) isn't one."""
    rule = inbox.number_config(row)["first_reply"]
    if not rule["on"]:
        return []
    every = rule.get("who") == "every_lead"
    since, known = _since(rule, now)
    tried = (
        select(LeadWhatsAppMessage.id)
        .where(
            LeadWhatsAppMessage.lead_id == Lead.id,
            LeadWhatsAppMessage.number_id == row.id,
            LeadWhatsAppMessage.auto == "first_reply",
            LeadWhatsAppMessage.status == "failed",
        )
        .exists()
    )
    spoken = (
        select(LeadWhatsAppMessage.id)
        .where(
            LeadWhatsAppMessage.lead_id == Lead.id,
            or_(
                LeadWhatsAppMessage.status != "failed",
                LeadWhatsAppMessage.error_code == inbox.INTERRUPTED,
            ),
        )
        .exists()
    )
    on_social = (
        select(LeadSocialMessage.id)
        .where(
            LeadSocialMessage.tenant_id == row.tenant_id,
            LeadSocialMessage.lead_id == Lead.id,
        )
        .exists()
    )
    never = (
        and_(
            Lead.created_at < now - inbox.FIRST_REPLY_WITHIN,
            ~select(LeadWhatsAppMessage.id).where(LeadWhatsAppMessage.lead_id == Lead.id).exists(),
        )
        if known
        else None
    )
    leads = (
        await db.scalars(
            select(Lead)
            .where(
                Lead.tenant_id == row.tenant_id,
                Lead.created_at >= since,
                Lead.created_at - inbox.FIRST_REPLY_WITHIN <= ARRIVED,
                Lead.test_data.is_(False),
                Lead.binned_at.is_(None),
                Lead.merged_into_id.is_(None),
                purposes.sales(row.tenant_id),
                Lead.source.in_(inbox.first_reply_sources(every)),
                ~spoken,
                ~on_social,
                or_(tried, never) if never is not None else tried,
            )
            .order_by(Lead.created_at.desc())
            .limit(MISSED_LIMIT)
        )
    ).all()
    if not leads:
        return []
    ids = [lead.id for lead in leads]
    no = await _said_no(db, row.tenant_id, ids)
    skip = await not_leads.listed_numbers(db, row.tenant_id)
    failures: dict[UUID, tuple[str | None, str | None]] = {}
    for lead_id, code, title in (
        await db.execute(
            select(
                LeadWhatsAppMessage.lead_id,
                LeadWhatsAppMessage.error_code,
                LeadWhatsAppMessage.error_title,
            )
            .where(
                LeadWhatsAppMessage.tenant_id == row.tenant_id,
                LeadWhatsAppMessage.number_id == row.id,
                LeadWhatsAppMessage.lead_id.in_(ids),
                LeadWhatsAppMessage.auto == "first_reply",
                LeadWhatsAppMessage.status == "failed",
            )
            .order_by(LeadWhatsAppMessage.created_at.desc())
        )
    ).tuples():
        if lead_id is not None:
            failures.setdefault(lead_id, (code, title))
    phones = {wa for lead in leads if (wa := cloud.wa_id(lead.phone)) is not None}
    chatting = await inbox.chatting(db, row.tenant_id, phones)
    approved = {(t.name, t.language) for t in await inbox.approved_templates(db, row)}
    unapproved = (rule["template"], rule["language"]) not in approved
    out: list[Missed] = []
    for lead in leads:
        wa = cloud.wa_id(lead.phone)
        if lead.id in no or (wa and (wa in chatting or cloud.e164(wa) in skip)):
            continue
        if lead.id in failures:
            reason = cause(*failures[lead.id])
        elif not every and not inbox.form_said_yes(
            lead.payload, str(rule["consent_question"] or "")
        ):
            continue
        else:
            reason = "no_phone" if wa is None else "template" if unapproved else "late"
        out.append(
            Missed(lead.id, lead.name, lead.created_at, reason, lead.first_contact_at is not None)
        )
    return out


async def to_send(
    db: AsyncSession, row: LeadWhatsAppNumber, items: Sequence[Missed]
) -> list[Missed]:
    """The same leads with what a person needs to send each one its message by hand: the
    values, whether the lead's own send would take it (``inbox.send`` checks again) or only
    their yes is missing, and the message's id: the same for everyone who has the list open,
    until a try fails, so two people's taps are one message."""
    rule = inbox.number_config(row)["first_reply"]
    message = next(
        (
            t.components
            for t in await inbox.approved_templates(db, row)
            if (t.name, t.language) == (rule["template"], rule["language"])
        ),
        None,
    )
    parts = cloud.template_parts(message) if message is not None else None
    business = await inbox.business_name(db, row)
    out: list[Missed] = []
    for item in items:
        lead = await db.get(Lead, item.lead_id)
        if lead is None:
            continue
        ready = needs_yes = False
        if item.reason != "not_on_whatsapp" and cloud.wa_id(lead.phone) is not None:
            agreed, _ = await inbox.opt_in_state(db, lead, rule)
            ready = agreed and parts is not None and parts <= inbox.AUTO_BLANKS
            needs_yes = not agreed
        tries = await db.scalar(
            select(func.count())
            .select_from(LeadWhatsAppMessage)
            .where(
                LeadWhatsAppMessage.tenant_id == row.tenant_id,
                LeadWhatsAppMessage.lead_id == lead.id,
            )
        )
        out.append(
            replace(
                item,
                ready=ready,
                needs_yes=needs_yes,
                values=inbox.auto_values(lead, business, message)[: parts or 0],
                command_id=uuid5(lead.id, f"first-message:{row.id}:{tries}"),
            )
        )
    return out


def by_reason(items: Sequence[Missed]) -> list[tuple[str, int]]:
    """How many for each reason, the most first."""
    return Counter(item.reason for item in items).most_common()


# ----- whose phone a test of the first message goes to ---------------------------------------


async def own_phone(
    db: AsyncSession, row: LeadWhatsAppNumber, person_id: UUID, country: str
) -> str | None:
    """The person's own phone from their profile when this number may message it, else the
    first saved test phone."""
    from ac_platform.identity.models import Person

    saved = [
        value
        for value in dispatch.policy(row.config)["allowlist"]
        if isinstance(value, str) and dispatch.E164.fullmatch(value)
    ]
    own = not_leads.phone_key(
        await db.scalar(select(Person.whatsapp_number).where(Person.id == person_id)), country
    )
    limited = dispatch.enabled() and dispatch.policy(row.config)["mode"] == "ALLOWLIST_ONLY"
    if own and (own in saved or not limited):
        return own
    return saved[0] if saved else None


__all__ = [
    "CHOICES",
    "Block",
    "Missed",
    "REASONS",
    "blocks",
    "by_reason",
    "cause",
    "missed",
    "own_phone",
    "plain",
    "policy_key",
    "to_send",
    "way",
    "write_to",
]
