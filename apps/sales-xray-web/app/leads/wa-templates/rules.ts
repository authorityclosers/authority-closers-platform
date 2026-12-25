/**
 * A message template while it is written. The person sees words and named parts
 * ("Hi [Their name], …"); WhatsApp gets numbers ("Hi {{1}}, …"), which nobody
 * here ever sees. What Meta would refuse is said while they write: the server
 * checks the same (whatsapp/template_rules.py), and both run the cases of
 * tests/fixtures/whatsapp_template_checks.json.
 */
import type { WaBlank, WaTemplate } from "../whatsapp-client";
import { BLANK, tokensIn } from "./blanks";

export { BLANK, fill, tokensIn } from "./blanks";

export type Kind = "UTILITY" | "MARKETING";
export type Part = WaBlank;

export const BODY_LIMIT = 1024;
export const NAME: Part = {
  means: "name",
  label: "Their name",
  example: "Asha",
};
export const business = (name?: string | null): Part => ({
  means: "business",
  label: "Your business",
  example: name || "our team",
});

/* ---------- What Meta would refuse ---------- */

export const WORDS = {
  empty: "Write the message first.",
  long: "Make it shorter: WhatsApp takes 1,024 characters.",
  braces: "Take out the curly brackets and add the part with its button.",
  gaps: "Number the parts 1, 2, 3 without a gap.",
  start:
    "Begin with a word, like “Hi”. WhatsApp refuses a part to fill in right at the start.",
  end: "Add a few words after the last part. WhatsApp refuses a part to fill in at the end.",
  together: "Put a word between the two parts.",
  many: "Too many parts for so few words. Write a little more.",
  link: "Write the full web address. WhatsApp refuses short links.",
  private:
    "Don't ask for card numbers, passwords or codes. WhatsApp refuses that.",
  example: "Give an example for each part. WhatsApp reads it when it checks.",
} as const;
export type Problem = keyof typeof WORDS;

const SHORT_LINK =
  /(?:^|[\s/(])(?:wa\.me|bit\.ly|tinyurl\.com|t\.co|goo\.gl|cutt\.ly|rb\.gy|is\.gd)(?:\/|\b)/i;
const PRIVATE =
  /\b(?:cvv|otp|password|(?:card|aadhaar|aadhar|pan|account) (?:number|no\b))/i;

/** What Meta would refuse, the first to cure first. */
export function problems(body: string, example: string[] = []): Problem[] {
  const text = body.trim();
  if (!text) return ["empty"];
  const found: Problem[] = [];
  if ([...text].length > BODY_LIMIT) found.push("long");
  const rest = text.replace(/\{\{\d{1,2}\}\}/g, "");
  if (/[{}]/.test(rest)) found.push("braces");
  const numbers = [
    ...new Set(
      [...text.matchAll(/\{\{(\d{1,2})\}\}/g)].map((hit) => Number(hit[1])),
    ),
  ].sort((a, b) => a - b);
  if (numbers.some((number, index) => number !== index + 1)) found.push("gaps");
  if (/^[^\p{L}\p{N}{]*\{\{\d/u.test(text)) found.push("start");
  if (/\}\}[^\p{L}\p{N}]*$/u.test(text)) found.push("end");
  if (/\}\}\s*\{\{/.test(text)) found.push("together");
  const words = rest.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word));
  if (numbers.length && words.length < 2 * numbers.length + 1)
    found.push("many");
  if (SHORT_LINK.test(text)) found.push("link");
  if (PRIVATE.test(text)) found.push("private");
  if (example.filter((value) => value.trim()).length < numbers.length)
    found.push("example");
  return found;
}

/* ---------- Words with named parts ---------- */

export type Piece = { text: string; part?: Part; at: number };

/** The words cut at each named part. */
export function pieces(text: string, parts: Part[]): Piece[] {
  const out: Piece[] = [];
  let from = 0;
  for (const hit of text.matchAll(/\[([^[\]\n]{1,60})\]/g)) {
    const part = parts.find((each) => each.label === hit[1]);
    if (!part) continue;
    if (hit.index > from)
      out.push({ text: text.slice(from, hit.index), at: from });
    out.push({ text: hit[0], part, at: hit.index });
    from = hit.index + hit[0].length;
  }
  if (from < text.length) out.push({ text: text.slice(from), at: from });
  return out;
}

/** As Meta takes it: numbers in the words, an example and a meaning for each. */
export function toTemplate(text: string, parts: Part[]) {
  const used: Part[] = [];
  const body = pieces(text.trim(), parts)
    .map((piece) => {
      if (!piece.part) return piece.text;
      used.push(piece.part);
      return `{{${used.length}}}`;
    })
    .join("");
  return {
    body,
    parts: used,
    example: used.map((part) => part.example.trim()),
  };
}

/** As the person reads it, each part showing its example. */
export const asRead = (text: string, parts: Part[]): string =>
  pieces(text, parts)
    .map((piece) =>
      piece.part ? piece.part.example.trim() || piece.part.label : piece.text,
    )
    .join("");

/** What each part of a template stands for; an older server says only how many. */
export function blanksOf(
  template: Pick<WaTemplate, "parts" | "blanks">,
): Part[] {
  return Array.from(
    { length: template.parts },
    (_, index) =>
      template.blanks?.[index] ??
      (index === 0
        ? { ...NAME, example: "" }
        : { means: "other", label: `Part ${index + 1}`, example: "" }),
  );
}

/** A template back into words with named parts, to change them. */
export function fromTemplate(
  template: Pick<WaTemplate, "text" | "parts" | "blanks">,
  ours?: string | null,
): { text: string; parts: Part[] } {
  const parts: Part[] = [];
  const known = blanksOf(template).map((blank) => {
    const part =
      blank.means === "name"
        ? { ...NAME, example: blank.example || NAME.example }
        : blank.means === "business"
          ? business(blank.example || ours)
          : { ...blank, label: blank.label.replace(/[[\]\n]/g, "") };
    const same = parts.find((each) => each.label === part.label);
    if (same && part.means !== "other") return same;
    // Two different parts never carry one name.
    let label = part.label;
    for (let n = 2; parts.some((each) => each.label === label); n += 1)
      label = `${part.label} ${n}`;
    const own = { ...part, label };
    parts.push(own);
    return own;
  });
  const order = tokensIn(template.text);
  return {
    text: template.text.replace(BLANK, (whole, token: string) => {
      const part = known[order.indexOf(token)];
      return part ? `[${part.label}]` : whole;
    }),
    parts,
  };
}

/**
 * One change in the box. A named part is one thing: a key that cuts into it
 * takes it out whole, and nothing is typed inside it.
 */
export function edited(
  before: string,
  after: string,
  parts: Part[],
): { text: string; caret: number } {
  let head = 0;
  while (
    head < before.length &&
    head < after.length &&
    before[head] === after[head]
  )
    head += 1;
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail += 1;
  let start = head;
  let end = before.length - tail;
  const typed = after.slice(head, after.length - tail);
  for (const piece of pieces(before, parts)) {
    if (!piece.part) continue;
    const last = piece.at + piece.text.length;
    if (start === end) {
      // Typed inside a part: it goes behind it.
      if (start > piece.at && start < last) start = end = last;
    } else if (start < last && end > piece.at) {
      start = Math.min(start, piece.at);
      end = Math.max(end, last);
    }
  }
  return {
    text: before.slice(0, start) + typed + before.slice(end),
    caret: start + typed.length,
  };
}

/** A part put into the words at the caret, with the spaces it needs. */
export function withPart(
  text: string,
  at: number,
  part: Part,
  parts: Part[],
): { text: string; caret: number } {
  const inside = pieces(text, parts).find(
    (piece) => piece.part && at > piece.at && at < piece.at + piece.text.length,
  );
  const place = inside ? inside.at + inside.text.length : at;
  const before = text.slice(0, place);
  const after = text.slice(place);
  const put = `${before && !/[\s(₹]$/.test(before) ? " " : ""}[${part.label}]${
    /^[\p{L}\p{N}[]/u.test(after) ? " " : ""
  }`;
  return { text: before + put + after, caret: before.length + put.length };
}

/* ---------- Worked out by itself ---------- */

export const LANGUAGES: Record<string, string> = {
  en: "English",
  hi: "हिन्दी",
  mr: "मराठी",
  gu: "ગુજરાતી",
  pa: "ਪੰਜਾਬੀ",
  bn: "বাংলা",
  ta: "தமிழ்",
  te: "తెలుగు",
  kn: "ಕನ್ನಡ",
  ml: "മലയാളം",
  ur: "اردو",
};
export const languageName = (code: string): string =>
  LANGUAGES[code] ??
  (LANGUAGES[code.split("_")[0]]
    ? `${LANGUAGES[code.split("_")[0]]} (${code.split("_")[1]})`
    : code);

const SCRIPTS: [RegExp, string][] = [
  [/\p{Script=Gujarati}/u, "gu"],
  [/\p{Script=Gurmukhi}/u, "pa"],
  [/\p{Script=Bengali}/u, "bn"],
  [/\p{Script=Tamil}/u, "ta"],
  [/\p{Script=Telugu}/u, "te"],
  [/\p{Script=Kannada}/u, "kn"],
  [/\p{Script=Malayalam}/u, "ml"],
  [/\p{Script=Arabic}/u, "ur"],
];

/** How Marathi words begin, and whole words of it, that Hindi hasn't. */
const MARATHI =
  /ळ| (?:आहे|आम्ही|आम्हाला|आमच|तुम्ही|तुम्हाला|तुमच|पाठव|पाहिजे|माझ|झाल|नाही|नको |नका |किंमत|किती |कधी |कुठे |कसे |कसा |कशी |सांगा |द्या |मला |हवी |हवे |हवं |करा |करू |आणि |काय |मी )|(?:साठी|बद्दल|च्या) /;
const HINDI = / (?:है|हैं|हूँ|हूं|चाहिए|नहीं|क्या|मुझे|मैं|आप|आपका|की|का|के) /;

/** Hindi or Marathi: they share their letters. */
function devanagari(text: string): "hi" | "mr" {
  const words = ` ${text.replace(/[^\p{L}\p{M}]+/gu, " ")} `;
  if (MARATHI.test(words)) return "mr";
  return / नमस्कार /.test(words) && !HINDI.test(words) ? "mr" : "hi";
}

/** The language the words are in, by their script. */
export function languageOf(text: string): string {
  if (/\p{Script=Devanagari}/u.test(text)) return devanagari(text);
  return SCRIPTS.find(([script]) => script.test(text))?.[1] ?? "en";
}

/** Meta's two kinds as a person can tell them apart: something already booked
 *  or bought, or everything else. Chasing an enquiry is the second, also when
 *  they asked (Meta's own page, December 2026). */
export const KIND_WORDS: Record<Kind, string> = {
  UTILITY: "Something they booked or bought",
  MARKETING: "A follow-up or an offer",
};
export const KIND_QUESTION = "Have they already booked or bought this?";

const OFFERS =
  /\b(?:offers?|discounts?|sale|free|% ?off|deals?|cashback|coupons?|new arrivals?|launch(?:ing)?|limited|festive|wish(?:es)? you|happy (?:diwali|new year|holi|eid|christmas)|still interested|buy now|book now)\b|\d ?%|ऑफ़र|ऑफर|छूट|सवलत|मुफ़्त|मोफत|शुभकामना|शुभेच्छा/iu;

/** The kind the words themselves give away; the second net behind the question. */
export const kindOf = (text: string): Kind =>
  OFFERS.test(text) ? "MARKETING" : "UTILITY";

/** Roughly what Meta charges for one delivered message in India, before tax
 *  (public price lists, December 2026); other countries: only which is dearer. */
export function costWords(kind: Kind, displayNumber?: string | null): string {
  if (!displayNumber?.replace(/\s/g, "").startsWith("+91"))
    return kind === "MARKETING" ? "Costs more" : "Costs less";
  return kind === "MARKETING" ? "About ₹0.90 each" : "About ₹0.12 each";
}

const HONORIFIC =
  /^(mr|mrs|ms|miss|dr|prof|adv|er|shri|shree|sri|smt|श्री|श्रीमती|सौ|डॉ)\.?$/iu;

/** The name to greet somebody by; "" when all we have is a number or a word
 *  that stands for one. */
export function firstName(name?: string | null): string {
  const words = (name ?? "").replace(/^~/, "").trim().split(/\s+/);
  if (
    !/^\p{L}/u.test(words[0]) ||
    /\b(?:lead|contact|someone|no name|unknown)\b/i.test(words.join(" "))
  )
    return "";
  return HONORIFIC.test(words[0]) ? words.join(" ") : words[0];
}

/** "visit_reminder" → "Visit reminder". */
export function readable(name: string): string {
  const words = name.replace(/_/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : name;
}

export const keyOf = (item: Pick<WaTemplate, "name" | "language">) =>
  `${item.name}|${item.language}`;

/* ---------- Where it stands ---------- */

export type Standing = "fix" | "waiting" | "ready";

export function standing(item: Pick<WaTemplate, "status">): Standing {
  if (item.status === "APPROVED") return "ready";
  return item.status === "PENDING" || item.status === "IN_APPEAL"
    ? "waiting"
    : "fix";
}

export const STANDING_WORDS: Record<string, string> = {
  APPROVED: "Approved",
  PENDING: "Waiting",
  IN_APPEAL: "Waiting",
  REJECTED: "Refused",
  PAUSED: "Resting",
  DISABLED: "Stopped",
};

/** The messages of one number: another number may have another account. */
export const forNumber = <T extends Pick<WaTemplate, "numberIds">>(
  templates: T[],
  numberId: string,
): T[] =>
  templates.filter(
    (item) => !item.numberIds?.length || item.numberIds.includes(numberId),
  );
