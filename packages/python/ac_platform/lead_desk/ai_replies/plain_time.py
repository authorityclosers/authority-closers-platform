"""Whether words settle a time by themselves, so that the program may write it down with nobody
reading them first.

Turned round on purpose: this holds what we know to be plain, never what speaks against a time.
The thought with the time in it may hold nothing but the time, politeness, a yes and the wish to
be called or to visit; every other thought must be plain too: a greeting, a thanks, a question
about the thing itself. One word that isn't here, and a person sets the time with one tap.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable, Iterator
from datetime import datetime
from typing import Final

from ac_platform.lead_desk.ai_replies import intent, when


def _set(*words: str) -> frozenset[str]:
    return frozenset(intent.plain(" ".join(words)).split())


def _words(*patterns: str) -> re.Pattern[str]:
    # Their words come without the dot under a letter (``intent.plain``).
    whole = unicodedata.normalize("NFC", "|".join(patterns)).replace("\u093c", "")
    return re.compile(rf"(?<!\S)(?:{whole})(?!\S)")


_POLITE: Final = _set(
    "please pls plz plss plzz kindly thanks thank thankyou thanx thx ty you u sir sirji madam",
    "maam ma'am mam bhai bhaiya bhau dada tai ji jee hi hii hello hey namaste namaskar bye",
    "dhanyavad shukriya aabhar कृपया प्लीज धन्यवाद शुक्रिया आभार सर मैडम मॅडम भाई भैया भाऊ दादा",
    "ताई जी नमस्ते नमस्कार हेलो हाय हॅलो",
)
_YES: Final = _set(
    "yes yeah yep yup yess ok okay okk okey oky sure right correct perfect fine done agreed",
    "exactly definitely certainly absolutely great good better best nice super cool alright works",
    "suits possible convenient comfortable confirm confirmed final free available haan haa han",
    "ha hanji haanji sahi",
    "theek thik thk theekh barobar ho hoy nakki nakkich bilkul pakka pakki zaroor zarur jarur",
    "jaroor avashya chalega chalegi chalel chalelch jamel jamega jamnar acha accha achha achchha",
    "acchi achi badhiya mast chan chaan changla changle changli uttam mokla mokli हाँ हां हा जी",
    "सही ठीक बरोबर हो होय नक्की बिल्कुल बिलकुल पक्का पक्की जरूर अवश्य चलेगा चलेगी चालेल जमेल",
    "जमेगा जमणार अच्छा अच्छी बढ़िया मस्त छान चांगले चांगली चांगला चांगलं उत्तम ओके परफेक्ट डन यस",
    "कन्फर्म कंफर्म फाइनल फ्री खाली मोकळा मोकळी उपलब्ध",
)
# Who, and the small words that carry nothing by themselves.
_SMALL: Final = _set(
    "i i'm im i'll we we're we'll me us it it's its that that's thats this is am are be will",
    "shall can do the a an for so then also too only just and on in at main mai mein hum mi aamhi",
    "amhi ami aapan apan aap tumhi mujhe mujhko hume humein hamein humko mala amhala aamhala hai",
    "h he hain hoon hu hun hoo aahe ahe aahet ahet aahot bhi hi kya ka ko sirf fakt fakta phakt",
    "tab मैं हम मी आम्ही आपण आप तुम्ही मुझे मुझको हमें हमको मला आम्हाला है हैं हूं हूँ आहे आहेत",
    "आहोत भी ही क्या का को सिर्फ फक्त",
)
_WISH: Final = _set(
    "call callback ring phone talk speak connect meet visit visiting come coming join demo want",
    "survey सर्वे सर्व्हे",
    "wish like love prefer let's lets book schedule arrange fix fixed keep set someone somebody",
    "anyone person fon kar karo kare karein karen kariye karna kijiye kijiyega kara karaa karun",
    "do dijiye dijiyega dena de lo lijiye karva karwa karao dya dyaa sakte sakta sakti sakenge",
    "shakta shakto shakte chahiye chahta chahte chahti pahije hava havi rakho rakhiye rakhe",
    "rakhein rakhte rakhna rakh theva thevaa thevu aana aane aao aaiye aaunga aaungi aaenge",
    "aayenge aayunga aata aate aati aau yeto yete yeu yein yeen yenar yenaar yaycha yaychay",
    "yayche yayla bhetu bhetuya bhetuyat bhet bhetayla bhetaycha bhetnar milte milenge milna bolu",
    "boluya boluyat bolaycha bolaychay bolayla कॉल फोन बुक फिक्स विजिट व्हिजिट डेमो भेट कर करो",
    "करें करिए करना कीजिए कीजिये करा दो दीजिए दीजिये देना लो लीजिए लीजिये करवा करवाओ द्या सकते",
    "सकता सकती शकता शकतो शकते चाहिए चाहता चाहते चाहती पाहिजे हवा हवी हवे रखो रखिए रखें रखना रख",
    "ठेवा ठेवू आना आने आओ आइए आऊंगा आऊँगा आऊंगी आऊँगी आएंगे आएँगे आता आते आती आऊं येतो येते येऊ",
    "येईन येणार यायचं यायचे यायला भेटू भेटूया भेटूयात भेटायला भेटायचं मिलते मिलेंगे मिलना बोलू",
    "बोलूया बोलूयात बोलायचं बोलायचे बोलायला करून",
    "choose pick select karal कराल",
)
# Beside the time itself.
_TIMES: Final = _set(
    "time timing slot date day one option take around about approx sharp o'clock clock rat raat",
    "samay vel vela velela wala wali wale vala vali ke ki par pe la cha chi che var समय टाइम टाईम",
    "वेळ वेळी वेळेला स्लॉट वाला वाली वाले के की पर पे ला चा ची चे वर रोजी",
)
_BESIDE_TIME: Final = _POLITE | _YES | _SMALL | _WISH | _TIMES
_ALONE: Final = _POLITE | _YES | _SMALL | _WISH

_KIN: Final = (
    r"(?:wife|husband|family|parents|father|mother|dad|mom|brother|sister|son|daughter|kids|"
    r"children|friend|partner)"
)
_KIN_HI: Final = (
    r"(?:wife|patni|husband|pati|family|parivar|papa|mummy|bhai|bayko|navra|aai|baba|पत्नी|पति|"
    r"फैमिली|परिवार|पापा|मम्मी|भाई|बायको|नवरा|आई|बाबा|फॅमिली)"
)
_PLACE: Final = (
    r"(?:site|flat|flats|property|project|plot|showroom|house|apartment|साइट|साईट|फ्लैट|फ्लॅट|"
    r"प्रॉपर्टी|प्रोजेक्ट|प्लॉट|शोरूम|घर|घरे)"
)
# Several words that are plain only together. They are taken out before the single words.
_TOGETHER: Final = _words(
    r"(?:please|pls|plz|let's|lets|let us|can we|could we|can i|shall we) have(?: a| the)?"
    r"(?= (?:free |quick |short |small )?(?:call|visit|demo)(?!\S))",
    r"have (?:a person|someone|somebody|anyone)(?: to)?(?= (?:call|ring|phone)(?!\S))",
    r"let us",
    r"(?:i |we |i'd |we'd )?(?:would )?(?:like|love|prefer|want|wish|happy|glad|ready) to",
    r"i'd (?:like|love|prefer)|we'd (?:like|love|prefer)|would (?:like|love|prefer)",
    r"(?<!i )(?<!we )(?:would|will|should) (?:suit|be (?:fine|good|great|ok|okay|perfect|best|"
    r"better|nice|possible))(?: for (?:me|us))?",
    r"to (?:visit|come|meet|book|schedule|arrange)",
    r"(?:to )?(?:talk|speak) (?:to|with) (?:you|u)",
    r"(?:could|would) (?:you|u|we)|may (?:i|we)|(?:you|u|we) may",
    r"how about|make it",
    r"(?:i |we )?need(?: a| the)?(?= (?:call|callback|visit|demo)(?!\S))",
    r"(?:book|fix|schedule|confirm|arrange|keep) (?:my|our|your)(?= (?:call|visit|demo|slot|"
    r"appointment|meeting)(?!\S))",
    r"(?:free|quick|short|small)(?= (?:call|visit|demo|consultation)(?!\S))",
    r"(?:ask|tell) (?:someone|somebody|your team|your person|a person) to(?= call(?!\S))",
    r"waiting for(?: the| a)?(?= call(?!\S))",
    r"be there|see (?:you|u)(?: (?:then|there))?",
    r"for sure|of course|all right|sounds (?:good|great|fine|perfect|ok|okay)",
    r"(?:ok|okay|fine|good|great|alright) with (?:me|us)|go (?:with|for)",
    r"give (?:me|us)(?: a)?(?= (?:quick |short )?(?:call|ring)(?!\S))",
    r"(?:i |we )?(?:will |shall )?(?:get|come|join|connect|talk|speak|discuss) on (?:a |the )?call",
    # Hindi and Marathi
    r"(?:mere|hamare|humare|मेरे|हमारे) (?:liye|लिए)",
    r"(?:majh?ya|mazya|amchya|aamchya|माझ्या|आमच्या) ?(?:sathi|saathi|साठी)|माझ्यासाठी|"
    r"आमच्यासाठी|majhyasathi|mazyasathi|amchyasathi",
    r"(?:theek|thik|sahi|accha|acha|achha|best|perfect|badhiya|chan|barobar|ठीक|सही|अच्छा|"
    r"बढ़िया|बेहतर|बेस्ट) (?:rahega|rahegi|hoga|hogi|vatel|asel|रहेगा|रहेगी|होगा|होगी|वाटेल|असेल)",
    r"(?:chalega|chalegi|chalel|hai|aahe|ahe|karo|kara|kijiye|चलेगा|चालेल|है|आहे|करो|करा) (?:na|"
    r"ना)$",
    r"aa (?:jaunga|jaungi|jaenge|jaayenge|jayenge|jau|jaun|jao|jaiye|jana|sakta|sakte|sakti|"
    r"raha|rahi|rahe|jata|jate|jati)|"
    r"आ (?:जाऊंगा|जाऊँगा|जाऊंगी|जाएंगे|जाएँगे|जाऊं|जाओ|जाइए|जाना|सकता|सकते|सकती|रहा|रही|रहे|"
    r"जाता|जाते)",
    r"mil (?:sakte|sakta|sakti|lete)|मिल (?:सकते|सकता|सकती|लेते)",
    r"(?:(?:aapse|tumchyashi|आपसे|तुमच्याशी) )?(?:baat|बात) (?:kar|karte|karna|karni|karenge|"
    r"karein|kare|karo|kar sakte|kar lete|kar lenge|ho sakti|kara dijiye|kara do|karva do|कर|"
    r"करते|करना|करनी|करेंगे|करें|करो|कर सकते|कर लेते|कर लेंगे|हो सकती|करा दीजिए|करा दो)",
    r"(?:free|available|khali|फ्री|खाली|उपलब्ध) (?:rahunga|rahungi|rahenge|hounga|hoga|asen|asel|"
    r"रहूंगा|रहूँगा|रहूंगी|रहेंगे|असेन|असेल)",
    r"(?:de|le|दे|ले) (?:do|dijiye|lo|lijiye|दो|दीजिए|लो|लीजिए)",
    r"call (?:karun|karoon) (?:dya|ghya)|कॉल करून (?:द्या|घ्या)",
    r"(?:kar|कर) (?:lena|dena|लेना|देना)",
    r"(?:visit|विजिट|व्हिजिट) (?:kar(?:unga|ungi|enge|un|u|nar)|कर(?:ूंगा|ूँगा|ूंगी|ूँगी|ेंगे|ेन|णार))",
    r"(?:vel|वेळ) (?:aahe|ahe|आहे)|(?:time|samay|टाइम|टाईम|समय) (?:hai|है)",
    r"(?:din ke|दिन के|subah ke|shaam ke|sham ke|सुबह के|शाम के)",
    r"(?:for )?(?:only |just |sirf )?\d{1,2}(?: ?(?:-|to) ?\d{1,2})? ?(?:min|mins|minutes|मिनट|"
    r"मिनिटे|मिनिटं)",
)
# A question that names nothing against the time: "2 pm ho sakta hai?"
_CAN_IT_BE: Final = _words(
    r"ho (?:sakta|sakti|sakega|payega)(?: (?:hai|h|kya))*|हो (?:सकता|सकती|सकेगा|पाएगा)"
    r"(?: (?:है|क्या))*|hou? (?:shakta|shakte|shakel)(?: ka)?|होऊ (?:शकते|शकेल)(?: का)?"
)
_COMES: Final = _words(
    r"visit|visiting|come|coming|meet|see|"
    r"aana|aane|aao|aaiye|aaunga|aaungi|aaenge|aayenge|aayunga|aata|aate|aati|aau|aa \S+|yeto|yete|"
    r"yeu|yein|yeen|yenar|yenaar|yaycha|yaychay|yayche|yayla|bhet\S*|dekhn\S+|bagh\S+|pah\S+|"
    r"विजिट|व्हिजिट|भेट\S*|आना|आने|आओ|आइए|आऊंगा|आऊँगा|आऊंगी|आऊँगी|आएंगे|आएँगे|आता|आते|आती|आऊं|आ \S+|"
    r"येतो|येते|येऊ|येईन|येणार|यायचं|यायचे|यायला|देखन\S+|बघ\S+|पाह\S+"
)
# Only with a word for coming: "with my family", "at your office", "to see the flat".
_WITH_COMING: Final = _words(
    rf"(?:along )?with (?:my |our |the )?{_KIN}(?: members)?",
    rf"{_KIN_HI} (?:ke saath|ke sath|sobat|barobar|के साथ|सोबत|बरोबर)|{_KIN_HI}(?:सोबत|बरोबर|sobat)",
    rf"(?:at|to|in) (?:the |your |ur )?{_PLACE}",
    r"(?:(?:at|to|in) )?(?:your|ur) (?:office|shop|store|clinic|place|centre|center|school|class)",
    rf"(?:to )?see (?:the |your |it|this )?(?:{_PLACE})?|(?:to|can (?:i|we)) see a {_PLACE}",
    rf"visit (?:the |your )?{_PLACE}|(?:to|can (?:i|we)) visit a {_PLACE}|"
    rf"{_PLACE} (?:visit|विजिट|व्हिजिट)",
    r"(?:aapke|apke|aapki|tumchya|आपके|आपकी|तुमच्या) (?:office|shop|clinic|site|flat|showroom|"
    r"yahan|kade|ऑफिस|ऑफिसला|दुकान|साइट|साईट|यहां|यहाँ|कडे)",
    rf"(?:{_PLACE} (?:ko |la |को |ला )?)?(?:dekhne|baghayla|baghaila|pahayla|pahaila|देखने|बघायला|"
    r"पाहायला|पहायला)",
    rf"{_PLACE} (?:ko |la |को |ला )?(?:dekhna|dekhni|baghaycha|baghaychay|pahaycha|देखना|देखनी|"
    r"बघायचा|बघायचं|बघायचे|पाहायचा|पाहायचं)",
    rf"{_PLACE} (?:pe|par|var|पे|पर|वर)|साइटवर|साईटवर",
)
_A_THING: Final = (
    r"(?:call|phone|fon|visit|survey|सर्वे|सर्व्हे|demo|callback|कॉल|फोन|विजिट|व्हिजिट|डेमो|भेट)"
)
# Known words that together say something else: their own call, one they are on, a time they lack.
_NOT_SO: Final = _words(
    r"(?:call|ring|phone) (?:you|u|your)",
    r"(?<!you )(?<!u )(?<!someone )(?<!somebody )(?<!person )will (?:call|ring|phone)",
    r"(?:i|we|i'm|we're|i'll|we'll|i'd|we'd)(?: (?:am|are|will|can|shall|would|want|wish|like|"
    r"love|prefer|need|to|also|only|just))*"
    r" (?:call|ring|phone|callback)",
    r"can (?:i|we) (?:call|ring|phone)",
    r"(?:main?|mai|hum|mi|aamhi|amhi|मैं|हम|मी|आम्ही) (?:\S+ ){0,4}(?:call|phone|fon|कॉल|फोन) "
    r"(?:kar(?!a|o)\S*|कर(?!ा|ो)\S*)",
    r"(?:call|phone|fon|कॉल|फोन) (?:kar|कर) (?:sakta|sakti|सकता|सकती)",
    r"(?:call|phone|fon|कॉल|फोन) (?:karna|karun|करना) (?:hai|h|aahe|chahta|chahti|है|आहे|चाहता|"
    r"चाहती)",
    r"(?:will|'ll|i'll|we'll|can|i|we|to) confirm",
    r"(?:confirm|final|कन्फर्म|कंफर्म) (?:karna|karun|karte|करना)",
    r"(?:take|need|want|lena) (?:some |a )?time",
    r"(?<!ka )(?<!का )(?:time|samay|vel|समय|टाइम|टाईम|वेळ) (?:chahiye|pahije|hava|चाहिए|पाहिजे|"
    r"हवा|हवी)",
    r"(?:kya|क्या) (?:hai|है)|(?:ho|हो) (?:sakta|sakti|sakenge|सकता|सकती)",
    r"(?:is|am|are) (?:a |the )?(?:visit|demo|call|date)",
    r"the$|th[ai]",  # Hindi: what was, or could have been
    r"^(?:ka|का)|^(?:kya|क्या)$|^about",  # "Why?", "What?"
    r"(?:are |r )?(?:you|u) sure",
    rf"{_A_THING} (?:fix|fixed|set|confirm|confirmed|final|फिक्स) (?:hai|h|aahe|है|आहे)",
)
_SURE: Final = _words(r"sure|confirmed|final|pakk[ai]|nakki|पक्का|पक्की|नक्की")
_MAY_BE: Final = _words(r"may be")
_IN_ONE: Final = _words(r"(?:on|in) (?:a |the )?(?:call|phone|visit|demo)")
# "Meeting tomorrow at 5" may be another one: it counts when they ask us to set it.
_MEETING: Final = _words(r"meeting|appointment|मीटिंग|अपॉइंटमेंट|अपॉईंटमेंट")
_SETS_IT: Final = _words(
    r"book|fix|schedule|arrange|keep|set|let's|lets|let us|"
    r"rakho|rakhiye|rakhe|rakhein|rakhte|rakh|theva|thevaa|thevu|kar do|kar dijiye|karo|kara|"
    r"karein|रखो|रखिए|रखें|रख|ठेवा|ठेवू|कर दो|कर दीजिए|करो|करा|करें|बुक|फिक्स"
)
# "Call hai kal 5 baje", "kal 5 baje visit hai": one they have.
_HAS_ONE: Final = _words(
    rf"{_A_THING}(?: (?:pe|par|var|la|ka|पर|पे|वर|ला|का|bhi|hi|भी|ही))* (?:hai|h|he|hain|hoon|hu|"
    rf"hun|aahe|ahe|is|am|are|है|हैं|हूं|हूँ|आहे)(?! (?:kya|ka|ok|okay|fine|good|possible|क्या|का)"
    r"(?!\S))"
)

# Known words, and what they say together is no yes to the time.
_OTHERWISE: Final = _words(
    r"last (?:date|day)|is (?:the |my |our )?last$",
    r"(?:will|shall) (?:i|we) be|am i(?! am)|are we (?:free|available)",
    r"(?:kya|क्या) (?:main?|mai|hum|मैं|हम) (?:free|available|khali|फ्री|खाली)|"
    r"(?:main?|mai|hum|मैं|हम) (?:free|available|khali|फ्री|खाली) (?:hoon|hu|hun|hain|हूं|हूँ|हैं) "
    r"(?:kya|क्या)",
    r"(?:you|u) want",
)
# The same, over a comma or a full stop: "Yeah, right. Friday 11", "I'm done".
_NO_YES: Final = _words(
    r"(?:yeah|yea|ya|yah|oh) right",
    r"(?:i'm|im|i am|we're|we are) (?:all |so |just )?done",
)
# "Friday 11", then "ek minute": wait. A call of a minute is something else.
_HOLD_ON: Final = _words(r"(?:ek|ik|one|a|1|एक) ?(?:min|mins|minute|minutes|minit|मिनट|मिनिट)")
_TALKS: Final = _words(r"call|phone|fon|talk|baat|bol\S*|कॉल|फोन|बात|बोल\S*")

# ----- the thoughts beside the time ----------------------------------------------------------

_FINE_WHOLE: Final = _words(
    r"^(?:no|not a) (?:problem|problems|issue|issues|worries|prob)$",
    r"^(?:koi baat|koi dikkat|koi problem|kahi harkat|harkat|kahi problem) (?:nahi|nahin|nhi)$",
    r"^(?:कोई बात|कोई दिक्कत|काही हरकत|हरकत) (?:नहीं|नाही)$",
    r"^good (?:morning|afternoon|evening|day)$",
    r"^how are you$|^hope you are (?:well|fine|good)$",
    r"^(?:see you|see u|talk soon|see you soon|looking forward(?: to it)?)$",
    r"^my name is \S+(?: \S+)?$|^mera naam \S+(?: \S+)? (?:hai|h)$",
    r"^(?:maz[ae]|majh[ae]) na[av]v? \S+(?: \S+)?(?: (?:aahe|ahe))?$",
    r"^मेरा नाम \S+(?: \S+)? है$|^माझ[ें]\S* नाव \S+(?: \S+)?(?: आहे)?$",
    rf"^(?:my |our )?{_KIN} (?:will|is|are) (?:also (?:come|coming|join|joining|listen)|"
    r"(?:come|coming|join|joining|listen)(?: in)? (?:also|too|along|with (?:me|us)))$",
    rf"^(?:meri |mere |mera |मेरी |मेरे |मेरा )?{_KIN_HI} (?:bhi|भी) (?:saath |साथ )?"
    r"(?:aayegi|aayega|aayenge|aa rahi hai|aa rahe hai|aa rahe hain|आएगी|आएगा|आएंगे|आएँगे|"
    r"आ रही है|आ रहे हैं)$",
    rf"^(?:majhi |mazi |maze |majhe |माझी |माझे |माझा )?{_KIN_HI} (?:pan|suddha|hi|पण|सुद्धा|ही) "
    r"(?:yeil|yetil|yenar|yenar aahe|येईल|येतील|येणार|येणार आहे|येणार आहेत)$",
    r"^(?:i (?:only |just )?have |only |just |sirf |fakta? |mere paas |majhyakade )*\d{1,2}"
    r"(?: ?(?:-|to|te|se|ते|से) ?\d{1,2})? ?(?:min|mins|minutes?|मिनट|मिनिट\S*)"
    r"(?: (?:hai|hain|aahet|ahet|है|हैं|आहेत|only|free))*$",
)
# What they ask about beside the time, and the words of such a question.
_THINGS: Final = _set(
    "parking price prices pricing rate rates cost costs fee fees charge charges emi loan loans",
    "bank banks address location map brochure photo photos pics pictures video videos detail",
    "details info information layout amenities possession carpet area size sizes subsidy warranty",
    "syllabus batch batches timings course courses website link catalogue catalog pdf project",
    "projects flat flats bhk property properties plot plots service services trial app product",
    "products quotation quote payment pay school metro station ready new nearby near kimat kimmat",
    "bhav patta pata पार्किंग कीमत किंमत रेट दर भाव फीस फी लोन बैंक बँक पता पत्ता लोकेशन ब्रोशर",
    "फोटो फोटोज वीडियो व्हिडिओ जानकारी माहिती डिटेल डिटेल्स फ्लैट फ्लॅट प्रोजेक्ट लिंक वेबसाइट",
    "वेबसाईट सब्सिडी सबसिडी कोर्स बैच बॅच ईएमआय ईएमआई",
)
_ASKING: Final = _set(
    "is are there any the a an what what's which how much many far do does you u your ur with",
    "work we tell me us about send share show give explain please pls plz also too and of for in",
    "on it its this that know want need to per where kya hai h hain kitna kitni kitne kahan kaha",
    "ka ki ke ko mein me bata bataiye batao batana bataye do dijiye bhejo bhej bhejiye bhejna",
    "bhejein dikhao mujhe hume bhi aahe ahe aahet kiti kuthe kay sanga sangal pathva pathava dya",
    "mala amhala suddha baare baddal chahiye pahije sir madam ji hoon hu क्या है हैं कितना कितनी",
    "कितने कहां कहाँ का की के को में बता बताइए बताओ बताना बताएं दो दीजिए भेजो भेज भेजिए भेजें",
    "दिखाओ मुझे हमें भी आहे आहेत किती कुठे काय सांगा पाठवा द्या मला आम्हाला सुद्धा बारे बद्दल",
    "चाहिए पाहिजे सर मैडम जी हूं हूँ कृपया ची चा चे",
)
_WHAT_SIZE: Final = (
    r"\d(?:\.5)? ?(?:bhk|rk|बीएचके)",
    r"(?:budget|बजट|बजेट) (?:is |hai |of |है )?(?:around |about |up ?to )?\d+(?:\.\d+)? ?(?:lakhs?|"
    r"lacs?|cr|crores?|k|l|लाख|करोड़|कोटी)",
)
_SIZE: Final = _words(*_WHAT_SIZE)
_ABOUT: Final = _words(
    *_WHAT_SIZE,
    r"first (?:part|instalment|installment)",
    r"i (?:want|need|am looking for|am interested in)|i'm (?:looking for|interested in)|"
    r"do (?:you|u) have|does it have",
)
# A line without its question mark: this tells that they ask, and say nothing of their own day.
_ASKS_FOR_IT: Final = _words(
    r"what|what's|which|how (?:much|many|far)|tell|send|share|show|give|explain|want|need|"
    r"looking|interested|kya|kitn[aei]|kahan|kaha|bata\S*|bhej\S*|dikhao|kiti|kuthe|kay|sang\S*|"
    r"path[ae]?v\S*|chahiye|pahije|क्या|कितन\S*|कहां|कहाँ|बता\S*|भेज\S*|दिखाओ|किती|कुठे|काय|सांगा|"
    r"पाठवा|चाहिए|पाहिजे"
)

# Pictures people put under a plain message. Any other may say the opposite.
_FACES: Final = frozenset(
    "👍👌🙏😊🙂😀😃😄😁☺✅✔💯🤝👋❤🎉📞☎📅📆🏠🌹💐✨⏰🕐🕑🕒🕓🕔🕕🕖🕗🕘🕙🕚🕛🇮🇳"
)
# Faces made of signs: the glad ones go, and what stays of any other leaves the time to a person.
_GLAD: Final = re.compile(r"(?<!\S)[:;=]['\u2019]?-?[)dD](?!\w)|(?<=[^\s\d])[:;]-?\)")
_SIGNS: Final = re.compile(
    r"[:;=]['\u2019*]?-?[()\[\]{}<>/\\|@#$*]|[()\[\]{}/\\|]-?['\u2019]?[:;=]|(?<!\S):['\u2019-]|"
    r"[-.oOtTuUxX>!]_[-.oOtTuUxX<!]|-\.-|(?<!\w)([tTxX])\.\1(?!\w)|[<>\\=^]|(?<!\S)[:;=]-?[a-zA-Z0](?!\w)"
)
_CUT: Final = re.compile(
    r"[^,;!?\n\u0964\u0965|.]+(?:\.(?=\d)[^,;!?\n\u0964\u0965|.]+)*(?P<end>[,;!?\n\u0964\u0965|.\s]*)"
)
_AND: Final = re.compile(r"(?<!\S)(?:and|aur|ani|aani|&|और|आणि)(?!\S)")
_MARKS: Final = re.compile(
    r"[()\"\u201c\u201d*_\u2026]+|(?<!\d)[:\-\u2013\u2014]+|[:\-\u2013\u2014]+(?!\d)"
)
_FIRST_OR_SECOND: Final = _words(
    r"(?:the |number )?(?:first|second|1st|2nd|last)(?: (?:one|time|slot|option|date))?",
    r"(?:pehl[aie]|dusr[aie]|doosr[aie]|pahil[aie]) (?:wal[aie]|val[aie]|time|slot|vel)|"
    r"pehla|pehli|dusra|dusri|doosra|doosri|pahila|pahili|pahile",
    r"(?:पहल[ाेी]|पहिल[ाेी]|दूसर[ाेी]|दुसर[ाेी]) (?:वाल[ाेी]|समय|टाइम|टाईम|वेळ|स्लॉट)|"
    r"पहला|पहली|पहिला|पहिली|दूसरा|दूसरी|दुसरा|दुसरी",
)


def _thoughts(text: str) -> Iterator[tuple[str, bool]]:
    """Their thoughts one by one, and whether each is asked."""
    for match in _CUT.finditer(when.tidy(intent.plain(text))):
        parts = _AND.split(match.group(0)[: match.start("end") - match.start()])
        for part in parts:
            said = when.spelled(_MARKS.sub(" ", part))
            if said:
                yield said, "?" in match.group("end")


def _clear_faces(text: str) -> bool:
    signs = _GLAD.sub(" ", text)
    if "~" in signs or signs.count("(") != signs.count(")") or _SIGNS.search(signs):
        return False
    return all(one in _FACES for one in text if unicodedata.category(one) == "So")


def _known(said: str, asked: bool, words: frozenset[str]) -> bool:
    """Nothing but words we know stands in it, and they say what they seem to say."""
    comes = bool(_COMES.search(said))
    if _MEETING.search(said):
        if not (_SETS_IT.search(said) or asked):
            return False
        said = _MEETING.sub(" call ", said)
    said = " ".join(said.split())
    if asked or re.search(r"(?<!\S)(?:kya|ka|क्या|का)$", said):
        said = _CAN_IT_BE.sub(" ", said)
    said = " ".join(said.split())
    if comes:
        said = _WITH_COMING.sub(" ", said)
    if asked and _SURE.search(said):
        return False  # "Tomorrow at 5, sure?" asks us
    before = " ".join(said.split())
    said = " ".join(_TOGETHER.sub(" ", before).split())
    if _NOT_SO.search(before) or any(one.search(said) for one in (_NOT_SO, _HAS_ONE, _IN_ONE)):
        return False
    return words.issuperset(said.split())


def _of_the_thing(said: str, asked: bool) -> bool:
    """A question or a wish about what is sold, and nothing about the time."""
    rest = set(_ABOUT.sub(" ", said).split())
    if rest - _THINGS - _ASKING:
        return False
    if _SIZE.search(said):
        return True
    return bool(rest & _THINGS) and (asked or bool(_ASKS_FOR_IT.search(said)))


def _plain_thought(said: str, asked: bool, *, offered: bool) -> bool:
    if _HOLD_ON.search(said) and not _TALKS.search(said):
        return False
    if _FINE_WHOLE.search(said) or _of_the_thing(said, asked):
        return True
    if _MAY_BE.search(said) or _OTHERWISE.search(said) or when.over(said):
        return False  # "5 may be" is no day in May, "last Friday 11" is over
    rest = when.without_a_while(said)
    if offered:
        # Before the day and the hour: the "2nd" is none.
        rest = " ".join(_FIRST_OR_SECOND.sub(" ", rest).split())
    rest = when.without_time(rest)
    if rest == said:
        return _known(said, asked, _ALONE)
    return not rest or _known(rest, asked, _BESIDE_TIME)


def one_time(texts: Iterable[str], now: datetime) -> bool:
    """These messages name one day and one hour at most. "Thursday 4 is good, Friday 11 is
    better" and "Friday 11", then "Saturday": which one they mean, they tell a person."""
    said = [
        thought
        for text in texts
        for thought, asked in _thoughts(_GLAD.sub(" ", text))
        if not (_FINE_WHOLE.search(thought) or _of_the_thing(thought, asked))
    ]
    return when.one_time(said, now)


def settles(texts: Iterable[str], *, offered: bool = False) -> bool:
    """Nothing in these messages leaves the time in them open. ``offered``: "the second one" and
    a bare number answer the times we offered."""
    return all(
        _clear_faces(text)
        and not _NO_YES.search(" ".join(said for said, _ in _thoughts(text)))
        and all(
            _plain_thought(said, asked, offered=offered)
            for said, asked in _thoughts(_GLAD.sub(" ", text))
        )
        for text in texts
    )
