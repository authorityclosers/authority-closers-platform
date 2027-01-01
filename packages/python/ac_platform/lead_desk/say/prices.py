"""A special price for one lead: a seller asks, the founder says yes, no, or names another.

It is a price for that lead alone, for so many pieces or more, until a last day. It never
becomes the answer to "what does it cost?", it stands in nobody else's lead, and practice does
not know it. A no is always said in the same words, whatever was asked: nothing in it can hint
at how low the owner would go, and the founder is given no box to write a reason into.

Each step is a line of the lead's history (``special``), so it moves with the lead and nothing
is ever written over: the newest line of a request says how it stands."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import date, timedelta
from typing import TYPE_CHECKING, Any, Final, Literal
from uuid import UUID

from pydantic import Field
from sqlalchemy import select

from ac_platform.ask_dipak import founders_brain_asks as asks
from ac_platform.ask_dipak import founders_brain_notice as notice
from ac_platform.lead_desk import purposes
from ac_platform.lead_desk.contracts import (
    SPECIAL,
    Command,
    LeadSay,
    LeadSpecial,
    Model,
    SpecialLine,
)
from ac_platform.lead_desk.enquiry_dates import IST
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import Lead, LeadEvent
from ac_platform.lead_desk.products import catalogue
from ac_platform.lead_desk.say import switch
from ac_platform.lead_desk.say.check import Special, rupees
from ac_platform.tenancy.models import Membership
from ac_platform.tenancy.roles import can

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

LASTS: Final = timedelta(days=7)
LONGEST: Final = timedelta(days=90)
LISTED: Final = timedelta(days=60)
MOST: Final = 50
GIVEN: Final = ("yes", "other")


class PriceAsk(Command):
    command_id: UUID
    pieces: int = Field(ge=1, le=catalogue.PIECES_MAX)
    #: What one piece would cost, in whole rupees.
    each: int = Field(ge=1, le=catalogue.PRICE_MAX)
    product_id: str | None = Field(default=None, max_length=40)


class PriceAnswer(Command):
    command_id: UUID
    answer: Literal["yes", "no", "other", "ended"]
    #: Only with "other".
    each: int | None = Field(default=None, ge=1, le=catalogue.PRICE_MAX)
    until: date | None = None
    #: The owner saw the answer that stands and gives another in its place.
    instead: bool = False


class PriceBack(Command):
    command_id: UUID


class PriceProduct(Model):
    product_id: str
    name: str


class LeadPrices(Model):
    #: May ask for this lead.
    can_ask: bool
    #: The owner: says yes, no or another price.
    can_answer: bool
    products: tuple[PriceProduct, ...] = ()
    last_day: date
    asked: tuple[LeadSpecial, ...] = ()


class WaitingPrice(Model):
    lead_id: UUID
    lead_name: str
    price: LeadSpecial


class WaitingPrices(Model):
    waiting: tuple[WaitingPrice, ...] = ()


def today(desk: LeadDesk) -> date:
    return desk.now.astimezone(IST).date()


def _steps(rows: Sequence[LeadEvent]) -> list[tuple[Mapping[str, Any], list[LeadEvent]]]:
    """Each request with its lines, the oldest line first; the latest request last."""
    by: dict[str, list[LeadEvent]] = {}
    for row in rows:
        said = row.data.get(SPECIAL)
        if isinstance(said, Mapping) and isinstance(said.get("id"), str):
            by.setdefault(said["id"], []).append(row)
    return [(lines[0].data[SPECIAL], lines) for lines in by.values()]


def _stand(
    lines: list[LeadEvent], day: date, who: Mapping[UUID, str], *, mine: UUID | None = None
) -> LeadSpecial | None:
    """How a request stands now."""
    first, newest = lines[0].data[SPECIAL], lines[-1].data[SPECIAL]
    did = str(newest.get("did"))
    if first.get("did") != "asked" or did == "back":
        return None
    until = newest.get("until")
    last = date.fromisoformat(until) if isinstance(until, str) else None
    state = "waits" if did == "asked" else did
    if state in GIVEN and last is not None and last < day:
        state = "ended"
    asked_by = lines[0].actor_person_id
    given = newest.get("each") if state in GIVEN else None
    return LeadSpecial(
        id=str(first["id"]),
        state=state,
        product_id=first.get("product"),
        product=first.get("name"),
        pieces=int(first["pieces"]),
        asked=int(first["each"]),
        each=int(given) if given is not None else None,
        until=last if state in GIVEN else None,
        by=who.get(asked_by, "A teammate") if asked_by else "A teammate",
        asked_at=lines[0].created_at,
        mine=asked_by is not None and asked_by == mine,
    )


async def _rows(desk: LeadDesk, lead_id: UUID) -> list[LeadEvent]:
    return list(
        (
            await desk.db.scalars(
                select(LeadEvent)
                .where(
                    LeadEvent.tenant_id == desk.tenant_id,
                    LeadEvent.lead_id == lead_id,
                    LeadEvent.kind == "edited",
                    LeadEvent.data[SPECIAL]["id"].as_string().is_not(None),
                )
                .order_by(LeadEvent.created_at, LeadEvent.id)
            )
        ).all()
    )


async def standing(desk: LeadDesk, lead_id: UUID) -> tuple[LeadSpecial, ...]:
    """The requests of a lead, the latest first."""
    rows = await _rows(desk, lead_id)
    who = await asks.names(desk.db, {row.actor_person_id for row in rows if row.actor_person_id})
    found = [
        _stand(lines, today(desk), who, mine=desk.viewer.person_id) for _, lines in _steps(rows)
    ]
    return tuple(one for one in reversed(found) if one is not None)[:MOST]


async def allowed(desk: LeadDesk, lead_id: UUID) -> tuple[Special, ...]:
    """What the founder allowed for this lead and still stands: for the fact check."""
    return tuple(
        Special(one.each * 100, one.pieces, f"product:{one.product_id}" if one.product_id else "")
        for one in await standing(desk, lead_id)
        if one.each is not None
    )


async def on_the_lead(desk: LeadDesk, lead_id: UUID) -> LeadSpecial | None:
    """The one line its page shows: what waits, else what was answered last."""
    found = await standing(desk, lead_id)
    waits = next((one for one in found if one.state == "waits"), None)
    return waits or next((one for one in found if one.state in (*GIVEN, "no")), None)


async def flags(desk: LeadDesk, lead_id: UUID) -> LeadSay | None:
    """What a lead's page carries of all this: nothing while it is off."""
    found = await switch.rule(desk)
    if not found.on:
        return None
    return LeadSay(hold=found.hold, price=await on_the_lead(desk, lead_id))


async def view(desk: LeadDesk, lead: Lead) -> LeadPrices:
    viewer = desk.viewer
    _, config = await desk.settings()
    return LeadPrices(
        can_ask=_may_ask(desk, lead) and purposes.buys(config, lead),
        can_answer=viewer.role == "owner",
        products=tuple(
            PriceProduct(product_id=one.id, name=one.name)
            for one in catalogue.read(config)
            if one.selling
        ),
        last_day=today(desk) + LASTS,
        asked=await standing(desk, lead.id),
    )


def _may_ask(desk: LeadDesk, lead: Lead) -> bool:
    viewer = desk.viewer
    return viewer.role != "owner" and (
        viewer.can_manage
        or (can(viewer.role, "leads.work") and lead.owner_person_id == viewer.person_id)
    )


async def read(desk: LeadDesk, lead_id: UUID) -> LeadPrices:
    await switch.required(desk)
    return await view(desk, await desk._lead(lead_id))


def _line(lead: Lead, pieces: int, each: int) -> str:
    return f"{lead.name}: {pieces:,} × {rupees(each * 100)} = {rupees(pieces * each * 100)}"


async def _owners(desk: LeadDesk) -> list[UUID]:
    return list(
        (
            await desk.db.scalars(
                select(Membership.person_id).where(
                    Membership.tenant_id == desk.tenant_id,
                    Membership.role == "owner",
                    Membership.status == "active",
                    Membership.ended_at.is_(None),
                )
            )
        ).all()
    )


async def _hears(desk: LeadDesk, lead: Lead, asker: UUID | None) -> list[UUID]:
    """Who is told the answer: whoever has the lead now, and the manager who asked. Someone the
    lead was taken from hears no more of it."""
    told = {lead.owner_person_id} if lead.owner_person_id is not None else set()
    if asker is not None and asker not in told:
        role = await desk.db.scalar(
            select(Membership.role).where(
                Membership.tenant_id == desk.tenant_id,
                Membership.person_id == asker,
                Membership.status == "active",
                Membership.ended_at.is_(None),
            )
        )
        if role is not None and can(role, "leads.manage"):
            told.add(asker)
    return sorted(told - {desk.viewer.person_id})


async def ask(desk: LeadDesk, lead_id: UUID, command: PriceAsk) -> LeadPrices:
    """Takes a price to the founder. The seller hears only that it was asked: never how it
    compares with anything."""
    await switch.required(desk)
    lead = await desk._lead(lead_id, lock=True)
    if await desk._command_seen(command.command_id) is not None:
        return await view(desk, lead)
    if desk.viewer.role == "owner":
        raise DeskError(403, "You decide the price yourself.")
    if not _may_ask(desk, lead):
        raise DeskError(403, "Only the lead's owner or a manager can ask for it.")
    if any(one.state == "waits" for one in await standing(desk, lead.id)):
        raise DeskError(409, "Your founder is looking at a price for them already.")
    _, config = await desk.settings()
    if not purposes.buys(config, lead):
        raise DeskError(409, "Only someone in Sales gets a special price.")
    selling = [one for one in catalogue.read(config) if one.selling]
    # The price will be for this thing alone, so it has to be said for which.
    product = (
        next((one for one in selling if one.id == command.product_id), None)
        if command.product_id is not None or len(selling) != 1
        else selling[0]
    )
    if product is None and (command.product_id is not None or selling):
        raise DeskError(422, "Pick a product you sell.")
    ask_id = str(command.command_id)
    desk._event(
        lead,
        "edited",
        {
            "changed": ["special_price"],
            SPECIAL: {
                "id": ask_id,
                "did": "asked",
                "product": product.id if product else None,
                "name": product.name if product else None,
                "pieces": command.pieces,
                "each": command.each,
            },
        },
        actor=desk.viewer.person_id,
        command_id=command.command_id,
    )
    await desk.db.flush()
    for owner in await _owners(desk):
        await notice.tell(
            desk.db,
            desk.tenant_id,
            owner,
            f"price:{ask_id}",
            f"{desk.viewer.name} asks for a special price",
            _line(lead, command.pieces, command.each),
            f"/leads#lead={lead.id}",
            desk.now,
        )
    return await view(desk, lead)


async def _found(desk: LeadDesk, lead_id: UUID, ask_id: UUID) -> tuple[Lead, list[LeadEvent]]:
    lead = await desk._lead(lead_id, lock=True)
    lines = next(
        (
            lines
            for first, lines in _steps(await _rows(desk, lead.id))
            if first["id"] == str(ask_id)
        ),
        None,
    )
    if lines is None or lines[-1].data[SPECIAL].get("did") == "back":
        raise DeskError(404, "This was taken back.")
    return lead, lines


async def answer(desk: LeadDesk, lead_id: UUID, ask_id: UUID, command: PriceAnswer) -> LeadPrices:
    """The founder's yes, no or other price. One that stands can be ended, or given anew."""
    await switch.required(desk)
    if desk.viewer.role != "owner":
        raise DeskError(403, "Only your founder decides this.")
    lead, lines = await _found(desk, lead_id, ask_id)
    if await desk._command_seen(command.command_id) is not None:
        return await view(desk, lead)
    first, did = lines[0].data[SPECIAL], lines[-1].data[SPECIAL]["did"]
    # Two owners at once: the second reads the first answer before giving another.
    fresh = did in GIVEN if command.answer == "ended" else did == "asked" or command.instead
    if not fresh:
        raise DeskError(409, "This is answered already.")
    said: dict[str, Any] = {"id": str(ask_id), "did": command.answer, "pieces": first["pieces"]}
    if command.answer in GIVEN:
        if (command.answer == "other") != (command.each is not None):
            raise DeskError(422, "Write the price of one piece.")
        until = command.until or today(desk) + LASTS
        if not today(desk) <= until <= today(desk) + LONGEST:
            raise DeskError(422, "Pick a last day from today to three months ahead.")
        said |= {"each": command.each or first["each"], "until": until.isoformat()}
    desk._event(
        lead,
        "edited",
        {"changed": ["special_price"], SPECIAL: said},
        actor=desk.viewer.person_id,
        command_id=command.command_id,
    )
    await desk.db.flush()
    again = did != "asked"
    for person in (
        await _hears(desk, lead, lines[0].actor_person_id) if command.answer != "ended" else ()
    ):
        await notice.tell(
            desk.db,
            desk.tenant_id,
            person,
            f"price:{ask_id}:answer" + (f":{command.command_id}" if again else ""),
            f"{desk.viewer.name} {'changed' if again else 'answered'} a special price",
            f"{lead.name}: open the lead to see it.",
            f"/leads#lead={lead.id}",
            desk.now,
        )
    return await view(desk, lead)


async def back(desk: LeadDesk, lead_id: UUID, ask_id: UUID, command: PriceBack) -> LeadPrices:
    """No longer asked: by whoever asked, has the lead now, or manages it."""
    await switch.required(desk)
    lead, lines = await _found(desk, lead_id, ask_id)
    if await desk._command_seen(command.command_id) is not None:
        return await view(desk, lead)
    if lines[0].actor_person_id != desk.viewer.person_id and not _may_ask(desk, lead):
        raise DeskError(403, "Only the lead's owner or a manager takes it back.")
    if lines[-1].data[SPECIAL]["did"] != "asked":
        raise DeskError(409, "This is answered already.")
    desk._event(
        lead,
        "edited",
        {"changed": ["special_price"], SPECIAL: {"id": str(ask_id), "did": "back"}},
        actor=desk.viewer.person_id,
        command_id=command.command_id,
    )
    await desk.db.flush()
    return await view(desk, lead)


async def waiting(desk: LeadDesk) -> WaitingPrices:
    """The owner's list: every price that waits for an answer, the oldest first."""
    await switch.required(desk)
    if desk.viewer.role != "owner":
        raise DeskError(403, "Only your founder decides this.")
    rows = (
        await desk.db.execute(
            select(LeadEvent, Lead.name)
            .join(Lead, (Lead.id == LeadEvent.lead_id) & (Lead.tenant_id == LeadEvent.tenant_id))
            .where(
                LeadEvent.tenant_id == desk.tenant_id,
                LeadEvent.kind == "edited",
                LeadEvent.created_at > desk.now - LISTED,
                LeadEvent.data[SPECIAL]["id"].as_string().is_not(None),
                Lead.binned_at.is_(None),
                purposes.sales(desk.tenant_id),
            )
            .order_by(LeadEvent.created_at, LeadEvent.id)
        )
    ).tuples()
    events, names = [], {}
    for event, name in rows:
        events.append(event)
        names[event.lead_id] = name
    who = await asks.names(
        desk.db, {event.actor_person_id for event in events if event.actor_person_id}
    )
    found = [(lines[0].lead_id, _stand(lines, today(desk), who)) for _, lines in _steps(events)]
    return WaitingPrices(
        waiting=tuple(
            WaitingPrice(lead_id=lead_id, lead_name=names[lead_id], price=one)
            for lead_id, one in found
            if one is not None and one.state == "waits"
        )[:MOST]
    )


def history_line(data: Mapping[str, Any]) -> SpecialLine | None:
    """What the lead's history says of it: who did what, and the numbers."""
    said = data.get(SPECIAL)
    if not isinstance(said, Mapping) or said.get("did") not in (
        "asked",
        *GIVEN,
        "no",
        "ended",
        "back",
    ):
        return None

    def number(key: str) -> int | None:
        value = said.get(key)
        return value if isinstance(value, int) and not isinstance(value, bool) else None

    until = said.get("until")
    return SpecialLine(
        did=said["did"],
        pieces=number("pieces"),
        each=number("each"),
        name=said["name"] if isinstance(said.get("name"), str) else None,
        until=date.fromisoformat(until) if isinstance(until, str) else None,
    )
