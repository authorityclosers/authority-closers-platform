"""The first "hi": the person who connects a number writes to it from their own WhatsApp.

The page opens WhatsApp with a short line that carries the number's own four figures. When
that line comes in it is known for a test: it makes nobody a lead, and it is answered once
(``setup.answer``), so the person sees both ways work without a template or a payment
method: they wrote first, so an answer is allowed for 24 hours, and Meta's first 1,000 of a
month are free.
"""

from __future__ import annotations

import re
import secrets
from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import Any, Final
from urllib.parse import quote

KEY: Final[str] = "hello"  # in a number's config: {"figures", "from", "heard": [...]}
WORDS: Final[str] = "Hi, test {figures}"
_SAYS: Final[re.Pattern[str]] = re.compile(r"^\W*hi\W+test\W+([0-9]{4})\W*$", re.IGNORECASE)
LASTS: Final[timedelta] = timedelta(days=7)
MOST: Final[int] = 10  # answers for one number: enough for a few phones


def fresh(now: datetime) -> dict[str, Any]:
    return {
        "figures": f"{1000 + secrets.randbelow(9000)}",
        "from": now.isoformat(),
        "heard": [],
    }


def link(display_number: str, figures: str) -> str | None:
    """Opens WhatsApp at this number with the line typed in."""
    digits = re.sub(r"[^0-9]", "", display_number)
    if len(digits) < 8:
        return None
    return f"https://wa.me/{digits}?text={quote(WORDS.format(figures=figures))}"


def is_it(config: Mapping[str, Any] | None, words: str | None, now: datetime) -> bool:
    """These words are the line for this number."""
    mine = (config or {}).get(KEY)
    if not isinstance(mine, Mapping) or not words:
        return False
    said = _SAYS.fullmatch(" ".join(words.split()))
    if said is None or said.group(1) != mine.get("figures"):
        return False
    try:
        since = datetime.fromisoformat(str(mine.get("from")))
    except ValueError:
        return False
    return now - since <= LASTS
