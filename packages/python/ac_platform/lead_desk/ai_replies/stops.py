"""How somebody asks for no more messages, read from the shape of the sentence.

People rarely write STOP. They write "is number pe kuch mat bhejo", "mala punha ping karu naka"
or "take me off your list", in two scripts and in every spelling. So no list of sentences stands
here: each word gets its part (a no, a message, to send, to halt, to remove, again, me), whatever
the language, and a few shapes made of those parts are a stop:

- a no to writing, sending or bothering ("don't text me", "msg nako", "मैसेज मत करो");
- halt with messages ("message bhejna band karo", "stop writing to me");
- wanting none ("mujhe koi message nahi chahiye", "no more messages");
- take me out ("list se naam hata do", "lose my number"), leave me alone, or "I will block you".

It is no stop when it is about somebody else ("customers say don't message me"), one thing or one
hour only ("photo mat bhejo", "abhi call mat karna"), a no to stopping ("don't stop"), or when
they ask for something to be written instead ("pdf nako, ithe sanga"). "Don't message, call me" is
its own answer (``call_only``): no more messages, and a person calls (or mails, if they say so).

What these shapes don't know is left to the model, which may say the same (``prompt``).
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Sequence
from typing import Final, Literal

Asked = Literal["stop", "call_only"]


def _set(words: str) -> frozenset[str]:
    return frozenset(words.split())


# ----- the words, each with its part ---------------------------------------------------------

_PARTS: Final[dict[str, str]] = {
    # A no to doing it.
    "no": r"""
        mat mt matt naka+ nka nakka nako+ nakos nakot nko naye nye dont donot don't never मत नका
        नको नकोस नकोत नये
    """,
    # Counts only right before a verb.
    "weak": r"""
        na naa ना न
    """,
    # A plain no: "message nahi chahiye", and also "message nahi aaya".
    "not": r"""
        nahi+ nhi nahin nai nahiye not no नहीं नही नाही नाहीये नाहीत नकोय
    """,
    "note": r"""
        m[aeiou]*s+[aeiou]*g+[aeiou]*s? m[aeiou]*s+[aeiou]*ge?ing mes+[ae]?j(?:es)? me?sg?s
        msging communications? correspondence sandesh\w* sms smses text texts texting txt txts
        ping pings pinging forwards whats?app?s? watsapp? vatsapp? wp मै?सेज\S* मॅसेज\S*
        मेसेज\S* मेसेजेस संदेश\S* एसएमएस व्ह[ाॉ]\S*प\S* व्हाट्सए?प व्हॉट्सअ?ॅ?प व्हाट्सअप पिंग
    """,
    "promo": r"""
        promotions? promotional marketing ads advertisements? advertis\w* offers? notifications?
        reminders? ऑफर\S* जाहिरात\S* विज्ञापन\S* प्रमोशन\S* नोटिफिकेशन\S* रिमाइंडर\S*
        रिमाईंडर\S*
    """,
    "mail": r"""
        e?mails? ईमेल मेल
    """,
    "call": r"""
        calls? calling cal col phones? phoning fone? fon ring ringing कॉल\S* काॅल\S* फोन\S*
        फ़ोन\S*
    """,
    "contact": r"""
        contact\w* kontact sampark reach approach follow followups? संपर्क सम्पर्क कॉन्टॅक्ट
    """,
    "send": r"""
        send sending sent snd forward forwarding bhe?j\w* bheg\w* pa+th?a?[vw]\w* भेज\S* पाठव\S*
        पाठ[ूव]\S*
    """,
    "write": r"""
        write writing typing टाकू taku likh\w* lih\w* लिख\S* लिह\S*
    """,
    "bother": r"""
        disturb\w* dist[ur]+b bother\w* spam\w* irritat\w* haras+\w* annoy\w* pester\w*
        pare?sh?a+n preshan tang tras traas satav\w* sata\w* dimag bore परेशान तंग डिस्टर्ब
        त्रास सताव\S* सता\S* स्पैम स्पॅम
    """,
    "halt": r"""
        stop stp stopp sto?ps stpo cease quit discontinue band bnd bandh bund tha+mb
        tha+mb[vw]?a tha+mba?[vw]\w{1,3} rok roko rokiye rokna बंद बन्द थांब थांबा थांबवा थांबव\S*
        रोक रोको रोकना
        रोकिए रोकिये स्टॉप स्टोप
    """,
    "out": r"""
        remove removing rmv remov delete dlt erase exclude hata\w* hatva\w* uda\w* nika+l\w*
        ka+dh\w* ka+d(?:a|un) हटा\S* हटव\S* निकाल\S* काढ\S* डिलीट डिलिट रिमूव\S*
    """,
    "list": r"""
        number numbr nmbr no\.? num mobile broadcast name naam nam nav na+v contact list
        database data yadi\w* group नंबर नम्बर नाम नाव यादी\S* लिस्ट\S* डेटाबेस नांव
    """,
    "me": r"""
        me my mine myself us our mujhe muje mujhko mereko mera meri mere hame hume humko hamara
        mala mla maza majha mazha majhe maze majhi mazi ma[jz]h?ya\w* aamhala amhala amala i
        मुझे मुझको मेरा मेरी मेरे हमें हमको मला माझा माझे माझी माझं माझ्या\S* आम्हाला मुझसे
        माझ्याशी mujhse mazyashi
    """,
    "again": r"""
        again agn anymore any ever further furthermore phir fir dobara dubara dobaara doobara
        punha punaha parat pudhe yapudhe ya?pudhe aage kabhi kadhi kadhich kadhihi aur ankhi
        ajun roj roz bas bus baar daily more repeatedly पुन्हा परत फिर दोबारा दुबारा आगे यापुढे
        पुढे कभी कधी कधीही कधीच और अजून आणखी रोज बस बार
    """,
    "any": r"""
        anything everything nothing stuff this these it all such kuch kuchh kuchbhi kahi kahich
        kahihi sab sagla sagle sagl\w* ye yeh he कुछ काही काहीही काहीच सब सगळं सगळे ये यह हे
    """,
    # To do it, asked of us.
    "do": r"""
        do kar kr karo+ kro+ kare+ karein karen karna krna kariye kijiye kijie kijiyega kara kra
        karu kru karo?o karva karwa dena de do+ dijiye dya dyu deu deau deo jau jaun jao karat
        det rahu raha rahe lo maar lena taka tak करो करें करना करिए करिये कीजिए कीजिये करा करू
        करु कर करे दो दीजिए दीजिये देना दे द्या देऊ देउ जाऊ टाका टाक करत करवा
    """,
    "want": r"""
        want wants wish receive recieve need require like interested chahi?ye chaiye chahiyee?
        chahta chahte chahti pa+h[ei]je ha[vw]a ha[vw]i ha[vw]et zarurat jarurat zaroorat
        jaroorat jarurt garaj चाहिए चाहिये पाहिजे पाहिजेत हवे हवा हवेत हवं जरूरत गरज ज़रूरत
    """,
    "block": r"""
        blo+c?k blocking report reporting blacklist ब्लॉक ब्लाॅक रिपोर्ट
    """,
    # What it is only about: one thing, one tongue, one hour. Then it is no stop.
    "only": r"""
        photos? pics? images? pdfs? videos? brochures? links? catalog\w* audios? voice location
        quotation files? docs? documents? otp hindi english marathi gujarati lamb[aei] long
        lengthy same itn[aei] evdh[aei] yevdh[aei] late night raat ratri ratr[ie] subah morning
        sakali dopahar dupari evening baje vajta\w* am pm sunday weekend office app system
        software feature settings? button crm while during before after until till फोटो पीडीएफ
        व्हिडि?ओ वीडियो ब्रोशर लिंक हिंदी हिंदीत मराठी इंग्लिश इंग्रजी लंबा लंबे लांब रात रात्री
        सुबह सकाळी दुपारी दोपहर बजे वाजता रविवारी एवढा एवढे इतना इतने
    """,
    # For now only, so no stop either.
    "now": r"""
        now abhi aaj today tonight aatta atta sadhya filhal kal udya tomorrow अभी आज आत्ता सध्या
        फिलहाल कल उद्या
    """,
    # Somebody else than the one who writes.
    "they": r"""
        customers? clients? leads? buyers? grah?ak grahk girha+ik girhaik giraik party dealers?
        salesm[ae]n salespe\w+ sellers? staff kirayedar\w* kamgar\w* workers? employees?
        telecallers? team agency vendor she they them him wo woh usne unhone log loka? people
        patients? students? parents? competitors? boss manager wife ग्राहक\S* गिऱ्हाईक\S*
        गिर्\S* क्लायंट\S* क्लाइंट\S* कस्टमर\S* लीड\S* स्टाफ\S* टीम\S* लोक\S* लोग वो वह उसने
        कामगार\S* सेल्समन\S* सेल्समैन\S* डीलर\S* पेशंट\S* मुलं मुले
    """,
    "say": r"""
        says? said saying tells? told asks? bolt[aei]\w* bolat\w* bola bole boli kaht[aei]
        keht[aei] kaha mhant\w* mhanal\w* mhnt\w* likht[aei] sangaych\w* sangitl\w* reply
        सांगित\S* बोलत\S* बोलते बोलता बोला बोले कहत\S* कहा कहते म्हणत\S* म्हणाल\S*
    """,
    # A no beside one of these is no no to writing: "bhulna mat", "don't hesitate to call".
    "forget": r"""
        bhul\w* bhool\w* vis[ar]+\w* forget hesitate miss worry mind भूल\S* विसर\S* चुक\S*
    """,
    # What was or is, not what is asked.
    "past": r"""
        kiya kiye ki kela keli kele kelay kelela di diya diye chuk[aei] gay[aei] ho hua hui
        hot[aei] hoti kart[aeio] det[aeio] detat kartoy tha thi jh?al[aei]y? zh?al[aei]y? karwaya
        karvaya aaya aya ayi aayi aye aala ala aale ale aali mila mile mili milala milale did
        was were got get received किया किए की केला केली केले केलं दिया दी दिए चुका गया गई गयी गए गये हुआ
        हुए हुई होता होते करते करता करतो देते देता देतो झाला झाले झालं झालय झालंय झालाय झालेत झालेय झाली
        आया आए आला आले आलं मिला मिळाला
        मिळाले मिळालं था थे
    """,
    "you": r"""
        you u your tumch[aeiy]\w* apn[aei] aapl[aei] aap aapki aapka aapke aaplog tum tumhi
        tumhari tumhala aapan आप\S* अपन\S* तुम\S*
    """,
    "why": r"""
        why kyu kyun kyo kyon ka+ kashala when how kaise kasa kase क्यों क्यूं का कशाला कैसे कसे
    """,
    "tell": r"""
        sang(?!aych|itl)\w* batao bata bataiye bolo bola tell explain सांग(?!ित|ायच)\S* बताओ
        बताइए बता बोला बोलो
    """,
    # To come over, or that we do.
    "visit": r"""
        drop aake aakar yeu?n bhet\w* ghanti आकर आके येऊन भेट\S*
    """,
    "just": r"""
        only just directly direct instead rather sirf seedh?a sidha fakt phakt better please pls
        plz सिर्फ सीधा सीधे फक्त थेट कृपया
    """,
    # Says nothing here.
    "small": r"""
        to a an the on in at from with by of and for is pe par se ko ka la var var[ti] cha chi
        che mein koi bhi konta\w* hi hai hain aahe ahe ab abse aata ata sir madam mam bhai bhau
        yaar yar ji dear kindly krupaya kripaya kripya ok okay
        thanks thank am are will would so very
        na re ho ithe idhar yahan yaha yavar madhun madun tumhi aahet ahet naka enough sorry
        hello इस इसे पर पे से को में कोई भी है हैं अब आता या यावर वर ला मधून मधुन इथे यहां यहाँ
        जी भाई सर मैडम मॅडम हो आहे आहेत रे कृपया प्लीज
    """,
}
_OF: Final = {part: re.compile("|".join(words.split())) for part, words in _PARTS.items()}
# Spellings that stand for two words, or for one of ours.
_WRITTEN: Final[tuple[tuple[re.Pattern[str], str], ...]] = tuple(
    (re.compile(rf"(?<!\S)(?:{was})(?!\S)"), now)
    for was, now in (
        (r"do not|do nt|don t|dnt|don't|dont|donot|didn't even", "dont"),
        (r"kardo|krdo|kardijiye|kar ?dena|kardena", "kar do"),
        (r"any more", "anymore"),
        (r"(?<=my )no|(?<=mera )no|(?<=maza )no|(?<=majha )no|(?<=this )no", "number"),
        (r"aaj ke ba+d|aaj se|aajpasun|aaj pasun|आज के बाद|आज से|आजपासून", "punha"),
        (
            r"he(?= (?:says?|said|told|asks?|asked|wants?)(?!\S))",
            "they",
        ),  # "he" is Marathi's "these"
        (r"calls?ing", "calling"),
        (r"hatado", "hata do"),
        (r"follow ups?", "followup"),
        # Mumbai's Hindi: "mereko kuch nai mangta"
        (r"(?:nai|nahi|nhi|nako|नई|नहीं|नको) (?:mang?ta|maangta|मंगता|मांगता|माँगता)", "nahi chahiye"),
        (r"whats app", "whatsapp"),
        (r"un ?subs?c?r?[iy]?b?e?\w*|unsub\w*|opt ?out|opt me out", "unsubscribe"),
    )
)
_CUTS: Final = re.compile(
    r"(?<!\S)(?:and|but|or else|otherwise|lekin|magar|warna|varna|nahi to|nahitar|because|coz|"
    r"लेकिन|मगर|वरना|नहीं तो|नाहीतर|आणि|पण)(?!\S)"
)

# ----- what needs no shape: whole messages, and fixed ways of saying it -----------------------

_FILLERS: Final = _set(
    "please pls plz ji yaar yar sir madam mam bhai bhau now all it this ab bas sab ye yeh kripya "
    "ok okay mujhe muje mereko hume humko hame mala aamhala again thanks thank you sab kuch kuchh "
    "he aata na re just kindly bro right immediately everything "
    "कृपया अब सब ये यह हे आता जी मुझे हमें मला आम्हाला धन्यवाद प्लीज बस"
)
_ALONE: Final = frozenset(
    (
        "stop",
        "स्टॉप",
        "stop kar do",
        "stop karo",
        "no message",
        "no messages",
        "unsubscribe",
        "remove",
        "band",
        "बंद",
        "mat bhejo",
        "mat bhejiye",
        "mat bhejna",
        "मत भेजो",
        "मत भेजिए",
        "पाठवू नका",
        "थांबवा",
        "थांबा",
        "thambva",
        "thamba",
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
_HALT_DO: Final = re.compile(
    r"(?:band|bnd|bandh|bund|bas|bus|stop|बंद|बन्द|बस|स्टॉप) (?:"
    r"karo+|kro+|kar ?do|kr do|kijiye|kariye|kare|karein|kara|kra|kar|karna|kar dijiye|"
    r"करो|करें|कर दो|कीजिए|कीजिये|करा|करिए|कर दीजिए|कर दीजिये|करना)"
)
_HOW_OFTEN: Final = re.compile(
    r"(?<!\S)(?:how (?:many times|often)|kitn[ei] ba+r|kiti (?:vela|wela|da)|कितनी बार|कितने बार|"
    r"किती (?:वेळा|वेळेस|दा))(?!\S)"
)
_LEAVE: Final = r"(?:chh?od|chor|sod|छोड|सोड)\S*"
_CHASE: Final = r"(?:pe+chh?a|pi+chh?a|pathlag|पीछा|पिच्छा|पाठलाग)"
_SAID: Final = re.compile(
    r"(?<!\S)(?:unsubscribe"
    r"|(?:said|told|asked|asking|saying|say)"
    r"(?: (?:you|u|already|to|please|many|times|twice|again))* stop$"
    r"|(?:want|wish|like) to be (?:removed|deleted|unlisted|taken off)"
    r"|leave me(?: \S+)? alone|leave us alone|get lost|go away|lose (?:my|this) (?:number|contact)"
    rf"|(?:ake?la|akele|ekt[ae]|अकेला|अकेले|एकट[ाे]) {_LEAVE}"
    rf"|{_CHASE} (?:\S+ )?(?:{_LEAVE}|nako|naka|नका)"
    rf"|{_LEAVE} (?:\S+ )?{_CHASE}"
    r"|^(?:just |please |pls )?(?:stop|quit|cut) (?:it|this|that)(?: out| now| please| all)?$"
    r"|(?:મેસેજ|মেসেজ|ਮੈਸੇਜ|மெசேஜ்?|మెసేజ్|ಮೆಸೇಜ್)\S* (?:\S+ ){0,3}(?:બંધ કરો|বন্ধ করুন|বন্ধ করো"
    r"|ਬੰਦ ਕਰੋ|நிறுத்து|நிறுத்துங்கள்|ఆపండి|ನಿಲ್ಲಿಸಿ)"
    r")(?!\S)"
)
_FIRST_PERSON: Final = re.compile(
    r"(?<!\S)(?:will|going|have to|ll|i'll|du?ng[ai]|denge|karu?ng[ai]|karenge|karin|kari+n|karen|"
    r"karu|karto|karte|karel|kar du|karava|lagel|padega|"
    r"दूंगा|दूँगा|दूंगी|देंगे|करूंगा|करूँगा|करेंगे|करीन|करेन|करतो|करते|करू|करावं|लागेल|पडेगा)(?!\S)"
)

_TO_ME: Final = _set(
    "me us mujhe muje mujhko mereko hame hume humko mala mla amhala aamhala मुझे मुझको हमें हमको "
    "मला आम्हाला"
)
_WE: Final = _set("i we they had")
_MAY: Final = _set("how can could may")
_WE_DO: Final = _set("had hum main mai mi amhi aamhi मैं हम मी आम्ही")
_IS: Final = _set("hai h hain ahe aahe ahet aahet है हैं आहे आहेत")
_WHAT: Final = _set("what which kya kay kon kaun क्या काय")

Words = list[tuple[str, frozenset[str]]]


def _read(clause: str) -> Words:
    said = re.sub(r"([a-z])\1{2,}", r"\1", clause)
    for was, now in _WRITTEN:
        said = was.sub(now, said)
    return [
        (word, frozenset(part for part, known in _OF.items() if known.fullmatch(word)))
        for word in said.split()
    ]


def _has(words: Words, *parts: str) -> bool:
    return any(have.intersection(parts) for _, have in words)


_MESSAGE: Final = ("note", "mail", "promo", "contact")
_REACH: Final = (*_MESSAGE, "send", "write", "bother")


_NOT_TO: Final = re.compile(r"kar(?:na|o|e|ein|u)|bhej(?:na|o|e|iye)|करना|करो|करें|भेजना|भेजो|भेजें")


def _forbids(words: Words) -> list[int]:
    """Where a no stands to a verb of reaching us: "mat" and "naka" beside it, "don't" before."""
    found = []
    for at, (word, have) in enumerate(words):
        near = words[max(at - 1, 0) : at] + words[at + 1 : at + 2]
        if any("forget" in beside for _, beside in words[max(at - 2, 0) : at + 3]):
            continue
        if word in ("dont", "never"):
            before = words[at - 1][0] if at else ""
            behind = words[at + 1][0] if at + 1 < len(words) else ""
            told = before in ("i", "we", "you", "u", "they", "he", "she") or behind in ("you", "u")
            if told and not _has(words, "again"):
                continue  # "why do you never message me"
            for _, have in words[at + 1 : at + 6]:
                if have.intersection((*_REACH, "call")):
                    found.append(at)
                if not have or have.intersection((*_REACH, "call")):
                    break  # "I don't have a contact": the no is to something else
        elif (
            ("no" in have and any(b.intersection((*_REACH, "call", "do")) for _, b in near))
            or ("weak" in have and _has(words[at + 1 : at + 2], "do", "send", "write"))
            or ("not" in have and any(_NOT_TO.fullmatch(w) for w, _ in words[at + 1 : at + 2]))
        ):
            found.append(at)
    return found


def _unknown(words: Words) -> bool:
    return any(not have for _, have in words)


def _halts(words: Words, asked: bool) -> bool:
    """Halt, with the messages it is about: "stop these msgs", "message karna band kijiye"."""
    for at, (word, have) in enumerate(words):
        if "halt" not in have:
            continue
        before, behind = words[:at], words[at + 1 :]
        if _has(before[-3:], "no", "weak") or _has(behind[:2], "no") or _has(words, "past"):
            continue
        if any(w in _IS for w, _ in behind[:1]):
            continue  # "my bank's SMS band hai": so it is, nobody asks for it
        we = any(w in _WE for w, _ in before[-1:]) and not any(w in _MAY for w, _ in before)
        if we or any(w in _WE_DO for w, _ in before):
            continue  # "we stop messaging after three tries"
        if asked and any(w in _WHAT for w, _ in behind):
            continue  # "band karo ye offer kya hai?"
        what = (*_REACH, "call")
        if word.startswith("st") or word in ("cease", "quit"):
            if _has(before, "why") and not _has(behind, "note"):
                continue
            if any(w in ("why", "when", "did", "not", "have", "has") for w, _ in before):
                continue
            if _has(behind[:4], *what) and (
                _has(behind[:4], *_MESSAGE, "bother", "call", "write") or not _unknown(behind)
            ):
                return True
        if _has(words, *what) and (not _unknown(words) or _has(words, *_MESSAGE)):
            if _has(behind[:2], "do") or word.startswith(("tham", "थांब")) or not behind:
                return True
            if _has(before[-2:], "do", *_MESSAGE):
                return True
        does = _has(behind[:2], "do") or word.startswith(("tham", "थांब"))
        if not asked and not _unknown(words) and does and _has(words, "any"):
            return True  # "ye sab band karo", "thambva he sagla"
    return False


def _wants_none(words: Words) -> bool:
    """ "Mujhe koi message nahi chahiye", "no more messages", "I don't wish to be contacted"."""
    if not _has(words, *_MESSAGE, "call", "send") and "hear" not in [w for w, _ in words]:
        return False
    for at, (word, have) in enumerate(words):
        behind = words[at + 1 :]
        if word in ("dont", "not", "no", "never", "without", "zero"):
            if word == "no":
                if _has(behind[1:4], *_MESSAGE) and _has(behind[:1], "again", "want", "bother"):
                    return True
                if _has(behind[:1], "again") and _has(behind[1:4], "call"):
                    return True
                if _has(behind[:1], "note", "promo") and len(words) <= 5 and not _unknown(words):
                    return True
            elif _has(behind, "forget"):
                continue
            elif [w for w, _ in behind[1:2]] == ["to"] and _has(behind[2:3], *_REACH, "call"):
                continue  # "I don't want to send messages by hand": what they do themselves
            elif _has(behind[:2], "want") and (
                _has(behind[1:9], *_MESSAGE, "send") or "hear" in [w for w, _ in behind[1:7]]
            ):
                return True
        elif have.intersection(("not", "no")):
            if re.fullmatch(r"nako|nakot|नको|नकोत|नकोय", word) and _has(words, *_MESSAGE):
                return not _unknown(words)  # "nako aahet mala tumche message"
            beside = words[max(at - 1, 0) : at + 2]
            got = _has(words, "note", "promo", "contact") or any(w == "forward" for w, _ in words)
            if _has(beside, "want") and got:
                return True
            # "Bas ab aur message nahi": the no closes it.
            if _has(words, "past"):
                continue  # "mala ajun message aala nahi": it never came
            if not behind or all("small" in b for _, b in behind):
                more = _has(words, "again") or any(
                    w in ("koi", "ab", "कोई", "अब") for w, _ in words
                )
                if _has(words[:at], *_MESSAGE) and more and not _unknown(words):
                    return True
    return False


# "Remove my name from the demo batch": they stay, only not there.
_FROM_ONE: Final = re.compile(
    r"(?<!\S)from (?:\S+ ){0,3}(?:batch|demo|meeting|call|recordings?|webinar|class|invite|video|"
    r"report|invoice|bill|slide|form|screen)(?!\S)(?! (?:list|database))"
)
_CAN_YOU: Final = _set("can could kya sakte sakta sakti shakta shakto क्या सकते सकता सकती शकता")
# The wish stands in the word itself: "number hatao".
_OUT_NOW: Final = re.compile(
    r"hatao+|hataiye|hatva|hatwa|nikalo+|nikaliye|kadha|kaadha|हटाओ|हटाइए|हटाइये|हटवा|निकालो|"
    r"निकालिए|काढा"
)


def _takes_out(words: Words) -> bool:
    """ "Remove me", "list se naam hata do", "take my number off your list"."""
    words = [one for one in words if one[0] not in _CAN_YOU]
    plain = [w for w, _ in words]
    if _FROM_ONE.search(" ".join(plain)):
        return False
    if "take" in plain and {"off", "out"} & set(plain) and _has(words, "me"):
        return True
    for at, (_, have) in enumerate(words):
        if "out" not in have or _has(words[max(at - 3, 0) : at], "no", "not"):
            continue
        rest = words[:at] + words[at + 1 :]
        english = plain[at][:1].isascii() and plain[at].startswith(
            ("remov", "delet", "eras", "exclu", "rmv", "dlt")
        )
        if (
            english
            and _has(words[at + 1 : at + 2], "me")
            and (plain[at + 1] in ("me", "us") or _has(words[at + 2 : at + 4], "list"))
        ):
            return True
        if english and _has(words[-1:], "list") and not _unknown(rest):
            named = [w for w in plain[at + 1 : -1] if w not in ("the", "this", "that")]
            if not named and at + 1 < len(words):
                return True  # "remove the number"
        if (
            _has(rest, "list")
            and not _unknown(rest)
            and (
                _has(rest, "me")
                or _has(words[at + 1 : at + 2], "do")
                or (_OUT_NOW.fullmatch(plain[at]) and not _has(rest, "only"))
                or any(re.match(r"list|yadi|database|broadcast|यादी|लिस्ट|डेटाबेस", w) for w in plain)
            )
        ):
            return True
    return False


def _threatens(words: Words, clause: str) -> bool:
    """ "I will block you", "phir message aaya to report kar dunga", "block kar dunga"."""
    if not _FIRST_PERSON.search(clause):
        return False
    rest = [one for one in words if "block" not in one[1] and not _FIRST_PERSON.search(one[0])]
    if words[0][0][:2] in ("bl", "ब्") and not _unknown(rest) and not _has(rest, "they"):
        return True  # and nobody else is named
    if not _has(words, *_MESSAGE, "you", "list", "again"):
        return False
    return any(
        "block" in have
        and (
            word[:2] in ("bl", "ब्")
            and _has(words, "again", "note")
            or not words[at + 1 :]
            or _has(words[at + 1 : at + 2], "do", "you", "any")
        )
        for at, (word, have) in enumerate(words)
    )


def _asks_for(words: Words, *parts: str) -> bool:
    """They want this very thing from us: "phone kara", "just ring me", "short me batao"."""
    for at, (_, have) in enumerate(words):
        if not have.intersection(parts):
            continue
        near = words[max(at - 2, 0) : at] + words[at + 1 : at + 4]
        if _has(near, "no", "not", "halt", "past") or any(w == "i" for w, _ in near):
            continue
        if _has(words[max(at - 2, 0) : at], "weak"):
            continue  # behind it a "na" only begs: "parat pathva na"
        if have.intersection(("tell", "send", "write", "visit")):
            return True
        if _has(words[at + 1 : at + 4], "do", "me") or _has(words, "just") or len(words) == 1:
            return True
    return False


def _wishes(words: Words) -> bool:
    return _asks_for(words, "call", "mail", "visit", "send", "write", "tell")


def _split(words: Words) -> list[Words]:
    """ "Msg nako phone kara" and "don't text just call me" say two things."""
    for at in _forbids(words):
        if words[at][0] in ("dont", "never"):
            cut = next((i for i in range(at + 2, len(words)) if "just" in words[i][1]), None)
            if cut is None and at and _asks_for(words[:at], "call"):
                cut = at
        else:
            cut = at + 1
            while (
                cut < len(words)
                and words[cut][1].intersection(("do", "send", "write"))
                and "call" not in words[cut][1]
            ):
                cut += 1
        if (
            cut is not None
            and 0 < cut < len(words)
            and (
                "just" in words[cut][1]
                or _wishes(words[cut:])
                or cut == at
                and _wishes(words[:cut])
            )
        ):
            return [words[:cut], words[cut:]]
    return [words]


def _halt_only(clause: str) -> bool:
    """ "Band karo", "bas kara aata" and nothing else."""
    said = " ".join(
        word for word in clause.split() if word not in _FILLERS or word in ("bas", "बस")
    )
    return any(_HALT_DO.fullmatch(one) for one in (said, _whole(clause.split())))


def _whole(words: Iterable[str]) -> str:
    return " ".join(word for word in words if word not in _FILLERS)


def read(clauses: Sequence[str], *, asked: bool) -> Asked | None:
    """What this message asks for. ``clauses``: its parts as ``intent.clauses`` gives them;
    ``asked``: it has a question mark."""
    parts = [
        words
        for clause in clauses
        for piece in _CUTS.split(clause)
        if piece.strip()
        for words in _split(_read(piece))
    ]
    whole = _whole(word for words in parts for word, _ in words)
    if (whole in _ALONE or _halt_only(" ".join(clauses))) and not (
        asked and whole not in ("stop", "unsubscribe")
    ):
        return "stop"
    # Somebody else's words, and what follows them, are no wish of the one who writes.
    own: list[Words] = []
    for words in parts:
        if _has(words, "they") and _has(words, "say"):
            break
        own.append(words)
    if not any(_stops(words, asked) for words in own) and not (_nothing(own) and not asked):
        return None
    others = [
        words
        for words in own
        if not (_stops(words, asked) or _nothing([words]) or _tired_of_telling(words))
    ]
    if any(_asks_for(words, "call", "mail", "visit") for words in others):
        return "call_only"
    if any(_asks_for(words, "send", "write", "note", "tell") for words in others):
        return None
    return "stop"


def _tired_of_telling(words: Words) -> bool:
    """ "How many times to tell you", "kiti vela sangu": no wish to be told something."""
    return _HOW_OFTEN.search(" ".join(word for word, _ in words)) is not None


def _nothing(parts: Sequence[Words]) -> bool:
    """ "Ab kuch nahi chahiye, na message na offer": nothing at all, and messages are named."""
    none = any(
        _has(words, "any") and _has(words, "not", "no") and _has(words, "want") for words in parts
    )
    return none and any(
        "weak" in have and _has(words[at + 1 : at + 2], "note", "promo")
        for words in parts
        for at, (_, have) in enumerate(words)
    )


def _stops(words: Words, asked: bool) -> bool:
    clause = " ".join(word for word, _ in words)
    if _SAID.search(clause):
        return True
    alone = _whole(clause.split())
    if not asked and (_halt_only(clause) or alone in ("stop", "स्टॉप", "band", "बंद", "थांबवा")):
        return True
    if _has(words, "they") and not _has(words, "you") and not any(w in _TO_ME for w, _ in words):
        return False
    if _threatens(words, clause) or _takes_out(words):
        return True
    again = _has(words, "again")
    if _has(words, "only") and not again:
        return False
    if _halts(words, asked) or _wants_none(words):
        return True
    if _has(words, "halt") or _has(words, "now") and not again:
        return False
    at = _forbids(words)
    if not at:
        return False
    if _has(words, *_MESSAGE, "bother"):
        return True
    if _has(words, "call"):
        return again
    # "Kuch mat bhejo", "don't send me anything", "likhna mat": nothing else is named.
    return (
        _has(words, "send", "write")
        and not _unknown(words)
        and _has(words, "any", "me", "again", "write")
    )


# ----- our own words -------------------------------------------------------------------------

_SILENT: Final = re.compile(
    r"(?<!\S)(?:won't|will not|wont|not going to|shall not|no longer|never) (?:be )?"
    r"(?:message|messaging|text|texting|contact|contacting|disturb|bother|write to|writing to) you"
    r"|(?<!\S)(?:won't|will not|wont) (?:send you|get|receive) (?:any )?(?:more |further )?"
    r"(?:messages|updates|texts)"
    r"|(?<!\S)(?:won't|will not|wont|shall not|not going to|no longer) (?:be )?(?:send|sending) "
    r"(?:you )?(?:(?:any|more|further|other|new|you|these|such) )*(?:messages?|msgs?|texts?|"
    r"updates|anything)"
    r"|(?<!\S)(?:we|i|we'll|i'll) (?:(?:will|shall|have|are|am|can) )?(?:now )?(?:stop|stopped|"
    r"stopping|pause|paused|pausing)(?: now)? (?:(?:sending|all|the|our|any|these|you|more|"
    r"further) )*(?:messages?|msgs?|messaging|texting|texts|contacting|writing)(?!\S)(?! (?:to )?"
    r"(?:your|the) (?:customers?|leads?|clients?))"
    r"|(?<!\S)no (?:more|further) (?:messages?|msgs?|texts) (?:will|from (?:us|me|our))"
    r"|(?<!\S)(?:won't|will not|wont|not going to) hear from us"
    r"|(?<!\S)(?:messages?|msgs?|contact|sampark|disturb) nah?in? (?:kar|bhej|aay|aae|ay)\w*"
    r"(?:ge|enge|unga|ega|gi)"
    r"|(?<!\S)(?:messages?|msgs?) (?:bhejna |karna |pathvane |pathavne |karne )?band (?:kar "
    r"(?:denge|dete|diye|diya|dunga|deta|rahe|raha)|kar(?:enge|unga|to|te|tu|u|nar)|kel[aei]|"
    r"kar(?:un|oon) (?:takto|deto|taku))"
    r"|(?<!\S)(?:मैसेज|मेसेज) (?:भेजना |करना |पाठवणे |करणे |पाठवणं )?बंद (?:कर (?:देंगे|देते|दिए|दिये|"
    r"दूंगा|रहे|रहा)|करेंगे|करूंगा|करतो|करते|करू|करणार|केले|केला)"
    r"|(?<!\S)(?:messages?|msgs?|contact|sampark) (?:karnar|pathavnar|pathvnar|yenar) nah?i"
    r"|(?<!\S)(?:messages?|msgs?|kahi|kahich|sampark) (?:pa+th?a?v[ai]t|karat) nah?i"
    r"|(?<!\S)(?:मेसेज|काही|काहीच|संपर्क) (?:पाठवत|करत) नाही"
    r"|(?<!\S)(?:मैसेज|मेसेज|संपर्क|परेशान) नहीं (?:कर|भेज|आ)\S*(?:गे|गा)"
    r"|(?<!\S)(?:मेसेज|संपर्क) (?:करणार|पाठवणार|येणार) नाही"
)
# "Until you write": that is no time, and the same promise.
_THEIR_MOVE: Final = re.compile(
    r"(?<!\S)(?:(?:until|till|unless|without) (?:you|u|your|we hear|hearing)(?!\S)|"
    r"(?:until|till) then(?!\S)|jab tak(?!\S)|जब तक(?!\S)|"
    r"(?:aap|aapke|tumhi|tumchya|आप|आपके|तुम्ही|तुमच्या) (?:\S+ ){0,4}(?:tak|bina|shivay|"
    r"\S*par?yant|तक|बिना|शिवाय|\S*पर्यंत)(?!\S)|"
    r"jopar?yant(?!\S)|जोपर्यंत(?!\S))"
)
# "We won't message you before Monday" is about a time, not about ever.
_TILL: Final = re.compile(
    r"(?<!\S)(?:until|till|unless|without|before|tab tak|jab tak|tak|bina|toparyant|paryant|shivay|"
    r"तब तक|जब तक|तक|बिना|तोपर्यंत|पर्यंत|शिवाय)(?!\S)"
)


# "Abhi disturb nahi karenge", "we never call at night" and "we won't message you every day" are
# kind, and about that hour or how often.
_FOR_NOW: Final = re.compile(
    r"(?<!\S)(?:now|today|tonight|night|raat|ratri|abhi|aaj|sadhya|filhal|अभी|आज|सध्या|"
    r"फिलहाल|रात|रात्री|every day|everyday|daily|every (?:hour|week)|all the time|again and again|"
    r"more than|too (?:much|many|often)|roz|rozana|roj|dararoj|baar baar|bar bar|रोज|रोज़|दररोज|"
    r"बार बार|सारखे)"
    r"(?!\S)"
)


def promised(clauses: Iterable[str]) -> bool:
    """Our own answer says that nothing more will come. That is our word and never theirs: it
    tells nothing about what they want."""
    parts = list(clauses)
    if not any(_SILENT.search(part) and not _FOR_NOW.search(part) for part in parts):
        return False
    return any(map(_THEIR_MOVE.search, parts)) or not any(map(_TILL.search, parts))


_ORDERED: Final = re.compile(r"told|sangitl\w*|sangun|bola|bol|kaha|सांगित\S*|सांगून|बोला|बोल|कहा")
# "Send it": the wish itself, not "you send so many".
_SEND_IT: Final = re.compile(
    r"(?<!\S)(?:(?:re ?)?send (?:it|me|us|again|the|once|a|that)|bhejo|bhejiye|bhej (?:do|dena|"
    r"dijiye)|pathv?a?va|pathav|pathvun dya|भेजो|भेजिए|भेजिये|भेज (?:दो|दीजिए|दीजिये)|पाठवा|पाठव|"
    r"पाठवून द्या)(?!\S)"
)
# "My customers want no messages, how does your system send them?"
_THEY_WANT_NONE: Final = re.compile(
    r"(?<!\S)(?:customers?|clients?|gra?ha?k\w*|patients?|parents|students|ग्राहक\S*|कस्टमर\S*|"
    r"क्लायंट\S*|पेशंट\S*|पालक\S*)(?: (?:na|la|ko|ना|ला|को))? (?:\S+ ){0,2}"
    r"(?:nako\w*|nahi chahiye|don't want|dont want|नको\S*|नहीं चाहिए)(?!\S)"
)
_ENOUGH: Final = re.compile(
    r"(?<!\S)(?:enough|leave|instead|only|just|sirf|fakt|bas|read|reading|typ\w+|chat\w*|"
    r"सिर्फ|सिर्फ़|फक्त|बस|पढ़\S*|वाच\S*|chh?od\w*|sod\w*|छोड\S*|सोड\S*)(?!\S)"
)


def against(clauses: Iterable[str]) -> bool:
    """Some word in it could stand against messages. A wish to be phoned without one is only
    that: "plz call me about the tiles, urgent"."""
    return any(
        _ENOUGH.search(clause)
        or _has(_read(clause), "no", "weak", "not", "halt", "block", "out", "bother", "write")
        or _has(_read(clause), *_MESSAGE)
        for clause in clauses
    )


def goes_on(clauses: Iterable[str]) -> bool:
    """A no to stopping ("offers band mat karna"), or only what somebody else said ("customers
    bolte hai message mat bhejo"), or a wish for more and no word against any ("it doesn't open,
    send it again"): whatever a model reads there, it loses nobody."""
    parts = [_read(clause) for clause in clauses]
    if any(_SEND_IT.search(" ".join(w for w, _ in words)) for words in parts) and not any(
        _has(words, "no", "halt", "block", "out", "bother") for words in parts
    ):
        return True
    for words in parts:
        for at, (_, have) in enumerate(words):
            near = words[max(at - 2, 0) : at] + words[at + 1 : at + 2]
            if "halt" in have and _has(near, "no"):
                return True
        # "We told our men not to message on site": an order of theirs to somebody else.
        ordered = any(_ORDERED.fullmatch(word) for word, _ in words)
        if ordered and _has(words, "they") and _has(words, "no", "halt") and not _has(words, "you"):
            return True
    plain = [" ".join(word for word, _ in words) for words in parts]
    rest = [
        words for one, words in zip(plain, parts, strict=True) if not _THEY_WANT_NONE.search(one)
    ]
    if len(rest) < len(parts) and not any(
        _has(words, "no", "not", "halt", "block", "out", "bother") for words in rest
    ):
        return True
    to_me = any(
        any(word in _TO_ME for word, _ in words) and not _asks_for(words, "send", "write")
        for words in parts
    )
    return not to_me and any(_has(words, "they") and _has(words, "say") for words in parts)
