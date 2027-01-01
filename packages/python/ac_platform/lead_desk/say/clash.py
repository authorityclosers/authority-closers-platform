"""Two answers of the company that name different prices for the same thing.

The founder's team would hear two prices, and the fact check would take either for right. So
the newer words wait: whoever may say yes sees both, and changes one, puts one away, or says
that both are right. Two that stood side by side before this was switched on come up the same
way. Only where "What do I say?" is on, and only among answers the whole team reads: the
owner's alone is never held beside another."""

from __future__ import annotations

import asyncio
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from functools import cached_property
from typing import TYPE_CHECKING, Any, Final
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.ask_dipak import practice_store
from ac_platform.lead_desk.models import LeadDeskSettings
from ac_platform.lead_desk.say.check import Source, disagree, priced

if TYPE_CHECKING:
    from ac_platform.ask_dipak.seller_path import Fact

BOTH: Final = "both_right"
SHOWN: Final = 3
SETTLED_MOST: Final = 200
_NUMBER: Final = re.compile(r"[0-9\u0966-\u096f]")


class Clash(RuntimeError):
    """Another approved answer names a different price."""


@dataclass(frozen=True)
class Live:
    """The approved answers new words are held against, and the pairs that are both right."""

    facts: Mapping[str, Fact] = field(default_factory=dict)
    settled: frozenset[str] = frozenset()

    @cached_property
    def _priced(self) -> list[tuple[Fact, Source]]:
        """Those that state a price at all: few of many."""
        found = [
            (fact, Source(fact.key, fact.question, fact.answer))
            for fact in self.facts.values()
            if _NUMBER.search(fact.answer)
        ]
        return [(fact, source) for fact, source in found if priced(source)]

    def beside(self, key: str, question: str, answer: str) -> list[Fact]:
        """Those that name another price for what these words are about."""
        if not self.facts or not _NUMBER.search(answer):
            return []
        return self._against(key, question, answer, self._priced)

    def _against(
        self, key: str, question: str, answer: str, among: Iterable[tuple[Fact, Source]]
    ) -> list[Fact]:
        mine = Source(key, question, answer)
        if not priced(mine):
            return []
        found: list[Fact] = []
        for fact, source in among:
            if (
                fact.key != key
                and disagree(mine, source)
                and pair(key, question, answer, fact) not in self.settled
            ):
                found.append(fact)
                if len(found) == SHOWN:
                    break
        return found

    def standing(self) -> list[tuple[Fact, list[Fact]]]:
        """Pairs that stand already: the newer one, with the older ones it disagrees with."""
        rows = sorted(self._priced, key=lambda row: (row[0].approved_at, row[0].key))
        found = []
        for at, (fact, _) in enumerate(rows):
            older = self._against(fact.key, fact.question, fact.answer, rows[:at])
            if older:
                found.append((fact, older))
        return found


async def beside(live: Live, key: str, question: str, answer: str) -> list[Fact]:
    """``Live.beside``, while the server goes on answering."""
    if not live.facts or not _NUMBER.search(answer):
        return []
    return await asyncio.to_thread(live.beside, key, question, answer)


async def twice(live: Live) -> list[tuple[Fact, list[Fact]]]:
    """``Live.standing``, while the server goes on answering."""
    return await asyncio.to_thread(live.standing) if live.facts else []


def pair(key: str, question: str, answer: str, fact: Fact) -> str:
    """Two answers in these very words, whichever is named first."""
    mine = f"{key}:{practice_store.digest(question, answer)[:16]}"
    return practice_store.digest(*sorted((mine, f"{fact.key}:{fact.words}")))[:20]


async def live(db: AsyncSession, tenant: UUID) -> Live:
    """What new words are held against; nothing where it is off."""
    from ac_platform.ask_dipak import founders_brain_review as review
    from ac_platform.ask_dipak.seller_path import facts
    from ac_platform.lead_desk.say.switch import read

    config: Any = await db.scalar(
        select(LeadDeskSettings.config).where(LeadDeskSettings.tenant_id == tenant)
    )
    if not read(config or {}).on or not await review.is_on(db, tenant):
        return Live()
    settled = (await review.config(db, tenant)).get(BOTH)
    return Live(
        await facts(db, tenant),
        frozenset(str(one) for one in settled) if isinstance(settled, list) else frozenset(),
    )


async def settle(
    db: AsyncSession, tenant: UUID, key: str, question: str, answer: str, facts: Iterable[Fact]
) -> None:
    """Both are right, in these words: they come up again only once one of them changes."""
    from ac_platform.ask_dipak import founders_brain_review as review

    kept = (await review.config(db, tenant)).get(BOTH)
    before = [str(one) for one in kept] if isinstance(kept, list) else []
    added = [pair(key, question, answer, fact) for fact in facts]
    after = list(dict.fromkeys([*before, *added]))[-SETTLED_MOST:]
    await review.change(db, tenant, {BOTH: after})
