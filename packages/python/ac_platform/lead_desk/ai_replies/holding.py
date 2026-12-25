"""Every fixed sentence of the AI replies, in the buyer's own way of writing. No model writes
them and none is asked. All of them stand here, so that a native reader changes them in one place.

- ``words``: the plain line a person finds ready for what only a person may answer. It says that
  the message was read and that we write back; the person reads it, changes it and sends it.
- ``told``: on automatic, what the buyer reads when the AI calls a person. Never a time.
- ``i_am``: who writes, once in a chat, under the first message that goes out by itself.
"""

from __future__ import annotations

import re
from typing import Final, Literal

from ac_platform.lead_desk.ai_replies import intent

Tongue = Literal["en", "hi", "mr", "hinglish", "minglish"]

_MARATHI: Final = re.compile(
    r"(?<!\S)(?:आहे|आहेत|काय|कधी|कसे|कसा|मला|नाही|पाहिजे|हवा|हवे|हवी|किती|सांगा|उद्या|माझ\S*|तुम्ही|करा)(?!\S)"
)
_MINGLISH: Final = re.compile(
    r"(?<!\S)(?:aahe|ahe|aahet|ahet|kay|kadhi|kasa|mala|nahi ye|pahije|sangta|sanga|kiti|udya|"
    r"tumhi|majha|majhi|hava|havi)(?!\S)"
)
_HINGLISH: Final = re.compile(
    r"(?<!\S)(?:hai|hain|kya|kitna|kitne|kitni|mujhe|muje|chahiye|kab|kaise|bhai|karna|karo|nahi|"
    r"hua|batao|bataiye|aap|mera|meri|kal|ji|rha|raha|rahi)(?!\S)"
)

_WORDS: Final[dict[str, dict[Tongue, str]]] = {
    "price": {
        "en": "Thank you for asking. I'll check the exact price and write to you here.",
        "hi": "पूछने के लिए धन्यवाद। सही कीमत देखकर आपको यहीं लिखते हैं।",
        "mr": "विचारल्याबद्दल धन्यवाद. नेमकी किंमत पाहून तुम्हाला इथेच कळवतो.",
        "hinglish": "Poochne ke liye thank you. Exact price check karke aapko yahin batate hain.",
        "minglish": "Thank you. Exact price baghun tumhala ithech kalavto.",
    },
    "complaint": {
        "en": "I'm sorry about this. I'm looking into it myself and will write to you here.",
        "hi": "इसके लिए हमें खेद है। हम इसे देख रहे हैं और आपको यहीं लिखते हैं।",
        "mr": "याबद्दल आम्हाला खेद आहे. आम्ही यात लक्ष घालत आहोत आणि तुम्हाला इथेच कळवतो.",
        "hinglish": "Iske liye sorry. Hum ise dekh rahe hain aur aapko yahin likhte hain.",
        "minglish": "Yabaddal sorry. Aamhi he baghat aahot ani tumhala ithech kalavto.",
    },
    "payment": {
        "en": "Thank you for telling me. I'll check the payment and write to you here.",
        "hi": "बताने के लिए धन्यवाद। पेमेंट देखकर आपको यहीं लिखते हैं।",
        "mr": "कळवल्याबद्दल धन्यवाद. पेमेंट पाहून तुम्हाला इथेच कळवतो.",
        "hinglish": "Batane ke liye thank you. Payment check karke aapko yahin batate hain.",
        "minglish": "Sangitlyabaddal thank you. Payment baghun tumhala ithech kalavto.",
    },
    "person": {
        "en": "Thank you for writing. I'm here now, how can I help you?",
        "hi": "लिखने के लिए धन्यवाद। बताइए, आपकी क्या मदद करें?",
        "mr": "लिहिल्याबद्दल धन्यवाद. सांगा, काय मदत करू?",
        "hinglish": "Likhne ke liye thank you. Bataiye, aapki kya help karein?",
        "minglish": "Lihilyabaddal thank you. Sanga, kay madat karu?",
    },
    # The answer isn't in the profile. "question": they asked one; "unsure": nobody can tell.
    "question": {
        "en": "Good question. I'll check and write to you here.",
        "hi": "अच्छा सवाल है। देखकर आपको यहीं लिखते हैं।",
        "mr": "चांगला प्रश्न आहे. पाहून तुम्हाला इथेच कळवतो.",
        "hinglish": "Achha sawaal hai. Check karke aapko yahin batate hain.",
        "minglish": "Chhan prashna aahe. Baghun tumhala ithech kalavto.",
    },
    "unsure": {
        "en": "I'll check this and write to you here.",
        "hi": "इसे देखकर आपको यहीं लिखते हैं।",
        "mr": "हे पाहून तुम्हाला इथेच कळवतो.",
        "hinglish": "Ise check karke aapko yahin batate hain.",
        "minglish": "He baghun tumhala ithech kalavto.",
    },
    "other": {
        "en": "Thank you for telling me. I'll look at this myself and write to you here.",
        "hi": "बताने के लिए धन्यवाद। हम इसे खुद देखकर आपको यहीं लिखते हैं।",
        "mr": "सांगितल्याबद्दल धन्यवाद. आम्ही हे स्वतः पाहून तुम्हाला इथेच कळवतो.",
        "hinglish": "Batane ke liye thank you. Hum ise khud dekhkar aapko yahin likhte hain.",
        "minglish": "Sangitlyabaddal thank you. Aamhi he swatah baghun ithech kalavto.",
    },
}
# {team}: the company's team, as ``_TEAM`` says it.
_TOLD: Final[dict[str, dict[Tongue, str]]] = {
    "price": {
        "en": "Thank you for asking. {team} will check the exact price and write to you here.",
        "hi": "पूछने के लिए धन्यवाद। {team} सही कीमत देखकर आपको यहीं लिखेगी।",
        "mr": "विचारल्याबद्दल धन्यवाद. {team} नेमकी किंमत पाहून तुम्हाला इथेच लिहील.",
        "hinglish": "Poochne ke liye thank you. {team} exact price dekhkar aapko yahin likhegi.",
        "minglish": "Thank you. {team} exact price baghun tumhala ithech lihil.",
    },
    "complaint": {
        "en": "We are sorry about this. {team} will look into it and write to you here.",
        "hi": "इसके लिए हमें खेद है। {team} इसे देखकर आपको यहीं लिखेगी।",
        "mr": "याबद्दल आम्हाला खेद आहे. {team} यात लक्ष घालून तुम्हाला इथेच लिहील.",
        "hinglish": "Iske liye sorry. {team} ise dekhkar aapko yahin likhegi.",
        "minglish": "Yabaddal sorry. {team} he baghun tumhala ithech lihil.",
    },
    "payment": {
        "en": "Thank you for telling us. {team} will check the payment and write to you here.",
        "hi": "बताने के लिए धन्यवाद। {team} पेमेंट देखकर आपको यहीं लिखेगी।",
        "mr": "कळवल्याबद्दल धन्यवाद. {team} पेमेंट पाहून तुम्हाला इथेच लिहील.",
        "hinglish": "Batane ke liye thank you. {team} payment check karke aapko yahin likhegi.",
        "minglish": "Sangitlyabaddal thank you. {team} payment baghun tumhala ithech lihil.",
    },
    "person": {
        "en": "Sure. {team} will write to you here.",
        "hi": "ज़रूर। {team} आपको यहीं लिखेगी।",
        "mr": "नक्की. {team} तुम्हाला इथेच लिहील.",
        "hinglish": "Zaroor. {team} aapko yahin likhegi.",
        "minglish": "Nakki. {team} tumhala ithech lihil.",
    },
    "papers": {
        "en": "Please don't send ID papers here. {team} will write to you here.",
        "hi": "कृपया पहचान पत्र यहाँ मत भेजिए। {team} आपको यहीं लिखेगी।",
        "mr": "कृपया ओळखपत्रे इथे पाठवू नका. {team} तुम्हाला इथेच लिहील.",
        "hinglish": "Please ID papers yahan mat bhejiye. {team} aapko yahin likhegi.",
        "minglish": "Please ID papers ithe pathavu naka. {team} tumhala ithech lihil.",
    },
    "other": {
        "en": "Thank you for your message. {team} will read it and write to you here.",
        "hi": "आपके संदेश के लिए धन्यवाद। {team} इसे पढ़कर आपको यहीं लिखेगी।",
        "mr": "तुमच्या संदेशाबद्दल धन्यवाद. {team} तो वाचून तुम्हाला इथेच लिहील.",
        "hinglish": "Aapke message ke liye thank you. {team} ise padhkar aapko yahin likhegi.",
        "minglish": "Tumchya message baddal thank you. {team} to vachun tumhala ithech lihil.",
    },
}
_TOLD["close"] = {
    "en": "Thank you. {team} will write to you here with the next step.",
    "hi": "धन्यवाद। {team} अगला कदम आपको यहीं लिखेगी।",
    "mr": "धन्यवाद. {team} पुढची पायरी तुम्हाला इथेच लिहील.",
    "hinglish": "Thank you. {team} aapko next step yahin likhegi.",
    "minglish": "Thank you. {team} pudhchi step tumhala ithech lihil.",
}
_TOLD["time"] = {
    "en": "Thank you. {team} will look at the time and write to you here.",
    "hi": "धन्यवाद। {team} समय देखकर आपको यहीं लिखेगी।",
    "mr": "धन्यवाद. {team} वेळ पाहून तुम्हाला इथेच लिहील.",
    "hinglish": "Thank you. {team} time dekhkar aapko yahin likhegi.",
    "minglish": "Thank you. {team} vel baghun tumhala ithech lihil.",
}
_TOLD_FOR: Final[dict[str, str]] = {
    "price": "price",
    "discount": "price",
    "complaint": "complaint",
    "payment": "payment",
    "human": "person",
    "papers": "papers",
    "close": "close",
    "time": "time",
    "contract": "other",
    "guarantee": "other",
    **dict.fromkeys(
        (
            "child",
            "private",
            "unsure",
            "off_topic",
            "blocked_reply",
            "not_text",
            "budget",
            "tapped",
        ),
        "other",
    ),
}
_TEAM: Final[dict[Tongue, tuple[str, str]]] = {  # with the company's name, and without
    "en": ("The team at {name}", "Our team"),
    "hi": ("{name} की टीम", "हमारी टीम"),
    "mr": ("{name} ची टीम", "आमची टीम"),
    "hinglish": ("{name} ki team", "Hamari team"),
    "minglish": ("{name} chi team", "Aamchi team"),
}
_I_AM: Final[dict[Tongue, tuple[str, str]]] = {
    "en": ("This is the AI assistant of {name}.", "This is our AI assistant."),
    "hi": ("यह {name} का AI सहायक है।", "यह हमारा AI सहायक है।"),
    "mr": ("हा {name} चा AI सहाय्यक आहे.", "हा आमचा AI सहाय्यक आहे."),
    "hinglish": ("Yeh {name} ka AI assistant hai.", "Yeh hamara AI assistant hai."),
    "minglish": ("Ha {name} cha AI assistant aahe.", "Ha aamcha AI assistant aahe."),
}
_FOR: Final[dict[str, str]] = {
    "price": "price",
    "discount": "price",
    "complaint": "complaint",
    "payment": "payment",
    "human": "person",
    "child": "other",
    "private": "other",
    "papers": "other",
    "contract": "other",
    "guarantee": "other",
    "unsure": "unsure",
    "blocked_reply": "unsure",
}


def tongue(text: str | None) -> Tongue:
    said = intent.plain(text or "")
    said = " ".join(re.sub(r"[^\w\u0900-\u097f]+", " ", said).split())
    if re.search(r"[\u0900-\u097f]", said):
        return "mr" if _MARATHI.search(said) else "hi"
    if _MINGLISH.search(said):
        return "minglish"
    return "hinglish" if _HINGLISH.search(said) else "en"


def words(why: str | None, text: str | None) -> str | None:
    """The line for this reason in the buyer's own way of writing; None where none fits."""
    sort = _FOR.get(why or "")
    if sort == "unsure" and intent.asks_something(text):
        sort = "question"
    return _WORDS[sort][tongue(text)] if sort else None


def _named(both: tuple[str, str], business: str) -> str:
    name = " ".join(business.split())
    return both[0].format(name=name) if name else both[1]


def told(
    why: str | None, text: str | None, business: str, *, how: Tongue | None = None
) -> str | None:
    """What the buyer reads when the AI calls a person; None where silence is right (a stop, a
    no, the same words again and again)."""
    sort = _TOLD_FOR.get(why or "")
    if sort is None:
        return None
    how = how or tongue(text)
    return _TOLD[sort][how].format(team=_named(_TEAM[how], business))


def i_am(text: str | None, business: str) -> str:
    return _named(_I_AM[tongue(text)], business)
