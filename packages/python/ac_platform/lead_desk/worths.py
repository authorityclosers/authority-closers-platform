"""What open leads may bring, read from the database by the one rule (``worth``).

Nothing here is a table of its own. The company's short price list is in its settings
(``revenue.prices``); an amount or a number of pieces a person puts on a lead is a line of that
lead's history, like a price that was said (``price_talk``), so who put it there and when stays
readable, the newest stands, and a merge moves it along.
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import replace
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID

from sqlalchemy import Text, cast, or_, select

from ac_platform.lead_desk import allocation, price_talk, purposes, refunds, revenue, worth
from ac_platform.lead_desk.company_profile.told import earns
from ac_platform.lead_desk.contracts import (
    LeadDetail,
    LeadWorth,
    PriceListCommand,
    RevenueTargetsView,
    StageWorth,
    WorthCommand,
    WorthSaid,
)
from ac_platform.lead_desk.errors import DeskError
from ac_platform.lead_desk.history import NOT_INBOUND
from ac_platform.lead_desk.journey.model import MAIN_PIPELINE
from ac_platform.lead_desk.journey.transitions import UNDONE_RESULT
from ac_platform.lead_desk.models import Lead, LeadDealAmount, LeadDeskSettings, LeadEvent
from ac_platform.lead_desk.products import catalogue, wants
from ac_platform.lead_desk.products.line import SALE
from ac_platform.lead_desk.vocabulary import CLOSED_STAGES

if TYPE_CHECKING:
    from ac_platform.lead_desk.store import LeadDesk

# In an event's data, and what a later change says it changed.
WORTH: Final = "worth"
# A kind of sale is looked up in the sales of a year: some kinds sell seldom.
A_YEAR: Final = timedelta(days=365)
SALES_READ: Final = 5000


async def book_of(desk: LeadDesk, config: Mapping[str, Any]) -> worth.Book:
    """What the company's settings and its own sales say of its prices."""
    usual = await revenue.sale_worth(desk, dict(config))
    return worth.Book(
        usual=usual,
        prices=worth.prices_of(config, earns(config)),
        earns=earns(config),
        kinds=worth.kinds_of(await _kinds(desk)) if worth.reads_kinds(usual) else {},
    )


def kind_of(interest: str | None, listed: str | None, side: str | None) -> worth.Kind:
    return worth.Kind(
        product=(allocation.key(interest) or None) if interest else None,
        listed=listed or MAIN_PIPELINE,
        side="cold" if side in NOT_INBOUND else "inbound",
    )


async def _kinds(desk: LeadDesk) -> list[tuple[worth.Kind, int]]:
    """The sales of the last year, each with its kind."""
    rows = await desk.db.execute(
        select(
            LeadDealAmount.lead_id,
            LeadDealAmount.amount,
            Lead.interest,
            Lead.pipeline_key,
            Lead.pipeline,
        )
        .join(Lead, Lead.id == LeadDealAmount.lead_id)
        .where(
            LeadDealAmount.tenant_id == desk.tenant_id,
            LeadDealAmount.won_at > desk.now - A_YEAR,
            LeadDealAmount.won_at <= desk.now,
            refunds.kept(),
            Lead.tenant_id == desk.tenant_id,
            Lead.stage == "won",
            Lead.merged_into_id.is_(None),
            Lead.binned_at.is_(None),
            *await desk.real_leads(),
        )
        .order_by(LeadDealAmount.created_at.desc(), LeadDealAmount.id.desc())
        .limit(SALES_READ)
    )
    newest: dict[UUID, tuple[worth.Kind, int]] = {}
    for lead_id, amount, *kind in rows.tuples():
        newest.setdefault(lead_id, (kind_of(*kind), amount))
    return list(newest.values())


# ----- the facts ------------------------------------------------------------------------


def _whole(found: Mapping[str, Any], name: str, most: int) -> int | None:
    value = found.get(name)
    whole = isinstance(value, int) and not isinstance(value, bool) and 1 <= value <= most
    return value if whole else None


def read(data: Any) -> WorthSaid | None:
    """What a history line says its lead may bring, or None."""
    found = data.get(WORTH) if isinstance(data, Mapping) else None
    if not isinstance(found, Mapping):
        return None
    return WorthSaid(
        amount=_whole(found, "amount", worth.AMOUNT_MAX),
        pieces=_whole(found, "pieces", worth.PIECES_MAX),
    )


def told(newest_first: Iterable[tuple[UUID, Any, datetime]], *, part: bool = False) -> worth.Facts:
    """What a lead's history says it may bring: (event, data, when), the newest first.
    ``part``: the company earns a part of a sale, so the price of what they want is passed by."""
    facts = worth.NOTHING
    undone: set[str] = set()
    put = quoted = False
    for event_id, data, at in newest_first:
        if not isinstance(data, Mapping):
            continue
        if isinstance(data.get(UNDONE_RESULT), str):
            undone.add(data[UNDONE_RESULT])
        products = isinstance(data.get(SALE), Mapping)
        if not put and not (part and products) and (said := read(data)) is not None:
            put = True
            facts = replace(
                facts,
                put=said.amount,
                put_at=at if said.amount else None,
                wants=products,
                pieces=said.pieces,
                pieces_at=at if said.pieces else None,
            )
        price = None if quoted or str(event_id) in undone else price_talk.read(data)
        if price is None or (price.amount is None and price.said != "removed"):
            continue
        if price.said == "quoted":
            quoted = True
            facts = replace(facts, quoted=price.amount, quoted_at=at)
        elif price.said == "removed":
            quoted = True
    return facts


async def facts_of(
    desk: LeadDesk, leads: Sequence[Any], book: worth.Book
) -> dict[UUID, worth.Facts]:
    """What is known of each of these leads (``leads``: SQL that says which); one of which
    nothing is known is left out. Three questions at most, however many leads there are."""
    ours = select(Lead.id).where(Lead.tenant_id == desk.tenant_id, *leads)
    said = [LeadEvent.data[WORTH].as_string().is_not(None)]
    if book.reads_quotes:
        said += [
            LeadEvent.data[(price_talk.PRICE, "said")].as_string().is_not(None),
            LeadEvent.data[UNDONE_RESULT].as_string().is_not(None),
        ]
    lines: dict[UUID, list[tuple[UUID, Any, datetime]]] = defaultdict(list)
    for lead_id, *line in (
        await desk.db.execute(
            select(LeadEvent.lead_id, LeadEvent.id, LeadEvent.data, LeadEvent.created_at)
            .where(
                LeadEvent.tenant_id == desk.tenant_id,
                LeadEvent.kind.in_(("result", "edited") if book.reads_quotes else ("edited",)),
                LeadEvent.lead_id.in_(ours),
                or_(*said),
            )
            .order_by(LeadEvent.created_at.desc(), LeadEvent.id.desc())
        )
    ).tuples():
        lines[lead_id].append((line[0], line[1], line[2]))
    part = book.earns == "part"
    facts = {lead_id: told(found, part=part) for lead_id, found in lines.items()}
    facts |= await _priced_today(desk, {k: known for k, known in facts.items() if known.wants})
    # What it asked for the last time it came counts before what it asked for first.
    asked: dict[UUID, int] = {}
    filed: dict[UUID, int] = {}
    stated: dict[UUID, int] = {}
    sift = worth.SIFT if book.reads_files else worth.SIFT_STATED
    for query in (
        select(LeadEvent.lead_id, LeadEvent.data["payload"])
        .where(
            LeadEvent.tenant_id == desk.tenant_id,
            LeadEvent.kind == "repeat",
            LeadEvent.lead_id.in_(ours),
            cast(LeadEvent.data, Text).op("~*")(sift),
        )
        .order_by(LeadEvent.created_at.desc(), LeadEvent.id.desc()),
        select(Lead.id, Lead.payload).where(
            Lead.tenant_id == desk.tenant_id,
            *leads,
            cast(Lead.payload, Text).op("~*")(sift),
        ),
    ):
        for lead_id, payload in (await desk.db.execute(query)).tuples():
            if book.prices and lead_id not in asked and (pieces := worth.pieces_of(payload)):
                asked[lead_id] = pieces
            if lead_id not in stated and (amount := worth.amount_of(payload, stated=True)):
                stated[lead_id] = amount
            if lead_id not in filed and (amount := worth.amount_of(payload)):
                filed[lead_id] = amount
    for lead_id in asked.keys() | filed.keys() | stated.keys():
        facts[lead_id] = replace(
            facts.get(lead_id, worth.NOTHING),
            asked=asked.get(lead_id),
            stated=stated.get(lead_id),
            filed=filed.get(lead_id),
        )
    return facts


async def _priced_today(
    desk: LeadDesk, wanted: Mapping[UUID, worth.Facts]
) -> dict[UUID, worth.Facts]:
    """What the wanted products cost today, as the lead's own page adds them up."""
    if not wanted:
        return {}
    _, config = await desk.settings()
    products = catalogue.read(config)
    rows = await desk.db.execute(
        select(Lead.id, Lead.payload[wants.WANTS]).where(
            Lead.tenant_id == desk.tenant_id, Lead.id.in_(wanted)
        )
    )
    return {
        lead_id: replace(
            wanted[lead_id], put=wants.total(wants.views({wants.WANTS: kept}, products))
        )
        for lead_id, kept in rows.tuples()
    }


# ----- what the pages show --------------------------------------------------------------


async def by_stage(desk: LeadDesk, leads: Sequence[Any]) -> dict[str, StageWorth]:
    """In each open stage, how many of these leads have a figure of their own (by what is
    known of them or by their kind of sale) and what those may bring together. Every other
    lead counts as the usual sale, which the page has; none is here where one price is enough
    and nobody put an amount on a lead."""
    _, config = await desk.settings()
    book = await book_of(desk, config)
    # People who are no buyers bring nothing (purposes.py).
    still = (*leads, Lead.stage.not_in(CLOSED_STAGES), purposes.sales(desk.tenant_id))
    found = {
        lead_id: own.amount
        for lead_id, facts in (await facts_of(desk, still, book)).items()
        if (own := book.own(facts)) is not None and own.amount is not None
    }
    count: dict[str, int] = defaultdict(int)
    total: dict[str, int] = defaultdict(int)
    if book.kinds:
        rows = await desk.db.execute(
            select(Lead.id, Lead.stage, Lead.interest, Lead.pipeline_key, Lead.pipeline).where(
                Lead.tenant_id == desk.tenant_id, *still
            )
        )
        known: dict[tuple[str | None, ...], int | None] = {}
        for lead_id, stage, *kind in rows.tuples():
            amount = found.get(lead_id)
            if amount is None:
                way = tuple(kind)
                if way not in known:
                    known[way] = book.of_kind(kind_of(*kind))
                amount = known[way]
            if amount is not None:
                count[stage] += 1
                total[stage] += amount
    elif found:
        for lead_id, stage in (
            await desk.db.execute(
                select(Lead.id, Lead.stage).where(Lead.tenant_id == desk.tenant_id, *still)
            )
        ).tuples():
            if lead_id in found:
                count[stage] += 1
                total[stage] += found[lead_id]
    return {stage: StageWorth(leads=count[stage], amount=total[stage]) for stage in count}


async def of_lead(desk: LeadDesk, lead: Lead) -> LeadWorth | None:
    """What this lead may bring, as its page shows it. None for a closed lead, for somebody who
    is no buyer, and where the company's one price says it already; without an amount while
    nobody knows one."""
    if lead.stage in CLOSED_STAGES:
        return None
    _, config = await desk.settings()
    if not purposes.buys(config, lead):
        return None
    book = await book_of(desk, config)
    facts = (await facts_of(desk, (Lead.id == lead.id,), book)).get(lead.id, worth.NOTHING)
    own = book.own(facts)
    known = book.usual.amount is not None
    if own is None and known and not book.prices and not book.usual.apart:
        return None
    found = book.worth(facts, kind_of(lead.interest, lead.pipeline_key, lead.pipeline))
    # One sale of somebody else's is the team's to see, not every seller's.
    ends = found.by == "usual" and desk.viewer.can_see_team
    return LeadWorth(
        amount=found.amount,
        by=found.by,
        pieces=found.pieces if found.pieces is not None else facts.pieces,
        pieces_from=found.pieces_from,
        each=found.each,
        low=book.usual.low if ends else None,
        high=book.usual.high if ends else None,
        by_pieces=bool(book.prices),
    )


# ----- what a person says ---------------------------------------------------------------


def stored(command: WorthCommand) -> dict[str, int]:
    return {
        name: value
        for name in ("amount", "pieces")
        if (value := getattr(command, name)) is not None
    }


async def put(
    desk: LeadDesk,
    lead_id: UUID,
    command: WorthCommand,
    *,
    by_app: Mapping[str, Any] | None = None,
) -> LeadDetail:
    """Say what a lead may bring, or how many it wants; with neither, what was said is taken
    off. Whoever may change the lead; its revision stays, as for a price that was said."""
    seen = await desk._command_seen(command.command_id)
    if seen is not None:
        if seen.lead_id != lead_id:
            raise DeskError(409, "That request was already used for another lead.")
        return await desk.detail(lead_id)
    lead = await desk._lead(lead_id, lock=True)
    # Sent twice at once: the other one was saved while this one waited for the lead.
    if await desk._command_seen(command.command_id) is not None:
        return await desk.detail(lead_id)
    if not (desk.viewer.can_manage or lead.owner_person_id == desk.viewer.person_id):
        raise DeskError(403, "Only the lead's owner or a manager can say what it may bring.")
    if lead.stage in CLOSED_STAGES:
        raise DeskError(409, "This lead is closed. Only an open lead may still bring something.")
    if not purposes.buys((await desk.settings())[1], lead):
        raise DeskError(409, "Only someone in Sales may bring something.")
    lead.updated_at = desk.now
    desk._event(
        lead,
        "edited",
        {
            "changed": [WORTH],
            WORTH: stored(command),
            **({"by_app": dict(by_app)} if by_app else {}),
        },
        actor=desk.viewer.person_id,
        command_id=command.command_id,
    )
    await desk.db.flush()
    return await desk.detail(lead.id)


async def save_prices(desk: LeadDesk, command: PriceListCommand) -> RevenueTargetsView:
    """The company's short price list: the whole list each time; an empty one is one price."""
    desk._require_manager()
    row = await desk.db.get(LeadDeskSettings, desk.tenant_id, with_for_update=True)
    current = row.revision if row else 0
    if current != command.expected_revision:
        raise DeskError(409, "Someone changed these settings. Reload and try again.")
    config = dict(row.config) if row else {}
    money = config.get("revenue")
    config["revenue"] = {
        **(dict(money) if isinstance(money, Mapping) else {}),
        "prices": [
            {"from": line.start, "price": line.price}
            for line in sorted(command.prices, key=lambda line: line.start)
        ],
    }
    if row is None:
        row = LeadDeskSettings(tenant_id=desk.tenant_id, revision=0, config={})
        desk.db.add(row)
    row.revision = current + 1
    row.config = config
    row.updated_by_person_id = desk.viewer.person_id
    row.updated_at = desk.now
    await desk.db.flush()
    return await revenue.targets_view(desk)


__all__ = [
    "WORTH",
    "book_of",
    "by_stage",
    "facts_of",
    "kind_of",
    "of_lead",
    "put",
    "read",
    "save_prices",
    "told",
]
