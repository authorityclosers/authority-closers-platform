"""Small deterministic language recognizer. Explicit selection always wins.

Short choices inherit the last answer's language. Translations live separately
from the canonical library and are pinned to the source text hash.
"""

from __future__ import annotations

import re
from typing import Literal

Language = Literal["en", "hi", "mr", "hinglish"]
Choice = Literal["auto", "en", "hi", "mr", "hinglish"]


def detect(text: str, previous: Language = "en", choice: Choice = "auto") -> Language:
    if choice != "auto":
        return choice
    words = text.casefold()
    if re.search(r"[\u0900-\u097f]", words):
        if re.search(r"आहे|आहेत|माझ|मला|काय|कसे|कसं|सांग|नाही|महाग|म्हण|पाहिजे|नको", words):
            return "mr"
        return "hi"
    if re.search(
        r"\b(aahe|ahet|majha|maza|mala|kasa|kase|kay|sanga|mhanto|mhanato|nahiye|pahije|mahag)\b",
        words,
    ):
        return "mr"
    if re.search(
        r"\b(hai|hain|kaise|kya|kyu|mujhe|mera|karu|karun|kare|bolu|bolo|mehenga|mahanga|zyada|nahi|samajh|chahiye|ka|ki|ke)\b",
        words,
    ):
        return "hinglish"
    if len(words.split()) <= 2 and not re.search(
        r"price|budget|closing|trust|listen|confidence", words
    ):
        return previous
    return "en"


COPY: dict[str, dict[str, str]] = {
    "en": {
        "diagnose": (
            "Before offering a discount, ask what they are comparing the price with. "
            "Which concern has the buyer actually shared?"
        ),
        "budget": "They cannot afford it right now",
        "competitor": "A competitor is cheaper",
        "value": "The value is not clear yet",
        "other": "Something else — describe it in your own words",
        "clarify": "What does the buyer say is the main concern?",
        "unavailable": (
            "Personal AI guidance is unavailable. Here is a related approved lesson; "
            "it may not cover your whole situation."
        ),
        "better": "Better thinking",
        "original": (
            "This lesson is available in its original Hindi/Hinglish. A reviewed "
            "translation is not available yet."
        ),
    },
    "hi": {
        "diagnose": ("छूट देने से पहले पूछिए कि ग्राहक किससे तुलना कर रहा है। उसने इनमें से कौन-सी बात कही है?"),
        "budget": "अभी खर्च उठाना मुश्किल है",
        "competitor": "दूसरा विकल्प सस्ता है",
        "value": "फायदा अभी साफ नहीं हुआ",
        "other": "कोई और बात — अपने शब्दों में बताइए",
        "clarify": "ग्राहक ने अपनी मुख्य चिंता क्या बताई है?",
        "unavailable": (
            "निजी AI सलाह अभी उपलब्ध नहीं है। यह संबंधित स्वीकृत पाठ है; हो सकता है आपकी पूरी स्थिति इसमें न आए।"
        ),
        "better": "बेहतर सोच",
        "original": "यह पाठ मूल हिंदी/हिंग्लिश में है। जाँचा हुआ अनुवाद अभी उपलब्ध नहीं है।",
    },
    "mr": {
        "diagnose": (
            "सवलत देण्याआधी ग्राहक किंमत कशाशी तुलना करतोय ते विचारा. त्याने यापैकी कोणती अडचण सांगितली आहे?"
        ),
        "budget": "सध्या खर्च परवडत नाही",
        "competitor": "दुसरा पर्याय स्वस्त आहे",
        "value": "फायदा अजून स्पष्ट झालेला नाही",
        "other": "वेगळं काही — तुमच्या शब्दांत सांगा",
        "clarify": "ग्राहकाने त्याची मुख्य अडचण काय सांगितली आहे?",
        "unavailable": (
            "वैयक्तिक AI मार्गदर्शन सध्या उपलब्ध नाही. हा संबंधित मंजूर धडा आहे; "
            "तुमची संपूर्ण परिस्थिती त्यात असेलच असं नाही."
        ),
        "better": "अधिक उपयोगी विचार",
        "original": "हा धडा मूळ हिंदी/हिंग्लिशमध्ये उपलब्ध आहे. तपासलेला अनुवाद अजून उपलब्ध नाही.",
    },
    "hinglish": {
        "diagnose": (
            "Discount se pehle poochhiye ki buyer price kis se compare kar raha hai. "
            "Usne asal mein kaunsi baat batayi hai?"
        ),
        "budget": "Abhi afford nahi kar sakta",
        "competitor": "Competitor ka price kam hai",
        "value": "Value abhi clear nahi hui",
        "other": "Kuch aur — apne words mein batayein",
        "clarify": "Buyer ne apni main concern kya batayi hai?",
        "unavailable": (
            "Personal AI guidance abhi available nahi hai. Yeh related approved "
            "lesson hai; ho sakta hai poori situation cover na ho."
        ),
        "better": "Better soch",
        "original": (
            "Yeh lesson original Hindi/Hinglish mein hai. Reviewed translation abhi "
            "available nahi hai."
        ),
    },
}
