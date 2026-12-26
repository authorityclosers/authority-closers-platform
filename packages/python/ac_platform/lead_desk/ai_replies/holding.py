"""Every fixed sentence of the AI replies, in the buyer's own way of writing. No model writes
them and none is asked. All of them stand here, so that a native reader changes them in one place.

- ``words``: the plain line a person finds ready for what only a person may answer. It says that
  the message was read and that we write back; the person reads it, changes it and sends it.
- ``told``: on automatic, what the buyer reads when the AI calls a person. Never a time.
- ``i_am``: who writes, once in a chat, with the first message that goes out by itself.
- ``not_here``, ``in_short``, ``here_it_is``, ``listening``: what stands around the company's own
  facts when they are given without a model (``fits.from_facts``), and the answer to a mere ".".
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from typing import Final, Literal

from ac_platform.lead_desk.ai_replies import intent

Tongue = Literal["en", "hi", "mr", "hinglish", "minglish"]

# Words that tell the tongue. Where a message has some of both, the one with more of them wins.
_MARATHI: Final = re.compile(
    r"(?<!\S)(?:आहे|आहेत|आहात|काय|कधी|कसे|कसा|कशी|मला|आम्हाला|तुम्हाला|नाही|नाहीत|पाहिजे|हवा|हवे|हवी|हवं|"
    r"किती|सांगा|सांगाल|उद्या|माझ\S*|आमच\S*|तुमच\S*|तुम्ही|आम्ही|करा|द्या|पाठव\S*|कळव\S*|काही|आधी|मग|पुढे|झालं?|बोला|आणि|किंवा|"
    r"असेल|नको|नका|होईल|इथे|तिथे|आता|म्हणजे|चालेल|बघ\S*|बद्दल|साठी|मध्ये|एवढ\S*|शकता|शकतो|"
    r"\S*ळ\S*|\S{2,}(?:बद्दल|साठी|मध्ये|कडे|ांना|ांची|ांचा|ांचे))(?!\S)"
)
_HINDI: Final = re.compile(
    r"(?<!\S)(?:है|हैं|हूं|हूँ|क्या|कब|कैसे|कैसा|कितन\S*|मुझे|हमें|आप|आपक\S*|मेर[ाीे]|हमार[ाीे]|नहीं|चाहिए|चाहिये|"
    r"और|में|का|की|के|को|से|पर|करना|भेज\S*|बताइए|बताओ|बता|दीजिए|दीजिये|दो|कुछ|कोई|अभी|पहले|जानकारी|लिए|"
    r"सकते|सकता|होगा|मिलेगा|मिलेगी)(?!\S)"
)
_MINGLISH: Final = re.compile(
    r"(?<!\S)(?:a{1,2}he(?:t|s)?|kay|kadhi|kas[aei]|kashi|kuthe|ma{1,2}la|nahi ye|nahiye|nahit|"
    r"pa{1,2}h[ei]je(?:t)?|hav[ai]|havay|havet|sangta|sang(?:a|al|u|ital|itla)|kiti|udya|tumh?i|a{1,2}mhi|"
    r"(?:tum|a{1,2}m)h?a{1,2}la|ma[jz]h?(?:a|i|e|ya)|(?:tum|a{1,2}m)ch(?:a|i|e|ya)|baddal|m[ae]+hiti|"
    r"pa+th?a?[vw]\S*|ka{0,2}l[aw]v\S*|kahi|tari|a{1,2}dhi|kinva|kiva|a{1,2}s[ae]l|nako|naka|hoil|a{1,2}ni|"
    r"sa{1,2}thi|mhanje|chalel|bagh\S*|dakh[av]\S*|dya|jhal[aei]|zal[aei]|kont[aei]|ithe|tithe|aata|"
    r"mag|shak(?:ta|to|te|tat)|pudhe|ajun|thod[ae]?kyat|kashala|ekda|"
    r"kar(?:to|toy|tey|tat|aych\S*|ayach\S*|un|oon)|a{1,2}hot|hot(?:o|at)|a{1,2}la|aal[ie]|ye(?:il|eil|tat|un)|"
    r"lagtil|lagel|cha|chi|che|var|madh?ye|madhe|pan)(?!\S)"
)
_HINGLISH: Final = re.compile(
    r"(?<!\S)(?:hai|hain|kya|kitna|kitne|kitni|mujhe|muje|humko|hume|chahi?ye|chaiye|kab|kaise|bhai|"
    r"karna|karo|nahi|nahin|hua|bata|batao|bataiye|aap|aapk[aeio]|apk[aeio]|mera|meri|mere|kal|ji|rha|raha|"
    r"rahi|bhej\S*|dijiye|jaa?nkaa?ri|baare|kijiye|kuch|kuchh|koi|accha|acha|abhi|phir|fir|aur|liye|"
    r"wala|wali|sakt[aei]|mileg[ai]|hoga|hogi|lena|dikha\S*|pehle|hum|yaar|"
    r"kaun\S*|lageg[aie]|lagenge|kart[aei]|hu|hun|hoon|ke|ko|mein|kijiyega|chalega)(?!\S)"
)
_ENGLISH: Final = re.compile(
    r"(?<!\S)(?:the|is|are|am|was|you|your|what|when|where|how|which|who|can|could|do|does|please|"
    r"want|need|have|has|for|and|with|me|my|i|we|our|it|this|that|tell|send|give|more|about|not|"
    r"looking|interested|yes|thanks|thank|would|will|there|any)(?!\S)"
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
    "hi": ("मैं {name} का AI असिस्टेंट हूँ।", "मैं यहाँ का AI असिस्टेंट हूँ।"),
    "mr": ("मी {name} चा AI असिस्टंट आहे.", "मी इथला AI असिस्टंट आहे."),
    "hinglish": ("Main {name} ka AI assistant hoon.", "Main yahan ka AI assistant hoon."),
    "minglish": ("Mi {name} cha AI assistant aahe.", "Mi ithla AI assistant aahe."),
}
# What they asked for and we don't have ready to send: said in one honest sentence.
_NOT_HERE: Final[dict[Tongue, str]] = {
    "en": "I don't have a {what} to send here right now.",
    "hi": "अभी मेरे पास {what} नहीं है।",
    "mr": "सध्या माझ्याकडे {what} नाही.",
    "hinglish": "Abhi mere paas {what} nahi hai.",
    "minglish": "Sadhya mazyakade {what} nahi.",
}
_OR: Final[dict[Tongue, str]] = {
    "en": " or ",
    "hi": " या ",
    "mr": " किंवा ",
    "hinglish": " ya ",
    "minglish": " kinva ",
}
_THINGS: Final[dict[str, tuple[str, str, str]]] = {  # Latin, Hindi, Marathi
    "brochure": ("brochure", "ब्रोशर", "ब्रोशर"),
    "picture": ("photo", "फोटो", "फोटो"),
    "video": ("video", "वीडियो", "व्हिडिओ"),
}
_IN_SHORT: Final[dict[Tongue, str]] = {
    "en": "Here is what matters most:",
    "hi": "मुख्य बातें ये हैं:",
    "mr": "थोडक्यात माहिती:",
    "hinglish": "Main baatein ye hain:",
    "minglish": "Thodkyat mahiti:",
}
_HERE_IT_IS: Final[dict[Tongue, str]] = {
    "en": "Here it is: {name}.",
    "hi": "यह रहा: {name}।",
    "mr": "हे घ्या: {name}.",
    "hinglish": "Ye raha: {name}.",
    "minglish": "He ghya: {name}.",
}
_LISTENING: Final[dict[Tongue, str]] = {
    "en": "Yes, I'm here. What would you like to know?",
    "hi": "हाँ जी, बोलिए। क्या जानना है?",
    "mr": "हो, बोला. काय माहिती हवी?",
    "hinglish": "Haan ji, boliye. Kya jaanna hai?",
    "minglish": "Ho, bola na. Kay mahiti havi?",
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


def _flat(text: str | None) -> str:
    said = intent.plain(text or "")
    return " ".join(re.sub(r"[^\w\u0900-\u097f']+", " ", said).split())


def _heard(said: str) -> Tongue | None:
    """The tongue its words tell; None: they tell none ("Price?", "."), and it may be any."""
    if re.search(r"[\u0900-\u097f]", said):
        marathi, hindi = len(_MARATHI.findall(said)), len(_HINDI.findall(said))
        return "mr" if marathi and marathi >= hindi else "hi"
    marathi, hindi = len(_MINGLISH.findall(said)), len(_HINGLISH.findall(said))
    if marathi or hindi:
        return "minglish" if marathi >= hindi else "hinglish"
    return "en" if _ENGLISH.search(said) else None


def tongue(text: str | None) -> Tongue:
    return _heard(_flat(text)) or "en"


def telling(texts: Iterable[str | None]) -> str | None:
    """The first text that tells its tongue: their last message, then what they wrote before,
    then our own answer."""
    return next((text for text in texts if _heard(_flat(text)) is not None), None)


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


def not_here(what: Iterable[str], how: Tongue) -> str:
    """One honest sentence about what they asked for and is not ready to send."""
    at = {"hi": 1, "mr": 2}.get(how, 0)
    names = [_THINGS[one][at] for one in _THINGS if one in what]
    return _NOT_HERE[how].format(what=_OR[how].join(names)) if names else ""


def in_short(how: Tongue) -> str:
    return _IN_SHORT[how]


def here_it_is(name: str, how: Tongue) -> str:
    return _HERE_IT_IS[how].format(name=name)


def listening(how: Tongue) -> str:
    """To somebody who only tries whether anybody is there."""
    return _LISTENING[how]
