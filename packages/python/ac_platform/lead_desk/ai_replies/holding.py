"""Every fixed sentence of the AI replies, in the buyer's own way of writing. No model writes
them and none is asked. All of them stand here, so that a native reader changes them in one place.

- ``words``: the plain line a person finds ready for what only a person may answer. It says that
  the message was read and that we write back; the person reads it, changes it and sends it.
- ``told``: on automatic, what the buyer reads when the AI calls a person. Never a time.
- ``i_am``: who writes, once in a chat, with the first message that goes out by itself.
- ``not_written``, ``no_price``, ``no_discount``, ``their_story``, ``let_go``, ``only_here``: the
  AI goes on with the chat by itself where the model found no words that may go.
- ``not_here``, ``in_short``, ``here_it_is``, ``listening``: what stands around the company's own
  facts when they are given without a model (``fits.from_facts``), and the answer to a mere ".".
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable
from datetime import UTC, datetime
from typing import Final, Literal

from ac_platform.lead_desk.ai_replies import intent, when

Tongue = Literal["en", "hi", "mr", "hinglish", "minglish"]

# Words that tell the tongue. Where a message has some of both, the one with more of them wins.
_MARATHI: Final = re.compile(
    r"(?<!\S)(?:आहे|आहेत|आहात|आहेस|तू|ऐकून\S*|काय|कधी|कसे|कसा|कशी|मला|आम्हाला|तुम्हाला|नाही|नाहीत|पाहिजे|"
    r"हवा|हवे|हवी|हवं|किती|सांगा|सांगाल|उद्या|माझ\S*|आमच\S*|तुमच\S*|तुम्ही|आम्ही|करा|द्या|पाठव\S*|कळव\S*|काही|आधी|मग|पुढे|"
    r"झालं?|बोला|आणि|किंवा|"
    r"म्हणतो|म्हणते|करून|द्याल|कराल|येऊन|घेऊन|देऊन|म्हणाल[ाीे]|स्वस्त|द्याव[ाीे]|करता|\S+ायच[ाीें]|नमस्कार|असत[ेो]|"
    r"मी|सांग\S*|\S{2,}ून|पुन्हा|बरं|बर|बरोबर|नाय|सुरू|चालु|नाव|आम्हा|दोघां\S*|आहोत|वाजता|तर|तरी|ते|येता|येतो|"
    r"येते|येईल|"
    r"जाऊन|होऊ|होऊन|शक(?:ेल|तं|ता|तात)|जमेल|जमत|समज\S*|पहिला|पहिली|पहिले|लगेच|ठेव\S*|भरतो|भरते|कस|कसं|"
    r"कसला|"
    r"\S+ायच\S*|\S{2,}ल्यावर|बोलाल|कराल|द्यावं|उद्यापासून|सकाळी|संध्याकाळी|दुपारी|"
    r"पण|अजून|नाहीये|हे|\S+च्या|\S{2,}(?:लं|चं|तं|लंय|चंय)|सध्या|फक्त|माहिती|खूप|वाटत\S*|\S{2,}(?:तोय|तेय|तंय)|"
    r"असेल|नको|नका|होईल|इथे|तिथे|आता|म्हणजे|चालेल|बघ\S*|बद्दल|साठी|मध्ये|एवढ\S*|शकता|शकतो|"
    r"\S*ळ\S*|\S{2,}(?:बद्दल|साठी|मध्ये|कडे|ांना|ांची|ांचा|ांचे))(?!\S)"
)
_HINDI: Final = re.compile(
    r"(?<!\S)(?:है|हैं|हूं|हूँ|क्या|कब|कैसे|कैसा|कितन\S*|मुझे|हमें|आप|आपक\S*|मेर[ाीे]|हमार[ाीे]|नहीं|चाहिए|चाहिये|"
    r"और|में|का|की|के|को|से|पर|करना|भेज\S*|बताइए|बताओ|बता|दीजिए|दीजिये|दो|कुछ|कोई|अभी|पहले|जानकारी|लिए|"
    r"सकते|सकता|होगा|मिलेगा|मिलेगी|जी|हां|हाँ|बहुत|अच्छा|अच्छी|अच्छे|कल|परसों|बिना|किया|किए|गया|गई|गए|रहा|"
    r"रही|रहे|"
    r"था|थी|थे|लगा|लगी|करो|करें|कीजिए|कीजिये|यह|ये|वो|शुरू|तक|भी|इसकी|इसका|इसके|हो जाए|दूंगा|दूँगा|लूंगा|"
    r"लूँगा)(?!\S)"
)
_MINGLISH: Final = re.compile(
    r"(?<!\S)(?:a{1,2}he(?:t|s)?|kay|kadhi|kas[aei]|kashi|kuthe|ma{1,2}la|nahi ye|nahiye|nahit|"
    r"pa{1,2}h[ei]je(?:t)?|hav[ai]|havay|havet|sangta|sang(?:a|al|u|ital|itla)|kiti|udya|tumh?i|"
    r"a{1,2}mhi|"
    r"(?:tum|a{1,2}m)h?a{1,2}la|ma[jz]h?(?:a|i|e|ya)|(?:tum|a{1,2}m)ch(?:a|i|e|ya)|baddal|"
    r"m[ae]+hiti|"
    r"pa+th?a?[vw]\S*|ka{0,2}l[aw]v\S*|kahi|tari|a{1,2}dhi|kinva|kiva|a{1,2}s[ae]l|nako|naka|"
    r"hoil|a{1,2}ni|"
    r"sa{1,2}thi|mhanje|chalel|bagh\S*|dakh[av]\S*|dya|jhal[aei]|zal[aei]|kont[aei]|ithe|tithe|"
    r"aata|"
    r"mag|shak(?:ta|to|te|tat)|pudhe|ajun|thod[ae]?kyat|kashala|ekda|"
    r"kar(?:to|toy|tey|tat|aych\S*|ayach\S*|un|oon)|a{1,2}hot|hot(?:o|at)|a{1,2}la|aal[ie]|"
    r"ye(?:il|eil|tat|un)|"
    r"lagtil|lagel|cha|chi|che|var|madh?ye|madhe|pan|mi|tar|jam(?:nar|el|at|to|te)|uchl\S*|"
    r"uchal\S*|"
    r"adak\S*|\S{3,}chya|barobar|bara|nakki|punha|naav|sangt\S*|vichar(?:un|to|te|la)|yeto|yete|"
    r"jatat|yetat|detat|ghetat|bolat|bolt[aeo]|koni|nantar|sadhya|kadhun|kadun|"
    r"sur[ou]o? kar(?:to|te|u|un)|vatat\S*|[vw]a+jta|sakali)(?!\S)"
)
_HINGLISH: Final = re.compile(
    r"(?<!\S)(?:hai|hain|kya|kitna|kitne|kitni|mujhe|muje|humko|hume|chahi?ye|chaiye|kab|kaise|"
    r"bhai|"
    r"karna|karo|nahi|nahin|hua|bata|batao|bataiye|aap|aapk[aeio]|apk[aeio]|mera|meri|mere|kal|"
    r"ji|rha|raha|"
    r"rahi|bhej\S*|dijiye|jaa?nkaa?ri|baare|kijiye|kuch|kuchh|koi|accha|acha|abhi|phir|fir|aur|"
    r"liye|"
    r"wala|wali|sakt[aei]|mileg[ai]|hoga|hogi|lena|dikha\S*|pehle|hum|yaar|"
    r"kaun\S*|lageg[aie]|lagenge|kart[aei]|hu|hun|hoon|ke|ko|mein|kijiyega|chalega|h|sirf|farak|"
    r"samjh\S*|samajh\S*|chaht[aei]|kar(?:unga|ungi|enge|oge|ega|egi)|doge|denge|jayeg[aei]|"
    r"bol(?:o|na|ne|ta|te|ti|a|do|iye)|"
    r"dost|pakka|wo|woh|yeh?|tum|aaj|baje|subah|shaa?m|dopahar)(?!\S)"
)
# Said by people who write English too: "1499 x 5 too much yaar" stays English.
_BESIDE: Final = frozenset(("ji", "yaar", "bhai", "accha", "acha", "kal", "h", "ye", "mi", "pan"))
_ENGLISH: Final = re.compile(
    r"(?<!\S)(?:the|is|are|am|was|you|your|what|when|where|how|which|who|can|could|do|does|please|"
    r"want|need|have|has|for|and|with|me|my|i|we|our|it|this|that|tell|send|give|more|about|not|"
    r"looking|interested|yes|thanks|thank|would|will|there|any|"
    r"i'(?:m|ll|ve|d)|(?:it|that|what|how)'s|(?:do|does|did|ca|wo|is)n't|(?:you|we)'re)(?!\S)"
)
# These count beside the others and tell nothing alone: "no problem", "only 1 class".
_ENGLISH_TOO: Final = re.compile(
    r"(?<!\S)(?:too|much|many|only|but|if|just|then|from|also|now|they|be|get|let)(?!\S)"
)
# English words that are also Hindi or Marathi in Latin letters: "Hindi me", "is ka", "do din".
_BOTH: Final = frozenset(("me", "is", "do", "i"))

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
    "pay": {
        "en": "Thank you. I'll write to you here how to pay.",
        "hi": "धन्यवाद। पेमेंट का तरीका आपको यहीं लिखते हैं।",
        "mr": "धन्यवाद. पेमेंटची माहिती तुम्हाला इथेच कळवतो.",
        "hinglish": "Thank you. Payment ka tareeka aapko yahin batate hain.",
        "minglish": "Thank you. Payment chi mahiti tumhala ithech kalavto.",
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
_TOLD["pay"] = {
    "en": "Great, thank you. {team} will write to you here how to pay.",
    "hi": "बहुत अच्छा, धन्यवाद। {team} पेमेंट का तरीका आपको यहीं लिखेगी।",
    "mr": "छान, धन्यवाद. {team} पेमेंटची माहिती तुम्हाला इथेच लिहील.",
    "hinglish": "Bahut accha, thank you. {team} payment ka tareeka aapko yahin likhegi.",
    "minglish": "Chhan, thank you. {team} payment chi mahiti tumhala ithech lihil.",
}
_TOLD["time"] = {
    "en": "Thank you. {team} will look at the time and write to you here.",
    "hi": "धन्यवाद। {team} समय देखकर आपको यहीं लिखेगी।",
    "mr": "धन्यवाद. {team} वेळ पाहून तुम्हाला इथेच लिहील.",
    "hinglish": "Thank you. {team} time dekhkar aapko yahin likhegi.",
    "minglish": "Thank you. {team} vel baghun tumhala ithech lihil.",
}
# The time they were asked about doesn't suit them: nothing to thank for.
_TOLD["no_time"] = {
    "en": "No problem. {team} will look at the time and write to you here.",
    "hi": "कोई बात नहीं। {team} समय देखकर आपको यहीं लिखेगी।",
    "mr": "काही हरकत नाही. {team} वेळ पाहून तुम्हाला इथेच लिहील.",
    "hinglish": "Koi baat nahi. {team} time dekhkar aapko yahin likhegi.",
    "minglish": "Kahi harkat nahi. {team} vel baghun tumhala ithech lihil.",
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
# "Are you a robot or a person?", where a person is called too: the honest answer comes first.
_AI_HERE: Final[dict[Tongue, tuple[str, str]]] = {
    "en": ("I'm the AI assistant of {name}, not a person.", "I'm an AI assistant, not a person."),
    "hi": ("मैं {name} का AI असिस्टेंट हूँ, इंसान नहीं।", "मैं AI असिस्टेंट हूँ, इंसान नहीं।"),
    "mr": ("मी {name} चा AI असिस्टंट आहे, माणूस नाही.", "मी AI असिस्टंट आहे, माणूस नाही."),
    "hinglish": (
        "Main {name} ka AI assistant hoon, insaan nahi.",
        "Main AI assistant hoon, insaan nahi.",
    ),
    "minglish": (
        "Mi {name} cha AI assistant aahe, manus nahi.",
        "Mi AI assistant aahe, manus nahi.",
    ),
}
# The AI stays in the chat. ``{who}``: a person is called, and writes. None of these guesses.
_WHO_WRITES: Final[dict[Tongue, str]] = {
    "en": "A person from our team will write it to you here.",
    "hi": "हमारी टीम का एक व्यक्ति आपको यहीं लिखेगा।",
    "mr": "आमच्या टीममधील एक व्यक्ती तुम्हाला इथेच लिहील.",
    "hinglish": "Hamari team se ek person aapko yahin likhega.",
    "minglish": "Aamchya team madhil ek person tumhala ithech lihil.",
}
_NOT_WRITTEN: Final[dict[Tongue, str]] = {
    "en": "I don't have that written here, and I won't guess. {who}",
    "hi": "यह मेरे पास लिखा हुआ नहीं है, और अंदाज़े से कहना ठीक नहीं। {who}",
    "mr": "हे माझ्याकडे लिहिलेले नाही, आणि अंदाजाने सांगणे बरोबर नाही. {who}",
    "hinglish": "Ye mere paas likha hua nahi hai, aur andaaze se kehna theek nahi. {who}",
    "minglish": "He mazyakade lihilela nahi, ani andajane sangna barobar nahi. {who}",
}
_NUMBER: Final[dict[Tongue, str]] = {
    "en": "Fair question. How your number came to us isn't written here for me, so I won't guess. "
    "{who} If you don't want messages, write STOP.",
    "hi": "सही सवाल है। आपका नंबर हमारे पास कैसे आया, यह मेरे पास लिखा हुआ नहीं है, इसलिए अंदाज़ा नहीं "
    "लगाऊँगा। {who} मैसेज नहीं चाहिए तो STOP लिखिए।",
    "mr": "प्रश्न बरोबर आहे. तुमचा नंबर आमच्याकडे कसा आला हे माझ्याकडे लिहिलेले नाही, म्हणून अंदाज सांगत "
    "नाही. {who} मेसेज नको असतील तर STOP लिहा.",
    "hinglish": "Sahi sawaal hai. Aapka number hamare paas kaise aaya, ye mere paas likha hua nahi "
    "hai, isliye andaaza nahi lagaunga. {who} Message nahi chahiye to STOP likhiye.",
    "minglish": "Prashna barobar aahe. Tumcha number aamchyakade kasa aala he mazyakade lihilela "
    "nahi, mhanun andaj sangat nahi. {who} Message nako astil tar STOP liha.",
}
_NO_PRICE: Final[dict[Tongue, str]] = {
    "en": "I don't have an exact price here, and I won't guess. {who}",
    "hi": "सही कीमत मेरे पास यहाँ नहीं है, और अंदाज़े से कहना ठीक नहीं। {who}",
    "mr": "नेमकी किंमत माझ्याकडे इथे नाही, आणि अंदाजाने सांगणे बरोबर नाही. {who}",
    "hinglish": "Exact price mere paas yahan nahi hai, aur andaaze se kehna theek nahi. {who}",
    "minglish": "Exact price mazyakade ithe nahi, ani andajane sangna barobar nahi. {who}",
}
# Prices stand in the company's own words, but it keeps them for a person.
_PRICE_BY_PERSON: Final[dict[Tongue, str]] = {
    "en": "The price is told by a person, not by me. {who}",
    "hi": "कीमत हमारे यहाँ कोई व्यक्ति बताता है, मैं नहीं। {who}",
    "mr": "किंमत आमच्याकडे माणूस सांगतो, मी नाही. {who}",
    "hinglish": "Price hamare yahan koi person batata hai, main nahi. {who}",
    "minglish": "Price aamchyakade person sangto, mi nahi. {who}",
}
_NO_DISCOUNT: Final[dict[Tongue, str]] = {
    "en": "I can't give or promise a discount here. {who}",
    "hi": "डिस्काउंट देना या उसका वादा करना मेरे हाथ में नहीं है। {who}",
    "mr": "सवलत देणे किंवा तिचे आश्वासन देणे माझ्या हातात नाही. {who}",
    "hinglish": "Discount dena ya uska vaada karna mere haath me nahi hai. {who}",
    "minglish": "Discount dene kinva tyacha shabda dene mazya hatat nahi. {who}",
}
_THAT_TOO: Final[dict[Tongue, str]] = {
    "en": "I don't have that here either. A person from our team will write you that too.",
    "hi": "यह भी मेरे पास यहाँ नहीं है। हमारी टीम का व्यक्ति यह भी आपको यहीं लिखेगा।",
    "mr": "हेही माझ्याकडे इथे नाही. आमच्या टीममधील व्यक्ती हेही तुम्हाला इथेच लिहील.",
    "hinglish": "Ye bhi mere paas yahan nahi hai. Hamari team ka person ye bhi aapko yahin "
    "likhega.",
    "minglish": "Hehi mazyakade ithe nahi. Aamchya team madhil person hehi tumhala ithech lihil.",
}
# They are not the one we meant: sorry and goodbye, and nothing is sold.
_WRONG_NUMBER: Final[dict[Tongue, str]] = {
    "en": "Sorry about that, this reached you by mistake. Have a good day.",
    "hi": "माफ़ कीजिए, यह मैसेज गलती से आप तक पहुँच गया। आपका दिन अच्छा रहे।",
    "mr": "माफ करा, हा मेसेज चुकून तुमच्यापर्यंत आला. तुमचा दिवस छान जावो.",
    "hinglish": "Sorry, ye message galti se aap tak pahunch gaya. Aapka din accha rahe.",
    "minglish": "Sorry, ha message chukun tumchyaparyant aala. Tumcha divas chhan javo.",
}
# They wrote to the wrong place themselves.
_THEIR_MISTAKE: Final[dict[Tongue, str]] = {
    "en": "No problem, it happens. Have a good day.",
    "hi": "कोई बात नहीं, ऐसा हो जाता है। आपका दिन अच्छा रहे।",
    "mr": "काही हरकत नाही, असं होतं. तुमचा दिवस छान जावो.",
    "hinglish": "Koi baat nahi, aisa ho jata hai. Aapka din accha rahe.",
    "minglish": "Kahi harkat nahi, asa hota. Tumcha divas chhan javo.",
}
# The price a second and a third time: never the same words, and nobody "will write".
_NO_PRICE_AGAIN: Final[dict[Tongue, str]] = {
    "en": (
        "I still can't name a figure: none is written here for me, and a guess would not be "
        "fair to you. The straight way is to ask it on a call with our team."
    ),
    "hi": (
        "रकम मैं अब भी नहीं बता पाऊँगा: मेरे पास लिखी नहीं है, और अंदाज़ा बताना आपके साथ ठीक "
        "नहीं होगा। सीधा रास्ता यह है कि टीम से कॉल पर पूछ लीजिए।"
    ),
    "mr": (
        "आकडा मी अजूनही सांगू शकत नाही: तो इथे लिहिलेला नाही, आणि अंदाज सांगणे तुमच्यासाठी "
        "योग्य नाही. सरळ मार्ग म्हणजे टीमला कॉलवर विचारणे."
    ),
    "hinglish": (
        "Amount main abhi bhi nahi bata paunga: yahan likha nahi hai, aur andaaza batana "
        "aapke saath theek nahi hoga. Seedha raasta ye hai ki team se call par poochh lijiye."
    ),
    "minglish": (
        "Aakda mi ajunhi sangu shakat nahi: to ithe lihilela nahi, ani andaj sangna "
        "tumchyasathi yogya nahi. Saral marg mhanje team la call var vicharne."
    ),
}
_PRICE_PERSON_AGAIN: Final[dict[Tongue, str]] = {
    "en": (
        "The figure has to come from a person of our team, so I won't say one here. The "
        "quickest way to it is a short call."
    ),
    "hi": (
        "रकम हमारी टीम का व्यक्ति ही बताता है, इसलिए मैं यहाँ कोई आँकड़ा नहीं दूँगा। सबसे "
        "जल्दी यह एक छोटी कॉल पर पता चलेगी।"
    ),
    "mr": "आकडा सांगणे आमच्या टीमचे काम आहे, माझे नाही. सगळ्यात लवकर तो एका छोट्या कॉलवर कळतो.",
    "hinglish": (
        "Amount hamari team ka person hi batata hai, isliye main yahan koi figure nahi "
        "dunga. Sabse jaldi ye ek chhoti call par pata chalega."
    ),
    "minglish": (
        "Aakda sangna aamchya team che kaam aahe, maza nahi. "
        "Saglyat lavkar to eka chhotya call var kalto."
    ),
}
# They have no time, and no words of the model may go.
_AT_ONCE: Final[dict[Tongue, str]] = {
    "en": "The shortest way is a quick call with our team.",
    "hi": "सबसे छोटा रास्ता हमारी टीम के साथ एक छोटी कॉल है।",
    "mr": "सगळ्यात सोपा मार्ग म्हणजे आमच्या टीमसोबत एक छोटा कॉल.",
    "hinglish": "Sabse chhota raasta hamari team ke saath ek chhoti call hai.",
    "minglish": "Saglyat sopa marg mhanje aamchya team sobat ek chhota call.",
}
_NO_PRICE_LEFT: Final[dict[Tongue, str]] = {
    "en": (
        "On the amount I have nothing new for you here, and I won't pretend I do. Make it "
        "the first thing you ask on the call."
    ),
    "hi": ("रकम पर मेरे पास यहाँ कुछ नया नहीं है, और मैं बनाकर नहीं बोलूँगा। कॉल पर सबसे पहले यही पूछिए।"),
    "mr": (
        "रकमेबद्दल माझ्याकडे इथे नवीन काही नाही, आणि बनवून सांगणे बरोबर नाही. कॉलवर सगळ्यात आधी हेच विचारा."
    ),
    "hinglish": (
        "Amount par mere paas yahan kuch naya nahi hai, aur main banakar nahi bolunga. Call "
        "par sabse pehle yahi poochhiye."
    ),
    "minglish": (
        "Rakmebaddal mazyakade ithe navin kahi nahi, ani banvun sangna barobar nahi. Call var "
        "saglyat aadhi hech vichara."
    ),
}
# The price asked a second time, where the company's own facts say that what each business needs is
# looked at in a talk. The first of each pair where they speak of the buyer's team too.
_PRICE_AFTER_CALL: Final[dict[Tongue, tuple[str, str]]] = {
    "en": (
        "The price is told after a short call, because it depends on your team and what you need.",
        "The price is told after a short call, because it depends on what you need.",
    ),
    "hi": (
        "कीमत एक छोटी कॉल के बाद बताई जाती है, क्योंकि वह आपकी टीम और आपकी ज़रूरत पर निर्भर है।",
        "कीमत एक छोटी कॉल के बाद बताई जाती है, क्योंकि वह आपकी ज़रूरत पर निर्भर है।",
    ),
    "mr": (
        "किंमत एका छोट्या कॉलनंतर सांगितली जाते, कारण ती तुमची टीम आणि तुमची गरज यावर ठरते.",
        "किंमत एका छोट्या कॉलनंतर सांगितली जाते, कारण ती तुमच्या गरजेवर ठरते.",
    ),
    "hinglish": (
        "Price ek chhoti call ke baad bataya jaata hai, kyunki wo aapki team aur aapki zaroorat "
        "par depend karta hai.",
        "Price ek chhoti call ke baad bataya jaata hai, kyunki wo aapki zaroorat par depend "
        "karta hai.",
    ),
    "minglish": (
        "Price eka chhotya call nantar sangitla jato, karan to tumchi team ani tumchi garaj yavar "
        "tharto.",
        "Price eka chhotya call nantar sangitla jato, karan to tumchya garajevar tharto.",
    ),
}
# Under a kind answer, once in a chat, when it stays unclear whether they want no more messages.
_KEEP_WRITING: Final[dict[Tongue, str]] = {
    "en": "Is it fine if we keep writing to you here? If not, just write STOP.",
    "hi": "क्या हम आपको यहाँ लिखते रहें? नहीं, तो बस STOP लिख दीजिए।",
    "mr": "आम्ही तुम्हाला इथे लिहीत राहू का? नको असेल तर फक्त STOP लिहा.",
    "hinglish": "Kya hum aapko yahan likhte rahein? Nahi, to bas STOP likh dijiye.",
    "minglish": "Aamhi tumhala ithe lihit rahu ka? Nako asel tar fakt STOP liha.",
}
# Something else that isn't written here, after a person was promised once.
_NOT_HERE_EITHER: Final[dict[Tongue, str]] = {
    "en": "That isn't written here for me either, and I won't guess. Please ask it on the call.",
    "hi": "यह भी मेरे पास यहाँ लिखा नहीं है, और मैं अंदाज़ा नहीं लगाऊँगा। यह कॉल पर पूछ लीजिए।",
    "mr": "हेही माझ्याकडे इथे लिहिलेले नाही, आणि अंदाज सांगणे बरोबर नाही. हे कॉलवर विचारा.",
    "hinglish": (
        "Ye bhi mere paas yahan likha nahi hai, aur main andaaza nahi lagaunga. Ye call par "
        "poochh lijiye."
    ),
    "minglish": (
        "Hehi mazyakade ithe lihilela nahi, ani andaj sangna barobar nahi. He call var vichara."
    ),
}
# They say that we repeat ourselves.
_SAID_TWICE: Final[dict[Tongue, str]] = {
    "en": "Sorry, that was the same thing again.",
    "hi": "माफ़ कीजिए, वही बात दोबारा हो गई।",
    "mr": "माफ करा, तेच पुन्हा झालं.",
    "hinglish": "Sorry, wahi baat dobara ho gayi.",
    "minglish": "Sorry, tech parat jhala.",
}
_TILL_THEN: Final[dict[Tongue, str]] = {
    "en": "What else can I tell you till then?",
    "hi": "तब तक और क्या बताऊँ?",
    "mr": "तोपर्यंत आणखी काय सांगू?",
    "hinglish": "Tab tak aur kya bataun?",
    "minglish": "Toparyant ajun kay sangu?",
}
_THEIR_STORY: Final[dict[Tongue, str]] = {
    "en": "I'm sorry you had to go through that. It is right to be careful now. What went wrong "
    "there, as you see it?",
    "hi": "यह सुनकर बुरा लगा। अब सोच-समझकर चलना बिल्कुल सही है। आपके हिसाब से वहाँ कमी क्या रह गई?",
    "mr": "हे ऐकून वाईट वाटले. आता जपून पाऊल टाकणे बरोबरच आहे. तुमच्या मते तिथे नेमके काय चुकले?",
    "hinglish": "Ye sunkar bura laga. Ab soch samajhkar chalna bilkul sahi hai. Aapke hisaab se "
    "wahan kami kya reh gayi?",
    "minglish": "He aikun vait vatla. Aata japun paul takna barobarach aahe. Tumchya mate tithe "
    "nakki kay chukla?",
}
_LET_GO: Final[dict[Tongue, str]] = {
    "en": "That's completely fine, thank you for telling me. If it is of use to you one day, just "
    "write here.",
    "hi": "कोई बात नहीं, बताने के लिए धन्यवाद। आगे कभी काम आए तो यहीं लिख दीजिए।",
    "mr": "काही हरकत नाही, सांगितल्याबद्दल धन्यवाद. पुढे कधी उपयोग वाटला तर इथेच लिहा.",
    "hinglish": "Koi baat nahi, batane ke liye thank you. Aage kabhi kaam aaye to yahin likh "
    "dijiye.",
    "minglish": "Kahi harkat nahi, sangitlyabaddal thank you. Pudhe kadhi upyog vatla tar ithech "
    "liha.",
}
_ONLY_HERE: Final[dict[Tongue, tuple[str, str]]] = {
    "en": (
        "This is {name}. I can only help with our work here.",
        "I can only help with our work here.",
    ),
    "hi": (
        "यह {name} का नंबर है। यहाँ मैं सिर्फ़ हमारे काम के बारे में बता पाऊँगा।",
        "यहाँ मैं सिर्फ़ हमारे काम के बारे में बता पाऊँगा।",
    ),
    "mr": (
        "हा {name} चा नंबर आहे. इथे मी फक्त आमच्या कामाबद्दल सांगू शकतो.",
        "इथे मी फक्त आमच्या कामाबद्दल सांगू शकतो.",
    ),
    "hinglish": (
        "Ye {name} ka number hai. Yahan main sirf hamare kaam ke baare me bata sakta hoon.",
        "Yahan main sirf hamare kaam ke baare me bata sakta hoon.",
    ),
    "minglish": (
        "Ha {name} cha number aahe. Ithe mi fakt aamchya kamabaddal sangu shakto.",
        "Ithe mi fakt aamchya kamabaddal sangu shakto.",
    ),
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


_DEVANAGARI: Final = re.compile(r"[\u0900-\u0963\u0970-\u097f]")


def _flat(text: str | None) -> str:
    said = intent.plain(text or "")
    return " ".join(re.sub(r"[^\w\u0900-\u097f']+", " ", said).split())


def _heard(said: str) -> Tongue | None:
    """The tongue its words tell; None: they tell none ("Price?", "."), and it may be any."""
    latin = _MINGLISH.findall(said), _HINGLISH.findall(said)
    native = len(re.findall(r"(?<!\S)[^\sA-Za-z]*[\u0904-\u0939][^\sA-Za-z]*(?!\S)", said))
    # One letter of the other keyboard in a Latin sentence changes nothing.
    if native and native * 3 >= len(latin[0]) + len(latin[1]):
        marathi, hindi = len(_MARATHI.findall(said)), len(_HINDI.findall(said))
        if marathi == hindi == 1 and "नमस्कार" in said:
            return "hi"  # people greet so in both: the other word tells
        return "mr" if marathi and marathi >= hindi else "hi"
    marathi, hindi = map(len, latin)
    english = [word for word in _ENGLISH.findall(said) if word not in _BOTH]
    english += _ENGLISH_TOO.findall(said)
    if marathi or hindi:
        sure = [word for words in latin for word in words if word not in _BESIDE]
        if english and (not sure or len(english) >= 4 * (marathi + hindi)):
            return "en"
        return "minglish" if marathi >= hindi else "hinglish"
    return "en" if _ENGLISH.search(said) else None


def tongue(text: str | None) -> Tongue:
    return _heard(_flat(text)) or "en"


# A few words that tell a tongue by themselves: what the program reads the chat's tongue from.
SAMPLE: Final[dict[Tongue, str]] = {
    "en": "What do you have for me?",
    "hi": "मुझे क्या करना है",
    "mr": "मला काय करायचे आहे",
    "hinglish": "mujhe kya karna hai",
    "minglish": "mala kay karaycha aahe",
}


_AN_AI: Final = re.compile(
    r"(?<!\w)AI[ -]?(?:assistant|asst|bot|असिस्ट|सहाय|असिस्टे)|"
    r"(?<!\w)(?:i am|i'm|main|mai|mi|मैं|मी|हो) (?:\S+ ){0,3}AI(?!\w)",
    re.IGNORECASE,
)


def says_it_is_ai(words: str) -> bool:
    """The words say who writes. "Our AI app" says what is sold."""
    return bool(_AN_AI.search(words))


_HEARD: Final[dict[Tongue, str]] = {
    "en": "I see, thank you for telling me. What would help you most here?",
    "hi": "समझ गया, बताने के लिए धन्यवाद। आपको सबसे ज़्यादा मदद किस बात में चाहिए?",
    "mr": "समजलं, सांगितल्याबद्दल धन्यवाद. तुम्हाला सगळ्यात जास्त मदत कशात हवी आहे?",
    "hinglish": "Samajh gaya, batane ke liye dhanyavaad. Aapko sabse zyada madad kis baat mein "
    "chahiye?",
    "minglish": "Samajla, sangitlyabaddal dhanyavad. Tumhala saglyat jast madat kashat havi aahe?",
}


def heard(how: Tongue) -> str:
    """They told something and no words of the model may go: the chat goes on."""
    return _HEARD[how]


def chat_tongue(texts: Iterable[str | None]) -> Tongue | None:
    """The tongue of the whole chat, the newest text first. Their last words decide where they
    tell it clearly; "mere pe", "enquiry mich bghto" or "ok sir" alone tell little, and what they
    wrote before says the rest."""
    said = [_flat(text) for text in texts if text]
    told = [one for one in said if _heard(one) is not None]
    if not told:
        return None
    native = bool(_DEVANAGARI.search(told[0])) and _heard(told[0]) in ("hi", "mr")
    same = [one for one in told if (_heard(one) in ("hi", "mr")) == native][:12]

    def counts(one: str) -> tuple[int, int]:
        if native:
            return len(_MARATHI.findall(one)), len(_HINDI.findall(one))
        marathi, hindi = (
            sum(word not in _BESIDE for word in found.findall(one))
            for found in (_MINGLISH, _HINGLISH)
        )
        return marathi, hindi

    marathi, hindi = counts(same[0])
    if abs(marathi - hindi) < 2 and len(same) > 1:
        if not native and not marathi and not hindi and len(_ENGLISH.findall(same[0])) >= 4:
            return "en"
        rows = [counts(one) for one in same]
        marathi, hindi = (sum(row[n] for row in rows) + (marathi, hindi)[n] for n in (0, 1))
    if marathi == hindi:
        return _heard(same[0])
    if native:
        return "mr" if marathi > hindi else "hi"
    return "minglish" if marathi > hindi else "hinglish"


def telling(texts: Iterable[str | None]) -> str | None:
    """The first text that tells its tongue: their last message, then what they wrote before,
    then our own answer. "पिंपरीत" alone tells its letters, not whether it is Hindi or Marathi:
    another text in the same letters says that."""
    said = [text for text in texts if _heard(_flat(text)) is not None]
    first = next(iter(said), None)
    if first is None or not _DEVANAGARI.search(first) or _sure(first):
        return first
    return next((text for text in said if _DEVANAGARI.search(text or "") and _sure(text)), first)


def _sure(text: str | None) -> bool:
    said = _flat(text)
    return bool(_MARATHI.search(said)) != bool(_HINDI.search(said)) or (
        len(_MARATHI.findall(said)) != len(_HINDI.findall(said))
    )


def in_their_letters(reply: str, how: str | None, known: str = "") -> bool:
    """Whether a reply is in the letters they write in. ``known``: the company's own words, which
    may stand in it as they are written."""
    words = [word for word in re.findall(r"[^\W\d_][\w\u0900-\u097f]*", reply) if word not in known]
    native = sum(bool(_DEVANAGARI.search(word)) for word in words)
    if how in ("en", "hinglish", "minglish"):
        return native == 0
    # Everyday English words stay as they are: "BWP plywood मध्ये, laminate सोबत".
    return how not in ("hi", "mr") or len(words) < 4 or native * 4 >= len(words)


# English words people say every day, in Devanagari letters: Hindi, Marathi.
_SPOKEN: Final[dict[str, tuple[str, str]]] = {
    name: (hi, mr or hi)
    for name, hi, mr in (
        ("sales", "सेल्स", ""),
        ("sale", "सेल", ""),
        ("system", "सिस्टम", ""),
        ("systems", "सिस्टम", ""),
        ("call", "कॉल", ""),
        ("calls", "कॉल", ""),
        ("team", "टीम", ""),
        ("teams", "टीम", ""),
        ("training", "ट्रेनिंग", ""),
        ("business", "बिज़नेस", "बिझनेस"),
        ("free", "फ्री", ""),
        ("trial", "ट्रायल", ""),
        ("app", "ऐप", "ॲप"),
        ("owner", "ओनर", ""),
        ("owners", "ओनर", ""),
        ("salesperson", "सेल्सपर्सन", ""),
        ("salespeople", "सेल्स टीम", ""),
        ("role", "रोल", ""),
        ("play", "प्ले", ""),
        ("roleplay", "रोल प्ले", ""),
        ("hiring", "हायरिंग", ""),
        ("hire", "हायर", ""),
        ("consultation", "कंसल्टेशन", "कन्सल्टेशन"),
        ("price", "प्राइस", "प्राईस"),
        ("lead", "लीड", ""),
        ("leads", "लीड्स", ""),
        ("customer", "कस्टमर", ""),
        ("customers", "कस्टमर", ""),
        ("client", "क्लाइंट", "क्लायंट"),
        ("clients", "क्लाइंट", "क्लायंट"),
        ("office", "ऑफिस", ""),
        ("website", "वेबसाइट", "वेबसाईट"),
        ("video", "वीडियो", "व्हिडिओ"),
        ("online", "ऑनलाइन", ""),
        ("offline", "ऑफलाइन", ""),
        ("demo", "डेमो", ""),
        ("project", "प्रोजेक्ट", ""),
        ("details", "डिटेल्स", ""),
        ("batch", "बैच", "बॅच"),
        ("result", "रिज़ल्ट", "रिझल्ट"),
        ("results", "रिज़ल्ट", "रिझल्ट"),
        ("guarantee", "गारंटी", "गॅरंटी"),
        ("card", "कार्ड", ""),
        ("upload", "अपलोड", ""),
        ("phone", "फ़ोन", "फोन"),
        ("phones", "फ़ोन", "फोन"),
        ("android", "एंड्रॉइड", "अँड्रॉइड"),
        ("person", "व्यक्ति", "व्यक्ती"),
        ("meeting", "मीटिंग", ""),
        ("time", "टाइम", "टाईम"),
        ("process", "प्रोसेस", ""),
        ("test", "टेस्ट", ""),
        ("tests", "टेस्ट", ""),
        ("shortlist", "शॉर्टलिस्ट", ""),
        ("review", "रिव्यू", "रिव्ह्यू"),
        ("line", "लाइन", "लाईन"),
        ("plan", "प्लान", "प्लॅन"),
        ("step", "स्टेप", ""),
        ("book", "बुक", ""),
        ("data", "डेटा", ""),
        ("founder", "फाउंडर", ""),
        ("message", "मैसेज", "मेसेज"),
        ("showroom", "शोरूम", ""),
        ("dealer", "डीलर", ""),
        ("dealers", "डीलर", ""),
        ("enquiry", "इन्क्वायरी", "एन्क्वायरी"),
        ("follow", "फॉलो", ""),
        ("up", "अप", ""),
        ("script", "स्क्रिप्ट", ""),
        ("course", "कोर्स", ""),
        ("live", "लाइव", "लाईव्ह"),
        ("class", "क्लास", ""),
        ("discount", "डिस्काउंट", ""),
        ("budget", "बजट", "बजेट"),
        ("rate", "रेट", ""),
        ("manager", "मैनेजर", "मॅनेजर"),
        ("studio", "स्टूडियो", "स्टुडिओ"),
        ("design", "डिज़ाइन", "डिझाइन"),
        ("candidate", "कैंडिडेट", "कॅंडिडेट"),
        ("candidates", "कैंडिडेट", "कॅंडिडेट"),
        ("analysis", "एनालिसिस", "ॲनालिसिस"),
        ("buyer", "बायर", ""),
        ("buyers", "बायर", ""),
        ("proof", "प्रूफ", "पुरावा"),
        ("fees", "फ़ीस", "फी"),
        ("fee", "फ़ीस", "फी"),
        ("link", "लिंक", ""),
        ("hindi", "हिंदी", ""),
        ("marathi", "मराठी", ""),
        ("english", "इंग्लिश", ""),
        ("hinglish", "हिंग्लिश", ""),
        ("google", "गूगल", "गुगल"),
        ("cv", "सीवी", "सीव्ही"),
        ("notes", "नोट्स", ""),
        ("quotation", "कोटेशन", ""),
        ("confirm", "कन्फर्म", ""),
        ("clear", "क्लियर", "क्लिअर"),
        ("problem", "प्रॉब्लम", "प्रॉब्लेम"),
        ("closing", "क्लोज़िंग", "क्लोजिंग"),
        ("ready", "तैयार", "तयार"),
        ("question", "सवाल", "प्रश्न"),
        ("exact", "सही", "नेमकी"),
        ("counsellor", "काउंसलर", ""),
        ("counsellors", "काउंसलर", ""),
        ("admission", "एडमिशन", "ॲडमिशन"),
        ("slot", "स्लॉट", ""),
        ("admissions", "एडमिशन", "ॲडमिशन"),
        ("receptionist", "रिसेप्शनिस्ट", ""),
        ("booking", "बुकिंग", ""),
        ("site", "साइट", "साईट"),
        ("visit", "विज़िट", "व्हिजिट"),
        ("invoice", "इनवॉइस", "इनव्हॉइस"),
        ("contract", "कॉन्ट्रैक्ट", "कॉन्ट्रॅक्ट"),
        ("bill", "बिल", ""),
        ("software", "सॉफ्टवेयर", "सॉफ्टवेअर"),
        ("company", "कंपनी", ""),
        ("report", "रिपोर्ट", ""),
        ("job", "जॉब", ""),
        ("jobs", "जॉब", ""),
        ("direct", "डायरेक्ट", ""),
        ("deal", "डील", ""),
        ("target", "टारगेट", "टार्गेट"),
        ("detail", "डिटेल", ""),
        ("consultant", "कंसल्टेंट", "कन्सल्टंट"),
        ("manual", "मैनुअल", "मॅन्युअल"),
        ("record", "रिकॉर्ड", "रेकॉर्ड"),
    )
}
# Links, addresses of mail, and names of more than one word keep their letters.
_NAMES: Final = re.compile(
    r"\S*(?:https?://|www\.|@)\S*|\b[\w-]+(?:\.[\w-]+)+(?:/\S*)?"
    r"|(?<![A-Za-z])(?:[A-Z][\w']*|AI)(?:[ -](?:[A-Z][\w']*|AI|of|and|the))*[ -](?:[A-Z][\w']*|"
    r"AI)(?![\w])"
    r"|\"[^\"\n]*\"|\u201c[^\u201d\n]*\u201d"
)
_LATIN: Final = re.compile(r"(?<![A-Za-z0-9])[A-Za-z]{2,}(?![A-Za-z0-9])")


# Letters of the Russian alphabet that look like ours: the model slips one in now and then.
_LOOKALIKES: Final = str.maketrans("\u0430\u0435\u043e\u0440\u0441\u0443\u0445\u0434", "aeopcyxd")
# So do letters with marks that no tongue here has: "T\u01a1 tumhala". "Caf\u00e9" keeps its own.
_MARKED: Final = re.compile(r"[\u0180-\u024f\u1e00-\u1eff]")


def _unmarked(found: re.Match[str]) -> str:
    bare = unicodedata.normalize("NFKD", found.group(0))[0]
    return bare if bare.isascii() else found.group(0)


def one_script(reply: str, how: str | None) -> str:
    """Everyday English words in the letters the rest of the message stands in: never two scripts
    in one line. Names and links stay as they are written."""
    reply = _MARKED.sub(_unmarked, reply.translate(_LOOKALIKES))
    if how not in ("hi", "mr") or not _DEVANAGARI.search(reply):
        return reply
    at, out, done = 0 if how == "hi" else 1, [], 0

    def spoken(match: re.Match[str]) -> str:
        found = _SPOKEN.get(match.group(0).casefold())
        return found[at] if found else match.group(0)

    for name in _NAMES.finditer(reply):
        out += [_LATIN.sub(spoken, reply[done : name.start()]), name.group(0)]
        done = name.end()
    out.append(_LATIN.sub(spoken, reply[done:]))
    text = "".join(out)
    # "रोल-प्ले", "फॉलो-अप": the hyphen stays, a word left in Latin beside it too.
    return text


_HALF_WORD: Final = re.compile(r"[A-Za-z][\u0904-\u0939]|[\u0904-\u094d][A-Za-z]")


def in_their_tongue(reply: str, how: str | None) -> bool:
    """No word with the letters of two scripts, and Marathi is not answered in Hindi, nor Hindi
    in Marathi, nor English in either. Only where the words leave no doubt: a few of the other
    tongue and none of theirs."""
    if _HALF_WORD.search(reply):
        return False
    said = _flat(reply)
    if how == "en" and not _ENGLISH.search(said):
        return len(_HINGLISH.findall(said)) + len(_MINGLISH.findall(said)) < 3
    marathi, hindi = len(_MARATHI.findall(said)), len(_HINDI.findall(said))
    if how == "mr":
        return marathi > 0 or hindi < 3
    if how == "hi":
        return hindi > 0 or marathi < 3
    if how not in ("en", "hinglish", "minglish") or _DEVANAGARI.search(said):
        return True
    minglish = sum(word not in _BESIDE for word in _MINGLISH.findall(said))
    hinglish = sum(word not in _BESIDE for word in _HINGLISH.findall(said))
    if how == "en":
        return max(minglish, hinglish) < 3
    english = len(_ENGLISH.findall(said))
    own, other = (minglish, hinglish) if how == "minglish" else (hinglish, minglish)
    # All English, or the neighbour's tongue, and hardly a word of their own.
    return own >= 2 or (english < 5 and other < 4)


def words(why: str | None, text: str | None) -> str | None:
    """The line for this reason in the buyer's own way of writing; None where none fits."""
    sort = _FOR.get(why or "")
    if sort == "unsure" and intent.asks_something(text):
        sort = "question"
    if sort == "payment" and intent.wants_to_pay(text):
        sort = "pay"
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
    if sort == "payment" and intent.wants_to_pay(text):
        sort = "pay"  # nothing is paid yet, so nothing is there to check
    if sort == "time" and when.refuses(text, datetime.now(UTC)):
        sort = "no_time"
    said = _TOLD[sort][how].format(team=_named(_TEAM[how], business))
    # Asked plainly whether a machine writes, the first words are the answer, whoever is called.
    return f"{_named(_AI_HERE[how], business)} {said}" if intent.asks_who_writes(text) else said


def not_written(how: Tongue, *, again: bool) -> str:
    """The part nobody wrote down: said plainly, a person is called, and the chat goes on."""
    if again:
        return _THAT_TOO[how]
    return f"{_NOT_WRITTEN[how].format(who=_WHO_WRITES[how])} {_TILL_THEN[how]}"


def no_price(how: Tongue, *, written: bool) -> str:
    """``written``: the company's words hold prices, and it keeps them for a person."""
    return (_PRICE_BY_PERSON if written else _NO_PRICE)[how].format(who=_WHO_WRITES[how])


def price_again(how: Tongue, count: int, *, written: bool) -> str:
    """They ask for the price once more, ``count`` times after the first."""
    if count > 1:
        return _NO_PRICE_LEFT[how]
    return (_PRICE_PERSON_AGAIN if written else _NO_PRICE_AGAIN)[how]


def after_a_call(how: Tongue, *, team: bool) -> str:
    """The price, asked a second time: when it is told, and what it depends on."""
    return _PRICE_AFTER_CALL[how][0 if team else 1]


def said_after_a_call(words: str) -> bool:
    return any(one in words for pair in _PRICE_AFTER_CALL.values() for one in pair)


def keep_writing(how: Tongue) -> str:
    return _KEEP_WRITING[how]


def asked_to_keep_writing(words: str) -> bool:
    """The question alone is enough: a no to it is a stop, also where the rest was cut."""
    return any(one[: one.index("?") + 1] in words for one in _KEEP_WRITING.values())


def fixed(sentence: str) -> bool:
    """A sentence of ours that stays, however long the rest is."""
    said = sentence.strip()
    lines = [one for pair in _PRICE_AFTER_CALL.values() for one in pair]
    return bool(said) and any(said in one for one in (*lines, *_KEEP_WRITING.values()))


def parts_with(words: str) -> bool:
    """Our goodbye to a wrong number."""
    return any(one in words for table in (_WRONG_NUMBER, _THEIR_MISTAKE) for one in table.values())


def not_here_either(how: Tongue) -> str:
    """Another thing nobody wrote down, where a person was promised already."""
    return _NOT_HERE_EITHER[how]


def at_once(how: Tongue) -> str:
    return _AT_ONCE[how]


def said_twice(how: Tongue) -> str:
    return _SAID_TWICE[how]


def wrong_number(how: Tongue, whose: str) -> str:
    """Sorry and goodbye. ``whose``: "ours", or "theirs" when they wrote to the wrong place."""
    return (_THEIR_MISTAKE if whose == "theirs" else _WRONG_NUMBER)[how]


_LEFT_OPEN: Final = re.compile(
    r"(?<!\S)(?:(?:isn't|is not|not|aren't) (?:written|noted)(?: \S+){0,2} here|"
    r"(?:don't|do not) have (?:it|that|this|an answer|the answer)(?: \S+){0,3} here|"
    r"(?:yahan|mere paas|mere pas|ithe|mazyakade) (?:\S+ ){0,5}(?:likh[aie]|lihile\S*)"
    r"(?: hua| hui| hue)? (?:nahi|nahin|nhi)|"
    r"(?:यहां|यहाँ|मेरे पास|इथे|माझ्याकडे) (?:\S+ ){0,5}(?:लिख[ाीे]|लिहिले\S*)(?: हुआ| हुई| हुए)? "
    r"(?:नहीं|नाही))(?!\S)"
)


def left_open(words: str) -> bool:
    """They were told that something isn't written here: a person should still answer it, whether
    or not that is said to them once more."""
    return any("?" not in one and _LEFT_OPEN.search(_flat(one)) for one in intent.sentences(words))


def number_from(how: Tongue) -> str:
    """How their number came here is not known to the AI, and it says so."""
    return _NUMBER[how].format(who=_WHO_WRITES[how])


def no_discount(how: Tongue, *, told: bool = False) -> str:
    """``told``: that a person will write was said in this chat already."""
    return _NO_DISCOUNT[how].format(who="" if told else _WHO_WRITES[how]).strip()


def till_then(how: Tongue) -> str:
    return _TILL_THEN[how]


def their_story(how: Tongue) -> str:
    """Somebody else treated them badly: understood, and one question."""
    return _THEIR_STORY[how]


def let_go(how: Tongue) -> str:
    """The kind end after a soft no."""
    return _LET_GO[how]


def only_here(business: str, how: Tongue) -> str:
    return _named(_ONLY_HERE[how], business)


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
