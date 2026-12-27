"""One sentence on what to stop and what to feed, only when the numbers can carry it.

Arithmetic, never an AI: campaigns are compared by good leads per rupee. If money bought
good leads equally well everywhere, a campaign's share of them would follow its share of
the spend; only when chance would make a gap this big less than once in twenty times
(shared out over the campaigns looked at) is it named. Leads nobody has touched yet can't
be good, so nothing is said while most of them wait.

What we can't see is never held against a campaign: good leads that came from its platform
without a campaign's name count as if they all were its own before it is stopped, and one
that brought no lead we know of is never stopped (its leads may call, or write on WhatsApp).
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, replace
from math import exp, lgamma, log
from typing import Final, Literal

CHANCE: Final[float] = 0.05
ENOUGH_GOOD: Final[int] = 10  # good leads, over all campaigns, before they are compared
ENOUGH_LEADS: Final[int] = 20  # leads worked with none good, before that is said
WORKED: Final[float] = 0.6
SMALL: Final[float] = 0.05  # a campaign under this share of the spend is left alone

Kind = Literal[
    "nothing",  # no money spent in these days
    "early",  # too few good leads to compare
    "waiting",  # most leads are still untouched
    "none_good",  # enough leads worked, none good
    "one",  # one campaign only
    "even",  # no campaign stands out
    "choose",  # one to stop, one to feed, or both
]


@dataclass(frozen=True, slots=True)
class Row:
    key: str
    spend: float
    leads: int
    good: int
    sales: int
    worked: int
    platform: str = ""


@dataclass(frozen=True, slots=True)
class Advice:
    kind: Kind
    stop: str | None = None
    feed: str | None = None
    leads: int = 0
    good: int = 0
    untouched: int = 0
    needed: int = 0  # good leads still missing, when it is too early


def at_most(k: int, n: int, p: float) -> float:
    """The chance of k or fewer out of n, each with chance p. In logarithms, so thousands
    of good leads don't outgrow a float."""
    if k >= n or p <= 0:
        return 1.0
    if p >= 1:
        return 0.0
    ways = lgamma(n + 1)
    yes, no = log(p), log(1 - p)
    return min(
        1.0,
        sum(
            exp(ways - lgamma(i + 1) - lgamma(n - i + 1) + i * yes + (n - i) * no)
            for i in range(k + 1)
        ),
    )


def at_least(k: int, n: int, p: float) -> float:
    return 1.0 if k <= 0 else max(0.0, 1.0 - at_most(k - 1, n, p))


def advise(rows: Sequence[Row], nameless: Sequence[Row] = ()) -> Advice:
    """For campaigns paid in one currency, over the same days. ``nameless``: per platform,
    its leads that no campaign could be named for."""
    paid = [row for row in rows if row.spend > 0]
    spend = sum(row.spend for row in paid)
    if not paid:
        return Advice("nothing")
    platforms = {row.platform for row in paid}
    hidden = {row.platform: row for row in nameless if row.platform in platforms}
    everyone = [*paid, *hidden.values()]
    leads, good = sum(row.leads for row in everyone), sum(row.good for row in everyone)
    worked, sales = sum(row.worked for row in everyone), sum(row.sales for row in everyone)
    facts = Advice("even", leads=leads, good=good, untouched=leads - worked)
    if leads and worked < WORKED * leads:
        return replace(facts, kind="waiting")
    if not good and leads >= ENOUGH_LEADS:
        return replace(facts, kind="none_good")
    if good < ENOUGH_GOOD:
        return replace(facts, kind="early", needed=ENOUGH_GOOD - good)
    judged = [row for row in paid if row.spend >= SMALL * spend]
    if len(paid) < 2 or len(judged) < 2:
        return replace(facts, kind="one")
    bar = CHANCE / len(judged)
    weak: list[Row] = []
    strong: list[Row] = []
    for row in judged:
        share = row.spend / spend
        # A campaign that sells at least as well as the money put in is never stopped, and
        # its own leads must have been worked too.
        sells = sales > 0 and row.sales >= share * sales and row.sales > 0
        ready = row.leads > 0 and row.worked >= WORKED * row.leads
        unseen = hidden[row.platform].good if row.platform in hidden else 0
        if ready and not sells and at_most(row.good + unseen, good, share) < bar:
            weak.append(row)
        if at_least(row.good, good, share) < bar:
            strong.append(row)
    stop = max(weak, key=lambda row: row.spend, default=None)
    feed = max(strong, key=lambda row: row.good / row.spend, default=None)
    if stop is None and feed is None:
        return facts
    return replace(
        facts, kind="choose", stop=stop.key if stop else None, feed=feed.key if feed else None
    )
