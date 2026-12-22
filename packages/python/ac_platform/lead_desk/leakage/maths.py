"""The report's statistics: two paid rates, the gap between them, and whether it holds.

An amount is shown only when a company's own leads show it. So each gap comes with its 95%
limits (Newcombe 1998, method 10, from two Wilson intervals), and the comparison is matched:
the leads without the problem count in the same mix of course, source and salesperson as the
leads with it, never as one overall average. Many problems are looked at in one report, so
they are weighed together (Benjamini and Hochberg 1995): the fewer of them stand out, the
clearer each one must be.
"""

from __future__ import annotations

from collections.abc import Hashable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from functools import lru_cache
from math import erfc, sqrt
from typing import Final
from uuid import UUID

Z: Final = 1.959963984540054
# Fewer comparison leads than this in one mix (say one course from one source): the next
# wider mix stands in.
MIN_CELL: Final = 10


def wilson(rate: float, leads: float, z: float = Z) -> tuple[float, float]:
    """The limits of one rate (Wilson; 95% unless ``z`` says otherwise), sound for few leads
    and for a rate of zero."""
    if leads <= 0:
        return 0.0, 1.0
    square = z * z
    centre = rate + square / (2 * leads)
    spread = z * sqrt(rate * (1 - rate) / leads + square / (4 * leads * leads))
    scale = 1 + square / leads
    return max(0.0, (centre - spread) / scale), min(1.0, (centre + spread) / scale)


def gap_limits(
    rate: float, leads: float, other_rate: float, other_leads: float, z: float = Z
) -> tuple[float, float]:
    """The limits of ``other_rate - rate`` for two separate groups of leads."""
    low, high = wilson(rate, leads, z)
    other_low, other_high = wilson(other_rate, other_leads, z)
    gap = other_rate - rate
    return (
        gap - sqrt((other_rate - other_low) ** 2 + (high - rate) ** 2),
        gap + sqrt((other_high - other_rate) ** 2 + (rate - low) ** 2),
    )


def clearness(rate: float, leads: float, other_rate: float, other_leads: float) -> float:
    """How clear a gap is: the ``z`` whose lower limit just reaches zero (1.96: the 95% limits
    do). No gap: 0."""
    if other_rate <= rate or leads <= 0 or other_leads <= 0:
        return 0.0
    low, high = 0.0, 12.0
    for _ in range(40):
        middle = (low + high) / 2
        if gap_limits(rate, leads, other_rate, other_leads, middle)[0] > 0:
            low = middle
        else:
            high = middle
    return low


def by_chance(z: float) -> float:
    """How often leads with no real gap would show one this clear, in this direction."""
    return erfc(z / sqrt(2)) / 2


# What the 95% limits leave to chance on their lower side: the most any one gap may have.
CHANCE: Final = 0.025
# Of all the gaps that are shown, the share that may be chance.
SHARE: Final = 0.05


def stand_out(clear: Mapping[str, float], share: float = SHARE) -> frozenset[str]:
    """The gaps that hold when all of them are looked at together (Benjamini and Hochberg).
    Each must pass the 95% limits. One that stands out alone among twelve must be far
    clearer than that; when most of them are clear, the 95% limits are enough."""
    order = sorted(clear, key=lambda key: -clear[key])
    passed = 0
    for place, key in enumerate(order, start=1):
        if by_chance(clear[key]) <= min(CHANCE, share * place / len(order)):
            passed = place
    return frozenset(order[:passed])


@dataclass(slots=True)
class Tally:
    """Leads, and how many of them paid."""

    leads: int = 0
    paid: int = 0

    def add(self, paid: bool, times: int = 1) -> None:
        self.leads += times
        self.paid += times if paid else 0

    @property
    def rate(self) -> float:
        return self.paid / self.leads if self.leads else 0.0


@dataclass(frozen=True, slots=True)
class Matched:
    """The comparison rate in the affected leads' own mix.

    ``leads`` is how many comparison leads it is worth: never more than there are, fewer
    when the mix leans on a small group. ``like`` is the share of the affected leads that
    were compared inside their own first mix (their salesperson, course and source)."""

    rate: float
    leads: float
    like: float
    weights: Mapping[Hashable, float]


@lru_cache(maxsize=4096)
def mixes(course: str | None, source: str, seller: UUID | None = None) -> tuple[Hashable, ...]:
    """A lead's groups to compare inside, the closest first: the same salesperson's leads for
    the same course from the same source, down to all leads. A salesperson who sells better
    than the others is never the measure for them."""
    wider = (("both", course, source), ("course", course), ("source", source), ("all",))
    if seller is None:
        return wider
    return (("own", seller, course, source), ("own course", seller, course), *wider)


def matched(
    affected: Iterable[tuple[Sequence[Hashable], int]],
    others: Mapping[Hashable, Tally],
) -> Matched | None:
    """The comparison rate weighted to the affected leads' mix, or None with nothing to
    compare. ``affected`` is each mix list with its number of leads."""
    weights: dict[Hashable, float] = {}
    total = close = 0
    for groups, times in affected:
        chosen = next(
            (
                (index, group)
                for index, group in enumerate(groups)
                if group in others and others[group].leads >= MIN_CELL
            ),
            None,
        )
        if chosen is None:
            last = groups[-1]
            if last not in others or not others[last].leads:
                return None
            chosen = (len(groups) - 1, last)
        weights[chosen[1]] = weights.get(chosen[1], 0) + times
        total += times
        close += times if chosen[0] == 0 else 0
    if not total:
        return None
    rate = sum(count / total * others[group].rate for group, count in weights.items())
    spread = sum((count / total) ** 2 / others[group].leads for group, count in weights.items())
    most = max(tally.leads for tally in others.values())
    return Matched(rate, min(1 / spread, most), close / total, weights)
