/**
 * Messages every business needs, ready to send for approval (Release 17). Each
 * is marked as Meta sorts it: about something they booked or bought, or else a
 * follow-up or an offer, however politely it is put. What answers an enquiry is
 * the second kind, also when they asked for it.
 */
import {
  Banknote,
  BellRing,
  CalendarCheck,
  FileText,
  Gift,
  Hand,
  PartyPopper,
  PhoneCall,
  PhoneMissed,
  PhoneOff,
  Sparkles,
  Star,
  Undo2,
  type LucideIcon,
} from "lucide-react";

import { business, NAME, type Kind, type Part } from "./rules";

/** In the words: {name}, {business} and each part's own key. */
type Extra = Record<string, { label: string; example: string }>;
export type Starter = {
  key: string;
  title: string;
  /** When to use it, in a few words. */
  when: string;
  icon: LucideIcon;
  kind: Kind;
  extra?: Extra;
  text: { en: string; hi: string; mr: string };
};

const WHEN = { label: "Day and time", example: "Monday, 5 pm" };

export const STARTERS: readonly Starter[] = [
  {
    key: "welcome",
    title: "Welcome",
    when: "Right after they ask",
    icon: Hand,
    kind: "MARKETING",
    text: {
      en: "Hi {name}, thank you for contacting {business}. We have your enquiry and will call you soon. You can also ask us anything here.",
      hi: "नमस्ते {name}, {business} से संपर्क करने के लिए धन्यवाद। आपकी पूछताछ हमें मिल गई है और हम जल्द ही आपको कॉल करेंगे। कोई सवाल हो तो यहीं लिखें।",
      mr: "नमस्कार {name}, {business} कडे चौकशी केल्याबद्दल धन्यवाद. तुमची चौकशी आम्हाला मिळाली आहे आणि आम्ही लवकरच तुम्हाला कॉल करू. काही प्रश्न असेल तर इथेच लिहा.",
    },
  },
  {
    key: "call_back",
    title: "Call back",
    when: "They asked for a call",
    icon: PhoneCall,
    kind: "MARKETING",
    text: {
      en: "Hi {name}, you asked {business} for a call. What time suits you today? Reply here and we will call you then.",
      hi: "नमस्ते {name}, आपने {business} से कॉल के लिए कहा था। आज किस समय बात करना ठीक रहेगा? यहीं जवाब दें, हम उसी समय कॉल करेंगे।",
      mr: "नमस्कार {name}, तुम्ही {business} कडून कॉल मागितला होता. आज कोणत्या वेळी बोलणे सोयीचे आहे? इथेच उत्तर द्या, आम्ही त्याच वेळी कॉल करू.",
    },
  },
  {
    key: "missed_call",
    title: "Missed call",
    when: "They called, you couldn't answer",
    icon: PhoneMissed,
    kind: "MARKETING",
    text: {
      en: "Hi {name}, sorry we missed your call to {business}. Reply here with a good time and we will call you back.",
      hi: "नमस्ते {name}, {business} पर आपका कॉल हम उठा नहीं पाए, इसके लिए क्षमा करें। सही समय यहीं लिखें, हम आपको कॉल करेंगे।",
      mr: "नमस्कार {name}, {business} ला आलेला तुमचा कॉल आम्ही घेऊ शकलो नाही, क्षमस्व. सोयीची वेळ इथे लिहा, आम्ही तुम्हाला कॉल करू.",
    },
  },
  {
    key: "tried_calling",
    title: "We tried calling",
    when: "They didn't pick up",
    icon: PhoneOff,
    kind: "MARKETING",
    text: {
      en: "Hi {name}, we called you about your enquiry with {business} but couldn't reach you. When is a good time to talk?",
      hi: "नमस्ते {name}, {business} में आपकी पूछताछ के बारे में हमने कॉल किया था, पर बात नहीं हो पाई। बात करने का सही समय कौन सा है?",
      mr: "नमस्कार {name}, {business} मधील तुमच्या चौकशीबद्दल आम्ही कॉल केला होता, पण बोलणे झाले नाही. बोलण्यासाठी सोयीची वेळ कोणती?",
    },
  },
  {
    key: "meeting_confirmed",
    title: "Meeting booked",
    when: "A visit or meeting is fixed",
    icon: CalendarCheck,
    kind: "UTILITY",
    extra: { when: WHEN },
    text: {
      en: "Hi {name}, your meeting with {business} is booked for {when}. Reply here if you need another time.",
      hi: "नमस्ते {name}, {business} के साथ आपकी मुलाकात {when} के लिए तय हो गई है। समय बदलना हो तो यहीं लिखें।",
      mr: "नमस्कार {name}, {business} सोबत तुमची भेट {when} साठी ठरली आहे. वेळ बदलायची असेल तर इथेच लिहा.",
    },
  },
  {
    key: "meeting_reminder",
    title: "Meeting reminder",
    when: "The day before",
    icon: BellRing,
    kind: "UTILITY",
    extra: { when: WHEN },
    text: {
      en: "Hi {name}, a reminder of your meeting with {business} on {when}. Reply here if you can't make it.",
      hi: "नमस्ते {name}, याद दिला दें कि {business} के साथ आपकी मुलाकात {when} को है। न आ सकें तो यहीं बता दें।",
      mr: "नमस्कार {name}, {business} सोबतच्या तुमच्या भेटीची ही आठवण. भेट {when} ला आहे. येणे शक्य नसेल तर इथेच कळवा.",
    },
  },
  {
    key: "details",
    title: "Details they asked for",
    when: "Prices, address, papers",
    icon: FileText,
    kind: "MARKETING",
    extra: {
      details: {
        label: "The details",
        example: "open 10 am to 7 pm, second floor, Main Road",
      },
    },
    text: {
      en: "Hi {name}, here is what you asked {business} for: {details}. Reply here if anything is not clear.",
      hi: "नमस्ते {name}, आपने {business} से जो जानकारी माँगी थी वह यह है: {details}। कुछ समझ न आए तो यहीं पूछें।",
      mr: "नमस्कार {name}, तुम्ही {business} कडे मागितलेली माहिती अशी आहे: {details}. काही समजले नाही तर इथेच विचारा.",
    },
  },
  {
    key: "payment_reminder",
    title: "Payment reminder",
    when: "Something is due",
    icon: Banknote,
    kind: "UTILITY",
    extra: {
      amount: { label: "Amount", example: "₹5,000" },
      day: { label: "Due day", example: "10 January" },
    },
    text: {
      en: "Hi {name}, your payment of {amount} to {business} is due on {day}. If you have already paid, please ignore this message.",
      hi: "नमस्ते {name}, {business} को आपका {amount} का भुगतान {day} तक देना है। अगर आप भुगतान कर चुके हैं तो इस संदेश पर ध्यान न दें।",
      mr: "नमस्कार {name}, {business} ला तुमचे {amount} चे पेमेंट {day} पर्यंत द्यायचे आहे. पैसे भरले असतील तर या संदेशाकडे दुर्लक्ष करा.",
    },
  },
  {
    key: "feedback",
    title: "How did we do",
    when: "After a visit or a purchase",
    icon: Star,
    kind: "UTILITY",
    text: {
      en: "Hi {name}, thank you for your visit to {business}. How was it? Reply with a number from 1 to 5, where 5 is the best.",
      hi: "नमस्ते {name}, {business} में आने के लिए धन्यवाद। आपका अनुभव कैसा रहा? 1 से 5 तक एक अंक भेजें, 5 सबसे अच्छा।",
      mr: "नमस्कार {name}, {business} ला भेट दिल्याबद्दल धन्यवाद. तुमचा अनुभव कसा होता? 1 ते 5 मधील एक आकडा पाठवा, 5 सर्वात चांगला.",
    },
  },
  {
    key: "follow_up",
    title: "Follow-up",
    when: "They went quiet",
    icon: Undo2,
    kind: "MARKETING",
    text: {
      en: "Hi {name}, you had asked {business} about our services. Are you still interested? Reply here and we will help you with the next step.",
      hi: "नमस्ते {name}, आपने {business} से हमारी सेवाओं के बारे में पूछा था। क्या आप अब भी इच्छुक हैं? यहीं जवाब दें, हम आगे मदद करेंगे।",
      mr: "नमस्कार {name}, तुम्ही {business} कडे आमच्या सेवांबद्दल विचारले होते. तुम्हाला अजूनही रस आहे का? इथेच उत्तर द्या, आम्ही पुढे मदत करू.",
    },
  },
  {
    key: "offer",
    title: "Offer",
    when: "A price or a deal",
    icon: Gift,
    kind: "MARKETING",
    extra: {
      offer: { label: "The offer", example: "10% off your first booking" },
      day: { label: "Last day", example: "31 January" },
    },
    text: {
      en: "Hi {name}, {business} has an offer for you: {offer}. It is open till {day}. Reply here to know more.",
      hi: "नमस्ते {name}, {business} की ओर से आपके लिए एक ऑफ़र है: {offer}। यह {day} तक है। ज़्यादा जानने के लिए यहीं लिखें।",
      mr: "नमस्कार {name}, {business} कडून तुमच्यासाठी एक ऑफर आहे: {offer}. ही {day} पर्यंत आहे. अधिक माहितीसाठी इथेच लिहा.",
    },
  },
  {
    key: "festival_greeting",
    title: "Festival greeting",
    when: "Wishes from your team",
    icon: PartyPopper,
    kind: "MARKETING",
    extra: { festival: { label: "Festival", example: "Diwali" } },
    text: {
      en: "Hi {name}, all of us at {business} wish you and your family a very happy {festival}. Thank you for being with us.",
      hi: "नमस्ते {name}, {business} परिवार की ओर से आपको और आपके परिवार को {festival} की हार्दिक शुभकामनाएँ। हमारे साथ जुड़े रहने के लिए धन्यवाद।",
      mr: "नमस्कार {name}, {business} परिवारातर्फे तुम्हाला आणि तुमच्या कुटुंबाला {festival} च्या हार्दिक शुभेच्छा. आमच्यासोबत असल्याबद्दल धन्यवाद.",
    },
  },
  {
    key: "something_new",
    title: "Something new",
    when: "A new product or service",
    icon: Sparkles,
    kind: "MARKETING",
    extra: { what: { label: "What is new", example: "weekend batches" } },
    text: {
      en: "Hi {name}, there is something new at {business}: {what}. Reply here and we will send you the details.",
      hi: "नमस्ते {name}, {business} में कुछ नया है: {what}। यहीं जवाब दें, हम आपको पूरी जानकारी भेजेंगे।",
      mr: "नमस्कार {name}, {business} मध्ये काहीतरी नवीन आहे: {what}. इथेच उत्तर द्या, आम्ही सर्व माहिती पाठवू.",
    },
  },
];

export type StarterLanguage = keyof Starter["text"];
export const isStarterLanguage = (code: string): code is StarterLanguage =>
  code === "en" || code === "hi" || code === "mr";

/** A ready message as the writer takes it: words with named parts. */
export function started(
  starter: Starter,
  language: StarterLanguage,
  ours?: string | null,
): { text: string; parts: Part[] } {
  const all: Record<string, Part> = {
    name: NAME,
    business: business(ours),
    ...Object.fromEntries(
      Object.entries(starter.extra ?? {}).map(([key, part]) => [
        key,
        { ...part, means: "other" as const },
      ]),
    ),
  };
  return {
    text: starter.text[language].replace(
      /\{(\w+)\}/g,
      (_, key: string) => `[${all[key].label}]`,
    ),
    parts: Object.values(all),
  };
}

/** The ready message a template of ours came from ("welcome_2" too). */
export const starterOf = (name: string): Starter | undefined =>
  STARTERS.find((item) => item.key === name.replace(/_\d+$/, ""));
