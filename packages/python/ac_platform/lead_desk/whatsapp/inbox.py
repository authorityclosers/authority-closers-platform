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
from collections.abc import Awaitable, Callable, Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Final
from uuid import UUID, uuid4, uuid5

from sqlalchemy import ColumnElement, and_, func, or_, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import hours as work_hours
from ac_platform.lead_desk import merging, outreach
from ac_platform.lead_desk.models import (
    Lead,
    LeadEvent,
    LeadWhatsAppCampaignMessage,
    LeadWhatsAppMessage,
    LeadWhatsAppNumber,
    LeadWhatsAppTemplate,
)
from ac_platform.lead_desk.store import ARRIVED, DeskError, LeadDesk, Viewer, owner_names
from ac_platform.lead_desk.whatsapp import cloud, dispatch, not_leads
from ac_platform.partner_events.lead_events import consent_granted

log = logging.getLogger(__name__)

OPT_IN: Final[str] = "whatsapp_opt_in"  # the lead event marker (kind "edited")
STATUS_ORDER: Final[dict[str, int]] = {"queued": 0, "sent": 1, "delivered": 2, "read": 3}
FIRST_REPLY_WITHIN: Final[timedelta] = timedelta(minutes=30)
OUT_OF_HOURS_EVERY: Final[timedelta] = timedelta(hours=12)
CONVERSATION_LIMIT: Final[int] = 200
INBOX_LIMIT: Final[int] = 100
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
# What an automatic message can fill in: the lead's first name and the business (auto_values).
AUTO_BLANKS: Final[int] = 2
TOO_MANY_BLANKS: Final[str] = (
    "This message has more blanks than their name and your business. Pick another one."
)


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


async def connect_shared(
    desk: LeadDesk, cfg: cloud.WhatsAppConfig, api: cloud.Cloud, business_token: str
) -> list[LeadWhatsAppNumber]:
    """Embedded Signup came back to Sales XRay (the redirect flow): connect every number
    of every WhatsApp account the customer shared."""
    desk._require_manager()
    rows: list[LeadWhatsAppNumber] = []
    for waba_id in await api.shared_accounts(business_token):
        for phone_number_id in await api.phone_numbers(waba_id, business_token):
            rows.append(
                await connect_number(
                    desk,
                    cfg,
                    api,
                    business_token,
                    waba_id=waba_id,
                    phone_number_id=phone_number_id,
                )
            )
    return rows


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
    """Keep one number with its sealed token and a PIN we set; subscribe and register it.
    ``register=False`` keeps a number Meta registered already (its dashboard test number,
    dev only), with no PIN of ours. A number that is also on the WhatsApp Business app is
    never registered: it is already, and registering again would take it off the phone."""
    elsewhere = await desk.db.scalar(
        select(LeadWhatsAppNumber.tenant_id).where(
            LeadWhatsAppNumber.phone_number_id == phone_number_id,
            LeadWhatsAppNumber.status == "active",
            LeadWhatsAppNumber.tenant_id != desk.tenant_id,
        )
    )
    if elsewhere is not None:
        raise DeskError(409, "This WhatsApp number is connected to another organisation.")
    facts = await api.number(phone_number_id, business_token)
    if facts.get("on_app") == "yes":
        register = False
    await api.subscribe(waba_id, business_token)
    pin = cloud.new_pin() if register else None
    if pin is not None:
        await api.register(phone_number_id, business_token, pin)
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
    sealed_pin = cloud.seal(cfg, pin, phone_number_id=phone_number_id, what="pin") if pin else None
    if row is None:
        row = LeadWhatsAppNumber(
            id=uuid4(),
            tenant_id=desk.tenant_id,
            waba_id=waba_id,
            phone_number_id=phone_number_id,
            config={},
            status="active",
            connected_by_person_id=desk.viewer.person_id,
            created_at=desk.now,
            token=sealed,
        )
        desk.db.add(row)
    row.waba_id = waba_id
    row.token = sealed
    row.pin = sealed_pin
    row.display_number = facts["display_number"]
    row.verified_name = facts["verified_name"] or None
    row.quality = facts["quality"] or None
    # A refusal from before this connection says nothing about it (reach.blocks).
    row.config = {**(row.config or {}), CONNECTED_AT: desk.now.isoformat()}
    row.updated_at = desk.now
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
    leads_created: int = 0
    statuses: int = 0
    templates: int = 0
    stops: int = 0
    # Kept with no lead: a team member or a number on the Not leads list (not_leads.py).
    not_leads: int = 0


async def _stop_word(
    db: AsyncSession,
    row: LeadWhatsAppNumber,
    lead: Lead,
    words: str | None,
    *,
    now: datetime,
    wa_id: str,
) -> bool:
    """They wrote STOP (or "band karo", "बंद करो", "थांबवा"): their no is recorded on the
    lead, so no first reply, sequence step or broadcast goes to them again (whether or not
    AI replies are on)."""
    from ac_platform.lead_desk.ai_replies import rules as ai_rules

    if not ai_rules.opt_out(words):
        return False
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
    # Written from the number of a lead merged into this one: the line notes it (merging.py), so
    # their no goes back with that lead. It is written also when this lead's own answer is no.
    phone = cloud.e164(wa_id)
    came_with = await merging.came_with(desk, {phone: lead})
    if not came_with and await said_no(db, lead):
        return False
    desk._event(
        lead,
        "edited",
        {
            OPT_IN: False,
            "how": "They wrote STOP on WhatsApp",
            **merging.mark(came_with.get(phone)),
        },
        actor=None,
    )
    await db.flush()
    return True


async def receive(db: AsyncSession, delivery: cloud.Delivery, *, now: datetime) -> Received:
    """File one webhook delivery (the caller commits)."""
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
        lead, created = await lead_for(db, row, message, now=now)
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
                media=message.media,
                status="received",
                meta_time=message.at,
                created_at=now,
            )
            .on_conflict_do_nothing(
                index_elements=["wamid"], index_where=LeadWhatsAppMessage.wamid.is_not(None)
            )
            .returning(LeadWhatsAppMessage.id)
        )
        filed = inserted.first()
        if filed is not None:
            out.messages += 1
            out.leads_created += created
            out.not_leads += lead is None
            if lead is not None:
                lead.updated_at = now
                # Their message answers our newest touch on WhatsApp (v1.95, outreach.py).
                await outreach.link_reply(
                    db,
                    row.tenant_id,
                    lead.id,
                    "whatsapp",
                    message.at or now,
                    {"table": "whatsapp", "id": str(filed[0])},
                )
                if message.kind in ("text", "button") and await _stop_word(
                    db, row, lead, message.body, now=now, wa_id=message.wa_id
                ):
                    out.stops += 1
    for echo in delivery.echoes:
        # Sent from the WhatsApp Business app on the phone: kept in the chat, never a new
        # lead (the business wrote it, the person didn't).
        row = await find(echo.phone_number_id)
        if row is None:
            continue
        phone = cloud.e164(echo.wa_id)
        lead = None
        if not await not_leads.listed(db, row.tenant_id, phone):
            lead = await db.scalar(
                select(Lead).where(Lead.tenant_id == row.tenant_id, Lead.phone == phone)
            )
            # Merged into another lead: the chat goes on there.
            lead = await merging.live(db, lead) if lead is not None else None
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
        if inserted.first() is not None:
            out.echoes += 1
            if lead is not None:
                lead.updated_at = now
    for status in delivery.statuses:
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
        out.statuses += int(getattr(result, "rowcount", 0) or 0)
        # The same state on the touch (v1.95), and on an outside sender's touch for a wamid
        # Sales X-Ray never sent itself (sx-engage on the same number, outreach.py).
        await outreach.copy_whatsapp_status(
            db,
            status.wamid,
            status.status,
            status.at or now,
            str(status.error_code) if status.error_code is not None else None,
            now,
        )
    for change in delivery.templates:
        result = await db.execute(
            update(LeadWhatsAppTemplate)
            .where(
                LeadWhatsAppTemplate.waba_id == change.waba_id,
                LeadWhatsAppTemplate.meta_id == change.meta_id,
            )
            .values(status=change.status, rejected_reason=change.reason, updated_at=now)
        )
        out.templates += int(getattr(result, "rowcount", 0) or 0)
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
    phone = cloud.e164(message.wa_id)
    skip = await not_leads.skip_for(db, row.tenant_id, phone)
    if skip is not None and skip.why == "list":
        return None, False
    lead = await db.scalar(select(Lead).where(Lead.tenant_id == row.tenant_id, Lead.phone == phone))
    if lead is not None:
        return await merging.live(db, lead), False
    if skip is not None:
        return None, False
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
    record = {"name": message.profile_name or phone, "phone": phone}
    lead, outcome = await desk.ingest(
        record,
        source="webhook",
        source_label=f"WhatsApp · {row.display_number}"[:120],
        source_ref=f"wa:{message.wa_id}",
        actor=None,
    )
    return lead, outcome == "created"


# ----- one lead's conversation ------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Conversation:
    lead: Lead
    messages: list[LeadWhatsAppMessage]
    last_inbound: datetime | None
    opted_in: bool
    opt_in_how: str | None
    numbers: list[LeadWhatsAppNumber]


async def _lead(desk: LeadDesk, lead_id: UUID) -> Lead:
    lead = await desk.db.get(Lead, lead_id)
    if lead is None or lead.tenant_id != desk.tenant_id:
        raise DeskError(404, "That lead isn't here.")
    if not (desk.viewer.can_manage or lead.owner_person_id == desk.viewer.person_id):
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


async def opt_in_state(
    db: AsyncSession, lead: Lead, config: Mapping[str, Any] | None = None
) -> tuple[bool, str | None]:
    """Whether this person agreed to WhatsApp, and how. The latest recorded answer wins;
    a message from them, or a yes on their lead form, also counts."""
    marks = (
        await db.scalars(
            select(LeadEvent)
            .where(
                LeadEvent.tenant_id == lead.tenant_id,
                LeadEvent.lead_id.in_(await merging.spoken_on(db, lead.id)),
                LeadEvent.kind == "edited",
            )
            .order_by(LeadEvent.created_at.desc())
        )
    ).all()
    for mark in marks:
        data = mark.data if isinstance(mark.data, dict) else {}
        if isinstance(data.get(OPT_IN), bool):
            return data[OPT_IN], str(data.get("how") or "") or None
    wrote = await db.scalar(
        select(func.count())
        .select_from(LeadWhatsAppMessage)
        .where(await lead_chat_filter(db, lead), LeadWhatsAppMessage.direction == "in")
    )
    if wrote:
        return True, "They messaged you on WhatsApp"
    question = (config or {}).get("consent_question") if config else None
    if question and form_said_yes(lead.payload, str(question)):
        return True, "Yes on their lead form"
    return False, None


async def said_no(db: AsyncSession, lead: Lead) -> bool:
    """Their latest recorded WhatsApp answer is no."""
    marks = (
        await db.scalars(
            select(LeadEvent.data)
            .where(
                LeadEvent.tenant_id == lead.tenant_id,
                LeadEvent.lead_id.in_(await merging.spoken_on(db, lead.id)),
                LeadEvent.kind == "edited",
            )
            .order_by(LeadEvent.created_at.desc())
        )
    ).all()
    for data in marks:
        if isinstance(data, dict) and isinstance(data.get(OPT_IN), bool):
            return data[OPT_IN] is False
    return False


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


async def conversation(desk: LeadDesk, lead_id: UUID) -> Conversation:
    lead = await _lead(desk, lead_id)
    messages = list(
        (
            await desk.db.scalars(
                select(LeadWhatsAppMessage)
                .where(await lead_chat_filter(desk.db, lead))
                .order_by(LeadWhatsAppMessage.created_at.desc())
                .limit(CONVERSATION_LIMIT)
            )
        ).all()
    )
    messages.reverse()
    last_inbound = max(
        (m.meta_time or m.created_at for m in messages if m.direction == "in"), default=None
    )
    rows = await numbers(desk.db, desk.tenant_id)
    first = number_config(rows[0])["first_reply"] if rows else None
    opted, how = await opt_in_state(desk.db, lead, first)
    return Conversation(lead, messages, last_inbound, opted, how, rows)


async def record_opt_in(
    desk: LeadDesk, lead_id: UUID, *, command_id: UUID, agreed: bool, how: str
) -> None:
    """The seller records the person's yes (or no) to WhatsApp, with how they said it."""
    seen = await desk._command_seen(command_id)
    if seen is not None:
        return
    lead = await _lead(desk, lead_id)
    desk._event(
        lead,
        "edited",
        {OPT_IN: agreed, "how": how.strip()[:200] or None},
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
    ).where(_number_chat(desk, number_id, wa), LeadWhatsAppMessage.direction == "in")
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
    last_inbound: datetime


async def team_conversation(desk: LeadDesk, number_id: UUID, wa: str) -> TeamConversation:
    row = await desk.db.get(LeadWhatsAppNumber, number_id)
    if row is None or row.tenant_id != desk.tenant_id:
        raise DeskError(404, TEAM_CHAT_MISSING)
    heard = await last_inbound_for_number(desk, number_id, wa, team_only=True)
    if heard is None:
        raise DeskError(404, TEAM_CHAT_MISSING)
    messages = list(
        await desk.db.scalars(
            select(LeadWhatsAppMessage)
            .where(_number_chat(desk, number_id, wa), LeadWhatsAppMessage.lead_id.is_(None))
            .order_by(
                func.coalesce(LeadWhatsAppMessage.meta_time, LeadWhatsAppMessage.created_at),
                LeadWhatsAppMessage.created_at,
                LeadWhatsAppMessage.id,
            )
        )
    )
    return TeamConversation(row, messages, heard)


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
    if heard is None:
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
    message = await desk.db.scalar(
        insert(LeadWhatsAppMessage)
        .values(
            id=message_id,
            tenant_id=desk.tenant_id,
            number_id=number_id,
            wa_id=wa,
            direction="out",
            kind="text",
            body=words,
            status="queued",
            sent_by_person_id=desk.viewer.person_id,
            created_at=desk.now,
        )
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
            desk.db, tenant_id=desk.tenant_id, number_id=number_id, to=wa, automatic=False
        )
    except cloud.WhatsAppError as error:
        raise DeskError(409, str(error)) from None
    try:
        message.wamid = await api.send_text(row.phone_number_id, token(cfg, row), to=wa, body=words)
        message.status = "sent"
    except cloud.WhatsAppError as error:
        message.status = "failed"
        message.error_code = str(error.code) if error.code is not None else "refused"
        message.error_title = str(error)[:200]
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
                    LeadWhatsAppTemplate.status == "APPROVED",
                )
                .order_by(LeadWhatsAppTemplate.name, LeadWhatsAppTemplate.language)
            )
        ).all()
    )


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
) -> LeadWhatsAppMessage:
    """Send one WhatsApp to a lead from one of the organisation's numbers. ``media_id`` is a
    file from the workspace's WhatsApp files (``store`` holds it): in the header of a
    template that has a file header, or on its own (with ``body`` as its caption) inside
    the 24-hour window. ``before`` is called with the message, still "queued", right before
    Meta is asked: a sender that works through a list commits there, so a message that left is
    always on record (campaigns.py)."""
    from ac_platform.lead_desk.whatsapp import media as files

    parts = 0
    header_kind: str | None = None
    attached = await files.one(desk.db, desk.tenant_id, media_id) if media_id is not None else None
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
    # An automatic message (first reply, after hours, a sequence step, a broadcast) goes to
    # any of the workspace's leads, whoever's desk it is on: the "system" sender is no
    # manager, so the desk's own lookup would see only the connector's leads.
    lead = await _auto_lead(desk, lead_id) if auto else await _lead(desk, lead_id)
    if not auto and lead.binned_at is not None:
        raise DeskError(409, "This lead is in the Bin. Restore it to reply.")
    # An answer goes to the number that wrote: a merged lead has two.
    wrote = await _wrote_from(desk.db, lead) if template is None else None
    wa = to or wrote or cloud.wa_id(lead.phone)
    if wa is None:
        raise DeskError(422, "Add a phone number with its country code to WhatsApp this lead.")
    # The outreach limits first (v1.95): a person's send refuses on a block (a STOP); an
    # automation's verdict is kept (campaign runs ask before sending, campaigns.py; first
    # and after-hours replies answer the lead's own enquiry).
    verdict = await outreach.enforce(desk, lead, "whatsapp", "person") if not auto else None
    rows = await numbers(desk.db, desk.tenant_id)
    row = next((r for r in rows if number_id is None or r.id == number_id), None)
    if row is None:
        raise DeskError(409, "Connect a WhatsApp number in Settings → Integrations first.")
    chat = await conversation(desk, lead.id) if not auto else None
    last_inbound = chat.last_inbound if chat else await _last_inbound(desk.db, lead)
    values = [str(value).strip()[:1024] for value in values][:10]
    shown: str | None
    if template is None:
        text_value = (body or "").strip()
        if not text_value and attached is None:
            raise DeskError(422, "Write a message.")
        if not cloud.window_open(last_inbound, desk.now):
            raise DeskError(
                409,
                "It's more than 24 hours since their last message: send an approved template.",
            )
        shown = text_value[: cloud.TEXT_LIMIT] or None
        kind = attached.kind if attached is not None else "text"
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
        parts = needed = cloud.placeholders(cloud.template_text(chosen.components))
        if len([v for v in values if v]) < needed:
            raise DeskError(422, f"Fill in all {needed} parts of the template.")
        if not cloud.window_open(last_inbound, desk.now) and not auto:
            agreed, _ = await opt_in_state(desk.db, lead, number_config(row)["first_reply"])
            if not agreed:
                raise DeskError(
                    409,
                    "They haven't agreed to WhatsApp yet. When they say yes, mark it on the lead.",
                )
        shown, kind = (
            cloud.fill(cloud.template_text(chosen.components), values[:needed]),
            "template",
        )
    message = LeadWhatsAppMessage(
        id=uuid4(),
        tenant_id=desk.tenant_id,
        number_id=row.id,
        lead_id=lead.id,
        wa_id=wa,
        direction="out",
        kind=kind,
        body=shown,
        template_name=template,
        template_language=language if template else None,
        media={
            "library_id": str(attached.id),
            "filename": attached.filename,
            "mime_type": attached.content_type,
        }
        if attached is not None
        else None,
        status="queued",
        sent_by_person_id=None if auto else desk.viewer.person_id,
        auto=auto,
        created_at=desk.now,
    )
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
        await dispatch.guard(
            desk.db, tenant_id=desk.tenant_id, number_id=row.id, to=wa, automatic=bool(auto)
        )

    try:
        await dispatch_guard()
        uploaded: str | None = None
        if attached is not None:
            if store is None or not getattr(store, "available", False):
                raise cloud.WhatsAppError("Files for WhatsApp can't be sent from here yet.")
            uploaded = await files.meta_id(
                desk.db, cfg, api, store, attached, row, token=token(cfg, row), now=desk.now
            )
        if template is None and attached is not None and uploaded is not None:
            await dispatch_guard()
            wamid = await api.send_media(
                row.phone_number_id,
                token(cfg, row),
                to=wa,
                kind=attached.kind,
                media_id=uploaded,
                filename=attached.filename,
                caption=shown,
            )
        elif template is None:
            await dispatch_guard()
            wamid = await api.send_text(
                row.phone_number_id, token(cfg, row), to=wa, body=shown or ""
            )
        elif attached is not None and uploaded is not None and header_kind is not None:
            await dispatch_guard()
            wamid = await api.send_template(
                row.phone_number_id,
                token(cfg, row),
                to=wa,
                name=template,
                language=language or "",
                values=values[:parts],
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
                values=values[:parts],
            )
        message.wamid = wamid
        message.status = "sent"
        message.status_at = desk.now
    except cloud.WhatsAppError as error:
        message.status = "failed"
        message.error_code = str(error.code) if error.code is not None else "refused"
        message.error_title = str(error)[:200]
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
        content_kind="template" if template else "file" if attached is not None else "text",
        via="cloud",
        provider="meta_cloud",
        person_id=None if auto else desk.viewer.person_id,
        automation=auto,
        status="failed" if message.status == "failed" else "sent",
        whatsapp_message_id=message.id,
        template_name=template,
        attachment={"kind": attached.kind, "name": attached.filename}
        if attached is not None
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
}


async def bulk_plan(
    desk: LeadDesk, row: LeadWhatsAppNumber, lead_ids: Sequence[UUID]
) -> tuple[list[Lead], dict[str, int]]:
    """Who a bulk template goes to, and who is skipped and why. Stricter than one message:
    every lead needs a recorded yes (a lead form's yes, a message from them, or a seller's
    record of it), whatever the 24-hour window; a recorded no is never messaged."""
    rules = number_config(row)["first_reply"]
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
        elif cloud.wa_id(lead.phone) is None:
            reason = "no_whatsapp"
        else:
            agreed, how = await opt_in_state(desk.db, lead, rules)
            reason = "" if agreed else "said_stop" if how else "no_yes"
        if reason:
            skipped[reason] = skipped.get(reason, 0) + 1
        else:
            ready.append(lead)
    return ready, skipped


def bulk_values(values: Sequence[str], lead: Lead) -> list[str]:
    """A template's values for one lead: {name} becomes their first name."""
    first = (lead.name or "").split(" ")[0] or "there"
    return [str(value).replace("{name}", first) for value in values]


async def _wrote_from(db: AsyncSession, lead: Lead) -> str | None:
    """The number this lead's newest message came from."""
    found: str | None = await db.scalar(
        select(LeadWhatsAppMessage.wa_id)
        .where(await lead_chat_filter(db, lead), LeadWhatsAppMessage.direction == "in")
        .order_by(
            func.coalesce(LeadWhatsAppMessage.meta_time, LeadWhatsAppMessage.created_at).desc(),
            LeadWhatsAppMessage.created_at.desc(),
        )
        .limit(1)
    )
    return found


async def _last_inbound(db: AsyncSession, lead: Lead) -> datetime | None:
    at: datetime | None = await db.scalar(
        select(
            func.max(func.coalesce(LeadWhatsAppMessage.meta_time, LeadWhatsAppMessage.created_at))
        ).where(await lead_chat_filter(db, lead), LeadWhatsAppMessage.direction == "in")
    )
    return at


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


_THREADS = """
    SELECT DISTINCT ON (m.wa_id, m.number_id, m.lead_id)
           m.lead_id, m.wa_id, m.number_id, m.body, m.kind, m.direction, m.status,
           COALESCE(m.meta_time, m.created_at) AS at
    FROM lead_desk_whatsapp_messages m
    WHERE m.tenant_id = :tenant AND m.erased_at IS NULL AND m.created_at >= :since
    ORDER BY m.wa_id, m.number_id, m.lead_id, COALESCE(m.meta_time, m.created_at) DESC, m.id DESC
"""

# The reply clock: their first message after our last one, per conversation.
_WAITING_SINCE = """
    SELECT i.wa_id, i.number_id, i.lead_id, MIN(COALESCE(i.meta_time, i.created_at)) AS at
    FROM lead_desk_whatsapp_messages i
    WHERE i.tenant_id = :tenant AND i.direction = 'in' AND i.erased_at IS NULL
      AND i.created_at >= :since
      AND COALESCE(i.meta_time, i.created_at) > COALESCE(
        (SELECT MAX(COALESCE(o.meta_time, o.created_at)) FROM lead_desk_whatsapp_messages o
         WHERE o.tenant_id = i.tenant_id AND o.wa_id = i.wa_id AND o.number_id = i.number_id
           AND o.lead_id IS NOT DISTINCT FROM i.lead_id AND o.direction = 'out'),
        '-infinity'::timestamptz)
    GROUP BY i.wa_id, i.number_id, i.lead_id
"""


async def inbox(desk: LeadDesk, *, days: int = 30) -> list[Thread]:
    """Conversations of the last month, newest first; a seller sees their own leads'."""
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
    marks = (
        await not_leads.ignored(desk.db, desk.tenant_id)
        if any(row.lead_id not in leads for row in rows)
        else {}
    )
    out: list[Thread] = []
    for row in rows:
        lead = leads.get(row.lead_id) if row.lead_id else None
        phone = cloud.e164(row.wa_id)
        team_heard = team_inbound.get((row.number_id, row.wa_id))
        excluded = marks.get(phone)
        listed = excluded is not None and excluded.why == "list"
        mark = excluded if row.lead_id is None else None
        if row.lead_id is None and phone in lead_phones and not listed:
            continue
        team_chat = row.lead_id is None and team_heard is not None
        if (
            not desk.viewer.can_manage
            and not team_chat
            and (lead is None or lead.owner_person_id != desk.viewer.person_id)
        ):
            continue
        heard = team_heard if team_chat else inbound.get(row.wa_id)
        if listed and row.lead_id is not None:
            heard = lead_inbound.get(row.lead_id)
        open_ = cloud.window_open(heard, desk.now)
        owner = lead.owner_person_id if lead else None
        number = places.get(row.number_id)
        out.append(
            Thread(
                lead_id=lead.id if lead else None,
                lead_name=lead.name
                if lead
                else (mark.label if mark and mark.label else cloud.e164(row.wa_id)),
                wa_id=row.wa_id,
                last_text=row.body if row.body else None,
                last_at=row.at,
                last_direction=row.direction,
                waiting=row.direction == "in",
                window_open=open_,
                number_id=row.number_id,
                place=f"WhatsApp · {number}" if number else None,
                last_kind=row.kind,
                last_status=row.status,
                waiting_since=since_in.get((row.wa_id, row.number_id, row.lead_id))
                if row.direction == "in"
                else None,
                window_closes_at=heard + cloud.WINDOW if open_ and heard else None,
                owner_id=owner,
                owner_name=owners.get(owner) if owner else None,
                not_lead=mark.why if mark else None,
                team_chat=team_chat,
                binned=lead is not None and lead.binned_at is not None,
            )
        )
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
    """Bring the account's templates in from Meta; ones gone at Meta go here too."""
    found = await api.templates(row.waba_id, token(cfg, row))
    keep: set[tuple[str, str]] = set()
    for item in found:
        name, language = str(item.get("name") or ""), str(item.get("language") or "")
        category = str(item.get("category") or "").upper()
        if not name or not language or category not in ("MARKETING", "UTILITY", "AUTHENTICATION"):
            continue
        keep.add((name, language))
        quality = item.get("quality_score")
        values: dict[str, Any] = {
            "meta_id": str(item.get("id") or "")[:32] or None,
            "category": category,
            "status": str(item.get("status") or "")[:24],
            "components": item.get("components")
            if isinstance(item.get("components"), list)
            else [],
            "quality": str(quality.get("score"))[:16]
            if isinstance(quality, Mapping) and quality.get("score")
            else None,
            "rejected_reason": str(item.get("rejected_reason") or "")[:200] or None,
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
    stale = [
        template
        for template in (
            await db.scalars(
                select(LeadWhatsAppTemplate).where(
                    LeadWhatsAppTemplate.tenant_id == row.tenant_id,
                    LeadWhatsAppTemplate.waba_id == row.waba_id,
                )
            )
        ).all()
        if (template.name, template.language) not in keep
    ]
    for template in stale:
        await db.delete(template)
    return len(keep)


async def create_template(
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
    media_id: UUID | None = None,
    store: Any = None,
) -> None:
    """Send a new template to Meta for review; it shows as pending until Meta decides. With
    ``media_id`` (a file from the workspace's WhatsApp files) it gets a file header of that
    kind, with the file as Meta's example; each send then carries a file of that kind."""
    from ac_platform.lead_desk.whatsapp import media as files

    desk._require_manager()
    if not cloud.TEMPLATE_NAME.fullmatch(name):
        raise DeskError(422, "Use lower-case letters, numbers and underscores for the name.")
    if not cloud.LANGUAGE.fullmatch(language):
        raise DeskError(422, "Pick the template's language.")
    if category not in ("MARKETING", "UTILITY"):
        raise DeskError(422, "Pick Marketing or Utility.")
    text_value = body.strip()
    if not text_value or len(text_value) > 1024:
        raise DeskError(422, "Write the message, up to 1,024 characters.")
    needed = cloud.placeholders(text_value)
    if len([value for value in example if value.strip()]) < needed:
        raise DeskError(422, f"Give an example for each of the {needed} parts in braces.")
    header: dict[str, str] | None = None
    components: list[dict[str, Any]] = [{"type": "BODY", "text": text_value}]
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
        components.insert(0, {"type": "HEADER", "format": attached.kind.upper()})
    made = await api.create_template(
        row.waba_id,
        token(cfg, row),
        name=name,
        language=language,
        category=category,
        body=text_value,
        example=[value.strip() for value in example[:needed]],
        **({"header": header} if header else {}),
    )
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
            category=category,
            status=str(made.get("status") or "PENDING")[:24],
            components=components,
            synced_at=desk.now,
            created_at=desk.now,
            updated_at=desk.now,
        )
        .on_conflict_do_nothing(index_elements=["tenant_id", "waba_id", "name", "language"])
    )


async def delete_template(
    desk: LeadDesk,
    cfg: cloud.WhatsAppConfig,
    api: cloud.Cloud,
    row: LeadWhatsAppNumber,
    *,
    name: str,
) -> None:
    desk._require_manager()
    await api.delete_template(row.waba_id, token(cfg, row), name=name)
    for template in (
        await desk.db.scalars(
            select(LeadWhatsAppTemplate).where(
                LeadWhatsAppTemplate.tenant_id == row.tenant_id,
                LeadWhatsAppTemplate.waba_id == row.waba_id,
                LeadWhatsAppTemplate.name == name,
            )
        )
    ).all():
        await desk.db.delete(template)


# ----- auto replies ---------------------------------------------------------------------------


def first_name(name: str) -> str:
    words = name.strip().split()
    return words[0][:60] if words and not words[0].startswith("+") else "there"


async def business_name(db: AsyncSession, row: LeadWhatsAppNumber) -> str:
    """The name a template's {{2}} carries in an automatic message: the workspace's name, or
    the number's WhatsApp name."""
    from ac_platform.tenancy.models import Tenant

    name = await db.scalar(select(Tenant.name).where(Tenant.id == row.tenant_id))
    return " ".join(str(name or row.verified_name or "us").split())[:60]


def auto_values(lead: Lead, business: str) -> list[str]:
    """An automatic template's values: {{1}} the lead's first name, {{2}} the business."""
    return [first_name(lead.name), business]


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
    one who said no to WhatsApp). With a file chosen, it goes in the template's header, or,
    for a template without one, right after it while the chat is open (they wrote first).
    ``save`` (the loop's commit) puts each message on record before it leaves and what came
    of it after, so a restart in between never sends a lead a second first reply."""
    from ac_platform.lead_desk.whatsapp import media as files

    sent = 0
    for row in (
        await db.scalars(select(LeadWhatsAppNumber).where(LeadWhatsAppNumber.status == "active"))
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
            tried += 1
            try:
                message = await send(
                    desk,
                    cfg,
                    api,
                    lead.id,
                    command_id=uuid4(),
                    number_id=row.id,
                    body=None,
                    template=rule["template"],
                    language=rule["language"],
                    values=auto_values(lead, business),
                    auto="first_reply",
                    media_id=file_id if header else None,
                    store=store,
                    before=_saved_first(save),
                )
            except DeskError as error:
                # A file archived since, or a template changed at Meta: never a loop.
                log.warning("whatsapp first reply to %s not sent: %s", lead.id, error)
                continue
            sent += message.status == "sent"
            if save is not None:
                await save()
            if (
                message.status == "sent"
                and file_id is not None
                and header is None
                and cloud.window_open(await _last_inbound(db, lead), now)
            ):
                try:
                    await send(
                        desk,
                        cfg,
                        api,
                        lead.id,
                        command_id=uuid4(),
                        number_id=row.id,
                        body=None,
                        template=None,
                        language=None,
                        values=[],
                        auto="first_reply",
                        media_id=file_id,
                        store=store,
                        before=_saved_first(save),
                    )
                except DeskError as error:
                    log.warning("whatsapp first-reply file to %s not sent: %s", lead.id, error)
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
        await db.scalars(select(LeadWhatsAppNumber).where(LeadWhatsAppNumber.status == "active"))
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
                    LeadWhatsAppMessage.created_at >= now - timedelta(minutes=30),
                    LeadWhatsAppMessage.lead_id.is_not(None),
                )
                .order_by(LeadWhatsAppMessage.created_at)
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
            if recent:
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
