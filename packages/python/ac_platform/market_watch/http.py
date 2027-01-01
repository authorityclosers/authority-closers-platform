"""Your market's routes, private to the signed-in company (/v1/sales-xray/market-watch).

GET  /                       everything on the page; managers read, owners and admins change
PUT  /asks                   where it is, what it sells, its price, whom to look for
POST /again/{rivals|news}    look again, twice a month
POST /rivals                 a company the founder knows himself
PUT  /rivals/{id}            the price he knows, or "not this one"
POST /says                   a card of his own
PUT  /says/{id}              change a card, give it to the team, or put it away
GET  /says/for/{lead}        what a seller may say to this customer, the named company first

With it off every GET says only ``{"enabled": false}`` and every write refuses. A seller gets
no page: he meets only the cards his founder gave to the team, on his own leads.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import select

from ac_platform.ask_dipak.http import PRIVATE
from ac_platform.http.auth import AuthenticatedTransaction, require_safe_origin
from ac_platform.http.routes import RouteContext
from ac_platform.kernel.errors import DomainError
from ac_platform.lead_desk import purposes
from ac_platform.lead_desk.company_profile import told
from ac_platform.lead_desk.lead_map import gazetteer
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.lead_desk.store import DeskError, LeadDesk, Viewer
from ac_platform.market_watch import geo, rules, store
from ac_platform.tenancy.models import Membership
from ac_platform.tenancy.roles import can

Unit = Literal["once", "month", "year", "sq_ft", "person", "hour", "night"]
NAMED_DAYS = 90
MOST_NAMES = 5


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Price(Body):
    low: int = Field(gt=0, le=rules.MOST_RUPEES)
    high: int = Field(gt=0, le=rules.MOST_RUPEES)
    unit: Unit

    @model_validator(mode="after")
    def _in_order(self) -> Price:
        if self.high < self.low:
            raise ValueError("The second price is lower than the first.")
        return self


class Asks(Body):
    area: str = Field(default="", max_length=60)
    city: str = Field(min_length=2, max_length=60)
    sells: str = Field(min_length=2, max_length=120)
    price: Price | None = None
    names: list[str] = Field(default_factory=list, max_length=MOST_NAMES)


class NewRival(Body):
    name: str = Field(min_length=2, max_length=rules.NAME)
    area: str = Field(default="", max_length=60)
    price: Price | None = None


class RivalChange(Body):
    price: Price | None = None
    away: bool | None = None


class NewCard(Body):
    who: str = Field(min_length=2, max_length=rules.NAME)
    say: str = Field(min_length=2, max_length=rules.SAY)
    team: bool = False


class CardChange(Body):
    say: str | None = Field(default=None, min_length=2, max_length=rules.SAY)
    state: Literal["draft", "team", "away"] | None = None


def _spot(area: str | None, city: str | None) -> dict[str, Any] | None:
    """Where on the map: the neighbourhood when it is known, else its city and it says so."""
    known = gazetteer.area(area or "", city or "")
    if known is None:
        return None
    town, at = known
    lat, lon = at or (town.lat, town.lon)
    return {"lat": lat, "lon": lon, "exact": at is not None, "city": town.name}


def _card(one: dict[str, Any]) -> dict[str, Any]:
    return {key: one.get(key) for key in ("id", "who", "say", "by", "state", "on")}


def install_market_watch_http(app: FastAPI, ctx: RouteContext) -> None:
    settings = ctx.settings
    read = Depends(getattr(ctx.require_actor, "read_only", ctx.require_actor), scope="function")
    write = Depends(ctx.require_actor, scope="function")
    router = APIRouter(prefix="/v1/sales-xray/market-watch", tags=["sales-xray-market-watch"])

    async def role_of(
        response: Response, auth: AuthenticatedTransaction
    ) -> tuple[UUID, str | None]:
        response.headers.update(PRIVATE)
        actor = auth.resolved.actor
        if actor.tenant_id is None:
            raise HTTPException(409, "Open a workspace first.", headers=PRIVATE)
        role = await auth.database.scalar(
            select(Membership.role).where(
                Membership.tenant_id == actor.tenant_id,
                Membership.person_id == actor.person_id,
                Membership.status == "active",
                Membership.ended_at.is_(None),
            )
        )
        return actor.tenant_id, role

    async def changing(
        request: Request, response: Response, auth: AuthenticatedTransaction
    ) -> UUID:
        """The company, when this person may change its market; one change at a time."""
        tenant, role = await role_of(response, auth)
        try:
            require_safe_origin(request, settings)
        except DomainError:
            raise HTTPException(403, "Send this from Sales XRay.", headers=PRIVATE) from None
        if not await store.enabled(auth.database, tenant):
            raise HTTPException(404, "Not found.", headers=PRIVATE)
        if not can(role, "org.manage"):
            raise HTTPException(403, "Only the owner or an admin changes this.", headers=PRIVATE)
        await store.hold(auth.database, tenant)
        return tenant

    async def keep(db: Any, tenant: UUID, doc: store.Doc, head: Any, items: Any = ()) -> None:
        try:
            await store.write(db, tenant, doc, head, items)
        except store.ChangedMeanwhile:
            raise HTTPException(
                409, "This was changed at the same moment. Try again.", headers=PRIVATE
            ) from None

    async def state(auth: AuthenticatedTransaction, tenant: UUID, role: str | None) -> Any:
        db = auth.database
        if not can(role, "team.view") or not await store.enabled(db, tenant):
            return {"enabled": False}
        now = await store.now_of(db)
        asks, rivals, news, says = [
            await store.page(db, tenant, doc) for doc in ("asks", "rivals", "news", "says")
        ]
        seen = await store.history(db, tenant, now)
        heard = await store.named(db, tenant, since=now - timedelta(days=NAMED_DAYS))
        there = [one for one in rivals.items if not one.get("away")]
        stands = store.current(asks, seen, "rivals", now)
        if not stands:
            # Found for another trade or place: only what the founder said himself stays.
            there = [{**one, "at": None} for one in there if one["by"] == "you"]
        fresh = store.current(asks, seen, "news", now)
        row = await db.get(LeadDeskSettings, tenant)
        trade, branch = told.trade_of(row.config if row else {})
        words = told.own_words(row.config if row else {}) or (
            branch.label if branch else trade.name if trade else ""
        )
        city = asks.head.get("city") if asks.at else None
        return {
            "enabled": True,
            "home": _spot(asks.head.get("area"), city) if asks.at else None,
            "can_edit": can(role, "org.manage"),
            "asks": {key: asks.head.get(key) for key in ("area", "city", "sells", "price", "names")}
            if asks.at
            else None,
            # What the company set-up already knows, to say yes to.
            "suggested_sells": words,
            "rivals": [
                {
                    **{key: one.get(key) for key in ("id", "name", "area", "at", "by", "source")},
                    # What the founder knows himself goes before what a page says.
                    "price": one.get("told") or one.get("price"),
                    "named": store.heard_of(one["name"], heard),
                    "spot": _spot(one.get("area"), city),
                }
                for one in there
            ],
            "rivals_on": rivals.head.get("on") if stands else None,
            "news": news.items if fresh else [],
            "news_on": news.head.get("on") if fresh else None,
            "says": [_card(one) for one in says.items if one["state"] != "away"],
            # Heard on calls and not on the board: the founder can add them with one tap.
            "also_named": [
                {"name": name, "calls": len(calls)}
                for name, calls in heard
                if not any(rules.same_name(name, one["name"]) for one in rivals.items)
            ][:3],
            "waiting": store.due(asks, rivals, seen, now),
            "again_left": seen.again_left(now),
            "map_credit": geo.CREDIT if any(one.get("at") for one in there) else None,
        }

    async def answer(
        response: Response, auth: AuthenticatedTransaction, tenant: UUID
    ) -> dict[str, Any]:
        _, role = await role_of(response, auth)
        return dict(await state(auth, tenant, role))

    def by_founder(price: Price, day: str) -> dict[str, Any]:
        return {**price.model_dump(), "for": "", "source": {"by": "you", "seen": day}}

    @router.get("")
    async def everything(
        response: Response, auth: AuthenticatedTransaction = read
    ) -> dict[str, Any]:
        tenant, role = await role_of(response, auth)
        return dict(await state(auth, tenant, role))

    @router.put("/asks")
    async def ask(
        body: Asks, request: Request, response: Response, auth: AuthenticatedTransaction = write
    ) -> dict[str, Any]:
        tenant = await changing(request, response, auth)
        db = auth.database
        now = await store.now_of(db)
        before = await store.page(db, tenant, "asks")
        head = body.model_dump()
        head["names"] = [name for one in body.names if (name := rules.line(one, rules.NAME))]
        looked_for = ("area", "city", "sells", "names")
        moved = any(head[key] != before.head.get(key) for key in looked_for)
        head["since"] = now.isoformat() if moved else before.head["since"]
        elsewhere = any(head[key] != before.head.get(key) for key in looked_for[:3])
        head["placed"] = now.isoformat() if elsewhere else before.head["placed"]
        seen = await store.history(db, tenant, now)
        if moved and seen.last("rivals", good=True) is not None:
            # Another place or another trade is another look, and that is counted.
            await count_again(db, tenant, "rivals", seen, now, auth.resolved.actor.person_id)
        await keep(db, tenant, "asks", head)
        return await answer(response, auth, tenant)

    async def count_again(
        db: Any, tenant: UUID, kind: str, seen: store.History, now: datetime, by: UUID
    ) -> None:
        if seen.again_left(now) < 1:
            raise HTTPException(
                409, "You looked again twice this month. More from the 1st.", headers=PRIVATE
            )
        await store.note(db, tenant, store.AGAIN, {"kind": kind}, now=now, by=by)

    @router.post("/again/{kind}")
    async def again(
        kind: Literal["rivals", "news"],
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = await changing(request, response, auth)
        db = auth.database
        now = await store.now_of(db)
        asks, rivals = [await store.page(db, tenant, doc) for doc in ("asks", "rivals")]
        seen = await store.history(db, tenant, now)
        # Tapped twice, or a look is waiting anyway: one look.
        if store.due(asks, rivals, seen, now) != kind and not store.waits(seen, kind):
            await count_again(db, tenant, kind, seen, now, auth.resolved.actor.person_id)
        return await answer(response, auth, tenant)

    @router.post("/rivals")
    async def add_rival(
        body: NewRival,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = await changing(request, response, auth)
        db = auth.database
        page = await store.page(db, tenant, "rivals")
        name = rules.line(body.name, rules.NAME)
        items = [one for one in page.items if not one.get("away")]
        if any(rules.same_name(name, one["name"]) for one in items):
            raise HTTPException(409, "This company is on your board.", headers=PRIVATE)
        if len(items) >= rules.MOST_RIVALS + 8:
            raise HTTPException(409, "Your board is full. Take one off first.", headers=PRIVATE)
        day = store.today(await store.now_of(db)).isoformat()
        new = {
            "id": rules.key_of("rival", name),
            "name": name,
            "area": rules.line(body.area, 60),
            "price": None,
            "told": by_founder(body.price, day) if body.price else None,
            "source": {"by": "you", "seen": day},
            "by": "you",
        }
        rest = [one for one in page.items if not rules.same_name(name, one["name"])]
        await keep(db, tenant, "rivals", page.head, [*rest, new])
        return await answer(response, auth, tenant)

    @router.put("/rivals/{rival}")
    async def change_rival(
        rival: str,
        body: RivalChange,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = await changing(request, response, auth)
        db = auth.database
        page = await store.page(db, tenant, "rivals")
        if not any(one["id"] == rival for one in page.items):
            raise HTTPException(404, "This company isn't on your board.", headers=PRIVATE)
        day = store.today(await store.now_of(db)).isoformat()
        change: dict[str, Any] = {}
        if "price" in body.model_fields_set:
            change["told"] = by_founder(body.price, day) if body.price else None
        if body.away is not None:
            change["away"] = body.away
        items = [{**one, **change} if one["id"] == rival else one for one in page.items]
        await keep(db, tenant, "rivals", page.head, items)
        return await answer(response, auth, tenant)

    @router.post("/says")
    async def add_card(
        body: NewCard,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = await changing(request, response, auth)
        db = auth.database
        page = await store.page(db, tenant, "says")
        who = rules.line(body.who, rules.NAME)
        key = rules.key_of("rival", who)
        if len(page.items) >= 40:
            raise HTTPException(409, "Put a card away first.", headers=PRIVATE)
        new = {
            "id": key,
            "who": who,
            "say": rules.line(body.say, rules.SAY),
            "by": "you",
            "state": "team" if body.team else "draft",
            "on": store.today(await store.now_of(db)).isoformat(),
        }
        rest = [one for one in page.items if one["id"] != key]
        await keep(db, tenant, "says", page.head, [new, *rest])
        return await answer(response, auth, tenant)

    @router.put("/says/{card}")
    async def change_card(
        card: str,
        body: CardChange,
        request: Request,
        response: Response,
        auth: AuthenticatedTransaction = write,
    ) -> dict[str, Any]:
        tenant = await changing(request, response, auth)
        db = auth.database
        page = await store.page(db, tenant, "says")
        if not any(one["id"] == card for one in page.items):
            raise HTTPException(404, "This card isn't here any more.", headers=PRIVATE)
        change: dict[str, Any] = {}
        if body.say is not None:
            # The founder's words now: no look changes them again.
            change = {
                "say": rules.line(body.say, rules.SAY),
                "by": "you",
                "on": store.today(await store.now_of(db)).isoformat(),
            }
        if body.state is not None:
            change["state"] = body.state
        items = [{**one, **change} if one["id"] == card else one for one in page.items]
        await keep(db, tenant, "says", page.head, items)
        return await answer(response, auth, tenant)

    @router.get("/says/for/{lead}")
    async def say_to(
        lead: UUID, response: Response, auth: AuthenticatedTransaction = read
    ) -> dict[str, Any]:
        tenant, role = await role_of(response, auth)
        db = auth.database
        if not await store.enabled(db, tenant) or role is None:
            return {"enabled": False}
        try:
            person = auth.resolved.actor.person_id
            desk = LeadDesk(db, Viewer(person_id=person, tenant_id=tenant, role=role, name=""))
            kept = await desk._lead(lead)
        except DeskError:
            raise HTTPException(404, "This lead isn't on your desk.", headers=PRIVATE) from None
        if not purposes.buys((await desk.settings())[1], kept):
            # A supplier or a partner is sold nothing: no card, and no word on the others.
            return {"enabled": True, "sells": False, "says": []}
        cards = [
            one for one in (await store.page(db, tenant, "says")).items if one["state"] == "team"
        ]
        heard = await store.named(db, tenant, lead=lead) if cards else []
        told_of = [{**_card(one), "named": store.heard_of(one["who"], heard) > 0} for one in cards]
        return {"enabled": True, "says": sorted(told_of, key=lambda one: not one["named"])}

    app.include_router(router)
