/**
 * What a WhatsApp template's {{1}}, {{2}} stand for. Meta knows them only as
 * numbers; a seller never sees a number (24 Dec 2026). The meaning is read from
 * the words around each one: "Hi {{1}}," is the customer's name, "from {{2}}"
 * is the business, "on {{3}}" a date. What can't be told is named by the words
 * before it. The name and the business are filled in already.
 */

import { isCompany } from "../leads/leads-client";
import { tokensIn } from "../leads/wa-templates/blanks";
import { languageOf } from "../leads/wa-templates/rules";
import type { WaTemplate } from "../leads/whatsapp-client";
import type { ChatDetail } from "./chats-client";

export type PartKind =
  | "name"
  | "business"
  | "me"
  | "date"
  | "time"
  | "amount"
  | "about"
  | "phone"
  | "number"
  | "link"
  | "other";

export type Part = { kind: PartKind; label: string };

const LABELS: Record<Exclude<PartKind, "other">, string> = {
  name: "Customer's name",
  business: "Your business",
  me: "Your name",
  date: "Date",
  time: "Time",
  amount: "Amount",
  about: "What it is about",
  phone: "Phone number",
  number: "Booking number",
  link: "Link",
};

const GREETS =
  /(?:^|[\s"'“])(?:hi|hello|hey|dear|namaste|namaskar|thanks|thank you|नमस्ते|नमस्कार|प्रिय)[\s,!]*$/iu;

/** Read before the part, the nearest words last; the first that fits wins. */
const BEFORE: [RegExp, PartKind][] = [
  [/(?:₹|\brs\.?|\binr)\s*$/iu, "amount"],
  [
    /\b(?:amount|price|fees?|balance|total|payment|emi|cost)(?:\s+(?:is|of|due))?[\s:]*(?:₹|rs\.?)?\s*$/iu,
    "amount",
  ],
  [
    /\b(?:order|booking|invoice|ticket|reference|receipt)(?:\s+(?:no\.?|number|id))?[\s.#:]*$/iu,
    "number",
  ],
  [
    /\b(?:call|whatsapp|reach|contact)\s+(?:us|me)\s+(?:on|at)[\s:]*$/iu,
    "phone",
  ],
  [/\b(?:phone|mobile|contact number|number is)[\s:]*$/iu, "phone"],
  [/\b(?:link|website|here|visit us at|open|click)[\s:]*$/iu, "link"],
  [
    /\b(?:enquir(?:y|ing|ed)|inquir(?:y|ing)|interest(?:ed)?|contact(?:ing|ed)?|messag(?:ing|ed)|writing|reaching out|visit(?:ing|ed)?|welcome|calling|call|team|behalf)\b[^.!?\n…]{0,24}\b(?:from|with|at|to|of)\s*$/iu,
    "business",
  ],
  [/\b(?:contacting|choosing|messaging|visiting|calling)\s*$/iu, "business"],
  [/\b(?:from|team|with)\s*$/iu, "business"],
  [/\b(?:about|regarding|for your|interest in)\s*$/iu, "about"],
  [/\b(?:on|dated?|date is|day|by|दिनांक|तारीख)[\s:]*$/iu, "date"],
  [/\b(?:at|time is|time|वेळ|बजे)[\s:]*$/iu, "time"],
];

const AFTER: [RegExp, PartKind][] = [
  [
    /^\s*(?:here\b|team\b|की ओर से|की तरफ से|से बोल|से बात|कडून|तर्फे)/iu,
    "business",
  ],
  [/^\s*(?:ji\b|sir\b|madam\b|जी|सर)/iu, "name"],
  [/^\s*(?:बजे|वाजता|a\.?m\.?\b|p\.?m\.?\b|o'?clock)/iu, "time"],
];

/** Each part's meaning, by number: `parts[0]` is {{1}}. */
export function partsOf(text: string): Part[] {
  const parts: Part[] = [];
  const found = [...text.matchAll(/\{\{(\d{1,2})\}\}/g)];
  for (const hit of found) {
    const index = Number(hit[1]) - 1;
    if (index < 0 || parts[index]) continue;
    const before = text.slice(0, hit.index).replace(/\{\{\d+\}\}/g, "…");
    const after = text.slice((hit.index ?? 0) + hit[0].length);
    const near = before.slice(-60);
    let kind: PartKind | undefined;
    if (GREETS.test(near) || (!before.trim() && /^\s*[,!]/.test(after)))
      kind = "name";
    // "this is {{2}} from {{3}}", "I'm {{2}}": the seller; "this is {{2}}." alone
    // is the business.
    else if (/\b(?:this is|i am|i'm|my name is)\s*$/iu.test(near))
      kind =
        /^\s*(?:from|with|at|of|,)\s*\{\{/iu.test(after) ||
        /\b(?:i am|i'm|my name is)\s*$/iu.test(near)
          ? "me"
          : "business";
    kind ??= AFTER.find(([words]) => words.test(after))?.[1];
    kind ??= BEFORE.find(([words]) => words.test(near))?.[1];
    parts[index] =
      kind && kind !== "other"
        ? { kind, label: LABELS[kind] }
        : { kind: "other", label: around(before, after) };
  }
  return Array.from(
    { length: Math.max(parts.length, 0) },
    (_, index) => parts[index] ?? { kind: "other", label: "Not shown" },
  );
}

/** The nearest words, for a part whose meaning can't be told. */
function around(before: string, after: string): string {
  const last = before
    .split(/[\n.!?…]/)
    .at(-1)!
    .trim()
    .split(/\s+/)
    .slice(-3)
    .join(" ")
    .replace(/[,:;-]+$/, "");
  if (last) return `After “${last}”`;
  const next = after
    .split(/[\n.!?{]/)[0]
    .trim()
    .split(/\s+/)
    .slice(0, 3)
    .join(" ");
  return next ? `Before “${next}”` : "What to say here";
}

/** What the server calls a part whose meaning it can't tell. */
const UNTOLD = /^(What comes after|Detail$|Day or time$|Amount$)/;

/** Each part of a template: what its writer said it is. Only where nobody said
 *  (made in WhatsApp Manager, or its title) the words around it tell. */
export function partsFor(
  template: Pick<WaTemplate, "text" | "parts" | "title" | "blanks" | "told">,
): Part[] {
  const read = partsOf(`${template.text}\n${template.title ?? ""}`);
  const told = template.told ? tokensIn(template.text).length : 0;
  return Array.from({ length: template.parts }, (_, index) => {
    const ours = read[index] ?? { kind: "other", label: "What to say here" };
    const said = template.blanks?.[index];
    if (
      !said ||
      (index >= told && said.means === "other" && UNTOLD.test(said.label))
    )
      return ours;
    if (said.means !== "other")
      return { kind: said.means, label: LABELS[said.means] };
    return {
      kind:
        ours.kind === "name" || ours.kind === "business" ? "other" : ours.kind,
      label: said.label,
    };
  });
}

/** What stands for a lead who gave no name: nobody is greeted with it. */
const NO_NAME =
  /^((new )?\S+ contact|(unnamed|unknown|new) lead|someone|a lead|no name)$/i;
/** "Dr" or "Shri" is no first name: such a lead is greeted by the whole name. */
const HONORIFIC =
  /^(mr|mrs|ms|miss|dr|prof|adv|er|shri|shree|sri|smt|श्री|श्रीमती|सौ|डॉ)\.?$/iu;

/** The name to greet somebody with, or "" when there is none to use. */
export function greeting(name: string | null | undefined): string {
  const whole = (name ?? "").replace(/^~/, "").trim().replace(/\s+/g, " ");
  if (!whole || NO_NAME.test(whole)) return "";
  const words = whole.split(" ");
  const greeted = HONORIFIC.test(words[0]) ? words : words.slice(0, 1);
  return greeted.every((word) => /^\p{L}[\p{L}\p{M}'’.-]*$/u.test(word)) &&
    !HONORIFIC.test(greeted.join(" "))
    ? greeted.join(" ")
    : "";
}

const ABOUT_A_MEETING = /meeting|visit|appointment|demo|मुलाकात|विज़िट|भेट/i;
const isWhen = (part: Part) =>
  part.kind === "date" ||
  part.kind === "time" ||
  /^(day|date|time|when)\b/i.test(part.label);

/** The parts already known: the name, the business, the seller, and the booked
 *  meeting's time in a message about it. */
export function startValues(
  template: Pick<
    WaTemplate,
    "text" | "parts" | "title" | "blanks" | "told" | "fit"
  >,
  detail: Pick<ChatDetail, "fill" | "profile">,
  name?: string | null,
): string[] {
  const known: Partial<Record<PartKind, string>> = {
    name:
      greeting(name) || greeting(detail.fill?.name) || greeting(detail.profile),
    business: detail.fill?.business ?? "",
    // A login named like the company is no person: the part stays open.
    me: isCompany(detail.fill?.me, detail.fill?.business)
      ? ""
      : greeting(detail.fill?.me),
  };
  const parts = partsFor(template);
  // Only in a message the server knows to be about the booked meeting, never in
  // "visit us before {{2}}".
  const when =
    template.fit &&
    ABOUT_A_MEETING.test(template.text) &&
    !/thank/i.test(template.text) &&
    parts.filter(isWhen).length === 1
      ? detail.fill?.when
      : null;
  return parts.map((part) =>
    when && isWhen(part) ? when : (known[part.kind] ?? ""),
  );
}

/* ---------- Which template fits ---------- */

const WELCOMES =
  /welcome|first[_ ]?(reply|message|contact)|new[_ ]?(lead|enquiry|inquiry)|greeting|\bintro/i;
/** A plain follow-up claims nothing: right when nothing special is known. */
const FOLLOWS = /follow|check(ing)?[_ ]?in|re[_ ]?engage|still[_ ]?interested/i;

/** A template for people who have never talked to the business. */
export function isWelcome(
  template: Pick<WaTemplate, "name" | "text">,
  welcome?: string | null,
): boolean {
  return (
    template.name === welcome ||
    WELCOMES.test(template.name) ||
    /thank(s| you) for (your|the) (enquiry|inquiry|interest)|^\s*welcome/i.test(
      template.text,
    )
  );
}

/** The language of their own newest words in a script of its own; null for
 *  Latin letters, which may be English, Hindi or Marathi. */
function writes(messages: ChatDetail["messages"]): string | null {
  const said = messages
    .filter((each) => each.direction === "in" && each.text)
    .slice(-5)
    .reverse();
  for (const each of said) {
    const language = languageOf(each.text!);
    if (language !== "en") return language;
  }
  return null;
}

/** How well a template's language fits: theirs, else English; Hindi is no
 *  stand-in for Marathi, nor the other way round. */
function speaks(template: WaTemplate, theirs: string | null): number {
  const language = languageOf(template.text);
  if (language === (theirs ?? "en")) return 3;
  return language === "en" ? 1 : 0;
}

const DAYS = 24 * 60 * 60 * 1000;

/**
 * The templates for this moment, the best first. What wouldn't be true of this
 * person is not among them (`fit`, from the server: a missed call, a booked
 * visit, a file they asked for). Somebody who has already talked to the
 * business is never welcomed again; somebody new is. Then what brings a talk
 * back, what is filled in already, and the language they write.
 */
export function templatesFor(
  detail: Pick<ChatDetail, "templates" | "messages" | "welcome"> &
    Pick<ChatDetail, "fill" | "profile">,
  name?: string | null,
): WaTemplate[] {
  const talked = detail.messages.some((each) => each.direction === "in");
  // What they have had already, and not answered, isn't what fits next.
  const had = new Set(
    detail.messages.flatMap((each) =>
      each.direction === "out" && each.template && each.status !== "failed"
        ? each.template
        : [],
    ),
  );
  const begun = talked || had.size > 0;
  // Sent in the last days: once more right now says nothing new.
  const lately = new Set(
    detail.messages.flatMap((each) =>
      had.has(each.template ?? "") &&
      each.direction === "out" &&
      Date.now() - Date.parse(each.at) < 3 * DAYS
        ? each.template!
        : [],
    ),
  );
  const theirs = writes(detail.messages);
  const score = (template: WaTemplate) => {
    const words = `${template.name} ${template.text}`;
    const blank = startValues(template, detail, name).filter(
      (value) => !value,
    ).length;
    return (
      (template.fit ? 4 + template.fit : 0) +
      (begun && !template.fit && FOLLOWS.test(words) ? 8 : 0) +
      (!begun && isWelcome(template, detail.welcome) ? 8 : 0) -
      (lately.has(template.name) ? 12 : had.has(template.name) ? 4 : 0) +
      speaks(template, theirs) +
      (template.category === "UTILITY" ? 1 : 0) -
      blank * 2 -
      (template.file ? 3 : 0)
    );
  };
  return detail.templates
    .filter(
      (template) =>
        template.fit !== null &&
        (!talked || !isWelcome(template, detail.welcome)),
    )
    .map((template, index) => ({ template, index, points: score(template) }))
    .sort((a, b) => b.points - a.points || a.index - b.index)
    .map(({ template }) => template);
}

/** The rest: never put before a seller, there to pick by hand. */
export const restOf = (detail: Pick<ChatDetail, "templates">): WaTemplate[] =>
  detail.templates.filter((template) => template.fit === null);

/** "first_visit_reminder" → "First visit reminder". */
export function templateName(name: string): string {
  const words = name.replace(/_/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : name;
}

const LANGUAGES: Record<string, string> = {
  en: "English",
  hi: "Hindi",
  mr: "Marathi",
  gu: "Gujarati",
  ta: "Tamil",
  te: "Telugu",
  kn: "Kannada",
  bn: "Bengali",
  pa: "Punjabi",
  ml: "Malayalam",
};

/** The template's name; its language only where another has the same name. */
export function templateLabel(
  template: Pick<WaTemplate, "name" | "language">,
  all: Pick<WaTemplate, "name">[],
): string {
  const name = templateName(template.name);
  return all.filter((each) => each.name === template.name).length > 1
    ? `${name}, ${LANGUAGES[template.language.split("_")[0]] ?? template.language}`
    : name;
}
