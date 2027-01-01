"use client";

/** Offers and names on a picture, said in the three languages of the app; and
 *  what the buyer reads, in the language the seller picks. */

import { useSyncExternalStore } from "react";

import { rupees } from "../money/money-words";
import type { OfferMade, Product } from "./products-client";

export type Tongue = "en" | "hi" | "mr";
export const TONGUES: { id: Tongue; name: string }[] = [
  { id: "en", name: "English" },
  { id: "hi", name: "हिन्दी" },
  { id: "mr", name: "मराठी" },
];

const EN = {
  offer: "Offer",
  offers: "Offers",
  nameOnIt: "Name on it",
  offerAbout: "The price and the dates, on one page",
  nameAbout: "Their name on your picture",
  makeOffer: "Make the offer",
  making: "Making it",
  another: "Another offer",
  again: "Make it again",
  send: "Send",
  sendInChat: "Send in chat",
  saveOnLead: "Save on the lead",
  saved: "Saved on the lead",
  savePdf: "Save the PDF",
  copyWords: "Copy the words",
  copied: "Copied",
  notCopied: "Not copied",
  notSaved: "Not saved",
  notMade: "No offer yet",
  notSent: "Not sent",
  notNoted: "Sent, but not noted here",
  priceChanged: "The price changed. Look once more.",
  buyer: "Buyer’s name",
  howMany: "How many?",
  type: "Type",
  lastDay: "Offer until",
  bookLanguage: "Language",
  messageLanguage: "Write it in",
  withName: "Their name on it",
  name: "Name",
  logo: "Logo",
  askYes: "Do you have the buyer’s yes?",
  yesPick: "Yes, pick the logo",
  noParty: "No party symbols.",
  otherLogo: "Another logo",
  tooLong: (most: number) => `Too long, at most ${most} letters`,
  noRoom: "These letters don’t fit here",
  now: "Now",
  later: "Later",
  least: (many: string) => `Smallest order ${many}`,
  orderBy: (day: string) => `Order by ${day}`,
  delivered: (day: string) => `Delivery ${day}`,
  closed: (day: string) => `Orders ended on ${day}`,
  ended: (day: string) => `Ended on ${day}`,
  until: (day: string) => `until ${day}`,
  noPrice: "No price yet",
  moved: (stage: string) => `Moved to ${stage}`,
  sent: "Offer sent",
  which: "Which one?",
  back: "Back",
  takeAway: "Take away",
  loadFailed: "The picture didn’t load.",
  tryAgain: "Try again",
  forOffers: "For offers",
  languages: "Languages",
  languagesHint: "Hindi, Marathi",
  smallest: "Smallest order",
  payFirst: "To pay first, %",
  lastOrder: "Last order day",
  delivery: "Delivery day",
  includes: "What is included",
  wholeNumber: "A whole number, please.",
  percent: "The part to pay first is 1 to 99.",
  covers: "Names on the picture",
  coversHint: "Sellers write the buyer’s name on it.",
  addPicture: "Add a picture",
  hidden: "Hidden from sellers",
  mark: "Drag over the place for the name",
  look: "Look",
  colour: "Colour",
  ownColour: "Another colour",
  more: "More",
  label: "Name of this picture",
  labelHint: "Hindi",
  on: "Sellers see it",
  most: "Most letters",
  largest: "Largest letters",
  smallestLetters: "Smallest letters",
  addLine: "Add a line that always stands",
  addLogo: "Its own place for a logo",
  addSafe: "Keep the edge clear",
  line: "Line",
  lineText: "What it says",
  lineHint: "With best wishes",
  safe: "Edge",
  tryName: "Try a name",
  tryValue: "श्री गणेश मित्र मंडळ",
  outside: "Something stands outside the edge.",
  save: "Save",
  left: "Left",
  center: "Middle",
  right: "Right",
  plain: "Plain",
  book: "Book",
  strong: "Strong",
};
export type OfferCopy = typeof EN;

const HI: OfferCopy = {
  offer: "ऑफ़र",
  offers: "ऑफ़र",
  nameOnIt: "इस पर नाम",
  offerAbout: "दाम और तारीखें, एक पन्ने पर",
  nameAbout: "आपकी तस्वीर पर उनका नाम",
  makeOffer: "ऑफ़र बनाएँ",
  making: "बन रहा है",
  another: "एक और ऑफ़र",
  again: "फिर से बनाएँ",
  send: "भेजें",
  sendInChat: "चैट में भेजें",
  saveOnLead: "लीड पर रखें",
  saved: "लीड पर रखा",
  savePdf: "PDF रखें",
  copyWords: "शब्द कॉपी करें",
  copied: "कॉपी हुआ",
  notCopied: "कॉपी नहीं हुआ",
  notSaved: "सेव नहीं हुआ",
  notMade: "ऑफ़र नहीं बना",
  notSent: "नहीं गया",
  notNoted: "भेज दिया, पर यहाँ दर्ज नहीं हुआ",
  priceChanged: "दाम बदल गया है। एक बार फिर देखें।",
  buyer: "खरीदार का नाम",
  howMany: "कितने?",
  type: "लिखें",
  lastDay: "ऑफ़र कब तक",
  bookLanguage: "भाषा",
  messageLanguage: "किस भाषा में लिखें",
  withName: "इस पर उनका नाम",
  name: "नाम",
  logo: "लोगो",
  askYes: "क्या खरीदार ने हाँ कहा है?",
  yesPick: "हाँ, लोगो चुनें",
  noParty: "किसी पार्टी का निशान नहीं।",
  otherLogo: "दूसरा लोगो",
  tooLong: (most) => `बहुत लंबा है, ज़्यादा से ज़्यादा ${most} अक्षर`,
  noRoom: "ये अक्षर यहाँ नहीं आते",
  now: "अभी",
  later: "बाद में",
  least: (many) => `कम से कम ${many}`,
  orderBy: (day) => `ऑर्डर ${day} तक`,
  delivered: (day) => `डिलीवरी ${day}`,
  closed: (day) => `ऑर्डर ${day} को बंद हुए`,
  ended: (day) => `${day} को खत्म`,
  until: (day) => `${day} तक`,
  noPrice: "अभी दाम नहीं",
  moved: (stage) => `${stage} में गया`,
  sent: "ऑफ़र भेजा",
  which: "कौन सा?",
  back: "पीछे",
  takeAway: "हटाएँ",
  loadFailed: "तस्वीर नहीं खुली।",
  tryAgain: "फिर कोशिश करें",
  forOffers: "ऑफ़र के लिए",
  languages: "भाषाएँ",
  languagesHint: "हिन्दी, मराठी",
  smallest: "कम से कम ऑर्डर",
  payFirst: "पहले कितना दें, %",
  lastOrder: "ऑर्डर का आखिरी दिन",
  delivery: "डिलीवरी का दिन",
  includes: "इसमें क्या मिलता है",
  wholeNumber: "पूरी संख्या लिखें।",
  percent: "पहले का हिस्सा 1 से 99 तक।",
  covers: "तस्वीर पर नाम",
  coversHint: "सेलर इस पर खरीदार का नाम लगाकर दिखाते हैं।",
  addPicture: "तस्वीर जोड़ें",
  hidden: "सेलर को नहीं दिखती",
  mark: "नाम की जगह पर उँगली खींचें",
  look: "रूप",
  colour: "रंग",
  ownColour: "दूसरा रंग",
  more: "और",
  label: "इस तस्वीर का नाम",
  labelHint: "हिन्दी",
  on: "सेलर को दिखे",
  most: "ज़्यादा से ज़्यादा अक्षर",
  largest: "सबसे बड़े अक्षर",
  smallestLetters: "सबसे छोटे अक्षर",
  addLine: "हमेशा रहने वाली पंक्ति जोड़ें",
  addLogo: "लोगो की अलग जगह",
  addSafe: "किनारा खाली रखें",
  line: "पंक्ति",
  lineText: "क्या लिखा हो",
  lineHint: "शुभकामनाओं के साथ",
  safe: "किनारा",
  tryName: "नाम लिखकर देखें",
  tryValue: "श्री गणेश मित्र मंडल",
  outside: "कुछ किनारे के बाहर है।",
  save: "सेव करें",
  left: "बाएँ",
  center: "बीच में",
  right: "दाएँ",
  plain: "सादा",
  book: "किताबी",
  strong: "मोटा",
};

const MR: OfferCopy = {
  offer: "ऑफर",
  offers: "ऑफर",
  nameOnIt: "यावर नाव",
  offerAbout: "किंमत आणि तारखा, एका पानावर",
  nameAbout: "तुमच्या चित्रावर त्यांचे नाव",
  makeOffer: "ऑफर बनवा",
  making: "बनत आहे",
  another: "आणखी एक ऑफर",
  again: "पुन्हा बनवा",
  send: "पाठवा",
  sendInChat: "चॅटमध्ये पाठवा",
  saveOnLead: "लीडवर ठेवा",
  saved: "लीडवर ठेवले",
  savePdf: "PDF ठेवा",
  copyWords: "मजकूर कॉपी करा",
  copied: "कॉपी झाले",
  notCopied: "कॉपी झाले नाही",
  notSaved: "जतन झाले नाही",
  notMade: "ऑफर बनली नाही",
  notSent: "गेले नाही",
  notNoted: "पाठवली, पण इथे नोंद झाली नाही",
  priceChanged: "किंमत बदलली आहे. पुन्हा एकदा पाहा.",
  buyer: "ग्राहकाचे नाव",
  howMany: "किती?",
  type: "लिहा",
  lastDay: "ऑफर कधीपर्यंत",
  bookLanguage: "भाषा",
  messageLanguage: "कोणत्या भाषेत लिहायचे",
  withName: "यावर त्यांचे नाव",
  name: "नाव",
  logo: "लोगो",
  askYes: "ग्राहकाचा होकार आहे का?",
  yesPick: "हो, लोगो निवडा",
  noParty: "कोणत्याही पक्षाचे चिन्ह नको.",
  otherLogo: "दुसरा लोगो",
  tooLong: (most) => `खूप लांब आहे, जास्तीत जास्त ${most} अक्षरे`,
  noRoom: "ही अक्षरे इथे मावत नाहीत",
  now: "आता",
  later: "नंतर",
  least: (many) => `कमीत कमी ${many}`,
  orderBy: (day) => `ऑर्डर ${day}पर्यंत`,
  delivered: (day) => `डिलिव्हरी ${day}`,
  closed: (day) => `ऑर्डर ${day} रोजी बंद झाल्या`,
  ended: (day) => `${day} रोजी संपली`,
  until: (day) => `${day}पर्यंत`,
  noPrice: "अजून किंमत नाही",
  moved: (stage) => `${stage} मध्ये गेले`,
  sent: "ऑफर पाठवली",
  which: "कोणते?",
  back: "मागे",
  takeAway: "काढा",
  loadFailed: "चित्र उघडले नाही.",
  tryAgain: "पुन्हा प्रयत्न करा",
  forOffers: "ऑफरसाठी",
  languages: "भाषा",
  languagesHint: "हिंदी, मराठी",
  smallest: "कमीत कमी ऑर्डर",
  payFirst: "आधी किती द्यायचे, %",
  lastOrder: "ऑर्डरचा शेवटचा दिवस",
  delivery: "डिलिव्हरीचा दिवस",
  includes: "यात काय मिळते",
  wholeNumber: "पूर्ण संख्या लिहा.",
  percent: "आधीचा भाग 1 ते 99.",
  covers: "चित्रावर नाव",
  coversHint: "सेलर यावर ग्राहकाचे नाव लावून दाखवतात.",
  addPicture: "चित्र जोडा",
  hidden: "सेलरला दिसत नाही",
  mark: "नावाच्या जागेवर बोट ओढा",
  look: "रूप",
  colour: "रंग",
  ownColour: "दुसरा रंग",
  more: "आणखी",
  label: "या चित्राचे नाव",
  labelHint: "हिंदी",
  on: "सेलरला दिसू दे",
  most: "जास्तीत जास्त अक्षरे",
  largest: "सर्वांत मोठी अक्षरे",
  smallestLetters: "सर्वांत लहान अक्षरे",
  addLine: "कायम राहणारी ओळ जोडा",
  addLogo: "लोगोची वेगळी जागा",
  addSafe: "कडा मोकळी ठेवा",
  line: "ओळ",
  lineText: "काय लिहायचे",
  lineHint: "शुभेच्छांसह",
  safe: "कडा",
  tryName: "नाव लिहून पाहा",
  tryValue: "श्री गणेश मित्र मंडळ",
  outside: "काहीतरी कडेच्या बाहेर आहे.",
  save: "जतन करा",
  left: "डावीकडे",
  center: "मध्ये",
  right: "उजवीकडे",
  plain: "साधे",
  book: "पुस्तकी",
  strong: "ठळक",
};
const COPY: Record<Tongue, OfferCopy> = { en: EN, hi: HI, mr: MR };

const tongue = (): Tongue => {
  const said = document.documentElement.lang.toLowerCase().split("-")[0];
  return said === "hi" || said === "mr" ? said : "en";
};
const watch = (changed: () => void) => {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["lang"],
  });
  return () => observer.disconnect();
};
/** The words of the screen, and its language. */
export function useOfferCopy(): { copy: OfferCopy; tongue: Tongue } {
  const now = useSyncExternalStore<Tongue>(watch, tongue, () => "en");
  return { copy: COPY[now], tongue: now };
}

/** "5 January", "5 जनवरी"; a day is a day, whatever the clock says. */
export const dayIn = (day: string, tongue: Tongue) =>
  new Intl.DateTimeFormat(`${tongue}-IN-u-nu-latn`, {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${day}T00:00:00Z`));

/** Today, and so many days on, as India counts them. */
export function dayOn(more = 0, now = Date.now()): string {
  return new Date(now + 5.5 * 3_600_000 + more * 86_400_000)
    .toISOString()
    .slice(0, 10);
}
/** Its last day is past, also on a page that is open since before. */
export const over = (offer: Pick<OfferMade, "ended" | "until">) =>
  offer.ended || offer.until < dayOn();

/** The language a lead is spoken to in, where its field says one we write. */
export function tongueOf(language: string | null | undefined): Tongue | null {
  const said = (language ?? "").trim().toLowerCase();
  if (/^(hi|hindi|हिन्दी|हिंदी)/.test(said)) return "hi";
  if (/^(mr|marathi|मराठी)/.test(said)) return "mr";
  return /^(en|english)/.test(said) ? "en" : null;
}

/** What is paid first, in whole rupees; null where no part is asked for. */
export function payFirst(
  total: number,
  share: number | null | undefined,
): number | null {
  if (!share) return null;
  const first = Math.ceil((total * share) / 100);
  return first < total ? first : null;
}

/** The company said something for offers of it. */
export const forOffers = (product: Product) =>
  Boolean(
    product.languages?.length ||
      product.last_order ||
      product.delivery ||
      product.least ||
      product.first ||
      product.includes ||
      product.covers?.some((one) => one.on),
  );

type Said = {
  title: string;
  forBuyer: (name: string) => string;
  payNow: (now: string, later: string) => string;
  pay: (all: string) => string;
  payTo: (amount: string, upi: string, payee: string) => string;
  firstOnly: (now: string, later: string) => string;
  until: (day: string) => string;
  close: (day: string) => string;
  delivery: (day: string) => string;
  each: string;
  now: string;
  later: string;
  deliveryLabel: string;
  closeLabel: string;
  payButton: (amount: string) => string;
};
const SAID: Record<Tongue, Said> = {
  en: {
    title: "Offer",
    forBuyer: (name) => `For ${name}`,
    payNow: (now, later) => `Pay ${now} now, ${later} later:`,
    pay: (all) => `Pay ${all}:`,
    payTo: (amount, upi, payee) => `Pay ${amount} to ${upi} (${payee})`,
    firstOnly: (now, later) => `${now} first, ${later} later`,
    until: (day) => `This price is for you until ${day}.`,
    close: (day) => `Orders close on ${day}.`,
    delivery: (day) => `Delivery: ${day}`,
    each: "each",
    now: "To pay now",
    later: "Later",
    deliveryLabel: "Delivery",
    closeLabel: "Orders close",
    payButton: (amount) => `Pay ${amount}`,
  },
  hi: {
    title: "ऑफ़र",
    forBuyer: (name) => `${name} के लिए`,
    payNow: (now, later) => `अभी ${now} दें, ${later} बाद में:`,
    pay: (all) => `${all} यहाँ दें:`,
    payTo: (amount, upi, payee) => `${amount} यहाँ दें: ${upi} (${payee})`,
    firstOnly: (now, later) => `पहले ${now}, बाद में ${later}`,
    until: (day) => `यह दाम आपके लिए ${day} तक है।`,
    close: (day) => `ऑर्डर ${day} को बंद होंगे।`,
    delivery: (day) => `डिलीवरी: ${day}`,
    each: "प्रति",
    now: "अभी देना है",
    later: "बाद में",
    deliveryLabel: "डिलीवरी",
    closeLabel: "ऑर्डर बंद",
    payButton: (amount) => `${amount} दें`,
  },
  mr: {
    title: "ऑफर",
    forBuyer: (name) => `${name} यांच्यासाठी`,
    payNow: (now, later) => `आता ${now} द्या, ${later} नंतर:`,
    pay: (all) => `${all} इथे द्या:`,
    payTo: (amount, upi, payee) => `${amount} इथे द्या: ${upi} (${payee})`,
    firstOnly: (now, later) => `आधी ${now}, नंतर ${later}`,
    until: (day) => `ही किंमत तुमच्यासाठी ${day}पर्यंत आहे.`,
    close: (day) => `ऑर्डर ${day} रोजी बंद होतील.`,
    delivery: (day) => `डिलिव्हरी: ${day}`,
    each: "प्रत्येकी",
    now: "आता द्यायचे",
    later: "नंतर",
    deliveryLabel: "डिलिव्हरी",
    closeLabel: "ऑर्डर बंद",
    payButton: (amount) => `${amount} द्या`,
  },
};
export const saidIn = (tongue: Tongue) => SAID[tongue];

export const titleOf = (
  offer: Pick<OfferMade, "product" | "version" | "language">,
) => [offer.product, offer.version, offer.language].filter(Boolean).join(", ");

/** What a buyer reads in the chat. `pays`: payment may be spoken of here. */
export function offerText(
  offer: OfferMade,
  tongue: Tongue,
  pays: boolean,
): string {
  const said = SAID[tongue];
  const day = (one: string) => dayIn(one, tongue);
  const count = offer.pieces.toLocaleString("en-IN");
  const now = rupees(offer.first ?? offer.total);
  const later = offer.first ? rupees(offer.total - offer.first) : null;
  const how = !pays
    ? null
    : offer.pay_url
      ? `${later ? said.payNow(now, later) : said.pay(now)}\n${offer.pay_url}`
      : [
          later ? said.firstOnly(now, later) : null,
          offer.upi && offer.payee
            ? said.payTo(now, offer.upi, offer.payee)
            : null,
        ]
          .filter(Boolean)
          .join("\n");
  return [
    said.forBuyer(offer.buyer),
    [
      titleOf(offer),
      `${count} × ${rupees(offer.each)} = ${rupees(offer.total)}`,
      offer.includes,
    ]
      .filter(Boolean)
      .join("\n"),
    [offer.delivery ? said.delivery(day(offer.delivery)) : null, how]
      .filter(Boolean)
      .join("\n"),
    [
      said.until(day(offer.until)),
      offer.last_order && offer.last_order !== offer.until
        ? said.close(day(offer.last_order))
        : null,
    ]
      .filter(Boolean)
      .join(" "),
    offer.company,
  ]
    .filter(Boolean)
    .join("\n\n");
}
