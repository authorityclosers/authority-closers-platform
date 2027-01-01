"""How a seller's question is matched to the questions the founder has answered.

Sellers type as they speak: English, Hindi and Marathi in Latin letters ("fees kitni hai"),
Devanagari, short, with endings and spellings of their own. A word counts as the same when it
is the same word in another ending, stands for the same idea in ``_SAME_WORDS``, or sounds the
same across the two scripts ("placement", "प्लेसमेंट").

It stays strict: an answer about something else is worse than none. ``fit`` says ``alone``
only when the same thing was asked; a doubtful fit is offered as the closest answer.
Nothing here reads the database or knows who asks.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from functools import lru_cache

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
    aapki apki apka apko apke humara humari humare hamko humko humse bhai bhaiya mam plz pls kindly
    chaiye chahie chahye btao bta btana bataiye batado batana kese kesa kesi konsa konse konsi
    kaunsa kaunse kaunsi milta milti milte milegi milenge milna milo mile milel milnar milte milto
    milat miltat denge dete detat dyave asel asnar asto aste astat ahet aahet aahes naahi hoti hoge
    lagte lagti lagega lagegi lagenge lagtat lagtil lagel chalega chalegi chalel karwa karwana karte
    karave krta kela keli kele dekhe dekhna dekho sakenge sakega sakegi sako yeto yete yeil hy kia
    konsaa bol raha puchh hota waha yaha uthta liye jaye jaega jayega jayegi
    मिळते मिळतो मिळतात मिळेल मिळणार मिळतं मिलता मिलती मिलते मिलेगा मिलेगी मिलेंगे मिलना लागतो लागते
    लागतात लागेल लागतील लगता लगती लगते लगेगा लगेगी लगेंगे येते येतो येतात येईल असतो असते असतात
    असेल होईल होणार आपल्या तुमचा तुमची तुमचे तुमच्या आमचा आमची आमचे आमच्या कोणतं कोणता देतात देतो
    देते देंगे सकेंगे सकेगा सकेगी समय वेळ टाइम झाल्यावर झाल्यानंतर संपल्यावर होने होण्या मिळू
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
contract: contracts agreement agreements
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
record: records note notes नोट नोंद*
price: fee fees charge charges cost costs costing kharcha kharch rupees फीस* फ़ीस* फी
price: शुल्क* खर्च* ख़र्च* चार्ज*
cheaper: less reduce reduced lower kam kami कम कमी
pay: bharna bharni bharu bharta bharaychi bharaycha भरना भरनी भरता भरते भरायच* भरू
course: courses program programs programme kors कोर्स* प्रोग्राम* अभ्यासक्रम*
class: classes lecture lectures klas क्लास* लेक्चर* वर्ग तास*
batch: batches baich बैच* बॅच*
placement: placements placed job jobs naukri nokri nokari प्लेसमेंट* प्लेसमेन्ट* नौकरी* नोकरी* जॉब*
salary: salaries package stipend pagar tankhwah vetan सैलरी* पगार* वेतन* तनख्वाह*
certificate: certificates certification certified certi praman प्रमाणपत्र* सर्टिफिकेट* सर्टिफ़िकेट*
document: documents docs doc paperwork kagaz kagaj
document: kagadpatre दस्तावेज* कागदपत्र* कागज* काग़ज* डॉक्युमेंट*
admission: admissions enrol enroll enrolment enrollment
admission: pravesh dakhila एडमिशन* अॅडमिशन* प्रवेश* दाखिला*
join: joining joined joins जॉइन* जॉईन* ज्वाइन*
eligible: eligibility qualification qualifications criteria yogyata patrata योग्यता* पात्रता* पात्र
experience: experienced anubhav अनुभव*
trainer: trainers teacher teachers faculty mentor shikshak ट्रेनर* शिक्षक* टीचर*
teach: teaches teaching taught padhate padhaya sikhate
teach: shikavtat पढ़ाते पढ़ाया पढाते सिखाते शिकवतात शिकवता
student: students learner learners vidyarthi स्टूडेंट* विद्यार्थी* विद्यार्थ्य* छात्र*
language: languages bhasha bhaasha भाषा* भाषे*
where: address addresses location located kidhar pata patta पता पत्ता किधर एड्रेस* लोकेशन* कुठं
office: offices daftar ऑफिस* ऑफ़िस* दफ्तर* कार्यालय*
branch: branches shakha ब्रांच* शाखा* शाखे*
online: ऑनलाइन* ऑनलाईन*
offline: ऑफलाइन* ऑफ़लाइन* ऑफलाईन*
recording: recordings recorded रिकॉर्डिंग* रेकॉर्डिंग*
miss: missed misses मिस*
free: muft mofat फ्री मुफ्त* मुफ़्त* मोफत*
required: require requires requirement requirements necessary
required: compulsory mandatory zaruri jaruri zaroori
required: jaroori garaj garjecha जरूरी* ज़रूरी* गरज* आवश्यक* अनिवार्य*
girl: girls ladki ladkiyon ladkiyan ladkiyo women woman female females mahila mulgi muli mulinsathi
girl: लड़की* लड़किय* लडकी* मुली* मुलगी* महिला* महिले*
scholarship: scholarships shishyavrutti shishyavritti स्कॉलरशिप* छात्रवृत्ति* शिष्यवृत्ती*
laptop: laptops लैपटॉप* लॅपटॉप*
trial: ट्रायल*
invoice: invoices receipt receipts pavti raseed rasid इनवॉइस* रसीद* पावती*
support: सपोर्ट*
age: umar umra vay उम्र* वय
complete: completed completion पूर्ण पूरा पूरी
policy: policies polisi पॉलिसी* धोरण*
again: dobara dubara wapis punha फिरसे दोबारा दुबारा पुन्हा
open: opens opening khulta khulti khulte khula खुलता खुलते उघडत* उघडे
"""

# What a question about a price, or about paying in parts, says without adding anything.
_IMPLIED = {"price": frozenset({"much"}), "instalment": frozenset({"price", "pay"})}

# Words that name no subject of their own: beside a subject they may be there or not.
_WEAK = frozenset(
    re.findall(
        r"\S+",
        """
    policy rule process procedure detail details option options available availability possible
    provide provided offer company course product service student maygive teach facility system
    include included complete full total final list
        """,
    )
)

# What a seller is after. An answer that has none of these when the question does is no help.
_AFTER = frozenset(
    re.findall(
        r"\S+",
        """
    price refund guarantee discount instalment placement salary certificate duration recording
    scholarship admission document eligible warranty delivery tax contract
        """,
    )
)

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
        (
            r"\bhow long\b|\bhow many (?:day|week|month|year|hour)s?\b|\bduration\b|"
            r"\bkitn[aei] (?:din|dino|hafte|mahin\w*|month\w*|saal|ghante|samay|time|day\w*)\b|"
            r"\bkiti (?:divas\w*|mahin\w*|varsh\w*|vel|tas|aathavd\w*)\b|\bkalavadhi\b|"
            r"(?:कितन[ाेी]|किती) (?:दिन|दिवस|हफ्त|महीन|महिन|साल|वर्ष|घंट|तास|समय|वेळ|आठवड)"
            r"[\u0900-\u097f]*|अवधि|कालावधी",
            "duration",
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
        whole.setdefault(same, same)
    # The longest stem first, so a longer word is never taken for a shorter one.
    return whole, tuple(sorted(stems, key=lambda stem: -len(stem[0])))


_WHOLE, _STEMS = _read_same_words()
# The words above and those the phrases put in stay as they are.
_WHOLE |= {
    word: word
    for words in (_WEAK, _AFTER, _ASKS, *(same.split() for _, same in _PHRASES))
    for word in words
    if word not in _WHOLE
}

_LETTERS = dict(
    zip(
        "कखगघङचछजझञटठडढणतथदधनपफबभमयरलवशषसहळ",
        "kkggnccjjnttddnttddnpfbbmyrlvssshl",
        strict=True,
    )
)
_SIGNS = dict(zip("ािीुूृेैोौॉॅॆॊ", "aiiuureeoooeeo", strict=True))
_VOWELS = dict(zip("अआइईउऊऋएऐओऔऑऍॲ", "aaiiuureeoooee", strict=True))
_LATIN_SOUNDS = tuple(
    (re.compile(pattern), same)
    for pattern, same in (
        (r"[ts]ion", "san"),
        (r"ck", "k"),
        (r"c(?=[eiy])", "s"),
        (r"c(?!h)", "k"),
        (r"ph", "f"),
        (r"x", "ks"),
        (r"q", "k"),
        (r"w", "v"),
        (r"z", "j"),
        (r"(?<=[bcdgjkst])h", ""),
        (r"aa", "a"),
        (r"ee|ea", "i"),
        (r"oo", "u"),
        (r"ou|au", "o"),
        (r"ai|ay", "e"),
        (r"y$", "i"),
        (r"(?<=[^aeiou])e$", ""),
    )
)


@lru_cache(maxsize=8192)
def _sound(word: str) -> str:
    """How a word sounds, in one spelling for both scripts."""
    if word >= "\u0900":
        out: list[str] = []
        letters = unicodedata.normalize("NFD", word)
        for at, letter in enumerate(letters):
            if letter in _LETTERS:
                out.append(_LETTERS[letter])
                follows = letters[at + 1 : at + 3].lstrip("\u093c")[:1]
                if follows in _LETTERS or follows in ("\u0902", "\u0901"):
                    out.append("a")
            elif letter in "\u0901\u0902":
                out.append("n")
            else:
                out.append(_SIGNS.get(letter) or _VOWELS.get(letter) or "")
        sound = "".join(out)
    else:
        sound = word
        for pattern, same in _LATIN_SOUNDS:
            sound = pattern.sub(same, sound)
    sound = re.sub(r"m(?=[pbf])", "n", sound)
    return re.sub(r"(.)\1+", r"\1", sound)


@lru_cache(maxsize=8192)
def _skeleton(word: str) -> str:
    """The consonants of how a word sounds, with a first vowel marked."""
    sound = _sound(word)
    return ("a" if sound[:1] in "aeiou" else sound[:1]) + re.sub(r"[aeiou]", "", sound[1:])


def _apart(one: str, two: str) -> int:
    """How many letters have to change to make one word the other."""
    row = list(range(len(two) + 1))
    for at, letter in enumerate(one, 1):
        before, row[0] = row[0], at
        for to, other in enumerate(two, 1):
            before, row[to] = row[to], min(row[to] + 1, row[to - 1] + 1, before + (letter != other))
    return row[-1]


def _alike(one: str, two: str) -> bool:
    """Whether two words with the same consonants are one word: written in the two scripts, or
    spelled a little differently in one."""
    if (one >= "\u0900") != (two >= "\u0900"):
        return len(_skeleton(one)) >= 4 or _sound(one) == _sound(two)
    if one >= "\u0900":
        return len(_skeleton(one)) >= 3
    if len(_skeleton(one)) < 4 or one[0] != two[0]:
        return False
    return _apart(one, two) <= (1 if min(len(one), len(two)) < 7 else 2)


def _by_skeleton(words: Iterable[str]) -> Mapping[str, tuple[str, ...]]:
    found: dict[str, tuple[str, ...]] = {}
    for word in words:
        found[_skeleton(word)] = (*found.get(_skeleton(word), ()), word)
    return found


_skeletons = lru_cache(maxsize=4096)(_by_skeleton)
_LISTED = _by_skeleton(word for word in _WHOLE if len(word) >= 4)

_LONG = {
    first: tuple(word for word in _WHOLE if len(word) >= 8 and word[0] == first)
    for first in "abcdefghijklmnopqrstuvwxyz"
}

_DEVANAGARI_ENDING = re.compile(
    r"(?:ांमध्ये|ांसाठी|ांच्या|ांची|ांचा|ांचे|ांना|मध्ये|साठी|च्या|ची|चा|चे|ला|ने|त|"
    r"ियों|ियां|ाओं|ों|ें|ीं)$"
)
_MARATHI_ENDING = re.compile(r"(?:madhye|madhe|sathi|chya|cya|chi|cha|che|la|ne)$")


def _listed(word: str) -> str | None:
    """The word of the list this one is, by its spelling, its stem or its sound."""
    if word in _WHOLE:
        return _WHOLE[word]
    if word >= "\u0900":
        for stem, same in _STEMS:
            if word.startswith(stem):
                return same
    if len(word) >= 4:
        near = {_WHOLE[to] for to in _LISTED.get(_skeleton(word), ()) if _alike(word, to)}
        if len(near) == 1:
            return near.pop()
    if len(word) >= 8 and word < "\u0900":
        # One letter wrong or missing in a long word.
        near = {_WHOLE[to] for to in _LONG.get(word[0], ()) if _apart(word, to) == 1}
        if len(near) == 1:
            return near.pop()
    return None


@lru_cache(maxsize=8192)
def _same(word: str) -> str:
    """The one word that stands for this one, whatever its language, number or ending."""
    if (same := _listed(word)) is not None:
        return same
    if word >= "\u0900":
        bare = _DEVANAGARI_ENDING.sub("", word)
        return (_listed(bare) or bare) if len(bare) >= 3 else word
    if len(word) > 4 and word.endswith("s") and not word.endswith("ss"):
        word = word[:-3] + "y" if word.endswith("ies") else word[:-1]
        if (same := _listed(word)) is not None:
            return same
    bare = _MARATHI_ENDING.sub("", word)
    if len(bare) >= 3 and bare != word and bare in _WHOLE:
        return _WHOLE[bare]
    for ending in ("ing", "ed"):
        stem = word.removesuffix(ending)
        if stem != word and len(stem) >= 3 and re.search(r"[aeiou]", stem):
            if len(stem) > 3 and stem[-1] == stem[-2] and stem[-1] not in "ls":
                stem = stem[:-1]
            return _WHOLE.get(stem) or _WHOLE.get(stem + "e") or stem.removesuffix("e")
    return word.removesuffix("e") if len(word) > 4 else word


@lru_cache(maxsize=8192)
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


# A question is read once, not at every answer it is held against.
_kept_words = lru_cache(maxsize=4096)(_words)


def _answer_words(text: str) -> frozenset[str]:
    """An answer's words, read plainly: answers are long, and only met one by one."""
    return frozenset(_same(word) for word in set(_plain(text).split()) if word not in _STOP)


_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")


@lru_cache(maxsize=8192)
def _numbers(text: str) -> frozenset[str]:
    return frozenset(re.findall(r"\d+", text.translate(_DIGITS)))


@lru_cache(maxsize=8192)
def _without(text: str) -> bool:
    return bool(re.search(r"\b(?:without|bina|bagair)\b|बिना|बगैर|शिवाय", text.lower()))


_NOT = re.compile(
    r"\b(?:not|never|cannot|cant|dont|doesnt|shouldnt|wont|isnt|arent|nahi|nahin|nhi|mat|nako)\b|"
    r"नहीं|नही|नाही|मत(?![\u0900-\u097f])|नको|नका(?![\u0900-\u097f])"
)
_BEFORE = re.compile(r"\b(?:before|pehle|pahle|aadhi)\b|पहले|आधी|पूर्वी")
_LATER = re.compile(r"\b(?:after|baad|nantar)\b|बाद|नंतर|झाल्यावर")


@lru_cache(maxsize=8192)
def _turned(text: str) -> tuple[bool, bool | None]:
    """What turns a question round without naming a subject: a "not", and before (True) or
    after (False) something."""
    plain = _plain(text)
    before, later = bool(_BEFORE.search(plain)), bool(_LATER.search(plain))
    return bool(_NOT.search(plain)), None if before == later else before


def _same_turn(asked: str, question: str) -> bool:
    (no, when), (their_no, their_when) = _turned(asked), _turned(question)
    return no == their_no and (when is None or their_when is None or when == their_when)


def _shared(words: frozenset[str], others: frozenset[str]) -> frozenset[str]:
    """The words that are in the others too, in their own spelling or script."""
    hit = words & others
    left = words - hit
    if not left:
        return hit
    index = _skeletons(others)
    return hit | {
        word for word in left if any(_alike(word, to) for to in index.get(_skeleton(word), ()))
    }


@dataclass(frozen=True, slots=True)
class Fit:
    """How a founder's answer fits what a seller asks. ``alone``: he was asked the same, so
    his answer is the whole reply; else it only touches on it, a note above Dipak's own."""

    alone: bool
    score: float


def _bare(words: frozenset[str]) -> frozenset[str]:
    """The words without what they already imply: "how much" beside a price adds nothing."""
    return words - {extra for word in words for extra in _IMPLIED.get(word, ())}


# ----- parts that a number names: "day 5", "fifth day", "पाचवा दिवस", "play two" ---------------


def _numbered(*lines: str) -> dict[str, int]:
    return {word: at for at, line in enumerate(lines, 1) for word in line.split()}


_PART_NOUNS = {
    word: line.split()[0]
    for line in (
        "day din divas दिन दिवस दिवशी",
        "week hafta hafte athavda athavdyat हफ्ता हफ्ते हफ़्ता हफ़्ते आठवडा आठवड्यात",
        "lesson paath पाठ धडा",
        "step",
        "part bhag bhaag भाग",
        "chapter",
        "module",
        "play",
    )
    for word in line.split()
}
_ENGLISH = _numbered("one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten")
_COUNTED = _numbered(
    "ek एक",
    "do don दो दोन",
    "teen tin तीन",
    "char chaar चार",
    "paanch panch pach paach पांच पाँच पाच",
    "chhe che chah saha छह छः छे सहा",
    "saat sat सात",
    "aath आठ",
    "nau नौ नऊ",
    "das daha दस दहा",
)
_ORDINALS = _numbered(
    "first pehla pehle pahla pahle pahila pahilya पहला पहले पहिला पहिल्या",
    "second dusra dusre doosra doosre dusrya दूसरा दूसरे दुसरा दुसऱ्या",
    "third teesra teesre tisra tisre tisrya तीसरा तीसरे तिसरा तिसऱ्या",
    "fourth chautha chauthe chauthya चौथा चौथे चौथ्या",
    "fifth paanchva paanchve panchva panchve pachva pachvya paachva पांचवा पांचवां पांचवें पाँचवा "
    "पाँचवाँ पाँचवें पाचवा पाचव्या",
    "sixth chhatha chhathe chatha chathe sahava sahavya छठा छठे छठवां सहावा सहाव्या",
    "seventh saatva saatve satva satvya सातवा सातवां सातवाँ सातवें सातव्या",
    "eighth aathva aathve athva athvya आठवा आठवां आठवें आठव्या",
    "ninth nauva nauve navva navvya नौवां नौवें नववा नवव्या",
    "tenth dasva dasve dahava dahavya दसवां दसवें दहावा दहाव्या",
)
_ORDINAL_ENDS = frozenset(
    ["st", "nd", "rd", "th", "va", "ve", "vi", "wa", "we", "वा", "वां", "वाँ", "वें", "वे", "व्या"]
)
# "Per day 5 calls", "day 5%": a count or a price, never the fifth day.
_EACH = frozenset(
    [
        "per",
        "a",
        "each",
        "every",
        "which",
        "any",
        "how",
        "many",
        "har",
        "prati",
        "roz",
        "kis",
        "kitne",
        "kitna",
        "kiti",
        "ek",
        "one",
        "हर",
        "प्रति",
        "दर",
        "किस",
        "कितने",
        "किती",
        "एक",
    ]
)
_UNITS = frozenset(
    [
        "₹",
        "%",
        "/",
        "rs",
        "inr",
        "rupees",
        "rupaye",
        "percent",
        "lakh",
        "lakhs",
        "crore",
        "hazar",
        "hazaar",
        "thousand",
        "hundred",
        "k",
        "copies",
        "copy",
        "pieces",
        "piece",
        "pcs",
        "calls",
        "people",
        "am",
        "pm",
        "baje",
        "vajta",
        "days",
        "hours",
        "minutes",
        "रुपये",
        "रुपए",
        "रुपयांना",
        "टक्के",
        "लाख",
        "हजार",
        "हज़ार",
        "कॉल",
        "बजे",
        "वाजता",
    ]
)
_PART_TOKENS = re.compile(r"\d+(?:[.,]\d+)*|[a-z\u0900-\u097f]+|[^\w\s-]")
_HEAD_ENDS = frozenset(":|.,;?!()–—।")
# What may stand beside a part and still only name it, and what asks for all of it.
_NAMING = frozenset(
    [
        "the",
        "my",
        "our",
        "your",
        "of",
        "for",
        "on",
        "in",
        "no",
        "number",
        "training",
        "train",
        "practice",
        "practise",
        "program",
        "programme",
        "seller",
        "sellers",
        "sales",
        "course",
        "plan",
        "ka",
        "ki",
        "ke",
        "cha",
        "chi",
        "che",
        "la",
        "ko",
        "ट्रेनिंग",
        "प्रशिक्षण",
        "सराव",
        "अभ्यास",
        "का",
        "की",
        "के",
        "चा",
        "ची",
        "चे",
        "ला",
        "को",
        "में",
    ]
)
_WHOLE_PART = _NAMING | frozenset(
    [
        "planned",
        "topic",
        "topics",
        "task",
        "tasks",
        "work",
        "schedule",
        "learn",
        "happens",
        "happen",
        "open",
        "start",
        "kaam",
        "sikhna",
        "shikaycha",
        "काम",
        "सीखना",
        "शिकायचं",
    ]
)


def _part_tokens(text: str) -> list[str]:
    plain = unicodedata.normalize("NFC", text).lower().translate(_DIGITS)
    plain = re.sub(r"\bno\.", "no ", re.sub(r"\s-+\s", " : ", plain))
    return _PART_TOKENS.findall(plain)


def _parts_at(tokens: list[str]) -> dict[int, tuple[str, int, int]]:
    """Each part a number names: where it begins, with its kind, its number and its end."""
    found: dict[int, tuple[str, int, int]] = {}
    for at, token in enumerate(tokens):
        kind = _PART_NOUNS.get(token)
        if kind is None:
            continue
        before = tokens[at - 1] if at else ""
        if before in _ORDINALS:
            found[at - 1] = (kind, _ORDINALS[before], at + 1)
            continue
        if before in _ORDINAL_ENDS and at >= 2 and re.fullmatch(r"0?[1-9]\d?", tokens[at - 2]):
            found[at - 2] = (kind, int(tokens[at - 2]), at + 1)
            continue
        to = at + 1
        while to < len(tokens) and tokens[to] in ("no", "number", "#"):
            to += 1
        said = tokens[to] if to < len(tokens) else ""
        after = tokens[to + 1] if to + 1 < len(tokens) else ""
        if before in _EACH or after in _UNITS:
            continue
        # "Day do ..." is English, "din do" is the second day.
        words = _ENGLISH if token == kind else _ENGLISH | _COUNTED
        number = int(said) if re.fullmatch(r"0?[1-9]\d?", said) else words.get(said)
        if number is not None:
            found[at] = (kind, number, to + 1)
    return found


@lru_cache(maxsize=8192)
def named_part(text: str) -> tuple[str, int, str] | None:
    """The part of a series that a heading is the name of, and what it calls it:
    "Training day five: First talks" is ("day", 5, "First talks"). None for a sentence that
    only speaks of a day, a price or a count."""
    tokens = _part_tokens(text)
    end = next((at for at, token in enumerate(tokens) if token in _HEAD_ENDS), len(tokens))
    parts = _parts_at(tokens[:end])
    if len(parts) != 1:
        return None
    ((start, (kind, number, stop)),) = parts.items()
    if not _NAMING.issuperset(tokens[:start] + tokens[stop:end]):
        return None
    rest = re.split(r"[:|.,;?!()–—।]|\s-+\s", re.sub(r"(?i)\bno\.", "no ", text), maxsplit=1)
    return kind, number, " ".join(rest[1].split()) if len(rest) > 1 else ""


def in_parts[Row](
    rows: Iterable[Row], topic: Callable[[Row], str], question: Callable[[Row], str]
) -> list[Row]:
    """The rows as they are, but the numbered parts of one series ("Training day one", "day
    two") among themselves by their number, whatever order they were written in."""
    out = list(rows)
    series: dict[tuple[str, str], list[tuple[int, int]]] = {}
    for at, row in enumerate(out):
        if (part := named_part(question(row))) is not None:
            series.setdefault((_plain(topic(row)), part[0]), []).append((part[1], at))
    before = list(out)
    for places in series.values():
        for place, (_, at) in zip(sorted(at for _, at in places), sorted(places), strict=True):
            out[place] = before[at]
    return out


def _fit_part(asked: str, question: str, answer: str) -> tuple[bool, Fit | None]:
    """Whether this is the answer to a numbered part while a part of its kind is asked for,
    and how it fits then: "day 5" is day five and never day one."""
    part = named_part(question)
    if part is None:
        return False, None
    tokens = _part_tokens(asked)
    parts = _parts_at(tokens)
    numbers = {number for kind, number, _ in parts.values() if kind == part[0]}
    if not numbers:
        return False, None
    if part[1] not in numbers:
        return True, None
    left, at = [], 0
    while at < len(tokens):
        if at in parts:
            at = parts[at][2]
            continue
        if tokens[at] not in _WHOLE_PART:
            left.append(tokens[at])
        at += 1
    words = _kept_words(" ".join(left))
    met = _shared(words, _kept_words(part[2]))
    if len(parts) == 1 and met == words:
        return True, Fit(True, 2.0 + len(met) / 100)
    touched = met | _shared(words - _ASKS, _answer_words(answer))
    return True, Fit(False, len(touched) / len(words) / 2) if touched else None


def _fit_own(asked: str, question: str, answer: str) -> Fit | None:
    """How a question of the company's own fits. These are short, so the rule is strict: the
    same subject, all of it, asked in the same way (who, when, where, how much)."""
    words, wanted = _bare(_kept_words(asked)), _bare(_kept_words(question))
    asks, wanted_asks = words & _ASKS, wanted & _ASKS
    subject, theirs = words - _ASKS - _WEAK, wanted - _ASKS - _WEAK
    if not subject or not theirs:
        # Only words like "course" or "policy": they have to be the very same ones.
        return Fit(True, 2.0) if words == wanted and len(words) >= 2 else None
    met, back = _shared(subject, theirs), _shared(theirs, subject)
    if not met or not back:
        return None
    share, cover = len(met) / len(subject), len(back) / len(theirs)
    extra, their_extra = words & _WEAK, wanted & _WEAK
    same_way = (
        asks == wanted_asks
        and _numbers(asked) == _numbers(question)
        and _without(asked) == _without(question)
        and _same_turn(asked, question)
        and (not extra or not their_extra or bool(extra & their_extra))
    )
    if same_way and (
        (share == 1 and cover == 1)
        or (len(met) >= 3 and min(share, cover) >= 0.75 and max(share, cover) == 1)
    ):
        return Fit(True, share + cover)
    if subject & _AFTER and not met & _AFTER:
        return None
    if len(met) >= 2 and max(share, cover) >= 0.6 and min(share, cover) >= 0.5:
        return Fit(False, (share + cover) / 2)
    if share == 1 and cover >= 0.5 and (len(words) >= 2 or subject & _AFTER):
        return Fit(False, (share + cover) / 2)
    touched = met | _shared(subject, _answer_words(answer))
    part = len(touched) / len(subject)
    return Fit(False, part / 2) if len(touched) >= 2 and part >= 0.75 else None


def fit(
    asked: str, interview: str, answer: str = "", *, own: bool = False, parts: bool = False
) -> Fit | None:
    """How the answer to an interview question fits a seller's question; None when it
    doesn't. One word alone never fits. ``own``: a question the company wrote itself.
    ``parts``: a team member asks, who may call an answer by its number ("day 5"); a
    customer's "day 5" is a date and no lesson.

    The same question: at least two of the seller's real words are in the interview question
    itself, and they are most of what he says (three quarters of two or three words, 60% of
    more) and a fair part of what the founder was asked. Who, when, where, why and how much
    have to agree. Less than that is a note, when 60% of the seller's words, and at least
    two, are in the question and the answer together, one of them in the question."""
    if _plain(asked) == _plain(interview):
        # His own question word for word, as "Try it" in the interview asks it.
        return Fit(True, 3.0)
    if own:
        if parts:
            settled, found = _fit_part(asked, interview, answer)
            if settled:
                return found
        return _fit_own(asked, interview, answer)
    words, wanted = _kept_words(asked), _kept_words(interview)
    real = words - _ASKS
    shared = _shared(real, wanted)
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
    numbers, wanted_numbers = _numbers(asked), _numbers(interview)
    if numbers and wanted_numbers and numbers != wanted_numbers:
        alone = False
    if alone and (same or not asks or not wanted_asks):
        return Fit(True, share + cover)
    touched = shared | _shared(real, _answer_words(answer))
    part = len(touched) / len(real)
    return Fit(False, part) if len(touched) >= 2 and part >= 0.6 else None


def closeness(typed: str, question: str, rest: str) -> float:
    """How much of what is typed on the brain's page a question and its answer hold, also
    while a word is still half typed. 0 when nothing."""
    words = _kept_words(typed)
    part = 0.0
    if words:
        asked = _shared(words, _kept_words(question))
        part = (2 * len(asked) + len(_shared(words - asked, _answer_words(rest)))) / len(words)
    parts = [word for word in _plain(typed).split() if len(word) >= 2 and word not in _STOP]
    if parts:
        first, second = f" {_plain(question)}", f" {_plain(rest)}"
        held = sum(1.0 if f" {word}" in first else 0.5 * (f" {word}" in second) for word in parts)
        part += held / len(parts)
    # A word or two out of many, found only in a long answer, says too little.
    return part if part >= 0.5 else 0.0
