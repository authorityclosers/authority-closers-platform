"""A stop that needs no reading: the whole message is one plain command.

Such a stop ends the chat's messages for everybody, also for the seller, until the person says
yes again. So this list is short and closed on purpose, and the whole message has to be on it:
"STOP", "unsubscribe", "don't message me", "mala message karu naka", "message band karo", with a
please, a thanks or a picture around it. What only sounds like it ("no offers?", "don't send it
today", "stop my ads for two days") rests what is automatic and nothing else (``intent.may_stop``).
A new way of saying it belongs there, never here.

``spoke_of_it`` is the older, wider reading: also in the middle of a message. It ends nothing any
more; it only helps to rest what is automatic.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from typing import Final


def _set(words: str) -> frozenset[str]:
    return frozenset(words.split())


def _one_of(*patterns: str) -> re.Pattern[str]:
    return re.compile("|".join(f"(?:{pattern})" for pattern in patterns))


# As people type them; read the same in a stop.
_SPELLED: Final[dict[str, str]] = {
    "bandh": "band",
    "bnd": "band",
    "बन्द": "बंद",
    "kro": "karo",
    "krna": "karna",
    "kr": "kar",
    "krdo": "kar do",
    "kardo": "kar do",
    "karwa": "kar",
    "mt": "mat",
    "agian": "again",
    "agin": "again",
}
# Nothing is said by these around a command. An "ok" may answer something we asked, so it is
# none of them.
_AROUND: Final = _set(
    "please pls plz kindly hi hello hey ji sir madam mam bhai bhaiya bhau dada yaar yar thanks "
    "thankyou kripya krupaya dhanyavad "
    "कृपया प्लीज जी सर मैडम मॅडम भाई भाऊ धन्यवाद नमस्ते नमस्कार"
)

_MSG: Final = r"(?:messages?|msgs?|mesej|sms|texts?)"
_MSG_D: Final = r"(?:मैसेज|मेसेज|मॅसेज|मेसेजेस|मैसेजेस|संदेश|एसएमएस)"
_AGAIN: Final = r"(?: (?:again|anymore|any more|ever|ever again|from now on))?"
_DONT: Final = r"(?:do not|dont|don't|dnt|never)(?: ever)?"
_LISTS: Final = (
    r"(?:your|this) (?:(?:broadcast|whatsapp|contact|mailing|marketing|calling) )?"
    r"(?:lists?|database)"
)
# "ab": from now on. "abhi", "aata", "aaj" are for now only, so they are not here.
_HI: Final = (
    r"(?:(?:mujhe|muje|mujhko|mereko|mere ko|hume|hame|humko|ab|aap|aage se|phir se|phir|fir se|"
    r"fir|dobara|kabhi|kabhi bhi|koi|koi bhi|aur) )*"
)
_HI_DO: Final = (
    r"(?:karo|karna|kare|karein|kijiye|kijiyega|kariye|kariyega|bhejo|bhejna|bheje|bhejein|"
    r"bhejiye|bhejiyega)"
)
_HI_END: Final = (
    r"band (?:karo|kar do|kare|karein|kijiye|kariye|karna|kar dijiye|kar dena|kara|karun taka)"
)
_THESE: Final = r"(?:(?:ye|yeh|ye sab|yeh sab|he|apne|aapke|tumche|sab|sagle|saare) )?"
_MR: Final = (
    r"(?:(?:mala|aamhala|amhala|parat|punha|kadhi|kadhich|konta|kontahi|kontehi|ankhi|pudhe|"
    r"yapudhe) )*"
)
_HI_D: Final = (
    r"(?:(?:मुझे|मुझको|हमें|हमको|अब|आप|आगे से|फिर से|फिर|दोबारा|दुबारा|कभी|कभी भी|कोई|कोई भी|और) )*"
)
_HI_DO_D: Final = r"(?:करो|करना|करें|कीजिए|कीजिये|करिए|करिये|भेजो|भेजना|भेजें|भेजिए|भेजिये|भेजिएगा)"
_HI_END_D: Final = r"बंद (?:करो|करें|कर दो|कीजिए|कीजिये|करिए|करिये|करना|कर दीजिए|कर दीजिये|करा|करून टाका)"
_THESE_D: Final = r"(?:(?:ये|यह|ये सब|यह सब|हे|अपने|आपके|तुमचे|सब|सगळे|सारे) )?"
_MR_D: Final = r"(?:(?:मला|आम्हाला|परत|पुन्हा|कधी|कधीही|कधीच|कोणताही|कोणतेही|आणखी|पुढे|यापुढे) )*"

_COMMAND: Final = _one_of(
    r"(?:st[o0]+p+)(?: st[o0]+p+)*",
    r"स्टॉप",
    r"unsub(?:scribe|cribe|scibe)?(?: me| us)?|unsuscribe(?: me| us)?",
    r"opt (?:me )?out",
    rf"stop (?:messaging|msging|texting|spamming|contacting)(?: me| us)?{_AGAIN}",
    rf"stop (?:sending )?(?:me |us )?(?:(?:all|any|more|these|your|the|promotional|marketing) )*"
    rf"{_MSG}(?: to (?:me|us))?{_AGAIN}",
    rf"{_DONT} (?:message|msg|text|sms|contact) (?:me|us)(?: here)?{_AGAIN}",
    rf"{_DONT} (?:message|msg|text|sms|contact) (?:again|anymore|any more)",
    rf"{_DONT} send (?:me|us) (?:(?:any|more|these|such|your|promotional|marketing) )*{_MSG}"
    rf"{_AGAIN}",
    rf"{_DONT} send (?:(?:any|more|these|such|promotional|marketing) )+{_MSG}"
    rf"(?: to (?:me|us))?{_AGAIN}",
    r"stop (?:(?:these|the|your|all) )?promotions?",
    r"no more (?:(?:promotional|marketing|such|of these) )?(?:messages|msgs|texts|sms)",
    rf"no more {_MSG}",
    rf"i (?:do not|dont|don't) want (?:to (?:get|receive) )?"
    rf"(?:(?:any|more|these|your|such|promotional|marketing) )*{_MSG}(?: from you)?{_AGAIN}",
    rf"(?:remove|delete|take) (?:me|my number|my contact)(?: off| out)?(?: from| of)? {_LISTS}",
    # Hindi, in both scripts. "Band karo" and "stop karo" alone may be about anything we wrote of.
    rf"{_HI}{_MSG} {_HI}mat {_HI_DO}(?: (?:mujhe|muje|dobara|phir se|aage se))?",
    rf"{_HI}mat {_HI_DO} {_MSG}(?: mujhe| muje)?",
    rf"{_HI}{_THESE}{_MSG} (?:karna |bhejna )?{_HI_END}",
    rf"{_HI_END} {_THESE}{_MSG}(?: karna| bhejna)?",
    rf"(?:mujhe|muje|mereko|hume|hame|koi|aur|ab) "
    rf"(?:(?:koi|koi bhi|aur|ab|aapke|ye|yeh|aise) )*{_MSG} "
    r"(?:nahi|nahin|nhi|nai) (?:chahiye|chahie|chaiye)",
    rf"{_HI_D}{_MSG_D} {_HI_D}मत {_HI_DO_D}(?: (?:मुझे|दोबारा|फिर से|आगे से))?",
    rf"{_HI_D}मत {_HI_DO_D} {_MSG_D}(?: मुझे)?",
    rf"{_HI_D}{_THESE_D}{_MSG_D} (?:करना |भेजना )?{_HI_END_D}",
    rf"{_HI_END_D} {_THESE_D}{_MSG_D}(?: करना| भेजना)?",
    rf"(?:मुझे|हमें|कोई|और|अब) (?:(?:कोई|कोई भी|और|अब|आपके|ये|ऐसे) )*{_MSG_D} "
    r"(?:नहीं|नही) (?:चाहिए|चाहिये)",
    # Marathi, in both scripts.
    rf"{_MR}{_MSG} {_MR}(?:karu|karun|pathvu|pathavu|pathau|pathvun) (?:naka|nako|nakos)",
    rf"{_MR}{_MSG} (?:naka|nako|nakos) (?:karu|pathvu|pathavu|pathau)",
    rf"{_MR}(?:naka|nako|nakos) (?:karu|pathvu|pathavu|pathau) {_MSG}",
    rf"(?:mala|aamhala|amhala) (?:(?:konta|kontahi|kontehi|parat|punha|tumche|he) )*{_MSG} "
    r"(?:nako|nakot|nakoy|nakoyt|nakoyat)",
    rf"{_MR}{_THESE}{_MSG} (?:karne |karna |pathvane |pathavne )?"
    r"(?:band kara|band karun taka|tha+mb(?:va|ava))",
    rf"{_MR_D}{_MSG_D} {_MR_D}(?:करू|करु|पाठवू|पाठवु) (?:नका|नको|नकोस)",
    rf"{_MR_D}{_MSG_D} (?:नका|नको|नकोस) (?:करू|करु|पाठवू|पाठवु)",
    rf"(?:मला|आम्हाला) (?:(?:कोणताही|कोणतेही|परत|पुन्हा|तुमचे|हे) )*{_MSG_D} (?:नको|नकोत|नकोय)",
    rf"{_MR_D}{_THESE_D}{_MSG_D} (?:करणे |पाठवणे |करणं |पाठवणं )?(?:बंद करा|बंद करून टाका|थांबवा)",
    # Gujarati, Bengali, Punjabi, Tamil, Telugu, Kannada: "stop the messages".
    r"(?:મેસેજ|মেসেজ|ਮੈਸੇਜ|மெசேஜ்?|మెసేజ్|ಮೆಸೇಜ್) "
    r"(?:બંધ કરો|বন্ধ করুন|বন্ধ করো|ਬੰਦ ਕਰੋ|நிறுத்து|நிறுத்துங்கள்|ఆపండి|ನಿಲ್ಲಿಸಿ)",
)
_AND: Final = re.compile(r"(?<!\S)(?:and|aur|ani|aani|और|आणि)(?!\S)")


def _spelled(clause: str) -> str:
    return " ".join(_SPELLED.get(word, word) for word in clause.split())


_IN_LETTERS: Final = re.compile(r"s t [o0] p")
_THANK_YOU: Final = re.compile(r"(?<!\S)thank (?:you|u)(?!\S)")


def command(clauses: Sequence[str], *, asked: bool) -> bool:
    """Every part of the message is a plain stop, and nothing else stands in it."""
    if asked:
        return False
    pieces = [
        " ".join(
            word for word in _THANK_YOU.sub(" ", _spelled(clause)).split() if word not in _AROUND
        )
        for clause in clauses
    ]
    said = [piece for piece in pieces if piece]
    if _IN_LETTERS.fullmatch(" ".join(said)):  # "S T O P", "s.t.o.p"
        return True
    return bool(said) and all(
        _COMMAND.fullmatch(piece) is not None
        or all(_COMMAND.fullmatch(half.strip()) is not None for half in _AND.split(piece))
        for piece in said
    )


# ----- the older reading ----------------------------------------------------------------------


def _words(*patterns: str) -> re.Pattern[str]:
    return re.compile(r"(?<!\S)(?:" + "|".join(patterns) + r")(?!\S)")


_POLITE: Final = _set(
    "please pls plz ji yaar sir madam bhai now all it this ab bas sab ye yeh kripya ok okay "
    "mujhe muje mereko hume humko hame mala aamhala again thanks thank you sab kuch kuchh "
    "कृपया अब सब ये यह हे आता जी मुझे हमें मला आम्हाला धन्यवाद प्लीज"
)
_STOP_ALONE: Final = frozenset(
    (
        "stop",
        "stopp",
        "स्टॉप",
        "stop karo",
        "stop kar do",
        "no message",
        "no messages",
        "unsubscribe",
        "opt out",
        "band",
        "band karo",
        "band kar do",
        "band kijiye",
        "band kare",
        "band kariye",
        "band kara",
        "mat bhejo",
        "mat bhejiye",
        "mat bhejna",
        "thambva",
        "बंद",
        "बंद करो",
        "बंद करें",
        "बंद कर दो",
        "बंद कीजिए",
        "बंद कर दीजिए",
        "बंद कर दीजिये",
        "बंद करा",
        "मत भेजो",
        "मत भेजिए",
        "थांबवा",
        "पाठवू नका",
        # Gujarati, Bengali, Punjabi, Tamil, Telugu, Kannada
        "બંધ કરો",
        "বন্ধ করুন",
        "বন্ধ করো",
        "ਬੰਦ ਕਰੋ",
        "நிறுத்து",
        "நிறுத்துங்கள்",
        "ఆపండి",
        "ನಿಲ್ಲಿಸಿ",
    )
)
# These counted also as one sentence of a longer message ("Not interested. Stop.").
_STOP_IN_PART: Final = frozenset(
    words
    for words in _STOP_ALONE
    if words.startswith(("stop", "unsub", "opt", "band ", "बंद ", "थांबवा"))
)
_WRITES: Final = r"(?:message|messages|msg|msgs|mesej|sms|whatsapp)"
_WRITES_D: Final = r"(?:[मम]ैसेज|मेसेज|मॅसेज|मेसेजेस|संदेश|एसएमएस|व्हाट्सएप|व्हाट्सअप)"
_STOP_SAID: Final = _words(
    r"unsubscribe",
    r"(?:said|told|asked|asking|saying)(?: (?:you|u|them|already|to|please))* stop$",
    r"(?:don't|dont|do not|no longer) (?:want|wish)(?: (?:to|get|receive|have|any|more|your|"
    r"these|such|further|promotional|marketing|whatsapp))* (?:messages?|msgs?|sms|texts?)",
    r"(?:disturb|pareshan|tang|spam) (?:mat|na) (?:karo|kare|karein|karna|kijiye|kariye)",
    r"(?:परेशान|डिस्टर्ब|तंग) (?:मत|ना|न) (?:करो|करें|करना|कीजिए|कीजिये)",
    r"त्रास (?:देऊ|देउ) (?:नका|नकोस)",
    r"(?:મેસેજ|মেসেজ|ਮੈਸੇਜ|மெசேஜ்?|మెసేజ్|ಮೆಸೇಜ್)\S* (?:\S+ ){0,3}(?:બંધ કરો|বন্ধ করুন|বন্ধ করো|"
    r"ਬੰਦ ਕਰੋ|நிறுத்து|நிறுத்துங்கள்|ఆపండి|ನಿಲ್ಲಿಸಿ)",
    r"tras (?:deu|deau|dyu) (?:naka|nako|nakos)",
    r"opt (?:me )?out",
    r"leave me alone",
    r"(?:remove|delete) (?:me|my (?:number|name|contact))",
    r"no more (?:messages|msgs|texts|sms|whatsapp)",
    r"(?:don't|dont|do not|never) (?:ever )?(?:message|msg|text|contact|disturb|bother|spam|"
    r"whatsapp|sms)(?: (?:me|us|again|here|anymore|any more).*)?",
    r"(?:don't|dont|do not|never) (?:ever )?send (?:\S+ ){0,5}(?:messages?|msgs?|sms|texts?|"
    r"anything|whatsapps?)",
    rf"{_WRITES} (?:\S+ ){{0,2}}(?:mat|nahi|nhi|nahin|na)(?: (?:karo|kare|karein|karna|kijiye|"
    r"kariye|bhejo|bheje|bhejna|bhejiye|bhejiyega))",
    rf"{_WRITES} (?:mat|nahi chahiye|nhi chahiye|nahin chahiye)",
    rf"(?:mat|na) (?:bhejo|bhejna|bhejiye|karo) (?:\S+ )?{_WRITES}",
    rf"{_WRITES} (?:\S+ ){{0,3}}band (?:kar|karo|kare|karein|karna|kijiye|kariye|kara)",
    rf"band (?:karo|kare|karein|kijiye|kariye|kara|kar do) (?:\S+ ){{0,2}}{_WRITES}",
    rf"बंद (?:करो|करें|कीजिए|कीजिये|करा|कर दो) (?:\S+ ){{0,2}}{_WRITES_D}",
    rf"{_WRITES} (?:\S+ ){{0,2}}(?:naka|nako|nakos|thambva|thambava)",
    rf"{_WRITES_D} (?:\S+ ){{0,2}}(?:मत|ना|न|नहीं) (?:भेजो|भेजिए|भेजिये|भेजना|भेजें|करो|करें|"
    r"कीजिए|कीजिये|करना)",
    rf"मत (?:भेजो|भेजिए|भेजिये|भेजना|भेजें) (?:\S+ )?{_WRITES_D}",
    rf"{_WRITES_D} (?:\S+ ){{0,3}}बंद (?:कर|करो|करें|करना|कीजिए|कीजिये|करा)",
    rf"{_WRITES_D} (?:\S+ ){{0,2}}(?:नका|नको|नकोस|नये|थांबवा|नहीं चाहिए)",
)
_STOP_DOING: Final = _words(
    r"stop (?:\S+ ){0,2}(?:messaging|messages|message|msgs?|msging|texting|texts|sending|sms|"
    r"spam|spamming|contacting|disturbing|bothering|whatsapp|promotions?|promotional|marketing)"
)
# "Why do you never message me": they miss our messages.
_MISSES_US: Final = re.compile(
    r"(?:(?<!\S)why(?!\S).*|(?<!\S)(?:you|i|we) )(?:don't|dont|do not|never|do you never)"
    r"(?! (?:want|wish))(?!\S)"
)
_NO_MORE: Final = _words(r"again|anymore|any more|ever")
_ABOUT_STOPPING: Final = _set("why when did have has don't dont not never didn't")


def _bare(clause: str) -> str:
    return " ".join(word for word in clause.split() if word not in _POLITE)


# ----- clear, and no command ------------------------------------------------------------------

# "I will block you", "I have reported you": nobody means these any other way.
_THREATENS: Final = _words(
    r"block(?:ing|ed)? (?:you|u|(?:your|ur|this|these) (?:number|contact|chat|account|no)s?)"
    r"(?! (?:\d|of|for (?:me|us|my)))",
    r"report(?:ing|ed)? (?:you|u|(?:your|ur|this) (?:number|contact|chat|account))(?! (?:the|about|"
    r"on|when|by|at|of|to (?!trai)|(?:have |had |just |all )?(?:made|make|sent|send|gave|give|"
    r"given|shared?|promised|prepared|wrote|said|mentioned|showed|uploaded|forwarded|did|got|need|want|"
    r"asked)))",
    r"(?:report|mark)(?:ing|ed)?(?: (?:you|u|this|it|your number))?(?: as)? spam",
)
# "Your mail is marked as spam": what became of a letter.
_IN_SPAM: Final = _words(
    r"(?:e?mails?|otp|link|quotation|it) (?:\S+ ){0,2}(?:is|was|got|gets|are|were|been) (?:\S+ )?"
    r"(?:marked|reported)",
)
# Off the list, or neither a call nor a message: a wish to us, when they ask for nothing else
# (``_WANTED``) and mean more than an hour or a day (``_LIMIT``).
_WISHES: Final = _words(
    r"(?:get|take|strike|drop|exclude) (?:me|us|my (?:number|name|contact)) (?:off|out|from)"
    r"(?: of| from)? (?:(?:your|this|the|ur) )?(?:(?:broadcast|whatsapp|contact|mailing|marketing|"
    r"calling|message) )?(?:lists?|broadcasts?|database)(?! (?:of|for) (?!messages|broadcasts))",
    r"(?:do not|dont|don't|never) add (?:me|us|my number) (?:to|in|on) (?:your|this|any) "
    r"(?:(?:broadcast|whatsapp|contact|mailing|marketing) )?(?:lists?|broadcasts?|groups?)",
    r"lose my number",
    r"(?:stop|cease|end) all (?:communications?|contact)"
    r"(?! with (?!(?:me|us|my number|this number)(?!\S)))",
    r"(?:do not|dont|don't|never) (?:call|phone|ring) (?:or|and|nor) (?:message|msg|text|"
    r"whatsapp)(?: (?:me|us|again|here|anymore))?"
    r"(?! (?:him|her|them|his|the|my (?!number|phone|mobile)|our (?!number)))",
    r"(?:no|na|mat) (?:calls?|phone)(?: (?:karo|kare|karein|karna))? (?:(?:and|or|aur|ya) )?"
    r"(?:no|na|mat) (?:messages?|msgs?|texts?)",
    r"(?:na|ना|न) (?:कॉल|फोन|फ़ोन)(?: (?:करो|करें|करना))? (?:और )?(?:na|ना|न) "
    r"(?:मैसेज|मेसेज|संदेश)",
    r"(?:(?:my|this|mera|maza|majha|mere) (?:number|no)|i am|we are|i'm) (?:(?:is|on|in|under|"
    r"me|par|pe|hai) )*(?:dnd|do not disturb)(?: list)?",
    r"(?:मेरा|मेरे|माझा) (?:नंबर|नम्बर) (?:\S+ )?(?:डीएनडी|dnd)",
)
_WRITE_US: Final = r"(?:message|msg|text|whatsapp|reply|respond|send|resend|call|write|use|add)"
# "Please message on WhatsApp", "message me directly", "will reply later": they go on with us.
_WANTED: Final = re.compile(
    r"(?<!\S)(?:please|pls|plz|kindly|you can|u can|so|just|then|only|but|and) "
    r"(?!(?:do|don't|dont|not|never|stop|no|na|mat|i|i'll|we|if|you|u|they|your) )(?:\S+ )?"
    rf"{_WRITE_US}(?!\S)"
    rf"|^{_WRITE_US}(?: (?!(?:\S+ )*(?:again|more|another|once|and i|or i|mat|na|nahi|"
    r"nako|naka|मत|नहीं|नको|नका)(?!\S))|$)"
    r"|(?<!\S)(?:will|i'll|shall) (?:reply|respond|revert|get back)(?!\S)"
    r"|(?<!\S)(?<!na )(?<!mat )(?<!no )(?:whatsapp|message|msg|call|phone|reply|व्हाट्सएप|मैसेज|"
    r"मेसेज|कॉल|फोन) (?:pe |par |var |la |पर |वर )?(?:karo|kare|karein|kijiye|kariye|kar do|"
    r"kar sakte|kara|bhejo|bhej do|pathva|करो|करें|कीजिए|कर दो|करा|भेजो|पाठवा)"
    r"(?! (?:mat|na|nahi|nako|naka|मत|नहीं|नको|नका)(?!\S))(?!\S)"
)
# "After 9 pm", "on Sunday", "till 5": for an hour or a day only.
_LIMIT: Final = _words(
    r"till|until|during|tomorrow|night|weekends?|"
    r"(?:mon|tues|wednes|thurs|fri|satur|sun)days?|office hours|"
    r"(?:after|before|between|at) \d\S*|\d{1,2}(?::\d\d)? ?(?:am|pm|baje|"
    r"vajta|बजे|वाजता)|later|lunch|meeting|raat|ratri|kal(?! (?:se|ke baad))|udya|"
    r"रात|रात्री|कल(?! (?:से|के बाद))|उद्या|रविवारी",
)
# "Don't call or message me today" is for today. "Get me off this list today" says by when: that
# is no end of it.
_ONLY_TODAY: Final = _words(
    r"tonight|(?<!after )(?<!from )today(?! onwards)|(?:aaj|abhi)(?! (?:se|ke baad))|"
    r"aata(?! pasun)|(?:आज|अभी)(?! (?:से|के बाद))|आत्ता",
)
_NOT_NOW: Final = re.compile(r"(?:do not|dont|don't|never|no|na|mat|ना|न) (?!add )")
# "I got no call, no message from your team": they miss us.
_MISSING: Final = _words(
    r"got|get|getting|received?|had|have|there (?:is|was)|still|yet|since|waiting|aaya|aala|mila"
)
_TOLD: Final = _words(r"told|said|asked|bola|kaha|sangitla")
_FOR_GOOD: Final = _words(r"never|again|anymore|any more|ever|kabhi|dobara")


def _wishes(parts: Sequence[str]) -> bool:
    """One of ``_WISHES``, and nothing in the message that asks us to go on."""
    for at, part in enumerate(parts):
        said = _WISHES.search(part)
        if said is None:
            continue
        before, behind = part[: said.start()].strip(), part[said.end() :].strip()
        others = [before, behind, *parts[:at], *parts[at + 1 :]]
        if any(map(_WANTED.search, others)) or _MISSING.search(before):
            continue
        whole = _TOLD.search(before) or _FOR_GOOD.search(part)
        ends = (_LIMIT, _ONLY_TODAY) if _NOT_NOW.match(said.group(0)) else (_LIMIT,)
        if not whole and any(end.search(side) for end in ends for side in (before, behind)):
            continue
        return True
    return False


_REMOVE: Final = re.compile(
    r"^(?:not interested|wrong number|galat number)(?: (?:please|pls|plz|kindly|so|and))* "
    r"remove(?: (?:me|it|my number))?(?: (?:please|pls|plz))?$"
)
_OR_ELSE: Final = re.compile(
    r"^(?:please |pls |plz )?stop(?: (?:it|this|now))? (?:or|otherwise|warna|varna|nahi to|"
    r"nahitar|else)(?!\S)"
    # "Stop it or I will be late" is said to somebody else.
    r"(?! (?:i|we)(?:'ll| will| shall)? (?:be|get|reach|miss|lose|fall)(?!\S)"
    r"(?!.*(?:complain|report|block|polic|legal|court|trai)))"
)
# "TRAI ka report bhejo": a paper they ask for.
_ITS_PAPER: Final = _words(
    r"trai (?:ka |ki |cha |chi )?(?:report|certificate|registration)(?: (?:bhejo|bhej|bhejna|send|"
    r"share|dikhao|dikha|do|dena|dya|pathva|chahiye|pahije|hai|ahe|aahe))",
    r"(?:send|share|show)(?: (?:me|us|the|your|ur))* trai (?:report|certificate|registration)",
)
_TRAI: Final = _words(r"trai(?:kade|la|ko)?|ट्राई|ट्राय\S*")
_COMPLAINS: Final = _words(
    r"complain\w*|complaints?|report\w*|shikayat|takrar\w*|शिकायत|तक्रार\S*|कंप्लेंट|कम्प्लेंट|रिपोर्ट"
)
# "Block kar dunga", "report karto", "ब्लॉक करीन": what the one who writes will do, or did.
_WILL: Final = (
    r"(?:kar (?:dunga|doonga|dungi|doongi|denge|du|dun|doon|deta|deti|dete|raha|rahi|rahe|diya|"
    r"lunga|lungi|dein|den|dein|det|deto|dete|deil|deen|takto|takin|taken|takel)|"
    r"karunga|karungi|karoonga|karenge|kar(?:to|te|toy|en|in|een|iin|nar|u)|kel[aei]y?|"
    r"kar(?:un|oon) (?:takto|takin|taken|deto|dein)|"
    r"कर (?:दूंगा|दूँगा|दूंगी|दूँगी|देंगे|दूं|दूँ|देता|देती|रहा|रही|रहे|दिया)|करूंगा|करूँगा|करूंगी|करेंगे|"
    r"करतो|करते|करतोय|करेन|करीन|करणार|करू|केला|केले|केलं|करून (?:टाकतो|टाकेन|टाकीन))"
)
_BLOCKS: Final = _words(rf"(?:block|blok|ब्लॉक|ब्लाॅक) {_WILL}")
_REPORTS: Final = _words(
    rf"(?:report|complaint|complain|shikayat|takrar|spam|रिपोर्ट|शिकायत|तक्रार|कंप्लेंट|स्पैम|स्पॅम) "
    rf"{_WILL}"
)
# With such a word beside it that is the chat's end; with any other one it may be a flat they
# block, or a report they write.
_BESIDE_IT: Final = _AROUND | _set(
    "main mai mein hum mi me aamhi amhi i tumhe tumko tujhe tumhala tula aapko apko aap ko aapka "
    "aapke apka apna apne tumhara tumcha tera ye yeh yah he ha hya is isko ise this it number no "
    "nambar numbar contact to toh tar agar jar phir fir ab aata abhi lagech turant direct seedha "
    "sidha ek baar bar aur warna varna nahitar nahi otherwise or message messages msg msgs mesej "
    "bheja bheje bhejoge bhejenge kiya kiye aaya aaye aayega aya aye karoge kela kelat kelas ala "
    "aala alaa aale pathavla pathavlat dobara again punha parat hi bhi hai hu hoon hun ahe aahe na "
    "spam trai dnd stop roz itne mhanun "
    "मैं मी हम आम्ही तुम्हें तुमको तुम्हाला तुला आपको आप को आपका तुमचा ये यह हे हा इस इसको नंबर नम्बर तो तर "
    "अगर जर फिर अब आता अभी लगेच सीधे और वरना नाहीतर नहीं मैसेज मेसेज मॅसेज संदेश भेजा किया आया आए आला "
    "आले केला केलात पाठवला दोबारा पुन्हा परत है हूं हूँ आहे भी ही स्पैम स्पॅम"
)
_ABOUT_US: Final = _set(
    "number no nambar numbar message messages msg msgs mesej spam trai नंबर नम्बर मैसेज मेसेज मॅसेज "
    "संदेश स्पैम स्पॅम ट्राई"
)
# "Mera number list se hata do", "maza number kadhun taka", and nothing else in the message.
_OUT: Final = _words(
    r"(?:hata|nikal|remove|delete) (?:do|dijiye|dena|dein|de|karo|kare|kijiye|kar do|kar dijiye|"
    r"kara)|hata(?:o|iye|yein)|nikal(?:o|iye)|hatva|hatwa|kadh(?:a|un taka|un takaa)|kaadha|"
    r"(?:हटा|निकाल|डिलीट|रिमूव) (?:दो|दीजिए|दीजिये|दें|करो|करें|कर दो|करा)|हटाओ|हटाइए|हटाइये|निकालो|"
    r"हटवा|काढा|काढून टाका"
)
_LISTED: Final = _set(
    "mera mere meri maza majha maze majhe mujhe mala mujhko me mein my us is iss this ya hya ye "
    "yeh apni apne aapki aapke apki tumhari tumhare tumchya aaplya tumcha number no nambar naam "
    "nam nav naav list lists broadcast whatsapp database yadi yaditun se madhun madhle abhi ab "
    "aata jaldi turant lagech bhi wrong galat hai ahe aahe group "
    "मेरा मेरे माझा माझे मुझे मला इस या ये अपनी अपने आपकी आपके तुमच्या आपल्या नंबर नम्बर नाम नाव लिस्ट यादी "
    "यादीतून लिस्टमधून से मधून अभी अब आता लगेच है आहे ग्रुप"
)
_MINE: Final = _set("mera mere meri maza majha maze majhe mujhe mala mujhko मेरा मेरे माझा माझे मुझे मला")
_WHERE: Final = _set(
    "number no nambar naam nam nav naav list lists yaditun yadi नंबर नम्बर नाम नाव लिस्ट यादीतून "
    "लिस्टमधून यादी"
)
# Not theirs, or no threat: "don't block my number", "customers say they will block you".
_NOT_THIS: Final = _words(
    r"(?:do not|dont|don't|won't|wont|will not|never|not going to|didn't|did not|unblock|why|if|"
    r"nahi|nhi|nahin|नहीं|नाही) (?:\S+ ){0,3}(?:block\w*|report\w*|mark\w*|ब्लॉक|रिपोर्ट)",
    r"(?:block\w*|report\w*|ब्लॉक|रिपोर्ट) (?:mat|nahi|nhi|nahin|nako|naka|na|नहीं|नाही|मत|नका)",
    r"mistake|accident\w*|galti|chukun|गलती|चुकून|customers?|clients?|leads?|buyers?|"
    r"grahak|girhaik|people|log|lok|they|he|she|competitors?|staff|ग्राहक|लोग|लोक|कस्टमर",
)


def clearly(clauses: Sequence[str], *, asked: bool) -> bool:
    """They end it in words that are no command: they block or report us, want to be off the list,
    or neither a call nor a message."""
    parts = [_spelled(part) for part in clauses]
    whole = " ".join(parts)
    if asked or _NOT_THIS.search(whole):
        return False
    if any(_THREATENS.search(part) for part in parts) and not _IN_SPAM.search(whole):
        return True
    if _wishes(parts) or any(ends.search(whole) for ends in (_OR_ELSE, _REMOVE)):
        return True
    to_trai = _TRAI.search(whole) and not _ITS_PAPER.search(whole)
    if short_for_it(clauses) or (to_trai and _COMPLAINS.search(whole)):
        return True
    for part in parts:
        for threat in (_BLOCKS, _REPORTS):
            said = threat.search(part)
            if said is None:
                continue
            rest = set(f"{part[: said.start()]} {part[said.end() :]}".split())
            beside = threat is _BLOCKS or bool(_ABOUT_US & set(whole.split()))
            if rest <= _BESIDE_IT and beside:
                return True
    if _OUT.search(whole) is None:
        return False
    named = set(_OUT.sub(" ", whole).split()) - _AROUND
    return named <= _LISTED and bool(named & _MINE) and bool(named & _WHERE)


def short_for_it(clauses: Sequence[str]) -> bool:
    """ "DND", and nothing else: "do not disturb", or the setting of a phone."""
    said = " ".join(clauses).split()
    named = {"dnd", "डीएनडी"}
    return bool(named & set(said)) and all(word in named or word in _AROUND for word in said)


def spoke_of_it(clauses: Sequence[str], *, asked: bool) -> bool:
    """The message, or a part of it, sounds like no more messages by the older word list."""
    parts = [_spelled(part) for part in clauses]
    whole = _bare(" ".join(parts))
    if whole in _STOP_ALONE and not (asked and whole not in ("stop", "unsubscribe")):
        return True
    for part in parts:
        if not asked and _bare(part) in _STOP_IN_PART:
            return True
        if _STOP_SAID.search(part) and (not _MISSES_US.search(part) or _NO_MORE.search(part)):
            return True
        doing = _STOP_DOING.search(part)
        if doing and not _ABOUT_STOPPING & set(part[: doing.start()].split()):
            return True
    return clearly(clauses, asked=asked)
