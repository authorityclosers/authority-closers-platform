/** The revenue leakage report as the server gives it (lead_desk/leakage/contracts.py). Amounts are
    whole rupees; rates are percent; a null amount means the company's own leads don't show one, and
    `state` says why. */

export type LeakageCategoryKey = "process" | "skill" | "business";
export type LeakageResult = "paid" | "not_paid" | "open";
export type LeakageMoneyState =
  | "shown"
  | "few_leads"
  | "few_results"
  | "no_gap"
  | "not_steady"
  | "no_value"
  | "count_only";
export type LeakagePeriodKey = "quarter" | "month" | "week" | "custom";
export type LeakageNowKey =
  | "unassigned"
  | "never_called"
  | "missed_promise"
  | "no_next_step"
  | "gone_quiet";
export type LeakageFigureKind = "minutes" | "days" | "calls" | "score";

export interface LeakagePeriod {
  key: LeakagePeriodKey;
  start: string;
  end: string;
  /** Every lead of the period has had its full time to buy. */
  finished: boolean;
  /** Amounts are a month's average; false: the period's own total. */
  monthly: boolean;
  days: number;
}

export interface LeakagePerson {
  person_id: string;
  name: string;
  photo_url: string | null;
}

export interface LeakageChoice {
  key: string;
  label: string;
  leads: number;
}

export interface LeakageFilters {
  people: LeakagePerson[];
  courses: LeakageChoice[];
  sources: LeakageChoice[];
  person_id: string | null;
  course: string | null;
  source: string | null;
}

export interface LeakageHeadline {
  state: "money" | "counting" | "empty";
  amount: number | null;
  now_amount: number | null;
  possible_amount: number | null;
  percent: number | null;
  more_sales: number | null;
  leads: number;
  need_now: number;
  /** Sales in `now_amount` nobody typed an amount for: the usual one counts for them. */
  usual_amounts?: number;
}

/** `open`: leads among these with no result yet, counted as not bought (0: left out). A comparison's
    `rate` is weighted to the same courses and sources. */
export interface LeakageGroup {
  leads: number;
  paid: number;
  rate: number;
  open: number;
  /** Paid out of leads as they are. `rate` of a comparison has the same mix of courses,
      sources and salespeople as the leads with the problem, so the two can differ. */
  plain_rate?: number | null;
}

export type LeakageCheckKey =
  | "affected"
  | "compared"
  | "results"
  | "gap"
  | "sellers"
  | "halves"
  | "value";

export interface LeakageCheck {
  key: LeakageCheckKey;
  ok: boolean | null;
  have: number | null;
  need: number | null;
}

export interface LeakageBand {
  key: string;
  leads: number;
  paid: number;
}

export interface LeakageShare {
  person_id: string | null;
  leads: number;
  amount: number | null;
  figure: number | null;
}

export interface LeakageReason {
  key: string;
  category: LeakageCategoryKey;
  state: LeakageMoneyState;
  amount: number | null;
  more_sales: number | null;
  leads: number;
  counted: number;
  per_month: number;
  open: number;
  affected: LeakageGroup;
  compared: LeakageGroup | null;
  gap: number | null;
  value: number | null;
  checks: LeakageCheck[];
  figure: number | null;
  figure_kind: LeakageFigureKind | null;
  target: number | null;
  bands: LeakageBand[];
  people: LeakageShare[];
}

export interface LeakageCategory {
  key: LeakageCategoryKey;
  leads: number;
  amount: number | null;
  reasons: number;
}

export interface LeakageNow {
  key: LeakageNowKey;
  leads: number;
  from_file: number;
  oldest_at: string | null;
}

export interface LeakageObjection {
  key: string;
  buyers: number;
  share: number;
  handled: number;
  next_step: number;
  paid: number;
  declined: number;
  no_response: number;
  open: number;
  with_handling: LeakageGroup | null;
  without_handling: LeakageGroup | null;
  state: LeakageMoneyState;
  amount: number | null;
  quote: string | null;
  people: LeakageShare[];
}

export interface LeakageSkill {
  key: string;
  weak: number;
  between: number;
  strong: number;
}

export interface LeakagePersonLine {
  person_id: string;
  /** The leads they had in the period, and those something went wrong with while they had them. */
  had: number;
  leads: number;
  amount: number | null;
  reasons: {
    key: string;
    leads: number;
    amount: number | null;
    figure: number | null;
  }[];
}

export interface LeakageRecovery {
  state: LeakageMoneyState;
  leads: number;
  amount: number | null;
  rate: number | null;
  left_rate: number | null;
  /** The amount is leads x gap in 100 x value. */
  gap?: number | null;
  value?: number | null;
}

export interface LeakageWonBack {
  leads: number;
  amount: number;
  no_amount: number;
  /** The days these sales were made on. */
  start: string | null;
  end: string | null;
  parts: {
    key: "follow_ups" | "stalled" | "objections" | "other";
    leads: number;
    amount: number;
  }[];
}

export interface LeakageHours {
  set: boolean;
  days: number[];
  start: string;
  end: string;
  days_off: string[];
}

export interface LeakageBasis {
  start: string;
  end: string;
  outcome_days: number;
  leads: number;
  paid: number;
  not_paid: number;
  no_result: number;
  not_leads: number;
  from_file: number;
  calls: number;
  calls_heard: number;
  calls_rated: number;
  need: number;
  have: number;
  hours: LeakageHours;
  first_call_minutes: number;
  first_call_set: boolean;
  grace_minutes: number;
  quiet_days: number;
  routine_tries: number | null;
  value: number | null;
  value_from: "own" | "typical" | null;
  value_deals: number;
  /** The sales lie far apart: the lowest and the highest; `value` is the
   *  middle one. */
  value_low?: number | null;
  value_high?: number | null;
  /** What the company set counts for good, however many sales it has. */
  value_stays?: boolean;
  /** One sale is worth what the company earns on it, not the price of what it
   *  sold. */
  value_earned?: boolean;
  cut: boolean;
}

export interface LeakageSource {
  key: string;
  label: string;
  leads: number;
  not_leads: number;
  paid: number;
}

export interface LeakageReport {
  schema: "lead-desk/1";
  now: string;
  can_manage: boolean;
  period: LeakagePeriod;
  filters: LeakageFilters;
  headline: LeakageHeadline;
  categories: LeakageCategory[];
  reasons: LeakageReason[];
  act_now: LeakageNow[];
  objections: LeakageObjection[];
  skills: LeakageSkill[];
  people: LeakagePersonLine[];
  sources: LeakageSource[];
  recovery: LeakageRecovery | null;
  won_back: LeakageWonBack | null;
  basis: LeakageBasis;
}

export interface LeakageLead {
  lead_id: string;
  name: string;
  course: string | null;
  source: string;
  arrived_at: string;
  counts_from: string | null;
  person_id: string | null;
  at: string | null;
  figure: number | null;
  counted: boolean;
  result: LeakageResult;
  result_at: string | null;
  lost_reason: string | null;
  amount: number | null;
  submission_id: string | null;
  quote: string | null;
  start_ms: number | null;
  end_ms: number | null;
}

export interface LeakageLeads {
  schema: "lead-desk/1";
  key: string;
  total: number;
  leads: LeakageLead[];
  people: LeakagePerson[];
  next: number | null;
}

export interface LeakageSettings {
  schema: "lead-desk/1";
  revision: number;
  outcome_days: number;
  grace_minutes: number;
  quiet_days: number;
  routine_tries: number | null;
  typical_deal: number | null;
  hours: LeakageHours;
  can_manage: boolean;
}
