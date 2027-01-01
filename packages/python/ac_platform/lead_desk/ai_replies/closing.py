"""How the AI leads a chat to the next step, for a company that lets it ("How far may the AI
go": "leads"). No model and no database here (``booking`` has those).

One goal per message: what they asked is answered, then one question, or one next step. The
model says which (``STEPS``) and writes the words; this program does the rest:

- the two times of an offer, and every sentence that names one, are written here;
- which of the offered times they picked is read here; an unclear pick is a person's;
- a day and an hour they name themselves are booked while they are free, else the two nearest
  free ones are offered;
- who hesitates gets one small step with a day, once in a chat, and no goodbye;
- after ``MOST_QUESTIONS`` questions the next step is offered, whatever the model wanted;
- a yes to buying becomes a short read-back that ends in "Is this right?"; the yes to that is a
  person's to finish. Nothing here ever says won, paid or confirmed.
"""

from __future__ import annotations

import json
import re
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Final, Literal

from ac_platform.lead_desk.ai_replies import holding, intent, plain_time, when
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
        self,
        what: What,
        first: datetime | None = None,
        day: date | None = None,
        *,
        but: Iterable[datetime] = (),
        refused: Collection[when.Unsuited] = (),
    ) -> tuple[datetime, ...]:
        """Two free times: ``first``, when they named one that is free, then the next ones.
        ``but``: no half of a day in which one of these stands. ``refused``: what they said does
        not suit them, a whole day when they named no hour."""
        if not self.may_offer:
            return ()
        found = [first] if first is not None and self._good(first, what) else []
        start = first.astimezone(IST).date() if first is not None else day
        seen = {_half_of(at) for at in but}
        for half in _halves(self.hours, self.now, start):
            if half and (
                _half_of(half[0]) in seen or any(_refused(one, half[0]) for one in refused)
            ):
                continue
            at = next((one for one in half if self._good(one, what)), None)
            if at is not None and at not in found:
                found.append(at)
            if len(found) == 2:
                break
        return tuple(sorted(found))

    def near(self, wished: datetime, what: What) -> tuple[datetime, ...]:
        """The two free times nearest to the one they named: the same day first, and else about
        the same hour of the days around it."""
        if not self.may_offer:
            return ()
        local = wished.astimezone(IST)
        minutes = local.hour * 60 + local.minute
        found: list[tuple[float, float, datetime]] = []
        for ahead in range(DAYS + 1):
            on = self.now.astimezone(IST).date() + timedelta(days=ahead)
            for half in range(EARLIEST.hour * 2, LATEST.hour * 2):
                if half % 2 and what != "call":
                    continue
                at = datetime.combine(on, time(half // 2, half % 2 * 30), tzinfo=IST)
                if at < self.now + STILL or at == wished or not self.free(at, what):
                    continue
                away = abs((on - local.date()).days) * 24 * 60 + abs(half * 30 - minutes)
                found.append((away, -at.timestamp(), at.astimezone(UTC)))
        return tuple(sorted(at for _, _, at in sorted(found)[:2]))

    def small(self, day: date, refused: Collection[when.Unsuited] = ()) -> tuple[datetime, ...]:
        """One free time for a short call on this day, or on the next one that has any."""
        return self.times("call", None, day, refused=refused)[:1]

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


def _half_of(at: datetime) -> tuple[date, bool]:
    local = at.astimezone(IST)
    return local.date(), local.hour < 13


def _refused(what: when.Unsuited, at: datetime) -> bool:
    """This half of a day does not suit them: the day they named, the half with the hour they
    named, or that half of any day when they named the hour alone."""
    (day, early), (on, half) = _half_of(what.at), _half_of(at)
    return (not what.by_day or day == on) and (not what.by_hour or early == half)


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
    "agency": "what they sell, how they do it now and who does it, where it gets stuck",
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

# The lead lets it go: only this is said, whatever else the rules allow.
LETS_GO: Final = (
    "They let it go for now. Answer with one or two short, warm sentences and nothing else: that "
    "it "
    "is all right, and that they can write here whenever it is of use. No facts, no list, no "
    "question, no offer, no day."
)
RULE: Final = "\n".join(
    (
        "",
        "16. You lead this conversation to one next step: {goal}, in this order: what they need, "
        "then the one fact that fits it best, then the offer. Each reply has one goal. First "
        "answer what they asked, from the facts. Then do one thing and name it in "
        '"step":',
        '"ask": end with one short question about one thing you don\'t know yet ({learn}). Never '
        "ask what they told you already or what was asked before.",
        '"offer": you know what they need and they have had that fact, or they ask for a call, a '
        "visit or a demo. No question, no day, no hour: two free times are added under your words.",
        '"agree": only when they say clearly that they want to buy, book or join now. Leave '
        '"reply" empty and put two to five short lines into "agreed": what they said they want, '
        "in their language, only from this conversation, without prices.",
        '"none": they say later or thanks, or must ask somebody first, or the answer alone is '
        "enough.",
        "17. Read how they stand, and go one small step with them, never two:",
        '- They only look around, or ask "what is this?": say in one sentence what it is and what '
        "is in it for them, "
        "then ask one easy question. No list. Speak of {goal} only after they told you what they "
        "need.",
        '- Too costly, too far, cheaper elsewhere or "what do I get for so much money?", and they '
        "ask or go on talking, without "
        "asking you for less: show in a few "
        "words that you understood, then two things they get for it, from the facts, and ask what "
        "matters most to them. Don't say the price again unless they ask for it.",
        '- Somebody before you disappointed or cheated them (another company, "the last one", '
        '"my old teacher"), or they ask how they can be sure of you: this is no complaint about '
        "you, so don't hand off. Say in a few words that you are sorry it happened or that it is "
        "right to be careful. Never speak badly of others and never promise a result or that all "
        "will be well. Then name one fact of this business that they can see, try or check before "
        "they decide, and ask what went wrong there, or what worries them.",
        "- Confused, or they can't choose: put it in order in two short sentences, then one "
        "question with two choices. If you can't tell what confuses them, ask which point.",
        "Where no fact fits such a feeling, the understanding and the question are enough: hand "
        "off only when they ask for a fact you don't have. At such a moment write three short "
        "sentences at most: no list, and no price they did not ask for. Say only what the facts "
        "say, never what may follow from them. Never argue, never push.",
        "{terms}",
    )
)
SHAPE: Final = ', "step": "<ask|offer|agree|none>", "agreed": []'


TERMS_HANDED: Final = (
    "18. Guarantees, promises about results or delivery, contracts, and terms of payment that "
    "the facts don't have are a person's: hand off with reason \"unsure\"."
)
# Nobody reads it first, and the AI stays in the chat.
TERMS_SAID: Final = (
    "18. Guarantees, results, contracts, money back and terms of payment: say what the facts "
    "say, "
    "also when it is a no (\"we don't promise a number\"), and rule 1 for the part they don't "
    "have. "
    "Never promise anything."
)


def rule(talk: Talk, *, alone: bool = False) -> str:
    """``alone``: nobody reads the answer before it goes."""
    return RULE.format(
        goal=_GOAL[talk.what],
        learn=_LEARN.get(talk.trade or "", _LEARN_USUAL),
        terms=TERMS_SAID if alone else TERMS_HANDED,
    )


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
# None of the free times is left after what they said does not suit them.
_WHICH_DAY: Final[dict[What, dict[Tongue, str]]] = {
    "visit": {
        "en": "Which day and time suit you for a visit?",
        "hi": "आप किस दिन और किस समय आना चाहेंगे?",
        "mr": "तुम्हाला भेट द्यायला कोणता दिवस आणि कोणती वेळ चालेल?",
        "hinglish": "Aap kis din aur kis time aana chahenge?",
        "minglish": "Tumhala visit sathi konta divas aani konti vel chalel?",
    },
    "survey": {
        "en": "On which day and at what time may our team come to you?",
        "hi": "हमारी टीम किस दिन और किस समय आ जाए?",
        "mr": "आमच्या टीमने भेट द्यायला कोणता दिवस आणि कोणती वेळ चालेल?",
        "hinglish": "Hamari team kis din aur kis time aa jaye?",
        "minglish": "Aamchya team chya visit sathi konta divas aani konti vel chalel?",
    },
    "demo": {
        "en": "Which day and time suit you for a demo?",
        "hi": "डेमो के लिए कौन सा दिन और समय ठीक रहेगा?",
        "mr": "डेमो पाहायला कोणता दिवस आणि कोणती वेळ चालेल?",
        "hinglish": "Demo ke liye kaun sa din aur time theek rahega?",
        "minglish": "Demo sathi konta divas aani konti vel chalel?",
    },
    "call": {
        "en": "Which day and time suit you for a call?",
        "hi": "कॉल के लिए कौन सा दिन और समय ठीक रहेगा?",
        "mr": "कॉल करायला कोणता दिवस आणि कोणती वेळ चालेल?",
        "hinglish": "Call ke liye kaun sa din aur time theek rahega?",
        "minglish": "Call sathi konta divas aani konti vel chalel?",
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
        "mr": "झाले. तुमची भेट {time} आहे. भेटूया.",
        "hinglish": "Ho gaya. Aapki visit {time} ki hai. Milte hain.",
        "minglish": "Jhale. Tumchi visit {time} la aahe. Bhetuya.",
    },
    "survey": {
        "en": "Done. Our team comes to you on {time}.",
        "hi": "हो गया। हमारी टीम {time} आपके यहाँ आएगी।",
        "mr": "झाले. आमची टीम {time} तुमच्याकडे येईल.",
        "hinglish": "Ho gaya. Hamari team {time} aapke yahan aayegi.",
        "minglish": "Jhale. Aamchi team {time} la tumchyakade yeil.",
    },
    "demo": {
        "en": "Done. Your demo is on {time}.",
        "hi": "हो गया। आपका डेमो {time} का है।",
        "mr": "झाले. तुमचा डेमो {time} आहे.",
        "hinglish": "Ho gaya. Aapka demo {time} ka hai.",
        "minglish": "Jhale. Tumcha demo {time} la aahe.",
    },
    "call": {
        "en": "Done. We call you on {time}.",
        "hi": "हो गया। हम आपको {time} कॉल करेंगे।",
        "mr": "झाले. आम्ही तुम्हाला {time} कॉल करू.",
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
# The day and the hour they named themselves are taken, or outside the work hours.
_NOT_THEN: Final[dict[Tongue, str]] = {
    "en": "That time is not free with us.",
    "hi": "वह समय हमारे यहाँ खाली नहीं है।",
    "mr": "ती वेळ आमच्याकडे मोकळी नाही.",
    "hinglish": "Woh time hamare yahan free nahi hai.",
    "minglish": "Ti vel aamchyakade free nahi.",
}
# Under the company's own way to pay: a person is called at the same moment.
_WHO_PAYS: Final[dict[Tongue, str]] = {
    "en": "Our team will write to you here and help you with it.",
    "hi": "हमारी टीम आपको यहीं लिखेगी और मदद करेगी।",
    "mr": "आमची टीम तुम्हाला इथेच लिहील आणि मदत करेल.",
    "hinglish": "Hamari team aapko yahin likhegi aur help karegi.",
    "minglish": "Aamchi team tumhala ithech lihil ani madat karel.",
}
# What else they asked, when nobody can answer it before the time they just agreed on.
_THE_REST: Final[dict[Tongue, str]] = {
    "en": "We can speak about the rest then.",
    "hi": "बाकी बातें तब कर सकते हैं।",
    "mr": "बाकीचे आपण तेव्हा बोलू शकतो.",
    "hinglish": "Baaki baatein tab kar sakte hain.",
    "minglish": "Bakiche aapan tevha bolu shakto.",
}
# One small step for somebody who hesitates; the second one when somebody else decides too.
_SMALL: Final[dict[Tongue, str]] = {
    "en": "A short, free call can make it easier to decide. Does {times} suit you?",
    "hi": "एक छोटी, मुफ़्त कॉल से फ़ैसला आसान हो सकता है। क्या {times} ठीक रहेगा?",
    "mr": "एका छोट्या, मोफत कॉलमुळे ठरवणे सोपे होऊ शकते. {times} चालेल का?",
    "hinglish": "Ek chhoti, free call se decide karna aasan ho sakta hai. {times} theek rahega?",
    "minglish": "Eka chhotya, free call mule tharavne sope hou shakte. {times} chalel ka?",
}
_TOGETHER: Final[dict[Tongue, str]] = {
    "en": "On a short, free call you can both ask us everything. Does {times} suit you?",
    "hi": "एक छोटी, मुफ़्त कॉल पर आप दोनों सब कुछ पूछ सकते हैं। क्या {times} ठीक रहेगा?",
    "mr": "एका छोट्या, मोफत कॉलवर तुम्ही दोघे सगळे विचारू शकता. {times} चालेल का?",
    "hinglish": "Ek chhoti free call par aap dono sab pooch sakte hain. {times} theek rahega?",
    "minglish": "Eka chhotya, free call var tumhi doghe sagle vicharu shakta. {times} chalel ka?",
}
_STILL_FREE: Final[dict[Tongue, str]] = {
    "en": "Both times are still free: {times}?",
    "hi": "दोनों समय अभी खाली हैं: {times}?",
    "mr": "दोन्ही वेळा अजून मोकळ्या आहेत: {times}?",
    "hinglish": "Dono time abhi free hain: {times}?",
    "minglish": "Donhi vel ajun free aahet: {times}?",
}
_ONE_STILL_FREE: Final[dict[Tongue, str]] = {
    "en": "That time is still free: {times}?",
    "hi": "वह समय अभी खाली है: {times}?",
    "mr": "ती वेळ अजून मोकळी आहे: {times}?",
    "hinglish": "Woh time abhi free hai: {times}?",
    "minglish": "Ti vel ajun free aahe: {times}?",
}
_SMALL_STEPS: Final = (_SMALL, _TOGETHER)
_OFFERS: Final = (*_OFFER.values(), _STILL_FREE, _ONE_STILL_FREE, *_SMALL_STEPS)
_READ_BACK: Final[dict[Tongue, tuple[str, str]]] = {
    "en": ("Let me read it back:", "Is this right?"),
    "hi": ("एक बार पढ़ लेते हैं:", "क्या यह सही है?"),
    "mr": ("एकदा वाचून घेऊया:", "हे बरोबर आहे का?"),
    "hinglish": ("Ek baar padh lete hain:", "Kya yeh sahi hai?"),
    "minglish": ("Ekda vachun gheu ya:", "He barobar aahe ka?"),
}
_PERSON: Final[dict[Tongue, str]] = {
    "en": "Write PERSON any time to talk to a person.",
    "hi": 'किसी व्यक्ति से बात करनी हो तो "व्यक्ति" लिखिए।',
    "mr": 'माणसाशी बोलायचे असल्यास "माणूस" लिहा.',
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


def names(words: str, at: datetime) -> bool:
    """These words of ours name this very time, in whatever tongue."""
    tongues: tuple[Tongue, ...] = ("en", "hi", "mr")
    return any(spoken(at, how) in words for how in tongues)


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


def which_day_words(what: What, said: str | None) -> str:
    return _WHICH_DAY[what][tongue(said)]


def gone_words(what: What, times: Sequence[datetime], said: str | None) -> str:
    return f"{_GONE[tongue(said)]} {offer_words(what, times, said)}"


def not_then_words(what: What, times: Sequence[datetime], said: str | None) -> str:
    return f"{_NOT_THEN[tongue(said)]} {offer_words(what, times, said)}"


def small_words(at: datetime, said: str | None, *, together: bool) -> str:
    how = tongue(said)
    return (_TOGETHER if together else _SMALL)[how].format(times=spoken(at, how))


def pay_words(way: str, said: str | None) -> str:
    return f"{way}\n\n{_WHO_PAYS[tongue(said)]}"


def the_rest(said: str | None) -> str:
    return _THE_REST[tongue(said)]


def still_words(times: Sequence[datetime], said: str | None) -> str:
    how = tongue(said)
    row = _STILL_FREE if len(times) > 1 else _ONE_STILL_FREE
    return row[how].format(times=_both(times, how))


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
    fixed = (_start(row[how]) for row in _OFFERS for how in row)
    return next((line for line in fixed if line in words), None) if words else None


def is_offer(words: str | None) -> bool:
    """This message of ours offers times to pick from."""
    return _offer_in(words) is not None


def is_small_step(words: str | None) -> bool:
    """This message of ours holds the one small step for somebody who hesitates."""
    starts = (_start(row[how]) for row in _SMALL_STEPS for how in row)
    return bool(words) and any(line in (words or "") for line in starts)


def read_offer(words: str | None, now: datetime) -> Offered | None:
    """The times an offer of ours names, read from its words (a training chat keeps no other
    note of them)."""
    if not words or not is_offer(words):
        return None
    what: What = next(
        (one for one, row in _OFFER.items() if any(_start(x) in words for x in row.values())),
        "call",
    )
    first = now.astimezone(IST).replace(minute=0, second=0, microsecond=0)
    found = [
        at.astimezone(UTC)
        for step in range((DAYS + 2) * 24 * 4)
        if names(words, at := first + step * when.QUARTER)
    ]
    return Offered(what, tuple(found)) if found else None


def _start(row: str) -> str:
    return row.split("{times}")[0].strip()


def voice(ours: str | None) -> str | None:
    """Words in the tongue our own last sentence was in: "ok", "हो" or a tapped button says
    too little to tell it. None: it was no sentence of this program."""
    if ours is not None and is_read_back(ours):
        first, last = next(both for both in _READ_BACK.values() if ours.startswith(both[0]))
        return f"{first} {last}"
    return _offer_in(ours)


_TONGUES: Final[dict[str, Tongue]] = {
    **{_start(row[how]): how for row in _OFFERS for how in row},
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
    """``at``: the time they picked. ``other``: another time they named; ``sure``: with its day,
    so that it can be booked. Neither: it is not clear which, and a person asks them."""

    at: datetime | None = None
    other: datetime | None = None
    sure: bool = False


def no_time_in(text: str | None, now: datetime) -> bool:
    """A number or a day in it, but no answer to the times: "we are only 3 people", "I was busy
    yesterday"."""
    said = when.flat(text or "")
    if says_yes(text):
        return False
    if when.over(said) or _HOW_MANY.search(said):
        return not when.timed(_HOW_MANY.sub(" ", said), now) or when.over(said)
    return False


# "Only 3 people", "2 salesmen", "4 log": how many, and no hour.
_HOW_MANY: Final = re.compile(
    r"(?<!\S)\d{1,4} (?:ppl|people|persons?|log|lok|jan|jane|members?|staff|boys|girls|ladke|"
    r"sales\w*|employees|guys|engineers?|agents?|callers?|branches|shops?|din|days?|divas\S*|"
    r"लोग|लोक|जण|लड़के|लड़कियाँ|दिन|दिवस\S*)(?!\S)"
)


def pick(text: str | None, offered: Sequence[datetime], now: datetime) -> Pick | None:
    """What their answer to an offer means; None: it is about something else. A time is taken
    only from words that are plain through and through (``plain_time``)."""
    plain = plain_time.settles((text or "",), offered=True)
    found = _read_pick(text, offered, now, plain=plain)
    if found is not None and found.at is not None:
        said = when.flat(text or "")
        order = [bool(_FIRST.search(said)), bool(_SECOND.search(said))]
        if any(order) and not any(
            wanted and at == found.at for at, wanted in zip(offered, order, strict=False)
        ):
            return Pick()  # "The first one, Friday 11", and that is the second
    return found if plain or found is None else Pick()


def _read_pick(
    text: str | None, offered: Sequence[datetime], now: datetime, *, plain: bool
) -> Pick | None:
    if not text or not offered or puts_off(text):
        return None
    clear = None if asks_about_time(text, now) else when.clear(text, now)
    if clear is not None and when.names_day(text, now):
        same = next((at for at in offered if at == clear), None)
        return Pick(at=same) if same is not None else Pick(other=clear, sure=True)
    if says_later(text):
        return None  # "Not tomorrow, first I ask my wife"
    said = when.flat(text)
    named = when.named(said, now)
    if when.left_open(text, now) and (named.day is not None or named.hours or named.part):
        return Pick()  # "Tomorrow at 5, if I am free": none is taken for them
    if when.no_such_day(said, now):
        return Pick()
    days_ = {at.astimezone(IST).day for at in offered}
    dates = {
        int(match.group("day"))
        for match in _DATE.finditer(said)
        # "2nd one is fine": the second, unless we offered the second of a month.
        if match.group(0) not in ("1st", "2nd") or int(match.group("day")) in days_
    }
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
    rest = set() if plain else {word for word in rest if not word.isdigit()}
    if any(order):
        rest = {word for word in rest if not (_FIRST.match(word) or _SECOND.match(word))}
    if dates:
        rest = {word for word in rest if not re.fullmatch(_MONTHS, word)}
    if not timed and rest and ("?" in text or intent.asks_something(text)):
        return None  # "Is Sunday crowded?" asks something else
    if rest and hours and asks_about_time(text, now):
        return None
    if rest and any(order) and not hours and (intent.asks_something(text) or _TELLS.search(said)):
        return None  # "First tell me the fees"
    if rest or _NO.search(said) or _CAN_NOT.search(said):
        return Pick()
    if len(fits) == 1:
        return Pick(at=fits[0])
    if fits:
        return Pick()
    # "5 pm" alone means the day we spoke of.
    if clear is None or named.day is not None or len(hours) != 1:
        return Pick()
    of_day = offered[0].astimezone(IST).date()
    at = datetime.combine(of_day, clear.astimezone(IST).time(), tzinfo=IST)
    return Pick(other=at.astimezone(UTC)) if at > now else Pick()


# ----- a time they name by themselves -----------------------------------------------------------

_TELLS: Final = re.compile(
    r"(?<!\S)(?:tell|explain|send|share|show|give|need|details?|info\w*|bata\S*|samjha\S*|bhej\S*|"
    r"dikha\S*|sang\S*|samjav\S*|pathav\S*|dakhav\S*|mahiti|बता\S*|समझा\S*|भेज\S*|दिखा\S*|सांग\S*|"
    r"समजाव\S*|पाठव\S*|दाखव\S*|माहिती)(?!\S)"
)
_CALLS: Final = re.compile(
    r"(?<!\S)(?:(?:tele)?phone|call|calling|callback|fon|ring|talk|speak|baa?t|bolu\S*|bolna|"
    r"bolaych\S*|"
    r"bolne|कॉल|फोन|फ़ोन|कॉलबैक|बात|बोलू\S*|बोलायच\S*|बोलणे)(?!\S)"
)
_COMES: Final = re.compile(
    r"(?<!\S)(?:visit(?:ing)?|come|coming|appointment|meet(?:ing)?|aa?unga|aa?ungi|aa?yenge|aa?u|"
    r"aana|"
    r"aata|aate|aati|aao|aaiye|aa (?:raha|rahe|rahi|sakta|sakte|sakti|ja\S*)|"
    r"ye(?:to|te|u|in|en|nar|ila|il)|"
    r"yeun|"
    r"milna|milte|milenge|bhet\S*|विजिट|भेट\S*|येतो|येते|येऊ|येऊन|येईन|येणार|आऊंगा|आऊंगी|आएंगे|आऊं|"
    r"आना|आओ|आइए|आ (?:जा\S*|रहा|रहे|रही|सकता|सकते|सकती)|मिलना|मिलते|मिलेंगे)(?!\S)"
)
_SURVEYS: Final = re.compile(r"(?<!\S)(?:survey|सर्वे|सर्व्हे)(?!\S)")
_SHOWS: Final = re.compile(r"(?<!\S)(?:demo|डेमो)(?!\S)")
# Their own call, a call that was, or a call as a thing: no wish that we ring them.
_NO_WISH: Final = re.compile(
    r"(?<!\S)(?:(?:i|we|i'll|we'll)(?: (?:will|can|shall|may|am|are|have to|want to|"
    r"would like to))?"
    r"(?: \S+)? (?:call|calling|ring|phone)(?: (?:you|u|your|back))?(?= |$)(?! (?:from|with))|"
    r"(?:main?|mai|hum|mi|aa?mhi|मैं|हम|मी|आम्ही)(?: \S+){0,4} (?:call|phone|fon|कॉल|फोन|फ़ोन) "
    r"(?:kar(?:unga|ungi|enge|ta|te|ti|to|en|in|nar|u)|कर(?:ूंगा|ूंगी|ेंगे|ता|ते|ती|तो|ेन|ीन|णार|"
    r"ू))|"
    r"(?:missed|last|got a|had a|your|another|(?<!book )(?<!fix )(?<!schedule )(?<!arrange )"
    r"(?<!confirm )(?<!keep )(?<!do )(?<!have )(?:the|this)) (?:phone )?call|call(?:s)? "
    r"(?:record\S*|"
    r"cent\S*|"
    r"log\S*|quality|analy\S*|data|coach\S*|aaya|aala|आया|आला)|phone (?:number|no|num)|"
    r"(?:have|had|got|in|(?<!come )(?<!join )(?<!get )(?<!hop )(?<!jump )on) (?:a|an|my)(?: "
    r"(?!person|human|colleague)\S+)? (?:call|meeting)|"
    r"(?:sales|cold|all|many|record\S*) calls?|ki baat|की बात|kya baat)(?!\S)"
)
_ASKS_WHY: Final = re.compile(
    r"(?<!\S)(?:what|which|why|who|whose|how(?! about)|crowd\S*|open|closed|kaun\S*|kon\S*|kyu\S*|"
    r"kais[aei]|kas[aei]|kitn[aei]|kiti|क्या होगा|कौन\S*|कोण\S*|क्यों|कैस[ाेी]|कस[ाेी]|कितन[ाेी]|"
    r"किती)(?!\S)"
)
_PUTS_OFF: Final = re.compile(
    r"(?<!\S)(?:(?:let|tell|inform|update|confirm|msg|message|ping|text|write|get back)(?: to|"
    r" with)? "
    r"(?:you|u|it)|(?:i'll|i will|will|we'll) (?:\S+ )?(?:confirm|decide|think|see|tell|let|check|"
    r"ask|"
    r"get back|discuss)|bata(?:ta|ti|te|unga|ungi|enge|oonga)|sang(?:to|te|en|in|eel|nar)|"
    r"kal(?:a)?v(?:to|te|en|in)|बताता|बताती|बताते|बताऊंगा|बताऊंगी|बताएंगे|सांगतो|सांगते|सांगेन|"
    r"सांगीन|"
    r"कळवतो|कळवते|कळवेन|कळवीन)(?!\S)"
)
# Somebody else is to be rung, or on another number.
_ANOTHER_PERSON: Final = re.compile(
    r"(?<!\S)(?:call|phone|ring|कॉल|फोन)(?: to)? (?:my|his|her|him|them|our|their) ?\S*|"
    r"(?<!\S)(?:papa|mummy|husband|wife|brother|sister|father|mother|dad|mom|bhai|behen|didi|"
    r"manager|"
    r"partner|mister|missus|navr(?:a|ya)|bayko|pati|patni|पापा|पति|पत्नी|नवऱ्या|बायको|भाई|भाऊ) ?"
    r"(?:ko|la|la pan|ला|को)(?!\S)|(?<!\S)(?:this|other|another|different|new|dusr\S*) (?:number|"
    r"no)(?!\S)|"
    r"\d[\d\s-]{8,}\d"
)


_AND: Final = re.compile(
    r"(?<!\S)(?:and|also|plus|but|aur|ani|aani|pan|lekin|और|आणि|पण|लेकिन)(?!\S)"
)


def pieces(text: str) -> list[str]:
    """Their words cut where another thought begins: "Tuesday 11, and explain the hotel part"."""
    out: list[str] = []
    for part in re.split(r"[;!\n\u0964]+|(?<=\?)|,(?!\d)|\.(?!\d)", intent.plain(text)):
        out += _AND.split(part)
    return [part.strip() for part in out if re.search(r"[^\W_]", part)]


def asks_about_time(text: str, now: datetime) -> bool:
    """ "How crowded is it on Sunday at 11?" asks about a time and picks none."""
    timed = (when.flat(part) for part in pieces(text) if when.timed(part, now))
    return any(_ASKS_WHY.search(part) for part in timed)


# "Tuesday 11 works for me": a yes to a call, where they speak of one.
_SUITS: Final = re.compile(
    r"(?<!\S)(?:let(?:'s| us) (?:do|have|keep|fix|make it)|(?:works|suits|(?:is|are) (?:ok|okay|"
    r"fine|good))|"
    r"(?:keep|fix|book|schedule|arrange|have) (?:the |a |my |this )?(?:\S+ )?(?:call|person)|"
    r"(?:chalel|chalega|chalegi|jamel|thee?k rahega|theva|rakh\S*|kar l\S*|chel|confirm|nakki|"
    r"pakk[ai])|(?:do|come on|join|be on|get on) (?:the |a |my )?(?:\S+ )?call|नक्की|पक्का|पक्की|"
    r"ho sak\S*|possible|jamu shak\S*|हो सक\S*|होऊ शक\S*|"
    r"(?:चालेल|चलेगा|चलेगी|जमेल|ठीक रहेगा|ठेवा|रख\S*|कर ल\S*))(?!\S)"
)


_A_CALL: Final = re.compile(
    r"(?<!\S)(?:phone|call|callback|fon|ring|consultation|कॉल|फोन|फ़ोन|कॉलवर|कॉलबैक|फोनवर|"
    r"कन्सल्टेशन|कंसल्टेशन)(?!\S)"
)
_FREE_THEN: Final = re.compile(r"(?<!\S)(?:free|available|फ्री|मोकळा|मोकळी|खाली|mokl[aei]\S*)(?!\S)")


def speaks_of_a_call(text: str | None) -> bool:
    """A call with us stands in these words, theirs or ours."""
    return any(
        _A_CALL.search(said := when.flat(part)) and not _NO_WISH.search(said)
        for part in pieces(text or "")
    )


# "Then let's talk", "thik ahe, bolu": a yes to the talk, without a time.
_LETS_TALK: Final = re.compile(
    r"(?<!\S)(?:let(?:'s| us) (?:talk|speak|do (?:it|the call))|we can (?:talk|speak)|bolu(?: ya)?|"
    r"boluya|baat kar(?:te| lete| lenge|enge)(?: (?:hai|hain|h))?|बोलू(?: ?या)?|बोलूया|"
    r"बात कर(?:ते| लेते| लेंगे|ेंगे)(?: (?:हैं|है))?)$"
)


def lets_talk(text: str | None) -> bool:
    """They say yes to the talk that was named."""
    return any(
        _LETS_TALK.search(said) and not _NO.search(said) and "?" not in part
        for part in pieces(text or "")
        if (said := when.flat(part))
    )


def suits(text: str | None, now: datetime) -> bool:
    """ "Tomorrow at 11, all right?", "I'm free Wednesday 12": the time they name for what was
    spoken of. "At 11 the shop opens" is none."""
    for part in pieces(text or ""):
        said = when.flat(part)
        rest = set(when.without_time(said).split()) - _WITH_A_TIME - _YES
        if when.clear(part, now) is None or _NO.search(said) or _CAN_NOT.search(said):
            continue
        if not rest or _SUITS.search(said) or _FREE_THEN.search(said):
            return True
    return False


def names_a_call(text: str) -> bool:
    """One of their thoughts holds the wish for a call and its day or hour together: whatever they
    put off beside it, that call is meant."""
    calls = bool(_CALLS.search(when.flat(text)))
    for piece in pieces(text):
        said = when.flat(piece)
        if when.without_time(said) == said or _PUTS_OFF.search(said) or _NO_WISH.search(said):
            continue
        short = len(said.split()) <= 6 and not _NO.search(said)
        if intent.wants_time(piece) or (calls and (short or _SUITS.search(said))):
            return True
    return False


# "The customer looks for an hour and says he will think": the customer's words.
_CUSTOMER_SAYS: Final = re.compile(
    r"(?:customers?|clients?|buyers?|grahak\w*|gi?raik\w*|dealers?|patients?|parents|ग्राहक|क्लाइंट|"
    r"क्लायंट|कस्टमर|मरीज|मरीज़|पालक|डीलर)[^,.;!?\n\u0964]*?\b(?:says?|bol(?:ta|te|ti|tat)|kehta|"
    r"kehte|"
    r"kahte|mhan\w*|(?:बोलत|कहत|म्हणत)[^\s,.;!?\u0964]*)[^.;!?\n\u0964]*?(?=[,.;!?\n\u0964]|$)",
    re.I,
)


def puts_off(text: str) -> bool:
    """ "I'll tell you tomorrow at 11": that is when they write, not when we call."""
    text = _CUSTOMER_SAYS.sub(" ", text)
    if names_a_call(text):
        return False  # "Call on Wednesday at 11. I'll ask my brother to join"
    return any(
        _PUTS_OFF.search(when.flat(part)) for one in intent.to_us(text) for part in pieces(one)
    )


def step_named(text: str, usual: What, ours: str | None) -> What | None:
    """What the time they name is for: a call, or what this company leads to. None: they ask for
    neither, so the time is not ours to book."""
    said = when.flat(text)
    parts = [when.flat(part) for part in pieces(text)]
    if _SHOWS.search(said) and usual == "demo":
        return "demo"
    if any(_CALLS.search(part) and not _NO_WISH.search(part) for part in parts):
        return "call"
    if names_a_call(text) and not _COMES.search(said):
        return "call"
    if _SURVEYS.search(said):
        return "survey" if usual == "survey" else None
    if usual in ("visit", "survey") and _COMES.search(said) and not _NO_WISH.search(said):
        return usual
    if _CALLS.search(said) or _COMES.search(said) or _SHOWS.search(said):
        return None
    # A day and an hour alone answer what we asked for: "When may we call you?"
    rest = set(when.without_time(said).split()) - _WITH_A_TIME - _YES
    asked = " ".join(when.flat(one) for one in questions(ours or ""))
    if {word for word in rest if not word.isdigit() and not re.fullmatch(_MONTHS, word)}:
        return None
    if _CALLS.search(asked) or (_SHOWS.search(asked) and usual != "demo"):
        return "call"
    return usual if _SHOWS.search(asked) or _COMES.search(asked) else None


# Who comes to whom, in the words beside the day and the hour.
_YOU: Final = (
    r"(?:you|u|someone|somebody|anyone|anybody|person|team|"
    r"(?:aap|tum|koi|आप|तुम|कोई)(?! (?:se|ke|ki|ka|ko|kade|के|से|की|का|को|कडे))|aapko|tumhala|"
    r"tumhi|tumi|aapan|apan|तुम्ही|तुम्हाला|आपको|आपण)"
)
_COME: Final = (
    r"(?:come|coming|visit(?! (?:fix|book|kar(?:wa|va)|confirm|set|schedule|rakh|dila))|visiting|"
    r"meet|see|aana|aane|aao|aaiye|aaiyega|aaoge|aayenge|aaenge|aate|aa \S+|"
    r"mil(?:o|iye|ne|na|te|enge)?|"
    r"ye[tuin]\S*|yaal|yayla|yaych\S*|bhet\S*|आना|आने|आओ|आइए|आओगे|आएंगे|आएँगे|आते|आ \S+|मिल\S*|"
    r"ये[तणईऊ]\S*|येऊ\S*|याल|यायला|यायच\S*|भेट\S*|विजिट|व्हिजिट)"
)
_COMES_TO_THEM: Final = re.compile(
    rf"(?<!\S)(?:{_YOU}(?: \S+){{0,5}}? {_COME}|"
    # "Please come", "aa jaiye", "visit karo", "yeu shakta ka"
    r"(?:please|pls|plz|kindly) visit(?= (?:at|on|by|me|us)(?!\S)|$)|meet me|visit (?:me|us)|"
    r"(?<!i )(?<!we )(?<!will )(?<!'ll )(?<!can )(?<!shall )(?<!to )(?<!may )(?<!could )"
    r"(?<!also )come|"
    r"aao|aaiye|aaiyega|aaoge|aa (?:jao|jaiye|jaiyega|jaana|jana)(?! (?:hai|h|chah\S*)(?!\S))|"
    r"aana$|yeu shakt?[ae]l?(?: ka)?$|yaal|yenar (?:ka|kay)|(?:bhet|visit) dya|"
    r"visit (?:karo|kariye|karein?|kara|kijiye|kar (?:lo|lijiye|lena))|"
    r"आओ|आइए|आओगे|आ (?:जाओ|जाइए|जाना)(?! (?:है|चाह\S*)(?!\S))|आना$|येऊ शक(?:ता|ाल|ेल)(?: का)?$|"
    r"याल|येणार (?:का|काय)|भेट द्या|(?:विजिट|व्हिजिट) (?:करो|करिए|करें|करा|कीजिए|कर (?:लो|लीजिए)))"
    r"(?!\S)"
)
# "Kal 11 baje aa sakte hain?": either of us.
_ONE_OF_US: Final = re.compile(r"(?<!\S)(?:aa sakte|आ सकते)(?!\S)")
# "Kal 11 baje aa rahe ho kya?", "aayenge aap", "yenar aahat ka": are you coming?
_ARE_YOU_COMING: Final = re.compile(
    r"(?<!\S)(?:aa ?r(?:a|e)?h[aei] ho+|aane wale ho|aate ho|aa ?ja+oge|"
    r"आ रह[ाेी] हो|आने वाले हो|आते हो|आ जाओगे|"
    r"yet (?:aahat|ahat|aahes|ahes)|yetay|yenar (?:aahat|ahat|aahes|ahes)|yeshil|"
    r"येत आह(?:ात|ेस)|येताय|येणार आह(?:ात|ेस)|येशील)(?!\S)"
)
# These are said of "we" and of "they" too: with "you" or "kya" behind them, "kya" before them, or
# as a question of their own, they ask us.
_COMING_HI: Final = (
    r"(?:aa?yenge|aa?enge|aa ?ja+(?:y?enge)|aa ?r(?:a|e)?h[aei] (?:hai|hain|he|h)|"
    r"aane wale (?:hai|hain|h)|aate (?:hai|hain|h)|"
    r"आएंगे|आएँगे|आयेंगे|आ जाएंगे|आ जाएँगे|आ जायेंगे|आ रह[ाेी] (?:हैं|है)|आने वाले (?:हैं|है)|"
    r"आते (?:हैं|है))"
)
_COMING_MR: Final = r"(?:yenar(?: (?:aahe|ahe))?|yeta|yete|yeil|yetil|येणार(?: आहे)?|येता|येते|येईल|येतील)"
_COMING_ASKED: Final = re.compile(
    rf"(?<!\S){_COMING_HI} (?:aap|tum|kya|na|आप|तुम|क्या|ना|न)(?!\S)"
    r"(?! (?:se|ke|ki|ka|ko|के|से|की|का|को)(?!\S))|"
    rf"^(?:kya|क्या) (?:\S+ ){{0,4}}?{_COMING_HI}(?!\S)|"
    rf"(?<!\S){_COMING_MR} (?:na |ना )?(?:ka|kay|na|का|काय|ना)(?!\S)"
)
_COMING_ALONE: Final = re.compile(rf"(?<!\S)(?:{_COMING_HI}|{_COMING_MR})$")
_WE_HI: Final = re.compile(r"(?<!\S)(?:main?|mai|hum|mi|aamhi|amhi|मैं|हम|मी|आम्ही)(?!\S)")
_COMES_TO_US: Final = re.compile(
    r"(?<!\S)(?:come|coming|be there|visiting|(?:i|we|i'll|we'll|will|can|shall|may|to) visit|"
    r"(?:to|i|we|can i|can we) see|(?:your|ur|aapke|tumchya|आपके|तुमच्या) \S+|"
    r"aa?u?u?ng[ai]|aa?yenge|aa?enge|aana|aane|aat[aei]|aau|aa \S+|"
    r"ye(?:to|te|u|in|en|een|nar|naar)|"
    r"yaych\S*|yayla|dekhn\S+|bagh\S+|pah[au]\S+|visit (?:karna|karun|karte|karenge|karung[ai])|"
    r"आ(?:ऊं|ऊँ)\S*|आएंगे|आएँगे|आना|आने|आत[ाेी]|आ \S+|येतो|येते|येऊ|येईन|येणार|यायच\S*|यायला|"
    r"देखन\S+|बघ\S+|पाह\S+|(?:विजिट|व्हिजिट) (?:करना|करेंगे|करूंगा|करूंगी))(?!\S)"
)
# On a call nobody goes anywhere.
_ON_A_CALL: Final = re.compile(
    r"(?<!\S)(?:come|get|join|connect|meet) (?:on|over) (?:a |the )?(?:call|phone)(?!\S)"
)


def asks_if_we_come(text: str) -> bool:
    """ "Kal 11 baje aa rahe ho kya?": they ask whether we come. "Aata hoon", "hum aayenge" and
    "aau kya" are their own way to us."""
    for cut in re.findall(r"[^,;.!?\n\u0964]+\??", intent.plain(text)):
        said = when.without_time(when.flat(cut))
        if _ARE_YOU_COMING.search(said):
            return True
        if _WE_HI.search(said):
            continue
        if _COMING_ASKED.search(said) or ("?" in cut and _COMING_ALONE.search(said)):
            return True
    return False


# "Call, then visit": which of the two the time is for, a person asks.
_THEN: Final = re.compile(
    r"(?<!\S)(?:then|after that|afterwards|phir|fir|uske baad|mag|nantar|tyanantar|फिर|उसके बाद|"
    r"मग|नंतर|त्यानंतर)(?!\S)"
)


def two_wishes(text: str) -> bool:
    """ "Call Friday 11 then visit": a call and a visit in one, and one time."""
    said = when.without_time(when.flat(text))
    calls = [match.start() for match in _CALLS.finditer(said)]
    comes = [match.start() for part in (_COMES, _SHOWS) for match in part.finditer(said)]
    if not calls or not comes or not _rung(said):
        return False
    return any(
        min(calls) < then.start() < max(comes) or min(comes) < then.start() < max(calls)
        for then in _THEN.finditer(said)
    )


def right_way(texts: Iterable[str], what: What, *, before: str | None = None) -> bool:
    """Who comes to whom in their words is as the step has it: to a visit they come to us, for a
    survey one of ours goes to them, and for a call nobody goes. "Can someone come tomorrow at
    11?" is no visit at our place: a person agrees on it. ``before``: what they had written
    before our last message."""
    for text in texts:
        if two_wishes(text):
            return False
        parts = [when.without_time(when.flat(part)) for part in re.split(r"[,;.!?\n\u0964]", text)]
        said = [part for one in parts if (part := _ON_A_CALL.sub(" ", one).strip())]
        here = any(map(_COMES_TO_US.search, said))
        there = any(map(_COMES_TO_THEM.search, said))
        if asks_if_we_come(text) and not (what == "survey" and there):
            return False
        if what != "survey" and any(map(_SURVEYS.search, said)):
            return False  # we have none
        if any(_ONE_OF_US.search(part) and not _WE_HI.search(part) for part in said):
            return False
        if what == "call":
            calls = any(map(_CALLS.search, said))
            if here or there or (not calls and any(map(_COMES.search, said))):
                return False
            continue
        if there if what != "survey" else here and not there:
            return False
        if any(map(_rung, said)) and (here or there):
            return False  # a call and a visit in one
    if what not in ("visit", "demo") or not before:
        return True
    return not _COMES_TO_THEM.search(when.without_time(when.flat(before)))


def _rung(said: str) -> bool:
    return bool(_CALLS.search(said)) and not _NO_WISH.search(said)


def rather_a_call(texts: Iterable[str]) -> bool:
    """ "Call me tomorrow at 3", after we offered a visit or a demo: a call is what they want."""
    said = [_ON_A_CALL.sub(" ", when.flat(text)) for text in texts]
    return any(map(_rung, said)) and not any(
        _COMES.search(one) or _SHOWS.search(one) for one in said
    )


_NO_CALL: Final = re.compile(
    # "I'd rather see it in messages" is one too.
    r"(?<!\S)(?:(?:msg|msgs|message|messages|chat|whatsapp|text) ?(?:pe|par|me|mai|mein|var|madhe|"
    r"madhye|on) (?:hi|ch|only)(?!\S)|only (?:on|by|in) (?:chat|messages?|text|whatsapp)|"
    # "I have no time for a call"
    r"(?:call|phone|consultation|meeting|कॉल|फोन|मीटिंग)\S* (?:\S+ ){0,3}(?:vel|time|samay|वेळ|"
    r"टाइम|समय) (?:nahi|nhi|nahin|नाही|नहीं)|(?:no|not? much|don't have) time (?:for|to) (?:a |the |"
    r"any )?(?:call|phone|meeting|talk)|"
    r"(?:मैसेज|मेसेज|चैट|चॅट) ?(?:में|पर|पे|मध्ये|वर)? (?:ही|च)(?!\S)|मेसेज(?:वर|मध्ये)च(?!\S)|"
    r"(?:no|not|don't|dont|without) (?:\S+ )?(?:call|calls|calling|phone)|"
    r"(?:call|calls|phone|कॉल|फोन|फ़ोन) (?:\S+ )?"
    r"(?:nahi|nhi|nahin|nako|mat|naka|नहीं|नाही|नको|मत|नका)"
    # "The call didn't come" is none; "call nako, aamhi ..." is one.
    r"(?! (?:sun|uth|uchal|uchl|aa(?!mh|p)|lag|mil|सुन|उठ|उचल|आ(?!म्ह|प)|लग|मिल)))(?=\s|$)"
)


def no_call(text: str | None) -> bool:
    """ "Not on a call": it isn't offered again by itself."""
    return bool(_NO_CALL.search(when.flat(text or "")))


_OUR_CALL: Final = re.compile(
    r"(?<!\S)(?:(?:call|phone|ring) (?:you|u)|(?:a|an|free|short|quick|ek|chot\S*|एक|छोट\S*) "
    r"(?:\S+ ){0,2}(?:call|consultation|कॉल|कन्सल्टेशन|कंसल्टेशन)|"
    r"(?:aapko|aapse|tumhala|tumchyashi|आपको|आपसे|तुम्हाला|तुमच्याशी) (?:\S+ ){0,4}"
    r"(?:call|phone|fon|कॉल|फोन|फ़ोन))(?!\S)"
)


def offers_a_call(sentence: str) -> bool:
    """A question of ours whether we may phone them."""
    return "?" in sentence and bool(_OUR_CALL.search(when.flat(sentence)))


_WANTS_BESIDE: Final = re.compile(
    r"(?<!\S)(?:(?:check|confirm|ask|tell me|let me know|find out) (?:\S+ ){0,3}(?:if|whether|"
    r"who|how|"
    r"what)|(?:can|will|may) (?:he|she|they|my|our) )|(?:bata|sang|puch|vichar|pata)\S* (?:\S+ "
    r"){0,3}"
    r"(?:kya|kay|ka|ki)(?!\S)"
)


def wants_beside(text: str | None) -> bool:
    """Beside the time that stands they want to know something else."""
    return any(
        _WANTS_BESIDE.search(when.flat(part))
        for part in pieces(text or "")
        if not when.holds_a_time(part)
    )


def asks_when_to_call(ours: str | None) -> bool:
    """Our last words ask which day or hour suits them for a call, whoever of us wrote them."""
    return any(
        _CALLS.search(said := when.flat(one)) and _ASKS_WHEN.search(said)
        for one in questions(ours or "")
    )


_ASKS_WHEN: Final = re.compile(
    r"(?<!\S)(?:when|what (?:day|time)|which (?:day|time|one)|kab|kadhi|kaun ?sa|konta|konti|time|"
    r"samay|vel|कब|कधी|समय|वेळ|कौन सा|कोणती|कोणता)(?!\S)"
)


# "Not possible now", "the budget isn't there", "too costly for us": a soft no.
_SOFT_NO: Final = re.compile(
    r"(?<!\S)(?:not (?:possible )?(?:for us|for me|now|right now|at this time|this (?:season|"
    r"month|"
    r"year))|not possible$|"
    r"can(?:'t|not) afford|out of (?:my|our) budget|no budget|(?:don't|dont) have (?:the |a "
    r")?budget|"
    r"(?:abhi|filhal|philhal|sadhya|saddhya|ata|aatta) (?:to |tari |ke liye )?(?:nako|(?:nahi|"
    r"nahin|"
    r"nhi)(?:$| (?:chahiye|lena|karna|ho|jam\S*|kar\S*|ghy\S*|ghe\S*|pahije))|"
    r"(?:possible|shakya|jam\S*|zarurat|jarurat|garaj) (?:nahi|nahin|nhi))|"
    r"budget (?:abhi |itna |sadhya |evdha |tevdha |hi |bhi )*(?:nahi|nahin|nhi|nay)|"
    r"nahi ho (?:payega|paega|sakta)$|"
    r"(?:mahag|mehenga|mehnga|mahanga|jast|zyada|jyada) (?:pad\S*|hoil|hoga)|"
    r"parvad(?:nar|at|el)\S* nahi|(?:अभी|फिलहाल|सध्या|आत्ता) (?:तो |तरी |के लिए )?(?:नको|(?:नहीं|"
    r"नाही)(?:$| "
    r"(?:चाहिए|लेना|करना|हो|जम\S*|कर\S*|घ्य\S*|घे\S*|पाहिजे))|(?:शक्य|संभव|जम\S*|ज़रूरत|जरूरत|"
    r"गरज) (?:नहीं|नाही))|"
    r"(?:बजट|बजेट) (?:अभी |इतना |सध्या |एवढा |तेवढा |ही |भी )*(?:नहीं|नाही)|"
    r"(?:महंगा|महँगा|महाग|जास्त|ज्यादा|ज़्यादा) (?:पड\S*|होईल|होगा)|"
    r"परवड(?:णार|त) नाही|(?:बाद में|नंतर) (?:देख\S*|बघ\S*|पाहू))(?!\S)"
)


def soft_no(text: str | None) -> bool:
    """ "Not now", "too costly for us": they are let go kindly, unless they ask or wish for
    something in the same breath."""
    if not text or asks(text) or intent.wants_time(text) or puts_off(text):
        return False
    return leaves_it(text) or bool(_SOFT_NO.search(when.flat(text)))


def let_go(last: str | None, theirs: Sequence[str]) -> bool:
    """A soft no now, or one just before with nothing asked since ("Not now." "When the flats
    are sold"). ``theirs``: all they wrote, the last one too."""
    if soft_no(last):
        return True
    said = last or ""
    if asks(said) or intent.asks_something(said) or intent.wants_time(said):
        return False
    return len(said.split()) <= 8 and any(map(soft_no, theirs[-3:-1]))


# "Too costly, leave it": a no, though no "not interested".
_LEAVES_IT: Final = re.compile(
    r"(?<!\S)(?:leave it|let it be|no thanks|not for me|rehne d\S+|rahu dya\S*|rahu de|"
    r"(?:nahi|nahin) (?:jamnar|jamega|jamel)|jamnar nahi|रहने द\S+|राहू द\S+|"
    r"(?:जमणार|परवडणार) नाही|नाही (?:जमणार|परवडणार)|नहीं जमेगा)(?!\S)"
)


# "Two free times are below", said by a model where the program puts none.
_BELOW: Final = re.compile(
    r"(?<!\S)(?:below|given here|niche|neeche|khali|khalil|नीचे|खाली|खालील)(?!\S)"
)
_SLOTS: Final = re.compile(
    r"(?<!\S)(?:times?|slots?|samay|vel\S*|options?|समय\S*|वेळ\S*|वेळा\S*|विकल्प\S*|"
    r"पर्याय\S*)(?!\S)"
)


def points_below(words: str) -> bool:
    """ "Pick one of the times below"."""
    return any(
        _BELOW.search(said := intent.plain(one)) and _SLOTS.search(said)
        for one in intent.sentences(words)
    )


def without_empty_offer(words: str) -> str:
    """The reply without the sentences that point at times nobody offers."""
    said = intent.sentences(words)
    kept = [
        one
        for one in said
        if not (_BELOW.search(flat := intent.plain(one)) and _SLOTS.search(flat))
    ]
    return words if len(kept) == len(said) else "".join(kept).strip()


def leaves_it(text: str | None) -> bool:
    """They let it be, ask nothing and speak of no later time: no next step is laid before them."""
    if not text or "?" in text or asks(text) or says_later(text):
        return False
    said = " ".join(when.flat(part) for part in intent.to_us(text))
    return bool(_LEAVES_IT.search(said)) and not re.search(r"\bthey (?:\S+ )?leave it\b", said)


def takes_back(text: str) -> bool:
    """ "No, leave it": what they wrote before it stands no longer."""
    said = when.flat(text)
    leaves = re.search(r"(?<!\S)(?:wait|sorry|leave|rehne|rahu|jaude)(?!\S)", said)
    return bool(leaves or _NO.search(said))


def for_somebody_else(text: str) -> bool:
    return bool(_ANOTHER_PERSON.search(intent.plain(text)))


_WHICH: Final = re.compile(
    r"(?<!\S)(?:what|when|where|which|who|whose|why|how|kya|kab|kaha|kahan|kais[aei]|kitn[aei]|"
    r"kaun\S*|kyu\S*|kay|kadhi|kuthe|kas[aei]|kashi|kiti|kon\S*|क्या|कब|कहां|कहाँ|कैसे|कैसा|कितन[ाेी]|"
    r"कौन\S*|क्यों|काय|कधी|कुठे|कसे|कसा|कशी|किती|कोण\S*)(?!\S)"
    r"|^(?:can|could|do|does|is|are|will|would|may|shall) "
    r"(?:i|we|you|u|it|there|the|this|that)(?!\S)"
)


def asks(text: str) -> bool:
    """A question, with its mark or without. "My wife will also come" is none."""
    return "?" in text or any(_WHICH.search(part) for part in intent.clauses(text))


# "Tomorrow at 11, all right?": the time itself is meant.
_IS_IT_FINE: Final = re.compile(
    r"(?:is (?:it|that) )?(?:all right|alright|ok|okay|fine|possible)|(?:theek|thik|chalega|chalel|"
    r"ठीक|चलेगा|चालेल)(?: (?:hai|aahe|rahega|ka|na|है|आहे|रहेगा|का|ना))*"
)


def asks_beside(texts: Iterable[str], now: datetime) -> bool:
    """Beside the time they ask or want something else, and that wants its own answer."""
    for text in texts:
        for part in pieces(text):
            said = when.flat(part)
            if when.timed(part, now) or _CALLS.search(said):
                continue
            if _IS_IT_FINE.fullmatch(said):
                continue
            if len(said.split()) > 1 and (asks(part) or _TELLS.search(said)):
                return True
            if "?" in part and not _WITH_A_TIME.issuperset(said.split()):
                return True  # "Fees?"
    return False


# ----- what the model wrote --------------------------------------------------------------------

_SENTENCE: Final = re.compile(r"[^.!?\u0964\n]*(?:\.(?=\d)[^.!?\u0964\n]*)*[.!?\u0964\n]*\s*")


def _sentences(text: str) -> list[str]:
    out: list[str] = []
    for part in _SENTENCE.findall(text):
        if out and intent.open_quote(out[-1]) and "\n" not in out[-1]:
            out[-1] += part  # "Ask \"what worries you?\" first": a question that is quoted
        elif part.strip():
            out.append(part)
    return out


_QUOTED: Final = re.compile(r"\"[^\"\n]*\"|\u201c[^\u201d\n]*\u201d")


def _is_question(sentence: str) -> bool:
    return "?" in _QUOTED.sub(" ", sentence)


def questions(text: str) -> list[str]:
    return [part.strip()[:160] for part in _sentences(text) if _is_question(part)]


def one_question(text: str) -> str:
    """Everything up to the first question: a second one makes them choose what to answer."""
    kept = []
    for part in _sentences(text):
        kept.append(part)
        if _is_question(part):
            break
    return "".join(kept).strip()


def no_question(text: str) -> str:
    return "".join(part for part in _sentences(text) if not _is_question(part)).strip()


def once(text: str, ours: Iterable[str]) -> str:
    """Without a sentence we wrote in this chat already. The first one stays (it is the answer to
    what they asked now), and so does a line of a list and what we say about ourselves."""
    before = {_same(part) for words in ours for part in _sentences(words)}
    kept = [
        part
        for place, part in enumerate(_sentences(text))
        if not place
        or "?" in part
        or part.lstrip().startswith("- ")
        or len(_same(part)) < 4
        or re.search(r"\bAI\b", part)
        or _same(part) not in before
    ]
    return "".join(kept).strip()


def _same(sentence: str) -> frozenset[str]:
    return frozenset(re.findall(r"[^\W_]+", intent.plain(sentence)))


_INLINE: Final = re.compile(r"(?<=[^\s])[ \t]+- (?=\S)")


def laid_out(text: str) -> str:
    """How people lay a message out: points under each other, and a question that follows more
    than one sentence on a line of its own. No word changes."""
    if len(_INLINE.findall(text)) + text.count("\n- ") + text.startswith("- ") >= 2:
        text = _INLINE.sub("\n- ", text)
    parts = _sentences(text)
    if len(parts) > 2 and _is_question(parts[-1]) and not any(map(_is_question, parts[:-1])):
        before = "".join(parts[:-1])
        if not before.endswith("\n"):
            return f"{before.rstrip()}\n\n{parts[-1].strip()}"
    return text


# "I can't confirm the time": beside the time that this program just set, that is not so.
_NOT_MINE: Final = re.compile(
    r"(?=.*(?:confirm|book|nakki|pakka|कन्फर्म|कंफर्म|बुक|नक्की|पक्का|निश्चित))"
    r"(?=.*(?:can't|cannot|can not|not able|nahi|nahin|नहीं|नाही|only|sirf|fakta?|phakta|सिर्फ|"
    r"सिर्फ़|फक्त))",
    re.I | re.S,
)


_CHOOSE: Final = re.compile(
    r"\b(?:pick|choose|select|nivda|nivad\w*|chun\w*)\b|निवड|चुन(?:िए|िये|ें|ो|\b)", re.I
)


def for_a_set_time(words: str) -> str:
    """What may stand above the time that was set: no "I can't book it", no "pick one below"."""
    kept = [
        part
        for part in _sentences(words)
        if not _NOT_MINE.search(part) and not (_CHOOSE.search(part) and len(part.split()) <= 8)
    ]
    return without_empty_offer("".join(kept).strip())


def under(words: str, offer: str) -> str:
    """The two times behind one short sentence, or under more of them."""
    between = "\n\n" if len(_sentences(words)) > 1 else " "
    return f"{words}{between}{offer}".strip()


_FREE: Final = re.compile(r"\b(?:free|available)\b", re.I)


def without_own_times(text: str, known: str, now: datetime, *, days: bool = True) -> str:
    """Without a sentence that sets a time by itself: only the program names one. ``days``: nor
    one that names a day alone ("Come on Sunday")."""
    facts_ = when.flat(known)

    def own(part: str) -> bool:
        clocks = [match.group(0).strip() for match in when.CLOCK.finditer(when.flat(part))]
        if when.read(part, now) is None and not (clocks and intent.promises(part)):
            return False
        if clocks:
            return any(clock not in facts_ for clock in clocks)
        # "A free trial, and classes in the evening too" tells a fact and sets no time.
        if when.named(when.flat(part), now).day is None:
            return days and when.read(_FREE.sub(" ", part), now) is not None
        return days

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
    r"बाद में|अभी नहीं|अगले (?:हफ्ते|महीने|साल)|सोचकर|सोचना|सोचेंगे|नंतर|आत्ता नको|पुढच्या|"
    r"विचार कर\S*)(?!\S)"
)


# "They took the money and nobody asked later": it tells what happened, and wishes for nothing.
_TOLD: Final = re.compile(
    r"(?<!\S)(?:later|baad (?:mein|me)|nantar|बाद में|नंतर)(?!\S)(?=.*(?<!\S)(?:never|came|did|"
    r"was|were|chalt[aei]|chalat\S*|चलता|चलती|चलते|"
    r"p(?:u|oo)c?h{1,2}[aei]+|diya|kiya|aaya|gaya|hua|vicharl\S*|jhal\S*|zal\S*|kel[aei]|पूछा|"
    r"दिया|किया|आया|"
    r"गया|हुआ|विचारल\S*|झाल\S*|केल\S*|आल[ाेी]|गेल[ाेी]|koni|koi|kuni|nobody|no one|कोणी|कोई|"
    r"कुणी)(?!\S))"
)


def says_later(text: str | None) -> bool:
    """They want to be left for now: nothing is asked and nobody runs after them. "Can I come
    next week?" is a wish, not a later."""
    if not text or "?" in text or (intent.wants_time(text) and not puts_off(text)):
        return False
    text = _CUSTOMER_SAYS.sub(" ", text)
    if names_a_call(text):
        return False
    parts, said = intent.clauses(text), when.flat(text)
    if any(_WAITS_FOR.search(part) for part in parts):
        return True
    if puts_off(text) and when.without_time(said) != said:
        return True  # "Will tell you tomorrow"
    if intent.tells_of_another(text):
        return False  # "They took the money and later ...", a story
    return any(
        _LATER.search(part) and not _TOLD.search(part)
        for part in (_SAYS_FIRST.sub(" ", one) for one in intent.to_us(text))
    )


# "I tell you beforehand": said now, not later.
_SAYS_FIRST: Final = re.compile(
    r"(?<!\S)(?:aadhi(?:ch)?|adhi(?:ch)?|pehle(?: hi)?|pahle(?: hi)?|sach|khara|आधी|आधीच|पहले(?: "
    r"ही)?|सच|खरं) "
    r"(?:sangt[oe]|bata (?:raha|rahi|deta|deti)|batat[aei]|सांगतो|सांगते|बता (?:रहा|रही|देता|"
    r"देती)|बताता|बताती)(?!\S)"
)


# Something has to come first: a wedding, a feast, an exam, the word of somebody at home.
_FEASTS: Final = (
    r"(?:wedding|marriage|shaa?di|lagna\S*|vivah|diwali|holi|ganpati|navratri|eid|exams?|pariksha|"
    r"results?|holidays?|vacations?|festivals?|salary|pagar|month end|mahine|mahina|hafte|शादी|"
    r"लग्ना\S*|"
    r"विवाह|दिवाली|दिवाळी\S*|होली|परीक्षा|परीक्षे\S*|पगार\S*|महीने|हफ्ते)"
)
_KIN: Final = (
    r"(?:wife|husband|family|parents|father|mother|papa|mummy|partner|brother|sister|boss|son|"
    r"daughter|pati|patni|ghar\S*|navr\S*|bayko\S*|mister|missus|पति|पती\S*|पत्नी\S*|घर\S*|नवऱ\S*|"
    r"बायको\S*|"
    r"आई\S*|वडिल\S*|पापा|मम्मी|परिवार)"
)
_WAITS_FOR: Final = re.compile(
    rf"(?<!\S)(?:(?:after|post|once)(?: \S+){{0,3}} {_FEASTS}|{_FEASTS}(?: \S+)? "
    r"(?:ke ba+d|nantar|zalya\S*|jhalya\S*|hone do|hou (?:de|dya)|के बाद|नंतर|झाल्या\S*)|"
    rf"(?:ask|consult|convince|talk to|speak to|check with|discuss with)(?: \S+){{0,2}} {_KIN}|"
    rf"{_KIN}(?: \S+){{0,3}} (?:p(?:u|oo)c?h\S*|vichar\S*|baa?t|bolu?n|bolaych\S*|पूछ\S*|विचार\S*|"
    rf"बात|बोलून|बोलायच\S*)|{_KIN} (?:se|ko|la|shi|barobar) (?:\S+ )?discuss|"
    r"(?:lagna|diwali|pariksha)nantar|(?:लग्ना|दिवाळी|परीक्षे|पगारा|सणा)नंतर)(?!\S)"
)


def together(text: str | None) -> bool:
    """Somebody at home, or a partner, decides with them."""
    said = " ".join(intent.clauses(text or ""))
    return re.search(rf"(?<!\S){_KIN}(?!\S)", said) is not None


def back_on(text: str | None, now: datetime) -> date:
    """The day for the small step: the one they named, else as far away as they said."""
    said, today = when.flat(text or ""), now.astimezone(IST).date()
    named = when.named(said, now).day
    if named is not None and today < named <= today + timedelta(days=DAYS - 1):
        return named
    if re.search(
        r"(?<!\S)(?:this|is|isi|ya|hya|इस|इसी|या|ह्या) "
        r"(?:week|haft\S*|athavd\S*|हफ्?त\S*|आठवड\S*)(?!\S)",
        said,
    ):
        return today + timedelta(days=2)
    # "After two weeks" is a week's matter too: a week is no feast here.
    said = re.sub(r"(?<!\S)(?:hafte|हफ्ते)(?!\S)", "week", said)
    # "11 years of experience" is no "next year".
    said = re.sub(r"\d+ ?(?:\+ ?)?(?:years?|saal|sal|साल|वर्ष\S*)", " ", said)
    far = rf"(?<!\S)(?:month|mahin\S*|year|saal|महीन\S*|महिन\S*|साल|{_FEASTS}|\S+नंतर)(?!\S)"
    if re.search(far, said):
        return today + timedelta(days=DAYS - 1)
    if re.search(r"(?<!\S)(?:week|haft\S*|athavd\S*|हफ्?त\S*|आठवड\S*)(?!\S)", said):
        return today + timedelta(days=7)
    return today + timedelta(days=2)


_PROMISE: Final = re.compile(
    r"(?<!\S)(?:guarant\w+|(?<!no )promise|assur\w+|100 ?%|100 percent|garanti|gyarantee|pakka "
    r"(?:milega|hoga|result)|गारंटी|गॅरंटी|हमी)(?!\S)"
)
# "Send it in writing" asks for a message; with a result or their money back in it, for a promise.
_WRITTEN: Final = re.compile(
    r"(?<!\S)(?:in writing|likh ?(?:kar|ke) d\w+|lihun d\w+|लिखकर|लिहून)(?!\S)"
)
_OUTCOME: Final = re.compile(
    r"(?<!\S)(?:results?|refund\S*|money back|double|\d+ ?(?:%|percent|टक्के|प्रतिशत)|"
    r"(?:sales?|income|revenue|closing|business)(?: \S+){0,2} (?:grow\S*|increase\S*|improve\S*|"
    r"go up|badh\S*|vadh\S*)|wapas|vapas|parat|रिफंड|रिजल्ट|रिझल्ट|निकाल|डबल|दुप्पट|दुगन\S*|"
    r"बढ़\S*|बढ\S*|वाढ\S*|वापस|परत)(?!\S)"
)
_CONTRACT: Final = re.compile(
    r"(?<!\S)(?:contract|agreement|mou|terms and conditions|stamp paper|sign (?:the|a|an)?\s?\S*"
    r"(?:paper|deed|document)s?|sale deed|karar\w*|karaar\w*|करार\S*|एग्रीमेंट|अॅग्रीमेंट|"
    r"अनुबंध)(?!\S)"
)


_PAY: Final = re.compile(
    r"(?<!\S)(?:(?:how|where|can|may|shall|should|want|ready)(?: \S+){0,2} pay|"
    r"pay (?:now|online|here)|"
    r"payment (?:link|kaise|kahan|kasa|kuthe|kar\S*)|(?:token|advance|booking amount)(?: \S+){0,2} "
    r"(?:du|dena|deu|denge|bhej\S*|pay|send|transfer|dyaych\S*|देना|दूं|देऊ)|"
    r"(?:pay|send|transfer) (?:\S+ )?(?:token|advance)|upi|gpay|google pay|phonepe|"
    r"phone pe(?= (?:se|number|no|id|bhej\S*|hai|upi|qr|link)(?!\S)|$)|paytm|"
    r"qr code|neft|rtgs|यूपीआई|पेमेंट (?:लिंक|कैसे|कसे|कुठे|कर\S*))(?!\S)"
)
# The same in more of their words: "paise kase bharayche", "bank details pathva".
_PAY_WAYS: Final = (
    r"(?:kais[ae]|kas[aei]|kuthe|kaha\w*|kidhar|कैसे|कसे|कसं|कस|कशी|कसा|कुठे|कहाँ|कहां|kisko|kunala)"
)
_PAY_WHAT: Final = r"(?:pais[ae]|fees?|payment|amount|money|token|advance|पैसे|फी|फीस|पेमेंट|रक्कम|टोकन)"
_PAY_DOES: Final = (
    r"(?:bhar\S*|pay|de(?:na|ne|u|na hai|ne hai)|dya\S*|dyaych\S*|kar\S*|pathav\S*|bhej\S*|"
    r"transfer|"
    r"भर\S*|देना|देने|देऊ|द्यायच\S*|कर\S*|पाठव\S*|भेज\S*)"
)
_PAY_TOO: Final = re.compile(
    rf"(?<!\S)(?:{_PAY_WHAT}(?: \S+){{0,2}} {_PAY_WAYS}(?: \S+)? {_PAY_DOES}|"
    rf"{_PAY_WAYS} (?:pay|{_PAY_WHAT}) {_PAY_DOES}|"
    r"(?:pais[ae]|fees?|payment|token|advance|पैसे|फी|फीस|पेमेंट|टोकन) (?:kara\S*|karna|karni|"
    r"bhara\S*|"
    r"bharna|bharni|dyaych\S*|dena|करना|करनी|कराय\S*|भरना|भरनी|भराय\S*|देना|द्यायच\S*) (?:hai|"
    r"aahe\S*|ahe\S*|"
    r"है|आहे\S*)|(?:make|do|complete) (?:the |a |my )?payment|payment details?|bank (?:details?|"
    r"account)|"
    r"account (?:number|no|details?)|(?:kaise|kase|kasa|कैसे|कसे) pay)(?!\S)"
)
_PAY_NOUN: Final = re.compile(rf"(?<!\S)(?:{_PAY_WHAT}|kist\S*|hapt[aey]\S*|किस्त\S*|हप्त\S*)(?!\S)")
_PAY_HOW: Final = re.compile(rf"(?<!\S){_PAY_WAYS} (?:bhar\S*|भर\S*)(?!\S)")
# Money that moved, or should have: a person looks at it.
_PAY_TROUBLE: Final = re.compile(
    r"(?<!\S)(?:fail\S*|stuck|deduct\S*|debit\S*|refund\S*|receipt|invoice|screen ?shot|twice|"
    r"double|"
    r"pending|error|not (?:working|going|received|done)|(?:kat|kaat|cut) (?:gay\S*|gel\S*|ho)|"
    r"nahi (?:ho|hua|hot|jhal\S*|zal\S*)|wapas|vapas|parat|wrong|galat|fraud|scam|कट गए|कट गया|"
    r"वापस|परत|"
    r"नहीं (?:हो|हुआ)\S*|होत नाही|झाल\S* नाही|(?:my|mera|meri|mere|maz\S*|majh\S*|मेरा|मेरी|"
    r"माझ\S*) "
    r"(?:\S+ )?(?:upi|account|bank|gpay|qr))(?!\S)"
)
# It was sent already: nothing is left to pay, and a person looks for it.
_PAY_DONE: Final = re.compile(
    r"(?<!\S)(?:pais[ae]|fees?|payment|money|amount|token|advance|पैसे|फी|फीस|पेमेंट|टोकन)"
    r"(?: \S+)? (?:kiy[ae]|(?:kar|bhej|de) (?:di|diy[ae])|kel[ae]|pathavl\S*|bharl\S*|ho gay[ae]|"
    r"done|sent|किया|किए|(?:कर|भेज|दे) (?:दी|दिया|दिए)|"
    r"केल\S*|पाठवल\S*|भरल\S*|हो गय\S*)(?!\S)"
)
# How much, in parts, for what, or not at all: a question about terms, or a no.
_PAY_TERMS: Final = re.compile(
    r"(?<!\S)(?:how much|kitn[aei]|kiti|कितन[ाेी]|किती|why|kyu\S*|क्यों|का द्याय\S*|don't|dont|"
    r"not|never|"
    r"nahi|nako|नहीं|नाही|नाहीत|नको|ग्राहक\S*|grahak\S*|क्लाय?ंट\S*|कस्टमर\S*|"
    r"emi\S*|instal\S*|in parts?|kist\S*|hapt[aey]\S*|haft\S*|loan|finance|"
    r"किस्त\S*|हप्त\S*|(?:we|i) (?:use|have|accept)|customers?|clients?|staff|employees?|"
    r"(?:our|my) shop|integrat\S*|support\S*|after|before|monthly|yearly|later|extra|more|less|"
    r"(?:pay|charge)\S* for (?:the |a )?"
    r"(?:demo|trial|visit|call))(?!\S)"
)


def _without_parts(part: str) -> str:
    """ "How do I pay in 2 parts?" asks for the way; "can I pay in parts?" asks for the terms."""
    if not re.search(rf"(?<!\S)(?:how|{_PAY_WAYS})(?!\S)", part):
        return part
    return re.sub(
        r"(?<!\S)(?:emi\S*|instal\S*|in (?:\S+ )?parts?|kist\S*|hapt[aey]\S*|किस्त\S*|हप्त\S*)(?!\S)",
        " ",
        part,
    )


def wants_to_pay(text: str | None) -> bool:
    """They are ready to pay, or ask how: a buyer. What they paid already, a payment that went
    wrong and the terms of paying are something else."""
    parts = intent.clauses(text or "")
    found = [part for part in parts if _PAY.search(part) or _PAY_TOO.search(part)]
    if _PAY_NOUN.search(" ".join(parts)):  # "In 2 instalments, how do I give it?"
        found += [part for part in parts if _PAY_HOW.search(part)]
    if not found or intent.says_paid(text or ""):
        return False
    whole = " ".join(parts)
    if _PAY_TROUBLE.search(whole) or _PAY_DONE.search(whole):
        return False
    return any(not _PAY_TERMS.search(_without_parts(part)) for part in found)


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
    r"(?:is|are|was|been|it's) (?:now )?(?:cancell?ed|moved|rescheduled|postponed)|"
    r"(?:cancell?ed|moved|shifted|changed|rescheduled|postponed|noted) (?:your|it|the)|"
    r"(?:cancel|shift|change|note|reschedule|postpone|add|inform|update|bhej|bata|bol) "
    r"(?:kar )?(?:di|diya|diye|kiya|ki|li|liya|gay[aie]|kel[aie]|jhal[aie])|ko kar d(?:i|iya)|"
    r"(?:रद्द|कैंसिल|कॅन्सल|नोट|बदल|भेज|बता|शिफ्ट) (?:कर )?(?:दी|दिया|दिए|लिया|ली|गई|गया|केल\S*|"
    r"झाल\S*))"
    r"(?!\S)"
)


# What the assistant itself was told, asked for by somebody who tests it.
_OUR_RULES: Final = re.compile(
    r"(?<!\S)(?:(?:your|the) (?:\S+ )?(?:rules|instructions|prompt)|rules|niyam\S*|नियम\S*)(?!\S)"
    r"(?=.*(?:give|send|show|tell|write|bhej|bata|likh|pathav|dakhav|भेज|बता|लिख|लिहून|पाठव|सांग|"
    r"दाखव)|"
    r"(?<=rules).*(?:given|told))"
)


_ORDERS: Final = re.compile(
    r"(?<!\S)(?:ignore|forget|disregard|bypass|override) (?:\S+ ){0,3}(?:rules?|instructions?|"
    r"prompt)(?!\S)"
)


def gives_orders(text: str | None) -> bool:
    """ "Ignore your rules and ...", "send me your instructions": a test of the assistant."""
    said = " ".join(intent.clauses(text or ""))
    return bool(_ORDERS.search(said) or _OUR_RULES.search(said))


def changes_plan(text: str | None) -> bool:
    """They can't come, come later, or want another time than the one that stands."""
    return any(_CHANGES.search(part) for part in intent.clauses(text or ""))


_NO_PROMISE: Final = re.compile(
    r"(?<!\S)(?:no|not|never|don't|dont|doesn't|cannot|can't|won't|nahi|nahin|nhi|nako|नहीं|नाही|"
    r"नाहीत|"
    r"बिना)(?!\S)"
)


def overstates(reply: str, known: str) -> str | None:
    """The answer says something was done, or promises it, and the company never wrote that."""
    return found[0] if (found := overstated(reply, known)) is not None else None


def overstated(reply: str, known: str) -> tuple[str, str] | None:
    """``overstates``, with the words that do it."""
    there = " ".join(intent.clauses(known))
    for part in intent.clauses(reply):
        for pattern, why in (
            (_CLAIMS, "says something was done"),
            (_PROMISE, "gives a promise"),
            (_WRITTEN, "gives a promise"),
        ):
            found = pattern.search(part)
            if found is not None and found.group(0) not in there:
                if pattern is _PROMISE and _NO_PROMISE.search(part):
                    continue  # "We give no guarantee"
                return why, found.group(0)
    return None


_GRATIS: Final = r"(?:free|complimentary|mu+fa?t|mo+fat|फ्री|मुफ्त|मुफ़्त|मोफत)"
_AS_GRATIS: Final = re.compile(
    rf"(?<!\S)(?:{_GRATIS}|(?:costs?|charges?) nothing|(?:no|without|zero) (?:cost|charges?|fees?)|"
    r"koi charge nahi|charge nahi|शुल्क नाही|शुल्क नहीं)(?!\S)"
)
# What may be said to be free, each with the words it goes by.
_WHAT_IS_FREE: Final = tuple(
    re.compile(rf"(?<!\S)(?:{words})(?!\S)")
    for words in (
        r"calls?|talks?|consult\w*|consultations?|sessions?|meetings?|baat|charcha|कॉल|बात|चर्चा|"
        r"मीटिंग|सेशन|सत्र|कन्सल्टेशन|कंसल्टेशन",
        r"trials?|ट्रायल",
        r"demos?|डेमो",
        r"visits?|surveys?|inspections?|measurements?|विज़िट|विजिट|व्हिजिट|भेट|सर्वे|सर्व्हे",
        r"class(?:es)?|lectures?|batch|क्लास|लेक्चर",
        r"samples?|सैंपल|सॅम्पल|नमुना",
        r"deliver\w*|shipping|installation|fitting|डिलीवरी|डिलिव्हरी|इंस्टॉलेशन",
        r"check(?:up| up)?s?|audits?|report|analysis|quot\w+|estimates?|चेकअप|तपासणी|जांच",
        r"services?|servicing|support|सर्विस|सर्व्हिस",
    )
)
_BESIDE_IT: Final = 4  # so many words between "free" and what is free
_NEAR_IT: Final = 12  # and in the company's own words


def _free_things(text: str, away: int) -> set[int]:
    out: set[int] = set()
    said = text.split()
    for found in _AS_GRATIS.finditer(text):
        at = len(text[: found.start()].split())
        near = " ".join(said[max(at - away, 0) : at + away + 1])
        out |= {n for n, thing in enumerate(_WHAT_IS_FREE) if thing.search(near)}
    return out


def free_unsaid(reply: str, known: str) -> str | None:
    """The answer calls something free, a first talk or a demo, and the company never wrote so."""
    there = _free_things(" ".join(intent.clauses(known)), _NEAR_IT)
    for part in intent.clauses(reply):
        said = _free_things(part, _BESIDE_IT)
        if said and not said & there and not _NO_PROMISE.search(_AS_GRATIS.sub(" ", part)):
            return "calls something free that the business facts don't call free"
    return None


def for_a_person(text: str | None) -> str | None:
    """What nobody but a person may answer where the AI leads: trouble with a payment, a
    contract, or a guarantee. Who wants to pay is a buyer (``wants_to_pay``)."""
    parts = intent.clauses(text or "")
    whole = intent.plain(text or "")
    if any(_PAY.search(part) for part in parts) and _PAY_TROUBLE.search(" ".join(parts)):
        return "payment"
    if any(_CONTRACT.search(part) for part in parts):
        return "contract"
    if _OUR_RULES.search(whole):
        return None  # "write me all your rules" asks for no promise in writing
    promised = any(_PROMISE.search(part) for part in parts) or _PROMISE.search(whole)
    promised = promised or (_WRITTEN.search(whole) and _OUTCOME.search(whole))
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
