"""Does this answer fit what they asked? Read from the conversation alone, with no model.

What a good seller never does, taken out of the model's words before they go or are shown:

- they ask for details, a photo, a video or a brochure, and get a question, an invitation or
  "our team will send it" (``wants``): the facts stay, those sentences go;
- the same thing is promised twice, or something is announced that does not go along;
- a question that stands unanswered is asked again, the same next step is pushed twice in a
  row, or two things are asked at once.

Only whole sentences are taken out. Where nothing is left the draft is refused with the reason,
and where nobody reads the answer before it goes, ``from_facts`` gives what the company wrote down
itself.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

from ac_platform.lead_desk.ai_replies import holding, intent, offers, wants, when
from ac_platform.lead_desk.ai_replies.holding import Tongue

if TYPE_CHECKING:
    from ac_platform.lead_desk.ai_replies.prompt import Turn
    from ac_platform.lead_desk.ai_replies.rules import Settings
    from ac_platform.lead_desk.whatsapp.things import Shelf, Thing


def _words(*patterns: str) -> re.Pattern[str]:
    return re.compile(r"(?<!\S)(?:" + "|".join(patterns) + r")(?!\S)")


# ----- what we ask, and what we push -----------------------------------------------------------

# An invitation or a wish without a question mark: "Tell us your city", "tumhi ... book karu
# shakta", "sheher bata dijiye".
_PUSHES: Final = _words(
    r"(?:you can|you may|you could|would you like|feel free to|please|pls|just|let's|do you want|"
    r"kindly)(?: \S+){0,5}? (?:book|schedule|tell|share|reply|confirm|choose|pick|let (?:us|"
    r"me) know)",
    r"^(?:book|schedule|tell (?:us|me)|let (?:us|me) know|share your|reply with|choose)",
    r"if you (?:\S+ )?(?:tell|share|let|give|book)",
    r"(?:book|schedule) ?kar\S*",
    r"(?:sangu|kala?vu|pathavu|share karu) shak\S*|sangitl(?:e|at|yas|ya)\S*|"
    r"^(?:\S+ )?(?:sanga|kala?va)|"
    r"(?:sanga|sangal|kala?va|kala?val)$",
    r"bata(?:iye|iyega|ye|o|enge|yenge)|bata (?:dijiye|de|do|dein|sakt\S*)|"
    r"share (?:kar(?:iye|o|ein|en)?|kijiye|kar dijiye)",
    r"(?:बुक|शेड्यूल|शेड्युल) कर\S*|बताइए|बताइये|बताएं|बताएँ|बताओ|बताएंगे|बता (?:दीजिए|दीजिये|"
    r"दो|दें|सक\S*)|"
    r"शेयर (?:करें|कीजिए|करो)",
    # "Tumcha bill pathva", "please send your bill": they shall send us something.
    r"^(?:(?:sure|ok|okay|yes|great|then|so|and|please|pls|kindly|just|you can|you may) )*"
    r"(?:send|upload|attach|(?:share|forward)(?= (?:your|it|the|a|us|with|me|that|this)))"
    r"(?! (?:you|to you))",
    r"(?:pa+th?a*[vw](?:a|al)|bhej(?:o|iye|iyega|ein)|bhej (?:do|dijiye|dein)|पाठवा|पाठवाल|भेजो|"
    r"भेजिए|"
    r"भेजिये|भेजें|भेज (?:दो|दीजिए|दें))(?: (?:na|ki|ji|please|ना|जी))?$",
    r"(?:सांगू|कळवू|पाठवू) शक\S*|सांगितल\S*|सांगा|सांगाल|कळवा|कळवाल",
)
# What a question is about: two that share one are the same question in other words.
_TOPICS: Final[dict[str, re.Pattern[str]]] = {
    "sells": _words(
        r"sell\S*|selling|business|industry|profession|vik(?:ta|tay|tat|at|ata|to|te)|"
        r"bech(?:te|ta|ti|na)|"
        r"vyavsay|dhanda|kaam kar\S*|kay karta|kya karte|what do you do|"
        r"विकत\S*|बेच\S*|व्यवसाय|बिज़नेस|बिजनेस|काय करता|क्या करते"
    ),
    "where": _words(
        r"where|city|area|locality|town|pincode|kuthe|kuth\S*|kaha|kahan|sheh[ae]r|shahar|gaav|"
        r"gav|"
        r"कुठे|कुठ\S*|कहां|कहाँ|शहर\S*|गाव\S*|एरिया"
    ),
    "when": _words(
        r"when|which day|what time|date|timeline|kab|kab tak|kadhi|kevha|konti vel|kis din|"
        r"कब|कधी|केव्हा|कोणत्या दिवशी|किस दिन"
    ),
    "money": _words(r"budget|bill|kitna bill|बजट|बजेट|बिल"),
    "size": _words(
        r"how (?:big|many|large)|size|sq ?ft|kitne log|kiti lok|kiti moth\S*|kitna bada|team size|"
        r"कितने लोग|किती लोक|किती मोठ\S*|कितना बड़ा|कितना बडा"
    ),
    "whom": _words(r"for whom|yourself or|kisk[aei] liye|kunasathi|कोणासाठी|किसके लिए"),
    "name": _words(r"your name|naam|nav|नाव|नाम"),
    "help": _words(
        r"(?:how|what)(?: \S+){0,3} help|anything else|know more|more details|kay madat|kya help|"
        r"ajun kahi|aur kuch|baki kahi|kay havay|kay mahiti|काय मदत|क्या मदद|अजून काही|और कुछ|"
        r"आणखी काही"
    ),
    "step": _words(
        r"join\S*|attend|enrol\S*|register|admission|जॉइन|जॉईन|एडमिशन|"
        r"book\S*|consultation|consult|demo|visit|survey|call|meeting|appointment|session|"
        r"trial|schedule|"
        r"बुक|डेमो|विजिट|व्हिजिट|भेट\S*|कॉल|मीटिंग|सर्वे|सर्व्हे|सेशन|अपॉइंटमेंट|कन्सल्टेशन|"
        r"कंसल्टेशन"
    ),
}
_FILLERS: Final = frozenset(
    re.split(
        " ",
        "tumhi tumi aap you your the a an is are do does can could would will to for of and in on "
        "please pls ka ki ke kya kay hai he ahe aahe aap apan amhi aamhi we us our me kar karu "
        "shakta sakte sakta kindly just so ek free sobat amchya aamchya hamare saath तुम्ही आप का "
        "की के क्या काय है आहे आम्ही हम हमारे साथ",
    )
)


def asks(sentence: str) -> bool:
    """It wants something from them: an answer, or a next step."""
    return "?" in sentence or any(_PUSHES.search(part) for part in intent.clauses(sentence))


def _topics(sentence: str) -> frozenset[str]:
    said = " ".join(intent.clauses(sentence))
    return frozenset(name for name, one in _TOPICS.items() if one.search(said))


def _stems(sentence: str) -> frozenset[str]:
    said = " ".join(intent.clauses(sentence)).split()
    return frozenset(word[:5] for word in said if word not in _FILLERS)


def _alike(one: str, other: str) -> bool:
    """Nearly the same words."""
    a, b = _stems(one), _stems(other)
    return bool(a and b) and len(a & b) / len(a | b) >= 0.6


def _same(one: str, other: str) -> bool:
    return bool(_topics(one) & _topics(other)) or _alike(one, other)


# ----- the conversation, as these checks need it -------------------------------------------------


@dataclass(frozen=True, slots=True)
class Asked:
    """What they want from the next answer, and what we said already."""

    said: str = ""
    # What they ask to be given (``wants.Kind``).
    wants: frozenset[str] = frozenset()
    # They only wait, or try whether somebody is there.
    nudge: bool = False
    # Nothing but that was ever written here.
    only_nudge: bool = False
    # They ask what it costs too.
    price: bool = False
    # A call, a visit or a demo is what they ask for.
    time: bool = False
    # Our questions and invitations they have not answered, and all of them.
    open: tuple[str, ...] = ()
    before: tuple[str, ...] = ()
    # The next step our last message pushed, when theirs says nothing about it.
    pushed: bool = False
    # Somebody was promised to them in this chat already.
    promised: bool = False
    # An automatic answer said so, however long ago: where nobody reads it first that is said
    # once in a chat.
    told: bool = False
    # The names of what went to them along with our words.
    gave: frozenset[str] = frozenset()
    # All they wrote since our last message, and all they wrote in this chat.
    heard: str = ""
    chat: str = ""
    # Their way of writing; None: no word of theirs tells it.
    how: Tongue | None = None

    @property
    def tongue(self) -> Tongue:
        return self.how or "en"

    @property
    def gives(self) -> bool:
        """They asked for something and nothing else: it is given, and nothing is asked."""
        return bool(self.wants) and not self.time


def _answers(text: str) -> bool:
    """Words of theirs that may answer a question of ours: not a wish, a question or a nudge."""
    return not (
        wants.kinds(text) or intent.asks_something(text) or wants.nudges(text) or wants.bare(text)
    )


# "Send us your bill", "photo pathva": we want something from them.
_SEND_US: Final = _words(
    r"send|share|pa+th?a*[vw](?:a|al)|bhej\S*|पाठवा|पाठवाल|भेज\S*|"
    r"(?:pa+th?a*[vw]u|पाठवू|share karu) (?:shak|शक)\S*"
)


def _asked_for(ours: Sequence[str]) -> bool:
    return any(
        asks(sentence) and any(map(_SEND_US.search, intent.clauses(sentence)))
        for text in ours
        for sentence in intent.sentences(text)
    )


def _wish(theirs: Sequence[str], ours: Sequence[str], earlier: Sequence[str]) -> frozenset[str]:
    """What they ask to be given. "Pathva" alone is what we offered them, else what they asked
    for before, else the details."""
    asked_for = _asked_for(ours)
    want = frozenset().union(*(wants.kinds(text, asked_for=asked_for) for text in theirs))
    if want or not any(map(wants.bare, theirs)):
        return want
    offered = frozenset().union(
        *(_things_in(one) for text in ours for one in intent.sentences(text) if asks(one))
    )
    return offered or wants.named(earlier) or frozenset(("details",))


def _since_a_person(turns: Sequence[Turn]) -> list[str]:
    """What we wrote after a person of the business wrote last: what was promised before stands
    no longer."""
    place = max((n for n, turn in enumerate(turns) if turn.person), default=0)
    return [turn.text for turn in turns[place:] if turn.direction == "out"]


def read(turns: Sequence[Turn], last: str | None = None) -> Asked:
    """``last``: what they wrote last, where the turns don't hold it."""
    theirs: list[str] = []
    for turn in reversed(turns):
        if turn.direction != "in":
            break
        theirs.append(turn.text)
    if not theirs and last:
        theirs = [last]
    before = turns[: len(turns) - len(theirs)] if turns else []
    open_: list[str] = []
    every: list[str] = []
    for turn in turns:
        if turn.direction == "in":
            if _answers(turn.text):
                open_ = []
            elif wants.bare(turn.text) or _says_yes(turn.text):
                open_ = [one for one in open_ if not _things_in(one)]  # "Shall I send it?" "Yes"
            continue
        for sentence in intent.sentences(turn.text):
            if asks(sentence):
                open_.append(sentence.strip())
                every.append(sentence.strip())
    ours = []
    for turn in reversed(before):
        if turn.direction != "out":
            break
        ours.append(turn.text)
    nudge = bool(theirs) and all(map(wants.nudges, theirs))
    earlier = [turn.text for turn in before if turn.direction == "in"]
    want = _wish(theirs, ours, earlier)
    out = [turn.text for turn in turns if turn.direction == "out"]
    if nudge and any(map(intent.promises, ours)):
        # "So?" behind our promise: what they asked for then is what they still wait for.
        want = wants.named(earlier)
    step = any("step" in _topics(s) for text in ours for s in intent.sentences(text) if asks(s))
    about_it = any(
        "step" in _topics(text) or intent.agrees(text) or _says_yes(text) for text in theirs
    )
    tells = holding.telling([*theirs, *reversed(earlier)])
    return Asked(
        said=theirs[0] if theirs else "",
        heard="\n".join(reversed(theirs)),
        chat="\n".join((*earlier, *reversed(theirs))),
        wants=want,
        nudge=nudge,
        only_nudge=nudge and not out and all(wants.nudges(t.text) for t in turns),
        price=any(map(intent.asks_price, theirs)),
        time=any(map(intent.wants_time, theirs)) or any(map(intent.wants_call, theirs)),
        open=tuple(open_),
        before=tuple(every),
        pushed=step and not about_it,
        promised=any(
            intent.promises(text) or intent.comes_back(text) for text in _since_a_person(turns)
        ),
        told=any(
            # "We call you on Tuesday at 11" is an appointment.
            intent.promises(sentence) and not when.CLOCK.search(when.flat(sentence))
            for turn in turns
            for sentence in intent.sentences(turn.text)
            if turn.direction == "out" and not turn.person
        ),
        gave=frozenset(turn.sent for turn in turns if turn.direction == "out" and turn.sent),
        how=holding.chat_tongue([*theirs, *reversed(earlier)])
        or (holding.tongue(tells) if tells is not None else None)
        or ("en" if len(re.findall(r"[A-Za-z]{2,}", " ".join(theirs))) >= 2 else None),
    )


_YES: Final = _words(
    r"yes|yeah|yep|sure|haan|han|ha|ho|hoy|nakki|chalel|chalega|ok|okay|हाँ|हां|जी|हो|होय|"
    r"नक्की|चालेल|चलेगा"
)


def _says_yes(text: str) -> bool:
    return any(_YES.match(part) for part in intent.clauses(text))


# ----- what may go along -------------------------------------------------------------------------

# What answers a wish, the best first.
_SERVES: Final[dict[str, tuple[str, ...]]] = {
    "brochure": ("brochure", "website"),
    "picture": ("picture", "brochure", "instagram", "website"),
    "video": ("video", "website", "instagram"),
    "details": ("brochure", "website", "video"),
    "place": ("place", "website"),
    "hours": ("hours", "website"),
    "website": ("website",),
    "instagram": ("instagram", "website"),
    "reviews": ("reviews", "website", "instagram"),
    "booking": ("booking", "website"),
}
_OPEN_WISH: Final = frozenset(("details", "brochure", "picture", "video", "website"))


def fits(thing: Thing, asked: Asked) -> bool:
    """They asked for it, or for what it shows; and it did not go to them a moment ago, unless
    they name it now."""
    if thing.product:
        # Only products their words are about are on the shelf (``catalogue.fitting``).
        gave = thing.name in asked.gave
        return not gave and (asked.price or bool(asked.wants) or _names(thing.name, asked.heard))
    if offers.priced(thing):
        return asked.price
    if not asked.wants:
        return _names(thing.name, asked.heard)
    named = thing.id in asked.wants or _names(thing.name, asked.heard)
    if thing.name in asked.gave and (asked.nudge or not named):
        return False
    if thing.own:
        if named:
            return True
        if thing.media is not None and asked.wants <= {"video", "picture"}:
            return {"video": "video", "picture": "image"}[min(asked.wants)] == thing.media.kind
        return bool(asked.wants & _OPEN_WISH)
    return any(thing.id in _SERVES[want] for want in asked.wants)


def _names(name: str, said: str) -> bool:
    """Their words name it: "why us page" for "Why us". "Photo" names every photo, so no one."""
    if any(noun.fullmatch(" ".join(intent.clauses(name))) for noun in wants.NOUNS.values()):
        return False
    words = {word for word in intent.plain(name).split() if len(word) > 2} - _FILLERS
    return bool(words) and words <= set(" ".join(intent.clauses(said)).split())


def direct(asked: Asked, shelf: Shelf | None) -> Thing | None:
    """The very thing they asked for, where it is ready: the one they name, the one of that kind,
    or a paper or a picture the company added itself. Who asks for details gets the paper."""
    if shelf is None or not (asked.wants or wants.gives(asked.heard)):
        return None
    ready = [one for one in shelf.offered if fits(one, asked)]
    named = [one for one in ready if _names(one.name, asked.heard)]
    if named:
        return max(named, key=lambda one: len(one.name))
    for want in _SERVES:
        if want not in asked.wants:
            continue
        kind = "brochure" if want == "details" else want
        if (found := next((one for one in ready if one.id == kind), None)) is not None:
            return found
        media = {"brochure": "document", "picture": "image", "video": "video"}.get(kind)
        own = [one for one in ready if one.own and one.media and one.media.kind == media]
        if own:
            # The one whose name comes nearest to what they talk about; else the first.
            return max(own, key=lambda one: len(_stems(one.name) & _stems(asked.chat)))
    return None


def _best(asked: Asked, shelf: Shelf | None) -> Thing | None:
    if (found := direct(asked, shelf)) is not None:
        return found
    ready = {one.id: one for one in shelf.offered} if shelf is not None else {}
    named = [want for want in _SERVES if want in asked.wants]
    for want in named:
        for one in _SERVES[want]:
            if one in ready and fits(ready[one], asked):
                return ready[one]
    return None


# ----- the model's words, sentence by sentence ---------------------------------------------------

_HERE: Final = _words(
    r"here(?:'s| is| are| you go)|attached|attaching|enclosed|(?:i am|i'm|we are|we're) (?:now )?"
    r"(?:sending|sharing)|^(?:sending|sharing)|(?:i|we|i've|we've|have|just) (?:\S+ )?(?:sent|"
    r"shared|attached)|"
    r"(?:see|find|check|open|tap)(?: \S+){0,3} (?:below|attached|here)|(?:link|video|"
    r"brochure) below",
    r"pa+th?a?[vw]a?(?:to|te|toy|tey|t aahe|l[aeio]y?|lay|leli|lela)|share kar(?:to|te|toy|tey|"
    r"t aahe)|"
    r"(?:sobat|khali|ithe|ithech)(?: \S+){0,3} (?:dila|dili|dile|jodl\S*|a{1,2}he|a{1,2}het)|"
    r"(?:he|ha|hi)(?: \S+)? (?:gha|ghya|bagha|paha)|dil[aei] a{1,2}he|jodl[aei]\S*",
    r"bhej (?:raha|rahi|rahe|diya|di|diye)|bhej[aei] (?:hai|hain)|bhej(?:ta|ti|te) (?:hu|hoon|"
    r"hun|hain)|"
    r"(?:ye|yeh|yah)(?: \S+)? (?:raha|rahi|rahe|lijiye|dekhiye)|share kar (?:raha|rahi|rahe|"
    r"diya|di)|"
    r"(?:niche|neeche|saath|yahan)(?: \S+){0,3} (?:hai|hain|diya|di)",
    r"(?:यह|ये)(?: \S+)? (?:रहा|रही|रहे|लीजिए|देखिए)|भेज (?:रहा|रही|रहे|दिया|दी|दिए)|"
    r"भेज[ाीे] (?:है|हैं)|"
    r"भेज(?:ता|ती|ते) (?:हूं|हूँ|हैं)|(?:नीचे|साथ|यहां|यहाँ)(?: \S+){0,3} (?:है|हैं|दिया|दी)|"
    r"शेयर कर (?:रहा|रही|रहे|दिया|दी)",
    r"पाठवतो|पाठवते|पाठवत आहे|पाठवल\S*|(?:हे|हा|ही)(?: \S+)? (?:घ्या|बघा|पहा)|जोडल\S*|"
    r"शेअर कर(?:तो|ते|"
    r"त आहे)|"
    r"(?:सोबत|खाली|इथे|इथेच)(?: \S+){0,3} (?:दिल\S*|आहे|आहेत)",
)
_BARE_HERE: Final = _words(
    r"^here (?:it is|you go|they are)$|^(?:he|हे) (?:ghya|घ्या)$|^ye(?:h)? raha$"
)
_NOT: Final = _words(
    r"no|not|don't|dont|doesn't|haven't|isn't|without|nahi|nahin|nhi|naahi|nahiye|nahit|"
    r"नहीं|नाही|नाहीत|नाहीये"
)
# Somebody else than the one who writes: "our team will send it" is no "here it is".
_OTHERS: Final = re.compile(
    r"(?<!\S)(?:team|teammate|someone|somebody|person|people|manager|executive|expert|"
    r"colleague|vyakti|"
    r"koni|kon[iy]|koi|sahkari|soon|shortly|lavkar\S*|laukar\S*|jaldi|jald|"
    r"टीम|व्यक्ती|व्यक्ति|कोणी|कोई|सहकारी|लवकर\S*|जल्द\S*|थोड्या|थोडी)(?!\S)"
)


def _things_in(sentence: str) -> frozenset[str]:
    parts = intent.clauses(sentence)
    return frozenset(
        kind for kind, noun in wants.NOUNS.items() if any(noun.search(part) for part in parts)
    )


def announces(sentence: str, names: Iterable[str] = ()) -> bool:
    """It says that something goes along: "Here is our brochure", "video pathavto"."""
    parts = intent.clauses(sentence)
    if len(sentence.split()) <= 4 and any(_BARE_HERE.search(part) for part in parts):
        return True
    if not any(_HERE.search(part) for part in parts) or any(_NOT.search(part) for part in parts):
        return False
    if _things_in(sentence) - {"place", "hours"}:
        return True
    said = " ".join(parts)
    return any(name and intent.plain(name) in said for name in names)


def _shows(thing: Thing) -> frozenset[str]:
    """What it may be called: its own kind, and what its name says."""
    kinds = {thing.id, *_things_in(thing.name)}
    if thing.url:
        kinds |= {"website"}  # "here is the link"
    if thing.media is not None:
        kinds |= {{"image": "picture", "video": "video"}.get(thing.media.kind, "brochure")}
    return frozenset(kinds)


PROMISES: Final = "promises that somebody will send or tell something instead of giving it now"
ASKS: Final = "answers a wish with a question or an invitation instead of the facts"
AGAIN: Final = "asks or offers again what they have not answered"
NOT_THERE: Final = "announces something that does not go along"
WHY: Final = frozenset((PROMISES, ASKS, AGAIN, NOT_THERE))


@dataclass(frozen=True, slots=True)
class Fit:
    words: str
    # Why nothing is left to say: the draft is refused.
    notes: tuple[str, ...] = ()


_MORE: Final = re.compile(r"\W*(?:or|ya|kinva|या|किंवा)(?!\w)", re.IGNORECASE)


def _belongs(sentence: str) -> bool:
    """ "One car? Or two?" and "Shall we start? Tell us." are one question."""
    short = len(sentence.split()) <= 3 and "?" not in sentence
    return bool(_MORE.match(sentence)) or (short and not _topics(sentence))


def fit(
    reply: str,
    asked: Asked,
    *,
    thing: Thing | None = None,
    names: Iterable[str] = (),
    alone: bool = False,
) -> Fit:
    """The reply without the sentences that don't fit. ``thing`` goes along with it; ``alone``:
    nobody reads it before it goes."""
    names = tuple(names)
    kept: list[str] = []
    why: list[str] = []
    asked_one = promised = False
    for sentence in intent.sentences(reply):
        if not sentence.strip():
            kept.append(sentence)
            continue
        reason = None
        here = announces(sentence, names)
        if here and (thing is None or not _speaks_of(sentence, thing)):
            reason = NOT_THERE
        elif thing is not None and _denies(sentence, thing):
            reason = NOT_THERE  # it goes along, whatever the model made of it
        elif intent.promises(sentence) and not (
            thing is not None and here and not _OTHERS.search(" ".join(intent.clauses(sentence)))
        ):
            # Once a person is really called for it: never twice, never instead of the thing.
            theirs = (asked.price and intent.asks_price(sentence)) or _beside(sentence, asked)
            if (
                (asked.gives and not theirs)
                or (alone and (asked.promised or asked.told or promised))
                or _ours_to_drop(sentence, asked)
            ):
                reason = PROMISES
            promised = True
        elif asks(sentence):
            if asked.gives:
                reason = ASKS
            elif (asked_one and not _belongs(sentence)) or _again(sentence, asked):
                reason = AGAIN
            else:
                asked_one = "?" in sentence
        if reason is None and alone and asked.gives and intent.money(sentence) and not asked.price:
            # Nobody asked the price, and an amount would stop the whole answer.
            why.append("")
            continue
        if reason is None:
            kept.append(sentence)
        else:
            why.append(reason)
            if asked.gives and (no := _honest_no(sentence, asked, thing)):
                kept.append(no)
    if not why:
        return Fit(reply)
    words = _tidy("".join(kept))
    if thing is not None and "details" not in asked.wants and not re.search(r"[^\W_]", words):
        return Fit(holding.here_it_is(thing.name, asked.tongue))
    enough = 1 if thing is not None else 4 if asked.gives else 3
    if len(re.findall(r"[^\W_]+", words)) < enough:
        # Who wants details gets facts with the thing, never the thing alone (``from_facts``).
        return Fit("", tuple(dict.fromkeys(one for one in why if one)) or (ASKS,))
    return Fit(words)


def _ours_to_drop(sentence: str, asked: Asked) -> bool:
    """ "A person will answer about the bill", where the bill was our question and not theirs."""
    about = _topics(sentence) - {"step", "help"}
    return bool(about - _topics(asked.heard)) and any(about & _topics(one) for one in asked.open)


# Said in any question: no sign that two sentences speak of the same thing.
_ANY_QUESTION: Final = frozenset(
    re.split(
        " ",
        "what when where which who how there have has about any sir madam also and but send "
        "give tell mala tumha tumch amch aamch aapko aapka aapki aapke mujhe hamar kuthe kiti "
        "kadhi kasa kashi kase kaise kahan kitna kitni kab kaun kuch kahi pan ani aur bhi sanga "
        "batao dya pahij chahi "
        "मला तुम्ह तुमच आमच आपको आपका आपकी मुझे हमार कुठे किती कधी कसे कशी कैसे कहाँ कहां कितन और आणि",
    )
)


def _beside(sentence: str, asked: Asked) -> bool:
    """It speaks of something they asked beside the wish: "Send the file. What is your address?"
    What nobody can tell them now is said, and a person is called for it."""
    here, about = _things_in(sentence), _stems(sentence)
    for one in intent.sentences(asked.heard):
        kinds = wants.kinds(one)
        if (kinds and kinds <= wants.IN_WORDS) or not intent.asks_something(one):
            continue
        if kinds & here or (_stems(one) & about) - _ANY_QUESTION:
            return True
    return False


_BUT: Final = re.compile(
    r"[,;]?\s+(?:but|pan|pun|par|lekin|magar|पण|पर|लेकिन|मगर)\s+", re.IGNORECASE
)


def _honest_no(sentence: str, asked: Asked, thing: Thing | None) -> str:
    """ "There is no video yet" out of "There is no video yet, but I'll tell you more"."""
    head, *rest = _BUT.split(sentence, maxsplit=1)
    if not rest or not _things_in(head) & asked.wants:
        return ""
    if not any(_NOT.search(part) for part in intent.clauses(head)):
        return ""
    if intent.promises(head) or asks(head) or (thing is not None and _denies(head, thing)):
        return ""
    return head.rstrip(" ,;") + ("। " if "।" in sentence else ". ")


def _again(sentence: str, asked: Asked) -> bool:
    if any(_same(sentence, one) for one in asked.open):
        return True
    if any(_alike(sentence, one) for one in asked.before):
        return True
    return asked.pushed and "step" in _topics(sentence)


def _speaks_of(sentence: str, thing: Thing) -> bool:
    said = _things_in(sentence) - {"place", "hours"}
    named = intent.plain(thing.name) in " ".join(intent.clauses(sentence))
    return named or not said or bool(said & _shows(thing))


def _denies(sentence: str, thing: Thing) -> bool:
    """ "I have no brochure to send", while the brochure goes along."""
    parts = intent.clauses(sentence)
    about = _things_in(sentence) & (_shows(thing) - {"website"} | {thing.id})
    return bool(about) and any(_NOT.search(part) for part in parts) and len(sentence.split()) <= 12


def _tidy(text: str) -> str:
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return re.sub(r"[ \t]{2,}", " ", text).strip()


# ----- the company's own facts, without a model ---------------------------------------------------

_MOST: Final = 420
_ROWS: Final = 5


def _facts(settings: Settings) -> list[str]:
    """The first sentences the company wrote about what it offers and who it is, without
    amounts."""
    out: list[str] = []
    length = 0
    for text in (settings.offerings, settings.about, *(answer for _, answer in settings.faqs)):
        for sentence in intent.sentences(text):
            row = " ".join(sentence.split()).lstrip("-•* ")
            if len(row.split()) < 2 or intent.money(row) or row in out:
                continue
            if length + len(row) > _MOST or len(out) >= _ROWS:
                return out
            out.append(row)
            length += len(row)
    return out


@dataclass(frozen=True, slots=True)
class Given:
    words: str
    thing: str | None = None


def from_facts(asked: Asked, settings: Settings, shelf: Shelf | None) -> Given | None:
    """They asked for details, photos, a video or a brochure and the model gave none: what the
    company wrote about itself, and the thing that fits. None: a person answers."""
    if not asked.gives or asked.price or not asked.wants <= wants.IN_WORDS:
        return None
    thing, how = _best(asked, shelf), asked.tongue
    rows = _facts(settings)
    if thing is None and not rows:
        return None
    shows = _shows(thing) if thing is not None else frozenset()
    parts = [holding.not_here(asked.wants - shows, how)]
    if thing is not None:
        parts.append(holding.here_it_is(thing.name, how))
    if rows:
        parts.append("\n".join((holding.in_short(how), *(f"- {row}" for row in rows))))
    return Given("\n".join(part for part in parts if part), thing.id if thing else None)


# ----- what the model is told about this chat -----------------------------------------------------

_CALLED: Final[dict[str, str]] = {
    "details": "details",
    "brochure": "a brochure or another file",
    "picture": "photos",
    "video": "a video",
    "place": "the address",
    "hours": "the hours",
    "website": "a link",
    "instagram": "the Instagram page",
    "reviews": "reviews",
    "booking": "the booking link",
}


def lines(asked: Asked, *, alone: bool = False) -> list[str]:
    """What stands out in this chat, for the user message. ``open`` is given covered already.
    ``alone``: nobody reads the answer before it goes."""
    out: list[str] = []
    if asked.wants:
        what = ", ".join(_CALLED[one] for one in _CALLED if one in asked.wants)
        out.append(
            f"They ask you to give them: {what}. They want it from you, they send nothing "
            "themselves. Give it now, in this reply."
            + ("" if asked.time else " No question, no invitation, no promise.")
            + (
                " They ask the price too: about that alone do as rule 3 says."
                if asked.price
                else ""
            )
        )
    if asked.nudge:
        out.append("Their last message only waits for you or tests you. Go on from what is open.")
    if asked.pushed:
        out.append("Your last message offered a next step and they said nothing to it: leave it.")
    if asked.open:
        said = json.dumps(asked.open[-3:], ensure_ascii=False)
        out.append(
            "You said this and they did not answer it. It was your question, not theirs: leave it "
            f"and never say it again: {said}"
        )
    if asked.promised or (alone and asked.told):
        out.append("They were told already that a person will write: never say it again.")
    return out
