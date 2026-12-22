"""Which rows of a connected Google Sheet are handled already (22 Dec 2026).

A sheet is read whole every ten minutes. A row is told by its person (their phone, else their
email, else their name with company and city), never by its text: a corrected cell, a new
column or another order of rows changes nothing on a lead. A person's second row is a new
enquiry, once, because the sheet then holds more of their rows than were handled.

The handled rows are kept on the source itself (``LeadSource.config``), one short hash and a
count per person. A row that leaves the sheet is remembered for two more days, so rows cut and
put back (or a sheet read in the middle of that) are not enquiries either.
"""

from __future__ import annotations

import base64
import hashlib
from collections import Counter
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any, Final

from ac_platform.lead_desk.capture import extract

SHEET_ROWS: Final[int] = 20_000  # rows read from one sheet
PASS_ROWS: Final[int] = 2_000  # new rows filed in one pass; the next pass goes on
SHEET_BYTES: Final[int] = 8 * 1024 * 1024
KEEP_GONE: Final[int] = 2 * 86400

ROWS, GONE, MORE, DIGEST, READ = "rows", "rows_gone", "more", "digest", "read"
LEARNING = "learning"  # an older connection's first reading, until its last row
REST = "rest"  # part of a long list is still to come, also after a try that failed


def person(row: Mapping[str, Any], default_country: str) -> str | None:
    """Who a row is about, as a short hash; None for a row that names nobody."""
    found = extract(row, None, default_country=default_country)
    if found.phone:
        who = f"p:{found.phone}"
    elif found.email:
        who = f"e:{found.email}"
    elif found.name:
        who = "n:" + "|".join(
            (value or "").casefold() for value in (found.name, found.company, found.city)
        )
    else:
        return None
    return base64.urlsafe_b64encode(hashlib.sha256(who.encode()).digest()[:9]).decode()


def _counts(value: object) -> dict[str, int]:
    if not isinstance(value, Mapping):
        return {}
    return {str(key): count for key, count in value.items() if isinstance(count, int) and count > 0}


@dataclass(slots=True)
class Handled:
    """The rows handled so far, and this reading's rows as they are met."""

    known: bool  # whether this sheet's rows were remembered before
    before: dict[str, int]
    gone: dict[str, tuple[int, int]]  # count, and when the rows left the sheet
    met: Counter[str] = field(default_factory=Counter)
    filed: Counter[str] = field(default_factory=Counter)

    @classmethod
    def of(cls, config: Mapping[str, Any], now: int) -> Handled:
        gone: dict[str, tuple[int, int]] = {}
        stored = config.get(GONE)
        for key, value in (stored if isinstance(stored, Mapping) else {}).items():
            if (
                isinstance(value, list)
                and len(value) == 2
                and all(isinstance(item, int) for item in value)
                and now - value[1] < KEEP_GONE
            ):
                gone[str(key)] = (value[0], value[1])
        return cls(isinstance(config.get(ROWS), Mapping), _counts(config.get(ROWS)), gone)

    def _count(self, who: str) -> int:
        return max(self.before.get(who, 0), self.gone.get(who, (0, 0))[0])

    def seen(self, who: str) -> bool:
        """Meets one row; True when it was handled in an earlier reading."""
        self.met[who] += 1
        return self.met[who] <= self._count(who)

    def done(self, who: str) -> None:
        self.filed[who] += 1

    def config(self, now: int) -> dict[str, Any]:
        """What to keep: the rows in the sheet now, and those that left it lately."""
        rows: dict[str, int] = {}
        gone: dict[str, list[int]] = {}
        for who in {*self.before, *self.gone, *self.met}:
            handled = self._count(who) + self.filed[who]
            here = min(self.met[who], handled)
            if here:
                rows[who] = here
            if handled > here:
                gone[who] = [handled, self.gone[who][1] if who in self.gone else now]
        return {ROWS: rows, GONE: gone}


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()[:32]


__all__ = [
    "DIGEST",
    "GONE",
    "KEEP_GONE",
    "LEARNING",
    "MORE",
    "PASS_ROWS",
    "READ",
    "REST",
    "ROWS",
    "SHEET_BYTES",
    "SHEET_ROWS",
    "Handled",
    "digest",
    "person",
]
