"""The 19:00 capture reminder's words, and how the bell shows it.

One card, one truth (orchestrator, 31 Oct 2026): the live "N calls not recorded" corner card
(capture-setup/recording-check.tsx, off Home, from Home's own calls) is the one that pops up.
This reminder stays in the bell, never a pop-up, and names its own day, so an unread one from
yesterday never says "today". Rows written before this rule (urgent, "N calls today have no
recording: fix") read the same way; nothing stored changes.
"""

from __future__ import annotations

import re
from datetime import date
from uuid import UUID

KEY = "capture-missing:"
# The words before the rule; a dated title is left as it is.
OLD = re.compile(r"(\d+) calls? today ha(?:s|ve) no recording")


def reminder_key(tenant: UUID, day: date) -> str:
    """One reminder per seller and India day (the bell ledger dedupes on it)."""
    return f"{KEY}{tenant}:{day.isoformat()}"


# Honest about when it comes (phone personas ph1-53, 1 Nov 2026: no card for today's five
# calls without a recording, because it comes only at 19:00).
BODY = "Comes at 7 pm. Today's are in Calls."


def words(count: int, day: date, incoming: int = 0) -> tuple[str, str]:
    """``count`` calls the seller made that day and ``incoming`` ones they answered have no
    recording: said together, as the calls it opens are listed."""
    every = count + incoming
    if every <= 0:
        return f"{day.day} {day:%b}: every call has its recording now", BODY
    noun = "call" if every == 1 else "calls"
    if count <= 0:
        return f"{day.day} {day:%b}: {incoming} incoming {noun} had no recording", BODY
    part = f", {incoming} of them incoming" if incoming > 0 else ""
    return f"{day.day} {day:%b}: {every} {noun} had no recording{part}", BODY


def reminder_day(dedupe_key: str | None) -> date | None:
    """The India day a capture reminder is about, or None for any other notification."""
    if not dedupe_key or not dedupe_key.startswith(KEY):
        return None
    try:
        return date.fromisoformat(dedupe_key.rsplit(":", 1)[-1])
    except ValueError:
        return None


def calls_href(day: date) -> str:
    """Calls, opened at that day's calls without a recording and their fix (ph1-27)."""
    return f"/analysis/calls?no-recording={day.isoformat()}"


def as_bell(
    dedupe_key: str | None,
    title: str,
    urgent: bool,
    href: str | None = None,
    count: int | None = None,
    incoming: int = 0,
) -> tuple[str, bool, str | None]:
    """The bell's title, urgency and link for a stored notification: a capture reminder is
    never urgent (urgent ones pop up), always names its own day, and its See why opens
    that day's calls without a recording (phone personas ph1-27, 1 Nov 2026: it went to
    Settings, which looked like it did nothing). ``count`` and ``incoming``, that day's
    calls without a recording counted now, are the title's numbers, so the card and the
    calls it opens agree (ph1-53: the card said 4, the calls it opened none)."""
    if not dedupe_key or not dedupe_key.startswith(KEY):
        return title, urgent, href
    day = reminder_day(dedupe_key)
    if day is None:
        return title, False, href
    if count is not None:
        return words(count, day, incoming)[0], False, calls_href(day)
    old = OLD.match(title)
    return (words(int(old.group(1)), day)[0] if old else title), False, calls_href(day)
