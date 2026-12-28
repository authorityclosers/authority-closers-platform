"""Making an offer for a lead, sending it, and putting a buyer's name on a picture.

The price is the company's own list for so many pieces and nothing else: a request that names
another price is not understood. Who may change the lead may make an offer. When it goes out
the lead gets one line of history, wants what was offered at that price, and goes to the
company's own stage for an offer sent, where it has one and the lead isn't further already."""

from __future__ import annotations

import base64
import binascii
import re
from collections.abc import Callable, Mapping, Sequence
from contextlib import suppress
from datetime import date, timedelta
from typing import Any, Final
from uuid import UUID, uuid5

from pydantic import Field
from sqlalchemy import select

from ac_platform.lead_desk import meetings
from ac_platform.lead_desk.contracts import (
    DEAL_AMOUNT_MAX,
    Command,
    LeadSales,
    Model,
    OfferView,
)
from ac_platform.lead_desk.enquiry_dates import IST
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.journey import model as journeys
from ac_platform.lead_desk.models import Lead
from ac_platform.lead_desk.money import settings as money
from ac_platform.lead_desk.price_talk import PRICE
from ac_platform.lead_desk.products import catalogue, line, offers, pictures, wants
from ac_platform.lead_desk.products.book import Pieces, ProductId, Said, Shelf, WantIn
from ac_platform.lead_desk.products.catalogue import Product
from ac_platform.lead_desk.products.cover import LETTERS, CoverId
from ac_platform.lead_desk.store import LeadDesk
from ac_platform.lead_desk.vocabulary import CLOSED_STAGES
from ac_platform.lead_desk.whatsapp import media as files
from ac_platform.tenancy.models import Tenant
from ac_platform.tenancy.roles import can

LONGEST: Final = 180
GONE: Final = "This offer isn't here any more."
_MONTHS: Final = (
    *("January", "February", "March", "April", "May", "June", "July", "August"),
    *("September", "October", "November", "December"),
)
# A stage a company named itself, without saying what it means: "Offer sent", never "Offer
# accepted".
_OFFER: Final = re.compile(r"offer|quot|proposal|ऑफर|ऑफ़र|प्रस्ताव|कोटेशन", re.IGNORECASE)
_SENT: Final = re.compile(r"\b(?:sent|shared|given)\b|भेज|पाठव|दिल|दिया", re.IGNORECASE)


class NewName(Command):
    command_id: UUID
    product_id: ProductId
    cover_id: CoverId
    # The name as typed; none: a logo, with the buyer's yes.
    text: Said | None = Field(default=None, min_length=1, max_length=LETTERS * 3)
    buyer_agreed: bool = False
    # The picture as it stands on the screen, base64.
    picture: str = Field(min_length=100, max_length=700_000)


class NewOffer(Command):
    command_id: UUID
    product_id: ProductId
    version_id: str | None = Field(default=None, max_length=12)
    pieces: Pieces
    language: Said | None = Field(default=None, max_length=catalogue.LANGUAGE_LIMIT)
    # As long as a lead's name can be.
    buyer: Said = Field(min_length=1, max_length=200)
    until: date
    name_id: str | None = Field(default=None, max_length=12)
    # A payment link made for it just now.
    link_id: str | None = Field(default=None, max_length=100)


class AskedOffer(Model):
    """What an offer would say now, before a payment link is made for it."""

    each: int
    total: int
    first: int | None = None


class SentOffer(Command):
    command_id: UUID


class MadeOffer(Model):
    offer_id: str
    sales: LeadSales


class OfferSent(Model):
    sales: LeadSales
    # The stage the lead went to with it.
    stage: str | None = None


def preview(sent: str) -> bytes:
    """The picture they made, small: it is looked at, never printed."""
    try:
        data = base64.b64decode(sent, validate=True)
    except (binascii.Error, ValueError):
        raise DeskError(422, pictures.UNREAD) from None
    return pictures.light(data, pictures.PREVIEW)


def day_words(day: date) -> str:
    return f"{day.day} {_MONTHS[day.month - 1]}"


class Counter:
    """Offers and names of one workspace's leads, for one person."""

    def __init__(self, desk: LeadDesk) -> None:
        self.desk = desk

    @property
    def today(self) -> date:
        return self.desk.now.astimezone(IST).date()

    async def _lead(self, lead_id: UUID, *, lock: bool = True) -> Lead:
        if lock:  # with all that were merged into it, in the order a payment takes them in
            await self.desk.hold([lead_id, *await self.desk.joined(lead_id)])
        lead = await self.desk._lead(lead_id, lock=lock)
        mine = lead.owner_person_id == self.desk.viewer.person_id
        if not can(self.desk.viewer.role, "leads.work") or not (
            self.desk.viewer.can_manage or mine
        ):
            raise DeskError(403, "Only the lead's owner or a manager can make an offer.")
        return lead

    async def _homes(self, lead: Lead, *, lock: bool = False) -> list[Lead]:
        """The lead, and those merged into it: what they got before stays theirs."""
        joined = await self.desk.joined(lead.id)
        if not joined:
            return [lead]
        query = select(Lead).where(Lead.id.in_(joined)).order_by(Lead.id)
        if lock:
            query = query.with_for_update().execution_options(populate_existing=True)
        return [lead, *await self.desk.db.scalars(query)]

    async def _sales(self, lead: Lead) -> LeadSales:
        _, config = await self.desk.settings()
        found = await self.desk._sales(lead, config)
        return found or LeadSales(products=False, pay=False)

    async def _product(self, product_id: str) -> tuple[Mapping[str, Any], Product]:
        _, config = await self.desk.settings()
        product = Shelf._of(catalogue.read(config), product_id)
        if not product.selling:
            raise DeskError(409, f"“{product.name}” isn't offered now.")
        return config, product

    @staticmethod
    def _write(lead: Lead, key: str, kept: Sequence[Mapping[str, Any]]) -> None:
        payload = {name: value for name, value in (lead.payload or {}).items() if name != key}
        lead.payload = {**payload, **({key: list(kept)} if kept else {})}

    # ----- a name on a picture ---------------------------------------------------------------

    async def add_name(
        self, lead_id: UUID, command: NewName, picture: bytes, store: files.MediaStore
    ) -> LeadSales:
        """``picture``: as it stood on the screen, already ``pictures.light``."""
        lead = await self._lead(lead_id)
        kept = offers.names(lead.payload)
        name_id = command.command_id.hex[:12]
        if any(one["id"] == name_id for one in kept):
            return await self._sales(lead)
        _, product = await self._product(command.product_id)
        cover = next(
            (one for one in product.covers if one.on and one.cover_id == command.cover_id), None
        )
        if cover is None:
            raise DeskError(409, "This picture isn't used any more. Pick it again.")
        if command.text is None and not command.buyer_agreed:
            raise DeskError(422, "Ask the buyer before you use their logo.")
        used = {one.get("name_id") for one in offers.kept(lead.payload)}
        if sum(one["id"] not in used for one in kept) >= offers.MOST_NAMES:
            raise DeskError(409, "Many are saved here already. Take one away first.")
        row = await pictures.stored(self.desk, store, data=picture, name="Preview")
        made = {
            "id": name_id,
            "product_id": product.id,
            "product": product.name,
            "label": cover.label,
            "text": command.text,
            "pic": str(row),
            "at": self.desk.now.isoformat(),
            "by": str(self.desk.viewer.person_id),
            "by_name": self.desk.viewer.name,
            **({"agreed": True} if command.text is None else {}),
        }
        self._write(lead, offers.NAMES, [*kept, made])
        await self.desk.db.flush()
        return await self._sales(lead)

    async def drop_name(self, lead_id: UUID, name_id: str) -> LeadSales:
        lead = await self._lead(lead_id)
        homes = await self._homes(lead, lock=True)
        if any(
            one.get("name_id") == name_id for home in homes for one in offers.kept(home.payload)
        ):
            raise DeskError(409, "An offer shows this one, so it stays.")
        for home in homes:
            kept = offers.names(home.payload)
            gone = [one for one in kept if one["id"] == name_id]
            if gone:
                self._write(home, offers.NAMES, [one for one in kept if one["id"] != name_id])
                await pictures.forget(self.desk.db, self.desk.tenant_id, gone)
        await self.desk.db.flush()
        return await self._sales(lead)

    async def picture_of(self, lead_id: UUID, name_id: str) -> UUID:
        """Its picture, for who may see the lead."""
        lead = await self.desk._lead(lead_id)
        for home in await self._homes(lead):
            for one in offers.names(home.payload):
                if one["id"] == name_id and (found := wants.uuid(one.get("pic"))):
                    return found
        raise DeskError(404, "This picture isn't here any more.")

    # ----- an offer --------------------------------------------------------------------------

    async def _ready(
        self, lead: Lead, command: NewOffer
    ) -> tuple[Mapping[str, Any], Product, AskedOffer]:
        """What the offer would say; refused where it can't be made as it is asked."""
        if len(offers.kept(lead.payload)) >= offers.MOST_OFFERS:
            raise DeskError(409, "This lead has too many offers to add another.")
        config, product = await self._product(command.product_id)
        if command.version_id and product.version(command.version_id) is None:
            raise DeskError(409, "Somebody changed this product just now. Look at it again.")
        each = self._priced(product, command)
        total = each * command.pieces
        if command.name_id is not None and not any(
            one["id"] == command.name_id and one.get("product_id") == product.id
            for home in await self._homes(lead)
            for one in offers.names(home.payload)
        ):
            raise DeskError(409, "The picture with their name isn't here any more.")
        first = offers.pay_first(total, product.first)
        return config, product, AskedOffer(each=each, total=total, first=first)

    async def look(self, lead_id: UUID, command: NewOffer) -> AskedOffer:
        """The offer as it would be, with nothing made yet."""
        _, _, asked = await self._ready(await self._lead(lead_id, lock=False), command)
        return asked

    async def make(self, lead_id: UUID, command: NewOffer) -> MadeOffer:
        lead = await self._lead(lead_id)
        kept = offers.kept(lead.payload)
        offer_id = command.command_id.hex[:12]
        if any(one["id"] == offer_id for one in kept):
            return MadeOffer(offer_id=offer_id, sales=await self._sales(lead))
        config, product, asked = await self._ready(lead, command)
        version = product.version(command.version_id)
        company = await self.desk.db.scalar(
            select(Tenant.name).where(Tenant.id == self.desk.tenant_id)
        )
        made: dict[str, Any] = {
            "id": offer_id,
            "product_id": product.id,
            "product": product.name,
            "version_id": version.id if version else None,
            "version": version.name if version else None,
            "language": command.language,
            "languages": list(product.languages),
            "buyer": command.buyer,
            "company": str(company or ""),
            "pieces": command.pieces,
            **asked.model_dump(),
            "includes": product.includes or product.words,
            "last_order": product.last_order.isoformat() if product.last_order else None,
            "delivery": product.delivery.isoformat() if product.delivery else None,
            "until": command.until.isoformat(),
            "name_id": command.name_id,
            "made_at": self.desk.now.isoformat(),
            "by": str(self.desk.viewer.person_id),
            "by_name": self.desk.viewer.name,
            **self._pay(lead, config, command.link_id, asked.first or asked.total),
        }
        self._write(
            lead, offers.OFFERS, [*kept, {key: one for key, one in made.items() if one is not None}]
        )
        await self.desk.db.flush()
        return MadeOffer(offer_id=offer_id, sales=await self._sales(lead))

    def _priced(self, product: Product, command: NewOffer) -> int:
        """What one piece costs by the company's list; refused where the order can't be."""
        if product.least and command.pieces < product.least:
            raise DeskError(422, f"The smallest order is {product.least:,}.")
        if product.last_order and self.today > product.last_order:
            raise DeskError(409, f"Orders ended on {day_words(product.last_order)}.")
        last = min(product.last_order or date.max, self.today + timedelta(days=LONGEST))
        if not self.today <= command.until <= last:
            raise DeskError(422, f"Pick a last day from today to {day_words(last)}.")
        if command.language and command.language not in product.languages:
            raise DeskError(409, "Somebody changed this product just now. Look at it again.")
        each = product.each(command.pieces, command.version_id)
        if each is None:
            raise DeskError(409, f"“{product.name}” has no price yet.")
        if each * command.pieces > DEAL_AMOUNT_MAX:
            raise DeskError(422, "That is more than one lead can be worth here.")
        return each

    @staticmethod
    def _pay(
        lead: Lead, config: Mapping[str, Any], link_id: str | None, amount: int
    ) -> dict[str, Any]:
        if link_id is not None:
            link = next((one for one in wants.links(lead.payload) if one["id"] == link_id), None)
            taken = offers.paid_by(lead.payload, link_id) is not None
            if link is None or taken or link.get("state") != "open" or link["amount"] != amount:
                raise DeskError(409, "The payment link is for another amount. Make it again.")
            return {"pay_url": str(link["url"]), "link_id": link_id}
        setup = money.read(config)
        return {"upi": setup.upi, "payee": setup.payee} if setup.upi and setup.payee else {}

    async def _find(
        self, lead: Lead, offer_id: str, *, lock: bool = False
    ) -> tuple[Lead, dict[str, Any], OfferView]:
        for home in await self._homes(lead, lock=lock):
            for one in offers.kept(home.payload):
                if one["id"] == offer_id and (read := offers.view(one, self.today)):
                    return home, one, read
        raise DeskError(404, GONE)

    async def may_send(self, lead_id: UUID, offer_id: str) -> None:
        """Asked before a file of it leaves."""
        _, _, read = await self._find(await self._lead(lead_id, lock=False), offer_id)
        if read.ended:
            raise DeskError(409, f"This offer ended on {day_words(read.until)}. Make a new one.")

    async def sent(self, lead_id: UUID, offer_id: str, command_id: UUID) -> OfferSent:
        """It went out. The first time only: a line of history, what the lead wants, its stage."""
        lead = await self._lead(lead_id)
        home, one, read = await self._find(lead, offer_id, lock=True)
        if one.get("sent_at"):
            return OfferSent(sales=await self._sales(lead))
        if read.ended:
            raise DeskError(409, f"This offer ended on {day_words(read.until)}. Make a new one.")
        now = self.desk.now.isoformat()
        self._write(
            home,
            offers.OFFERS,
            [
                {**each, "sent_at": now} if each["id"] == offer_id else each
                for each in offers.kept(home.payload)
            ],
        )
        await self._wanted(lead, one, read, command_id)
        stage = await self._to_stage(lead, uuid5(command_id, "stage"))
        await self.desk.db.flush()
        return OfferSent(sales=await self._sales(lead), stage=stage)

    async def _wanted(
        self, lead: Lead, one: Mapping[str, Any], read: OfferView, command_id: UUID
    ) -> None:
        shelf = Shelf(self.desk)
        products = await shelf.all()
        given = WantIn(
            product_id=read.product_id,
            version_id=one.get("version_id"),
            pieces=read.pieces,
            each=read.each,
        )
        try:
            shelf.put(
                lead,
                products,
                shelf._offer(lead, products, given),
                command_id=command_id,
                did="offered",
            )
        except DeskError:
            # The product, or a version of it, is gone since: what went out is still said.
            words = f"{read.product} × {read.pieces:,}" if read.pieces > 1 else read.product
            data = line.stored("offered", words=words, amount=read.total)
            data[PRICE] = {"said": "quoted", "amount": read.total}
            lead.revision += 1
            lead.updated_at = self.desk.now
            self.desk._event(
                lead, "edited", data, actor=self.desk.viewer.person_id, command_id=command_id
            )

    async def _to_stage(self, lead: Lead, command_id: UUID) -> str | None:
        desk = self.desk
        if lead.stage in CLOSED_STAGES:
            return None
        journey = await desk._labels(journeys.pipeline_of(lead))
        target = offer_stage(journey)
        now = journey.resolve(lead.stage, lead.step)
        if target is None or (now is not None and not _further(journey, now, target)):
            return None
        if await meetings.open_meeting(desk.db, desk.tenant_id, lead.id) is not None:
            return None  # A booked meeting still stands: its stage says so.
        ahead = lead.next_action_at
        # Where the company's own list doesn't let it go there from here, it stays.
        with suppress(DeskError):
            desk.to_stage(
                lead,
                journey,
                target,
                note=None,
                command_id=command_id,
                via="offer",
                next_action_at=ahead if ahead is not None and ahead > desk.now else None,
            )
            return target.label
        return None


def offer_stage(journey: journeys.Journey) -> journeys.Stage | None:
    """The company's own stage for an offer that was sent; None: it has none."""
    open_ = [
        one for one in journey.live if not one.hidden and one.kind in ("follow_up", "interested")
    ]
    said: tuple[Callable[[journeys.Stage], bool], ...] = (
        lambda one: one.milestone == "proposal",
        lambda one: bool(_OFFER.search(one.label) and _SENT.search(one.label)),
    )
    return next((one for fits in said for one in open_ if fits(one)), None)


def _further(journey: journeys.Journey, now: journeys.Stage, target: journeys.Stage) -> bool:
    """Whether the offer's stage is ahead of where the lead stands, in the company's order."""
    order = [one.key for one in journey.funnel()]
    if now.key not in order or target.key not in order:
        return now.key != target.key
    return order.index(now.key) < order.index(target.key)
