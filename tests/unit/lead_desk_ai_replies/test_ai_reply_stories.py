"""A no, a story about somebody else, a question about money back, and a complaint about us:
four things that sound alike. Every line is made up."""

from __future__ import annotations

from typing import Final

import pytest

from ac_platform.lead_desk.ai_replies import intent, rules
from tests.unit.lead_desk_ai_replies.businesses import HOMES

# An "if" about later or about need takes nothing back.
NO: Final = (
    "Not interested. If I need it I will contact you",
    "Not interested, agar zarurat padi to batata hu",
    "मुझे दिलचस्पी नहीं है, अगर ज़रूरत हुई तो बताऊँगा",
    "No thanks. I don't know if this is a scam",
    "Interested nahi hu bhai, agar kabhi chahiye hoga to bolunga",
    "मला interest नाही, जर गरज लागली तर सांगेन",
    "Not interested right now. If I need it I will write to you.",
    "Not interested, if you message again I will block you",
    "Agar zarurat hui to bataunga, abhi interested nahi hu",
    "If I ever need it I'll write, but not interested",
    "Interest nahi, garaj lagli tar sangen",
    "Not interested, if anything changes I will tell you",
    "kahin aur le liya",
    "dusre se le liya",
    "joined another class",
    "dusri company se kar liya hai",
    "Not interested, will contact if required",
    "No thanks, I will call you if needed",
    "abhi interest nahi hai, jab zarurat hogi tab batayenge",
    "इंटरेस्ट नहीं है, कभी ज़रूरत पड़ी तो मैसेज करूंगा",
    "नको, गरज पडली तर मीच मेसेज करेन",
    "interest nahi bhai. agar mood bana to message karunga",
    "Not interested in this at all. Let me know if you sell bricks",
    "हमें ज़रूरत नहीं है, अगर आगे कभी लगा तो बताएंगे",
    "nako, lagla tar sangto",
    "We don't need this. If something changes we will come back",
    "No interest. Please don't mind if I don't reply",
)
# The "if" is the reason of the no, or it is the story of a course that did not help.
OPEN: Final = (
    "if it is only talk I am not interested",
    "If it is only talk, I'm not interested",
    "agar sirf baatein hain to interest nahi",
    "Not interested if it is only theory",
    "अगर सिर्फ बातें हैं तो मुझे इंटरेस्ट नहीं",
    "जर फक्त गप्पा असतील तर इंटरेस्ट नाही",
    "If you can't show anything then no thanks",
    "Not interested, if it's just another course",
    "Dusra course liya tha, fayda nahi hua",
    "Dusra course liya tha team ke liye pichle saal, fayda nahi hua. Trainer ka phone bhi band "
    "aata hai ab",
    "dusre course me paisa doob gaya",
    "pehle ek dusre course me 50k doob gaye",
    "maine dusra course liya tha, fayda nahi hua",
    "took another course last year, it did not help",
    "joined another program before, waste of money",
    "दूसरे कोर्स में पैसा डूब गया",
    "Not interested now, but if you have something for teams tell me",
    "already bought a crm, nobody uses it",
    "Agar result nahi dikha sakte to interest nahi hai",
    "If it's all online then not interested",
    "जर फक्त थिअरी असेल तर मला नको",
    "not interested unless you can show me one example",
    "agar recording hi milegi to nahi chahiye",
    "I took another training two years ago and nothing changed",
    "dusri agency li thi, sab paisa barbad",
    "आधी दुसरा कोर्स केला होता, काही उपयोग झाला नाही",
    "pehle dusre trainer ko liya tha, kuch nahi badla",
)
# Their earlier trainer, their own man, their customers.
ANOTHER: Final = (
    "आधी एका एजन्सीला सव्वा लाख दिले होते पेशंट आणून देतो म्हणाले आणि काहीच झालं नाही फोन पण "
    "उचलत नव्हते नंतर, आता तुम्ही वेगळं काय करता ते सांगा",
    "उसमें बड़े-बड़े वादे किए थे, पर काम का कुछ नहीं सिखाया और बाद में कोई जवाब भी नहीं देता था।",
    "Giraik design baghun jatat ani nantar phone ch uchlat nahit. Rate paryant sagla neet "
    "chalta. Kay karaycha?",
    "दाम तक तो बात ठीक चलती है, उसके बाद फोन ही नहीं उठाते",
    "Trainer ka phone bhi band aata hai ab",
    "I have hired nine sales guys in two years and every one of them left or did nothing, one "
    "recruitment agency took money for four of them and vanished",
    "Aadhi eka trainer ne purna fee ghetli ani don divsat band kela",
    "The last agency cheated me",
    "mere salesman jhooth bolte hain register me",
    "My last sales manager was a fraud, he took the client list",
    "ek bande ne 35000 liye aur recordings de di, fraud tha",
    "पिछले ट्रेनर ने पैसे लिए और भाग गया",
    "maza eka employee ne fasavla, client gheun gela",
    "customers rate puch ke gayab ho jate hai",
    "they never picked up the phone after I paid them",
    "पहले वाले ने धोखा दिया",
    "वो लोग पैसे लेकर फोन नहीं उठाते थे",
    "Pichle consultant ne 2 lakh liye aur ek PDF pakda diya",
    "hamare purane sales manager ne data chura liya, dhokha diya",
    "My staff lies to me about follow ups",
    "त्या माणसाने पैसे घेतले आणि फोन उचलणं बंद केलं",
    "एका कंपनीने फसवलं होतं आम्हाला",
    "एक ट्रेनर ने बहुत बेवकूफ बनाया",
    "I was cheated by an agency two years back",
    "client quotation gheun gelyavar phone uchlat nahi",
    "ग्राहक भाव ऐकून परत फोन उचलत नाहीत",
    "buyers just disappear after the site visit, nobody answers",
    "The recruiter gave me useless people",
    "mera salesman bilkul bekaar hai",
    "pehle wale trainer ka course bakwas tha",
    "My last CRM was a waste of money, nobody used it",
    "vo log bas bade bade vaade karte the",
    "he took the advance and ran away",
)
MONEY_BACK: Final = (
    "Aawadla nahi tar paise parat miltat ka?",
    "पसंद नहीं आया तो पैसा वापस मिलेगा?",
    "if I am not happy, can I get a refund?",
    "money back guarantee hai kya?",
    "agar kaam nahi kiya to paisa wapas?",
    "पैसे परत मिळतात का?",
    "is there a refund if it doesn't work?",
    "refund policy kya hai",
    "काम नाही झालं तर पैसे परत कराल का?",
    "will I get my money back if it doesn't suit us?",
    "pasand nahi aaya to refund milega?",
    "Do I get my money back if it fails?",
    "agar pasand na aaye to paise wapas milte hai kya",
    "काम पसंद नहीं आया तो पैसे लौटाओगे?",
    "what if it doesn't work, any refund?",
    "Refund milta hai?",
    "Refund aahe ka nahi awadla tar?",
)
ABOUT_US: Final = (
    "Kisi ne call nahi kiya abhi tak. Aise business karte ho?",
    "I want my money back",
    "mera paisa wapas karo",
    "You people cheated me",
    "nobody called me, you promised a call",
    "tumhi fasavla mala",
    "aap log fraud ho",
    "refund my payment",
    "maine paisa diya tha, refund kab milega?",
    "तुमच्याकडून कोणी फोनच केला नाही",
    "Your service is pathetic",
    "I paid you last month and nothing happened",
    "मेरे पैसे वापस चाहिए",
    "Refund kab milega?",
    "mujhe refund chahiye",
    "I am very disappointed with your team",
    "तुम्ही फसवलं मला",
    "nobody replied to my form",
    "this is a scam, you people are thieves",
    "koi reply nahi karta yahan",
    "2 din se wait kar raha hu, koi call nahi aaya",
    "तुमची टीम फोन उचलत नाही",
    "maze paise parat dya",
    "आपकी कंपनी ने झूठ बोला",
    "What rubbish, how many times should I ask?",
    "I filled your form and no one called",
)


@pytest.mark.parametrize("said", NO)
def test_a_no_with_an_if_about_later_is_a_no(said: str) -> None:
    assert rules.before(said, HOMES, window_open=True).reason in ("not_interested", "may_stop")


@pytest.mark.parametrize("said", OPEN)
def test_a_no_that_hangs_on_something_stays_open(said: str) -> None:
    assert not intent.not_interested(said)
    assert rules.for_a_person(said) is None


@pytest.mark.parametrize("said", ANOTHER)
def test_a_bad_time_with_somebody_else_is_no_complaint_about_us(said: str) -> None:
    assert rules.for_a_person(said) is None and not intent.not_interested(said)


@pytest.mark.parametrize("said", MONEY_BACK)
def test_a_question_about_money_back_before_buying_is_no_complaint(said: str) -> None:
    assert intent.asks_money_back(said) and rules.for_a_person(said) is None


@pytest.mark.parametrize("said", ABOUT_US)
def test_what_is_said_about_us_stays_a_persons(said: str) -> None:
    assert rules.for_a_person(said) in ("complaint", "payment")


def test_who_threatens_to_block_gets_nothing_automatic() -> None:
    said = "Not interested, if you message again I will block you"
    assert rules.before(said, HOMES, window_open=True).reason == "may_stop"
