"""Which of Dipak's lessons a question is nearest to, by its words. No AI, no network.

The app's search (``catalogue.search``) looks for the whole question inside a lesson's title, so
a question in a seller's own words finds nothing. Here the everyday situations are known by what
sellers call them (``_SITUATIONS``); after that the words themselves are weighed: a rare word
counts more than a common one, a word of the title more than one of the short answer. Every lesson
is known by its words in English, Hindi, Marathi and Hinglish (chat_translations.json).
"""

from __future__ import annotations

import json
import math
import re
import unicodedata
from collections.abc import Collection
from functools import cache
from importlib.resources import files

#: Under this a match says nothing: the caller keeps what it had.
LEAST = 0.3
_TITLE, _TEXT = 3.0, 1.0


def _words(*lines: str) -> frozenset[str]:
    return frozenset(" ".join(lines).split())


#: Words of any question; they say nothing about what it is about.
_COMMON = _words(
    "a an and any are as at be but by can do does for from get give had has have he",
    "her him his how i if in is it its just may me my no not of on one or our out",
    "say she should so some tell than that the their them then they this to too up",
    "us was we what when which who why will with would you your am after before",
    "more much make go good want need there here been were aap ab agar aur bhi bol",
    "bola bolta bolti bolu bolun de do diya du ek gaya hai hain hi ho hoga hoon hu",
    "hun ka kab kaise kar kare karna karo karta karu karun ke ki kis kisi ko koi",
    "kuch kya kyun lo main mat me mein mera mere meri mujhe na nahi nahin par pe",
    "phir raha se tha the toh to unko us usko wo woh yeh ye pehle bata batao sir",
    "dipak kaunsa kaunsi lesson dekhu dekhun watch lessons customer customers buyer",
    "lead seller sales aahe ahe mi mala kay kasa kase kashi cha chi che la var ani",
    "pan nahiye sanga अगर अब आप आहे आहेत आणि आधी इस उस उसे एक ऐसे और कब करना करने",
    "करू करूँ करूं करें का काय कि की कुछ के कैसे कैसा कैसी को कोई कौन कौनसा कसा कसे",
    "कशी क्या क्यों घे जब जो तर तो तुम ते त्या दे दो न नहीं ना नाही पण पर पहले पहला",
    "पाठ फिर बोलू बोलूँ बोलूं भी मत मला माझी माझा माझे मी मुझे मेरा मेरी मेरे में",
    "मैं म्हणतो म्हणाला यह या ये रहा लिए वह वो सकता सर सरांचा साठी से सा सी हा हूँ",
    "हूं है हैं हो ही ग्राहक ग्राहकाला बोला दीपक धडा कोणता देखूँ पाहू यावर घ्या",
    "द्या",
)


#: What sellers call the situations they ask about most, and Dipak's lessons on them.
_SITUATIONS: tuple[tuple[re.Pattern[str], tuple[str, ...]], ...] = tuple(
    (re.compile(words), tuple(codes.split()))
    for words, codes in (
        (r"\btrust|bharos|vish?was|भरोस|विश्वास", "RP02 NEW-005 NEW-009"),
        (
            r"(?:first|1st|cold|new lead\S*|pehl[aeiy]+|pahil[aeiy]+) (?:\w+ ){0,3}(?:call|phone)"
            r"|(?:open|start|begin) (?:\w+ ){0,3}call|(?:पहल|पहिल)\S* (?:कॉल|फ़ोन|फोन)",
            "SC01 SC02 SC04",
        ),
        (
            r"(?:went|gone|is|are|goes) (?:quiet|silent)|no (?:reply|response|answer)"
            r"|(?:not|stopped|n't|never) (?:reply|respond|answer)\w*|ghost(?:ed|ing)|\bseen\b"
            r"|(?:reply|jawab|uttar) (?:nahi|nhi|nahin)|\bchup\b"
            r"|(?:जवाब|उत्तर|रिप्लाय|रिप्लाई) (?:नही|नाही)|जवाब नहीं|बोलतच नाही|\bचुप\b|शांत बस",
            "FU05 FU01 FU02",
        ),
        (
            r"no[- ]?show|(?:missed|skipped|forgot|didn't (?:come|join|show))"
            r"|(?:meeting|demo|visit)\S* (?:\w+ ){0,3}(?:nahi|nhi) a+y?[aei]"
            r"|(?:मीटिंग|डेमो|विजिट|व्हिजिट)\S* (?:\S+ ){0,3}(?:नहीं आ|न आ|आला नाही|आले नाही)",
            "FU02 NX02",
        ),
        (
            r"how (?:many times|often|long)\b.*(?:follow|call|message)"
            r"|(?:kitn[ie]|kiti) (?:baar|vela)"
            r"|when (?:should i|to) stop|कितनी बार|किती वेळा",
            "FU03 NX05",
        ),
        (
            r"\bold (?:leads?|customers?|clients?|enquir\w+)|\bpurane|\bjun[ey]"
            r"|पुरान|जुन्या|जुने",
            "FU04",
        ),
        (
            r"nervous|afraid|scared|\bfear|\bda+r\b|ghabra|bhiti|घबरा|\bडर|भीती|confiden|आत्मविश्वास",
            "CF01 CF04 LE05",
        ),
        (
            r"target|motivat|man nahi|demotivat|\bमन नह|टारगेट|टार्गेट|लक्ष्य",
            "CF03 CO01",
        ),
        (
            r"last (?:piece|seat|one|flat|unit)|offer ends|urgency|line mein|line me\b"
            r"|others? (?:are )?wait"
            r"|शेवटच|आखिरी|आख़िरी|लाइन में",
            "NEW-019",
        ),
        (r"review|testimonial|case stud|रिव्यू|रिव्ह्यू", "NEW-028"),
        (r"\bclos(?:e|ing)\b|क्लोज", "CL01 CL02 CL04"),
        (
            r"(?:talk|speak)\w* too much|zya+da bol|jya+da bol|jast bol"
            r"|ज़्यादा बोल|ज्यादा बोल|जास्त बोल",
            "LI01 TP03 LI04",
        ),
        (r"angry|furious|upset|gus+[ae]|chid|गुस्स|गुस्से|चिड|राग", "SC03 PR04"),
        (
            r"wife|husband|spouse|partner|family|patni|biwi|ghar ?(?:pe|par|wal|ch)"
            r"|पत्नी|पती\b|पति\b|घर ?(?:वाल|पर|च)",
            "DM02 DM03",
        ),
        (r"discount|chhoot|savlat|डिस्काउंट|छूट|सवलत", "PB05 NEW-033"),
        (
            r"\bask\w* (?:\w+ ){0,3}questions?|प्रश्न|सवाल (?:कैसे|पूछ)|sawa+l (?:kaise|pooch|puch)",
            "AQ01 AQ03 AQ02",
        ),
        (r"\bdemo\b|डेमो", "NEW-025 AG03"),
        (r"cheaper|competitor|sast[aei]|swast|स्वस्त|सस्त", "PB03 EX03"),
        (
            r"(?:another|other|existing|current) (?:supplier|vendor|company|agency)"
            r"|already (?:work|have|us)",
            "CS05 DP05",
        ),
    )
)


def _situation(question: str) -> list[str]:
    said = " ".join(unicodedata.normalize("NFC", question.casefold()).replace("’", "'").split())
    return list(
        dict.fromkeys(code for words, codes in _SITUATIONS if words.search(said) for code in codes)
    )


def _stems(text: str) -> list[str]:
    # Hindi's dotted letters are typed with and without the dot.
    plain = unicodedata.normalize("NFD", text.casefold()).replace("\u093c", "")
    out = []
    for word in re.findall(r"[a-z]+|[\u0900-\u0963\u0970-\u097f]+", plain):
        if word in _PLAIN_COMMON or len(word) < 3:
            continue
        # Endings change (ग्राहक, ग्राहकाला; follow, followed); the beginning stays.
        out.append(word[:5] if word.isascii() else word[:4])
    return out


_PLAIN_COMMON = frozenset(
    unicodedata.normalize("NFD", word).replace("\u093c", "") for word in _COMMON
)


@cache
def _known() -> tuple[dict[str, dict[str, float]], dict[str, float]]:
    """Each lesson's words with their weight, and how much each word tells."""
    data = json.loads(
        files("ac_platform.ask_dipak").joinpath("chat_translations.json").read_text("utf-8")
    )
    lessons: dict[str, dict[str, float]] = {}
    for code, entry in data.items():
        words: dict[str, float] = {}
        for tongue in ("en", "hi", "mr", "hinglish"):
            local = entry.get(tongue) or {}
            for text, weight in ((local.get("quick"), _TEXT), (local.get("title"), _TITLE)):
                for stem in _stems(str(text or "")):
                    words[stem] = max(weight, words.get(stem, 0.0))
        lessons[code] = words
    seen: dict[str, int] = {}
    for words in lessons.values():
        for stem in words:
            seen[stem] = seen.get(stem, 0) + 1
    return lessons, {stem: math.log(len(lessons) / count) + 0.1 for stem, count in seen.items()}


def nearest(question: str, lessons: Collection[str], limit: int = 3) -> list[str]:
    """The keys of ``lessons`` that fit the question's words best, the best first; none where
    its words say too little."""
    first = [code for code in _situation(question) if code in lessons]
    known, tells = _known()
    asked = set(_stems(question))
    whole = (sum(tells.get(stem, 2.0) for stem in asked) or 1.0) * _TITLE
    scored = []
    for code, words in known.items():
        if code in lessons:
            score = sum(words.get(stem, 0.0) * tells.get(stem, 0.0) for stem in asked) / whole
            if score >= LEAST:
                scored.append((-score, code))
    scored.sort()
    best = -scored[0][0] if scored else 0.0
    by_words = [code for score, code in scored if -score >= best * 0.7]
    # Both agree: that one leads.
    both = [code for code in by_words if code in first]
    return list(dict.fromkeys([*both, *first, *by_words]))[:limit]


__all__ = ["LEAST", "nearest"]
