"""The kinds of business a company can start from (``trades.json``, checked when it loads).

A trade is a way of selling: its own lead stages (from the lead to the sale), the step that
says a call went well, the words of the price question after a call and of "what is one sale
worth". A branch of it ("Builder", "Broker") changes some of those words. The words a
person may say or type to find a trade are kept beside it; they are never shown.

Pure: no database and no clock.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass, field
from functools import cache
from importlib.resources import files
from typing import Any, Final, Literal, cast, get_args

from ac_platform.lead_desk.journey.templates import (
    MILESTONES,
    Milestone,
    Template,
    TemplateStage,
)

Money = Literal["price", "earning"]
Count = Literal["once", "month", "year"]
Said = Literal["budget", "quoted"]
COUNTS: Final[tuple[Count, ...]] = get_args(Count)
OTHER: Final = "other"


@dataclass(frozen=True, slots=True)
class Sale:
    """How a trade asks what one sale is worth, and whose money that is."""

    ask: str
    money: Money
    counts: tuple[Count, ...]
    unit: Literal["lakh"] | None


@dataclass(frozen=True, slots=True)
class AfterCall:
    """The price question after a call; ``said`` is the answer that fits it first."""

    ask: str
    said: Said | None


@dataclass(frozen=True, slots=True)
class Branch:
    id: str
    label: str
    hear: tuple[str, ...]
    sale: Sale | None
    after_call: AfterCall | None
    stage_words: Mapping[str, str] = field(default_factory=dict)
    stages_off: frozenset[str] = frozenset()


@dataclass(frozen=True, slots=True)
class Trade:
    id: str
    tile: str
    name: str
    icon: str
    scene: str
    # The stage list's own word for it (``journey/templates.py``), else the trade's id.
    template: str
    search: tuple[str, ...]
    hear: tuple[str, ...]
    stages: tuple[TemplateStage, ...]
    good_call: str
    after_call: AfterCall
    sale: Sale
    branches: tuple[Branch, ...]

    def branch(self, branch_id: str | None) -> Branch | None:
        return next((item for item in self.branches if item.id == branch_id), None)

    def sale_of(self, branch: Branch | None) -> Sale:
        return branch.sale if branch and branch.sale else self.sale

    def after_call_of(self, branch: Branch | None) -> AfterCall:
        return branch.after_call if branch and branch.after_call else self.after_call

    def stages_of(self, branch: Branch | None) -> Template:
        """The trade's stages in the branch's words, as the stage list takes them."""
        words = branch.stage_words if branch else {}
        off = branch.stages_off if branch else frozenset()
        return Template(
            self.template,
            self.name,
            "",
            self.icon,
            tuple(
                TemplateStage(item.key, words.get(item.key, item.label), item.milestone)
                for item in self.stages
                if item.key not in off
            ),
        )


@dataclass(frozen=True, slots=True)
class Trades:
    version: str
    first: tuple[str, ...]
    every: tuple[Trade, ...]

    def get(self, trade_id: str | None) -> Trade | None:
        return next((item for item in self.every if item.id == trade_id), None)


def _after_call(raw: Mapping[str, Any]) -> AfterCall:
    if raw["said"] not in (None, *get_args(Said)):
        raise ValueError("trades.json: said")
    return AfterCall(raw["ask"], raw["said"])


def _branch(raw: Mapping[str, Any], sale: Sale) -> Branch:
    own = raw.get("sale")
    return Branch(
        id=raw["id"],
        label=raw["label"],
        hear=tuple(raw["hear"]),
        sale=Sale(own["ask"], own["money"], sale.counts, own.get("unit", sale.unit))
        if own
        else None,
        after_call=_after_call(raw["after_call"]) if raw.get("after_call") else None,
        stage_words=dict(raw.get("stage_words", {})),
        stages_off=frozenset(raw.get("stages_off", ())),
    )


def _trade(raw: Mapping[str, Any]) -> Trade:
    stages = []
    for item in raw["stages"]:
        if item["milestone"] not in MILESTONES:
            raise ValueError(f"trades.json: {raw['id']}: {item['milestone']}")
        stages.append(TemplateStage(item["key"], item["label"], cast(Milestone, item["milestone"])))
    asked = raw["sale"]
    if not asked["counts"] or any(count not in COUNTS for count in asked["counts"]):
        raise ValueError(f"trades.json: {raw['id']}: counts")
    sale = Sale(asked["ask"], asked["money"], tuple(asked["counts"]), asked["unit"])
    return Trade(
        id=raw["id"],
        tile=raw["tile"],
        name=raw["name"],
        icon=raw["icon"],
        scene=raw["scene"],
        template=raw["template"],
        search=tuple(raw["search"]),
        hear=tuple(raw["hear"]),
        stages=tuple(stages),
        good_call=raw["good_call"],
        after_call=_after_call(raw["after_call"]),
        sale=sale,
        branches=tuple(_branch(item, sale) for item in raw["branches"]),
    )


@cache
def trades() -> Trades:
    raw = json.loads(files(__package__).joinpath("trades.json").read_text(encoding="utf-8"))
    return Trades(
        version=raw["version"],
        first=tuple(raw["first"]),
        every=tuple(_trade(item) for item in raw["trades"]),
    )


def trade_name(template_id: str | None) -> str | None:
    """The name of a trade by the id its stage list carries, for one the ready stage lists
    don't name (those keep their own names)."""
    return next((item.name for item in trades().every if item.template == template_id), None)


__all__ = [
    "COUNTS",
    "OTHER",
    "AfterCall",
    "Branch",
    "Count",
    "Money",
    "Said",
    "Sale",
    "Trade",
    "Trades",
    "trade_name",
    "trades",
]
