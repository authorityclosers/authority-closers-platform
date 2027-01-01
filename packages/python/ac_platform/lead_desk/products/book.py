"""A company's products: the page, one product, a list brought in, what a lead wants.

``catalogue`` says how they are kept, ``sheet`` and ``site`` read a list. Owners, admins and
managers change products; everyone who works here sees them; a seller says what his own lead
wants. Nothing is deleted: a product rests or is taken out, and comes back."""

from __future__ import annotations

import hashlib
import json
import re
from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from dataclasses import replace
from datetime import date, timedelta
from typing import Annotated, Any, Final, Literal
from uuid import UUID, uuid4

from pydantic import AfterValidator, Field
from sqlalchemy import func, select

from ac_platform.lead_desk import revenue
from ac_platform.lead_desk.contracts import (
    DEAL_AMOUNT_MAX,
    Command,
    LeadSales,
    Model,
    WantView,
)
from ac_platform.lead_desk.enquiry_dates import IST
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.models import Lead, LeadDeskSettings, LeadWhatsAppMedia
from ac_platform.lead_desk.price_talk import PRICE
from ac_platform.lead_desk.products import catalogue, line, pictures, sheet, wants
from ac_platform.lead_desk.products.catalogue import (
    LINES_MAX,
    PIECES_MAX,
    PRICE_MAX,
    STOCK_MAX,
    VERSIONS_MAX,
    Line,
    Product,
    Version,
)
from ac_platform.lead_desk.products.cover import MOST as MOST_COVERS
from ac_platform.lead_desk.products.cover import Cover, CoverIn
from ac_platform.lead_desk.store import LeadDesk, interest_key
from ac_platform.lead_desk.vocabulary import CLOSED_STAGES
from ac_platform.tenancy.roles import can

GONE: Final = "This product isn't here any more."
CHANGED: Final = "Somebody changed this product just now. Look at it again."


def _one_line(value: str) -> str:
    return catalogue.line(re.sub(r"[\x00-\x1f\x7f]+", " ", value))


def _link(value: str) -> str:
    said = _one_line(value)
    if not said:
        return ""
    whole = said if "://" in said else f"https://{said}"
    if not re.fullmatch(r"https?://[^\s/?#@]+\.[^\s/?#@]{2,}(?:[/?#]\S*)?", whole):
        raise ValueError("That isn't a web address. Paste the whole link.")
    return whole


Said = Annotated[str, AfterValidator(_one_line)]
Link = Annotated[str, AfterValidator(_link)]
Price = Annotated[int, Field(ge=1, le=PRICE_MAX, strict=True)]
Pieces = Annotated[int, Field(ge=1, le=PIECES_MAX, strict=True)]
Stock = Annotated[int, Field(ge=0, le=STOCK_MAX, strict=True)]
ProductId = Annotated[str, Field(pattern=r"^[0-9a-f]{12}$")]


# ----- what the page sends ---------------------------------------------------------------


class LineIn(Command):
    start: Pieces = Field(alias="from")
    price: Price


class VersionIn(Command):
    version_id: str | None = Field(default=None, max_length=12)
    name: Said = Field(min_length=1, max_length=catalogue.VERSION_LIMIT)
    price: Price | None = None
    stock: Stock | None = None


class _Parts(Command):
    """What a product may say of itself; a part that isn't sent stays as it is."""

    prices: list[LineIn] | None = Field(default=None, max_length=LINES_MAX)
    versions: list[VersionIn] | None = Field(default=None, max_length=VERSIONS_MAX)
    stock: Stock | None = None
    link: Link | None = Field(default=None, max_length=catalogue.LINK_LIMIT)
    code: Said | None = Field(default=None, max_length=catalogue.CODE_LIMIT)
    group: Said | None = Field(default=None, max_length=catalogue.GROUP_LIMIT)
    words: str | None = Field(default=None, max_length=catalogue.WORDS_LIMIT)
    resting: bool | None = None
    usual: bool | None = None


class _ForOffers(_Parts):
    """What an offer of it says; a list from a file says nothing of it."""

    languages: list[Said] | None = Field(default=None, max_length=catalogue.LANGUAGES_MAX)
    last_order: date | None = None
    delivery: date | None = None
    least: Pieces | None = None
    first: int | None = Field(default=None, ge=1, le=99, strict=True)
    includes: str | None = Field(default=None, max_length=catalogue.INCLUDES_LIMIT)


class NewProduct(_ForOffers):
    command_id: UUID
    name: Said = Field(min_length=1, max_length=catalogue.NAME_LIMIT)


class ChangeProduct(_ForOffers):
    name: Said | None = Field(default=None, min_length=1, max_length=catalogue.NAME_LIMIT)
    out: bool | None = None
    no_picture: bool = False
    # What stood on their screen (``ProductView.mark``).
    mark: str | None = Field(default=None, max_length=64)


class RowIn(_Parts):
    """One row of a list that was looked at, as it comes in."""

    name: Said = Field(min_length=1, max_length=catalogue.NAME_LIMIT)
    picture: Link | None = Field(default=None, max_length=catalogue.LINK_LIMIT)


class TakeList(Command):
    command_id: UUID
    rows: list[RowIn] = Field(min_length=1, max_length=catalogue.MOST)


class WantIn(Command):
    product_id: ProductId
    version_id: str | None = Field(default=None, max_length=12)
    pieces: Pieces = 1
    # The price of one piece for this lead, where it isn't the list's.
    each: Price | None = None


class LeadWants(Command):
    command_id: UUID
    wants: list[WantIn] = Field(max_length=wants.MOST_WANTS)


# ----- what the page gets ----------------------------------------------------------------


class LineView(Model):
    start: int = Field(serialization_alias="from")
    price: int


class VersionView(Model):
    version_id: str
    name: str
    price: int | None = None
    stock: int | None = None


class ProductView(Model):
    product_id: str
    name: str
    prices: tuple[LineView, ...]
    versions: tuple[VersionView, ...]
    stock: int | None
    # All versions together where they are counted.
    left: int | None
    resting: bool
    out: bool
    picture: UUID | None
    link: str
    code: str
    group: str
    words: str
    usual: bool
    mark: str
    languages: tuple[str, ...] = ()
    last_order: date | None = None
    delivery: date | None = None
    least: int | None = None
    first: int | None = None
    includes: str = ""
    # Its pictures for a buyer's name; a seller sees those that are on.
    covers: tuple[Cover, ...] = ()
    # In the days of the page: leads that want it, sales, and what those brought.
    asked: int = 0
    won: int = 0
    money: int = 0


class ProductsPage(Model):
    products: tuple[ProductView, ...]
    can_change: bool
    days: int
    # The company's price list while no product carries it: the first product waits for a name.
    price_list: tuple[LineView, ...] = ()
    most: int = catalogue.MOST
    # Where sellers earn of the profit: the owner writes costs here, a seller sees what a piece
    # earns. Neither is in this answer.
    commission: Literal["cost", "earn"] | None = None


class FoundRow(Model):
    """One product of a list, as it would come in."""

    name: str
    prices: tuple[LineView, ...]
    versions: tuple[VersionView, ...]
    stock: int | None
    link: str
    code: str
    group: str
    words: str
    picture: str
    resting: bool
    rounded: bool
    at: tuple[int, ...]
    fate: Literal["new", "changed", "same"]
    # What it costs today where the list says something else.
    was: int | None = None


class LeftRow(Model):
    at: int
    said: str
    fault: str


class ColumnView(Model):
    name: str
    header: str


class FoundList(Model):
    rows: tuple[FoundRow, ...]
    left: tuple[LeftRow, ...] = ()
    columns: tuple[ColumnView, ...] = ()
    headers: tuple[str, ...] = ()
    pieces: tuple[int, ...] = ()
    tabs: tuple[str, ...] = ()
    tab: str | None = None
    # A website: its name and how it was read.
    host: str | None = None
    by: str | None = None
    room: int = 0


class PictureToGet(Model):
    product_id: str
    url: str


class Taken(Model):
    batch: str
    added: int
    changed: int
    same: int
    pictures: tuple[PictureToGet, ...]
    page: ProductsPage


# ----- the work --------------------------------------------------------------------------


def _lines(sent: Sequence[LineIn]) -> tuple[Line, ...]:
    found = {one.start: one.price for one in sent}
    if len(found) < len(sent):
        raise DeskError(422, "Two prices start at the same number of pieces.")
    return tuple(Line(start, found[start]) for start in sorted(found))


def _versions(sent: Sequence[VersionIn], before: Sequence[Version]) -> tuple[Version, ...]:
    known = {one.id: one for one in before}
    by_name = {catalogue.same(one.name): one.id for one in before}
    found: list[Version] = []
    for one in sent:
        version_id = (
            one.version_id
            if one.version_id in known
            else by_name.get(catalogue.same(one.name)) or uuid4().hex[:8]
        )
        found.append(Version(version_id, one.name, one.price, one.stock))
    if len({catalogue.same(one.name) for one in found}) < len(found):
        raise DeskError(422, "Two versions have the same name.")
    return tuple(found)


def mark(one: Product) -> str:
    return hashlib.sha256(repr(replace(one, batch=None)).encode()).hexdigest()[:16]


def _line_views(prices: Sequence[Line]) -> tuple[LineView, ...]:
    return tuple(LineView(start=one.start, price=one.price) for one in prices)


def _version_views(versions: Sequence[Version]) -> tuple[VersionView, ...]:
    return tuple(
        VersionView(version_id=one.id, name=one.name, price=one.price, stock=one.stock)
        for one in versions
    )


class Counts:
    """In how many leads each product stands, and what its sales brought."""

    def __init__(self) -> None:
        self.asked: dict[str, int] = defaultdict(int)
        self.won: dict[str, int] = defaultdict(int)
        self.money: dict[str, int] = defaultdict(int)


class Shelf:
    """The products of one workspace, for one person."""

    def __init__(self, desk: LeadDesk) -> None:
        self.desk = desk

    async def all(self) -> tuple[Product, ...]:
        _, config = await self.desk.settings()
        return catalogue.read(config)

    async def page(
        self, days: int = 90, *, config: Mapping[str, Any] | None = None
    ) -> ProductsPage:
        if config is None:
            _, config = await self.desk.settings()
        from ac_platform.lead_desk.money import commission

        products = catalogue.read(config)
        viewer, today = self.desk.viewer, self.desk.now.astimezone(IST).date()
        counts = await self._counts(products, days)
        manage = self.desk.viewer.can_manage
        return ProductsPage(
            products=tuple(
                self._view(one, counts, manage) for one in products if one.live or manage
            ),
            can_change=manage,
            days=days,
            price_list=()
            if any(one.live for one in products)
            else _line_views(catalogue.usual_lines(config)),
            commission=commission.door(config, viewer.role, viewer.person_id, today),
        )

    @staticmethod
    def _view(one: Product, counts: Counts, manage: bool) -> ProductView:
        return ProductView(
            product_id=one.id,
            name=one.name,
            prices=_line_views(one.prices),
            versions=_version_views(one.versions),
            stock=one.stock,
            left=one.left,
            resting=one.resting,
            out=not one.live,
            picture=one.picture,
            link=one.link,
            code=one.code,
            group=one.group,
            words=one.words,
            usual=one.usual,
            mark=mark(one),
            languages=one.languages,
            last_order=one.last_order,
            delivery=one.delivery,
            least=one.least,
            first=one.first,
            includes=one.includes,
            covers=tuple(each for each in one.covers if each.on or manage),
            asked=counts.asked[one.id],
            won=counts.won[one.id],
            money=counts.money[one.id],
        )

    async def _counts(self, products: Sequence[Product], days: int) -> Counts:
        """Leads that came in these days and want a product, by what a person put on them, else
        by the product their form or their file named; and what the sales of these days brought."""
        out = Counts()
        if not products:
            return out
        desk = self.desk
        since = desk.now - timedelta(days=days)
        named = _namer(products)
        wanted = Lead.payload[wants.WANTS]
        rows = await desk.db.execute(
            select(
                interest_key(Lead.interest).label("about"),
                wanted.as_string().label("wanted"),
                func.count(),
            )
            .where(
                desk._visible(),
                Lead.created_at >= since,
                Lead.merged_into_id.is_(None),
                Lead.binned_at.is_(None),
                func.coalesce(Lead.interest, wanted.as_string()).is_not(None),
                *await desk.real_leads(),
            )
            .group_by("about", "wanted")
        )
        for interest, raw, count in rows.tuples():
            for product_id in named(interest, raw):
                out.asked[product_id] += count
        deals = await revenue._deals(desk, since, desk.now + timedelta(seconds=1))
        if not deals:
            return out
        sold = await desk.db.execute(
            select(Lead.id, interest_key(Lead.interest), wanted.as_string()).where(
                desk._visible(), Lead.id.in_(list(deals)), Lead.binned_at.is_(None)
            )
        )
        for lead_id, interest, raw in sold.tuples():
            shares = named(interest, raw)
            whole = sum(shares.values())
            left = deals[lead_id].amount
            for at, (product_id, share) in enumerate(shares.items(), 1):
                part = left if at == len(shares) else deals[lead_id].amount * share // whole
                left -= part
                out.won[product_id] += 1
                out.money[product_id] += part
        return out

    # ----- one product ---------------------------------------------------------------------

    async def _write(
        self, row: LeadDeskSettings, products: Sequence[Product], days: int = 90
    ) -> ProductsPage:
        row.config = catalogue.written(row.config or {}, products)
        row.updated_at = self.desk.now
        await self.desk.db.flush()
        return await self.page(days, config=row.config)

    async def add(self, command: NewProduct) -> ProductsPage:
        """A product by hand. The same request twice adds one."""
        row = await self.desk.settings_for_edit()
        config = row.config or {}
        products = catalogue.read(config)
        product_id = command.command_id.hex[:12]
        if any(one.id == product_id for one in products):
            return await self.page(config=config)
        self._free(products, command.name, None)
        fresh = self._with(Product(id=product_id, name=command.name), command)
        fresh = _usual_by_itself(fresh, products, config)
        return await self._write(row, _one_usual((fresh, *products), fresh))

    @staticmethod
    def _free(products: Sequence[Product], name: str, product_id: str | None) -> None:
        other = catalogue.find((one for one in products if one.id != product_id), name)
        if other is not None and other.live:
            raise DeskError(409, f"You have “{other.name}” already.")
        if other is not None:
            raise DeskError(409, f"“{other.name}” was taken out. Bring it back instead.")

    @staticmethod
    def _with(one: Product, sent: _Parts) -> Product:
        """A product with the parts that were sent; a part sent as null is emptied."""
        said = sent.model_fields_set
        if "prices" in said:
            one = replace(one, prices=_lines(sent.prices or ()))
        if "versions" in said:
            one = replace(one, versions=_versions(sent.versions or (), one.versions))
        if "stock" in said:
            one = replace(one, stock=sent.stock)
        if "link" in said:
            one = replace(one, link=sent.link or "")
        if "code" in said:
            one = replace(one, code=sent.code or "")
        if "group" in said:
            one = replace(one, group=sent.group or "")
        if "words" in said:
            one = replace(one, words=catalogue.text(sent.words))
        if sent.resting is not None:
            one = replace(one, resting=sent.resting)
        if sent.usual is not None:
            one = replace(one, usual=sent.usual)
        if not isinstance(sent, _ForOffers):
            return one
        if "languages" in said:
            spoken = {catalogue.same(each): each for each in sent.languages or () if each}
            if any(len(each) > catalogue.LANGUAGE_LIMIT for each in spoken.values()):
                raise DeskError(422, "Write each language in a word or two.")
            one = replace(one, languages=tuple(spoken.values()))
        for name in ("last_order", "delivery", "least", "first"):
            if name in said:
                one = replace(one, **{name: getattr(sent, name)})
        if "includes" in said:
            one = replace(one, includes=catalogue.text(sent.includes))
        return one

    async def change(self, product_id: str, command: ChangeProduct) -> ProductsPage:
        row = await self.desk.settings_for_edit()
        products = catalogue.read(row.config or {})
        one = self._of(products, product_id)
        if command.mark is not None and command.mark != mark(one):
            raise DeskError(409, CHANGED)
        changed = self._with(one, command)
        if command.name is not None and command.name != one.name:
            self._free(products, command.name, product_id)
            changed = replace(changed, name=command.name)
        if command.no_picture:
            changed = replace(changed, picture=None)
        if command.out is not None:
            when = self.desk.now.isoformat()
            changed = replace(changed, out=(one.out or when) if command.out else None)
        if not changed.live:
            changed = replace(changed, usual=False)
        after = [changed if other.id == product_id else other for other in products]
        return await self._write(row, _one_usual(after, changed))

    @staticmethod
    def _of(products: Sequence[Product], product_id: str) -> Product:
        found = next((one for one in products if one.id == product_id), None)
        if found is None:
            raise DeskError(404, GONE)
        return found

    async def set_picture(self, product_id: str, keep: Callable[[str], Any]) -> ProductsPage:
        """A new picture; ``keep`` puts it away and says its id. The one before stays kept."""
        row = await self.desk.settings_for_edit()
        products = catalogue.read(row.config or {})
        one = self._of(products, product_id)
        changed = replace(one, picture=await keep(one.name))
        return await self._write(
            row, [changed if other.id == product_id else other for other in products]
        )

    async def picture(self, media_id: UUID) -> LeadWhatsAppMedia:
        """A product's picture, for anyone who works here: only one that is a product's."""
        manage = self.desk.viewer.can_manage
        if not any(
            one.picture == media_id
            or any(each.picture == media_id and (each.on or manage) for each in one.covers)
            for one in await self.all()
        ):
            raise DeskError(404, "This picture isn't here any more.")
        return await pictures.one(self.desk, media_id)

    # ----- its pictures for a buyer's name ---------------------------------------------------

    async def put_cover(self, product_id: str, cover_id: str, sent: CoverIn) -> ProductsPage:
        """One of them, new or changed, whole each time."""
        row = await self.desk.settings_for_edit()
        products = catalogue.read(row.config or {})
        one = self._of(products, product_id)
        await pictures.one(self.desk, sent.picture)
        cover = Cover(cover_id=cover_id, **sent.model_dump())
        known = any(each.cover_id == cover_id for each in one.covers)
        if not known and len(one.covers) >= MOST_COVERS:
            raise DeskError(409, f"A product has at most {MOST_COVERS} of these.")
        covers = (
            tuple(cover if each.cover_id == cover_id else each for each in one.covers)
            if known
            else (*one.covers, cover)
        )
        return await self._covers(row, products, one, covers)

    async def drop_cover(self, product_id: str, cover_id: str) -> ProductsPage:
        """Taken away; what was made with it before stays on its leads."""
        row = await self.desk.settings_for_edit()
        products = catalogue.read(row.config or {})
        one = self._of(products, product_id)
        return await self._covers(
            row, products, one, tuple(each for each in one.covers if each.cover_id != cover_id)
        )

    async def _covers(
        self,
        row: LeadDeskSettings,
        products: Sequence[Product],
        one: Product,
        covers: tuple[Cover, ...],
    ) -> ProductsPage:
        changed = replace(one, covers=covers)
        return await self._write(
            row, [changed if other.id == one.id else other for other in products]
        )

    # ----- a list ----------------------------------------------------------------------------

    async def looked(self, rows: Sequence[sheet.Row], **more: Any) -> FoundList:
        """What a list would bring; nothing is changed."""
        self.desk._require_manager()
        products = await self.all()
        found = []
        for each in rows:
            one = sheet.settled(each)
            before = catalogue.find(products, one.name, one.code)
            fate: Literal["new", "changed", "same"] = "new"
            was = None
            if before is not None:
                fate = "same" if _merged(before, one) == before else "changed"
                price = before.each(1)
                now = one.prices[0].price if one.prices else None
                was = price if now is not None and price != now else None
            found.append(
                FoundRow(
                    name=one.name,
                    prices=_line_views(one.prices),
                    versions=_version_views(one.versions),
                    stock=one.stock,
                    link=one.link,
                    code=one.code,
                    group=one.group,
                    words=one.words,
                    picture=one.picture,
                    resting=one.resting,
                    rounded=one.rounded,
                    at=one.at[:20],
                    fate=fate,
                    was=was,
                )
            )
        return FoundList(
            rows=tuple(found),
            room=max(0, catalogue.MOST - sum(one.live for one in products)),
            **more,
        )

    async def take(self, command: TakeList) -> Taken:
        """A list that was looked at comes in: new ones are added, known ones get what the list
        says of them. What a person wrote on a product and the list doesn't say stays."""
        row = await self.desk.settings_for_edit()
        config = row.config or {}
        products = list(catalogue.read(config))
        batch = command.command_id.hex[:12]
        again = [one for one in products if one.batch == batch]
        added = changed = same = 0
        pictures: list[PictureToGet] = []
        fresh: list[Product] = []
        for sent in command.rows:
            one = _row_of(sent)
            known = catalogue.find(products, one.name, one.code)
            if known is None:
                if catalogue.find(fresh, one.name, one.code) is not None:
                    continue
                product = _merged(
                    Product(id=uuid4().hex[:12], name=one.name, batch=batch, resting=one.resting),
                    one,
                )
                fresh.append(product)
                added += 1
            else:
                product = _merged(known, one)
                same += product == known
                changed += product != known
                products[products.index(known)] = product
            if one.picture and product.picture is None:
                pictures.append(PictureToGet(product_id=product.id, url=one.picture))
        if again:  # the same request once more: say what it did
            added, changed = len(again), 0
        elif not products and fresh:
            fresh[0] = _usual_by_itself(fresh[0], (), config) if len(fresh) == 1 else fresh[0]
        page = await self._write(row, [*fresh, *products])
        return Taken(
            batch=batch,
            added=added,
            changed=changed,
            same=same,
            pictures=tuple(pictures),
            page=page,
        )

    async def undo(self, batch: str) -> ProductsPage:
        """The products a list added are taken out of sight again; they can come back."""
        row = await self.desk.settings_for_edit()
        when = self.desk.now.isoformat()
        products = [
            replace(one, out=when, usual=False) if one.batch == batch and one.live else one
            for one in catalogue.read(row.config or {})
        ]
        return await self._write(row, products)

    # ----- a lead ----------------------------------------------------------------------------

    async def want(self, lead_id: UUID, command: LeadWants) -> LeadSales:
        """What a lead wants, the whole list each time; an empty one takes it off."""
        desk = self.desk
        seen = await desk._command_seen(command.command_id)
        if seen is not None and seen.lead_id != lead_id:
            raise DeskError(409, "That request was already used for another lead.")
        lead = await desk._lead(lead_id, lock=True)
        _, config = await desk.settings()
        if seen is None:
            mine = lead.owner_person_id == desk.viewer.person_id
            if not can(desk.viewer.role, "leads.work") or not (desk.viewer.can_manage or mine):
                raise DeskError(403, "Only the lead's owner or a manager can change this.")
            self.put(lead, catalogue.read(config), command.wants, command_id=command.command_id)
            await desk.db.flush()
        found = await desk._sales(lead, config)
        return found or LeadSales(products=False, pay=False)

    async def offered(self, lead_id: UUID, one: WantIn, *, command_id: UUID) -> None:
        """An offer went out: the product is what the lead wants now, at that price, and the
        whole of it is the price we quoted."""
        if await self.desk._command_seen(command_id) is not None:
            return
        lead = await self.desk._lead(lead_id, lock=True)
        products = await self.all()
        self.put(
            lead, products, self._offer(lead, products, one), command_id=command_id, did="offered"
        )

    async def may_offer(self, lead_id: UUID, one: WantIn) -> None:
        """All that ``offered`` would refuse, asked before the message leaves."""
        lead = await self.desk._lead(lead_id)
        products = await self.all()
        self._planned(products, self._offer(lead, products, one))

    @staticmethod
    def _offer(lead: Lead, products: Sequence[Product], one: WantIn) -> list[WantIn]:
        """What is offered first, then what else the lead wants."""
        standing = [
            WantIn(
                product_id=str(each["product"]),
                version_id=each.get("version"),
                pieces=each["pieces"],
                each=each.get("each"),
            )
            for each in wants.kept(lead.payload)
            if catalogue.ID.fullmatch(str(each.get("product") or ""))
            and any(product.id == each["product"] for product in products)
            and (each["product"], each.get("version")) != (one.product_id, one.version_id)
        ]
        return [one, *standing][: wants.MOST_WANTS]

    def _planned(
        self, products: Sequence[Product], sent: Sequence[WantIn]
    ) -> tuple[list[dict[str, Any]], tuple[WantView, ...], int | None]:
        """What would be kept, how it reads and what it costs; refused when a part of it is gone
        or it is more than a lead can be worth."""
        kept: list[dict[str, Any]] = []
        for one in sent:
            product = self._of(products, one.product_id)
            version = product.version(one.version_id)
            if one.version_id and version is None:
                raise DeskError(409, CHANGED)
            standing = product.each(one.pieces, one.version_id)
            by_hand = one.each is not None and one.each != standing
            kept.append(
                {
                    "product": product.id,
                    "name": product.name,
                    "pieces": one.pieces,
                    **({"version": version.id, "version_name": version.name} if version else {}),
                    **({"each": one.each} if by_hand else {}),
                }
            )
        found = wants.views({wants.WANTS: kept}, products)
        amount = wants.total(found)
        if amount is not None and amount > DEAL_AMOUNT_MAX:
            raise DeskError(422, "That is more than one lead can be worth here.")
        return kept, found, amount

    def put(
        self,
        lead: Lead,
        products: Sequence[Product],
        sent: Sequence[WantIn],
        *,
        command_id: UUID | None,
        did: str = "wants",
    ) -> int | None:
        """Writes what a (locked) lead wants, with one line of its history. The lead's own
        product (``interest``) follows where it was empty or one of these; words from a form
        stay. What the whole costs goes along as what the lead may bring, while it is open.
        Returns that sum."""
        desk = self.desk
        kept, found, amount = self._planned(products, sent)
        payload = {key: value for key, value in (lead.payload or {}).items() if key != wants.WANTS}
        lead.payload = {**payload, **({wants.WANTS: kept} if kept else {})}
        known = {catalogue.same(one.name) for one in products}
        if not lead.interest or catalogue.same(lead.interest) in known:
            lead.interest = found[0].name if found else None
        lead.updated_at = desk.now
        lead.revision += 1
        # An offer's line tells of what was offered, not of all they want.
        told = found[:1] if did == "offered" else found
        quoted = wants.total(told)
        data = line.stored(did if kept else "wants_none", words=wants.said(told), amount=quoted)
        if lead.stage not in CLOSED_STAGES:
            # What a lead may bring reads this: one price list, one estimate.
            data["worth"] = {"amount": amount} if amount else {}
        if did == "offered" and quoted:
            data[PRICE] = {"said": "quoted", "amount": quoted}
        desk._event(lead, "edited", data, actor=desk.viewer.person_id, command_id=command_id)
        return amount


def _one_usual(products: Sequence[Product], just: Product) -> list[Product]:
    """One product carries the company's price list: the one that was marked last."""
    if not just.usual:
        return list(products)
    return [replace(one, usual=False) if one.id != just.id else one for one in products]


def _usual_by_itself(
    one: Product, products: Sequence[Product], config: Mapping[str, Any]
) -> Product:
    """The first product of a company with a price list is what that list was for; one that
    comes with prices by pieces while there is no such list begins it."""
    if one.usual or any(other.live for other in products):
        return one
    standing = catalogue.usual_lines(config)
    if standing and not one.prices:
        return replace(one, usual=True, prices=standing)
    if not standing and len(one.prices) > 1:
        return replace(one, usual=True)
    return one


def _row_of(sent: RowIn) -> sheet.Row:
    return sheet.Row(
        name=sent.name,
        prices=_lines(sent.prices or ()),
        versions=tuple(
            Version(one.version_id or "", one.name, one.price, one.stock)
            for one in sent.versions or ()
        ),
        code=sent.code or "",
        stock=sent.stock,
        group=sent.group or "",
        words=catalogue.text(sent.words),
        link=sent.link or "",
        picture=sent.picture or "",
        resting=sent.resting is True,
    )


def _merged(one: Product, row: sheet.Row) -> Product:
    """A product with what a list says of it."""
    versions = list(one.versions)
    for each in row.versions:
        at = next(
            (
                index
                for index, other in enumerate(versions)
                if catalogue.same(other.name) == catalogue.same(each.name)
            ),
            None,
        )
        if at is None:
            versions.append(replace(each, id=uuid4().hex[:8]))
        else:
            old = versions[at]
            versions[at] = replace(
                old,
                price=each.price if each.price is not None else old.price,
                stock=each.stock if each.stock is not None else old.stock,
            )
    prices = row.prices
    if len(prices) == 1 and len(one.prices) > 1:
        # The list knows one price; the prices by pieces a person wrote stay.
        prices = (Line(one.prices[0].start, prices[0].price), *one.prices[1:])
    return replace(
        one,
        prices=prices or one.prices,
        versions=tuple(versions[:VERSIONS_MAX]),
        stock=row.stock if row.stock is not None else one.stock,
        link=one.link or row.link,
        code=one.code or row.code,
        group=one.group or row.group,
        words=one.words or row.words,
        # A product the company lists again is sold again.
        out=None,
    )


def _namer(products: Sequence[Product]) -> Callable[[str | None, str | None], dict[str, int]]:
    """Which products a lead is about, each with its share of the sale: those a person put on
    it, else the one whose name its form or its file has."""
    by_name = sorted(
        ((catalogue.same(one.name), one.id) for one in products),
        key=lambda pair: len(pair[0]),
        reverse=True,
    )
    ids = {one.id for one in products}
    known: dict[str, dict[str, int]] = {}

    def of_interest(interest: str) -> dict[str, int]:
        if interest not in known:
            found = next(
                (
                    product_id
                    for name, product_id in by_name
                    if name == interest or f" {name} " in f" {interest} "
                ),
                None,
            )
            known[interest] = {found: 1} if found else {}
        return known[interest]

    def named(interest: str | None, raw: str | None) -> dict[str, int]:
        if raw:
            try:
                kept = json.loads(raw)
            except ValueError:
                kept = []
            shares: dict[str, int] = {}
            for one in wants.views({wants.WANTS: kept}, products):
                if one.product_id in ids:
                    assert one.product_id is not None
                    shares[one.product_id] = shares.get(one.product_id, 0) + (one.amount or 1)
            if shares:
                return shares
        return of_interest(interest) if interest else {}

    return named
