"""Payment links of a company's own Razorpay, and what a payment does to the lead.

A link lies with its lead (``Lead.payload["_links"]``), changed under the lead's row lock. What
Razorpay says of it, by its message or when somebody looks, is a state and not a step: a link
holds each payment once, by the payment's own id, with what went back of it. So a message that
comes twice, late, or after a look at the link changes nothing twice.

- Paid whole: the lead is Won with what came in; a part of it is only money that came in. A lead
  that is Won already keeps the larger of what a person said the sale is worth and what came in
  by its links, and each payment remembers what the sale grew by with it.
- A link made for an offer pays an order for all of that offer. Where only its first part was
  asked for, the sale is worth the whole, and the rest is written down as owed, once: money that
  comes for it later, by any link, lies on that entry and makes the sale no bigger.
- Money back: the sale is worth less by that much at most; when nothing is left the lead leaves
  Won as a person would take it out (the stage it came from, or the first one a won lead may go
  back to: who paid once is not "New" again), and is somebody's to call the next day. An order
  whose money all went back is owed no more, whatever a person said the sale is worth: only
  the sale keeps that word.
- Money the customer still owed (``money``) is marked as paid by it, as far as it goes.
- A refund a person writes down as well counts once (twice.py).
- Another currency is shown and counts nowhere.
- Test keys move no money, so they win nothing: the link says "Test". A test lead does the
  whole round with them.

Every message's own id is kept in ``provider_inbox``: the row there is what counts it once, and
says when Razorpay was last heard."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Final, Literal
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from pydantic import Field
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import paid_push, refunds
from ac_platform.lead_desk.contracts import DEAL_AMOUNT_MAX, Command, LeadSales, Model
from ac_platform.lead_desk.enquiry_dates import IST
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.facets import rupees
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.journey import transitions
from ac_platform.lead_desk.models import Lead, LeadDealAmount, LeadEvent
from ac_platform.lead_desk.money import commission
from ac_platform.lead_desk.money.amounts import PAISE, foreign
from ac_platform.lead_desk.money.amounts import rupees as rupees_of
from ac_platform.lead_desk.money.book import Book, Purse
from ac_platform.lead_desk.money.same import waits
from ac_platform.lead_desk.products import catalogue, line, offers, wants
from ac_platform.lead_desk.razorpay import twice
from ac_platform.lead_desk.razorpay.client import HOME, Link, Payment, currency, moment, paise
from ac_platform.lead_desk.store import LeadDesk, Viewer
from ac_platform.lead_desk.vocabulary import OPEN_STAGES
from ac_platform.providers.models import ProviderInbox
from ac_platform.tenancy.roles import can

PROVIDER: Final = "razorpay_company"
AMOUNT_MAX: Final = 50_000_000  # five crore rupees, whole
DAYS: Final = 7
DAYS_MAX: Final = 180
SOONEST: Final = timedelta(minutes=20)  # Razorpay takes none that ends within a quarter
# A lead whose sale was undone is somebody's to call the day after.
NEXT_CALL: Final = timedelta(days=1)
CAME: Final = ("payment_link.paid", "payment_link.partially_paid")
ENDED: Final = ("payment_link.cancelled", "payment_link.expired")
BACK: Final = "refund.processed"
EVENTS: Final[tuple[str, ...]] = (*CAME, *ENDED, BACK)
# The note of a payment whose lead is gone.
ALONE: Final = "payment.alone"


class NewLink(Command):
    command_id: UUID
    amount: int = Field(ge=1, le=AMOUNT_MAX, strict=True)
    words: str | None = Field(default=None, max_length=200)
    days: int = Field(default=DAYS, ge=1, le=DAYS_MAX)
    # The last day it can be paid on, as India counts them; it goes before ``days``.
    until: date | None = None


class MadeLink(Model):
    link_id: str
    url: str
    # Ready to go into a chat.
    message: str
    sales: LeadSales


def reference(tenant_id: UUID, command_id: UUID) -> str:
    """Two companies can use the same merchant account and the same client request id."""
    return f"sx-{uuid5(tenant_id, command_id.hex).hex}"


def ends(command: NewLink, now: datetime) -> datetime:
    """When the link can be paid no more."""
    if command.until is None:
        return now + timedelta(days=command.days)
    if not 0 <= (command.until - now.astimezone(IST).date()).days <= DAYS_MAX:
        raise DeskError(422, "Pick a last day from today on.")
    return max(
        datetime.combine(command.until + timedelta(days=1), time.min, tzinfo=IST), now + SOONEST
    )


def _now(desk: LeadDesk) -> str:
    return desk.now.isoformat()


# ----- making one ------------------------------------------------------------------------


async def may_make(desk: LeadDesk, lead_id: UUID, *, lock: bool = False) -> Lead:
    lead = await desk._lead(lead_id, lock=lock)
    mine = lead.owner_person_id == desk.viewer.person_id
    if not can(desk.viewer.role, "leads.work") or not (desk.viewer.can_manage or mine):
        raise DeskError(403, "Only the lead's owner or a manager can ask for a payment.")
    return lead


def words_for(lead: Lead, config: Mapping[str, Any], typed: str | None) -> str:
    """What the payment is for: what was typed, else what the lead wants."""
    said = catalogue.line(typed)
    if said:
        return said
    return wants.said(wants.views(lead.payload, catalogue.read(config)))[:200]


def message(words: str, amount: int, url: str) -> str:
    first = f"{words}: {rupees(amount)}" if words else f"Pay {rupees(amount)}"
    return f"{first}\n{url}"


def find(lead: Lead, link_id: str) -> dict[str, Any] | None:
    return next((one for one in wants.links(lead.payload) if one["id"] == link_id), None)


def _write(lead: Lead, one: Mapping[str, Any]) -> None:
    kept = wants.links(lead.payload)
    at = next((index for index, other in enumerate(kept) if other["id"] == one["id"]), None)
    if at is None:
        kept.append(dict(one))
    else:
        kept[at] = dict(one)
    lead.payload = {**(lead.payload or {}), wants.LINKS: kept}


def room(lead: Lead) -> None:
    if len(wants.links(lead.payload)) >= wants.MOST_LINKS:
        raise DeskError(409, "This lead has too many payment links to add another.")


async def keep(
    desk: LeadDesk, lead_id: UUID, command: NewLink, made: Link, *, words: str, test: bool
) -> dict[str, Any]:
    """The link Razorpay made, with its lead. The same request twice keeps one."""
    lead = await may_make(desk, lead_id, lock=True)
    known = find(lead, made.id)
    if known is not None:
        return known
    room(lead)
    one = {
        "id": made.id,
        "url": made.url,
        "amount": command.amount,
        "words": words,
        "state": "open",
        "at": _now(desk),
        "by": str(desk.viewer.person_id),
        "by_name": desk.viewer.name,
        "ends": ends(command, desk.now).isoformat(),
        **({"test": True} if test else {}),
    }
    _write(lead, one)
    lead.updated_at = desk.now
    desk._event(
        lead,
        "edited",
        line.stored("link", words=words, amount=command.amount),
        actor=desk.viewer.person_id,
        command_id=command.command_id,
    )
    # The amount too: a payment that comes when the lead is gone is still told whole.
    more = {"amount": command.amount, "at": one["at"], **({"test": True} if test else {})}
    await _note(desk.db, desk.tenant_id, f"link:{made.id}", "link.made", made.id, lead.id, more)
    await desk.db.flush()
    return one


def _digest(payload: Mapping[str, Any]) -> str:
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


async def _note(
    db: AsyncSession,
    tenant_id: UUID,
    key: str,
    event_type: str,
    resource: str,
    lead_id: UUID | None,
    more: Mapping[str, Any] | None = None,
) -> bool:
    """One message, once. False: it was here before."""
    now = datetime.now(UTC)
    payload = {**({"lead": str(lead_id)} if lead_id else {}), **(more or {})}
    made = await db.scalar(
        insert(ProviderInbox)
        .values(
            id=uuid4(),
            provider=PROVIDER,
            external_event_id=f"{tenant_id.hex}:{key}"[:255],
            event_type=event_type[:160],
            tenant_id=tenant_id,
            resource_type="payment_link",
            resource_id=resource[:255],
            payload=payload,
            payload_digest=_digest(payload),
            status="processed",
            received_at=now,
            available_at=now,
            processed_at=now,
        )
        .on_conflict_do_nothing(constraint="uq_provider_inbox_provider_event")
        .returning(ProviderInbox.id)
    )
    return made is not None


# ----- what Razorpay says ----------------------------------------------------------------


def desk_of(db: AsyncSession, tenant_id: UUID, by: UUID, now: datetime | None = None) -> LeadDesk:
    """The desk that writes what Razorpay said, for the whole company."""
    desk = LeadDesk(
        db, Viewer(person_id=by, tenant_id=tenant_id, role="owner", name="Razorpay"), now=now
    )
    desk.revives = True
    return desk


async def heard(
    db: AsyncSession,
    tenant_id: UUID,
    event_id: str,
    said: Mapping[str, Any],
    by: UUID,
    hook_id: UUID | None = None,
) -> str:
    """One signed message of Razorpay's, taken by its name: money came in, the link ended, or
    money went back. Says what was done with it, for the log and a test: "seen", "other" (not
    about a link of ours, or nothing we act on), "waits", "alone" (its lead is gone), or the
    link's state."""
    event = str(said.get("event") or "")
    payload = said.get("payload")
    parts = payload if isinstance(payload, Mapping) else {}
    link, payment, refund = (_entity(parts, name) for name in ("payment_link", "payment", "refund"))
    payment_id = str(payment.get("id") or refund.get("payment_id") or "")
    fresh = await _note(
        db,
        tenant_id,
        f"event:{event_id}",
        event or "unknown",
        payment_id,
        None,
        {"hook": hook_id.hex} if hook_id is not None else None,
    )
    if not fresh:
        return "seen"
    if payment_id:
        # A payment and its refund at the same moment: one after the other.
        await db.execute(
            select(
                func.pg_advisory_xact_lock(
                    func.hashtextextended(f"{PROVIDER}:{tenant_id}:{payment_id}", 0)
                )
            )
        )
    whole, of = paise(payment.get("amount")), currency(payment.get("currency"))
    at = moment(payment.get("created_at"))
    desk = desk_of(db, tenant_id, by)
    link_id = str(link.get("id") or "")
    if event in CAME or event in ENDED:
        lead_id = await _lead_of(db, tenant_id, link_id) if link_id else None
        if lead_id is None:
            return "other"
        if event in ENDED:
            return await settle(desk, lead_id, link_id, (), ended=True)
        if not payment_id or not whole:
            return "other"
        return await settle(desk, lead_id, link_id, (Payment(payment_id, whole, {}, of, at),))
    if event != BACK or not refund.get("id") or not payment_id:
        return "other"
    back = {str(refund["id"]): paise(refund.get("amount"))}
    known = await _by_payment(db, tenant_id, payment_id)
    if known is None:
        # The refund's message can come before the payment's: it waits for it.
        await _note(
            db,
            tenant_id,
            f"back:{payment_id}:{refund['id']}",
            "refund.waits",
            payment_id,
            None,
            {"back": back},
        )
        return "waits"
    lead_id, link_id = known
    return await settle(desk, lead_id, link_id, (Payment(payment_id, whole, back, of, at),))


def _entity(parts: Mapping[str, Any], name: str) -> Mapping[str, Any]:
    found = parts.get(name)
    entity = found.get("entity") if isinstance(found, Mapping) else None
    return entity if isinstance(entity, Mapping) else {}


async def _note_of(
    db: AsyncSession, tenant_id: UUID, key: str, *, lock: bool = False
) -> ProviderInbox | None:
    query = select(ProviderInbox).where(
        ProviderInbox.provider == PROVIDER,
        ProviderInbox.external_event_id == f"{tenant_id.hex}:{key}"[:255],
    )
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    found: ProviderInbox | None = await db.scalar(query)
    return found


async def _lead_of(db: AsyncSession, tenant_id: UUID, link_id: str) -> UUID | None:
    """The lead a link was made for, from our own note of it: never from the message."""
    row = await _note_of(db, tenant_id, f"link:{link_id}")
    return wants.uuid((row.payload or {}).get("lead")) if row is not None else None


async def _by_payment(
    db: AsyncSession, tenant_id: UUID, payment_id: str
) -> tuple[UUID, str] | None:
    row = await _note_of(db, tenant_id, f"pay:{payment_id}")
    lead_id = wants.uuid((row.payload or {}).get("lead")) if row is not None else None
    return (lead_id, str(row.resource_id)) if row is not None and lead_id else None


async def _waiting(db: AsyncSession, tenant_id: UUID, payment_id: str) -> dict[str, int]:
    """Refunds that were heard of before their payment."""
    rows = (
        await db.scalars(
            select(ProviderInbox.payload).where(
                ProviderInbox.tenant_id == tenant_id,
                ProviderInbox.provider == PROVIDER,
                ProviderInbox.event_type == "refund.waits",
                ProviderInbox.resource_id == payment_id,
            )
        )
    ).all()
    return {
        key: paise(back)
        for one in rows
        for key, back in dict((one or {}).get("back") or {}).items()
    }


def _net(pay: Mapping[str, Any]) -> int:
    return paise(pay.get("in")) - paise(pay.get("back"))


def _whole(least: int) -> int:
    """Paise in whole rupees."""
    return (least + PAISE // 2) // PAISE


def _sum(pays: Mapping[str, Mapping[str, Any]]) -> tuple[int, int]:
    """Paise that came in by a link, and that went back."""
    return sum(paise(one.get("in")) for one in pays.values()), sum(
        paise(one.get("back")) for one in pays.values()
    )


def _pays(one: Mapping[str, Any], name: str = "pays") -> dict[str, dict[str, Any]]:
    known = one.get(name)
    return {key: dict(pay) for key, pay in known.items()} if isinstance(known, Mapping) else {}


def _told(one: dict[str, Any]) -> dict[str, Any]:
    """A link with what its payments say of it."""
    came, back = _sum(_pays(one))
    if came == 0:
        state = "ended" if one.get("ended") else "open"
    elif back >= came:
        state = "back"
    else:
        state = "part" if came < int(one["amount"]) * PAISE else "paid"
    return {**one, "state": state, "paid": came // PAISE, "back": _whole(back)}


async def settle(
    desk: LeadDesk,
    lead_id: UUID,
    link_id: str,
    payments: Sequence[Payment],
    *,
    ended: bool = False,
) -> str:
    """Brings a link, and its lead, to what Razorpay says now. A lead in the Bin gets its money
    too; where the lead or its links are gone, the payment is kept by itself."""
    home, lead = await _held(desk, lead_id)
    before = find(home, link_id) if home is not None else None
    if home is None or lead is None or before is None:
        return await _alone(desk, lead_id, link_id, payments)
    pays, others = _pays(before), _pays(before, "other")
    # A test lead that was merged into a real one makes nothing of it.
    counts = not before.get("test") or (home.test_data and lead.test_data)
    fresh: list[str] = []
    abroad: list[str] = []
    went = over = 0
    for payment in payments:
        far = payment.id in others or (payment.id not in pays and payment.currency != HOME)
        kept = others if far else pays
        pay = kept.get(payment.id)
        if pay is None:
            if not payment.amount:
                continue
            pay = {"in": payment.amount, "back": 0, "at": _now(desk)}
            if far:
                pay["currency"] = payment.currency
            (abroad if far else fresh).append(payment.id)
            await _note(desk.db, desk.tenant_id, f"pay:{payment.id}", "payment", link_id, home.id)
            twice.heard(pay, await _waiting(desk.db, desk.tenant_id, payment.id), desk.now)
        kept[payment.id] = pay
        if far or payment.id in fresh or not counts:
            twice.heard(pay, payment.refunds, desk.now)
            continue
        everyone, run = [lead, *await joined(desk, lead)], _won_now(lead)
        more = await twice.told(desk, everyone, link_id, pays, payment.id, payment.refunds, run)
        its = _off(pay, more)
        went += its
        if pay.get("run") in (None, run):
            over += more - its
    one = _told(
        {
            **before,
            "pays": pays,
            **({"other": others} if others else {}),
            **({"ended": True} if ended else {}),
        }
    )
    if one == _told({**before, "pays": _pays(before)}):
        return str(one["state"])  # nothing new: nothing is written
    came, back = _sum(pays)
    if came and not one.get("paid_at"):
        one["paid_at"] = _now(desk)
    key = f"{link_id}:{came}:{back}"
    new = {payment_id: pays[payment_id] for payment_id in fresh}
    less: list[tuple[str, int | None]] = []
    if new and counts:
        await _won(desk, home, lead, one, new, key=key)
    elif new:
        _line(desk, lead, "paid", one, _sum(new)[0], note="Test payment", key=key)
    if went > 0 and counts:
        old = {payment_id: pay for payment_id, pay in pays.items() if payment_id not in fresh}
        less = await _back(desk, lead, one, old, went, key=f"{key}:back")
    for payment_id in abroad:
        pay = others[payment_id]
        said = foreign(str(pay["currency"]), int(pay["in"]))
        _line(desk, lead, "other", one, 0, note=said, key=f"{link_id}:{payment_id}")
    if one.get("ended") and not before.get("ended") and one["state"] == "ended":
        _line(desk, lead, "link_off", one, 0, key=f"{link_id}:ended")
    _write(home, one)
    lead.updated_at = home.updated_at = desk.now
    await desk.db.flush()
    if counts:
        await _follows(desk, home, lead, one, less, over, key)
        await _ring(desk, home, lead, one, (*fresh, *abroad), payments)
    return str(one["state"])


def _won_now(lead: Lead) -> str | None:
    return _run(lead) if lead.stage == "won" else None


def _off(pay: dict[str, Any], more: int) -> int:
    """So much more went back of this payment, as far as it goes."""
    take = min(more, _net(pay))
    pay["back"] = paise(pay.get("back")) + take
    return take


async def _follows(
    desk: LeadDesk,
    home: Lead,
    lead: Lead,
    one: dict[str, Any],
    less: Sequence[tuple[str, int | None]],
    over: int,
    key: str,
) -> None:
    """A link changed: what the customer owes and what the seller earns follow. ``over``: paise
    that went back beyond what its payments still had here."""
    await _ordered(desk, home, lead, one)
    await _dues(desk, home, lead, one)
    for due_id, paise_less in less:
        command = _command(f"{key}:{due_id}:less")
        await Book(desk).order_less(lead, due_id, paise_less, command)
    await desk.db.flush()
    if over > 0:
        await _elsewhere(desk, home, lead, str(one["id"]), over)
    # What the money earns its seller, with an entry for it or without.
    await commission.came_in(desk, lead)


async def _elsewhere(desk: LeadDesk, home: Lead, lead: Lead, link_id: str, over: int) -> None:
    """A person had laid what they gave back on the payment Razorpay names now: what that one
    has no more lies on the others of the sale, as with a refund by hand."""
    from ac_platform.lead_desk.money import given

    one = find(home, link_id)
    sale = await refunds.sale_of(desk, lead)
    if one is None or lead.stage != "won":
        return
    pays, typed = _pays(one), await _typed_at(desk, lead)
    counted = sum(int(pay.get("counted") or 0) for pay in pays.values())
    key = f"{link_id}:{counted}:over"
    raised = [str(pay["raised_at"]) for pay in pays.values() if pay.get("raised_at")]
    since = datetime.fromisoformat(max(raised)) if raised else None
    stood = given.Sale(_run(lead), typed, sale.amount * PAISE if sale is not None else None)
    left = sale.amount if sale is not None else 0
    # Where a person said the amount since, that word stands, as with any refund told.
    if sale is not None and since is not None and (typed is None or typed <= since):
        left = max(0, left - _whole(over))
        await _falls(desk, lead, one, sale, left, over, key)
        await desk.db.flush()
    else:
        _line(desk, lead, "back", one, over, key=key)
    await given.given_back(desk, lead, stood, over, left, _command(key))


async def say_same(desk: LeadDesk, lead_id: UUID, refund_id: str, same: bool, by: UUID) -> Lead:
    """A person said whether a refund that Razorpay told of is the money they had written down
    as given back (twice.py). Another one counts from now."""
    _, lead = await _held(desk, lead_id)
    run = _won_now(lead) if lead is not None else None
    leads = [lead, *await joined(desk, lead)] if lead is not None else []
    asked = twice.asked(leads, refund_id, run) if run is not None else None
    if lead is None or run is None or asked is None:
        raise DeskError(409, "That is answered already. Reload the page.")
    home, link_id, payment_id = asked
    before = find(home, link_id) or {}
    pays = _pays(before)
    more = await twice.answered(
        desk, leads, link_id, pays, payment_id, refund_id, run, same=same, by=by
    )
    went = _off(pays[payment_id], more)
    one = _told({**before, "pays": pays})
    key = f"{refund_id}:another"
    less = await _back(desk, lead, one, pays, went, key=key) if went else []
    _write(home, one)
    lead.updated_at = home.updated_at = desk.now
    await desk.db.flush()
    if more:
        await _follows(desk, home, lead, one, less, more - went, key)
    return lead


async def _held(desk: LeadDesk, lead_id: UUID) -> tuple[Lead | None, Lead | None]:
    """The lead a link lies with and the one it was merged into, both held together with all
    that were merged there, in the one order a payment marked by hand takes them in."""
    query = select(Lead).where(Lead.tenant_id == desk.tenant_id)
    held: set[UUID] = set()
    while True:
        home = await desk.db.scalar(query.where(Lead.id == lead_id))
        if home is None:
            return None, None
        lead = await desk._live(home)
        need = {home.id, lead.id, *await desk.joined(lead.id)}
        if need <= held:
            return home, lead
        held |= need  # a merge finished meanwhile can name one more
        await desk.hold(held)
        rows = query.where(Lead.id.in_(held)).execution_options(populate_existing=True)
        await desk.db.scalars(rows)


async def _ring(
    desk: LeadDesk,
    home: Lead,
    lead: Lead,
    one: Mapping[str, Any],
    new: Sequence[str],
    payments: Sequence[Payment],
) -> None:
    """Says that somebody paid. Not of money that is back already or came in long ago, nor
    while a person is asked whether it is a payment they had written down."""
    kept = find(home, str(one["id"])) or one
    pays, others = _pays(kept), _pays(kept, "other")
    # With what came in on a merged lead in the Bin.
    purse = Purse(lead, (await Book(desk).whole(lead)).everywhere())
    whole = _worth(home, kept) or int(one["amount"]) * PAISE
    asked = {pay["id"] for pay in purse.pays() if waits(pay)}
    at = {payment.id: payment.at for payment in payments}
    for payment_id in new:
        pay = pays.get(payment_id) or others[payment_id]
        due, when = pay.get("due"), at.get(payment_id)
        if _net(pay) <= 0 or (when is not None and desk.now - when > paid_push.OLD):
            continue
        if isinstance(due, Mapping) and due.get("pay") in asked:
            continue
        away = payment_id in others
        entry = due.get("pay") if isinstance(due, Mapping) else None
        await paid_push.paid(
            desk,
            lead,
            f"pay:{payment_id}",
            None if away else _net(pay),
            doer=None,
            order=(purse.order(str(entry)) if entry else None) or whole,
            words=str(one.get("words") or "") or None,
            said=foreign(str(pay["currency"]), _net(pay)) if away else None,
        )


async def _alone(desk: LeadDesk, lead_id: UUID, link_id: str, payments: Sequence[Payment]) -> str:
    """A payment whose lead was deleted, its links with it: the money still came in, so it is
    kept in its own note, and an owner sees it (``recent``)."""
    for payment in payments:
        key = f"pay:{payment.id}"
        await _note(desk.db, desk.tenant_id, key, ALONE, link_id, lead_id)
        row = await _note_of(desk.db, desk.tenant_id, key, lock=True)
        if row is None:
            continue
        kept = dict(row.payload or {})
        if not paise(kept.get("in")):
            kept |= {"in": payment.amount, "at": _now(desk), "currency": payment.currency}
            twice.heard(kept, await _waiting(desk.db, desk.tenant_id, payment.id), desk.now)
            made = await _note_of(desk.db, desk.tenant_id, f"link:{link_id}")
            old = payment.at is not None and desk.now - payment.at > paid_push.OLD
            if _net(kept) > 0 and not old and not (made and (made.payload or {}).get("test")):
                await paid_push.paid_alone(
                    desk,
                    payment.id,
                    foreign(payment.currency, _net(kept))
                    if payment.currency != HOME
                    else rupees_of(_net(kept)),
                )
        twice.heard(kept, payment.refunds, desk.now)
        row.event_type, row.payload, row.payload_digest = ALONE, kept, _digest(kept)
    await desk.db.flush()
    return "alone" if payments else "other"


def _command(key: str) -> UUID:
    return uuid5(NAMESPACE_URL, f"sales-xray:razorpay:{key}")


def _line(
    desk: LeadDesk,
    lead: Lead,
    did: str,
    one: Mapping[str, Any],
    amount: int,
    *,
    key: str,
    note: str = "",
) -> LeadEvent:
    words = " · ".join(part for part in (note, str(one.get("words") or "")) if part)
    whole = _whole(amount) or None
    return desk._event(
        lead,
        "edited",
        line.stored(did, words=words, amount=whole),
        actor=None,
        command_id=_command(f"{key}:line"),
    )


def _run(lead: Lead) -> str:
    """This time in Won, so a sale of last year isn't added to today's."""
    return f"{lead.stage_at.timestamp():.6f}" if lead.stage_at is not None else ""


def _amount(value: int) -> int:
    return max(1, min(_whole(value), DEAL_AMOUNT_MAX))


def _raised(pays: Mapping[str, dict[str, Any]], amount: int, run: str, at: str) -> None:
    """Keeps with each payment what the sale grew by with it: a refund lowers no more."""
    rest = amount
    for index, pay in enumerate(pays.values(), 1):
        part = rest if index == len(pays) else min(rest, _whole(_net(pay)))
        rest -= part
        pay |= {"run": run, "raised": part, "raised_at": at, "lowered": 0}
        pay["had_back"] = paise(pay.get("back"))


def _worth(home: Lead, one: Mapping[str, Any]) -> int:
    """Paise of the order a link paid for, less what went back; 0: it was made for no offer,
    or isn't paid."""
    offer = offers.paid_by(home.payload, str(one["id"]))
    came, back = _sum(_pays(one))
    if offer is None or came < int(one["amount"]) * PAISE or back >= came:
        return 0
    return int(offer["total"]) * PAISE - back


async def _ordered(desk: LeadDesk, home: Lead, lead: Lead, one: dict[str, Any]) -> None:
    """An offer whose first part came in: all of it is owed, before this payment is laid on it.
    One paid whole needs an entry only beside another order that is still open."""
    offer = offers.paid_by(home.payload, str(one["id"]))
    worth = _worth(home, one)
    if offer is None or not worth or "order" in one:
        return
    due = await Book(desk).ordered(
        lead,
        home.id,
        str(offer["id"]),
        amount=worth,
        first=_net_of(one),
        what=str(one.get("words") or offer["product"]),
        since=str(offer.get("made_at") or ""),
        command_id=_command(f"{one['id']}:order"),
    )
    one["order"] = {"offer": offer["id"], **({"due": due} if due else {})}
    _write(home, one)
    await desk.db.flush()


def _net_of(one: Mapping[str, Any]) -> int:
    came, back = _sum(_pays(one))
    return came - back


async def _over(
    desk: LeadDesk, lead: Lead, one: Mapping[str, Any]
) -> list[tuple[Lead, dict[str, Any]]]:
    """The orders of this customer with no money left on them, now that some went back by this
    link: their own payment is gone, and nothing else lies on their entry."""
    lies = await Book(desk).lying(lead, besides=str(one["id"]) if _net_of(one) <= 0 else None)
    found = []
    for home in (lead, *await joined(desk, lead)):
        for kept in wants.links(home.payload):
            link = dict(one) if kept["id"] == one["id"] else kept
            due = (link.get("order") or {}).get("due")
            if due and _net_of(link) <= 0 and not lies[due]:
                found.append((home, link))
    return found


async def _won(
    desk: LeadDesk,
    home: Lead,
    lead: Lead,
    one: Mapping[str, Any],
    new: Mapping[str, dict[str, Any]],
    *,
    key: str,
) -> None:
    """Money came in by a link. Paid whole, it makes the lead Won with it, or with all of the
    offer it was made for; a part of a link is money that came in and no sale yet. On a lead
    that is Won it counts at once."""
    net = sum(_net(pay) for pay in new.values())
    if net <= 0:  # it went back before we heard of it
        _line(desk, lead, "paid", one, _sum(new)[0], key=key)
        _line(desk, lead, "back", one, _sum(new)[1], key=f"{key}:back")
        return
    # The parts of this link that came before the lead was Won count with its last one.
    first = lead.stage != "won"
    counted = {k: pay for k, pay in one["pays"].items() if first or k in new or not pay.get("run")}
    whole = sum(_net(pay) for pay in counted.values())
    at = _now(desk)
    if first:
        journey = await desk._labels(journeys.pipeline_of(lead))
        target = journey.resolve("won", None)
        if target is None or one["state"] != "paid":
            _line(desk, lead, "paid", one, net, key=key)
            return
        words = str(one.get("words") or "")
        worth = _amount(max(whole, _worth(home, one)))
        move = transitions.forced(journey, journey.resolve(lead.stage, lead.step), target)
        event = desk._move(
            lead,
            journey,
            move,
            source="rule",
            command_id=_command(key),
            actor=None,
            amount=worth,
        )
        event.data = {**event.data, **line.stored("paid", words=words, amount=_amount(net))}
        _raised(counted, worth, _run(lead), at)
        return
    run = _run(lead)
    sale = await refunds.sale_of(desk, lead)
    was = sale.amount if sale is not None else 0
    before = [
        (each, other)
        for each in (lead, *await joined(desk, lead))
        for other in wants.links(each.payload)
        if any(pay.get("run") == run for pay in _pays(other).values())
    ]
    others = sum(
        _net(pay)
        for _, other in before
        for payment_id, pay in _pays(other).items()
        if pay.get("run") == run and payment_id not in counted
    )
    # What came in can be the rest of an order that counts whole already.
    ordered = _worth(home, one) + sum(
        _worth(each, other) for each, other in before if other["id"] != one["id"]
    )
    total = max(_amount(others + whole), _amount(ordered), was)
    event = _line(desk, lead, "paid", one, net, key=key)
    if total != was:
        _corrected(desk, lead, sale, total, event)
    _raised(counted, total - was, run, at)


async def joined(desk: LeadDesk, lead: Lead) -> list[Lead]:
    """The leads merged into this one, however often."""
    found = await desk.db.scalars(select(Lead).where(Lead.id.in_(await desk.joined(lead.id))))
    return list(found.all())


def _corrected(
    desk: LeadDesk, lead: Lead, sale: LeadDealAmount | None, amount: int, event: LeadEvent
) -> None:
    """A newer amount of the same sale: its day and whose it was stay."""
    at = sale.won_at if sale is not None else lead.stage_at or desk.now
    row = desk._deal_amount(lead, amount, at=at, event=event, by=None)
    if sale is not None:
        # The newest stands, also of two in one message.
        row.created_at = max(desk.now, sale.created_at + timedelta(microseconds=1))
        row.credited_person_id, row.side = sale.credited_person_id, sale.side
    lead.revision += 1


async def _typed_at(desk: LeadDesk, lead: Lead) -> datetime | None:
    """When a person last said what the sale is worth."""
    found: datetime | None = await desk.db.scalar(
        select(func.max(LeadDealAmount.created_at)).where(
            LeadDealAmount.tenant_id == desk.tenant_id,
            LeadDealAmount.lead_id == lead.id,
            LeadDealAmount.actor_person_id.is_not(None),
        )
    )
    return found


async def _lowers(
    desk: LeadDesk, lead: Lead, pays: Mapping[str, dict[str, Any]], *, stands: bool = False
) -> int:
    """Whole rupees the sale is worth less now that money of these payments went back: never
    more than each had raised it by, and nothing where a person said the amount since.
    ``stands``: the order they began goes on with what else was paid for it."""
    if lead.stage != "won":
        return 0
    run, typed, lower = _run(lead), await _typed_at(desk, lead), 0
    for pay in pays.values():
        raised = int(pay.get("raised") or 0)
        if not raised or pay.get("run") != run:
            continue
        if typed is not None and typed > datetime.fromisoformat(pay["raised_at"]):
            continue
        gone = _whole(paise(pay.get("back")) - paise(pay.get("had_back")))
        now = raised if _net(pay) <= 0 and not stands else min(raised, gone)
        lower += now - int(pay.get("lowered") or 0)
        pay["lowered"] = now
    return lower


async def _back(
    desk: LeadDesk,
    lead: Lead,
    one: Mapping[str, Any],
    pays: Mapping[str, dict[str, Any]],
    gone: int,
    *,
    key: str,
) -> list[tuple[str, int | None]]:
    """Money went back: the sale is worth so much less, or is no sale any more. Says what
    becomes of the entries of the orders in it: so many paise less, or None, owed no more."""
    over = await _over(desk, lead, one)
    mine = (one.get("order") or {}).get("due")
    stands = bool(mine) and all(link["id"] != one["id"] for _, link in over)
    lower = await _lowers(desk, lead, pays, stands=stands)
    less: list[tuple[str, int | None]] = []
    # What went back is not asked for again, also where a person had said what the sale is worth:
    # that word stays the sale's, and is no reason to ask for the money once more.
    if mine:
        less.append((str(mine), gone if stands else None))
    for home, link in over:
        if link["id"] == one["id"]:
            continue
        kept = _pays(link)
        lower += await _lowers(desk, lead, kept)
        _write(home, {**link, "pays": kept})
        less.append((str(link["order"]["due"]), None))
    sale = await refunds.sale_of(desk, lead)
    if lower <= 0 or sale is None:
        _line(desk, lead, "back", one, gone, key=key)
        return less
    await _falls(desk, lead, one, sale, sale.amount - lower, gone, key)
    return less


async def _falls(
    desk: LeadDesk,
    lead: Lead,
    one: Mapping[str, Any],
    sale: LeadDealAmount,
    left: int,
    gone: int,
    key: str,
) -> None:
    """The sale is worth so many rupees now; none, and the lead leaves Won."""
    if left > 0:
        _corrected(desk, lead, sale, left, _line(desk, lead, "back", one, gone, key=key))
        return
    journey = await desk._labels(journeys.pipeline_of(lead))
    came_from = await desk._closed_from(lead, journey)
    target = journey.stage_for(came_from) if came_from else journey.resolve("new", None)
    if target is None or target.kind not in OPEN_STAGES:
        target = journey.resolve("new", None)
    if target is None:
        _line(desk, lead, "back", one, gone, key=key)
        return
    event = desk._move(
        lead,
        journey,
        transitions.forced(journey, journey.resolve(lead.stage, lead.step), target),
        source="rule",
        command_id=_command(key),
        actor=None,
        next_action_at=desk.now + NEXT_CALL,
    )
    words = str(one.get("words") or "")
    event.data = {
        **event.data,
        **line.stored("back", words=words, amount=_amount(gone)),
        # What ``refunds`` reads of a sale that was given back.
        refunds.REFUND: {"amount": sale.amount, "left": 0, "won_at": sale.won_at.isoformat()},
    }


async def _dues(desk: LeadDesk, home: Lead, lead: Lead, one: Mapping[str, Any]) -> None:
    """What the customer owed is paid by it too, as far as it goes. What went back is owed
    again. Whatever stands in the way there, the payment itself is kept."""
    book = Book(desk)
    pays = _pays(one)
    for payment_id, pay in pays.items():
        due, net = pay.get("due"), _net(pay)
        if isinstance(due, Mapping) and due.get("net") == net:
            continue
        entry = due.get("pay") if isinstance(due, Mapping) else None
        try:
            async with desk.db.begin_nested():
                if entry is not None:
                    entry = await book.less_by_link(
                        lead, str(entry), net, _command(f"{payment_id}:{net}:undue")
                    )
                elif due is None and net > 0:
                    entry = await book.by_link(
                        lead, home.id, net, str(one["id"]), _command(f"{payment_id}:{net}:due")
                    )
        except DeskError:
            entry = None
            await desk.db.refresh(home)
            await desk.db.refresh(lead)
        pay["due"] = {"net": net, **({"pay": entry} if entry else {})}
    _write(home, {**one, "pays": pays})


async def is_typed(
    desk: LeadDesk, lead: Lead, home_id: UUID, link_id: str, payment_id: str, typed: str
) -> None:
    """This link's payment is the one a person had written down as well."""
    home = await desk.db.get(Lead, home_id)
    one = find(home, link_id) if home is not None else None
    pays = _pays(one or {})
    if home is None or one is None or payment_id not in pays:
        raise DeskError(409, "That is answered already. Reload the page.")
    pay = pays[payment_id]
    due, net = pay.get("due"), _net(pay)
    entry = due.get("pay") if isinstance(due, Mapping) else None
    laid = await Book(desk).in_place(lead, typed, link_id, entry, net, str(pay["at"]))
    pay["due"] = {"net": net, "pay": laid}
    _write(home, {**one, "pays": pays})
    await desk.db.flush()


# ----- the page --------------------------------------------------------------------------


async def last_heard(db: AsyncSession, tenant_id: UUID, hook_id: UUID | None) -> datetime | None:
    """When a message of Razorpay's last came in at the address it is told now."""
    if hook_id is None:
        return None
    found: datetime | None = await db.scalar(
        select(func.max(ProviderInbox.received_at)).where(
            ProviderInbox.tenant_id == tenant_id,
            ProviderInbox.provider == PROVIDER,
            ProviderInbox.external_event_id.like(f"{tenant_id.hex}:event:%"),
            ProviderInbox.payload["hook"].as_string() == hook_id.hex,
        )
    )
    return found


@dataclass(frozen=True, slots=True)
class Recent:
    """A link on the company's page. ``place``: "bin" and "gone" have no page to open."""

    lead_id: UUID
    name: str
    link: dict[str, Any]
    place: Literal["desk", "bin", "gone"] = "desk"


async def recent(desk: LeadDesk, most: int = 40) -> list[Recent]:
    """The newest links of the leads this person sees. Whoever may open the Bin also sees the
    money that came for a lead in it, or for one that was deleted."""
    bin_too = desk.viewer.can_delete
    rows = await desk.db.execute(
        select(ProviderInbox.resource_id, ProviderInbox.payload["lead"].as_string())
        .where(
            ProviderInbox.tenant_id == desk.tenant_id,
            ProviderInbox.provider == PROVIDER,
            ProviderInbox.event_type == "link.made",
        )
        .order_by(ProviderInbox.received_at.desc())
        .limit(most * 3)
    )
    made = [(str(link_id), wants.uuid(lead_id)) for link_id, lead_id in rows.tuples()]
    leads = {
        lead.id: lead
        for lead in await desk.db.scalars(
            select(Lead).where(
                desk._visible(),
                *(() if bin_too else (Lead.binned_at.is_(None),)),
                Lead.id.in_([lead_id for _, lead_id in made if lead_id]),
            )
        )
    }
    found = []
    for link_id, lead_id in made:
        lead = leads.get(lead_id) if lead_id else None
        one = find(lead, link_id) if lead is not None else None
        if lead is None or one is None:
            continue
        binned = (await desk._live(lead)).binned_at is not None
        if binned and not (bin_too and (one.get("pays") or one.get("other"))):
            continue
        found.append(Recent(lead.id, lead.name or "", one, "bin" if binned else "desk"))
    if bin_too:
        found = [*await _gone(desk, most), *found]
        found.sort(key=lambda each: str(each.link.get("at") or ""), reverse=True)
    return found[:most]


async def _gone(desk: LeadDesk, most: int) -> list[Recent]:
    """Money whose lead was deleted, by the link it came with."""
    rows = (
        await desk.db.scalars(
            select(ProviderInbox)
            .where(
                ProviderInbox.tenant_id == desk.tenant_id,
                ProviderInbox.provider == PROVIDER,
                ProviderInbox.event_type == ALONE,
            )
            .order_by(ProviderInbox.received_at.desc())
            .limit(most)
        )
    ).all()
    by: dict[str, list[tuple[str, dict[str, Any]]]] = {}
    for row in rows:
        payment_id = row.external_event_id.rsplit(":", 1)[-1]
        by.setdefault(str(row.resource_id), []).append((payment_id, dict(row.payload or {})))
    found = []
    for link_id, pays in by.items():
        note = await _note_of(desk.db, desk.tenant_id, f"link:{link_id}")
        known = dict(note.payload or {}) if note is not None else {}
        lead_id = wants.uuid(known.get("lead"))
        if lead_id is None or not known.get("amount"):
            continue
        times = sorted(str(pay.get("at") or "") for _, pay in pays)
        one = _told(
            {
                "id": link_id,
                "amount": int(known["amount"]),
                "at": known.get("at"),
                "paid_at": times[0] or None,
                "test": known.get("test") is True,
                "pays": {key: pay for key, pay in pays if pay.get("currency") == HOME},
                "other": {key: pay for key, pay in pays if pay.get("currency") != HOME},
            }
        )
        found.append(Recent(lead_id, "", one, "gone"))
    return found
