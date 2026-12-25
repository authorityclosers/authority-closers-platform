"""The time somebody asks to be called, met or written to: "Call me tomorrow at 5", "kal shaam
5 baje", "उद्या ५ वाजता". Read from the words alone, in India time; a time that is not plainly
there, or has passed, gives nothing.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Final

from ac_platform.lead_desk.ai_replies import intent
from ac_platform.lead_desk.hours import IST, WorkHours, day_spans

_DAY_NAMES: Final[tuple[str, ...]] = (
    r"mon(?:day)?|somva+r|सोमवार\S*",
    r"tue(?:s(?:day)?)?|mangalva+r|मंगलवार|मंगळवार\S*",
    r"wed(?:nesday)?|budhva+r|बुधवार\S*",
    r"thu(?:rs(?:day)?)?|guruva+r|गुरुवार\S*|गुरूवार",
    r"fri(?:day)?|shukrava+r|शुक्रवार\S*",
    r"sat(?:urday)?|shaniva+r|शनिवार\S*",
    r"sun(?:day)?|raviva+r|itva+r|रविवार\S*|इतवार",
)
_TODAY: Final = re.compile(r"(?<!\S)(?:today|tonight|aaj|आज)(?!\S)")
_TOMORROW: Final = re.compile(r"(?<!\S)(?:tomorrow|tmrw|tmr|tomm?orow|kal|udya|कल|उद्या)(?!\S)")
_AFTER: Final = re.compile(r"(?<!\S)(?:day after tomorrow|parso|parson|parva|परसों|परवा)(?!\S)")
_DAYS: Final = tuple(re.compile(rf"(?<!\S)(?:{names})(?!\S)") for names in _DAY_NAMES)
NIGHT: Final = 20
_PART: Final[tuple[tuple[re.Pattern[str], int], ...]] = tuple(
    (re.compile(rf"(?<!\S)(?:{words})(?!\S)"), hour)
    for words, hour in (
        (r"morning|subah|sakali|सुबह|सकाळी", 10),
        (r"noon|dopahar|dupari|दोपहर|दुपारी", 12),
        (r"afternoon", 15),
        (r"evening|sha+m|sham|sandhyakali|शाम|संध्याकाळी|सायंकाळी", 18),
        (r"night|tonight|raat|ratri|रात|रात्री", NIGHT),
    )
)
CLOCK: Final = re.compile(
    r"(?<![\w:.])(?P<hour>\d{1,2})(?:[:.](?P<minute>[0-5]\d))? ?"
    r"(?P<half>a ?m|p ?m)?(?P<word> ?(?:o'?clock|baje|bje|vajta|wajta|बजे|वाजता|वाजले))?"
    r"(?![\w:%]| ?(?:bhk|rk|lakh|lac|cr|crore|k|sq|people|days?|weeks?|months?|years?|th|st|nd|rd))"
)
_IN: Final = re.compile(
    r"(?<!\S)(?:in|after) (?P<n>\d{1,2}|an|half an|one|two) "
    r"(?P<unit>min(?:ute)?s?|hours?|hrs?)(?!\S)"
    r"|(?<!\S)(?P<m>\d{1,2}|ek|aadhe|do|एक|दो) (?P<munit>min(?:ute)?s?|ghante|ghanta|taas|tasat|"
    r"मिनट|मिनिट\S*|घंटे|घंटा|तास\S*) ?(?:baad|bad|me|mein|ne|nantar|में|बाद|नंतर|नी)?(?!\S)"
)
_PAST: Final = re.compile(
    r"(?<!\S)(?:yesterday|was|were|called|came|visited|tha|thi|the hum|kiya|hua|aaya|kela|"
    r"था|थी|किया|केला|केले|काल)(?!\S)"
)
_WISH: Final = re.compile(
    r"(?<!\S)(?:call(?= (?:at|by|on|after))|message|msg|text|whatsapp|ping|"
    r"remind|talk|baat|free|available|bol\S*|connect|"
    r"follow|मैसेज|मेसेज|बात|बोल\S*)(?!\S)"
)
_NUMBER: Final[dict[str, float]] = {
    "an": 1, "one": 1, "ek": 1, "एक": 1, "half an": 0.5, "aadhe": 0.5, "two": 2, "do": 2, "दो": 2,
}  # fmt: skip


@dataclass(frozen=True, slots=True)
class Asked:
    at: datetime
    # "today 5:00 pm", "tomorrow 5:00 pm", "Sunday 11:00 am"
    words: str
    exact: bool = True  # False: only the day was said


def clock(at: datetime) -> str:
    local = at.astimezone(IST)
    return f"{local.hour % 12 or 12}:{local.minute:02d} {'am' if local.hour < 12 else 'pm'}"


def day(at: datetime, now: datetime) -> str:
    local, today = at.astimezone(IST).date(), now.astimezone(IST).date()
    if local == today:
        return "today"
    if local == today + timedelta(days=1):
        return "tomorrow"
    if local < today + timedelta(days=7):
        return local.strftime("%A")
    return f"{local.day} {local.strftime('%b')}"


def words(at: datetime, now: datetime) -> str:
    return f"{day(at, now)} {clock(at)}"


def _hour(said: str) -> tuple[int, int] | None:
    """The clock time they name; a bare 1 to 7 is the afternoon's, as people say it. Twelve at
    night ends that day: 24."""
    part = next((hour for pattern, hour in _PART if pattern.search(said)), None)
    for match in CLOCK.finditer(said):
        hour, minute = int(match.group("hour")), int(match.group("minute") or 0)
        half = (match.group("half") or "").replace(" ", "")
        before = said[: match.start()].split()[-1:] or [""]
        named = half or match.group("word") or match.group("minute")
        if not named and part is None and before[0] not in ("at", "by", "around", "after", "@"):
            continue
        if hour > 23 or hour == 0 or (half and hour > 12):
            continue
        if half == "pm" and hour < 12:
            hour += 12
        elif half == "am" and hour == 12:
            hour = 24 if part == NIGHT else 0
        elif not half and hour == 12 and part == NIGHT:
            hour = 24
        elif not half and hour < 12:
            late = part is not None and part >= 12
            if late or (part is None and hour <= 7):
                hour += 12
        return hour, minute
    return (part, 0) if part is not None else None


def flat(text: str) -> str:
    return " ".join(re.sub(r"[,;!?()\"\n\u0964]+|\.(?!\d)", " ", intent.plain(text)).split())


def _ahead(said: str, local: datetime) -> int | None:
    """How many days ahead the day they name is."""
    if _AFTER.search(said):
        return 2
    if _TOMORROW.search(said):
        return 1
    if _TODAY.search(said):
        return 0
    for number, pattern in enumerate(_DAYS):
        if pattern.search(said):
            return (number - local.weekday()) % 7 or 7
    return None


@dataclass(frozen=True, slots=True)
class Hour:
    """An hour they named, as they said it: "4" may be either half of the day."""

    hour: int
    minute: int
    half: str = ""

    def fits(self, at: datetime) -> bool:
        local = at.astimezone(IST)
        if local.minute != self.minute or local.hour % 12 != self.hour % 12:
            return False
        if self.hour > 12:
            return local.hour == self.hour
        return not self.half or (local.hour >= 12) == (self.half == "pm")


@dataclass(frozen=True, slots=True)
class Named:
    """What a short answer says about a time, each part only when it is there."""

    day: date | None
    hours: tuple[Hour, ...]
    part: int | None  # the hour a word such as "evening" stands for


def named(said: str, now: datetime) -> Named:
    """The day, the hours and the part of the day in words that went through ``flat``."""
    local = now.astimezone(IST)
    ahead = _ahead(said, local)
    hours = tuple(
        Hour(hour, int(match.group("minute") or 0), (match.group("half") or "").replace(" ", ""))
        for match in CLOCK.finditer(said)
        if 1 <= (hour := int(match.group("hour"))) <= 23
    )
    part = next((hour for pattern, hour in _PART if pattern.search(said)), None)
    day_ = local.date() + timedelta(days=ahead) if ahead is not None else None
    return Named(day_, hours, part)


def without_time(said: str) -> str:
    """The words beside the day and the hour."""
    rest = CLOCK.sub(" ", said)
    for pattern in (_AFTER, _TOMORROW, _TODAY, *_DAYS, *(one for one, _ in _PART)):
        rest = pattern.sub(" ", rest)
    return " ".join(rest.split())


def asked(text: str | None, now: datetime) -> Asked | None:
    """When they want to hear from us, from one message."""
    if not text:
        return None
    said = flat(text)
    if _PAST.search(said):
        return None
    local = now.astimezone(IST)
    wish = intent.wants_call(text) or intent.wants_visit(text) or bool(_WISH.search(said))
    soon = _IN.search(said)
    if soon is not None and wish:
        number = soon.group("n") or soon.group("m")
        unit = soon.group("unit") or soon.group("munit")
        amount = float(number) if number.isdigit() else _NUMBER.get(number, 1)
        by = (
            timedelta(minutes=amount)
            if unit.startswith(("min", "मिन"))
            else timedelta(hours=amount)
        )
        at = (now + by).replace(second=0, microsecond=0)
        return Asked(at, words(at, now)) if timedelta(minutes=5) <= by else None
    ahead = _ahead(said, local)
    hour = _hour(said)
    if (ahead is None and hour is None) or not (wish or (ahead is not None and hour is not None)):
        return None
    if hour is None and ahead == 0:
        return None
    clock_at = hour or (11, 0)
    at = local.replace(hour=clock_at[0] % 24, minute=clock_at[1], second=0, microsecond=0)
    at += timedelta(days=(ahead or 0) + clock_at[0] // 24)
    if at < now + timedelta(minutes=5):
        if ahead is not None:
            return None
        at += timedelta(days=1)
    return Asked(at.astimezone(now.tzinfo), words(at, now), exact=hour is not None)


# ----- when we write back, as we told them ----------------------------------------------------

EVENING: Final = time(18)
HALF: Final = timedelta(minutes=30)


def _next_half(at: datetime) -> datetime:
    whole = at.replace(minute=0, second=0, microsecond=0)
    return whole + -(-(at - whole) // HALF) * HALF


def write_back(hours: WorkHours, now: datetime, *, day: date | None = None) -> datetime:
    """A time for the answer we owe: six today inside the work hours, an hour from now when that
    is later, never in a break; too late for that, or on a day off, when work starts next.
    ``day``: not before that one."""
    local = now.astimezone(IST)
    today = local.date()
    first = max(day or today, today)
    # Every week has a work day, and a day off takes away one of them at most.
    for ahead in range(8 + 7 * len(hours.days_off)):
        on = first + timedelta(days=ahead)
        spans = [
            (datetime.combine(on, low, tzinfo=IST), datetime.combine(on, high, tzinfo=IST))
            for low, high in day_spans(hours, on)
        ]
        if not spans:
            continue
        opens, last = spans[0][0], spans[-1][1] - HALF
        if on > today or local + HALF <= opens:
            return opens.astimezone(now.tzinfo)
        evening = datetime.combine(on, EVENING, tzinfo=IST)
        at = max(_next_half(local + 2 * HALF), min(evening, last), opens)
        at = next((max(at, low) for low, high in spans if at < high), at)
        if at <= last:
            return at.astimezone(now.tzinfo)
    return now + timedelta(days=1)  # unreachable: some day soon is a work day


def promised(text: str, said_at: datetime, hours: WorkHours, now: datetime) -> datetime:
    """When to write back after this message of ours: at the time it names, else ``write_back``,
    not before the day it names."""
    named = asked(text, said_at)
    if named is not None and named.exact and named.at > now:
        return named.at
    local = said_at.astimezone(IST)
    ahead = _ahead(flat(text), local)
    day = local.date() + timedelta(days=ahead) if ahead is not None else None
    return write_back(hours, now, day=day)
