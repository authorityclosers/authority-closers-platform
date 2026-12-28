"""What a message says about a price, a date or a promise, beside what the company approved.

One fact check for every place that needs one: a message a person is about to send, and a
practice talk. It reads by rule and never asks an AI. What it knows comes only from answers
that somebody approved for the whole team and from the products on sale (``learn``); nothing
that is the owner's alone ever reaches it, so nothing here can hint at it.

A mark is ``right``, ``wrong`` or ``unsure``. ``wrong`` is said only when all of it was read:
what the number is (one piece, a total, a delivery day), what it is about, and an approved
fact about the same thing that says otherwise. A budget, an advance, a courier charge, a phone
number, the day of a meeting, another product's price, or words of the customer that are
repeated are none of ours: they are left out, or ``unsure``. Pure: no database, no clock.

It reads English, Hindi, Marathi and the mix people type: "₹1,99,000", "9 hazaar 950",
"1.5 lakh", "१८०/-", "50 x 199", "10 tarkhela", "३० जानेवारी".
"""

from __future__ import annotations

import re
import unicodedata
from bisect import bisect_right
from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from functools import lru_cache
from itertools import combinations, islice
from typing import Any, Final, Literal, NamedTuple

from ac_platform.ask_dipak.founders_brain_match import _STOP, _apart, _skeleton, _sound
from ac_platform.lead_desk.say import promises
from ac_platform.lead_desk.say.sizes import another, kinds, kinds_of, sizes

Kind = Literal["price", "total", "date", "promise"]
State = Literal["right", "wrong", "unsure"]
About = Literal["deliver", "close", "start"]
#: Longer texts are read this far: nobody promises a price on page ten.
MOST: Final = 8_000
#: A row without an end is read in pieces of this size.
_LONGEST: Final = 400
#: More numbers than this in one row is a list of something, not an offer.
_MOST_NUMBERS: Final = 16
#: So many amounts of one text are read: a price list is no offer, and nobody waits for it.
MOST_AMOUNTS: Final = 120


# ----- what is known ----------------------------------------------------------------------------


class Source(NamedTuple):
    """An approved answer, or a product as the company lists it."""

    key: str
    question: str
    answer: str


class Tier(NamedTuple):
    """From so many pieces on, one costs this much, in paise."""

    start: int
    each: int


class Thing(NamedTuple):
    """A product on sale: its price lines, and what its versions cost (in rupees)."""

    key: str
    name: str
    lines: tuple[tuple[int, int], ...]
    versions: tuple[tuple[str, int], ...] = ()


class Special(NamedTuple):
    """A price the founder allowed for one lead: for so many pieces or more, in paise."""

    each: int
    pieces: int
    product: str = ""


@dataclass(frozen=True, slots=True)
class Price:
    source: Source
    tiers: tuple[Tier, ...]
    #: The tiers name their number of pieces; else any of them may be said.
    stepped: bool = False
    totals: frozenset[int] = frozenset()
    #: What tells this thing from the others; empty when the answer names none.
    names: frozenset[str] = frozenset()
    #: The sizes in its name, and in those of its versions: "500 g".
    sizes: frozenset[str] = frozenset()

    def ones(self, pieces: int | None) -> frozenset[int]:
        """What one may cost, for so many or for any number."""
        if pieces is None or not self.stepped:
            return frozenset(tier.each for tier in self.tiers)
        at = bisect_right([tier.start for tier in self.tiers], pieces)
        return frozenset({self.tiers[max(0, at - 1)].each})


@dataclass(frozen=True, slots=True)
class Day:
    source: Source
    about: About
    #: (year or 0, month, day)
    dates: frozenset[tuple[int, int, int]] = frozenset()
    #: Hours from and to.
    spans: frozenset[tuple[int, int]] = frozenset()
    names: frozenset[str] = frozenset()


@dataclass(frozen=True, slots=True)
class Never:
    source: Source
    words: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Known:
    prices: tuple[Price, ...] = ()
    days: tuple[Day, ...] = ()
    nevers: tuple[Never, ...] = ()
    #: Answers that say something is not ready yet.
    not_ready: tuple[Source, ...] = ()
    #: Amounts and percents an answer names for something else: never called wrong.
    named: frozenset[int] = frozenset()
    percents: frozenset[Decimal] = frozenset()
    specials: tuple[Special, ...] = ()
    #: Names of people here: "Ramesh, 180 final" is not about a thing called Ramesh.
    people: frozenset[str] = frozenset()
    #: Units an answer prices by, beside the piece: "per kg".
    units: frozenset[str] = frozenset()
    #: What the answers refuse or charge for: "No free samples", "Courier is ₹80".
    policies: tuple[promises.Policy, ...] = ()
    names: _Names = field(default_factory=lambda: _NO_NAMES, compare=False, repr=False)
    answers: tuple[Source, ...] = ()
    #: What kinds of sizes stand in the names: weight, time.
    sized: frozenset[str] = frozenset()

    @property
    def products(self) -> int:
        return sum(price.source.key.startswith("product:") for price in self.prices)

    @property
    def things(self) -> frozenset[str]:
        """What the company calls the things it has a price for."""
        return frozenset().union(*(price.names for price in self.prices))

    @property
    def empty(self) -> bool:
        return not (self.prices or self.days or self.nevers or self.not_ready or self.policies)


@dataclass(frozen=True, slots=True)
class Mark:
    kind: Kind
    state: State
    #: Their own words, as they wrote them.
    said: str
    #: The approved answers it was held against, the nearest first.
    sources: tuple[Source, ...] = ()
    #: The right thing in one short piece: "₹199 each", "30 January 2027".
    should: str = ""


# ----- reading letters --------------------------------------------------------------------------

_W: Final = r"[\w\u0900-\u0963\u0970-\u097f]"
_DIGITS: Final = {ord(char): str(at) for at, char in enumerate("०१२३४५६७८९")}
_TOKEN: Final = re.compile(rf"{_W}+(?:['’\-]{_W}+)*")


def _rx(*parts: str) -> re.Pattern[str]:
    return re.compile(rf"(?<!{_W})(?:{'|'.join(parts)})(?!{_W})")


def _low(text: str) -> str:
    """Small letters and plain digits, letter for letter, so places stay places."""
    out = []
    for char in text[:MOST].translate(_DIGITS):
        small = char.lower()
        if len(small) != 1:
            small = char
        if unicodedata.category(small) in ("Cf", "Zs"):
            small = " "
        out.append("'" if small == "’" else small)
    return "".join(out)


class _Piece(NamedTuple):
    start: int
    end: int


_FULL_STOP: Final = re.compile(
    r"[!?\u0964\n]+|(?<!\brs)(?<!\bno)(?<!\bnos)(?<!\bmr)(?<!\bdr)(?<!\bmrs)"
    r"(?<!\bapprox)(?<!रु)\.+(?=\s|$)"
)
_COMMA: Final = re.compile(
    rf"[,;](?!\d)|\s[-–—]\s(?!\s*(?:₹|rs)?\.?\s*\d)|…|\((?!\d)|\)|"
    rf"(?<!{_W})(?:but|however|instead|lekin|magar|parantu|pan|so that|because|kyunki|karan|"
    rf"लेकिन|मगर|परंतु|पण|क्योंकि|कारण)(?!{_W})"
)


def _split(text: str, start: int, end: int, at: re.Pattern[str]) -> Iterator[tuple[_Piece, str]]:
    """The pieces between the marks, each with the mark that ended it."""
    begin = start
    for found in at.finditer(text, start, end):
        if text[begin : found.start()].strip():
            yield _Piece(begin, found.start()), found.group()
        begin = found.end()
    if text[begin:end].strip():
        yield _Piece(begin, end), ""


def _sentences(text: str) -> Iterator[tuple[_Piece, str]]:
    for piece, mark in _split(text, 0, len(text), _FULL_STOP):
        start = piece.start
        while piece.end - start > _LONGEST:
            cut = text.rfind(" ", start + 1, start + _LONGEST)
            cut = cut if cut > start else start + _LONGEST
            if text[start:cut].strip():
                yield _Piece(start, cut), ""
            start = cut
        yield _Piece(start, piece.end), mark


# ----- words ------------------------------------------------------------------------------------


def _words(text: str) -> frozenset[str]:
    return frozenset(text.split())


# One piece of whatever is sold; the plain ones name no product.
_KNOWN_UNIT: Final = "\ue000"
_PIECE: Final = (
    rf"(?:{_KNOWN_UNIT}+|"
    r"cop(?:y|ies)|pcs?|pieces?|units?|nos|sets?|box(?:es)?|packs?|packets?|books?|kitaa?be?n?|"
    r"kitab|pustak\w*|items?|prat[iy]?n?|prata|nag|dabb?[aei]|jod[iy]|pairs?|"
    r"(?:प्रत|प्रति|प्रती|प्रतीं|प्रतियां|प्रतियाँ|प्रतियों|कॉपी|कॉपीज|कॉपियां|कॉपियाँ|कॉपियों|"
    r"नग|पीस|सेट|"
    r"पुस्तक|पुस्तके|पुस्तकें|पुस्तकां|पुस्तकों|किताब|किताबें|किताबों|बॉक्स|बॉक्सेस|डिब्बा|"
    r"डिब्बे|डिब्बों|"
    r"डबा|डबे|डब्बा|डब्बे|डब्यां|जोडी|जोड़ी|पॅक|पैक|पॅकेट|पैकेट)"
    r"(?:चे|ची|चा|चं|च्या|साठी|ना|ला|मागे|मध्ये|में)?)"
)
_PLAIN_PIECES: Final = re.compile(
    r"(?:cop(?:y|ies)|pcs?|pieces?|units?|nos|sets?|box(?:es)?|packs?|packets?|items?|"
    r"prat[iy]?n?|prata|nag|dabb?[aei]|jod[iy]|pairs?|प्र.*|कॉप.*|नग|पीस|सेट|बॉक्स.*|डिब्ब.*|डब.*|"
    r"जोडी|जोड़ी|पॅक.*|पैक.*)$"
)
_CURRENCY: Final = r"(?:₹|rs\.?|inr|rupees?|रु\.?|रुपये|रुपए)"
_RUPEES: Final = (
    r"(?:/-|/=|₹(?!\s*\d)|rs\b\.?(?!\s*\d)|inr\b(?!\s*\d)|rupp?ee?s*\b|rupa?ya?[ei]?\b|rupay[ei]?\b|"
    r"rupaiy?[ae]\b|rupayat\b|"
    rf"bucks\b|रुपय{_W}*|रुपए|रूपय{_W}*|रु\b\.?|रू\b\.?)"
)
_PER: Final = r"(?:per|a|an|each|every|one|for each|for one|ek|har|pr|prati|pratyek|प्रति|एक|हर)"
_PRICE: Final = _rx(
    r"prices?|priced|pricing|rates?|costs?|costing|fees?|daam|dam|bhaa?v|kimm?at|keemat|mulya|"
    r"rent|bhada|bhaada|kiraya|किराया|भाडे|भाडं|भाड़ा|"
    r"phee|mrp|फी|कीमत|किंमत|किमत|क़ीमत|दाम|भाव|दर|रेट|मूल्य|प्राइस|फीस|शुल्क"
)
# "How much is a lamp?" asks for a price without the word.
_HOW_MUCH: Final = _rx(
    r"how much (?:is|are|does|do|for)|kitne (?:ka|ki|ke|me|mein)|kevdhyala|kitila|"
    r"कितने (?:का|की|के|में)|केवढ्याला|कितीला"
)
_TOTAL: Final = _rx(
    r"totals?|totall?y|sum|altogether|comes? to|amounts? to|ekoo?n|kul|sab mila ?ke?|mil[au]n|"
    r"एकूण|कुल|टोटल|मिळून|मिलाकर"
)
_OFFER_LEFT: Final = re.compile(
    rf"(?<!{_W})(?:give|giving|offer(?:ing)?|do|make|sell(?:ing)?|let|get|have|take|deal|"
    rf"clos(?:e|ing)|"
    r"finali[sz]e|final|fix(?:ed)?|settle|lock|quote|best|last|special|only|just|at|@|for|"
    r"sirf|bas|fakt|phakt|faqat|फक्त|सिर्फ|फाइनल|शेवटच[ाी])"
    r"(?:\s+(?:you|it|them|this|that|one|these|those|is|at|for|the|a|to|sir|madam|ji|"
    r"aapko|tumhala|tumhalaa|आपको|तुम्हाला|price|rate|offer|deal))*\s*[:=@]?\s*$"
)
_OFFER_RIGHT: Final = re.compile(
    r"\s*(?:(?:me|mein|mai|main|la|laa|madhe|madhye|se|pe|par|hi|bhi|में|मे|ला|मध्ये|मधे|पर|ही|च)"
    r"\s+){0,3}(?:sir\s+|ji\s+)?"
    r"(?:de\b|du\b|dun\w*|deng\w*|det\w*|deu\b|deun\w*|dein\b|dya\w*|milega\b|milegi\b|milenge\b|"
    r"milel\b|miltil\b|milu\b|kar\b|karu\w*|kart\w*|chalega\b|chalel\b|chalta\b|hoga\b|honge\b|"
    r"hoil\b|hotil\b|hotat\b|ho ja[ye]\w*|laga\w*|karun\b|"
    r"(?:is|as) (?:the|my|our) (?:best|last|final)\b|"
    r"lag(?:ega|enge|el|til|ta|te)\b|final\b|last\b|fix\w*|net\b|only\b|flat\b|lock\b|done\b|"
    r"deal\b|pakka\b|"
    r"okay\b|ok\b|works?\b|"
    rf"दे(?!{_W})|द(?:ूं|ूँ|ें|े)ग{_W}*|देऊ|देत{_W}*|देईन|मिळेल|मिळतील|मिलेग{_W}*|मिलेंगे|"
    rf"कर(?!{_W})|करू|करत{_W}*|करेंगे|होईल|होत{_W}*|हों?ग{_W}*|चलेल|चलेगा|हो जा{_W}*|करून|"
    rf"लागेल|लागतील|लगेग{_W}*|फाइनल)"
)
# Money that is no price of ours.
_OTHER: Final = _rx(
    r"budgets?|advance|deposit|token|booking amount|balance|baa?ki|remaining|remain|pending|due|"
    r"half|aadh[aei]|nimm[ea]|part payment|instal?lments?|emi|received|receive|paid|pay(?:ing)?|"
    r"payments?|mila|mile|milale|milali|bheja|bheje|pathavle|jama|credited|transfer\w*|"
    r"courier|postage|shipping|freight|transport\w*|deliver\w*|packing|packaging|handling|"
    r"gst|tax(?:es)?|tds|cgst|sgst|igst|charges|charge(?!\s*(?:you|₹|rs|only|just|\d))|"
    r"commission|salary|loan|refund\w*|cashback|"
    r"mrp|turnover|donat\w*|worth|value|savings?|save|saved|profit|margin|earlier|was|were|"
    r"market|others?|elsewhere|outside|bazaa?r|competitor\w*|dusr[aeiy]+|dusrya|itar|"
    r"amazon|flipkart|upi|neft|cheque|cash|bank|"
    r"अ[ॅै]?डव्हान्स|एडवांस|बजेट|बजट|बाकी|शिल्लक|आधा|आधे|निम्म[ेी]|मिळाल[ेीा]|मिले|मिला|भेजा|भेजे|"
    r"पाठवले|जमा|कुरिअर|कुरियर|डाक|शिपिंग|जीएसटी|टैक्स|कर्ज|परत|रिफंड|बाजार[ाू]?त?|इतर|दुसर[ेीा]"
)
_WITH: Final = re.compile(
    r"(?:incl\w*|with|free|plus|\+|sah|saha|sakat|sath|saath|extra|सह|सकट|साथ|मोफत|मुफ्त|फ्री)"
    r"(?:\s+(?:of|the|all|ke|free))?\s*$"
)
# What it costs with somebody else.
_ELSEWHERE: Final = _rx(
    r"market|others|other (?:shops?|sellers?|publishers?|companies)|elsewhere|bazaa?r\w*|"
    r"competitor\w*|any (?:other )?(?:shop|store|place)|amazon|flipkart|meesho|online price|"
    r"printed price|mrp|some(?:body|one)|some (?:sell\w*|shops?|people|of them)|"
    r"they (?:sell|give|gave|offer|charge|quote|take)\w*|their|(?:he|she) (?:sells|gives|offers)|"
    r"duplicate|local|cheap(?:er)? (?:ones?|copy|quality)|koi|kisi|kuni|kahi|kuch log|kai log|"
    r"dusr[aei]\w*|unka|unke|tyanch\w*|कोई|किसी|कोणी|काही|कुछ लोग|कई लोग|दूसर[ेाी]|इतर|"
    rf"त्यांच{_W}*|उनका|उनके|"
    rf"बाजार{_W}*|मार्केट{_W}*|इतर|दुसरीकडे|दूसरी जगह"
)
# The customer's own words, said back to them.
_THEIRS: Final = _rx(
    r"you(?:'ve| have| had)? (?:said|asked|offered|mentioned|wanted|told|quoted|want)|"
    r"(?:you are|you're|are you) at|"
    r"(?:can|could|will|would) (?:you|u) (?:please )?(?:do|give|make|offer|reduce|lower)|"
    r"your (?:offer|budget|expected|target)\w*|asking for|"
    r"(?:they|he|she) (?:said|asked)|"
    r"(?:aap|aapne|aap ne|tumhi|tumi) (?:\w+ ){0,3}(?:bola|bole|kaha|mhan\w*|sangit\w*|manga)|"
    r"aapka (?:offer|budget)|tumcha (?:offer|budget)|"
    rf"(?:आपने|तुम्ही)\s+(?:{_W}+\s+){{0,3}}(?:कहा|बोला|बोले|म्हण{_W}*|सांगित{_W}*|मांगा)|"
    r"(?:आपका|तुमचा|तुमचे|तुमची)\s+(?:ऑफर|बजेट|बजट)"
)
# Not told yet: they will ask somebody first.
_ASKS: Final = _rx(
    r"(?:will|'ll|shall|let me|need to|have to|must|want to|going to|can|should i|i) "
    r"(?:\w+ ){0,2}(?:ask|check|confirm|see|find out|discuss|speak|talk|request)|"
    r"(?:ask|asked|asking|check(?:ing)?|discuss|speak|talk|request) (?:\w+ ){0,3}"
    r"(?:founder|owner|boss|senior|manager|team|office|him|her|them|if|whether)|"
    r"(?:founder|owner|boss|sir|unse|unko|tyanna|manager)(?:\s+(?:se|la|ko|na))?\s+(?:\w+\s+){0,3}"
    r"(?:pooch\w*|puch\w*|poochh\w*|vichar\w*|confirm|baat|bol\w*)|"
    r"(?:pooch|puch|poochh)\s?(?:kar|ke|ta|ti|na|lu|leta|leti|unga|ungi)\w*|vichar(?:un|to|te|tey)|"
    rf"(?:विचारून|विचारतो|विचारते|विचारू|पूछकर|पूछ कर|पूछता|पूछती|पूछूं{_W}*|पूछूँ{_W}*|पूछना)|"
    rf"(?:संस्थापक|मालक|सर)\S*\s+(?:{_W}+\s+){{0,3}}(?:विचार{_W}*|पूछ{_W}*)"
)
_FINE: Final = _rx(
    r"no (?:problem|issues?|worries|extra|hidden|tension|doubt|gst|tax|charges|courier)|"
    r"without (?:gst|tax)|not a problem|not only|why not|"
    r"koi baat nahi|kahi (?:problem|harkat) nahi|हरकत नाही|कोई बात नहीं|काही प्रॉब्लेम नाही"
)
_NOT: Final = _rx(
    r"not|no|never|cannot|cant|can't|won't|wont|don't|dont|doesn't|isn't|aren't|wasn't|unable|"
    r"without|nahi\w?|nahin|nai|naahi|naahii|nako|nka|naka|mat|नहीं|नही|नाही|नाहीत|नको|नका|मत|न"
)
_ALREADY: Final = _rx(
    r"was|were|has been|have been|had|did|already|reached|arrived|received|got|"
    r"yesterday|earlier|mil gay\w*|ho gay\w*|zhal\w*|jhal\w*|"
    r"pohoch(?:la|li|le)|pahunch gay\w*|मिल गय\S*|हो गय\S*|मिळाल\S*|झाल\S*|पोहोचल\S*|पहुंच गय\S*"
)
_FILLERS: Final = _words(
    """
    price prices rate rates cost costs final finally special best only just last offer discount
    total amount rupees rupee rs inr sirf fakt phakt bas direct directly happily gladly easily
    definitely surely certainly okay ok yes haan ho sir madam ji mam dear hello namaste namaskar
    today now abhi aata aaj aj ekdum pakka copy copies piece pieces pcs unit units each per single
    order orders quantity bulk minimum maximum above below upto around approx about nearly almost
    including inclusive plus with free any every all both same new print printed first second
    company team founder owner side end behalf kindly here there more less extra net flat fixed
    delivery courier gst tax charges dispatch works work possible fine great good
    special personally confirm confirmed deal done close quote quotation lagega lagel daam bhav
    kimat keemat ek har prati prat hi bhi pan aani friends family customer whole then come comes
    stay stays stayed remain remains cost apiece happy glad very really much nice
    thank thanks regards promise promised guarantee
    guaranteed assure sure offering giving selling buying ordering bought start starts starting
    onwards per-copy unit-price deserve because since if when while until after before during
    lakh lakhs lac lacs crore crores hazaar hazar hajaar hajar thousand hundred sau
    mai main aapko aapke tumhala tumhi amhi aamhi tyanna chalo theek thik bhai bhau
    मी मैं हम आम्ही तुम्हाला तुम्ही आपल्याला आपण आपको आपके उन्हें त्यांना चलो ठीक हजार हज़ार लाख
    ahe ahet प्रत्येकी तुम्हला तुमाला tumhla tumala
    भी ही फक्त सिर्फ किंमत कीमत दाम भाव दर रेट प्रति एक हर प्रत प्रती कॉपी नग ऑर्डर कुल एकूण
    डिस्काउंट फाइनल शेवटचा आज आत्ता अभी नक्की पक्का सर मॅडम साहेब जी नमस्कार नमस्ते हो हां हाँ
    तुमच्यासाठी आपल्यासाठी साठी लिए मिळून मिलाकर रुपये रुपए रुपयांना रुपयात
    """
)


# On its own a price of its own: "your name on the cover costs ₹500".
_EXTRAS: Final = _rx(
    r"name|logo|cover|print|printing|wrapp\w*|gift|design\w*|binding|stamp|नाव|नाम|लोगो|छपाई"
)
_ADDED: Final = _rx(
    r"print(?:ing)?|name|logo|wrapp?\w*|stamp\w*|courier|delivery|shipping|postage|packing|"
    r"install\w*|fitting|नाव|नाम|लोगो|छपाई|प्रिंटिंग|कुरिअर|कुरियर|कूरियर|डिलिव्हरी|डिलीवरी"
)
# "A lamp box is ₹20": what it comes in, not the thing itself.
_BOXED: Final = re.compile(rf"(?<!{_W})({_W}+)\s+(?:box(?:es)?|packs?|packets?)(?!{_W})")
_JOINED: Final = re.compile(
    rf"(?:\d\s*|(?<!{_W})(?:and|aur|aani|ani|va|with|आणि|और|व)\s+|[+&]\s*)([^\W\d]{_W}*)"
)


def _tokens(text: str) -> list[str]:
    return [found.group().strip("'") for found in _TOKEN.finditer(text)]


def _plain(word: str) -> bool:
    """A word that names no thing one could buy."""
    return (
        word in _FILLERS
        or word in _STOP
        or word.replace("'", "") in _STOP
        or len(word) < 3
        or any(map(str.isdigit, word))
        or _MONTH_ONLY.fullmatch(word) is not None
        or re.fullmatch(_PIECE, word) is not None
    )


_THING: Final = re.compile(r"(?:book|kitab|kitaab|pustak|diar(?:y|ie)|calendar|किताब|पुस्तक|डायरी)")


def _root(word: str) -> str:
    """One form for "copies" and "copy", "books" and "book"."""
    if word.endswith("ies") and len(word) > 4:
        return word[:-3] + "y"
    return word[:-1] if word.endswith("s") and not word.endswith("ss") and len(word) > 3 else word


_MONTHLY: Final = re.compile(
    r"(?:per|month|week|day|year|hour|person|people|kg|kilo|gram|litre|dozen|head)s?(?:ly)?"
)


def _names(text: str) -> frozenset[str]:
    """What a thing is called in these words, without the small ones."""
    return frozenset(
        _root(word)
        for word in _tokens(_low(text))
        if (_THING.match(word) or not _plain(word))
        and not _PLAIN_PIECES.match(word)
        and not _PRICE.fullmatch(word)
        and not _MONTHLY.fullmatch(word)
    )


def _product_names(text: str) -> frozenset[str]:
    """A product's own name. A word that means something else in another tongue ("diya") stays."""
    return _names(text) | frozenset(
        _root(word)
        for word in _tokens(_low(text))
        if word in _STOP and word not in _SMALL and len(word) > 3 and word not in _EVERYDAY
    )


_ENDING: Final = re.compile(
    r"(?:ांच्या|ांची|ांचा|ांचे|ांना|ांसाठी|मध्ये|साठी|च्या|ची|चा|चे|ला|ियाँ|ियां|ियों|ों|ें)$"
)
_CLASS: Final = {"a": "a", "e": "a", "i": "i", "o": "o", "u": "o"}


@lru_cache(maxsize=8192)
def _bones(word: str) -> str:
    """The consonants of a word as it sounds, the same for both scripts."""
    return re.sub(r"(?<=.)[yh]", "", _skeleton(_ENDING.sub("", word)))


@lru_cache(maxsize=8192)
def _whole_bones(word: str) -> str:
    return re.sub(r"(?<=.)[yh]", "", _skeleton(word))


def _one_word(word: str, name: str) -> bool:
    """One name, written in the other script or with a slip: "कॉपर" and "copper"."""
    if (word >= "\u0900") != (name >= "\u0900"):
        if len(_bones(word)) >= 3:
            return True
        one, two = (
            [_CLASS[char] for char in _sound(_ENDING.sub("", each)) if char in _CLASS][:1]
            for each in (word, name)
        )
        return len(_bones(word)) == 2 and one == two
    if word >= "\u0900":
        return len(_bones(word)) >= 3
    return (
        min(len(word), len(name)) >= 5
        and len(_bones(word)) >= 3
        and _apart(word, name) <= (1 if len(name) < 8 else 2)
    )


@dataclass(frozen=True, slots=True)
class _Names:
    """What the things of a company are called, to find them again in a text."""

    words: frozenset[str]
    sounds: Mapping[str, tuple[str, ...]]
    seen: dict[str, str | None] = field(default_factory=dict)

    def find(self, word: str) -> str | None:
        """The name this word is, or none."""
        if not self.words:
            return None
        if word not in self.seen:
            if len(self.seen) > 4096:
                self.seen.clear()
            self.seen[word] = self._look(word.strip("'"))
        return self.seen[word]

    def _look(self, word: str) -> str | None:
        for form in (word, _root(word), _tail(word), _root(_tail(word))):
            if form in self.words:
                return form
        if re.match(r"ड[िी][झज]\u093c?[ाअ]?[इई]न", word) and "design" in self.words:
            return "design"
        if _plain(word) or any(map(str.isdigit, word)):
            return None
        for name in self.sounds.get(_bones(word), ()):
            if _one_word(word, name):
                return name
        if word >= "\u0900":
            # "मसाला" ends in "ला" by itself, and "पाउडर" has no w.
            for bones in (_whole_bones(word), _whole_bones(word).replace("v", "")):
                for name in self.sounds.get(bones, ()):
                    if len(bones) >= 3 and name < "\u0900":
                        return name
        return None


@lru_cache(maxsize=256)
def _called(words: frozenset[str]) -> _Names:
    sounds: dict[str, tuple[str, ...]] = {}
    for word in sorted(words):
        for bones in {_bones(word), _bones(word).replace("v", "") if "w" in word else _bones(word)}:
            sounds[bones] = (*sounds.get(bones, ()), word)
    return _Names(words, sounds)


_NO_NAMES: Final[_Names] = _called(frozenset())


# ----- numbers ----------------------------------------------------------------------------------

_SCALES: Final[tuple[tuple[re.Pattern[str], int], ...]] = tuple(
    (re.compile(rf"\s*(?:{words})(?!{_W})"), size)
    for words, size in (
        (r"cr|crores?|karod|koti|करोड़|करोड|कोटी", 10_000_000),
        (r"lakhs?|lacs?|laakh|लाख", 100_000),
        (r"k|thousand|hazaa?r|hajaa?r|हजार|हज़ार", 1_000),
        (r"hundred|sau|सौ|शे", 100),
    )
)
_NUMBER: Final = r"\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+(?:\.\d+)?"
_AMOUNT: Final = re.compile(
    rf"(?P<cur>(?<!{_W}){_CURRENCY}\s*)?(?(cur)|(?<![\d.,/#:\-]))(?P<n>{_NUMBER})(?!\d)"
)
_MORE_DIGITS: Final = re.compile(rf"\s+(?:and\s+)?({_NUMBER})(?![\d.,]*\d)")
_A_PIECE: Final = re.compile(rf"\s*{_PIECE}(?!{_W})")
_THEN_RUPEES: Final = re.compile(rf"\s*{_RUPEES}")
_WORD_NUMBER: Final = (
    r"(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|"
    r"forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|"
    r"don|teen|tin|char|paach|panch|saha|chhe|saat|aath|nau|das|daha|bees|vis|pachas|pannas|sau|"
    r"she|"
    r"shambhar|shambar|dedh|dhai|didshe|adichshe|hazaa?r|hajaa?r|lakh|"
    r"दोन|दो|तीन|चार|पाच|पांच|सहा|छह|सात|आठ|नऊ|नौ|दहा|दस|वीस|बीस|पन्नास|पचास|शंभर|सौ|दीडशे|डेढ़|"
    r"डेढ|"
    rf"ढाई|अडीचशे|{_W}+शे|हजार|हज़ार|लाख)"
)
_ONES: Final[Mapping[str, int]] = {
    word: value
    for value, words in {
        1: "one ek एक",
        2: "two do don दो दोन",
        3: "three teen tin तीन",
        4: "four char chaar चार",
        5: "five paanch panch paach pach पांच पाँच पाच",
        6: "six chhe chah saha छह छः सहा",
        7: "seven saat sat सात",
        8: "eight aath आठ",
        9: "nine nau नौ नऊ",
        10: "ten das daha दस दहा",
        11: "eleven gyarah akra ग्यारह अकरा",
        12: "twelve barah bara बारह बारा",
        13: "thirteen",
        14: "fourteen",
        15: "fifteen pandrah pandhra पंद्रह पंधरा",
        16: "sixteen",
        17: "seventeen",
        18: "eighteen",
        19: "nineteen",
        20: "twenty bees vis बीस वीस",
        25: "pachees pachis panchvis पच्चीस पंचवीस",
        30: "thirty tees तीस",
        40: "forty chalis चालीस चाळीस",
        50: "fifty pachas pannas पचास पन्नास",
        60: "sixty saath sath साठ",
        70: "seventy sattar सत्तर",
        75: "pachattar पचहत्तर पंच्याहत्तर",
        80: "eighty assi ainshi अस्सी ऐंशी",
        90: "ninety nabbe navvad नब्बे नव्वद",
    }.items()
    for word in words.split()
}
_HUNDREDS: Final[Mapping[str, int]] = {
    "didshe": 150,
    "दीडशे": 150,
    "adichshe": 250,
    "अडीचशे": 250,
    **{
        f"{word}{end}": value * 100
        for word, value in _ONES.items()
        if value < 10
        for end in ("she", "शे")
        if (end == "शे") == (word >= "\u0900")
    },
}
_BIG: Final[Mapping[str, int]] = {
    **dict.fromkeys(("hundred", "sau", "सौ", "शे"), 100),
    **dict.fromkeys(
        ("thousand", "hazar", "hazaar", "hajar", "hajaar", "हजार", "ह\u091c\u093cार", "ह\u095bार"),
        1000,
    ),
}
_NUMBER_WORDS: Final = re.compile(
    rf"(?<!{_W})(?:{'|'.join(sorted((*_ONES, *_HUNDREDS, *_BIG), key=len, reverse=True))})(?!{_W})"
    rf"(?:[\s-]+(?:and\s+)?"
    rf"(?:{'|'.join(sorted((*_ONES, *_HUNDREDS, *_BIG), key=len, reverse=True))})(?!{_W}))*"
)
# "Sade teen sau", "3 lakh two hundred": more than these words say.
_PART_NUMBER: Final = re.compile(
    rf"(?:\d|(?<!{_W})(?:sadd?h?e|saade|sava+|savva|paune|pavne|dedh|dhai|adh?ich|did|lakhs?|crore|"
    rf"साढ़े|साढ़े|साडे|सवा|सव्वा|पौने|पावणे|डेढ़|डेढ|ढाई|दीड|अडीच|लाख|करोड़))[\s-]*$"
)


# "Saadhe saat hazaar", "dedh sau", "dhai hazaar".
_AND_A_HALF: Final = re.compile(
    rf"(?<!{_W})(?:(?P<sadhe>sadd?h?e|saa?dhe|साढ\u093cे|सा\u095dे|साढे|साडे)\s+"
    rf"(?P<one>{'|'.join(sorted(_ONES, key=len, reverse=True))})|(?P<dedh>dedh|deedh|did|"
    rf"डेढ\u093c|डे\u095d|डेढ|दीड)|(?P<dhai>dhai|dhaai|adich|ढाई|अडीच))\s+"
    rf"(?P<big>{'|'.join(sorted(_BIG, key=len, reverse=True))})(?!{_W})"
)


def _halves(found: re.Match[str]) -> str:
    text = found.string
    if not _NUMBER_OVER.match(text, found.end()):
        return found.group()
    twice = 3 if found["dedh"] else 5 if found["dhai"] else 2 * _ONES[found["one"]] + 1
    return str(twice * _BIG[found["big"]] // 2).ljust(len(found.group()))


def _worth(words: Sequence[str]) -> int | None:
    """What a number in words is, or nothing when it is no plain one."""
    total = here = 0
    last = "big"
    for word in words:
        if word in _BIG:
            size = _BIG[word]
            if last == "big" and (here or total):
                return None
            if size == 1000:
                total, here = total + (here or 1) * 1000, 0
            else:
                here = (here or 1) * 100
            last = "big"
            continue
        value = _ONES.get(word) or _HUNDREDS[word]
        if last == "one" and not (here % 100 >= 20 and here % 10 == 0 and value < 10):
            return None
        here += value
        last = "big" if word in _HUNDREDS else "one"
    return total + here


def _in_digits(text: str) -> str:
    """ "Char hazaar" as 4000, letter for letter as long. Only from a hundred on, and only where
    the words after it say that the number is over."""

    def one(found: re.Match[str]) -> str:
        words = [word for word in re.split(r"[\s-]+", found.group()) if word != "and"]
        if (
            not any(word in _BIG or word in _HUNDREDS for word in words)
            or _PART_NUMBER.search(text, max(0, found.start() - 16), found.start())
            or not _NUMBER_OVER.match(text, found.end())
        ):
            return found.group()
        # "I'll do two hundred": the do is no two.
        skip = 1 if len(words) > 1 and words[0] in ("do", "don") and words[1] in _ONES else 0
        worth = _worth(words[skip:])
        if worth is None:
            return found.group()
        lead = found.group()[: found.group().index(words[1])] if skip else ""
        digits = f"{lead}{worth}"
        size = len(found.group())
        return digits.ljust(size) if len(digits) <= size else found.group()

    return _NUMBER_WORDS.sub(one, _AND_A_HALF.sub(_halves, text))


_IN_WORDS: Final = re.compile(
    rf"(?<!{_W}){_WORD_NUMBER}(?:[\s-]+(?:and\s+)?{_W}+){{0,3}}?\s+"
    rf"(?:rupees?|rupa?y[ae]?i?|rupaiy[ae]|{_PER}\s+{_PIECE}|each|रुपय{_W}*|रुपए)(?!{_W})"
)


@dataclass(slots=True)
class _Number:
    start: int
    end: int
    paise: int
    money: bool
    #: Where it stands in its row: what comes before and after it.
    left: str = ""
    right: str = ""
    whole: bool = True
    #: Another number stands before it: "20 at ₹600 each is ₹12,000".
    second: bool = False


def _decimal(text: str) -> Decimal | None:
    try:
        return Decimal(text.replace(",", ""))
    except InvalidOperation:
        return None


def _scale(text: str, at: int) -> tuple[int, int] | None:
    for words, size in _SCALES:
        found = words.match(text, at)
        if found:
            return size, found.end()
    return None


def _numbers(text: str, piece: _Piece, taken: Sequence[_Piece]) -> list[_Number]:
    """Every number of a clause that stands on its own, with its size: "9 hazaar 950" is one."""
    out: list[_Number] = []
    at = piece.start
    while len(out) < _MOST_NUMBERS and (found := _AMOUNT.search(text, at, piece.end)):
        start, end = found.start(), found.end()
        at = end
        digits = found.start("n")
        if any(one.start < end and start < one.end for one in taken):
            continue
        # "A5", "v2": a name, no number. "50x199" is one.
        before = text[digits - 1] if digits else " "
        if (
            not found["cur"]
            and re.match(_W, before)
            and not (before == "x" and re.search(r"\dx$", text[:digits]))
        ):
            continue
        value = _decimal(found["n"])
        if value is None:
            continue
        size = _scale(text, end)
        if size is not None:
            value, end = value * size[0], size[1]
            last = size[0]
            # "1 lakh 20 hazaar", "9 hazaar 950"
            while more := _MORE_DIGITS.match(text, end):
                part = _decimal(more[1])
                sized = _scale(text, more.end())
                worth = part * sized[0] if part is not None and sized else part
                if worth is None or worth >= last or (sized and sized[0] >= last):
                    break
                if not sized and _A_PIECE.match(text, more.end()):
                    break
                value += worth
                end = sized[1] if sized else more.end()
                last = sized[0] if sized else 1
        after = _THEN_RUPEES.match(text, end)
        money = bool(found["cur"]) or after is not None
        if after is not None:
            end = after.end()
        # A phone or a parcel's number, not money.
        bare = found["n"]
        if not money and "," not in bare and len(bare.split(".")[0]) >= 7:
            at = end
            continue
        paise = int((value * 100).to_integral_value())
        out.append(_Number(start, end, paise, money, whole=value == value.to_integral_value()))
        at = max(at, end)
    for place, one in enumerate(out):
        one.second = place > 0
        one.left = text[out[place - 1].end if place else piece.start : one.start]
        one.right = text[one.end : out[place + 1].start if place + 1 < len(out) else piece.end]
    return out


# ----- days -------------------------------------------------------------------------------------

_MONTHS: Final[tuple[str, ...]] = (
    r"jan(?:uary)?|janewari|janvari|janwari|जनवरी|जानेवारी(?:ला|त|पर्यंत)?",
    r"feb(?:ruary)?|farvari|फरवरी|फ़रवरी|फेब्रुवारी(?:ला|त|पर्यंत)?",
    r"mar(?:ch)?|मार्च(?:ला|पर्यंत)?",
    r"apr(?:il)?|aprail|अप्रैल|एप्रिल(?:ला|पर्यंत)?",
    r"may|मई",
    r"june?|जून(?:ला|पर्यंत)?",
    r"july?|julai|जुलाई|जुलै(?:ला|पर्यंत)?",
    r"aug(?:ust)?|अगस्त|ऑगस्ट(?:ला|पर्यंत)?",
    r"sept?(?:ember)?|सितंबर|सितम्बर|सप्टेंबर(?:ला|पर्यंत)?",
    r"oct(?:ober)?|अक्टूबर|अक्तूबर|ऑक्टोबर(?:ला|पर्यंत)?",
    r"nov(?:ember)?|नवंबर|नवम्बर|नोव्हेंबर(?:ला|पर्यंत)?",
    r"dec(?:ember)?|दिसंबर|दिसम्बर|डिसेंबर(?:ला|पर्यंत)?",
)
_ANY_MONTH: Final = "|".join(f"(?P<m{at}>{names})" for at, names in enumerate(_MONTHS, 1))
_SOME_MONTH: Final = "|".join(_MONTHS)
_MONTH_ONLY: Final = re.compile(_SOME_MONTH)
_TH: Final = r"(?:st|nd|rd|th)?"
_DATES: Final[tuple[re.Pattern[str], ...]] = (
    re.compile(
        rf"(?<![\d.,/:])(?P<d>\d{{1,2}}){_TH}\s*(?:of\s+)?(?:{_ANY_MONTH})(?!{_W})"
        r"(?:\s*,?\s*(?P<y>20\d\d))?"
    ),
    re.compile(
        rf"(?<!{_W})(?:{_ANY_MONTH})\s+(?P<d>\d{{1,2}}){_TH}(?![\d,]*\d)(?!{_W})"
        r"(?:\s*,?\s*(?P<y>20\d\d))?"
    ),
    re.compile(
        r"(?<![\d.,/:\-])(?P<d>\d{1,2})(?P<sep>[/.\-])(?P<m>\d{1,2})(?P=sep)(?P<y>20\d\d|"
        r"\d\d)(?!\d)"
    ),
    re.compile(r"(?<![\d.,/:\-])(?P<d>\d{1,2})/(?P<m>\d{1,2})(?![\d/])"),
    re.compile(
        rf"(?<![\d.,/:])(?P<d>\d{{1,2}}){_TH}\s*(?:tare?i?kh\w*|tareekh\w*|taarikh\w*|"
        rf"तारीख{_W}*|तारख{_W}*)"
    ),
    re.compile(
        rf"(?<!{_W})(?:by|till|until|before|on)\s+(?:the\s+)?(?P<d>\d{{1,2}})(?:st|nd|rd|"
        rf"th)(?!{_W})"
    ),
)
_FEW: Final = {
    word: str(at)
    for at, words in enumerate(
        (
            "two do don दो दोन",
            "three teen tin तीन",
            "four char चार",
            "five paach panch पाच पांच पाँच",
            "six chhe saha छह सहा",
            "seven saat सात",
            "eight aath आठ",
            "nine nau नऊ नौ",
            "ten das daha दस दहा",
        ),
        2,
    )
    for word in words.split()
}
_SPAN: Final = re.compile(
    rf"(?:(?<![\d.,/:\-₹])(?P<a>\d{{1,3}})|(?<!{_W})(?P<in_words>{'|'.join(_FEW)})|"
    rf"(?<!{_W})(?P<single>one|an?|ek|eka|एक|एका)(?=\s+(?:week|month|haft|athavd|mahin|हफ्त|आठवड|"
    rf"महिन|महीन)))"
    r"(?:\s*(?:-|–|to|or|te|se|ते|से)\s*(?P<b>\d{1,3}))?\s*"
    r"(?:working\s+|business\s+|kaam ?ke\s+)?"
    rf"(?:(?P<h>hours?|hrs?|ghant\w*|taas\w*|घंट{_W}*|तास{_W}*)|"
    rf"(?P<d>days?|dino?n?|din|diw?a?s\w*|diva?s\w*|दिन{_W}*|दिवस{_W}*)|"
    rf"(?P<w>weeks?|hafte?\w*|athavd\w*|हफ्त{_W}*|आठवड{_W}*)|"
    rf"(?P<m>months?|mahin\w*|महिन{_W}*|महीन{_W}*))(?!{_W})"
)
_HOURS: Final = {"h": 1, "d": 24, "w": 168, "m": 720}
_GOODS: Final = _rx(
    _PIECE,
    r"orders?|parcels?|consignments?|goods|stock|maal|products?|material|"
    rf"ऑर्डर{_W}*|पार्सल|माल|स्टॉक",
)
_DELIVER: Final = _rx(
    r"deliver(?:y|ed|ies|ing|s)?|dispatch(?:ed|ing|es)?|dilivery|delivary|"
    rf"डिलि{_W}*|डिली{_W}*|डेलि{_W}*"
)
_COMES: Final = _rx(
    r"reach(?:es|ed|ing)?|arriv(?:e|es|al|ing)|ship(?:s|ped|ping)?|send|sent|get|receive|ready|"
    r"have|"
    r"pohoch\w*|pohch\w*|pahu?nch\w*|milega|milegi|milenge|milel|miltil|mil jay\w*|bhej\w*|"
    r"pathav\w*|comes?|coming|yetil|yeil|aay?eg[aei]|aay?enge|"
    rf"येईल|येतील|आएग{_W}*|आएंगे|आयेग{_W}*|"
    rf"पहुंच{_W}*|पहुँच{_W}*|पोहोच{_W}*|पोच{_W}*|मिळेल|मिळतील|मिलेग{_W}*|मिलेंगे|मिल जाए{_W}*|"
    rf"भेज{_W}*|पाठव{_W}*|तयार|तैयार"
)
# It is in their hands then.
_DELIVERS: Final = _rx(
    rf"deliver(?:y|ed|ies|ing|s)?|dil[ie]very|delivary|डिलि{_W}*|डिली{_W}*|डेलि{_W}*"
)
_COMES_TO: Final = _rx(
    r"reach(?:es|ing)?|arriv(?:e|es|ing|al)|(?:get|have|receive|gets|receives) "
    r"(?:it|them|all|your|the|these|those|this|every\w*|\d+)|in your hands?|at your (?:door|"
    r"place|home|office)|"
    r"pohoch\w*|pohch\w*|poch\w*|pahu?nch\w*|mil(?:ega|egi|enge|el|til)|mil ja\w*|yetil|yeil|"
    r"aa? ?ja(?:ye|e)?ga|aa ja\w*|aay?eg[aei]|"
    rf"पहुंच{_W}*|पहुँच{_W}*|पोहोच{_W}*|पोच{_W}*|मिळेल|मिळतील|मिलेग{_W}*|मिलेंगे|मिल जा{_W}*|"
    rf"येईल|येतील|आएग{_W}*|आएंगे|आ जा{_W}*|घरपोच"
)
_BEGINS: Final = _rx(
    r"starts?|starting|begins?|beginning|commences?|chalu|chaloo|suru|shuru|"
    r"शुरू|शुरु|सुरू|सुरु|चालू|चालु"
)
_COURSE: Final = _rx(
    r"batch(?:es)?|courses?|class(?:es)?|admissions?|sessions?|semester|workshop|season|"
    r"people start|"
    rf"बॅच{_W}*|बैच{_W}*|कोर्स{_W}*|क्लास{_W}*|वर्ग|ॲडमिशन|एडमिशन|प्रवेश"
)
_WHEN_COMES: Final = _rx(
    r"when|how (?:soon|long|fast|many days)|which day|by what date|kab|kab ?tak|kadhi|kevha|"
    r"kitne din\w*|"
    r"kiti (?:divas|vel)\w*|delivery (?:time|date|kab|kadhi)|"
    rf"कब|कधी|केव्हा|कितने दिन{_W}*|किती (?:दिवस|वेळ){_W}*"
)
# "after payment", "once the design is approved", "design approve hone ke baad": from when on.
_AFTER: Final = re.compile(
    rf"(?<!{_W})(?:after|once|from|since|as soon as|when)\s+(?:{_W}+\s+){{0,3}}?"
    r"(?:payments?|advance|designs?|proofs?|artwork|approv\w*|confirm\w*|orders?|logos?|bills?)"
    rf"(?:\s+(?:is|are|gets?|has been|approv\w*|confirm\w*|received|done|final|clear\w*|"
    rf"reaches))*(?!{_W})"
    rf"|(?<!{_W})(?:payments?|paise|advance|designs?|proofs?|orders?|logos?|bills?|पेमेंट|पैसे|"
    rf"डिझाइन|डिजाइन|"
    rf"ऑर्डर|अॅडव्हान्स|एडवांस)\s+(?:{_W}+\s+){{0,3}}?(?:baad|bad|nantar|var|pasun|बाद|नंतर|वर|"
    rf"पासून|"
    rf"झाल्यावर|मिळाल्यावर|zalyavar|jhalyavar|milalyavar)(?!{_W})"
)
# "Order by 20 January", "pay before the 5th": their day, not ours.
_THEY_ACT: Final = re.compile(
    r"(?:^\s*|(?:you|please|pls|kindly|to|and|can|must|should|if|let me|let us)\s+)"
    r"(?:order|pay|confirm|approve|book|decide|tell|reply|send|share|know|finali[sz]e|return|give)"
    rf"(?!{_W})[^.]{{0,40}}?(?:\s|^)(?:by|before|on|within|in)\s*(?:the\s*)?$"
)
_ORDERS: Final = _rx(rf"orders?|bookings?|pre-?orders?|printing|first print|ऑर्डर{_W}*|बुकिंग")
_CLOSES: Final = _rx(
    r"clos(?:e|es|ing|ed)|last (?:date|day)|deadline|till|until|open|end(?:s|ing)?|band|shevat\w*|"
    r"antim|aakhri|akhri|tak|paryant|"
    rf"बंद|शेवट{_W}*|अंतिम|आखिरी|आख़िरी|तक|पर्यंत|{_W}+पर्यंत"
)
# Something else that has a day.
_EVENT: Final = _rx(
    r"meet(?:ing|ings)?|calls?|call(?:ed|ing) (?:you|back)|visit\w*|demo\w*|appointments?|"
    r"sessions?|"
    r"samples?|quotations?|quotes?|invoices?|bills?|design\w*|proofs?|artwork|logos?|photos?|"
    r"payments?|refunds?|advance|details|address|brochures?|catalogues?|catalogs?|links?|"
    r"update|reply|office|shop|store|holidays?|leave|function|event|festival|wedding|programme|"
    r"program|puja|pooja|exams?|birthday|anniversary|interviews?|webinar|class(?:es)?|"
    r"you need|you want|need (?:it|them)|if you|"
    rf"मीटिंग|भेट{_W}*|कॉल|सॅम्पल|सैंपल|डिझाइन|डिजाइन|लोगो|फोटो|पेमेंट|कार्यक्रम{_W}*|"
    rf"सुट्टी|छुट्टी|ऑफिस|दुकान|उत्सव{_W}*|लग्न|शादी"
)
_ON_ITS_WAY: Final = _rx(
    r"(?:has|have|had|was|were|been|already|got) (?:been )?(?:dispatched|shipped)|tracking|track|"
    r"awb|docket|out for delivery|lr (?:no|number)|consignment (?:no|number)|"
    r"(?:went|gone|left|sent|picked up|handed) (?:\w+ ){0,3}(?:yesterday|today|already|"
    r"this morning|on)|"
    r"nikal (?:gaya|gayi|gaye|chuka|chuke)|nikl[aei]|ravana|rawana|nighal[aei]|bhej (?:diya|diye|"
    r"di)|"
    r"pathavl[aei]|(?:your|the|aapka|tumcha) (?:parcel|consignment|courier)|"
    rf"रवाना|निकल (?:गय[ाी]|गए|चुक{_W}*)|निघाल{_W}*|भेज (?:दिय[ाे]|दी|चुक{_W}*)|पाठवल{_W}*|"
    r"(?:आपका|तुमचे|तुमचं|तुमचा) (?:पार्सल|कुरियर|कुरिअर)"
)
_READY: Final = re.compile(
    rf"(?<!{_W})(?P<goods>{_PIECE}|stock|they|orders?|ऑर्डर|स्टॉक)\s+"
    rf"(?:{_W}+\s+){{0,2}}?(?P<ready>ready|printed|available|in (?:hand|stock)|taiyaa?r|tayaa?r|"
    rf"chha?p(?:a|e|i|kar|un)\w*|तयार|तैयार|छाप{_W}*|छप{_W}*|उपलब्ध)(?!{_W})"
    rf"|(?<!{_W})(?:ready|printed) (?:stock|copies|books)(?!{_W})"
)
_NO_COST: Final = re.compile(
    r"\bno (?:extra |additional )?(?:cost|charges?)\b|"
    r"(?:(?:kahi|kaahi|काही)\s+)?(?:paise|charges?|पैसे|चार्ज)\s+(?:nahi\w?|naahi|नाहीत?|नहीं|नही)"
)
_LATER: Final = _rx(
    r"will|by|once|when|after|soon|as soon as|until|honge|hoga|hotil|hoil|jab|jevha|jayeng\w*|"
    r"going to|being|getting|"
    rf"होंगे|होगा|होतील|होईल|जब|जेव्हा|लवकरच|जल्द|{_W}*पर्यंत|नंतर|बाद"
)
_NOT_YET: Final = _rx(
    rf"(?:not|n't|isn't|aren't|nahi\w?|naahi|नहीं|नाही|नाहीत|no)\s+(?:{_W}+\s+){{0,3}}"
    rf"(?:printed|ready|available|in stock|exist|chhap\w*|taiyar|tayar|"
    rf"छप{_W}*|छाप{_W}*|तयार|तैयार)",
    rf"(?:chhap\w*|taiyar|tayar|ready|print|छप{_W}*|छाप{_W}*|तयार|तैयार)\s+(?:{_W}+\s+){{0,2}}"
    r"(?:nahi\w?|naahi|नहीं|नाही|नाहीत)",
    r"(?:being|still|getting) printed|no copies (?:exist|yet)",
)


class _When(NamedTuple):
    piece: _Piece
    date: tuple[int, int, int] | None = None
    span: tuple[int, int] | None = None


def _dates(text: str, start: int, end: int) -> list[_When]:
    """Days and lengths of time, each once. (0, 0, 10) is "the 10th" of no month."""
    found: list[_When] = []

    def free(at: int, to: int) -> bool:
        return not any(one.piece.start < to and at < one.piece.end for one in found)

    for shape in _DATES:
        for match in shape.finditer(text, start, end):
            named = match.groupdict()
            day = int(named["d"])
            month = int(named.get("m") or 0) or next(
                (at for at in range(1, 13) if named.get(f"m{at}")), 0
            )
            year = int(named.get("y") or 0)
            year += 2000 if 0 < year < 100 else 0
            if not 1 <= day <= 31 or month > 12 or (day, month) == (24, 7):
                continue
            if free(match.start(), match.end()):
                found.append(_When(_Piece(match.start(), match.end()), (year, month, day)))
    for match in _SPAN.finditer(text, start, end):
        unit = next(_HOURS[name] for name in _HOURS if match[name])
        low = 1 if match["single"] else int(match["a"] or _FEW[match["in_words"]])
        high = int(match["b"] or low)
        if low <= high and free(match.start(), match.end()):
            found.append(_When(_Piece(match.start(), match.end()), None, (low * unit, high * unit)))
    return sorted(found, key=lambda one: one.piece.start)


def _arrives(words: str, things: _Names | None) -> bool:
    """ "The lamps will reach you": the thing itself comes, not its photo or its fitter."""
    if things is None or not things.words:
        return False
    for verb in _COMES.finditer(words):
        for word in reversed(_tokens(words[: verb.start()])):
            if things.find(word) is not None:
                return True
            if not _plain(word):
                break
    return False


def _what_day(words: str, things: _Names | None = None, *, answers: bool = False) -> About | None:
    """What a day in these words is for, when that can be told. ``things`` is what the
    company sells, by name."""
    if _DELIVER.search(words) or (
        _COMES.search(words)
        and (_GOODS.search(words) or _THING.search(words) or _arrives(words, things))
    ):
        return "deliver"
    if _CLOSES.search(words) and (
        _ORDERS.search(words) or (answers and re.search(r"last d|deadline|clos", words))
    ):
        return "close"
    if _BEGINS.search(words) and (
        _COURSE.search(words)
        or (things is not None and any(things.find(word) for word in _tokens(words)))
    ):
        return "start"
    return None


# ----- what an answer states --------------------------------------------------------------------

_NEVER: Final = _rx(
    r"(?:we |you |to |must |should )?never (?:say|tell|promise|claim|use)|"
    r"(?:do not|don't|dont|must not|should not) (?:ever )?(?:say|tell|promise|claim)|"
    r"(?:kabhi|kadhi|kadhihi) (?:\w+ ){0,3}(?:mat|na|naka|naye|nahi)|"
    rf"(?:कभी|कधी|कधीही)\s+(?:{_W}+\s+){{0,3}}(?:न|मत|नका|नये|नहीं|नाही)|"
    rf"(?:बोलू|म्हणू|सांगू) (?:नका|नये)|मत (?:कह|बोल){_W}*"
)
_SAYS: Final = re.compile(
    r"^(?:\W|we |you |must |should |to |please |never|do not|don't|dont|ever |say\b|tell\b|claim\b|"
    r"promise\b|that\b|the words?\b|any(?:one|body)\b|:|"
    r"(?:it|this|the book|the product|our book) is\b)+"
)
_LIST: Final = re.compile(
    r"[\n;,•·]+|(?<=\s)[-–—](?=\s)|\.(?=\s|$)|\s(?:or|and|ya|kinva|या|किंवा)\s"
)
_QUOTED: Final = re.compile(r"[\"“«]([^\"”»]{3,80})[\"”»]|(?<!\w)'([^']{3,80})'(?!\w)")
_SMALL: Final = _words(
    "a an the is are was be been it its this that of to in on for and or by with our we you your "
    "hai hain aahe aahet ahe ahet ka ki ke ko cha chi che la है हैं आहे आहेत का की के को चा ची चे"
)


_OUR_THING: Final = re.compile(
    rf"^\s*(?:our|the|this|that|these)?\s*(?:{_W}+\s+){{1,2}}(?:is|are)\s+"
)


def _phrases(source: Source) -> Iterator[tuple[str, ...]]:
    """What this answer says is never said, piece by piece. Only words one can find again: a
    piece with a number in it, or one everyday word, is left to people."""
    heads = bool(_NEVER.search(_low(source.question)))
    for piece, _ in _split(low := _low(source.answer), 0, len(low), re.compile(r"\n{2,}|\Z")):
        text = low[piece.start : piece.end]
        if not heads and not _NEVER.search(text):
            continue
        quoted = [one or two for one, two in _QUOTED.findall(text)]
        for part in quoted or _LIST.split(text):
            if not heads and not quoted and not _NEVER.search(part):
                continue
            said = _SAYS.sub("", part)
            bare = _OUR_THING.sub("", said)
            if len([word for word in _tokens(bare) if word not in _SMALL]) > 1:
                said = bare
            words = tuple(
                word for one in _tokens(said) for word in one.split("-") if word not in _SMALL
            )
            if not 1 <= len(words) <= 7 or any(map(str.isdigit, "".join(words))):
                continue
            if len(words) == 1 and (len(words[0]) < 8 or _plain(words[0])):
                continue
            yield words


def _all_named(text: str, products: Sequence[Price]) -> list[Price]:
    said = _names(text)
    return [each for each in products if each.names and each.names <= said]


def _blank(text: str, spans: Iterable[Sequence[Any]]) -> str:
    """The text without these pieces, letter for letter as long."""
    for start, end, *_ in spans:
        text = f"{text[:start]}{' ' * (end - start)}{text[end:]}"
    return text


def _named_sizes(asked: str, text: str) -> tuple[set[str], list[tuple[int, int]]]:
    """The sizes an answer calls a thing by, and where they stand in it: "What does 500 g cost?",
    "The 500 g pack is ₹260". Not "₹235 from 10 kg", nor any where it is sold by the kilo."""
    by = kinds_of(set(_units_in(asked, text)))
    keys: set[str] = set()
    if _PRICE.search(asked) or _HOW_MUCH.search(asked):
        keys = {one.key for one in sizes(asked) if one.kind not in by}
    places: list[tuple[int, int]] = []
    found = [one for one in sizes(text) if one.kind not in by]
    if not found:
        return keys, places
    for sentence, _ in _sentences(text):
        for clause, _ in _split(text, sentence.start, sentence.end, _COMMA):
            money = next(
                (one for one in _numbers(text, clause, ()) if one.money and not _other(one)), None
            )
            for one in found:
                if money is None or one.start < clause.start or one.end > money.start:
                    continue
                left, right = text[clause.start : one.start], text[one.end : money.start]
                beside = [*_tokens(left)[-1:], *_tokens(right)[:1]]
                if _FROM_LEFT.search(left) or not any(map(_names, beside)):
                    continue
                keys.add(one.key)
                places.append((one.start, one.end))
    return keys, places


def _prices_in(source: Source, products: Sequence[Price]) -> tuple[Price | None, set[int]]:
    """The price an answer states, and the other amounts it names."""
    text, asked = _low(source.answer), _low(source.question)
    called_sizes, places = _named_sizes(asked, text)
    text = _blank(text, places)
    asked = _blank(asked, sizes(asked))
    about = bool(_PRICE.search(asked) or (_HOW_MUCH.search(asked) and not _OTHER.search(asked)))
    ones: list[int] = []
    totals: set[int] = set()
    named: set[int] = set()
    bare: set[int] = set()
    words: list[str] = [asked]
    own = _called(_names(asked).union(*(each.names for each in products)))
    for sentence, _ in _sentences(text):
        taken = [one.piece for one in _dates(text, sentence.start, sentence.end)]
        for clause, _ in _split(text, sentence.start, sentence.end, _COMMA):
            said = text[clause.start : clause.end]
            for one in _numbers(text, clause, taken):
                # Said of money they turn down, quote or ask about: named, but no price.
                aside = (
                    _other(one)
                    or _NOT.search(_FINE.sub(" ", said))
                    or _THEIRS.search(said)
                    or _ASKS.search(said)
                )
                if aside or _is_count(one) or _of(one, own):
                    if one.money or not (_is_count(one) or _of(one, own)):
                        named.add(one.paise)
                    continue
                if _is_unit(one) or (one.money and _pieces_in(said, own) == {1}):
                    ones.append(one.paise)
                    words.append(said)
                elif _pieces_in(said, own) or _TOTAL.search(one.left):
                    totals.add(one.paise)
                elif one.money and (about or _PRICE.search(said)):
                    ones.append(one.paise)
                    words.append(said)
                elif about and _reply(said, one):
                    ones.append(one.paise)
                    bare.add(one.paise)
                elif one.money:
                    named.add(one.paise)
    if not ones:
        return None, named | totals
    called = frozenset().union(*map(_names, words))
    if len(_all_named(text, products)) > 1:
        # The whole price list in one answer: each price is known with its own thing already.
        listed = {tier.each for each in products for tier in each.tiers}
        ones = [one for one in ones if one not in listed and one not in bare]
        if not ones:
            return None, named | totals
    # Named like a product on sale: it is that one.
    best = max(
        products,
        key=lambda each: (len(each.names & called), len(each.sizes & called_sizes)),
        default=None,
    )
    names, own_sizes = called, frozenset(called_sizes)
    if best is not None and len(best.names & called) * 2 > len(best.names):
        names, own_sizes = best.names, own_sizes or best.sizes
    return (
        Price(
            source,
            tuple(Tier(1, one) for one in dict.fromkeys(ones)),
            False,
            frozenset(totals),
            names,
            own_sizes,
        ),
        named,
    )


def learn(
    answers: Iterable[Source],
    products: Iterable[Thing] = (),
    *,
    specials: Iterable[Special] = (),
    people: Iterable[str] = (),
) -> Known:
    """What is approved, in a shape a message can be held against. ``answers`` and
    ``products`` are only what the whole team may read."""
    prices: list[Price] = []
    for thing in products:
        words = [f"from {start} ₹{each}" for start, each in thing.lines]
        source = Source(thing.key, thing.name, "; ".join(words))
        tiers = tuple(Tier(start, each * 100) for start, each in sorted(thing.lines))
        extra = tuple(Tier(1, each * 100) for _, each in thing.versions)
        if tiers or extra:
            # A version has a price of its own: any of them may be meant.
            prices.append(
                Price(
                    source,
                    tiers + extra,
                    bool(tiers) and not extra,
                    names=_product_names(_blank(low := _low(thing.name), sizes(low))),
                    sizes=frozenset(
                        one.key
                        for name in (thing.name, *(name for name, _ in thing.versions))
                        for one in sizes(_low(name))
                    ),
                )
            )
    listed = tuple(prices)
    told: list[tuple[Source, str, str]] = []
    nevers: list[Never] = []
    unready: list[Source] = []
    named: set[int] = set()
    percents: set[Decimal] = set()
    extras: list[Price] = []
    units: set[str] = set()
    policies: list[promises.Policy] = []
    answers = tuple(answers)
    for at, source in enumerate(answers):
        text, asked = _low(source.answer), _low(source.question)
        if not _NEVER.search(asked):
            price, others = _prices_in(source, listed)
            named |= others
            if price is not None:
                (extras if _is_extra(asked, listed) else prices).append(price)
            units |= set(_units_in(asked, text))
            for sentence, _ in _sentences(text):
                if _NOT_YET.search(text[sentence.start : sentence.end]) and (
                    _GOODS.search(f"{asked} {text}") or _THING.search(f"{asked} {text}")
                ):
                    unready.append(source)
                    break
            told.append((source, text, asked))
        policies += promises.learn(at, asked, text)
        nevers += [Never(source, words) for words in _phrases(source)]
        percents |= {
            value
            for found in _PERCENT.finditer(text)
            if (value := _decimal(found["n"])) is not None
        }
    if prices:
        named |= {tier.each for price in extras for tier in price.tiers}
    else:
        prices = extras
    things = _called(frozenset().union(*(price.names for price in prices)))
    return Known(
        tuple(prices),
        tuple(day for one in told for day in _days_in(*one, things)),
        tuple(nevers),
        tuple(unready),
        frozenset(named),
        frozenset(percents),
        tuple(specials),
        frozenset(word for name in people for word in _tokens(_low(name))),
        frozenset(
            unit
            for unit in (*units, *(("person",) if _taught(listed) else ()))
            # "Office Thali Plan": there it is the thing's own name.
            if not any(
                re.fullmatch(_UNIT_WORDS[unit], word) for price in listed for word in price.names
            )
        ),
        promises.settled(policies),
        things,
        answers,
        kinds(frozenset().union(*(price.sizes for price in prices))),
    )


def _taught(listed: Iterable[Price]) -> bool:
    """A course is sold by the student."""
    return any(_COURSE.search(" ".join(price.names)) for price in listed)


def _is_extra(asked: str, listed: Sequence[Price]) -> bool:
    """ "What does the printing cost?": money, and not for a thing on sale."""
    return bool(_ADDED.search(asked)) and not any(price.names & _names(asked) for price in listed)


def _days_in(source: Source, text: str, asked: str, things: _Names) -> list[Day]:
    found: dict[About, tuple[set[tuple[int, int, int]], set[tuple[int, int]]]]
    found = {}
    whole = _what_day(asked, answers=True)
    named = _names(f"{asked} {text}") & things.words
    for sentence, _ in _sentences(text):
        whens = _dates(text, sentence.start, sentence.end)
        for place, when in enumerate(whens):
            left, right = (
                _AFTER.sub(" ", words) for words in _around(text, sentence, whens, place)
            )
            about = (
                _what_day(left, answers=True)
                or _what_day(right, answers=True)
                or _what_day(f"{left} {right}", answers=True)
                or (whole if not _EVENT.search(f"{left} {right}") else None)
            )
            if about is None:
                continue
            dates, spans = found.setdefault(about, (set(), set()))
            if when.date is not None:
                dates.add(when.date)
            elif when.span is not None:
                spans.add(when.span)
    return [
        Day(source, about, frozenset(dates), frozenset(spans), named)
        for about, (dates, spans) in found.items()
    ]


# ----- what a number is -------------------------------------------------------------------------

_PERCENT: Final = re.compile(
    r"(?<![\d.])(?P<n>\d{1,2}(?:\.\d+)?)\s*(?:%|per ?cent|percent|takke|टक्के|प्रतिशत)"
)
_CUT: Final = _rx(
    r"discount\w*|off|less|kam|kami|sawlat|savlat|sut|chh?oot|chhut|concession|rebate|"
    r"डिस्काउंट|छूट|सूट|सवलत|कम|कमी"
)
_GIVE: Final = (
    r"(?:de|do|dy?a|dein|deu|deun|du|dun\w*|deng\w*|det\w*|dij\w*|mile\w*|mil(?:el|til|u|ta|te)|"
    r"mil ja\w*|kar|karo|karu\w*|kart\w*|kar d\w*|chalega|chalel|chalta|hog[ai]|honge|hoil|hotil|"
    r"hot[aie]\w*|"
    r"ho ja\w*|laga\w*|lag(?:ega|egi|enge|el|til|ta|te|ti)|lag ja\w*|pad(?:ega|egi|enge|el|til|"
    r"ta|te|to)|"
    r"jam(?:el|ega)|jaye?g\w*|jail|le lo|le lijiye|ghya|theva?\w*|asel|asnar|rahe(?:ga|gi|l)|rahil|"
    r"aa?y?eg[aei]|yeil|basel|bastil|आएग\S*|येईल|येतील|बसेल|बसतील|"
    r"final|fix\w*|pakka|ho ga\w*|jhal\w*|zal\w*|lavt\w*|laavt\w*|"
    rf"दे|दो|द्या|दूंगा|दूँगा|दूंगी|दूँगी|दूगा|देंगे|देगे|देऊ|देऊन|देत{_W}*|देईन|दीजिए|मिळ{_W}*|"
    rf"मिल{_W}*|"
    rf"कर|करो|करू|करून|करत{_W}*|करेंगे|कर द{_W}*|होईल|होत{_W}*|होग{_W}*|होंगे|हो जा{_W}*|"
    rf"हो ग{_W}*|झाल{_W}*|चलेल|चलेगा|"
    rf"लाग{_W}*|लगेग{_W}*|लगेंगे|लगत{_W}*|लग जा{_W}*|लाव{_W}*|लगा{_W}*|पड{_W}*|पड़{_W}*|पड़{_W}*|"
    rf"जम{_W}*|जाईल|जाएग{_W}*|ले लो|लीजिए|घ्या|असेल|राहील|रहेग{_W}*|फाइनल|पक्का)"
)
_COUNTS: Final = re.compile(rf"\s*\+?\s*(?:{_W}+\s+){{0,2}}?{_PIECE}(?!{_W})")
_OF_IT: Final = r"(?:ka|ke|ki|la|laa|me|mein|main|madhe|का|के|की|को|ला|में|मध्ये)"
_NO_COUNT: Final = re.compile(
    rf"\s*(?:/-)?\s*(?:{_PER}|/)\s*{_PIECE}|"
    # "360 ka ek piece", "700 ka kilo", "2,700 lagega har mahine", "4,600 la padel mahinyala"
    rf"\s*{_OF_IT}\s+(?:(?:ek|एक|har|हर)\s+{_PIECE}|{_KNOWN_UNIT}|{_GIVE}\s)|"
    rf"\s*(?!{_PIECE}(?!{_W})){_W}+\s+(?:har|per|each|every|prati|हर|प्रति)\s+{_PIECE}"
)
_AFTER_UNIT: Final = re.compile(
    rf"\s*(?:only\s+|hi\s+|fakt\s+|फक्त\s+)?(?:{_PER}\s+(?:{_W}+\s+)?{_PIECE}|/\s*{_PIECE}|each|"
    rf"apiece|"
    rf"pratyeki|प्रत्येकी|per\s+{_W}+|(?:ki|ka|ke|chi|cha|la|को|की|का|ला|ची)\s+(?:ek|एक)|"
    rf"(?:ki|ka|ke|chi|cha|ला|की|ची)\s+{_PIECE})(?!{_W})"
)
_UNIT: Final = re.compile(rf"\d\s*(?:{_PER}\s+{_PIECE}|/\s*{_PIECE}|each)(?!{_W})")
_BEFORE_UNIT: Final = re.compile(
    rf"(?<!{_W})(?:{_PER}\s+(?:{_W}+\s+)?{_PIECE}|each|pratyeki|प्रत्येकी)(?!{_W})[^\d]{{0,30}}$"
)
_NOT_MONEY: Final = re.compile(
    rf"\s*(?:am|pm|a\.m|p\.m|o'?clock|baje\w*|vajta\w*|वाजता|बजे|%|per ?cent|percent|takke|"
    rf"टक्के|प्रतिशत|st|nd|rd|th|km|kg|kgs|gm|gms|grams?|ml|ltr|litres?|cm|mm|inch\w*|feet|ft|"
    rf"gsm|pages?|paan\w*|"
    rf"people|persons?|log|lok|members?|guests?|families|years?|yrs?|saal|varsh\w*|minutes?|mins?|"
    rf"hours?|days?|din|divas\w*|weeks?|months?|times?|calls?|points?|"
    rf"पानं|पाने|पन्ने|लोक|लोग|वर्ष{_W}*|साल|मिनिट{_W}*|मिनट|दिवस{_W}*|दिन)(?!{_W})"
)
_LABEL: Final = re.compile(
    rf"(?<!{_W})(?:order|invoice|bill|receipt|ref|reference|otp|pin|pincode|code|no|nos?|number|"
    rf"awb|lr|"
    rf"docket|gstin|room|shop|plot|gate|sector|ward|page|chapter|ticket|txn|utr|id|version|"
    rf"batch|phone|mobile|whatsapp|call|extension|floor|platform|house|नंबर|क्रमांक|पान|फ्लॅट)"
    r"\.?\s*(?:no\.?|number|id|code|is|:|#|-)*\s*$"
)
_RANGE_LEFT: Final = re.compile(r"\d\s*(?:/-)?\s*(?:-|–|—|to|se|te|ते|से)\s*(?:₹|rs\.?)?\s*$")
_RANGE_RIGHT: Final = re.compile(r"\s*(?:-|–|—|to|te|ते)\s*(?:₹|rs\.?)?\s*(?:$|\d)")
_LISTED: Final = re.compile(
    rf"\d\s*(?:{_PIECE}\s*)?(?:or|and|ya|aur|ani|aani|kinva|किंवा|या|और|आणि|&)\s*$"
)
_BARE_CUT: Final = re.compile(r"\s*(?:off|discount|ka discount|ki chhoot|chi sut|ची सूट|की छूट)\b")
_TIMES: Final = re.compile(r"\s*(?:x|×|\*|into|guni?le|gunile|गुणिले)\s*(?:₹|rs\.?)?\s*$")
_EQUALS: Final = re.compile(
    r"\s*(?:=|is|makes|comes to|mhanje|matlab|म्हणजे|मतलब)\s*(?:₹|rs\.?)?\s*$"
)


def _is_count(one: _Number) -> bool:
    if one.money or not one.whole:
        return False
    return bool(_COUNTS.match(one.right)) and not _NO_COUNT.match(one.right)


def _is_unit(one: _Number) -> bool:
    if _is_count(one) or (_NOT_MONEY.match(one.right) and not one.money):
        return False
    ahead = _BEFORE_UNIT.search(one.left)
    if ahead is not None and one.second and not one.left[: ahead.start()].strip(" /-"):
        ahead = None
    return bool(_AFTER_UNIT.match(one.right) or ahead)


def _of(one: _Number, names: _Names) -> bool:
    """So many of the company's own thing, by its own name: "10 lamps"."""
    if one.money or not one.whole or not one.right[:1].isspace():
        return False
    word = next(iter(_tokens(one.right[:60])[:1]), "")
    return names.find(word) is not None


def _pieces_in(text: str, names: _Names) -> set[int]:
    """How many pieces these words speak of."""
    found = _numbers(text, _Piece(0, len(text)), [one.piece for one in _dates(text, 0, len(text))])
    return {
        one.paise // 100
        for one in found
        if (_is_count(one) or _of(one, names)) and 0 < one.paise // 100 < 10**6
    }


def _of_one(left: str, names: _Names) -> bool:
    """ "One lamp is ₹20": the thing's own name stands right before what one of it costs."""
    words = _tokens(left)
    for _ in range(3):
        # "A lamp box is ₹20" is the box's price.
        if words and _plain(words[-1]) and not re.fullmatch(_PIECE, words[-1]):
            if names.find(words[-1]) is not None:
                break
            words.pop()
    at = len(words)
    while at and names.find(words[at - 1]) is not None:
        at -= 1
    return 0 < at < len(words) and words[at - 1] in ("one", "a", "an", "each", "per", "ek", "एक")


def _past_unit(right: str) -> str:
    """What follows an amount, after "per piece"."""
    found = _AFTER_UNIT.match(right)
    return right[found.end() :] if found else right


def _other(one: _Number) -> bool:
    """An advance, a budget, a courier charge: money, but no price of ours."""
    near = " ".join(_pays(one.left).split()[-5:])
    for found in _OTHER.finditer(near):
        if not _WITH.search(near[: found.start()]):
            return True
    rest = _past_unit(one.right)
    after = " ".join(rest.split()[:3])
    found_after = _OTHER.search(after)
    return found_after is not None and not _WITH.search(after[: found_after.start()])


def _reply(said: str, one: _Number) -> bool:
    """A number that stands nearly alone: the answer to "how much?"."""
    if _NOT_MONEY.match(one.right) or _LABEL.search(one.left):
        return False
    return all(_plain(word) for word in _tokens(f"{one.left} {one.right}"))


def rupees(paise: int) -> str:
    """₹1,99,000 or ₹99.50, grouped as India writes it."""
    whole, rest = divmod(paise, 100)
    digits = str(whole)
    head, tail = digits[:-3], digits[-3:]
    groups = [tail]
    while head:
        groups.insert(0, head[-2:])
        head = head[:-2]
    return f"₹{','.join(groups)}{f'.{rest:02d}' if rest else ''}"


# ----- what the words beside an amount say -------------------------------------------------------

# Words between a thing and its price that name nothing: "aapko sirf ₹580 me padega".
_LINKS: Final = re.compile(
    r"becomes?|priced|charg(?:e|ed|ing)|pay(?:ing)?|cheapest|lowest|lower(?:ed)?|reduc(?:e|ed)|"
    r"revised|"
    r"new|current(?:ly)?|regular|normal|standard|actual|approximate(?:ly)?|roughly|straight|"
    r"correct|"
    r"firm|agree[d]?|allow(?:ed)?|able|arrange|manage[d]?|provide|supply|book|month|morning|"
    r"evening|"
    r"festive|festival|season|personal|honestly|actually|basically|simply|everything|comes|working|"
    r"घेतल\S*|available|photos?|picture|fotos?|फोटो|आखिरी|अंतिम|न्यू|akhri|aakhri|aakhiri|incl|including|inclusive|monthly|weekly|yearly|daily|"
    r"instead|rather|good|deal|drops?|falls?|goes|down|jat[aeo]|jaat[aeo]|hu[ae]|ban\w*|"
    r"pramane|प्रमाणे|हुए|हुआ|बन\S*|जात[ेो]|जाता|आता|अब|fakta|its|manager|per|rs|inr|spoke|told|boss|discussed|approved|agreed|"
    r"(?:pad|lag|laga|mil|de|du|dun|kar|ho|ja|jaa|chal|jam|rah|rakh|le|bol|sak|bas|baith|kard|ded|"
    r"padh|as|bh?ar)(?:e?ga|e?gi|e?nge|unga|ungi|oonga|ta|ti|te|to|tay|tey|toy|el|til|nar|en|un|u|"
    r"a|e|i|o|iye|iyega|ein|in|il|la|li|lya|tat|wa|va)+|padel|padto|padta|dijiye|dijiyega|lijiye|"
    r"mil|lag|ho|kar|pad|jam|chal|bol|ghet\w*|thev\w*|rakhen\w*|ghe\w*|ghya|dya|udya|kal|parso|"
    r"ekdam|matra|keval|kewal|poor[aei]|"
    r"sagl[aei]|mhanje|matlab|yaani|yani|seedha|wal[aei]|waal[aei]|aapl[aei]|aaplya|apl[aei]|"
    r"tumchya\w*|aaplyasathi|saa?thi|kha+s|vishesh|madhech|paryant|bilkul|nakk[ei]|bolun|ata|"
    r"kimm?ati\w*|kimtit|bhavat|pratyek\w*|jaast\w*|itk[aei]|itna|itne|matr|kripya|dhanyavaad|"
    r"(?:प\u0921\u093c|पड़|पड|लग|लगव|लाग|लाव|मिल|मिळ|दे|द|दि|दी|कर|हो|हों|जा|जाय|चल|जम|रह|राह|"
    r"रख|ठेव|"
    r"बस|बैठ|ल|ले|घे|घ्या|सक|शक|बोल|सांग)"
    r"(?:ेगा|ेगी|ेंगे|ूंगा|ूँगा|ूंगी|ूँगी|ूगा|एगा|एगी|एंगे|येगा|येगी|गा|गी|गे|ऊंगा|ऊँगा|ऊंगी|"
    r"ऊँगी|ाऊंगा|"
    r"ाऊँगा|ाऊंगी|ेल|तील|ईल|ईन|ीन|ऊ|ऊन|ू|ून|तो|ते|ता|ती|तोय|तेय|णार|ना|ने|नी|ो|ा|ी|े|िए|िये|ीजिए|"
    r"ीजिये|एं|ें|या|ये|त|तात|तं|ंगे|ंगा|ंगी|तले|तली|तला|तल्यास|तलं|ल्यास|ऊया|कर|के)?|"
    r"केवल|मात्र|एकदम|बिल्कुल|बिलकुल|पक्का|नक्की|खास|विशेष|स्पेशल|मतलब|यानी|सीधा|डायरेक्ट|आपल्याला|"
    r"आपणास|तुम्हास|मध्ये|पर्यंत|उद्या|कल|पूरा|पूरी|पूरे|सगळे|सगळ्या|वाली|वाला|इतकी|इतका|इतके|"
    r"इतना|इतनी|"
    r"तुमच्याकरता|करिता|करता|जास्तीत|कमीत|रुपयां\S*|सर्व|सारे|नवीन|नया|नई"
)
# Not much use alone in a product's name.
_EVERYDAY: Final = _words(
    "with your more less best good better only other another each every this that from for "
    "made make "
    "call sale sales sell time today customer client buyer lead over under take give want need"
)
_OURS: Final = _rx(
    r"we|our|ours|now|hum|hamar[aei]|aa?mh[ie]|aa?mch(?:a|i|e|ya)|ab|aata|"
    rf"हम|हमार[ाीे]|आम्ही|आमच{_W}*|अब|आता"
)
# What was, and is over.
_PAST: Final = _rx(
    r"last (?:year|month|week|time|season|diwali|order)(?:'s)?|was|were|used to|had been|"
    r"(?:is|are|now) over|expired|ended|old (?:price|rate|offer|list)|previous(?:ly)?|back then|"
    r"in 20\d\d|pich(?:h)?l[aei]\w*|puran[aei]|jun[aie]|mag(?:chya|cha|chi|il)|gely\w+|"
    r"tha|thi|hot[aie](?!\s+h(?:ai|ain|o)\b)|sampl[aei]|khatam|"
    r"था|थी|थे|(?:होता|होती|होते)(?!\s+(?:है|हैं|हो|आहे))|"
    rf"पिछल{_W}*|पुरान{_W}*|जुन[ाीे]|मागच{_W}*|मागील|गेल्य?ा?|संपल{_W}*|खत्म"
)
# "You pay ₹600 for one": their money, and our price.
_PAYS: Final = re.compile(
    r"(?:\b(?:you|we|i|u)(?:'ll| will| would| can| only| just| have to)*\s+(?:pay|charge)\b)"
)


def _pays(text: str) -> str:
    return _PAYS.sub(" ", text)


_UNIT_WORDS: Final[Mapping[str, str]] = {
    "kg": r"kgs?|kilos?|kilograms?|kilo(?:cha|la|che)|किलो(?:ला|चा|चे|ची|मागे)?",
    "gram": r"grams?|gms?|ग्रॅम|ग्राम",
    "litre": r"lit(?:re|er)s?|ltrs?|लिटर|लीटर",
    "dozen": r"dozens?|darjan|डझन|दर्जन",
    "metre": r"met(?:re|er)s?|मीटर",
    "foot": r"feet|foot|ft|sq\.? ?f(?:ee|oo)?t|square f(?:ee|oo)t|"
    r"(?:(?:स्क्वेयर|स्क्वेअर|वर्ग|चौरस) )?(?:फूट|फुट|फ़ुट)",
    "month": rf"months?|mahin\w*|महिन{_W}*|महीन{_W}*",
    "week": rf"weeks?|haft\w*|athavd\w*|हफ्त{_W}*|आठवड{_W}*",
    "day": rf"days?|din|divas\w*|दिन|दिवस{_W}*",
    "year": rf"years?|yrs?|saal|varsh\w*|साल|वर्ष{_W}*",
    "hour": rf"hours?|hrs?|ghant\w*|taas\w*|घंट{_W}*|तास{_W}*",
    "person": rf"persons?|people|heads?|vyakt\w*|व्यक्त{_W}*|students?|members?|guests?",
    "carton": r"cartons?|crates?|bundles?|rolls?|sheets?|bags?|sacks?|tins?|bottles?",
    "plate": r"plates?|thali|थाळी|थाली|प्लेट",
    "visit": r"visits?|trips?|sessions?|class(?:es)?|seats?|rooms?|windows?|nights?",
    "parcel": r"parcels?|parsal|पार्सल|orders?|consignments?",
    "ton": r"tons?|tonnes?|quintals?|क्विंटल|टन",
}
_UNITS: Final = (
    "(?:" + "|".join(f"(?P<{name}>{words})" for name, words in _UNIT_WORDS.items()) + ")"
)
_PER_OTHER: Final = re.compile(
    rf"\s*(?:/-)?\s*(?:per|an?|/|each|every|har|prati|pratyek|ka ek|la ek|प्रति|प्रत्येक|हर|एक)?\s*"
    rf"{_UNITS}(?!{_W})"
)
_ANY_UNIT: Final = re.compile(
    rf"(?<!{_W}){_UNITS}(?!{_W})|(?<=\d){_UNITS.replace('?P<', '?P<n_')}(?!{_W})"
)
_PRICED_BY: Final = re.compile(
    rf"(?:(?<!{_W})(?:per|one|an?|each|every|for one|प्रति|एक|प्रत्येक)\s+(?:{_W}+\s+)?|"
    rf"\d\s*/\s*){_UNITS}(?!{_W})"
)


def _units_in(asked: str, text: str) -> Iterator[str]:
    """What an answer counts by: "980 rupees per kg", "1,800 per person per month"."""
    if not (_PRICE.search(asked) or _PRICE.search(text)) and not re.search(
        r"₹|\brs\b|rupee|रुप", text
    ):
        return
    for found in _PRICED_BY.finditer(text):
        yield str(found.lastgroup)


# "13500 mahina hai", "450 an hour": so many rupees for one, never so many months.
_BY_TIME: Final = re.compile(
    rf"(?<![\d.,])(\d{{1,3}}(?:,\d{{2,3}})+|\d{{3,6}})(\s*(?:/-)?\s*)"
    rf"(?:mahina|mahinyala|month|monthly|hour|ghanta|महिना|महिन्याला|महीना|तास|घंटा)(?!{_W})"
)


def _by_unit(text: str, units: frozenset[str]) -> str:
    """The words the company counts by, as one piece each, letter for letter."""
    if not units:
        return text

    def one(found: re.Match[str]) -> str:
        name = str(found.lastgroup).removeprefix("n_")
        return _KNOWN_UNIT * len(found.group()) if name in units else found.group()

    if units & {"month", "hour"}:
        # A slash says that it is the price of one, and the text stays as long as it was.
        text = _BY_TIME.sub(
            lambda found: (
                found[0]
                if not found[2] or "/" in found[2]
                else f"{found[1]}/{found[0][len(found[1]) + 1 :]}"
            ),
            text,
        )
    return _ANY_UNIT.sub(one, text)


# "Half a kg", "500 gm": a part of the piece the price is for.
_HALF: Final = _rx(
    r"half|aadh[aei]|ardh[aei]|quarter|pav|paav|pavshe\w*|\d+ ?(?:gm|gms|grams?|g|ml)|"
    r"आध[ाेी]|अर्ध[ाेी]|पाव|पावशेर|\d+ ?(?:ग्रॅम|ग्राम|ग्रा)"
)
# "₹150 more": not what it costs.
# "Courier extra": it is not in the sum.
_NOT_IN_IT: Final = re.compile(
    rf"(?<!{_W})(?:couriers?|delivery|shipping|transport|gst|tax|printing|fitting|कुरिअर|कुरियर|"
    rf"कूरियर|डिलिव्हरी|डिलीवरी|जीएसटी)\s+(?:is\s+|charges?\s+|will be\s+)*(?:extra|separate|"
    rf"additional|alag|vegl\w*|अलग|वेगळ{_W}*|एक्स्ट्रा|अतिरिक्त)(?!{_W})"
)
_MORE: Final = re.compile(
    r"\s*(?:only\s+)?(?:more|extra|additional|alag|vegl\w*|separate\w*|jast\w*|jyada|zyada|"
    rf"अलग|वेगळ{_W}*|जास्त|ज्यादा|ज़्यादा|ज़्यादा|एक्स्ट्रा|अतिरिक्त)(?!{_W})"
)
_FOR_WHAT: Final = re.compile(
    rf"\s*(?:(?:for|of|on|ka|ki|ke|wala|wali|wale|cha|chi|che|का|की|के|वाला|वाली|चा|ची|चे)\s+)"
    rf"((?:{_W}+\s*){{1,3}})"
)
# "the cover of a lamp", "fitting for the lamp".
_PART_OF: Final = re.compile(
    rf"({_W}+)\s+(?:of|for|from|on|inside|to)\s+(?:(?:the|an?|one|your|our|each|every|this|that|"
    rf"all|\d+)"
    r"\s+)*$"
)
_IS: Final = r"(?:hai|hain|he|ahe|aahe|ahet|aahet|है|हैं|आहे|आहेत)"
_NUMBER_OVER: Final = re.compile(
    rf"\s*(?:$|[,.!?)/;\n]|(?:{_RUPEES}|{_PIECE}|{_PER}|{_OF_IT}|{_IS}|{_GIVE}|only|final|fix|"
    rf"for|sir|ji|madam|bas|net)(?!{_W}))"
)
_TO_YOU: Final = (
    r"(?:(?:aapko|apko|tumhala|tumhaala|aaplyala|sir|madam|ji|hi|ek|bhi|only|sirf|fakt|"
    r"आपको|तुम्हाला|आपल्याला|सर|जी|ही|एक|भी|सिर्फ|फक्त)\s+){0,3}"
)
# "180 me de dunga", "450 ka hai", "४०० ला देतो": money, by what stands behind it.
_COSTS_RIGHT: Final = re.compile(
    rf"\s*(?:(?:me|mein|main|mai|madhe|madhye|madhech|में|मे|मध्ये|मधे)\s+{_TO_YOU}{_GIVE}|"
    rf"(?:ka|ki|ko|ne|cha|chi|la|laa|lach|का|की|को|ने|चा|ची|ला|लाच)\s+{_TO_YOU}"
    rf"(?:{_PIECE}\s+)?(?:{_IS}|{_GIVE}|(?:ek|एक)(?!{_W})))(?!{_W})"
)
_UNIT_LEFT: Final = re.compile(rf"{_KNOWN_UNIT}\s*$")
_VERB_RIGHT: Final = re.compile(rf"\s*{_TO_YOU}{_GIVE}(?!{_W})")
_FOR_ONE: Final = re.compile(
    r"\s*for\s+(?:one|an?|each|\d+\s+(?:months?|weeks?|days?|hours?))(?!\w)"
)
_IT_COSTS: Final = re.compile(
    r"(?<!\w)(?:is|are|will be|would be|costs?)(?:\s+available)?(?:\s+\w+){0,2}?"
    r"(?:\s+(?:for|at))?\s*(?:only|just)?\s*$"
)
_STOPS_RIGHT: Final = re.compile(
    rf"\s*(?:$|[,.!)&]|(?:only|for you|and|aur|ani|aani|और|आणि|sir|ji|madam|final|fix\w*|net|now|"
    rf"today|total|in all|{_IS})(?!{_W}))"
)
_OF_MANY: Final = re.compile(
    rf"\d\s*(?:{_W}+\s+){{0,3}}?(?:(?:ka|ke|ki|che|cha|chi|ke liye|sathi|का|के|की|चे|चा|ची|साठी|"
    rf"के लिए|"
    rf"are|is|comes? to|will be|would be|at|totall?y?|ekoo?n|kul|एकूण|कुल|टोटल)\s*|\s*[=@]\s*)$"
    rf"|(?:{_PIECE}|{_W}*(?:चे|च्या|che|chya))\s+(?:{_W}+\s+)?(?:totall?y?|ekoo?n|kul|एकूण|कुल|"
    rf"टोटल)\s*$"
)
# "The rate is 180", "each copy costs 180", "per copy 189.50".
_PRICE_LEFT: Final = re.compile(
    rf"(?<!{_W})(?:prices?|priced|rates?|costs?|costing|fees?|phee|फी|फीस|शुल्क|daam|dam|bhaa?v|"
    rf"kimm?at|keemat|mrp|"
    rf"कीमत|किंमत|किमत|क़ीमत|क़ीमत|दाम|भाव|दर|रेट|{_PER}\s+(?:{_W}+\s+)?{_PIECE})"
    rf"(?:\s+(?:is|are|costs?|will|would|be|stays?|remains?|comes?|to|only|just|now|sir|madam|ji|"
    rf"at|"
    rf"of|the|an?|one|per|each|you|ka|ki|ke|cha|chi|hai|ahe|aahe|aapko|tumhala|sirf|fakt|"
    rf"है|आहे|का|की|के|चा|ची|आपको|तुम्हाला|फक्त|सिर्फ|{_PIECE})(?!{_W})|\s+for\s+(?:you|"
    rf"one)(?!{_W})){{0,5}}"
    rf"\s*[:=@\-–]?\s*$"
)
# "I can give it for 180", "25 copies @ 189", "done at 190".
_FOR_LEFT: Final = re.compile(
    rf"(?<!{_W})(?:give|offer|sell|do|make|have|get|let|close|settle|done|deal|manage|finali[sz]e)"
    rf"(?!{_W})[^\d]{{0,40}}(?:\s(?:it|them|one|each|this|that|{_PIECE})\s+(?:to you\s+)?for|"
    rf"\sat|@)"
    rf"\s*(?:only|just)?\s*$|\d\s*(?:{_W}+\.?\s+){{0,3}}?(?:@|at)\s*$"
)
_IS_LEFT: Final = re.compile(
    rf"(?:(?<!{_W})(?:is|costs?|just|only|at|ka|ki|का|की|ची|चा|chi|cha)|[=@])\s*$"
)
# "Jute bag 240 ka aur ...", "कॉपर बॉटल 610 ने".
_KA_RIGHT: Final = re.compile(
    rf"\s*(?:ka|ki|la|ne|का|की|ला|ने)\s*(?:$|[,.!&]|(?:and|aur|ani|aani|और|आणि)(?!{_W}))"
)
# They say it is too much, or ask for less: the next number is a price.
_BARGAINS: Final = _rx(
    r"kam|kami|discount|less|lower|reduce|cheaper|cheap|costly|expensive|best|last price|final|"
    r"jast|"
    r"mahag\w*|mehen?ga|mehngi|zyada|jyada|sell(?:s|ing)? at|budget|negotia\w*|bargain\w*|offer|"
    r"कम|कमी|महाग|महंगा|महँगा|जास्त|ज़्यादा|ज़्यादा|ज्यादा|सवलत|छूट|सूट|डिस्काउंट|फाइनल|शेवटच[ाीे]"
)
_IT_IS: Final = re.compile(
    rf"(?:^|(?<!{_W}))(?:it|this|that|they|these|one|its|it's|ye|yeh|hi|he|हे|ही|यह|ये)\s*"
    rf"(?:(?:is|are|costs?|will|would|be|comes?|to|at|just|only|for|you)\s+){{0,4}}$"
)
# "महीने के 2000 रुपये", "box ka ₹450": of one, where no number says otherwise.
_PIECE_KA: Final = re.compile(rf"{_PIECE}\s+(?:ka|ke|ki|cha|chi|che|का|के|की|चा|ची|चे)\s*$")
# For more than one, though nobody wrote how many.
_SEVERAL: Final = _rx(
    r"both|dono|donhi|dogh\w*|couple|together|two|three|four|family|wife|husband|friends?|milun|"
    r"milake|"
    rf"दोनों|दोन्ह{_W}*|दोघ{_W}*|मिळून|मिलाकर|कुटुंब|परिवार|जोडी|जोड़ी|जोड़ी"
)
_MINE_EACH: Final = re.compile(rf"\s*(?:ला|la)\s*(?:$|(?:ek|एक)(?!{_W}))")
_FROM_LEFT: Final = re.compile(
    rf"(?<!{_W})(?:from|above|over|beyond|up ?to|till|until|under|below|less than|more than|"
    rf"at least|"
    rf"minimum|min|maximum|max|kam se kam|kiman|between|after|first|another|crosses|reach|"
    rf"किमान|कम से कम)\s*(?:of|is|the|order|qty|quantity)?\s*$"
)
_FROM_RIGHT: Final = re.compile(
    rf"\s*(?:{_W}+\s+){{0,3}}?(?:\+|plus(?!{_W})|(?:and|or|&)\s+(?:above|more|up|over)|onwards?|"
    rf"upwards?|"
    rf"and up|se (?:upar|uper|zyada|jyada|jada|adhik|le)|ke upar|ke baad|pasun|paasun|peksha|"
    rf"chya (?:var|pudhe)|tak(?!{_W})|paryant|minimum|min(?!{_W})|more(?!{_W})|less than|"
    rf"पासून|से (?:ऊपर|ज़्यादा|ज़्यादा|ज्यादा|अधिक|लेकर)|के ऊपर|पेक्षा|च्या (?:वर|पुढे)|तक|"
    rf"पर्यंत|अधिक)"
    rf"|\s*(?:\+|{_W}*(?:पासून|पर्यंत|पेक्षा|च्या पुढे|च्या वर))"
)
_OR_NEXT: Final = re.compile(r"\s*(?:or|ya|kinva|ki|की|या|किंवा|कि|/|-|–)\s*\d")
# They speak of how many, not of how much.
_QUANTITY: Final = _rx(
    r"how many|quantity|qty|minimum|min|at least|need(?:s|ed)?|want(?:s|ed)?|require[sd]?|"
    r"chahiye\w*|"
    r"chahie|pahije\w*|hav[ei]t|havy?at|kiti|kitn[ei] (?:piece|pcs|box|chahiye|log|nag)\w*|"
    r"kam se kam|kiman|"
    r"guests?|people|stock|left|noted|then|"
    rf"किती|कितने (?:चाहिए|पीस|लोग|बॉक्स|डिब्बे)|कम से कम|किमान|चाहिए|चाहिये|पाहिजे{_W}*|"
    rf"हव[ेा]{_W}*|हव्या{_W}*"
)
_QUANTITY_RIGHT: Final = re.compile(
    r"\s*(?:\+|(?:se|pasun|ke liye|sathi|pe|par|me bhi|mein bhi|tak|more|ready|bhej\w*|"
    r"pathav\w*|ordered?|orders?|confirmed?|of|से|पासून|के लिए|साठी|पर|तक|भेज\S*|पाठव\S*)(?!\w))"
)
# "5% off on the courier", "20% less sugar", "10% advance".
_NOT_THE_PRICE: Final = _rx(
    r"couriers?|delivery|shipping|gst|tax|advance|sugar|salt|water|electricity|bill|fitting|"
    r"transport|making|charges|cashback|commission|साखर|वीज|कुरिअर|जीएसटी|बिजली|पानी|चीनी"
)
# "100 ka 21000": so many, and what they cost.
_MANY_COST: Final = re.compile(
    rf"\s*(?:ka|ke|ki|che|cha|chi|का|के|की|चे|चा|ची)\s+(?:(?:total|kul|ekun|कुल|"
    rf"एकूण)\s+)?(?:{_CURRENCY}\s*)?\d{{3}}"
)
_WHOLE_ANSWER: Final = re.compile(
    rf"(?:(?:sir|ji|madam|its|it's|it is|is|just|only|sirf|fakt|फक्त|सिर्फ|price|rate|each|"
    rf"per {_PIECE}|"
    rf"एक|ek|{_PIECE})\W+){{0,4}}(?:{_NUMBER})(?:\s*(?:hazaa?r|hajaa?r|k|thousand|lakh))?"
    rf"(?:\W*(?:/-|only|rs|sir|ji|madam|each|per {_PIECE}|{_IS}|final|fix\w*|net))*\W*"
)
_ASKED_PRICE: Final = _rx(
    r"how much|kitn[aei] (?:ka|ki|ke|padega|padegi|lagega|hai|hoga|me|mein|paisa|paise|rupaye|"
    r"rupees)|"
    r"kitne$|kitna|kiti (?:la|paise|rupaye|padel|hoil)|kitila|kevdhyala|"
    r"prices?|pricing|rates?|costs?|charges?|bhaa?v|daam|kimm?at|keemat|quotation|quote|"
    r"कितने (?:का|की|के|में|रुपये|रुपए|पैसे)|कितना|कितीला|किती (?:ला|रुपये|पैसे|पडेल|होईल)|"
    r"केवढ्याला|"
    r"कीमत|किंमत|किमत|क़ीमत|क़ीमत|दाम|भाव|दर|रेट|प्राइस"
)


# ----- the check --------------------------------------------------------------------------------


@dataclass(slots=True)
class _Reading:
    """One text on its way through the check."""

    raw: str
    low: str
    #: The same, letter for letter, with the company's own units as pieces.
    money: str
    known: Known
    asked: str
    #: How many pieces the talk was last about, before this text.
    pieces: int | None
    marks: list[Mark] = field(default_factory=list)
    #: What the row before was about: a product's name over its price.
    heading: tuple[tuple[Price, ...], bool] | None = None
    #: The last thing named, here or in the customer's question.
    near: tuple[Price, ...] = ()
    #: The sums said so far, for the grand total under them.
    sums: list[int] = field(default_factory=list)
    #: Whether the customer just asked what it costs.
    priced: bool = False
    bargains: bool = False
    amounts: int = 0
    #: The numbers of this text and the question before it, once they are needed.
    counts: tuple[int, ...] | None = None
    said_amounts: tuple[int, ...] = ()
    #: The rupees of this text alone, one said twice as two.
    parts: tuple[int, ...] = ()
    today: date | None = None
    #: The question in small letters, without the sizes that are part of a name.
    asks: str = ""
    #: Where a thing is named with its size: from, to, the size.
    sizes: tuple[tuple[int, int, str], ...] = ()

    def said(self, piece: _Piece) -> str:
        return self.raw[piece.start : piece.end].strip(" ,;:-–—\n\t")

    def mark(
        self,
        kind: Kind,
        state: State,
        piece: _Piece,
        sources: Iterable[Source] = (),
        should: str = "",
    ) -> None:
        self.marks.append(
            Mark(kind, state, self.said(piece), tuple(dict.fromkeys(sources))[:3], should)
        )


class _Mention(NamedTuple):
    """A thing of ours, called by its name."""

    start: int
    end: int
    prices: tuple[Price, ...]
    #: All the words of its name are there: "trial thali" may not be the thali plan.
    whole: bool = True


def _rest_of_name(known: Known, group: Sequence[str], word: str) -> str | None:
    """ "एरेका पाम" after the first word of "Areca Palm": it begins and ends the same."""
    if word < "\u0900" or _plain(word):
        return None
    bones = _whole_bones(word)
    for price in known.prices:
        if len(bones) < 2 or not set(group) < price.names:
            continue
        for name in price.names - set(group):
            other = _bones(name)
            if name < "\u0900" and other[:1] == bones[:1] and other[-1:] == bones[-1:]:
                return name
    return None


_BETWEEN: Final = re.compile(r"[ \-()]*")
_SO_MUCH: Final = re.compile(
    rf"(?:₹\s*)?(?:{_NUMBER})\s*(?:{_RUPEES})?\s*(?P<for>(?:for|per|/)\s*)$"
)
_HOLDS: Final = re.compile(
    r"(?:the|of|our|an?|is|are|at|costs?|only|hai|ahe|है|आहे|ka|ke|ki|cha|chi|che|wal[aei]|"
    r"waal[aei]|bottles?|cans?|jars?|tins?|bags?|dabb?[ae]|का|के|की|चा|ची|चे|वाल[ाीे]|बाटली|डबा|डब्बा)"
)


def _own_sizes(known: Known, text: str) -> tuple[str, tuple[tuple[int, int, str], ...]]:
    """The text without the sizes that are part of a name ("Goda masala 500 g"), letter for
    letter as long, and where the things so named stand. Any other size stays."""
    if not known.sized:
        return text, ()
    out: list[tuple[int, int, str]] = []
    gone: list[tuple[int, int]] = []
    words = [(found.start(), found.end(), found.group()) for found in _TOKEN.finditer(text)]
    for size in islice(sizes(text), MOST_AMOUNTS):
        having = [price.names for price in known.prices if size.key in price.sizes]
        if not having:
            continue
        ahead = [word for word in words if word[1] <= size.start][:-9:-1]
        behind = [word for word in words if word[0] >= size.end][:8]
        rows = [(ahead, size.start, size.start), (behind, size.end, size.start)]
        amount = _SO_MUCH.search(text, max(0, size.start - 24), size.start)
        if amount is not None:
            # "Mustard oil ₹230 for 1 litre": the name stands before the price.
            before = [word for word in ahead if word[1] <= amount.start()]
            rows.append((before, amount.start(), amount.start("for")))
        for row, at, begins in rows:
            group: set[str] = set()
            first, last = size.start, size.end
            for begin, end, word in row:
                between = text[end:at] if end <= at else text[at:begin]
                if not _BETWEEN.fullmatch(between):
                    break
                name = known.names.find(word)
                if name is not None and any({*group, name} <= names for names in having):
                    group.add(name)
                    first, last = min(first, begin), max(last, end)
                elif (
                    name is not None
                    or group
                    or not (_HOLDS.fullmatch(word) or re.fullmatch(_PIECE, word))
                ):
                    break
                at = begin if end <= at else end
            if group:
                out.append((first, last, size.key))
                gone.append((begins, size.end))
                break
    text = _blank(text, gone)
    for start, end in gone:
        # "(500 g)"
        if text[:start].endswith("(") and text[end : end + 1] == ")":
            text = _blank(text, [(start - 1, end + 1)])
    return text, tuple(out)


def _mentions(
    known: Known,
    text: str,
    start: int,
    end: int,
    named: Sequence[tuple[int, int, str]] = (),
) -> list[_Mention]:
    """Every thing of ours these words name, in order. Words that could be two things are both,
    unless its size (``named``) tells which one it is."""
    out: list[_Mention] = []
    group: list[str] = []
    first = last = start

    def close() -> None:
        if not group:
            return
        words = frozenset(group)
        scored = [(len(price.names & words), price) for price in known.prices]
        best = max((score for score, _ in scored), default=0)
        if best:
            own = {size for begin, over, size in named if begin < last and first < over}
            alike = tuple(price for score, price in scored if score == best)
            out.append(
                _Mention(
                    first,
                    last,
                    tuple(price for price in alike if price.sizes & own) or alike,
                    any(score == best == len(price.names) for score, price in scored),
                )
            )
        group.clear()

    for found in _TOKEN.finditer(text, start, end):
        word = known.names.find(found.group())
        if word is None and group and text[last : found.start()].strip(" -") == "":
            word = _rest_of_name(known, group, found.group())
        if word is None:
            if not (group and re.fullmatch(_PIECE, found.group())):
                close()
            continue
        if group and (
            word in group
            or not text[last : found.start()].strip(" -").isalpha()
            and text[last : found.start()].strip(" -")
            or not any({*group, word} <= price.names for price in known.prices)
        ):
            close()
        if not group:
            first = found.start()
        group.append(word)
        last = found.end()
    close()
    return out


def _strange(reading: _Reading, word: str) -> bool:
    """A word that may name something we don't know."""
    word = word.strip("'")
    return (
        not _plain(word)
        and reading.known.names.find(word) is None
        and word not in reading.known.people
        and not _LINKS.fullmatch(word)
        and not _PRICE.fullmatch(word)
        and not _TOTAL.fullmatch(word)
        and not _CUT.fullmatch(word)
    )


def _tail(word: str) -> str:
    """A Marathi or Hindi noun without its ending: "डायरीची" is the diary's."""
    return re.sub(r"(?:ची|चा|चे|च्या|ला|त|साठी|cha|chi|che|chya|la)$", "", word)


def _special(known: Known, pieces: int | None, price: Price) -> frozenset[int]:
    """What the founder allowed for this lead, for this very thing and so many of it."""
    return frozenset(
        one.each
        for one in known.specials
        if (pieces is not None and pieces >= one.pieces or pieces is None and one.pieces <= 1)
        and _is_for(one, price, known)
    )


def _is_for(special: Special, price: Price, known: Known) -> bool:
    if not special.product:
        # Asked for when there was one thing to sell.
        return known.products <= 1
    if price.source.key == special.product:
        return True
    if price.source.key.startswith("product:"):
        return False
    # An answer about the very product: named like it, and like no other.
    own = next((one.names for one in known.prices if one.source.key == special.product), None)
    if own is None:
        return False
    return price.names == own or (not price.names and known.products == 1)


@dataclass(slots=True)
class _Amount:
    """One amount of a clause, with what it is about."""

    one: _Number
    #: The price of one, by its own words.
    unit: bool
    total: bool
    candidates: tuple[Price, ...]
    #: The thing is named right beside it.
    direct: bool
    pieces: int | None
    #: "from 100 on": how many it begins with, not how many they buy.
    start: bool
    sure: bool
    #: Printing, courier or fitting is spoken of beside it.
    added: bool = False
    #: Its whole name is there.
    whole: bool = True


def _threshold(text: str, one: _Number, start: int, end: int) -> bool:
    return bool(
        _FROM_LEFT.search(text[start : one.start]) or _FROM_RIGHT.match(text[one.end : end])
    )


_PLUS: Final = re.compile(
    rf"(?P<parts>(?:{_CURRENCY}\s*)?\d[\d,]*(?:\s*\+\s*(?:{_CURRENCY}\s*)?\d[\d,]*)+)\s*="
    rf"\s*(?:{_CURRENCY}\s*)?(?P<sum>\d[\d,]*)"
)


def _adds_up(reading: _Reading, piece: _Piece, value: int) -> bool:
    """ "₹180 + ₹320 = ₹500": right prices, and the sum of them."""
    for found in _PLUS.finditer(reading.money, piece.start, piece.end):
        parts = [int(one.replace(",", "")) for one in re.findall(r"\d[\d,]*", found["parts"])]
        whole = int(found["sum"].replace(",", ""))
        known = frozenset().union(*(price.ones(None) for price in reading.known.prices))
        if whole * 100 == value == sum(parts) * 100 and all(one * 100 in known for one in parts):
            return True
    return False


def _said_too(reading: _Reading, each: int) -> bool:
    """Whether the price of one, that this sum is made of, is approved for something else."""
    return any(each in price.ones(None) for price in reading.known.prices)


def _named_amount(known: Known, value: int) -> bool:
    return value in known.named or any(
        value in price.ones(None) and (not price.stepped) for price in known.prices
    )


_TWO_COUNTS: Final = re.compile(
    rf"\d+\s+{_W}+(?:\s+{_W}+)?\s*(?:and|aur|ani|aani|or|with|और|आणि|व|\+|&|,)\s*\d+\s+{_W}"
)


def _two_things(reading: _Reading) -> bool:
    asked = reading.asks
    if _TWO_COUNTS.search(asked):
        return True
    found = _mentions(reading.known, asked, 0, len(asked))
    return len({mention.prices for mention in found}) > 1


_IN_IT: Final = re.compile(r"\d\s*\+\s*(?:₹|rs\.?)?\s*\d")


_LESS: Final = re.compile(
    r"\d\s*[-–−]\s*(?:₹|rs\.?)?\s*\d|(?<!\w)(?:less|minus|balance|baa?ki|remaining|rest|कम|वजा|बाकी|"
    r"शिल्लक|उरलेल\w*)(?!\w)"
)


def _explained(reading: _Reading, value: int, prices: Sequence[Price]) -> bool:
    """Whether an amount follows from approved ones: so many of it, with the printing or the
    courier, or the sum of amounts said before it. Then nobody is stopped for it."""
    known = reading.known
    if reading.counts is None:
        said = [
            *_numbers(reading.money, _Piece(0, len(reading.money)), ()),
            *_numbers(asked := reading.asks, _Piece(0, len(asked)), ()),
        ][:24]
        reading.counts = tuple(
            dict.fromkeys(one.paise // 100 for one in said if one.whole and 0 < one.paise <= 10**7)
        )
        reading.said_amounts = tuple(dict.fromkeys(one.paise for one in said if one.paise >= 1000))
        here = _numbers(reading.money, _Piece(0, len(reading.money)), ())
        reading.parts = tuple(one.paise for one in here if one.money)[:8]
    others = [one for one in reading.said_amounts if one < value][:10]
    sums = {0: 0}
    for one in others:
        for had, many in list(sums.items()):
            if many < 4 and had + one <= value:
                sums.setdefault(had + one, many + 1)
    if sums.get(value, 0) > 1:
        return True
    if _LESS.search(reading.low) and any(
        one - value in reading.said_amounts
        for one in reading.said_amounts
        if one > value and one != 2 * value
    ):
        # "13,800 - 1,900 = 11,900".
        return True
    # "₹2,000 now, ₹4,000 next month": the parts of one price.
    others_too = list(reading.parts)
    if value in others_too:
        others_too.remove(value)
        whole = {one for price in prices for one in price.ones(None)}
        if any(
            value + sum(part) in whole
            for many in (1, 2, 3)
            for part in combinations(others_too, many)
        ):
            return True
    more = set(known.named) | {
        one for price in known.prices if not price.stepped for one in price.ones(None)
    }
    added = bool(
        _IN_IT.search(reading.money)
        or _ADDED.search(reading.low)
        or _EXTRAS.search(reading.low)
        or _ADDED.search(reading.asks)
        or _EXTRAS.search(reading.asks)
    )
    for count in (1, *reading.counts):
        for price in prices:
            for single in price.ones(count):
                rest = value - single * count
                if rest == 0 and count > 1:
                    return True
                if (
                    added
                    and rest > 0
                    and (rest in more or (rest % count == 0 and rest // count in more))
                ):
                    return True
    return False


def _hold(reading: _Reading, piece: _Piece, at: _Amount) -> None:
    """Holds one amount against the approved prices and writes the mark."""
    known, value, pieces = reading.known, at.one.paise, at.pieces
    candidates = at.candidates
    sources = [price.source for price in candidates]
    singles = frozenset().union(*(price.ones(pieces) for price in candidates))
    allowed = singles.union(*(_special(known, pieces, price) for price in candidates))
    each = f"{' or '.join(rupees(price) for price in sorted(singles)[:3])} each"
    right, sums = "", frozenset[int]()
    if pieces is not None:
        sums = frozenset(price * pieces for price in allowed)
        right = " or ".join(
            f"{pieces:,} × {rupees(price)} = {rupees(price * pieces)}"
            for price in sorted(singles)[:2]
        )
    stated = frozenset().union(*(price.totals for price in candidates))
    if _adds_up(reading, piece, value):
        return reading.mark("total", "right", piece, sources)
    if value in allowed:
        return reading.mark("price", "right", piece, sources, each)
    if value in sums or (value in stated and not at.unit) or value * 2 in sums:
        reading.sums.append(value)
        return reading.mark("total", "right", piece, sources, right or each)
    if at.total and value == sum(reading.sums):
        return reading.mark("total", "right", piece, sources)
    any_tier = frozenset().union(*(price.ones(None) for price in candidates))
    if value in any_tier and (at.start or not (at.unit or at.direct)):
        # The price from another number on: said, and not of these.
        return reading.mark("price", "right", piece, sources, each)
    if not at.direct and any(value in price.ones(None) for price in known.prices):
        # Right for another thing of ours, and which one was meant is not said.
        return reading.mark("price", "unsure", piece, sources)
    if (
        not at.direct
        and pieces
        and value % pieces == 0
        and (value // pieces in known.named or _said_too(reading, value // pieces))
    ):
        # "₹25 a piece, for 60 pieces ₹1,500": the printing, asked just now.
        return reading.mark("total", "unsure", piece, sources)
    if not at.direct and at.total and _two_things(reading):
        # "10 bottles and 10 boxes?" "Together ₹15,400."
        return reading.mark("total", "unsure", piece, sources)
    if (value in known.named and not (at.direct and at.whole)) or (
        at.added and any(_named_amount(known, value - single) for single in any_tier)
    ):
        # The printing, or the thing with the printing.
        return reading.mark("price", "unsure", piece, sources)
    if (
        not at.direct
        and pieces is None
        and any(value > single and value % single == 0 for single in any_tier)
        and (
            known.units
            or reading.pieces is not None
            or _SEVERAL.search(reading.low)
            or _SEVERAL.search(reading.asks)
        )
    ):
        # "3,600 a month for both".
        return reading.mark("total", "unsure", piece, sources)
    if not at.sure:
        kind: Kind = "total" if at.total and not at.unit else "price"
        return reading.mark(kind, "unsure", piece, sources)
    if _explained(reading, value, candidates):
        return reading.mark("total", "unsure", piece, sources)
    top = max(singles)
    if not at.unit:
        if value * 4 < min(singles) and not at.direct:
            return reading.mark("price", "unsure", piece, sources)
        if pieces is not None and not at.start:
            nearest = min(sums, key=lambda one: abs(one - value))
            if at.total or abs(value - nearest) < abs(value - top):
                return reading.mark("total", "wrong", piece, sources, right)
        elif (
            at.total
            or value > 4 * top
            or any(value > price and value % price == 0 for price in any_tier | allowed)
        ):
            # "The price will be ₹9,950": of how many, nobody said.
            return reading.mark("total", "unsure", piece, sources)
    reading.mark("price", "wrong", piece, sources, each)


def _labelled(known: Known, one: _Number, left: str) -> bool:
    """ "Order no 180", "room 450": a number that only names something."""
    found = _LABEL.search(left)
    if found is None or _is_unit(one):
        return False
    # "The Spoken English Batch is 5000": there the word is the thing's own name.
    word = next(iter(_tokens(found.group())), "")
    return known.names.find(word) is None or not left.rstrip().endswith((" is", ":", "="))


def _states_money(reading: _Reading, clause: _Piece, one: _Number, named: bool) -> bool:
    """Whether a number without a rupee sign can only be money here. "180 each", "the rate is
    180", "180 ka hai", "I can give it for 180": yes. "How many, 100 or 200?", "Ok, 100
    then.": no. Alone it is money only as the whole answer to "how much?"."""
    text = reading.money
    left, right = text[clause.start : one.start], text[one.end : clause.end]
    if _NOT_MONEY.match(right) or _FROM_RIGHT.match(right):
        return False
    if _labelled(reading.known, one, left):
        return False
    if _FROM_LEFT.search(left) or _LISTED.search(left) or _OR_NEXT.match(right):
        return False
    if _AFTER_UNIT.match(right) or _COSTS_RIGHT.match(right):
        return True
    if _QUANTITY.search(text[clause.start : clause.end]) or _QUANTITY_RIGHT.match(right):
        return False
    if _PRICE_LEFT.search(left) or _FOR_LEFT.search(left):
        return True
    if named and (
        (_UNIT_LEFT.search(left) and _VERB_RIGHT.match(right))
        or (_IS_LEFT.search(left) and _STOPS_RIGHT.match(right))
        or _KA_RIGHT.match(right)
        or (_IT_COSTS.search(left) and (_FOR_ONE.match(right) or re.match(r"\s*only(?!\w)", right)))
        or (
            (reading.priced or reading.bargains)
            and (_STOPS_RIGHT.match(right) or _VERB_RIGHT.match(right))
        )
    ):
        return True
    if _OF_MANY.search(left) and (_VERB_RIGHT.match(right) or _STOPS_RIGHT.match(right)):
        return True
    return reading.priced and _WHOLE_ANSWER.fullmatch(text.strip()) is not None


# "for one brass diya", "for a box".
_FOR_THE: Final = re.compile(
    rf"\s*(?:rs\.?\s*)?for\s+(?:(?:an?|one|each|every|the|per|our|this|that|1)\s+)+{_W}"
)
_FOR_MANY: Final = re.compile(
    r"\s*(?:rs\.?\s*)?for\s+(?:all\s+|the\s+)?\d+(?!\s*(?:days?|months?|years?))"
)
# "It is 175 for one, how many shall I send?": the question is only the last part.
_ASKS_NEXT: Final = re.compile(
    rf"[,;\s\-–]+(?:kitn[aei]|kiti|how many|how much|kab|kadhi|shall|should|when|kahan|"
    rf"कितन[ाेी]|किती|कब|कधी|कहाँ|कुठे)(?!{_W})"
)
_IN_RIGHT: Final = re.compile(
    rf"\s*(?:me|mein|main|mai|madhe|madhye|madhech|में|मे|मध्ये|मधे)(?:\s*(?:$|[,.!&])|"
    rf"\s+(?:{_W}+\s+){{0,4}}?(?:{_GIVE}|le|lo|ले|लो|ghe\w*|ghya|घे{_W}*|घ्या)(?!{_W}))"
)
_GOES_RIGHT: Final = re.compile(
    rf"\s*(?:ne|la|ko|ला|ने|को|का|ka|ki|cha|chi|चा|ची)\s+(?:{_W}+\s+){{0,2}}?"
    rf"(?:jat\w*|ja+t[aei]|jayega|jail|vik\w*|bik\w*|bech\w*|जात{_W}*|विक{_W}*|बिक{_W}*|बेच{_W}*|"
    rf"{_IS}|{_GIVE})(?!{_W})"
)
_PRICE_IS: Final = re.compile(
    rf"(?<!{_W})(?:rate|price|bhaa?v|daam|kimm?at|भाव|दाम|रेट|किंमत|कीमत|दर)\s+"
    rf"(?:to|tar|तो|तर)\s*$"
)
_ASKS_FOR: Final = re.compile(
    rf"(?<!{_W})(?:charge|charging|take|sell(?:ing)?|(?:drops?|falls?|goes|comes?|down|agreed|"
    rf"okayed|reduced?|increased?)\s*(?:it\s+)?(?:down\s+)?to)\s*(?:only|just)?\s*$"
)
_NOW_LEFT: Final = re.compile(
    rf"(?<!{_W})(?:only|just|now|today|fakt|fakta|phakt|sirf|abhi|ata|aata|aaj|aj|bas|फक्त|"
    rf"सिर्फ|आता|अभी|अब|आज|बस|last|final|आखिरी|शेवटच{_W}*)\s*$"
)
_COMES_RIGHT: Final = re.compile(
    rf"\s*(?:rs\.?\s*|rup\w+\s*|रु\S*\s*)?(?:ban\w*|hu[ae]|huve|hot\w*|hog[ai]|honge|zal\w*|"
    rf"jhal\w*|total|बन{_W}*|हुए|हुआ|हों?ग{_W}*|होत{_W}*|झाल{_W}*)(?!{_W})"
)


def _of_the_thing(
    reading: _Reading,
    clause: _Piece,
    one: _Number,
    mentions: Sequence[_Mention],
    here: Sequence[_Number],
) -> bool:
    """A number beside one thing by its name, in words that sell it: "we charge 105 for a jute
    bag", "steel lunch box 699 me". Only near its price, and never where it may be a count."""
    text = reading.money
    if len({mention.prices for mention in mentions}) != 1:
        return False
    left, right = text[clause.start : one.start], text[one.end : clause.end]
    if (
        _QUANTITY.search(text[clause.start : clause.end])
        or _QUANTITY_RIGHT.match(right)
        and not _GOES_RIGHT.match(right)
        or _NOT_MONEY.match(right)
        or _LABEL.search(left)
        or _LISTED.search(left)
        or _OR_NEXT.match(right)
        or _FROM_LEFT.search(left)
        or _FROM_RIGHT.match(right)
    ):
        return False
    count = here[0].paise // 100 if len(here) == 1 else None
    prices = mentions[0].prices
    ones = frozenset().union(*(price.ones(None) for price in prices))
    close = any(each <= one.paise * 2 and one.paise * 5 <= each * 9 for each in ones)
    if count is not None and count > 1:
        whole = any(
            each * count <= one.paise * 2 and one.paise * 5 <= each * count * 9 for each in ones
        )
        if whole and (_COMES_RIGHT.match(right) or _FOR_MANY.match(right) or _OF_MANY.search(left)):
            return True
    if not close:
        return False
    behind = any(mention.start >= one.end for mention in mentions)
    if behind and _FOR_THE.match(right):
        return True
    if _ASKS_FOR.search(left) or _PRICE_IS.search(left):
        return True
    if _IN_RIGHT.match(right):
        return True
    ahead = any(mention.end <= one.start for mention in mentions)
    return ahead and bool(
        _GOES_RIGHT.match(right) or (_NOW_LEFT.search(left) and _STOPS_RIGHT.match(right))
    )


_MAY_BE: Final = re.compile(
    rf"[^.!?]{{0,30}}?(?:honge|hoge|asel|astil|asteel|hongi|होंगे|होंगी|असेल|असतील)(?!{_W})"
)


def _told_of_others(reading: _Reading, one: _Number) -> bool:
    """ "Others give it for 70." "They may, sir.": the number is theirs."""
    asked = reading.asks
    if not re.search(rf"(?<!\d){one.paise // 100}(?!\d)", asked):
        return False
    return _MAY_BE.match(one.right) is not None


def _near(reading: _Reading, one: _Number, value: int | None, candidates: Sequence[Price]) -> bool:
    """A bare number is a price only near what the thing really costs."""
    ones = frozenset().union(*(price.ones(None) for price in candidates))
    if not ones:
        return False
    low, top = min(ones), max(ones)
    if low // 4 <= one.paise <= top * 4:
        return True
    return value is not None and low <= one.paise <= top * value * 2


def _read_money(
    reading: _Reading, sentence: _Piece, taken: Sequence[_Piece], question: bool
) -> None:
    text, known = reading.money, reading.known
    if not known.prices:
        return
    whole = text[sentence.start : sentence.end]
    counts = _counts(known, text, sentence, taken)
    seen, far = False, False
    for clause, _ in _split(text, sentence.start, sentence.end, _COMMA):
        said = text[clause.start : clause.end]
        plain = _FINE.sub(" ", said)
        mentions = _mentions(known, text, clause.start, clause.end, reading.sizes)
        far = bool(_ELSEWHERE.search(plain) or _PAST.search(plain)) or (
            far and not mentions and not _OURS.search(plain)
        )
        aside = far or any(words.search(plain) for words in (_NOT, _THEIRS, _ASKS))
        percent = _PERCENT.search(said)
        if percent and _CUT.search(said):
            seen = True
            if not aside and not question:
                _read_cut(reading, clause, percent, mentions)
            continue
        numbers = _numbers(text, clause, taken)
        reading.amounts += len(numbers)
        if reading.amounts > MOST_AMOUNTS:
            return
        if _sum_in(reading, clause, said, numbers, mentions, aside):
            seen = True
        else:
            seen = (
                _read_clause(reading, sentence, clause, numbers, mentions, counts, aside, question)
                or seen
            )
        if mentions:
            reading.near = mentions[-1].prices
    words = _IN_WORDS.search(whole) if not seen else None
    if words is not None and not re.search(r"\d", words.group()):
        reading.mark("price", "unsure", sentence)


def _counts(known: Known, text: str, piece: _Piece, taken: Sequence[_Piece]) -> list[_Number]:
    """The numbers that say how many: "50 boxes", "from 100", "100 se upar"."""
    return [
        one
        for one in _numbers(text, piece, taken)
        if 0 < one.paise // 100 < 10**6
        and (
            _is_count(one)
            or _of(one, known.names)
            or (
                not one.money
                and one.whole
                and not _NOT_MONEY.match(one.right)
                and not _NO_COUNT.match(one.right)
                and (
                    _threshold(text, one, piece.start, piece.end)
                    or _MANY_COST.match(text, one.end, piece.end)
                )
            )
        )
    ]


def _read_clause(
    reading: _Reading,
    sentence: _Piece,
    clause: _Piece,
    numbers: Sequence[_Number],
    mentions: Sequence[_Mention],
    counts: Sequence[_Number],
    aside: bool,
    question: bool,
) -> bool:
    """The amounts of one clause, each with the thing nearest to it."""
    text, known = reading.money, reading.known
    said = text[clause.start : clause.end]
    here = [one for one in counts if clause.start <= one.start < clause.end]
    places = {one.start for one in here}
    seen = False
    amounts: list[_Number] = []
    for one in numbers:
        if one.start in places or (not one.money and _labelled(known, one, one.left)):
            continue
        if _RANGE_LEFT.search(text[clause.start : one.start]) or _RANGE_RIGHT.match(one.right):
            if one.money or _PRICE.search(said) or _UNIT.search(said):
                reading.mark("price", "unsure", clause)
                seen = True
            continue
        if not one.money:
            named = any(mention.end <= one.start for mention in mentions)
            unit = _is_unit(one)
            if not _BARE_CUT.match(one.right) and (
                not _states_money(reading, clause, one, named)
                and not _of_the_thing(reading, clause, one, mentions, here)
                or question
                and not unit
                and not _ASKS_NEXT.match(text, clause.end, sentence.end)
                and not _COSTS_RIGHT.match(one.right)
                and not _FOR_LEFT.search(text[clause.start : one.start])
            ):
                continue
            about = (
                tuple(price for mention in mentions for price in mention.prices)
                or reading.near
                or known.prices
            )
            many = here[0].paise // 100 if here else None
            if not _BARE_CUT.match(one.right) and not _near(reading, one, many, about):
                continue
        amounts.append(one)
    first_amount = amounts[0].start if amounts else clause.end
    name_first = any(one.start < first_amount for one in mentions) or any(
        one.start < first_amount for one in here
    )
    for place, one in enumerate(amounts):
        before = amounts[place - 1].end if place else clause.start
        after = amounts[place + 1].start if place + 1 < len(amounts) else clause.end
        if (one.money and _CUT.match(one.right.lstrip())) or _BARE_CUT.match(one.right):
            seen = True
            cut = _CUT.match(one.right.lstrip())
            rest = one.right.lstrip()[cut.end() :] if cut else ""
            behind = _tokens(rest)[:1]
            if not aside and not question and one.paise not in known.named:
                prices = mentions[-1].prices if mentions else known.prices
                loose = any(_strange(reading, word) for word in [*_tokens(one.left)[-6:], *behind])
                state: State = "unsure" if loose or _other(one) else "wrong"
                reading.mark(
                    "price", state, clause, [price.source for price in prices], _each(prices)
                )
            continue
        if _other(one):
            continue
        seen = True
        if aside or _told_of_others(reading, one):
            reading.mark("price", "unsure", clause)
            continue
        ahead = [item for item in mentions if before <= item.start < one.start]
        behind_ = [item for item in mentions if one.end <= item.start < after]
        beside = (
            (ahead or (behind_ if place == len(amounts) - 1 else []))
            if name_first
            else (behind_ or ahead)
        )
        if not beside and mentions and len({item.prices for item in mentions}) == 1:
            beside = [mentions[0]]
        if len({item.prices for item in beside}) > 1:
            _read_together(reading, sentence, clause, one, beside, here, len(amounts) == 1)
            continue
        mention = beside[-1] if beside else None
        _hold(
            reading,
            clause,
            _amount(
                reading, sentence, clause, one, mention, here, counts, (before, after), name_first
            ),
        )
    return seen


def _amount(
    reading: _Reading,
    sentence: _Piece,
    clause: _Piece,
    one: _Number,
    mention: _Mention | None,
    here: Sequence[_Number],
    counts: Sequence[_Number],
    around: tuple[int, int],
    name_first: bool,
) -> _Amount:
    text, known = reading.money, reading.known
    before, after = around
    said = text[clause.start : clause.end]
    left, right = text[before : one.start], text[one.end : after]
    # How many: the number nearest to it on its own side, else the only one of the row.
    ahead = [item for item in here if before <= item.start < one.start]
    behind = [item for item in here if one.end <= item.start < after]
    chosen = (ahead or behind) if name_first else (behind or ahead)
    if not chosen and len(counts) == 1 and not here:
        # "50 boxes? ₹400 each": the only number of the row, if it has no price of its own.
        only = counts[0]
        if only.end <= one.start or (
            only.start < clause.end and not re.search(r"\d", text[only.end : sentence.end])
        ):
            chosen = [only]
    if not chosen and len(here) == 1 and one.second and here[0].start < one.start:
        chosen = list(here)
    count = chosen[-1] if chosen and len(chosen) == 1 else None
    start = count is not None and _threshold(text, count, sentence.start, sentence.end)
    unit = (
        _is_unit(one)
        or bool(_MINE_EACH.match(right))
        or (one.money and count is None and _of_one(text[clause.start : one.start], known.names))
    )
    if one.money and count is None and _PIECE_KA.search(text[clause.start : one.start]):
        unit = True
    total = bool(_TOTAL.search(left) or _TOTAL.search(" ".join(one.right.split()[:3])))
    offered = bool(
        _OFFER_LEFT.search(left)
        or _OFFER_RIGHT.match(right)
        or (count is not None and left.rstrip().endswith("="))
    )
    foreign = _foreign(reading, clause, one, mention, before, right, unit)
    priced = bool(_PRICE.search(said) or _HOW_MUCH.search(said))
    direct = mention is not None
    pieces = count.paise // 100 if count is not None else None
    if direct:
        candidates = mention.prices if mention else ()
        evident = True
    else:
        candidates = known.prices
        inherited = False
        if reading.heading is not None:
            named, unknown = reading.heading
            candidates = named or candidates
            foreign = foreign or unknown
            inherited = bool(named)
        elif reading.near:
            candidates, inherited = reading.near, True
        evident = (
            unit
            or total
            or priced
            or offered
            or pieces is not None
            or not one.money
            or (reading.priced and _reply(said, one))
            or (inherited and (_IT_IS.search(left) is not None or not left.strip()))
        )
    sure = evident and not foreign
    if (len(chosen) > 1 and not unit) or _HALF.search(said) or _HALF.search(reading.asks):
        sure = False
    if known.sized and (
        another(text[clause.start if direct else sentence.start : clause.end], known.sized)
        or another(reading.asks, known.sized)
    ):
        # "₹180 per litre", "1 kg ₹500" beside a pack of 500 g: so much of it, not the pack.
        sure = False
    beside_it = f"{said} {reading.asks}"
    if not direct and _ADDED.search(beside_it):
        # They asked what the printing costs, or it is in it.
        sure = False
    if not unit and (
        _OTHER.search(_NOT_IN_IT.sub(" ", text[sentence.start : sentence.end]))
        or _ADDED.search(_NOT_IN_IT.sub(" ", beside_it))
    ):
        # "10 lamps with courier ₹2,070": more than the things is in it.
        sure = sure and not (total or pieces is not None)
    if total and not unit and pieces is None and reading.pieces is not None and not reading.sums:
        pieces = reading.pieces
    added = _ADDED.search(beside_it) or _ADDED.search(text) or _EXTRAS.search(beside_it)
    whole = mention is None or mention.whole
    return _Amount(one, unit, total, candidates, direct, pieces, start, sure, bool(added), whole)


def _foreign(
    reading: _Reading,
    clause: _Piece,
    one: _Number,
    mention: _Mention | None,
    before: int,
    right: str,
    unit: bool,
) -> bool:
    """Whether the words beside an amount name something else that we don't know."""
    text = reading.money

    def odd(words: Iterable[str]) -> bool:
        return any(_strange(reading, word) for word in words)

    rest = _past_unit(right)
    if (
        _MORE.match(rest)
        or (
            _PER_OTHER.match(right)
            # "₹10 per plate", of a leaf plate.
            and not (
                unit
                and mention is not None
                and any(
                    reading.known.names.find(word) in price.names
                    for word in _tokens(right)[:2]
                    for price in mention.prices
                    if reading.known.names.find(word) is not None
                )
            )
        )
    ):
        return True
    after = _FOR_WHAT.match(rest)
    behind = _tokens(after[1]) if after else [] if _OFFER_RIGHT.match(rest) else _tokens(rest)[:1]
    if mention is None:
        near = [
            word for word in _tokens(text[before : one.start]) if not any(map(str.isdigit, word))
        ][-6:]
        extra = not unit and bool(_EXTRAS.search(" ".join([*near, *behind])))
        return extra or odd(near) or odd(behind)
    if mention.end <= one.start:
        between = text[mention.end : one.start]
        lead = text[max(clause.start, before) : mention.start]
    else:
        between = text[one.end : mention.start]
        lead = text[before : one.start]
        if odd(_tokens(lead)[-4:]):
            return True
    if odd(_tokens(between)) or _EXTRAS.search(between) or _OTHER.search(_pays(between)):
        return True
    if mention.end <= one.start and (odd(behind) or _EXTRAS.search(" ".join(behind))):
        return True
    of = _PART_OF.search(lead)
    if of is not None and odd([of[1]]):
        return True
    boxed = _BOXED.match(text, _last_word(text, mention), clause.end)
    return boxed is not None and not any(
        _BOXED.search(_low(f"{price.source.question} {price.source.answer}"))
        for price in mention.prices
    )


def _last_word(text: str, mention: _Mention) -> int:
    """Where the last word of a name begins."""
    return max(text.rfind(" ", mention.start, mention.end) + 1, mention.start)


def _read_together(
    reading: _Reading,
    sentence: _Piece,
    clause: _Piece,
    one: _Number,
    beside: Sequence[_Mention],
    here: Sequence[_Number],
    alone: bool,
) -> None:
    """ "1 lamp and 1 curtain together ₹849": one sum for more than one thing."""
    text = reading.money
    said = text[clause.start : clause.end]
    prices = [price for item in beside for price in item.prices]
    sources = [price.source for price in prices]
    if any(one.paise in price.ones(None) for price in prices):
        return reading.mark("price", "right", clause, sources, _each(prices))
    many = [
        next((count for count in here if count.start < item.start and count.end >= at), None)
        for at, item in zip([clause.start, *(item.end for item in beside)], beside, strict=False)
    ]
    parts = [
        {
            single * (count.paise // 100 if count else 1)
            for price in item.prices
            for single in price.ones(count.paise // 100 if count else 1)
            | _special(reading.known, count.paise // 100 if count else 1, price)
        }
        for item, count in zip(beside, many, strict=True)
    ]
    sums = {0}
    for part in parts:
        sums = {had + more for had in sums for more in sorted(part)[:4]}
    if one.paise in sums:
        reading.sums.append(one.paise)
        return reading.mark("total", "right", clause, sources)
    clear = (
        alone
        and all(count is not None for count in many)
        and len(sums) == 1
        and not _OTHER.search(text[sentence.start : sentence.end])
        and not _EXTRAS.search(said)
        and not any(_strange(reading, word) for word in _tokens(said))
    )
    if clear and not _explained(reading, one.paise, prices):
        return reading.mark("total", "wrong", clause, sources, f"{rupees(next(iter(sums)))} in all")
    return reading.mark("total", "unsure", clause, sources)


def _each(candidates: Sequence[Price]) -> str:
    ones = sorted(frozenset().union(*(price.ones(None) for price in candidates)))
    return f"{' or '.join(map(rupees, ones[:3]))} each" if ones else ""


def _read_cut(
    reading: _Reading, clause: _Piece, percent: re.Match[str], mentions: Sequence[_Mention]
) -> None:
    """ "10 % off": right only where an approved answer names that very percent."""
    known = reading.known
    value = _decimal(percent["n"])
    said = reading.money[clause.start : clause.end]
    prices = mentions[-1].prices if mentions else known.prices
    sources = [price.source for price in prices]
    after = _tokens(said[percent.end() :])[:4]
    near = " ".join([*_tokens(said[: percent.start()])[-3:], *after])
    refused = any(one.topic == "discount" for one in known.policies)
    loose = _NOT_THE_PRICE.search(near) or (
        not refused
        and any(
            _strange(reading, word) for word in [*_tokens(said[: percent.start()])[-6:], *after[:2]]
        )
    )
    state: State = "unsure" if value in known.percents or loose else "wrong"
    reading.mark("price", state, clause, sources, "" if state == "unsure" else _each(prices))


def _nearer(one: int, other: int, prices: Iterable[int]) -> bool:
    """Whether the first of two amounts is the likelier price: "355 x 60"."""

    def off(value: int) -> float:
        return min((max(value, each) / max(1, min(value, each)) for each in prices), default=0.0)

    return off(one) < off(other)


def _sum_in(
    reading: _Reading,
    clause: _Piece,
    said: str,
    numbers: Sequence[_Number],
    mentions: Sequence[_Mention],
    aside: bool,
) -> bool:
    """ "50 × ₹199 = ₹9,950": both the price of one and the sum."""
    text, known = reading.money, reading.known
    for at in range(len(numbers) - 1):
        first, second = numbers[at], numbers[at + 1]
        if not _TIMES.search(first.right) or any(
            _strange(reading, word) for word in _tokens(first.right)
        ):
            continue
        third = numbers[at + 2] if at + 2 < len(numbers) else None
        if third is not None and not _EQUALS.fullmatch(_past_unit(second.right)):
            third = None
        if not (first.money or second.money or third):
            continue
        beside = [item for item in mentions if item.start < second.start]
        named, unknown = reading.heading or ((), False)
        prices = (beside or mentions)[-1].prices if mentions else named or known.prices
        words = _tokens(text[clause.start : first.start])[-6:]
        foreign = (
            any(_strange(reading, word) for word in words)
            or bool(_EXTRAS.search(said))
            or bool(_OTHER.search(said))
            or (unknown and not mentions)
        )
        ones = frozenset().union(*(price.ones(None) for price in prices))
        if first.money or (
            not second.money
            and second.paise not in ones
            and (first.paise in ones or _nearer(first.paise, second.paise, ones))
        ):
            first, second = second, first
        if not first.whole or first.paise <= 0:
            return True
        pieces = first.paise // 100
        if aside or foreign:
            reading.mark("price", "unsure", clause)
            return True
        # ``first`` is how many, ``second`` what one costs.
        _hold(
            reading,
            clause,
            _Amount(
                second,
                True,
                False,
                prices,
                bool(mentions or named),
                pieces,
                False,
                True,
                bool(_ADDED.search(text) or _ADDED.search(reading.asks)),
            ),
        )
        if third is not None:
            right = second.paise * pieces
            reading.sums.append(third.paise)
            if reading.marks[-1].state == "right":
                reading.mark(
                    "total",
                    "right" if third.paise == right else "wrong",
                    clause,
                    [price.source for price in prices],
                    f"{pieces:,} × {rupees(second.paise)} = {rupees(right)}",
                )
        return True
    return False


_AND: Final = _rx(r"and|aur|aani|ani|tar|then|और|आणि|तर|फिर")


def _around(text: str, sentence: _Piece, whens: Sequence[_When], place: int) -> tuple[str, str]:
    """The words before a day and those after it, up to the next one, inside its clause."""
    when = whens[place]
    clause = next(
        (
            piece
            for piece, _ in _split(text, sentence.start, sentence.end, _COMMA)
            if piece.start <= when.piece.start < piece.end
        ),
        sentence,
    )
    start = max(clause.start, whens[place - 1].piece.end if place else clause.start)
    end = clause.end
    if place + 1 < len(whens):
        end = max(when.piece.end, min(end, whens[place + 1].piece.start))
        joint = _AND.search(text, when.piece.end, end)
        end = joint.start() if joint else end
    return text[start : when.piece.start], text[when.piece.end : end]


def _fits(date_: tuple[int, int, int], known: tuple[int, int, int]) -> bool:
    return all(
        not one or not other or one == other for one, other in zip(date_, known, strict=True)
    )


# "Payment ke 3 din me", "design OK hone ke 6 din baad".
_AFTER_LEFT: Final = re.compile(
    rf"(?<!{_W})(?:payment|paise|advance|designs?|proofs?|orders?|पेमेंट|पैसे|डिझाइन|डिझाईन|डिजाइन|"
    rf"डिज़ाइन|डिज़ाइन|ऑर्डर|एडवांस|अॅडव्हान्स)\s+(?:{_W}+\s+){{0,3}}?(?:ke|chya|nantar|baad|के|च्या|नंतर|"
    rf"बाद|झाल्यावर|दिल्यावर|मिळाल्यावर|zalyavar|dilyavar|milalyavar|भरल्यावर|bharlyavar)\s*$"
)
_COMES_ON: Final = re.compile(r"(?<!\w)(?:come|arrive)s?\s+(?:on|by)\s*$")


def _read_days(reading: _Reading, sentence: _Piece, whens: Sequence[_When], question: bool) -> None:
    if question or not reading.known.days:
        return
    text, things = reading.low, reading.known.names
    if _ON_ITS_WAY.search(reading.low):
        return
    whole = text[sentence.start : sentence.end]
    names = {name for word in _tokens(whole) if (name := things.find(word)) is not None}
    asked = reading.asks
    waits = bool(_WHEN_COMES.search(asked)) and not _EVENT.search(_AFTER.sub(" ", asked))
    coming = False
    for place, when in enumerate(whens):
        left, right = _around(text, sentence, whens, place)
        near = _AFTER.sub(
            lambda found: " " * len(found.group()), f"{_AFTER_LEFT.sub(' ', left)} {right}"
        )
        if _EVENT.search(near) or _THEY_ACT.search(left):
            continue
        about = (
            _what_day(left, things)
            or _what_day(right, things)
            or _what_day(text[when.piece.start - len(left) : when.piece.end + len(right)], things)
        )
        if about is None and waits and (_COMES_TO.search(near) or all(map(_link, _tokens(near)))):
            # The answer to "when will it come?".
            about = "deliver"
        if about is None and all(map(_plain, _tokens(near))) and not _EVENT.search(asked):
            about = _what_day(asked)
        if (
            about is None
            and _COMES_TO.search(near)
            and (coming or (not _EVENT.search(text) and all(map(_link, _tokens(near)))))
        ):
            about = "deliver"
        coming = coming or about == "deliver"
        if about is None:
            continue
        facts = [
            day
            for day in reading.known.days
            if day.about == about and not (day.names and names and not (names & day.names))
        ]
        if not facts:
            continue
        clause = _Piece(when.piece.start - len(left), when.piece.end + len(right))
        sources = [day.source for day in facts]
        dates = {one for day in facts for one in day.dates}
        spans = {one for day in facts for one in day.spans}
        if when.date is not None and any(_fits(when.date, one) for one in dates):
            reading.mark("date", "right", clause, sources, _day_words(dates))
            continue
        if when.span is not None and any(
            start <= when.span[0] and when.span[1] <= end for start, end in spans
        ):
            reading.mark("date", "right", clause, sources, _span_words(spans))
            continue
        if _ALREADY.search(near) or _PAST.search(whole):
            continue
        aside = any(
            words.search(_FINE.sub(" ", near)) for words in (_NOT, _THEIRS, _ASKS, _ELSEWHERE)
        )
        # "Ready", "sent": not yet in their hands, so an earlier day is no promise broken.
        early = about == "deliver" and not (
            waits or _DELIVERS.search(near) or _COMES_TO.search(near) or _COMES_ON.search(left)
        )
        if aside or early:
            reading.mark("date", "unsure", clause, sources)
        elif (
            when.date is not None
            and dates
            and spans
            and (_dates(asked, 0, len(asked)) or any(mark.kind == "date" for mark in reading.marks))
            and not _sooner(when.date, dates)
        ):
            # "Ordered on the 15th, it comes on 4 February": so many days, counted by them.
            reading.mark("date", "unsure", clause, sources, _day_words(dates))
        elif when.date is not None and dates:
            reading.mark("date", "wrong", clause, sources, _day_words(dates))
        elif when.span is not None and spans and when.span[1] < min(start for start, _ in spans):
            reading.mark("date", "wrong", clause, sources, _span_words(spans))
        elif when.span is not None and not spans and _too_soon(reading.today, when.span, dates):
            reading.mark("date", "wrong", clause, sources, _day_words(dates))
        else:
            # Later than we promise is no promise too much.
            reading.mark("date", "unsure", clause, sources, _span_words(spans) if spans else "")


def _too_soon(
    today: date | None, span: tuple[int, int], dates: Iterable[tuple[int, int, int]]
) -> bool:
    """ "In 3 days", where the approved day is weeks away. Two days of doubt are theirs."""
    if today is None:
        return False
    then = today + timedelta(days=(span[1] + 23) // 24 + 2)
    ahead = []
    for year, month, day in dates:
        if not month:
            return False
        try:
            at = date(year or today.year, month, day)
            if not year and at < today:
                at = date(today.year + 1, month, day)
        except ValueError:
            return False
        ahead.append(at)
    return bool(ahead) and then < min(ahead)


def _sooner(day: tuple[int, int, int], dates: Iterable[tuple[int, int, int]]) -> bool:
    """Whether a day comes before every approved one. January follows December."""

    def place(one: tuple[int, int, int]) -> int:
        return ((one[1] - day[1] + 6) % 12 - 6) * 31 + one[2]

    if not day[1]:
        return True
    return all(place(one) > day[2] for one in dates if one[1])


def _link(word: str) -> bool:
    return _plain(word) or _LINKS.fullmatch(word) is not None


def _day_words(dates: Iterable[tuple[int, int, int]]) -> str:
    out = []
    for year, month, day in sorted(dates)[:3]:
        if not month:
            out.append(str(day))
            continue
        words = f"{day} {date(2024, month, 1):%B}"
        out.append(f"{words} {year}" if year else words)
    return " or ".join(out)


def _span_words(spans: Iterable[tuple[int, int]]) -> str:
    out = []
    for low, high in sorted(spans)[:2]:
        unit, name = (24, "days") if low % 24 == 0 and high % 24 == 0 else (1, "hours")
        a, b = low // unit, high // unit
        out.append(f"{a} {name if a != 1 else name[:-1]}" if a == b else f"{a} to {b} {name}")
    return " or ".join(out)


def _like(word: str, wanted: str) -> bool:
    if word == wanted:
        return True
    least = max(4, len(wanted) - 2)
    return len(word) >= least and len(wanted) >= 4 and word[:least] == wanted[:least]


def _read_promises(reading: _Reading, sentence: _Piece, question: bool) -> None:
    text, known = reading.low, reading.known
    if question:
        return
    start = promises.after_no(text, sentence.start, sentence.end)
    for clause, _ in _split(text, start, sentence.end, _COMMA):
        said = text[clause.start : clause.end]
        if any(words.search(_NO_COST.sub(" ", said)) for words in (_ASKS, _THEIRS, _ELSEWHERE)):
            continue
        if _NOT.search(_FINE.sub(" ", said)) and not _NO_COST.search(said):
            continue
        words = [part for one in _tokens(said) for part in one.split("-") if part not in _SMALL]
        broken = promises.broken(
            known.policies,
            said,
            _low(reading.asked),
            alone=all(_plain(word) or _LINKS.fullmatch(word) for word in _tokens(said)),
        )
        if broken is not None:
            reading.mark("promise", "wrong", clause, [known.answers[broken.at]])
            continue
        for never in known.nevers:
            size = len(never.words)
            # "Approved by the government", "government approved".
            orders = (never.words, never.words[::-1]) if size == 2 else (never.words,)
            if any(
                any(all(map(_like, words[at : at + size], order)) for order in orders)
                for at in range(len(words) - size + 1)
            ):
                reading.mark("promise", "wrong", clause, [never.source])
                break
        else:
            found = _READY.search(said) if known.not_ready else None
            if (
                found is not None
                and not _LATER.search(said)
                and not _EVENT.search(said)
                and not _dates(text, clause.start, clause.end)
            ):
                reading.mark("promise", "wrong", clause, known.not_ready)


def _heading(reading: _Reading, sentence: _Piece) -> None:
    """Remembers what a short row names, for the price on the row under it."""
    said = reading.low[sentence.start : sentence.end]
    words = _tokens(said)
    if re.search(r"\d", said):
        return
    names = _names(said)
    found = tuple(
        price
        for one in _mentions(reading.known, reading.low, sentence.start, sentence.end)
        for price in one.prices
    )
    unknown = not found and 0 < len(words) <= 5 and bool(names) and not all(map(_plain, words))
    reading.heading = (found, unknown) if found or unknown else None


def check(
    text: str,
    known: Known,
    *,
    asked: str = "",
    pieces: int | None = None,
    today: date | None = None,
) -> tuple[Mark, ...]:
    """Every price, total, day and promise of ours in a text, each with how it stands.
    ``asked`` is what the customer wrote just before, ``pieces`` how many the talk is about,
    ``today`` lets "in 3 days" be held against a day."""
    if known.empty or not text.strip():
        return ()
    low = _low(text)
    own, places = _own_sizes(known, low)
    asks, asked_places = _own_sizes(known, _low(asked))
    reading = _Reading(
        text,
        low,
        _in_digits(_by_unit(own, known.units)),
        known,
        asked,
        pieces,
        today=today,
        asks=asks,
        sizes=places,
    )
    if asked:
        reading.bargains = _BARGAINS.search(asks) is not None
        reading.priced = _ASKED_PRICE.search(asks) is not None
        low = _by_unit(asks, known.units)
        named = _mentions(known, low, 0, len(low), asked_places)
        if len({one.prices for one in named}) == 1:
            reading.near = named[0].prices
    if (
        asked
        and len(counts := _pieces_in(_by_unit(asks, known.units), known.names)) == 1
        and pieces is None
    ):
        reading.pieces = next(iter(counts))
    for sentence, mark in _sentences(reading.low):
        question = "?" in mark
        whens = _dates(reading.low, sentence.start, sentence.end)
        _read_money(reading, sentence, [one.piece for one in whens], question)
        _read_days(reading, sentence, whens, question)
        _read_promises(reading, sentence, question)
        if reading.amounts > MOST_AMOUNTS:
            break
        if "\n" in mark or not mark:
            _heading(reading, sentence)
        elif not reading.low[sentence.start : sentence.end].strip():
            reading.heading = None
    return tuple(dict.fromkeys(reading.marks))


def pieces_in(text: str, known: Known) -> int | None:
    """How many pieces a text speaks of, when it is one number."""
    found = _pieces_in(_by_unit(_own_sizes(known, _low(text))[0], known.units), known.names)
    return next(iter(found)) if len(found) == 1 else None


def wrong(marks: Iterable[Mark]) -> tuple[Mark, ...]:
    return tuple(mark for mark in marks if mark.state == "wrong")


# "Repair of a lamp", "the big lamp", "the trial class": a price beside the thing's own.
_KIND: Final = _rx(
    r"repair\w*|servic\w*|refill\w*|spares?|parts?|covers?|cases?|stands?|print\w*|names?|"
    r"logos?|wrapp?\w*|courier|delivery|shipping|postage|install\w*|fitting|trial|demo|samples?|"
    r"admission|registration|enrol\w*|deposit|advance|exams?|kits?|materials?|deluxe|premium|"
    r"editions?|hardcover|hardback|paperback|e-?books?|kindle|audio\w*|digital|pdf|signed|small|"
    r"smaller|big|bigger|large|larger|mini|medium|jumbo|giant|pocket|double|single|half|full|"
    r"quarter|sets?|pairs?|combos?|old|used|rent\w*|hire|online|offline|home|weekend|group|"
    r"private|kids?|child\w*|adults?|students?|senior\w*|family|chh?ot[aei]|bad[aei]|"
    r"moth[aei]|lahan|durusti|marammat|छोट[ाीे]|बड़[ाीे]|बडा|मोठ[ाीे]|लहान|दुरुस्ती|मरम्मत|"
    r"डेमो|ट्रायल|सॅम्पल|सैंपल|सेट|जोडी|जोड़ी"
)
# "A4", "250 ml", "12 inch".
_SIZE: Final = re.compile(
    rf"(?<!{_W})(?:[a-z]{{1,3}}\d{{1,4}}|\d+(?:\.\d+)?\s*-?\s*(?:ml|l|litres?|g|gm|gsm|kg|cm|mm|"
    rf"inch(?:es)?|ft|feet|watts?|w|pages?|x\s*\d+))(?!{_W})"
)
_PER_WHAT: Final[tuple[tuple[str, re.Pattern[str]], ...]] = tuple(
    (name, _rx(words))
    for name, words in (
        ("month", r"month|monthly|mahin\w*|महिन\w*|महीन\w*|मासिक"),
        ("year", r"year|yearly|annual\w*|saal|varsh\w*|साल|वर्ष\w*"),
        ("week", r"week|weekly|hafte|आठवड\w*|हफ्त\w*"),
        ("day", r"day|daily|din|दिन|दिवस\w*"),
        ("hour", r"hour|hourly|ghant\w*|घंट\w*|तास\w*"),
        ("time", r"class|session|visit|sitting|courses?|workshop|training|क्लास|सेशन|कोर्स"),
        ("weight", r"kg|kilo\w*|gram|किलो\w*"),
        ("piece", r"copy|copies|piece|pieces|pcs|प्रत|प्रति|नग|कॉपी"),
    )
)


class _Stated(NamedTuple):
    """The price an answer states, and what tells it from the price of a thing beside it."""

    price: Price
    ones: frozenset[int]
    names: frozenset[str]
    called: _Names
    #: Words that make it another thing: "repair", "small".
    kinds: frozenset[str]
    per: frozenset[str]
    sizes: frozenset[str]
    boxed: bool


@lru_cache(maxsize=8192)
def _stated(source: Source) -> _Stated | None:
    price = _prices_in(source, ())[0]
    if price is None:
        return None
    asked = _low(source.question)
    text = f"{asked} {_low(source.answer)}"
    return _Stated(
        price,
        frozenset(price.ones(None)),
        price.names,
        _called(price.names),
        frozenset(word for word in price.names if _KIND.fullmatch(word)),
        frozenset(name for name, words in _PER_WHAT if words.search(text)),
        frozenset(re.sub(r"\W", "", size) for size in _SIZE.findall(asked)),
        any(not _plain(found[1]) for found in _BOXED.finditer(text)),
    )


def priced(source: Source) -> bool:
    """Whether an answer states the price of something."""
    return _stated(source) is not None


def _paired(one: frozenset[str], other: frozenset[str]) -> tuple[set[str], set[str]]:
    """What is left of two names once the words that sound alike in both scripts are gone."""
    left, right = set(one), set(other)
    for word in one:
        same = next(
            (
                each
                for each in right
                if (word >= "\u0900") != (each >= "\u0900") and _bones(word) == _bones(each)
            ),
            None,
        )
        if same is not None:
            left.discard(word)
            right.discard(same)
    return left, right


def disagree(one: Source, other: Source) -> bool:
    """Whether two answers name different prices for what may be the same thing."""
    first, second = _stated(one), _stated(other)
    if first is None or second is None or first.ones & second.ones:
        return False
    # By the month and by the piece, of A4 and of A5, the box and what is in it, its repair.
    if first.per and second.per and not first.per & second.per:
        return False
    if first.sizes != second.sizes or first.boxed != second.boxed:
        return False
    if first.names and second.names:
        alike = {word: second.called.find(word) for word in first.names}
        shared = {name for name in alike.values() if name}
        left, right = _paired(
            frozenset(word for word, name in alike.items() if name is None),
            second.names - shared,
        )
        # Each has a word of its own: the brass one and the steel one.
        if left and right:
            return False
        if (left & first.kinds) or (right & second.kinds):
            return False
        return len(left) < len(first.names) or len(right) < len(second.names)
    if first.kinds or second.kinds:
        return False
    # One of them names no thing: it may be any, but not by the month against a thing's own.
    return not (first.per ^ second.per) - {"piece"}
