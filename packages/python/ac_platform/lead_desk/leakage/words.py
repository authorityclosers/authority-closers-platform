"""Which of the usual concerns a buyer's words are: price, "I'll think about it", "send me
the details", family, budget and paying in parts, comparing, trust, time, or not a fit.

The call's reader saves an objection's words and a broad kind. The words decide first, in
English, in Hindi written with Latin letters and in Devanagari, since "send me the details"
and "I'll ask at home" share a kind with much else; the saved kind decides when they don't."""

from __future__ import annotations

import re
import unicodedata
from typing import Final

# The clearest first: a buyer who says "too expensive, I'll think" holds the price against it.
_SAID: Final[tuple[tuple[str, tuple[str, ...]], ...]] = (
    (
        "budget",
        (
            r"\be\.?m\.?i\.?s?\b",
            r"\binstal?lments?\b",
            r"\bk[iy]sh?t(?:o|on|en|ein|e|iya|iyan)?\b",
            r"\bpart payments?\b",
            r"\bpay (?:in|by) parts?\b",
            r"\bin parts\b",
            r"\bloan\b",
            r"\bbudget\b",
            r"\b(?:no|not enough|don'?t have (?:the|that much|so much|enough|any)?) ?"
            r"(?:money|funds?)\b",
            r"\b(?:can'?t|cannot|can not|unable to|not able to|couldn'?t) (?:\w+ )?"
            r"(?:afford|pay)\b",
            r"\bafford\b",
            r"\bpais[ae] (?:nahi|nahin|nai|nhi|kam|khatam|abhi nahi)\b",
            r"\bpais[ae] (?:\w+ ){0,3}(?:nahi|nahin|nai|nhi)\b",
            r"\b(?:itne|itna) (?:paise|paisa|bajat|budget)\b",
            r"किस्त",
            r"क़िस्त",
            r"ईएमआई",
            r"इएमआई",
            r"बजट",
            r"लोन",
            r"पैस[ेा] (?:\S+ ){0,3}(?:नहीं|नही|कम)",
            r"हप्त",
        ),
    ),
    (
        "price",
        (
            r"\b(?:too |very |so |quite |bit |little )?(?:expensive|costly|pricey)\b",
            r"\b(?:price|fees?|cost|rate|amount|charges?)\b(?:\W+\w+){0,4}\W+"
            r"(?:high|more|much|zyada|jyada|jada|adhik|bahut|less|reduce|kam)\b",
            r"\b(?:high|higher|too much|reduce|lower|less|kam|zyada|jyada|jada|adhik)\W+"
            r"(?:\w+\W+){0,3}(?:price|fees?|cost|rate|charges?)\b",
            r"\bdiscounts?\b",
            r"\bcheaper\b",
            r"\bsast[aei]\b",
            r"\bmeh?e?n?ga+\b",
            r"\bmeh?a?n?g[aei]+\b",
            r"\bmahaa?n?g[aei]+\b",
            r"\b(?:kuch|thoda|thoda sa) kam (?:kar|ho|kijiye|karo|karenge|kardo)\w*\b",
            r"महंग",
            r"महँग",
            r"मेहंग",
            r"सस्त",
            r"डिस्काउंट",
            r"छूट",
            r"(?:फीस|फ़ीस|कीमत|क़ीमत|दाम|रेट|प्राइस)(?:\s+\S+){0,4}\s+(?:ज्यादा|ज़्यादा|अधिक|बहुत|कम)",
            r"(?:ज्यादा|ज़्यादा|अधिक|बहुत)(?:\s+\S+){0,2}\s+(?:फीस|फ़ीस|कीमत|क़ीमत|दाम|रेट|प्राइस)",
        ),
    ),
    (
        "family",
        (
            r"\b(?:ask|talk|speak|discuss|check|consult|confirm|decide)\b(?:\W+\w+){0,4}\W+"
            r"(?:parents?|father|mother|dad|mom|mum|wife|husband|spouse|family|brother|sister|partner|"
            r"home|papa|mummy|boss|manager|team)\b",
            r"\b(?:parents?|father|mother|dad|mom|wife|husband|spouse|family|brother|sister|partner|"
            r"papa|mummy)\b(?:\W+\w+){0,4}\W+(?:decide|approv\w+|permission|agree\w*|allow\w*|"
            r"not ready|won'?t|doesn'?t|don'?t|say|said|ask)\b",
            r"\bghar ?(?:pe|par|me|mein|main|walo?n?|wale|waalo?n?|waale|vale|valo?n?|ke log)\b",
            r"\b(?:papa|mummy|maa|pitaji|father|mother|wife|husband|biwi|patni|pati|bhai|bhaiya|"
            r"didi|parents|family|partner)\b(?:\W+\w+){0,3}\W+(?:pooch|puch|poochh|puchh|baat|"
            r"bolunga|discuss|dekhenge|manenge|batayenge)\w*",
            r"\baai baba\b",
            r"\bvicharun\b",
            r"घर\s?(?:पर|पे|में|वाल|के लोग)",
            r"(?:पापा|मम्मी|माँ|मां|पिताजी|पत्नी|पति|भाई|परिवार|फैमिली|पार्टनर|पेरेंट्स)"
            r"(?:\s+\S+){0,3}\s+(?:पूछ|बात|मान|डिस्कस|बता)",
            r"विचारून",
        ),
    ),
    (
        "details",
        (
            r"\b(?:send|share|forward|mail|email|whatsapp|text|message|drop|give)\b(?:\W+\w+){0,5}\W+"
            r"(?:details?|brochures?|information|info|pdf|syllabus|link|catalogu?e|curriculum|"
            r"whatsapp|quotation|proposal)\b",
            r"\b(?:details?|brochures?|information|info|pdf|syllabus|link|catalogu?e|quotation|"
            r"proposal)\b(?:\W+\w+){0,4}\W+(?:send|share|bhej|bhejo|bhejna|bhejdo|bheji?ye|"
            r"daal|dalo|dal do|pathva|patva|dedo|de do|whatsapp|mail)\w*",
            r"\bwhatsapp\W+(?:kar|kardo|karo|kijiye|pe|par|me|mein)\b",
            r"\bbhej (?:do|dijiye|dena|dein|de)\b",
            r"\bbhejdo\b",
            r"(?:डिटेल|जानकारी|ब्रोशर|लिंक|पीडीएफ|सिलेबस|माहिती)(?:\S*\s+\S+){0,4}\s*(?:भेज|शेयर|डाल|पाठव)",
            r"(?:व्हाट्सएप|व्हाट्सऐप|वॉट्सऐप|वाट्सएप|व्हाट्सअप)",
            r"भेज (?:दो|दीजिए|देना|दें|दे)",
        ),
    ),
    (
        "compare",
        (
            r"\bcompar\w+\b",
            r"\bcompetit\w+\b",
            r"\b(?:other|another|different|more) (?:\w+ )?(?:options?|companies|company|courses?|"
            r"institutes?|providers?|vendors?|coaching|academy|academies|places?|platforms?|"
            r"brands?|quotes?|offers?)\b",
            r"\b(?:already|currently) (?:using|have|having|enrolled|with|taking|doing)\b",
            r"\b(?:dusr[aei]|doosr[aei]|aur) (?:\w+ )?(?:option|options|company|course|institute|"
            r"jagah|coaching|academy|platform)\b",
            r"\b(?:aur|dusri|doosri) jagah\b",
            r"\bshopping around\b",
            r"दूसर[ाीे] (?:\S+ )?(?:कंपनी|कोर्स|जगह|इंस्टीट्यूट|ऑप्शन|कोचिंग)",
            r"(?:और|दूसरी) जगह",
            r"तुलना",
            r"कंपेयर",
        ),
    ),
    (
        "trust",
        (
            r"\b(?:trust|genuine|legit\w*|fake|fraud|scams?|cheat\w*|guarantee\w*|proof|refund\w*|"
            r"reviews?|testimonials?|credib\w+|certif\w+|recogni[sz]ed)\b",
            r"\bhow (?:do|can|will) i (?:know|believe|be sure)\b",
            r"\b(?:is|are) (?:it|this|you|the company|the course) (?:real|good|safe|worth)\b",
            r"\bplacements? (?:\w+ ){0,3}(?:guarantee|sure|pakka|proof|really)\b",
            r"\b(?:bharosa|bharosha|yakeen|yakin|vishwas|vishvas|dhokha|asli|nakli|farzi)\b",
            r"भरोसा",
            r"विश्वास",
            r"यकीन",
            r"धोखा",
            r"फ्रॉड",
            r"गारंटी",
            r"असली",
            r"नकली",
            r"सर्टिफिकेट",
        ),
    ),
    (
        "time",
        (
            r"\b(?:no|not enough|don'?t have (?:the |any |enough |much )?|lack of|less) ?time\b",
            r"\b(?:too |very |so |quite |bit |currently |right now )?busy\b",
            r"\b(?:join|start|enrol\w*|buy|take it|do it|begin|do this)\b(?:\W+\w+){0,3}\W+"
            r"(?:later|next (?:month|year|week|batch)|after)\b",
            r"\bnot (?:right )?now\b",
            r"\bafter (?:my |the |some )?"
            r"(?:exams?|holidays?|festival|diwali|months?|marriage|wedding)\b",
            r"\bnext (?:month|year|batch)\b",
            r"\b(?:batch|class|weekend|timings?|schedule|slot)\b(?:\W+\w+){0,4}\W+(?:not|clash|"
            r"match|suit|issue|problem|late|early|nahi)\w*",
            r"\b(?:time|samay|vakt|waqt|fursat) (?:hi )?(?:nahi|nahin|nai|nhi|kam)\b",
            r"\b(?:abhi nahi|abhi nahin|baad me|baad mein|bad me|bad mein|nantar|agle (?:mahine|"
            r"saal|month|year))\b",
            r"\bpariksha\b",
            r"(?:समय|टाइम|वक्त|वक़्त|फुर्सत|वेळ) (?:ही )?(?:नहीं|नही|कम|नाही)",
            r"बाद में",
            r"अभी नहीं",
            r"अगले (?:महीने|साल)",
            r"नंतर",
            r"बिज़ी|बिजी|व्यस्त",
        ),
    ),
    (
        "think",
        (
            r"\b(?:i'?ll|i will|let me|need to|have to|want to|we'?ll|we will|give me time to|"
            r"wants? to|will|needs?) (?:\w+ ){0,3}(?:think|consider|decide|see|check|get back|"
            r"let you know|call you back|revert)\b",
            r"\bthink (?:about|over|and|it)\b",
            r"\bthinking about\b",
            r"\bget back to you\b",
            r"\blet you know\b",
            r"\bnot sure\b",
            r"\bconfused?\b",
            r"\bsoch\w*\b",
            r"\bvichar\b",
            r"\bdekht[aei]\b",
            r"\bdekh(?:enge|unga|ungi|ta hu|ti hu)\b",
            r"\bdekh ke (?:bata|batata|batati|batau)\w*\b",
            r"\bbata(?:ta|ti|unga|ungi|enge|te) (?:hu|hoon|hun|hai|hain|aapko)?",
            r"\bsangto\b",
            r"\bsangte\b",
            r"सोच",
            r"विचार कर",
            r"देखत[ाेी]",
            r"देखूंग|देखेंगे|देखूँग",
            r"बतात[ाेी]|बताऊंग|बताऊँग|बताएंगे",
            r"सांगत[ोे]",
        ),
    ),
    (
        "fit",
        (
            r"\b(?:not|isn'?t|doesn'?t|won'?t|don'?t) (?:\w+ ){0,3}(?:suitable|suit|fit|relevant|"
            r"useful|help|need|needed|required|for me|my field|interested)\b",
            r"\bno (?:need|use|requirement)\b",
            r"\b(?:looking for|want|need) (?:something|a) (?:else|different)\b",
            r"\bnot (?:eligible|qualified)\b",
            r"\b(?:zarurat|jarurat|zaroorat|jaroorat|garaj|kaam ka|kaam ki) "
            r"(?:nahi|nahin|nai|nhi)\b",
            r"\bmere (?:liye|kaam) (?:\w+ ){0,3}(?:nahi|nahin|nhi)\b",
            r"(?:ज़रूरत|जरूरत|जरुरत|गरज) (?:नहीं|नही|नाही)",
            r"मेरे (?:लिए|काम) (?:\S+ ){0,3}नह(?:ीं|ी)",
        ),
    ),
)


def _even(text: str) -> str:
    """One spelling for the many: straight quotes, no dot below a letter (ज़ reads as ज)."""
    return unicodedata.normalize("NFC", text).replace("\u2019", "'").replace("\u093c", "")


_WORDS: Final = tuple(
    (key, re.compile("|".join(_even(pattern) for pattern in patterns), re.IGNORECASE))
    for key, patterns in _SAID
)
# The saved kind, where the words say none of these. "Other" says nothing by itself: it is
# left out, not guessed.
_KIND: Final[dict[str, str]] = {
    "price": "price",
    "timing": "time",
    "authority": "family",
    "need": "fit",
    "trust": "trust",
    "competition": "compare",
}
# What the reader heard as money stays money, whatever else was said with it.
_MONEY: Final = ("budget", "price")


def concern_key(text: str | None, kind: str | None, quote: str | None = None) -> str | None:
    """The concern behind one saved objection, or None when neither its words nor its kind
    name one. ``quote`` is what the buyer said; ``text`` the reader's short line for it."""
    said = " ".join(" ".join(_even(part).split()) + " ." for part in (quote, text) if part)
    found = [key for key, pattern in _WORDS if pattern.search(said)]
    if kind == "price":
        return next((key for key in found if key in _MONEY), "price")
    return found[0] if found else _KIND.get(kind or "")
