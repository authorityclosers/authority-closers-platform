"""Waiting time in the company's own work hours: the part of a wait the team was open.

A lead that comes at night starts its clock when work starts; one that comes just before
closing keeps the minutes already gone and goes on the next work day. A call before opening
waited nothing. ``hours.working_minutes`` stops after two weeks, enough for an alert; a
report looks back months, so this one goes all the way, and quickly: the open time of all
days is one running sum, kept per set of work hours.
"""

from __future__ import annotations

from bisect import bisect_right
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from functools import lru_cache
from typing import Final

from ac_platform.lead_desk import hours as work_hours

_EPOCH: Final = datetime(1970, 1, 1, tzinfo=UTC)
_EPOCH_DAY: Final = date(1970, 1, 1).toordinal()
_SECOND: Final = 1_000_000
_DAY: Final = 86_400 * _SECOND
_MINUTE: Final = 60 * _SECOND
# How many days the running sum grows by when a moment lies outside it.
_MORE_DAYS: Final = 400

# First and last day known, then of each open stretch: its start, its end, and the open time
# before it.
_Table = tuple[int, int, list[int], list[int], list[int]]


def _moment(at: datetime) -> int:
    """Microseconds since 1970, whole numbers, so fifteen minutes are exactly fifteen."""
    gone = at - _EPOCH
    return (gone.days * 86_400 + gone.seconds) * _SECOND + gone.microseconds


def _when(moment: int) -> datetime:
    return _EPOCH + timedelta(microseconds=moment)


class _Calendar:
    """One company's open time, day after day."""

    __slots__ = ("hours", "table")

    def __init__(self, hours: work_hours.WorkHours) -> None:
        # Breaks that fill the whole day would leave no work time at all, and then nothing could
        # be early or late: the hours count without them, as the report's own page says them.
        every_day = replace(hours, days=tuple(range(7)), days_off=())
        if not work_hours.day_spans(every_day, date.fromordinal(_EPOCH_DAY)):
            hours = replace(hours, breaks=())
        self.hours = hours
        self.table: _Table | None = None

    def around(self, low: int, high: int) -> _Table:
        """The running sum over at least these moments."""
        first = low // _DAY + _EPOCH_DAY - 2
        last = high // _DAY + _EPOCH_DAY + 2
        table = self.table
        if table is not None:
            if table[0] <= first and last <= table[1]:
                return table
            first, last = min(first, table[0]), max(last, table[1])
        table = self._build(first - _MORE_DAYS, last + _MORE_DAYS)
        self.table = table
        return table

    def _build(self, first: int, last: int) -> _Table:
        opens: list[int] = []
        shuts: list[int] = []
        before: list[int] = []
        total = 0
        for number in range(first, last + 1):
            day = date.fromordinal(number)
            for low, high in work_hours.day_spans(self.hours, day):
                begin = _moment(datetime.combine(day, low, tzinfo=work_hours.IST))
                close = _moment(datetime.combine(day, high, tzinfo=work_hours.IST))
                opens.append(begin)
                shuts.append(close)
                before.append(total)
                total += close - begin
        return first, last, opens, shuts, before


@lru_cache(maxsize=64)
def _calendar(hours: work_hours.WorkHours) -> _Calendar:
    return _Calendar(hours)


def _open_before(table: _Table, moment: int) -> int:
    """The open time up to a moment."""
    _, _, opens, shuts, before = table
    place = bisect_right(opens, moment) - 1
    if place < 0:
        return 0
    return before[place] + min(moment, shuts[place]) - opens[place]


def waited(hours: work_hours.WorkHours, since: datetime, until: datetime) -> int:
    """Whole work minutes between two moments."""
    if until <= since:
        return 0
    low, high = _moment(since), _moment(until)
    table = _calendar(hours).around(low, high)
    return (_open_before(table, high) - _open_before(table, low)) // _MINUTE


def deadline(hours: work_hours.WorkHours, since: datetime, minutes: int) -> datetime:
    """The moment ``minutes`` of work time after ``since`` have passed; with none, ``since``
    itself or the next opening, and ``since`` where nobody ever works."""
    calendar = _calendar(hours)
    low = _moment(since)
    table = calendar.around(low, low)
    _, _, opens, shuts, before = table
    if not opens:
        return since
    if minutes <= 0:
        place = bisect_right(shuts, low)
        return _when(max(low, opens[place])) if place < len(opens) else since
    target = _open_before(table, low) + minutes * _MINUTE
    while before[-1] + shuts[-1] - opens[-1] < target:
        # A wait of more than a year: look further ahead.
        table = calendar.around(low, shuts[-1] + _MORE_DAYS * _DAY)
        _, _, opens, shuts, before = table
        target = _open_before(table, low) + minutes * _MINUTE
    place = bisect_right(before, target - 1) - 1
    return _when(opens[place] + target - before[place])


def in_time(hours: work_hours.WorkHours, since: datetime, minutes: int) -> datetime:
    """Everything before this moment came within ``minutes`` whole work minutes of ``since``:
    the minute itself still counts, and so does the night after it."""
    return deadline(hours, since, minutes + 1)
