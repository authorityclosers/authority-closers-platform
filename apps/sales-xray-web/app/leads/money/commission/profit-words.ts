/**
 * Everything said about a commission of the profit, in the app's three
 * languages: the page's own (`<html lang>`) is spoken, English where there is
 * none. No word here tells a seller a cost or a profit.
 */

import { dayWords } from "../money-words";
import type { Rule } from "./commission-client";
import { payDayWords, percent } from "./commission-words";

type Speech = {
  day: (iso: string) => string;
  payDay: (day: number) => string;
  of: string;
  received: string;
  profit: string;
  honest: string;
  where: string;
  example: (part: string, whole: string, earns: string) => string;
  rule: (first: string, repeat: string, start: string, day: string) => string;
  row: (first: string, repeat: string) => string;
  line: (part: string, received: string) => string;
  cameIn: (received: string) => string;
  waits: string;
  waitsTitle: string;
  needs: string;
  ask: string;
  asked: (name: string, agreed: string, received: string) => string;
  all: string;
  guess: string;
  save: string;
  saving: string;
  change: string;
  none: (name: string) => string;
  noneWhy: (agreed: string) => string;
  read: string;
  admins: string;
  adminsNo: string;
  adminsYes: string;
  costs: string;
  piece: string;
  order: string;
  from: string;
  costFault: string;
  twice: string;
  less: string;
  hidden: string;
  earn: (amount: string) => string;
  again: (amount: string) => string;
  open: string;
  saved: string;
  failed: string;
  retry: string;
};

/** "1 दिस॰" with the digits everything else here has. */
const daysIn = (locale: string) => (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString(`${locale}-u-nu-latn`, {
    day: "numeric",
    month: "short",
    timeZone: "Asia/Kolkata",
  });

const EN: Speech = {
  day: dayWords,
  payDay: payDayWords,
  of: "A percent of",
  received: "the money received",
  profit: "the profit",
  honest:
    "A seller who knows their percent can work out your profit from what they earn.",
  where:
    "Write what a piece costs you on each product. Where that isn’t known, you are asked.",
  example: (part, whole, earns) => `${part} of ${whole} profit is ${earns}.`,
  rule: (first, repeat, start, day) =>
    `${first} of the profit on a customer’s first order, ${repeat} on the next ones. Since ${start}, paid on the ${day} of the month.`,
  row: (first, repeat) => `${first} first, ${repeat} repeat, of the profit`,
  line: (part, received) => `${part} of the profit on ${received}`,
  cameIn: (received) => `${received} came in`,
  waits: "Waiting for the owner",
  waitsTitle: "Not counted yet",
  needs: "Needs its cost from you: the question is on the page behind.",
  ask: "What did these cost you?",
  asked: (name, agreed, received) =>
    `${name}: ${agreed} agreed, ${received} came in.`,
  all: "All of it, with delivery, ₹",
  guess: "Filled in from the products on their page. Check it.",
  save: "Save",
  saving: "Saving…",
  change: "Change what it cost",
  none: (name) => `No profit on ${name}`,
  noneWhy: (agreed) =>
    `${agreed} was agreed, and it cost as much or more. The seller earns ₹0.`,
  read: "OK",
  admins: "Who sees and writes costs",
  adminsNo: "only you",
  adminsYes: "you and admins",
  costs: "What it costs you",
  piece: "One piece",
  order: "Per order, for delivery and packing",
  from: "from",
  costFault: "A cost is rupees, from a number of pieces.",
  twice: "Two costs start at the same number.",
  less: "Less for many",
  hidden: "Sellers never see this. Orders you already have keep their cost.",
  earn: (amount) => `You earn ${amount} a piece`,
  again: (amount) => `${amount} on a repeat order`,
  open: "What it costs you",
  saved: "Cost saved",
  failed: "It didn’t load.",
  retry: "Try again",
};

const HI: Speech = {
  day: daysIn("hi-IN"),
  payDay: (day) =>
    day === 31 ? "महीने का आख़िरी दिन" : `महीने की ${day} तारीख`,
  of: "प्रतिशत किसका",
  received: "मिले हुए पैसे का",
  profit: "मुनाफ़े का",
  honest:
    "जिस विक्रेता को अपना प्रतिशत पता है, वह अपनी कमाई से आपका मुनाफ़ा निकाल सकता है।",
  where:
    "हर उत्पाद पर लिखिए कि एक नग आपको कितने का पड़ता है। जहाँ यह पता नहीं, वहाँ आपसे पूछा जाएगा।",
  example: (part, whole, earns) =>
    `${whole} मुनाफ़े का ${part}, यानी ${earns}।`,
  rule: (first, repeat, start, day) =>
    `ग्राहक के पहले ऑर्डर के मुनाफ़े का ${first}, अगले ऑर्डरों पर ${repeat}। ${start} से। भुगतान: ${day}।`,
  row: (first, repeat) => `मुनाफ़े का: पहला ${first}, अगले ${repeat}`,
  line: (part, received) => `${received} पर हुए मुनाफ़े का ${part}`,
  cameIn: (received) => `${received} मिले`,
  waits: "मालिक के जवाब का इंतज़ार",
  waitsTitle: "अभी गिना नहीं गया",
  needs: "इसकी लागत आपको लिखनी है: सवाल पीछे वाले पेज पर है।",
  ask: "ये आपको कितने के पड़े?",
  asked: (name, agreed, received) =>
    `${name}: ${agreed} तय हुए, ${received} मिले।`,
  all: "सब मिलाकर, डिलीवरी के साथ, ₹",
  guess: "उनके पेज के उत्पादों से भरा गया है। जाँच लीजिए।",
  save: "सेव कीजिए",
  saving: "सेव हो रहा है…",
  change: "लागत बदलिए",
  none: (name) => `${name}: मुनाफ़ा नहीं हुआ`,
  noneWhy: (agreed) =>
    `${agreed} तय हुए थे, और लागत उतनी या उससे ज़्यादा थी। विक्रेता की कमाई ₹0।`,
  read: "ठीक है",
  admins: "लागत कौन देखे और लिखे",
  adminsNo: "सिर्फ़ आप",
  adminsYes: "आप और एडमिन",
  costs: "आपको कितने का पड़ता है",
  piece: "एक नग",
  order: "हर ऑर्डर पर, डिलीवरी और पैकिंग",
  // Before the number: "नग 25", for "from 25".
  from: "नग",
  costFault: "लागत रुपयों में लिखिए, नगों की संख्या के साथ।",
  twice: "दो लागतें एक ही संख्या से शुरू हैं।",
  less: "ज़्यादा पर कम",
  hidden:
    "विक्रेताओं को यह कभी नहीं दिखता। पुराने ऑर्डरों की लागत वही रहती है।",
  earn: (amount) => `हर नग पर आपकी कमाई ${amount}`,
  again: (amount) => `अगले ऑर्डर पर ${amount}`,
  open: "आपको कितने का पड़ता है",
  saved: "लागत सेव हुई",
  failed: "यह खुला नहीं।",
  retry: "फिर से कीजिए",
};

const MR: Speech = {
  day: daysIn("mr-IN"),
  payDay: (day) =>
    day === 31 ? "महिन्याचा शेवटचा दिवस" : `महिन्याची ${day} तारीख`,
  of: "टक्के कशाचे",
  received: "मिळालेल्या पैशांचे",
  profit: "नफ्याचे",
  honest:
    "ज्या विक्रेत्याला आपले टक्के माहीत आहेत, तो आपल्या कमाईवरून तुमचा नफा काढू शकतो.",
  where:
    "एक नग तुम्हाला कितीला पडतो ते प्रत्येक उत्पादनावर लिहा. जिथे माहीत नाही, तिथे तुम्हाला विचारले जाईल.",
  example: (part, whole, earns) => `${whole} नफ्याचे ${part}, म्हणजे ${earns}.`,
  rule: (first, repeat, start, day) =>
    `ग्राहकाच्या पहिल्या ऑर्डरच्या नफ्याचे ${first}, पुढच्या ऑर्डरवर ${repeat}. ${start} पासून. पैसे: ${day}.`,
  row: (first, repeat) => `नफ्याचे: पहिली ${first}, पुढच्या ${repeat}`,
  line: (part, received) => `${received} वरच्या नफ्याचे ${part}`,
  cameIn: (received) => `${received} मिळाले`,
  waits: "मालकाच्या उत्तराची वाट",
  waitsTitle: "अजून मोजले नाही",
  needs: "याचा खर्च तुम्ही लिहायचा आहे: प्रश्न मागच्या पानावर आहे.",
  ask: "हे तुम्हाला कितीला पडले?",
  asked: (name, agreed, received) =>
    `${name}: ${agreed} ठरले, ${received} मिळाले.`,
  all: "सगळे मिळून, डिलिव्हरीसह, ₹",
  guess: "त्यांच्या पानावरच्या उत्पादनांवरून भरले आहे. तपासून घ्या.",
  save: "सेव्ह करा",
  saving: "सेव्ह होत आहे…",
  change: "खर्च बदला",
  none: (name) => `${name}: नफा झाला नाही`,
  noneWhy: (agreed) =>
    `${agreed} ठरले होते, आणि खर्च तेवढा किंवा जास्त होता. विक्रेत्याची कमाई ₹0.`,
  read: "ठीक आहे",
  admins: "खर्च कोणी पाहायचा आणि लिहायचा",
  adminsNo: "फक्त तुम्ही",
  adminsYes: "तुम्ही आणि अ‍ॅडमिन",
  costs: "तुम्हाला कितीला पडते",
  piece: "एक नग",
  order: "प्रत्येक ऑर्डरला, डिलिव्हरी आणि पॅकिंग",
  from: "नग",
  costFault: "खर्च रुपयांत लिहा, नगांच्या संख्येसह.",
  twice: "दोन खर्च एकाच संख्येपासून सुरू होतात.",
  less: "जास्त घेतल्यास कमी",
  hidden: "विक्रेत्यांना हे कधीच दिसत नाही. आधीच्या ऑर्डरचा खर्च तोच राहतो.",
  earn: (amount) => `प्रत्येक नगावर तुमची कमाई ${amount}`,
  again: (amount) => `पुढच्या ऑर्डरवर ${amount}`,
  open: "तुम्हाला कितीला पडते",
  saved: "खर्च सेव्ह झाला",
  failed: "हे उघडले नाही.",
  retry: "पुन्हा करा",
};

export const SPEECHES: Record<"en" | "hi" | "mr", Speech> = {
  en: EN,
  hi: HI,
  mr: MR,
};

export function speech(): Speech {
  const said =
    typeof document === "undefined"
      ? "en"
      : document.documentElement.lang.slice(0, 2);
  return said === "hi" || said === "mr" ? SPEECHES[said] : EN;
}

/** The seller's rule in one line, where it is of the profit. */
export const profitRuleWords = (rule: Rule) =>
  speech().rule(
    percent(rule.first_percent),
    percent(rule.repeat_percent),
    speech().day(rule.start),
    speech().payDay(rule.pay_day),
  );

/** Rupees as they stand in a field: "9,999.50", "80". */
export const writtenRupees = (value: number) =>
  value.toLocaleString("en-IN", {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 2,
  });

/** Rupees as typed, with paise: "1,812.50". Null: none. */
export function typedRupees(text: string): number | null {
  const clean = text.replace(/[₹,\s]/g, "");
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(clean)) return null;
  return Number(clean);
}
