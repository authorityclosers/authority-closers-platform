"""The Sales XRay CRM's WhatsApp inbox: numbers, conversations, sending, templates.

- A message from someone new becomes a lead through ``LeadDesk.ingest`` (so the
  organisation's own allocation rules pick the seller); a message from a lead goes on
  that lead's conversation. Messages are stored once (Meta's message id).
- Never a new lead (sx-wa-inbound-ignore, ``not_leads.py``): a sender whose number is an
  active member's profile phone or on the workspace's "Not leads" list. Their messages
  are kept, on a thread marked as team/partner with no lead (so no first reply).
- A seller (the lead's owner) or a manager replies. Free text only inside the 24-hour
  window; after it, an approved template, and only to someone who agreed to WhatsApp
  (they messaged the business, their lead form said yes, or the seller recorded their
  yes). Every send is a ``message`` event on the lead's history (never its text).
- Auto replies, per number: an instant first reply to a new ad lead whose form said
  yes to WhatsApp (an approved template with their first name), and a reply to a
  message that arrives outside work hours (inside the window, so plain text).

Message text is the customer's own data: it lives only in
``lead_desk_whatsapp_messages`` and is emptied when the lead leaves Lead Desk.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Awaitable, Callable, Collection, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID, uuid4, uuid5

from sqlalchemy import (
    ColumnElement,
    and_,
    delete,
    func,
    literal,
    or_,
    select,
    text,
    tuple_,
    update,
)
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk import merging, outreach, permission, purposes
from ac_platform.lead_desk.company_marks import is_open, open_company
from ac_platform.lead_desk.models import (
    Lead,
    LeadEvent,
    LeadWhatsAppCampaign,
    LeadWhatsAppCampaignMessage,
    LeadWhatsAppMedia,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
    LeadWhatsAppTemplate,
)
from ac_platform.lead_desk.store import ARRIVED, DeskError, LeadDesk, Viewer, owner_names
from ac_platform.lead_desk.whatsapp import (
    budget,
    cloud,
    counts,
    dispatch,
    hello,
    not_leads,
    template_news,
)
from ac_platform.lead_desk.whatsapp import template_rules as rules
from ac_platform.lead_desk.whatsapp.chatfile import PhoneFile
from ac_platform.partner_events.lead_events import consent_granted
from ac_platform.tenancy.roles import can

if TYPE_CHECKING:
    from ac_platform.lead_desk.ai_replies import gate
    from ac_platform.lead_desk.whatsapp import things

log = logging.getLogger(__name__)

OPT_IN: Final[str] = "whatsapp_opt_in"  # the lead event marker (kind "edited")
STATUS_ORDER: Final[dict[str, int]] = {"queued": 0, "sent": 1, "delivered": 2, "read": 3}
FIRST_REPLY_WITHIN: Final[timedelta] = timedelta(minutes=30)
OUT_OF_HOURS_EVERY: Final[timedelta] = timedelta(hours=12)
CONVERSATION_LIMIT: Final[int] = 200
OLDER_LIMIT: Final[int] = 100  # one more page of earlier messages
INBOX_LIMIT: Final[int] = 300
# Who gets the first reply: ad leads whose form said yes to WhatsApp, or every new lead
# (forms, ads, website, added by hand) once a manager confirms people agreed to WhatsApp.
FIRST_REPLY_WHO: Final[tuple[str, ...]] = ("form_yes", "every_lead")
# Every new lead means leads arriving one by one; a file or sheet import of old contacts
# never gets an automatic message, nor does test data.
EVERY_LEAD_SOURCES: Final[tuple[str, ...]] = ("manual", "referral", "webhook", "meta")
DEFAULT_CONFIG: Final[dict[str, Any]] = {
    "first_reply": {
        "on": False,
        "template": None,
        "language": None,
        "consent_question": None,
        "who": "form_yes",
        "agreed_by": None,
        "agreed_at": None,
        # Since when it is on: a lead from before missed nothing (reach.missed).
        "on_since": None,
        # A file from the workspace's WhatsApp files (0162): in the template's header when
        # it has one; otherwise sent after it while the chat is open. ``media_rules`` let
        # the stage or the ad form pick another file.
        "media_id": None,
        "media_rules": [],
    },
    "out_of_hours": {"on": False, "text": None},
}
MEDIA_RULES_LIMIT: Final[int] = 20
CONNECTED_AT: Final[str] = "connected_at"  # in a number's config: when it was last connected
ACCOUNT: Final[str] = "account"  # and what Meta said of its account since (setup.py)
# What an automatic message can fill in: the lead's first name and the business (auto_values).
AUTO_BLANKS: Final[int] = 2
TOO_MANY_BLANKS: Final[str] = (
    "This message has more blanks than their name and your business. Pick another one."
)


# Automatic hellos. WhatsApp bills a template, and somebody who just wrote needs none: inside
# their 24 hours only plain words go.
HELLOS: Final[tuple[str, ...]] = ("first_reply", "drip")


class WroteFirst(DeskError):
    """They wrote before this hello left, so it stays here; nothing is kept of it."""

    def __init__(self) -> None:
        super().__init__(409, "They wrote to you first, so no template is needed.")


# Meta's own limit on the offers one person gets, from all businesses together. It asks to wait
# a day at least before another try; each refusal makes the wait longer.
OFFERS_HELD: Final[tuple[str, ...]] = ("131049", "130472")
OFFER_WAITS: Final[tuple[timedelta, ...]] = (
    timedelta(days=1),
    timedelta(days=3),
    timedelta(days=7),
)
STILL_HELD: Final[str] = "WhatsApp still holds back offers to this person. Let them write first."


# How many leads one pass greets, and how many it looks through to find them: people who may
# not be messaged never take the place of those behind them.
FIRST_REPLIES_AT_ONCE: Final[int] = 50
FIRST_REPLY_LOOK: Final[int] = 500


def first_reply_sources(every: bool) -> tuple[str, ...]:
    return EVERY_LEAD_SOURCES if every else ("meta", "webhook")


def first_reply_fits(lead: Lead, now: datetime) -> bool:
    """A lead the instant first reply may greet: real (never test data, as the outreach
    guard and the welcome email already hold) and new, i.e. the person reached us within
    ``FIRST_REPLY_WITHIN``. New counts from when they sent it (``received_at``, a Meta
    form's created_time), not when it was filed: an old lead brought in later (a Meta
    backfill, a recovered lead) is not greeted weeks after it asked (store.ARRIVED)."""
    arrived = lead.received_at or lead.created_at
    return not lead.test_data and arrived >= now - FIRST_REPLY_WITHIN


def number_config(number: LeadWhatsAppNumber) -> dict[str, Any]:
    raw = number.config if isinstance(number.config, dict) else {}
    return {
        "first_reply": {**DEFAULT_CONFIG["first_reply"], **(raw.get("first_reply") or {})},
        "out_of_hours": {**DEFAULT_CONFIG["out_of_hours"], **(raw.get("out_of_hours") or {})},
    }


# ----- numbers ---------------------------------------------------------------------------


async def numbers(
    db: AsyncSession, tenant_id: UUID, *, active: bool = True
) -> list[LeadWhatsAppNumber]:
    query = select(LeadWhatsAppNumber).where(LeadWhatsAppNumber.tenant_id == tenant_id)
    if active:
        query = query.where(LeadWhatsAppNumber.status == "active")
    return list((await db.scalars(query.order_by(LeadWhatsAppNumber.created_at))).all())


async def number(db: AsyncSession, tenant_id: UUID, number_id: UUID) -> LeadWhatsAppNumber:
    row = await db.get(LeadWhatsAppNumber, number_id)
    if row is None or row.tenant_id != tenant_id or row.status != "active":
        raise DeskError(404, "That WhatsApp number isn't connected here.")
    return row


def token(cfg: cloud.WhatsAppConfig, row: LeadWhatsAppNumber) -> str:
    return cloud.unseal(cfg, row.token, phone_number_id=row.phone_number_id, what="token")


async def connect(
    desk: LeadDesk,
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    *,
    code: str,
    waba_id: str,
    phone_number_id: str,
) -> LeadWhatsAppNumber:
    """Embedded Signup finished in the page: swap its code and keep the number."""
    desk._require_manager()
    if not (cloud.META_ID.fullmatch(waba_id) and cloud.META_ID.fullmatch(phone_number_id)):
        raise DeskError(422, "WhatsApp didn't say which number. Connect again.")
    business_token = await api.exchange(code)
    return await connect_number(
        desk, cfg, api, business_token, waba_id=waba_id, phone_number_id=phone_number_id
    )


async def elsewhere(desk: LeadDesk, phone_number_id: str) -> bool:
    """The number is connected to another company here."""
    return (
        await desk.db.scalar(
            select(LeadWhatsAppNumber.tenant_id).where(
                LeadWhatsAppNumber.phone_number_id == phone_number_id,
                LeadWhatsAppNumber.status == "active",
                LeadWhatsAppNumber.tenant_id != desk.tenant_id,
            )
        )
    ) is not None


async def kept_pin(desk: LeadDesk, cfg: cloud.WhatsAppConfig, phone_number_id: str) -> str:
    """The PIN this number got here before, or else the one Sales XRay gives it."""
    box = await desk.db.scalar(
        select(LeadWhatsAppNumber.pin)
        .where(
            LeadWhatsAppNumber.tenant_id == desk.tenant_id,
            LeadWhatsAppNumber.phone_number_id == phone_number_id,
            LeadWhatsAppNumber.pin.is_not(None),
        )
        .order_by(LeadWhatsAppNumber.updated_at.desc())
        .limit(1)
    )
    if isinstance(box, Mapping):
        try:
            return cloud.unseal(cfg, box, phone_number_id=phone_number_id, what="pin")
        except cloud.WhatsAppError:
            pass  # sealed with a key from before
    return cloud.own_pin(cfg, phone_number_id)


async def keep_number(
    desk: LeadDesk,
    cfg: cloud.WhatsAppConfig,
    business_token: str,
    *,
    waba_id: str,
    phone_number_id: str,
    facts: Mapping[str, str],
) -> LeadWhatsAppNumber:
    """One number of this company with its sealed token; nothing is asked of Meta here."""
    row = await desk.db.scalar(
        select(LeadWhatsAppNumber)
        .where(
            LeadWhatsAppNumber.tenant_id == desk.tenant_id,
            LeadWhatsAppNumber.phone_number_id == phone_number_id,
            LeadWhatsAppNumber.status == "active",
        )
        .with_for_update()
    )
    sealed = cloud.seal(cfg, business_token, phone_number_id=phone_number_id, what="token")
    if row is None:
        row = LeadWhatsAppNumber(
            id=uuid4(),
            tenant_id=desk.tenant_id,
            waba_id=waba_id,
            phone_number_id=phone_number_id,
            config=await budget.carried(desk.db, desk.tenant_id, phone_number_id),
            status="active",
            connected_by_person_id=desk.viewer.person_id,
            created_at=desk.now,
            token=sealed,
        )
        desk.db.add(row)
    row.waba_id = waba_id
    row.token = sealed
    row.display_number = facts["display_number"]
    row.verified_name = facts["verified_name"] or None
    row.quality = facts["quality"] or None
    # A refusal from before this connection says nothing about it (reach.blocks).
    config = {**(row.config or {}), CONNECTED_AT: desk.now.isoformat()}
    config.pop(ACCOUNT, None)
    row.config = config
    row.updated_at = desk.now
    await desk.db.flush()
    return row


async def connect_number(
    desk: LeadDesk,
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    business_token: str,
    *,
    waba_id: str,
    phone_number_id: str,
    register: bool = True,
) -> LeadWhatsAppNumber:
    """Connect one number in one go (the page's own way is step by step, ``setup.py``).
    ``register=False`` keeps a number Meta registered already (its dashboard test number,
    dev only), with no PIN of ours. A number that is also on the WhatsApp Business app is
    never registered: it is already, and registering again would take it off the phone."""
    if await elsewhere(desk, phone_number_id):
        raise DeskError(409, "This WhatsApp number is connected to another organisation.")
    facts = await api.number(phone_number_id, business_token)
    if facts.get("on_app") == "yes" or facts.get("live") == "yes":
        register = False
    await api.subscribe(waba_id, business_token)
    pin = await kept_pin(desk, cfg, phone_number_id) if register else None
    if pin is not None:
        await api.register(phone_number_id, business_token, pin)
    row = await keep_number(
        desk,
        cfg,
        business_token,
        waba_id=waba_id,
        phone_number_id=phone_number_id,
        facts=facts,
    )
    if pin is not None:
        row.pin = cloud.seal(cfg, pin, phone_number_id=phone_number_id, what="pin")
        await desk.db.flush()
    if facts.get("on_app") == "yes":
        # Meta keeps a WhatsApp Business app number on the API only if its contacts and
        # history are asked for within 24 hours of joining.
        for kind in ("smb_app_state_sync", "history"):
            try:
                await api.sync_app_data(phone_number_id, business_token, kind)
            except cloud.WhatsAppError as error:
                log.warning("whatsapp %s sync not started for %s: %s", kind, row.id, error)
    return row


async def disconnect(desk: LeadDesk, number_id: UUID) -> None:
    desk._require_manager()
    row = await number(desk.db, desk.tenant_id, number_id)
    row.status = "disconnected"
    row.disconnected_at = desk.now
    row.updated_at = desk.now
    await desk.db.flush()


def save_auto_replies(
    row: LeadWhatsAppNumber,
    settings: Mapping[str, Any],
    approved: set[tuple[str, str]],
    *,
    by: UUID | None = None,
    now: datetime | None = None,
    files: Mapping[UUID, str] | None = None,
    headers: Mapping[tuple[str, str], str | None] | None = None,
    blanks: Mapping[tuple[str, str], int] | None = None,
) -> None:
    """A manager's auto replies for one number. A first reply needs an approved template,
    and either the lead form's WhatsApp consent question (ad leads who said yes) or, for
    every new lead, the manager's word that the people who reach them agreed to WhatsApp
    (kept with who gave it and when). ``files`` are the workspace's live files (id: kind)
    and ``headers`` each approved template's file header, if any: a template with a file
    header needs a file of that kind. ``blanks`` says how many parts each one has: an
    automatic message fills in two at most (``auto_values``)."""
    first = dict(settings.get("first_reply") or {})
    late = dict(settings.get("out_of_hours") or {})
    before = number_config(row)["first_reply"]
    who = str(first.get("who") or "form_yes")
    if who not in FIRST_REPLY_WHO:
        raise DeskError(422, "Choose who gets the first reply.")
    question = str(first.get("consent_question") or "").strip()[:200] or None
    agreed_by, agreed_at = None, None
    known = dict(files or {})
    media_id = first.get("media_id")
    if media_id is not None and UUID(str(media_id)) not in known:
        raise DeskError(422, "Pick a file from your WhatsApp files.")
    rules: list[dict[str, str]] = []
    for rule in list(first.get("media_rules") or [])[:MEDIA_RULES_LIMIT]:
        rule = dict(rule)
        file_id = rule.get("media_id")
        stage = str(rule.get("stage") or "").strip()[:16]
        form = str(rule.get("form") or "").strip()[:120]
        if not (stage or form) or file_id is None:
            raise DeskError(422, "Each file rule needs a stage or an ad form, and a file.")
        if UUID(str(file_id)) not in known:
            raise DeskError(422, "Pick a file from your WhatsApp files.")
        rules.append({"stage": stage, "form": form, "media_id": str(file_id)})
    if first.get("on"):
        pair = (str(first.get("template") or ""), str(first.get("language") or ""))
        if pair not in approved:
            raise DeskError(422, "Pick an approved template for the first reply.")
        if (blanks or {}).get(pair, 0) > AUTO_BLANKS:
            raise DeskError(422, TOO_MANY_BLANKS)
        needs = (headers or {}).get(pair)
        if needs:
            chosen = [UUID(str(media_id))] if media_id is not None else []
            chosen += [UUID(rule["media_id"]) for rule in rules]
            if not chosen:
                raise DeskError(422, f"This template sends a {needs}: pick the file.")
            if any(known[file_id] != needs for file_id in chosen):
                raise DeskError(422, f"This template sends a {needs}: pick a {needs}.")
        if who == "every_lead":
            if not first.get("agreed"):
                raise DeskError(
                    422,
                    "Confirm that the people who reach you agreed to hear from you on "
                    "WhatsApp: WhatsApp allows a first message only then.",
                )
            kept = before.get("on") and before.get("who") == "every_lead"
            agreed_by = before.get("agreed_by") if kept else (str(by) if by else None)
            agreed_at = before.get("agreed_at") if kept else (now or datetime.now(UTC)).isoformat()
        elif not question:
            raise DeskError(
                422,
                "Name the lead form question where people agree to WhatsApp: the first "
                "reply goes only to those who said yes.",
            )
    on_since = None
    if first.get("on"):
        # On before this was kept: the manager's word is as old as the switch, or unknown.
        on_since = (
            before.get("on_since") or before.get("agreed_at")
            if before.get("on")
            else (now or datetime.now(UTC)).isoformat()
        )
    first["consent_question"] = question
    text_value = str(late.get("text") or "").strip()
    if late.get("on") and not text_value:
        raise DeskError(422, "Write the reply for messages that arrive after hours.")
    late["text"] = text_value[:1000] or None
    row.config = {
        **(row.config or {}),
        "first_reply": {
            "on": bool(first.get("on")),
            "template": first.get("template") or None,
            "language": first.get("language") or None,
            "consent_question": first.get("consent_question") or None,
            "who": who,
            "agreed_by": agreed_by,
            "agreed_at": agreed_at,
            "on_since": on_since,
            "media_id": str(media_id) if media_id is not None else None,
            "media_rules": rules,
        },
        "out_of_hours": {"on": bool(late.get("on")), "text": late["text"]},
    }


# ----- receiving -------------------------------------------------------------------------


@dataclass(slots=True)
class Received:
    messages: int = 0
    echoes: int = 0
    changes: int = 0  # edited or deleted by whoever wrote them
    leads_created: int = 0
    statuses: int = 0
    templates: int = 0
    stops: int = 0
    # Kept with no lead: a team member or a number on the Not leads list (not_leads.py).
    not_leads: int = 0
    # The line the person who connects a number sends it (hello.py): number and message.
    hellos: list[tuple[UUID, UUID]] = field(default_factory=list)
    # Of a message nobody here knows: another tool's, or ours before its send was saved
    # (``again.py``).
    unknown: list[cloud.Status] = field(default_factory=list)


async def _heard(
    db: AsyncSession,
    lead: Lead,
    words: str | None,
    message_id: UUID | None,
    at: datetime | None,
    *,
    now: datetime,
    wa_id: str,
) -> None:
    """What may be a stop, a plain no, or their later yes, kept on the lead
    (``ai_replies.gate``)."""
    from ac_platform.lead_desk.ai_replies import gate

    phone = cloud.e164(wa_id)
    await gate.heard(
        db, lead, "whatsapp", words, message_id=message_id, written=at, now=now, phone=phone
    )


# Nobody can read what is in these, so they lift no doubt whether they want more messages.
_UNREAD: Final[tuple[str, ...]] = ("audio", "reaction", "unsupported")


async def _seen(
    db: AsyncSession,
    lead: Lead,
    message: cloud.Inbound,
    message_id: UUID,
    *,
    now: datetime,
) -> None:
    """A photo, a file, a place or an order of theirs: they go on with the chat, unless the words
    under it may ask for no more."""
    from ac_platform.lead_desk.ai_replies import gate
    from ac_platform.lead_desk.ai_replies import rules as ai_rules

    if message.kind in _UNREAD:
        return
    words = message.body
    if ai_rules.opt_out(words) or ai_rules.may_stop(words):
        if await gate.rest(db, lead, "whatsapp", message_id, written=message.at, now=now):
            await gate.ring(db, lead, "whatsapp", now)
        return
    how = "They wrote again (WhatsApp). Automatic messages may go again"
    await gate.ease(db, lead, how, written=message.at, now=now)


async def _reached(db: AsyncSession, wamid: str, now: datetime) -> None:
    """Meta says that a message reached them: an answer a teammate wrote in the app lifts what
    may have been a stop, if it was on their screen. Taken by Meta is not enough: it may come
    back as failed minutes later."""
    from ac_platform.lead_desk.ai_replies import gate

    message = await db.scalar(
        select(LeadWhatsAppMessage).where(
            LeadWhatsAppMessage.wamid == wamid,
            LeadWhatsAppMessage.direction == "out",
            LeadWhatsAppMessage.auto.is_(None),
            LeadWhatsAppMessage.sent_by_person_id.is_not(None),
        )
    )
    lead = (
        await db.get(Lead, message.lead_id)
        if message is not None and message.lead_id is not None
        else None
    )
    if message is not None and lead is not None and lead.tenant_id == message.tenant_id:
        lead = await merging.live(db, lead)
        await gate.reached(db, lead, message.id, message.created_at, now=now)


async def _fixed_text_fits(db: AsyncSession, message: LeadWhatsAppMessage, now: datetime) -> bool:
    """Not to somebody who said stop or no, and not on a message the AI answers."""
    from ac_platform.lead_desk.ai_replies import gate

    return await gate.may_send_fixed(
        db, message.lead_id, "whatsapp", now
    ) and not await gate.ai_has(
        db, message.lead_id, "whatsapp", message.id, message.body, message.created_at, now
    )


async def _ai_answers(db: AsyncSession, tenant_id: UUID) -> bool:
    """The AI answers this workspace's WhatsApp by itself, a plain hello too."""
    from ac_platform.lead_desk.ai_replies import gate

    return await gate.ai_on(db, tenant_id, "whatsapp")


async def _first_reply_fits(db: AsyncSession, lead: Lead, now: datetime) -> bool:
    """Nobody who said stop, on any channel, gets a first reply."""
    from ac_platform.lead_desk.ai_replies import gate

    return await gate.may_send_fixed(db, lead.id, "whatsapp", now)


def _says_stop(words: str | None, *, tapped: bool = False) -> bool:
    """A plain stop; of a button they tapped, everything that says so."""
    from ac_platform.lead_desk.ai_replies import intent

    said = intent.tapped_stop(words) if tapped else intent.asked_to_stop(words)
    return said or rules.is_stop_button(words)


def _tapped(message: cloud.Inbound) -> str:
    """The id of the button or the row they tapped, as words."""
    choice = str((message.media or {}).get(cloud.CHOICE) or "")
    if message.kind == "button" and not choice:
        return message.body or ""  # a button of a template: its words are all there is
    return choice.replace("_", " ").replace("-", " ")


async def _stop_word(
    db: AsyncSession,
    row: LeadWhatsAppNumber,
    lead: Lead,
    words: str | None,
    *,
    now: datetime,
    wa_id: str,
    message_id: UUID | None,
    written: datetime | None,
    tapped: str | None = None,
) -> bool:
    """They wrote STOP or another plain command ("message band karo", "don't message me"), or
    tapped a button that says so (``tapped``: its id, as words): their no is recorded on the lead,
    so nobody writes to them again until they say yes (whether or not AI replies are on). Said
    inside a longer message, the same no holds only what is automatic (``gate``). What only may
    be a stop is none of this (``_heard``)."""
    from ac_platform.lead_desk.ai_replies import gate
    from ac_platform.lead_desk.ai_replies import rules as ai_rules

    said = gate.Wrote(message_id, written or now, now)
    plain = _says_stop(words, tapped=bool(tapped)) or _says_stop(tapped, tapped=True)
    if not plain and not ai_rules.firm_stop(words):
        return False
    firm, how = None, "They wrote STOP on WhatsApp"
    if not plain or await gate.yes_to(db, lead, "whatsapp", said) is not None:
        firm, how = await gate.firmly(db, lead, words), f"{gate.ASKED} on WhatsApp"
    return await _record_no(db, row, lead, how, now=now, wa_id=wa_id, firm=firm, said=said)


# Kinds whose words are the person's own: written, or a button or a row they tapped.
SAID: Final[tuple[str, ...]] = ("text", "button", "interactive")


async def _by_number(
    db: AsyncSession, row: LeadWhatsAppNumber, message: cloud.Inbound
) -> cloud.Inbound:
    """Somebody whose number WhatsApp keeps back this time, but gave with an earlier message:
    the chat goes on under that number."""
    if not cloud.hidden(message.wa_id) or message.user_id is None:
        return message
    known = await db.scalar(
        select(LeadWhatsAppMessage.wa_id)
        .where(
            LeadWhatsAppMessage.tenant_id == row.tenant_id,
            LeadWhatsAppMessage.media[USER].as_string() == message.user_id,
            _numbered(),
        )
        .order_by(LeadWhatsAppMessage.created_at.desc())
        .limit(1)
    )
    return replace(message, wa_id=known) if known else message


async def _lead_at(db: AsyncSession, row: LeadWhatsAppNumber, wa_id: str) -> Lead | None:
    """The lead behind a number, or behind the stand-in for one we don't have."""
    if cloud.hidden(wa_id):
        found = select(Lead).where(
            Lead.id.in_(
                select(LeadWhatsAppMessage.lead_id).where(
                    LeadWhatsAppMessage.tenant_id == row.tenant_id,
                    LeadWhatsAppMessage.wa_id == wa_id,
                )
            )
        )
    else:
        found = select(Lead).where(Lead.phone == cloud.e164(wa_id))
    lead = await db.scalar(found.where(Lead.tenant_id == row.tenant_id).limit(1))
    # Merged into another lead: the chat goes on there.
    return await merging.live(db, lead) if lead is not None else None


async def _late(
    db: AsyncSession,
    row: LeadWhatsAppNumber,
    message: cloud.Inbound,
    media: Mapping[str, Any] | None,
    direction: str,
    lead: Lead | None,
) -> LeadWhatsAppMessage | None:
    """A message whose edit or delete came before it: it takes the place kept for it, with
    that change. None for one that is simply here already."""
    kept = await db.scalar(
        select(LeadWhatsAppMessage)
        .where(
            LeadWhatsAppMessage.tenant_id == row.tenant_id,
            LeadWhatsAppMessage.wamid == message.wamid,
            LeadWhatsAppMessage.direction == direction,
            LeadWhatsAppMessage.erased_at.is_(None),
        )
        .with_for_update()
    )
    if kept is None or not (kept.media or {}).get(EARLY):
        return None
    own = (EDITED, EDIT_CAME, DELETED)
    marks = {key: value for key, value in (kept.media or {}).items() if key in own}
    before = [message.body, *((kept.media or {}).get(BEFORE) or [])]
    kept.media = {**(media or {}), **marks, BEFORE: before[-10:]}
    kept.kind, kept.meta_time, kept.wa_id = message.kind, message.at, message.wa_id
    if lead is not None:
        kept.lead_id = lead.id
    await db.flush()
    return kept


async def _change(
    db: AsyncSession, row: LeadWhatsAppNumber, change: cloud.Change, *, now: datetime
) -> tuple[LeadWhatsAppMessage | None, bool]:
    """An edit or a delete, on the message itself: no new message. The words from before stay
    beside it. Answers the message, and whether anything is new."""
    message = await db.scalar(
        select(LeadWhatsAppMessage)
        .where(
            LeadWhatsAppMessage.tenant_id == row.tenant_id,
            LeadWhatsAppMessage.wamid == change.wamid,
            LeadWhatsAppMessage.direction == change.direction,
        )
        .with_for_update()
    )
    if message is None or message.erased_at is not None:
        return message, False
    kept = dict(message.media or {})
    at = change.at.isoformat()
    if (
        kept.get(DELETED)
        or str(kept.get(EDITED) or "") >= at
        or not (change.deleted or change.body)
    ):
        return message, False
    kept[BEFORE] = [*(kept.get(BEFORE) or []), message.body][-10:]
    kept[DELETED if change.deleted else EDITED] = at
    kept[EDIT_CAME] = now.isoformat()
    message.media, message.body = kept, change.body
    await db.flush()
    return message, True


STOPPED_OFFERS: Final[str] = outreach.STOPPED_OFFERS
OFFERS_OFF: Final[str] = "131050"  # Meta: this person stopped this business's offers


async def _record_no(
    db: AsyncSession,
    row: LeadWhatsAppNumber,
    lead: Lead,
    how: str,
    *,
    now: datetime,
    wa_id: str,
    firm: Mapping[str, Any] | None = None,
    said: gate.Wrote | None = None,
) -> bool:
    """Their no to WhatsApp, kept on the lead; False when it stands there already. ``firm``: said
    inside a longer message, or dated before a yes that was here already (``ai_replies.gate``),
    each on its own line; a plain no is written over such a one. ``said``: which message, and
    when it was. A no that a seller noted is not theirs."""
    from ac_platform.lead_desk.ai_replies import gate

    desk = LeadDesk(
        db,
        Viewer(
            person_id=row.connected_by_person_id,
            tenant_id=row.tenant_id,
            role="system",
            name="WhatsApp",
        ),
        now=await gate.behind(db, lead, now),
    )
    # Written from the number of a lead merged into this one: the line notes it (merging.py), so
    # their no goes back with that lead. It is written also when this lead's own answer is no.
    phone = cloud.e164(wa_id)
    came_with = await merging.came_with(desk, {phone: lead})
    if not came_with and await permission.has_stopped(desk, lead):
        return False
    desk._event(
        lead,
        "edited",
        {
            OPT_IN: False,
            "how": how,
            **(firm or {}),
            **(said.mark() if said is not None else {}),
            **merging.mark(came_with.get(phone)),
        },
        actor=None,
    )
    await db.flush()
    if firm is not None:
        # Behind Meta's own word stands no message of theirs that the AI could hand over.
        await gate.ring(db, lead, "whatsapp", now, always=how == STOPPED_OFFERS)
    return True


async def receive(db: AsyncSession, delivery: cloud.Delivery, *, now: datetime) -> Received:
    """File one webhook delivery (the caller commits)."""
    from ac_platform.lead_desk.ai_replies import changed as answers_changed
    from ac_platform.lead_desk.ai_replies import gate

    out = Received()
    by_number: dict[str, LeadWhatsAppNumber | None] = {}

    async def find(phone_number_id: str) -> LeadWhatsAppNumber | None:
        if phone_number_id not in by_number:
            by_number[phone_number_id] = await db.scalar(
                select(LeadWhatsAppNumber).where(
                    LeadWhatsAppNumber.phone_number_id == phone_number_id,
                    LeadWhatsAppNumber.status == "active",
                )
            )
        return by_number[phone_number_id]

    for message in delivery.inbound:
        row = await find(message.phone_number_id)
        if row is None:
            continue
        message = await _by_number(db, row, message)
        mark = (message.media or {}).get(cloud.ASIDE)
        if mark == cloud.NEW_NUMBER and await _lead_at(db, row, message.wa_id) is None:
            continue  # nobody we talk to
        hi = mark is None and message.kind == "text" and hello.is_it(row.config, message.body, now)
        if hi:
            # Trying out the number: it makes nobody a lead.
            lead, created = await _lead_at(db, row, message.wa_id), False
        else:
            lead, created = await lead_for(db, row, message, now=now)
        media = message.media
        if message.user_id:
            media = {**(media or {}), USER: message.user_id}
        if message.profile_name and lead is not None and not named(lead):
            media = {**(media or {}), PROFILE: message.profile_name[:80]}
        if message.kind in SAID and _says_stop(_tapped(message), tapped=True):
            media = {**(media or {}), cloud.STOPPED: True}
        inserted = await db.execute(
            insert(LeadWhatsAppMessage)
            .values(
                id=uuid4(),
                tenant_id=row.tenant_id,
                number_id=row.id,
                lead_id=lead.id if lead else None,
                wa_id=message.wa_id,
                direction="in",
                wamid=message.wamid,
                kind=message.kind,
                body=message.body,
                media=media,
                status="received",
                meta_time=message.at,
                created_at=now,
            )
            .on_conflict_do_nothing(
                index_elements=["wamid"], index_where=LeadWhatsAppMessage.wamid.is_not(None)
            )
            .returning(LeadWhatsAppMessage.id)
        )
        first = inserted.first()
        filed: UUID | None = first[0] if first is not None else None
        if filed is not None and (media or {}).get(cloud.TYPE):
            # Its name only, never what it says.
            log.info("whatsapp message of a kind we don't show: %s", (media or {})[cloud.TYPE])
        if hi and filed is not None:
            out.hellos.append((row.id, filed))
        late = None
        if filed is None:
            late = await _late(db, row, message, media, "in", lead)
            filed = late.id if late is not None else None
        if filed is not None:
            out.messages += 1
            out.leads_created += created
            out.not_leads += lead is None
            if lead is not None:
                lead.updated_at = now
                # Their message answers our newest touch on WhatsApp (v1.95, outreach.py).
                if mark not in (cloud.NEW_NUMBER, cloud.UNSHOWN):
                    await outreach.link_reply(
                        db,
                        row.tenant_id,
                        lead.id,
                        "whatsapp",
                        message.at or now,
                        {"table": "whatsapp", "id": str(filed)},
                    )
                came = await gate.arrival(db, lead, "whatsapp", filed, now)
                if came > now and late is None:
                    its = LeadWhatsAppMessage.id == filed
                    await db.execute(update(LeadWhatsAppMessage).where(its).values(created_at=came))
                if message.kind in SAID and mark is None:
                    if await _stop_word(
                        db,
                        row,
                        lead,
                        message.body,
                        now=came,
                        wa_id=message.wa_id,
                        message_id=filed,
                        written=message.at,
                        tapped=_tapped(message),
                    ):
                        out.stops += 1
                    await _heard(
                        db,
                        lead,
                        message.body,
                        filed,
                        message.at,
                        now=came,
                        wa_id=message.wa_id,
                    )
                    if late is not None and late.body:
                        # What they changed it to had come before it.
                        if await _stop_word(
                            db,
                            row,
                            lead,
                            late.body,
                            now=came,
                            wa_id=late.wa_id,
                            message_id=late.id,
                            written=message.at,
                        ):
                            out.stops += 1
                        await _heard(
                            db, lead, late.body, late.id, message.at, now=came, wa_id=late.wa_id
                        )
                elif mark not in (cloud.NEW_NUMBER, cloud.UNSHOWN):
                    await _seen(db, lead, message, filed, now=came)
    for change in delivery.changes:
        row = await find(change.phone_number_id)
        if row is None:
            continue
        changed, new = await _change(db, row, change, now=now)
        lead, words, wa = None, change.body, ""
        if changed is None and (change.deleted or change.body):
            # Its message isn't here: it comes later, or never. Kept in its place.
            who = await _by_number(db, row, change.who)
            wa = who.wa_id
            lead = await _lead_at(db, row, wa)
            mark = DELETED if change.deleted else EDITED
            alone = await db.execute(
                insert(LeadWhatsAppMessage)
                .values(
                    id=uuid4(),
                    tenant_id=row.tenant_id,
                    number_id=row.id,
                    lead_id=lead.id if lead else None,
                    wa_id=wa,
                    direction=change.direction,
                    wamid=change.wamid,
                    kind="unsupported",
                    body=change.body,
                    media={
                        cloud.ASIDE: cloud.EDITED,
                        EARLY: True,
                        mark: change.at.isoformat(),
                        EDIT_CAME: now.isoformat(),
                        **({USER: who.user_id} if who.user_id else {}),
                    },
                    status="received" if change.direction == "in" else "sent",
                    meta_time=change.at,
                    created_at=now,
                )
                .on_conflict_do_nothing(
                    index_elements=["wamid"], index_where=LeadWhatsAppMessage.wamid.is_not(None)
                )
                .returning(LeadWhatsAppMessage.id)
            )
            new = alone.first() is not None
        elif new and changed is not None and changed.lead_id is not None:
            wa = changed.wa_id
            lead = await db.get(Lead, changed.lead_id)
            lead = await merging.live(db, lead) if lead is not None else None
        out.changes += new
        if not new or lead is None or change.direction != "in":
            continue
        prepared = await answers_changed.hold(db, lead, changed) if changed is not None else []
        if words:
            # A stop written into an earlier message is a stop.
            its_id = changed.id if changed is not None else None
            came = await gate.arrival(db, lead, "whatsapp", its_id, now)
            if came > now and changed is not None:
                changed.media = {**(changed.media or {}), EDIT_CAME: came.isoformat()}
            if await _stop_word(
                db,
                row,
                lead,
                words,
                now=came,
                wa_id=wa,
                message_id=its_id,
                written=change.at,
            ):
                out.stops += 1
            await _heard(db, lead, words, its_id, change.at, now=came, wa_id=wa)
        if changed is not None:
            before = ((changed.media or {}).get(BEFORE) or [None])[-1]
            await answers_changed.heard(db, lead, changed, before, prepared, now=now)
    for echo in delivery.echoes:
        # Sent from the WhatsApp Business app on the phone: kept in the chat, never a new
        # lead (the business wrote it, the person didn't).
        row = await find(echo.phone_number_id)
        if row is None:
            continue
        echo = await _by_number(db, row, echo)
        phone = cloud.e164(echo.wa_id)
        lead = None
        if not await not_leads.listed(db, row.tenant_id, phone):
            lead = await _lead_at(db, row, echo.wa_id)
        inserted = await db.execute(
            insert(LeadWhatsAppMessage)
            .values(
                id=uuid4(),
                tenant_id=row.tenant_id,
                number_id=row.id,
                lead_id=lead.id if lead else None,
                wa_id=echo.wa_id,
                direction="out",
                wamid=echo.wamid,
                kind=echo.kind,
                body=echo.body,
                media=echo.media,
                status="sent",
                meta_time=echo.at,
                status_at=echo.at,
                created_at=now,
            )
            .on_conflict_do_nothing(
                index_elements=["wamid"], index_where=LeadWhatsAppMessage.wamid.is_not(None)
            )
            .returning(LeadWhatsAppMessage.id)
        )
        if (
            inserted.first() is not None
            or await _late(db, row, echo, echo.media, "out", lead) is not None
        ):
            out.echoes += 1
            if lead is not None:
                # It may be an away text of the phone, or another tool's: nobody can say that a
                # person has read what they wrote, so no doubt is lifted by it (``gate.answered``).
                lead.updated_at = now
    for status in delivery.statuses:
        # A voice note they listened to: read, and marked as played.
        played = status.status == "played"
        if played:
            status = replace(status, status="read")
            heard_note = await db.scalar(
                select(LeadWhatsAppMessage)
                .where(
                    LeadWhatsAppMessage.wamid == status.wamid,
                    LeadWhatsAppMessage.direction == "out",
                    LeadWhatsAppMessage.erased_at.is_(None),
                )
                .with_for_update()
            )
            if heard_note is not None and not (heard_note.media or {}).get(PLAYED):
                heard_note.media = {**(heard_note.media or {}), PLAYED: status.at.isoformat()}
                await db.flush()
        rank = STATUS_ORDER.get(status.status)
        query = update(LeadWhatsAppMessage).where(
            LeadWhatsAppMessage.wamid == status.wamid, LeadWhatsAppMessage.direction == "out"
        )
        if status.status == "failed":
            query = query.values(
                status="failed",
                error_code=status.error_code,
                error_title=status.error_title,
                status_at=status.at,
            )
        else:
            later = [name for name, order in STATUS_ORDER.items() if order < (rank or 0)]
            query = query.where(LeadWhatsAppMessage.status.in_(later)).values(
                status=status.status, status_at=status.at
            )
        result = await db.execute(query)
        moved = int(getattr(result, "rowcount", 0) or 0)
        out.statuses += moved
        if moved and status.status in ("delivered", "read"):
            await _reached(db, status.wamid, now)
        if status.error_code == OFFERS_OFF:
            row = await find(status.phone_number_id)
            message_row = await db.scalar(
                select(LeadWhatsAppMessage).where(
                    LeadWhatsAppMessage.wamid == status.wamid,
                    LeadWhatsAppMessage.direction == "out",
                )
            )
            lead = (
                await db.get(Lead, message_row.lead_id)
                if message_row is not None and message_row.lead_id is not None
                else None
            )
            lead = await merging.live(db, lead) if lead is not None else None
            if (
                row is not None
                and lead is not None
                and message_row is not None
                and lead.tenant_id == row.tenant_id
            ):
                came = await gate.arrival(db, lead, "whatsapp", None, now)
                said = gate.Wrote(message_row.id, status.at or now, came)
                # Meta tells the same thing more than once; what was said since then stands.
                if not await gate.known(db, lead, said):
                    doubt = await gate.yes_to(db, lead, "whatsapp", said) is not None
                    out.stops += await _record_no(
                        db,
                        row,
                        lead,
                        STOPPED_OFFERS,
                        now=came,
                        wa_id=message_row.wa_id,
                        firm=await gate.firmly(db, lead, None) if doubt else None,
                        said=said,
                    )
        # The same state on the touch (v1.95), and on an outside sender's touch for a wamid
        # Sales X-Ray never sent itself (sx-engage on the same number, outreach.py).
        copied = await outreach.copy_whatsapp_status(
            db,
            status.wamid,
            status.status,
            status.at or now,
            str(status.error_code) if status.error_code is not None else None,
            now,
        )
        if not (moved or copied) and status.status != "sent":
            # Or one that is told a second time: that one is found at the first look.
            out.unknown.append(replace(status, status="played") if played else status)
    for news in delivery.templates:
        for template in (
            await db.scalars(
                select(LeadWhatsAppTemplate)
                .where(
                    LeadWhatsAppTemplate.waba_id == news.waba_id,
                    LeadWhatsAppTemplate.meta_id == news.meta_id,
                )
                .with_for_update()
            )
        ).all():
            before, kind_before = template.status, template.category
            if news.status:
                template.status = rules.standing(news.status)
                template.rejected_reason = rules.keep_reason(news.reason, news.note)
            if news.category and news.category != template.category:
                template.components = rules.with_ours(
                    template.components,
                    asked=rules.asked(template.components) or template.category,
                )
                if template.category == "MARKETING":
                    # What went out as an offer keeps its price (budget.py).
                    await budget.keep_price(
                        db, template, [(template.name, template.language)], now=now
                    )
                template.category = news.category
            if news.quality:
                template.quality = news.quality
            template.updated_at = now
            await template_news.tell(db, template, before=before, kind_before=kind_before, now=now)
            out.templates += 1
    for wish in delivery.preferences:
        row = await find(wish.phone_number_id)
        # Allowing offers again inside WhatsApp is no yes to us: they say that themselves.
        if row is None or not wish.stop:
            continue
        about = await _by_number(
            db,
            row,
            cloud.Inbound(
                wish.phone_number_id, wish.wa_id, "", "", None, None, wish.at, None, wish.user_id
            ),
        )
        lead = await _lead_at(db, row, about.wa_id)
        # Meta tells the same thing more than once; what they said since then stands.
        if lead is not None and await gate.told(db, lead, STOPPED_OFFERS, wish.at or now, now):
            continue
        if lead is not None and await _record_no(
            db,
            row,
            lead,
            STOPPED_OFFERS,
            now=now,
            wa_id=about.wa_id,
            said=gate.Wrote(None, wish.at or now, now),
        ):
            out.stops += 1
    for account in delivery.accounts:
        for row in (
            await db.scalars(
                select(LeadWhatsAppNumber)
                .where(
                    LeadWhatsAppNumber.waba_id == account.waba_id,
                    LeadWhatsAppNumber.status == "active",
                )
                .with_for_update(key_share=True)
            )
        ).all():
            config = dict(row.config or {})
            if account.state == "free":
                config.pop(ACCOUNT, None)
            else:
                config[ACCOUNT] = {
                    "state": account.state,
                    "event": account.event,
                    "at": now.isoformat(),
                    "until": account.until.isoformat() if account.until else None,
                }
            row.config = config
            row.updated_at = now
    for display, rating in delivery.quality:
        await db.execute(
            update(LeadWhatsAppNumber)
            .where(
                LeadWhatsAppNumber.display_number == display,
                LeadWhatsAppNumber.status == "active",
            )
            .values(quality=rating, updated_at=now)
        )
    return out


async def lead_for(
    db: AsyncSession, row: LeadWhatsAppNumber, message: cloud.Inbound, *, now: datetime
) -> tuple[Lead | None, bool]:
    """The lead this person is, or a new lead shared out by the organisation's rules, or
    None for a team member or a number on the Not leads list (``not_leads.py``)."""
    if cloud.hidden(message.wa_id):
        return await _lead_without_number(db, row, message, now=now)
    phone = cloud.e164(message.wa_id)
    skip = await not_leads.skip_for(db, row.tenant_id, phone)
    if skip is not None and skip.why == "list":
        return None, False
    lead = await db.scalar(select(Lead).where(Lead.tenant_id == row.tenant_id, Lead.phone == phone))
    if lead is not None:
        return await merging.live(db, lead), False
    if skip is not None:
        return None, False
    return await _new_lead(db, row, message.profile_name or phone, message.wa_id, now=now)


async def _new_lead(
    db: AsyncSession, row: LeadWhatsAppNumber, name: str, wa: str, *, now: datetime
) -> tuple[Lead | None, bool]:
    """Somebody who writes to this number, filed and shared out like any new lead."""
    desk = LeadDesk(
        db,
        Viewer(
            person_id=row.connected_by_person_id,
            tenant_id=row.tenant_id,
            role="system",
            name="WhatsApp",
        ),
        now=now,
    )
    lead, outcome = await desk.ingest(
        {"name": name, "phone": cloud.e164(wa)},
        source="webhook",
        source_label=f"WhatsApp · {row.display_number}"[:120],
        source_ref=f"wa:{wa}",
        actor=None,
    )
    return lead, outcome == "created"


async def treat_as_lead(desk: LeadDesk, number_id: UUID, wa: str, *, command_id: UUID) -> Lead:
    """Somebody whose chat stands under Team & partners is a lead after all: their number
    leaves the Not leads list, the lead with this number (or a new one) gets the chat with
    everything in it, and what they write next goes there. Owners and admins."""
    if not can(desk.viewer.role, "org.manage"):
        raise DeskError(403, "Only owners and admins can make this chat a lead.")
    phone = cloud.e164(wa)
    row = await desk.db.get(LeadWhatsAppNumber, number_id)
    mine = and_(
        LeadWhatsAppMessage.tenant_id == desk.tenant_id,
        LeadWhatsAppMessage.wa_id == wa,
        LeadWhatsAppMessage.erased_at.is_(None),
    )
    here = await desk.db.scalar(
        select(LeadWhatsAppMessage.id).where(mine, LeadWhatsAppMessage.number_id == number_id)
    )
    if row is None or row.tenant_id != desk.tenant_id or here is None or cloud.hidden(wa):
        raise DeskError(404, TEAM_CHAT_MISSING)
    skip = await not_leads.skip_for(desk.db, desk.tenant_id, phone)
    label = await not_leads.take_off(desk, phone, command_id) or (skip.label if skip else None)
    lead = await desk.db.scalar(
        select(Lead).where(Lead.tenant_id == desk.tenant_id, Lead.phone == phone)
    )
    if lead is None:
        lead, _ = await _new_lead(desk.db, row, label or phone, wa, now=desk.now)
    else:
        lead = await merging.live(desk.db, lead)
    if lead is None:
        raise DeskError(409, "This number can't become a lead.")
    await desk.db.execute(
        update(LeadWhatsAppMessage)
        .where(mine, LeadWhatsAppMessage.lead_id.is_(None))
        .values(lead_id=lead.id)
    )
    await desk.db.flush()
    return lead


async def _lead_without_number(
    db: AsyncSession, row: LeadWhatsAppNumber, message: cloud.Inbound, *, now: datetime
) -> tuple[Lead | None, bool]:
    """Somebody with a WhatsApp username whose number Meta keeps back: a lead by their
    WhatsApp name, without a phone. The next message finds the same one."""
    lead = await _lead_at(db, row, message.wa_id)
    if lead is not None:
        return lead, False
    desk = LeadDesk(
        db,
        Viewer(
            person_id=row.connected_by_person_id,
            tenant_id=row.tenant_id,
            role="system",
            name="WhatsApp",
        ),
        now=now,
    )
    lead, outcome = await desk.ingest(
        {"name": message.profile_name or "New WhatsApp contact"},
        source="webhook",
        source_label=f"WhatsApp · {row.display_number}"[:120],
        source_ref=f"wa:{message.wa_id}",
        actor=None,
    )
    return lead, outcome == "created"


# ----- one lead's conversation ------------------------------------------------------------


# Kept in a message's ``media`` beside its file: no column, nothing to migrate, and gone with
# the words when a lead leaves.
PROFILE: Final[str] = "profile"  # their WhatsApp name, while the lead has no name of its own
CONTEXT: Final[str] = "context"  # the message this one answers (Meta's id)
TARGET: Final[str] = "target"  # the message a reaction is on (Meta's id)
COMMAND: Final[str] = "command"  # the page's own id of the send, so it knows its bubble
VALUES: Final[str] = "values"  # what a template was filled with, to send it again
RETRIED: Final[str] = "retried_by"  # sent again as this message: the old one is not shown
USER: Final[str] = "user_id"  # Meta's own id for the person, also when it keeps their number back
EDITED: Final[str] = "edited"  # when whoever wrote it changed it
EDIT_CAME: Final[str] = "edit_came"  # when that, or the delete, reached us
DELETED: Final[str] = "deleted"  # when whoever wrote it took it back: its words aren't shown
BEFORE: Final[str] = "before"  # the words from before that
EARLY: Final[str] = "early"  # an edit or a delete that came before its message
VOICE: Final[str] = "voice"  # recorded in the app, sent as a voice note
PLAYED: Final[str] = "played"  # when they listened to this voice note


def _numbered() -> ColumnElement[bool]:
    """From somebody whose number we have (cloud.stand_in)."""
    return LeadWhatsAppMessage.wa_id.not_like("0%")


def named(lead: Lead) -> bool:
    """Whether this lead has a name, not only a number standing in for one."""
    return any(letter.isalpha() for letter in lead.name or "")


@dataclass(frozen=True, slots=True)
class Reaction:
    emoji: str
    direction: str
    by: UUID | None


@dataclass(frozen=True, slots=True)
class Conversation:
    lead: Lead
    messages: list[LeadWhatsAppMessage]
    last_inbound: datetime | None
    opted_in: bool
    opt_in_how: str | None
    # The number their newest message came to stands first: answers go from it.
    numbers: list[LeadWhatsAppNumber]
    older: bool = False  # there are earlier messages than these
    answers: Mapping[str, LeadWhatsAppMessage] = field(default_factory=dict)
    reactions: Mapping[str, Sequence[Reaction]] = field(default_factory=dict)
    stopped: bool = False  # their latest word is no
    stopped_at: datetime | None = None
    final: bool = False  # it was a STOP, and only their own message changes that
    # The same, also when a person may still answer them, and when they may only have meant it.
    said_no_at: datetime | None = None
    profile: str | None = None


async def _lead(desk: LeadDesk, lead_id: UUID) -> Lead:
    lead = await desk.db.get(Lead, lead_id)
    if lead is None or lead.tenant_id != desk.tenant_id or not await desk.may_open(lead):
        raise DeskError(404, "That lead isn't here.")
    if not desk.works(lead):
        raise DeskError(403, "Only the lead's owner or a manager can see their WhatsApp.")
    return lead


async def _auto_lead(desk: LeadDesk, lead_id: UUID) -> Lead:
    """The lead an automatic message goes to: in this workspace and not in the Bin, locked."""
    lead = await desk.db.scalar(
        select(Lead)
        .where(Lead.id == lead_id, Lead.tenant_id == desk.tenant_id, Lead.binned_at.is_(None))
        .with_for_update()
    )
    if lead is None:
        raise DeskError(404, "That lead isn't here.")
    return lead


async def lead_chat_filter(db: AsyncSession, lead: Lead) -> ColumnElement[bool]:
    wa = cloud.wa_id(lead.phone)
    linked = LeadWhatsAppMessage.lead_id == lead.id
    if wa and not await not_leads.listed(db, lead.tenant_id, cloud.e164(wa)):
        linked = or_(linked, LeadWhatsAppMessage.wa_id == wa)
    return and_(
        LeadWhatsAppMessage.tenant_id == lead.tenant_id,
        linked,
        LeadWhatsAppMessage.erased_at.is_(None),
    )


async def _said(
    db: AsyncSession, lead: Lead, *, by_hand: bool, phone: str | None = None
) -> tuple[Mapping[str, Any], datetime] | None:
    """Their latest recorded WhatsApp answer, a yes or a no. ``by_hand``: a person writes to them
    now, whom a no inside a longer message doesn't keep back (``outreach.FIRM``). ``phone``: a
    yes given for a number they no longer have is none."""
    lines = await db.execute(
        select(LeadEvent.data, LeadEvent.created_at)
        .where(
            LeadEvent.tenant_id == lead.tenant_id,
            LeadEvent.lead_id.in_(await merging.spoken_on(db, lead.id)),
            outreach.said_lines(),
        )
        .order_by(LeadEvent.created_at.desc())
    )
    for data, at in outreach.still_said(lines.tuples()):
        if not isinstance(data.get(OPT_IN), bool) or (by_hand and data.get(outreach.FIRM)):
            continue
        if phone is None or not data[OPT_IN] or permission.for_number(data, phone):
            return data, at
    return None


async def opt_in_state(
    db: AsyncSession,
    lead: Lead,
    config: Mapping[str, Any] | None = None,
    *,
    by_hand: bool = False,
) -> tuple[bool, str | None]:
    """Whether this person agreed to WhatsApp, and how. The latest recorded answer wins;
    a message from them, or a yes on their lead form, also counts. ``by_hand``: see ``_said``."""
    if (said := await _said(db, lead, by_hand=by_hand, phone=lead.phone)) is not None:
        data = said[0]
        return bool(data[OPT_IN]), str(data.get("how") or "") or None
    wrote = await db.scalar(
        select(func.count())
        .select_from(LeadWhatsAppMessage)
        .where(
            await lead_chat_filter(db, lead),
            LeadWhatsAppMessage.direction == "in",
            counts.message_came(),
        )
    )
    if wrote:
        return True, "They messaged you on WhatsApp"
    question = (config or {}).get("consent_question") if config else None
    if question and form_said_yes(lead.payload, str(question)):
        return True, "Yes on their lead form"
    return False, None


async def said_no(db: AsyncSession, lead: Lead, *, by_hand: bool = False) -> bool:
    """Their latest recorded WhatsApp answer is no."""
    return await stopped_at(db, lead, by_hand=by_hand) is not None


async def stopped_at(db: AsyncSession, lead: Lead, *, by_hand: bool = False) -> datetime | None:
    """When they said no, if that is their latest recorded WhatsApp answer."""
    said = await _said(db, lead, by_hand=by_hand)
    return said[1] if said is not None and said[0][OPT_IN] is False else None


async def _any_no_at(db: AsyncSession, lead: Lead) -> datetime | None:
    """The no that a yes would answer: a stop of any strength, a doubt or a plain no."""
    from ac_platform.lead_desk.ai_replies import gate

    return await stopped_at(db, lead) or await gate.no_at(db, lead)


def form_said_yes(payload: Any, question: str) -> bool:
    """Their lead form's answer to the organisation's WhatsApp consent question is yes."""
    folded = question.strip().casefold()
    answers: list[tuple[str, Any]] = []
    if isinstance(payload, Mapping):
        for item in payload.get("field_data") or []:
            if isinstance(item, Mapping) and isinstance(item.get("name"), str):
                values = item.get("values")
                answers.append(
                    (item["name"], values[0] if isinstance(values, list) and values else values)
                )
        answers.extend((key, value) for key, value in payload.items() if isinstance(key, str))
    for name, value in answers:
        if name.strip().casefold() == folded:
            return consent_granted(value) is True
    return False


def _at() -> ColumnElement[datetime]:
    """A message's own time: Meta's when it gave one, else when it reached us."""
    return func.coalesce(LeadWhatsAppMessage.meta_time, LeadWhatsAppMessage.created_at)


async def answering(
    db: AsyncSession, lead: Lead, rows: Sequence[LeadWhatsAppNumber], now: datetime
) -> LeadWhatsAppNumber | None:
    """The connected number an answer goes from: the one their newest message came to. A
    reaction is none, but it opens Meta's 24 hours: it says the number when no message still
    does. A number connected again has a new row, so it is found by Meta's own id for it."""
    came_to = await db.scalar(
        select(LeadWhatsAppNumber.phone_number_id)
        .join(LeadWhatsAppMessage, LeadWhatsAppMessage.number_id == LeadWhatsAppNumber.id)
        .where(
            await lead_chat_filter(db, lead),
            LeadWhatsAppMessage.direction == "in",
            counts.message_came(),
        )
        .order_by(
            (_at() > now - cloud.WINDOW).desc(),
            (LeadWhatsAppMessage.kind != "reaction").desc(),
            _at().desc(),
            LeadWhatsAppMessage.created_at.desc(),
        )
        .limit(1)
    )
    return next((row for row in rows if row.phone_number_id == came_to), rows[0] if rows else None)


async def _picked(
    db: AsyncSession,
    lead: Lead,
    rows: Sequence[LeadWhatsAppNumber],
    number_id: UUID | None,
    now: datetime,
) -> LeadWhatsAppNumber | None:
    """The number to send from: the one asked for (also by its row from before it was
    connected again), or the one that answers."""
    if number_id is None:
        return await answering(db, lead, rows, now)
    exact = next((row for row in rows if row.id == number_id), None)
    if exact is not None:
        return exact
    earlier = await db.get(LeadWhatsAppNumber, number_id)
    if earlier is None or earlier.tenant_id != lead.tenant_id:
        return None
    return next((row for row in rows if row.phone_number_id == earlier.phone_number_id), None)


async def file_ready(
    db: AsyncSession,
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    store: Any,
    lead: Lead,
    media: LeadWhatsAppMedia,
    *,
    now: datetime,
) -> None:
    """Has Meta keep this file for the number that answers them, before anything is sent with it.
    The caller commits."""
    from ac_platform.lead_desk.whatsapp import media as files

    rows = await numbers(db, lead.tenant_id)
    row = await _picked(db, lead, rows, None, now)
    if row is None or not getattr(store, "available", False):
        return
    to = await _wrote_from(db, lead) or cloud.wa_id(lead.phone) or ""
    dispatch.check(row.config, to=to, automatic=True)
    await files.meta_id(db, cfg, api, store, media, row, token=token(cfg, row), now=now)


def _shown() -> ColumnElement[bool]:
    """Not a reaction on another message: those stand on the message itself."""
    return or_(
        LeadWhatsAppMessage.kind != "reaction",
        LeadWhatsAppMessage.media[TARGET].as_string().is_(None),
    )


async def conversation(
    desk: LeadDesk, lead_id: UUID, *, before: UUID | None = None
) -> Conversation:
    """One lead's chat, oldest first: the newest messages, or the page ``before`` one."""
    lead = await _lead(desk, lead_id)
    mine = await lead_chat_filter(desk.db, lead)
    limit = CONVERSATION_LIMIT if before is None else OLDER_LIMIT
    query = select(LeadWhatsAppMessage).where(mine, _shown())
    if before is not None:
        mark = await desk.db.scalar(
            select(LeadWhatsAppMessage).where(mine, LeadWhatsAppMessage.id == before)
        )
        if mark is None:
            raise DeskError(404, "That message isn't in this chat.")
        query = query.where(
            tuple_(_at(), LeadWhatsAppMessage.created_at, LeadWhatsAppMessage.id)
            < tuple_(
                literal(mark.meta_time or mark.created_at),
                literal(mark.created_at),
                literal(mark.id),
            )
        )
    messages = list(
        (
            await desk.db.scalars(
                query.order_by(
                    _at().desc(),
                    LeadWhatsAppMessage.created_at.desc(),
                    LeadWhatsAppMessage.id.desc(),
                ).limit(limit + 1)
            )
        ).all()
    )
    older = len(messages) > limit
    messages = messages[:limit]
    messages.reverse()
    rows = await numbers(desk.db, desk.tenant_id)
    first = await answering(desk.db, lead, rows, desk.now)
    if first is not None:
        rows = [first, *(row for row in rows if row is not first)]
    opted, how = await opt_in_state(
        desk.db, lead, number_config(rows[0])["first_reply"] if rows else None, by_hand=True
    )
    no_at = await stopped_at(desk.db, lead, by_hand=True)
    return Conversation(
        lead,
        messages,
        await _last_inbound(desk.db, lead, first),
        opted,
        how,
        rows,
        older=older,
        answers=await _answers(desk.db, mine, messages),
        reactions=await _reactions(desk.db, mine, messages),
        stopped=no_at is not None,
        stopped_at=no_at,
        final=no_at is not None and await permission.stop_is_final(desk, lead),
        said_no_at=await _any_no_at(desk.db, lead),
        profile=None if named(lead) else await _profile(desk.db, mine),
    )


async def _answers(
    db: AsyncSession, mine: ColumnElement[bool], messages: Sequence[LeadWhatsAppMessage]
) -> dict[str, LeadWhatsAppMessage]:
    """The messages these ones answer, by Meta's id (also when they are further up)."""
    asked = {str(m.media[CONTEXT]) for m in messages if m.media and m.media.get(CONTEXT)}
    if not asked:
        return {}
    found = await db.scalars(
        select(LeadWhatsAppMessage).where(mine, LeadWhatsAppMessage.wamid.in_(asked))
    )
    return {str(row.wamid): row for row in found.all()}


async def _reactions(
    db: AsyncSession, mine: ColumnElement[bool], messages: Sequence[LeadWhatsAppMessage]
) -> dict[str, list[Reaction]]:
    """What stands on these messages now: each side's newest reaction, unless taken back."""
    targets = [m.wamid for m in messages if m.wamid]
    if not targets:
        return {}
    newest: dict[tuple[str, str], LeadWhatsAppMessage] = {}
    for row in (
        await db.scalars(
            select(LeadWhatsAppMessage)
            .where(
                mine,
                LeadWhatsAppMessage.kind == "reaction",
                LeadWhatsAppMessage.status != "failed",
                LeadWhatsAppMessage.media[TARGET].as_string().in_(targets),
            )
            .order_by(_at(), LeadWhatsAppMessage.created_at)
        )
    ).all():
        newest[(str((row.media or {})[TARGET]), row.direction)] = row
    out: dict[str, list[Reaction]] = {}
    for (target, direction), row in newest.items():
        if row.body:
            out.setdefault(target, []).append(Reaction(row.body, direction, row.sent_by_person_id))
    return out


async def _profile(db: AsyncSession, mine: ColumnElement[bool]) -> str | None:
    found: str | None = await db.scalar(
        select(LeadWhatsAppMessage.media[PROFILE].as_string())
        .where(
            mine,
            LeadWhatsAppMessage.direction == "in",
            LeadWhatsAppMessage.media[PROFILE].as_string().is_not(None),
        )
        .order_by(_at().desc())
        .limit(1)
    )
    return found


# Says neither where nor when: no answer to a STOP.
NOT_A_YES: Final[frozenset[str]] = frozenset(
    {
        "told the seller",
        "agreed",
        "they agreed",
        "said yes",
        "said yes on a call",
        "said yes in person",
        "ticked it on our form",
    }
)


async def record_opt_in(
    desk: LeadDesk,
    lead_id: UUID,
    *,
    command_id: UUID,
    agreed: bool,
    how: str,
    shown: bool = False,
    no_at: datetime | None = None,
) -> None:
    """The seller records the person's yes (or no) to WhatsApp, with how they said it. ``no_at``:
    the no that stood on the seller's screen; a yes answers no other one. ``shown``: the screen
    said which one that was; one from before this version doesn't."""
    from ac_platform.lead_desk.ai_replies import gate

    seen = await desk._command_seen(command_id)
    if seen is not None:
        return
    lead = await _lead(desk, lead_id)
    await gate.hold(desk, lead.id)
    # Where people are asked before a call, nobody but they takes a STOP back.
    await permission.keep_stop(desk, lead)
    # Elsewhere only their own new yes counts after it, so it needs where they said it.
    said = " ".join(how.split()).casefold().strip(". ")
    nothing_said = len(said) < 4 or said in NOT_A_YES
    if agreed and nothing_said and await said_no(desk.db, lead):
        raise DeskError(422, "They asked you to stop. Write where and when they said yes again.")
    if agreed and shown:
        if await stopped_at(desk.db, lead) not in (None, no_at):
            raise DeskError(409, "They asked you to stop. Read it first.")
        if await _any_no_at(desk.db, lead) not in (None, no_at):
            raise DeskError(409, gate.WROTE_AGAIN)
    desk._event(
        lead,
        "edited",
        {
            OPT_IN: agreed,
            "how": how.strip()[:200] or None,
            **await permission.note_marks(desk, lead, agreed),
        },
        actor=desk.viewer.person_id,
        command_id=command_id,
    )
    lead.updated_at = desk.now
    await desk.db.flush()


# ----- team & partners ----------------------------------------------------------------------


TEAM_CHAT_MISSING: Final[str] = "That Team & partners chat isn't here."
TEAM_WINDOW_CLOSED: Final[str] = (
    "Their last message was more than 24 hours ago. WhatsApp needs an approved template "
    "until they write again."
)


def _number_chat(desk: LeadDesk, number_id: UUID, wa: str) -> ColumnElement[bool]:
    return and_(
        LeadWhatsAppMessage.tenant_id == desk.tenant_id,
        LeadWhatsAppMessage.number_id == number_id,
        LeadWhatsAppMessage.wa_id == wa,
        LeadWhatsAppMessage.erased_at.is_(None),
    )


async def last_inbound_for_number(
    desk: LeadDesk, number_id: UUID, wa: str, *, team_only: bool = False
) -> datetime | None:
    query = select(
        func.max(func.coalesce(LeadWhatsAppMessage.meta_time, LeadWhatsAppMessage.created_at))
    ).where(
        _number_chat(desk, number_id, wa),
        LeadWhatsAppMessage.direction == "in",
        _numbered(),
        counts.message_came(),
    )
    if team_only:
        query = query.where(LeadWhatsAppMessage.lead_id.is_(None))
        phone = cloud.e164(wa)
        if not await not_leads.listed(desk.db, desk.tenant_id, phone):
            lead = select(Lead.id).where(Lead.tenant_id == desk.tenant_id, Lead.phone == phone)
            query = query.where(~lead.exists())
    heard: datetime | None = await desk.db.scalar(query)
    return heard


@dataclass(frozen=True, slots=True)
class TeamConversation:
    number: LeadWhatsAppNumber
    messages: list[LeadWhatsAppMessage]
    last_inbound: datetime | None
    # As in ``Conversation``.
    answers: dict[str, LeadWhatsAppMessage] = field(default_factory=dict)
    reactions: dict[str, list[Reaction]] = field(default_factory=dict)


async def team_conversation(desk: LeadDesk, number_id: UUID, wa: str) -> TeamConversation:
    """A chat with somebody who is no lead. One they never answered (written to first from the
    WhatsApp Business app) can be read by those who see the team's chats; nobody can write
    there from here (``send_team_reply``)."""
    row = await desk.db.get(LeadWhatsAppNumber, number_id)
    if row is None or row.tenant_id != desk.tenant_id:
        raise DeskError(404, TEAM_CHAT_MISSING)
    heard = await last_inbound_for_number(desk, number_id, wa, team_only=True)
    if heard is None and (
        not desk.viewer.can_manage
        or await desk.db.scalar(
            select(Lead.id)
            .where(Lead.tenant_id == desk.tenant_id, Lead.phone == cloud.e164(wa))
            .limit(1)
        )
    ):
        raise DeskError(404, TEAM_CHAT_MISSING)
    mine = and_(_number_chat(desk, number_id, wa), LeadWhatsAppMessage.lead_id.is_(None))
    messages = list(
        await desk.db.scalars(
            select(LeadWhatsAppMessage)
            .where(mine, _shown())
            .order_by(
                func.coalesce(LeadWhatsAppMessage.meta_time, LeadWhatsAppMessage.created_at),
                LeadWhatsAppMessage.created_at,
                LeadWhatsAppMessage.id,
            )
        )
    )
    if not messages:
        raise DeskError(404, TEAM_CHAT_MISSING)
    return TeamConversation(
        row,
        messages,
        heard,
        answers=await _answers(desk.db, mine, messages),
        reactions=await _reactions(desk.db, mine, messages),
    )


async def send_team_reply(
    desk: LeadDesk,
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    number_id: UUID,
    wa: str,
    *,
    command_id: UUID,
    body: str,
) -> LeadWhatsAppMessage:
    words = body.strip()
    if not words or len(words) > 4096:
        raise DeskError(422, "Write a reply of up to 4,096 characters.")
    row = await number(desk.db, desk.tenant_id, number_id)
    heard = await last_inbound_for_number(desk, number_id, wa, team_only=True)
    if heard is None or cloud.hidden(wa):
        raise DeskError(404, TEAM_CHAT_MISSING)

    # Reserve a message id per actor and command. A concurrent repeat reads the
    # first transaction's result without calling Meta again.
    message_id = uuid5(desk.tenant_id, f"whatsapp-team-reply:{desk.viewer.person_id}:{command_id}")

    def same_reply(message: LeadWhatsAppMessage) -> bool:
        return (
            message.tenant_id == desk.tenant_id
            and message.number_id == number_id
            and message.wa_id == wa
            and message.lead_id is None
            and message.direction == "out"
            and message.kind == "text"
            and message.sent_by_person_id == desk.viewer.person_id
            and message.erased_at is None
            and message.body == words
        )

    saved = await desk.db.get(LeadWhatsAppMessage, message_id)
    if saved is not None:
        if same_reply(saved):
            return saved
        raise DeskError(409, "That reply could not be saved. Try again.")
    if not cloud.window_open(heard, desk.now):
        raise DeskError(409, TEAM_WINDOW_CLOSED)
    values: dict[str, Any] = {
        "id": message_id,
        "tenant_id": desk.tenant_id,
        "number_id": number_id,
        "wa_id": wa,
        "direction": "out",
        "kind": "text",
        "body": words,
        "status": "queued",
        "sent_by_person_id": desk.viewer.person_id,
        "created_at": desk.now,
    }
    made = LeadWhatsAppMessage(**values)
    message: LeadWhatsAppMessage | None = made
    try:
        placed = await budget.place(desk.db, row, made, automatic=False)
    except budget.LimitReached as error:
        raise DeskError(409, str(error)) from None
    if placed == "seen":
        message = None
    elif placed is None:
        message = await desk.db.scalar(
            insert(LeadWhatsAppMessage)
            .values(**values)
            .on_conflict_do_nothing(index_elements=[LeadWhatsAppMessage.id])
            .returning(LeadWhatsAppMessage)
        )
    if message is None:
        saved = await desk.db.get(LeadWhatsAppMessage, message_id)
        if saved is not None and same_reply(saved):
            return saved
        raise DeskError(409, "That reply could not be saved. Try again.")
    try:
        # Reserve before the final policy check. The request rolls back if the guard blocks.
        await dispatch.guard(
            desk.db,
            tenant_id=desk.tenant_id,
            number_id=number_id,
            to=wa,
            automatic=False,
            message_id=message_id,
        )
    except cloud.WhatsAppError as error:
        await budget.release(desk.db, message, str(error))
        raise DeskError(409, str(error)) from None
    try:
        message.wamid = await api.send_text(row.phone_number_id, token(cfg, row), to=wa, body=words)
        message.status = "sent"
    except cloud.WhatsAppError as error:
        message.status = "failed"
        message.error_code, message.error_title = _why(error)
    message.status_at = desk.now
    await desk.db.flush()
    return message


# ----- sending ------------------------------------------------------------------------------


async def approved_templates(
    db: AsyncSession, row: LeadWhatsAppNumber
) -> list[LeadWhatsAppTemplate]:
    return list(
        (
            await db.scalars(
                select(LeadWhatsAppTemplate)
                .where(
                    LeadWhatsAppTemplate.tenant_id == row.tenant_id,
                    LeadWhatsAppTemplate.waba_id == row.waba_id,
                    LeadWhatsAppTemplate.status.in_(rules.SENDABLE),
                )
                .order_by(LeadWhatsAppTemplate.name, LeadWhatsAppTemplate.language)
            )
        ).all()
    )


# WhatsApp's own limit for the words under a file.
CAPTION_LIMIT: Final[int] = 1024


async def send(
    desk: LeadDesk,
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    lead_id: UUID,
    *,
    command_id: UUID,
    number_id: UUID | None,
    body: str | None,
    template: str | None,
    language: str | None,
    values: Sequence[str],
    auto: str | None = None,
    media_id: UUID | None = None,
    store: Any = None,
    campaign_id: UUID | None = None,
    campaign_step: int = 0,
    before: Callable[[LeadWhatsAppMessage], Awaitable[None]] | None = None,
    to: str | None = None,
    message_id: UUID | None = None,
    upload: PhoneFile | None = None,
    at_meta: Mapping[str, Any] | None = None,
    reply_to: str | None = None,
    offer: things.Ask | things.Built | None = None,
    seen_id: UUID | None = None,
) -> LeadWhatsAppMessage:
    """Send one WhatsApp to a lead from one of the organisation's numbers. ``media_id`` is a
    file from the workspace's WhatsApp files (``store`` holds it): in the header of a
    template that has a file header, or on its own (with ``body`` as its caption) inside
    the 24-hour window. ``before`` is called with the message, still "queued", right before
    Meta is asked: a sender that works through a list commits there, so a message that left is
    always on record (campaigns.py). ``message_id`` is the id the message gets, so such a
    sender knows on a second try who was reached. With no room under the monthly limit the
    message is kept as failed; a list's (a campaign, or one with a ``message_id``) raises
    ``budget.LimitReached`` and leaves nothing behind, so that person keeps their turn.
    ``upload`` is a file from this person's phone for this chat only; ``at_meta`` one Meta
    already has from an earlier try ({"kind", "id", "filename", "mime_type"}); ``reply_to``
    the message this answers (Meta's id). ``offer`` is a thing of the shelf, answers to tap, or
    both, with ``body`` as the words (None: the thing's own); inside the 24 hours only."""
    from ac_platform.lead_desk.whatsapp import media as files
    from ac_platform.lead_desk.whatsapp import things

    header_kind: str | None = None
    # A product's picture is in no list of files, so only the product itself brings it.
    of_product = isinstance(offer, things.Built) and things.is_product(offer.thing)
    attached = (
        await files.one(desk.db, desk.tenant_id, media_id, live=not of_product)
        if media_id is not None
        else None
    )
    if not auto:
        # The same request again while the first is still on its way waits for its answer.
        await desk.db.execute(
            select(
                func.pg_advisory_xact_lock(func.hashtextextended(f"whatsapp-send:{command_id}", 0))
            )
        )
    seen = await desk.db.scalar(
        select(LeadEvent).where(
            LeadEvent.tenant_id == desk.tenant_id, LeadEvent.command_id == command_id
        )
    )
    if seen is not None:
        existing = await desk.db.scalar(
            select(LeadWhatsAppMessage).where(
                LeadWhatsAppMessage.id == UUID(str((seen.data or {}).get("message_id")))
            )
        )
        if existing is not None:
            return existing
        raise DeskError(409, "That request was already used.")
    if isinstance(offer, things.Ask):
        # Read only now: the same request again finds its message, whatever changed since.
        now = await things.shelf(desk, offer.thing, prices=offer.prices)
        offer = things.compose(now, offer, body)
    if offer is not None:
        body, attached = offer.body, offer.media or attached
    # An automatic message (first reply, after hours, a sequence step, a broadcast) goes to
    # any of the workspace's leads, whoever's desk it is on: the "system" sender is no
    # manager, so the desk's own lookup would see only the connector's leads.
    if auto and not await is_open(desk.db, desk.tenant_id):
        raise DeskError(409, dispatch.CLOSED_WORDS)
    lead = await _auto_lead(desk, lead_id) if auto else await _lead(desk, lead_id)
    if not auto and lead.binned_at is not None:
        raise DeskError(409, "This lead is in the Bin. Restore it to reply.")
    # An answer goes to the number that wrote: a merged lead has two.
    wrote = await _wrote_from(desk.db, lead) if template is None else None
    wa = to or wrote or cloud.wa_id(lead.phone)
    if wa is None or cloud.hidden(wa):
        raise DeskError(422, "Add a phone number with its country code to WhatsApp this lead.")
    # The outreach limits first (v1.95): a person's send refuses on a block (a STOP); an
    # automation's verdict is kept (campaign runs ask before sending, campaigns.py; first
    # and after-hours replies answer the lead's own enquiry).
    verdict = await outreach.enforce(desk, lead, "whatsapp", "person") if not auto else None
    rows = await numbers(desk.db, desk.tenant_id)
    # An answer, a person's or the AI's, goes from the number they wrote to: the 24 hours are
    # that number's.
    answer = auto in (None, "ai_reply")
    row = (
        await _picked(desk.db, lead, rows, number_id, desk.now)
        if answer
        else next((r for r in rows if number_id is None or r.id == number_id), None)
    )
    if row is None:
        raise DeskError(409, "Connect a WhatsApp number in Settings → Integrations first.")
    last_inbound = await _last_inbound(desk.db, lead, row if answer else None)
    own_file = upload is not None or at_meta is not None
    # Meta takes no line break and no row of spaces inside a part.
    values = [" ".join(str(value).split())[:1024] for value in values][:10]
    hello = template is not None and auto in HELLOS
    if hello and cloud.window_open(last_inbound, desk.now):
        raise WroteFirst
    needed = 0
    shown: str | None
    filled: dict[str, Any] = {}
    if template is None:
        text_value = (body or "").strip()
        pinned = offer is not None and offer.place is not None
        if not text_value and attached is None and not own_file and not pinned:
            raise DeskError(422, "Write a message.")
        # Never cut: they would read less than this chat shows.
        if (attached is not None or own_file) and len(text_value) > CAPTION_LIMIT:
            raise DeskError(
                422, "Words under a file can be 1,024 letters. Send the rest as a message."
            )
        if text_value and upload is not None and upload.kind == "audio":
            raise DeskError(422, "A sound can't carry words. Send them as a message.")
        if not cloud.window_open(last_inbound, desk.now):
            raise DeskError(
                409,
                "It's more than 24 hours since their last message: send an approved template.",
            )
        shown = text_value[: cloud.TEXT_LIMIT] or None
        kind = (
            attached.kind
            if attached is not None
            else upload.kind
            if upload is not None
            else str(at_meta["kind"])
            if at_meta is not None
            else offer.kind
            if offer is not None
            else "text"
        )
    else:
        approved = {(t.name, t.language): t for t in await approved_templates(desk.db, row)}
        chosen = approved.get((template, language or ""))
        if chosen is None:
            raise DeskError(422, "Pick an approved template.")
        header_kind = cloud.media_header(chosen.components)
        if header_kind is not None and attached is None:
            raise DeskError(422, f"This template sends a {header_kind}: pick the file.")
        if header_kind is not None and attached is not None and attached.kind != header_kind:
            raise DeskError(422, f"This template sends a {header_kind}: pick a {header_kind}.")
        if header_kind is None and attached is not None:
            raise DeskError(422, "This template has no file: send the file in the chat.")
        if (cannot := rules.cannot_send(chosen.components)) is not None:
            raise DeskError(422, cannot)
        needed = cloud.template_parts(chosen.components)
        if len([v for v in values[:needed] if v]) < needed:
            raise DeskError(422, f"Fill in all {needed} parts of the template.")
        filled = cloud.template_send(chosen.components, values)
        if not cloud.window_open(last_inbound, desk.now) and not auto:
            agreed, _ = await opt_in_state(
                desk.db, lead, number_config(row)["first_reply"], by_hand=True
            )
            if not agreed:
                raise DeskError(
                    409,
                    "They haven't agreed to WhatsApp yet. When they say yes, mark it on the lead.",
                )
            if chosen.category == "MARKETING":
                until = await offers_wait(desk.db, lead)
                if until is not None and until > desk.now:
                    raise DeskError(409, STILL_HELD)
        shown, kind = (
            cloud.fill(cloud.template_text(chosen.components), values[:needed]),
            "template",
        )
    kept: dict[str, Any] = {}
    if attached is not None:
        kept = {
            "library_id": str(attached.id),
            "filename": attached.filename,
            "mime_type": attached.content_type,
        }
    elif upload is not None:
        kept = {"filename": upload.filename, "mime_type": upload.content_type}
        if upload.voice:
            kept[VOICE] = True
    elif at_meta is not None:
        kept = {key: str(at_meta[key]) for key in ("id", "filename", "mime_type") if key in at_meta}
        if at_meta.get(VOICE):
            kept[VOICE] = True
    if offer is not None:
        kept |= offer.kept()
    if not auto:
        kept[COMMAND] = str(command_id)
        if needed:
            kept[VALUES] = values[:needed]
        if template is None and reply_to:
            kept[CONTEXT] = reply_to
    message = LeadWhatsAppMessage(
        id=message_id or uuid4(),
        tenant_id=desk.tenant_id,
        number_id=row.id,
        lead_id=lead.id,
        wa_id=wa,
        direction="out",
        kind=kind,
        body=shown,
        template_name=template,
        template_language=language if template else None,
        media=kept or None,
        status="queued",
        sent_by_person_id=None if auto else desk.viewer.person_id,
        auto=auto,
        created_at=desk.now,
    )
    # Its place under the number's monthly limit, before Meta is asked. A message to one of a
    # list that has none is not made at all: this person keeps their turn.
    no_room = None
    if campaign_id is None and message_id is None:
        no_room = await budget.store(
            desk.db, row, message, automatic=bool(auto), commits=before is not None
        )
    else:
        placed = await budget.place(
            desk.db, row, message, automatic=bool(auto), commits=before is not None
        )
        if placed == "seen":
            raise DeskError(409, "That message is on its way already.")
        if placed is None:
            desk.db.add(message)
    if campaign_id is not None:
        desk.db.add(
            LeadWhatsAppCampaignMessage(
                message_id=message.id,
                tenant_id=desk.tenant_id,
                campaign_id=campaign_id,
                lead_id=lead.id,
                step=campaign_step,
                created_at=desk.now,
            )
        )

    if before is not None:
        await before(message)

    async def dispatch_guard() -> None:
        if no_room is not None:
            raise no_room
        # Once more, right before it leaves: they may have written since.
        if hello and cloud.window_open(await _last_inbound(desk.db, lead), desk.now):
            raise WroteFirst
        await dispatch.guard(
            desk.db,
            tenant_id=desk.tenant_id,
            number_id=row.id,
            to=wa,
            automatic=bool(auto),
            message_id=message.id,
        )

    # Only an answer names the message it is about.
    about: dict[str, Any] = {"context": reply_to} if reply_to and template is None else {}
    try:
        await dispatch_guard()
        uploaded: str | None = None
        if upload is not None:
            uploaded = await api.upload_media(
                row.phone_number_id,
                token(cfg, row),
                data=upload.data,
                content_type=upload.content_type,
                filename=upload.filename,
            )
            # Meta's id for it, so the chat can show the file and send it again.
            message.media = {**(message.media or {}), "id": uploaded}
        elif at_meta is not None:
            uploaded = str(at_meta["id"])
        elif attached is not None:
            if store is None or not getattr(store, "available", False):
                raise cloud.WhatsAppError("Files for WhatsApp can't be sent from here yet.")
            uploaded = await files.meta_id(
                desk.db, cfg, api, store, attached, row, token=token(cfg, row), now=desk.now
            )
        if template is None and offer is not None and offer.options:
            await dispatch_guard()
            top: dict[str, Any] = {}
            if uploaded is not None:
                name = str((message.media or {}).get("filename") or "")
                top = {"header": {"kind": kind, "id": uploaded, "filename": name}}
            wamid = await api.send_interactive(
                row.phone_number_id,
                token(cfg, row),
                to=wa,
                body=shown or "",
                options=offer.options,
                **top,
                **about,
            )
        elif template is None and offer is not None and offer.place:
            await dispatch_guard()
            wamid = await api.send_location(
                row.phone_number_id, token(cfg, row), to=wa, place=offer.place, **about
            )
        elif template is None and uploaded is not None:
            await dispatch_guard()
            spoken: dict[str, Any] = {VOICE: True} if (message.media or {}).get(VOICE) else {}
            wamid = await api.send_media(
                row.phone_number_id,
                token(cfg, row),
                to=wa,
                kind=kind,
                media_id=uploaded,
                filename=(message.media or {}).get("filename"),
                caption=shown,
                **about,
                **spoken,
            )
        elif template is None:
            await dispatch_guard()
            page: dict[str, Any] = {"preview": True} if offer is not None and offer.link else {}
            wamid = await api.send_text(
                row.phone_number_id, token(cfg, row), to=wa, body=shown or "", **about, **page
            )
        elif attached is not None and uploaded is not None and header_kind is not None:
            await dispatch_guard()
            wamid = await api.send_template(
                row.phone_number_id,
                token(cfg, row),
                to=wa,
                name=template,
                language=language or "",
                **filled,
                header={"kind": header_kind, "id": uploaded, "filename": attached.filename},
            )
        else:
            await dispatch_guard()
            wamid = await api.send_template(
                row.phone_number_id,
                token(cfg, row),
                to=wa,
                name=template,
                language=language or "",
                **filled,
            )
        message.wamid = wamid
        message.status = "sent"
        message.status_at = desk.now
    except cloud.WhatsAppError as error:
        message.status = "failed"
        message.error_code, message.error_title = _why(error)
        if message.error_code == OFFERS_OFF:
            await _record_no(desk.db, row, lead, STOPPED_OFFERS, now=desk.now, wa_id=wa)
    except WroteFirst:
        await desk.db.flush()
        await desk.db.execute(
            delete(LeadWhatsAppCampaignMessage).where(
                LeadWhatsAppCampaignMessage.message_id == message.id
            )
        )
        await desk.db.delete(message)
        await desk.db.flush()
        raise
    event = desk._event(
        lead,
        "message",
        {
            "channel": "whatsapp",
            "via": "cloud",
            "template": None,
            "whatsapp_template": template,
            "message_id": str(message.id),
            "auto": auto,
            "failed": message.status == "failed",
            **({"file": attached.label} if attached is not None else {}),
            **({"file": kept.get("filename") or "File"} if own_file else {}),
            **({"campaign_id": str(campaign_id)} if campaign_id is not None else {}),
        },
        actor=None if auto else desk.viewer.person_id,
        command_id=command_id,
    )
    # The touch, linked to this message row: its delivery state follows the webhook.
    touch = await outreach.mirror(
        desk,
        lead,
        event,
        channel="whatsapp",
        content_kind="template"
        if template
        else "file"
        if attached is not None or own_file
        else "text",
        via="cloud",
        provider="meta_cloud",
        person_id=None if auto else desk.viewer.person_id,
        automation=auto,
        status="failed" if message.status == "failed" else "sent",
        whatsapp_message_id=message.id,
        template_name=template,
        attachment={"kind": attached.kind, "name": attached.filename}
        if attached is not None
        else {"kind": kind, "name": str(kept.get("filename") or "")}
        if own_file
        else None,
        campaign_id=campaign_id,
        result=verdict,
        error_code=message.error_code,
    )
    touch.provider_message_id = message.wamid
    touch.summary = (shown or "")[:280] or None
    lead.updated_at = desk.now
    if not auto and message.status != "failed":
        # A person's WhatsApp is contact: auto-reassign stops (lead_desk/reassign_guard.py).
        lead.first_contact_at = lead.first_contact_at or desk.now
        from ac_platform.lead_desk.ai_replies import gate

        await gate.answers(desk, lead, "whatsapp", message.id, seen_id)
    await desk.db.flush()
    return message


async def message_in(desk: LeadDesk, lead_id: UUID, message_id: UUID) -> LeadWhatsAppMessage:
    """One message of this lead's chat, for someone who may see it."""
    lead = await _lead(desk, lead_id)
    found = await desk.db.scalar(
        select(LeadWhatsAppMessage).where(
            await lead_chat_filter(desk.db, lead), LeadWhatsAppMessage.id == message_id
        )
    )
    if found is None:
        raise DeskError(404, "That message isn't in this chat.")
    return found


async def answered(desk: LeadDesk, lead_id: UUID, message_id: UUID | None) -> str | None:
    """Meta's id of the message being answered."""
    if message_id is None:
        return None
    found = await message_in(desk, lead_id, message_id)
    if not found.wamid:
        raise DeskError(409, "That message hasn't gone out yet, so it can't be answered.")
    return found.wamid


def template_values(pattern: str, shown: str) -> list[str] | None:
    """What a template was filled with, read back from the words that went out; for messages
    from before the values were kept."""
    pieces = re.split(r"\{\{(\d{1,2})\}\}", pattern)
    names: list[int] = []
    built = ""
    for index, piece in enumerate(pieces):
        if index % 2 == 0:
            built += re.escape(piece)
        elif int(piece) in names:
            built += f"(?P=v{int(piece)})"
        else:
            names.append(int(piece))
            built += f"(?P<v{int(piece)}>.+?)"
    match = re.fullmatch(built, shown, re.DOTALL)
    if match is None:
        return None
    return [match.group(f"v{n}") if n in names else "" for n in range(1, max(names, default=0) + 1)]


async def still_closed(desk: LeadDesk, lead_id: UUID, since: datetime | None = None) -> None:
    """A template meant for a closed chat stays here once they have written (after ``since``,
    for one that failed before)."""
    lead = await _lead(desk, lead_id)
    wrote = await _last_inbound(desk.db, lead)
    # WhatsApp gives their time in whole seconds.
    if wrote is None or (since is not None and wrote < since.replace(microsecond=0)):
        return
    if cloud.window_open(wrote, desk.now):
        raise DeskError(409, "They wrote to you. Answer in your own words: no template is needed.")


async def send_again(
    desk: LeadDesk,
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    lead_id: UUID,
    message_id: UUID,
    *,
    command_id: UUID,
    store: Any = None,
) -> LeadWhatsAppMessage:
    """Send a message that failed once more, whatever it was: words, a template or a file.
    The new one takes its place in the chat, and a second tap finds it instead of sending
    twice. Every rule of ``send`` holds again."""
    from ac_platform.lead_desk.whatsapp import reach, things

    await message_in(desk, lead_id, message_id)
    old = await desk.db.scalar(
        select(LeadWhatsAppMessage)
        .where(LeadWhatsAppMessage.id == message_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    assert old is not None
    kept = dict(old.media or {})
    if kept.get(RETRIED):
        again = await desk.db.get(LeadWhatsAppMessage, UUID(str(kept[RETRIED])))
        if again is not None:
            return again
    if old.direction != "out" or old.status != "failed":
        raise DeskError(409, "This message has gone out already.")
    if reach.useless(old.status, old.error_code):
        raise DeskError(409, reach.plain_words(old.error_code, old.error_title))
    if old.template_name:
        await still_closed(desk, lead_id, since=old.created_at)
    media_id: UUID | None = None
    at_meta: dict[str, Any] | None = None
    offer = things.again(kept, old.kind, old.body) if not old.template_name else None
    if kept.get("library_id"):
        media_id = UUID(str(kept["library_id"]))
    elif old.kind not in ("text", "template", "interactive", "location"):
        if not kept.get("id"):
            raise DeskError(409, "This file never reached WhatsApp. Pick it again.")
        at_meta = {
            "kind": old.kind,
            "id": kept["id"],
            "filename": kept.get("filename") or "file",
            "mime_type": kept.get("mime_type") or "",
            VOICE: bool(kept.get(VOICE)),
        }
    values: list[str] = [str(value) for value in kept.get(VALUES) or []]
    if old.template_name and not values:
        number = await desk.db.get(LeadWhatsAppNumber, old.number_id)
        for template in await approved_templates(desk.db, number) if number is not None else []:
            if (template.name, template.language) == (old.template_name, old.template_language):
                values = (
                    template_values(cloud.template_text(template.components), old.body or "") or []
                )
    message = await send(
        desk,
        cfg,
        api,
        lead_id,
        command_id=command_id,
        number_id=old.number_id,
        body=None if old.template_name else old.body,
        template=old.template_name,
        language=old.template_language,
        values=values,
        media_id=media_id,
        store=store,
        at_meta=at_meta,
        reply_to=str(kept[CONTEXT]) if kept.get(CONTEXT) else None,
        offer=offer,
    )
    if message.id != old.id:
        old.media = {**kept, RETRIED: str(message.id)}
        await desk.db.flush()
    return message


# Meta takes a reaction only on a message of the last 30 days.
REACT_WITHIN: Final[timedelta] = timedelta(days=30)


async def react(
    desk: LeadDesk,
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    lead_id: UUID,
    message_id: UUID,
    *,
    command_id: UUID,
    emoji: str,
) -> LeadWhatsAppMessage:
    """React to one message in the chat; an empty emoji takes ours back. The same rules as
    a message hold: their STOP, the 24 hours, the Bin and the send controls."""
    lead = await _lead(desk, lead_id)
    if lead.binned_at is not None:
        raise DeskError(409, "This lead is in the Bin. Restore it to reply.")
    target = await message_in(desk, lead_id, message_id)
    if not target.wamid or target.kind == "reaction" or cloud.hidden(target.wa_id):
        raise DeskError(409, "WhatsApp can't take a reaction on this message.")
    if desk.now - (target.meta_time or target.created_at) > REACT_WITHIN:
        raise DeskError(409, "This message is too old for a reaction.")
    await desk.db.execute(
        select(func.pg_advisory_xact_lock(func.hashtextextended(f"whatsapp-react:{message_id}", 0)))
    )
    mine = await lead_chat_filter(desk.db, lead)
    seen = await desk.db.scalar(
        select(LeadWhatsAppMessage).where(
            mine,
            LeadWhatsAppMessage.kind == "reaction",
            LeadWhatsAppMessage.media[COMMAND].as_string() == str(command_id),
        )
    )
    if seen is not None:
        return seen
    await outreach.enforce(desk, lead, "whatsapp", "person")
    rows = await numbers(desk.db, desk.tenant_id)
    row = await _picked(desk.db, lead, rows, target.number_id, desk.now)
    if row is None:
        raise DeskError(409, "Connect this WhatsApp number again to reply.")
    if not cloud.window_open(await _last_inbound(desk.db, lead, row), desk.now):
        raise DeskError(409, "It's more than 24 hours since their last message.")
    message = LeadWhatsAppMessage(
        id=uuid4(),
        tenant_id=desk.tenant_id,
        number_id=row.id,
        lead_id=lead.id,
        wa_id=target.wa_id,
        direction="out",
        kind="reaction",
        body=emoji or None,
        media={TARGET: target.wamid, COMMAND: str(command_id)},
        status="queued",
        sent_by_person_id=desk.viewer.person_id,
        created_at=desk.now,
    )
    # A reaction is a message to Meta: it has its place in the month like any other.
    no_room = await budget.store(desk.db, row, message, automatic=False)
    try:
        if no_room is not None:
            raise no_room
        await dispatch.guard(
            desk.db,
            tenant_id=desk.tenant_id,
            number_id=row.id,
            to=target.wa_id,
            automatic=False,
            message_id=message.id,
        )
        message.wamid = await api.send_reaction(
            row.phone_number_id,
            token(cfg, row),
            to=target.wa_id,
            target=target.wamid,
            emoji=emoji,
        )
        message.status = "sent"
    except cloud.WhatsAppError as error:
        message.status = "failed"
        message.error_code, message.error_title = _why(error)
    message.status_at = desk.now
    await desk.db.flush()
    return message


# ----- one template to many leads (owners and admins; 22 Oct 2026) ----------------------

BULK_LIMIT: Final[int] = 100
SKIP_WORDS: Final[dict[str, str]] = {
    "not_here": "not on your desk",
    "no_whatsapp": "no WhatsApp number",
    "said_stop": "asked not to be messaged",
    "no_yes": "haven't said yes to WhatsApp",
    # Reached through the lead they went into, which has their STOP too.
    "merged": "merged into another lead",
    "bin": "in the Bin",
    "outreach_limit": "held by your message limits",
    "may_stop": "may want no more messages",
}


async def may_stop(db: AsyncSession, lead: Lead) -> bool:
    """They may want no more messages (``ai_replies.gate.rests``): nothing goes to them that goes
    to many, or by itself. A person may write to them."""
    from ac_platform.lead_desk.ai_replies import gate

    return await gate.rests(db, lead)


async def bulk_plan(
    desk: LeadDesk, row: LeadWhatsAppNumber, lead_ids: Sequence[UUID]
) -> tuple[list[Lead], dict[str, int]]:
    """Who a bulk template goes to, and who is skipped and why. Stricter than one message:
    every lead needs a recorded yes (a lead form's yes, a message from them, or a seller's
    record of it), whatever the 24-hour window; a recorded no is never messaged. The
    workspace's own message limits are asked here too, so the count is the true one."""
    first = number_config(row)["first_reply"]
    ready: list[Lead] = []
    skipped: dict[str, int] = {}
    for lead_id in dict.fromkeys(lead_ids):
        try:
            lead = await desk._lead(lead_id)
        except DeskError:
            skipped["not_here"] = skipped.get("not_here", 0) + 1
            continue
        if lead.merged_into_id is not None:
            reason = "merged"
        elif lead.binned_at is not None:
            reason = "bin"
        elif cloud.wa_id(lead.phone) is None:
            reason = "no_whatsapp"
        else:
            agreed, how = await opt_in_state(desk.db, lead, first)
            reason = "" if agreed else "said_stop" if how else "no_yes"
            if not reason:
                verdict, _, _ = await outreach.check_lead(
                    desk.db, desk.tenant_id, lead, "whatsapp", "person", desk.now
                )
                reason = "outreach_limit" if verdict.verdict == "block" else ""
            if not reason and await may_stop(desk.db, lead):
                reason = "may_stop"
        if reason:
            skipped[reason] = skipped.get(reason, 0) + 1
        else:
            ready.append(lead)
    return ready, skipped


def bulk_values(values: Sequence[str], lead: Lead, business: str = "") -> list[str]:
    """A template's values for one lead: {name} becomes their first name (never a phone
    number that stands where a name should), {business} the workspace's."""
    first = first_name(lead.name or "")
    return [
        str(value).replace("{name}", first).replace("{business}", business or "us")
        for value in values
    ]


def bulk_message_id(command_id: UUID, lead_id: UUID) -> UUID:
    """The message one bulk send leaves for one lead: the same on every try."""
    return uuid5(command_id, f"message:{lead_id}")


async def bulk_reached(
    db: AsyncSession, tenant_id: UUID, command_id: UUID, lead_ids: Sequence[UUID]
) -> dict[UUID, str]:
    """Whom this bulk send got to, on any try: "sent", "failed", or "unsure" while nobody
    knows whether it left (still on its way, or cut off in between)."""
    ids = {bulk_message_id(command_id, lead_id): lead_id for lead_id in lead_ids}
    return {
        ids[message_id]: "unsure"
        if status == "queued" or code == INTERRUPTED
        else "failed"
        if status == "failed"
        else "sent"
        for message_id, status, code in (
            await db.execute(
                select(
                    LeadWhatsAppMessage.id,
                    LeadWhatsAppMessage.status,
                    LeadWhatsAppMessage.error_code,
                ).where(LeadWhatsAppMessage.tenant_id == tenant_id, LeadWhatsAppMessage.id.in_(ids))
            )
        ).tuples()
    }


async def _wrote_from(db: AsyncSession, lead: Lead) -> str | None:
    """The number this lead's newest message came from, of those we have."""
    found: str | None = await db.scalar(
        select(LeadWhatsAppMessage.wa_id)
        .where(await lead_chat_filter(db, lead), LeadWhatsAppMessage.direction == "in", _numbered())
        .order_by(
            func.coalesce(LeadWhatsAppMessage.meta_time, LeadWhatsAppMessage.created_at).desc(),
            LeadWhatsAppMessage.created_at.desc(),
        )
        .limit(1)
    )
    return found


async def _last_inbound(
    db: AsyncSession, lead: Lead, number: LeadWhatsAppNumber | None = None
) -> datetime | None:
    """When they last wrote; with a ``number``, when they last wrote to that one (Meta
    counts the 24 hours for each number by itself)."""
    query = select(func.max(_at())).where(
        await lead_chat_filter(db, lead),
        LeadWhatsAppMessage.direction == "in",
        _numbered(),
        counts.message_came(),
    )
    if number is not None:
        same = select(LeadWhatsAppNumber.id).where(
            LeadWhatsAppNumber.tenant_id == number.tenant_id,
            LeadWhatsAppNumber.phone_number_id == number.phone_number_id,
        )
        query = query.where(LeadWhatsAppMessage.number_id.in_(same))
    at: datetime | None = await db.scalar(query)
    return at


async def offers_wait(db: AsyncSession, lead: Lead) -> datetime | None:
    """From when another offer may be tried after WhatsApp held one back; None when it holds
    none. What reached them since, or anything they wrote, ends it."""
    since: datetime | None = None
    held = 0
    for direction, status, code, at in (
        await db.execute(
            select(
                LeadWhatsAppMessage.direction,
                LeadWhatsAppMessage.status,
                LeadWhatsAppMessage.error_code,
                func.coalesce(LeadWhatsAppMessage.status_at, LeadWhatsAppMessage.created_at),
            )
            .where(await lead_chat_filter(db, lead), LeadWhatsAppMessage.kind != "reaction")
            .order_by(LeadWhatsAppMessage.created_at.desc())
            .limit(50)
        )
    ).tuples():
        if direction == "in" or status in ("delivered", "read"):
            break
        if status == "failed" and code in OFFERS_HELD:
            since, held = since or at, held + 1
    return None if since is None else since + OFFER_WAITS[min(held, len(OFFER_WAITS)) - 1]


# ----- the inbox ----------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Thread:
    lead_id: UUID | None
    lead_name: str
    wa_id: str
    last_text: str | None
    last_at: datetime
    last_direction: str
    waiting: bool
    window_open: bool
    # For the Chats screen (chats-inbox-api-ask, 20 Oct): which number, the newest
    # message's kind and status, the reply clock, and the lead's owner.
    number_id: UUID | None = None
    place: str | None = None
    last_kind: str = "text"
    last_status: str = "received"
    waiting_since: datetime | None = None
    window_closes_at: datetime | None = None
    owner_id: UUID | None = None
    owner_name: str | None = None
    # A thread with no lead from a team member ("team") or a number on the Not leads list
    # ("list"): kept, never a lead (not_leads.py).
    not_lead: not_leads.Why | None = None
    team_chat: bool = False
    binned: bool = False
    # Every number this lead wrote to: one row stands for them all.
    accounts: tuple[UUID, ...] = ()
    message_id: UUID | None = None
    # Why the newest message didn't go, in plain words.
    last_error: str | None = None
    # Their WhatsApp name, while the lead has only a number.
    profile: str | None = None


DELETED_WORDS: Final[str] = "This message was deleted"

_THREADS = """
    SELECT DISTINCT ON (m.wa_id, m.number_id, m.lead_id)
           m.id, m.lead_id, m.wa_id, m.number_id, m.body, m.kind, m.direction, m.status,
           m.error_code, m.error_title, COALESCE(m.meta_time, m.created_at) AS at,
           m.media ->> 'aside' AS aside, m.media ->> 'deleted' AS deleted,
           m.media ->> 'early' AS early
    FROM lead_desk_whatsapp_messages m
    WHERE m.tenant_id = :tenant AND m.erased_at IS NULL AND m.created_at >= :since
      AND m.kind <> 'reaction'
    ORDER BY m.wa_id, m.number_id, m.lead_id, COALESCE(m.meta_time, m.created_at) DESC, m.id DESC
"""

# The reply clock: their first message after our last one, per conversation.
_WAITING_SINCE = f"""
    SELECT i.wa_id, i.number_id, i.lead_id, MIN(COALESCE(i.meta_time, i.created_at)) AS at
    FROM lead_desk_whatsapp_messages i
    WHERE i.tenant_id = :tenant AND i.direction = 'in' AND i.erased_at IS NULL
      AND i.created_at >= :since AND i.kind <> 'reaction'
      AND {counts.asks("i")}
      AND COALESCE(i.meta_time, i.created_at) > COALESCE(
        (SELECT MAX(COALESCE(o.meta_time, o.created_at)) FROM lead_desk_whatsapp_messages o
         WHERE o.tenant_id = i.tenant_id AND o.wa_id = i.wa_id AND o.number_id = i.number_id
           AND o.lead_id IS NOT DISTINCT FROM i.lead_id AND o.direction = 'out'
           AND o.kind <> 'reaction'),
        '-infinity'::timestamptz)
    GROUP BY i.wa_id, i.number_id, i.lead_id
"""  # noqa: S608 - names from counts.py, nothing from outside

# Their newest WhatsApp name, for leads that are only a number.
_PROFILES = """
    SELECT DISTINCT ON (m.lead_id) m.lead_id, m.media ->> 'profile' AS profile
    FROM lead_desk_whatsapp_messages m
    WHERE m.tenant_id = :tenant AND m.lead_id = ANY(:leads) AND m.direction = 'in'
      AND m.erased_at IS NULL AND m.media ->> 'profile' IS NOT NULL
    ORDER BY m.lead_id, m.created_at DESC
"""


def _one_row_each(threads: Sequence[Thread]) -> list[Thread]:
    """One row for each lead: somebody who wrote to two numbers, or to one that was connected
    again, stands once, by the newest message. ``threads`` come newest first."""
    first: dict[UUID, int] = {}
    out: list[Thread] = []
    for thread in threads:
        if thread.lead_id is None:
            out.append(thread)
            continue
        at = first.get(thread.lead_id)
        if at is None:
            first[thread.lead_id] = len(out)
            out.append(thread)
            continue
        kept = out[at]
        others = tuple(a for a in thread.accounts if a not in kept.accounts)
        out[at] = replace(kept, accounts=(*kept.accounts, *others))
    return out


async def inbox(desk: LeadDesk, *, days: int = 30) -> list[Thread]:
    """Conversations of the last month, newest first; a seller sees their own leads'."""
    from ac_platform.lead_desk.whatsapp import reach

    params = {"tenant": desk.tenant_id, "since": desk.now - timedelta(days=days)}
    rows = (await desk.db.execute(text(_THREADS), params)).all()
    since_in = {
        (row.wa_id, row.number_id, row.lead_id): row.at
        for row in (await desk.db.execute(text(_WAITING_SINCE), params)).all()
    }
    places = {
        row.id: row.display_number
        for row in (
            await desk.db.scalars(
                select(LeadWhatsAppNumber).where(LeadWhatsAppNumber.tenant_id == desk.tenant_id)
            )
        ).all()
    }
    found_leads = (
        await desk.db.scalars(
            select(Lead).where(
                Lead.tenant_id == desk.tenant_id,
                or_(
                    Lead.id.in_([row.lead_id for row in rows if row.lead_id]),
                    Lead.phone.in_([cloud.e164(row.wa_id) for row in rows if not row.lead_id]),
                ),
            )
        )
    ).all()
    leads = {lead.id: lead for lead in found_leads}
    lead_phones = {lead.phone for lead in found_leads}
    inbound: dict[str, datetime] = {}
    lead_inbound: dict[UUID, datetime] = {}
    team_inbound: dict[tuple[UUID, str], datetime] = {}
    at = func.coalesce(LeadWhatsAppMessage.meta_time, LeadWhatsAppMessage.created_at)
    for message in (
        await desk.db.execute(
            select(
                LeadWhatsAppMessage.wa_id,
                LeadWhatsAppMessage.number_id,
                LeadWhatsAppMessage.lead_id,
                func.max(at).label("at"),
            )
            .where(
                LeadWhatsAppMessage.tenant_id == desk.tenant_id,
                LeadWhatsAppMessage.direction == "in",
                LeadWhatsAppMessage.erased_at.is_(None),
                _numbered(),
                counts.message_came(),
            )
            .group_by(
                LeadWhatsAppMessage.wa_id,
                LeadWhatsAppMessage.number_id,
                LeadWhatsAppMessage.lead_id,
            )
        )
    ).all():
        # Lead chat windows use the same contact-wide clock as before.
        inbound[message.wa_id] = max(inbound.get(message.wa_id, message.at), message.at)
        if message.lead_id is None:
            team_inbound[(message.number_id, message.wa_id)] = message.at
        else:
            lead_inbound[message.lead_id] = max(
                lead_inbound.get(message.lead_id, message.at), message.at
            )
    owners = await owner_names(desk.db, (lead.owner_person_id for lead in found_leads))
    bare = [lead.id for lead in found_leads if not named(lead)]
    profiles = (
        {
            row.lead_id: str(row.profile)
            for row in (
                await desk.db.execute(text(_PROFILES), {"tenant": desk.tenant_id, "leads": bare})
            ).all()
        }
        if bare
        else {}
    )
    marks = (
        await not_leads.ignored(desk.db, desk.tenant_id)
        if any(row.lead_id not in leads for row in rows)
        else {}
    )
    out: list[Thread] = []
    config = (await desk.settings())[1]
    for row in rows:
        lead = leads.get(row.lead_id) if row.lead_id else None
        phone = cloud.e164(row.wa_id)
        team_heard = team_inbound.get((row.number_id, row.wa_id))
        excluded = marks.get(phone)
        listed = excluded is not None and excluded.why == "list"
        mark = excluded if row.lead_id is None else None
        if row.lead_id is None and phone in lead_phones and not listed:
            continue
        if row.lead_id is None and row.early:
            continue  # nobody we talk to took something back
        team_chat = row.lead_id is None and team_heard is not None
        if (
            not desk.viewer.can_manage
            and not team_chat
            and (
                lead is None
                or lead.owner_person_id != desk.viewer.person_id
                or not purposes.may_open(
                    config,
                    lead.pipeline_key,
                    manages=False,
                    person_id=desk.viewer.person_id,
                )
            )
        ):
            continue
        heard = team_heard if team_chat else inbound.get(row.wa_id)
        if listed and row.lead_id is not None:
            heard = lead_inbound.get(row.lead_id)
        open_ = cloud.window_open(heard, desk.now)
        owner = lead.owner_person_id if lead else None
        number = places.get(row.number_id)
        binned = lead is not None and lead.binned_at is not None
        clock = (row.wa_id, row.number_id, row.lead_id)
        # Nothing to answer in what is no message, or was taken back.
        asks = not (row.aside in counts.SILENT or row.deleted) or clock in since_in
        waiting = row.direction == "in" and not binned and asks
        out.append(
            Thread(
                lead_id=lead.id if lead else None,
                lead_name=lead.name
                if lead
                else (mark.label if mark and mark.label else cloud.e164(row.wa_id)),
                wa_id=row.wa_id,
                last_text=DELETED_WORDS if row.deleted else row.body or None,
                last_at=row.at,
                last_direction=row.direction,
                waiting=waiting,
                window_open=open_,
                number_id=row.number_id,
                place=f"WhatsApp · {number}" if number else None,
                last_kind=row.kind,
                last_status=row.status,
                waiting_since=since_in.get(clock) if waiting else None,
                window_closes_at=heard + cloud.WINDOW if open_ and heard else None,
                owner_id=owner,
                owner_name=owners.get(owner) if owner else None,
                not_lead=mark.why if mark else None,
                team_chat=team_chat,
                binned=binned,
                accounts=(row.number_id,),
                # One that may have reached them goes again only from the chat, after a look.
                message_id=row.id
                if row.error_code != INTERRUPTED and not reach.useless(row.status, row.error_code)
                else None,
                last_error=reach.plain_words(row.error_code, row.error_title)
                if row.status == "failed"
                else None,
                profile=profiles.get(lead.id) if lead else None,
            )
        )
    out.sort(key=lambda thread: -thread.last_at.timestamp())
    out = _one_row_each(out)
    out.sort(key=lambda thread: (not thread.waiting, -thread.last_at.timestamp()))
    return out[:INBOX_LIMIT]


# ----- templates ----------------------------------------------------------------------------


async def sync_templates(
    db: AsyncSession,
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    row: LeadWhatsAppNumber,
    *,
    now: datetime,
) -> int:
    """Bring the account's templates in from Meta; ones gone at Meta go here too. What was
    written, changed, deleted or decided here while Meta's list was on its way is newer than
    that list, and stays."""
    ours = select(LeadWhatsAppTemplate).where(
        LeadWhatsAppTemplate.tenant_id == row.tenant_id,
        LeadWhatsAppTemplate.waba_id == row.waba_id,
    )
    before_it = {
        (name, language): at
        for name, language, at in (
            await db.execute(
                ours.with_only_columns(
                    LeadWhatsAppTemplate.name,
                    LeadWhatsAppTemplate.language,
                    LeadWhatsAppTemplate.updated_at,
                )
            )
        ).tuples()
    }
    found = await api.templates(row.waba_id, token(cfg, row))
    known = {
        (template.name, template.language): template
        for template in (
            await db.scalars(
                # Waits for a change of ours that is just being saved.
                ours.with_for_update().execution_options(populate_existing=True)
            )
        ).all()
    }
    at_meta = {(str(i.get("name") or ""), str(i.get("language") or "")): i for i in found}
    newer = {
        pair
        for pair in {*before_it, *known}
        if before_it.get(pair) != (known[pair].updated_at if pair in known else None)
        or (pair in known and _just_sent(known[pair], at_meta.get(pair), now))
    }
    keep = set(newer)
    changed: list[tuple[LeadWhatsAppTemplate, str, str]] = []
    cheaper: set[tuple[str, str]] = set()
    for item in found:
        name, language = str(item.get("name") or ""), str(item.get("language") or "")
        category = str(item.get("category") or "").upper()
        if not name or not language or category not in ("MARKETING", "UTILITY", "AUTHENTICATION"):
            continue
        if (name, language) in newer:
            continue
        keep.add((name, language))
        quality = item.get("quality_score")
        had = known.get((name, language))
        components = item.get("components")
        components = components if isinstance(components, list) else []
        reason = rules.keep_reason(str(item.get("rejected_reason") or ""), None)
        if had is not None:
            components = rules.keep_ours(had.components, components)
            # A turn we hear of only here: remember what was asked for.
            if had.category == "UTILITY" and category == "MARKETING":
                components = rules.with_ours(
                    components, asked=rules.asked(components) or had.category
                )
            # Meta's own explanation came with its notice only.
            if rules.reason_code(had.rejected_reason) == rules.reason_code(reason):
                reason = had.rejected_reason
            changed.append((had, had.status, had.category))
            if had.category == "MARKETING" and category != "MARKETING":
                cheaper.add((name, language))
        values: dict[str, Any] = {
            "meta_id": str(item.get("id") or "")[:32] or None,
            "category": category,
            "status": str(item.get("status") or "")[:24],
            "components": components,
            "quality": str(quality.get("score"))[:16]
            if isinstance(quality, Mapping) and quality.get("score")
            else None,
            "rejected_reason": reason,
            "synced_at": now,
            "updated_at": now,
            "number_id": row.id,
        }
        await db.execute(
            insert(LeadWhatsAppTemplate)
            .values(
                id=uuid4(),
                tenant_id=row.tenant_id,
                waba_id=row.waba_id,
                name=name[:512],
                language=language[:16],
                created_at=now,
                **values,
            )
            .on_conflict_do_update(
                index_elements=["tenant_id", "waba_id", "name", "language"], set_=values
            )
        )
    for template, before, kind_before in changed:
        await db.refresh(template)
        await template_news.tell(db, template, before=before, kind_before=kind_before, now=now)
    for pair, template in known.items():
        if pair not in keep:
            await db.delete(template)
    if cheaper:
        await budget.keep_price(db, row, cheaper, now=now)
    return len(keep)


def _just_sent(
    template: LeadWhatsAppTemplate, theirs: Mapping[str, Any] | None, now: datetime
) -> bool:
    """Sent for review a moment ago, and Meta's list doesn't have these words yet."""
    if rules.standing(template.status) != "PENDING" or now - template.updated_at > IN_FLIGHT:
        return False
    listed = theirs.get("components") if theirs is not None else None
    return not isinstance(listed, list) or (
        cloud.template_text(listed).strip() != cloud.template_text(template.components).strip()
    )


async def _same_words(
    db: AsyncSession, row: LeadWhatsAppNumber, body: str, *, but: UUID | None = None
) -> None:
    """Meta refuses a second template with the same words: say which one it is."""
    for template in (
        await db.scalars(
            select(LeadWhatsAppTemplate).where(
                LeadWhatsAppTemplate.tenant_id == row.tenant_id,
                LeadWhatsAppTemplate.waba_id == row.waba_id,
            )
        )
    ).all():
        if (
            template.id != but
            and rules.standing(template.status) not in (*rules.GONE, "REJECTED")
            and cloud.template_text(template.components).strip() == body
        ):
            raise DeskError(
                409, f"You already have these words in “{template_news.readable(template.name)}”."
            )


def _checked(body: str, example: Sequence[str]) -> tuple[str, list[str]]:
    """The words and their examples as they go to Meta, or what it would refuse, said here."""
    text_value = body.strip()
    given = [" ".join(value.split()) for value in example]
    found = rules.problems(text_value, given)
    if found:
        raise DeskError(422, rules.WORDS[found[0]])
    return text_value, given[: cloud.placeholders(text_value)]


def made_name(body: str) -> str:
    """A name for a message nobody named: its first own words, in plain letters."""
    words = re.sub(r"\{\{[^{}]*\}\}", " ", body).lower()
    kept = [
        word
        for word in re.findall(r"[a-z0-9]+", words)
        if word not in ("hi", "hello", "hey", "dear", "namaste", "namaskar", "the", "a", "an")
    ]
    return "_".join(kept[:4])[:40] or "message"


async def _free_names(
    db: AsyncSession, row: LeadWhatsAppNumber, name: str, language: str, category: str
) -> list[str]:
    """The names to try, best first: this one unless this language has it, or another
    language has it as the other kind (Meta keeps one kind for a name)."""
    taken = (
        await db.execute(
            select(
                LeadWhatsAppTemplate.name,
                LeadWhatsAppTemplate.language,
                LeadWhatsAppTemplate.category,
            ).where(
                LeadWhatsAppTemplate.tenant_id == row.tenant_id,
                LeadWhatsAppTemplate.waba_id == row.waba_id,
            )
        )
    ).tuples()
    busy = {n for n, lang, kind in taken if lang == language or kind != category}
    names = [name, *(f"{name[:500]}_{n}" for n in range(2, 60))]
    return [option for option in names if option not in busy][:4]


async def create_template(
    desk: LeadDesk,
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    row: LeadWhatsAppNumber,
    *,
    name: str | None,
    language: str,
    category: str,
    body: str,
    example: list[str],
    media_id: UUID | None = None,
    store: Any = None,
    parts: Sequence[rules.Blank] = (),
) -> tuple[str, str]:
    """Send a new template to Meta for review; it waits until Meta decides. With
    ``media_id`` (a file from the workspace's WhatsApp files) it gets a file header of that
    kind, with the file as Meta's example; each send then carries a file of that kind.
    ``parts`` says what each part to fill in stands for. An offer gets a button that stops
    offers. Answers the name (made here when none was given, and changed when it is taken)
    and the language."""
    from ac_platform.lead_desk.whatsapp import media as files

    desk._require_manager()
    if name is not None and not cloud.TEMPLATE_NAME.fullmatch(name):
        raise DeskError(422, "Use lower-case letters, numbers and underscores for the name.")
    if not cloud.LANGUAGE.fullmatch(language):
        raise DeskError(422, "Pick the template's language.")
    if category not in ("MARKETING", "UTILITY"):
        raise DeskError(422, "Pick Marketing or Utility.")
    text_value, given = _checked(body, example)
    await _same_words(desk.db, row, text_value)
    header: dict[str, str] | None = None
    if media_id is not None:
        attached = await files.one(desk.db, desk.tenant_id, media_id)
        if store is None or not getattr(store, "available", False):
            raise DeskError(409, "Files for WhatsApp can't be kept here yet.")
        try:
            data = store.read(attached.storage_key, expected_sha256=attached.sha256)
        except files.MediaError as error:
            raise DeskError(409, str(error)) from None
        handle = await api.upload_handle(
            token(cfg, row),
            data=data,
            content_type=attached.content_type,
            filename=attached.filename,
        )
        header = {"kind": attached.kind, "handle": handle}
    buttons = [rules.stop_button(language)] if category == "MARKETING" else []
    made: dict[str, Any] | None = None
    more: dict[str, Any] = {
        **({"header": header} if header else {}),
        **({"buttons": buttons} if buttons else {}),
    }
    names = await _free_names(desk.db, row, name or made_name(text_value), language, category)
    for option in names:
        name = option
        try:
            made = await api.create_template(
                row.waba_id,
                token(cfg, row),
                name=option,
                language=language,
                category=category,
                body=text_value,
                example=given,
                **more,
            )
            break
        except cloud.WhatsAppError as error:
            # Taken at Meta though not here (deleted lately, or made there just now).
            if error.subcode in rules.NAME_TAKEN and option != names[-1]:
                continue
            raise DeskError(422, rules.refused(error)) from None
    if made is None or name is None:
        raise DeskError(409, "Give this message another name.")
    kind = str(made.get("category") or category).upper()
    kind = kind if kind in ("MARKETING", "UTILITY", "AUTHENTICATION") else category
    stored = cloud.template_components(text_value, given, header=header, buttons=buttons)
    if header:
        stored[0].pop("example", None)  # Meta's upload handle: of no use later
    await desk.db.execute(
        insert(LeadWhatsAppTemplate)
        .values(
            id=uuid4(),
            tenant_id=row.tenant_id,
            number_id=row.id,
            waba_id=row.waba_id,
            meta_id=str(made.get("id") or "")[:32] or None,
            name=name,
            language=language,
            category=kind,
            status=rules.standing(str(made.get("status") or "PENDING"))[:24],
            components=rules.with_ours(stored, parts=parts, asked=category),
            synced_at=desk.now,
            created_at=desk.now,
            updated_at=desk.now,
        )
        .on_conflict_do_nothing(index_elements=["tenant_id", "waba_id", "name", "language"])
    )
    return name, language


async def _template(
    desk: LeadDesk, row: LeadWhatsAppNumber, name: str, language: str
) -> LeadWhatsAppTemplate:
    template: LeadWhatsAppTemplate | None = await desk.db.scalar(
        select(LeadWhatsAppTemplate)
        .where(
            LeadWhatsAppTemplate.tenant_id == row.tenant_id,
            LeadWhatsAppTemplate.waba_id == row.waba_id,
            LeadWhatsAppTemplate.name == name,
            LeadWhatsAppTemplate.language == language,
        )
        .with_for_update()
    )
    if template is None:
        raise DeskError(404, "That message isn't here any more.")
    return template


async def edit_template(
    desk: LeadDesk,
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    row: LeadWhatsAppNumber,
    *,
    name: str,
    language: str,
    category: str,
    body: str,
    example: list[str],
    parts: Sequence[rules.Blank] = (),
) -> None:
    """New words for a template Meta has decided on, under the same name; Meta reviews it
    again and it can't be sent until then."""
    desk._require_manager()
    if category not in ("MARKETING", "UTILITY"):
        raise DeskError(422, "Pick Marketing or Utility.")
    template = await _template(desk, row, name, language)
    where = rules.standing(template.status)
    if where not in rules.EDITABLE or template.meta_id is None:
        raise DeskError(
            409,
            "WhatsApp is still checking this one. You can change it once it has decided."
            if where == "PENDING"
            else "WhatsApp doesn't let this one be changed. Write a new one.",
        )
    if where == "APPROVED":
        await _not_in_use(desk, row, name, language, doing="change")
        category = template.category  # Meta never changes an approved one's kind
    if cloud.media_header(template.components) or any(
        isinstance(part, Mapping)
        and str(part.get("type") or "").upper() not in ("BODY", "FOOTER", "BUTTONS")
        for part in template.components or []
    ):
        raise DeskError(
            409,
            "This one has a title or a file. Change it in WhatsApp Manager, or write a new one.",
        )
    text_value, given = _checked(body, example)
    await _same_words(desk.db, row, text_value, but=template.id)
    # Its small line and its buttons stay; an offer has its stop button, an enquiry none.
    kept = [
        {key: value for key, value in dict(part).items() if key in ("type", "text", "buttons")}
        for part in template.components or []
        if isinstance(part, Mapping)
        and str(part.get("type") or "").upper() in ("FOOTER", "BUTTONS")
    ]
    has_buttons = any(str(part.get("type")).upper() == "BUTTONS" for part in kept)
    stops = [rules.stop_button(language)]
    if category != "MARKETING":
        for part in kept:
            if str(part.get("type")).upper() == "BUTTONS":
                part["buttons"] = [
                    button
                    for button in part.get("buttons") or []
                    if not rules.is_stop_button(str(dict(button).get("text") or ""))
                ]
        kept = [part for part in kept if part.get("buttons") != []]
    components = [
        *cloud.template_components(
            text_value,
            given,
            buttons=stops if category == "MARKETING" and not has_buttons else None,
        )
    ]
    components[1:1] = [part for part in kept if str(part["type"]).upper() == "FOOTER"]
    components += [part for part in kept if str(part["type"]).upper() == "BUTTONS"]
    try:
        made = await api.edit_template(
            template.meta_id,
            token(cfg, row),
            components=components,
            category=category if category != template.category else None,
        )
    except cloud.WhatsAppError as error:
        raise DeskError(422, rules.refused(error)) from None
    template.components = rules.with_ours(components, parts=parts, asked=category)
    kind = str(made.get("category") or category).upper()
    if template.category == "MARKETING" and kind != "MARKETING":
        await budget.keep_price(desk.db, template, [(name, language)], now=desk.now)
    template.category = kind
    template.status = rules.standing(str(made.get("status") or "PENDING"))[:24]
    template.rejected_reason = None
    template.synced_at = template.updated_at = desk.now
    await desk.db.flush()


async def _not_in_use(
    desk: LeadDesk, row: LeadWhatsAppNumber, name: str, language: str | None, *, doing: str
) -> None:
    """A message that goes out by itself is not taken away from under it."""
    for number_row in await numbers(desk.db, desk.tenant_id):
        first = number_config(number_row)["first_reply"]
        if (
            number_row.waba_id == row.waba_id
            and first["on"]
            and first["template"] == name
            and language in (None, first["language"])
        ):
            raise DeskError(
                409,
                f"New leads get this message by itself. Pick another first message, then {doing}"
                " this one.",
            )
    for steps in (
        await desk.db.scalars(
            select(LeadWhatsAppCampaign.steps).where(
                LeadWhatsAppCampaign.tenant_id == desk.tenant_id,
                LeadWhatsAppCampaign.status != "ended",  # a paused one can go on
            )
        )
    ).all():
        if any(
            isinstance(step, Mapping)
            and step.get("template") == name
            and language in (None, step.get("language"))
            for step in steps or []
        ):
            raise DeskError(409, f"A campaign sends this message. End it, then {doing} this one.")


async def delete_template(
    desk: LeadDesk,
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    row: LeadWhatsAppNumber,
    *,
    name: str,
    language: str | None = None,
) -> None:
    """Delete one language of a template, or, without ``language``, all of them."""
    desk._require_manager()
    await _not_in_use(desk, row, name, language, doing="delete")
    query = select(LeadWhatsAppTemplate).where(
        LeadWhatsAppTemplate.tenant_id == row.tenant_id,
        LeadWhatsAppTemplate.waba_id == row.waba_id,
        LeadWhatsAppTemplate.name == name,
    )
    if language is not None:
        query = query.where(LeadWhatsAppTemplate.language == language)
    found = (await desk.db.scalars(query)).all()
    if not found:
        raise DeskError(404, "That message isn't here any more.")
    only = found[0].meta_id if language is not None else None
    if language is not None and only is None:
        raise DeskError(409, "Check with WhatsApp first, then delete it.")
    try:
        await api.delete_template(
            row.waba_id, token(cfg, row), name=name, **({"meta_id": only} if only else {})
        )
    except cloud.WhatsAppError as error:
        raise DeskError(422, rules.refused(error)) from None
    for template in found:
        await desk.db.delete(template)


# ----- auto replies ---------------------------------------------------------------------------


_TITLED: Final[re.Pattern[str]] = re.compile(
    r"(?:mr|mrs|ms|miss|dr|prof|adv|er|shri|shree|sri|smt|श्री|श्रीमती|सौ|डॉ)\.?", re.IGNORECASE
)
_STANDS_IN: Final[re.Pattern[str]] = re.compile(
    r"\b(?:lead|contact|someone|no name|unknown)\b", re.IGNORECASE
)


def first_name(name: str) -> str:
    """What to call somebody: "there" when all we have is a number or a word that stands for
    one. The page does the same (wa-templates/rules.ts, ``firstName``)."""
    words = name.strip().lstrip("~").split()
    if not words or not words[0][0].isalpha() or _STANDS_IN.search(" ".join(words)):
        return "there"
    return (" ".join(words) if _TITLED.fullmatch(words[0]) else words[0])[:60]


async def business_name(db: AsyncSession, row: LeadWhatsAppNumber) -> str:
    """The name a template's {{2}} carries in an automatic message: the workspace's name, or
    the number's WhatsApp name."""
    from ac_platform.tenancy.models import Tenant

    name = await db.scalar(select(Tenant.name).where(Tenant.id == row.tenant_id))
    return " ".join(str(name or row.verified_name or "us").split())[:60]


def auto_values(lead: Lead, business: str, components: Sequence[Any] | None = None) -> list[str]:
    """An automatic template's values: the lead's first name and the business, each in the
    part that stands for it; {{1}} and {{2}} where the words don't tell."""
    return own_values(first_name(lead.name), business, components)


def own_values(first: str, business: str, components: Sequence[Any] | None) -> list[str]:
    both = [first, business]
    if components is None:
        return both
    by = {rules.NAME: first, rules.BUSINESS: business}
    return [
        by.get(part.means, both[at] if at < len(both) else part.example)
        for at, part in enumerate(rules.blanks(components))
    ]


Save = Callable[[], Awaitable[None]]


def _saved_first(save: Save | None) -> Callable[[LeadWhatsAppMessage], Awaitable[None]] | None:
    """``send``'s ``before``: the message is on record before it leaves."""
    if save is None:
        return None

    async def before(_: LeadWhatsAppMessage) -> None:
        await save()

    return before


async def chatting(
    db: AsyncSession, tenant_id: UUID, phones: Collection[str], *, wrote_counts: bool = True
) -> set[str]:
    """Which of these WhatsApp ids have a chat with the workspace already, on whatever lead or
    none (someone answered from the WhatsApp Business app). A message that failed is no chat,
    nor is a test of a template (connected_apps.py): whoever tries their own form after it is
    greeted like anyone. ``wrote_counts`` off: only our own messages to them count."""
    if not phones:
        return set()
    a_test = and_(
        LeadWhatsAppMessage.lead_id.is_(None),
        LeadWhatsAppMessage.kind == "template",
        LeadWhatsAppMessage.sent_by_person_id.is_not(None),
    )
    spoke = and_(LeadWhatsAppMessage.status != "failed", ~a_test)
    if not wrote_counts:
        spoke = and_(spoke, LeadWhatsAppMessage.direction == "out")
    return set(
        (
            await db.scalars(
                select(LeadWhatsAppMessage.wa_id)
                .where(
                    LeadWhatsAppMessage.tenant_id == tenant_id,
                    LeadWhatsAppMessage.wa_id.in_(phones),
                    LeadWhatsAppMessage.erased_at.is_(None),
                    spoke,
                )
                .distinct()
            )
        ).all()
    )


async def first_replies(
    db: AsyncSession,
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    *,
    now: datetime,
    store: Any = None,
    save: Save | None = None,
) -> int:
    """An instant first reply to new ad leads who said yes to WhatsApp on their form, or
    to every new lead when a manager chose that (never one already in a WhatsApp chat, nor
    one who said no to WhatsApp). Somebody who said yes on the form and wrote before this
    ran gets no template: the same words as plain text, when neither the AI nor a person
    answers them. A chosen file goes in the template's header, or with those words.
    ``save`` (the loop's commit) puts each message on record before it leaves and what came
    of it after, so a restart in between never sends a lead a second first reply."""
    from ac_platform.lead_desk.whatsapp import media as files

    sent = 0
    for row in (
        await db.scalars(
            select(LeadWhatsAppNumber).where(
                LeadWhatsAppNumber.status == "active", open_company(LeadWhatsAppNumber.tenant_id)
            )
        )
    ).all():
        rule = number_config(row)["first_reply"]
        every = rule.get("who") == "every_lead"
        if not (rule["on"] and rule["template"] and rule["language"]):
            continue
        chosen = next(
            (
                t
                for t in await approved_templates(db, row)
                if (t.name, t.language) == (rule["template"], rule["language"])
            ),
            None,
        )
        header = cloud.media_header(chosen.components) if chosen is not None else None
        business = await business_name(db, row)
        if not (rule.get("agreed_at") if every else rule["consent_question"]):
            continue
        chat = select(LeadWhatsAppMessage.id).where(LeadWhatsAppMessage.lead_id == Lead.id)
        if not every:
            chat = chat.where(LeadWhatsAppMessage.direction == "out")
        leads = (
            await db.scalars(
                select(Lead)
                .where(
                    Lead.tenant_id == row.tenant_id,
                    Lead.created_at >= now - FIRST_REPLY_WITHIN,
                    # first_reply_fits, in SQL: real leads that reached us just now.
                    now - FIRST_REPLY_WITHIN <= ARRIVED,
                    Lead.test_data.is_(False),
                    Lead.binned_at.is_(None),
                    Lead.merged_into_id.is_(None),
                    purposes.sales(row.tenant_id),
                    Lead.source.in_(first_reply_sources(every)),
                    Lead.phone.is_not(None),
                    ~chat.exists(),
                )
                .order_by(Lead.created_at)
                .limit(FIRST_REPLY_LOOK)
                .with_for_update(skip_locked=True)
            )
        ).all()
        if not leads:
            continue
        # The workspace's Not leads list never gets an automatic message, nor does someone a
        # chat is going on with already on another lead or on none.
        listed = await not_leads.listed_numbers(db, row.tenant_id)
        talking = await chatting(
            db,
            row.tenant_id,
            {wa for lead in leads if (wa := cloud.wa_id(lead.phone)) is not None},
            wrote_counts=every,
        )
        tried = 0
        for lead in leads:
            if tried >= FIRST_REPLIES_AT_ONCE:
                break
            if not first_reply_fits(lead, now):
                continue  # the same rule again, right before a message leaves
            wa = cloud.wa_id(lead.phone)
            if wa is None or wa in talking or cloud.e164(wa) in listed:
                continue
            if save is not None and await db.scalar(
                select(LeadWhatsAppMessage.id)
                .where(
                    LeadWhatsAppMessage.lead_id == lead.id,
                    *([] if every else [LeadWhatsAppMessage.direction == "out"]),
                )
                .limit(1)
            ):
                continue  # someone wrote to them while the leads before were sent to
            if every:
                if await said_no(db, lead):
                    continue
            elif not form_said_yes(lead.payload, rule["consent_question"]):
                continue
            if not await _first_reply_fits(db, lead, now):
                continue
            values = auto_values(lead, business, chosen.components if chosen else None)
            words: str | None = None
            if not every and cloud.window_open(await _last_inbound(db, lead), now):
                if (
                    chosen is None
                    or await _ai_answers(db, row.tenant_id)
                    or not cloud.window_open(await _last_inbound(db, lead, row), now)
                ):
                    continue
                words = cloud.template_words(chosen.components, values)
            desk = LeadDesk(
                db,
                Viewer(
                    person_id=row.connected_by_person_id,
                    tenant_id=row.tenant_id,
                    role="system",
                    name="WhatsApp",
                ),
                now=now,
            )
            file_id = files.pick(rule.get("media_rules"), lead, rule.get("media_id"))
            if words and file_id and chosen is not None and len(words) > CAPTION_LIMIT:
                words = cloud.fill(cloud.template_text(chosen.components), values)
            tried += 1
            try:
                message = await send(
                    desk,
                    cfg,
                    api,
                    lead.id,
                    command_id=uuid4(),
                    number_id=row.id,
                    body=words,
                    template=rule["template"] if words is None else None,
                    language=rule["language"] if words is None else None,
                    values=values if words is None else [],
                    auto="first_reply",
                    media_id=file_id if header or words else None,
                    store=store,
                    before=_saved_first(save),
                )
            except WroteFirst:
                if save is not None:
                    await save()
                continue
            except DeskError as error:
                # A file archived since, or a template changed at Meta: never a loop.
                log.warning("whatsapp first reply to %s not sent: %s", lead.id, error)
                continue
            sent += message.status == "sent"
            if save is not None:
                await save()
    return sent


async def out_of_hours_replies(
    db: AsyncSession,
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    *,
    now: datetime,
    save: Save | None = None,
) -> int:
    """A reply to messages that arrive outside work hours, at most once in 12 hours.
    ``save`` as for ``first_replies``."""
    from ac_platform.lead_desk.models import LeadDeskSettings

    sent = 0
    for row in (
        await db.scalars(
            select(LeadWhatsAppNumber).where(
                LeadWhatsAppNumber.status == "active", open_company(LeadWhatsAppNumber.tenant_id)
            )
        )
    ).all():
        rule = number_config(row)["out_of_hours"]
        if not (rule["on"] and rule["text"]):
            continue
        settings = await db.get(LeadDeskSettings, row.tenant_id)
        hours = work_hours.parse((settings.config if settings else None) or {})
        if hours is None or work_hours.inside(hours, now):
            continue
        waiting = (
            await db.scalars(
                select(LeadWhatsAppMessage)
                .where(
                    LeadWhatsAppMessage.number_id == row.id,
                    LeadWhatsAppMessage.direction == "in",
                    LeadWhatsAppMessage.kind != "reaction",
                    _numbered(),
                    counts.message_asks(),
                    LeadWhatsAppMessage.created_at >= now - timedelta(minutes=30),
                    LeadWhatsAppMessage.lead_id.is_not(None),
                )
                .order_by(LeadWhatsAppMessage.created_at.desc())  # their newest message
                .limit(50)
            )
        ).all()
        done: set[str] = set()
        for message in waiting:
            if message.wa_id in done or message.lead_id is None:
                continue
            done.add(message.wa_id)
            recent = await db.scalar(
                select(func.count())
                .select_from(LeadWhatsAppMessage)
                .where(
                    LeadWhatsAppMessage.number_id == row.id,
                    LeadWhatsAppMessage.wa_id == message.wa_id,
                    LeadWhatsAppMessage.direction == "out",
                    or_(
                        LeadWhatsAppMessage.auto == "out_of_hours",
                        LeadWhatsAppMessage.created_at >= message.created_at,
                    ),
                    LeadWhatsAppMessage.created_at >= now - OUT_OF_HOURS_EVERY,
                )
            )
            if recent or not await _fixed_text_fits(db, message, now):
                continue
            desk = LeadDesk(
                db,
                Viewer(
                    person_id=row.connected_by_person_id,
                    tenant_id=row.tenant_id,
                    role="system",
                    name="WhatsApp",
                ),
                now=now,
            )
            try:
                reply = await send(
                    desk,
                    cfg,
                    api,
                    message.lead_id,
                    command_id=uuid4(),
                    number_id=row.id,
                    body=rule["text"],
                    template=None,
                    language=None,
                    values=[],
                    auto="out_of_hours",
                    before=_saved_first(save),
                    to=message.wa_id,
                )
            except DeskError as error:
                # Their lead went to the Bin: the others still get theirs.
                log.warning("whatsapp after-hours reply to %s not sent: %s", message.lead_id, error)
                continue
            sent += reply.status == "sent"
            if save is not None:
                await save()
    return sent


# A message whose sending a restart cut off: nobody knows whether it left, so it says so and
# is never sent again by itself. Every message still "queued" after this long is one.
IN_FLIGHT: Final[timedelta] = timedelta(minutes=5)
INTERRUPTED: Final = "interrupted"
NOT_CONFIRMED: Final = (
    "Not confirmed: the app restarted while this was being sent. It may have reached them."
)
# The same doubt when Meta took the request and the line broke before its answer.
NO_ANSWER: Final = "Not confirmed: WhatsApp didn't answer. It may have reached them."


def _why(error: cloud.WhatsAppError) -> tuple[str, str]:
    """What a message that didn't go keeps: the code and the reason."""
    if error.unsure:
        return INTERRUPTED, NO_ANSWER
    return str(error.code) if error.code is not None else "refused", str(error)[:200]


async def settle_interrupted(db: AsyncSession, now: datetime) -> int:
    """Messages a restart cut off, marked "not confirmed"."""
    done = await db.execute(
        update(LeadWhatsAppMessage)
        .where(
            LeadWhatsAppMessage.direction == "out",
            LeadWhatsAppMessage.status == "queued",
            LeadWhatsAppMessage.created_at < now - IN_FLIGHT,
        )
        .values(status="failed", status_at=now, error_code=INTERRUPTED, error_title=NOT_CONFIRMED)
        .returning(LeadWhatsAppMessage.id)
    )
    return len(done.all())


_GONE = """
    UPDATE lead_desk_whatsapp_messages m SET body = NULL, media = NULL, erased_at = :now
    WHERE m.id IN (
      SELECT x.id FROM lead_desk_whatsapp_messages x
      WHERE x.erased_at IS NULL AND x.lead_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM lead_desk_leads l WHERE l.tenant_id = x.tenant_id AND l.id = x.lead_id
        )
      LIMIT 500
    )
"""


_GONE_PROOF = """
    UPDATE lead_desk_whatsapp_campaign_leads c SET proof = NULL, updated_at = :now
    WHERE c.id IN (
      SELECT x.id FROM lead_desk_whatsapp_campaign_leads x
      WHERE x.proof IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM lead_desk_leads l WHERE l.tenant_id = x.tenant_id AND l.id = x.lead_id
        )
      LIMIT 500
    )
"""


async def erasure_sweep(db: AsyncSession, now: datetime) -> int:
    """A lead that leaves Lead Desk takes its WhatsApp words with it, and the note of how
    they agreed to a campaign (the campaign keeps only its counts)."""
    result = await db.execute(text(_GONE), {"now": now})
    await db.execute(text(_GONE_PROOF), {"now": now})
    return int(getattr(result, "rowcount", 0) or 0)
