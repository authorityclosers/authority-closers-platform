"""The looks: one company at a time, one look at a time, never the same one twice.

Before a look three locks must be open: the company's own switch, the money (this company's
month and ``ai_spend``'s ``market_watch`` cap, ₹0 until someone raises it) and the privacy
page (``maker``). Its highest cost is set aside first, in its own transaction; then the maker
is asked with no transaction open; then what passed the rules is kept.

    python -m ac_platform.market_watch.runner --database-url-file F --environment staging

says where things stand; ``--apply`` looks. Lines carry ids, kinds and counts only.
"""

from __future__ import annotations

import argparse
import asyncio
import json
from collections.abc import Sequence
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any, Final
from uuid import UUID, uuid4

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from ac_platform.ai_spend import guard
from ac_platform.ask_dipak import founders_brain
from ac_platform.call_data.provider import ProviderFailure
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.market_watch import asks as words
from ac_platform.market_watch import geo, maker, rules, store
from ac_platform.tenancy.models import Tenant

FEATURE: Final = "market_watch"
RUN_LOCK: Final = "ac.market_watch"
FOUNDER_LINES: Final = 12
FOUNDER_LINE: Final = 400
#: What of the founder's interview helps against another company.
ABOUT_US: Final = (
    "another company is cheaper",
    "why customers choose us",
    "what is included in the price",
    "what makes us different",
    "warranty and service after the sale",
)


async def _founder(db: AsyncSession, tenant: UUID) -> list[str]:
    """The founder's words that are open to his team. Owner-only answers are never read."""
    if not await founders_brain.enabled(db, tenant):
        return []
    said: list[str] = []
    for question in ABOUT_US:
        for entry in await founders_brain.search(db, tenant, question):
            answer = rules.line(entry["answer"], FOUNDER_LINE)
            if answer and answer not in said:
                said.append(answer)
    return said[:FOUNDER_LINES]


def _spots(
    found: Sequence[dict[str, Any]], ask: dict[str, Any], places: geo.Places | None
) -> dict[str, dict[str, Any]]:
    """How far each company's area lies, where the map server knows both areas."""
    if places is None or not ask.get("area"):
        return {}
    city = str(ask["city"])
    home = places.find(str(ask["area"]), city)
    if home is None:
        return {}
    spots = {}
    for one in found:
        spot = places.find(str(one["area"]), city) if one.get("area") else None
        if spot is None:
            continue
        km, turn = geo.between(home, spot)
        if km <= geo.FAR:
            spots[one["id"]] = {"km": km, "turn": turn}
    return spots


async def look(
    sessions: async_sessionmaker[AsyncSession],
    asked: maker.Maker,
    tenant: UUID,
    *,
    now: datetime,
    environment: str,
    places: geo.Places | None = None,
) -> dict[str, Any] | None:
    """The one look this company needs, or None. A line for the log otherwise."""
    async with sessions() as db, db.begin():
        await store.hold(db, tenant)
        if not await store.enabled(db, tenant):
            return None
        ask, rivals = [await store.page(db, tenant, doc) for doc in ("asks", "rivals")]
        seen = await store.history(db, tenant, now)
        kind = store.due(ask, rivals, seen, now)
        if kind is None:
            return None
        most = store.RESERVE_INR[kind]
        if seen.spent(now) + most > store.MONTH_INR:
            return {"company": str(tenant), "stopped": "market_company_month"}
        refusal = await guard.check_async(
            db, FEATURE, environment=environment, now=now, additional_inr=most
        )
        if refusal is not None:
            return {"company": str(tenant), **refusal.line()}
        own = await db.scalar(select(Tenant.name).where(Tenant.id == tenant)) or ""
        founder = await _founder(db, tenant) if kind == "says" else []
        look_id = str(uuid4())
        aside = {"look": look_id, "kind": kind, "reserved_inr": str(most)}
        await store.note(db, tenant, store.RESERVED, aside, now=now)

    day = store.today(now)
    attempts: list[dict[str, Any]] = []
    outcome = "ok"
    result: list[dict[str, Any]] = []
    spots: dict[str, dict[str, Any]] = {}
    try:
        result = await asyncio.to_thread(
            _ask, asked, kind, ask.head, rivals.items, founder, own, day, attempts
        )
        if kind == "rivals":
            mine = [one for one in rivals.items if one["by"] == "you"]
            spots = await asyncio.to_thread(_spots, [*result, *mine], ask.head, places)
    except ProviderFailure as failure:
        outcome = failure.outcome
        if failure.usage:
            attempts.append(maker.attempt(failure.usage))
        elif outcome == "timeout":
            # Sent and never answered: it may be on the bill, so it counts as the most.
            attempts.append(_unknown(most))

    async def close() -> None:
        async with sessions() as db, db.begin():
            await store.hold(db, tenant)
            cost = sum((Decimal(one["cost_inr"]) for one in attempts), Decimal(0))
            done = {
                "look": look_id,
                "kind": kind,
                "outcome": outcome,
                "kept": len(result),
                "attempts": attempts,
                "cost_inr": str(cost),
            }
            await store.note(db, tenant, store.SETTLED, done, now=now)
            # Turned off, or asked about something else, while it looked: nothing is kept.
            still = await store.page(db, tenant, "asks")
            same = still.head.get("since") == ask.head["since"]
            if outcome == "ok" and same and await store.enabled(db, tenant):
                await _keep(db, tenant, kind, result, spots, day)

    try:
        await close()
    except store.ChangedMeanwhile:
        await close()  # the founder changed the page in that moment: once more, on what stands
    return {"company": str(tenant), "look": kind, "outcome": outcome, "kept": len(result)}


def _unknown(most: Decimal) -> dict[str, Any]:
    return {
        "provider": maker.COMPANY,
        "model": maker.MODEL,
        "input_tokens": 0,
        "output_tokens": 0,
        "searches": 0,
        "cost_inr": str(most),
    }


def _ask(
    asked: maker.Maker,
    kind: store.Look,
    ask: dict[str, Any],
    rivals: Sequence[dict[str, Any]],
    founder: Sequence[str],
    own: str,
    day: date,
    attempts: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """The two requests of a look, then the rules. ``attempts`` holds what is on the bill even
    when the second one breaks."""

    def arranged(system: str, user: str, schema: dict[str, Any]) -> Any:
        answer = asked.arrange(system=system, user=user, schema=schema)
        attempts.append(maker.attempt(answer.usage))
        return answer.value

    if kind == "says":
        there = [one for one in rivals if not one.get("away")]
        shown = [{**one, "price": one.get("told") or one.get("price")} for one in there]
        ours = ask.get("price") or {}
        said = [*founder, words.price_words(ask.get("price"))]
        value = arranged(words.ARRANGE_SAYS, words.cards(shown, said), words.SAYS_FORM)
        return rules.says(
            value,
            {one["id"]: one for one in shown},
            founder_said=" ".join(founder),
            own_price=[ours[end] for end in ("low", "high") if end in ours],
        )
    news = kind == "news"
    found = asked.search(
        system=words.SEARCH_NEWS if news else words.SEARCH_RIVALS,
        user=words.about(ask, day),
        city=str(ask["city"]),
        searches=store.SEARCHES[kind],
    )
    attempts.append(maker.attempt(found.usage))
    pieces = rules.clean(found.pieces)
    if not pieces:
        return []
    user = json.dumps({"company": json.loads(words.about(ask, day))}, ensure_ascii=False)
    user += "\n" + words.pieces(pieces)
    if news:
        value = arranged(words.ARRANGE_NEWS, user, words.NEWS_FORM)
        return rules.news(value, pieces, looked=day)
    value = arranged(words.ARRANGE_RIVALS, user, words.RIVALS_FORM)
    return rules.rivals(value, pieces, own=own, looked=day)


async def _keep(
    db: AsyncSession,
    tenant: UUID,
    kind: store.Look,
    result: list[dict[str, Any]],
    spots: dict[str, dict[str, Any]],
    day: date,
) -> None:
    head = {"on": day.isoformat()}
    if kind == "news":
        await store.write(db, tenant, "news", head, result)
        return
    old = (await store.page(db, tenant, kind)).items
    if kind == "rivals":
        stand = [
            {**{key: part for key, part in one.items() if key != "at"}, "at": spots.get(one["id"])}
            for one in rules.merged(old, result)
        ]
        await store.write(db, tenant, "rivals", head, stand)
        return
    # What a person wrote or gave to the team is never changed by a look; a draft is.
    kept = [one for one in old if one["by"] == "you" or one["state"] != "draft"]
    mine = {one["id"] for one in kept}
    new = [{**one, "state": "draft", "on": day.isoformat()} for one in result]
    await store.write(
        db, tenant, "says", head, [*kept, *(one for one in new if one["id"] not in mine)]
    )


async def look_round(
    sessions: async_sessionmaker[AsyncSession],
    asked: maker.Maker,
    *,
    environment: str,
    now: datetime | None = None,
    limit: int = 20,
    places: geo.Places | None = None,
) -> list[dict[str, Any]]:
    """One round over the companies that have it on."""
    if not asked.ready:
        return [{"stopped": "market_maker_not_ready"}]
    async with sessions() as db:
        skipped = await db.run_sync(lambda s: guard.skipped_tenants(s.connection(), environment))
        companies = list(
            await db.scalars(
                select(LeadDeskSettings.tenant_id)
                .join(Tenant, Tenant.id == LeadDeskSettings.tenant_id)
                .where(
                    LeadDeskSettings.config[store.FLAG].as_boolean().is_(True),
                    Tenant.status == "active",
                )
                .order_by(LeadDeskSettings.tenant_id)
            )
        )
    lines: list[dict[str, Any]] = []
    for tenant in companies:
        if tenant in skipped:
            continue
        # Who else, then this week, then what to say: at most one of each in a round.
        for _ in range(3):
            if len(lines) >= limit:
                return lines
            line = await look(
                sessions,
                asked,
                tenant,
                now=now or datetime.now(UTC),
                environment=environment,
                places=places,
            )
            if line is None:
                break
            lines.append(line)
            if "stopped" in line:
                if str(line["stopped"]).startswith("ai_spend"):
                    return lines  # the money for everybody is gone: nobody is asked
                break
    return lines


async def _run(arguments: argparse.Namespace) -> int:
    url = arguments.database_url_file.read_text().strip()
    url = url.replace("+asyncpg", "+psycopg").replace("postgresql://", "postgresql+psycopg://")
    database = create_async_engine(url, pool_pre_ping=True, hide_parameters=True)
    sessions = async_sessionmaker(database, expire_on_commit=False)
    claude = maker.Claude()
    try:
        async with database.connect() as lock:
            if not arguments.apply:
                async with sessions() as db:
                    refusal = await guard.check_async(
                        db, FEATURE, environment=arguments.environment
                    )
                state = {
                    "dry_run": FEATURE,
                    "maker_named": maker.named(),
                    "maker_ready": claude.ready,
                    "money": refusal.line() if refusal else "open",
                }
                print(json.dumps(state), flush=True)
                return 0
            held = await lock.scalar(
                text("SELECT pg_try_advisory_lock(hashtextextended(:key, 0))"), {"key": RUN_LOCK}
            )
            await lock.commit()
            if not held:
                print(json.dumps({"stopped": "another_runner"}), flush=True)
                return 0
            for line in await look_round(
                sessions,
                claude,
                environment=arguments.environment,
                limit=arguments.limit,
                places=geo.places(),
            ):
                print(json.dumps(line), flush=True)
    finally:
        await database.dispose()
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="market_watch.runner")
    parser.add_argument("--database-url-file", required=True, type=Path)
    parser.add_argument("--environment", required=True)
    parser.add_argument("--limit", type=int, default=20)
    parser.add_argument("--apply", action="store_true")
    return asyncio.run(_run(parser.parse_args(argv)))


if __name__ == "__main__":
    raise SystemExit(main())
