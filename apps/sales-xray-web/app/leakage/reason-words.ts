/**
 * What a reason's page, a person's page and their lists say, and the row that
 * works an amount out: pure words and numbers, no screen. Every figure is the
 * server's own; a part it did not send is left out, never shown as 0.
 */
import type { LeakageFilterValues } from "./leakage-client";
import type {
  LeakageBasis,
  LeakageCheck,
  LeakageGroup,
  LeakageLead,
  LeakageNow,
  LeakageObjection,
  LeakagePeriod,
  LeakageReason,
  LeakageReport,
} from "./leakage-types";
import {
  NOW_WORDS,
  OBJECTION_WORDS,
  reasonWords,
  SKILL_WORDS,
} from "./leakage-words";

const WHOLE = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const ONE = new Intl.NumberFormat("en-IN", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const UP_TO_ONE = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 1 });

/** "1,722". */
export const count = (value: number) => WHOLE.format(value);
/** "1 lead", "340 leads". */
export const leadsWord = (value: number) =>
  `${count(value)} ${value === 1 ? "lead" : "leads"}`;
/** "₹1,92,247": every rupee, for the calculation. */
export const rupeesInFull = (value: number) => `₹${WHOLE.format(value)}`;
/** "5.3", "10.0", and "0" when nobody did: out of 100. */
export const ofHundred = (rate: number) =>
  rate === 0 ? "0" : ONE.format(rate);
/** "113", "6.7". */
export const upToOne = (value: number) => UP_TO_ONE.format(value);

const DAY = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  timeZone: "Asia/Kolkata",
});
const CLOCK = new Intl.DateTimeFormat("en-IN", {
  hour: "numeric",
  minute: "2-digit",
  timeZone: "Asia/Kolkata",
});
/** Nothing for a moment the answer left out: its line is not drawn. */
const inWords = (form: Intl.DateTimeFormat, iso: string) => {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "" : form.format(at);
};
/** "5 Nov" and "2:38 pm", in the company's time. */
export const dayOf = (iso: string) => inWords(DAY, iso);
export const clockOf = (iso: string) => inWords(CLOCK, iso);
/** The calendar day in India, with its year: only to compare two moments. */
const dateKey = (iso: string) =>
  new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
/** "5 Nov, 2:38 pm". */
export const momentOf = (iso: string) => `${dayOf(iso)}, ${clockOf(iso)}`;
/** A calendar day of the report, "2026-08-09": "9 Aug". */
export const dateOf = (day: string) => dayOf(`${day}T12:00:00+05:30`);
/** "9 Aug to 6 Nov", or null while the answer has no start or no end. */
export function fromTo(time: { start: string; end: string }): string | null {
  const [start, end] = [dateOf(time.start), dateOf(time.end)];
  return start && end ? `${start} to ${end}` : null;
}

/** The minutes a work day of this company has (9 hours when it isn't clear). */
export function workDayMinutes(hours: LeakageBasis["hours"]): number {
  const at = (clock: string) => {
    const [hour = NaN, minute = NaN] = clock.split(":").map(Number);
    return hour * 60 + minute;
  };
  const minutes = at(hours.end) - at(hours.start);
  return minutes > 0 ? minutes : 540;
}

/** A wait in work time: "45 min", "6 h 49 m", "5 work days". */
export function waitWords(minutes: number, workDay = 540): string {
  const whole = Math.round(minutes);
  if (whole < 60) return `${whole} min`;
  if (whole >= 2 * workDay)
    return `${count(Math.round(whole / workDay))} work days`;
  const hours = Math.floor(whole / 60);
  const rest = whole % 60;
  return rest ? `${hours} h ${rest} m` : `${hours} h`;
}

/** The same words, held on one line. */
export const held = (words: string) => words.replaceAll(" ", "\u00a0");

const days = (value: number) =>
  `${count(Math.round(value))} ${Math.round(value) === 1 ? "day" : "days"}`;
const tries = (value: number) =>
  `${count(Math.round(value))} ${Math.round(value) === 1 ? "try" : "tries"}`;

/** How long since: "today", "12 days", "8 months". */
export function sinceWords(iso: string, now: string): string {
  const passed = Math.floor(
    (new Date(now).getTime() - new Date(iso).getTime()) / 86_400_000,
  );
  if (passed < 1) return "today";
  return passed < 60 ? days(passed) : `${Math.round(passed / 30.4)} months`;
}

/** How long from one moment to a later one, by India's calendar: "same day" only
 *  where both dates are one; nothing when the second came first. */
function tookWords(from: string, to: string): string | null {
  if (!(new Date(to).getTime() >= new Date(from).getTime())) return null;
  if (dateKey(from) === dateKey(to)) return "same day";
  const words = sinceWords(from, to);
  return words === "today" ? days(1) : words;
}

/** What an amount is over: a month of these leads, or the picked time. */
export function overWords(period: LeakagePeriod): string {
  if (period.monthly) return "more a month";
  if (period.key === "month") return "more this month";
  if (period.key === "week") return "more this week";
  return "more in this time";
}

/* ---------- The one sentence ---------- */

type Told = {
  leads: number;
  figure: number | null;
  target: number | null;
  workDay: number;
};

const STORIES: Record<string, (told: Told) => string> = {
  unassigned: ({ figure, workDay }) =>
    figure === null
      ? "These leads had no salesperson."
      : `These leads had no salesperson, usually for ${held(waitWords(figure, workDay))}.`,
  never_called: () => "They asked, and nobody ever called them.",
  late_first_call: ({ figure, target, workDay }) =>
    figure === null
      ? "Their first call came late."
      : `Their first call usually came ${held(waitWords(figure, workDay))} after they asked.${target === null ? "" : ` Your limit is ${held(waitWords(target, workDay))}.`}`,
  missed_promise: ({ figure, workDay }) =>
    figure === null
      ? "They were promised a call, and it didn't come on time."
      : `They were promised a call. It usually came ${held(waitWords(figure, workDay))} late.`,
  no_next_step: () => "You talked to them, and then nothing was planned.",
  gone_quiet: ({ figure }) =>
    figure === null
      ? "They were interested, and then nobody got in touch."
      : `They were interested, and then nobody got in touch, usually for ${days(figure)}.`,
  routine_incomplete: ({ figure, target }) =>
    figure === null
      ? "They were given up before all the tries you planned."
      : `They were given up after ${tries(figure)}, usually.${target === null ? "" : ` You planned ${count(target)}.`}`,
  rejected_early: () => "They were closed without a real talk.",
  payment_options: () =>
    "They wanted to pay in parts, and there was no way to do it.",
  pricing: () =>
    "They got a good answer on the price, and it was still too high.",
  course_fit: () => "What you sell didn't fit what they need.",
  weak_offer: () => "They got a good answer, and still chose someone else.",
  proof: () => "They got a good answer, and still weren't sure it works.",
  timing: () => "They said it is the wrong time for them.",
  lead_quality: () => "They could never buy, like a wrong number.",
  mixed_information: () => "They heard another price than most buyers did.",
  missing_information: () =>
    "They asked something nobody in your team could answer.",
};

/** What happened to these leads, in one plain sentence. */
export function reasonStory(
  key: string,
  told: Partial<Told> & { leads: number },
): string {
  const full: Told = {
    figure: null,
    target: null,
    workDay: 540,
    ...told,
  };
  const story = STORIES[key];
  if (story) return story(full);
  if (key.startsWith("objection_")) {
    const said = OBJECTION_WORDS[key.slice(10)];
    return said ? `They said “${said}” and got no clear answer.` : "";
  }
  if (SKILL_WORDS[key])
    return full.figure === null
      ? "This part of the call was weak."
      : `This part of the call was weak, usually scored ${held(`${upToOne(full.figure)} of 5`)}.`;
  return "";
}

/* ---------- One person's sentences ---------- */

/** One reason about one person: only what happened while they had the lead. */
export function personSentence(
  line: { key: string; leads: number; figure: number | null },
  target: number | null = null,
  workDay = 540,
): string {
  const { key, leads, figure } = line;
  const many = leadsWord(leads);
  switch (key) {
    case "late_first_call":
      return figure === null
        ? `The first call came late for ${many}.`
        : `First call usually comes ${held(waitWords(figure, workDay))} after the lead.`;
    case "never_called":
      return `${many} never got a call.`;
    case "missed_promise":
      return figure === null
        ? `${many} waited for a promised call.`
        : `Promised calls usually come ${held(waitWords(figure, workDay))} late.`;
    case "no_next_step":
      return `After talking to ${many}, nothing was planned.`;
    case "gone_quiet":
      return figure === null
        ? `${many} heard nothing for a long time.`
        : `Interested leads usually hear nothing for ${days(figure)}.`;
    case "routine_incomplete":
      return figure === null
        ? `${many} were given up too soon.`
        : `Gives up after ${tries(figure)}, usually.${target === null ? "" : ` The plan is ${count(target)}.`}`;
    case "rejected_early":
      return `${many} were closed without a real talk.`;
    case "unassigned":
      return `${many} waited to be given out.`;
  }
  if (key.startsWith("objection_")) {
    const said = OBJECTION_WORDS[key.slice(10)];
    if (said)
      return `${count(leads)} ${leads === 1 ? "buyer" : "buyers"} said “${said}” and got no clear answer.`;
  }
  const skill = SKILL_WORDS[key];
  if (skill)
    return figure === null
      ? `${skill} was weak on ${many}.`
      : `${skill} usually scores ${held(`${upToOne(figure)} of 5`)}.`;
  const words = reasonWords(key);
  return words ? `${many} ${words.leads}.` : "";
}

/* ---------- The calculation ---------- */

export type CalcPart = {
  key: "leads" | "rate" | "value";
  figure: string;
  word: string;
};
export type Calc = { parts: CalcPart[]; amount: number };

/** leads × how many more of 100 × one sale, or null when there is no amount.
    The three numbers shown multiply to the amount shown, to the rupee. */
export function calcOf(
  reason: Pick<
    LeakageReason,
    "state" | "amount" | "per_month" | "gap" | "value"
  >,
  period: LeakagePeriod,
): Calc | null {
  const { amount, gap, value } = reason;
  if (reason.state !== "shown" || amount === null) return null;
  if (gap === null || value === null) return null;
  const made = (reason.per_month * gap * value) / 100;
  if (Math.abs(made - amount) > 1) return null;
  return {
    parts: [
      {
        key: "leads",
        figure: upToOne(reason.per_month),
        word: period.monthly ? "leads a month" : "leads",
      },
      { key: "rate", figure: upToOne(gap), word: "more of 100 buy" },
      { key: "value", figure: rupeesInFull(value), word: "one sale" },
    ],
    amount,
  };
}

/** Leads that had an earlier problem too: that one is where they count. */
const earlierWords = (rest: number) =>
  `${rest === 1 ? "1 more had" : `${count(rest)} more had`} an earlier problem too. ${rest === 1 ? "It counts" : "They count"} there, so no lead is counted twice.`;

/** Where the number of leads comes from. */
export function leadsPartWords(
  reason: Pick<LeakageReason, "leads" | "counted" | "per_month">,
  period: LeakagePeriod,
): string[] {
  const rest = reason.leads - reason.counted;
  const time = fromTo(period);
  const some = `${leadsWord(reason.counted)}${time ? ` from ${time}` : ""}.`;
  const said = [
    period.monthly
      ? `${some} That is ${upToOne(reason.per_month)} a month.`
      : some,
  ];
  if (rest > 0) said.push(earlierWords(rest));
  return said;
}

/** How many of 100 the others bought just as they came, where that is not the
    number shown: the comparison is with the same kind of leads. */
function plainRate(compared: LeakageGroup): number | null {
  if (!compared.leads) return null;
  const plain = (100 * compared.paid) / compared.leads;
  return Math.abs(plain - compared.rate) >= 0.05 ? plain : null;
}

/** The two rates of the others in one line under the picture, or null while
    they are the same: whoever divides 333 by 1,870 finds the first one. */
export function mixWords(compared: LeakageGroup): string | null {
  const plain = plainRate(compared);
  return plain === null
    ? null
    : `${ofHundred(plain)} as they came, ${ofHundred(compared.rate)} with the same courses, sources and salespeople.`;
}

/** Where the difference comes from. */
export function ratePartWords(
  reason: Pick<LeakageReason, "affected" | "compared" | "gap">,
  names: { withIt: string; without: string },
  basis: LeakageBasis,
): string[] {
  const { affected, compared, gap } = reason;
  if (!compared || gap === null) return [];
  const said = [
    `${names.withIt}: ${count(affected.paid)} of ${count(affected.leads)} bought, so ${ofHundred(affected.rate)} of 100.`,
  ];
  said.push(
    plainRate(compared) !== null
      ? `${names.without}: ${count(compared.paid)} of ${count(compared.leads)} bought. With the same courses, sources and salespeople that is ${ofHundred(compared.rate)} of 100.`
      : `${names.without}: ${count(compared.paid)} of ${count(compared.leads)} bought, so ${ofHundred(compared.rate)} of 100.`,
  );
  const shown = Math.round((compared.rate - affected.rate) * 10) / 10;
  if (Math.abs(shown - gap) >= 0.05)
    said.push(`Before rounding, that is ${upToOne(gap)} more of 100.`);
  const open = affected.open + compared.open;
  if (open > 0)
    said.push(
      `${count(open)} of them ${open === 1 ? "is" : "are"} still open. We count ${open === 1 ? "it" : "them"} as not bought.`,
    );
  const time = fromTo(basis);
  said.push(
    time
      ? `Leads from ${time}, each with ${count(basis.outcome_days)} days to buy.`
      : `Each lead had ${count(basis.outcome_days)} days to buy.`,
  );
  return said;
}

/** Where a sale's value comes from. */
export function valuePartWords(basis: LeakageBasis): string[] {
  if (basis.value_from === "typical")
    return [
      basis.value_earned
        ? "The amount you set: what you earn on one sale."
        : basis.value_stays
          ? "The amount you set for one sale."
          : "The amount you set for one sale, until 5 sales have their own.",
    ];
  if (basis.value_from === "own")
    return [
      basis.value_low && basis.value_high
        ? `The middle of your last ${count(basis.value_deals)} sales, ${rupeesInFull(basis.value_low)} to ${rupeesInFull(basis.value_high)}.`
        : `From your last ${count(basis.value_deals)} sales with an amount.`,
      "Each course counts at its own price. Where it isn't clear which sale was lost, we take the lower one.",
    ];
  return [];
}

/* ---------- How sure we are ---------- */

export type CheckLine = {
  key: LeakageCheck["key"] | "then";
  /** yes: it holds. no: this is what is missing. later: looked at next. */
  state: "yes" | "no" | "later";
  text: string;
  /** Why the count is smaller than the page's number. */
  note?: string;
  /** The number behind it: "324", "18 of 30". */
  value?: string;
  /** How far a count is that isn't there yet, 0 to 1. */
  part?: number;
};

const far = (have: number, need: number) => ({
  value: `${count(Math.floor(have))} of ${count(need)}`,
  part: need > 0 ? Math.min(1, Math.max(0, have / need)) : 0,
});

/** The checks an amount must pass, in plain words. A count that isn't looked
    at yet still says how far it is; the ones that wait for more leads are one
    line. Empty when a reason is only counted. */
export function checkLines(
  reason: Pick<LeakageReason, "state" | "checks"> &
    Partial<Pick<LeakageReason, "leads" | "counted">>,
  basis: LeakageBasis,
): CheckLine[] {
  const lines: CheckLine[] = [];
  let waits = false;
  // With an amount the sum on the page says this already.
  const earlier =
    reason.state === "shown" ? 0 : (reason.leads ?? 0) - (reason.counted ?? 0);
  // Every one of them counts elsewhere: how those ended says nothing here.
  const nobody = reason.checks.some(
    (check) => check.key === "affected" && !check.have,
  );
  for (const { key, ok, have: got, need: asked } of reason.checks) {
    const have = got ?? 0;
    const need = asked ?? 0;
    const counts = (enough: boolean, text: string, value: string) =>
      lines.push(
        (ok ?? enough)
          ? { key, state: "yes", text, value }
          : { key, state: "no", text, ...far(have, need) },
      );
    const holds = (yes: string, no: string, open: string) => {
      if (ok === null && waits) return;
      lines.push({
        key,
        state: ok === null ? "later" : ok ? "yes" : "no",
        text: ok === null ? open : ok ? yes : no,
      });
    };
    switch (key) {
      case "affected":
        if (earlier > 0) {
          counts(
            have >= need,
            "Leads that count here, with a result",
            count(have),
          );
          lines[lines.length - 1]!.note = earlierWords(earlier);
        } else counts(have >= need, "Leads with a result", count(have));
        break;
      case "compared":
        counts(have >= need, "Others to compare", count(have));
        break;
      case "results":
        // Nothing has ended yet: the first line says so already.
        if (have > 0 && !nobody)
          counts(
            have >= need,
            "Bought or closed by now",
            `${count(Math.floor(have))} of 100`,
          );
        break;
      case "gap":
        if (ok === null) waits = true;
        else
          holds(
            "Too clear to be luck",
            reason.state === "no_gap"
              ? "They bought just as often as the others"
              : "The difference could still be luck",
            "",
          );
        break;
      case "sellers":
        holds(
          "True whoever sells",
          "It comes from one salesperson only",
          "Only one salesperson, so nobody to compare",
        );
        break;
      case "halves":
        holds(
          "True early and later",
          "True for only half of the time",
          "Too few leads to look at early and later",
        );
        break;
      case "value":
        counts(
          basis.value !== null,
          basis.value_from === "typical"
            ? "One sale's value, set by you"
            : "Sales with an amount",
          basis.value_from === "typical" && basis.value !== null
            ? rupeesInFull(basis.value)
            : count(basis.value_deals),
        );
        break;
    }
  }
  if (waits)
    lines.push({
      key: "then",
      state: "later",
      text: "Then: is it clear, and true for everyone?",
    });
  return lines;
}

/** What the list is called: why an amount can be trusted, or what is missing. */
export function checksTitle(state: LeakageReason["state"]): string {
  if (state === "shown") return "How sure we are";
  return state === "no_gap" || state === "not_steady"
    ? "Why there is no ₹ here"
    : "What ₹ still needs";
}

/** Why a reason that is only counted has no ₹. */
const COUNTED: Record<string, string> = {
  rejected_early:
    "We only count these. Closing them may have been right: have a look.",
  skill_03: "We only count this. Tone can't be compared fairly in ₹.",
  pricing:
    "We only count these. What a lower price brings shows once you try one.",
  course_fit: "We only count these. No call could have changed it.",
  weak_offer:
    "We only count these. What another offer brings shows once you try one.",
  proof:
    "We only count these. What more proof brings shows once buyers get it.",
  timing:
    "We only count these. What another date brings shows once you offer one.",
  lead_quality: "We only count these. No sale was lost, only your team's time.",
  mixed_information: "We only count these. Every buyer should hear one price.",
  missing_information:
    "We only count these. Give your team the answer, and later leads will tell.",
};
export const countedOnlyWords = (key: string) =>
  COUNTED[key] ?? "We only count these, without ₹.";

/* ---------- Bands ---------- */

const CALL_BANDS: Record<string, string> = {
  in_time: "In time",
  hour: "Within 1\u00a0h",
  half_day: "Within 4\u00a0h",
  day: "Within a\u00a0day",
  later: "Later",
};

export type Band = {
  key: string;
  name: string;
  rate: number;
  leads: number;
  paid: number;
  /** Too few leads to say anything "of 100". */
  few: boolean;
  tone: "good" | "between" | "bad";
};

/** The fewest leads that say something about 100 of them. */
const ENOUGH = 30;

/** The same leads by how far it went, each with how many of 100 bought. */
export function bandsOf(reason: Pick<LeakageReason, "key" | "bands">): Band[] {
  const skill = Boolean(SKILL_WORDS[reason.key]);
  return reason.bands
    .filter((band) => band.leads > 0)
    .map((band) => ({
      ...band,
      name: skill
        ? `${band.key}\u00a0of\u00a05`
        : (CALL_BANDS[band.key] ?? band.key),
      rate: (100 * band.paid) / band.leads,
      few: band.leads < ENOUGH,
      tone: skill
        ? Number(band.key) >= 4
          ? ("good" as const)
          : Number(band.key) === 3
            ? ("between" as const)
            : ("bad" as const)
        : band.key === "in_time"
          ? ("good" as const)
          : ("bad" as const),
    }));
}
export const bandsTitle = (key: string) =>
  SKILL_WORDS[key]
    ? "Bought, by how well it was done"
    : "Bought, by how fast the first call came";

/* ---------- One lead as proof ---------- */

export type LeadWay = {
  /** What it began with, and when. */
  from: { word: string; at: string } | null;
  /** What it ended with, and when. */
  to: { word: string; at: string | null } | null;
  /** How long it took, how far it was. */
  wait: string | null;
  /** The clock started later than the lead came. */
  clock: string | null;
  /** The score of a skill, 1 to 5. */
  score: number | null;
};

const LOST_WORDS: Record<string, string> = {
  not_interested: "Not interested",
  chose_other: "Chose someone else",
  declined_offer: "Said no to the offer",
  decided_not_to_proceed: "Decided not to buy",
  no_response: "Stopped answering",
  price: "Too expensive",
  not_now: "Not now",
  not_a_fit: "Not right for them",
  not_a_lead: "Not a real lead",
  fake: "Not a real lead",
  invalid_number: "Wrong number",
  someone_else: "Someone else's number",
  unusable_contact: "No way to reach them",
  unreachable_verified: "Never reachable",
  spam_test: "Spam or a test",
};
export const lostWords = (key: string | null) =>
  key ? (LOST_WORDS[key] ?? null) : null;

/** What happened with one lead, as its row draws it. */
export function wayOf(
  lead: LeakageLead,
  key: string,
  {
    now = false,
    asOf,
    workDay = 540,
  }: { now?: boolean; asOf: string; workDay?: number },
): LeadWay {
  const asked = lead.arrived_at ? { word: "Asked", at: lead.arrived_at } : null;
  // Told only when the clock waited: a lead that came at night.
  const clock =
    lead.counts_from &&
    new Date(lead.counts_from).getTime() - new Date(lead.arrived_at).getTime() >
      60_000
      ? `The clock started ${dayOf(lead.counts_from) === dayOf(lead.arrived_at) ? clockOf(lead.counts_from) : momentOf(lead.counts_from)}`
      : null;
  const way: LeadWay = {
    from: asked,
    to: null,
    wait: null,
    clock: null,
    score: null,
  };
  const closed = lead.result_at
    ? { word: "Closed", at: lead.result_at }
    : { word: "Still open", at: null };
  if (key === WON_BACK)
    return {
      ...way,
      // How long they took in between, so the way says something.
      wait:
        asked && lead.result_at ? tookWords(asked.at, lead.result_at) : null,
      to: lead.result_at ? { word: "Bought", at: lead.result_at } : null,
    };
  if (now)
    return {
      ...way,
      clock,
      wait: asked ? sinceWords(asked.at, asOf) : null,
      to: { word: "Now", at: null },
    };
  switch (key) {
    case "late_first_call":
      return {
        ...way,
        clock,
        to: lead.at ? { word: "First call", at: lead.at } : null,
        wait: lead.figure === null ? null : waitWords(lead.figure, workDay),
      };
    case "never_called":
      return {
        ...way,
        clock,
        to: lead.at && lead.figure !== null ? closed : null,
        wait: "no call",
      };
    case "unassigned":
      return {
        ...way,
        clock,
        wait: lead.figure === null ? null : waitWords(lead.figure, workDay),
        to: { word: lead.person_id ? "Given out" : "Nobody", at: null },
      };
    case "missed_promise":
      return {
        ...way,
        from: lead.at ? { word: "Promised for", at: lead.at } : asked,
        wait:
          lead.figure === null
            ? null
            : `${waitWords(lead.figure, workDay)} late`,
        to: {
          word: lead.figure === null ? "No call came" : "Called",
          at: null,
        },
      };
    case "no_next_step":
      return {
        ...way,
        from: lead.at ? { word: "Talked", at: lead.at } : asked,
        to: { word: "Nothing planned", at: null },
      };
    case "gone_quiet":
      return {
        ...way,
        to: closed,
        wait: lead.figure === null ? null : `${days(lead.figure)} quiet`,
      };
    case "routine_incomplete":
      return {
        ...way,
        to: closed,
        wait: lead.figure === null ? null : tries(lead.figure),
      };
    case "rejected_early":
    case "lead_quality":
      return { ...way, to: closed };
  }
  if (SKILL_WORDS[key])
    return {
      ...way,
      from: lead.at ? { word: "Call", at: lead.at } : asked,
      score: lead.figure,
    };
  // Something the buyer said: the call it was heard in, else how it closed.
  if (lead.submission_id && lead.at)
    return { ...way, from: { word: "Call", at: lead.at } };
  return { ...way, to: closed };
}

/** How it ended. */
export function resultWords(lead: LeakageLead): string {
  if (lead.result === "paid")
    return lead.amount === null
      ? "Bought"
      : `Bought ${rupeesInFull(lead.amount)}`;
  return lead.result === "open" ? "Open" : "Didn't buy";
}

/* ---------- Leads that wait now ---------- */

/** Quiet leads a call could still win: the one such list with an amount. */
export const RECOVERY = "recovery";
/** The sales that came after all: the one list here of leads that are done. */
export const WON_BACK = "won_back";
/** What such a list is called, or null when there is none of that name. */
export const nowName = (key: string): string | null =>
  key === RECOVERY
    ? "Could still come"
    : key === WON_BACK
      ? "Won back"
      : (NOW_WORDS[key] ?? null);

type Quiet = LeakageReport["recovery"];

/** Which leads could still come: the quiet ones, and the ones that wait for a
    call they were promised. */
export const quietWords = (leads: number) =>
  `went quiet or still ${leads === 1 ? "waits" : "wait"} for a promised call`;

/** Why they are worth a call, from this company's own leads. */
export function quietStory(quiet: NonNullable<Quiet>): string {
  const went = `${leadsWord(quiet.leads)} ${quietWords(quiet.leads)}.`;
  if (quiet.rate === null) return went;
  const alone =
    quiet.left_rate === null
      ? ""
      : ` The ones left alone: ${ofHundred(quiet.left_rate)}.`;
  return `${went} When such leads got a call again, ${ofHundred(quiet.rate)} of 100 bought.${alone}`;
}

/** When the sales that came after all were made. */
export function wonWhen(
  won: NonNullable<LeakageReport["won_back"]>,
): string | null {
  const time = fromTo({ start: won.start ?? "", end: won.end ?? "" });
  return time ? `Sales made ${time}` : null;
}

/** The sum behind their amount, or null when its parts do not make it. */
export function quietSum(quiet: NonNullable<Quiet>): string | null {
  const { amount, leads } = quiet;
  const [gap, value] = [quiet.gap ?? null, quiet.value ?? null];
  if (amount === null || gap === null || value === null) return null;
  if (Math.abs((leads * gap * value) / 100 - amount) > 1) return null;
  return `${leadsWord(leads)} × ${upToOne(gap)} more of 100 × ${rupeesInFull(value)} a sale = ${rupeesInFull(amount)}`;
}

const NOW_STORIES: Record<string, string> = {
  unassigned: "Nobody has been given these leads yet.",
  never_called: "They asked, and nobody has called them yet.",
  missed_promise: "They were promised a call, and its time has passed.",
  no_next_step: "You talked to them, and nothing is planned.",
  gone_quiet: "Nobody has been in touch for days, and nothing is planned.",
};
export function nowStory(row: LeakageNow | null, key: string): string {
  const said = NOW_STORIES[key] ?? "";
  const oldest = row?.oldest_at ? dayOf(row.oldest_at) : "";
  return oldest ? `${said} The oldest came ${oldest}.` : said;
}

/* ---------- What to do ---------- */

export type Doing = {
  key: string;
  label: string;
  /** An address, or the leads of this report that wait now. */
  href?: string;
  now?: string;
  /** Only people who may change it get the button. */
  manages?: true;
};

const RULES: Doing = {
  key: "lead_rules",
  label: "Who gets new leads",
  href: "/settings/lead-rules",
  manages: true,
};
const NOW_OF: Record<string, (leads: number) => string> = {
  unassigned: (leads) => `Give out the ${count(leads)} waiting now`,
  never_called: (leads) => `Call the ${count(leads)} waiting now`,
  late_first_call: (leads) => `Call the ${count(leads)} waiting now`,
  missed_promise: (leads) => `Call the ${count(leads)} still waiting`,
  no_next_step: (leads) => `Plan the ${count(leads)} open now`,
  gone_quiet: (leads) => `Call the ${count(leads)} quiet now`,
};

type Whose = Pick<LeakageFilterValues, "person" | "course" | "source">;
const EVERYONE: Whose = { person: null, course: null, source: null };

// The Leads page's own lists. "view=all" is All Leads: with "stage=open" alone the
// page falls back to today's calls once a filter there is changed.
const IN_LEADS: Record<string, string> = {
  unassigned: "tab=all&stage=open&view=all&who=unassigned",
  never_called: "view=to_call&contact=never",
  missed_promise: "tab=all&stage=open&view=all&due=late",
  no_next_step: "tab=all&stage=open&view=all&due=none",
};

/**
 * The leads that wait, on the Leads page: on the side of the people who asked for
 * themselves, as the report counts them, and with the person and the course the
 * report is about. Null where that page has no list of them, or none for one source.
 */
export function leadsHref(key: string, whose: Whose): string | null {
  const list = IN_LEADS[key];
  if (!list || whose.source) return null;
  const query = new URLSearchParams(`${list}&side=inbound`);
  if (whose.person && !query.has("who")) {
    query.set("who", "team");
    query.set("seller", whose.person);
  }
  if (whose.course) query.set("interest", whose.course);
  return `/leads?${query}`;
}

const START: Record<string, Doing> = {
  unassigned: { key: "unassigned", label: "Give them out" },
  never_called: { key: "start_calling", label: "Start calling" },
  missed_promise: { key: "overdue", label: "Overdue follow-ups" },
  no_next_step: { key: "no_next_step", label: "Leads with no next step" },
};

/** One or two buttons to the place that fixes this reason. */
export function doingOf(
  key: string,
  now: boolean,
  report: Pick<LeakageReport, "act_now" | "can_manage">,
  whose: Whose = EVERYONE,
): Doing[] {
  const found: Doing[] = [];
  if (now) {
    const href = leadsHref(key, whose);
    if (href && START[key]) found.push({ ...START[key], href });
    if (key === "unassigned" || key === "never_called") found.push(RULES);
  } else {
    const at = key === "late_first_call" ? "never_called" : key;
    const waits = report.act_now.find((row) => row.key === at);
    if (waits && NOW_OF[key])
      found.push({ key: "now", label: NOW_OF[key](waits.leads), now: at });
    if (["unassigned", "never_called", "late_first_call"].includes(key))
      found.push(RULES);
    if (SKILL_WORDS[key] || key.startsWith("objection_"))
      found.push({
        key: "coaching",
        label: "Coach this",
        href: "/coaching?view=team",
      });
    if (key === "lead_quality")
      found.push({
        key: "sources",
        label: "Lead sources",
        href: "/settings/sources",
        manages: true,
      });
    if (
      [
        "payment_options",
        "pricing",
        "course_fit",
        "weak_offer",
        "proof",
        "timing",
        "mixed_information",
        "missing_information",
      ].includes(key)
    )
      found.push({
        key: "insights",
        label: "What buyers say on calls",
        href: "/organisation/insights",
        manages: true,
      });
  }
  return found
    .filter((doing) => !doing.manages || report.can_manage)
    .slice(0, 2);
}

/* ---------- What a page is about ---------- */

/** What happened to everyone who said it, for the strip under the picture. */
export function endingsOf(
  objection: LeakageObjection,
): { key: string; word: string; leads: number }[] {
  return [
    { key: "paid", word: "Bought", leads: objection.paid },
    { key: "declined", word: "Said no", leads: objection.declined },
    {
      key: "no_response",
      word: "Stopped answering",
      leads: objection.no_response,
    },
    { key: "open", word: "Still open", leads: objection.open },
  ].filter((ending) => ending.leads > 0);
}

/** What the two groups are called, side by side. */
export function groupNames(key: string): { withIt: string; without: string } {
  const words = reasonWords(key);
  return {
    // A part of the call was done in both groups: once weakly, once well.
    withIt: SKILL_WORDS[key] ? "Weak" : (words?.name ?? "These leads"),
    without: words?.without || "The others",
  };
}

/** The two groups side by side, or null with nothing to put there. */
export function pairOf(
  reason: LeakageReason | null,
): { affected: LeakageGroup; compared: LeakageGroup } | null {
  return reason?.compared && reason.affected.leads && reason.compared.leads
    ? { affected: reason.affected, compared: reason.compared }
    : null;
}
