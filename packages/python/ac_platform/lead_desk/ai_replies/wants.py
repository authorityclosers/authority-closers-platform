"""What a message asks us to give: details, a brochure, a picture, a video, the place. Read from
its words alone, in English, Hindi and Marathi, in both scripts (``intent`` has the rest).

Whoever asks for something gets it, not a question (``fits``)."""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping
from typing import Final, Literal

from ac_platform.lead_desk.ai_replies import intent

Kind = Literal[
    "details",
    "brochure",
    "picture",
    "video",
    "place",
    "hours",
    "website",
    "instagram",
    "reviews",
    "booking",
]
# What can be given in words, or said not to be there, when no person looks at it.
IN_WORDS: Final[frozenset[str]] = frozenset(
    ("details", "brochure", "picture", "video", "website", "instagram")
)


def _words(*patterns: str) -> re.Pattern[str]:
    return re.compile(r"(?<!\S)(?:" + "|".join(patterns) + r")(?!\S)")


NOUNS: Final[Mapping[str, re.Pattern[str]]] = {
    "brochure": _words(
        r"files?|documents?|docs?|ppts?|presentation|syllabus|फाईल\S*|फाइल\S*|डॉक्युमेंट\S*|"
        r"सिलेबस|"
        r"bro(?:u)?(?:ch|sh)(?:u|e)?re?s?|catalog(?:ue)?s?|prospectus|pdfs?|leaflets?|"
        r"company profile|mahiti ?patrak|"
        r"ब्रो(?:शर|शुर|चर)\S*|कैटलॉग|कॅटलॉग|माहितीपत्रक|पीडीएफ"
    ),
    "picture": _words(
        r"photos?|fotos?|photu|pics?|pictures?|images?|imeges?|screenshots?|फोटो\S*|इमेज\S*|"
        r"तस्वीर\S*|"
        r"चित्र\S*"
    ),
    "video": _words(
        r"(?:videos?|vdos?|vids?)(?! (?:call|meeting))|"
        r"(?:वीडियो|विडियो|व्हिडिओ|व्हिडीओ|विडिओ|व्हीडिओ)\S*(?! (?:कॉल|मीटिंग))"
    ),
    "place": _words(
        # "Ye bhi nahi pata" is not known, and no address.
        r"locations?|address|addres|maps?|(?<!nahi )(?<!nhi )(?<!nahin )(?<!kya )(?<!kuch )"
        r"(?<!kise )patt?a(?! (?:chal|lag|nahi|nhi|hai|tha|kar))|directions?|"
        r"पत्ता|(?<!नहीं )(?<!नही )(?<!नहि )(?<!क्या )(?<!कुछ )(?<!किसे )"
        r"पता(?! (?:चल|लग|नहीं|नही|नहि|है|था|कर))|लोकेशन|मॅप|मैप|ऍड्रेस|"
        r"एड्रेस|अॅड्रेस|"
        r"(?:office|shop|showroom|branch|cent(?:er|re)|class|hall|ऑफिस|दुकान|ब्रांच|शाखा|सेंटर) "
        r"(?:\S+ )?(?:kuthe|kuthay|kaha|kahan|कुठे|कहां|कहाँ)|"
        r"where(?: is|'s| are) (?:you|(?:your|the) (?:\S+ )?(?:office|shop|showroom|"
        r"branch|class|hall))"
    ),
    "hours": _words(r"timings?|opening hours|office hours|time ?table|टाइमिंग|टायमिंग|टाइमटेबल"),
    "website": _words(r"web ?sites?|web ?page|links?|वेबसाइट|वेबसाईट|लिंक"),
    "instagram": _words(r"insta(?:gram)?(?: page| id)?|इंस्टाग्राम|इन्स्टाग्राम|इंस्टा|इन्स्टा"),
    "reviews": _words(r"reviews?|testimonials?|feedbacks?|रिव्यू\S*|रिव्ह्यू\S*|फीडबैक|फीडबॅक"),
    "booking": _words(r"booking (?:link|form|page)"),
}
_DETAILS: Final = _words(
    r"(?:more |full |all |complete |some )?(?:details?|detials?|detail?s|info|information|"
    r"informations)",
    r"m[ae]+hiti|mahit[ei]|jaa?nkaa?ri|jaan kaari|vivaran",
    r"माहिती\S*|माहीती|जानकारी|जानकारियां|डिटेल\S*|डीटेल\S*|विवरण",
    r"(?:tell|explain)(?: me| us)?(?: \S+){0,3} (?:about|more)|tell me more|know more|"
    r"(?:want|like) to know(?: \S+){0,3} about|more about",
    r"what (?:all )?(?:do|does|is) (?:you|u|your|this|it)(?: \S+){0,4} "
    r"(?:offer|do|provide|sell|include|about|have)",
    r"(?:ke|k) b[a]?are (?:mein|me|mai|m)(?: \S+){0,3} (?:bata\S*|jaan\S*|jan\S*|samjha\S*|"
    r"bol\S*)",
    r"b[ae]d+al(?: \S+){0,3} (?:sang\S*|kal[ae]?v\S*|jan\S*|samaj\S*)",
    r"के बारे में(?: \S+){0,3} (?:बता\S*|जान\S*|समझा\S*)|बद्दल(?: \S+){0,3} (?:सांग\S*|कळव\S*|"
    r"जाण\S*)",
    # "Send me something", whatever it is.
    r"(?:send|share|show)(?: me| us)? (?:something|anything)",
    r"(?:kahi|kahe|kay|je)(?: ?tari)?(?: \S+){0,3} (?:pathv\S*|pathav\S*|dya)|"
    r"(?:kuch|kuchh|kuch bhi)(?: \S+){0,2} (?:bhej\S*|dikha\S*|do|de do)",
    r"काही(?:तरी)?(?: \S+){0,3} (?:पाठव\S*|द्या)|कुछ(?: \S+){0,2} (?:भेज\S*|दिखा\S*)",
)
# "I am only collecting information", "what is this about?": somebody looks around, and a
# list of everything is no answer to that.
_LOOKS: Final = _words(
    r"(?:info|information|details?|m[ae]+hiti|jaa?nkaa?ri) (?:\S+ )?"
    r"(?:ghet\S*|le rah\S*|leta|leti)",
    r"(?:माहिती|जानकारी) (?:\S+ )?(?:घेत\S*|ले रह\S*|लेता|लेती)",
    r"what (?:is|was) (?:this|that|it)(?: all)?(?: about)?$",
)
_GIVE: Final = _words(
    r"send|share|give|show|forward|provide|need|want|get|see|have|any|please|pls|plz|got|is there",
    r"path?a?[vw]\S*|patav\S*|dya|dyal|dakh[av]\S*|pa+h[ei]je|hav[aiey]\S*|milel|milal\S*|"
    r"a{1,2}s[ae]l|"
    r"a{1,2}he(?:t)?|a{1,2}hai?t?|sanga",
    r"bhej\S*|dikha\S*|dijiye|dena|de do|do|chahi?ye|chaiye|milega|milegi|milenge|hai|hain|ho to|"
    r"batao|bata do|bataiye",
    r"पाठव\S*|द्या|दाखव\S*|पाहिजे\S*|हव\S*|मिळ\S*|असेल|असतील|आहे|आहेत|सांगा",
    r"भेज\S*|दिखा\S*|दीजिए|दीजिये|दे दो|दो|चाहिए|चाहिये|मिलेगा|मिलेगी|है|हैं|बताइए|बताओ",
)
# "Photo pathavla", "I have sent the details", "mere details": it is theirs, they give it to us.
_THEIRS: Final = _words(
    r"(?:i|i've|i have|we|we've|have|already) (?:just |already )?(?:sent|shared|attached|"
    r"sending|sharing)",
    r"(?:i am|i'm|we are) (?:sending|sharing|attaching)|sent you|as you asked",
    r"(?:my|our|mere|meri|mera|maz[aieyh]\S*|majh?[aiey]\S*|hamar[aei]|aamch[aeiy]\S*) (?:\S+ )?"
    r"(?:details?|info|photos?|pics?|videos?|location|address|mahiti|website|link)",
    r"path?a?[vw]a?(?:to|te|toy|tey|l[aeio]y?|lay|liye|leli|lela)|bhej (?:raha|rahi|rahe|diya|"
    r"di|diye)|"
    r"bhej[aei]|bhejta|bhejti|mil (?:gaya|gayi|gaye|gai)|milal[aei]|milali|(?:got|received|"
    r"seen|saw) "
    r"(?:the|your|it)|bagh(?:i)?t?l\S+|pahil\S+|dekh[aei]|बघितल\S*|पाहिल\S*|देख[ाीे]",
    r"(?:my|our|mera|meri|mere|ma[jz]h?[aei]|hamar[aei]|a{1,2}mch[aei]) (?:\S+ )?(?:business|shop|"
    r"company|dukan|page|profile|insta\S*|office|brand)",
    r"पाठवतो|पाठवते|पाठवल\S*|भेज (?:रहा|रही|रहे|दिया|दी|दिए)|भेजा|भेजी|मिळाल\S*|मिल (?:गया|गई|गए)",
)
# "Catalogue send karto", "pdf pathavto": who sends what is unclear, so they want it from us. Not
# when they say it is theirs, or that we get it.
_SENDS: Final = _words(
    r"pa+th?a*[vw]a?t(?:o|e|oy|ey)|(?:send|share) kar(?:to|te|toy|tey|t[aei] (?:hu|hun|hoon))|"
    r"bh[ae]?j(?:t[aei]|(?: ?ra?h[aei])) (?:hu|hun|hoon)|पाठव(?:तो|ते)|भेज(?:ता|ती| रहा| रही) (?:हूं|हूँ)"
)
_OF_THEM: Final = _words(
    r"(?:my|our|mine|your?|u|me[rh][aei]|ma[jz]h?\S*|a{1,2}mch\S*|hamar[aei]|tumha?la|tula|aapko|apko|"
    r"मेर[ाीे]|हमार[ाीे]|माझ\S*|आमच\S*|तुम्हाला|आपको)",
    r"bills?|receipt|screenshot|resume|cv|logo|plan|naksha|design|aadhaa?r|pan|roof|ghar\S*|site|"
    r"बिल|नकाशा|प्लान|डिझाइन|लोगो",
)
# "Brochure ajun aala nahi", "you didn't send the pdf": they still wait for it.
_NOT_CAME: Final = _words(
    r"(?:nahi|nahin|nhi|not|didn't|didnt|haven't|havent|never|नाही|"
    r"नहीं)(?: \S+){0,3} (?:a{1,2}l[aei]|"
    r"mil[aei]|milal[aei]|sent|send|received?|got|get|come|came|bhej[aei]|pa+th?a*[vw]\S*|आल[ाेी]|"
    r"मिळाल[ाेी]|मिल[ाीे]|भेज[ाीे]|पाठव\S*)",
    r"(?:a{1,2}l[aei]|mil[aei]|milal[aei]|bhej[aei]|pa+th?a*[vw]\S*|आल[ाेी]|मिळाल[ाेी]|मिल[ाीे]|"
    r"भेज[ाीे]|पाठव\S*) (?:\S+ )?(?:nahi|nahin|nhi|nahiye|नाही|नाहीये|नहीं)",
)
# "Which documents are needed?", "what details should I send?": what they have to bring.
_WE_NEED: Final = _words(
    r"(?:should|shall|must|can) i|do i (?:need|have)|i (?:should|must|have to|need to|will)|"
    r"(?:do|will|would) (?:you|u) (?:need|want|require)|needed|required|necessary|submit",
    r"lagta\S*|lagte\S*|lagti\S*|lagtil|lagel|lagenge|lageg[aie]|pathvaych\S*|dyaych\S*|bhejn[aei]|"
    r"den[aei] (?:hai|hoga|hoge|padega|padenge)|लागत\S*|लागतील|लागेल|लगेंगे|लगेग[ाी]|लगते|लगता|"
    r"पाठवायच\S*|द्यायच\S*|भेजन[ाेी]",
)
# A file could be anybody's: only who says "send" or "give" asks us for ours.
_A_FILE: Final = _words(r"files?|documents?|docs?|फाईल\S*|फाइल\S*|डॉक्युमेंट\S*")
_HAND: Final = _words(
    r"send|share|give|forward|mail|pa+th?a?[vw]\S*|patav\S*|dya|dyal|bhej\S*|dijiye|de do|"
    r"पाठव\S*|द्या|भेज\S*|दीजिए|दे दो"
)
_WORK: Final = _words(
    r"(?:make|making|create|shoot|shooting|design|designing|build|building|develop|edit|editing|"
    r"handle|manage|increase|grow|improve)",
    r"kart[aei]|bana(?:na|ni|ne|t[aei]|o|do|wa\S*)|ban[vw]\S*|vadh[av]\S*|badh[a]\S*|"
    r"करता|करते|बनव\S*|बना\S*|वाढव\S*|बढ़ा\S*",
)
# "People ask me for photos": what their customers want of them.
_OF_THEM_BY_OTHERS: Final = _words(
    r"(?:mang|maang)(?:te|ti|ta)(?! (?:hu|hun|hoon|hum))|mag(?:tat|to|te)|puch(?:te|hte)|"
    r"(?<!i )(?<!we )(?:asks?|asking|asked) (?:\S+ ){0,2}for",
    r"(?:मांग|माँग)(?:ते|ती|ता)(?! (?:हूं|हूँ|हम))|माग(?:तात|तो|ते)|पूछते",
)
_NOT_WANTED: Final = _words(
    r"(?:don't|dont|do not|no) (?:\S+ )?(?:need|want|send|share)|nako(?:t)?|naka|mat|nahi chahiye|"
    r"नको|नका|मत|नहीं चाहिए",
)
# "It is not about sending the catalogue"
_NOT_ABOUT: Final = _words(
    r"(?:pa+th?a?[vw]\S*|de)nya(?:cha|chi|che|cha prashna) (?:nahi|navhe|naahi)|"
    r"(?:bhejne|dene|भेजने|देने) (?:ka|ki|ke|का|की|के) (?:\S+ )?(?:nahi|nhi|nahin|नहीं)",
    r"(?:पाठव\S*|दे)ण्या(?:चा|ची|चे|चं) (?:\S+ )?(?:नाही|नव्हे)|not (?:about )?(?:sending|sharing)",
)


def kinds(text: str | None, *, asked_for: bool = False) -> frozenset[str]:
    """What they ask us for; nothing when they thank us for it, or send it themselves.
    ``asked_for``: we asked them to send something, so "file pathavto" is theirs."""
    if not text or intent.acknowledges(text) is not None:
        return frozenset()
    found: set[str] = set()
    asks = "?" in text
    # "Builders bolte hain video bhej do": that one is wanted of them, not of us.
    for clause in intent.said_to_us(text):
        if _NOT_ABOUT.search(clause):
            continue
        named = {kind for kind, noun in NOUNS.items() if noun.search(clause)}
        if _NOT_CAME.search(clause) and (named or _DETAILS.search(clause)):
            found |= named or {"details"}
            continue
        unclear = named == {"brochure"} and _SENDS.search(clause) and not _OF_THEM.search(clause)
        if unclear and not asked_for:
            found |= named
            continue
        if any(one.search(clause) for one in (_THEIRS, _NOT_WANTED, _WE_NEED, _OF_THEM_BY_OTHERS)):
            continue
        if _A_FILE.search(clause) and not _HAND.search(clause):
            named.discard("brochure")
        # "Brochure?" and "photo pathva" ask; "I saw the video on your page" tells.
        few = len(clause.split())
        if _WORK.search(clause):
            named = set()  # "do you make videos?" asks about the work, not for one
        if named and (_GIVE.search(clause) or few <= (6 if asks else 3)):
            found |= named
        if _DETAILS.search(clause) and not _LOOKS.search(clause):
            found.add("details")
    return frozenset(found)


def gives(text: str) -> bool:
    """It asks to be given something, whatever it is."""
    return any(_GIVE.search(clause) for clause in intent.clauses(text))


_ONLY_GIVE: Final = re.compile(
    r"(?:(?:ho|haan?|yes|ok|okay|please|pls|plz|na|ki|mala|mujhe|me|it|us|then|now|mag|to|toh|lavkar|"
    r"jaldi|sir|madam|ji|aadhi|adhi|pehle|हो|हाँ|हां|जी|मला|मुझे|ना|मग|तो|आधी|पहले|लवकर|जल्दी) )*"
    r"(?:send|share|pa+th?a*[vw](?:a|aa|al|un dya)?|bhejo|bhej do|bhej dijiye|"
    r"bhejiye|bhejiyega|dya|"
    r"पाठवा|पाठव|पाठवाल|पाठवून द्या|भेजो|भेज दो|भेजिए|भेज दीजिए|द्या)"
    r"(?: (?:it|na|ki|ka|please|pls|plz|me|sir|madam|ji|now|mala|mujhe|lavkar|jaldi|ना|का|की|जी))*"
)


def bare(text: str | None) -> bool:
    """ "Pathva", "yes send": what they want was said before."""
    return bool(text) and _ONLY_GIVE.fullmatch(" ".join(intent.clauses(text or ""))) is not None


_NUDGES: Final = frozenset(
    (
        *(
            "so",
            "soo",
            "then",
            "and",
            "and then",
            "so what",
            "so then",
            "well",
            "hmm",
            "hm",
            "hmmm",
        ),
        *(
            "test",
            "testing",
            "test message",
            "anyone",
            "anyone there",
            "you there",
            "are you there",
        ),
        *(
            "any update",
            "update",
            "reply",
            "reply please",
            "waiting",
            "i am waiting",
            "hello hello",
        ),
        *("mag", "mg", "mag kay", "pudhe", "pudhe kay", "bola", "bol", "kay zala", "kay jhala"),
        *(
            "phir",
            "fir",
            "to",
            "toh",
            "tho",
            "aage",
            "aur",
            "phir kya",
            "to phir",
            "bolo",
            "boliye",
        ),
        *("मग", "मग काय", "पुढे", "पुढे काय", "बोला", "काय झालं", "टेस्ट"),
        *("तो", "फिर", "आगे", "और", "फिर क्या", "बोलो", "बोलिए", "हेलो हेलो"),
    )
)


def nudges(text: str | None) -> bool:
    """A dot, a question mark, "so?" or "test": it asks nothing new, they wait for us, or try
    whether somebody is there."""
    if not text or not text.strip() or intent.acknowledges(text) is not None:
        return False
    said = " ".join(re.sub(r"[^\w\u0900-\u097f]+", " ", intent.plain(text)).split())
    return said in _NUDGES or not said


def named(texts: Iterable[str]) -> frozenset[str]:
    return frozenset().union(*map(kinds, texts))
