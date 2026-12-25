"""What a lead's message asks for, read from its words alone, with no model involved.

English, Hindi, Marathi and the Hinglish leads write. Each reading looks at how a word is
used, not only that it is there: "shaam ko dukaan band karo ge kya?" is a question about
opening hours, "band karo" alone is a stop; "my budget is 80 lakh" is an ordinary message,
"kitne ka hai?" asks the price. What none of these readings knows goes to the model.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable
from decimal import Decimal
from typing import Final, Literal

_DIGITS: Final = {
    ord(char): str(unicodedata.digit(char))
    for base in (0x0966, 0x09E6)
    for char in map(chr, range(base, base + 10))
}
_NUKTA: Final = "\u093c"
_UNSEEN: Final = re.compile(r"[\u200b-\u200f\u2060\ufe00-\ufe0f\ufeff]")


def plain(text: str) -> str:
    """One way of writing: lower case, ASCII digits, straight quotes, no dots under letters,
    no pictures and nothing unseen between the letters."""
    folded = unicodedata.normalize("NFC", text).casefold().translate(_DIGITS)
    folded = _UNSEEN.sub("", folded)
    folded = "".join(" " if unicodedata.category(c) in ("So", "Sk") else c for c in folded)
    return folded.replace(_NUKTA, "").replace("\u2019", "'").replace("\u2018", "'")


def clauses(text: str) -> list[str]:
    """The message's parts between commas and full stops, words one space apart."""
    parts = re.split(r"[,;:!?\n\u0964|()\"\u201c\u201d]+|\.(?!\d)", plain(text))
    return [part for raw in parts if (part := " ".join(re.sub(r"[-/_*~]+", " ", raw).split()))]


def _words(*patterns: str) -> re.Pattern[str]:
    # Hindi's vowel signs are not word characters, so words end at spaces, not at \b.
    return re.compile(r"(?<!\S)(?:" + "|".join(patterns) + r")(?!\S)")


def _set(words: str) -> frozenset[str]:
    return frozenset(words.split())


def _any(parts: Iterable[str], pattern: re.Pattern[str]) -> bool:
    return any(pattern.search(part) for part in parts)


def _without(clause: str, fillers: frozenset[str]) -> str:
    return " ".join(word for word in clause.split() if word not in fillers)


# ----- stop ---------------------------------------------------------------------------------

_POLITE: Final = _set(
    "please pls plz ji yaar sir madam bhai now all it this ab bas sab ye yeh kripya ok okay "
    "mujhe muje mereko hume humko hame mala aamhala again thanks thank you sab kuch kuchh "
    "कृपया अब सब ये यह हे आता जी मुझे हमें मला आम्हाला धन्यवाद प्लीज"
)
_STOP_ALONE: Final = frozenset(
    (
        "stop",
        "stopp",
        "स्टॉप",
        "stop karo",
        "stop kar do",
        "no message",
        "no messages",
        "unsubscribe",
        "opt out",
        "band",
        "band karo",
        "band kar do",
        "band kijiye",
        "band kare",
        "band kariye",
        "band kara",
        "mat bhejo",
        "mat bhejiye",
        "mat bhejna",
        "thambva",
        "बंद",
        "बंद करो",
        "बंद करें",
        "बंद कर दो",
        "बंद कीजिए",
        "बंद कर दीजिए",
        "बंद कर दीजिये",
        "बंद करा",
        "मत भेजो",
        "मत भेजिए",
        "थांबवा",
        "पाठवू नका",
        # Gujarati, Bengali, Punjabi, Tamil, Telugu, Kannada
        "બંધ કરો",
        "বন্ধ করুন",
        "বন্ধ করো",
        "ਬੰਦ ਕਰੋ",
        "நிறுத்து",
        "நிறுத்துங்கள்",
        "ఆపండి",
        "ನಿಲ್ಲಿಸಿ",
    )
)
# These stop also as one sentence of a longer message ("Not interested. Stop.").
_STOP_IN_PART: Final = frozenset(
    words
    for words in _STOP_ALONE
    if words.startswith(("stop", "unsub", "opt", "band ", "बंद ", "थांबवा"))
)
_MSG: Final = r"(?:message|messages|msg|msgs|mesej|sms|whatsapp)"
_MSG_D: Final = r"(?:[mम]ैसेज|मेसेज|मॅसेज|मेसेजेस|संदेश|एसएमएस|व्हाट्सएप|व्हाट्सअप)"
# As people type them; read the same in a stop.
_SPELLED: Final[dict[str, str]] = {
    "bandh": "band",
    "bnd": "band",
    "बन्द": "बंद",
    "kro": "karo",
    "krna": "karna",
    "kr": "kar",
    "krdo": "kar do",
    "kardo": "kar do",
    "karwa": "kar",
    "mt": "mat",
}
_STOP_SAID: Final = _words(
    r"unsubscribe",
    r"(?:said|told|asked|asking|saying)(?: (?:you|u|them|already|to|please))* stop$",
    r"(?:don't|dont|do not|no longer) (?:want|wish)(?: (?:to|get|receive|have|any|more|your|"
    r"these|such|further|promotional|marketing|whatsapp))* (?:messages?|msgs?|sms|texts?)",
    r"(?:disturb|pareshan|tang|spam) (?:mat|na) (?:karo|kare|karein|karna|kijiye|kariye)",
    r"(?:परेशान|डिस्टर्ब|तंग) (?:मत|ना|न) (?:करो|करें|करना|कीजिए|कीजिये)",
    r"त्रास (?:देऊ|देउ) (?:नका|नकोस)",
    r"(?:મેસેજ|মেসেজ|ਮੈਸੇਜ|மெசேஜ்?|మెసేజ్|ಮೆಸೇಜ್)\S* (?:\S+ ){0,3}(?:બંધ કરો|বন্ধ করুন|বন্ধ করো|"
    r"ਬੰਦ ਕਰੋ|நிறுத்து|நிறுத்துங்கள்|ఆపండి|ನಿಲ್ಲಿಸಿ)",
    r"tras (?:deu|deau|dyu) (?:naka|nako|nakos)",
    r"opt (?:me )?out",
    r"leave me alone",
    r"(?:remove|delete) (?:me|my (?:number|name|contact))",
    r"no more (?:messages|msgs|texts|sms|whatsapp)",
    r"(?:don't|dont|do not|never) (?:ever )?(?:message|msg|text|contact|disturb|bother|spam|"
    r"whatsapp|sms)(?: (?:me|us|again|here|anymore|any more).*)?",
    r"(?:don't|dont|do not|never) (?:ever )?send (?:\S+ ){0,5}(?:messages?|msgs?|sms|texts?|"
    r"anything|whatsapps?)",
    rf"{_MSG} (?:\S+ ){{0,2}}(?:mat|nahi|nhi|nahin|na)(?: (?:karo|kare|karein|karna|kijiye|"
    r"kariye|bhejo|bheje|bhejna|bhejiye|bhejiyega))",
    rf"{_MSG} (?:mat|nahi chahiye|nhi chahiye|nahin chahiye)",
    rf"(?:mat|na) (?:bhejo|bhejna|bhejiye|karo) (?:\S+ )?{_MSG}",
    rf"{_MSG} (?:\S+ ){{0,3}}band (?:kar|karo|kare|karein|karna|kijiye|kariye|kara)",
    rf"band (?:karo|kare|karein|kijiye|kariye|kara|kar do) (?:\S+ ){{0,2}}{_MSG}",
    rf"बंद (?:करो|करें|कीजिए|कीजिये|करा|कर दो) (?:\S+ ){{0,2}}{_MSG_D}",
    rf"{_MSG} (?:\S+ ){{0,2}}(?:naka|nako|nakos|thambva|thambava)",
    rf"{_MSG_D} (?:\S+ ){{0,2}}(?:मत|ना|न|नहीं) (?:भेजो|भेजिए|भेजिये|भेजना|भेजें|करो|करें|"
    r"कीजिए|कीजिये|करना)",
    rf"मत (?:भेजो|भेजिए|भेजिये|भेजना|भेजें) (?:\S+ )?{_MSG_D}",
    rf"{_MSG_D} (?:\S+ ){{0,3}}बंद (?:कर|करो|करें|करना|कीजिए|कीजिये|करा)",
    rf"{_MSG_D} (?:\S+ ){{0,2}}(?:नका|नको|नकोस|नये|थांबवा|नहीं चाहिए)",
)
_STOP_DOING: Final = _words(
    r"stop (?:\S+ ){0,2}(?:messaging|messages|message|msgs?|msging|texting|texts|sending|sms|"
    r"spam|spamming|contacting|disturbing|bothering|whatsapp|promotions?|promotional|marketing)"
)
# "Why do you never message me": they miss our messages.
_MISSES_US: Final = re.compile(
    r"(?:(?<!\S)why(?!\S).*|(?<!\S)(?:you|i|we) )(?:don't|dont|do not|never|do you never)"
    r"(?! (?:want|wish))(?!\S)"
)
_NO_MORE: Final = _words(r"again|anymore|any more|ever")
_ABOUT_STOPPING: Final = _set("why when did have has don't dont not never didn't")


def stop(text: str | None) -> bool:
    """They asked to stop: the message, or a sentence of it, says only that, or it plainly
    says no more messages."""
    if not text:
        return False
    asked = "?" in text
    parts = [
        " ".join(_SPELLED.get(word, word) for word in part.split()).strip()
        for part in clauses(text)
    ]
    whole = _without(" ".join(parts), _POLITE)
    if whole in _STOP_ALONE and not (asked and whole not in ("stop", "unsubscribe")):
        return True
    for part in parts:
        if not asked and _without(part, _POLITE) in _STOP_IN_PART:
            return True
        if _STOP_SAID.search(part) and (not _MISSES_US.search(part) or _NO_MORE.search(part)):
            return True
        doing = _STOP_DOING.search(part)
        if doing and not _ABOUT_STOPPING & set(part[: doing.start()].split()):
            return True
    return False


# ----- a plain no, and a later yes ------------------------------------------------------------

_NO_FILLERS: Final = _POLITE | _set(
    "abhi right sorry koi bhi hai hu hoon ha haan ho hi hello ye wo woh main hum we i "
    "अभी कुछ भी है हैं काही ते आत्ता सध्या नमस्ते"
)
_NO_ALONE: Final = frozenset(
    (
        "nahi chahiye",
        "nhi chahiye",
        "nahin chahiye",
        "nahi lena",
        "nhi lena",
        "nahi karna",
        "nako",
        "नहीं चाहिए",
        "नहीं चाहिये",
        "नहीं लेना",
        "नको",
        "not required",
        "not needed",
        "no need",
        "not looking",
        "maine le liya",
        "humne le liya",
    )
)
_NO_SAID: Final = _words(
    r"(?:not|no longer|never|isn't|aren't) (?:\S+ )?int(?:e)?rest(?:e)?d"
    r"(?! in (?!this|it|any|your|buying|that))",
    r"(?:do not|don't|dont|doesn't|does not|no longer) (?:\S+ )?(?:require|need|want)"
    r"(?: (?:this|it|that|any|anything|your services?)(?: \S+){0,2})?$",
    r"not for (?:us|me)(?: (?:right )?now| anymore| at the moment)?",
    r"no,? thanks?(?: you)?",
    r"no interest(?! (?:emi|loan|rate|cost|charges?))",
    r"(?:not|no longer) looking for (?:this|it|any|anything)(?: \S+)?$",
    r"already finali[sz]ed(?: \S+){0,3}",
    r"kah[ia]n? aur (?:\S+ )?(?:le|kar) (?:liya|li)",
    r"liya (?:hai )?kah[ia]n? aur",
    r"रस (?:नाही|नहीं)",
    r"already (?:bought|purchased)(?: \S+){0,3}",
    r"already (?:joined|have (?:one|a vendor|a supplier))$",
    r"(?:khareed|kharid|(?:flat|ghar|plot) le) (?:liya|li)(?: hai)?$",
    r"(?:joined|bought|took|taken|chose|chosen) (?:another|other|somewhere|elsewhere)(?: \S+){0,3}",
    r"(?:dusr[aie]|doosr[aie]|dusri|kahin aur|kahi aur) (?:\S+ ){0,4}(?:liya|li|liye|gaya|gayi)",
    r"interest(?:ed)? (?:nahi|nhi|nahin)(?: (?:hai|hu|hoon|hain))?",
    r"[zj]ar(?:u|oo)?rat (?:nahi|nhi|nahin)(?: (?:hai|hain))?",
    r"garaj (?:nahi|nahiye)",
    r"(?:जरूरत|आवश्यकता|इंटरेस्ट|इंटरेस्टेड|रुचि|दिलचस्पी) नहीं(?: (?:है|हूं|हूँ))?",
    r"(?:गरज|आवश्यकता|इंटरेस्ट|इंटरेस्टेड) (?:नाही|नाहीये)(?: आहे)?",
)
_ONE_THING_ONLY: Final = _words(
    r"but",
    r"only",
    r"instead",
    r"lekin",
    r"magar",
    r"sirf",
    r"later",
    r"baad (?:mein|me)",
    r"nantar",
    r"लेकिन",
    r"सिर्फ",
    r"फक्त",
    r"पण",
    r"बाद में",
    r"नंतर",
)


# "Parking ki zarurat nahi": one thing they don't need. "Flat chahiye": they do want something.
_NEED_OF: Final = _words(r"(?:ki|की|ची|chi) (?:[zj]ar(?:u|oo)?rat|जरूरत|आवश्यकता|गरज|garaj)")
_WANTS: Final = _words(r"(?<!nahi )(?<!nhi )(?<!nahin )chahiye", r"(?<!नहीं )चाहिए", r"पाहिजे|हवा आहे")


def not_interested(text: str | None) -> bool:
    """A plain no to the whole offer: not a no to one thing, not "later", not a question."""
    if not text or "?" in text:
        return False
    parts = clauses(text)
    if _any(parts, _ONE_THING_ONLY) or _any(parts, _NEED_OF) or _any(parts, _WANTS):
        return False
    return any(_without(part, _NO_FILLERS) in _NO_ALONE or _NO_SAID.search(part) for part in parts)


_YES_START: Final = frozenset(("start", "unstop", "subscribe", "start again", "resume"))
_YES_WRITE: Final = _words(
    r"(?:you can|you may|please|pls|plz|ok to|okay to) (?:\S+ )?(?:message|msg|text|whatsapp)"
    r"(?: me)?(?: \S+){0,4}",
    rf"{_MSG} (?:\S+ )?(?:karo|bhejo|kar sakte|bhej sakte|kar do|bhej do)(?: \S+)?",
    rf"{_MSG_D} (?:\S+ )?(?:करो|भेजो|भेज सकते|कर सकते|पाठवा|करा)(?: \S+)?",
)
# After a stop the whole message must be that leave: "message me the brochure" is not.
_YES_LEAVE: Final = _words(
    r"(?:can|may) (?:message|msg|text|whatsapp)(?: me)?(?: any ?time)?",  # "you" is a filler
    r"(?:ok to |okay to )?(?:message|msg|text|whatsapp) me(?: any ?time)?",
    rf"{_MSG} (?:karo|bhejo|kar sakte|bhej sakte|kar do|bhej do)(?: ho| hai| hain)?",
    rf"{_MSG_D} (?:करो|भेजो|भेज सकते|कर सकते|पाठवा|करा)(?: हो| हैं)?",
)
_YES_FILLERS: Final = _POLITE | _set("you yes haan han aap हाँ हां हो आप")
_YES_ALONE: Final = _set("yes haan han haa हाँ हां हो interested")
_YES_AFTER_NO: Final = _words(
    r"(?:yes|haan|now|ab|still|am|i'm) (?:\S+ ){0,2}interested",
    r"interested (?:now|hu|hoon|hai|again)",
    r"(?:अब|हाँ|हां) (?:\S+ ){0,2}(?:चाहिए|इंटरेस्टेड)",
)


def says_yes(text: str | None, *, after: str) -> bool:
    """Their own later yes: after a stop only plain leave to write to them; after a "not
    interested" also a yes or "interested now"."""
    if not text or stop(text) or not_interested(text):
        return False
    parts = clauses(text)
    whole = _without(" ".join(parts), _POLITE)
    if whole in _YES_START:
        return True
    if after == "stop":
        leave = _without(" ".join(parts), _YES_FILLERS)
        return "?" not in text and _YES_LEAVE.fullmatch(leave) is not None
    if _any(parts, _YES_WRITE):
        return True
    return whole in _YES_ALONE or _any(parts, _YES_AFTER_NO)


# ----- a plain thanks, or ok ---------------------------------------------------------------------

_THANKS: Final = _set(
    "thanks thank thankyou thanku thankx thanx thnx thnks thx tnx tysm ty tq dhanyavaad dhanyavad "
    "dhanyawaad dhanyawad dhanywad dhanyvad shukriya shukria aabhar abhar aabhari abhari "
    "धन्यवाद धन्यवाद् शुक्रिया आभार आभारी थैंक थैंक्स थैंक्यू थँक थँक्स थँक्यू थॅंक थॅंक्स थॅंक्यू थॅन्क्स"
)
_OK: Final = _set(
    "ok okay okey okie oky okk okkk k kk noted alright fine cool understood theek thik thk teek "
    "theekh thikay thikey thikhai theekhai accha acha achha achchha achcha samjha samajla "
    "bara barr chalel ओके ठीक अच्छा बरं बर चालेल समझा समजलं समजले"
)
# What stands beside them and asks nothing.
_BESIDE: Final = _set(
    "sir sirji madam mam maam ma'am ji bhai bhaiya dada tai dear team you u so very much a lot "
    "many and aur ani aani all it is that's thats this i we am got hmm great good nice perfect "
    "super bye h hai he hain aahe ahe hu hoon bahut bahot khup khoop aapka aapko apka apko "
    "tumche tumcha tumhala aple sab gaya gayi samajh "
    "सर मैडम मॅडम जी भाई है हैं हूं आहे आहोत बहुत खूप आपका आपको आपके आपले तुमचे तुमचा तुम्हाला और आणि सब समझ गया गई"
)
# What they thank for, only with a word that says so: "thanks for the details" is a thanks,
# "ok, details" and "🙏 details" ask for them.
_THANKED_FOR: Final = _set(
    "the your information info details detail help reply response update support time quick "
    "message sharing kariye mahiti jankari madad माहिती जानकारी मदद मदत"
)
_FOR_IT: Final = _set("for ke ki liye mahitibaddal baddal badal के की लिए माहितीबद्दल बद्दल मदतीबद्दल")
_FINE: Final = frozenset("👍👌")
_GLAD: Final = frozenset("🙏👍👌😊🙂😀😃😄😁🤝👏✅❤♥☺💐🌹✨🎉")


def acknowledges(text: str | None) -> Literal["thanks", "ok"] | None:
    """They only say thanks, or ok: every word says so, nothing is asked. "Ok, price?", "no
    thanks" and "yes" are something else."""
    if not text or "?" in text:
        return None
    signs = {char for char in text if unicodedata.category(char) == "So"}
    if signs - _GLAD:
        return None
    parts = [clause.split() for clause in clauses(text)]
    for words in parts:
        thanked = bool(_THANKS.intersection(words) and _FOR_IT.intersection(words))
        beside = _BESIDE | _THANKED_FOR | _FOR_IT if thanked else _BESIDE
        # "Is it ok" asks, with or without its question mark.
        if set(words) - _THANKS - _OK - beside or words[0] == "is":
            return None
    said = {word for words in parts for word in words}
    if said & _THANKS or "🙏" in signs:
        return "thanks"
    return "ok" if said & _OK or signs & _FINE else None


def agrees(text: str | None) -> bool:
    """The thanks or ok that says ok: behind an offer of ours it is a yes ("ok thanks")."""
    if acknowledges(text) is None:
        return False
    return bool(_FINE.intersection(text or "") or _OK & set(" ".join(clauses(text or "")).split()))


_QUESTION: Final = _words(
    r"what|when|where|which|who|whose|why|how|can|could|do|does|is|are|will|would",
    r"kya|kab|kaha|kahan|kaise|kaisa|kitn[aei]|kaun|kyu|kyun|kay|kadhi|kuthe|kasa|kase|kashi|kiti|kon",
    r"क्या|कब|कहां|कहाँ|कैसे|कैसा|कितन[ाेी]|कौन|क्यों|काय|कधी|कुठे|कसे|कसा|कशी|किती|कोण|का$",
)


def asks_something(text: str | None) -> bool:
    return bool(text) and ("?" in (text or "") or _any(clauses(text or ""), _QUESTION))


# A question of ours that one word answers. "Morning or evening?" and "which day?" need more.
_ASKS_WHAT: Final = _words(
    r"what|when|where|which|who|whose|why|how|or",
    r"kab|kaha|kahan|kaise|kaisa|kitn[aei]|kaun\w*|kyu|kyun|kay|kadhi|kuthe|kas[aei]|kashi|kiti|kon\w*|"
    r"ya|kinva|(?<=\S )kya(?= \S)",
    r"कब|कहां|कहाँ|कैसे|कैसा|कितन[ाेी]|कौन\S*|क्यों|काय|कधी|कुठे|कसे|कसा|कशी|किती|कोण\S*",
    r"या|किंवा|(?<=\S )क्या(?= \S)",
    r"(?:kya|क्या) (?:time|samay|naam|budget|plan|problem|समय|नाम|बजट|प्लान)",
    # "Could you tell us your city?" asks for the city.
    r"(?:can|could|would|will) (?:you|u) (?:please |kindly )?"
    r"(?:tell|share|send|let|say|give|confirm)",
    r"(?:may|can|could) (?:i|we) (?:please )?(?:know|have|ask|get)",
    r"any (?:other |more )?(?:questions?|doubts?)",
)
_ASKS_IF: Final = _words(
    r"(?:shall|should|can|could|would|may|will|do|does|did|are|is|have|has) "
    r"(?:i|we|you|u|it|this|that|the|your|our|there)",
    r"^(?:kya|क्या)|(?:ka|kya|का|क्या)$|(?:theek|thik|ok|okay|ठीक) (?:hai|rahega|है|रहेगा|aahe|आहे)",
    r"chahenge|chahoge|chalega|chalegi|chalel|sakte (?:hai|hain|ho)",
    r"चाहेंगे|चलेगा|चलेगी|चालेल|सकते (?:हैं|हो)",
    r"(?:kar|rakh|bhej|dikha|mil|bula|de|le)(?:u|un|oon|oo|ein|en|e| lein| len| dein| den)$",
    r"(?:कर|रख|भेज|दिखा|मिल|बुला)(?:ूं|ूँ|ू|ें|एं|ऊं|ऊँ| लें| दें)$",
)


def asks_yes_or_no(text: str | None) -> bool:
    """Our words end in a question that a plain yes answers: "Shall we start the trial?"."""
    said = plain(text or "").rstrip()
    if not said.endswith("?"):
        return False
    last = re.split(r"(?<=[.!?\u0964\n])(?!\d)\s*", said.rstrip("?"))[-1]
    if re.search(r"\S/\S", last):
        return False  # "Weekday/weekend?"
    parts = clauses(last)
    return _any(parts, _ASKS_IF) and not _any([" ".join(parts)], _ASKS_WHAT)


# Words of ours that wait for a yes; many people leave the question mark out. "Tell us if you
# need anything" waits for nothing.
_OFFERS: Final = _words(
    r"^(?:\S+ )?(?:shall|should|can|could|would|may|will|do|did|are|have) (?:i|we|you|u)",
    r"^(?:what|when|where|which|who|how)(?! (?:you|u)(?!\S))",
    r"(?:we|i) can|(?:please|pls|plz) (?:confirm|reply|choose)",
    r"kya|kab|kaha|kahan|kaise|kitn[aei]|kaun|kauns[aei]|kay|kadhi|kuthe|kasa|kase|kashi|kiti|ka$",
    r"chahenge|chahoge|sakte|chalega|chalel",
    r"(?:kar|rakh|bhej|dikha|mil|bula|de|le|pathav|thev|dakhav|bhet|sang)"
    r"(?:u|un|oon|oo|e|en|ein|uya|uyat| lete hain| lein| len| dete hain| dein| den|te hain)$",
    r"क्या|कब|कहां|कहाँ|कैसे|कितन[ाेी]|कौन|कौनस[ाेी]|काय|कधी|कुठे|कसे|कशी|किती|कोण|का$",
    r"चाहेंगे|सकते|चलेगा|चालेल",
    r"(?:कर|रख|भेज|दिखा|मिल|बुला|पाठव|ठेव|दाखव|भेट|सांग)"
    r"(?:ूं|ूँ|ू|ें|एं|ऊं|ऊँ|ूया|ूयात|ते हैं| लेते हैं| देते हैं| लें| दें)$",
)


def leaves_open(text: str | None) -> bool:
    """We asked or offered something: an "ok" behind it is an answer."""
    return "?" in (text or "") or _any(clauses(text or ""), _OFFERS)


# ----- who should answer ------------------------------------------------------------------------

_TIME: Final = _words(
    r"(?:at |by )?\d{1,2}(?::\d\d)? ?(?:am|pm|baje|बजे|वाजता|o'clock)",
    r"at \d{1,2}(?::\d\d)?",
    r"(?:किती )?वाजता",
    r"tomorrow|today|tonight|weekend|morning|evening|afternoon|next week",
    r"(?:mon|tues|wednes|thurs|fri|satur|sun)day",
    r"kal|aaj|parso|shaam|subah|dopahar|udya|sakali|sandhyakali",
    r"कल|आज|परसों|शाम|सुबह|दोपहर|उद्या|सकाळी|संध्याकाळी",
    r"(?:सोम|मंगल|मंगळ|बुध|गुरु|शुक्र|शनि|रवि)वार\S*",
)
_CALL: Final = _words(
    r"call (?:me|back|karo|kar do|kar lo|kijiye|kare|karna|kariye|kara)",
    r"(?:give|get) (?:me )?a call",
    r"(?:phone|fon) (?:me|karo|kar do|kijiye|kare|karna|kariye|kara)",
    r"(?:कॉल|फोन) (?:करो|करें|कीजिए|कीजिये|करा|कर दो|करना)",
)
_HUMAN: Final = _words(
    r"(?:talk|speak|chat|connect)(?: \S+){0,3} (?:someone|somebody|person|human|agent|manager|"
    r"representative|executive|team|owner)",
    r"(?:want|need|get|give|real|actual|live)(?: (?:me|to|a|an|the|some)){0,2} (?:human|agent|"
    r"representative|person)",
    r"kisi se baat",
    r"(?:insaan|insan|aadmi|manager|owner|malik|sir|madam) se baat",
    r"ins+aa?n (?:hai|chahiye|se)",
    r"(?:real|human) (?:person|being)",
    r"baat karn[iae]",
    r"इंसान(?: से)?",
    r"किसी से बात",
    r"बात करनी",
    r"माणसाशी|माणूस (?:आहे|हवा|पाहिजे)",
    r"man[ua]?s(?:ashi|hashi)|manus (?:aahe|ahe|hava|pahije)",
    r"बोलायच\S*",
)
_HUMAN_ALONE: Final = frozenset(
    (
        *("call", "human", "agent", "manager", "representative", "real person", "person"),
        *("a person", "insaan", "insan", "aadmi", "manus", "माणूस", "व्यक्ती", "व्यक्ति", "आदमी"),
        *("parson", "persan", "vyakti", "maanus", "manushya", "पर्सन", "इंसान", "माणुस", "मनुष्य"),
    )
)


def asks_person(text: str) -> bool:
    """They want a person. A call at a time they name is not one: it gets a polite answer,
    and a person confirms the time (``wants_time``)."""
    parts = clauses(text)
    if _any(parts, _HUMAN) or _without(" ".join(parts), _POLITE) in _HUMAN_ALONE:
        return True
    return _any(parts, _CALL) and not _any(parts, _TIME)


_VISIT: Final = _words(
    r"(?:site )?visit(?:ing)?",
    r"come|appointment|meeting|demo",
    r"aa(?:na|u|un|yenge|enge|unga|ungi)?|aa sakt[eai]|dekhn[aei]|milna",
    r"विजिट|भेट|येऊ|आना|आऊं|देखना|देखने|बघायच\S*|पाहायच\S*|मिलना",
)
_WISH: Final = _words(
    r"want|wish|like to|can (?:i|we)|book|schedule|arrange|karna|karni|chahta|chahti|chahiye",
    r"करना|करनी|चाहता|चाहती|चाहिए|आहे",
)


def wants_visit(text: str) -> bool:
    return _any(clauses(text), _VISIT)


def wants_call(text: str) -> bool:
    return _any(clauses(text), _CALL)


def wants_time(text: str | None) -> bool:
    """A call or a visit they ask for: whatever is answered, a person confirms the time."""
    if not text:
        return False
    parts = clauses(text)
    timed = _any(parts, _TIME)
    return (_any(parts, _CALL) and timed) or (_any(parts, _VISIT) and (timed or _any(parts, _WISH)))


# "I paid for another software", "ek company ko paise diye the": somebody else had that money.
_THEIR_KIND: Final = (
    r"(?:softwares?|apps?|applications?|compan(?:y|ies)|tools?|agenc(?:y|ies)|courses?|platforms?|crm|"
    r"vendors?|firms?|providers?|institutes?|सॉफ्टवेयर|सॉफ्टवेअर|ऐप|एप|ॲप|अॅप|कंपनी|कम्पनी|टूल|एजेंसी|"
    r"एजन्सी|कोर्स|प्लेटफॉर्म|प्लॅटफॉर्म|इंस्टीट्यूट)"
)
_ANOTHER: Final = (
    r"(?:another|other|different|dusr[aeiy]\w*|dus[ae]r[aeiy]\w*|doosr[aeiy]\w*|दूसर\S*|दुस[रऱ]\S*)"
)
_OF_OTHERS: Final = re.compile(
    rf"(?<!\S)(?P<who>{_ANOTHER}|one|some|(?<=paid )an?|ek|eka|kisi|kunya|kontya|"
    r"एक|एका|किसी|कुठल्या|कोणत्या) "
    rf"(?:(?:{_ANOTHER}|aur|similar|software|app|online|it|crm|sales|marketing|और|"
    r"सॉफ्टवेयर|सॉफ्टवेअर) )"
    rf"{{0,2}}{_THEIR_KIND}(?P<case>la|ला)?(?!\S)"
)
_IS_ANOTHER: Final = re.compile(rf"(?<!\S){_ANOTHER}(?!\S)")
_OUR_OWN: Final = _set(
    "my our meri mere mera hamari hamare apni apne mazi majhi amchi मेरी हमारी अपनी माझी"
)
_MEANS: Final = _set("from via through using with by")  # what they paid with
# Behind the name: "company se", "company ne payment kiya", "platform fee". The payer, the way or
# a price of ours, no payee.
_PAYS: Final = _set(
    "se ne ni varun madhun has have fee fees charge charges subscription account "
    "से ने नी वरून मधून फीस फी"
)
# "Another software ke liye": the thing that was bought, and it may be a second one of ours.
_BOUGHT: Final = _set("ke ka ki sathi sathee cha chi che chya के का की साठी चा ची चे च्या")
_TO_US: Final = _words(
    r"(?:paid|pay|gave|given|sent|to|from) (?:you|u|ur|your|yours)|your|yours|ur|here",
    r"you (?:gave|sent|told|said|shared)|yaha|yahan|yahaan|ithe|aapne|यहां|यहाँ|इथे|आपने",
    r"aapk[aeiou]\w*|apk[aeio]|tumk[oa]|tumhar[aei]|tumhala|tumch\w*",
    r"आपक\S*|तुमको|तुम्हार\S*|तुम्हाला|तुमच\S*",
)
# Blamed too, not only the other one: "you people are the same".
_BLAMES_US: Final = _words(
    r"(?:you|u) (?:are|r|guys|people|all|also|too|both)|same (?:here|as you|like you)",
    r"aap (?:bhi|log|sab)|tum (?:bhi|log|sab)|tumhi|आप (?:भी|लोग|सब)|तुम (?:भी|लोग)|तुम्ही",
)
# "This app is useless": the one they write to now.
_THIS_ONE: Final = _words(
    r"this|these|here|now|yeh?|yah|ab|abhi|ata|aata|यह|ये|अब|अभी|हे|हा|ही|आता",
)
# They wait for what a payment to us brings, or it went to the wrong one.
_WAITS_FOR_IT: Final = _words(
    r"log ?in|access|activat\w*|receipts?|invoice|screenshot|certificate|otp|password|yet|ajun|"
    r"abhi tak|ab tak|लॉगिन|लॉग इन|रसीद|पावती|अभी तक|अब तक|अजून",
    r"confirmation|when (?:will|do|does|can)|kab|kadhi|kevha|कब|कधी|केव्हा",
    r"mistake|mistakenly|galti|chuk[iu]\w*|गलती|चुक\S*",
)
_REFUND: Final = _words(r"refund|money back|pais[ae] (?:wapas|vapas|parat)|पैसे (?:वापस|परत)")
_LONG_AGO: Final = _words(
    r"before|earlier|previously|ago|last (?:year|time)|pehle|pahle|pehele|aadhi|adhi|purvi",
    r"पहले|आधी|पूर्वी|पिछले|मागे|मागच्या",
)
_NO_GOOD: Final = _words(
    r"useless|no (?:use|good|results?|benefit)|wasted?",
    r"(?:not|never|didn't|didnt) work(?:ing|ed)?",
    r"fraud|scam|cheat(?:ed|ing|ers?)?|bekaa?r|bakwaa?s|faltu|worst|pathetic|third class|ghatiya",
    r"(?:fayda|faida|upyog|kaam) (?:\S+ )?(?:nahi|nahin|nhi|nay)|dhokh?a|jh[uo]o?th?",
    r"lied to (?:me|us)",
    r"बेकार|बकवास|फालतू|घटिया|धोखा|फसव\S*|झूठ|(?:फायदा|उपयोग|काम) (?:\S+ )?(?:नहीं|नाही)",
)
_USED: Final = _words(
    r"used|tried|bought|purchased|(?:payment|use|try) (?:\S+ )?(?:kiy[ae]|kel[aei])",
    r"(?:पेमेंट|यूज|ट्राय) (?:\S+ )?(?:किया|केल\S*)",
)
_MOVES_ON: Final = _words(
    r"will|going to|switch\w*|mov(?:e|ing)|shift\w*|jaunga|jaungi|jaenge|jayenge|jato|jaein",
)


def _elsewhere(clause: str, whole: str) -> bool:
    """This part speaks of money, or trouble, with somebody else's product, not with ours. In
    doubt it is about us: a payment that waits is worse than one looked at for nothing."""
    if _TO_US.search(clause) or _MOVES_ON.search(clause):
        return False
    for found in _OF_OTHERS.finditer(clause):
        ahead = clause[: found.start()].split()[-2:]
        behind = clause[found.end() :].split()[:1]
        paid = bool(_PAID.search(clause))
        if _OUR_OWN.intersection(ahead[-1:]):
            continue
        way = _MEANS.intersection(ahead[-1:]) or _PAYS.intersection(behind)
        if paid and (way or _WAITS_FOR_IT.search(whole)):
            continue
        thing = "for" in ahead or bool(_BOUGHT.intersection(behind))
        if paid and thing:
            # "One course" may be ours: only one that was long ago and no good is not.
            signs = (_NO_GOOD.search(whole) is not None, _LONG_AGO.search(whole) is not None)
            theirs = any(signs) if _IS_ANOTHER.search(found.group(0)) else all(signs)
            if _REFUND.search(whole) or not theirs:
                continue
        return True
    return False


def _about_us(text: str, blame: re.Pattern[str]) -> bool:
    """The hard word is about us: not in a part about somebody else's product, nor right behind
    one ("we paid another company, it was a fraud")."""
    parts = clauses(text)
    whole = " ".join(parts)
    theirs = False
    for part in parts:
        ours = _BLAMES_US.search(part) or _TO_US.search(part)
        about_them = not ours and _elsewhere(part, whole)
        behind_them = (
            theirs
            and not ours
            and not _THIS_ONE.search(part)
            and not blame.search(_NO_GOOD.sub(" ", part))
        )
        if blame.search(part) and not about_them and not behind_them:
            return True
        if ours:
            theirs = False
        elif about_them:
            theirs = any(one.search(part) for one in (_PAID, _USED, _NO_GOOD))
    return False


_COMPLAINT: Final = _words(
    r"complaints?|complain(?:ing)?|refund|fraud|cheat(?:ed|ing|ers?)?|scam",
    r"worst(?! affected)|pathetic|angry|disappointed|legal (?:action|notice|case)",
    r"consumer (?:court|forum)|money back",
    r"police(?! (?:station|chowki|line|colony|quarters?))|(?:file|filing) a case|lied to (?:me|us)",
    r"(?:bad|poor|worst|third class|kharab|bakwas|ghatiya) (?:service|experience|behaviou?r)",
    r"unhappy|ridiculous|pais[ae] (?:wapas|vapas|parat)|पैसे (?:वापस|परत)",
    r"shikayat|dhokh?a|शिकायत|धोखा|तक्रार|फसवणूक|फसव\S*",
    r"(?:not|isn't|aren't) (?:at all )?(?:happy|satisfied)(?! with (?:the )?\d)",
    r"unsatisfied|dissatisfied",
    r"(?:nobody|no one|none of you) (?:ever )?(?:called|came|replied|answered|responded|helped)",
    r"(?:koi|kisi ne) (?:\S+ ){0,2}(?:nahi|nahin) (?:aaya|kiya|diya|bola)|jh[uo]o?th?",
    r"(?:खराब|बेकार|घटिया|वाईट) (?:सर्विस|सेवा|अनुभव)|झूठ|खोटं|खोटे",
)


def complains(text: str) -> bool:
    return _about_us(text, _COMPLAINT)


_ANGRY: Final = _words(
    r"bakwas|bakwaas|bekaa?r|useless|nonsense|rubbish|idiots?|stupid|shameless|bewakoof|bevkuf",
    r"fed up|sick of|waste of time|wasting my time|time ?pass|time waste",
    r"how many times|kitni baar|kitne baar|kiti vela|कितनी बार|किती वेळा",
    r"(?:second|third|fourth|fifth|\d(?:nd|rd|th)) time (?:i am|i'm|im|i have|asking|now)|faltu",
    r"nobody (?:replies|answers|responds)|no one (?:replies|answers|responds)|koi jawab nahi",
    r"बकवास|बेकार|फालतू|मूर्ख|वैताग",
)


def angry(text: str) -> bool:
    return _about_us(text, _ANGRY)


_CHILD: Final = _words(
    r"(?:i am|i'm|im) (?:only |just )?(?:[89]|1[0-7]) (?:years?|yrs?) old",
    r"(?:main|mai|mein|mi) (?:abhi |sirf )?(?:[89]|1[0-7]) (?:saal|sal|varsha\S*) "
    r"(?:ka|ki|cha|chi)",
    r"(?:मैं|मी) (?:अभी )?(?:[89]|1[0-7]) (?:साल|वर्ष\S*) (?:का|की|चा|ची)",
    r"(?:i am|i'm|im) (?:a |still a )?(?:minor|child|kid)",
    r"(?:i am|i'm|im) (?:only |just )?(?:[89]|1[0-7])$",
    r"(?:i am|i'm|im|i study) in (?:class|std|standard|grade) (?:[1-9]|1[0-2])(?:th)?",
    r"(?:i am|i'm|im) in (?:the )?(?:[1-9]|1[0-2])(?:th|st|nd|rd) (?:class|std|standard|grade)",
    r"mi (?:[89]|1[0-7]) varsh\S*",
)


def is_child(text: str) -> bool:
    """They say they are under eighteen themselves; a child they write about is not one."""
    return _any(clauses(text), _CHILD)


_PRIVATE: Final = _words(
    r"suicid\S*|kill myself|end my life|want to die|self harm|overdose|heart attack|ambulance",
    r"(?:medical|health) (?:emergency|advice|problem|issue|condition)|side effects?",
    r"which (?:medicine|tablet|dose)|pregnan\S*|diabet\S*|epilep\S*|"
    r"(?:i|he|she|we) (?:have|has|had) (?:\S+ ){0,2}(?:cancer|asthma|surgery|blood pressure)|"
    r"garbhvati|गर्भवती|मधुमेह|शस्त्रक्रिया",
    r"(?:court|legal|police) (?:case|notice|matter|advice|dispute)|high court|stay order|lawyer|"
    r"advocate|vakil|वकील",
    r"आत्महत्या|हार्ट अटैक|एम्बुलेंस|न्यायालय|कोर्ट केस",
)


def is_private(text: str) -> bool:
    """Health or the law: nothing a machine says anything about."""
    return _any(clauses(text), _PRIVATE)


_PAPERS: Final = _words(
    r"aa?dhaa?r(?: card| number| no)?|pan ?card|pan (?:number|no)|passport(?! size)|voter id",
    r"[a-z]{5}\d{4}[a-z]",
    r"driving licen[cs]e|id proof|आधार(?: कार्ड)?|पैन कार्ड|पॅन कार्ड|पासपोर्ट",
)


def gives_papers(text: str) -> bool:
    return _any(clauses(text), _PAPERS)


_BANK: Final = _words(
    r"(?:account|a c) (?:number|no|details)|bank (?:details|account|transfer)|ifsc(?: code)?",
    r"upi(?: id| number)?|g ?pay|google pay|phone ?pe|paytm|qr(?: code)?",
    r"खाता (?:नंबर|क्रमांक)|खाते क्रमांक|बैंक (?:डिटेल\S*|खाता)|बँक (?:डिटेल\S*|खाते)",
)


def names_bank(text: str) -> bool:
    return _any(clauses(text), _BANK)


_URGENT: Final = _words(
    r"urgent(?:ly)?|asap|emergency|immediately|right now|at once|jaldi|turant|abhi|lagech|aattach",
    r"today|aaj|tonight|within (?:an? |the )?hour|i am (?:outside|here|at your (?:office|gate))",
    r"अर्जेंट|जल्दी|तुरंत|अभी|आज|लगेच|आत्ताच|ताबडतोब",
)


def urgent(text: str | None) -> bool:
    """It can't wait for the morning."""
    return bool(text) and _any(clauses(text or ""), _URGENT)


_PAID: Final = _words(
    r"(?:payment|paisa|paise|token|advance|amount|money)(?: \S+){0,2} (?:kar diy?[ai]|done|made|"
    r"bhej diy?a|bheja|de diy?a|transferred|sent)",
    r"(?:i|we|have|already)(?: \S+)? paid",
    r"paid (?:the|my|a|for)",
    # In the order English says it, and what went wrong with it.
    r"(?:made|sent|transferred|deposited|given|gave|received?) (?:\S+ ){0,2}"
    r"(?:payment(?! plans?)|money|token|advance|cheque|check of|amount)",
    r"(?:transferred|deposited|sent you|paid) (?:rs |inr |₹ ?)?\d\S*",
    r"(?:payment|money|amount|paisa|paise|transaction|emi|cheque)(?: \S+){0,3} "
    r"(?:failed|fail|stuck|pending|deducted|debited|bounced?|declined|not received|kat gay[aie])",
    r"(?:payment |money |booking |token )receipts?|receipts? (?:nahi|nahin|not|kab|mili|bhej\S*)",
    r"(?:paisa|paise|payment|token|advance|amount|cheque|check)(?: \S+){0,2} "
    r"(?:bhej diy?e|kar diy?e|de diy?e|diya|diye|dila|dile|kela|kele|pathavl\S*|bharl\S*)",
    r"pay (?:kar (?:diy?[aie]|chuk[aie])|kela|kele)",
    r"(?:पेमेंट|पैसे|टोकन|रक्कम) (?:\S+ ){0,2}(?:कर दिया|कर दिए|भेज दिया|भेज दिए|दे दिए|दिए|केले|"
    r"केलं|केला|भरले|पाठवले|पाठवलं|दिले|कट गए|कट गया|नहीं (?:मिला|मिले)|मिळाले नाही\S*)",
)


def says_paid(text: str) -> bool:
    """They paid us, or tried to. What they paid somebody else is no payment to look for."""
    parts = clauses(text)
    whole = " ".join(parts)
    return any(_PAID.search(part) and not _elsewhere(part, whole) for part in parts)


_DISCOUNT: Final = _words(
    r"discounts?|negotia\S*|cheaper|(?:best|final|last) (?:price|rate)",
    r"(?:for|any|some|a (?:little|bit)|little|bit|much) less|less (?:price|rate|possible)",
    r"lowest (?:price|rate|cost|fee|you can go)",
    r"reduce (?:\S+ )?(?:price|rate|cost|fees?)",
    r"\d+ ?% (?:off|discount|less|kam)",
    r"kam kar\S*|thoda kam|कम कर\S*|कमी कर\S*|डिस्काउंट|सवलत|छूट",
    r"kam (?:ho|hoga|hogi|hoge)|kam ho sak\S*|kami (?:hoil|hou|hoel|honar)\S*",
    r"कम (?:हो|होगा|होगी|होंगे)|कम हो सक\S*|कमी (?:होईल|होइल|होऊ|होणार|होतील)",
)


def bargains(text: str) -> bool:
    return _any(clauses(text), _DISCOUNT)


_PRICE: Final = _words(
    r"prices?|pricing|costs?|charges|fees?|rates",
    r"(?<!you )(?<!to )(?<!please )rate",
    r"how much(?! (?:\S+ )?(?:time|distance|area|space|parking|long|far|land))",
    r"kitn[aei] (?:\S+ )?(?:ka|ki|ke|lagega|lagegi|lagta|padega|padegi|paisa|paise|rupay\S*|"
    r"kharcha?|emi)",
    r"kitn[ae] (?:mein|me|hoga|padta)(?! (?:door|time|area))",
    r"(?:kya|kay) bha?av|bha?av (?:kya|kay|kitna)|quotations?|quote|costing",
    r"kiti (?:\S+ )?(?:la|paise|rupa\S*|kharch)",
    # "Kharch kiti yeil", but not how much they save.
    r"(?:kharcha?|paise|paisa|rupaye|rupay|rakkam) (?:\S+ )?(?:kiti|kitn[aei])"
    r"(?! (?:bach|vach|kam|din|divas|vela|baar)\S*)",
    r"(?:खर्च|खर्चा|पैसे|पैसा|रुपये|रुपए|रक्कम) (?:\S+ )?(?:किती|कितन[ाेी])"
    r"(?! (?:बच|वाच|कम|दिन|दिवस|वेळ|बार)\S*)",
    r"दर (?:काय|किती|क्या)|किती (?:\S+ )?रुपयां\S*",
    r"emi (?:kitn[aei]|amount|per month)",
    r"daam|keemat|kimat|kimmat|कीमत|दाम|किंमत|शुल्क|फीस|फी|भाव|रेट",
    r"कितन[ेाी] (?:\S+ )?(?:का|की|के|लगेगा|लगेगी|पडेगा|पडेगी|रुपये|रुपए|पैसे|खर्च)",
    r"कितीला|किती (?:\S+ )?(?:ला|रुपये|पैसे|खर्च|लागतील|पडेल|पडतील)",
)
_FURTHER: Final = _words(
    r"demo|brochures?|catalog(?:ue)?s?|photos?|pictures?|videos?|floor ?plans?|address",
    r"location|map",
    r"ब्रोशर|फोटो|पता|पत्ता|लोकेशन|डेमो",
)
_OWN_MONEY: Final = _words(
    r"budget|afford|range|under|upto|up to|within|tak|salary|income|bill",
    r"बजट|बजेट|तक|पर्यंत|सैलरी|पगार|बिल",
)


def asks_price(text: str) -> bool:
    """They ask what it costs, or hold an amount against us. Their own budget is neither."""
    parts = clauses(text)
    if _any(parts, _PRICE):
        return True
    return bool(money(text)) and not _any(parts, _OWN_MONEY)


_AND: Final = re.compile(r"(?<!\S)(?:and|also|plus|aur|ani|aani|और|आणि|व)(?!\S)")


def asks_more(text: str) -> bool:
    """Beside the price they ask something else in the same message: "Price for 6 people? And a
    demo?". The other half can be answered."""
    for sentence in re.split(r"(?<=[?!\u0964\n])|(?<=\.)(?!\d)", plain(text)):
        parts = [part for clause in clauses(sentence) for part in _AND.split(clause)]
        rest = [part.strip() for part in parts if not (_PRICE.search(part) or money(part))]
        if _any(rest, _VISIT) or _any(rest, _CALL) or _any(rest, _FURTHER):
            return True
        asked = len(rest) == len(parts) and sentence.strip().endswith("?")
        if asked and any(len(_without(part, _POLITE).split()) > 1 for part in rest):
            return True
    return False


# ----- amounts --------------------------------------------------------------------------------

_UNITS: Final[tuple[tuple[str, int], ...]] = (
    (r"crores?|cr|(?:करोड|कोटी|कोटीं)[\u0900-\u097f]*", 10_000_000),
    (r"lakhs?|lacs?|l|लाख[\u0900-\u097f]*", 100_000),
    (r"thousands?|hazaa?r|k|हजार[\u0900-\u097f]*", 1_000),
)
_UNIT: Final = "|".join(names for names, _ in _UNITS)
_RUPEES: Final = r"rs|rupees?|rupa(?:ye|y|ya|iya|iye)|bucks|dollars?|रुपय[\u0900-\u097f]*|रुपए|रु"
_EACH: Final = (
    r"(?:/|per |an? )\s*(?:day|night|week|month|year|visit|person|head|plate|piece|user|session|"
    r"class|sq)"
)
# What a number counts when it isn't money: hours, days, rooms, sizes.
_COUNTS: Final = (
    r"\s*(?:-|to)?\s*(?:am|pm|a\.m|p\.m|baje|bhk|rk|sq|sqft|km|kw|m|met(?:er|re)s?|mins?|"
    r"minutes?|hrs?|hours?|days?|weeks?|months?|years?|floors?|towers?|flats?|units?|seats?|people|"
    r"guests?|students?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*|बजे|वाजता|दिन|"
    r"दिवस|महीने|महिने)(?![a-z\u0900-\u097f])"
)
_NUMBER: Final = re.compile(
    r"(?:(?P<cur>(?:₹|\$|(?<![a-z])(?:rs|inr|usd|rupees)\.?|रु\.?)\s*)|(?<![\w.,:]))"
    r"(?P<num>\d[\d,]*(?:\.\d+)?)(?![\d:])"
    rf"(?:[\s-]*(?P<unit>{_UNIT})(?![a-z\u0900-\u097f]))?"
    rf"(?P<after>\s*(?:/-|%|percent|per cent|₹|(?:{_RUPEES}|टक्के|प्रतिशत)(?![a-z\u0900-\u097f])"
    rf"|{_EACH}))?"
)
_SPAN: Final = re.compile(
    r"(?<![\w.,:])(\d+(?:\.\d+)?)\s*(?:-|\u2013|to|and|se|or|से|ते|या)\s*\d+(?:\.\d+)?\s*"
    rf"({_UNIT})(?![a-z\u0900-\u097f])"
)
# "The rent is 900": a bare number beside a word for a price.
_PRICED: Final = re.compile(
    r"(?<!\S)(?:prices?|costs?|fees?|rate|rent|emi|charges?|deposit|advance|only|just|keemat|kimat|"
    r"daam|bhav|कीमत|किंमत|फीस|फी|दाम|भाव|रेट)(?: (?:is|are|of|at|from|about|only|just|hai|है|आहे))*"
    rf" (\d{{2,}}(?:\.\d+)?)(?!\d|[:,.]\d)(?!{_COUNTS})"
)
_COUNTED: Final = re.compile(_COUNTS)
# An amount in words ("eighty lakh"): its figure can't be read, only found word for word.
_IN_WORDS: Final = re.compile(
    r"(?<!\S)([^\s\d₹]+ (?:crores?|lakhs?|lacs?|thousand|hazaa?r|करोड|लाख|हजार|कोटी|"
    r"percent|per cent|प्रतिशत|टक्के|rupees|rupaye|रुपये|रुपए))"
    r"(?![a-z\u0900-\u097f])"
)
_SHARE: Final = ("%", "percent", "per cent", "टक्के", "प्रतिशत")


def _times(unit: str | None) -> int:
    return next((by for names, by in _UNITS if unit and re.fullmatch(names, unit)), 1)


def _found(text: str) -> list[tuple[str, bool]]:
    """Every number as (its value, whether it reads as money or a share)."""
    said = plain(text)
    out: list[tuple[str, bool]] = [
        (str((Decimal(m.group(1)) * _times(m.group(2))).normalize()), True)
        for m in _SPAN.finditer(said)
    ]
    for match in _NUMBER.finditer(said):
        digits = match.group("num").replace(",", "")
        after = (match.group("after") or "").strip()
        value = str((Decimal(digits) * _times(match.group("unit"))).normalize())
        if after in _SHARE:
            out.append((f"{value}%", True))
        else:
            out.append((value, bool(match.group("cur") or match.group("unit") or after)))
    out += [(str(Decimal(m.group(1)).normalize()), True) for m in _PRICED.finditer(said)]
    return out


def _stated(known: str) -> set[str]:
    """The values the profile states, without those that count hours, days, rooms or sizes."""
    said = plain(known)
    counted = {
        str(Decimal(m.group("num").replace(",", "")).normalize())
        for m in _NUMBER.finditer(said)
        if not (m.group("cur") or m.group("unit") or m.group("after"))
        and _COUNTED.match(said, m.end())
    }
    found = _found(known)
    priced = {value for value, is_money in found if is_money}
    return priced | ({value for value, _ in found} - counted)


def money(text: str) -> list[str]:
    """The amounts of money and shares a text names."""
    named = [value for value, is_money in _found(text) if is_money]
    return named + _IN_WORDS.findall(" ".join(plain(text).split()))


def unknown_amounts(text: str, known: str) -> list[str]:
    """The amounts, and any number from a thousand up, that ``known`` doesn't state."""
    there, stated = {value for value, _ in _found(known)}, _stated(known)
    out = [
        value
        for value, is_money in _found(text)
        if (is_money and value not in stated)
        or (value not in there and Decimal(value.rstrip("%")) >= 1000)
    ]
    whole = " ".join(plain(known).split())
    out += [
        words for words in _IN_WORDS.findall(" ".join(plain(text).split())) if words not in whole
    ]
    return out


# ----- things said as done ----------------------------------------------------------------------

_DONE: Final = _words(
    r"booked|confirmed|reserved|scheduled|finali[sz]ed|approved|locked",
    r"(?:fixed|arranged) your (?:\S+ )?(?:visit|appointment|meeting|slot|booking|demo|call)",
    r"(?:is|are|been|was|already) paid",
    r"(?:booking|visit|appointment|slot|order|registration) (?:is |has been )?(?:done|fixed|"
    r"set|final|completed?)",
    r"all set for",
    r"payment (?:is |was |has been )?(?:received|done|successful)",
    r"(?:received|got) (?:your|the) (?:payment|token|advance|money|amount)",
)
_DONE_H: Final = _words(
    r"(?:booking|visit|appointment|slot|meeting|demo) (?:confirm|pakk[ai]|fix|final)"
    r"(?: (?:hai|he|ahe|aahe))?",
    r"baje pakk[ai]",
    r"(?:paise|paisa|payment|token) (?:mil|aa) gay[aie]",
    r"(?:बुकिंग|विजिट|भेट|अपॉइंटमेंट|स्लॉट) (?:\S+ )?(?:कन्फर्म|कंफर्म|पक्का|पक्की|फिक्स|निश्चित) "
    r"(?:है|आहे)",
    r"पैसे (?:मिल ग\S*|मिळाल\S*)",
    r"(?:book|booked|booking|confirm|confirmed|fix|pakk[ai]|payment) (?:\S+ )?(?:ho gay[aie]|"
    r"ho gai|hogay[aie]|ho chuk[aie]|kar diy?[ai]|mil gay[aie]|jhal[aie]|zal[aie])",
    r"(?:बुक|बुकिंग|कन्फर्म|कंफर्म|पक्का|पक्की|फिक्स|पेमेंट) (?:\S+ )?(?:हो ग\S*|हो चुक\S*|"
    r"कर दिया|कर दी|मिल ग\S*)",
    r"(?:बुक|बुकिंग|कन्फर्म|पक्का|पक्की|पक्के|निश्चित|पेमेंट) (?:\S+ )?(?:झाल\S*|केल\S*|मिळाल\S*)",
)
# "Once it is confirmed" and "will be confirmed" promise nothing as done.
_IF: Final = _set("once after when until till if before unless")
_NOT_YET: Final = _set("not to be get yet isn't hasn't aren't")


def says_done(text: str, known: str) -> bool:
    """It tells them something is booked, confirmed, approved or paid: only a person knows."""
    facts = " ".join(clauses(known))
    for part in clauses(text):
        if _DONE_H.search(part):
            return True
        for match in _DONE.finditer(part):
            earlier = part[: match.start()].split()
            if _IF & set(earlier) or _NOT_YET & set(earlier[-3:]):
                continue
            if match.group(0) == "approved" and "approved" in facts.split():
                continue
            return True
    return False


# ----- things a draft must not say ----------------------------------------------------------------

_SOFTENS: Final = _words(
    r"(?:a )?(?:bit|little) (?:less|lower|cheaper)|(?:something|much) (?:less|lower|cheaper)",
    r"(?:can|could|will|we'll|may|might) (?:\S+ ){0,2}(?:reduce|lower|negotiate|adjust)",
    r"special (?:price|rate|offer|discount)|better (?:price|rate|deal)|good deal",
    r"work (?:something )?out (?:\S+ )?(?:price|rate|deal)",
    r"(?:thoda |kuch )?(?:kam|kami|adjust) (?:kar|karun|ho|hou) \S+",
    r"(?:थोडा |कुछ )?(?:कम|कमी|एडजस्ट) (?:कर|करून|हो|होऊ) \S+",
)
_HURRIES: Final = _words(
    r"only (?:a )?(?:\d+|few|one|two|three|four|five) (?:\S+ ){0,2}(?:left|remaining|available)",
    r"last (?:few|\d+|one|two|three)(?! (?:days?|weeks?|months?|years?|messages?))",
    r"(?:\d+|few|limited) (?:\S+ ){0,2}(?:left|remaining)|limited (?:\S+ )?(?:seats|units|offer|"
    r"time|period|stock|slots)",
    r"hurry(?: up)?|selling (?:out )?fast|filling fast|offer ends|before it's gone|don't miss",
    r"(?:sirf|fakt|keval) \S+ (?:\S+ )?(?:bache|bacha|bachi|baki|shillak|urle)\S*|jaldi (?:kare|"
    r"karein|kijiye|karo)",
    r"(?:सिर्फ|फक्त|केवल) \S+ (?:\S+ )?(?:बचे|बचा|बची|बाकी|शिल्लक|उरले)\S*|जल्दी (?:करें|कीजिए|करो)",
)
_LEFT: Final = _words(r"left|remaining|available|bache|baki|shillak|बचे|बाकी|शिल्लक|उपलब्ध")
_COUNT_IN: Final = re.compile(r"\d+").findall
_LATER_BY_SOMEBODY: Final = _words(
    r"(?:we|i|they|he|she|team|someone|somebody|person|manager|executive|expert)(?:'ll| will)"
    r"(?: (?:also|then|soon|shortly|personally|get|be able to)){0,2} (?:send|share|forward|mail|"
    r"email|call|ring|phone|contact|reach|arrange|check|connect|write|message|back)",
    r"(?:bhej|likh|bata|call kar|phone kar|contact kar|share kar|check kar)\s?(?:enge|denge|dega|"
    r"dungi|dunga|egi|ega|te hain)",
    r"(?:pathav|kalav|sang|call kar|phone kar)(?:u|to|tat|til|el|til\S*)",
    r"(?:भेज|लिख|बता|संपर्क कर|कॉल कर|फोन कर)\s?(?:ेंगे|एंगे|एगा|ेगा|ेगी|देंगे|ूंगा|ूंगी)",
    r"(?:पाठवू|पाठवतो|पाठवतील|पाठवेल|कळवू|कळवतो|कळवतील|कळवेल|संपर्क करतील|फोन करतील|कॉल करतील)",
)


def _beyond(text: str, known: str, pattern: re.Pattern[str]) -> bool:
    """It says so, and the company's own words don't."""
    facts = " ".join(clauses(known))
    return any(
        match.group(0) not in facts for part in clauses(text) for match in pattern.finditer(part)
    )


def softens(text: str, known: str) -> bool:
    """A hint that the price could come down: only a person says so."""
    return _beyond(text, known, _SOFTENS)


def hurries(text: str, known: str) -> bool:
    """A hurry the company never wrote down ("only 2 left"). How many are left may be said in
    other words when the company says so itself."""
    if not _beyond(text, known, _HURRIES):
        return False
    said = {n for part in clauses(text) for m in _HURRIES.finditer(part) for n in _COUNT_IN(m[0])}
    stated = {n for part in clauses(known) if _LEFT.search(part) for n in _COUNT_IN(part)}
    return not said or not said <= stated


_SOMEBODY: Final = (
    r"(?:(?:a|one of|some|the|our) )*(?:we|i|they|he|she|team|someone|somebody|person|people|"
    r"manager|executive|expert|colleague|member|advisor|counsell?or)\b"
)
_HOUR: Final = (
    r"(?:time|timings?|slots?|schedule|appointment|visit|demo|meeting|call|booking|date|day|hour)"
)
_HOUR_H: Final = (
    r"(?:time|timing|samay|vel|slot|appointment|visit|demo|meeting|call|date|समय|टाइम|टाईम|वेळ|स्लॉट|"
    r"अपॉइंटमेंट|विजिट|व्हिजिट|भेट|डेमो|मीटिंग|कॉल|तारीख)"
)
# "Our team will confirm the time": somebody still has to say yes to the hour they named.
_TIME_LEFT_OPEN: Final = re.compile(
    rf"(?:and |then |so )*{_SOMEBODY}(?: [^\s.?!,;]+){{0,8}}?(?: will|'ll| shall)"
    rf"(?: [^\s.?!,;]+){{0,6}}? confirm(?: [^\s.?!,;]+){{0,5}}? {_HOUR}\b"
    rf"|(?:the |your |this |exact )*{_HOUR}(?: [^\s.?!,;]+){{0,2}}? will be confirmed"
    rf"|(?:[^\s.?!,;]+ ){{0,5}}?{_HOUR_H}(?: [^\s.?!,;]+){{0,3}}? "
    r"(?:confirm|pakk[ai]|fix|कन्फ\u093c?र्म|कंफ\u093c?र्म|पक्का|पक्की|निश्चित|नक्की|तय) "
    r"(?:kar(?:ega|egi|enge|ange|unga|ungi|el|til|to|te|u|un|un kalav\w*)|"
    r"kar(?: dega| degi| denge| dunga| lenge| ?ke bata\w*)|kar(?:ta|te|ti) (?:hai|hain|hu|hoon)|"
    r"करेगा|करेगी|करेंगे|करूंगा|करूँगा|करेल|करतील|करतो|करते|करू|करून कळव\S*|करके बताएंगे|"
    r"कर देगा|कर देगी|कर देंगे)(?![a-z\u0900-\u0963\u0966-\u097f])",
    re.IGNORECASE,
)
_JOINS: Final = re.compile(
    r"(?:\s*[,;\u2013\u2014-]|\s+(?:and|but|so|then|aur|ani|aani|lekin|par|pan|और|आणि|व|लेकिन|पण))+"
    r"\s*$",
    re.IGNORECASE,
)
# "Dr." ends no sentence.
_SENTENCES: Final = re.compile(
    r"(?<=[.!?\u0964\n])(?<!\bDr\.)(?<!\bMr\.)(?<!\bMs\.)(?<!\bMrs\.)(?<!\bRs\.)(?<!\bNo\.)(?!\d)",
    re.IGNORECASE,
)
# More is said there than that a time is open: another thing they do, or the hour itself.
_SAYS_MORE: Final = re.compile(
    r"\d|(?<!\S)(?:and|aur|ani|aani|और|आणि|व|(?:sun|mon|tues|wednes|thurs|fri|satur)day|today|"
    r"tomorrow|kal|aaj|udya|कल|आज|उद्या|रविवार\S*|शनिवार\S*)(?!\S)",
    re.IGNORECASE,
)
# Words that stand for nothing without what follows: "Once you pay", "For the demo".
_HANGS: Final = re.compile(
    r"\s*(?:if|once|when|after|before|as|since|for|on|at|about|please|also|agar|jab|jar|jevha|"
    r"अगर|जब|जर|जेव्हा)(?!\S)",
    re.IGNORECASE,
)


def _shorter(sentence: str) -> str:
    """One sentence without the open time; whole where more than that would go."""
    found = None if "?" in sentence else _TIME_LEFT_OPEN.search(sentence)
    if found is None or _HANGS.match(sentence):
        return sentence
    head, tail = sentence[: found.start()], sentence[found.start() :]
    if _SAYS_MORE.search(re.sub(r"^\s*(?:(?:and|then|so)\s+)+", "", tail, flags=re.IGNORECASE)):
        return sentence
    before = _JOINS.sub("", head).rstrip()
    if len(before.split()) < 3:
        return ""  # "Great, our team will confirm the time."
    if before == head.rstrip():
        return sentence  # nothing joins the two: what stands before is no sentence
    end = re.search(r"[.!\u0964]?\s*$", sentence)
    return before + (end.group(0) if end else "")


def without_time_left_open(text: str) -> str:
    """The same words without "a person will confirm the time": who reads and sends them is that
    person. Where nothing else would be left, or more would go with it, they stay as they are."""
    said = _SENTENCES.split(text)
    kept = [_shorter(sentence) for sentence in said]
    if kept == said:
        return text
    out = re.sub(r"[ \t]{2,}", " ", "".join(kept)).strip()
    return out if len(out.split()) >= 3 else text


def promises(text: str | None) -> bool:
    """It tells them that somebody will do something: somebody then has to."""
    return bool(text) and _any(clauses(text or ""), _LATER_BY_SOMEBODY)


# "I'll check and write to you here", "we'll call you", "price bhejta hu": they are told to wait
# for us. "If you tell us" waits for them, and what our product does for them is no promise.
_BACK: Final = (
    r"(?:check|look into|look at|look up|find out|get back|come back|write|tell|inform|update|"
    r"confirm|revert|respond|reply|message|let you know|let u know|ask|send|share|forward|mail|"
    r"email|call|ring|phone|contact|connect|reach out|be in touch|get (?:you|u))"
)
_WILL: Final = (
    r"(?<!you )(?<!app )(?<!ai )(?<!it )(?<!this )(?<!that )(?<!which )(?<!system )"
    r"(?<!software )(?<!tool )(?<!bot )(?:will|shall)|(?!(?:you|it|that|this)'ll)\S+'ll"
)
_DOES: Final = r"(?:check|pata|confirm|reply|update|message|msg|call|phone|contact|share)"
_DOES_D: Final = r"(?:चेक|पता|कन्फर्म|कंफर्म|अपडेट|मैसेज|कॉल|फोन|संपर्क|शेयर)"
_COMES_BACK: Final = _words(
    rf"(?:{_WILL}|ill|let me|going to|gonna)(?! (?:you|u|not|never)(?!\S)) (?:\S+ ){{0,3}}?{_BACK}",
    r"(?:get|getting|come|coming) back to (?:you|u)|revert (?:back|soon|shortly|to (?:you|u))",
    r"(?:am|are|is|i'm|we're|just) (?:checking|looking into|finding out|asking)",
    r"^(?:(?:ok|please|pls|wait|just) )*checking$",
    r"(?:give|allow) (?:me|us) (?:\S+ )?(?:moment|minutes?|mins?|hours?|time|while|day)",
    r"^(?:just |only |bas )?(?:one|1|a|ek) (?:moment|minute|minit|min|sec|second)"
    r"(?: please| pls)?$",
    r"^(?:\d{1,2}|ek|do|don|paanch) (?:moment|minutes?|minit|mins?|sec|seconds?) (?:please|pls|plz|"
    r"wait|ruko|rukiye|dijiye|do|dya|thamba)$",
    r"(?:b[ah]?ta|likh|puch|poochh?|dekh|bol)\S* (?:hu|hun|hoon|hain|he|h)",
    r"bh[ae]?j(?:t[aei]| ?ra?h[aei]) (?:hu|hun|hoon|hain|hai|he|h)",
    r"(?:b[ah]?ta|likh|puch|poochh?|dekh|bol|bh[ae]?j)(?:y?enge|y?ange|unga|ungi|oonga|dunga|dungi|"
    r"denge|y?ega|y?egi)",
    rf"(?:b[ah]?ta|likh|puch|poochh?|dekh|bol|bh[ae]?j|{_DOES} k(?:ar|r))"
    r"(?:ke|kar)? (?:denge|dunga|dungi|doonga|dega|degi|deta|dete|deti)",
    rf"{_DOES} (?:kar|kr)(?:enge|ange|unga|ungi|oonga|ega|egi|"
    r"t[aei] (?:hu|hun|hoon|hain|hai|he|h))",
    r"(?:k[ae]?l[aw]?[vw]|sang|lih|bagh|vichar|patha[vw])"
    r"(?:to|te|toy|tey|u|en|in|ato|ito|tat|til|el|il)",
    rf"{_DOES} kar(?:to|te|toy|tey|u|in|tat|til|el)",
    r"^(?:बस )?(?:एक|1) (?:मिनट|मिनिट)$",
    r"^(?:\d{1,2}|एक|दो|दोन|पांच|पाच) (?:मिनट|मिनिट|मिनिटे|मिनिटं) (?:रुकिए|दीजिए|द्या|थांबा)$",
    r"(?:लिख|बता|देख|पूछ|बोल|भेज)(?:ते हैं|ता (?:हूं|हूँ)|ती (?:हूं|हूँ)|ेंगे|एंगे|येंगे|ेगी|ेगा|एगी|एगा|ूंगा|"
    r"ूंगी|ूँगा|ूँगी|ऊंगा|ऊंगी|ऊँगा|ऊँगी)",
    rf"(?:लिख|बता|देख|पूछ|बोल|भेज|{_DOES_D} कर)(?:कर|के)? (?:देंगे|दूंगा|दूंगी|"
    r"दूँगा|दूँगी|देगी|देगा|देते|देता|देती)",
    rf"{_DOES_D} कर(?:तो|ते|तोय|तेय|तात|तील|ू|ेन|ीन)",
    rf"{_DOES_D} कर(?:ते हैं|ता (?:हूं|हूँ)|ती (?:हूं|हूँ)|ेंगे|ेगी|ेगा|ूंगा|"
    r"ूंगी|ूँगा|ूँगी)",
    r"(?:कळव|सांग|बघ|पाह|तपास|विचार|पाठव)(?:तो|ते|तोय|तेय|तात|तील|ेल|ू|ेन|ीन|ील)",
    r"लिहि(?:तो|ते|तोय|तेय|तात|तील)|लिह(?:ू|ीन|ील|ेन|ेल)",
)
_IF_THEY: Final = re.compile(
    r"(?<!\S)(?:(?:if|once|when|whenever|after|as soon as) (?:you|u)|agar|agr|jab|jar|jevha|"
    r"अगर|जब|जर|जेव्हा)(?!\S)"
)


# "Udya call karu ka": a question, with or without its mark.
_ASKS_LEAVE: Final = re.compile(r"(?<!\S)(?:ka|kya|का|क्या)$|^(?:kya|क्या)(?!\S)")


def comes_back(text: str | None) -> bool:
    """A holding answer: it tells them that we check, or that they hear from us."""
    for sentence in re.split(r"(?<=[.!?\u0964\n])(?!\d)", plain(text or "")):
        parts = clauses(sentence)
        if (
            "?" not in sentence
            and not _IF_THEY.search(" ".join(parts))
            and not _any(parts, _ASKS_LEAVE)
            and _any(parts, _COMES_BACK)
        ):
            return True
    return False
