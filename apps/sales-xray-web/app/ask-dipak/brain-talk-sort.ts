/**
 * One long free talk, cut into separate answers by fixed rules on the phone
 * itself: nothing of it is sent anywhere to be sorted, and it works without a
 * line. It only cuts. Every word of a piece is the founder's own, in his order,
 * and together the pieces hold all he said; what no rule knows stands as a
 * piece of its own, for him to name.
 *
 * Founders mix English, Hindi and Marathi in both scripts, so each rule names
 * its subject in all of them. The numbers are the guide's questions
 * (founders_brain_questions.py; the test holds each against its text).
 */
import type { BrainPart, OpenBrain } from "./brain-parts";
import { MAX_QUESTION } from "./founders-brain-client";

export type TalkPiece = Readonly<{
  /** His words, as they came. */
  text: string;
  /** The guide's question they answer; null for one of his own. */
  asked: string | null;
  /** The question of his own: his first words, until he changes it. */
  question: string;
  /** 0 to 6: the part of the brain they belong to. */
  part: number;
}>;

type Rule = readonly [
  question: string,
  weight: number,
  has: RegExp,
  and?: RegExp,
  not?: RegExp,
];

// \b knows no Devanagari: a Latin word begins and ends at anything but a letter.
// No look-behind: older iPhones can't read it.
const re = (latin: string, other = "") =>
  new RegExp(
    [latin ? `(?:^|[^a-z])(?:${latin})(?![a-z])` : "", other]
      .filter(Boolean)
      .join("|"),
    "iu",
  );

const PRICE = re(
  "prices?|costs?|rates?|rs|rupees?|rupaye|keemat|kimm?at|daam|bhav|fees?",
  "₹|रुप|कीमत|किंमत|क़ीमत|दाम|भाव|प्राइस|रेट|फीस|शुल्क",
);
const AMOUNT = re(
  "(?:\\d[\\d,.]*|\\w+) (?:thousand|hazaa?r|lakhs?|crores?|hundred|sau)|\\w+ hundred \\w+",
  // A year is no amount.
  "₹ ?\\d|\\d{1,3}(?:,\\d{2,3})+|(?:^|\\D)(?!(?:19|20)\\d\\d(?:\\D|$))\\d{3,}|हजार|हज़ार|लाख|करोड|कोटी|शंभर|(?:^|\\s)सौ(?:\\s|$)",
);
const TIME = re(
  "minutes?|mins?|hours?|ghant\\w*|days?|din|divas\\w*|weeks?|haft\\w*|months?|mahin\\w*|tomorrow|kal|udya|turant|immediately|same day|lagech",
  "मिनट|मिनिट|घंट|तास|दिन|दिवस|हफ्त|आठवड|महीन|महिन|तुरंत|लगेच|(?:^|\\s)कल(?:\\s|$)|उद्या",
);
const MANY = re(
  "percent|per cent|takk?e|\\d+ ?%",
  "\\d ?%|प्रतिशत|टक्क|परसेंट",
);
const WHO = re(
  "customers?|clients?|buyers?|grahak\\w*|parties|party|log|people|students?|parents?|patients?|guests?|families|shopkeepers?",
  "ग्राहक|कस्टमर|क्लाइंट|क्लायंट|लोग|लोक|विद्यार्थी|स्टूडेंट|पेशंट|मरीज़|मरीज|पालक",
);
const DELIVERY = re(
  "deliver\\w*|dispatch\\w*|ship(?:ped|ping|s)?|pah?unch\\w*|pohoch\\w*",
  "डिलीवर|डिलिव्ह|डिलिवर|पहुंच|पहुँच|पोहोच|पोच",
);
const DISCOUNT = re(
  "discounts?|chh?oot|chhut|sawlat|savlat",
  "डिस्काउंट|डिस्काऊंट|छूट|सवलत",
);
const LEAD = re(
  "leads?|enquir\\w*|inquir\\w*",
  "लीड|इन्क्वायरी|इंक्वायरी|चौकशी",
);
const CALL = re("calls?|calling|phone|ring", "कॉल|फोन|फ़ोन");
const AGAIN = re(
  "again|back|dobara|wapas|vapas|punha|parat|phir se|fir se",
  "दोबारा|दुबारा|फिर से|वापस|पुन्हा|परत",
);
const SILENT = re(
  "no reply|no answer|(?:don'?t|doesn'?t|do not|does not|not) (?:reply|answer|pick|respond)\\w*|(?:jawab|reply|uttar|response|phone) (?:na|nahi|nahin|nhi|nako)|if they wait|silent",
  "जवाब (?:ना|न|नहीं)|उत्तर (?:न|नाही)|रिप्लाय (?:न|नाही)|फोन (?:नहीं|ना|न) उठ",
);
const NEVER = re(
  "never|kabhi (?:mat|nahi|bhi)|kadhi(?:ch|hi)?|mat|don'?t ever|do not",
  "कभी|कधी|मत(?![\\u0900-\\u097f])|नका|नको",
);
const SAY = re(
  "say|said|tell|claim|promise|speak|bol\\w*|keh\\w*|kaho|sang\\w*",
  "बोल|कह|बता|सांग|वादा|म्हण",
);
const MESSAGE = re(
  "messages?|whats ?app|msg|sms|text them",
  "मैसेज|मेसेज|व्हाट्स|व्हॉट्स|वॉट्स|संदेश",
);
const AFTER = re("after|baad|nantar", "बाद|नंतर|झाल्यावर");
const FIRST = re(
  "first|pehl\\w*|pahil\\w*|sabse pehle",
  "पहल|पहिल|सबसे पहले|आधी",
);
const ASK = re(
  "ask|asks|pooch\\w*|puch\\w*|puchh\\w*|vichar\\w*|questions?|sawaa?l",
  "पूछ|विचारा|विचार(?:तो|ते|तात|ायचं|ू)|सवाल|प्रश्न",
);

/** The heavier rule wins; of two alike the one that stands first. */
const RULES: readonly Rule[] = [
  // Price
  [
    "q117",
    3.6,
    re(
      "instead of (?:a |any |giving (?:a )?)?discounts?|discount (?:ke|ki) (?:badle|jagah)|discount aivaji",
      "(?:छूट|डिस्काउंट) (?:के|की) (?:बदले|जगह)|(?:सवलती|डिस्काउंट)ऐवजी",
    ),
  ],
  [
    "q113",
    3.3,
    re(
      "approv\\w*|permission|ask me|call me|(?:mujh|muj)(?:se|ko|hse|he)|mala (?:vichar|call)|manager se",
      "मुझसे|मुझे (?:कॉल|फोन|पूछ)|मला (?:विचार|कॉल|फोन)|परवानगी|मंजूरी|इजाज़त",
    ),
    DISCOUNT,
    MANY,
  ],
  ["q110", 3.1, DISCOUNT],
  [
    "q118",
    3.5,
    re(
      "cheaper|(?:other|another|dusr[aie]|doosr[aie]|competitor\\w*)\\b.*(?:cheap\\w*|sast\\w*|swast\\w*|less|kam|kami|rate|price|company|shop)|(?:market|bazaar) (?:me|mein|mai).*(?:sast\\w*|kam)",
      "(?:दूसर|दुसर|मार्केट|बाज़ार|बाजार|कॉम्पिटिटर).*(?:सस्त|स्वस्त|कम|कमी)|(?:सस्ता|स्वस्त) (?:मिल|दे|मिळ)",
    ),
  ],
  [
    "q108",
    3,
    re(
      "expensive|costly|mehang\\w*|mehng\\w*|mahang\\w*|mahag\\w*|too (?:high|much)",
      "महंग|महँग|महाग",
    ),
  ],
  [
    "q109",
    3.2,
    re(
      "lowest price|last price|best price|final price|(?:kam se kam|sabse kam) (?:price|rate|daam)",
      "(?:आखिरी|आख़िरी|लास्ट) (?:दाम|रेट|प्राइस)|शेवटची किंमत|(?:सबसे कम|कमीत कमी) (?:दाम|रेट|कीमत|किंमत)",
    ),
  ],
  [
    "q136",
    3.6,
    re(
      "e\\.? ?m\\.? ?i|instal?ments?|kist\\w*|kisht\\w*|hapt[ae]|part payments?",
      "ईएमआई|इएमआय|ईएमआय|किस्त|किश्त|हप्त",
    ),
  ],
  [
    "q119",
    3.5,
    re(
      "think (?:about|over)|soch ?(?:kar|ke)|sochna|soch(?:unga|enge)|vichar kar\\w*",
      "सोच ?(?:कर|के)|सोचना|सोचूं|सोचेंगे|विचार कर",
    ),
  ],
  [
    "q120",
    3.1,
    re(
      "(?:ask|discuss|talk|pooch\\w*|baat|vichar\\w*|bol\\w*).*(?:wife|husband|partner|family|ghar\\w*|father|papa)|(?:wife|husband|partner|family|ghar\\w*|papa).*(?:ask|discuss|pooch\\w*|puch\\w*|baat|vichar\\w*)",
      "(?:पत्नी|घर|पार्टनर|बायको|नवर|परिवार|पापा).*(?:पूछ|बात|विचार|बोल)",
    ),
  ],
  [
    "q123",
    3,
    re(
      "(?:current|existing|old|regular) (?:supplier|vendor|dealer)|(?:already|pehle se|aadhi(?:pasun)?).*(?:supplier|vendor|dealer|buying|le rahe)",
      "(?:पहले से|आधीपासून).*(?:सप्लायर|वेंडर|लेते|घेत)",
    ),
  ],
  [
    "q124",
    3,
    re(
      "lost (?:their |his |my )?money|got cheated|dhokha|paisa? (?:doob|barbaa?d)\\w*",
      "धोखा|फसव|पैसे? (?:डूब|बर्बाद|बुड)",
    ),
  ],
  ["q101", 3, re("gst|tax(?:es)?", "जीएसटी|टैक्स|कर सहित")],
  [
    "q103",
    2.6,
    re(
      "first (?:month|week|class|visit|session) (?:is )?free|free trial|offers? (?:is|hai|ahe|till|of|for|on|chal)|special offer|diwali|festival|scheme",
      "ऑफर|स्कीम|दिवाली|दिवाळी|त्योहार|सण",
    ),
  ],
  [
    "q100",
    3.2,
    re(
      "free|muft|mofat|extra|separate(?:ly)?|alag se|vegl\\w*|charges?|charged",
      "फ्री|मुफ्त|मुफ़्त|मोफत|फुकट|एक्स्ट्रा|अलग से|वेगळ|चार्ज",
    ),
    DELIVERY,
  ],
  [
    "q100",
    2.7,
    re(
      "extra charges?|additional|(?:charge|pay|paise|cost|lagega|lagta|lagte|lagel) (?:extra|alag)|(?:extra|alag se).*(?:lag\\w*|pay|charge\\w*|cost\\w*|paise|rupees?)|(?:installation|fitting|transport|design|setup|training|service) (?:is |ka |che )?(?:free|charges?|extra)",
      "(?:एक्स्ट्रा|अलग से|वेगळ|अतिरिक्त).*(?:लग|लाग|पैसे|चार्ज|रुप)|(?:इंस्टॉलेशन|इन्स्टॉलेशन|फिटिंग|डिझाईन|डिज़ाइन).*(?:फ्री|मोफत|फुकट|चार्ज|मुफ्त)",
    ),
  ],
  [
    "q106",
    2.6,
    re("quotes?|quotations?", "कोटेशन"),
    re("valid|days?|din|divas", "दिन|दिवस|वैध"),
  ],
  [
    "q105",
    2.8,
    re("offers?|scheme|discount", "ऑफर|स्कीम"),
    re("till|until|ends?|valid|tak|paryant", "तक|पर्यंत|संप"),
  ],
  [
    "q102",
    2.3,
    re("total|all in|everything|sab mila\\w*|ekun", "कुल|सब मिला|एकूण"),
    AMOUNT,
  ],
  ["q099", 2.6, re("includ\\w*|shamil|sahit", "शामिल|सहित|समावेश"), PRICE],
  [
    "q107",
    2.4,
    re(
      "(?:tell|say|speak|bol\\w*|bata\\w*|sang\\w*) (?:the |them the )?price|price (?:once|ek baar|bol\\w*|bata\\w*|sang\\w*)",
      "(?:दाम|कीमत|किंमत|प्राइस|रेट) (?:एक बार|एकदाच|बोल|बता|सांग)",
    ),
  ],
  ["q097", 2.2, PRICE, AMOUNT],
  [
    "q097",
    1.6,
    AMOUNT,
    undefined,
    re(
      "years?|saal|varsh\\w*|km|people .*(?:work|team|came)|customers?|calls?|employees",
      "साल|वर्ष|लोग|लोक|ग्राहक",
    ),
  ],
  // Follow-up
  [
    "q129",
    3.3,
    SILENT,
    re(
      "call|phone|message|again|days?|din|divas|wait",
      "कॉल|फोन|मैसेज|मेसेज|दिन|दिवस",
    ),
  ],
  [
    "q131",
    3.2,
    re(
      "(?:\\d+|two|three|four|five|do|teen|char|paanch|don) (?:times|baar|bar|attempts?|calls|vela|vela?)",
      "(?:\\d+|दो|तीन|चार|पांच|पाँच|पाच|दोन) (?:बार|वेळा|कॉल)",
    ),
    re(
      "stop|leave|pause|band|chhod\\w*|sod\\w*|ruk\\w*|after that|uske baad|then",
      "छोड़|छोड|सोड|बंद|रुक|थांब|उसके बाद|त्यानंतर",
    ),
  ],
  [
    "q131",
    3.4,
    re(
      "(?:not |no )?more than (?:\\w+ )(?:calls?|messages?|times|attempts?)",
      "(?:\\S+) (?:बार|मैसेज|मेसेज|कॉल|वेळा) से (?:ज़्यादा|ज्यादा)",
    ),
  ],
  ["q128", 2.8, re("follow ?-?ups?", "फॉलो|फ़ॉलो")],
  ["q128", 2.5, CALL, AGAIN],
  ["q128", 2.4, AGAIN, TIME],
  ["q126", 2.7, MESSAGE, AFTER],
  [
    "q126",
    2.2,
    re(
      "(?:ping|send|share|drop|bhej\\w*|pathav\\w*) (?:\\w+ ){0,4}(?:whats ?app|photos?|video|brochure|catalogue|pdf|location)|(?:photos?|video|brochure|catalogue|pdf|location) (?:\\w+ ){0,2}(?:bhej\\w*|pathav\\w*|send)|(?:on|pe|par|var) whats ?app",
      "(?:फोटो|वीडियो|व्हिडिओ|ब्रोशर|कैटलॉग) (?:\\S+ ){0,2}(?:भेज|पाठव)",
    ),
  ],
  ["q126", 2.3, MESSAGE, re("send|bhej\\w*|pathav\\w*", "भेज|पाठव")],
  [
    "q139",
    3.3,
    re(
      "refunds?|money back|pais[ae] (?:wapas|vapas|parat)",
      "रिफंड|रिफ़ंड|पैसे (?:वापस|परत)",
    ),
  ],
  ["q140", 3.4, re("cancel\\w*|radd", "कैंसल|कैंसिल|कॅन्सल|रद्द")],
  [
    "q141",
    3,
    re(
      "warrant\\w*|returns?|exchange|replace\\w*|repairs?|kharab|toot\\w*|breaks?|broken",
      "वारंटी|वॉरंटी|रिप्लेस|रिपेयर|दुरुस्त|खराब|टूट|तुट|बदलून|बदल कर|बदलकर",
    ),
  ],
  ["q138", 2.9, re("guarant\\w*|hami", "गारंटी|गॅरंटी|ग्यारंटी|हमी")],
  [
    "q144",
    3.1,
    DELIVERY,
    re("late|delay\\w*|der|ushir\\w*", "लेट|देर|देरी|उशीर"),
  ],
  [
    "q141",
    2.8,
    re(
      "(?:our|hamari|humari|aamchi) (?:mistake|fault|galti|chuk)",
      "(?:चूक|गलती|ग़लती) (?:आमची|हमारी)|(?:आमची|हमारी) (?:चूक|गलती)",
    ),
    re(
      "again|redo|free|replace\\w*|dobara|punha",
      "पुन्हा|परत|दोबारा|फिर से|बदल|फ्री",
    ),
  ],
  ["q142", 2.6, DELIVERY],
  [
    "q142",
    2.1,
    re(
      "(?:give|need|takes?|within|dena|dete|lagt\\w*|det\\w*) (?:\\w+ ){0,4}(?:days?|weeks?|hours?|din|divas\\w*)|(?:days?|weeks?|din|divas\\w*) (?:\\w+ ){0,2}(?:lagt\\w*|dete|deto|ready)",
      "(?:दिन|दिवस|आठवड|हफ्त)\\S* (?:\\S+ ){0,2}(?:लग|लाग|द्या|दे)",
    ),
  ],
  [
    "q142",
    2.3,
    re(
      "ready|taiya?r|banne (?:me|mein|mai)|to make",
      "तैयार|तयार|बनने में|बनवायला",
    ),
    TIME,
  ],
  [
    "q146",
    3,
    re(
      "upi|g ?pay|google pay|phone ?pe|cash|cheque|bank transfer|cards?|neft",
      "यूपीआई|युपीआय|कैश|कॅश|नकद|रोख|चेक से|चेकने|बैंक ट्रांसफर",
    ),
    undefined,
    re("no (?:credit )?card"),
  ],
  [
    "q147",
    2.8,
    re(
      "advance|booking amount|token|order (?:is )?confirm\\w*|(?:half|aadh[ae]) (?:the |of the )?(?:payment|money|amount|paisa|paise)",
      "(?:आधा|आधे|अर्धे?) (?:पैसा|पैसे|पेमेंट)|एडवांस|ॲडव्हान्स|अॅडव्हान्स|अग्रिम|टोकन|ऑर्डर (?:पक्की|पक्का|कन्फर्म|नक्की)",
    ),
  ],
  [
    "q148",
    2.7,
    re(
      "hand ?over|takes over|operations team|installation team|delivery team",
      "हैंडओवर|हँडओव्हर",
    ),
  ],
  ["q152", 3, re("complain\\w*|shikaa?yat|takrar", "शिकायत|तक्रार")],
  [
    "q154",
    2.7,
    re(
      "renew\\w*|repeat orders?|amc|order again",
      "रिन्यू|नूतनीकरण|दोबारा ऑर्डर|पुन्हा ऑर्डर",
    ),
  ],
  [
    "q133",
    3.2,
    re(
      "(?:don'?t|do not|never) (?:contact|call|message) (?:me|us|them)",
      "(?:कॉल|फोन) मत कर|फोन करू नका",
    ),
  ],
  [
    "q131",
    3.5,
    SILENT,
    re(
      "chhod\\w*|sod(?:un)? d\\w*|give up|leave (?:it|them|him)|stop calling|bas",
      "छोड़|छोड|सोड|बंद",
    ),
  ],
  [
    "q132",
    3,
    re(
      "call (?:me )?(?:later|next (?:week|month|year))|(?:baad|nantar) (?:me|mein|mai)? ?(?:call|phone|bat)|agle (?:mahine|hafte)",
      "बाद में (?:कॉल|फोन|बात)|नंतर (?:कॉल|फोन|बोल)|अगले (?:महीने|हफ्ते)|पुढच्या (?:महिन्यात|आठवड्यात)",
    ),
    re("say|says|said|bol\\w*|keh\\w*|mhan\\w*", "बोल|कह|म्हण"),
  ],
  [
    "q125",
    2.7,
    re(
      "(?:don'?t|do not|never) (?:push|force|chase|argue|beg)\\w*|zabardasti|jabardasti|force (?:mat|nahi|nako)|peeche mat",
      "ज़बरदस्ती|जबरदस्ती|पीछे मत|मागे लागू",
    ),
  ],
  [
    "q135",
    2.3,
    re(
      "ask for the (?:order|sale|decision)|close the (?:deal|order|sale)|shall (?:we|i)|order (?:le|lo|likh)\\w*|final (?:kar|karein)\\w*",
      "ऑर्डर (?:लिख|ले लो|घ्या)|फाइनल कर",
    ),
  ],
  [
    "q147",
    2.6,
    re(
      "bookings?|(?:percent|%) (?:pehle|upfront|before|now|on)|balance|remaining|baa?ki",
      "बुकिंग|बाकी|उरलेल|उरलेले",
    ),
    re(
      "\\w*percent|%|pais[ae]|paisa|money|amount|payment|pay|half|rupees?",
      "\\d ?%|प्रतिशत|टक्क|पैसे|पैसा|रुप|पेमेंट|रक्कम",
    ),
  ],
  [
    "q153",
    3,
    re(
      "(?:day|days|week|month)s? after|after (?:the )?(?:delivery|treatment|installation|purchase|sale|course|event|service)|(?:delivery|fitting|installation) ke baad",
      "(?:डिलीवरी|फिटिंग|इंस्टॉलेशन) के बाद|डिलिव्हरीनंतर|डिलिव्हरी झाल्यावर",
    ),
    re(
      "call|ring|phone|check|ask|visit|message|pooch\\w*",
      "कॉल|फोन|पूछ|विचार|मैसेज|मेसेज",
    ),
  ],
  [
    "q152",
    2.6,
    re(
      "angry|upset|unhappy|gussa|naraa?z|ragav\\w*",
      "नाराज|नाराज़|गुस्सा|रागाव|चिडल",
    ),
  ],
  [
    "q121",
    2.4,
    re(
      "reviews?|testimonials?|before and after|proof|case stud(?:y|ies)|ratings?|saboot",
      "रिव्यू|सबूत|पुरावा|प्रूफ",
    ),
  ],
  [
    "q110",
    3.05,
    re(
      "knock off|(?:less|kam|kami) kar\\w*|round off|take off (?:\\w+ ){1,3}(?:percent|rupees?|hundred|thousand)",
      "(?:कम|कमी) कर",
    ),
  ],
  [
    "q118",
    2.9,
    re(
      "(?:other|another|dusr[aie]|doosr[aie]|competitor\\w*|rival\\w*).*(?:compan\\w*|shop|brand|coaching|class|buraa?i|bad|better|compare)|(?:burai|badmouth|bad about)",
      "(?:दूसर|दुसर|इतर)\\S* .*(?:कंपनी|दुकान|ब्रांड|बुराई|वाईट)|बुराई",
    ),
  ],
  [
    "q119",
    2.9,
    re(
      "(?:get|come|call|let you) (?:back|know)|let me see|will see|dekh(?:te|enge|ta) hai\\w*|baghto|baghu",
      "देखते हैं|देखेंगे|बघतो|बघू|कळवतो|कळवते",
    ),
    re(
      "say|says|said|if|when|bol\\w*|keh\\w*|agar|mhan\\w*|jar",
      "बोल|कह|अगर|म्हण|जर",
    ),
  ],
  // First call
  [
    "q071",
    2.2,
    re(
      "(?:come|comes|came|aat[ae]|milt[aei]|yet\\w*|leads?|enquir\\w*).*(?:google|instagram|insta|facebook|justdial|indiamart|referr\\w*|reference|word of mouth|walk ?-?in|ads?|website)|(?:google|instagram|insta|facebook|justdial|indiamart|reference|website) (?:se|varun|pe)",
      "(?:गूगल|इंस्टा|फेसबुक|रेफरेंस|ओळखी)\\S*",
    ),
  ],
  [
    "q075",
    2.4,
    re(
      "(?:note|enter|write|update|likh\\w*|lih\\w*).*(?:app|crm|register|diary|sheet|excel)|(?:app|crm|register|diary|sheet|excel).*(?:note|enter|write|update|likh\\w*|lih\\w*)",
      "(?:ऐप|अॅप|ॲप|रजिस्टर|डायरी|शीट).*(?:लिख|लिह|नोट)",
    ),
  ],
  [
    "q080",
    2.9,
    re(
      "just (?:want|wants|asking|looking|need|checking)|only (?:asking|looking|want)|(?:sirf|bas|fakt) (?:info\\w*|jaa?nkari|rate|price|mahiti|pooch\\w*)",
      "(?:सिर्फ|बस|फक्त) (?:जानकारी|रेट|माहिती|पूछ)",
    ),
  ],
  ["q085", 2.7, re("budget", "बजट|बजेट"), ASK],
  [
    "q086",
    2.8,
    re(
      "who else|kaun (?:decide|faisla|final)|decision maker|who decides",
      "कौन (?:फैसला|तय)|कोण (?:ठरव|निर्णय)",
    ),
    ASK,
  ],
  ["q073", 3.4, LEAD, TIME],
  [
    "q073",
    2.4,
    re(
      "new lead|nay[aie] lead|navin lead|lead (?:aa?t[aei]|aay[ae]|comes|aali|ali)",
      "(?:नई|नया|नवीन|नवी) लीड|लीड (?:आ)",
    ),
  ],
  ["q078", 3.2, re("busy|vyast", "बिजी|बिझी|व्यस्त")],
  ["q079", 2.9, ASK, FIRST, PRICE],
  [
    "q076",
    2.8,
    re(
      "(?:first|pehl[aie]|pahil[aei]) (?:line|sentence|minute|words?)|start (?:the |a |every )?call|call (?:shuru|suru|start)|(?:say|tell|bol\\w*|bata\\w*|sang\\w*) (?:your|my|our|apna) name|apna na+m|namaste|good morning",
      "(?:पहला|पहली|पहिलं|पहिले|पहिल्या) (?:लाइन|वाक्य|मिनट|मिनिट)|कॉल (?:शुरू|सुरू)|अपना नाम|आपलं नाव|स्वतःचं नाव|नमस्ते|नमस्कार",
    ),
  ],
  [
    "q074",
    2.8,
    re(
      "before (?:you |every |the |a |any |making )?call\\w*|call (?:karne )?se pehle|call kar\\w* aadhi",
      "कॉल (?:करने )?से पहले|कॉल करण्याआधी|फोन (?:करने )?से पहले",
    ),
  ],
  [
    "q093",
    2.4,
    re(
      "demos?|presentation|samples?|showroom|tasting|free (?:class|visit|session)|site visit",
      "डेमो|सैंपल|सॅम्पल|शोरूम",
    ),
  ],
  [
    "q096",
    2.4,
    re(
      "next step|agla (?:step|kadam)|fix (?:a |the )?(?:time|date|meeting|visit)|appointment|(?:visit|meeting) fix",
      "अगला कदम|पुढचं पाऊल|(?:मीटिंग|विजिट|भेट) (?:फिक्स|ठरव)",
    ),
  ],
  [
    "q095",
    2.5,
    re(
      "(?:don'?t|do not) know the answer|can'?t answer|jawab nahi pata|nahi pata",
      "(?:जवाब|उत्तर) (?:नहीं पता|माहीत नाही)|पता नहीं (?:है|हो)",
    ),
  ],
  [
    "q090",
    2.2,
    re(
      "(?:size|how many|kitne|kiti|budget|zaroorat|jarurat|requirement|need).*(?:ask|pooch\\w*|puch\\w*|vichar\\w*)|(?:ask|pooch\\w*|puch\\w*|vichar\\w*).*(?:size|how many|kitne|kiti|zaroorat|jarurat|requirement|need)",
      "(?:ज़रूरत|जरूरत|गरज|कितने|किती|साइज).*(?:पूछ|विचार)|(?:पूछ|विचारा).*(?:ज़रूरत|जरूरत|गरज|कितने|किती|साइज)",
    ),
  ],
  // Product
  [
    "q047",
    3.2,
    re(
      "best ?-?sell\\w*|sells? (?:the )?(?:most|best)|sabse (?:zyada|jyada|jada) (?:\\w+ ){0,2}(?:bik|chal)\\w*|sagl\\w* jast(?:a)? (?:vik|chal)\\w*|fast moving",
      "सबसे (?:ज़्यादा|ज्यादा) (?:\\S+ ){0,2}(?:बिक|चल)|(?:सर्वात|सगळ्यात) जास्त (?:\\S+ ){0,2}(?:विक|चाल|खप)",
    ),
  ],
  [
    "q054",
    2.1,
    re(
      "(?:not|isn'?t|aren'?t) (?:included|part of|with)|(?:we|hum|ham) only (?:do|give|handle|provide)|on their own",
      "शामिल नहीं|समाविष्ट नाही",
    ),
  ],
  ["q055", 2.4, re("difference|fark|farak|pharak", "फर्क|फ़र्क|फरक")],
  ["q062", 2.7, NEVER, SAY, re("price|lie", "कीमत|दाम|झूठ|खोट")],
  [
    "q062",
    2.4,
    re(
      "(?:can'?t|cannot|never|don'?t|do not|no one can) (?:promise|guarantee|claim)|(?:promise|waada|wada|vachan) (?:mat|nahi|nako|na)",
      "(?:वादा|वचन|प्रॉमिस) (?:मत|नहीं|नको|नका|देऊ)",
    ),
  ],
  [
    "q060",
    2.3,
    re(
      "not (?:right|good|suitable|meant) for|(?:sahi|theek) nahi",
      "के लिए (?:सही|ठीक) नहीं|साठी (?:योग्य|बरोबर) नाही",
    ),
  ],
  ["q053", 2.3, re("includ\\w*|shamil", "शामिल|समावेश")],
  [
    "q058",
    2.4,
    re(
      "results?|asar|farak pad\\w*|difference (?:shows|comes)",
      "असर|रिजल्ट|रिझल्ट|परिणाम|फर्क (?:पड़|दिख)",
    ),
    TIME,
  ],
  [
    "q053",
    2.2,
    re(
      "(?:customer|they|you|unko|unhe|grahak\\w*) (?:also )?(?:gets?|ko milta|ko milte)|comes with|ke saath (?:aata|milta|milti)|in the box|sobat (?:yet|mil)\\w*",
      "के साथ (?:आता|आती|मिलता|मिलती)|सोबत (?:येत|मिळ)|(?:ग्राहक|कस्टमर) को (?:मिलता|मिलती)",
    ),
  ],
  [
    "q048",
    2,
    re(
      "made (?:of|from|in)|banta hai|bana hai|material|quality|steel|wood\\w*|cotton|fabric|features?",
      "से बन|बना है|बनवल|मटेरियल|क्वालिटी|लकड़ी|लाकूड|लाकड|स्टील|कपड़ा",
    ),
  ],
  [
    "q045",
    2,
    re(
      "(?:we|hum|ham|amhi|aamhi) (?:sell|make|manufacture|have) .*(?:products?|types?|kinds?|models?|courses?|services?)|(?:products?|models?|courses?|services?) (?:hai|hain|ahet|aahet)",
      "(?:प्रोडक्ट|मॉडल|कोर्स|सर्विस)\\S* (?:हैं|है|आहेत)",
    ),
  ],
  // Customer
  [
    "q009",
    3.4,
    re(
      "(?:first|pehl[aie]|pahil[aei]) (?:ever )?(?:customer|client|order|grahak)",
      "(?:पहला|पहली|पहिला|पहिली) (?:ग्राहक|कस्टमर|क्लाइंट|क्लायंट|ऑर्डर)",
    ),
  ],
  [
    "q039",
    2.6,
    re(
      "(?:final )?(?:decision|decid\\w*|faisla|nirnay)",
      "फैसला|फ़ैसला|निर्णय",
    ),
    re(
      "owner|wife|husband|father|mother|parents?|doctor|principal|malik|papa|partner|manager|who|kaun|purchase|always|usually",
      "मालिक|पत्नी|पापा|बायको|पार्टनर|कौन|कोण",
    ),
  ],
  [
    "q037",
    2.4,
    re(
      "worr(?:y|ied|ies)|afraid|scared|dar(?:te|ta)|(?:biggest|main) (?:doubt|concern|fear|worry)",
      "डर(?:ते|ता|\\s)|भीती|घाबर|चिंता",
    ),
  ],
  ["q041", 2.2, re("budget", "बजट|बजेट")],
  [
    "q023",
    2.5,
    re(
      "(?:our|hamare|humare|hamara|aamche|amche) (?:\\w+ ){0,2}(?:customers?|clients?|grahak\\w*|students|patients|guests)|(?:most|mostly|zyadatar|jyadatar|bahutek)\\b.*(?:customers?|clients?|grahak\\w*|offices?|parents|students|shops?)|(?:customers?|clients?) (?:are|zyadatar|mostly)",
      "(?:हमारे|हमारा|आमचे|आमचा) (?:\\S+ ){0,2}(?:ग्राहक|कस्टमर|क्लाइंट|क्लायंट)|(?:ज़्यादातर|ज्यादातर|बहुतेक).*(?:ग्राहक|कस्टमर|लोग|लोक|ऑफिस)",
    ),
  ],
  [
    "q027",
    2.1,
    re(
      "(?:their|unki|unka|tyanch[aiy]\\w*) (?:\\w+ )?(?:problem|dikkat|pareshani|adchan)|(?:problem|dikkat|pareshani) (?:thi|hoti|hai|was|is)",
      "(?:समस्या|दिक्कत|परेशानी|अडचण|त्रास) (?:थी|होती|है|असतो|असते|होता)",
    ),
  ],
  [
    "q024",
    2.1,
    re(
      "(?:who|what|jinke|jo) (?:\\w+ ){0,3}(?:do|serve|suit) (?:\\w+ )?best|best (?:for|with) (?:\\w+ ){0,3}(?:families|offices|schools|people|customers?)",
    ),
  ],
  [
    "q154",
    2.4,
    re(
      "(?:old|existing|happy|regular|purane|june|june) (?:customers?|clients?|grahak\\w*).*(?:bring|send|refer|come|back|lat\\w*|aat\\w*|yet\\w*)|again and again|every year",
      "(?:पुराने|जुने) (?:ग्राहक|कस्टमर)",
    ),
  ],
  // Story
  [
    "q002",
    3,
    re(
      "start(?:ed)?|began|opened|found(?:ed)?|shuru\\w*|suru\\w*|established",
      "शुरू|शुरुआत|सुरू|सुरु|स्थापना",
    ),
    re(
      "(?:19|20)\\d\\d|years? ago|saal (?:pehle|se)|varsh\\w*",
      "(?:19|20)\\d\\d|२०\\d\\d|साल (?:पहले|से)|वर्ष",
    ),
  ],
  [
    "q003",
    2.5,
    re(
      "(?:i|main|mai|mi) (?:was|used to|worked|pehle|aadhi)\\b.*(?:job|worked?|working|naukri|nokri|kaam|teacher|engineer|salesman|shop)|(?:isse|iske) pehle.*(?:naukri|job|kaam)",
      "(?:मैं|मी) .*(?:नौकरी|नोकरी|जॉब) (?:कर|थ|हो)",
    ),
  ],
  [
    "q003",
    2.4,
    re(
      "(?:used to|worked as|was an?) .*before|before (?:this|that|starting),? i|pehle main .*(?:tha|thi|karta|karti)",
    ),
  ],
  [
    "q004",
    2.6,
    re("ideas?|khayal|suchl[aei]", "आइडिया|आयडिया|ख्याल|सुचल|कल्पना"),
  ],
  [
    "q007",
    2.5,
    re(
      "hardest|struggle\\w*|(?:sabse |bahut |khup )?(?:mushkil|kathin)",
      "मुश्किल|कठीण|कठिन|संघर्ष",
    ),
    re(
      "start\\w*|begin\\w*|shuru\\w*|suru\\w*|was|were|tha|thi|hot[aei]",
      "शुरू|शुरुआत|सुरु|सुरू|था|थी|होत",
    ),
  ],
  [
    "q012",
    2.6,
    re(
      "(?:my|our|biggest|meri|hamari|majhi) (?:\\w+ )?(?:mistakes?|galti|chuk)",
      "(?:मेरी|हमारी|माझी|आमची|सबसे बड़ी|मोठी) (?:\\S+ )?(?:गलती|ग़लती|चूक)",
    ),
  ],
  [
    "q015",
    2.5,
    re(
      "vision|dream|sapna|next (?:few|two|three|five|\\d+) years|aane wale",
      "सपना|स्वप्न|विज़न|आने वाले|पुढच्या (?:\\S+ )?वर्ष",
    ),
  ],
  [
    "q017",
    2.7,
    re(
      "never (?:lie|cheat)|honest\\w*|jhooth|imaandar\\w*|pramanik\\w*|our values?|usool|principles?|khot[ae]",
      "झूठ|ईमानदार|इमानदार|प्रामाणिक|खोटं|खोटे|उसूल|तत्त्व",
    ),
  ],
  [
    "q022",
    1.8,
    re(
      "(?:we|our company|hum|ham|amhi|aamhi) (?:\\w+ ){0,4}(?:make|makes|sell|sells|provide|manufacture|teach|help|banate|bechte|sikhate|banavto|vikto)",
      "(?:हम|हमारी कंपनी|आम्ही) (?:\\S+ ){0,5}(?:बनाते|बेचते|सिखाते|बनवतो|विकतो|शिकवतो|छापतो|करतो)",
    ),
  ],
  ["q016", 2.3, re("mission", "मिशन")],
  [
    "q024",
    2.8,
    re(
      "(?:best|ideal|perfect|right) (?:customers?|clients?|fit)",
      "(?:सबसे अच्छ|सर्वात चांगल)\\S* (?:ग्राहक|कस्टमर)",
    ),
  ],
  [
    "q039",
    2.2,
    re("(?:decid\\w*|decision|faisla|nirnay)", "फैसला|फ़ैसला|निर्णय|डिसाइड"),
  ],
  [
    "q042",
    2.6,
    re(
      "ready to buy|(?:buying )?signs?|serious (?:buyers?|customers?)",
      "खरीदने वाला|सीरियस",
    ),
  ],
  [
    "q043",
    2.1,
    re(
      "(?:we|hum|ham|amhi) (?:don'?t|do not|never|can'?t) (?:do|take|accept|sell|work|make|offer|give)|(?:is|are) not accepted|(?:nahi|nahin|nhi) (?:lete|karte|bechte|dete)|(?:ghet|karat|det) nahi",
      "नहीं (?:लेते|करते|बेचते|देते)|(?:घेत|करत|देत|विकत) नाही",
    ),
  ],
  [
    "q056",
    2.2,
    re(
      "recommend\\w*|suggest\\w*|(?:better|best|suits?|right) for|ke liye (?:best|sahi|accha|achha)",
      "के लिए (?:सही|अच्छ|बेस्ट)|साठी (?:योग्य|चांगल|बेस्ट)",
    ),
  ],
  // Practice
  [
    "q162",
    2.7,
    re(
      "(?:call|bring|involve|tell|ask) (?:me|a senior|your senior|the manager|your manager)|(?:mujhe|mujhko|mala|senior ko|manager ko) (?:bula\\w*|bata\\w*|phone|call|sang\\w*)",
      "(?:मुझे|मला|सीनियर को|मैनेजर को|सीनियरला|मॅनेजरला) (?:बुला|बता|फोन|कॉल|सांग|विचार)",
    ),
  ],
  [
    "q163",
    2.5,
    re(
      "practi[cs]\\w*|role ?play|rehears\\w*|saraa?v",
      "प्रैक्टिस|प्रॅक्टिस|अभ्यास|सराव",
    ),
  ],
];

/** What a subject says of its place alone, where no question fits: never which
 *  question, only which part of the brain. */
const PLACES: readonly (readonly [number, RegExp])[] = [
  [4, PRICE],
  [4, re("money|pais[ae]|paisa", "पैसे|पैसा")],
  [5, re("after (?:the )?(?:call|sale|order)|payment|order", "पेमेंट|ऑर्डर")],
  [3, CALL],
  [1, WHO],
  [
    2,
    re(
      "product|item|model|stock|warehouse|quality",
      "प्रोडक्ट|माल|स्टॉक|वस्तू",
    ),
  ],
  [
    0,
    re("company|business|team|founder", "कंपनी|कम्पनी|बिजनेस|व्यवसाय|धंधा|टीम"),
  ],
];

/** Words a thought goes on with: they never begin a subject by themselves. */
const GOES_ON = re(
  "and|also|so|because|but|then|or|that|this|it|they|he|she|which|aur|toh?|kyu\\w*|kyo\\w*|lekin|par|phir|fir|ya|wo|woh|vo|yeh|ye|uske|isse|usse|ani|mhanun|karan|pan|mag|te|tyamule|like|even|only",
  "(?:और|तो|क्योंकि|लेकिन|पर|फिर|या|वो|वह|यह|ये|उसके|इससे|उससे|आणि|म्हणून|कारण|पण|मग|ते|त्यामुळे|हे)(?![\\u0900-\\u097f])",
);

const GOES_ON_FIRST = new RegExp(`^(?:${GOES_ON.source})`, "iu");

/** Where one breath may turn to the next subject. */
const TURN =
  /\s+(?=(?:and|so|also|then|now|next|if|when|but|aur|phir|fir|ab|agar|jab|lekin|ani|aani|mag|jar|jevha|pan|और|फिर|अब|अगर|जब|लेकिन|आणि|मग|आता|जर|जेव्हा|पण)\s)/iu;
/** Sentences end at a stop with a space after it: "8.5" is one number. */
const sentencesOf = (text: string) =>
  text.replace(/([.?!।][)"'”’]*)\s+/gu, "$1\n").split(/\s*\n+\s*/u);
const SHORT = /(?:^|\s)(?:rs|no|mr|mrs|ms|dr|approx|st|vs|e\.g|i\.e)\.$/iu;
const LONG = 90;
/** One answer holds at most 4,000 letters. */
const FULL = 3600;
/** As many answers as the server keeps of one talk. */
const MOST = 40;

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** The same words in stretches that each fit one answer. */
function fitting(text: string): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length >= FULL) {
    const space = rest.lastIndexOf(" ", FULL - 1);
    // Never through the middle of an emoji, which is two letters long here.
    const at =
      space > 0
        ? space
        : FULL - (/[\ud800-\udbff]/.test(rest[FULL - 2]) ? 2 : 1);
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  return rest ? [...out, rest] : out;
}

/** His talk in the smallest pieces a subject can change between: sentences,
 *  pauses, and in a long breath the words that turn to something else.
 *  `paused`: he drew breath before it. */
function breaths(
  lines: readonly string[],
): { text: string; paused: boolean }[] {
  const out: { text: string; paused: boolean }[] = [];
  for (const line of lines) {
    const sentences: string[] = [];
    for (const part of sentencesOf(line.trim())) {
      const last = sentences.at(-1);
      // "Rs. 400" ends no sentence.
      if (last !== undefined && SHORT.test(last))
        sentences[sentences.length - 1] = `${last} ${part}`;
      else if (part.trim()) sentences.push(part.trim());
    }
    let paused = true;
    const add = (text: string) => {
      // One breath without a stop can be longer than an answer may be.
      for (const part of fitting(text)) {
        out.push({ text: part, paused });
        paused = false;
      }
    };
    for (const sentence of sentences) {
      if (sentence.length <= LONG) {
        add(sentence);
        continue;
      }
      let held = "";
      for (const part of sentence.split(TURN)) {
        if (held && words(held) >= 5 && words(part) >= 4) {
          add(held);
          held = part;
        } else held = held ? `${held} ${part}` : part;
      }
      if (held) add(held);
    }
  }
  return out;
}

/** The guide's question a breath is about, when a rule knows it. */
function ruleOf(
  text: string,
  known: ReadonlyMap<string, number>,
  home: number | null,
): { asked: string; part: number } | null {
  let best: { asked: string; part: number; weight: number } | null = null;
  for (const [asked, weight, has, and, not] of RULES) {
    const part = known.get(asked);
    if (part === undefined) continue;
    const heavy = weight + (part === home ? 0.6 : 0);
    if (best && heavy <= best.weight) continue;
    if (has.test(text) && (!and || and.test(text)) && !not?.test(text))
      best = { asked, part, weight: heavy };
  }
  return best;
}

/** A question of his own begins as his own first words. */
export function firstWords(text: string): string {
  const line = sentencesOf(text.trim())[0];
  if (line.length <= 90) return line.replace(/[.।]$/u, "");
  const cut = line.slice(0, 90).replace(/[\ud800-\udbff]$/, "");
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), 40));
}

type Held = { text: string; asked: string | null; part: number };

/**
 * The talk as separate answers, in the order he came to each. `home`: the part
 * he was asked to talk about, where whatever no rule knows belongs.
 */
export function sortTalk(
  lines: readonly string[],
  brain: OpenBrain,
  home: number | null = null,
): TalkPiece[] {
  const known = new Map(
    brain.questions.map((item) => [
      item.id,
      brain.days.findIndex(({ day }) => day === item.day),
    ]),
  );
  const held: Held[] = [];
  for (const { text, paused } of breaths(lines)) {
    const last = held.at(-1);
    const rule = ruleOf(text, known, home);
    const place = PLACES.find(([, subject]) => subject.test(text))?.[0];
    const joins =
      last &&
      last.text.length + text.length < FULL &&
      (rule
        ? rule.asked === last.asked
        : words(text) <= (paused ? 3 : 6) ||
          GOES_ON_FIRST.test(text) ||
          // One long breath with no question yet is still one thought.
          (!paused && !last.asked && (place ?? last.part) === last.part));
    if (joins) {
      last.text = `${last.text} ${text}`;
      continue;
    }
    // A subject no word tells is about the company, not about what came before.
    const part = rule?.part ?? home ?? place ?? 0;
    held.push({ text, asked: rule?.asked ?? null, part });
  }
  // Forty answers are the most one talk keeps: the shortest loose ones close up.
  while (held.length > MOST) {
    let at = -1;
    for (let next = 1; next < held.length; next += 1) {
      const both = held[next - 1].text.length + held[next].text.length;
      if (held[next].asked && held[next - 1].asked !== held[next].asked)
        continue;
      if (both >= FULL) continue;
      if (at < 0 || both < held[at - 1].text.length + held[at].text.length)
        at = next;
    }
    if (at < 0) break;
    held[at - 1].text = `${held[at - 1].text} ${held[at].text}`;
    held.splice(at, 1);
  }
  // A few first words before the subject ("So, about us:") lead into it.
  if (
    held.length > 1 &&
    !held[0].asked &&
    words(held[0].text) <= 6 &&
    held[0].text.length + held[1].text.length < FULL
  ) {
    const [lead, next] = held;
    held.splice(0, 2, { ...next, text: `${lead.text} ${next.text}` });
  }
  // He came back to something: one answer, in two paragraphs.
  const out: Held[] = [];
  for (const piece of held) {
    const same =
      piece.asked &&
      out.find(
        (one) =>
          one.asked === piece.asked &&
          one.text.length + piece.text.length < FULL,
      );
    if (same) same.text = `${same.text}\n\n${piece.text}`;
    else out.push(piece);
  }
  return out.map(({ text, asked, part }) => ({
    text,
    asked,
    part,
    question:
      brain.questions.find(({ id }) => id === asked)?.text ??
      firstWords(text).slice(0, MAX_QUESTION),
  }));
}

/** Every question the rules name, for the test that holds them to the guide. */
export const RULED = [...new Set(RULES.map(([asked]) => asked))];

/** Themes with the most still to say, the emptiest first, with about how long
 *  they take: half a minute an open question. */
export function stillQuiet(
  parts: readonly BrainPart[],
  most = 3,
  /** Just spoken of: the others come before them. */
  grew: ReadonlyMap<number, number> = new Map(),
): { part: BrainPart; minutes: number }[] {
  return parts
    .map((part) => ({
      part,
      open: part.questions.length - part.answered,
      share:
        (part.answered + part.own.length) / Math.max(1, part.questions.length) +
        (grew.has(part.at) ? 0.25 : 0),
    }))
    .filter(({ open }) => open > 0)
    .sort((a, b) => a.share - b.share || b.open - a.open)
    .slice(0, most)
    .map(({ part, open }) => ({
      part,
      minutes: Math.max(1, Math.round(open / 2)),
    }));
}
