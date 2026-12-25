"""How the AI leads a chat to the next step, for a company that lets it ("How far may the AI
go": "leads"). No model and no database here (``booking`` has those).

One goal per message: what they asked is answered, then one question, or one next step. The
model says which (``STEPS``) and writes the words; this program does the rest:

- the two times of an offer, and every sentence that names one, are written here;
- which of the offered times they picked is read here; an unclear pick is a person's;
- after ``MOST_QUESTIONS`` questions the next step is offered, whatever the model wanted;
- a yes to buying becomes a short read-back that ends in "Is this right?"; the yes to that is a
  person's to finish. Nothing here ever says won, paid or confirmed.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Final, Literal

from ac_platform.lead_desk.ai_replies import holding, intent, when
from ac_platform.lead_desk.ai_replies.holding import Tongue
from ac_platform.lead_desk.company_profile.trades import Trade
from ac_platform.lead_desk.hours import IST, WorkHours, day_spans

# "visit": they come to us; "survey": somebody of ours comes to them.
What = Literal["visit", "survey", "demo", "call"]
Goal = Literal["ask", "offer", "agree", "none"]
Does = Literal["offer", "book"]
STEPS: Final[tuple[Goal, ...]] = ("ask", "offer", "agree", "none")
MOST_QUESTIONS: Final = 3
# A time we offer is at least this far away; one they pick may be nearer by then.
AHEAD: Final = timedelta(hours=2)
STILL: Final = timedelta(minutes=30)
DAYS: Final = 14
EARLIEST, LATEST = time(9), time(19)
LONG: Final[dict[What, timedelta]] = {
    "visit": timedelta(hours=1),
    "survey": timedelta(hours=1),
    "demo": timedelta(hours=1),
    "call": timedelta(minutes=30),
}
# The hour a day's two halves are tried from first.
_MORNING, _AFTERNOON = 11, 16
# A button's own id for a time: what they tapped is known to the minute.
TIME: Final = "time:"
MOST_LINES: Final = 5
LINE: Final = 90


def _set(words: str) -> frozenset[str]:
    return frozenset(words.split())


@dataclass(frozen=True, slots=True)
class Offered:
    what: What
    times: tuple[datetime, ...]


@dataclass(frozen=True, slots=True)
class Step:
    """What the program does with an automatic answer: offers two times, or books one."""

    does: Does
    what: What
    times: tuple[datetime, ...]


@dataclass(frozen=True, slots=True)
class Talk:
    """What the program knows about this chat beside its words."""

    now: datetime
    hours: WorkHours
    what: What = "call"
    trade: str | None = None
    busy: tuple[tuple[datetime, datetime], ...] = ()
    # Somebody is there to come to the visit or to make the call. False: no time is offered.
    host: bool = True
    offered: tuple[Offered, ...] = ()  # the newest first
    planned: tuple[What, datetime] | None = None  # stands in the app already
    stage: str | None = None
    tapped: datetime | None = None  # the time on the button they tapped
    asked: int = 0  # questions of ours in this chat, without a hello and without offers

    @property
    def may_offer(self) -> bool:
        return self.host and self.planned is None

    def free(self, at: datetime, what: What) -> bool:
        return is_free(at, what, self.hours, self.busy)

    def times(
        self, what: What, first: datetime | None = None, day: date | None = None
    ) -> tuple[datetime, ...]:
        """Two free times: ``first``, when they named one that is free, then the next ones."""
        if not self.may_offer:
            return ()
        found = [first] if first is not None and self._good(first, what) else []
        start = first.astimezone(IST).date() if first is not None else day
        for half in _halves(self.hours, self.now, start):
            at = next((one for one in half if self._good(one, what)), None)
            if at is not None and at not in found:
                found.append(at)
            if len(found) == 2:
                break
        return tuple(sorted(found))

    def _good(self, at: datetime, what: What) -> bool:
        return at >= self.now + AHEAD and self.free(at, what)


def is_free(
    at: datetime, what: What, hours: WorkHours, busy: Iterable[tuple[datetime, datetime]]
) -> bool:
    """Inside the work hours, and nothing else of that seller stands there."""
    local, end = at.astimezone(IST), (at + LONG[what]).astimezone(IST)
    if local.date() != end.date():
        return False
    inside = any(
        low <= local.time() and end.time() <= high for low, high in day_spans(hours, local.date())
    )
    return inside and not any(low < at + LONG[what] and at < high for low, high in busy)


def _halves(hours: WorkHours, now: datetime, day: date | None) -> Iterable[list[datetime]]:
    """The hours of each half of each work day, the usual one first."""
    today = now.astimezone(IST).date()
    start = max(day or today, today)
    for ahead in range(DAYS):
        on = start + timedelta(days=ahead)
        if not day_spans(hours, on):
            continue
        for best, low, high in ((_MORNING, EARLIEST.hour, 13), (_AFTERNOON, 13, LATEST.hour)):
            half = sorted(range(low, high), key=lambda hour: (abs(hour - best), hour))
            yield [datetime.combine(on, time(h), tzinfo=IST).astimezone(UTC) for h in half]


def finish_line(trade: Trade | None) -> What:
    """What a good chat of this trade leads to, by its own stage ("site_visit_booked")."""
    good = trade.good_call if trade is not None else ""
    if "survey" in good:
        return "survey"
    if re.search(r"visit|test_drive|appointment", good):
        return "visit"
    return "demo" if re.search(r"demo|trial", good) else "call"


# What to find out first, one thing at a time, by trade.
_LEARN: Final[dict[str, str]] = {
    "property": "what kind of home or plot, where, ready or under construction, by when",
    "coaching": "which class or exam, which subject, weekday or weekend, from when",
    "solar": "home or business, whose roof it is, how big it is, which city, by when",
    "software": "what they use now, how many people will use it, what bothers them most",
    "agency": "what they sell, what they do for marketing now, what they want to reach",
    "interiors": "which rooms, how big, where, when they need it",
    "vehicles": "which model, new or used, by when",
    "gym": "what they want to reach, which time of day suits them",
    "events": "what kind of event, the date, how many guests",
}
_LEARN_USUAL: Final = "what they need, for whom, where, and by when"
_GOAL: Final[dict[What, str]] = {
    "visit": "a visit",
    "survey": "a visit of our team at their place",
    "demo": "a demo",
    "call": "a call with the team",
}

RULE: Final = "\n".join(
    (
        "",
        "16. You lead this conversation to one next step: {goal}. Each reply has one goal. First "
        "answer what they asked, from the facts. Then do one thing and name it in "
        '"step":',
        '"ask": end with one short question about one thing you don\'t know yet ({learn}). Never '
        "ask what they told you already or what was asked before.",
        '"offer": they are interested and you know enough, or they ask for a call, a visit or a '
        "demo. Write no question, no day and no hour: two free times are added under your words.",
        '"agree": only when they say clearly that they want to buy, book or join now. Leave '
        '"reply" empty and put two to five short lines into "agreed": what they said they want, '
        "in their language, only from this conversation, without prices.",
        '"none": they say later or thanks, or the answer alone is enough.',
        "17. When they doubt (too far, too costly, not sure, can I trust you), show in a few "
        "words that you understood, then give the one fact that answers it. If no fact answers "
        'it, hand off with reason "unsure". Never argue and never push.',
        "18. Guarantees, promises about results or delivery, contracts and payments are a "
        'person\'s: hand off with reason "unsure".',
    )
)
SHAPE: Final = ', "step": "<ask|offer|agree|none>", "agreed": []'


def rule(talk: Talk) -> str:
    return RULE.format(goal=_GOAL[talk.what], learn=_LEARN.get(talk.trade or "", _LEARN_USUAL))


def times_rule() -> str:
    return (
        "Never name a day or an hour for a call, a visit or a demo yourself, and never say that "
        "somebody will confirm it."
    )


def facts(talk: Talk, ours: Sequence[str]) -> list[str]:
    """The lines about now and this chat, for the user message. ``ours``: what we wrote."""
    local = talk.now.astimezone(IST)
    lines = [f"Now it is {local:%A} {local.day} {local:%B %Y}, {when.clock(talk.now)} in India."]
    if talk.stage is not None:
        lines.append(f"How far they are: {talk.stage}.")
    if talk.stage is not None and talk.planned is not None:
        what, at = talk.planned
        lines.append(f"Planned already: a {what} on {spoken(at, 'en')}. Offer no other time.")
    if not talk.may_offer:
        lines.append('No day or hour can be offered now: never choose the step "offer".')
    asked = [question for words in ours for question in questions(words)][-8:]
    if asked:
        lines.append(f"Asked already, never again: {json.dumps(asked, ensure_ascii=False)}")
    lines.append(f"Questions asked so far: {talk.asked} of {MOST_QUESTIONS}.")
    return lines


# ----- the program's own sentences, in the buyer's way of writing -----------------------------
# As in ``holding``: all of them here, for a native reader to change in one place.

_OFFER: Final[dict[What, dict[Tongue, str]]] = {
    "visit": {
        "en": "Would you like to come and see it? {times}?",
        "hi": "क्या आप आकर देखना चाहेंगे? {times}?",
        "mr": "तुम्ही येऊन पाहणार का? {times}?",
        "hinglish": "Aap aakar dekhna chahenge? {times}?",
        "minglish": "Tumhi yeun baghnar ka? {times}?",
    },
    "survey": {
        "en": "Shall we come and have a look? {times}?",
        "hi": "क्या हमारी टीम आकर देख ले? {times}?",
        "mr": "आमची टीम येऊन पाहील, चालेल का? {times}?",
        "hinglish": "Kya hamari team aakar dekh le? {times}?",
        "minglish": "Aamchi team yeun baghel, chalel ka? {times}?",
    },
    "demo": {
        "en": "Shall we show you a demo? {times}?",
        "hi": "क्या हम आपको डेमो दिखाएँ? {times}?",
        "mr": "आम्ही तुम्हाला डेमो दाखवू का? {times}?",
        "hinglish": "Kya hum aapko demo dikhayein? {times}?",
        "minglish": "Aamhi tumhala demo dakhvu ka? {times}?",
    },
    "call": {
        "en": "Shall we call you? {times}?",
        "hi": "क्या हम आपको कॉल करें? {times}?",
        "mr": "आम्ही तुम्हाला कॉल करू का? {times}?",
        "hinglish": "Kya hum aapko call karein? {times}?",
        "minglish": "Aamhi tumhala call karu ka? {times}?",
    },
}
_OR: Final[dict[Tongue, str]] = {
    "en": " or ",
    "hi": " या ",
    "mr": " किंवा ",
    "hinglish": " ya ",
    "minglish": " kinva ",
}
_SET: Final[dict[What, dict[Tongue, str]]] = {
    "visit": {
        "en": "Done. Your visit is on {time}. We look forward to seeing you.",
        "hi": "हो गया। आपकी विज़िट {time} की है। मिलते हैं।",
        "mr": "झाले. तुमची भेट {time} ला आहे. भेटूया.",
        "hinglish": "Ho gaya. Aapki visit {time} ki hai. Milte hain.",
        "minglish": "Jhale. Tumchi visit {time} la aahe. Bhetuya.",
    },
    "survey": {
        "en": "Done. Our team comes to you on {time}.",
        "hi": "हो गया। हमारी टीम {time} आपके यहाँ आएगी।",
        "mr": "झाले. आमची टीम {time} ला तुमच्याकडे येईल.",
        "hinglish": "Ho gaya. Hamari team {time} aapke yahan aayegi.",
        "minglish": "Jhale. Aamchi team {time} la tumchyakade yeil.",
    },
    "demo": {
        "en": "Done. Your demo is on {time}.",
        "hi": "हो गया। आपका डेमो {time} का है।",
        "mr": "झाले. तुमचा डेमो {time} ला आहे.",
        "hinglish": "Ho gaya. Aapka demo {time} ka hai.",
        "minglish": "Jhale. Tumcha demo {time} la aahe.",
    },
    "call": {
        "en": "Done. We call you on {time}.",
        "hi": "हो गया। हम आपको {time} कॉल करेंगे।",
        "mr": "झाले. आम्ही तुम्हाला {time} ला कॉल करू.",
        "hinglish": "Ho gaya. Hum aapko {time} call karenge.",
        "minglish": "Jhale. Aamhi tumhala {time} la call karu.",
    },
}
_CHANGE: Final[dict[Tongue, str]] = {
    "en": "If something changes, just write here.",
    "hi": "कुछ बदले तो यहीं लिख दीजिए।",
    "mr": "काही बदलले तर इथेच लिहा.",
    "hinglish": "Kuch badle to yahin likh dijiye.",
    "minglish": "Kahi badalle tar ithech liha.",
}
_GONE: Final[dict[Tongue, str]] = {
    "en": "That time is not free any more.",
    "hi": "वह समय अब खाली नहीं है।",
    "mr": "ती वेळ आता मोकळी नाही.",
    "hinglish": "Woh time ab free nahi hai.",
    "minglish": "Ti vel aata free nahi.",
}
_STILL_FREE: Final[dict[Tongue, str]] = {
    "en": "Both times are still free: {times}?",
    "hi": "दोनों समय अभी खाली हैं: {times}?",
    "mr": "दोन्ही वेळा अजून मोकळ्या आहेत: {times}?",
    "hinglish": "Dono time abhi free hain: {times}?",
    "minglish": "Donhi vel ajun free aahet: {times}?",
}
_OFFERS: Final = (*_OFFER.values(), _STILL_FREE)
_READ_BACK: Final[dict[Tongue, tuple[str, str]]] = {
    "en": ("Let me read it back:", "Is this right?"),
    "hi": ("एक बार पढ़ लेते हैं:", "क्या यह सही है?"),
    "mr": ("एकदा वाचून घेऊया:", "हे बरोबर आहे का?"),
    "hinglish": ("Ek baar padh lete hain:", "Kya yeh sahi hai?"),
    "minglish": ("Ekda vachun gheu ya:", "He barobar aahe ka?"),
}
_PERSON: Final[dict[Tongue, str]] = {
    "en": "Write PERSON any time to talk to a person.",
    "hi": "किसी व्यक्ति से बात करनी हो तो PERSON लिखिए।",
    "mr": "माणसाशी बोलायचे असल्यास PERSON लिहा.",
    "hinglish": "Kisi se baat karni ho to PERSON likhiye.",
    "minglish": "Mansashi bolayche asel tar PERSON liha.",
}
_DAY_HI: Final = ("सोमवार", "मंगलवार", "बुधवार", "गुरुवार", "शुक्रवार", "शनिवार", "रविवार")
_DAY_MR: Final = ("सोमवार", "मंगळवार", "बुधवार", "गुरुवार", "शुक्रवार", "शनिवार", "रविवार")
_SHORT_HI: Final = ("सोम", "मंगल", "बुध", "गुरु", "शुक्र", "शनि", "रवि")
_SHORT_MR: Final = ("सोम", "मंगळ", "बुध", "गुरु", "शुक्र", "शनि", "रवि")
_MONTH_HI: Final = (
    *("जनवरी", "फ़रवरी", "मार्च", "अप्रैल", "मई", "जून"),
    *("जुलाई", "अगस्त", "सितंबर", "अक्टूबर", "नवंबर", "दिसंबर"),
)
_MONTH_MR: Final = (
    *("जानेवारी", "फेब्रुवारी", "मार्च", "एप्रिल", "मे", "जून"),
    *("जुलै", "ऑगस्ट", "सप्टेंबर", "ऑक्टोबर", "नोव्हेंबर", "डिसेंबर"),
)


def _hour(at: datetime) -> str:
    local = at.astimezone(IST)
    return f"{local.hour % 12 or 12}" + (f":{local.minute:02d}" if local.minute else "")


def spoken(at: datetime, how: Tongue) -> str:
    """The day, the date and the hour: "Sunday 27 Dec, 11:00 am"."""
    local = at.astimezone(IST)
    if how in ("hi", "mr"):
        days, months = (_DAY_HI, _MONTH_HI) if how == "hi" else (_DAY_MR, _MONTH_MR)
        parts = ("सुबह", "दोपहर", "शाम") if how == "hi" else ("सकाळी", "दुपारी", "संध्याकाळी")
        part = parts[0 if local.hour < 12 else 1 if local.hour < 16 else 2]
        word = "बजे" if how == "hi" else "वाजता"
        day = f"{days[local.weekday()]} {local.day} {months[local.month - 1]}"
        return f"{day}, {part} {_hour(at)} {word}"
    return f"{local:%A} {local.day} {local:%b}, {when.clock(at)}"


def button(at: datetime, how: Tongue) -> str:
    """The same on a button: twenty letters at most."""
    local = at.astimezone(IST)
    if how in ("hi", "mr"):
        day = (_SHORT_HI if how == "hi" else _SHORT_MR)[local.weekday()]
        return f"{day} {local.day}, {_hour(at)} {'बजे' if how == 'hi' else 'वाजता'}"
    half = "am" if local.hour < 12 else "pm"
    return f"{local:%a} {local.day} {local:%b}, {_hour(at)} {half}"


def _both(times: Sequence[datetime], how: Tongue) -> str:
    return _OR[how].join(spoken(at, how) for at in times)


def offer_words(what: What, times: Sequence[datetime], said: str | None) -> str:
    how = tongue(said)
    return _OFFER[what][how].format(times=_both(times, how))


def gone_words(what: What, times: Sequence[datetime], said: str | None) -> str:
    return f"{_GONE[tongue(said)]} {offer_words(what, times, said)}"


def still_words(times: Sequence[datetime], said: str | None) -> str:
    how = tongue(said)
    return _STILL_FREE[how].format(times=_both(times, how))


def set_words(what: What, at: datetime, said: str | None) -> str:
    how = tongue(said)
    return f"{_SET[what][how].format(time=spoken(at, how))} {_CHANGE[how]}"


def person_words(said: str | None) -> str:
    return _PERSON[tongue(said)]


def read_back(lines: Sequence[str], said: str | None) -> str:
    first, last = _READ_BACK[tongue(said)]
    return "\n".join((first, *(f"- {line}" for line in lines), last))


def is_read_back(words: str | None) -> bool:
    """This message of ours is the read-back, whoever sent it."""
    return words is not None and any(
        words.startswith(first) and last in words for first, last in _READ_BACK.values()
    )


def agreed_in(words: str | None) -> list[str]:
    """The lines of a read-back."""
    rows = (words or "").splitlines()
    return [row[2:].strip() for row in rows if row.startswith("- ")] if is_read_back(words) else []


# Marathi words a short answer often has alone.
_MARATHI: Final = re.compile(
    r"(?<!\S)(?:आम्ही|आम्हाला|तुम्हाला|आमच[ाेी]|तुमच[ाेी]|येऊन|येतो|येईन|चालेल|पहिल[ाेी]|दुसर[ाेी]|"
    r"नक्की|होय|बरोबर|ठेवा|वेळ)(?!\S)"
)
_MINGLISH: Final = re.compile(
    r"(?<!\S)(?:aa?mhi|aa?mhala|tumhala|aamch[aei]|tumch[aei]|yeun|yeto|yein|chalel|pahil[aei]|"
    r"nakki|hoy|barobar|theva)(?!\S)"
)


def tongue(said: str | None) -> Tongue:
    """Their way of writing; of a sentence of this program, the one it is written in."""
    known = _TONGUES.get(said or "")
    if known is not None:
        return known
    words = " ".join(re.sub(r"[^\w\u0900-\u097f]+", " ", intent.plain(said or "")).split())
    if _MARATHI.search(words):
        return "mr"
    return "minglish" if _MINGLISH.search(words) else holding.tongue(said)


def _offer_in(words: str | None) -> str | None:
    fixed = (row[how].split("{times}")[0].strip() for row in _OFFERS for how in row)
    return next((line for line in fixed if line in words), None) if words else None


def is_offer(words: str | None) -> bool:
    """This message of ours offers two times."""
    return _offer_in(words) is not None


def voice(ours: str | None) -> str | None:
    """Words in the tongue our own last sentence was in: "ok", "हो" or a tapped button says
    too little to tell it. None: it was no sentence of this program."""
    if ours is not None and is_read_back(ours):
        first, last = next(both for both in _READ_BACK.values() if ours.startswith(both[0]))
        return f"{first} {last}"
    return _offer_in(ours)


_TONGUES: Final[dict[str, Tongue]] = {
    **{row[how].split("{times}")[0].strip(): how for row in _OFFERS for how in row},
    **{f"{first} {last}": how for how, (first, last) in _READ_BACK.items()},
}


# ----- which time they mean -------------------------------------------------------------------

_YES: Final = _set(
    "yes yeah yep yup ok okay okk sure right correct perfect fine done agreed exactly haan ha "
    "haa han hanji ji sahi theek thik thk barobar ho hoy nakki bilkul chalega chalegi chalel "
    "hoga हाँ हां हा जी सही ठीक बरोबर हो होय नक्की बिल्कुल चलेगा चालेल"
)
_BESIDE: Final = _set(
    "please pls thanks thank you ty sir madam ma'am bhai ji it's its it is that's that this "
    "all the for me us will works work suits good great so then hai he aahe ahe na to go "
    "ahead है आहे धन्यवाद जी यह हे सब कर दो"
)
_WITH_A_TIME: Final = _BESIDE | _set(
    "वेळ वेळी समय टाइम vel samay "
    "at on by around we i i'm i'll we'll am are can come coming visit see demo call book one "
    "time slot date day better best o'clock clock hrs prefer choose take option number let's "
    "lets us with my family wife husband parents ko pe par baje bje vajta wajta ka ki ke wala "
    "wali vala aa aayenge aaunga aaungi aa'unga aate aata hoon hu hain hun main mai hum kar "
    "do karo karein yein yeu yenar mi aamhi la cha chi che chalega rakho rakh lo thev theva "
    "sakta sakte sakti को पर बजे वाजता वाजले का की के वाला वाली मैं हम आ आऊंगा आऊंगी आएंगे "
    "आता हूं हूँ हैं ला मी आम्ही येतो येईन येऊ करो रखो रख लो ठेवा चा ची चे कर दीजिए द्या"
)
# "I have work at 4": such words beside a time say that they can not.
_CAN_NOT: Final = re.compile(r"(?<!\S)(?:work|working|kaam|काम)(?!\S)")
_FIRST: Final = re.compile(r"(?<!\S)(?:first|1st|pehl[aie]|pahil[aie]|पहल[ाेी]|पहिल[ाेी])(?!\S)")
_SECOND: Final = re.compile(
    r"(?<!\S)(?:second|2nd|last|dusr[aie]|doosr[aie]|दूसर[ाेी]|दुसर[ाेी])(?!\S)"
)
_NO: Final = re.compile(
    r"(?<!\S)(?:no|not|nope|don't|dont|can't|cant|cannot|won't|instead|except|before|after|busy|"
    r"cancel|or|ya|kinva|nahi|nhi|nahin|nako|naka|mat|नहीं|नाही|नको|नका|मत|या|किंवा)(?!\S)"
)
_MONTHS: Final = (
    r"jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|"
    r"sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|"
    + "|".join(dict.fromkeys(intent.plain(month) for month in (*_MONTH_HI, *_MONTH_MR)))
)
_DATE: Final = re.compile(
    rf"(?<!\S)(?P<day>\d{{1,2}})(?:st|nd|rd|th)?(?: (?:of )?(?:{_MONTHS})|(?<=[a-z]))(?!\S)"
)


def says_yes(text: str | None) -> bool:
    """A plain yes and nothing else: "yes", "haan sahi hai", "हो बरोबर"."""
    if text and re.fullmatch(r"[\s👍👌]+", text):
        return True
    if not text or "?" in text:
        return False
    words = " ".join(intent.clauses(text)).split()
    return bool(_YES.intersection(words)) and not set(words) - _YES - _BESIDE


@dataclass(frozen=True, slots=True)
class Pick:
    """``at``: the time they picked. ``other``: another time they plainly named. Neither: it is
    not clear which, and a person asks them."""

    at: datetime | None = None
    other: datetime | None = None


def pick(text: str | None, offered: Sequence[datetime], now: datetime) -> Pick | None:
    """What their answer to an offer means; None: it is about something else."""
    if not text or not offered:
        return None
    said = when.flat(text)
    named = when.named(said, now)
    dates = {int(match.group("day")) for match in _DATE.finditer(said)}
    order = [bool(_FIRST.search(said)), bool(_SECOND.search(said))]
    fits = list(offered)
    if named.day is not None:
        # "Thursday" said on a Thursday is today's too, when that is what we offered.
        days = (named.day, named.day - timedelta(days=7))
        fits = [at for at in fits if at.astimezone(IST).date() in days]
    if dates:
        fits = [at for at in fits if at.astimezone(IST).day in dates]
    hours = [one for one in named.hours if one.minute or one.hour not in dates]
    if hours:
        fits = [at for at in fits if any(one.fits(at) for one in hours)]
    if named.part is not None:
        fits = [at for at in fits if (at.astimezone(IST).hour >= 12) == (named.part >= 12)]
    if any(order) and not hours:
        fits = [at for at, wanted in zip(offered, order, strict=False) if wanted and at in fits]
    timed = bool(hours) or named.part is not None or any(order)
    dated = named.day is not None or bool(dates)
    if not timed and not dated:
        if not says_yes(text):
            return None
        return Pick(at=offered[0]) if len(offered) == 1 else Pick()
    rest = set(when.without_time(said).split()) - _WITH_A_TIME - _YES
    rest = {word for word in rest if not word.isdigit()}
    if any(order):
        rest = {word for word in rest if not (_FIRST.match(word) or _SECOND.match(word))}
    if dates:
        rest = {word for word in rest if not re.fullmatch(_MONTHS, word)}
    if not timed and rest and ("?" in text or intent.asks_something(text)):
        return None  # "Is Sunday crowded?" asks something else
    if rest or _NO.search(said) or _CAN_NOT.search(said):
        return Pick()
    if len(fits) == 1:
        return Pick(at=fits[0])
    if fits:
        return Pick()
    other = when.asked(text, now)
    return Pick(other=other.at) if other is not None and other.exact else Pick()


# ----- what the model wrote --------------------------------------------------------------------

_SENTENCE: Final = re.compile(r"[^.!?\u0964\n]*(?:\.(?=\d)[^.!?\u0964\n]*)*[.!?\u0964\n]*\s*")


def _sentences(text: str) -> list[str]:
    return [part for part in _SENTENCE.findall(text) if part.strip()]


def questions(text: str) -> list[str]:
    return [part.strip()[:160] for part in _sentences(text) if "?" in part]


def one_question(text: str) -> str:
    """Everything up to the first question: a second one makes them choose what to answer."""
    kept = []
    for part in _sentences(text):
        kept.append(part)
        if "?" in part:
            break
    return "".join(kept).strip()


def no_question(text: str) -> str:
    return "".join(part for part in _sentences(text) if "?" not in part).strip()


def without_own_times(text: str, known: str, now: datetime, *, days: bool = True) -> str:
    """Without a sentence that sets a time by itself: only the program names one. ``days``: nor
    one that names a day alone ("Come on Sunday")."""
    facts_ = when.flat(known)

    def own(part: str) -> bool:
        clocks = [match.group(0).strip() for match in when.CLOCK.finditer(when.flat(part))]
        if when.asked(part, now) is None and not (clocks and intent.promises(part)):
            return False
        return any(clock not in facts_ for clock in clocks) if clocks else days

    return "".join(part for part in _sentences(text) if not own(part)).strip()


def lines_of(raw: Any) -> list[str]:
    """What the model read as agreed: short lines, none with an amount or a covered number."""
    out: list[str] = []
    for one in raw if isinstance(raw, list) else []:
        line = " ".join(str(one).split()).lstrip("-• ")[:LINE] if isinstance(one, str) else ""
        if line and not intent.money(line) and "[" not in line and line not in out:
            out.append(line)
    return out[:MOST_LINES]


def goal_of(raw: Any) -> Goal:
    return raw if raw in STEPS else "none"


_PLAIN: Final = _set(
    "the and for with per from this that are is price prices cost costs fee fees rate rates "
    "rs inr rupees lakh lakhs crore crores onwards only what how much you your our kitna "
    "kitne kitni hai ka ki ke of in at to a an it all starts start starting have want need "
    "please pls sir madam ji bhai tell me give know can could kindly about batao bataiye bata do "
    "hi hello ok yes so then we i us kya"
)


def _telling(text: str) -> set[str]:
    """The words that say which product it is: "2 bhk" is one, an amount is none."""
    said = re.sub(r"(?<!\w)(\d{1,2})[ -]?(bhk|rk|kw|kva|bed)(?!\w)", r"\1\2", intent.plain(text))
    words = re.findall(r"\d{1,2}[a-z]{2,3}(?!\w)|[^\W\d_][^\s,.;:!?()/|\"-]+", said)
    return {word for word in words if len(word) > 1} - _PLAIN


def price_as_written(reply: str, priced: Sequence[str], theirs: Sequence[str]) -> bool:
    """Every figure of the reply stands in one saved answer, and it is the one about what they
    ask: with several prices written down, words of theirs must name it and no other fits as
    well."""
    sizes = {word for word in _telling(reply) if word[0].isdigit()}
    fits = [
        part
        for part in priced
        if not intent.unknown_amounts(reply, part) and sizes <= _telling(part)
    ]
    if len(fits) != 1:
        return False
    about, alone = _telling(fits[0]), len(priced) == 1
    common = set() if alone else set.intersection(*(_telling(part) for part in priced))
    for text in reversed(theirs):
        said = _telling(text)
        if not said:
            continue
        # The last message of theirs that names anything decides.
        if not sizes and any(word[0].isdigit() and word not in about for word in said):
            return False
        if alone:
            return bool((said | _telling(reply)) & about)
        scores = {part: len(said & (_telling(part) - common)) for part in priced}
        best = max(scores.values())
        return best > 0 and scores[fits[0]] == best and list(scores.values()).count(best) == 1
    return alone and bool(_telling(reply) & about)


_LATER: Final = re.compile(
    r"(?<!\S)(?:later|not now|not today|next (?:week|month|year)|some other (?:time|day)|"
    r"(?:will|i'll|we'll|let me|need to|have to) (?:think|discuss|check|ask|decide|get back)\S*|"
    r"baad (?:mein|me)|abhi nahi|abhi nhi|agle (?:hafte|mahine|saal)|soch(?:kar|ke|na|enge|unga)|"
    r"let (?:you|u) know|(?:i'm|i am|am|abhi|bit|little|very) busy|"
    r"busy (?:now|right now|today|hu|hoon|hun)|"
    r"in a meeting|driving|(?:talk|speak|discuss|check|ask)(?: \S+){0,2} (?:wife|husband|family|"
    r"parents|father|mother|partner|brother|sister)(?: first)?|socht[aei]|soch (?:ke|kar|lu\S*)|"
    r"p(?:u|oo)c?h{1,2} ?(?:ke|kar)|bata(?:ta|ti|te|unga|ungi|enge) ?(?:hu|hoon|hun|hain)?|"
    r"kalavto|kalavte|kalvto|kalvte|sangto|sangte|कळवतो|कळवते|सांगतो|सांगते|सोचता|सोचती|"
    r"बताता|बताती|बताऊंगा|बताऊंगी|बताएंगे|"
    r"nantar|aatta nako|pudhch\S*|vichar kar\S*|"
    r"बाद में|अभी नहीं|अगले (?:हफ्ते|महीने|साल)|सोचकर|सोचना|सोचेंगे|नंतर|आत्ता नको|पुढच्या|विचार कर\S*)(?!\S)"
)


def says_later(text: str | None) -> bool:
    """They want to be left for now: nothing is asked and nobody runs after them. "Can I come
    next week?" is a wish, not a later."""
    if not text or "?" in text or intent.wants_time(text):
        return False
    return any(_LATER.search(part) for part in intent.clauses(text))


_PROMISE: Final = re.compile(
    r"(?<!\S)(?:guarant\w+|promise|assur\w+|100 ?%|100 percent|in writing|garanti|gyarantee|pakka "
    r"(?:milega|hoga|result)|likh ?(?:kar|ke) d\w+|lihun d\w+|गारंटी|गॅरंटी|हमी|लिखकर|लिहून)(?!\S)"
)
_CONTRACT: Final = re.compile(
    r"(?<!\S)(?:contract|agreement|mou|terms and conditions|stamp paper|sign (?:the|a|an)?\s?\S*"
    r"(?:paper|deed|document)s?|sale deed|karar\w*|karaar\w*|करार\S*|एग्रीमेंट|अॅग्रीमेंट|अनुबंध)(?!\S)"
)


_PAY: Final = re.compile(
    r"(?<!\S)(?:(?:how|where|can|may|shall|should|want|ready)(?: \S+){0,2} pay|"
    r"pay (?:now|online|here)|"
    r"payment (?:link|kaise|kahan|kasa|kuthe|kar\S*)|(?:token|advance|booking amount)(?: \S+){0,2} "
    r"(?:du|dena|deu|denge|bhej\S*|pay|send|transfer|dyaych\S*|देना|दूं|देऊ)|"
    r"(?:pay|send|transfer) (?:\S+ )?(?:token|advance)|upi|gpay|google pay|phone ?pe|paytm|"
    r"qr code|neft|rtgs|यूपीआई|पेमेंट (?:लिंक|कैसे|कसे|कुठे|कर\S*))(?!\S)"
)
# What is planned changes, or they will not be there.
_CHANGES: Final = re.compile(
    r"(?<!\S)(?:cancel\S*|kansal|re-?schedul\S*|p(?:ost|re)pone\S*|something came up|"
    r"(?:change|shift|move)(?: \S+){0,2} (?:it|time|timing|date|day|visit|call|demo|meeting)|"
    r"(?:change|shift) (?:it|kar\S*)|(?:another|different|other) (?:day|time|date)|"
    r"(?:can't|cant|cannot|can not|won't|wont|not|unable to|couldn't)(?: \S+){0,3} (?:come|make it|"
    r"visit|attend|join|reach|be there|available|free)|(?:not|won't be) coming|"
    r"(?:be|running|bit|little|getting) late|"
    r"(?:nahi|nahin|nhi|nai) (?:aa|ho (?:pa|sak))\S*(?: \S+)?|"
    r"(?:aa|aana|aane|ho) (?:nahi|nahin|nhi)(?: \S+)?|(?:yenar|jamnar|yeta|jamat|yayla)(?: \S+)? "
    r"(?:nahi|nahin|nay)|(?:thod[ai] )?der (?:ho|se|hogi)\S*|ushir\S*|badal\S*|"
    r"रद्द|कैंसिल|कॅन्सल|कैंसल|"
    r"पोस्टपोन|नहीं (?:आ|हो पा)\S*(?: \S+)?|(?:येता )?(?:येणार|जमणार) नाही|येता येत नाही|"
    r"देर|उशीर\S*|बदल\S*)(?!\S)"
)
# Something only a person can have done, said as done.
_CLAIMS: Final = re.compile(
    r"(?<!\S)(?:(?:i|we|i've|we've|team)(?: (?:have|has|had|just|already|now|also)){0,2} (?:noted|"
    r"cancell?ed|moved|rescheduled|postponed|shifted|changed|updated|added|informed|arranged|told|"
    r"asked|registered|saved|recorded|shared|sent|passed|forwarded)|"
    r"(?:is|are|was|been|it's) (?:now )?(?:cancell?ed|moved|rescheduled|postponed|noted)|"
    r"(?:cancell?ed|moved|shifted|changed|rescheduled|postponed|noted) (?:your|it|the)|"
    r"(?:cancel|shift|change|note|reschedule|postpone|add|inform|update|bhej|bata|bol) "
    r"(?:kar )?(?:di|diya|diye|kiya|ki|li|liya|gay[aie]|kel[aie]|jhal[aie])|ko kar d(?:i|iya)|"
    r"(?:रद्द|कैंसिल|कॅन्सल|नोट|बदल|भेज|बता|शिफ्ट) (?:कर )?(?:दी|दिया|दिए|लिया|ली|गई|गया|केल\S*|झाल\S*))"
    r"(?!\S)"
)


def changes_plan(text: str | None) -> bool:
    """They can't come, come later, or want another time than the one that stands."""
    return any(_CHANGES.search(part) for part in intent.clauses(text or ""))


def overstates(reply: str, known: str) -> str | None:
    """The answer says something was done, or promises it, and the company never wrote that."""
    there = " ".join(intent.clauses(known))
    for part in intent.clauses(reply):
        for pattern, why in ((_CLAIMS, "says something was done"), (_PROMISE, "gives a promise")):
            found = pattern.search(part)
            if found is not None and found.group(0) not in there:
                return why
    return None


def for_a_person(text: str | None) -> str | None:
    """What nobody but a person may answer where the AI leads: paying, a contract, or a
    guarantee."""
    parts = intent.clauses(text or "")
    whole = intent.plain(text or "")
    if any(_PAY.search(part) for part in parts):
        return "payment"
    if any(_CONTRACT.search(part) for part in parts):
        return "contract"
    promised = any(_PROMISE.search(part) for part in parts) or _PROMISE.search(whole)
    return "guarantee" if promised else None


# ----- a row's note of its step -----------------------------------------------------------------


def time_id(at: datetime) -> str:
    return f"{TIME}{int(at.timestamp())}"


def time_of(choice: Any) -> datetime | None:
    """The time on a button of ours, from its id."""
    said = str(choice or "")
    digits = said.removeprefix(TIME)
    if not said.startswith(TIME) or not re.fullmatch(r"\d{9,11}", digits):
        return None
    return datetime.fromtimestamp(int(digits), UTC)


def dump(step: Step | None) -> str | None:
    if step is None:
        return None
    return json.dumps(
        {"does": step.does, "what": step.what, "times": [at.isoformat() for at in step.times]}
    )


def books(kept: Any) -> bool:
    """The answer of this row confirms a time that is written down only when it goes."""
    step = load(kept)
    return step is not None and step.does == "book"


def load(kept: Any) -> Step | None:
    try:
        value = json.loads(kept) if isinstance(kept, str) else kept
    except ValueError:
        return None
    if not isinstance(value, Mapping):
        return None
    does, what, raw = value.get("does"), value.get("what"), value.get("times")
    if does not in ("offer", "book") or what not in LONG or not isinstance(raw, list):
        return None
    try:
        times = tuple(datetime.fromisoformat(str(one)) for one in raw)
    except ValueError:
        return None
    good = times and all(at.tzinfo is not None for at in times)
    return Step(does, what, times) if good else None
