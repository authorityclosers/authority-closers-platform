"""Somebody paid (27 Dec 2026): a sale or money that came in rings at once, for the company's
owners and admins and for the seller whose lead it is, never for who did it.

What rings: a lead moved to Won, by a person or by an app; a payment typed in Money to collect;
a payment by the company's own link (razorpay/links.py); a list with sales in it, as one line.
What never does: test leads and test payments, old leads brought in as history, the first list a
company ever brings, a payment older than ``OLD``, and one that waits behind "Same ₹4,000?".

Money rings from whoever pays, also from somebody in a list that is not Sales (purposes.py): it is
always news, and never called a sale. Moved to Won there, nobody bought, so that is quiet. Their
own person hears of it only if the list is open to them.

It is told where it happens, in the same step, as a line in the bell with its words. The phone
follows within the push pass's next round (``collect``): ids only, and the app reads the words
on the person's own session (``words``), without the amount where they chose so. A line read by
then, or a sale taken back, stays off the phone. One pass is one push, however many lines it
has. Payments ring in a person's quiet hours too, unless they asked to have them held: those
come as one push when the hours begin.

One sale is one ring: the lead keeps what was last told (``Lead.payload["_rang"]``, changed under
its row lock). A payment and the Won that belongs to it are one line whichever comes first, while
their amounts agree; a part of an order and the Won for the whole of it are one line that says
both, and one ring; other amounts are told each by itself. A sale taken back and marked again
within ``AGAIN`` stays quiet, unless the buyer asked anew in between.

The bell keeps the line under a kind its table knows, named by its key, as a given task's is
(task_given.py)."""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, Literal
from uuid import UUID, uuid4

from sqlalchemy import and_, exists, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.lead_desk import notify_prefs, purposes, sound_prefs
from ac_platform.lead_desk.contracts import AlertText
from ac_platform.lead_desk.models import (
    Lead,
    LeadDeskSettings,
    LeadDevice,
    LeadEvent,
    LeadNudge,
)
from ac_platform.lead_desk.money.amounts import PAISE, rupees
from ac_platform.lead_desk.older_leads import META_TEST_LEAD
from ac_platform.lead_desk.products import wants
from ac_platform.product_updates.models import Notification
from ac_platform.tenancy.models import Membership
from ac_platform.tenancy.roles import roles_with

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

KIND: Final = "payment"
STORED_KIND: Final = "invite_received"
DEDUPE: Final = "paid:"
KEY: Final = "paid_push"  # in the company's settings: what went to phones
RANG: Final = "_rang"  # in the lead's payload: when it was last told
HEAR: Final = frozenset({"owner", "admin"})
# A sale and its payment within this time are one ring.
TOGETHER: Final = timedelta(minutes=15)
# A sale taken back and marked again within this time is the same one.
AGAIN: Final = timedelta(days=7)
# Money that came in longer ago than this is no news.
OLD: Final = timedelta(days=1)
# A pass that comes late (a restart) sends nothing older.
WINDOW: Final = timedelta(hours=2)
# What waits for somebody's working hours: a long weekend, no longer.
HOLD: Final = timedelta(days=5)
# The app reads the words as the push arrives; a push waits an hour at most.
WORDS_FOR: Final = timedelta(hours=1)
TAP: Final = "Tap to open Sales XRay."
Did = Literal["paid", "won"]
# A sale beside money told just now, and the other way round.
Verdict = Literal["news", "same", "joins", "again"]

_MONEY: Final = re.compile(r"(?:₹|[A-Z]{3} )[\d,]+(?:\.\d+)?")


def link(lead_id: UUID) -> str:
    """Where a line opens: the lead, at its sale or payment."""
    return f"/leads#lead={lead_id}&paid=1"


def lead_in(href: str | None) -> UUID | None:
    found = re.fullmatch(r"/leads#lead=([0-9a-f-]{36})&paid=1", href or "")
    try:
        return UUID(found[1]) if found else None
    except ValueError:
        return None


# ----- one sale, one ring --------------------------------------------------------------------


def _when(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def _rang(lead: Lead) -> Mapping[str, Any]:
    raw = (lead.payload or {}).get(RANG)
    return raw if isinstance(raw, Mapping) else {}


def _keep(lead: Lead, **changes: Any) -> None:
    lead.payload = {**(lead.payload or {}), RANG: {**_rang(lead), **changes}}


def _meets(worth: int | None, got: int | None, order: int | None) -> Verdict:
    """A sale of ``worth`` and ``got`` that came in on an order of ``order``, all in paise:
    the same amount is one line, a part of that sale (or of one nobody knew the amount of) is
    said on its line, and any other amount is a line of its own."""
    if worth is not None and worth == got:
        return "same"
    return "joins" if worth is None or worth == order else "news"


def won_verdict(
    rang: Mapping[str, Any], worth: int | None, now: datetime, *, asked_again: bool = False
) -> Verdict:
    """What a lead moved to Won is, after what was last told of it."""
    paid, won = _when(rang.get("paid")), _when(rang.get("won"))
    if won is not None and now - won <= AGAIN and not asked_again:
        return "again"
    if paid is None or now - paid > TOGETHER or (won is not None and won >= paid):
        return "news"
    return _meets(worth, rang.get("got"), rang.get("order"))


def payment_verdict(
    rang: Mapping[str, Any], paise: int | None, order: int | None, now: datetime
) -> Verdict:
    """What money that came in is, after what was last told of the lead."""
    paid, won = _when(rang.get("paid")), _when(rang.get("won"))
    if won is None or now - won > TOGETHER or (paid is not None and paid >= won):
        return "news"
    return _meets(rang.get("worth"), paise, order)


def _made_up(lead: Lead) -> bool:
    return bool(lead.test_data) or (lead.name or "").startswith(META_TEST_LEAD.rstrip("%"))


async def _buys(desk: LeadDesk, lead: Lead) -> bool:
    """Whether the company sells to them: only then is it a sale."""
    return purposes.buys((await desk.settings())[1], lead)


# ----- told where it happens -----------------------------------------------------------------


async def _hearers(
    desk: LeadDesk, owner: UUID | None, doer: UUID | None
) -> tuple[list[UUID], Mapping[str, Any]]:
    """Owners, admins and the lead's own seller, those who keep Payments on, but who did it."""
    _, config = await desk.settings()
    people = await desk.db.scalars(
        select(Membership.person_id)
        .where(
            Membership.tenant_id == desk.tenant_id,
            Membership.status == "active",
            Membership.ended_at.is_(None),
            or_(Membership.role.in_(HEAR), Membership.person_id == owner)
            if owner is not None
            else Membership.role.in_(HEAR),
        )
        .distinct()
    )
    hear = [
        person
        for person in people.all()
        if person != doer and notify_prefs.read(config, person).on["payments"]
    ]
    return sorted(hear), config


async def _own(desk: LeadDesk, lead: Lead) -> UUID | None:
    """Whose lead it is, if they may open the list it stands in."""
    owner = lead.owner_person_id
    _, config = await desk.settings()
    if owner is not None and await purposes.opens(
        desk.db, desk.tenant_id, config, lead.pipeline_key, owner
    ):
        return owner
    return None


async def _tell(
    desk: LeadDesk, person: UUID, key: str, title: str, body: Sequence[str | None], href: str
) -> None:
    await desk.db.execute(
        insert(Notification)
        .values(
            id=uuid4(),
            person_id=person,
            tenant_id=desk.tenant_id,
            kind=STORED_KIND,
            dedupe_key=f"{DEDUPE}{key}"[:128],
            title=title[:200],
            body=" · ".join(part for part in body if part)[:1000],
            href=href,
            urgent=True,
            created_at=desk.now,
        )
        .on_conflict_do_nothing(index_elements=["person_id", "dedupe_key"])
    )


def _bought(lead: Lead) -> str | None:
    """What they buy: the products on the lead, else what it says they are interested in."""
    listed = wants.said(wants.views(lead.payload, ())) if wants.kept(lead.payload) else ""
    return listed or " ".join((lead.interest or "").split()) or None


async def _tell_both(
    desk: LeadDesk,
    lead: Lead,
    key: str,
    rang: Mapping[str, Any],
    *,
    doer: UUID | None,
    amount: str | None,
    what: str | None,
    order: int | None,
    sale: str | None,
) -> None:
    """A sale and the money that came with it, in one line: it takes the place of the line that
    told the first of the two. A line in the bell never changes, so that one is read by now."""
    hear, _ = await _hearers(desk, await _own(desk, lead), doer)
    await desk.db.execute(
        update(Notification)
        .where(
            Notification.tenant_id == desk.tenant_id,
            Notification.person_id.in_(hear),
            Notification.dedupe_key == f"{DEDUPE}{rang.get('line')}"[:128],
            Notification.read_at.is_(None),
        )
        .values(read_at=desk.now)
        .execution_options(synchronize_session=False)
    )
    part = f"part of {rupees(order)}" if order else None
    for person in hear:
        await _tell(
            desk,
            person,
            f"both:{key}",
            f"{amount} received" if amount else f"{lead.name} paid",
            (lead.name if amount else None, what, part, sale),
            link(lead.id),
        )
    _keep(lead, line=f"both:{key}")


async def won(desk: LeadDesk, lead: Lead, event: LeadEvent) -> None:
    """A person or an app moved this lead to Won."""
    data = event.data
    if data.get("to_kind") != "won" or data.get("from_kind") == "won":
        return
    if _made_up(lead) or not await _buys(desk, lead):
        return
    rang, now = _rang(lead), desk.now
    worth = _worth(event)
    before = _when(rang.get("won"))
    again = before is not None and await desk.db.scalar(
        select(
            exists().where(
                LeadEvent.tenant_id == desk.tenant_id,
                LeadEvent.lead_id == lead.id,
                LeadEvent.kind == "repeat",
                LeadEvent.created_at > before,
            )
        )
    )
    verdict = won_verdict(rang, worth, now, asked_again=bool(again))
    if verdict == "again":
        return
    doer = _doer(event)
    at = now.isoformat()
    _keep(lead, won=at, worth=worth, by=str(doer) if doer else None)
    if verdict == "news":
        if desk.sales is not None:
            # One of many that an app moves at once: ``many`` tells them together.
            desk.sales.append((lead, event))
            return
        await _tell_won(desk, lead, event)
        return
    # Its payment told it; a next one is news.
    _keep(lead, paid=at, got=None, order=None)
    if verdict == "joins":
        got = rang.get("got")
        await _tell_both(
            desk,
            lead,
            _won_key(lead, event).removeprefix("won:"),
            rang,
            doer=doer,
            amount=rupees(got) if isinstance(got, int) else rang.get("amount"),
            what=rang.get("what"),
            order=worth,
            sale=await _by(desk, lead, event),
        )
        return
    # Who wrote the payment down heard nothing of it; that it is a sale, they do.
    await _tell_won(desk, lead, event, only=str(rang.get("payer")))


def _worth(event: LeadEvent) -> int | None:
    amount = event.data.get("amount")
    return amount * PAISE if isinstance(amount, int) else None


def _app(event: LeadEvent) -> str | None:
    by_app = event.data.get("by_app")
    return str(by_app.get("label") or "An app") if isinstance(by_app, Mapping) else None


def _doer(event: LeadEvent) -> UUID | None:
    """An app works by itself: whose key it uses did nothing, and hears of it too."""
    return None if _app(event) else event.actor_person_id


def _won_key(lead: Lead, event: LeadEvent) -> str:
    return f"won:{lead.id}:{event.id}"


async def _by(desk: LeadDesk, lead: Lead, event: LeadEvent) -> str | None:
    """Whose sale it is, as a line about its payment says it."""
    if app := _app(event):
        return f"marked by {app}"
    winner = lead.owner_person_id or _doer(event)
    who = (await desk._names([winner])).get(winner) if winner else None
    return f"won by {who}" if who else None


async def _tell_won(
    desk: LeadDesk, lead: Lead, event: LeadEvent, *, only: str | None = None
) -> None:
    if only is None:
        _keep(lead, line=_won_key(lead, event), sale=await _by(desk, lead, event))
    app, doer, worth = _app(event), _doer(event), _worth(event)
    winner = None if app else (lead.owner_person_id or doer)
    hear, _ = await _hearers(desk, await _own(desk, lead), doer)
    hear = [person for person in hear if only is None or str(person) == only]
    if not hear:
        return
    names = await desk._names([winner, doer])
    who = names.get(winner) if winner else None
    said = rupees(worth) if worth else None
    marked = (
        f"marked by {app}"
        if app
        else f"marked by {names[doer]}"
        if doer is not None and doer != winner and doer in names
        else None
    )
    for person in hear:
        if who is None:
            title = f"Sale of {said}" if said else f"{lead.name} bought"
        else:
            did = f"won {said}" if said else "made a sale"
            title = f"{'You' if person == winner else who} {did}"
        name = None if title == f"{lead.name} bought" else lead.name
        await _tell(
            desk,
            person,
            _won_key(lead, event),
            title,
            (name, _bought(lead), marked),
            link(lead.id),
        )


async def paid(
    desk: LeadDesk,
    lead: Lead,
    key: str,
    paise: int | None,
    *,
    doer: UUID | None,
    order: int | None = None,
    words: str | None = None,
    said: str | None = None,
) -> None:
    """Money came in on this lead, told once by its ``key``. ``order``: the whole of what it
    was paid on; ``words``: what it was for; ``said``: the amount in another currency."""
    if _made_up(lead):
        return
    rang, now = _rang(lead), desk.now
    # Of somebody who is no buyer, no sale can have told it.
    sells = await _buys(desk, lead)
    verdict = payment_verdict(rang, paise, order, now) if sells else "news"
    at = now.isoformat()
    # This very payment may have made the lead Won.
    made = lead.stage == "won" and lead.stage_at == now
    last, got = _when(rang.get("paid")), rang.get("got")
    more = got if isinstance(got, int) and last is not None and now - last <= TOGETHER else 0
    line = f"{key}:{lead.id}"
    amount = said or (rupees(paise) if paise else None)
    what = words or _bought(lead)
    if verdict == "joins" and not rang.get("line"):
        verdict = "news"  # the sale was told among others, without its name
    _keep(
        lead,
        paid=at,
        got=paise + more if paise is not None else None,
        order=order,
        payer=str(doer) if doer else None,
        amount=amount,
        what=what,
        **({"line": line} if verdict == "news" else {}),
        **({"won": at} if made else {}),
    )
    if verdict == "joins":
        await _tell_both(
            desk,
            lead,
            line,
            rang,
            doer=doer,
            amount=amount,
            what=what,
            order=rang.get("worth"),
            sale=rang.get("sale"),
        )
        return
    hear, _ = await _hearers(desk, await _own(desk, lead), doer)
    part = f"part of {rupees(order)}" if order and paise and order > paise else None
    for person in hear:
        # The sale told the others already; who marked it Won hears that its money is there.
        if verdict != "news" and str(person) != rang.get("by"):
            continue
        await _tell(
            desk,
            person,
            line,
            f"{amount} received" if amount else f"{lead.name} paid",
            (lead.name if amount else None, what, part),
            link(lead.id),
        )


async def paid_alone(desk: LeadDesk, payment_id: str, amount: str) -> None:
    """Money by a link whose lead was deleted since: owners and admins hear of it."""
    hear, _ = await _hearers(desk, None, None)
    for person in hear:
        await _tell(
            desk,
            person,
            f"pay:{payment_id}",
            f"{amount} received",
            ("The lead was deleted",),
            "/leads/money",
        )


async def many(
    desk: LeadDesk, sold: Sequence[tuple[Lead, LeadEvent]], *, batch: UUID, app: str
) -> None:
    """The leads an app moved to Won in one go (integrations/ai_writes.py): one line."""
    if len(sold) == 1:
        ((lead, event),) = sold
        await _tell_won(desk, lead, event)
    elif sold:
        for lead, _ in sold:
            # Told without its amount: its payment is news.
            _keep(lead, worth=None, line=None)
        await _tell_all(desk, [lead for lead, _ in sold], batch, f"marked by {app}", None)


async def listed(
    desk: LeadDesk,
    sales: Sequence[Lead],
    *,
    batch: UUID,
    since: datetime,
    app: str | None = None,
) -> None:
    """A list brought in with sales in it: one line for all of them. ``app``: an app or a key
    sent it, and whose key it is did nothing. The first list a company brings holds the sales
    it had before, so that one is quiet; one buyer that an app sends is no such list."""
    now = desk.now
    at = now.isoformat()
    real = []
    for lead in sales:
        if _made_up(lead) or not await _buys(desk, lead):
            continue
        rang = _rang(lead)
        paid = _when(rang.get("paid"))
        # Its payment told it a moment ago.
        if paid is None or now - paid > TOGETHER:
            real.append(lead)
        _keep(lead, won=at, worth=None, paid=at, got=None, order=None, line=None)
    if not real:
        return
    earlier = await desk.db.scalar(
        select(
            exists().where(
                Lead.tenant_id == desk.tenant_id,
                Lead.source == "csv",
                Lead.created_at < since,
                purposes.sales(desk.tenant_id),
            )
        )
    )
    if not earlier and not (app and len(sales) == 1):
        return
    if app:
        await _tell_all(desk, real, batch, f"from a list {app} sent", None)
    else:
        doer = desk.viewer.person_id
        await _tell_all(desk, real, batch, f"from a list {await desk._name(doer)} added", doer)


async def _tell_all(
    desk: LeadDesk, leads: Sequence[Lead], batch: UUID, by: str, doer: UUID | None
) -> None:
    """One line for many sales: all of them for owners and admins, a seller's own for them."""
    managers, config = await _hearers(desk, None, doer)
    mine: dict[UUID, list[Lead]] = {person: list(leads) for person in managers}
    for lead in leads:
        owner = lead.owner_person_id
        if owner is None or owner == doer or owner in managers:
            continue
        if notify_prefs.read(config, owner).on["payments"]:
            mine.setdefault(owner, []).append(lead)
    for person, theirs in mine.items():
        one = theirs[0] if len(theirs) == 1 else None
        await _tell(
            desk,
            person,
            f"list:{batch}",
            f"{one.name} bought" if one else f"{len(theirs)} new sales",
            (_bought(one) if one else None, by),
            link(one.id) if one else "/leads?stage=won",
        )


# ----- in the bell ---------------------------------------------------------------------------


async def stale(
    db: AsyncSession,
    tenant_id: UUID,
    person_id: UUID,
    lines: Iterable[tuple[UUID, str, str | None]],
) -> set[UUID]:
    """The lines (by id, key and link) that are history: the lead is gone, somebody else's now or
    in a list closed to this person, or it is a sale and they are no buyer or no longer Won."""
    wanted = {
        line_id: (lead_id, _what(key))
        for line_id, key, href in lines
        if key.startswith(DEDUPE) and (lead_id := lead_in(href)) is not None
    }
    if not wanted:
        return set()
    found = await db.execute(
        select(Lead.id, Lead.stage, purposes.sales(tenant_id)).where(
            Lead.tenant_id == tenant_id,
            Lead.id.in_({lead_id for lead_id, _ in wanted.values()}),
            Lead.binned_at.is_(None),
            or_(
                and_(
                    Lead.owner_person_id == person_id,
                    purposes.open_to_person(tenant_id, person_id),
                ),
                exists().where(
                    Membership.tenant_id == tenant_id,
                    Membership.person_id == person_id,
                    Membership.role.in_(roles_with("leads.manage")),
                    Membership.status == "active",
                    Membership.ended_at.is_(None),
                ),
            ),
        )
    )
    leads = {lead_id: (stage, sells) for lead_id, stage, sells in found.tuples()}
    return {
        line_id
        for line_id, (lead_id, what) in wanted.items()
        if lead_id not in leads or not _still(what, *leads[lead_id])
    }


def _what(key: str) -> str:
    """What a line told, by its key: won, both, pay, typed or list."""
    return key.removeprefix(DEDUPE).partition(":")[0]


def _still(what: str, stage: str, sells: bool) -> bool:
    """Whether what the line said still holds. The money in it stays true of who left Sales."""
    if what == "won":
        return sells and stage == "won"
    return what != "both" or stage == "won" or not sells


# ----- on the phone --------------------------------------------------------------------------


@dataclass(slots=True)
class PaidAlert:
    """One push to one person: ids only, never a name or an amount.

    It goes as a nudge does. The Android app of today knows no payments, and without a
    connection it says of a kind it doesn't know that a call is due; of a nudge it says "Back
    to your leads", which is true. With one it reads our words (``words``). An iPhone goes by
    ``what`` (apns.py)."""

    tenant_id: UUID
    person_id: UUID
    line_id: UUID
    did: Did
    lead_id: UUID | None = None
    sound: str = sound_prefs.SYSTEM
    open: str = "/leads"
    lines: int = 1
    tokens: list[str] = field(default_factory=list)

    def data(self) -> dict[str, str]:
        return {
            "type": "lead_desk",
            "kind": "nudge",
            "what": self.did,
            "tenant": str(self.tenant_id),
            "line": str(self.line_id),
            "sound": self.sound,
            "open": self.open,
            **({"lead": str(self.lead_id)} if self.lead_id is not None else {}),
            **({"lines": str(self.lines)} if self.lines > 1 else {}),
        }


def _kept(
    config: Mapping[str, Any], name: Literal["told", "held"], now: datetime, age: timedelta
) -> list[dict[str, Any]]:
    """What was decided about each line, no older than ``age``: told to phones, or held."""
    raw = config.get(KEY)
    found = raw.get(name) if isinstance(raw, Mapping) else None
    return [
        dict(one)
        for one in (found if isinstance(found, list) else [])
        if isinstance(one, Mapping) and (at := _when(one.get("at"))) is not None and now - at <= age
    ]


def _due(config: Mapping[str, Any], held: Mapping[str, Any], now: datetime) -> bool:
    """Whether what was held for this person can go: their hours began, or they changed
    their mind."""
    person = _uuid(held.get("person"))
    return (
        person is None
        or not notify_prefs.read(config, person).on["payments"]
        or notify_prefs.allows(config, person, "payments", now)
    )


def _uuid(value: Any) -> UUID | None:
    try:
        return UUID(str(value))
    except ValueError:
        return None


def _heard(told: Sequence[Mapping[str, Any]], line: Notification, lead_id: UUID | None) -> bool:
    """Whether the line that this one takes the place of rang on this person's phone."""
    return line.dedupe_key.startswith(f"{DEDUPE}both:") and any(
        one.get("rang")
        and one.get("person") == str(line.person_id)
        and one.get("lead") == str(lead_id)
        and (at := _when(one.get("at"))) is not None
        and line.created_at - at <= TOGETHER
        for one in told
    )


def _sale(line: Notification) -> bool:
    return line.dedupe_key.startswith((f"{DEDUPE}won:", f"{DEDUPE}list:"))


def _undone(lead: Lead, pay_id: str) -> bool:
    money = (lead.payload or {}).get("_money")
    pays = money.get("pays") if isinstance(money, Mapping) else None
    return any(
        isinstance(one, Mapping) and one.get("id") == pay_id and one.get("undone_at")
        for one in (pays if isinstance(pays, list) else [])
    )


def _stands(
    line: Notification, lead: Lead | None, person: UUID, role: str, config: Mapping[str, Any]
) -> bool:
    """Whether the line still holds: the lead is there and still theirs to hear of, and what
    it says was not taken back."""
    if lead_in(line.href) is None:
        return True
    if lead is None:
        return False
    if role not in HEAR and not (
        lead.owner_person_id == person
        and purposes.may_open(
            config,
            lead.pipeline_key,
            manages=role in roles_with("leads.manage"),
            person_id=person,
        )
    ):
        return False
    what, _, rest = line.dedupe_key.removeprefix(DEDUPE).partition(":")
    if not _still(what, lead.stage, purposes.buys(config, lead)):
        return False
    return what != "typed" or not _undone(lead, rest.partition(":")[0])


def _mine(*more: Any) -> Any:
    """Lines about money that nobody read yet, with the role of who they are for."""
    return (
        select(Notification, Membership.role)
        .join(
            Membership,
            and_(
                Membership.tenant_id == Notification.tenant_id,
                Membership.person_id == Notification.person_id,
                Membership.status == "active",
                Membership.ended_at.is_(None),
            ),
        )
        .where(
            Notification.kind == STORED_KIND,
            Notification.dedupe_key.startswith(DEDUPE),
            Notification.read_at.is_(None),
            *more,
        )
        .order_by(Notification.created_at, Notification.id)
    )


async def collect(db: AsyncSession, now: datetime) -> list[PaidAlert]:
    """The lines not on a phone yet, each decided once (the caller commits, then sends)."""
    rows = (
        await db.execute(
            _mine(
                Notification.person_id.in_(select(LeadDevice.person_id)),
                exists().where(
                    LeadDevice.tenant_id == Notification.tenant_id,
                    LeadDevice.person_id == Notification.person_id,
                ),
                Notification.created_at > now - WINDOW,
                Notification.created_at <= now,
            )
        )
    ).tuples()
    waiting: dict[UUID, list[tuple[Notification, str]]] = {}
    for line, role in rows:
        if line.tenant_id is not None:
            waiting.setdefault(line.tenant_id, []).append((line, role))
    holding = await db.execute(
        select(LeadDeskSettings.tenant_id, LeadDeskSettings.config).where(
            LeadDeskSettings.config[(KEY, "held")].as_string().is_not(None)
        )
    )
    for tenant_id, kept in holding.tuples():
        if any(_due(kept, one, now) for one in _kept(kept, "held", now, HOLD)):
            waiting.setdefault(tenant_id, [])
    out: list[PaidAlert] = []
    for tenant_id, lines in waiting.items():
        out.extend(await _decide(db, tenant_id, lines, now))
    return [alert for alert in out if alert.tokens]


async def _decide(
    db: AsyncSession, tenant_id: UUID, lines: Sequence[tuple[Notification, str]], now: datetime
) -> list[PaidAlert]:
    """One company's lines: what rings now, in one push for each person, and what is held."""
    row = await db.get(LeadDeskSettings, tenant_id, with_for_update=True)
    if row is None:
        await db.execute(
            insert(LeadDeskSettings)
            .values(tenant_id=tenant_id, revision=1, config={}, updated_at=now)
            .on_conflict_do_nothing(index_elements=["tenant_id"])
        )
        row = await db.get(LeadDeskSettings, tenant_id, with_for_update=True)
    if row is None:
        return []
    config = row.config or {}
    told = _kept(config, "told", now, WINDOW)
    held = _kept(config, "held", now, HOLD)
    known = {str(one.get("id")) for one in (*told, *held)}
    new = [(line, role) for line, role in lines if str(line.id) not in known]
    freed = {line_id for one in held if _due(config, one, now) and (line_id := _uuid(one["id"]))}
    if freed:
        held = [one for one in held if _uuid(one["id"]) not in freed]
        found = await db.execute(
            _mine(Notification.tenant_id == tenant_id, Notification.id.in_(freed))
        )
        new = [*found.tuples(), *new]
    if not new and not freed:
        return []
    leads = {
        lead.id: lead
        for lead in await db.scalars(
            select(Lead).where(
                Lead.tenant_id == tenant_id,
                Lead.id.in_({lead_in(line.href) for line, _ in new} - {None}),
            )
        )
    }
    ring: dict[UUID, list[Notification]] = {}
    for line, role in new:
        person, lead_id = line.person_id, lead_in(line.href)
        entry = {
            "id": str(line.id),
            "at": now.isoformat(),
            "person": str(person),
            "lead": str(lead_id) if lead_id else None,
        }
        stands = _stands(line, leads.get(lead_id) if lead_id else None, person, role, config)
        off = not notify_prefs.read(config, person).on["payments"]
        if not stands or off or _heard(told, line, lead_id):
            told.append({**entry, "rang": False})
        elif notify_prefs.allows(config, person, "payments", now):
            told.append({**entry, "rang": True, "did": "won" if _sale(line) else "paid"})
            ring.setdefault(person, []).append(line)
        else:
            held.append(entry)
    row.config = {**config, KEY: {"told": told, **({"held": held} if held else {})}}
    phones: dict[UUID, list[str]] = {}
    for person, token in (
        await db.execute(
            select(LeadDevice.person_id, LeadDevice.token).where(
                LeadDevice.tenant_id == tenant_id, LeadDevice.person_id.in_(list(ring))
            )
        )
    ).tuples():
        phones.setdefault(person, []).append(token)
    out = []
    for person, theirs in ring.items():
        places = {line.href for line in theirs}
        place = places.pop() if len(places) == 1 else None
        out.append(
            PaidAlert(
                tenant_id,
                person,
                theirs[-1].id,
                "won" if all(_sale(line) for line in theirs) else "paid",
                lead_in(place),
                sound_prefs.resolve(config, person, "sx.payment"),
                place or "/leads",
                len(theirs),
                phones.get(person, []),
            )
        )
    return out


def hidden(title: str) -> str:
    """A line's title without its amount, for a lock screen others can see."""
    if title.endswith(" received"):
        return "Payment received"
    if title.startswith("Sale of "):
        return "New sale"
    return re.sub(rf" won {_MONEY.pattern}$", " made a sale", title)


def _said(lines: Sequence[Notification], *, hide: bool) -> tuple[str, str]:
    """The words for what one push told: the line's own, or how many there are."""
    if len(lines) == 1:
        title, body = lines[0].title, lines[0].body
        if not hide:
            return title, body
        parts = [hidden(part) for part in body.split(" · ")]
        return hidden(title), " · ".join(part for part in parts if not _MONEY.search(part))
    sales = 0
    for line in lines:
        listed_ = re.match(r"(\d+) new sales$", line.title)
        sales += (int(listed_[1]) if listed_ else 1) if _sale(line) else 0
    pays = sum(not _sale(line) for line in lines)
    title = (
        f"{sales} new sales"
        if not pays
        else f"{pays + sales} payments and sales"
        if sales
        else f"{pays} payments received"
    )
    if hide:
        return title, "Tap to see them."
    first = ", ".join(line.title for line in lines[-3:][::-1])
    return title, first + (f" and {len(lines) - 3} more" if len(lines) > 3 else "")


async def words(
    desk: LeadDesk, lead_id: UUID | None = None, *, now: datetime | None = None
) -> AlertText | None:
    """What the push just sent to this person says; with ``lead_id``, the one about this lead.
    None when another alert came after it, or none went.

    A phone gets the pushes of every company its person works in, and has one of them open. Of
    another one's payment, or a lead that is no longer theirs, it hears that there is one."""
    now = now or desk.now
    me = desk.viewer.person_id
    configs = await desk.db.execute(
        select(LeadDeskSettings.tenant_id, LeadDeskSettings.config)
        .join(Membership, Membership.tenant_id == LeadDeskSettings.tenant_id)
        .where(
            Membership.person_id == me,
            Membership.status == "active",
            Membership.ended_at.is_(None),
        )
    )
    sent: dict[tuple[datetime, UUID], list[dict[str, Any]]] = {}
    config: Mapping[str, Any] = {}
    for tenant_id, kept in configs.tuples():
        if tenant_id == desk.tenant_id:
            config = kept or {}
        for one in _kept(kept or {}, "told", now, WORDS_FOR):
            at = _when(one["at"])
            if (
                at is not None
                and at <= now
                and one.get("rang")
                and one.get("person") == str(me)
                and (lead_id is None or one.get("lead") == str(lead_id))
            ):
                sent.setdefault((at, tenant_id), []).append(one)
    if not sent:
        return None
    at, tenant_id = latest = max(sent)
    told = sent[latest]
    if lead_id is None and await desk.db.scalar(
        select(exists().where(LeadNudge.person_id == me, LeadNudge.claimed_at > at))
    ):
        return None
    sale = all(one.get("did") == "won" for one in told)
    plain = AlertText(
        title="You have a new sale" if sale else "You have a payment",
        body=TAP,
        lead_id=None,
        url="/leads",
    )
    if tenant_id != desk.tenant_id:
        return plain
    ids = [line_id for one in told if (line_id := _uuid(one["id"]))]
    lines = (
        await desk.db.scalars(
            select(Notification)
            .where(
                Notification.id.in_(ids),
                Notification.tenant_id == desk.tenant_id,
                Notification.person_id == me,
            )
            .order_by(Notification.created_at, Notification.id)
        )
    ).all()
    about = {found for line in lines if (found := lead_in(line.href))}
    leads = {
        lead.id: lead
        for lead in await desk.db.scalars(
            select(Lead).where(
                Lead.tenant_id == desk.tenant_id,
                Lead.id.in_(about),
                purposes.open_to(desk.viewer),
            )
        )
        if desk.viewer.can_manage or lead.owner_person_id == me
    }
    # A sale of somebody who left Sales meanwhile is none any more.
    theirs = [
        line
        for line in lines
        if (own := lead_in(line.href)) is None
        or (own in leads and (_what(line.dedupe_key) != "won" or purposes.buys(config, leads[own])))
    ]
    if not theirs:
        return plain
    if lead_id is not None and await _newer(desk, leads[lead_id], config, at, now):
        return None
    title, body = _said(theirs, hide=notify_prefs.read(config, me).hide_amounts)
    places = {line.href for line in theirs}
    url = places.pop() if len(places) == 1 else None
    return AlertText(title=title, body=body, lead_id=lead_in(url), url=url or "/leads")


async def _newer(
    desk: LeadDesk, lead: Lead, config: Mapping[str, Any], at: datetime, now: datetime
) -> bool:
    """Whether another alert about this lead went to this person after ``at``."""
    from ac_platform.lead_desk import chat_push, commitment_push, owner_alerts, report_push

    me = desk.viewer.person_id
    chats = [
        chat_push.heard(chat_push.told(config, part).get(chat_push.key_of(lead.id, channel)), me)[0]
        for part in ("ai", "leads")
        for channel in chat_push.CHANNELS
    ]
    calls = [
        found[0]
        for found in (
            await report_push.latest_words(desk, lead.id, now=now),
            await commitment_push.latest_words(desk, lead.id, now=now),
        )
        if found
    ]
    looked = [
        _when(entry.get("at"))
        for entry in owner_alerts.read(config).recent
        if str(me) in entry.get("people", ()) and str(lead.id) in (entry.get("leads") or ())
    ]
    # A follow-up's own time is noted when somebody hears of it early: that is still ahead.
    due = lead.alerted_due_at if lead.alerted_due_at and lead.alerted_due_at <= now else None
    later = [due, lead.alerted_assigned_at, *chats, *calls, *looked]
    return any(moment is not None and moment > at for moment in later)
