"""The two objections every seller hears, known by their own words in four languages.

"I will get back to you" (or "I'll think about it") and "Your price is too high" are
answered at once with Dipak's own lesson, also while the AI answers other questions: the
lesson holds the exact words to say, and nobody waits for it with a buyer on the line.

Only the plain objection counts. A question that brings facts of its own (a number, a
product, a rival, a reason) or asks for something to be written needs an answer made for it.
"""

from __future__ import annotations

import re
import unicodedata
from typing import NamedTuple

from ac_platform.ask_dipak.chat_language import Language

THINK = "OB03"
PRICE = "PB03"
LONGEST = 22


class Objection(NamedTuple):
    lesson: str
    #: The language its words are in, where they say so more surely than the recognizer.
    language: Language | None


#: Facts or a task of the seller's own: the plain lesson would pass them by.
_OWN = re.compile(
    r"\d|\b(?:insurance|polic(?:y|ies)|saas|software|projects?|premiums?|two line|draft|write|"
    r"message|email|whatsapp|script|dialogue|roleplay|practi[cs]e|because|although|but|only|"
    r"already|after|when should|how often|monthly|annually|quarter|deadline|instal?lments?|emi|"
    r"procurement|cash flow|delayed|competitors?|compar\w+|cheaper|budget|afford|discount|"
    r"value|partner|wife|husband|boss|lekin|kyunki|magar|pan|karan|likh\w*|lih\w*|sast\w*|"
    r"swast\w*)\b|"
    r"प्रोजेक्ट|बीमा|पॉलिसी|सॉफ्टवेअर|सॉफ्टवेयर|लिख|लिह|प्रैक्टिस|सराव|क्योंकि|लेकिन|मगर|केवल|"
    r"सिर्फ|अगले महीने|अगली तिमाही|पुढच्या महिन|पुढील तिमाही|कारण|परंतु|फक्त|हप्त|किस्त|"
    r"प्रतिस्पर्ध|तुलना|परवड|बजट|बजेट|फायदा|स्वस्त|सस्त|छूट|सवलत|पत्नी|पती|पार्टनर|मैसेज|मेसेज"
)
#: The same words about the seller themselves: their own numbers, their own thinking, this
#: app. No buyer said them, so no lesson about a buyer answers them.
_THEMSELVES = re.compile(
    r"\b(?:conversion|connect\w*|talk|cancel\w*|reject\w*|show|drop\w*|response|reply|win|"
    r"success|clos\w+|pick ?up|answer|bounce|churn) (?:ki |ka )?rate\b|"
    r"\bsales ?x ?ray\b|\bam i\b|"
    r"\b(?:what|how) (?:do|does|did|should|shall|can|could|would|to)(?: (?:i|you|we))? think\b|"
    r"\byou think\b|\bi (?:keep|always|often) think|"
    r"\bi think about (?:this|that|the|my) \w+|"
    r"\bable to think\b|\bhow much time\b|"
    r"\bthink(?:ing)? (?:before|like|big|bigger|faster|clearly)\b|"
    r"\b(?:get|make|help|push|force) (?:\w+ ){1,2}(?:to )?think\b|"
    r"\bhow (?:do|can|could|should|will) i (?:charge|ask|(?:get|come|circle) back)\b|"
    r"\bsoch ?(?:samajh ?)?(?:kar|ke|kr) (?:bolna|bolne|baat)\b|"
    r"(?:रिजेक्|कन्वर्|कनेक्|कैंसि|कैन्स|कॅन्स|टॉक|ड्रॉप|क्लोजिंग)\S* रेट|"
    r"सोच ?(?:समझ ?)?(?:कर|के) (?:बोलना|बोलने|बात)|विचार करून बोलाय"
)

_THINK: tuple[tuple[Language | None, str], ...] = (
    (
        "mr",
        r"विचार कर(?:ून|तो|ते|तोय|तेय|ेन|ू द्या|ायला|ायचा)|"
        r"(?:नंतर|मग|उद्या|तुम्हाला|परत|पुन्हा) (?:\S+ )?(?:कळव|सांग)(?:तो|ते|तोय|तेय|तात|ेन|ू)|"
        r"\bvicha?ar kar(?:un|to|te|toy|en|ayla|aycha)\b|"
        r"\b(?:nantar|mag|udya|tumhala|parat|punha) (?:\w+ )?"
        r"(?:kalav|kalv|sang)(?:to|te|toy|en|in|tat)\b",
    ),
    (
        "hi",
        r"सोच ?(?:कर|के|ूंग|ूँग|ेंगे|ने (?:का|के|दो|दीजिए|दीजिये)|ना (?:है|पड़|होगा)|"
        r"लूँ|लूं|लेता|लेते|लेती|समझ)|"
        r"बता(?:ऊँग|ऊंग|उंग|एंगे|एँगे|येंगे| दूँग| दूंग| देंगे)|"
        r"(?:बाद में|आपको|फिर|कल|वापस) (?:\S+ )?बता(?:ता|ते|ती) (?:हूँ|हूं|हैं|है)",
    ),
    (
        "hinglish",
        r"\bsoch ?(?:kar|ke|kr|k|unga|ungi|enge|na hai|na padega|ne (?:ka|ke|do|dijiye)|"
        r"lu|lun|lunga|lete|leta|leti|samajh)\b|"
        r"\bbata(?:unga|ungi|oonga|oongi|enge|yenge| dunga| dungi| denge)\b|\bbtaunga\b|"
        r"\b(?:baad (?:me|mein|mai)|aapko|apko|phir|fir|kal|wapas) (?:\w+ )?"
        r"b[a]?ta(?:ta|te|ti) (?:hu|hun|hoon|hain|hai)\b",
    ),
    (
        None,
        r"\b(?:get|come|revert|circle) back (?:to|with) (?:you|me|us)\b|"
        r"\b(?:ll|will|would|d) (?:get|come|revert|circle) back\b|"
        r"\b(?:ll|will) revert\b|"
        r"\bthink(?:ing)? (?:about|over|on) (?:it|this|that)\b|\bthink it over\b|"
        r"\blet me think\b|\b(?:ll|will|to) think\b|\btime to think\b|"
        r"\b(?:ll|will) let (?:you|me|us) know\b",
    ),
)

_PRICE: tuple[tuple[Language | None, str], ...] = (
    (
        "mr",
        r"महाग|(?:किंमत|किमत|रेट|दर|भाव|प्राइस|फी|खर्च)(?: \S+){0,3} (?:जास्त|जास्ती|अधिक)|"
        r"\bmah[ae]g\b|"
        r"\b(?:kimm?at|price|rate|bhaa?v|dar|fees?)(?: \w+){0,3} jaa?st[ai]?\b",
    ),
    (
        "hi",
        r"म[हँं]{1,3}ग[ाीे]|"
        r"(?:क़ीमत|कीमत|दाम|रेट|प्राइस|भाव|फीस|खर्च|पैसे)(?: \S+){0,3} (?:ज़्यादा|ज्यादा|अधिक|हाई)",
    ),
    (
        "hinglish",
        r"\bm[ae](?:h[ae]?n|nh)h?g[aie]\b|"
        r"\b(?:price|rate|cost|quote|keemat|kimat|daam|fees?|charges?|paise|paisa)(?: \w+){0,3} "
        r"(?:z|j)y?a+d[ae]h?\b|"
        r"\b(?:price|rate|cost|quote|fees?|charges?)(?: \w+){0,2} (?:bahut|bohot|bahot|kaafi|kafi)"
        r" (?:high|hai|hain)\b",
    ),
    (
        None,
        r"\b(?:price|prices|pricing|rates?|costs?|quote|quotation|fees?|amount|charges?)"
        r"(?: \w+){0,3} (?:too|very|so|quite|really|way too|bit|little|pretty) (?:high|much)\b|"
        r"\b(?:too|very|so|quite|really|bit|little|pretty|is|are|s|it|looks?|seems?|sounds?) "
        r"(?:expensive|costly|pricey)\b|"
        r"\b(?:charg|ask)(?:e|es|ing) (?:too|so|very) much\b|\bcosts? too much\b|"
        r"\b(?:too|very) high (?:a )?(?:price|rate|cost|fee)\b",
    ),
)


def _plain(text: str) -> str:
    # NFC, so that a letter typed with its dot in two ways is one letter here.
    words = unicodedata.normalize("NFC", text).casefold()
    return " ".join(re.sub(r"[^\w\s\u0900-\u097f]|[।॥]", " ", words).split())


def _said(
    words: str, forms: tuple[tuple[Language | None, str], ...]
) -> tuple[bool, Language | None]:
    for language, form in forms:
        if re.search(form, words):
            return True, language
    return False, None


def recognize(text: str) -> Objection | None:
    """The objection a message is about, when it is nothing but that objection."""
    words = _plain(text)
    if not words or len(words.split()) > LONGEST or _OWN.search(words):
        return None
    if _THEMSELVES.search(words):
        return None
    thinks, think_language = _said(words, _THINK)
    price, price_language = _said(words, _PRICE)
    if thinks == price:
        # Neither, or both at once: which one matters is not ours to guess.
        return None
    if thinks:
        return Objection(THINK, think_language)
    return Objection(PRICE, price_language)


__all__ = ["PRICE", "THINK", "Objection", "recognize"]
