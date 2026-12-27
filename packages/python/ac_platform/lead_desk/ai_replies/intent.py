"""What a lead's message asks for, read from its words alone, with no model involved.

English, Hindi, Marathi and the Hinglish leads write. Each reading looks at how a word is
used, not only that it is there: "shaam ko dukaan band karo ge kya?" is a question about
opening hours, "band karo" alone is a stop; "my budget is 80 lakh" is an ordinary message,
"kitne ka hai?" asks the price. A reading settles only what can mean one thing: "clients ask
for a discount", "negotiation me haar jata hu" and "pehle ek jagah paisa diya tha" are a sales
person's own story. What none of these readings knows for sure goes to the model.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Callable, Iterable
from decimal import Decimal
from itertools import zip_longest
from typing import Final, Literal

from ac_platform.lead_desk.ai_replies import plain_stops, stops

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


# ----- whose words these are ------------------------------------------------------------------

# Who a seller talks about: "clients bhav puchte hain" is their day at work, no question to us.
_THEIRS: Final = _words(
    r"(?:clients?|customers?|c[au]st[ao]mars?|kastamar|buyers?|prospects?|leads?|dealers?|"
    r"distributors?|retailers?|shopkeepers?|patients?|parents|guests?|tenants|students|"
    r"visitors|candidates|(?<!your )(?<!ur )(?<!aapke )(?<!tumche )agents|"
    r"part(?:y|ies)|sellers|salespeople|salesmen)(?:'s|la|na|ne|ni|cha|chi|"
    r"che|chya|sobat|kade|shi)?",
    r"gra?ha?k\w*|gi?ra+h?a?i?k\w*|(?<!aap )(?<!tum )(?<!tumhi )lo(?:g|k)(?:o|on|a|an\w*)?",
    r"(?<!you )(?<!your )(?<!u )people|they|ve|unhe|unko|tyanna|(?:wo|woh|te) (?:log|lok)",
    r"(?:ग्राहक|गिऱ्हाईक|गिऱ्हाइक|गिर्हाईक|कस्टमर|क्लायंट|क्लाइंट|क्लाएंट|पेशंट|मरीज|डीलर|पेरेंट|पालक|विद्यार्थी|"
    r"लीड|पार्टी)\S*|(?<!आप )(?<!तुम )(?<!तुम्ही )(?:लोग|लोक)\S*|उन्हें|उनको|त्यांना",
)
# "For 5 people", "22 students ka", "how many clients": a number of them, not what they do.
_FOR_THEM: Final = re.compile(
    r"(?<!\S)(?:(?:for|of|to|how many|kitne|kiti|कितने|किती|\d+|do|teen|char|paanch)(?: (?:my|our|"
    r"your|the|all|new|old|\d+)){0,2} (?:people|parents|patients|students|guests|sellers|"
    r"salespeople|clients|customers|leads|log\S*|lok\S*|लोग\S*|लोक\S*|विद्यार्थ\S*|पेशंट\S*)"
    r"|(?:log|logo|logon|lokan|students?|patients?|clients?|customers?|लोगों|लोकां|विद्यार्थ्यां|"
    r"ग्राहकों|ग्राहकां)\S*(?: ke liye|sathi| sathi| के लिए|साठी| साठी))(?!\S)"
)
# What they do: they ask, say, haggle, vanish. Hindi and Marathi verbs by their endings.
_THEY_DO: Final = _words(
    r"asks?|asked|asking|says?|said|saying|tells?|wants?|demands?|expects?|goes?|gone|going|"
    r"leaves?|left|disappear\w*|vanish\w*|ghost\w*|rejects?|refuses?|thinks?|compares?|"
    r"bargains?|haggl\w*|negotiat\w*|pays?|paid|buys?|bought|get|gets|take|takes|give|gives|"
    r"don't|dont|do not|doesn't|never|always|often|usually|sometimes|just|only|mostly|stop|"
    r"stops|picks?|answers?|replies|reply|cut|cuts|keep|cheat\w*|complain|lie|calls?|texts?|"
    r"messages?|comes?|walks?|hang|drop|enquire|won't|can't|will",
    r"\S+(?:te|ta|ti|tat|tey|toy|tay|tayt|tait)|bo+l\S*|keh\S*|kah\S*|pu+c?h\S*|po+c?h\S*|"
    r"mhan\S*|vichar\S*|ma+n?g\S*|bh?a+g\S*|gay\S*|raha|rahe|rahi|aa?y[ae]|nahi|nahin|nhi|"
    r"nahit|sunkar|sunke",
    r"\S+(?:ता|ते|ती|तात|तो|तोय|तायत|तंय)|बोल\S*|कह\S*|पूछ\S*|मांग\S*|माँग\S*|माग\S*|म्हण\S*|"
    r"विचार\S*|भाग\S*|गायब|नहीं|नाही\S*|रहा|रहे|रही|सुनकर|ऐकून",
)
# With these they turn to us, whoever the rest was about.
_ASKS_US: Final = _words(
    r"(?:you|u|your|yours|ur)|(?:give|tell|send|show|help|call) (?:me|us)|i (?:want|need)|"
    r"can i|please|pls|plz|mujhe|muje|mereko|hume|humko|ma+la|aa?mha+la|aa?p|aa?p(?:ka|ke|ki|ko|"
    r"ne|se)|tum\w*|bata(?:o|iye|na|do|iyega)|sang(?:a|al|na)|iska|iski|iske|yacha|yachi|yache",
    r"आप\S*|तुम\S*|मुझे|हमें|मला|आम्हाला|बता(?:ओ|इए|इये|ना|इएगा)|सांगा|इसकी|इसका|इसके|याची|याचा|याचे",
)
_JOINED: Final = re.compile(
    r"(?<!\S)(?:and|but|so|aur|par|lekin|magar|ani|aani|pan|tar|और|पर|लेकिन|आणि|पण)(?!\S)"
)


# Whoever they are, the sentence tells it: a noun of many, and right behind it what those say, ask,
# want or do. "Builders ask for a video", "societywale quotation ghetat", "schools bolte hain".
_OF_MANY: Final = (
    r"(?!(?:prices|rates|fees|charges|costs|details|plans|days|hours|this|yours|us|always|"
    r"sometimes|class|business|process|yes|is|was|has|does)(?!\S))"
)
_OTHERS_DO: Final = _words(
    rf"{_OF_MANY}[a-z]{{3,}}s (?:(?:also|always|often|usually|just|only|all|then|first|still|"
    r"directly|simply|even) )?"
    r"(?:asks?|say|want|tell|take|compare|show|demand|expect|think|bargain|haggle|read|see|reply|"
    r"leave|vanish|disappear|keep|don't|dont|never|won't|request|check|forward)",
    rf"{_OF_MANY}[a-z]{{3,}}s (?:\S+ ){{0,3}}(?:bol|keh|kah|puch|poochh?|pooch|ma+ng|dekh|le|sun|"
    r"dikha|bhej|kar)t[ei] (?:hai|hain|h|hn|rehte|rahte)",
    r"(?<!aap )(?<!tum )(?<!tumhi )(?<!log )(?:[a-z]{3,} ?w[ae]*l(?:e|o|on|yan\w*)|"
    r"[a-z]{3,}wal[ie]) "
    r"(?:\S+ ){0,4}(?:(?:bol|keh|kah|puch|poochh?|pooch|ma+ng|dekh|le|sun|dikha|bhej|kar|jaa?)"
    r"t[ei]|[a-z]{2,}tat|mhan\S+|mag\S+|sang\S+)",
    r"(?<!आप )(?<!तुम )(?<!तुम्ही )\S{2,}(?:वाले|वाल्या|वाल्यां\S*|वालों) (?:\S+ ){0,4}(?:\S+ते|\S+तात)",
    r"(?:बोल|कह|पूछ|मांग|माँग|ले|दिखा|भेज)ते (?:हैं|है|रहते)(?= (?:कि|की|भेज\S*|दिखा\S*|वीडियो|रेट))",
)
_US_THERE: Final = _words(
    r"(?:you|u|your|ur|we|i|aap|aapk\w+|hum|main|mai|tum\w*|amhi|aamhi|kitn[aei]|kiti)",
    r"(?:आप\S*|हम|मैं|तुम\S*|आम्ही|मी|कितन\S|किती)",
)


def _others_do(piece: str) -> bool:
    """The first words are of somebody else, whoever: no word before it says you, we or I."""
    found = _OTHERS_DO.search(piece)
    return found is not None and _US_THERE.search(piece[: found.end()]) is None


def _of_others(parts: Iterable[str]) -> bool:
    parts = list(parts)
    return _any(parts, _THEIRS) or any(
        _others_do(piece.strip()) for part in parts for piece in _JOINED.split(part)
    )


def _tells_of_them(piece: str) -> bool:
    """Their customers, and behind them what those do."""
    if _others_do(piece):
        return True
    said = _FOR_THEM.sub(" ", piece)
    named = _THEIRS.search(said)
    return named is not None and _THEY_DO.search(said, named.end()) is not None


def names_us(text: str | None) -> bool:
    """They blame us ("you people too", what we did now), or want money of us. "All of it was
    wasted. What do you do differently?" turns to us with no word against us."""
    parts = clauses(text or "")
    if _any(parts, _SAYS_NOW) or _any(parts, _MONEY_BACK) or _our_man(text or ""):
        return True
    ours = [part for part in parts if _TO_US.search(part) or _BLAMES_US.search(part)]
    signs = (_WENT_BADLY, _NO_GOOD, _LEFT_THEM, _COMPLAINT, _HARD_TO_REACH)
    return any(_any(ours, one) for one in signs)


def to_us(text: str) -> list[str]:
    """What they say of themselves and to us: without the day of their customers."""
    parts = clauses(text)
    pieces = [piece.strip() for part in parts for piece in _JOINED.split(part)]
    return [one for one in pieces if one and (not _tells_of_them(one) or _TO_US.search(one))]


def _list_of_theirs(piece: str, behind: str) -> bool:
    """ "Customers take the drawing and the rate to a carpenter", with the verb last: the "and"
    stands in a list, and what is behind it is still what they do."""
    if _THEIRS.search(_FOR_THEM.sub(" ", piece)) is None or _US_THERE.search(behind):
        return False
    return _THEY_DO.search(behind) is not None and _ASKS_AMOUNT.search(behind) is None


def _said_to_us(parts: Iterable[str]) -> list[str]:
    """The pieces of a message that aren't about their own customers. What stands behind such a
    piece still is ("clients call nahi uthate aur bhav puchte hain") until they turn to us."""
    out: list[str] = []
    about_them = False
    for part in parts:
        pieces = [one for one in map(str.strip, _JOINED.split(part)) if one]
        for piece, behind in zip_longest(pieces, pieces[1:], fillvalue=""):
            if _tells_of_them(piece) or _list_of_theirs(piece, behind):
                about_them = _TO_US.search(piece) is None
            elif _ASKS_US.search(piece) or _THIS_ONE.search(piece):
                about_them = False
            if not about_them:
                out.append(piece)
    return out


def said_to_us(text: str) -> list[str]:
    """The parts of a message without what they tell of somebody else: whose rate, video or
    catalogue that is needs no list of nouns, the sentence says who asks whom."""
    parts = clauses(text)
    return _said_to_us(parts) if _of_others(parts) else parts


def said_of_others(text: str) -> list[str]:
    """The other half: what they tell that others ask, say or do."""
    parts = clauses(text)
    if not _of_others(parts):
        return []
    ours = set(_said_to_us(parts))
    pieces = [piece.strip() for part in parts for piece in _JOINED.split(part)]
    return [one for one in pieces if one and one not in ours]


def _to_us(parts: list[str], pattern: re.Pattern[str]) -> bool:
    """The words stand in it, and not only in what they tell about their own customers."""
    if not _any(parts, pattern):
        return False
    if not _of_others(parts):
        return True
    return _any(_said_to_us(parts), pattern)


def _without_these(parts: Iterable[str], *patterns: re.Pattern[str]) -> list[str]:
    """The parts without the phrases that only look like the words we look for."""
    out = []
    for part in parts:
        for pattern in patterns:
            part = pattern.sub(" ", part)
        out.append(" ".join(part.split()))
    return out


# ----- stop ---------------------------------------------------------------------------------

_POLITE: Final = _set(
    "please pls plz ji yaar sir madam bhai now all it this ab bas sab ye yeh kripya ok okay "
    "mujhe muje mereko hume humko hame mala aamhala again thanks thank you sab kuch kuchh "
    "कृपया अब सब ये यह हे आता जी मुझे हमें मला आम्हाला धन्यवाद प्लीज"
)
_MSG: Final = r"(?:message|messages|msg|msgs|mesej|sms|whatsapp)"
_MSG_D: Final = r"(?:[mम]ैसेज|मेसेज|मॅसेज|मेसेजेस|संदेश|एसएमएस|व्हाट्सएप|व्हाट्सअप)"


_STOP_SIGN: Final = re.compile(r"(?:\s*\U0001f6d1)+\s*")  # the red sign, and nothing else


def asked_to_stop(text: str | None) -> bool:
    """The whole message is a plain stop command. Only this, a tap on a stop button and a no to
    our "shall we go on?" end the messages for everybody (``plain_stops``)."""
    if not text:
        return False
    if _STOP_SIGN.fullmatch(_UNSEEN.sub("", text)):
        return True
    return plain_stops.command(clauses(text), asked="?" in text)


def plainly_against(text: str | None) -> bool:
    """The older, narrower reading hears a stop too. On such words nothing of ours goes out,
    whatever a model reads in them: a person looks first."""
    if not text:
        return False
    parts = clauses(text)
    return plain_stops.spoke_of_it(parts, asked="?" in text) or plain_stops.short_for_it(parts)


def firm_stop(text: str | None) -> bool:
    """No plain command, and yet they said it: the older word list hears no more messages in it, or
    in a part of it. Everything automatic holds until their yes or a teammate's tap."""
    if not text or asked_to_stop(text):
        return False
    return plain_stops.spoke_of_it(clauses(text), asked="?" in text)


def tapped_stop(text: str | None) -> bool:
    """A button under a message of ours that says stop: whoever taps it means it, so its words are
    read as widely as ever."""
    if not text:
        return False
    return asked_to_stop(text) or plain_stops.spoke_of_it(clauses(text), asked="?" in text)


def stop(text: str | None) -> bool:
    """It sounds like no more messages, in whatever words (``stops``)."""
    return bool(text) and stops.read(clauses(text or ""), asked="?" in (text or "")) == "stop"


def call_only(text: str | None) -> bool:
    """No more messages, but a call: "message mat karo, call karo"."""
    return bool(text) and stops.read(clauses(text or ""), asked="?" in (text or "")) == "call_only"


def may_stop(text: str | None) -> bool:
    """It may be a wish for no more messages, and is no plain command: what is automatic rests, a
    person reads it and may answer. Every reading counts here, also the older one."""
    if not text or asked_to_stop(text):
        return False
    parts, asked = clauses(text), "?" in text
    return (
        stops.read(parts, asked=asked) is not None
        or plain_stops.spoke_of_it(parts, asked=asked)
        or plain_stops.short_for_it(parts)
    )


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
    r"रस (?:नाही|नहीं)",
    r"already (?:joined|have (?:one|a vendor|a supplier))$",
    r"(?:khareed|kharid|(?:flat|ghar|plot) le) (?:liya|li)(?: hai)?$",
    r"interest(?:ed)? (?:nahi|nhi|nahin)(?: (?:hai|hu|hoon|hain))?",
    r"[zj]ar(?:u|oo)?rat (?:nahi|nhi|nahin)(?: (?:hai|hain))?",
    r"garaj (?:nahi|nahiye)|interest(?:ed)? (?:नाही|नहीं)",
    r"(?:जरूरत|आवश्यकता|इंटरेस्ट|इंटरेस्टेड|रुचि|दिलचस्पी) नहीं(?: (?:है|हूं|हूँ))?",
    r"(?:गरज|आवश्यकता|इंटरेस्ट|इंटरेस्टेड) (?:नाही|नाहीये)(?: आहे)?",
)
# They took it from somebody else: a no, unless they tell how badly that went.
_HAS_ANOTHER: Final = _words(
    r"kah[ia]n? aur (?:\S+ )?(?:le|kar) (?:liya|li)",
    r"liya (?:hai )?kah[ia]n? aur",
    r"already (?:bought|purchased)(?: \S+){0,3}",
    r"(?:joined|bought|took|taken|chose|chosen) (?:another|other|somewhere|"
    r"elsewhere)(?: \S+){0,3}",
    r"(?:dusr[aie]|doosr[aie]|dusri|kahin aur|kahi aur) (?:\S+ ){0,4}(?:liya|li|liye|gaya|gayi)",
)
_WENT_BADLY: Final = _words(
    r"(?:doob|dub|dhoob|bud)\S* ?(?:gay\S*|gel\S*)?|barba+d|loss|lost|waste\S*|vaya",
    r"(?:not|never|didn't|didnt|doesn't|no|nahi|nhi|nahin|nay|nothing) (?:\S+ )?(?:help\S*|"
    r"change\S*|"
    r"use[ds]?|work\S*|fayda|faida|result\S*|badl\S*|hua|hui|jhal\S*|zal\S*)",
    r"(?:fayda|faida|upyog|result|kuch|kahi|farak|asar) (?:\S+ ){0,2}(?:nahi|nhi|nahin|nay)",
    r"nobody (?:uses?|used)|koi (?:use|istemal) nahi|(?:koni|konich) (?:\S+ )?vaprat nahi",
    r"डूब\S*|बुडाल\S*|बर्बाद|वाया|(?:फायदा|उपयोग|कुछ|काही|रिजल्ट|फरक|असर) (?:\S+ ){0,2}(?:नहीं|"
    r"नाही)",
    r"(?:last|previous) year|(?:pichl|pichhl|mag)\S* (?:saal|varsh\S*)|(?:liya|li|liye|kela|"
    r"kele) "
    r"(?:tha|thi|the|hota|hote)|पिछले साल|मागच्या वर्षी",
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


_NOT_THEN: Final = r"(?:if|unless|agar|agr|jar|अगर|जर)"
# The "if" of a no: the reason for it ("if it is only talk"), or only when they would write
# ("if I need it", "agar zarurat padi", "if you message again").
_HANGS_ON: Final = _words(_NOT_THEN, r"\S+ (?:asel|nasel|asla|asli|asle) tar|(?:असेल|नसेल|असतील) तर")
_IF_LATER: Final = _words(
    rf"(?:{_NOT_THEN}|when|jab|jevha|जब|जेव्हा) (?:\S+ ){{0,4}}(?:needs?|needed|require\w*|"
    r"changes?|interested|ever|later|future|want|again|message|msg|call|"
    r"[zj]ar(?:u|oo)?rat|garaj|chahiye|chahie|pahije|kabhi|kadhi|lagl[aie]|lag[ae]l?|padl[aie]|"
    r"pad[ie]|hui|mood|man|phir|fir|parat|punha|"
    r"जरूरत|आवश्यकता|गरज|चाहिए|पाहिजे|कभी|कधी|लागल\S*|पडल\S*|पड[ीे]|हुई|फिर|परत|पुन्हा|मन)",
    r"(?:know|sure|see|check|tell|ask|pata|maloom|mahit) (?:\S+ )?if",
)
_IS_ONLY: Final = _words(r"only|just|sirf|fakt|bas|सिर्फ|केवल|फक्त|बस")


def _only_if(parts: list[str], said_no: Callable[[str], bool]) -> bool:
    """The no hangs on something here: "if it is only talk, I'm not interested". A no that stands
    by itself, with an "if" about later behind it, is a no."""
    for place, part in enumerate(parts):
        if _HANGS_ON.search(part) is None or _IF_LATER.search(part) is not None:
            continue
        ahead = any(map(said_no, parts[:place]))
        if said_no(part) or not ahead or _IS_ONLY.search(part):
            return True
    return False


def not_interested(text: str | None) -> bool:
    """A plain no to the whole offer: not a no to one thing, not "later", not a question, and not
    the story of another purchase that went badly."""
    if not text or "?" in text:
        return False
    parts = clauses(text)
    badly = _any(parts, _WENT_BADLY) or _any(parts, _NO_GOOD)

    def no(part: str) -> bool:
        if _without(part, _NO_FILLERS) in _NO_ALONE or _NO_SAID.search(part):
            return True
        return not badly and _HAS_ANOTHER.search(part) is not None

    if not any(map(no, parts)):
        return False
    # "If I need it later I will write": what stands behind such an "if" wants nothing now.
    now = [
        re.sub(r"^(?:but|pan|par|lekin|पण|पर|लेकिन) ", "", part) if no(part) else part
        for part in parts
        if _IF_LATER.search(part) is None or no(part)
    ]
    if any(_any(now, one) for one in (_ONE_THING_ONLY, _NEED_OF, _WANTS)):
        return False
    return not _only_if(parts, no)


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
    if not text or asked_to_stop(text) or may_stop(text) or not_interested(text):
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
    r"kya|kab|kaha|kahan|kaise|kaisa|kitn[aei]|kaun|kyu|kyun|kay|kadhi|kuthe|kasa|kase|kashi|"
    r"kiti|kon",
    r"क्या|कब|कहां|कहाँ|कैसे|कैसा|कितन[ाेी]|कौन|क्यों|काय|कधी|कुठे|कसे|कसा|कशी|किती|कोण|का$",
)


def asks_something(text: str | None) -> bool:
    return bool(text) and ("?" in (text or "") or _any(clauses(text or ""), _QUESTION))


# A question of ours that one word answers. "Morning or evening?" and "which day?" need more.
_ASKS_WHAT: Final = _words(
    r"what|when|where|which|who|whose|why|how|or",
    r"kab|kaha|kahan|kaise|kaisa|kitn[aei]|kaun\w*|kyu|kyun|kay|kadhi|kuthe|kas[aei]|kashi|"
    r"kiti|kon\w*|"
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
    r"^(?:kya|क्या)|(?:ka|kya|का|क्या)$|(?:theek|thik|ok|okay|ठीक) (?:hai|rahega|है|रहेगा|aahe|"
    r"आहे)",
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
    # "Call me line mil gayi" is Hindi: in the call.
    r"(?<!har )(?<!kisi )(?<!is )(?<!us )(?<!ek )(?<!usi )(?<!isi )(?<!pehli )(?<!pehle )call me"
    r"(?! (?:line|clear|kya|kaise|kaun|hi|bhi|sab|use|iska|uska|jo|ye|wo|theek|itna|kitna|"
    r"bata\S*|bol\S*|samjh\S*|samajh\S*|pata|puch\S*|poo?ch\S*|dikh\S*|sun\S*|mil\S*|ho\S*)(?!\S))|"
    r"call (?:back|karo|kro|kr do|kar do|kar lo|kijiye|kare|karna|kariye|kara)",
    r"(?:give|get) (?:me )?a call",
    r"(?:phone|fon) (?:me|karo|kro|kr do|kar do|kijiye|kare|karna|kariye|kara)",
    r"(?:कॉल|फोन|फ़ोन) (?:करो|करें|कीजिए|कीजिये|करा|कर दो|करना)",
    # "Staff phone kar leta hai" tells how it goes there.
    r"(?:call|phone|fon) (?:rakh (?:l|d)\S*|rakho|theva|tharva\S*|kar l(?!et[ai](?!\S))\S*|"
    r"karwa\S*|"
    r"karva\S*|arrange)",
    r"(?:arrange|fix|book|schedule|keep) (?:the |a |my |this )?(?:\S+ )?call",
    r"(?:कॉल|फोन|फ़ोन) (?:रख (?:ल|द)\S*|रखो|ठेवा|ठरव\S*|"
    r"कर ल(?!ेत[ाी](?!\S))\S*|करवा\S*)",
)
# With a day or an hour beside it, a wish to talk is a wish for a call.
_TALK: Final = _words(
    r"(?:call|phone|baat|bat) (?:ho sakt\S*|kar sakt\S*|kar l\S*|karein?|karte|hoil|chalel|hou "
    r"shakt\S*)",
    r"(?:can|could|shall|let us|let's) (?:\S+ )?(?:talk|speak)|bol(?:u|uya)(?: shakt\S*)?",
    r"(?:कॉल|फोन|फ़ोन|बात) (?:हो सकत\S*|कर सकत\S*|कर ल\S*|करें|करते|होईल|चालेल|होऊ शक\S*)|"
    r"बोलू(?:या)?(?: शक\S*)?",
)
_WISHES: Final = (
    r"(?:want|need|like|wish|rather|prefer|can (?:i|we|you|u|someone)|could (?:i|we|you)|may i|"
    r"let me|please|pls|plz|get me|connect me|put me|have to|able to|i'd|possible)"
)
_SOMEONE: Final = (
    r"(?:someone|somebody|persons?|humans?|agent|manager|representative|executive|team|owner|"
    r"founder|expert)"
)
_KISI: Final = (
    r"(?:kisi|kisi (?:insaan|aadmi|person)|insaa?n|aadmi|human|manager|owner|malik|founder|sir|"
    r"madam|team|expert)"
)
_KISI_D: Final = r"(?:किसी|इंसान|आदमी|मैनेजर|मालिक|फाउंडर|सर|मैडम|टीम)"
# "Hotel ke manager se baat hoti hai" tells how it goes.
_HAPPENS: Final = (
    r"(?! (?:shuru|hot[aie]|hu[aie]|nahi|kaise|karn[ae]|karte|karta|karti|शुरू|होत[ाीे]|हु[आईए]|नहीं|"
    r"कैसे|"
    r"करते|करता|करती|करना|करने)(?!\S))"
)
_HUMAN: Final = _words(
    rf"(?:talk|speak|chat|connect)(?: \S+){{0,3}} {_SOMEONE}(?=.*\?)",
    rf"{_WISHES} (?:\S+ ){{0,4}}(?:talk|speak|chat|connect(?:ed)?)(?: \S+){{0,3}} {_SOMEONE}",
    rf"^(?:(?:ok|sorry|no|just) )*(?:talk|speak|connect)(?: \S+){{0,3}} {_SOMEONE}",
    r"(?:want|need|get|give|real|actual|live|asked for)(?: (?:me|to|a|an|the|some)){0,2} "
    r"(?:human|agent|"
    r"representative|person)",
    rf"{_KISI} se (?:\S+ )?(?:baat|ba+t){_HAPPENS}",
    r"ins+aa?n (?:hai|chahiye|se)",
    r"(?:real|human) (?:person|being)",
    r"baat (?:karni|karna|karne) (?:hai|he|h|thi|chah\S*)|baat kar(?:wa|a|va)\S*|aapse baat",
    rf"(?:कोई )?इंसान (?:चाहिए|ही|भेज\S*)|{_KISI_D} से (?:\S+ )?बात{_HAPPENS}",
    r"बात कर(?:नी|ना) (?:है|थी|चाह\S*)|बात करवा\S*|बात करा (?:दो|दीजिए|दें)",
    r"माणसाशी|माणूस (?:आहे|हवा|पाहिजे)",
    r"man[ua]?s(?:ashi|hashi)|manus (?:aahe|ahe|hava|pahije)",
    r"\S*shi (?:\S+ )?bola(?:ych|ich|yach)\S*|bolu (?:dya|de)|(?:\S+शी (?:\S+ )?)?बोलू (?:द्या|दे)",
    r"(?:no|stop|not a|not) (?:bots?|robots?)|(?:no|stop) ai(?: (?:please|pls|replies|answers?|"
    r"chat))*$|bot (?:nako|nahi|नको)",
    r"(?:don't|dont|do not|not|no) (?:\S+ ){0,2}(?:talk|speak|chat|talking|chatting)(?: \S+){0,2} "
    r"(?:bots?|robots?|ai|machines?)|(?:robot|bot|ai|machine) (?:se|shi) (?:\S+ )?(?:baat nah\S*|"
    r"nahi)|(?:रोबोट|बॉट|मशीन) से (?:\S+ )?(?:बात )?नहीं|(?:रोबोट|बॉट|मशीन)शी (?:\S+ )?नाही",
    # "If one wants to talk first, does it cost?" asks about the talk.
    r"बोलायच\S*(?! (?:असेल|असल्यास))",
)
# Somebody of their own they still have to ask, and how one talks: no wish for one of us.
_THEIR_FOLK: Final = _words(
    r"(?:my|our|his|her|their|mere|meri|apne|apni|hamare|maz\w*|majh\w*|aamch\w*|amch\w*) (?:\S+ "
    r")?"
    r"(?:team|manager|boss|owner|partner|sir|madam|staff|malik|founder)",
    r"(?:my|mere|meri|apne|apni)? ?(?:husband|wife|papa|pitaji|father|mother|mummy|bhaiya|bhau|"
    r"pati|patni|navr\w*|bayko\w*|mister|boss|partner|family)(?:shi|la)?",
    r"(?:मेरे|मेरी|अपने|अपनी|हमारे|माझ्या|आमच्या) (?:\S+ )?(?:टीम|मैनेजर|बॉस|मालिक|पार्टनर|सर|मैडम|स्टाफ)",
    r"(?:पिताजी|पापा|पति|पत्नी|मम्मी|भाई|भाऊ|भावा|नवऱ्या|नवर्या|बायको|मिस्टरां|बॉस|पार्टनर|घरच्यां)\S*",
)
_HOW_ONE_TALKS: Final = _words(
    r"how (?:to|do|should|can) (?:i |we )?(?:\S+ )?(?:talk|speak|connect)|(?:when|while|if) (?:i|"
    r"we)",
    r"(?:kaise|kaisa|kya|kas[aei]|kashi|kay) (?:\S+ )?(?:baat|bol\w*)|(?:कैसे|क्या|कसं|कसे|कसा|काय) "
    r"(?:\S+ )?(?:बात|बोल\S*)",
)
_HUMAN_ALONE: Final = frozenset(
    (
        *("call", "human", "agent", "manager", "representative", "real person", "person"),
        *("a person", "insaan", "insan", "aadmi", "manus", "माणूस", "व्यक्ती", "व्यक्ति", "आदमी"),
        *("parson", "persan", "vyakti", "maanus", "manushya", "पर्सन", "इंसान", "माणुस", "मनुष्य"),
    )
)
# "Are you a robot or a person?" in every order. Behind the words no thing may stand: "are you an
# AI company" and "is this an AI app" ask about the product.
_ROBOT: Final = (
    r"(?:(?:chat ?)?bots?|robo(?:ts?)?|machine|ai|a i|artificial intelligence|computer|automated|"
    r"automatic|auto reply|रोबो(?:ट)?|(?:चैट|चॅट)?बॉट|बोट|मशीन|एआई|ए आई|एआय|कंप्यूटर|कम्प्यूटर)"
    r"(?! (?:companys?|company|apps?|tools?|software|based|powered|products?|courses?|training|"
    r"start ?up|agency|platform|experts?|trainers?|calls?|sales|se|ka|ki|ke|wal[aie]|che|cha|chi|"
    r"से|का|की|के|वाल[ाीे]|ऐप|एप|ॲप)(?!\S))"
)
_REAL: Final = (
    r"(?:humans?|(?:real|actual|live|human|genuine) (?:person|human|man|guy|people|being|one|"
    r"agent)|real|persons?|insaa?n|aadmi|admi|ma+n[ua]s|manushya|vyakti|इंसान|आदमी|माणूस|माणुस|मनुष्य|"
    r"व्यक्ति|व्यक्ती)"
)
_ONE: Final = rf"(?:{_ROBOT}|{_REAL})"
_ROBOT_OR_PERSON: Final = re.compile(
    r"(?<!\S)(?:"
    # English
    r"(?:am|are|r) (?:i|you|u|we)(?: (?:really|actually|even|just|now|here))? (?:talking|speaking|"
    r"chatting|texting|messaging|writing)(?: \S+){0,3} "
    + _ONE
    + r"(?: \S+){0,4}? (?:or|ya|ki)(?: \S+){0,5}? "
    + _ONE
    + r"(?: only)?"
    r"|(?:am|are|r) (?:i|you|u|we)(?: (?:really|actually|even|just|now|here))? (?:talking|"
    r"speaking|"
    r"chatting|texting|messaging|writing)(?: (?:to|with|a|an|the|some|just)){0,3} "
    + _ONE
    + r"|(?:are|r) (?:you|u)(?: (?:a|an|the|really|actually|some|just|even|sure|not|like|kind|of)"
    r"){0,4} "
    + _ONE
    + r"|^(?:you|u) (?:a )?"
    + _ONE
    + r"$|"
    + _ROBOT
    + r" (?:reply|jawab|message|msg|baat|chat|answer|रिप्लाई|जवाब|बात|उत्तर) (?:kar|de|कर|दे)\S*(?: "
    r"\S+){0,2}"
    r"|(?:you|u) (?:are|r)(?: (?:a|an|really|just|not)){0,3} "
    + _ONE
    + r"(?= right| na| or|$)|(?:is|was) (?:this|it|that|there)(?: (?:a|an|some|just|really|"
    r"actually|"
    r"any)){0,3} " + _ONE + r"(?= or| only| replying| talking| answering| here| right| behind|$)"
    # One or the other, in any language
    r"|(?:\S+ ){0,2}?"
    + _ONE
    + r"\S*(?: \S+){0,3}? (?:or|ya|ki|kinva|ka|या|की|किंवा|का)(?: \S+){0,3}? "
    + _ONE
    + r"(?:shi|शी|\S*sh?i)?(?: (?:ho|hai|hain|ahe|aahe|a{1,2}hat|हो|हैं|है|आहे|आहात))?"
    # Hindi and Marathi
    r"|(?:aap|ap|tum|tu|tumhi|ye|yeh|he|ha|aapan|आप|तुम|तू|तुम्ही|आपण|ये|यह|हे|हा)(?: \S+){0,3}? "
    + _ONE
    + r"(?: \S+)? (?:ho|hai|hain|h|a{1,2}he|a{1,2}hat|a{1,2}hes|na|naa|हो|हैं|है|आहे|आहात|आहेस|आहेत|ना)"
    r"(?: (?:kya|ka|na|क्या|का|ना))?"
    r"|(?:sach (?:me|mein) |sachi |khare |khara |सच में |खरा |खरे |खरंच )?"
    + _ONE
    + r" (?:ho|hain|a{1,2}hat|a{1,2}hes|हो|हैं|आहात|आहेस)(?: (?:kya|ka|na|क्या|का|ना))?"
    r"|(?:kya|क्या) (?:\S+ ){0,2}" + _ROBOT + r" (?:hai|hain|ho|है|हैं|हो)"
    r"|" + _ROBOT + r" (?:hai|a{1,2}he|है|आहे)(?: (?:kya|ka|na|क्या|का|ना))?$"
    r"|(?:manasashi|manushyashi|insaan se|robot ?shi|robot se|माणसाशी|माणसांशी|इंसान से|रोबोटशी|"
    r"रोबोट से)"
    r" (?:\S+ )?(?:bol(?:to|te|toy|tey|toe)|baat kar rah\S*|बोल(?:तो|ते|तोय|तेय)|बात कर रह\S*)"
    r"(?: (?:ahe|aahe|ka|na|hu|hoon|आहे|का|ना|हूं|हूँ))*"
    r")(?!\S)"
)


def asks_who_writes(text: str | None) -> bool:
    """They ask whether a machine or a person writes here: that gets the honest answer."""
    return _any(clauses(text or ""), _ROBOT_OR_PERSON)


# Their own work on the phone: "cold call karna nahi aata", "leads ko call karti hu".
_THEIR_CALLS: Final = _words(
    r"cold call\S*(?: \S+)?",
    r"(?:don't|dont|do not|never|no need to|not) (?:\S+ )?call(?:ing)?(?: (?:me|back))?",
    r"(?!(?:mujhe|muje|mereko|hume|humko|ma+la) )\S+(?: ko|la) (?:\S+ )?(?:call|phone|fon) "
    r"(?:kar\S*|kijiye)",
    r"(?:call|phone|fon) karn[aei] (?:nahi|nhi|nahin|me|mein|pasand|mushkil|hard|pad\S*|hot\S*|"
    r"a{1,2}ta|si+kh\S*|ka|ki|ke|se|aur|jaruri|zaroori)",
    r"(?:कॉल|फोन) कर(?:ना|ने|णे|णं) (?:नहीं|में|पसंद|मुश्किल|पड\S*|होत\S*|आता|सीख\S*|का|की|के|से|जमत|अवघड)",
    r"(?:how|kaise|kasa|kase|kab|कैसे|कसा|कसे) (?:\S+ ){0,2}(?:call|phone|कॉल|फोन) (?:kar\S*|कर\S*)",
)


# "I want to talk about that": what about, and nobody else than us to talk to.
_ABOUT_IT: Final = _words(
    r"(?:us|is|usi|isi|uske|iske|usi ke|isi ke) ?(?:pe|par|bare me|baare me|baare mein) (?:baat|"
    r"bat) \S+(?: \S+)?",
    r"(?:tyavar|yavar|hyavar|tyabaddal|yabaddal|tyavishayi) (?:bol\S*|charcha)(?: \S+)?",
    r"(?:इस|उस|इसी|उसी|इसके|उसके) ?(?:पर|पे|बारे में) बात \S+(?: \S+)?",
    r"(?:त्यावर|यावर|ह्यावर|त्याबद्दल|याबद्दल|त्याविषयी|याविषयी) (?:बोल\S*|चर्चा)(?: \S+)?",
    r"(?:talk|speak) about (?:it|that|this)",
)


_BOSS: Final = _words(
    r"owner|boss|malik|founder|sir|manager|team|(?:ko|la) (?:bol\S*|sang\S*|keh\S*)",
    r"ओनर|मालिक|मालक|सर|मैनेजर|टीम|(?:को|ला) (?:बोल\S*|सांग\S*|कह\S*)",
)


def only_a_call(text: str | None) -> bool:
    """ "Ok, call me": a call is what we offer, and nobody in this chat is asked for."""
    parts = clauses(text or "")
    asks = "?" in (text or "") or any(_any(parts, one) for one in (_HUMAN, _THEIR_FOLK, _BOSS))
    return not asks and wants_call(text or "") and len(" ".join(parts).split()) <= 12


_AT_ONCE: Final = (
    r"(?:abhi|abi|right now|now|turant|atta|aatta|aata|lagech|immediately|asap|at once|"
)
_AT_ONCE_CALL: Final = _words(
    _AT_ONCE + r"अभी|तुरंत|आत्ता|आता|लगेच) (?:\S+ ){0,2}(?:call|phone|fon|ring|कॉल|फोन|फ़ोन)\S*",
    r"(?:call|phone|fon|ring|कॉल|फोन|फ़ोन) (?:\S+ ){0,2}" + _AT_ONCE + r"अभी|तुरंत|आत्ता|आता|लगेच)",
)
_NOT_NOW: Final = _words(
    r"(?:not|nahi|nhi|nahin|nako|mat|नहीं|नही|नाही|नको|मत|can't|cant|don't|dont)"
)


def call_at_once(text: str | None) -> bool:
    """ "Call me right now": a person can do that, times for tomorrow are no answer to it."""
    return any(
        _any([part], _AT_ONCE_CALL) and wants_call(part) and not _any([part], _NOT_NOW)
        for part in clauses(text or "")
    )


def asks_person(text: str) -> bool:
    """They want a person. A call at a time they name is not one: it gets a polite answer,
    and a person confirms the time (``wants_time``). Nor is "are you a robot or a person?"."""
    parts = _without_these(clauses(text), _ROBOT_OR_PERSON, _ABOUT_IT)
    if _without(" ".join(parts), _POLITE) in _HUMAN_ALONE:
        return True
    wish = [part for part in parts if not (_THEIR_FOLK.search(part) or _HOW_ONE_TALKS.search(part))]
    if "?" in text and wish:
        wish[-1] += " ?"  # "I can talk to someone?" asks with its mark alone
    if _to_us(wish, _HUMAN):
        return True
    return _to_us(_without_these(parts, _THEIR_CALLS), _CALL) and not _any(parts, _TIME)


_VISIT: Final = _words(
    r"(?:site )?visit(?:ing)?",
    r"come|appointment|meeting|demo",
    r"aa(?:na|u|un|yenge|enge|unga|ungi)?|aa sakt[eai]|dekhn[aei]|milna(?! chah)",
    r"विजिट|भेट|येऊ|आना|आऊं|देखना|देखने|बघायच\S*|पाहायच\S*|मिलना(?! चाह)",
)
_WISH: Final = _words(
    r"want|wish|like to|can (?:i|we)|book|schedule|arrange|karna|karni|chahta|chahti|chahiye",
    r"करना|करनी|चाहता|चाहती|चाहिए",
    r"(?:बघायच|पाहायच|भेटायच|यायच)\S* (?:आहे|होत\S*)",
)
# They sit in one, or tell of their own: no meeting with us.
_THEIR_MEETINGS: Final = _words(
    r"(?:in|at|had|have) (?:a |the |my |another |some )?(?:\S+ )?meetings?(?! (?:with (?:you|u|"
    r"us)))",
    r"(?:client|customer|office|family|staff|boss|team|school)\S* (?:\S+ )?(?:meetings?|visits?)",
    r"meetings? (?:me|mein|madh?ye|madhe|chal\S*|hoti|hote|aste|astat)",
    r"(?:site )?visits? (?:hot\S*|ast\S*|rah?t\S*|are|asel|असत\S*)",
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
    calls = _without_these(parts, _THEIR_CALLS)
    if timed and (
        _to_us(calls, _CALL)
        or any(
            _TALK.search(piece) and not _tells_of_them(piece)
            for part in calls
            for piece in _JOINED.split(part)
        )
    ):
        return True
    visit = _to_us(_without_these(parts, _THEIR_MEETINGS), _VISIT)
    return visit and (timed or _any(parts, _WISH))


# "I paid for another software", "ek company ko paise diye the": somebody else had that money.
_THEIR_KIND: Final = (
    r"(?:softwares?|apps?|applications?|compan(?:y|ies)|tools?|agenc(?:y|ies)|courses?|"
    r"platforms?|crm|vendors?|firms?|providers?|institutes?|class(?:es)?|contractors?|dealers?|"
    r"jagh?ah?|jaga|place|guru|trainers?|coach(?:es)?|mentors?|teachers?|consultants?|experts?|"
    r"academy|trainings?|workshops?|seminars?|webinars?|persons?|band[aei]|aadmi|freelancers?|"
    r"सॉफ्टवेयर|सॉफ्टवेअर|ऐप|एप|ॲप|अॅप|कंपनी|कम्पनी|टूल|एजेंसी|एजन्सी|कोर्स|प्लेटफॉर्म|प्लॅटफॉर्म|"
    r"इंस्टीट्यूट|इन्स्टिट्यूट|क्लास|कॉन्ट्रॅक्टर|कॉन्ट्रैक्टर|डीलर|जगह|जागी|ठिकाणी|गुरु|गुरू|ट्रेनर|कोच|मेंटर|"
    r"संस्था|संस्थे|अकादमी|एकेडमी|ट्रेनिंग|वर्कशॉप|आदमी|बंदे|व्यक्ती|व्यक्ति|माणसा)"
)
_ANOTHER: Final = (
    r"(?:another|other|different|dusr[aeiy]\w*|dus[ae]r[aeiy]\w*|doosr[aeiy]\w*|दूसर\S*|"
    r"दुस[रऱ]\S*)"
)
# The one they had before us. "The last company" alone may be ours.
_FORMER: Final = (
    r"(?:previous|former|my last|our last|pi?chh?l[aeiy]\w*|adhichy?[ai]\w*|aadhichy?[ai]\w*|"
    r"magchy?[ai]\w*|purvichy?[ai]\w*|पिछल\S*|आधीच\S*|मागच\S*|पूर्वीच\S*)"
)
_OF_OTHERS: Final = re.compile(
    rf"(?<!\S)(?P<who>{_ANOTHER}|{_FORMER}|one|some|(?<=paid )an?|ek|eka|kisi|kunya|kontya|"
    r"एक|एका|किसी|कुठल्या|कोणत्या) "
    rf"(?:(?:{_ANOTHER}|aur|similar|software|app|online|it|crm|sales|marketing|और|"
    r"सॉफ्टवेयर|सॉफ्टवेअर) )"
    rf"{{0,2}}{_THEIR_KIND}(?P<case>la|ला|ne|ने|नी|कडे)?(?!\S)"
)
_IS_ANOTHER: Final = re.compile(rf"(?<!\S)(?:{_ANOTHER}|{_FORMER})(?!\S)")
# No name and no kind, but plainly not us.
_SOMEWHERE: Final = _words(
    r"(?:somewhere|someone|somebody|anywhere)(?: else)?|elsewhere|others",
    r"ka(?:hi|hin|hee) (?:aur|or|pe|par)|kisi (?:aur|or|ko)|dus[ra]\w*kade|kuthe ?tari|kona ?la "
    r"?tari",
    r"कहीं (?:और|पे|पर)|किसी (?:और|को)|दुस[रऱ]ीकडे|कुठे ?तरी|कोणाला ?तरी|इतरत्र",
)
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
    r"abhi tak|ab tak|लॉगिन|लॉग इन|रसीद|पावती|अभी तक|अब तक|अजून|receipt\w*",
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
    r"frauds?|scam|cheat(?:ed|ing|ers?)?|bekaa?r|bakwaa?s|faltu|worst|pathetic|third class|ghatiya",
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
    return _SOMEWHERE.search(clause) is not None and not _WAITS_FOR_IT.search(whole)


_ONE_OF_THEM: Final = (
    r"(?:one|ones|guys?|people|person|man|fellow|teachers?|trainers?|tutors?|designers?|"
    r"carpenters?|installers?|electricians?|builders?|brokers?|agents?|consultants?|coach|sir|"
    r"madam|wal[aeiy]\w*|vala|wala|जण\S*|वाल[ाेी]\S*|टीचर|शिक्षक\S*|डिज़ाइनर|डिझायनर|कारपेंटर|"
    r"सुतार\S*|मिस्त्री|एजेंट|एजंट|बिल्डर|लोग\S*|लोक\S*)"
)
_BEFORE_US: Final = _words(
    # "The last one who came" may be ours; "my last teacher" is not.
    rf"(?:my last|previous|old|earlier|former|another|other) (?:\S+ )?"
    rf"(?:{_ONE_OF_THEM}|{_THEIR_KIND})",
    rf"(?:pi?chh?l[aeiy]\w*|pehl[ae]|pahile\w*|purvi|adhi\w*|aadhi\w*|mag(?:e|chy?a|cha)) (?:\S+ )?"
    rf"(?:{_ONE_OF_THEM}|{_THEIR_KIND})\w*",
    r"(?:pehle|pahile|aadhi|adhi) (?:jisne|jyane|kisi ne|konitari)",
    rf"(?:पिछल[ाेी]|पहल[ेाी]|पूर्वी\S*|आधी\S*|मागच\S*|मागे|दुसर\S*|दूसर\S*) (?:\S+ )?"
    rf"(?:{_ONE_OF_THEM}|{_THEIR_KIND})\S*",
    r"(?:पहले|पूर्वी|आधी) (?:जिसने|ज्याने|ज्यांनी|किसी ने|कोणीतरी|कोणी)",
)
# A word about us, or about what they do now.
_NAMES_YOU: Final = _words(
    r"you|u|your|yours|aap\w*|tum\w*|tujh\S*|आप\S*|तुम\S*|तू|तुझ\S*",
    r"this|here|now|will|support|my messages?|ye|yeh|yaha\w*|he|ithe|ये|यह|यहाँ|यहां|हे|इथे",
)


# "All these online people are frauds": a doubt about the whole trade, said to nobody.
_OF_ALL: Final = re.compile(
    r"(?<!\S)(?:sab|sabhi|saare|sagle|sarva|all|most|सब|सभी|सारे|सगळे|सर्व) (?:\S+ ){0,2}"
    rf"(?:{_ONE_OF_THEM}|{_THEIR_KIND})(?!\S)"
)
_ARE_YOU: Final = _words(r"ho|aahat|ahat|हो|आहात")


def _of_the_trade(part: str) -> bool:
    return bool(_OF_ALL.search(part) and _NO_GOOD.search(part)) and not _ARE_YOU.search(part)


def of_before_us(text: str) -> bool:
    """They tell of somebody they had before us, say nothing about us and want nothing back."""
    whole = " ".join(clauses(text))
    if _NAMES_YOU.search(whole) or _REFUND.search(whole):
        return False
    return _BEFORE_US.search(whole) is not None


def _about_us(text: str, blame: re.Pattern[str]) -> bool:
    """The hard word is about us: not in a part about somebody else's product, nor right behind
    one ("we paid another company, it was a fraud")."""
    parts = clauses(text)
    whole = " ".join(parts)
    theirs = False
    for part in parts:
        ours = _BLAMES_US.search(part) or _TO_US.search(part)
        about_them = not ours and (_elsewhere(part, whole) or _of_the_trade(part))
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


# "My leads are useless", "I'm fed up with cold calling": what they come to us for.
_THEIR_OWN: Final = _words(
    r"(?:my|our|mere|mera|meri|apne|apni|hamare|maz\w*|majh\w*|aamch\w*|मेरे|मेरा|मेरी|हमारे|माझ\S*|"
    r"आमच\S*)"
    r"(?! (?:time|message|money|samay|paisa|वेळ|समय))",
    r"leads?|calls?|calling|job|naukri|business|dhanda|sales|targets?|लीड\S*|कॉल\S*|धंद\S*|नोकरी|"
    r"नौकरी",
)
_COMPLAINT: Final = _words(
    r"complaints?|complain(?:ing)?|refund|frauds?|cheat(?:s|ed|ing|ers?)?(?! sheets?)|scam",
    r"worst(?! affected)|pathetic|angry|disappointed|legal (?:action|notice|case)",
    r"consumer (?:court|forum)|money back",
    r"police(?! (?:station|chowki|line|colony|quarters?))|(?:file|filing) a case|lied to (?:me|"
    r"us)",
    r"(?:bad|poor|worst|third class|kharab|bakwas|ghatiya) (?:service|experience|behaviou?r)",
    r"unhappy|ridiculous|pais[ae] (?:wapas|vapas|parat)|पैसे (?:वापस|परत)",
    r"shikayat|dhokh?a|(?:f|ph)asav\w*(?! (?:nah|nay|gh))|शिकायत|धोखा|तक्रार|फसवणूक|फसव\S*",
    r"(?:not|isn't|aren't) (?:at all )?(?:happy|satisfied)(?! with (?:(?:the )?\d|my|our))",
    r"unsatisfied|dissatisfied",
    r"(?:nobody|no one|none of you) (?:ever )?(?:called|came|replied|answered|responded|helped)",
    r"(?:koi|kisi ne) (?:\S+ ){0,2}(?:nahi|nahin) (?:aaya|kiya|diya|bola)|jh[uo]o?th?",
    r"(?:खराब|बेकार|घटिया|वाईट) (?:सर्विस|सर्व्हिस|सेवा|अनुभव)|झूठ|खोटं|खोटे",
    r"(?:va+i+t|vayit) (?:service|seva|anubhav)|(?:nobody|no one) (?:picks?|picked|"
    r"lifts?|answers?)(?: up)?(?: (?:the|your|my) (?:phones?|calls?))?$",
    # Not "mi phone uchalat nahi": that is about themselves.
    r"(?<!mi )(?<!main )(?<!maza )(?<!mera )(?:phone|fon|call)(?: \S+){0,3} "
    r"(?:uchala?t|uthat[aei]|utha rah\S*) (?:nahi|nahin|nahit)|"
    r"(?<!main )(?<!mera )(?:phone|fon|call)(?: \S+){0,3} (?:nahi|"
    r"nahin) (?:uthat[aei]|utha rah\S*|uchala?t)",
    r"(?:उचलत|उचललं|उचलला) नाही\S*|नहीं (?:उठात\S*|उठाया|उठा रह\S*)",
    r"(?:कोणी|कोणीच|koni|konich|kunich) (?:\S+ ){0,2}(?:केल\S*|आल\S*|kel[aei]|aal[aei]) (?:नाही|"
    r"nahi)\S*",
)


# What people ask before they trust anybody: "refund policy kya hai", "kahin fraud to nahi", "online
# fraud bahut hota hai", and trouble of their own work.
_IF_NOT: Final = _words(
    r"if|unless|in case|agar|agr|jar|nahi(?: \S+){1,2} t(?:o|oh|ar)|nahi t(?:o|ar)|"
    r"अगर|जर|(?:नहीं|नाही)(?: \S+){1,2} (?:तो|तर)|(?:नहीं|नाही) (?:तो|तर)"
)
_MONEY_BACK: Final = _words(
    r"refunds?|money back|(?:my|the|our) money(?: \S+)? back|pais[ae] (?:\S+ )?(?:wapa?s|vapa?s|"
    r"parat)",
    r"पैस[ाे] (?:\S+ )?(?:वापस|परत|लौट\S*)|रिफंड|परतावा|pais[ae] lauta\S*",
)
# It is owed to them, or they order it: "my refund", "when", "give it back".
_OWED: Final = _words(
    r"when|kab|kadhi|kab tak|still|yet|abhi tak|ajun|my (?:refund|money)|mer[aie]|maz\S*|majh\S*|"
    r"want|need|please|give|karo|kar ?do|kar dijiye|kara|dya|chahiye|pahije|process|asked|"
    r"कब|कधी|मेर[ाेी]|माझ\S*|चाहिए|पाहिजे|करो|कर दो|करा|द्या|अभी तक|अजून"
)


# "The part about money back, tell it clearly first": the terms of it.
_BACK_TERMS: Final = _words(
    r"(?:parat|wapa?s|vapa?s|refund|money back) (?:cha|chi|che|ka|ki|ke|baddal|vishayi|policy|"
    r"terms?|wala|wali)"
    r"(?=.* (?:clear|uttar\S*|jaa?wab|javab|answer|bol\S*|baa?t|charcha|mudda|sang\S*|bata\S*|"
    r"samaj\S*|samjha\S*|kya|kay|write|"
    r"likh\S*|lih\S*))",
    r"(?:clear|tell|explain|about|policy|terms?|rules?)(?: \S+){0,4} (?:refunds?|money back)",
    r"(?:वापस|परत|रिफंड)\S* (?:का|की|के|चा|ची|चे|बद्दल|पॉलिसी)(?=.* (?:उत्तर|जवाब|साफ|साफ़|"
    r"स्पष्ट|सांग\S*|"
    r"बता\S*|क्या|काय|लिह\S*|लिख\S*))",
)


_STATUS: Final = _words(
    r"kya hua|kay jhal\S*|kay zal\S*|kab|kadhi|status|when|pending|क्या हुआ|काय झाल\S*|कब|कधी"
)


_WHERE_FROM: Final = _words(
    r"(?:how|where|from where)(?: \S+){0,4} (?:my|this) (?:number|contact|num|no)|who gave(?: \S+)"
    r"{0,3} (?:number|contact|num)|(?:how|where) (?:did |do )?(?:you|u) (?:get|got|find|found) me",
    r"(?:number|contact|num)(?: \S+){0,3} (?:kaha|kahan|kidhar|kuthun|kuthe|kasa|kaise|kisne|"
    r"kuni|koni)(?: \S+){0,2} (?:mil\S*|diy?a|aaya|aala|dila|se)",
    r"(?:kaha|kahan|kuthun|kaise|kisne|kuni|koni)(?: \S+){0,3} (?:number|contact)",
    r"(?:नंबर|नम्बर|कॉन्टैक्ट)(?: \S+){0,3} (?:कहां|कहाँ|कैसे|किसने|कुठून|कुठे|कसा|कुणी|कोणी)\S*",
    r"(?:कहां|कहाँ|कैसे|किसने|कुठून|कसा|कुणी|कोणी)(?: \S+){0,3} (?:नंबर|नम्बर)",
    # They never wrote to us, nor filled anything.
    r"(?:i|we) (?:never|didn'?t|did not|dint|havent|haven't|have not)(?: ever)? (?:msg\S*|"
    r"messag\S*|"
    r"text\S*|wr[oi]te|written|contact\S*|fill\S*|sign\S*)(?: \S+){0,4}",
    r"(?:maine|main ne|humne|mi|me)(?: \S+){0,3} (?:message|msg|form|contact)(?: \S+){0,3} (?:nahi|"
    r"nhi|navhta|nahiye|nahin)",
)
# How their number came to us, told as a fact.
_NUMBER_FROM: Final = re.compile(
    r"\b(?:got|have|received|found|took|came|reached)\b[^.?!\n]*\b(?:number|contact|details)\b"
    r"[^.?!\n]*\b(?:from|through|via|because|when|after)\b|"
    r"\b(?:number|contact)\b[^.?!\n]*\b(?:came|comes|was|is)\b[^.?!\n]*\b(?:from|through|via|in "
    r"our)"
    r"\b|\b(?:your message to us|you (?:wrote|messaged|contacted|reached out|filled|signed up)|"
    r"your (?:form|enquiry|inquiry)|by mistake|brought you to us)\b|"
    r"\b(?:number|contact)\b[^.?!\n]*\b(?:form|message|listing|advert|ad|website|google|list)\S* "
    r"?(?:se|varun|madhun)\b|\b(?:aapne|tumhi)\b[^.?!\n]*\b(?:message|form|contact|enquiry)\b|"
    r"\b(?:galti se|chukun)\b|"
    r"नंबर[^.?!\u0964\n]*(?:फॉर्म|फ़ॉर्म|मैसेज|मेसेज|लिस्ट|वेबसाइट|जाहिरात|विज्ञापन)\S* ?(?:से|"
    r"वरून|मधून)|"
    r"(?:आपने|तुम्ही)[^.?!\u0964\n]*(?:मैसेज|मेसेज|फॉर्म|फ़ॉर्म|संपर्क)|गलती से|ग़लती से|चुकून",
    re.IGNORECASE,
)


_NOT_SAID: Final = re.compile(
    r"\bhow (?:we|your|the)\b|\b(?:isn'?t|is not|don'?t|do not|can'?t|cannot|not written)\b"
    r"[^.?!\n]*\b(?:here|know|have|say)\b|\bif you\b|\b(?:likhega|lihil|likha hua|lihilela)\b|"
    r"लिखेगा|लिहील|लिखा हुआ|लिहिलेल",
    re.IGNORECASE,
)


def asks_where_from(text: str | None) -> bool:
    """ "How did you get my number?", "I never wrote to you"."""
    return _any(clauses(text or ""), _WHERE_FROM)


def says_where_from(reply: str) -> bool:
    """It tells how their number came here, or that they wrote first. Nobody wrote that down for
    the AI."""
    return any(
        _NUMBER_FROM.search(one) and not _NOT_SAID.search(one) for one in sentences(plain(reply))
    )


_SAME_AGAIN: Final = _words(
    r"(?:pehle|pahle|aadhi|abhi)(?: \S+){0,2} (?:bola|bataya|kaha|likha|sangitla\S*|bolla\S*) "
    r"?(?:tha|"
    r"hota|na|aahe|ahe)?",
    r"(?:you|u) (?:already |just )?(?:said|told|wrote)(?: \S+){0,3} (?:already|before|again)",
    r"(?:you|u) (?:already|just) (?:said|told|wrote)|same (?:thing|answer|reply|line)(?: \S+){0,2}",
    r"(?:पहले|आधी)(?: \S+){0,2} (?:बोला|बताया|कहा|लिखा|सांगितल\S*|बोलल\S*)",
    # "Phir wahi baat", "parat tech", "again the same".
    r"(?:phir|fir|parat|punha|again|फिर|परत|पुन्हा) (?:se |से |the )?(?:wah?i|vahi|wohi|same|tech|"
    r"tich|वही|तेच|तीच|सेम)(?: \S+){0,3}",
    r"(?:wahi|vahi|wohi|same|tech|tich|वही|तेच|तीच|सेम) (?:\S+ )?(?:baat|jawab|answer|reply|uttar|"
    r"line|thing|बात|जवाब|उत्तर)(?: \S+){0,3}",
)


def same_again(text: str | None) -> bool:
    """ "You said that before": they want something new, not a person."""
    return len((text or "").split()) <= 10 and _any(clauses(text or ""), _SAME_AGAIN)


# "I never asked you for photos", "I sell parties, not balloons", "that's not what I asked".
_PUTS_RIGHT: Final = _words(
    r"(?:that's|thats|that is|this is|it's|its) not what i (?:\S+)|not what i (?:asked|meant|said|"
    r"wanted)|you (?:have |are )?(?:misunderst\S+|mistaken|got (?:it|me) wrong)|i (?:meant|mean)|"
    r"i (?:never|didn't|didnt|did not|haven't) (?:asked?|said|say|wanted|want)(?: \S+){0,6}",
    r"(?:galat|ulta) (?:samajh?\S*|samjh\S*|samaj\S*)|(?:mera|mere) (?:kehne ka )?matlab(?: \S+)*|"
    r"(?:maine|mujhe|mereko|main) (?:\S+ ){0,4}(?:nahi|nhi|nahin) (?:mang\S*|maang\S*|pucch?\S*|"
    r"poo?ch\S*|bola|kaha|chahiye|chaiye|bech\S*)|(?:maine|main) (?:\S+ ){0,4}(?:mang\S*|maang\S*|"
    r"pucch?\S*|bola|kaha|bech\S*) (?:hi )?(?:nahi|nhi|nahin)(?: \S+)?",
    r"(?:chukich\S*|chuk) samaj\S*|mhanje mala|(?:mi|mala) (?:\S+ ){0,4}(?:nahi|navht\S*|nako) "
    r"(?:mag\S*|vichar\S*|bol\S*|pahije)|mi (?:\S+ ){0,4}(?:mag\S*|vichar\S*|bol\S*|vik\S*) "
    r"(?:nahi|navht\S*)(?: \S+)?",
    r"गलत समझ\S*|मेरा मतलब(?: \S+)*|(?:मैंने|मुझे|मैं) (?:\S+ ){0,4}नहीं (?:मांग\S*|माँग\S*|पूछ\S*|"
    r"बोला|कहा|चाहिए|बेच\S*)|(?:मैंने|मैं) (?:\S+ ){0,4}(?:मांग\S*|माँग\S*|पूछ\S*|बोला|कहा|"
    r"बेच\S*) (?:ही )?नहीं"
    r"(?: \S+)?",
    r"चुकीच\S* समज\S*|(?:मी|मला) (?:\S+ ){0,4}(?:नाही|नव्हत\S*|नको) (?:माग\S*|विचार\S*|बोल\S*|पाहिजे)|"
    r"मी (?:\S+ ){0,4}(?:माग\S*|विचार\S*|बोल\S*|विक\S*) (?:नाही|नव्हत\S*)(?: \S+)?",
)


def corrects(text: str | None) -> bool:
    """They put right what we misread: their words are taken as they stand, and nobody is needed
    for that."""
    parts = _said_to_us(clauses(text or ""))
    return len((text or "").split()) <= 16 and _any(parts, _PUTS_RIGHT)


def of_their_customers(text: str | None) -> bool:
    """What their customers ask, say or leave unanswered: their day at work, and nothing of it is
    said to us or against us."""
    parts = clauses(text or "")
    blames = any(_any(parts, one) for one in (_SAYS_NOW, _BLAMES_US)) or _our_man(text or "")
    told = any(_tells_of_them(piece) for part in parts for piece in _JOINED.split(part))
    return not blames and (told or bool(_OUTREACH.search(" ".join(parts))))


# ----- who writes, and in what haste ----------------------------------------------------------

_HURRY: Final = _words(
    r"in (?:a|such a) (?:\S+ )?hurry|(?:no|not much|less|little|short (?:of|on)) time(?: now)?|"
    r"(?:don't|dont) have (?:\S+ )?time|"
    r"(?:tell|say|answer) (?:me )?(?:quickly|fast|quick|in short)|"
    r"(?:be|make it) (?:quick|short|fast)|(?:come|get) to the point|(?:i am|i'm|im|am) (?:driving|"
    r"busy|on the road|at (?:a |the )?(?:site|counter)|in (?:a )?meeting)|busy(?: right)? now",
    r"jaldi (?:se )?(?:bo+l\S*|bata\S*|batao)|(?:time|samay|fursat) (?:nahi|nhi|nahin|kam)"
    r"(?: (?:hai|h|he))?(?! (?:mil|lag|de|ho|rah)\S*)|busy (?:hu|hun|hoon|h|hai)|"
    r"gaa?di (?:chala|me|mein|pe)\S*|"
    r"(?:short|ek line) (?:me|mein) (?:bo+l\S*|bata\S*)|jaldi (?:me|mein) (?:hu|hun|hoon)|"
    r"(?:lambi|zyada) baat nahi|seedh[ae] (?:point|mudd[ae])(?: \S+)?",
    r"lavkar (?:sang\S*|bol\S*)|vel nahi\S*|ghait(?: \S+)?|gadi(?:var|t|t aahe)?(?: \S+)? "
    r"(?:chalav\S*|aahe|ahe)|thodkyat (?:sang\S*|bol\S*)|mudd?yach(?:a|e|i) bol\S*",
    r"जल्दी (?:से )?(?:बोल\S*|बता\S*)|(?:टाइम|समय|वक्त|फुर्सत|फुरसत) (?:नहीं|कम)(?: (?:है|हैं))?"
    r"(?! (?:मिल|लग|दे|हो|रह)\S*)|(?:बिजी|व्यस्त) (?:हूं|हूँ)|गाड़ी (?:चला|में|पर)\S*|"
    r"गाडी (?:चला|में|पर)\S*|(?:एक लाइन|कम शब्दों|संक्षेप) में(?: \S+)?|जल्दी में (?:हूं|हूँ)",
    r"लवकर (?:सांग\S*|बोल\S*)|वेळ (?:नाही|कमी)\S*|घाईत(?: \S+)?|गाडी(?:वर|त)(?: \S+)?|"
    r"गाडी चालव\S*|थोडक्यात (?:सांग\S*|बोल\S*)|मुद्द्याच\S* बोल\S*",
)
_OF_THEIR_STAFF: Final = _words(
    r"(?:staff|team|counsell?ors?|sales\S*|managers?|ladk\S*|mul\S*|employees?|workers?)"
    r"(?:la|kade|ko)?(?: \S+)*",
    r"(?:स्टाफ|टीम|काउन्सेल\S*|काउंसल\S*|सेल्स\S*|मैनेजर|मॅनेजर|लड़क\S*|मुल\S*)(?: \S+)*",
)


_AM: Final = r"(?:hu|hun|hoon|h|aahe|ahe|aahot|हूं|हूँ|आहे|आहोत)"
_BUSY: Final = _words(
    r"(?:i am|i'm|im|am|abhi|bit|little|very) (?:(?:\S+ )?busy|driving|on the road|"
    r"at (?:a |the )?(?:site|counter))|(?<!you )(?<!u )busy(?: right)? now|driving now|"
    r"(?<!you )(?<!u )in (?:a |the )?meeting",
    rf"busy {_AM}|meeting (?:me|mein|madhe|madhye) (?:busy )?{_AM}|driving (?:kar|{_AM})\S*|"
    rf"gaa?di (?:chala\S*|(?:me|mein|pe) {_AM})|gadi(?:var|t) {_AM}|gadi chalav\S*",
    rf"(?:बिजी|व्यस्त) {_AM}|मीटिंग (?:में|मध्ये) {_AM}|गाड़ी (?:चला\S*|(?:में|पर) {_AM})|"
    rf"गाडी(?:वर|त) {_AM}|गाडी चालव\S*",
)


def busy_now(text: str | None) -> bool:
    """ "Busy hu", "I am driving", "in a meeting": they can't talk now, so no time for a call is
    put before them. Not when they name one, or ask to be called."""
    parts = _without_these(_said_to_us(clauses(text or "")), _OF_THEIR_STAFF)
    busy = _any(parts, _BUSY) or any(part in ("busy", "driving", "meeting") for part in parts)
    return busy and not (wants_call(text or "") or wants_time(text))


def in_a_hurry(text: str | None) -> bool:
    """ "Quickly, what is it?", "I'm driving": one short answer and the call, no talk in letters."""
    parts = _without_these(_said_to_us(clauses(text or "")), _OF_THEIR_STAFF)
    return _any(parts, _HURRY)


_WRONG: Final = r"(?:wrong|galat|galt|rong|chukich\S*|chukun|गलत|चुकीच\S*|चुकून|राँग|रॉंग|रॉन्ग|राँग)"
_WRONG_NUMBER: Final = _words(
    rf"{_WRONG} (?:number|numbar|nambar|no|num|person|man|manus\S*|aadmi|admi|insaan|jagah|"
    r"thikani|chat|नंबर\S*|व्यक्त\S*|आदमी|माणूस|माणस\S*|जगह|ठिकाणी)",
    r"(?:number|numbar|nambar|नंबर) (?:\S+ )?(?:galat|wrong|chukich\S*|गलत|चुकीच\S*)",
)
_BAD_NUMBERS: Final = _words(
    r"leads?|data(?:base)?|lists?|enquir\S*|inquir\S*|customers?|clients?|logon|staff|team|"
    r"लीड\S*|डेटा|ग्राहक\S*|लिस्ट|इन्क्वायरी|एन्क्वायरी",
    r"(?:aate|aati|aata|yetat|yete|milte|milta|lagte|lagta|dete|deta|आते|आता|येतात|येते|मिलते|मिळतात|"
    r"लगते|देते|देतात)",
)
_THEY_MISSED: Final = _words(
    rf"(?:{_WRONG}) (?:number|नंबर\S*) (?:pe|par|la|var|को|पर|पे|वर|ला) (?:\S+ ){{0,2}}(?:ho|lag|"
    r"gel\S*|"
    r"gay\S*|chal\S*|bhej\S*|kel\S*|हो|लग|गेल\S*|गया|चल\S*|भेज\S*|केल\S*)(?: \S+){0,2}",
    r"(?:i|we) (?:\S+ )?(?:messaged|texted|wrote|dialled|sent)(?: \S+){0,4} (?:wrong|mistake)",
)


def wrong_number(text: str | None) -> Literal["ours", "theirs"] | None:
    """They are not the one we meant ("ours": we reached the wrong one), or it is they who wrote
    to the wrong place ("theirs"). "Half my leads are wrong numbers" is neither."""
    parts = clauses(text or "")
    if len((text or "").split()) > 25 or not _any(parts, _WRONG_NUMBER):
        return None
    if any(_BAD_NUMBERS.search(part) and _WRONG_NUMBER.search(part) for part in parts):
        return None
    return "theirs" if _any(parts, _THEY_MISSED) else "ours"


_WHO_IS_THIS: Final = _words(
    r"who (?:is|are) (?:this|you|it|these)(?: \S+){0,2}|is (?:this|it) (?:the |not (?:the )?)?"
    r"(?:\S+ ){0,3}(?:number|office|agency|shop|company|hospital|school|bank|helpline)(?: \S+)?|"
    r"what (?:is|are) (?:this|you)$",
    r"(?:aap|ap|tum|tumhi|he|ye|yeh)? ?(?:log )?(?:kaun|kon|kaon) (?:ho|hai|hain|h|bol\S*|"
    r"aahat|aahe|"
    r"ahe|a{1,2}hat)(?: \S+)?|(?:ye|yeh|he|ha) (?:\S+ ){0,3}(?:kya|kay) (?:hai|h|he|aahe|ahe)|"
    r"(?:ka|ki|ke|cha|chi|che) (?:number|office|dukan|helpline) (?:nahi |nahin )?(?:hai|h|aahe|ahe)"
    r"(?: (?:na|kya|ka|nahi))*",
    r"(?:आप|तुम|तुम्ही|हे|ये|यह)? ?(?:लोग )?(?:कौन|कोण) (?:हो|हैं|है|बोल\S*|आहात|आहे)(?: \S+)?|"
    r"(?:ये|यह|हे|हा) (?:\S+ ){0,3}(?:क्या|काय) (?:है|आहे)|"
    r"(?:का|की|के|चा|ची|चे) (?:नंबर|ऑफिस|दुकान) (?:नहीं |नाही )?(?:है|आहे)(?: (?:ना|क्या|का|नहीं))*",
)


def asks_who_we_are(text: str | None) -> bool:
    """ "Who is this?", "isn't this the gas agency?": who we are is said, whatever else."""
    return "?" in (text or "") and _any(clauses(text or ""), _WHO_IS_THIS)


def asks_money_back(text: str | None) -> bool:
    """ "If I don't like it, is the money given back?", asked before anything is bought: a doubt,
    and no complaint."""
    parts = clauses(text or "")
    if says_paid(text or ""):
        return False
    if _any(parts, _BACK_TERMS):
        return not _any(parts, _STATUS)
    if not _any(parts, _MONEY_BACK):
        return False
    if _any(parts, _IF_NOT) and ("?" in (text or "") or _any(parts, _QUESTION)):
        return True
    return ("?" in (text or "") or _any(parts, _QUESTION)) and not _any(parts, _OWED)


# Somebody they dealt with before, or one of their own people: never this business.
_WHO: Final = (
    r"(?:agenc(?:y|ies)|compan(?:y|ies)|trainers?|coach|guru|teachers?|consultants?|vendors?|"
    r"courses?|class|recruiters?|recruitment|managers?|salesm[ae]n|sales ?(?:guys?|persons?|"
    r"people|"
    r"boys?|team|manager)|employees?|staff|workers?|boys?|guys?|ladk[aeio]\S*|mulg[aei]|mul[ae]|"
    r"band[aei]|aadmi|manus|manager|partner|dealers?|"
    r"एजेंसी|एजन्सी\S*|कंपनी\S*|कम्पनी|ट्रेनर\S*|कोच|गुरु|कोर्स\S*|क्लास\S*|मैनेजर|मॅनेजर\S*|"
    r"सेल्समन\S*|"
    r"सेल्समैन|कर्मचारी|स्टाफ|लड़क\S*|लडक\S*|मुलग\S*|आदमी|बंदे|बंदा|माणस\S*|माणूस)"
)
_SOMEBODY_ELSE: Final = _words(
    rf"(?:last|previous|earlier|old|former|first|one|another|other|some|a|an|every|any|ek|eka|"
    rf"pehl[aei]\S*|pahil[aei]\S*|pichl[aei]|purvi\S*|aadhi\S*|adhi\S*|{_ANOTHER}|"
    rf"एक|एका|पहल[ाेी]|पिछल[ाेी]|आधी\S*|पूर्वी\S*|पहिल्या|मागच्या) (?:\S+ ){{0,2}}{_WHO}(?: "
    rf"(?:ne|ko|ka|ki))?",
    rf"(?:my|our|mer[aei]|hamar[aei]|apn[aei]|maz\S*|majh\S*|aamch\S*|amch\S*|मेर[ाेी]|हमार[ाेी]|"
    rf"अपन[ाेी]|"
    rf"माझ\S*|आमच\S*) (?:\S+ ){{0,3}}{_WHO}\S*",
    r"(?:the )?(?:last|previous|earlier|first) (?:one|guy|person|lot)|(?:pehle|pahle|पहले) "
    r"(?:wal[aeio]\S*|वाल[ाेी]\S*)|(?:aadhich|adhich|आधीच|आधीच्या)\S*",
    r"they|them|their|he|she|him|unhone|unhonne|unho\S*|usne|usme|tyan\S*|tyat|(?:wo|woh|te) log|"
    r"उन्होंने|उसने|उसमें|त्यांन\S*|त्याने|त्यात|(?:वो|वे|वह|ते) (?:लोग|लोक)",
    r"trainer (?:ka|cha|chi|ne)|trainer ne",
    r"(?:ek|eka|one|some|dusr[aeiy]\S*|another|kis[ei]|एक|एका|दूसर[ाेी]|दुसऱ्या|किसी) (?:aur )?"
    r"(?:jagah|jaga|thikani|place|जगह|ठिकाणी)|somewhere else",
    r"(?:course|training|class|batch|कोर्स|ट्रेनिंग|क्लास|बैच) (?:\S+ ){0,3}(?:tha|thi|kiya|kela|hota|"
    r"liya|था|थी|किया|केला|होता|लिया)",
)
# "He never answered", told as something long over: "deta tha", "uchlat navhte".
_USED_TO: Final = _words(
    r"(?:nahi|nahin|nhi) (?:\S+ )?\S+t[aei] (?:tha|the|thi)|\S+at (?:navhte|navhta|navhti|"
    r"nhavte)",
    r"(?:जवाब|फोन|उत्तर|कॉल)(?: \S+){0,2} नहीं (?:\S+ )?\S+त[ाेी] (?:था|थे|थी)|\S+त नव्हत\S*",
)
_SAYS_NOW: Final = _words(
    r"complaint|legal \S+|consumer \S+|police|shikayat|शिकायत|तक्रार|this (?:service|company|app|"
    r"ai|"
    r"bot|chat)|worst|pathetic",
    # "Now this is a scam too", "I want a refund", "my messages": that is us.
    r"(?:this|it) is|(?:want|need|give|chahiye) (?:\S+ )?refund|my (?:messages?|enquiry|form)|"
    r"(?:will|going to) (?:move|go|switch|shift) to|"
    r"(?:fraud|scam|chor|fake|bogus|फ्रॉड|चोर|फर्जी) (?:compan\S*|log|app|people|कंपनी|लोग) "
    r"(?:hai|aahe|ahe|ho|hain|hain?|है|हैं|आहे)",
)


def tells_of_another(text: str | None) -> bool:
    """A bad story about somebody else: an earlier course or agency, a man of their own, their
    customers. Not a word in it is said to us."""
    parts = clauses(text or "")
    if _any(parts, _SAYS_NOW) or _our_man(text or ""):
        return False
    # "They took the money. What do you do differently?" turns to us with no word against us.
    ours = [part for part in parts if _TO_US.search(part) or _BLAMES_US.search(part)]
    signs = (_WENT_BADLY, _NO_GOOD, _LEFT_THEM, _COMPLAINT, _HARD_TO_REACH)
    if any(_any(ours, one) for one in signs):
        return False
    if _any(parts, _SOMEBODY_ELSE) or _any(parts, _USED_TO):
        return True
    return _any(parts, _HAS_ANOTHER) and any(_any(parts, one) for one in signs)


_LEFT_THEM: Final = _words(
    r"left|vanish\w*|disappear\w*|ran away|did nothing|never (?:came|answered|picked)|took "
    r"(?:the )?money",
    r"(?:bhag|chala|gayab|band) \S+|fasav\S*|dho[k]\S*|bakwa+s|bekaa?r|fraud|cheat\S*|promises?|"
    r"vaa?de",
    r"(?:भाग|गायब|बंद) \S+|फसव\S*|धोखा|बेकार|बकवास|वादे|उठात\S*|उचल\S*|जवाब",
)


def bad_time(text: str | None) -> bool:
    """Somebody else let them down, and they tell it."""
    parts = clauses(text or "")
    signs = (_WENT_BADLY, _NO_GOOD, _LEFT_THEM, _COMPLAINT, _HARD_TO_REACH)
    return tells_of_another(text) and any(_any(parts, one) for one in signs)


_ONLY_DOUBTS: Final = _words(
    r"(?:refund|money back|cancellation) (?:ka |ki |ke |cha |chi |che )?(?:policy|guarantee|"
    r"option|terms|rules?|process|possible|available)",
    r"(?:is there|any|can i (?:get|have|take)|do (?:you|u) (?:have|offer|give)|what(?: is|'s)?|"
    r"kya|agar|if|jar|क्या|अगर|जर)"
    r"(?: (?!my|mera|meri|mere)\S+){0,6} (?:refund|money back)(?: \S+)*",
    r"(?<!mera )(?<!mere )(?<!mujhe )pais[ae] (?:wapas|vapas|parat) mil(?:enge|ega|te|ta|tat|"
    r"til)(?: \S+){0,2}|"
    r"(?<!मेरा )(?<!मेरे )(?<!मुझे )पैसे (?:वापस|परत) मि(?:लेंगे|लेगा|लते|ळतात|ळतील)(?: \S+){0,2}",
    r"(?:refund|money back) (?:milta|mileg[ai]|hota|hoga|hai|milel|milto)(?: (?:hai|kya|na|ka))*$",
    r"(?:fraud|scam|dhokh?a|jh[ou]o?t?h?|फ्रॉड|धोखा|फसवणूक|स्कॅम)(?: \S+){0,2} (?:to|toh|तो|tar|तर) "
    r"(?:nahi|nahin|nhi|nahiye|नहीं|नाही)(?: \S+){0,2}",
    r"(?:fraud|frauds|scam|scams|dhokh?a|धोखा|फसवणूक)(?: (?:bahut|bohot|bahot|khup|kitna|jyada|"
    r"zyada|very|so|too|much|common|बहुत|खूप))* (?:hot[aie]|hote|hotat|hotay|happens?|happening|"
    r"चलता|होत[ाीे]|होतात|होते|होतंय)(?: \S+){0,2}",
    r"(?:so many|too many|many|lots? of|bahut|bahut saare|full of|online|kitne|खूप|बहुत) (?:\S+ )?"
    r"(?:frauds?|scams?|fake)(?: \S+){0,3}",
    r"(?:^|(?<=^so )|(?<=^but ))(?:is|isn't|are) (?:this|it|that|you|u)(?: \S+){0,4} "
    r"(?:scam|fraud|fake)(?: \S+){0,4}|(?:not|isn't|whether|if)(?: (?:this|"
    r"it|that|you|is|are|really|even|a|an|some|the)){0,4} (?:scam|fraud)|(?:will|would|won't|is)"
    r" (?:this|it|that) (?:\S+ ){0,3}(?:useless|waste of time|time ?pass)|(?:bekaa?r|faltu|"
    r"useless|time "
    r"waste|बेकार|फालतू) (?:to |toh |तो |tar |तर )?(?:nahi|nahin|नहीं|नाही) (?:hoga|jayega|na|hai|"
    r"होगा|जाएगा|ना|होणार)|(?:scared|afraid|worried|fear|sure|dar)"
    r"(?: \S+){0,4} (?:frauds?|scams?|cheat\w*)",
    r"handl\w* (?:\S+ ){0,2}(?:complaints?|angry|unhappy)(?: \S+)?|complaints? (?:handling|kaise)",
    r"(?:angry|unhappy|disappointed|dissatisfied) (?:customers?|clients?|buyers?|patients?|"
    r"parents|"
    r"guests?|callers?)|(?:angry|unhappy|disappointed) (?:with|about|in|by|at) (?:my|our)",
)
# Nobody answers THEIR calls and quotations: every seller's sorrow, and no word about us.
_HARD_TO_REACH: Final = _words(
    r"(?:koi|kuch|kisi ka|nobody|no one|कोई|कोणी|कोणीच|काही)?(?: \S+)? ?(?:reply|jawab|answer|"
    r"response|"
    r"जवाब|रिप्लाय|रिप्लाई|उत्तर)?(?: \S+)? ?(?:nahi|nahin|nhi|नहीं|नाही) (?:aata|aate|ata|dete|deta|"
    r"det|milta|milti|"
    r"yet|uthate|uthata|uchalat|आता|आते|देते|देता|देत|येत|मिलता|मिळत|उठाते|उठाता|उचलत)(?: \S+)?",
    r"(?:reply|jawab|phone|fon|call|फोन|कॉल|उत्तर|रिप्लाय|जवाब) (?:\S+ )?(?:det|dete|yet|uchala?t|"
    r"uthate|"
    r"देत|येत|उचलत) (?:nahi\w*|नाही\S*)",
    r"(?:nobody|no one) (?:replies|answers|responds|picks?)(?: \S+)*",
    r"(?:koi|kuch|kahi|कोई|कुछ|काही) (?:reply|jawab|answer|response|जवाब|रिप्लाय|रिप्लाई|उत्तर) "
    r"(?:nahi|nahin|nhi|नहीं|नाही)",
)
_OUTREACH: Final = _words(
    r"(?:quotations?|quotes?|proposals?|rates?|prices?|brochures?|catalog\w*|follow ?ups?|pitch|"
    r"samples?)"
    r"(?: \S+){0,2} (?:bhej\S*|de(?:ne|ta|te|ti|to|kar|ke)|pathav\S*|sent|send|dilya\S*|ke baad|"
    r"nantar)",
    r"(?:send|sent|share|shared|give|gave)(?: \S+){0,3} (?:quotations?|quotes?|proposals?|price)",
    r"(?:bhejt[aei]|kart[aei]|lagat[aei]) (?:hu|hun|hoon|hain|hai|rah\S*)|kart(?:o|oy|e) (?:tar|"
    r"pan|ani)|"
    r"(?:pathav|phone kar|call kar|follow ?up kar)(?:to|te|toy)",
    r"follow ?ups?|cold call\S*|i (?:call|message|send|follow)|when i (?:call|message|send)",
    r"(?:we|i) (?:send|share)(?: \S+){0,2} (?:menus?|rate ?lists?|photos?|estimates?|details)",
    # What a seller sends day by day; "I sent you my photo" is no such habit.
    r"(?:menu|rate ?list|list|photos?|pics?|estimates?|portfolio|details?|मेनू|मेन्यू|लिस्ट|फोटो|"
    r"एस्टिमेट|डिटेल्स)(?: \S+)? (?:bhejt[aei]|det[aei]|pathavt\S+|भेजत\S|पाठवत\S|देत\S)(?: \S+)?",
    # Up to the price it goes well, then nobody answers: those are the ones he sells to.
    r"(?:daam|rate|price|bha?av|kimm?at|design|quotation|दाम|रेट|भाव|किंमत|कीमत|डिज़ाइन|डिजाइन|"
    r"कोटेशन) (?:\S+ )?"
    r"(?:tak|paryant|sunkar|sunke|puch\S*|vichar\S*|ke baad|nantar|baghun|aikun|तक|पर्यंत|सुनकर|"
    r"पूछ\S*|विचार\S*|के बाद|नंतर|ऐकून|बघून)(?: \S+)?",
    r"(?:कोटेशन|भाव|रेट|कॉल|फोन|फॉलोअप|मैसेज|मेसेज|प्रपोजल)(?: \S+){0,2} (?:भेज(?:ता|ती|ते|ने)|कर(?:ता|ती|"
    r"ते|तो|ने)|"
    r"दे(?:ता|ती|ते|तो|ने)|दिल्या\S*|पाठव(?:तो|ते|ल्या\S*)|सांगितल्या\S*)(?: \S+)?",
)


def _about_our_work(text: str) -> str:
    """The message without the doubts and the sorrows that are no word against us."""
    said = plain(text)
    parts = clauses(said)
    whole = " ".join(parts)
    drop = [_ONLY_DOUBTS]
    if _OUTREACH.search(whole):
        # "The menu goes out, no reply. What can you do about it?": only then they turn to us.
        silent = [n for n, part in enumerate(parts) if _HARD_TO_REACH.search(part)]
        told = parts[: silent[-1] + 1] if silent and "?" in text else parts
        if not _any(told, _TO_US) and not _any(told, _BLAMES_US):
            drop.append(_HARD_TO_REACH)
    if _any(parts, _THEIRS):
        parts = _said_to_us(parts)
    return ", ".join(part for part in _without_these(parts, *drop) if part)


# "Your last teacher taught nothing" is about us, although it is over.
_YOUR_LAST: Final = re.compile(
    r"(?<!\S)(?:your|aap ?k[aei]|tumch\w+|आपक[ाेी]|तुमच\S*) "
    rf"(?:old|last|earlier|purane?|puran[ai]|पुरान[ाेी]|जुन\S*|{_FORMER}) (?:\S+ )?"
    rf"(?:{_ONE_OF_THEM}|mans?\w*|manus|माणस\S*|माणूस)(?!\S)"
)
_WENT_WRONG: Final = _words(
    r"nothing|never|not|did ?n't|wrong|nahi|nahin|galat|chuk\w+",
    r"नहीं|नाही\S*|नव्हत\S*|गलत|ग़लत|चुक\S*",
)


def _our_man(text: str) -> bool:
    """They blame somebody we sent, though it is over."""
    return any(_YOUR_LAST.search(one) and _WENT_WRONG.search(one) for one in clauses(text))


def complains(text: str) -> bool:
    if _our_man(text):
        return True
    if asks_money_back(text) or tells_of_another(text):
        return False
    return _about_us(_about_our_work(text), _COMPLAINT)


_SAID_BEFORE: Final = (
    r"(?:bo+l(?:a|u|un|na|i|e)?|bata(?:u|un|ya|na|yi|un)?|po+ch(?:a|u|un|na|i)|pu+ch(?:a|u|un|na|"
    r"i)|"
    r"likh(?:a|u|un|na)|samjha(?:u|un|ya|na)|sang(?:u|itla|itle|aych\w*|itl\w*)|vichar(?:u|la|le|"
    r"aych\w*)|"
    r"message|msg|बोल(?:ा|ूं|ूँ|ना|ू)?|बता(?:ऊं|ऊँ|या|ना)|पूछ(?:ा|ूं|ूँ|ना)|लिख(?:ा|ूं|ना)|समझा(?:ऊं|ऊँ|या|ना)|"
    r"सांग(?:ू|ितल\S*|ायच\S*)|विचार(?:ू|ल\S*|ायच\S*)|मेसेज|मैसेज)"
)
_ANGRY: Final = _words(
    r"bakwas|bakwaas|nonsense|rubbish|idiots?|stupid|shameless|bewakoof|bevkuf",
    r"wasting my time|(?:mera|my) (?:time|samay) (?:waste|kharab|barbaad)(?! (?:nahi|nhi|na|"
    r"karna|hota))",
    # "Kitni baar bolu" scolds; "kitni baar check hogi" asks how often.
    r"how many times (?!can |may |could )(?:\S+ ){0,4}(?:ask(?:ed)?|tell|told|say|said|repeat|"
    r"remind(?:ed)?|write|written|messaged)",
    rf"(?:kitni baar|kitne baar|kiti vela|kiti da|कितनी बार|किती वेळा|कितीदा) (?:\S+ "
    rf"){{0,3}}{_SAID_BEFORE}"
    r"(?! (?:jata|jaata|ja sak|jayeg|जाता|जा सक|जाएग))",
    r"(?:second|third|fourth|fifth|\d(?:nd|rd|th)) time (?:i am|i'm|im|i have|asking|now)",
    r"nobody (?:replies|answers|responds)|no one (?:replies|answers|responds)|koi jawab nahi",
    r"pagal (?:ho|hai|samjha|samajh\S*)",
    r"(?:koi|kuch) (?:reply|jawab|answer|response) (?:nahi|nahin|nhi)",
    r"(?:[3-9]|teen|char|paanch) (?:baar|bar|vela) (?:poo?ch\S*|puch\S*|bola|likha|message)",
    r"बकवास|मूर्ख|बेवकूफ (?:मत |न )?(?:बना\S*|समझ\S*)|bewakoof bana\S*",
    r"(?:koi|kisi ne) (?:\S+ )?sun(?:ta|te|a|i)(?: hi)? nahi|कोई (?:\S+ )?सुन(?:ता|ते)(?: ही)? नहीं",
    r"फ्रॉड (?:हो|कंपनी|कम्पनी|लोग|लोक|आहात)(?! क्या)",
    r"(?:nobody|no one) (?:is |has )?(?:replying|answering|responding|replied|answered|responded)",
    r"(?:कोई|किसी ने) (?:जवाब|उत्तर|रिप्लाई) (?:ही |भी )?नहीं",
    r"(?:कोणी|कोणीच) (?:उत्तर|जवाब|रिप्लाय) (?:देत |दिल\S* )?"
    r"नाही\S*",
)
# Hard words for a thing. Of us only when they point at us, or are all that is said: "useless!",
# but not "mere leads bekaar hain" or "papa course ko bekaar maante hain".
_NO_USE: Final = _words(
    r"bekaa?r|useless|faltu|waste of time|time ?pass|time waste|fed up|sick of|बेकार|फालतू|वैताग\S*|"
    r"टाइमपास"
)
_YOU: Final = _words(r"you|u|aa?p|tum|tumhi|tumhala|आप|तुम|तुम्ही")
_SO_OTHERS_THINK: Final = _words(
    r"(?:wo|woh|ve|he|she|they|papa|pitaji|husband|wife|boss|father|mother|sab|sabko|log|people|"
    r"others|some|वो|वे|पिताजी|पापा|पति|पत्नी|बॉस|सब|लोग|लोक|भाऊ|नवऱ्याला|बायकोला|त्यांना|तो|ती|"
    r"मिस्टर\S*)"
    r"(?: \S+){0,6} (?:think\S*|says?|feels?|believes?|calls?|ma+n(?:te|ta|ti)|samajh(?:te|ta|ti)|"
    r"so+ch(?:te|ta|ti)|bol(?:te|ta|ti|tat|to)|keh(?:te|ta|ti)|mhan\S*|vat\S*|मान(?:ते|ता|ती)\S*|"
    r"समझ(?:ते|ता|ती)|सोच(?:ते|ता|ती)|बोल(?:ते|ता|ती|तात|तो)|कह(?:ते|ता|ती)|म्हण\S*|वाट\S*)(?: \S+)?"
)


def angry(text: str) -> bool:
    if tells_of_another(text):
        return False
    said = _about_our_work(text)
    if _about_us(said, _ANGRY):
        return True
    if not _about_us(said, _NO_USE):
        return False
    parts = _without_these(clauses(said), _SO_OTHERS_THINK)
    hard = [part for part in parts if _NO_USE.search(part)]
    whole = " ".join(parts)
    return any(
        len(_without(part, _POLITE).split()) <= 4
        or _TO_US.search(part)
        or _YOU.search(part)
        or _THIS_ONE.search(part)
        for part in hard
    ) and not (_any(hard, _THEIR_OWN) and not _TO_US.search(whole))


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
    # "Phone pe baat karte hain" is a talk on the phone.
    r"upi(?: id| number)?|g ?pay|google pay|phonepe|phone pe (?:number|no|id|se|payment|kar du|"
    r"bhej\S*)|(?:gpay|upi|paytm|ya|or) phone pe|paytm|qr(?: code)?",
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
    r"(?:paisa|paise|amount) cut (?:ho|hua|hue|jha\w*|zha\w*)|payment kiy[ae] (?:tha|the|thi|hai)|"
    r"(?:my|mera|meri) payment(?: \S+)? (?:status|check|stuck)|check(?: \S+)? my payment|"
    r"पेमेंट (?:झाल\S*|केल\S*|किया)|"
    r"payment ho (?:gay[aei]|chuk[aei])|\d{3,} paid|पेमेंट हो (?:गया|गई|चुका)",
    r"(?:payment |money |booking |token )receipts?|receipts? (?:nahi|nahin|not|kab|mili|bhej\S*)",
    r"(?:paisa|paise|payment|token|advance|amount|cheque|check)(?: \S+){0,2} "
    r"(?:bhej diy?e|kar diy?e|de diy?e|diya|diye|dila|dile|kela|kele|pathavl\S*|bharl\S*)",
    r"pay (?:kar (?:di(?:y?[aie])?|chuk[aie])|kela|kele)",
    r"(?:fees?|paise|paisa|payment|hapta|amount) (?:\S+ )?(?:bhar|jama kar|transfer kar|bhej) "
    r"(?:di|diy?[ae]|"
    r"chuk[aie])|(?:paise|paisa|amount) (?:\S+ )?(?:katl[ae]|kapl[ae]|kat gel[ae])",
    r"(?:ॲडव्हान्स|अॅडव्हान्स|एडवांस|टोकन|हप्ता|फी|फीस|पैसे) (?:\S+ )?(?:पाठवल\S*|भरल\S*|भर दी|जमा कर दी|"
    r"कटले|कापले)",
    r"(?:पेमेंट|पैसे|टोकन|रक्कम) (?:\S+ ){0,2}(?:कर दिया|कर दिए|भेज दिया|भेज दिए|दे दिए|दिए|केले|"
    r"केलं|केला|भरले|पाठवले|पाठवलं|दिले|कट गए|कट गया|नहीं (?:मिला|मिले)|मिळाले नाही\S*)",
)


# Nothing was paid to us yet: a condition, the way it works, or money for something else.
_NOT_PAID: Final = _words(
    r"(?:if|once|agar|agr|jar|अगर|जर|एकदा) (?:\S+ ){0,5}(?:paid|(?:payment|paise|paisa|token|"
    r"advance|पेमेंट|"
    r"पैसे) (?:\S+ )?(?:kiya|kiye|kar diy\S*|de diy\S*|diya|diye|done|made|kela|kele|dile|bharle|"
    r"कर दिया|"
    r"दे दिए|दिए|केले|केलं|भरले|दिले))",
    r"(?:how|when|where|kaise|kab|kasa|kase|kadhi)(?: \S+){0,3} payments?(?: \S+){0,2} (?:done|"
    r"made|sent)",
    r"(?:clients?|customers?|buyers?|part(?:y|ies)|dealers?|patients?|parents|grahak\w*|ग्राहक\S*|"
    r"क्लाइंट\S*|क्लायंट\S*|कस्टमर\S*|पार्टी\S*)(?:'s)?(?: (?:ka|ki|ke|cha|chi|che|से|का|की|के|चे|ची|चा))? "
    r"(?:payments?|paisa|paise|पेमेंट|पैसे|पैसा)(?: \S+){0,3}",
    r"(?:have|got|get|has|many|our|my) paid (?:customers?|users?|clients?|members?|students|"
    r"leads?|plans?)",
    r"paid (?:\S+ ){0,3}?(?:one|an|another|some|a|that|last|previous) (?:\S+ )?(?:agency|agencies|"
    r"consultants?|trainers?|company|guy|person|vendor|coach|freelancer|firm|fellow)",
    r"paid (?:the |my |a |for )?(?:\S+ )?(?:ads?|leads?|facebook|google|instagram|meta|marketing|"
    r"rent|"
    r"salary|salaries|staff|portals?|justdial|indiamart|promotions?|campaigns?|version|plan)",
)


def says_paid(text: str) -> bool:
    """They paid us, or tried to. What they paid somebody else is no payment to look for, nor is
    what their own customers pay or don't."""
    parts = clauses(text)
    whole = " ".join(parts)
    if _any(parts, _THEIRS):
        parts = _said_to_us(parts)
    if (
        _LONG_AGO.search(whole)
        and _NO_GOOD.search(whole)
        and not any(one.search(whole) for one in (_TO_US, _WAITS_FOR_IT, _REFUND, _THIS_ONE))
    ):
        return False  # "Pehle bhi paisa diya tha, kuch fayda nahi hua": not a word says to whom
    parts = _without_these(parts, _NOT_PAID)
    return any(_PAID.search(part) and not _elsewhere(part, whole) for part in parts)


_WANTS_TO_PAY: Final = _words(
    r"(?:how|where|can|may|shall|should|want|ready|like)(?: \S+){0,3} pay(?: \S+){0,3}",
    r"(?:send|share|give|tell)(?: \S+){0,3} (?:payment|account|bank|upi|qr) ?(?:details?|link|"
    r"number|"
    r"no|id|code)?|payment (?:link|details?|method|mode|options?)",
    r"(?:payment|paise|paisa|fees?|token|advance|hapta)(?: \S+){0,2} (?:kaise|kahan|kaha|kidhar|"
    r"kasa|"
    r"kase|kuthe|kis)(?: \S+){0,3}|(?:payment|paise|fees?) (?:kar(?:na|ni|u|un|ta|to)|bhar\S*|"
    r"bhej(?:u|"
    r"na)|pathavu)(?: \S+){0,2}",
    r"(?:पेमेंट|पैसे|फी|फीस|हप्ता|टोकन)(?: \S+){0,2} (?:कैसे|कहां|कहाँ|कसे|कसं|कसा|कुठे|किस)(?: \S+){0,3}|"
    r"(?:पेमेंट|पैसे|फी|फीस|हप्ता) (?:कर(?:ना|ूं|ूँ|ायच\S*|तो|ते)|भर\S*|भेज(?:ूं|ना)|पाठव(?:ू|तो))(?: \S+){0,2}",
)


def wants_to_pay(text: str | None) -> bool:
    """They ask where or how to pay: nothing is paid yet, and nothing is there to look for."""
    if not text or says_paid(text):
        return False
    return _any(clauses(text), _WANTS_TO_PAY) or (names_bank(text) and "?" in text)


# The price or an amount in the same breath: "fees kam hogi?", not "calls kam ho gayi".
_THE_PRICE: Final = (
    r"(?:prices?|rates?|fees?|cost|charges|amount|paise|paisa|daam|bha?av|kimm?at|keemat|\d\S*|"
    r"rs|rupees|कीमत|दाम|फीस|फी|रेट|भाव|किंमत|पैसे)"
)
_A_LITTLE: Final = (
    r"(?:thod[aie]|thode|kuch|kuchh|kahi|kahitari|aur|itna|zara|jara|bilkul|थोड[ाीे]?|थोडं|थोडे|कुछ|"
    r"काही|काहीतरी|और|ज[रऱ]ा|अजून)"
)
_LESS: Final = r"(?:kam|kami|कम|कमी)"
_MAKE_LESS: Final = (
    r"(?:kar(?:o|do|iye|oge|enge|al|a)|k(?:a)?r (?:do|de|dijiye|doge|denge|sak\S*|dya|lo|na)|"
    r"kijiye|"
    r"kara|karun dya|karta y\S*|karna (?:pad\S*|hoga)|कर(?:ो|िए|िये|ोगे|ेंगे|ाल|ा)|कर (?:दो|दे|दीजिए|"
    r"दोगे|देंगे|सक\S*|के)|कीजिए|कीजिये|करून द्या|करता य\S*|करना (?:पड\S*|होगा))"
)
_BE_LESS: Final = (
    r"(?:ho(?:ga|gi|ge)?(?= (?:kya|ka|na|to|sak\S*)|$)|ho sak\S*|ho ja(?:y|e)\S*|hoil|hou|hoel|"
    r"honar|"
    r"हो(?:गा|गी|ंगे)?(?= (?:क्या|का|ना|तो|सक\S*)|$)|हो सक\S*|हो जा(?:ए|य)\S*|होईल|होइल|होऊ|होणार|"
    r"होतील)"
)
_DISCOUNT: Final = _words(
    # "They go away after the final price" tells of their own customers.
    r"discounts?|डिस्काउंट|सवलत|(?:best|final|last) (?:price|rate)(?! (?:ke|nantar|after|bol\S*|"
    r"puch\S*|sang\S*|sun(?:ke|kar|te)|de(?:te|ne|ta))(?!\S))",
    r"(?:ardhya?t|ardhya madhe|aadhe (?:me|mein)|half (?:price|rate|me|mein|madhe)(?: (?:me|mein|"
    r"madhe))?|अर्ध्यात|अर्ध्यामध्ये|आधे (?:में|दाम|रेट)|हाफ (?:में|मध्ये)) (?:\S+ )?(?:ho\S*|kar\S*|"
    r"jam\S*|de\S*|dya|हो\S*|कर\S*|जम\S*|दे\S*|द्या)(?: \S+)?",
    # "15 hajar madhe hoil ka?", "10 hajar chya var nahi": less, by naming what they would give.
    r"(?<!budget )\d+(?:\.\d+)? ?(?:lakhs?|lacs?|k|hazaa?r|haja?r|thousand|rs|rupees|rupaye|"
    r"लाख|हजार|हज़ार|रुपये|रुपए)? (?:me|mein|mai|madhe|madhye|ke andar|मध्ये|में|के अंदर) (?:\S+ )?"
    r"(?:ho(?:ga|"
    r"gi|ge|il|el)|ho (?:ja\S*|sak\S*)|jamel|jamva|jamat\S*|basva|karo|kar ?do|kara|chalel|chalega|"
    r"de ?do|dya|dyal|final|होगा|होईल|होइल|हो (?:जा\S*|सक\S*)|जमेल|जमवा|बसवा|करो|कर दो|करा|चालेल|"
    r"चलेगा|दे दो|द्या|द्याल)(?: \S+)?",
    r"(?<!budget )\d+(?:\.\d+)? ?(?:lakhs?|lacs?|k|hazaa?r|haja?r|thousand|लाख|हजार|हज़ार) (?:se|"
    r"chya|peksha|से|च्या|पेक्षा) (?:zyada|jyada|jast|upar|var|ज्यादा|ज़्यादा|जास्त|ऊपर|वर) "
    r"(?:nahi|nhi|nahin|नहीं|नाही)(?: \S+){0,2}",
    r"negotiab\w*|(?:can|could|will|would|do|shall) (?:i|we|you|u) (?:\S+ )?negotiate\S*|"
    r"(?:any|koi|kuch|some) (?:\S+ )?negotiation|negotiat\w+ (?:possible|hai|hoga|hogi|ho sak\S*|"
    r"ho jay\S*|karo|karenge|karoge|chalega)(?: \S+)?|let's negotiate|"
    rf"(?:on|about) (?:the |your )?{_THE_PRICE}(?: \S+)? negotiat\w*|{_THE_PRICE} (?:\S+ "
    rf")?negotiat\w*|"
    rf"negotiat\w* (?:\S+ )?(?:the |your |this ){_THE_PRICE}",
    r"(?:do|give|make|sell|offer)(?: \S+){0,3} cheaper|cheaper (?:please|for (?:me|us))",
    r"(?:for|any|some|a (?:little|bit)|little|bit|much) less(?! than)|less (?:price|rate|"
    r"possible)",
    r"lowest (?:price|rate|cost|fee|you can go)|lower (?:the |your |my )?(?:price|rate|cost|"
    r"fees?)|"
    r"special (?:price|rate|fees?)|kam se kam kitn\w*(?= (?:me|mein|ka|ki) (?:do|de|mil)\S*)|"
    r"^last kitna$",
    r"reduce (?:\S+ )?(?:price|rate|cost|fees?)",
    r"\d+ ?(?:%|percent|per cent|टक्के|टक्का|प्रतिशत|takke) (?:\S+ )?(?:off|discount|less|kam|kami|"
    r"sut|soot|"
    r"su+t|chh?u+t|छूट|सूट|सुट|कमी|कम|डिस्काउंट|सवलत)",
    r"(?:off|छूट|सूट|सुट) \d+ ?(?:%|percent|टक्के|प्रतिशत)",
    rf"{_LESS} (?:\S+ )?{_MAKE_LESS}(?: \S+)?",
    rf"{_LESS} (?:\S+ )?{_BE_LESS}(?: \S+)?|{_THE_PRICE} (?:\S+ )?(?:thoda|थोडा|थोडी) {_LESS}$|"
    rf"^thoda kam$",
    r"^(?:(?:thoda|thodi|kuch|aur|थोडा|थोडी|कुछ|और) ){1,2}(?:kam|kami|कम|कमी)$",
    # छूट is a discount and also what is missed: "session छूट जाए".
    r"(?:कोई|कुछ|कितनी|थोडी|और|भी|की) छूट(?! (?:\S+ )?(?:जा|ग|न |ना |रह|चुक)\S*)|छूट (?:\S+ "
    r"){0,2}(?:मिल\S*|दो|"
    r"दे\S*|दी\S*|चाहिए|मंजूर|हो सक\S*|होगी)|^छूट(?: (?:है|क्या|हैं))*$",
    r"(?:काही|थोडी|किती|कितीची) (?:सूट|सुट)|(?:सूट|सुट) (?:\S+ ){0,2}(?:मिळ\S*|द्या\S*|दे\S*|दिल\S*|"
    r"मंजूर|आहे)",
    # "1.5 lakh kar do final": the amount is their own offer.
    r"(?<!budget )(?:\d+(?:\.\d+)? ?(?:lakhs?|lacs?|k|hazaa?r|thousand|rs|rupees|लाख|हजार)|"
    r"(?:rs |₹ ?)?\d{4,6}) "
    r"(?:\S+ )?(?:kar ?do|kar dijiye|kar dya|karun dya|final|last|"
    r"final kar\S*|कर दो|कर दीजिए|करून द्या|फायनल)"
    r"(?: final| last| na| ji| please| to| toh)?(?: aaj| abhi)?(?: hi)?$",
)
# Less of the price, not of their day: "calls kam kar do" stays with what is said beside it.
_ONLY_LESS: Final = _words(rf"{_LESS} (?:\S+ )?(?:{_MAKE_LESS}|{_BE_LESS})(?: \S+)?")
_LESS_OF_IT: Final = _words(_THE_PRICE, _A_LITTLE)
# Discounts as their own work, or put aside: taught, given by them, avoided.
_THEIR_DISCOUNTS: Final = _words(
    r"(?:without|bina|bagair|avoid\w*|handl\w*|stop\w*|instead of|leave|forget|more than|only on|"
    r"बिना|बगैर)(?: \S+){0,3} (?:discounts?|डिस्काउंट|छूट|सवलत)(?: (?:diye|dilya|de\S*|दिए|देने|के))?",
    r"(?:discounts?|डिस्काउंट|छूट) (?:diye|de|दिए|दिये|दे) (?:bina|bagair|बिना|बगैर)",
    r"(?:discounts?|डिस्काउंट|सवलत|सूट|छूट) (?:\S+ )?(?:ke bina|na det\S*|dilya ?shivay|shivay|"
    r"ka?dhun|handl\w*|"
    r"objections?|dena pad\S*|dyav\S*|dyaych\S*|de deta|de dete|deke|dekar|deun|de baith\S*|deta "
    r"(?:hu|hoon)|"
    r"dete (?:hain|hai) hum|det(?:o|oy)|sod\w*|chhod\w*|rehne|nako|nahi chahiye|के बिना|"
    r"दिल्याशिवाय|शिवाय|न देता|देना पड\S*|द्याव\S*|द्यायच\S*|देकर|देऊन|दे देता|दे देते|देता (?:हूं|हूँ)|देतो|देतोय|"
    r"नको|छोड\S*|रहने|नहीं चाहिए)(?: \S+)?",
    r"(?:i|we) (?:always |often |just |have to |usually |end up |keep |then )*(?:give|gave|giving|"
    r"offer|agree|lose|reduce|drop)(?: \S+){0,4} (?:discounts?|less|price|off)(?: \S+)?",
    r"(?:teach|learn|sikh\w*|shik\w*|training)(?: \S+){0,5} (?:discounts?|negotiat\w*)|"
    r"(?:discounts?|"
    r"negotiat\w*)(?: \S+){0,4} (?:sikh\w*|shik\w*|teach\w*|cover\w*|सिखा\S*|शिकव\S*)",
)
_GIVES_ONE: Final = _words(
    r"discounts? (?:(?:kaise|kab|kyu\w*) )?(?:dene (?:se|me|mein|ka|ki)|mana kar\S*|na bol\S*|"
    r"avoid\S*)(?: \S+)?"
)
_NO_DISCOUNT: Final = _words(r"no discounts?(?: \S+)?")


_ASKS_LESS: Final = _words(
    r"(?:can|could|will|would) (?:you|u|we)|give (?:me|us|it)|match|do it|discounts?|negotia\S*",
    r"kar ?(?:do|de|doge|dijiye|sakte)|de (?:do|doge)|kara(?:l| na)?|dya|dyal",
    r"कर (?:दो|दोगे|दीजिए|सकते)|दे (?:दो|दोगे)|करा(?:ल)?|द्या|द्याल",
)


# "Bijli ka bill kam karna hai" is what they want to have, no bargain.
_LOWER_BILL: Final = _words(
    r"(?:bill|बिल) (?:kam|kami|कम|कमी) (?:kar(?:na|ne|ni|a?ay?ch\S*)|कर(?:ना|ने|नी|ाय\S*))"
)


def bargains(text: str) -> bool:
    """They want it for less. That somebody else asks less is a doubt while they ask nothing, and
    a seller who tells how his customers bargain wants the training, not a discount."""
    parts = clauses(text)
    if _of_others(parts):
        parts = _said_to_us(parts)
    drop = [_THEIR_DISCOUNTS, _GIVES_ONE, _LOWER_BILL]
    if "?" not in text:
        drop.append(_NO_DISCOUNT)
    parts = _without_these(parts, *drop)
    whole = " ".join(parts)
    for part in parts:
        if not _DISCOUNT.search(part):
            continue
        rest = _ONLY_LESS.sub(" ", part)
        if not _DISCOUNT.search(rest) and not (
            _LESS_OF_IT.search(part) or len(_without(part, _POLITE).split()) <= 3
        ):
            continue
        if _ASKS_LESS.search(whole) or not _elsewhere(part, whole):
            return True
    return False


# "Kitne din ki", "kitna time lagega": how long or how many, not how much.
_UNITS_OF: Final = (
    r"(?:di[nv]\w*|time|der|ghant\w*|tas|hafte?\w*|mahin\w*|saal\w*|varsh\w*|baar|vela|vajt\w*|"
    r"baje|log\w*|"
    r"lok\w*|people|students?|calls?|sessions?|class(?:es)?|batch(?:es)?|minutes?|hours?|days?|"
    r"weeks?|"
    r"months?|members?|bacch\w*|seats?|door|lamb\w*|bada|badi|दिन\S*|दिव\S*|समय|टाइम|टाईम|देर|"
    r"घंट\S*|तास\S*|हफ्त\S*|"
    r"हप्त\S*|महीन\S*|महिन\S*|साल\S*|वर्ष\S*|बार|वेळ\S*|वाजता|बजे|लोग\S*|लोक\S*|कॉल\S*|सेशन\S*|"
    r"क्लास\S*|बैच\S*|बॅच\S*|"
    r"मिनट\S*|मिनिट\S*|स्टूडेंट\S*|विद्यार्थ\S*|बच्च\S*|सीट\S*)(?!\S)"
)
_PRICE: Final = _words(
    r"prices?|pricing|costs?|charges|fees?|rates|what (?:do|would|will) (?:you|u) (?:guys )?charge",
    # "Kiti ghenar?", "kitna loge?": what we take for it.
    r"kiti (?:ghenar|gheta|ghyal|ghetat)|kitn[aei] (?:loge|lenge|lete ho|lete hain|lete hai)|"
    r"किती (?:घेणार|घेता|घ्याल)|कितन[ेाी] (?:लोगे|लेंगे|लेते (?:हो|हैं))",
    r"(?<!you )(?<!to )(?<!please )rate",
    r"how much(?! (?:\S+ )?(?:time|distance|area|space|parking|long|far|land))",
    rf"kitn[aei] (?:(?!{_UNITS_OF})\S+ )?(?:ka|ki|ke|lagega|lagegi|lagta|padega|padegi|paisa|"
    r"paise|rupay\S*|kharcha?|emi)",
    r"kitn[ae] (?:mein|me|hoga|padta)(?! (?:door|time|area))",
    r"(?:kya|kay) bha?av|bha?av (?:kya|kay|kitna)|quotations?|quote|costing",
    rf"kiti (?:(?!{_UNITS_OF})\S+ )?(?:la|paise|rupa\S*|kharch)",
    # "Kharch kiti yeil", but not how much they save.
    r"(?:kharcha?|paise|paisa|rupaye|rupay|rakkam) (?:\S+ )?(?:kiti|kitn[aei])"
    r"(?! (?:bach|vach|kam|din|divas|vela|baar)\S*)",
    r"(?:खर्च|खर्चा|पैसे|पैसा|रुपये|रुपए|रक्कम) (?:\S+ )?(?:किती|कितन[ाेी])"
    r"(?! (?:बच|वाच|कम|दिन|दिवस|वेळ|बार)\S*)",
    r"दर (?:काय|किती|क्या)|किती (?:\S+ )?रुपयां\S*",
    r"emi (?:kitn[aei]|amount|per month)",
    r"daam|keemat|kimat|kimmat|कीमत|दाम|किंमत|शुल्क|फीस|फी|भाव|रेट",
    rf"कितन[ेाी] (?:(?!{_UNITS_OF})\S+ )?(?:का|की|के|लगेगा|लगेगी|पडेगा|पडेगी|रुपये|रुपए|पैसे|"
    rf"खर्चा?|ख़र्चा?)",
    rf"कितीला|किती (?:(?!{_UNITS_OF})\S+ )?(?:ला|रुपये|पैसे|खर्च|लागतील|पडेल|पडतील)",
)
_FURTHER: Final = _words(
    r"demo|brochures?|catalog(?:ue)?s?|photos?|pictures?|videos?|floor ?plans?|address",
    r"location|map|files?|pdfs?|details?|info|information|syllabus|mahiti|maahiti|jankari|"
    r"jaankari",
    r"ब्रोशर|फोटो|पता|पत्ता|लोकेशन|डेमो|फाईल|फाइल|पीडीएफ|माहिती|जानकारी|डिटेल्स?",
)
_OWN_MONEY: Final = _words(
    r"budget|afford|range|under|upto|up to|within|tak|salary|income|bill",
    r"बजट|बजेट|तक|पर्यंत|सैलरी|पगार|बिल",
    # What they sell, earn or lose.
    r"s[eo]ll\w*|sold|bech\w*|bikt\w*|vik\w*|worth|turnover|revenue|targets?|tickets?|deals?|"
    r"orders?|"
    r"products?|projects?|sales?|earn\w*|kama\w*|commission|incentive|loss|loan|ma+l|sama+n",
    r"बेच\S*|बिक\S*|विक\S*|सेल|सामान|माल|ऑर्डर\S*|डील|टारगेट|टार्गेट|कमा\S*|कमिशन|कमीशन|नुकसान|लोन",
)
# "Conversion rate" is no price, nor what they tell their own customers ("quotation dilyavar",
# "rate sunkar chale jaate hain"), nor how to say a price.
_NO_PRICE: Final = _words(
    r"(?:conversion|convert|closing|close|success|win|winning|strike|hit|response|reply|growth|"
    r"interest|"
    r"open|click|pick ?up|connect|answer|retention|drop|pass|placement|attendance|joining|show "
    r"?up|"
    r"rejection|क्लोजिंग|क्लोज़िंग|सक्सेस|कन्वर्जन|कन्व्हर्जन|रिस्पॉन्स|सक्सेस) (?:rates?|रेट)",
    r"(?:quotation|price|rate|bha?av|daam|दाम|रेट|भाव|कीमत|किंमत|कोटेशन) (?:tak|paryant|parynt|"
    r"तक|पर्यंत)(?: \S+)*",
    # "They get stuck at the price": where a sale of theirs ends.
    r"(?:price|rate|bha?av|daam|दाम|रेट|भाव|कीमत|किंमत) ?(?:pe|par|pr|var|la|ko|पर|पे|वर|ला|को) "
    r"(?:\S+ ){0,2}(?:atak\S*|adak\S*|ruk\S*|phas\S*|fas\S*|thamb\S*|अटक\S*|अडक\S*|रुक\S*|फंस\S*|"
    r"थांब\S*)",
    r"(?:stuck|stop|stops|lose (?:them|it)|fails?) (?:at|on|over) (?:the )?(?:price|rate)s?",
    r"(?:at )?any cost|cost nothing|nothing to lose|rate (?:this|us|you|it|me|my)|first rate",
    r"(?:after|post) (?:the |my |our |a )?(?:quotations?|quotes?|estimates?|prices?|rates?)",
    r"(?:cost|price|rate|fees?) (?:line|part|sheet)",
    r"(?:price|rate|fees?) (?:objections?|handling|anchoring|presentation|pressure|war|sensitive)",
    r"(?:quotations?|quotes?|estimates?|prices?|rates?|bha?av|fees?|kimm?at|keemat|daam) (?:\S+ "
    r")?(?:sun\S*|"
    r"aik\S*|(?:puch|poo?chh?)(?: kar| ke|te|ta|ti|kar|ke|ne)|pucht\S*|vichar(?:tat|to|te|"
    r"un|lya\S*)|"
    r"dilya\S*|dil[aei]|jata[t]?|jate|deto|dete|detat|sangitl\S*|sangt\S*|bata(?:ne|ta|te|ti|ya)|"
    r"bol(?:ne|"
    r"ta|te|ti)|de(?:ne|ta|te|ti|to|"
    r"kar)|"
    r"bhej(?:ne|ta|te|ti)|pathav(?:to|te|lya\S*)|ke baad|var a+dk\S*|kami kara)(?: (?:ke baad|hu|"
    r"hoon|"
    r"hi|par|to|ki|hain|hai))*",
    r"(?:कोटेशन|रेट|भाव|फीस|फी|कीमत|किंमत|दाम) (?:\S+ )?(?:सुन\S*|ऐक\S*|पूछ(?:ते|ता|ती|कर|ने| के| कर)\S*|"
    r"विचार(?:तात|तो|"
    r"ते|ून|ल्या\S*)|दिल्या\S*|सांगितल\S*|सांगत\S*|बता(?:ने|ता|ते|ती|या)|बोल(?:ने|ता|ते|ती)|दे(?:ने|ता|ते|ती|"
    r"तो)|"
    r"भेज(?:ने|ता|ते|ती))(?: (?:के बाद|हूं|हूँ|ही|पर|तो|की|हैं|है|आणि))*",
    r"(?:after|when|once|i|we) (?:\S+ )?(?:send|sent|give|gave|share|shared|sending|giving|tell|"
    r"told|"
    r"quote|quoted|say|hear)(?: \S+){0,3} (?:quotations?|quotes?|prices?|rates?|fees?)",
    r"(?:they|he|she|everyone|everybody|clients?|customers?|sab|log|wo|woh)(?: \S+){0,2} "
    r"(?:ask\S*|"
    r"want\S*|say\S*|hear\S*|puch\S*|poo?ch\S*)(?: \S+){0,3} (?:quotations?|quotes?|prices?|"
    r"rates?|fees?)",
    r"how (?:to|do i|should i|can i) (?:\S+ )?(?:tell|say|quote|present|raise|defend|increase|"
    r"justify|"
    r"explain|talk about)(?: \S+){0,3} (?:prices?|rates?|fees?|charges)",
)
# Heard, or left for another day: nothing is asked.
_TAKES_IT: Final = _words(
    r"(?:prices?|rates?|fees?|charges|cost)(?: \S+){0,2} (?:chale(?:gi|ga|l)|thee?k|thik|ok|okay|"
    r"fine|"
    r"samaj\S*|samajh\S*|manz?oor|clear|noted|understood|kalal\S*|pata (?:hai|chal\S*))(?: \S+)*",
    r"(?:फीस|फी|रेट|कीमत|किंमत|भाव)(?: \S+){0,2} (?:चलेगी|चलेगा|चालेल|ठीक|समझ\S*|समज\S*|मंजूर|कळल\S*|"
    r"पता चल\S*)"
    r"(?: \S+)*",
    r"(?:prices?|rates?|fees?|charges)(?: \S+){0,2} (?:later|baad (?:me|mein)|nantar|tab|"
    r"tevha)(?: \S+)*|"
    r"(?:फीस|फी|रेट|पैसे|पैसों)(?: \S+){0,3} (?:बाद में|नंतर|तब|तेव्हा)(?: \S+)*",
)
# An amount asks for ours only so: a question, or what one of us said.
_WE_SAID: Final = _words(
    r"bola|boli|bole|said|told|quoted|mentioned|likha|bataya|batayi|sangitl\w*|written|"
    r"बोला|बताया|बताई|लिखा|सांगितल\S*|लिहिल\S*|बोलल\S*"
)
# Somebody else's price beside ours: a comparison to answer.
_OTHERS_ASK: Final = _words(
    r"(?:mil|de|bech) ?rah?[aei]|(?:de|mil) rh[aei]|milt[aeiy]\w*|mila?t|dete? (?:hai|hain|ahe|"
    r"aahe)|"
    r"getting|gets?|offer(?:s|ed|ing)?|charg(?:es|ing|ed)|wal[aei]|valy?a|wale",
    r"(?:मिल|दे) रह\S*|मिलता|मिलती|मिळत\S*|मिळतोय|मिळतंय|देतोय|देतात|देतो|देते|वाल[ाीे]|वाल्या\S*",
)


_ASKS_NOW: Final = _words(
    r"^(?:is|are|do|does|can|could|will|would)|what|which|why|how|kya|kitn[aei]|kiti|kaise|"
    r"kas[aei]|ka$",
    r"क्या|कितन[ाेी]|किती|कैसे|कसे|का$",
)


_AND_THEN: Final = re.compile(r"(?<!\S)(?:and|aur|ani|और|आणि)(?!\S)")
_FEE_ASKED: Final = re.compile(
    r"^\s*(?:(?:iski|iska|yachi|tyachi|aapki|tumchi|इसकी|इसका|याची|आपकी|तुमची|ये|the|your) )?"
    r"(?:fees?|price|rate|फीस|फी|रेट|कीमत|किंमत) (?:kitn\w*|kiti|kya|kay|कितन[ीाे]|किती|क्या|काय)"
    r"(?: (?:hai|ahe|aahe|है|आहे|इसकी|याची|iski))*\s*$"
)


_OWN_PRICE: Final = _words(
    r"(?:my|our|mere|mera|meri|hamar[aei]|maz[aei]|majh[aei]|a{1,2}mch[aei]) (?:own )?(?:\S+ )?"
    r"(?:quotations?|quotes?|prices?|rates?|rate ?cards?|bha?av|estimates?|pricing|charges|fees)",
    r"(?:मेर[ाीे]|हमार[ाीे]|माझ[ाींे]|माझं|आमच[ाीे]|आमचं) (?:\S+ )?"
    r"(?:कोटेशन|रेट|भाव|कीमत|किंमत|दाम|फी|फीस)\S*",
)


def own_price(text: str) -> bool:
    """They speak of their own quotation or rate."""
    return _any(clauses(text), _OWN_PRICE)


def asks_price(text: str) -> bool:
    """They ask what it costs, or hold an amount against us. Their own budget is neither, nor
    are the prices of their trade, another seller's, or one they have heard already."""
    parts = clauses(text)
    whole = " ".join(parts)
    ours = parts
    if _of_others(parts):
        # In one long breath the last words are to us: "log sochte hain aur fees kitni hai".
        ends = [_AND_THEN.split(part)[-1] for part in parts if _AND_THEN.search(part)]
        ours = [*_said_to_us(parts), *(e for e in ends if _FEE_ASKED.search(e))]
    named = _without_these(ours, _NO_PRICE)
    # "They take my quotation and show it around": their own paper, unless they ask how much.
    named = [part if _ASKS_AMOUNT.search(part) else _OWN_PRICE.sub(" ", part) for part in named]
    asked = "?" in text
    if not asked:
        named = [part if _ASKS_AMOUNT.search(part) else _TAKES_IT.sub(" ", part) for part in named]
    if _any(named, _PRICE):
        return True
    if _any(parts, _OWN_MONEY):
        return False
    last = parts[-1] if parts and text.rstrip().endswith("?") else None
    for part in ours:
        if not money(part) or _elsewhere(part, whole) or _OTHERS_ASK.search(part):
            continue
        if _WE_SAID.search(part) or _ASKS_NOW.search(part) or part == last:
            return True
        if len(part.split()) <= 2 and not _too_much(part):
            return asked
    return False


_COSTLY: Final = _words(
    r"(?:too |so |very )?(?:costly|expensive|pricey|cheaper)|(?:too|so|that) much money|too much",
    r"(?:half|less|lower) (?:the |of the )?(?:price|rate|cost)|over my budget",
    r"meh?n?ga\S*|mahn?ga\S*|mahag\S*|sast[aei]|swast",
    r"(?:aadh?[aei]|kam) (?:daam|dam|price|rate|paise)\S*",
    r"(?:itn[aei]|evdh[aei]) (?:paise|paisa)",
    r"महाग\S*|मह[ंँ]?[गघ]\S*|मह\S*गा|सस्त[ाेी]|स्वस्त\S*",
    r"(?:आधे|कम|अर्ध्या|कमी) (?:दाम|रेट|पैसे|किमती|किंमती)\S*",
    r"(?:इतने|एवढे) पैसे",
)
_ASKS_AMOUNT: Final = _words(
    r"how much(?: is| does| for)?|kitn[aei]|kiti|कितन[ाेी]|किती",
    r"(?:what|tell|share|send|give)(?: \S+){0,4} (?:price|cost|fees?|rate|charges|quote)",
    r"(?:price|rate|fees?|charges|bhav|daam|किंमत|कीमत|दाम|भाव|फी|फीस) (?:\S+ )?(?:kya|kay|bata\S*|"
    r"sang\S*|क्या|काय|बता\S*|सांग\S*)",
)


_CANT_PAY: Final = _words(
    r"(?:can't|cant|cannot|can not|not) (?:\S+ )?afford|afford (?:nahi|nhi)(?: \S+)?",
    r"(?:out of|above|beyond|over|not in) (?:my |our |the )?budget|budget (?:se|ke|me|mein) "
    r"(?:\S+ )?"
    r"(?:bahar|upar|jyada|zyada|nahi)",
    r"parvad\S* (?:nahi|nahin|nay)|परवड\S* (?:नाही\S*|नाय)|(?:बजट|बजेट)\S* (?:से|के|में|च्या)? ?(?:\S+ "
    r")?(?:बाहर|"
    r"बाहेर|ऊपर|नहीं|ज्यादा|जास्त)",
)
_A_LOT: Final = _words(
    r"(?:jy?a+da|zy?a+da|jya+da|jast|high|heavy|tippat|double|ज्यादा|जास्त|तिप्पट|दुप्पट)(?! "
    r"(?:details?|info\S*|"
    r"jaa?n\S*|m[ae]+hiti|bata\S*|जानकारी|माहिती|बता\S*|time|calls?|log|लोग|लोक))"
)


def _too_much(part: str) -> bool:
    """ "75k bahut jyada hai", "फीस थोड़ी ज्यादा लग रही है"."""
    return _A_LOT.search(part) is not None and bool(money(part) or _PRICE.search(part))


def only_costly(text: str | None) -> bool:
    """They find it too costly, or cheaper elsewhere, and ask for no amount: that is a doubt to
    answer, not a price to name."""
    parts = clauses(text or "")
    costly = _any(parts, _COSTLY) or _any(parts, _CANT_PAY) or any(map(_too_much, parts))
    return costly and not _any(parts, _ASKS_AMOUNT)


_AND: Final = re.compile(r"(?<!\S)(?:and|also|plus|aur|ani|aani|और|आणि|व)(?!\S)")


_ASKS_ELSE: Final = _words(
    r"what|when|where|which|who|how(?! much)|kya|kab|kahan|kaha|kaise|kaun\w*|kidhar|kay|kadhi|"
    r"kuthe|"
    r"kas[aei]|kashi|kon\w*|क्या|कब|कहां|कहाँ|कैसे|कैसा|कौन\S*|काय|कधी|कुठे|कसे|कसा|कशी|कसं|कोण\S*|"
    r"milega|milegi|milel|मिलेगा|मिलेगी|मिळेल|मिळणार"
)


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
        # In one long breath, without a question mark: "fees kitni hai aur class kab hoti hai".
        if any(_ASKS_ELSE.search(part) and len(part.split()) > 2 for part in rest):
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
    r"minutes?|hrs?|hours?|days?|weeks?|months?|years?|floors?|towers?|flats?|units?|seats?|"
    r"people|"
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
    r"(?<!\S)(?:prices?|costs?|fees?|rate|rent|emi|charges?|deposit|advance|only|just|keemat|"
    r"kimat|"
    r"daam|bhav|कीमत|किंमत|फीस|फी|दाम|भाव|रेट)(?: (?:is|are|of|at|from|about|only|just|hai|है|"
    r"आहे))*"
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


def amounts(text: str) -> set[str]:
    """Every figure as one plain number: "1.5 cr" and "1,50,00,000" are the same."""
    return {value for value, _ in _found(text)}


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
    r"(?:सिर्फ|फक्त|केवल) \S+ (?:\S+ )?(?:बचे|बचा|बची|बाकी|शिल्लक|उरले)\S*|जल्दी (?:करें|कीजिए|"
    r"करो)",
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


# "Nine people left you": they went away, and no seat is meant.
_PEOPLE_LEFT: Final = re.compile(
    r"\b(?:them|they|who|people|guys|hires?|salespeople|salesmen|men|staff|team|all)"
    r"(?: (?:have|had|has|all|just|then|already|either))* left\b|\bleft (?:you|your|or|and|"
    r"within|after|in)\b",
    re.IGNORECASE,
)


def hurries(text: str, known: str) -> bool:
    """A hurry the company never wrote down ("only 2 left"). How many are left may be said in
    other words when the company says so itself."""
    text = _PEOPLE_LEFT.sub(" ", text)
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
    r"(?:time|timing|samay|vel|slot|appointment|visit|demo|meeting|call|date|समय|टाइम|टाईम|वेळ|"
    r"स्लॉट|"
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
    r"(?:\s*[,;\u2013\u2014-]|\s+(?:and|but|so|then|aur|ani|aani|lekin|par|pan|और|आणि|व|लेकिन|"
    r"पण))+"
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


# The same as people type it: "team mahiti pathvel", "lavkarach milel", "jald hi bhej di jayegi".
_NEWS: Final = (
    r"(?:details?|info|information|m[ae]+hiti|jaa?nkaa?ri|brochures?|catalog(?:ue)?s?|photos?|"
    r"videos?|"
    r"pdf|links?|quotation|quote|prices?|rates?|answer|reply|uttar|jawab|माहिती|जानकारी|डिटेल\S*|"
    r"ब्रोशर|फोटो|व्हिडिओ|वीडियो|लिंक|उत्तर|जवाब|किंमत|कीमत)"
)
_SOON: Final = (
    r"(?:soon|shortly|la[vu]kar(?:a?ch)?|jald(?:i)?(?: hi)?|thody?a vel\S*|thodi der (?:mein|me)|"
    r"लवकर(?:च)?|जल्द(?:ी)?(?: ही)?|थोड्या वेळात|थोडी देर में)"
)
_DO: Final = (
    r"(?:call|phone|fon|contact|sampark|share|send|forward|reply|update|message|msg|whatsapp|mail|"
    r"check|confirm|connect)"
)
_DO_D: Final = r"(?:कॉल|फोन|संपर्क|सम्पर्क|शेअर|शेयर|सेंड|मेसेज|मैसेज|रिप्लाय|रिप्लाई|अपडेट|चेक|कन्फर्म|कंफर्म|मेल)"
_WILL_H: Final = (
    r"(?:y?enge|y?ange|y?ega|y?egi|unga|ungi|oonga|oongi|denge|dega|degi|dunga|dungi|doonga|"
    r"doongi|"
    r"di ja\S+gi|diya ja\S+ga|diye ja\S+ge)"
)
_WILL_HD: Final = (
    r"(?:ेंगे|एंगे|एँगे|येंगे|ेगा|ेगी|एगा|एगी|येगा|येगी|ूंगा|ूँगा|ूंगी|ूँगी|ऊंगा|ऊँगा|ऊंगी|ऊँगी|"
    r"देंगे|देगा|देगी|दूंगा|दूँगा|दूंगी|दूँगी|दी जा\S+गी|दिया जा\S+गा|दिए जा\S+गे)"
)
# "Aamhi baghu", "hum dekh lenge", "we will have a look": a wait without an end.
_WILL_LOOK: Final = _words(
    r"(?:we|i|they|team|someone|somebody)(?:'ll| will| shall)(?: \S+){0,2}? (?:look (?:at|into)|"
    r"have a look|take a look|see what)",
    r"(?:a{1,2}mh?i|mi|team)(?: \S+){0,4} (?:baghu|bagh?to|bagh?te|pahu|tapasu|"
    r"(?:baghun|check karun) (?:gheu|gheto|ghete))(?! (?:shak|ka|ya))",
    r"(?:hum|ham|main|mai|team)(?: \S+){0,4} (?:dekhenge|dekhunga|dekhungi|"
    r"(?:dekh|check kar) (?:lenge|lunga|lungi|leta|lete|leti))",
    r"(?:आम्ही|मी|टीम)(?: \S+){0,4} (?:बघू|पाहू|तपासू|बघतो|बघते|पाहतो|पाहते|बघून घेऊ)(?! (?:शक|का|या))",
    r"(?:हम|मैं|टीम)(?: \S+){0,4} (?:देखेंगे|देखूंगा|देखूंगी|देखूँगा|देखूँगी|"
    r"(?:देख|चेक कर) (?:लेंगे|लूंगा|लूंगी|लूँगा|लूँगी|लेता|लेते|लेती))",
)
# "Hum aapki calls check karte hain" says what the work is.
_THE_WORK: Final = _words(
    r"(?:hum|ham)(?: \S+){1,5} check karte (?:hain|hai|h)", r"हम(?: \S+){1,5} चेक करते (?:हैं|है)"
)
_SOMEBODY_WILL: Final = _words(
    r"(?:we|i|they|he|she|team|someone|somebody|person|people|manager|executive|expert|colleague|"
    r"member|teammate|advisor|counsell?or|representative)(?:'ll| will| shall| is going to|"
    r" are going "
    r"to)(?: \S+){0,3}? (?:send|share|forward|provide|mail|email|call|ring|phone|contact|reach|"
    r"connect|write|message|text|tell|let you know|get back|come back|get in touch|be in touch|"
    r"follow up|update you|give you (?:\S+ ){0,3}?" + _NEWS + r")",
    r"(?:will|shall) be (?:\S+ )?(?:sent|shared|mailed|emailed|forwarded|provided) (?:to you|"
    r"with you|"
    r"here|soon|shortly|by)|you(?:'ll| will) be contacted",
    rf"you(?:'ll| will) (?:\S+ )?(?:get|receive|hear)(?: \S+){{0,6}} (?:{_SOON}|from (?:us|our|"
    rf"the))",
    r"let me (?:send|share|forward|check|find out|ask)",
    # Marathi in Latin letters.
    r"(?:pa+th?a*[vw]a?|ka+l[aw]?[vw]a?|sa+ng)(?:e?il|el|til|en|in|nar|naar)",
    r"(?:pa+th?a*[vw]|ka+l[aw]?[vw]|sa+ng)(?:u|oo)(?! shak)",
    r"pa+th?a*[vw]a?nyat ye\S+|pa+th?a*[vw]l[aei] jail",
    rf"{_DO} (?:kar(?:e?il|el|til|en|in|nar|naar)|sadh(?:el|il|til))|{_DO} (?:karu|"
    rf"sadhu)(?! (?:shak|ka))",
    r"lih(?:il|el|itil|in|ito|ite|u)(?! shak)",
    rf"{_NEWS}(?: \S+){{0,3}} (?:de(?:e?il|el|til|nar|naar)|deu(?! shak))",
    rf"{_SOON}(?: \S+){{0,7}} (?:mil(?:el|til|nar)|ye(?:il|el|til)|de(?:il|el|til))",
    # Hindi in Latin letters.
    rf"(?:bh[ae]?j|bh[ie]jwa|likh|bata|batla|pahun?cha|{_DO} k(?:a)?r) ?(?:kar |ke )?{_WILL_H}",
    rf"{_NEWS}(?: \S+){{0,3}} (?:de )?(?:denge|dega|degi|dunga|dungi)",
    rf"{_SOON}(?: \S+){{0,7}} (?:mil ?ja\S+|mileg[aie]|milenge|aa ?ja\S+)",
    # Hindi.
    rf"(?:भेज|भिजवा|लिख|बता|पहुंचा|पहुँचा|{_DO_D} कर) ?{_WILL_HD}",
    rf"{_NEWS}(?: \S+){{0,3}} (?:दे )?(?:देंगे|देगा|देगी|दूंगा|दूँगा|दूंगी|दूँगी)",
    rf"{_SOON}(?: \S+){{0,7}} (?:मिल जा\S+|मिलेग[ाी]|मिलेंगे|आ जा\S+)",
    # Marathi.
    r"(?:पाठव|कळव|सांग)(?:ेल|तील|ेन|ीन|णार)|(?:पाठवू|कळवू|सांगू)(?! शक)|"
    r"पाठव(?:ण्यात ये\S+|ल[ाीे] जाईल)",
    rf"{_DO_D} (?:कर(?:ेल|तील|ेन|ीन|णार)|साध(?:ेल|तील))|{_DO_D} (?:करू|साधू)(?! (?:शक|का))",
    r"लिह(?:ील|ेल|ितील|ीन)|लिहू(?! शक)",
    rf"{_NEWS}(?: \S+){{0,3}} (?:दे(?:ईल|तील|णार)|देऊ(?! शक))",
    rf"{_SOON}(?: \S+){{0,7}} (?:मिळ(?:ेल|तील|णार)|येईल|येतील)",
)
# What people write as often: "pathvun deto", "vicharun sangto", "team aapse baat karegi",
# "थोड़ी देर में भेजता हूँ", "expect a call from us".
_PEOPLE: Final = (
    r"(?:team|teammate|colleague|executive|expert|manager|advisor|counsell?or|someone|somebody|"
    r"(?:a|another) person|ko[nh]i(?:tari)?|sahkari|pratinidhi|vyakti|insaa?n|manus|"
    r"टीम|सहकारी|प्रतिनिधी|प्रतिनिधि|व्यक्ती|व्यक्ति|कोणीतरी|कोणी|कोई|इंसान|माणूस)"
)
_WAY: Final = (
    r"(?:call|phone|fon|message|msg|reply|mail|uttar|jawab|कॉल|फोन|मेसेज|मैसेज|रिप्लाय|उत्तर|जवाब)"
)
_SENDS_NOW: Final = (
    r"(?:pa+th?a*[vw]a?t(?:o|e|oy|ey)|bh[ae]?j(?:t[aei]|wat[aei]| ?ra?h[aei]) (?:hu|"
    r"hun|hoon|hain|hai)|"
    r"share kar(?:to|te|toy|t[aei] (?:hu|hun|hoon|hain))|पाठव(?:तो|ते|तोय|तेय)|"
    r"भेज(?:ता|ती|ते| रहा| रही| रहे) (?:हूं|हूँ|हैं))"
)
_AS_OFTEN: Final = _words(
    rf"{_PEOPLE}(?: \S+){{0,3}} (?:will|can) (?:\S+ )?(?:help|guide|assist|explain)",
    rf"let me (?:get|find|have)|(?:will|shall|\S+'ll) get (?:\S+ )?{_NEWS}",
    r"expect (?:a|an|the|our) (?:\S+ )?(?:call|message|reply|mail)",
    r"(?:am|are|i'm|we're|have) (?:asking|asked|telling|told|informing|informed) (?:the|our|my)",
    # Marathi.
    r"(?:pa+th?a*[vw]|ka+l[aw]?[vw])u?n (?:de(?:to|te|toy|tey|ti|tat|il|eil|el|nar)|deu(?! shak))",
    r"vicharu?n (?:sang|ka+l[aw]?[vw]|pa+th?a*[vw]|baghu?n)\S*",
    r"(?:\S+sh?i|\S*sobat) (?:\S+ )?bol(?:e?l|til|nar|u(?! shak))",
    rf"{_WAY} (?:ye(?:il|el|eil|nar)|aa ?ja\S+|aa?y?eg[aie]|येईल|येणार|आ जा\S+|आएग[ाी]|आयेग[ाी])",
    rf"{_NEWS}(?: \S+){{0,3}} (?:ye(?:il|el|eil|nar)|येईल|येणार)",
    r"(?:पाठवून|कळवून) (?:दे(?:तो|ते|तोय|तात|ईल|तील|णार)|देऊ(?! शक))",
    r"विचारून (?:सांग|कळव|पाठव|बघून)\S*",
    r"\S+शी (?:\S+ )?बोल(?:ेल|तील|णार|ू(?! शक))",
    # Hindi.
    rf"(?:aapse|apse|tumse) (?:\S+ )?ba+t kar ?{_WILL_H}|(?:आपसे|तुमसे) (?:\S+ )?बात कर ?{_WILL_HD}",
    r"(?:pooch|puch|poochh|puchh|pata) ?(?:kar|ke|karke) (?:bata|likh|bhej)\S*",
    r"(?:पूछ|पता) ?(?:कर|के|करके) (?:बता|लिख|भेज)\S*",
    r"bh[ie]jwa (?:de\S*|raha|rahe|rahi)|भिजवा (?:दे\S*|दूं\S*|दूँ\S*|रह\S*)",
    # A person who explains, and what is on its way later.
    rf"{_PEOPLE}(?: \S+){{0,4}} (?:samjha|bata|guide kar|samjhav|समझा|बता|गाइड कर) ?(?:de )?"
    rf"(?:{_WILL_H}|{_WILL_HD}|degi|dega|denge)",
    rf"{_PEOPLE}(?: \S+){{0,4}} (?:guide kar(?:e?l|til)|samjav(?:e?l|til)|"
    rf"samjavu?n sang\S+|समजाव\S+)",
    rf"{_SOON}(?: \S+){{0,6}} {_SENDS_NOW}",
)
# The same for what they get. "On the website you find all details" is a place, no promise.
_THEY_GET: Final = _words(
    rf"{_NEWS}(?: \S+){{0,4}} (?:mil(?:el|til|nar)|mil ?ja\S+|mileg[aie]|milenge|मिळ(?:ेल|तील|णार)|"
    r"मिल जा\S+|मिलेग[ाी]|मिलेंगे)",
    rf"{_NEWS}(?: \S+){{0,4}} (?:aa ?ja\S+g[aie]|आ जा\S+ग[ाी])",
)
_IS_THERE: Final = _words(
    r"(?:web ?site|brochure|link|pdf|file|video|page|insta\S*|youtube|class|session|"
    r"course|training|"
    r"वेबसाइट|वेबसाईट|ब्रोशर|लिंक|पीडीएफ|व्हिडिओ|वीडियो|क्लास|कोर्स) ?(?:var|vr|madh?ye|madhe|par|pe|"
    r"me|mein|वर|मध्ये|पर|में)|"
    r"(?:वेबसाइटवर|वेबसाईटवर|ब्रोशरमध्ये|लिंकवर|व्हिडिओमध्ये|क्लासमध्ये|कोर्समध्ये)|"
    r"(?:on|in) (?:the|our|this) (?:\S+ )?(?:web ?site|brochure|link|pdf|video|page|class|course)"
)
# "If you tell us your city we will check": it waits for them.
_WAITS_FOR_THEM: Final = _words(
    r"(?:if|once|when|after) (?:you|u)(?: \S+){1,6}",
    r"agar|agr|jar|अगर|जर|(?:\S+(?:enge|oge|le|las|lyas|lat)|\S+(?:ेंगे|ोगे|ले|लं|ल्यास|लात)) "
    r"(?:to|toh|tar|तो|तर)",
    r"^(?:aap|tum|tumhi|आप|तुम|तुम्ही) (?:\S+ ){0,2}\S+(?:enge|oge|ेंगे|ोगे)",
)


# "Tumhi photo pathavu shakta": what they, or we, can do is no promise.
_CAN: Final = re.compile(r"(?<!\S)\S+(?:u|ू) (?:shak|शक)\S*")


# "Write PERSON and the team takes over": it waits for them.
_WRITE_PERSON: Final = re.compile(
    r"(?<!\S)(?:(?:write|type|say) \W?person(?!\w)|\W?(?:person|व्यक्ति|व्यक्ती|माणूस)\W? "
    r"(?:likh\S*|liha\S*|lihi\S*|लिख\S*|लिह\S*))"
)


def promises(text: str | None) -> bool:
    """It tells them that somebody will do something: somebody then has to. A question ("Shall
    we call you?") and what waits for them first promise nothing."""
    for sentence in sentences(text or ""):
        if _WRITE_PERSON.search(plain(sentence)):
            continue
        parts = [_THE_WORK.sub(" ", _CAN.sub(" ", part)) for part in clauses(sentence)]
        if "?" in sentence or _any(parts, _WAITS_FOR_THEM):
            continue
        said = (_LATER_BY_SOMEBODY, _SOMEBODY_WILL, _AS_OFTEN, _WILL_LOOK)
        if any(_any(parts, one) for one in said):
            return True
        if any(_THEY_GET.search(part) and not _IS_THERE.search(part) for part in parts):
            return True
    return False


_ENDS: Final = re.compile(
    r"(?<=[.!?\u0964])(?<!\bDr\.)(?<!\bMr\.)(?<!\bMs\.)(?<!\bMrs\.)(?<!\bRs\.)(?<!\bNo\.)"
    r"(?<!(?<!\w)\d\.)(?=\s)|(?<=\n)",
    re.IGNORECASE,
)


def sentences(text: str) -> list[str]:
    """The sentences and the lines of a list, each with what stands around it: joined again they
    are the same text. A link, "10.30" and "1. First" stay whole."""
    out: list[str] = []
    for part in _ENDS.split(text):
        if out and open_quote(out[-1]) and "\n" not in out[-1]:
            out[-1] += part  # the name of a book holds a "?": it is not cut in the middle
        elif part:
            out.append(part)
    return out


def open_quote(text: str) -> bool:
    return text.count('"') % 2 == 1 or text.count("\u201c") > text.count("\u201d")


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
    rf"(?:{_WILL}|ill|let me|going to|gonna)(?! (?:you|u|not|"
    rf"never)(?!\S)) (?:\S+ ){{0,3}}?{_BACK}",
    r"(?:get|getting|come|coming) back to (?:you|u)|revert (?:back|soon|shortly|to (?:you|u))",
    r"(?:am|are|is|i'm|we're|just) (?:checking|looking into|finding out|asking)",
    r"^(?:(?:ok|please|pls|wait|just) )*checking$",
    r"(?:give|allow) (?:me|us) (?:\S+ )?(?:moment|minutes?|mins?|hours?|time|while|day)",
    r"^(?:just |only |bas )?(?:one|1|a|ek) (?:moment|minute|minit|min|sec|second)"
    r"(?: please| pls)?$",
    r"^(?:\d{1,2}|ek|do|don|paanch) (?:moment|minutes?|minit|mins?|sec|seconds?) (?:please|pls|"
    r"plz|"
    r"wait|ruko|rukiye|dijiye|do|dya|thamba)$",
    r"(?:b[ah]?ta|likh|puch|poochh?|dekh|bol)\S* (?:hu|hun|hoon|hain|he|h)",
    r"bh[ae]?j(?:t[aei]| ?ra?h[aei]) (?:hu|hun|hoon|hain|hai|he|h)",
    r"(?:b[ah]?ta|likh|puch|poochh?|dekh|bol|bh[ae]?j)(?:y?enge|y?ange|unga|ungi|oonga|dunga|"
    r"dungi|"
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
    r"(?:लिख|बता|देख|पूछ|बोल|भेज)(?:ते हैं|ता (?:हूं|हूँ)|ती (?:हूं|हूँ)|ेंगे|एंगे|येंगे|ेगी|"
    r"ेगा|एगी|एगा|ूंगा|"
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
