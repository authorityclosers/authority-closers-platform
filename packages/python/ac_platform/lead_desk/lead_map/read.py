"""The places on the map with their counts, and the people in one of them.

- Whoever sees the team sees the team's leads; a seller sees his own (``LeadDesk._seen``).
- A **lead** is one still open. A **customer** is one marked won, however long ago. Lost and
  junk are on no map. Test leads never count, as everywhere.
- **Interested** is the rule of every list and report (``interest.py``): who only got a letter
  is not interested yet.
- **From ads** says which platform's ad brought the lead (``ads_board.place``), for those who
  manage leads. What an ad cost in one place is never told to us, so it is never shown.
- A lead without a city, or with one nobody can place, is counted beside the map.
"""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field
from typing import Any, Final, Literal
from uuid import UUID

from sqlalchemy import and_, func, or_, select

from ac_platform.lead_desk import ads_board
from ac_platform.lead_desk.contracts import Model
from ac_platform.lead_desk.history import worked
from ac_platform.lead_desk.lead_map import gazetteer
from ac_platform.lead_desk.models import Lead
from ac_platform.lead_desk.store import DeskError, LeadDesk, owner_names

Kind = Literal["leads", "customers", "ads"]
OPEN: Final = ("new", "not_connected", "follow_up", "interested")
PAGE: Final = 30
MOST_UNPLACED: Final = 6
CREDIT: Final = "GeoNames · OpenStreetMap contributors"
_NO_ADS: Final = ads_board.Names.of([])


class PlaceView(Model):
    key: str
    name: str
    #: The state's number in the government's directory; 0 for a place abroad.
    state: int
    country: str
    lat: float
    lon: float
    leads: int
    interested: int
    customers: int
    #: Leads and customers an ad brought; None for whoever does not manage leads.
    meta: int | None = None
    google: int | None = None


class TypedView(Model):
    typed: str
    count: int


class MapView(Model):
    scope: Literal["team", "mine"]
    leads: int
    customers: int
    #: Of those: without any city, and with one nobody can place.
    without: int
    unplaced: int
    unplaced_most: list[TypedView]
    shows_ads: bool
    places: list[PlaceView]
    credit: str = CREDIT


class DoorView(Model):
    #: Whether this person's map has anything on it: only then a row leads to it.
    places: bool


class PersonView(Model):
    lead_id: UUID
    name: str
    company: str | None
    #: As typed, when it says more than the place's own name.
    typed: str | None
    stage: str
    #: Only written to so far: they stand in Interested because of our letter.
    no_reply: bool = False
    owner_name: str | None
    ad: Literal["meta", "google"] | None = None


class PeopleView(Model):
    key: str
    name: str
    total: int
    people: list[PersonView]
    next_offset: int | None


@dataclass(slots=True)
class _Count:
    leads: int = 0
    interested: int = 0
    customers: int = 0
    ads: Counter[str] = field(default_factory=Counter)


async def _shown(desk: LeadDesk) -> list[Any]:
    """The open leads of the day's work and every customer, that this person may read."""
    return [
        desk._seen(),
        Lead.binned_at.is_(None),
        Lead.merged_into_id.is_(None),
        or_(and_(Lead.stage.in_(OPEN), worked()), Lead.stage == "won"),
        *await desk.real_leads(),
    ]


_FROM_AD: Final = or_(
    Lead.source == "meta",
    Lead.payload["google_ads"].as_string().is_not(None),
    Lead.payload["attribution"].as_string().is_not(None),
)
_AD_PARTS: Final = (
    Lead.source,
    Lead.payload["meta"].label("meta"),
    Lead.payload["google_ads"].label("google"),
    Lead.payload["attribution"].label("attribution"),
)


def _ad(row: Any) -> Literal["meta", "google"] | None:
    found = ads_board.place(
        row.source,
        meta_part=row.meta,
        google_part=row.google,
        attribution=row.attribution,
        names=_NO_ADS,
    )
    return found[0] if found else None


async def door(desk: LeadDesk) -> DoorView:
    """Whether one lead or customer this person may read stands in a place we know."""
    typed = await desk.db.scalars(
        select(Lead.city).where(*await _shown(desk), Lead.city.is_not(None)).distinct()
    )
    return DoorView(places=any(gazetteer.find(city) is not None for city in typed if city))


async def everything(desk: LeadDesk) -> MapView:
    where = await _shown(desk)
    found: dict[str, _Count] = {}
    spots: dict[str, gazetteer.Spot] = {}
    whole = _Count()
    without = 0
    odd: Counter[str] = Counter()
    counts_as = (await desk.interest()).stage()
    rows = await desk.db.execute(
        select(Lead.city, counts_as, func.count()).where(*where).group_by(Lead.city, counts_as)
    )
    for city, stage, count in rows.all():
        won = stage == "won"
        whole.customers += count if won else 0
        whole.leads += 0 if won else count
        if not city or not city.strip():
            without += count
            continue
        spot = gazetteer.find(city)
        if spot is None:
            odd[" ".join(city.split())[:60]] += count
            continue
        spots[spot.key] = spot
        one = found.setdefault(spot.key, _Count())
        one.customers += count if won else 0
        one.leads += 0 if won else count
        one.interested += count if stage == "interested" else 0
    ads = desk.viewer.can_manage
    if ads:
        brought = await desk.db.execute(
            select(Lead.city, *_AD_PARTS)
            .where(*where, Lead.city.is_not(None), _FROM_AD)
            .order_by(Lead.created_at.desc())
            .limit(ads_board.MAX_LEADS)
        )
        for row in brought.all():
            spot = gazetteer.find(row.city)
            platform = _ad(row) if spot is not None else None
            if spot is not None and platform is not None:
                found[spot.key].ads[platform] += 1
    return MapView(
        scope="team" if desk.viewer.can_see_team else "mine",
        leads=whole.leads,
        customers=whole.customers,
        without=without,
        unplaced=sum(odd.values()),
        unplaced_most=[
            TypedView(typed=typed, count=count) for typed, count in odd.most_common(MOST_UNPLACED)
        ],
        shows_ads=ads,
        places=[
            PlaceView(
                key=key,
                name=spots[key].name,
                state=spots[key].state,
                country=spots[key].country,
                lat=spots[key].lat,
                lon=spots[key].lon,
                leads=one.leads,
                interested=one.interested,
                customers=one.customers,
                meta=one.ads["meta"] if ads else None,
                google=one.ads["google"] if ads else None,
            )
            for key, one in sorted(
                found.items(), key=lambda item: (-item[1].leads - item[1].customers, item[0])
            )
        ],
    )


async def people(desk: LeadDesk, key: str, kind: Kind, offset: int) -> PeopleView:
    """Who is in one place: the customers, the open leads, or the ones an ad brought."""
    spot = gazetteer.by_key(key)
    if spot is None:
        raise DeskError(404, "This place is not on your map.")
    if kind == "ads" and not desk.viewer.can_manage:
        raise DeskError(403, "Only those who manage leads see which ad brought them.")
    where = await _shown(desk)
    if kind == "customers":
        where.append(Lead.stage == "won")
    elif kind == "leads":
        where.append(Lead.stage != "won")
    else:
        where.append(_FROM_AD)
    typed = (
        await desk.db.scalars(select(Lead.city).where(*where, Lead.city.is_not(None)).distinct())
    ).all()
    here = [city for city in typed if city and gazetteer.find(city) == spot]
    if not here:
        return PeopleView(key=key, name=spot.name, total=0, people=[], next_offset=None)
    where.append(Lead.city.in_(here))
    order = (
        (Lead.stage_at.desc(), Lead.id)
        if kind == "customers"
        else (Lead.created_at.desc(), Lead.id)
    )
    chosen = select(
        Lead.id,
        Lead.name,
        Lead.company,
        Lead.city,
        Lead.stage,
        (await desk.interest()).sent_only.label("no_reply"),
        Lead.owner_person_id,
        *_AD_PARTS,
    ).where(*where)
    if kind == "ads":
        # Which ones an ad brought is read from each lead's own marks, so they are all read.
        every = (await desk.db.execute(chosen.order_by(*order).limit(ads_board.MAX_LEADS))).all()
        rows: list[Any] = [row for row in every if _ad(row) is not None]
        total = len(rows)
        rows = rows[offset : offset + PAGE]
    else:
        total = int(await desk.db.scalar(select(func.count()).where(*where)) or 0)
        rows = list(
            (await desk.db.execute(chosen.order_by(*order).offset(offset).limit(PAGE))).all()
        )
    names = await owner_names(desk.db, [row.owner_person_id for row in rows])
    after = offset + len(rows)
    return PeopleView(
        key=key,
        name=spot.name,
        total=total,
        people=[
            PersonView(
                lead_id=row.id,
                name=row.name,
                company=row.company,
                typed=row.city.strip()
                if gazetteer.said(row.city) != gazetteer.said(spot.name)
                else None,
                stage=row.stage,
                no_reply=bool(row.no_reply),
                owner_name=names.get(row.owner_person_id) if row.owner_person_id else None,
                ad=_ad(row) if desk.viewer.can_manage else None,
            )
            for row in rows
        ],
        next_offset=after if after < total and rows else None,
    )
