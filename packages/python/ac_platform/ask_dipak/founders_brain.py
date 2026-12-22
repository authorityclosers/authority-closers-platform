"""Founders Brain v0 (owner's order, 18 Dec 2026; pitch approved "Send it", 03:00 IST).

A company's founder answers short interview questions, one at a time. Each answer is kept as
that company's private knowledge in the existing knowledge store (``ac_platform/knowledge``:
one source per question, a new version per edit, no migration). When a seller asks Ask Dipak
something the founder has answered, the founder's answer is the answer, with the question it
belongs to; under it stand Dipak's tip, two sentences of his lesson, and the way to the lesson.
An answer that only touches on the question stands as a note above Dipak's own full answer.

It is OFF for every workspace until an operator turns it on (``org.set_founders_brain``);
the switch lives in the Lead Desk settings JSON, like ``desktop_ui``. With it off nothing in
Ask Dipak, Home or anywhere else changes.

The questions are Dipak's interview guide, "The First Seven Days in Sales"
(``founders_brain_questions``): 171 questions over seven days, asked one at a time, a few per
sitting, starting at the next open one. A question the founder skips waits until the rest
are done. The matching is deliberately simple for v0: the seller's question and the interview
question are compared word by word, across the languages sellers write in (``fit``).
"""

from __future__ import annotations

import hashlib
import re
from collections.abc import Collection, Mapping
from dataclasses import dataclass
from datetime import datetime
from functools import lru_cache
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ac_platform.ask_dipak.founders_brain_questions import QUESTIONS as QUESTIONS
from ac_platform.ask_dipak.founders_brain_questions import Question as Question
from ac_platform.knowledge.contracts import canonical_knowledge_version_digest
from ac_platform.knowledge.models import (
    KnowledgeChunk,
    KnowledgeSource,
    KnowledgeSourceVersion,
    KnowledgeVersionPurpose,
)
from ac_platform.lead_desk.models import LeadDeskSettings

FLAG = "founders_brain"
SKIPPED = "founders_brain_skipped"
PURPOSE = "support_assistance"
KEY_PREFIX = "founders-brain:"
SOURCE_KIND = "founder_interview"
MAX_ANSWER = 4000


BY_ID = {question.id: question for question in QUESTIONS}

# Words that say nothing about what is asked: small words, and the ones every sales question
# holds (customer, lead, call ...), in English, Hinglish, Hindi and Marathi.
_STOP = frozenset(
    re.findall(
        r"\S+",
        """
    a about above actually after again all already also although always am an and another any
    anybody anyone anything are around as ask asked asking asks at away be because been before
    being below best better between both but by came can cannot could did do does doing done
    down dont during each either else even ever every everyone everything exactly few find for
    from get gets getting give gives giving go goes going gonna good got had handle handling
    has have having he hello help helps her here hey hi him his how i if in into is isnt it its
    ive just keep know known knows let lets like ll lot make makes making many may maybe me
    might mine more must my myself need needed needs never no nor not now of off often ok okay
    on once one ones only onto or other others our out over own part person people please put
    quite re really right said same say saying says see seem seems shall she should show shows
    since so some somebody someone something sometimes still such sure take takes taking tell
    telling tells than thank thanks that the their them then there these they thing things this
    those though through till time times to today together told too tried truly try trying two
    under until up upon us use used using usually ve very via want wanted wants was way ways we
    well were what whatever whats which while will with within without wont would yes yet you
    your yours yourself arent believe bina cant come comes coming couldnt didnt doesnt exact
    feel feels hasnt havent id ill im konta konte konti shivay shouldnt sounds theyre theyve
    think thinking thinks wasnt whos wouldnt youd youre youve yesterday yesterdays tomorrow
    answer answers buyer buyers buying call called calling calls client clients customer
    customers lead leads prospect prospects question questions sale sales salesman salespeople
    salesperson sell seller sellers selling aap aapka aapke aapko ab abhi agar aisa aise aata
    aate aati aana aaya aaye aayi aahe aahet ani apna apne apni aur bata batao batana batau
    bataye bas bhi bol bola bolana bolao bole boli bolo bolna bolta bolte bolti bolu bolun
    chahiye chahta chahte chahti che chi cha de dena denge deta dete deti diya dono du ek gaya
    gaye gayi grahak grahakala grahakane hai hain haan hamara hamare hame ho hoga hoge hogi
    hona hota hote hoti hu hua hue hui hun hum iska iske iski isko isme jab jaise jata jate
    jati jo ka kahta kahte kahti kaisa kaise kaisi kar karan karaycha karaychi karayche karo
    karke karna karne karni karta karte karti karu karun karunga kasa kase kashi kay kaay ke
    keh kehna kehta kehte kehti ki kiya kiye ko koi kr krna krte kuch kya lag lagta le lekin
    lena leta liye lo log main mai maang maange maangta maangte mala mang mange mangta mangte
    mat maza mein mere meri mera mi milega mujhe na nahi nahin nako naste navhta ne nhi nahiye
    pahije paas pan par pe phir raha rahe rahi rha rhe rhi sab sakta sakte sakti sake sang
    sanga sangaycha sangu sangto se sir madam ji tar te tha thi toh tu tum tumhi tya tyala un
    unka unke unko usse uska uske uski usko vo voh wo woh wala wale wali ya yaar yah ye yeh
    baad nantar accept accepted accepts suddenly dusra dusri dusre dusara dusari kyunki kyonki
    pucha puche puchna puchta zala zali zale
    chuka chuki chuke चुका चुकी चुके
    अगर अब अभी आ आप आपका आपकी आपके आपको आता आती आते आना आया आये आई आए आला आली आले आहे आहेत आणि
    आणखी आपण आपला आपली आपले आम्ही इस इसका इसकी इसके इसको इसे उस उसका उसकी उसके उसको उसे उन उनका
    उनकी उनके उनको उन्हें एक ऐसा ऐसी ऐसे और कर करके करणे करना करनी करने करता करती करते करायचं
    करायचा करायची करायचे करावं करावा करावी करावे करू करूँ करूं करेंगे करो करें कहता कहती कहते
    कहना कहा कहूँ कहूं का काय किया किए किसी की कुछ के कैसा कैसी कैसे कशी कसं कसा कसे को कोई
    कोणता कोणती कोणते कोणत्या कौनसा कौनसी क्या गया गई गए चाहिए चाहता चाहती चाहते चाहिये जब जर
    जरी जाता जाती जाते जी जो ज्या तक तब तर तरी तुम तुम्ही तू ते तेव्हा तो त्या त्याचा त्याची
    त्याचे त्याने त्याला था थी थे दिया दे देऊ देता देती देते देना देने दो द्यायचं द्यायचा
    द्यायची द्यायचे द्यावं न नंतर नक्की नहीं नही नाही नका ने पण पर पास पाहिजे फिर बता बताऊँ
    बताऊं बताएं बताओ बताना बताया बद्दल बाद बारे बोल बोलता बोलती बोलते बोलतो बोलना बोलायचं
    बोलायचे बोलावं बोला बोले बोलूँ बोलूं बोलू भी म्हणजे म्हणतात म्हणतो म्हणते म्हणाला म्हणाले
    म्हणून मला माझा माझी माझे माझ्या मांग मांगता मांगे मागतो मागत मी मुझे में मेरा मेरी मेरे
    मैं या यह यहाँ याचा याला यांना ये रहा रही रहे राहिला लिए ले लेकिन लेना लोग वह वाला वाली
    वाले वे वो व सकता सकती सकते सब सर साठी सांग सांगायचं सांगायचे सांगावं सांगू सी सा से हम
    हमारा हमारी हमारे हमें हा ही हुआ हुई हूँ हूं हे है हैं हो होगा होगी होता होती होते होना होय
    हां कॉल कॉलवर फोन बिना शिवाय बिल्कुल सोच सोचना सोचते विचार विचारायचं विचारू पूछ पूछता पूछते
    पूछे पूछना पूछूं दूसरा दूसरी दूसरे दुसरा दुसरी दुसरे दुसऱ्या क्योंकि कारण झाला झाली झाले
        """,
    )
)
_STOP_STEMS = ("ग्राहक", "कस्टमर", "क्लायंट", "क्लाइंट", "लीड")

# One idea in the languages sellers write in: the first word stands for the rest ("*" is any
# ending).
_SAME_WORDS = """
who: whom whose kaun kon kisko kisse kiski kiska kiske konala konachi konakade कौन किसक*
who: किसस* किसे कोण कोणी कोणाला कोणाकडे कोणाशी कोणाचा कोणाची कोणाचे
when: kab kabtak kadhi कब कधी
where: kahan kaha kuthe कहाँ कहां कुठे
why: kyun kyu kyon kyo क्यों* क्यूं* क्यू* कशामुळे
price: prices pricing priced rate rates keemat kimat kimmat daam dam bhav bhaav कीमत* क़ीमत*
price: किंमत* किमत* दाम* भाव रेट प्राइस* प्राईस*
expensive: costly mehnga mehenga mehanga mahanga mahenga mahag महंग* महँग* महाग*
cheaper: cheap cheapest sasta saste sasti swast svasta सस्त* स्वस्त*
lowest: minimum least
discount: discounts discounted sawlat savlat sawalat छूट* सवलत* डिस्काउंट* डिस्काऊंट*
offer: offers offered ऑफर*
approval: approve approves approved permission allowed manjuri manzuri manjoori
approval: manzoori parvangi ijazat मंजूर* मंज़ूर* परवानग* अनुमति* इजाज़त* इजाजत*
refund: refunds refunded रिफंड* रिफ़ंड*
cancel: cancels cancelled canceled cancelling cancellation radd रद्द* कैंसल* कैंसिल* कॅन्सल*
order: orders ordered ऑर्डर* आर्डर*
rule: rules niyam नियम*
complaint: complaints complain complains complained shikayat takrar शिकायत* तक्रार*
delivery: deliver delivers delivered deliveries डिलीवर* डिलिव्हर* डिलीव्हर* डिलिवर*
date: dates tarikh tareekh तारीख* तारखे*
promise: promises promised commit commitment commitments vada wada vaada waada वादा* वादे* वचन*
pay: pays paying paid payment payments भुगतान* पेमेंट* पेमेन्ट*
instalment: instalments installment installments emi kist kisht hapta किस्त* किश्त* हप्त*
guarantee: guarantees guaranteed garantee guaranty गारंट* गॅरंट* ग्यारंट* हमी*
warranty: warranties वारंटी* वॉरंटी*
result: results outcome outcomes natija nateeja नतीज* परिणाम* रिजल्ट* रिझल्ट*
partner: partners पार्टनर* साथीदार* भागीदार*
family: wife husband spouse patni pati biwi bivi parivar gharwale gharwalo gharche परिवार*
family: पत्नी* पति* पती* बीवी* कुटुंब* घरवाल* घरच* बायको* नवर*
message: messages msg sms मैसेज* मेसेज* संदेश*
whatsapp: व्हाट्सएप* व्हॉट्सअॅप* व्हॉट्सॲप*
send: sends sending sent bhej bheju bhejna bheje pathav pathavu pathvaycha भेज* पाठव*
reply: replies replied replying respond responds response jawab javab uttar जवाब* उत्तर*
follow: following followup फॉलो*
first: pehla pehli pehle pahila pahili pahile पहल* पहिल*
last: आखिरी* शेवट*
next: agla agle agli pudhcha pudhche pudhchi अगल* पुढच* पुढे
step: steps kadam कदम* पाऊल*
three: 3 teen tin तीन*
month: months mahina mahine mahino महीन* महिन*
information: info jankari jaankari mahiti जानकारी* माहिती*
new: naya naye nayi nava navin नया* नये* नए* नई* नवीन* नव्या*
contact: contacts contacted contacting sampark संपर्क* सम्पर्क*
soon: jaldi lavkar जल्दी* लवकर*
busy: vyast बिजी* व्यस्त*
money: paisa paise pese पैस*
budget: बजट* बजेट*
product: products प्रोडक्ट* उत्पाद* प्रॉडक्ट*
company: companies कंपनी* कम्पनी*
start: started starting starts begin began beginning shuru suru शुरू* शुरु* सुरू* सुरु*
decision: decisions decide decides deciding faisla nirnay फैसल* फ़ैसल* निर्णय*
buy: buys bought purchase purchases purchasing purchased kharid kharidna खरीद* ख़रीद* विकत
problem: problems samasya dikkat adchan समस्या* दिक्कत* अडचण* प्रॉब्लम*
mistake: mistakes galti galtiyan chook गलती* गलतिय* ग़लत* चूक* चुकीच*
value: values valued मूल्य*
team: teams टीम*
demo: demos डेमो*
tax: taxes gst टैक्स* जीएसटी*
quote: quotes quotation quotations कोटेशन* कोटेशन*
record: records recorded note notes नोट नोंद*
"""

# The words a question turns on: two questions that name different ones ask different things.
_ASKS = frozenset({"who", "when", "where", "why", "much"})

# Fixed phrases, read before single words. A customer's line said in its usual words ("I'll
# think about it") counts as two words of its own.
_PHRASES = tuple(
    (re.compile(pattern), f" {same} ")
    for pattern, same in (
        (
            r"\b(?:think|thinks|thinking) (?:about|over) (?:it|this|that)\b|\bthink it over\b|"
            r"\b(?:need to|want to|wants to|needs to|let me|will|ill) think\b|"
            r"\bsoch ?(?:kar|ke|samajh ?kar) (?:bata|bola|dekh)\w*|"
            r"\bsoch(?:unga|ungi|enge|ta hu|te hai)\b|\bvichar kar\w* (?:sang|kalav)\w*|"
            r"सोच ?(?:कर|के|समझकर) (?:बता|देख)[\u0900-\u097f]*|सोच(?:ूंगा|ूँगा|ेंगे)|"
            r"विचार कर[\u0900-\u097f]* (?:सांग|कळव|बघ)[\u0900-\u097f]*",
            "undecided later",
        ),
        (
            r"\bcosts? so much\b|\b(?:too|so|very|bahut|bohot|itna|itni|khup|zyada) "
            r"(?:expensive|costly|high|meh[ae]?ng\w*|mahag\w*)|"
            r"(?:बहुत|इतना|इतनी|ज्यादा|ज़्यादा|खूप|इतकं|इतका|इतकी) "
            r"(?:महंग|महँग|महाग)[\u0900-\u097f]*",
            "expensive price",
        ),
        (
            r"\bmoney back\b|\bpais[ae] (?:wapas|vapas|parat)\w*|"
            r"पैस[\u0900-\u097f]* (?:वापस|परत)[\u0900-\u097f]*",
            "refund",
        ),
        (
            r"\b(?:not|nahi|nahin) (?:happy|satisfied|khush)\b|\bkhush (?:nahi|nahin)\b|"
            r"(?:खुश|ख़ुश) नहीं|(?:खुश|समाधानी) नाही",
            "unhappy",
        ),
        (
            r"\b(?:dont|do not|never|stop) (?:contact|call|message|text)(?:ing)? "
            r"(?:me|us|him|her|them)\b|"
            r"\b(?:call|contact|phone|message|msg) (?:mat|nahi|nako) (?:kar\w*|kijiye)|"
            r"(?:कॉल|फोन|फ़ोन|संपर्क|मैसेज) (?:मत|नहीं) कर[\u0900-\u097f]*|"
            r"(?:कॉल|फोन|संपर्क|मेसेज) करू नका",
            "leave alone",
        ),
        (
            r"\b(?:im|i am|is|are|he|she|they|customer) busy\b|"
            r"\bbusy (?:right now|now|hai|hain|hu|hun|hoon|aahe|ahe|abhi)\b|"
            r"(?:बिजी|व्यस्त|बिझी) (?:है|हैं|हूँ|हूं|आहे)[\u0900-\u097f]*",
            "busy moment",
        ),
        (
            r"\b(?:just|only|sirf|bas) (?:wants? |chahiye )?(?:some |a little )?"
            r"(?:info\w*|jaa?nkari|details)\b|(?:सिर्फ|केवल|फक्त|बस) (?:जानकारी|माहिती)",
            "information onlyasking",
        ),
        (
            r"\b(?:can|could|may) i (?:give|offer)\b|\bi (?:can|could|may) (?:give|offer)\b|"
            r"\ballowed to (?:give|offer)\b|\bde sakt[aei]\b|दे सकत[ाीे]|"
            r"देऊ शकत[\u0900-\u097f]*",
            "maygive",
        ),
        (
            r"\bpayment plans?\b|\bpart ?payments?\b|\bpay (?:in )?(?:parts|instal\w*|emi)\b",
            "instalment pay",
        ),
        (
            r"\b(?:first|pehla|pahila) (?:ever )?(?:customer|client|grahak)\b|"
            r"(?:पहला|पहिला) ग्राहक",
            "first firstcustomer",
        ),
        (
            r"\bhow (?:soon|quickly|early)\b|\bkitn[aei] (?:jald\w*|der)\b|"
            r"कितन[ाेी] (?:जल्द|देर)[\u0900-\u097f]*|किती लवकर",
            "when soon",
        ),
        (
            r"\b(?:sabse|sab se|kam se) kam\b|\bkamit kami\b|(?:सबसे|कम से) कम|कमीत कमी|"
            r"सर्वात कमी",
            "lowest",
        ),
        (
            r"\b(?:zyada|jyada) se (?:zyada|jyada)\b|\bjastit jast\b|"
            r"(?:ज्यादा|ज़्यादा) से (?:ज्यादा|ज़्यादा)|जास्तीत जास्त|"
            r"\b(?:biggest|maximum|max|highest)\b",
            "most much",
        ),
        (r"\bhow (?:much|many)\b|\bkitn[aei]\b|\bkiti\b|कितन[ाेी]|किती", "much"),
        (r"\bfollow ?ups?\b|फॉलो ?अप[\u0900-\u097f]*", "follow"),
        # "Which", "a customer who ..." and "when a customer ..." ask neither who nor when.
        (r"\bkaun ?s[aie]\b|कौन ?स[ाीे]", ""),
        (
            r"\b(?:customer|client|buyer|lead|person|people|someone|somebody|anyone|guy|those|one)"
            r"s? who\b",
            "",
        ),
        (
            r"\bwhen\b(?! (?:should|do|does|did|will|can|could|is|are|must|might|would|to|shall)"
            r"\b)",
            "",
        ),
    )
)


def _read_same_words() -> tuple[dict[str, str], tuple[tuple[str, str], ...]]:
    whole: dict[str, str] = {}
    stems: list[tuple[str, str]] = []
    for line in _SAME_WORDS.strip().splitlines():
        same, _, others = line.partition(":")
        for word in others.split():
            if word.endswith("*"):
                stems.append((word[:-1], same))
            else:
                whole[word] = same
    # The longest stem first, so a longer word is never taken for a shorter one.
    return whole, tuple(sorted(stems, key=lambda stem: -len(stem[0])))


_WHOLE, _STEMS = _read_same_words()


def _same(word: str) -> str:
    """The one word that stands for this one, whatever its language, number or ending."""
    if word in _WHOLE:
        return _WHOLE[word]
    if word >= "\u0900":
        return next((same for stem, same in _STEMS if word.startswith(stem)), word)
    if len(word) > 4 and word.endswith("s") and not word.endswith("ss"):
        single = word[:-3] + "y" if word.endswith("ies") else word[:-1]
        return _WHOLE.get(single, single)
    return word


def _plain(text: str) -> str:
    return " ".join(re.findall(r"[0-9a-z\u0900-\u097f]+", re.sub("['\u2019]", "", text.lower())))


def _words(text: str) -> frozenset[str]:
    """The words of a text that say what it is about."""
    plain = _plain(text)
    for pattern, same in _PHRASES:
        plain = pattern.sub(same, plain)
    kept = (word for word in plain.split() if word not in _STOP)
    real = (_same(word) for word in kept if not word.startswith(_STOP_STEMS))
    return frozenset(word for word in real if len(word) >= 3 and word not in _STOP)


# The interview questions never change while the app runs: each is read once.
_interview_words = lru_cache(maxsize=256)(_words)


@dataclass(frozen=True, slots=True)
class Fit:
    """How a founder's answer fits what a seller asks. ``alone``: he was asked the same, so
    his answer is the whole reply; else it only touches on it, a note above Dipak's own."""

    alone: bool
    score: float


def fit(asked: str, interview: str, answer: str = "") -> Fit | None:
    """How the answer to an interview question fits a seller's question; None when it
    doesn't. One word alone never fits.

    The same question: at least two of the seller's real words are in the interview question
    itself, and they are most of what he says (three quarters of two or three words, 60% of
    more) and a fair part of what the founder was asked. Who, when, where, why and how much
    have to agree. Less than that is a note, when 60% of the seller's words, and at least
    two, are in the question and the answer together, one of them in the question."""
    if _plain(asked) == _plain(interview):
        # His own question word for word, as "Try it" in the interview asks it.
        return Fit(True, 3.0)
    words, wanted = _words(asked), _interview_words(interview)
    real = words - _ASKS
    shared = real & wanted
    if not shared:
        return None
    asks, wanted_asks = words & _ASKS, wanted & _ASKS
    same = asks & wanted_asks
    count = len(shared) + len(same)
    share = count / (len(real) + len(same))
    cover = count / len(wanted)
    if len(shared) >= 2:
        alone = (
            share >= (0.6 if count >= 3 else 0.75)
            and cover >= 1 / 3
            and (not wanted_asks or bool(same) or len(shared) >= 3 or cover >= 0.6)
        )
    else:
        # "Who hears about a complaint?": one word and the same who, and little else.
        alone = count >= 2 and share >= 0.8 and cover >= 0.6
    if alone and (same or not asks or not wanted_asks):
        return Fit(True, share + cover)
    touched = real & (wanted | _words(answer))
    part = len(touched) / len(real)
    return Fit(False, part) if len(touched) >= 2 and part >= 0.6 else None


async def _now(db: AsyncSession) -> datetime:
    """The database's clock, so version windows line up with its own guards."""
    now = await db.scalar(select(func.now()))
    assert now is not None
    return now


async def enabled(db: AsyncSession, tenant: UUID) -> bool:
    row = await db.get(LeadDeskSettings, tenant)
    return bool((row.config if row else {}).get(FLAG))


async def set_enabled(db: AsyncSession, tenant: UUID, on: bool, by: UUID | None) -> bool:
    """Turns the brain on or off for one workspace; returns what it was."""
    row = await db.get(LeadDeskSettings, tenant, with_for_update=True)
    config = dict(row.config if row else {})
    before = bool(config.get(FLAG))
    if before == on:
        return before
    if row is None:
        row = LeadDeskSettings(tenant_id=tenant, revision=0, config={})
        db.add(row)
    row.revision = (row.revision or 0) + 1
    row.config = {**config, FLAG: on}
    row.updated_by_person_id = by
    row.updated_at = await _now(db)
    await db.flush()
    return before


async def skipped(db: AsyncSession, tenant: UUID) -> list[str]:
    """Questions the founder chose to skip for now, oldest first."""
    row = await db.get(LeadDeskSettings, tenant)
    value = (row.config if row else {}).get(SKIPPED)
    return [item for item in value if item in BY_ID] if isinstance(value, list) else []


async def skip(db: AsyncSession, tenant: UUID, question_id: str) -> None:
    """Puts one question aside until the others are answered. Kept beside the switch in
    the settings JSON (its own key, merged under the row lock, like other machine state)."""
    if question_id not in BY_ID:
        raise KeyError(question_id)
    row = await db.get(LeadDeskSettings, tenant, with_for_update=True)
    if row is None:
        return
    config = dict(row.config or {})
    before = config.get(SKIPPED)
    kept = [item for item in before if item in BY_ID] if isinstance(before, list) else []
    if question_id not in kept:
        row.config = {**config, SKIPPED: [*kept, question_id]}
        await db.flush()


def next_open(answered: Collection[str], put_aside: list[str]) -> str | None:
    """Where the interview picks up: the first question neither answered nor skipped; once
    only skipped ones are left, the first of those; None when every question is answered."""
    aside = set(put_aside)
    for question in QUESTIONS:
        if question.id not in answered and question.id not in aside:
            return question.id
    return next((q.id for q in QUESTIONS if q.id not in answered), None)


def _passage(question: Question, answer: str) -> str:
    return f"{question.text}\n\n{answer}"


async def _active(db: AsyncSession, tenant: UUID) -> list[tuple[str, str, Any]]:
    """Each answered question's (question id, passage, version) for this workspace, the
    newest answer first."""
    rows = await db.execute(
        select(KnowledgeSource.source_key, KnowledgeChunk.passage, KnowledgeSourceVersion)
        .join(
            KnowledgeSourceVersion,
            (KnowledgeSourceVersion.source_id == KnowledgeSource.id)
            & (KnowledgeSourceVersion.tenant_id == KnowledgeSource.tenant_id),
        )
        .join(
            KnowledgeChunk,
            (KnowledgeChunk.source_version_id == KnowledgeSourceVersion.id)
            & (KnowledgeChunk.tenant_id == KnowledgeSourceVersion.tenant_id),
        )
        .where(
            KnowledgeSource.tenant_id == tenant,
            KnowledgeSource.source_key.startswith(KEY_PREFIX),
            KnowledgeSourceVersion.status == "active",
            KnowledgeChunk.ordinal == 0,
        )
        .order_by(KnowledgeSourceVersion.valid_from.desc(), KnowledgeSource.source_key)
    )
    return [(key.removeprefix(KEY_PREFIX), passage, version) for key, passage, version in rows]


def _answer_of(question_id: str, passage: str) -> str:
    question = BY_ID.get(question_id)
    head = f"{question.text}\n\n" if question else ""
    return passage.removeprefix(head) if head and passage.startswith(head) else passage


@dataclass(frozen=True, slots=True)
class Kept:
    """One question's current answer: its words, since when, and whether it changed an
    earlier one."""

    text: str
    at: datetime
    edited: bool


async def kept(db: AsyncSession, tenant: UUID) -> dict[str, Kept]:
    """The founder's current answer to each question answered so far, with its date."""
    return {
        qid: Kept(_answer_of(qid, passage), version.valid_from, version.version_no > 1)
        for qid, passage, version in await _active(db, tenant)
    }


async def answers(db: AsyncSession, tenant: UUID) -> dict[str, str]:
    """The founder's current answer to each question answered so far."""
    return {qid: answer.text for qid, answer in (await kept(db, tenant)).items()}


async def save(db: AsyncSession, tenant: UUID, question_id: str, text: str) -> bool:
    """Keeps the founder's answer as a new version of that question's source; the old one
    is superseded, never rewritten. Returns False when the answer didn't change."""
    question = BY_ID.get(question_id)
    if question is None:
        raise KeyError(question_id)
    answer = text.strip()
    if not answer or len(answer) > MAX_ANSWER:
        raise ValueError("answer")
    key = f"{KEY_PREFIX}{question.id}"
    source = await db.scalar(
        select(KnowledgeSource)
        .where(KnowledgeSource.tenant_id == tenant, KnowledgeSource.source_key == key)
        .with_for_update()
    )
    now = await _now(db)
    previous = None
    if source is None:
        source = KnowledgeSource(
            id=uuid4(),
            tenant_id=tenant,
            source_key=key,
            title=question.text[:200],
            provenance_uri=f"sales-xray://founders-brain/{question.id}",
            source_kind=SOURCE_KIND,
        )
        db.add(source)
        await db.flush()
    else:
        previous = await db.scalar(
            select(KnowledgeSourceVersion)
            .where(
                KnowledgeSourceVersion.source_id == source.id,
                KnowledgeSourceVersion.tenant_id == tenant,
            )
            .order_by(KnowledgeSourceVersion.version_no.desc())
            .limit(1)
            .with_for_update()
        )
    passage = _passage(question, answer)
    if previous is not None and previous.status == "active":
        current = await db.scalar(
            select(KnowledgeChunk.passage).where(
                KnowledgeChunk.source_version_id == previous.id,
                KnowledgeChunk.tenant_id == tenant,
                KnowledgeChunk.ordinal == 0,
            )
        )
        if current == passage:
            return False
        previous.status = "superseded"
        previous.valid_until = now
        await db.flush()
    locator = f"founders-brain/{question.id}"
    version = KnowledgeSourceVersion(
        id=uuid4(),
        source_id=source.id,
        tenant_id=tenant,
        version_no=(previous.version_no + 1) if previous is not None else 1,
        status="active",
        valid_from=now,
        valid_until=None,
        content_sha256=canonical_knowledge_version_digest([(0, locator, passage)]),
        supersedes_version_id=previous.id if previous is not None else None,
    )
    db.add(version)
    await db.flush()
    db.add(KnowledgeVersionPurpose(source_version_id=version.id, tenant_id=tenant, purpose=PURPOSE))
    db.add(
        KnowledgeChunk(
            id=uuid4(),
            source_version_id=version.id,
            tenant_id=tenant,
            ordinal=0,
            locator=locator,
            passage=passage,
            content_sha256=hashlib.sha256(passage.encode("utf-8")).hexdigest(),
        )
    )
    await db.flush()
    return True


async def answer_for(db: AsyncSession, tenant: UUID, question: str) -> dict[str, Any] | None:
    """The founder's answer that best fits a seller's question, when the workspace has the
    brain on and one fits; else None (Ask Dipak then answers exactly as before). ``alone``
    says whether it is the whole reply or a note above Dipak's own answer."""
    if not await enabled(db, tenant):
        return None
    best: tuple[Fit, str, str] | None = None
    for question_id, passage, _ in await _active(db, tenant):
        interview = BY_ID.get(question_id)
        if interview is None:
            continue
        text = _answer_of(question_id, passage)
        found = fit(question, interview.text, text)
        # Of two that fit equally well the newest answer stands: they come newest first.
        if found and (best is None or (found.alone, found.score) > (best[0].alone, best[0].score)):
            best = (found, question_id, text)
    if best is None:
        return None
    return {"question_id": best[1], "text": best[2], "alone": best[0].alone}


FOUNDER_LABEL = "Founder's answer"
# What the company sells and what it costs (days 3 and 5 of the guide): a general tip never
# stands beside the founder's own words on these, only the way to the lesson.
FACT_DAYS = frozenset({3, 5})
TIP_SENTENCES = 2
# What stands in the tip's place there, so every version of the app has words to show.
GO_BY_FOUNDER = {
    "en": "For this, go by your founder's answer.",
    "hi": "इसमें अपने संस्थापक के जवाब पर चलें।",
    "mr": "यात तुमच्या संस्थापकांच्या उत्तराप्रमाणे चला.",
    "hinglish": "Isme apne founder ke jawab par chalein.",
}


def tip_text(question_id: str, lesson: str) -> str:
    """Dipak's tip under a founder's answer: the lesson's own first two sentences, as they
    are; nothing for prices, discounts and what is sold."""
    question = BY_ID.get(question_id)
    if question is None or question.day in FACT_DAYS:
        return ""
    sentences = re.findall(r"[^.!?\u0964\n]+(?:[.!?\u0964]+[\"'\u2019\u201d)]*|(?=\n)|$)", lesson)
    return " ".join(part.strip() for part in sentences[:TIP_SENTENCES] if part.strip())


def founder_message(
    found: Mapping[str, Any], created_at: str, language: str | None = None
) -> dict[str, Any]:
    """The chat message that answers with the founder's own words, with the question they
    answer; ``language`` is the chat's, so the app labels it in that language (the founder's
    words are never translated)."""
    question = BY_ID.get(found["question_id"])
    return {
        "id": str(uuid4()),
        "role": "assistant",
        "source": "founder",
        "label": FOUNDER_LABEL,
        "text": found["text"],
        "founder_question_id": found["question_id"],
        **({"founder_question": question.text} if question else {}),
        **({"language": language} if language else {}),
        "created_at": created_at,
    }
