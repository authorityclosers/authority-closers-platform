/**
 * The story of one call, step by step: how it went, the moment that decided
 * it, what the customer said, what to do differently, what comes next. Made
 * only from what the call's report already holds; a step with nothing to say is
 * not in the list. Nothing here is written by the browser except the short
 * labels, and a guess of the analysis is marked as one.
 */
import type {
  ReportEvidence,
  SalesReport,
  Transcript,
} from "../report-contract";
import type { Moment, OutcomeStatus, StoryModel } from "../report-story-model";
import type { XrayView } from "../xray-report/model";
import { lessonFor, type Lesson } from "./lessons";

export type Side = "customer" | "seller";
export type Tone = "good" | "open" | "bad";

/** Words of the call that can be heard. */
export type Heard = Readonly<{
  words: string;
  side: Side | null;
  startMs: number;
  endMs: number;
}>;

export type MoneyLine = Readonly<{
  /** "₹2.5 lakh"; null when a price was only heard. */
  amount: string | null;
  words: string;
}>;

export type ResultStep = Readonly<{
  key: "result";
  tone: Tone;
  title: string;
  /** The title is an outcome the report names. */
  named: boolean;
  meaning: string | null;
  money: MoneyLine | null;
  /** The one next thing, told short; the last step does it. */
  next: Readonly<{ text: string | null; date: string | null }> | null;
}>;
export type MomentStep = Readonly<{
  key: "moment";
  title: string;
  /** The report names it as the one that decided the call. */
  decided: boolean;
  heard: Heard;
  why: string | null;
}>;
export type CustomerLine = Readonly<{
  kind: "wants" | "said" | "fears" | "objects";
  text: string;
  /** `text` is what the customer said, word for word. */
  own: boolean;
  /** The analysis reads this between the lines. */
  guess: boolean;
  heard: Heard | null;
}>;
export type CustomerStep = Readonly<{
  key: "customer";
  lines: readonly CustomerLine[];
}>;
export type BetterStep = Readonly<{
  key: "better";
  well: Readonly<{ text: string; heard: Heard | null }> | null;
  change: Readonly<{
    /** What happened in the call. */
    was: string | null;
    /** A sentence to say; else what to do. */
    kind: "say" | "do";
    text: string;
    heard: Heard | null;
  }> | null;
  lesson: Lesson | null;
}>;
export type NextStep = Readonly<{
  key: "next";
  title: string | null;
  who: Side | null;
  /** As the call said it: "Sat 7 Nov · 3:00 pm" or a plain date. */
  date: string | null;
  heard: Heard | null;
}>;
export type StoryStep =
  | ResultStep
  | MomentStep
  | CustomerStep
  | BetterStep
  | NextStep;

type Roles = Readonly<{ seller: string; prospect: string }> | null;

export type StoryInput = Readonly<{
  report: SalesReport;
  transcript: Transcript | undefined;
  model: StoryModel | null;
  view: Pick<XrayView, "outcome" | "pointers" | "brain4"> | null;
  roles: Roles;
  facts?: Readonly<{
    wants?: { value: string | null; evidence: readonly ReportEvidence[] };
    stopping?: { value: string | null; evidence: readonly ReportEvidence[] };
  }> | null;
  /** The person's own numbers, from the call's outcome or its lead. */
  money?: MoneyLine | null;
  /** A lead stands behind this call: something can be done next. */
  lead?: boolean;
  /** False: what the analysis only guesses is left out. */
  guesses?: boolean;
  /** False: what to do differently is left out. */
  advice?: boolean;
}>;

const TITLES: Record<OutcomeStatus, readonly [string, Tone]> = {
  Won: ["Won", "good"],
  Lost: ["Lost", "bad"],
  "Follow-up Set": ["A follow-up is set", "good"],
  "Meeting Booked": ["A meeting is booked", "good"],
  "Decision Pending": ["They are still deciding", "open"],
  Deferred: ["They want to wait", "open"],
  Disqualified: ["Not a fit", "bad"],
  "No Clear Next Step": ["No next step was agreed", "open"],
  "Still Open": ["Still open", "open"],
};

const tidy = (text: string | null | undefined) =>
  text?.replace(/\s+/g, " ").trim() || null;

/** The first sentence, or two short ones: a screen carries no more. */
export function short(text: string | null | undefined, most = 150) {
  const whole = tidy(text);
  if (!whole || whole.length <= most) return whole;
  const ends = [...whole.matchAll(/[.!?।](?=["”'’)]?\s)/g)].map(
    (found) => found.index + 1,
  );
  const fits = ends.filter((end) => end <= most).at(-1) ?? ends[0];
  return fits ? whole.slice(0, fits) : whole;
}

/** The sentence in quotation marks a better way holds, if it holds one. */
export function spoken(text: string | null | undefined): string | null {
  const whole = tidy(text);
  if (!whole) return null;
  let best: string | null = null;
  for (const [, double, curly, single, bent] of whole.matchAll(
    /"([^"]{8,})"|“([^”]{8,})”|(?<![\p{L}\p{N}])'((?:[^']|'(?=\p{L})){8,}?)'(?!\p{L})|(?<![\p{L}\p{N}])‘((?:[^’]|’(?=\p{L})){8,}?)’(?!\p{L})/gu,
  )) {
    const said = (double ?? curly ?? single ?? bent).trim();
    if (said.split(" ").length >= 4 && (!best || said.length > best.length))
      best = said;
  }
  return best;
}

export function storySteps(input: StoryInput): StoryStep[] {
  const { report, transcript, model, view, roles } = input;
  const speakers = new Map(
    transcript?.segments.map((row) => [row.id, row.speaker_id]),
  );
  const sideOf = (source: ReportEvidence): Side | null => {
    const id = speakers.get(source.segment_id);
    if (!roles || !id) return null;
    return id === roles.prospect
      ? "customer"
      : id === roles.seller
        ? "seller"
        : null;
  };
  const heardIn = (source: ReportEvidence | null | undefined): Heard | null => {
    const words = tidy(source?.quote);
    return source && words
      ? {
          words,
          side: sideOf(source),
          startMs: source.start_ms,
          endMs: source.end_ms,
        }
      : null;
  };
  const firstOf = (sources: readonly ReportEvidence[] | undefined) =>
    heardIn(sources?.[0]);

  const steps: StoryStep[] = [];
  const next = nextStep();
  const result = resultStep();
  if (result) steps.push(result);
  const moment = momentStep();
  if (moment) steps.push(moment);
  const customer = customerStep();
  if (customer) steps.push(customer);
  const better = betterStep();
  if (better) steps.push(better);
  if (next) steps.push(next);
  return steps;

  function resultStep(): ResultStep | null {
    const outcome = model?.picture.outcome;
    const known = outcome?.status ? TITLES[outcome.status] : null;
    const summary =
      model?.picture.summary?.text ??
      report.overview?.diagnosis?.text ??
      report.summary;
    // What the next thing says already is not said twice on one screen.
    const told = short(outcome?.detail?.text) ?? short(summary);
    const meaning = told === next?.title && known ? null : told;
    if (!known && !meaning && !input.money) return null;
    const price = model?.moments.find((item) => item.priceStated);
    return {
      key: "result",
      tone: known?.[1] ?? "open",
      named: !!known,
      // Without an outcome the report's own sentence is the big thing.
      title: known?.[0] ?? meaning ?? "How it went",
      meaning: known ? meaning : null,
      money:
        input.money ??
        (price
          ? {
              amount: null,
              words: `A price was said at ${clock(price.source.start_ms)}`,
            }
          : null),
      next:
        next && (next.title || next.date)
          ? { text: next.title, date: next.date }
          : null,
    };
  }

  function momentStep(): MomentStep | null {
    const found: Moment | undefined =
      model?.end.moment ?? model?.topMoments[0] ?? model?.moments[0];
    const heard = heardIn(found?.source);
    if (found && heard)
      return {
        key: "moment",
        title: found.title,
        decided: found === model?.end.moment,
        heard,
        why: short(found.why?.text),
      };
    const turn = model?.flow.change?.turn;
    const said = firstOf(turn?.sources);
    return turn && said
      ? {
          key: "moment",
          title: turn.quoted ? "Here the call turned" : turn.text,
          decided: true,
          heard: said,
          why: short(model?.flow.change?.effect),
        }
      : null;
  }

  function customerStep(): CustomerStep | null {
    const lines: CustomerLine[] = [];
    const used = new Set<string>();
    const add = (
      kind: CustomerLine["kind"],
      told: string | null | undefined,
      sources: readonly ReportEvidence[] | undefined,
      guess: boolean,
    ) => {
      if (lines.filter((line) => line.kind === kind).length) return;
      const heard =
        (sources ?? [])
          .map((source) => heardIn(source))
          .find((item) => item && item.side !== "seller") ?? null;
      // Only with roles is it known to be the customer who said it.
      const own = heard?.side === "customer" && !guess;
      const text = own ? heard.words : (short(told, 130) ?? null);
      if (!text || used.has(text.toLowerCase())) return;
      // Told by the analysis, with nothing of the customer to back it.
      if (!heard && !guess) return;
      if (guess && input.guesses === false) return;
      used.add(text.toLowerCase());
      lines.push({ kind, text, own, guess, heard });
    };
    add(
      "wants",
      input.facts?.wants?.value,
      input.facts?.wants?.evidence,
      false,
    );
    for (const item of report.overview?.missed_details ?? [])
      if (!lines.length)
        add(
          "said",
          item.prospect_signal.text,
          item.prospect_signal.evidence,
          false,
        );
    for (const item of view?.outcome.objections ?? [])
      add("objects", item.text, item.sources, item.inferred === true);
    for (const item of model?.moments ?? [])
      if (item.kind === "Objection")
        add("objects", item.title, [item.source], false);
    for (const item of report.objection_analysis)
      add("objects", item.title, item.evidence, false);
    add(
      "fears",
      input.facts?.stopping?.value,
      input.facts?.stopping?.evidence,
      false,
    );
    for (const item of report.overview?.prospect_interpretations ?? [])
      add("fears", item.possible_concern, item.source.evidence, true);
    const blocker = model?.deal.blocker;
    if (blocker)
      add("fears", blocker.text, blocker.sources, blocker.inferred === true);
    const order = ["wants", "said", "fears", "objects"];
    lines.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
    return lines.length ? { key: "customer", lines } : null;
  }

  function betterStep(): BetterStep | null {
    const good = model?.worked[0];
    const praise = good
      ? { text: good.title, heard: firstOf(good.what.sources) }
      : report.strengths[0]
        ? {
            text: report.strengths[0].title,
            heard: firstOf(report.strengths[0].evidence),
          }
        : null;
    let change: BetterStep["change"] = null;
    let about = "";
    const details = report.overview?.improvement_details ?? [];
    const missed = report.overview?.missed_details ?? [];
    const withWords =
      details.find((item) => spoken(item.replacement_behavior)) ?? details[0];
    if (withWords) {
      const said = spoken(withWords.replacement_behavior);
      const finding = report.improvements[withWords.finding_index];
      about = `${finding?.title ?? ""} ${withWords.what_happened.text} ${withWords.replacement_behavior}`;
      change = {
        was: short(finding?.title ?? withWords.what_happened.text, 110),
        kind: said ? "say" : "do",
        text: said ?? short(withWords.replacement_behavior, 170)!,
        heard: firstOf(finding?.evidence),
      };
    }
    const question = missed.find((item) => tidy(item.follow_up));
    if (question && change?.kind !== "say") {
      const finding = report.missed_opportunities[question.finding_index];
      about = `${finding?.title ?? ""} ${question.follow_up}`;
      const said = spoken(question.follow_up);
      const words = said ?? short(question.follow_up, 170)!;
      change = {
        was: short(finding?.title ?? question.closer_response.text, 110),
        // "Ask what they need" is what to do; only a question can be said so.
        kind: said || /[?？]["”'’)]?$/.test(words) ? "say" : "do",
        text: words,
        heard: firstOf(finding?.evidence),
      };
    }
    if (!change) {
      const pointer = view?.pointers.find(
        (item) =>
          item.howToImprove.length > 0 &&
          (item.status === "needs_improvement" ||
            item.status === "not_observed"),
      );
      const plain = model?.didnt[0] ?? null;
      const told =
        pointer?.howToImprove[0] ??
        report.improvements[0]?.explanation ??
        plain?.what.text;
      const said = spoken(told);
      const words = said ?? short(told, 170);
      if (words) {
        about = `${pointer?.name ?? report.improvements[0]?.title ?? plain?.title ?? ""} ${told}`;
        change = {
          was: short(
            pointer?.whatHappened ??
              report.improvements[0]?.title ??
              plain?.title,
            110,
          ),
          kind: said ? "say" : "do",
          text: words,
          // Only the improvement's own second, never another finding's.
          heard:
            pointer || !report.improvements[0]
              ? null
              : firstOf(report.improvements[0].evidence),
        };
      }
    }
    if (input.advice === false) change = null;
    if (!praise && !change) return null;
    return {
      key: "better",
      well: praise,
      change,
      lesson: change ? lessonFor(about) : null,
    };
  }

  function nextStep(): NextStep | null {
    const agreed = view?.outcome.nextSteps[0];
    const date =
      view?.outcome.date ??
      view?.outcome.nextSteps.find((item) => item.date)?.date ??
      null;
    const promise =
      model?.deal.nextEvent ??
      model?.deal.sellerCommitments[0] ??
      model?.deal.prospectCommitments[0] ??
      model?.picture.nextStep ??
      null;
    const title = short(
      agreed?.text ?? promise?.text ?? model?.deal.action,
      120,
    );
    const who: Side | null = agreed
      ? agreed.owner === "you"
        ? "seller"
        : agreed.owner === "prospect"
          ? "customer"
          : null
      : null;
    if (!title && !date && !input.lead) return null;
    return {
      key: "next",
      title,
      who,
      date,
      heard: heardIn(agreed?.source) ?? firstOf(promise?.sources),
    };
  }
}

/** 74_000 as 1:14. */
export function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const rest = String(seconds % 60).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes}:${rest}`
    : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${rest}`;
}
