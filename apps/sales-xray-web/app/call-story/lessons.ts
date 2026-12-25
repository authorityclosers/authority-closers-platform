/**
 * The Ask Dipak lesson for the one thing to do differently. Only a plain match
 * between what the report names and what a lesson is about; no match, no
 * lesson. The order is the order of being specific.
 */
import { questionById, questionLabel } from "../ask-dipak/library";

export type Lesson = Readonly<{ id: string; title: string }>;

const ABOUT: readonly (readonly [RegExp, string])[] = [
  [/\bdiscount/i, "PB05"],
  [/think about it|sochenge|soch kar|सोच/i, "OB03"],
  [/too (?:expensive|costly|high)|mahanga|महंगा|महाग/i, "PB03"],
  [
    /\b(?:ask|decid|discuss|agree|consult|talk|speak)\w*\b.{0,24}\b(?:wife|husband|spouse|partner|family)\b/i,
    "DM02",
  ],
  [/decision[- ]?maker|who (?:else )?(?:decides|approves)|authority/i, "DM01"],
  [/decision (?:process|criteria)|how .{0,24}decide/i, "DP01"],
  [
    /before (?:asking|understanding|discover)|pitch(?:ed|ing)? (?:too )?early|too early/i,
    "MS02",
  ],
  [/\bobjection|\bconcern|hesitat|\bdoubt/i, "OB02"],
  [
    /next (?:step|call|meeting)|follow[- ]?up|specific (?:date|time)|(?:fix|book|set|agree)\w* .{0,24}(?:date|time|day)/i,
    "NX02",
  ],
  [/\binterrupt|talk(?:ed|ing)? over/i, "LI04"],
  [/\blisten/i, "LI01"],
  [/cost of (?:doing nothing|waiting|delay|inaction)/i, "IM05"],
  [/\bimpact|costing|quantif/i, "IM02"],
  [
    /tr(?:y|ied) (?:before|already|so far)|current (?:solution|tool|process|setup|provider)/i,
    "CS01",
  ],
  [/\bbudget/i, "PB04"],
  [/\bprice|\bpricing|\bcost\b|\bquote/i, "PB02"],
  [/\bfeature/i, "EX04"],
  [/\bbenefit|\bvalue|\boutcome/i, "EX03"],
  [
    /root cause|real (?:problem|reason|need)|underlying|\bneed|\bproblem|\bpain/i,
    "PG01",
  ],
  [
    /deeper|open[- ]?ended|follow[- ]?up question|\bprobe|ask(?:ed|ing)? (?:more|one)/i,
    "AQ03",
  ],
  [/\bagenda|\bpurpose of the call/i, "AG02"],
  [/\bclos(?:e|ing)\b|ask for the (?:sale|order|payment|booking)/i, "CL02"],
  [/\brapport|\btrust/i, "RP02"],
  [/\btone\b|\bpace\b|too fast|energy/i, "TP01"],
  [/\bopening|introduc/i, "SC01"],
];

export function lessonFor(about: string): Lesson | null {
  const id = ABOUT.find(([words]) => words.test(about))?.[1];
  const question = id ? questionById(id) : null;
  return question ? { id: question.id, title: questionLabel(question) } : null;
}

/** For the check that every lesson named here is in the library. */
export const LESSON_IDS = ABOUT.map(([, id]) => id);
