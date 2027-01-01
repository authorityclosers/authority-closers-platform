"""Small deterministic language recognizer. Explicit selection always wins.

Short choices inherit the last answer's language. Translations live separately
from the canonical library and are pinned to the source text hash.
"""

from __future__ import annotations

import re
from typing import Final, Literal

Language = Literal["en", "hi", "mr", "hinglish"]
Choice = Literal["auto", "en", "hi", "mr", "hinglish"]


def _words(*lines: str) -> frozenset[str]:
    return frozenset(" ".join(lines).split())


# Words that only one of the two languages has; the ones both share say nothing.
_MARATHI: Final = _words(
    "आहे आहेत आहात काय मला आम्हाला तुम्हाला नाही नाहीत पाहिजे हवा हवे हवी किती कसा कसे कशी",
    "कसं कधी कुठे कोण कोणता कोणती कोणते मी आम्ही तुम्ही माझा माझी माझे माझ्या आमचा आमची आमचे",
    "तुमचा तुमची तुमचे आणि किंवा पण मग आधी नंतर नको नका उद्या काल इथे तिथे वर द्यावी द्यावे",
    "द्यावा करावे करावी करावा घे घ्या द्या सांग सांगा सांगू बघ बघू पाहू पुढे पुन्हा पहिला पहिली",
    "पहिले पहिल्या दुसरी दुसरा दोन हप्ता हप्ते सवलत महाग स्वस्त झाला झाली झाले होता होती होते",
    "म्हणतो म्हणते म्हणाला म्हणाली म्हणतात बोलतच असे असं आता यावर उशिरा सुरू जिंकेल सामना तर शकत",
    "नसेल असेल व्यक्ती घेऊ वाटतं अजून फक्त",
)
_HINDI: Final = _words(
    "है हैं हूँ हूं हो मैं में का की के को से ने पर और या यह वह ये वो क्या कैसे कैसा कैसी कब",
    "कहाँ कहां कौन कौनसा क्यों मुझे मुझ हमें मेरा मेरी मेरे हमारा हमारी हमारे आप आपका आपकी",
    "आपके नहीं मत चाहिए करूँ करूं करें करना करनी करते बोलूँ बोलूं बताऊँ बताओ बताइए देखूँ",
    "दूँ लिए लिखो लो दो कहता कहती कहते गया गई रहा रही रहे था थी थे पहले बाद फिर अब अभी कल",
    "बहुत ज़्यादा ज्यादा कम कुछ कोई साथ लेकिन अगर तो भी",
)
# "मी का कमी करू?": these are Hindi's everyday words, but Marathi has them too.
_SHARED: Final = _words("का की पर या ने को से हो दो कम कल तो ये वो वर")
_HINGLISH: Final = _words(
    "hai hain hoon hun kya kyu kyun kaise kaisa kaisi kab kahan kaun kaunsa kaunsi kitna",
    "kitne kitni mujhe mujhse mera meri mere hamara hamari aap aapko aapka aapke aapki usko",
    "unko uska uski iska isko woh yeh ye wo nahi nahin nhi mat karu karun karo kare karna",
    "karta karti karte karke karein bolu bolun bolo bola bolta bolti bolna bol batao batau",
    "batata bataun bata poocho poochke poochna pooch puchna dekhu dekho du dun lo lena dena",
    "diya di gaya gayi raha rahi rahe tha thi aaya aayi aaye bheja bheju bhejna bhejne bhej",
    "liye ka ki ke ko ne se pe aur toh phir fir ab abhi pehle pehla pehli baad agar lekin",
    "magar bhi sab kuch koi kisi zyada jyada kam bahut bohot bahot chahiye chahie samajh",
    "soch sochke mehenga mehnga mahanga mahnga sasta accha acha haan wala wali wale waale",
    "chup gusse gussa kaam din mein jabki ghar",
)
_MINGLISH: Final = _words(
    "aahe ahe aahet ahet majha maza majhi mazi majhe maze mala kasa kase kashi kay kadhi",
    "kuthe kiti konta konti sanga sangto sangte sangu mhanto mhante mhanato mhanala mhanali",
    "mhanje nahiye pahije hava havi mahag mhag swasta jast jasta vatte vatta tyala tila",
    "tyanna grahak aamhi amhi tumhi tumhala amhala aamcha amcha tumcha nako naka udya",
    "pathavu pathvu pathav baghu bagh karaycha karaychi karayche aata nantar punha mag ani",
    "aani kinva pudhe jhala zala jhali zali hota hoti hote",
)
_ENGLISH: Final = _words(
    "i my me we our you your he she his her him they them their it is are was were am be",
    "been do does did how what when where which who why should can could would will shall",
    "the a an of in on at for with about from to and or but if not don't isn't can't tell",
    "give make write say says said ask asked this that these those there then before after",
    "more much many i'm he's she's",
)
# A buyer's own words inside a question say nothing about who asks.
_QUOTED: Final = re.compile(r"(?<!\w)['\"‘“][^'\"’”\n]{2,200}['\"’”](?!\w)")
_WORD: Final = re.compile(r"[a-z]+(?:['-][a-z]+)*|[\u0900-\u0963\u0970-\u097f]+")


def _marathi_form(word: str) -> bool:
    """ळ, and endings Hindi does not have: ग्राहकाला, घरच्यांना, विचारायचे, पाठवल्यावर."""
    return "ळ" in word or bool(
        re.search(
            r".{2}(?:ाला|ांना|ांचा|ांची|ांचे|ांशी|च्या|ायचे|ायचं|ायचा|ायची|ायला|ल्यावर|मध्ये|साठी|"
            r"बद्दल|ण्याआधी|ांआधी|ानंतर|ताना|तोय|तेय|तात)$",
            word,
        )
    )


def detect(text: str, previous: Language = "en", choice: Choice = "auto") -> Language:
    if choice != "auto":
        return choice
    whole = text.casefold().replace("’", "'")
    own = _QUOTED.sub(" ", whole)
    words = _WORD.findall(own if _WORD.search(own) else whole)
    native = [word for word in words if not word.isascii()]
    if native:
        marathi = sum(word in _MARATHI or _marathi_form(word) for word in native)
        hindi = sum(word in _HINDI and word not in _SHARED for word in native)
        if marathi == hindi:
            return previous if previous in ("hi", "mr") and not marathi else "hi"
        return "mr" if marathi > hindi else "hi"
    marathi = sum(word in _MINGLISH for word in words)
    hindi = sum(word in _HINGLISH for word in words)
    english = sum(word in _ENGLISH for word in words)
    if marathi and marathi >= max(hindi, english):
        return "mr"
    # "Customer ka price" is Hinglish; one Hindi word in an English sentence is not.
    if hindi and (hindi >= english or hindi >= 3):
        return "hinglish"
    if len(words) <= 2 and not re.search(r"price|budget|closing|trust|listen|confidence", whole):
        return previous
    return "en"


def in_latin(text: str) -> bool:
    """Whether somebody wrote only in Latin letters: Roman Marathi is answered in the same."""
    return bool(re.search(r"[a-z]", text, re.I)) and not re.search(r"[\u0900-\u097f]", text)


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
