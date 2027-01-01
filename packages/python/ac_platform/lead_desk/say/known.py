"""What the fact check may know: approved answers the whole team reads, the products on sale,
and a price the founder allowed for this one lead. Nothing of the owner's alone comes in here,
so no hold and no mark can say it, or hint at it."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
from functools import partial
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.ask_dipak.seller_path import facts
from ac_platform.lead_desk.products import catalogue
from ac_platform.lead_desk.say.check import Known, Source, Special, Thing, learn


def things(config: Mapping[str, Any]) -> tuple[Thing, ...]:
    """The products on sale, with their price lines."""
    return tuple(
        Thing(
            f"product:{one.id}",
            one.name,
            tuple((line.start, line.price) for line in one.prices),
            tuple((each.name, each.price) for each in one.versions if each.price),
        )
        for one in catalogue.read(config)
        if one.selling
    )


async def known(
    db: AsyncSession,
    tenant: Any,
    config: Mapping[str, Any],
    *,
    specials: Iterable[Special] = (),
    people: Iterable[str] = (),
) -> Callable[[], Known]:
    """All of it is read here; the learning takes a while and is for a thread of its own."""
    answers = [
        Source(one.key, one.question, one.answer) for one in (await facts(db, tenant)).values()
    ]
    return partial(learn, answers, things(config), specials=tuple(specials), people=tuple(people))
