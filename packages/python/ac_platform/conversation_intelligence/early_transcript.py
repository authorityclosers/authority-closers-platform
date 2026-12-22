"""What a transcript leaves out while its report is still being made.

A report brings the marks that withhold parts of its transcript. Until they exist, the
early answer applies the same word rules itself and also leaves out a line that holds a
number, an amount, an e-mail or a link, or that is in a script whose number words it does
not know. Ids, voices and times stay as they are, so the answer has the shape of the later
one. Computed for the reader; nothing is saved.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Any

from ac_platform.conversation_intelligence.sensitive_segments import (
    WITHHELD_MARKER,
    grams,
    withheld_plan,
    withhold,
)
from ac_platform.conversation_intelligence.sensitive_terms import detect_sensitive_terms, tokens

# Amounts said in words, in the languages calls are held in: how much, not one of a few.
_AMOUNTS = frozenset(
    tokens(
        "ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen"
        " twenty thirty forty fourty fifty sixty seventy eighty ninety dozen"
        " hundred hundreds thousand thousands lakh lakhs lac lacs crore crores"
        " million millions billion billions percent"
        " rupee rupees rupaye rupaiya rupay paise dollar dollars euro euros pound pounds"
        " dirham dirhams bucks inr rs usd eur gbp aed k cr lpa"
        " das gyarah gyara barah terah chaudah pandrah pandhra solah satrah atharah unnis"
        " bees bis ikkis pachees pachis pacchis tees tis chalis chaalis pachaas pachas pannas"
        " pachpan pachattar pachhattar sattar assi nabbe navvad dedh dhai adhai sadhe saadhe saade"
        " sau hazar hazaar hajar hajaar shambhar takke pratishat"
        " दस ग्यारह बारह तेरह चौदह पंद्रह पन्द्रह सोलह सत्रह अठारह अट्ठारह उन्नीस बीस"
        " इक्कीस बाईस बाइस तेईस तेइस चौबीस पच्चीस पचीस छब्बीस सत्ताईस सत्ताइस अट्ठाईस अट्ठाइस"
        " अठाईस उनतीस उन्तीस तीस इकतीस बत्तीस तैंतीस तेंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस"
        " उनतालीस उन्तालीस चालीस इकतालीस बयालीस तैंतालीस तेंतालीस चौवालीस चवालीस पैंतालीस"
        " छियालीस सैंतालीस अड़तालीस उनचास पचास इक्यावन बावन तिरपन तिरेपन चौवन पचपन छप्पन"
        " सत्तावन अट्ठावन अठावन उनसठ साठ इकसठ बासठ तिरसठ चौंसठ चौसठ पैंसठ छियासठ सड़सठ अड़सठ"
        " उनहत्तर सत्तर इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उनासी"
        " उन्यासी अस्सी इक्यासी बयासी तिरासी चौरासी पचासी छियासी सत्तासी अट्ठासी अठासी नवासी"
        " नब्बे इक्यानवे इक्यानबे बानवे बानबे तिरानवे तिरानबे चौरानवे चौरानबे पचानवे पंचानवे"
        " पंचानबे छियानवे छियानबे सत्तानवे सत्तानबे अट्ठानवे अट्ठानबे निन्यानवे निन्यानबे"
        " डेढ़ ढाई अढ़ाई साढ़े पौने सवा दर्जन"
        " दहा अकरा बारा चौदा पंधरा सोळा सतरा अठरा एकोणीस वीस एकवीस बावीस तेवीस चोवीस पंचवीस"
        " सव्वीस सत्तावीस अठ्ठावीस एकोणतीस एकतीस तेहतीस तेहेतीस चौतीस पस्तीस सदतीस अडतीस"
        " चाळीस पंचेचाळीस पन्नास पंचावन्न छप्पन्न पासष्ट पंच्याहत्तर ऐंशी पंच्याऐंशी नव्वद"
        " पंच्याण्णव नव्व्याण्णव दीड अडीच साडे पावणे सव्वा"
        " सौ हज़ार हजार लाख करोड़ कोटी अरब शंभर शेकडा टक्के टक्का प्रतिशत"
        " रुपया रुपये रुपए रुपयों रुपयांना रुपयांचा पैसे"
        " टेन इलेवन ट्वेल्व थर्टीन फोर्टीन फिफ्टीन सिक्सटीन सेवनटीन सेवेंटीन एटीन नाइनटीन"
        " नाइंटीन ट्वेंटी ट्वेन्टी थर्टी फोर्टी फॉर्टी फिफ्टी सिक्सटी सेवेंटी सेवन्टी सेव्हंटी"
        " एटी एट्टी नाइंटी नाइन्टी हंड्रेड हन्ड्रेड थाउजेंड थाउज़ेंड थाउजंड थाउसंड थाउजन्ड"
        " मिलियन बिलियन परसेंट पर्सेंट डॉलर डॉलर्स यूरो पाउंड आईएनआर"
    )
)
# The same with an ending written onto it, as Marathi does.
_AMOUNT_STEMS = tuple(sorted(word for word in _AMOUNTS if len(word) >= 5 and word > "\u0900"))
# Digits read out one by one, as a phone number is.
_SPOKEN_DIGITS = frozenset(
    tokens(
        "zero oh one two three four five six seven eight nine double triple"
        " shunya ek do teen char chaar panch paanch chhe che saat aath nau"
        " शून्य एक दो दोन तीन चार पाँच पांच पाच छह छः सहा सात आठ नौ नऊ डबल ट्रिपल"
        " ज़ीरो झीरो वन टू थ्री फोर फ़ोर फाइव फाईव्ह सिक्स सेवन सेव्हन एट नाइन नाईन"
    )
)
_READ_OUT = 4
_READ_OUT_IN_A_ROW = 3
# An e-mail or a link, written or spelled out.
_ADDRESS = re.compile(
    r"@|://|\bwww\b|[\w-]\.[a-z]{2,}\b"
    r"|\bdot\s+(?:com|in|org|net|co|io|ai|app|shop|biz|info|edu|gov|me)\b"
    r"|\bat\s+the\s+rate\b|\b(?:g\s?mail|yahoo|hotmail|outlook|rediff\s?mail|icloud)\b"
    r"|डॉट|जीमेल|जी\s?मेल|याहू|हॉटमेल|रेडिफ|द\s+रेट|डबल्यू\s",
    re.IGNORECASE,
)


def _other_script(sign: str) -> bool:
    """A letter of a script whose number words this rule does not know."""
    return sign.isalpha() and not unicodedata.name(sign, "").startswith(("LATIN", "DEVANAGARI"))


def _waits_for_the_report(text: str) -> bool:
    if _ADDRESS.search(text) is not None or any(
        sign.isdigit()
        or sign.isnumeric()
        or unicodedata.category(sign) == "Sc"
        or _other_script(sign)
        for sign in text
    ):
        return True
    words = tokens(text.replace("-", " "))
    if not _AMOUNTS.isdisjoint(words) or any(word.startswith(_AMOUNT_STEMS) for word in words):
        return True
    read_out = in_a_row = 0
    for word in words:
        in_a_row = in_a_row + 1 if word in _SPOKEN_DIGITS else 0
        read_out += in_a_row > 0
        if in_a_row >= _READ_OUT_IN_A_ROW:
            return True
    return read_out >= _READ_OUT


def withheld_early(transcript: dict[str, Any]) -> dict[str, Any]:
    """`transcript` as it may be read before its report exists."""
    texts = [(segment["id"], segment["text"]) for segment in transcript["segments"]]
    marked = {segment_id for segment_id, _, _ in detect_sensitive_terms(texts)}
    marked_grams = {
        gram for segment_id, text in texts if segment_id in marked for gram in grams(text)
    }
    shown = withhold(transcript, withheld_plan(texts, marked, marked_grams))
    return {
        **shown,
        "segments": [
            {**segment, "text": WITHHELD_MARKER}
            if _waits_for_the_report(segment["text"])
            else segment
            for segment in shown["segments"]
        ],
    }
