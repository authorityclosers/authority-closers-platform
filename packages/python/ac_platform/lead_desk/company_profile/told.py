"""What a company told about itself, read out of its lead settings.

The part of ``profile`` that needs no database and no lead stages, so whoever holds the
settings can read it: the usual sale (``one_sale``) and what an AI reply knows
(``ai_replies.rules``). An answer that is not on the list any more is none.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Final

from ac_platform.lead_desk.company_profile.trades import OTHER, Branch, Trade, trades
from ac_platform.lead_desk.one_sale import Earns

KEY: Final = "company_profile"


def stored(config: Mapping[str, Any]) -> dict[str, Any]:
    raw = config.get(KEY)
    return dict(raw) if isinstance(raw, Mapping) else {}


def answers_of(profile: Mapping[str, Any]) -> dict[str, dict[str, Any]]:
    raw = profile.get("answers")
    if not isinstance(raw, Mapping):
        return {}
    return {
        str(key): dict(item)
        for key, item in raw.items()
        if isinstance(item, Mapping) and item.get("state") in ("typed", "confirmed", "later")
    }


def value_of(answers: Mapping[str, Mapping[str, Any]], question: str) -> dict[str, Any]:
    value = answers.get(question, {}).get("value")
    return dict(value) if isinstance(value, Mapping) else {}


def trade_of(config: Mapping[str, Any]) -> tuple[Trade | None, Branch | None]:
    """The kind of business and the closest one of it, as far as they were answered."""
    answers = answers_of(stored(config))
    trade = trades().get(value_of(answers, "sells").get("trade"))
    return trade, trade.branch(value_of(answers, "closest").get("branch")) if trade else None


def own_words(config: Mapping[str, Any]) -> str:
    """What was typed under "Something else"."""
    words = value_of(answers_of(stored(config)), "sells").get("words")
    return words if isinstance(words, str) else ""


def earns(config: Mapping[str, Any]) -> Earns | None:
    """Whose money a sale is. "part", a broker or an agent: one sale is worth to him what he
    earns on it, and the amount of a Won lead may well be the whole price. None: the company has
    not said what it sells, or which of a trade's kinds it is where they differ in this."""
    trade, branch = trade_of(config)
    if trade is None or trade.id == OTHER:
        return None
    if trade.sale_of(branch).money == "earning":
        return "part"
    if branch is None and any(trade.sale_of(one).money == "earning" for one in trade.branches):
        return None
    return "all"


__all__ = [
    "KEY",
    "OTHER",
    "answers_of",
    "earns",
    "own_words",
    "stored",
    "trade_of",
    "value_of",
]
