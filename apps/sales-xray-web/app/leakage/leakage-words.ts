import type {
  LeakageReason,
  LeakageCategoryKey,
  LeakageMoneyState,
} from "./leakage-types";

/** Every word the revenue leakage pages use for a reason, in one place: the server sends keys and
    numbers only. A key this app does not know yet (a newer server) has no words and is left out. */

export const CATEGORY_WORDS: Record<
  LeakageCategoryKey,
  { name: string; says: string }
> = {
  process: { name: "Process", says: "Calls and follow-ups" },
  skill: { name: "Skill", says: "What was said on calls" },
  business: { name: "Business", says: "Offer, price and leads" },
};

interface ReasonWords {
  /** The row's name: what went wrong, in the fewest words. */
  name: string;
  /** The leads it was compared with, as the calculation names them. */
  without: string;
  /** What one lead of this reason had, for "160 leads ...". */
  leads: string;
}

const REASONS: Record<string, ReasonWords> = {
  unassigned: {
    name: "Nobody had the lead",
    without: "Given to someone in time",
    leads: "waited for a salesperson",
  },
  never_called: {
    name: "Never called",
    without: "Called at least once",
    leads: "were never called",
  },
  late_first_call: {
    name: "First call came late",
    without: "Called in time",
    leads: "were called late",
  },
  missed_promise: {
    name: "Promised call missed",
    without: "Called when promised",
    leads: "waited for a call that didn't come",
  },
  no_next_step: {
    name: "Nothing planned after the talk",
    without: "Next step planned",
    leads: "had no next step after a talk",
  },
  gone_quiet: {
    name: "Left quiet",
    without: "Kept in touch",
    leads: "were interested, then left quiet",
  },
  routine_incomplete: {
    name: "Given up too soon",
    without: "Tried as often as planned",
    leads: "got fewer tries than planned",
  },
  rejected_early: {
    name: "Closed too early",
    without: "",
    leads: "were closed without a real talk",
  },
  payment_options: {
    name: "No way to pay in parts",
    without: "Got a way to pay",
    leads: "asked to pay in parts",
  },
  pricing: {
    name: "Price stayed too high",
    without: "",
    leads: "still found it too expensive",
  },
  course_fit: {
    name: "Didn't fit them",
    without: "",
    leads: "said it isn't right for them",
  },
  weak_offer: {
    name: "Chose someone else",
    without: "",
    leads: "went to someone else",
  },
  proof: {
    name: "Wanted more proof",
    without: "",
    leads: "weren't sure it works",
  },
  timing: { name: "Wrong time for them", without: "", leads: "said not now" },
  lead_quality: {
    name: "Not real leads",
    without: "",
    leads: "were not real leads",
  },
  mixed_information: {
    name: "Different prices told",
    without: "",
    leads: "heard another price",
  },
  missing_information: {
    name: "Questions left unanswered",
    without: "",
    leads: "asked what nobody could answer",
  },
};

/** What buyers say, as they say it. */
export const OBJECTION_WORDS: Record<string, string> = {
  price: "Too expensive",
  think: "I'll think about it",
  details: "Send me the details",
  family: "I'll ask at home",
  budget: "Can I pay in parts?",
  compare: "I'm looking at others",
  trust: "Does it really work?",
  time: "Not right now",
  fit: "Is it right for me?",
};

export const SKILL_WORDS: Record<string, string> = {
  skill_01: "Starting the call",
  skill_02: "Setting the plan",
  skill_03: "Tone, pace & pauses",
  skill_04: "Listening well",
  skill_05: "Asking the right questions",
  skill_06: "Building connection",
  skill_07: "Being professional",
  skill_08: "Finding the decision-makers",
  skill_09: "Understanding problems & goals",
  skill_10: "Understanding what they do now",
  skill_11: "Understanding the real impact",
  skill_12: "Understanding how they decide",
  skill_13: "Matching the right solution",
  skill_14: "Explaining the solution clearly",
  skill_15: "Talking about price & budget",
  skill_16: "Handling objections",
  skill_17: "Asking for the decision",
  skill_18: "Setting clear next steps",
};

/** A reason's words, or null for a key this app does not know. */
export function reasonWords(key: string): ReasonWords | null {
  const known = REASONS[key];
  if (known) return known;
  if (key.startsWith("objection_")) {
    const said = OBJECTION_WORDS[key.slice(10)];
    return said
      ? {
          name: `“${said}” left open`,
          without: "Answered well",
          leads: `said “${said}”`,
        }
      : null;
  }
  const skill = SKILL_WORDS[key];
  return skill
    ? { name: skill, without: "Done well", leads: "had it done weakly" }
    : null;
}

/** The open leads that wait now, as the "Right now" tiles name them. */
export const NOW_WORDS: Record<string, string> = {
  unassigned: "No salesperson",
  never_called: "Never called",
  missed_promise: "Promised call missed",
  no_next_step: "No next step",
  gone_quiet: "Gone quiet",
};

/** Why there is no amount yet, in one plain line; null when there is one. */
export function noAmountWords(
  reason: Pick<LeakageReason, "state" | "checks">,
): string | null {
  const check = reason.checks.find((item) => item.ok === false);
  const short =
    check?.need != null && check.have != null
      ? Math.ceil(check.need - check.have)
      : 0;
  const words: Record<Exclude<LeakageMoneyState, "shown">, string> = {
    few_leads:
      short > 0
        ? `₹ can show after ${short} more results`
        : "₹ can show after more results",
    few_results: "₹ can show once more of these leads have a result",
    no_gap: "These leads bought just as often",
    not_steady: "Not a clear difference yet",
    no_value: "Add what one sale is worth",
    count_only: "Counted, no ₹ on this one",
  };
  return reason.state === "shown" ? null : words[reason.state];
}
