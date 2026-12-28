"""The time somebody asks to be called, met or written to: "Call me tomorrow at 5", "kal shaam
5 baje", "उद्या ५ वाजता". Read from the words alone, in India time; a time that is not plainly
there, or has passed, gives nothing.
"""

from __future__ import annotations

import re
from collections.abc import Iterator, Sequence
from contextlib import suppress
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from functools import partial
from typing import Final

from ac_platform.lead_desk.ai_replies import intent
from ac_platform.lead_desk.hours import IST, WorkHours, day_spans

# "Mangalvar", "mangalwar", and with an ending: "somvarla", "budhwarchya".
_VAR: Final = r"[vw]a+r(?:i|la|chy?[aei])?"
_DAY_NAMES: Final[tuple[str, ...]] = (
    rf"mon(?:day)?|so+m{_VAR}|सोमवार\S*",
    rf"tue(?:s(?:day)?)?|mangal{_VAR}|मंगलवार\S*|मंगळवार\S*",
    rf"wed(?:nesday)?|budh{_VAR}|बुधवार\S*",
    rf"thu(?:rs(?:day)?)?|guru{_VAR}|brihaspati{_VAR}|गुरुवार\S*|गुरूवार\S*|बृहस्पतिवार\S*",
    rf"fri(?:day)?|shu(?:k|kk)ra?{_VAR}|शुक्रवार\S*",
    rf"sat(?:urday)?|shani{_VAR}|शनिवार\S*",
    rf"sun(?:day)?|ravi{_VAR}|it{_VAR}|रविवार\S*|इतवार\S*",
)
_TODAY: Final = re.compile(r"(?<!\S)(?:today|tonight|aaj|आज)(?!\S)")
_TOMORROW: Final = re.compile(
    r"(?<!\S)(?:tomorrow|tmrw|tmr|tomm?orow|kal|udh?ya(?:la)?|कल|उद्या(?:ला)?)(?!\S)"
)
_AFTER: Final = re.compile(
    r"(?<!\S)(?:day after tomorrow|parso|parson|parva(?:la)?|परसों|परवा(?:ला)?)(?!\S)"
)
_DAYS: Final = tuple(re.compile(rf"(?<!\S)(?:{names})(?!\S)") for names in _DAY_NAMES)
NIGHT: Final = 20
SMALL_HOURS: Final = 5  # "raat 2 baje" is no afternoon
_PART: Final[tuple[tuple[re.Pattern[str], int], ...]] = tuple(
    (re.compile(rf"(?<!\S)(?:{words})(?!\S)"), hour)
    for words, hour in (
        (r"early morning|dawn|paha?a?te\S*|bhor|tadke|पहाटे\S*|भोर|तड़के|तडके", 7),
        (r"morning|sub(?:ah?|ha|eh|h)|sa[vwb]ere|sakali?|सुबह|सवेरे|सबेरे|सकाळी?", 10),
        (r"noon|dopahar|dupari?|दोपहर|दुपारी?", 12),
        (r"afternoon", 15),
        (r"evening|sha+m|sham|sandhyakali?|शाम|संध्याकाळी?|सायंकाळी?", 18),
        # "Rat" alone may be the animal: beside an hour, or with an ending, it is the night.
        (
            r"night|tonight|raat|raa?tri|raa?tila|rat(?= (?:(?:ke|ko|la|me|mein) )?\d)|"
            r"rat(?= (?:ko|la|me|mein)(?!\S))|रात|रात्री",
            NIGHT,
        ),
    )
)
CLOCK: Final = re.compile(
    r"(?<![\w:.])(?P<hour>\d{1,2})(?:[:.](?P<minute>[0-5]\d))? ?"
    r"(?P<half>a ?m|p ?m)?(?P<word> ?(?:o ?'?clock|baje|bje|vajta|wajta|बजे|वाजता|वाजले))?"
    r"(?![\w:%]| ?(?:bhk|rk|lakhs?|lacs?|cr|crores?|k|sq\w*|people|log|lok|sales\w*|engineers?|"
    r"agents?|callers?|staff|ladk\w*|members?|employees?|counsell?ors?|सेल्स|इंजिनि|इंजीनि|लोग|लोक|"
    r"लड़के|लड़कियां|एजंट|एजेंट|काउन्से|काउंस|days?|weeks?|months?|years?|"
    r"th|st|nd|rd)(?!\w))"
)
_IN: Final = re.compile(
    r"(?<!\S)(?:in|after) (?P<n>\d{1,2}|an|half an|one|two) "
    r"(?P<unit>min(?:ute)?s?|hours?|hrs?)(?!\S)"
    r"|(?<!\S)(?P<m>\d{1,2}|ek|aadhe|do|एक|दो) (?P<munit>min(?:ute)?s?|ghant(?:[aeo]|ya\w*)|"
    r"ta+s(?:at?|a?n\w*)?|मिनट|मिनिट\S*|घंटे|घंटा|घंट्या\S*|तास\S*) ?"
    r"(?P<then>baad|bad|me|mein|ne|nantar|में|बाद|नंतर|नी)?(?!\S)"
)
_PAST: Final = re.compile(
    r"(?<!\S)(?:yesterday|was|were|called|came|visited|tha|thi|the hum|kiya|hua|aaya|kela|"
    r"था|थी|किया|केला|केले|काल|"
    r"(?:last|previous|pichh?l[aei]|gay[aei]|gel(?:ya|a|i)|maagch\S*|magch\S*|पिछल[ाेी]|गेल्या|"
    r"मागच\S*) (?:mon|tue|wed|thu|fri|sat|sun|som|so+mv|mangal|budh|guru|shuk|shani|ravi|itv|"
    r"week|month|night|evening|hafte|mahine|सोम|मंगल|मंगळ|बुध|गुरु|शुक्र|शनि|रवि|हफ्ते|आठवड)\S*|"
    r"(?:visit|call|baat|meeting|demo|booking|survey|विजिट|व्हिजिट|कॉल|बात|मीटिंग|डेमो) "
    r"(?:ki|kee|kari|की)"
    r"(?= (?:hai|h|thi|tha|है|थी)(?!\S)|$))(?!\S)"
)
_WISH: Final = re.compile(
    r"(?<!\S)(?:call(?= (?:at|by|on|after))|message|msg|text|whatsapp|ping|"
    r"remind|talk|baat|free|available|bol\S*|connect|"
    r"follow|मैसेज|मेसेज|बात|बोल\S*)(?!\S)"
)
_NUMBER: Final[dict[str, float]] = {
    "an": 1, "one": 1, "ek": 1, "एक": 1, "half an": 0.5, "aadhe": 0.5, "two": 2, "do": 2, "दो": 2,
}  # fmt: skip


# "5 Jan", "Jan 5th", "5 जानेवारी": the twelve months, the first one first.
_MONTHS: Final[tuple[str, ...]] = (
    r"jan(?:uary)?|जनवरी|जानेवारी",
    r"feb(?:ruary)?|फरवरी|फेब्रुवारी",
    r"mar(?:ch)?|मार्च",
    r"apr(?:il)?|अप्रैल|एप्रिल",
    r"may|मई|मे",
    r"june?|जून",
    r"july?|जुलाई|जुलै",
    r"aug(?:ust)?|अगस्त|ऑगस्ट",
    r"sept?(?:ember)?|सितंबर|सप्टेंबर",
    r"oct(?:ober)?|अक्टूबर|ऑक्टोबर",
    r"nov(?:ember)?|नवंबर|नोव्हेंबर",
    r"dec(?:ember)?|दिसंबर|डिसेंबर",
)
_MONTH: Final = "|".join(_MONTHS)
# The year behind a month's name: "2028", "'28", and "28" where nothing is counted by it.
_YEAR: Final = (
    r"(?:(?:19|20)\d\d|'\d\d|(?:2[4-9]|3\d)(?= ?(?:$|at |on |by |around |ko |la |ला |को |\d)))"
)
_DATE: Final = re.compile(
    rf"(?<!\S)(?:(?P<day>\d{{1,2}})(?:st|nd|rd|th)? ?(?:of )?(?P<month>{_MONTH})(?:ला|la)?"
    rf"(?: ?(?P<year>{_YEAR})(?:ला|la)?)?|"
    rf"(?P<month2>{_MONTH}) (?P<day2>\d{{1,2}})(?:st|nd|rd|th)?(?! ?(?:am|pm|baje|vajta|बजे|"
    rf"वाजता))(?: (?P<year2>{_YEAR}))?|"
    # "5/1/2028", "05-01-28", "5.1.2028", "2028-01-05"
    r"(?P<day7>\d{1,2}) ?(?P<sep>[-/.]) ?(?P<number7>\d{1,2}) ?(?P=sep) ?(?P<year7>(?:19|20)?\d\d)|"
    r"(?P<year8>20\d\d)(?P<sep8>[-/.])(?P<number8>\d{1,2})(?P=sep8)(?P<day8>\d{1,2})|"
    r"(?!24/7)(?P<day3>\d{1,2})/(?P<number>\d{1,2})(?! ?bhk)|"
    # "11th" alone may be a class or a floor.
    r"on (?:the )?(?P<day4>\d{1,2})(?:st|nd|rd|th)|(?P<day5>\d{1,2})(?:st|nd|rd|th)(?= at )|"
    r"(?P<day6>\d{1,2})(?:st|nd|rd|th)? ?(?:ta+ri?kh|तारीख)\S*)(?!\S)"
)
# "5 Jan, 2028": one date.
_ITS_YEAR: Final = re.compile(
    rf"(?<!\S)((?:\d{{1,2}}(?:st|nd|rd|th)? ?(?:of )?(?:{_MONTH})(?:ला|la)?|"
    rf"(?:{_MONTH}) \d{{1,2}}(?:st|nd|rd|th)?)) ?,\s*((?:19|20)\d\d)(?!\d)"
)
# A number said in letters counts only as an hour: "अकरा वाजता", "gyarah baje".
_SAID_HOUR: Final[tuple[str, ...]] = (
    *("one|ek|एक", "two|don|दो|दोन", "three|teen|तीन", "four|cha+r|चार", "five|pa+n?ch|पांच|पाच"),
    *("six|chhe|saha|छह|छः|सहा", "seven|sa+t|सात", "eight|a+th|आठ", "nine|nau|नौ|नऊ"),
    *("ten|das|daha|दस|दहा", "eleven|gya+rah|akra|ग्यारह|अकरा", "twelve|ba+rah?|बारह|बारा"),
)
_CLOCK_WORD: Final = r"o'clock|baje|bje|va+jta|wa+jta|बजे|वाजता"
# "The two o'clock one": the hour.
_OF_THE_HOUR: Final = re.compile(r"(?<!\S)(वाजता|va+jta|wa+jta)(?:च|ch)\S*")
_IN_LETTERS: Final = tuple(
    re.compile(rf"(?<!\S)(?:{names})(?= (?:{_CLOCK_WORD})(?!\S))") for names in _SAID_HOUR
)
# "Sade 5" is half past five, "sava 5" a quarter past, "paune 5" a quarter to.
_PARTLY: Final[tuple[tuple[re.Pattern[str], int], ...]] = tuple(
    (re.compile(rf"(?<!\S)(?:{words}) (\d{{1,2}})(?![\d:])"), minutes)
    for words, minutes in (
        (r"sa+d+h?e|साढे|साडे|half past", 30),
        (r"sa(?:va|wa)|सवा|quarter past", 15),
        (r"paune|पौने|पावणे|quarter to", -15),
    )
)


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
    # A year from now it is another "5 Jan".
    year = f" {local.year}" if local > today + timedelta(days=330) else ""
    return f"{local.day} {local.strftime('%b')}{year}"


def words(at: datetime, now: datetime) -> str:
    return f"{day(at, now)} {clock(at)}"


def _set(words: str) -> frozenset[str]:
    return frozenset(words.split())


# What may stand right behind an hour that has no "am" or "baje": "udya 12 la call kara".
_BEHIND_HOUR: Final = _set(
    "la ko pe par at on by for and also aur ani please pls plz call phone fon ring visit demo "
    "meeting me mala mujhe is works work suits ok okay fine good theek thik chalel chalega "
    "chalegi sharp today tomorrow aaj kal udya ला को पर कॉल फोन मला मुझे और आणि ठीक चालेल "
    "चलेगा आज कल उद्या book done confirm final pakka nakki hai aahe ahe kar karo kara rakho "
    "theva chahiye है आहे करो करा ठेवा"
)


def _is_day(word: str) -> bool:
    every = (_TOMORROW, _TODAY, _AFTER, *_DAYS, _A_MONTH)
    return bool(word) and any(pattern.fullmatch(word) for pattern in every)


_A_MONTH: Final = re.compile(_MONTH)


def _beside_a_day(said: str, match: re.Match[str]) -> bool:
    """ "Tomorrow 11": a bare number right behind a day (or before it: "11 tomorrow") is its hour,
    unless it counts something."""
    before = said[: match.start()].split()[-1:] or [""]
    behind = said[match.end() :].split()[:1] or [""]
    if behind[0] and behind[0] not in _BEHIND_HOUR and not _is_day(behind[0]):
        return False
    return _is_day(before[0]) or (not before[0] and _is_day(behind[0]))


def _hours(said: str) -> Iterator[tuple[int, int]]:
    """The clock times they name; a bare 1 to 7 is the afternoon's, as people say it. Twelve at
    night ends that day: 24, and "two at night" is two hours later."""
    part = next((hour for pattern, hour in _PART if pattern.search(said)), None)
    dates = [match.span() for match in _DATE.finditer(said)]
    for match in CLOCK.finditer(said):
        hour, minute = int(match.group("hour")), int(match.group("minute") or 0)
        half = (match.group("half") or "").replace(" ", "")
        before = said[: match.start()].split()[-1:] or [""]
        named = half or match.group("word") or match.group("minute")
        if not named and any(low <= match.start() < high for low, high in dates):
            continue
        called = before[0] in ("at", "by", "around", "after", "@") or _beside_a_day(said, match)
        if not named and part is None and not called:
            continue
        if hour > 23 or hour == 0 or (half and hour > 12):
            continue
        if half == "pm" and hour < 12:
            hour += 12
        elif half == "am" and hour == 12:
            hour = 24 if part == NIGHT else 0
        elif not half and hour == 12 and part == NIGHT:
            hour = 24
        elif part == NIGHT and hour <= SMALL_HOURS and half != "pm":
            hour += 24
        elif not half and hour < 12:
            late = part is not None and part >= 12
            if late or (part is None and hour <= 7):
                hour += 12
        yield hour, minute
    if part is not None:
        yield part, 0


def _hour(said: str) -> tuple[int, int] | None:
    return next(_hours(said), None)


def _spelled(said: str) -> str:
    """Hours said in letters or in quarters, as a clock shows them."""
    said = _OF_THE_HOUR.sub(r"\1", said)
    for number, pattern in enumerate(_IN_LETTERS, 1):
        said = pattern.sub(str(number), said)

    def exact(match: re.Match[str], more: int) -> str:
        whole = int(match.group(1)) * 60 + more
        return f"{whole // 60}:{whole % 60:02d}" if 0 < whole < 24 * 60 else match.group(0)

    for pattern, minutes in _PARTLY:
        said = pattern.sub(partial(exact, more=minutes), said)
    return said


def _read_dates(said: str, local: datetime) -> Iterator[date | None]:
    """Every date they name: in the year they give, over or not, else the next one of its kind.
    None: there is no such day."""
    for match in _DATE.finditer(said):
        found = match.groupdict()

        def of(kind: str, found: dict[str, str | None] = found) -> str:
            return next((one for name, one in found.items() if name.startswith(kind) and one), "")

        number, name = int(of("day")), of("month")
        month = (
            next(at for at, names in enumerate(_MONTHS, 1) if re.fullmatch(names, name))
            if name
            else int(of("number") or 0)
        )
        if year_ := of("year").strip("'"):
            year = int(year_) + (2000 if len(year_) == 2 else 0)
            try:
                yield date(year, month, number)
            except ValueError:
                yield None
            continue
        after = (local.year + local.month // 12, local.month % 12 + 1)
        tries = (
            [(local.year, month), (local.year + 1, month)]
            if month
            else [(local.year, local.month), after]
        )
        that = None
        for year, on in tries:
            with suppress(ValueError):
                if date(year, on, number) >= local.date():
                    that = date(year, on, number)
                    break
        yield that


def _dates(said: str, local: datetime) -> list[date]:
    return [one for one in _read_dates(said, local) if one is not None]


def no_such_day(said: str, now: datetime) -> bool:
    """ "31/2 at 11": the only day in it is none, so the hour alone says nothing."""
    local, said = now.astimezone(IST), _spelled(flat(said))
    read = list(_read_dates(said, local))
    return None in read and not _days_in(said, local)


def _parts(text: str) -> list[str]:
    """Their thoughts between commas and full stops, hours as a clock shows them."""
    cut = re.split(r"[,;!?\n\u0964]+|\.(?!\d)", _ITS_YEAR.sub(r"\1 \2", text))
    return [said for part in cut if (said := _spelled(flat(part)))]


def flat(text: str) -> str:
    return " ".join(re.sub(r"[,;!?()\"\n\u0964]+|\.(?!\d)", " ", intent.plain(text)).split())


def _ahead(said: str, local: datetime) -> int | None:
    """How many days ahead the day they name is."""
    if dates := _dates(said, local):
        return (dates[0] - local.date()).days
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
    rest = CLOCK.sub(" ", _DATE.sub(" ", _spelled(said)))
    for pattern in (_AFTER, _TOMORROW, _TODAY, *_DAYS, *(one for one, _ in _PART)):
        rest = pattern.sub(" ", rest)
    return " ".join(rest.split())


def without_a_while(said: str) -> str:
    """Without "in 2 hours" and "next week"."""
    return " ".join(_NEXT_WEEK.sub(" ", _IN.sub(" ", said)).split())


def spelled(text: str) -> str:
    """One thought on one line, its hours as a clock shows them."""
    return _spelled(flat(text))


_HALF_DAY: Final = re.compile(r"(?<=\d)( ?)([ap])\. ?m\b\.?", re.I)


def tidy(text: str) -> str:
    """ "8 p.m." as "8 pm": its dots end no sentence."""
    return _HALF_DAY.sub(r"\1\2m", text)


def _soon(said: re.Match[str]) -> timedelta:
    number = said.group("n") or said.group("m")
    unit = said.group("unit") or said.group("munit")
    amount = float(number) if number.isdigit() else _NUMBER.get(number, 1)
    in_minutes = unit.startswith(("min", "मिन"))
    return timedelta(minutes=amount) if in_minutes else timedelta(hours=amount)


_NOT_THEN: Final = re.compile(
    r"(?<!\S)(?:(?:don'?t|do not|never|not) (?:call|ring|phone|come|visit|contact|disturb)|"
    r"(?:call|phone|fon|कॉल|फोन|फ़ोन) (?:mat|na|nako|naka|मत|ना|नको|नका)(?: (?:kar\S*|कर\S*))?|"
    r"(?:call|phone|fon|कॉल|फोन|फ़ोन) kar(?:u|na) (?:naka|nako|mat))(?!\S)"
)


def asked(text: str | None, now: datetime) -> Asked | None:
    """When they want to hear from us, from one message. A time they refuse or doubt is none."""
    return hear(text, now).asked


def wishes(text: str) -> bool:
    """They ask for a call, a visit or a word with us."""
    asks = intent.wants_call(text) or intent.wants_visit(text)
    return asks or bool(_WISH.search(_spelled(flat(text))))


def read(text: str | None, now: datetime) -> Asked | None:
    """The time in these words, whatever is said of it."""
    if not text:
        return None
    said = _spelled(flat(text))
    if _PAST.search(said):
        return None
    local = now.astimezone(IST)
    if (left := _NOT_THEN.sub(" ", said)) != said and not (
        intent.wants_call(left) or intent.wants_visit(left)
    ):
        return None  # "Don't call me in 2 hours"
    wish = wishes(text)
    soon = _IN.search(said)
    if soon is not None and wish:
        by = _soon(soon)
        at = (now + by).replace(second=0, microsecond=0)
        return Asked(at, words(at, now)) if timedelta(minutes=5) <= by else None
    ahead = _ahead(said, local)
    hour = _hour(said)
    if ahead is None and no_such_day(said, now):
        return None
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


# ----- a day and an hour that need no question ------------------------------------------------

# Beside a time these leave it open, or say that it does not suit them.
_OPEN: Final = re.compile(
    r"(?<!\S)(?:no|not|nope|don'?t|didn'?t|can'?t|cannot|won'?t|never|instead of|except|before|"
    r"after|"
    r"between|till|until|busy|cancel\S*|or|either|ya|kinva|kiva|nahi|nhi|nahin|nahiye|nako|naka|"
    r"mat|"
    r"maybe|may ?be|perhaps|probably|might|any ?time|if|shayad|kadachit|bahutek|agar|jar|"
    r"baad|nantar|pehle|pahle|aadhi|tak|paryant|parya?nt|next|agle|agla|pudh\S*|why|kyu|kyun|"
    r"(?:have|got|has) (?:a |an |my )?(?:class|call|meeting|work)|(?:work|working|kaam)|"
    r"नहीं|नाही|नको|नका|मत|या|किंवा|शायद|कदाचित|बहुतेक|अगर|जर|बाद|नंतर|पहले|आधी|तक|पर्यंत|"
    r"अगले|पुढ\S*|क्यों|काम)(?!\S)"
    r"|\d{1,2}(?::\d\d)? ?(?:am |pm )?(?:-|\u2013|to|te|se|ते|से) ?\d"
)
# "2 din baad 11 baje": a day we would have to count is none that they named.
_COUNTED_DAYS: Final = re.compile(
    r"(?<!\S)(?:din\S*|diw?v?as\S*|days?|weeks?|month\S*|hafte|hafta|athavd\S*|mahin\S*|"
    r"दिन\S*|दिवस\S*|हफ्त\S*|आठवड\S*|महीन\S*|महिन\S*)(?!\S)"
)
QUARTER: Final = timedelta(minutes=15)
# These leave every time in the message open, wherever they stand: "Tomorrow at 5, if I am free".
_MAYBE: Final = re.compile(
    r"(?<!\S)(?:maybe|may be|perhaps|probably|possibly|might|not sure|unsure|not certain|"
    r"not confirmed|shayad|kadachit|bahutek|(?:pakka|confirm|final|sure|nakki) (?:nahi|nhi|nahin)|"
    r"शायद|कदाचित|बहुतेक|(?:पक्का|कन्फर्म) (?:नहीं|नाही)|नक्की नाही|"
    r"(?:if|agar|jar|अगर|जर) (?!you |u |aap |tumhi |आप |तुम्ही )(?:\S+ ){0,3}(?:free|time|possible|"
    r"can|able|manage|available|get|vel|wel|mil[aei]\w*|jam[aelt]\w*|jaml\w*|फ्री|वेळ|मिल\S*|"
    r"जम\S*|शक्य|समय|टाइम|टाईम)|"
    r"(?:free|vel|wel|time|jaml[aei]|mil[ae]|shakya|possible|जमल\S*|वेळ|मिला|शक्य|फ्री) (?:\S+ ){0,2}"
    r"(?:tar|toh?|तर|तो)|(?:i'll|i will|let me|we'll|we will) (?:see|check|try)|"
    r"dekht[aei] (?:hu|hun|hoon|hai|hain)|bagh(?:to|te|u|en|in)|देखत[ाेी] (?:हूं|हूँ|हैं|है)|"
    r"बघ(?:तो|ते|ू|ेन))(?!\S)"
)
# In words that stand before the day and the hour, only these are about the time: "If I am free,
# call me tomorrow at 5", "Maybe, tomorrow at 5". "Let me see" and "probably 3 BHK" are not.
_IF_FREE: Final = re.compile(
    r"(?<!\S)(?:if|agar|jar|अगर|जर|free|available|busy|time|timings?|schedule|vel|wel|travel\S*|"
    r"फ्री|वेळ|समय|टाइम|टाईम)(?!\S)"
    r"|^(?:(?:ok|okay|yes|haan|ha|ho|hmm|well|and|but|so|हां|हो) )*(?:maybe|may be|perhaps|"
    r"probably|possibly|might|not sure|unsure|not certain|not confirmed|shayad|kadachit|bahutek|"
    r"(?:pakka|confirm|final|sure|nakki) (?:nahi|nhi|nahin)|शायद|कदाचित|बहुतेक|"
    r"(?:पक्का|कन्फर्म) (?:नहीं|नाही)|नक्की नाही)$"
)
# A part of the message that only takes back what was said before it: "Tomorrow at 5. No, leave it".
_TAKEN_BACK: Final = re.compile(
    r"(?:(?:no|nope|nahi|nhi|nahin|nako|cancel(?: it| that)?|leave it|forget it|not now|"
    r"rehne do|rahne do|rahu ?d[eya]\w*|नहीं|नाही|नको|रहने दो|राहू दे\S*)(?: |$))+"
)


def _days_in(said: str, local: datetime) -> set[date]:
    """Every day they name."""
    today = local.date()
    found = set(_dates(said, local))
    if _AFTER.search(said):
        found.add(today + timedelta(days=2))
        said = _AFTER.sub(" ", said)
    if _TOMORROW.search(said):
        found.add(today + timedelta(days=1))
    if _TODAY.search(said):
        found.add(today)
    for number, pattern in enumerate(_DAYS):
        if pattern.search(said):
            on = today + timedelta(days=(number - local.weekday()) % 7 or 7)
            # "Monday 28 Dec" is one day said twice.
            if not any(one.weekday() == number for one in found):
                found.add(on)
    return found


def one_time(parts: Sequence[str], now: datetime) -> bool:
    """One day and one hour at most stand in all of these thoughts together."""
    local = now.astimezone(IST)
    hours: set[tuple[int, int]] = set()
    for part in parts:
        rest = without_a_while(part)
        dates = [match.span() for match in _DATE.finditer(rest)]
        if None in _read_dates(rest, local):
            return False  # "Monday 30 Feb": the day is not the one they mean
        for match in CLOCK.finditer(rest):
            named_ = match.group("half") or match.group("word") or match.group("minute")
            if named_ or not any(low <= match.start() < high for low, high in dates):
                hours.add((int(match.group("hour")) % 12, int(match.group("minute") or 0)))
    return len(hours) <= 1 and len(_days_in(" ".join(parts), local)) <= 1


def names_day(text: str | None, now: datetime) -> bool:
    return bool(_days_in(_spelled(flat(text or "")), now.astimezone(IST)))


def timed(text: str | None, now: datetime) -> bool:
    """These words speak of a day or an hour."""
    said = _spelled(flat(text or ""))
    return any(_hours(said)) or bool(_IN.search(said)) or names_day(text, now)


def holds_a_time(text: str) -> bool:
    """The day or the hour stands in this very thought."""
    said = flat(text)
    return without_time(said) != said


# "I have 10-15 minutes": how long, not when.
_HOW_LONG: Final = re.compile(
    r"\d{1,2} ?(?:-|\u2013|to|te|se|ते|से) ?\d{1,2} ?(?:min\S*|मिनट\S*|मिनिट\S*)(?!\S)"
)


# "If it turns into a lecture": not past, however it is said.
_IF_SO: Final = re.compile(
    r"(?<!\S)(?:hu[aei]|jhal[aei]|zal[aei]|gay[aei]|हु[आईए]|झाल[ाेी]) (?:to|toh|tar|तो|तर)(?!\S)"
)


_NEXT_WEEK: Final = re.compile(
    r"(?<!\S)(?:(?:next|nxt|coming) (?:week|wk)|(?:agle|agale|pudhch\S*) (?:hafte|week|aathva\S*)|"
    r"(?:अगले|पुढच्या|पुढील) (?:हफ्ते|हफ़्ते|आठवड\S*|वीक))(?!\S)"
)
# "At eleven I have patients": the hour that is taken, not the one they want.
_TAKEN: Final = re.compile(
    r"(?<!\S)(?:i have|we have|my|mera|mere|meri|mazh?[aei]|majh?[aei]|मेरा|मेरे|मेरी|माझा|माझे|"
    r"माझी|"
    r"आमचे|हमारे)(?!\S)(?=.*(?<!\S)(?:patients?|class\S*|customers?|meeting|school|"
    r"asta\S*|rehte|rahte|rehta|पेशंट\S*|मरीज़|मरीज|क्लास|ग्राहक|मीटिंग|असत\S*|रहत\S*)(?!\S))"
)


def over(said: str) -> bool:
    """They tell of a time that is over."""
    return bool(_PAST.search(_IF_SO.sub(" ", said)))


def _left_open(parts: list[str], local: datetime) -> bool:
    timed_ = (_days_in(part, local) or any(_hours(part)) or _IN.search(part) for part in parts)
    first = next((at for at, holds in enumerate(timed_) if holds), 0)
    if any(
        _MAYBE.search(part) and (at >= first or _IF_FREE.search(part))
        for at, part in enumerate(parts)
    ):
        return True
    return any(map(_TAKEN_BACK.fullmatch, parts[1:])) and not (
        _days_in(parts[-1], local) or CLOCK.search(parts[-1]) or _IN.search(parts[-1])
    )


def left_open(text: str | None, now: datetime) -> bool:
    """A "maybe" or an "if I am free" stands in it, or the last word takes it all back."""
    return _left_open(_parts(intent.plain(text or "")), now.astimezone(IST))


# ----- a time that does not suit them ---------------------------------------------------------

_BUT: Final = re.compile(
    r"(?<!\S)(?:but|however|instead|rather|so|lekin|magar|par|pan|parantu|लेकिन|मगर|पर|पण|परंतु)(?!\S)"
)
# These hold a "no" and refuse nothing.
_NO_REFUSAL: Final = re.compile(
    r"(?<!\S)(?:(?:no|not an?) (?:problem|issue|worries|doubt)|no(?= \d)|"
    r"(?:koi |kahi |kuch |कोई |काही )?"
    r"(?:problem|dikkat|harkat|issue|दिक्कत|हरकत|प्रॉब्लेम|प्रॉब्लम) "
    r"(?:nahi|nhi|nahin|नहीं|नाही)|"
    r"why (?:not|can'?t)|(?:can'?t|won'?t|couldn'?t) (?:we|you|it)|"
    r"(?:kyu|kyun|kyon|ka) (?:nahi|na)|"
    r"(?:or|ya|ki|ka|kinva|या|कि|की|का|किंवा) (?:not|no|nahi|nhi|nahin|नहीं|नाही)|"
    r"don'?t (?:forget|miss|worry|be late)|(?:nahi|nhi|nahin|नहीं|नाही) (?:toh?|tar|तो|तर)|"
    r"(?:if|agar|jar|अगर|जर) (?:it is |it's )?(?:possible|shakya|शक्य)|"
    r"(?:kuch|kahi|ek|important|urgent|zaruri|कुछ|काही|एक) (?:kaam|काम)|"
    # Only this moment is refused.
    r"(?:not|busy|(?:can'?t|cannot) (?:talk|speak|pick|take \S+)|not (?:free|available)) "
    r"(?:right )?(?:now|abhi|at the moment)|"
    r"(?:abhi|atta|aatta|aata|sadhya|अभी|आत्ता|आता|सध्या) (?:\S+ )?"
    r"(?:nahi|nhi|nahin|nako|busy|नहीं|नाही|नको|बिझी|बिजी))(?!\S)"
    r"|^(?:no|nahi|nhi|nahin|नहीं|नाही) (?=.*(?<!\S)(?:better|fine|ok|okay|works|suits|call|visit|"
    r"thee?k|thik|chalel|chalega|ठीक|चालेल|चलेगा)(?!\S))"
)
_BUSY_WITH: Final = (
    r"meeting|class\S*|exam\S*|appointment|duty|shift|function|wedding|lagna?|shaadi|patients?|"
    r"मीटिंग|क्लास|परीक्षा|ड्यूटी|ड्युटी|लग्न|शादी"
)
# Said of a time, these mean that it does not suit them.
_UNFIT: Final = re.compile(
    r"(?<!\S)(?:difficult|hard|tough|impossible|unable|busy|not (?:be )?(?:possible|able|free|"
    r"available|suitable|convenient|coming|good)|(?:doesn'?t|don'?t|won'?t|not) (?:suit|work)\S*|"
    r"(?:can'?t|cannot|can not|won'?t|will not) "
    r"(?:be |make|come|do|attend|meet|visit|talk|manage)\S*|"
    r"kath[ie]+n|mushkil|avghad|awghad|"
    r"(?:possible|shakya|jam\w*|yen\w*|ye[iu]?l|free|available|chaln\w*|chalega|hon\w*) "
    r"(?:nahi|nhi|nahin)|(?:nahi|nhi|nahin) (?:jam\w*|ho\w*|chal\w*|aa|aau?\w*|ye\w*|mil\w*)|"
    r"कठीण|कठिण|मुश्किल|अवघड|बिझी|बिजी|व्यस्त|"
    r"(?:शक्य|जम\S*|येण\S*|फ्री|होण\S*|चालण\S*|संभव|मुमकिन) (?:नहीं|नाही)|"
    r"(?:नहीं|नाही) (?:जम\S*|हो\S*|चल\S*|आ|ये\S*|मिल\S*)|"
    r"(?<!can )(?<!shall )(?<!could )(?<!do )(?<!should )(?:i|we) (?:already |also )?(?:have|got) "
    r"(?:\S+ ){0,2}(?:work|"
    + _BUSY_WITH
    + r")|(?:"
    + _BUSY_WITH
    + r") (?:hai|aahe|ahe|asel|asnar|hogi|है|आहे|असेल|होगी) "
    r"(?:ma[jz]h?[aei]|mala|meri|mera|mujhe|माझी|माझा|मला|मेरी|मेरा|मुझे)|"
    r"(?:ma[jz]h?[aei]|mala|meri|mera|mujhe|माझी|माझा|मला|मेरी|मेरा|मुझे) (?:\S+ ){0,3}(?:"
    + _BUSY_WITH
    + r"))(?!\S)"
)
# Any other "no" beside a time, or something else at that hour: it is no wish either.
_NOT_SO: Final = re.compile(
    r"(?<!\S)(?:no|not|nope|never|don'?t|can'?t|cannot|won'?t|isn'?t|didn'?t|cancel\S*|"
    r"nahi|nhi|nahin|nahiye|nako|naka|mat|नहीं|नाही|नाहीये|नको|नका|मत|"
    r"(?:kaam|काम|" + _BUSY_WITH + r") (?:hai|aahe|ahe|asel|asnar|hogi|rahega|है|आहे|असेल|होगी))(?!\S)"
)
_ABOUT_MONEY: Final = re.compile(
    r"(?<!\S)(?:price|budget|rate|cost|loan|emi|pais[ae]|paise|payment|किंमत|कीमत|बजेट|बजट|पैसे)(?!\S)"
)
# "After 5 is difficult": which hour does not suit them is not said.
_AROUND: Final = re.compile(
    r"(?<!\S)(?:before|after|till|until|between|baad|nantar|pehle|pahle|aadhi|tak|paryant|बाद|"
    r"नंतर|पहले|आधी|तक|पर्यंत)(?!\S)"
)


# "If not busy", "busy nasal tar", "unless you are busy": on a condition, and no refusal.
_IF: Final = re.compile(
    r"(?<!\S)(?:if|unless|in case|provided|agar|jar|अगर|जर)(?!\S)|"
    r"(?<!\S)(?:(?:busy|बिझी|बिजी|व्यस्त) )?(?:nahi|nhi|nahin|nasal\S*|nasel|नहीं|नाही|नसाल|नसेल|"
    r"नसलात) (?:\S+ ){0,2}?(?:toh?|tar|तो|तर)(?!\S)"
)
# Beside these a "not possible" says nothing else: "Tomorrow? Not possible for me, sorry".
_ONLY_NO: Final = frozenset(
    (
        *("it", "is", "its", "it's", "that", "that's", "day", "time", "for", "me", "us", "sorry"),
        *("sir", "madam", "hai", "hain", "aahe", "ahe", "mala", "mujhe", "सर", "है", "हैं", "आहे"),
        *("मला", "मुझे"),
    )
)


@dataclass(frozen=True, slots=True)
class Unsuited:
    at: datetime
    by_day: bool
    by_hour: bool


@dataclass(frozen=True, slots=True)
class Heard:
    """What one message says of a time."""

    asked: Asked | None = None
    unsuited: Unsuited | None = None
    # They refuse or doubt a time, so none that they named before stands either.
    open: bool = False
    # A time stood in it, and it is no wish.
    about: bool = False
    # Every day or hour they refuse, also beside one that they wish for: none is offered again.
    refused: tuple[Unsuited, ...] = ()


def _unsuited(parts: list[str], now: datetime) -> Unsuited | None:
    """The one time in these thoughts, as far as they name it."""
    said, local = " ".join(parts), now.astimezone(IST)
    if not parts or not one_time(parts, now) or _AROUND.search(said) or _IN.search(said):
        return None
    if no_such_day(said, now):
        return None
    ahead, hour = _ahead(said, local), _hour(said)
    if ahead is None and not any(
        one.group("half") or one.group("word") or one.group("minute")
        for one in CLOCK.finditer(said)
    ):
        return None  # "5 nahi chahiye": a number may count anything
    if hour is None and any(pattern.search(said) for pattern, _ in _PART):
        return None
    clock_at = hour or (23, 59)
    at = local.replace(hour=clock_at[0] % 24, minute=clock_at[1], second=0, microsecond=0)
    at += timedelta(days=(ahead or 0) + clock_at[0] // 24)
    if at <= now:
        if ahead is not None:
            return None
        at += timedelta(days=1)
    return Unsuited(at.astimezone(now.tzinfo), ahead is not None, hour is not None)


def _on_condition(said: str) -> bool:
    """The "not" or the "busy" in this thought stands behind an "if"."""
    condition = _IF.search(said)
    no = _UNFIT.search(said) or _NOT_SO.search(said)
    if condition is None or no is None:
        return False
    # "Nahi ho paya to": the "no" is a part of the "if".
    return condition.start() <= no.start() or no.end() > condition.start()


def _all_refused(parts: list[str], now: datetime) -> tuple[Unsuited, ...]:
    """Each day or hour in these thoughts; a day whose hour is not plain is refused whole."""
    local, out = now.astimezone(IST), []
    for part in parts:
        one = _unsuited([part], now)
        if one is not None:
            out.append(one)
        elif not _AROUND.search(part) and not any(_hours(part)):
            end = local.replace(hour=23, minute=59, second=0, microsecond=0)
            for on in sorted(_days_in(part, local)):
                at = end + timedelta(days=(on - local.date()).days)
                out.append(Unsuited(at.astimezone(now.tzinfo), True, False))
    return tuple(out)


def hear(text: str | None, now: datetime) -> Heard:
    """The time they wish for; or the one they refuse or doubt, which is never told as a wish."""
    if not text:
        return Heard()
    local = now.astimezone(IST)
    whole = tidy(intent.plain(text))
    parts = [part for cut in _parts(whole) for one in _BUT.split(cut) if (part := one.strip())]
    beside = [" ".join(_NO_REFUSAL.sub(" ", part).split()) for part in parts]
    holds = [bool(_days_in(part, local) or any(_hours(part)) or _IN.search(part)) for part in parts]
    first = next((at for at, held in enumerate(holds) if held), len(parts))
    ifs = [holds[at] and _on_condition(part) for at, part in enumerate(beside)]
    refused = [
        at
        for at, part in enumerate(beside)
        if holds[at] and not ifs[at] and (_UNFIT.search(part) or _NOT_SO.search(part))
    ]
    # "Tomorrow at 11? Not possible": said of the time before it.
    taken = any(
        _UNFIT.search(part) and not holds[at] and not _ABOUT_MONEY.search(part)
        for at, part in enumerate(beside)
        if at > first or first == len(parts)
    )
    if first == len(parts):
        return Heard(read(text, now), open=taken)
    gone = [parts[at] for at in refused]
    if not gone and first + 1 < len(parts) and _UNFIT.search(beside[first + 1]):
        # "Tomorrow? Not possible": nothing else is refused there.
        rest = set(_UNFIT.sub(" ", beside[first + 1]).split())
        gone = [] if rest - _ONLY_NO else [parts[first]]
    never = _all_refused(gone, now)
    kept = [part for at, part in enumerate(parts) if at not in refused]
    left = [part for at, part in enumerate(beside) if at not in refused]
    named_ = read(text, now)
    if any(ifs):
        return Heard(None, open=True, about=named_ is not None, refused=never)
    if not any(held for at, held in enumerate(holds) if at not in refused):
        plain_ = all(_UNFIT.search(beside[at]) for at in refused)
        what = _unsuited(gone, now) if plain_ else None
        about = what is not None or named_ is not None
        return Heard(None, what, open=True, about=about, refused=never)
    if taken or _left_open(left, local):
        return Heard(None, open=True, about=named_ is not None, refused=never)
    if not refused:
        return Heard(named_)
    # "Tomorrow 11 is difficult, call me at 4": which day that is, a person asks.
    days = any(_days_in(part, local) for part in kept)
    if not days and any(_days_in(parts[at], local) for at in refused):
        what = _unsuited(gone, now) if all(_UNFIT.search(beside[at]) for at in refused) else None
        return Heard(None, what, open=True, about=True, refused=never)
    return Heard(read(", ".join(kept), now), open=True, about=True, refused=never)


def refuses(text: str | None, now: datetime) -> bool:
    """They say no to a time, and name none that suits them."""
    heard = hear(text, now)
    return heard.open and heard.asked is None


def unsuited_words(what: Unsuited, now: datetime) -> str:
    """ "11:00 am tomorrow doesn't suit them"."""
    named_ = day(what.at, now)
    if not what.by_hour:
        return f"{named_[:1].upper()}{named_[1:]} doesn't suit them"
    on = "" if named_ in ("today", "tomorrow") else "on "
    return f"{clock(what.at)}{f' {on}{named_}' if what.by_day else ''} doesn't suit them"


def _in_a_while(parts: list[str], now: datetime, local: datetime) -> datetime | None:
    """ "In 2 hours": from now, when nothing beside it leaves it open and no other time is named."""
    said = [match for part in parts for match in _IN.finditer(part)]
    if len({_soon(match) for match in said}) != 1:
        return None
    for part in parts:
        rest = " ".join(_IN.sub(" ", part).split())
        if (rest != part and _OPEN.search(rest)) or CLOCK.search(rest):
            return None
        if _days_in(rest, local) - {local.date()}:
            return None
    behind = (now + _soon(said[0])).replace(second=0, microsecond=0)
    past = timedelta(minutes=behind.minute % 15)
    return behind - past + QUARTER if past else behind


def _then(said: re.Match[str]) -> bool:
    """After that long, and not for that long: "2 ghante baad", not "20 min"."""
    in_it = str(said.group("munit") or "").endswith(("at", "ात", "ne", "ाने"))
    return bool(said.group("n") or said.group("then") or in_it)


def clear(text: str | None, now: datetime) -> datetime | None:
    """The one moment they plainly name: a day with an hour, an hour still to come today, or "in
    an hour". None: two times, a span, a "maybe" or a "not", or only a day. Whether the words beside
    it let the program write it down by itself is for ``plain_time``."""
    text = _HOW_LONG.sub(" ", tidy(intent.plain(text or "")))
    whole = _spelled(flat(text))
    local = from_ = now.astimezone(IST)
    parts = _parts(text)
    if over(whole):
        # "You spoke of a free call, Saturday at 12 please": only what is over is left out, and
        # it may not hold a time itself.
        gone = [part for part in parts if over(part)]
        if any(CLOCK.search(part) or any(_hours(part)) or _days_in(part, local) for part in gone):
            return None
        parts = [part for part in parts if part not in gone]
        whole = " ".join(parts)
    if not whole or over(whole) or _left_open(parts, local) or no_such_day(whole, now):
        return None
    if _NEXT_WEEK.search(whole):
        # "Next week, Tuesday": counted from the Sunday between.
        from_ = local + timedelta(days=6 - local.weekday())
        parts = [said for part in parts if (said := _NEXT_WEEK.sub(" ", part).strip())]
    if (soon := _IN.search(whole)) is not None and _then(soon):
        return _in_a_while(parts, now, local)
    named_: list[str] = []
    both: list[str] = []
    loose = False
    refused: set[date] = set()
    for part in parts:
        hours, days = any(_hours(part)) or bool(CLOCK.search(part)), _days_in(part, from_)
        if (not hours and not days) or (_TAKEN.search(part) and not days):
            continue
        if _OPEN.search(_DATE.sub(" ", part)):
            if hours:
                return None
            refused |= days
            continue  # "Not today, tomorrow at 11"
        if hours and days:
            both.append(part)
        elif hours:
            loose = True
        named_.append(part)
    # "Wednesday at 11. I must report by Friday": the day with the hour is meant.
    said = both[0] if len(both) == 1 and not loose else " ".join(named_)
    hours_, days_ = list(_hours(said)), _days_in(said, from_)
    if any(pattern.search(said) for pattern, _ in _PART):
        hours_ = hours_[:-1]  # "evening" alone names no hour
    if len(set(hours_)) != 1 or len(days_) > 1 or (not days_ and _COUNTED_DAYS.search(whole)):
        return None
    hour, minute = hours_[0]
    at = local.replace(hour=hour % 24, minute=minute, second=0, microsecond=0)
    on = next(iter(days_), local.date())
    if on in refused:
        return None  # "Not today, 5 pm"
    on += timedelta(days=hour // 24)
    at = datetime.combine(on, at.time(), tzinfo=IST)
    return at.astimezone(now.tzinfo) if at > now else None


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
    named = read(text, said_at)
    if named is not None and named.exact and named.at > now:
        return named.at
    local = said_at.astimezone(IST)
    ahead = _ahead(flat(text), local)
    day = local.date() + timedelta(days=ahead) if ahead is not None else None
    return write_back(hours, now, day=day)
