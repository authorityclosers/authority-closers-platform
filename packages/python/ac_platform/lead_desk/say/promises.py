"""What a company refuses or charges for, and a message that gives it away all the same.

"No free samples", "Courier is ₹80", "No refund", "One year against leaks": such an answer is a
rule about one topic. A message breaks it only when it plainly gives the thing: "Delivery is free
for you", "मोफत नमुना पाठवतो". Without such an answer nothing is said here. Pure, by rule."""

from __future__ import annotations

import re
from collections.abc import Iterable
from typing import Final, Literal, NamedTuple

_W: Final = r"[\w\u0900-\u0963\u0970-\u097f]"


def _rx(*parts: str) -> re.Pattern[str]:
    return re.compile(rf"(?<!{_W})(?:{'|'.join(parts)})(?!{_W})")


class Policy(NamedTuple):
    #: "given": an answer gives it for nothing. "free": it costs money. "none": there is no such
    #: thing. "years": no longer than so many months.
    kind: Literal["free", "none", "years", "given", "gift", "never"]
    topic: str
    #: The answer's place among those given.
    at: int
    months: int = 0
    #: The words it is about, for "gift" and "never".
    words: tuple[str, ...] = ()


_FREE_TOPICS: Final = {
    "delivery": _rx(
        r"deliver\w*|dil[ie]very|delivary|shipping|couriers?|courior|postage|transport\w*|freight|"
        rf"डिलि{_W}*|डिली{_W}*|डेलि{_W}*|कुरि{_W}*|कूरि{_W}*|शिपिंग|पोस्टेज|ट्रान्सपोर्ट|"
        rf"ट्रांसपोर्ट"
    ),
    "sample": _rx(rf"samples?|sampal|namun\w*|सैंपल|सैम्पल|सॅम्पल|सँपल|सॅंपल|नमुन{_W}*|नमून{_W}*"),
    "printing": _rx(rf"print\w*|logos?|naam|naav|names?|छपा{_W}*|प्रिंट{_W}*|प्रिंटिंग|लोगो|नाम|नाव"),
    "wrapping": _rx(rf"(?:gift ?)?wrap\w*|gift pack\w*|रॅपिंग|रैपिंग|गिफ्ट पॅक{_W}*|गिफ्ट पैक{_W}*"),
    "trial": _rx(rf"trials?|ट्रायल{_W}*"),
    "design": _rx(rf"designs?|designing|डिझाइन{_W}*|डिझाईन{_W}*|डिजाइन{_W}*"),
    "inspection": _rx(rf"inspections?|site visits?|इन्स्पेक्शन|इंस्पेक्शन|इन्स्पेक्शन{_W}*"),
    "fitting": _rx(rf"fitting|install\w*|फिटिंग|इन्स्टॉल{_W}*|इंस्टॉल{_W}*"),
}
_FREE: Final = _rx(
    r"free|muft|mufat|mofat|phukat|complimentary|(?:at )?no (?:extra |additional |\w+ )?(?:cost|"
    r"charges?)|"
    r"(?:(?:kahi|kaahi|koi|kuch|kuchh)\s+)?(?:paise|charge|charges)\s+(?:nahi\w?|naahi)|"
    r"(?:(?:काही|कोई|कुछ)\s+)?(?:पैसे|चार्ज)\s+(?:नाहीत?|नहीं|नही)|"
    r"without (?:any )?(?:extra )?(?:cost|charges?)|फ्री|मोफत|मुफ्त|मुफ़्त|मुफ़्त|फुकट|विनामूल्य|"
    r"निःशुल्क"
)
#: "Feel free", "sugar free", "are you free at 5": nothing is given away.
_NOT_GIVEN: Final = _rx(
    r"feel free|(?:toll|sugar|tax|duty|gluten|lead|bpa|hands|rust|chemical|oil|stress|error|"
    r"worry|hassle|risk|dust|plastic|cruelty|interest)[ -]?free|free (?:size|time|slot|"
    r"on (?:\d|the \d|that|mon|tue|wed|thu|fri|sat|sun)\w*|of (?!cost|"
    r"charge)\w+|from|now|at|after|till|until|to (?:talk|call|ask|visit|meet)|tomorrow|today|ho|"
    r"hain|asal|aahat|ahat|ahes|hoke|houn)|(?:are|am|be|if|when|i'm|you're|is (?:he|she|sir)) "
    r"(?:you |u |i )?free (?:for|this|in|around)|(?:are|when|if|am|i'm) (?:you |u |i )?"
    r"free|sir free|aap free|tumhi free|free (?:करून|झाल\w*)|"
    r"शुगर ?फ्री|शुगर ?फ़्री|फ्री (?:हो|हैं|आहात|आहे का|झाल)"
)
_NOT: Final = _rx(
    r"not?|never|cannot|cant|can't|won't|wont|don't|dont|doesn't|isn't|aren't|without|nahi\w?|"
    r"nahin|nai|naahi|naahii|nako|naka|mat|नहीं|नही|नाही|नाहीत|नको|नका|मत|न"
)
# "No sir, it is free": the no answers them.
_NO_FIRST: Final = re.compile(
    r"\s*(?:no|nahi|nahin|naahi|नहीं|नही|नाही)\s*(?:,|(?:sir|ji|madam|mam|सर|जी|मॅडम|मैडम)(?=\s))"
)
_PAID: Final = re.compile(
    r"₹|\brs\b|rupa?y|rupees?|रुपय|chargeable|extra|separate|alag|vegl|usual price|"
    r"same price|full price|अलग|वेगळ|अतिरिक्त"
)
_CUT: Final = _rx(
    r"discounts?|chh?oots?|chh?ut|savalat|sawlat|savlat|concessions?|rebates?|"
    r"डिस्काउंट|डिस्काऊंट|छूट|सूट|सवलत"
)
_SAME: Final = _rx(
    r"same (?:price |rate )?for (?:all|every\w*|one)|one price for (?:all|every\w*)|fixed prices?|"
    r"sabke liye same|sabke liye ek|सबके लिए एक|सगळ्यांना (?:एकच|सारख\w*)"
)
_PIECES_FREE: Final = re.compile(
    rf"\d+\s*(?:{_W}+\s+){{0,2}}?(?:free|मोफत|मुफ्त|मुफ़्त|फ्री)(?!{_W})|(?<!{_W})(?:one|ek|एक|"
    rf"1)\s+"
    rf"(?:{_W}+\s+){{0,2}}?(?:free|मोफत|मुफ्त|मुफ़्त|फ्री)(?!{_W})|"
    rf"(?<!{_W})free\s+(?:pieces?|boxes?|items?|units?|copy|copies)"
)
_NONE_TOPICS: Final = {
    "refund": _rx(
        r"refunds?|refunded|money ?back|(?:paise|paisa) (?:wapas|vapas|vaapas|parat)|"
        rf"(?:पैसे|पैसा) (?:वापस|वापिस|परत)|रिफंड{_W}*|रिफ़ंड|रिफ़ंड"
    ),
    "return": _rx(
        r"returns? (?:it|them|allowed|accepted|possible|policy|within|kar\w*)|can return|"
        r"take (?:it|them) back|(?:maal|box|piece) (?:wapas|vapas|parat) (?:le\w*|ghe\w*)|"
        r"return (?:ho|le|milega|ghe)\w*"
    ),
    "credit": _rx(rf"on credit|credit (?:de|di|mil|bhi|pan)\w*|udhaa?r\w*|उधार{_W}*"),
    "cash on delivery": _rx(r"c\.?o\.?d|cash on delivery|कॅश ऑन डिलिव्हरी|कैश ऑन डिलीवरी"),
    "discount": _CUT,
}
_LEARN_NONE: Final = {
    **_NONE_TOPICS,
    "return": _rx(r"returns?|returned|परत|वापस|wapas|parat"),
    "credit": _rx(rf"credit|udhaa?r\w*|उधार{_W}*"),
}
_GIVES: Final = _rx(
    r"yes|haan|ho|full|get|gets|give|giving|offer|offering|promise|guaranteed?|assure|possible|"
    r"allowed?|"
    r"accept(?:ed)?|available|can|will|"
    r"mil(?:ega|egi|enge|el|til|ta|to|te|jaye?ga|jayegi)|mil jaye?g[ai]|de (?:dunga|dungi|denge|"
    r"dete)|"
    r"dunga|dungi|denge|dein|deto|dete|deu|kar (?:dunga|denge|dete)|karto|karte|ho jaye?ga|hoil|"
    r"hota hai|hai|ahe|aahe|"
    rf"मिल जा{_W}*|"
    rf"हाँ|हां|हो|पूरा|पूर्ण|मिलेग{_W}*|मिळेल|मिळतील|मिळत{_W}*|देंगे|दूंगा|दूँगा|दूंगी|दूँगी|"
    rf"देतो|देते|देऊ|"
    rf"देईन|करतो|करते|करू|होईल|हो जाएगा|है|आहे"
)
_ASIDE: Final = _rx(
    r"if|agar|jar|unless|only|sirf|except|double|twice|extra|excess|mistake|cancel\w*|broken|"
    r"damaged?|defect\w*|was|were|last|earlier|over|ended|policy|ask|check|confirm|"
    r"your|aapka|tumcha|mila|milale|received|done|initiated|processed|"
    rf"अगर|जर|फक्त|सिर्फ|विचार{_W}*|पूछ{_W}*|तुटल{_W}*|टूट{_W}*|मिळाल{_W}*|मिला"
)
_BEFORE: Final = _rx(
    r"was|were|last (?:year|month|time|week|diwali)|earlier|over|ended|expired|used to|tha|thi|"
    r"था|थी|थे|होता|होती|होते|"
    r"somebody|someone|others?|they|their|market|elsewhere|you (?:said|asked|told|want\w*)|"
    r"ask|check|confirm|founder|"
    rf"विचारून|पूछकर|विचार{_W}*"
)

_NUMBERS: Final = {
    word: at
    for at, words in enumerate(
        (
            "one ek एक 1",
            "two do don दो दोन 2",
            "three teen tin तीन 3",
            "four char चार 4",
            "five paach panch पाच पांच पाँच 5",
            "six chhe saha छह सहा 6",
            "seven saat सात 7",
            "eight aath आठ 8",
            "nine nau नऊ नौ 9",
            "ten das daha दस दहा 10",
        ),
        1,
    )
    for word in words.split()
}
_TIME: Final = re.compile(
    rf"(?<!{_W})(?P<n>\d{{1,2}}|{'|'.join(_NUMBERS)})[\s-]*(?:(?P<y>years?|yrs?|saal|sal|varsh\w*|"
    rf"वर्ष{_W}*|वर्षां{_W}*|साल)|(?P<m>months?|mahin\w*|महिन{_W}*|महीन{_W}*))(?!{_W})"
)
_WARRANTY: Final = _rx(
    r"guarantee|warranty|guaranty|gaurantee|garanti|waranti|गॅरंटी|गारंटी|वॉरंटी|वारंटी|हमी"
)
_LIFE: Final = _rx(r"life ?time|life ?long|आजीवन|लाइफटाइम|लाईफटाईम")
FOR_EVER: Final = 1200


def _months(text: str) -> int:
    if _LIFE.search(text):
        return FOR_EVER
    most = 0
    for found in _TIME.finditer(text):
        number = int(found["n"]) if found["n"].isdigit() else _NUMBERS[found["n"]]
        most = max(most, number * (12 if found["y"] else 1))
    return most


_PARTS: Final = re.compile(r"[.!?\u0964\n;]+(?!\d)")

# "No refund after the first week", "below ₹2,000", "outside Pune", "for new shops": the no holds
# only there, and what holds elsewhere the answer doesn't say.
_LIMIT: Final = _rx(
    r"after|before|below|under|above|over|beyond|outside|inside|within|between|during|until|till|"
    r"up ?to|upto|less than|more than|fewer than|at least|minimum|maximum|unless|except|"
    r"excluding|if|when|where|while|once|without|other than|apart from|"
    r"baad|baa?d me|pehle|pehele|neeche|niche|upar|uper|andar|bahar|baahar|tak|agar|bina|"
    r"chhod\w*|ke alawa|kam|zyada|jyada|"
    r"nantar|adhi|aadhi|khali|khalil|var|varti|varil|aat|baher|paryant|jar|shivay|"
    r"peksha|naya|naye|nayi|nav[aei]|navin|naveen|puran[aei]|jun[aei]|junya|"
    r"नया|नए|नये|नई|नवा|नवे|नवी|नवीन|नव्या|पुराने|पुरानी|पुराना|जुना|जुने|जुनी|जुन्या|"
    rf"बाद|पहले|नीचे|ऊपर|अंदर|अन्दर|बाहर|तक|अगर|बिना|सिवा{_W}*|छोड़{_W}*|कम|ज़्यादा|ज्यादा|"
    rf"{_W}*नंतर|{_W}*आधी|{_W}*पूर्वी|{_W}*खाली{_W}*|{_W}*वर|{_W}*वरील|{_W}*आत|{_W}*बाहेर{_W}*|"
    rf"{_W}*पर्यंत|{_W}*पेक्षा|जर|{_W}*शिवाय"
)
# "For new customers", "in Goa", "on Sunday".
_FOR: Final = re.compile(
    rf"(?<!{_W})(?:for|in|on|at|to|from|with|of)\s+(?:(?:the|an?|our|your|this|these|that|those|it|"
    rf"us|them|him|her)\s+)*(?P<what>{_W}+)?"
)
# "Goa me COD nahi", "naye customer ko udhaar nahi", "नवीन ग्राहकांना उधार नाही".
_AT: Final = re.compile(
    rf"(?P<what>{_W}+)\s+(?:me|mein|main|madhe|madhye|par|pe|ko|la|na|ke liye|sathi|saathi|"
    rf"में|मे|मध्ये|पर|को|ला|के लिए|साठी)(?!{_W})|"
    rf"(?P<one>{_W}{{2,}}?)(?:ांना|ांसाठी|साठी|मध्ये|ांमध्ये|ात|ला|वर)(?!{_W})"
)
#: No limit: "for anyone", "in any case", "to the customer".
_FOR_ALL: Final = _rx(
    r"any\w*|all|every\w*|each|no|now|us|you|me|customers?|buyers?|clients?|people|them|moment|"
    r"case|cost|free|general|whatever|reason|"
    r"kisi|koi|sab\w*|sagl\w*|konal\w*|kon\w*|kuth\w*|kadh\w*|kabhi|aap|aapko|tumha\w*|hum\w*|"
    r"aamh\w*|amh\w*|customer|grahak\w*|"
    rf"किसी|कोई|सब{_W}*|सभी|सगळ{_W}*|सर्व{_W}*|कोण{_W}*|कुठ{_W}*|कधी{_W}*|आप{_W}*|तुम्ह{_W}*|"
    rf"हम{_W}*|आम्ह{_W}*|ग्राहक{_W}*"
)


# "No discount, not for dealers either": all the more a no. "No refund, only a new piece."
_NOR: Final = re.compile(
    r"(?:,|\band\b)\s*(?:and\s+|or\s+)?not\s+(?:even\s+)?(?:for|on|to|in)\b[^,]*"
)
_ONLY: Final = re.compile(
    r"\W*(?:only|sirf|fakt|phakt|फक्त|सिर्फ)\s+(?:for|in|on|to|with|if|when|from)\s"
)


def _limited(part: str) -> bool:
    """Whether a no holds only here, then or for some."""
    part = _NOR.sub(" ", part)
    if _LIMIT.search(part):
        return True
    for pattern in (_FOR, _AT):
        for found in pattern.finditer(part):
            what = found["what"] or (found.groupdict().get("one") or "")
            if what and not (
                _FOR_ALL.search(what)
                or _FREE.search(what)
                or _any_topic(what)
                or any(words.search(what) for words in _LEARN_NONE.values())
                or _NOT.fullmatch(what)
            ):
                return True
    return False


def _opens(part: str) -> bool:
    """ "Only within 3 days.", "Above ₹2,000 it is free.": the no before it isn't the whole."""
    if _NOT.search(part):
        return False
    return bool(_ONLY.match(part) or _LIMIT.search(re.sub(r"\bbefore\b", " ", part)))


def _costs_here(part: str, words: re.Pattern[str]) -> bool:
    """ "Below ₹2,000 courier is ₹80": what it costs elsewhere isn't said."""
    said = ""
    for clause in re.split(r",(?!\d)", part):
        said = f"{said} {clause}"
        if _PAID.search(clause) or words.search(clause):
            break
    return _LIMIT.search(said) is not None


def learn(at: int, question: str, answer: str) -> Iterable[Policy]:
    """The rules one approved answer makes. Both texts in small letters."""
    parts = [part for part in _PARTS.split(answer) if part.strip()]
    for part in parts:
        if _FREE.search(_NOT_GIVEN.sub(" ", part)) and not _NOT.search(part):
            named = tuple(word for word in _WORD.findall(part) if _names_it(word))
            if named:
                yield Policy("gift", "gift", at, words=named)
        if _PROMISE.search(part) and _NOT.search(part) and not _LIMIT.search(part):
            left = _PROMISE.split(part)[-1]
            named = tuple(word for word in _WORD.findall(left) if _names_it(word))
            if 1 <= len(named) <= 2:
                yield Policy("never", "never", at, words=named)
    for topic, words in _FREE_TOPICS.items():
        about = bool(words.search(question))
        given = paid = limited = False
        for place, part in enumerate(parts):
            if not (words.search(part) or (about and not _any_topic(part))):
                continue
            free = _FREE.search(part) is not None
            no = _NOT.search(re.sub(r"no (?:extra |additional |\w+ )?(?:cost|charges?)", " ", part))
            if free and not no:
                given = True
            elif (
                (free and no) or _PAID.search(part) or place == 0 and no and _FREE.search(question)
            ):
                paid = True
                limited = limited or (
                    _limited(part) or (about and place == 0 and _limited(question))
                    if no
                    else _costs_here(part, words)
                )
        if given or paid and not limited:
            yield Policy("given" if given else "free", topic, at)
    text = f"{question}\n{answer}"
    for topic, words in _LEARN_NONE.items():
        asked = bool(words.search(question))
        for part in parts:
            no = _NOT.search(part)
            if no is None:
                continue
            hit = words.search(part)
            near = hit and len(part[min(no.end(), hit.end()) : max(no.start(), hit.start())]) < 25
            if near or (asked and part is parts[0] and part[: no.start()].strip() == ""):
                if not (
                    _limited(part)
                    or (asked and _LIMIT.search(question))
                    or any(_opens(other) for other in parts)
                ):
                    yield Policy("none", topic, at)
                break
    if _CUT.search(text) is None and _SAME.search(answer):
        yield Policy("none", "discount", at)
    if _WARRANTY.search(text) and (months := _months(answer)):
        yield Policy("years", "warranty", at, months)


_WORD: Final = re.compile(rf"{_W}{{3,}}")
_SMALL: Final = frozenset(
    [
        "free",
        "the",
        "and",
        "for",
        "you",
        "your",
        "our",
        "any",
        "one",
        "all",
        "are",
        "its",
        "with",
        "that",
        "this",
        "only",
        "from",
        "first",
        "each",
        "there",
        "never",
        "not",
        "say",
        "tell",
        "promise",
        "claim",
        "guarantee",
        "will",
        "can",
        "get",
        "have",
        "has",
        "give",
        "anything",
        "anybody",
        "anyone",
        "class",
        "full",
        "time",
        "after",
        "before",
        "then",
        "price",
        "fee",
        "pay",
        "paid",
        "order",
        "orders",
        "charge",
        "cost",
        "rupees",
        "not",
        "मोफत",
        "मुफ्त",
        "फ्री",
        "आहे",
        "है",
    ]
)
#: "Never promise a job".
_PROMISE: Final = re.compile(
    r"\b(?:promise|guarantee|assure)\w*(?:\s+(?:that|them|to|an?|any|the))*\b"
)
_SWEARS: Final = _rx(
    r"promis(?:e|ed|ing)|guarantee[ds]?|assured?|sure ?shot|100 ?(?:%|percent)|pakk[aei]|nakk[ei]|"
    r"definitely|surely|certainly|गॅरंटी|गारंटी|पक्का|पक्की|नक्की|हमखास|100 ?टक्के"
)


def _names_it(word: str) -> bool:
    return word not in _SMALL and not any(map(str.isdigit, word))


def settled(policies: Iterable[Policy]) -> tuple[Policy, ...]:
    """What one answer gives for nothing, somewhere or sometimes, another doesn't forbid."""
    rules = tuple(policies)
    given = {one.topic for one in rules if one.kind == "given"}
    return tuple(
        one
        for one in rules
        if one.kind != "given" and not (one.kind == "free" and one.topic in given)
    )


def _any_topic(text: str) -> bool:
    return any(words.search(text) for words in _FREE_TOPICS.values())


def after_no(text: str, start: int, end: int) -> int:
    """Where the words begin after a no that only answers what was asked."""
    found = _NO_FIRST.match(text, start, end)
    return found.end() if found and found.end() < end else start


def broken(policies: Iterable[Policy], said: str, asked: str, *, alone: bool) -> Policy | None:
    """The rule a clause plainly breaks. ``alone``: there is nothing in it but small words, so
    it answers what was asked before."""
    policies = tuple(policies)
    if not policies or _BEFORE.search(said):
        return None
    given = _FREE.search(_NOT_GIVEN.sub(" ", said))
    no = _NOT.search(
        re.sub(
            r"(?:at )?no (?:extra |additional |\w+ )?(?:cost|charges?)|no problem|"
            r"(?:paise|charges?|पैसे|चार्ज)\s+(?:nahi\w?|naahi|नाहीत?|नहीं|नही)",
            " ",
            said,
        )
    )
    for policy in policies:
        if policy.kind == "free" and given and not no:
            words = _FREE_TOPICS[policy.topic]
            if words.search(said) or (alone and words.search(asked)):
                return policy
        elif policy.kind == "none" and not no:
            if policy.topic == "discount":
                if (
                    given
                    and _PIECES_FREE.search(said)
                    and not _any_topic(said)
                    and not any(
                        word in said for one in policies if one.kind == "gift" for word in one.words
                    )
                ):
                    return policy
                if re.search(r"\d", said):
                    continue
            words = _NONE_TOPICS[policy.topic]
            if (
                words.search(said)
                and _GIVES.search(words.sub(" ", said))
                and not _ASIDE.search(said)
                and not re.search(r"₹|\d{3}", said)
            ):
                return policy
        elif policy.kind == "never" and not no:
            if _SWEARS.search(said) and all(
                re.search(rf"(?<!{_W}){re.escape(word)}", said) for word in policy.words
            ):
                return policy
        elif policy.kind == "years" and not no and _WARRANTY.search(said):
            if _months(said) > policy.months and not _ASIDE.search(said):
                return policy
    return None
