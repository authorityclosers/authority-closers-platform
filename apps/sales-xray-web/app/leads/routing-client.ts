/**
 * Routing rules (Lead OS, 27 Oct 2026; owner: lead rules "smarter, more
 * intelligent"): rules read top to bottom, and the first that fits a new lead
 * and has someone free gives it out, to one person or to a group in turn.
 * With no rule that fits, the lead rules share it fairly (fewest open leads
 * first). Owners and managers only; nothing is saved until Save.
 */

import { displayName, displayNameOf } from "../display-name";

const BASE = "/v1/lead-desk/routing-rules";

export type ConditionField =
  | "source"
  | "city"
  | "language"
  | "interest"
  | "form"
  | "meta_page"
  | "answer"
  | "value";

export type Condition =
  | {
      field: "source" | "city" | "language" | "interest" | "meta_page";
      values: string[];
    }
  | {
      /** Lead form ids (Meta or Google Ads), picked by name. */
      field: "form";
      values: string[];
    }
  | { field: "answer"; key: string; values: string[] }
  | {
      field: "value";
      /** At least needs low; below needs high; between both, low ≤ high (rupees). */
      op: "at_least" | "below" | "between";
      low: number | null;
      high: number | null;
    };

export type RoutingRule = {
  /** Null on a new rule: the server gives it one. */
  id: string | null;
  name: string;
  enabled: boolean;
  /** All of them must hold (1 to 6). */
  when: Condition[];
  /** One person, or a group taking turns (1 to 30). */
  give_to: string[];
  /** A split by percent: one share per person in give_to, adding to 100
   *  (lead rules page's "Who gets new leads"); absent or empty: turns. */
  shares?: number[];
  strict?: boolean;
};

/** Said on the window after a save of the rules, so the page's other parts
 *  read them again. */
export const ROUTING_CHANGED = "sx:routing-changed";

export type RoutingPerson = Readonly<{
  person_id: string;
  name: string;
  available: boolean;
  on_leave?: boolean;
  open_leads: number;
  max_open: number | null;
}>;

export type FormQuestion = Readonly<{
  key: string;
  label: string;
  /** How many recent leads answered it. */
  answered: number;
  examples: string[];
}>;

/** A lead form a "Form is" condition can name. */
export type RoutingForm = Readonly<{
  id: string;
  name: string;
  /** Meta's word (ACTIVE, ARCHIVED, ...); empty when unknown. */
  status: string;
  /** Leads Meta holds for it; null when unknown. */
  leads: number | null;
  page_id: string | null;
  /** The Facebook Page, or "Google Ads". */
  page_name: string;
}>;

export type Routing = Readonly<{
  schema: string;
  revision: number;
  can_edit: boolean;
  /** The form question whose answer is a lead's value, or null. */
  value_answer: string | null;
  rules: RoutingRule[];
  /** Source key → its words. */
  sources: Record<string, string>;
  people: RoutingPerson[];
  questions: FormQuestion[];
  /** The workspace's lead forms, by Page; absent from an older server. */
  forms?: RoutingForm[];
}>;

export type TryLead = {
  source?: string;
  city?: string;
  language?: string;
  interest?: string;
  value?: string;
  /** A lead form's id. */
  form?: string;
  meta_page?: string;
  answers?: Record<string, string>;
};

export type TryResult = Readonly<{
  person_id: string | null;
  name: string | null;
  /** 1-based; null when no rule gave it out. */
  rule: number | null;
  rule_name: string | null;
  why: string;
  passed_over: string[];
}>;

export class RoutingError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "RoutingError";
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${BASE}${path}`, {
    credentials: "same-origin",
    cache: "no-store",
    ...init,
    headers: {
      accept: "application/json",
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
  if (!response.ok) {
    let detail: string | undefined;
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === "string") detail = body.detail;
    } catch {
      // No body: the status says enough.
    }
    throw new RoutingError(
      response.status === 409
        ? "Someone else saved the rules first. Your changes are still here: check them and save again."
        : (detail ?? "The rules weren't saved. Try again."),
      response.status,
    );
  }
  return (await response.json()) as T;
}

// People's names with capitals ("Priya Shah"); rule names stay as typed.
const named = (routing: Routing): Routing => ({
  ...routing,
  people: routing.people.map((person) => ({
    ...person,
    name: displayName(person.name),
  })),
});

export const readRouting = (signal?: AbortSignal) =>
  call<Routing>("", { signal }).then(named);

/** Replaces every rule at once and returns the same view. */
export const saveRouting = (
  revision: number,
  valueAnswer: string | null,
  rules: RoutingRule[],
) =>
  call<Routing>("", {
    method: "PUT",
    body: JSON.stringify({
      expected_revision: revision,
      value_answer: valueAnswer,
      rules,
    }),
  }).then(named);

/** Who a lead like this would go to now, and why. Nothing is saved. */
export const tryRouting = (lead: TryLead) =>
  call<TryResult>("/try", { method: "POST", body: JSON.stringify(lead) }).then(
    (result) => ({ ...result, name: displayNameOf(result.name) }),
  );

const RUPEES = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

/** "₹1,00,000". */
export const rupees = (amount: number) => RUPEES.format(amount);

/** A condition in plain words: "Source is Facebook and Instagram lead ads". */
export function conditionWords(
  condition: Condition,
  routing: Pick<Routing, "sources" | "questions" | "forms">,
): string {
  const list = (values: string[]) =>
    values.length > 2
      ? `${values.slice(0, 2).join(", ")} or ${values.length - 2} more`
      : values.join(" or ");
  switch (condition.field) {
    case "source":
      return `Source is ${list(condition.values.map((value) => routing.sources[value] ?? value))}`;
    case "meta_page":
      return `Facebook Page is ${list(
        condition.values.map(
          (id) =>
            routing.forms?.find((form) => form.page_id === id)?.page_name ?? id,
        ),
      )}`;
    case "city":
      return `City is ${list(condition.values)}`;
    case "language":
      return `Speaks ${list(condition.values)}`;
    case "interest":
      return `Wants ${list(condition.values)}`;
    case "form": {
      const names = condition.values.map(
        (id) =>
          routing.forms?.find((form) => form.id === id)?.name ?? `form ${id}`,
      );
      return `Form is ${list(names)}`;
    }
    case "answer": {
      const question =
        routing.questions.find((item) => item.key === condition.key)?.label ??
        condition.key;
      return `“${question}” is ${list(condition.values)}`;
    }
    case "value":
      return condition.op === "at_least"
        ? `Value ${rupees(condition.low ?? 0)} or more`
        : condition.op === "below"
          ? `Value under ${rupees(condition.high ?? 0)}`
          : `Value ${rupees(condition.low ?? 0)} to ${rupees(condition.high ?? 0)}`;
  }
}

/** A "Form is" condition names this many forms at most (the server's limit). */
export const MAX_FORM_VALUES = 100;

/** Whether a condition is complete enough to save. */
export function conditionReady(condition: Condition): boolean {
  if (condition.field === "value") {
    const { op, low, high } = condition;
    if (op === "at_least") return low !== null && low > 0;
    if (op === "below") return high !== null && high > 0;
    return low !== null && high !== null && low <= high && high > 0;
  }
  if (condition.field === "answer")
    return Boolean(condition.key) && condition.values.length > 0;
  if (condition.field === "form")
    return (
      condition.values.length > 0 && condition.values.length <= MAX_FORM_VALUES
    );
  return condition.values.length > 0;
}

/** Whether a rule can be saved: a name, 1 to 6 complete conditions, 1 to 30 people. */
export function ruleReady(rule: RoutingRule): boolean {
  return (
    rule.name.trim().length > 0 &&
    rule.when.length >= 1 &&
    rule.when.length <= 6 &&
    rule.when.every(conditionReady) &&
    rule.give_to.length >= 1 &&
    rule.give_to.length <= 30
  );
}

/** The forms a rule names, as plain words: "Sales Executive dec",
 *  "Hiring form and Sales form", "Hiring form and 2 more"; "Any form" when
 *  the rule does not name one. */
export function formsWords(
  when: Condition[],
  routing: Pick<Routing, "forms">,
): string {
  const ids = when.flatMap((item) =>
    item.field === "form" ? item.values : [],
  );
  if (!ids.length) return "Any form";
  const names = ids.map(
    (id) => routing.forms?.find((form) => form.id === id)?.name ?? `Form ${id}`,
  );
  return names.length > 2
    ? `${names[0]} and ${names.length - 1} more`
    : names.join(" and ");
}

/** The people a rule gives to: "Ankita", "Ankita and Sachin", "Ankita and 2 more". */
export function peopleWords(
  ids: string[],
  routing: Pick<Routing, "people">,
): string {
  const named = ids.map(
    (id) =>
      routing.people.find((person) => person.person_id === id)?.name ??
      "Someone",
  );
  return named.length > 2
    ? `${named[0]} and ${named.length - 1} more`
    : named.join(" and ");
}

/** One rule on one line: "Sales Executive dec → Ankita". */
export const ruleLine = (
  rule: Pick<RoutingRule, "when" | "give_to">,
  routing: Pick<Routing, "forms" | "people">,
): string =>
  `${formsWords(rule.when, routing)} → ${peopleWords(rule.give_to, routing)}`;

/** The name a rule gets when nobody types one (60 characters at most). */
export function autoName(
  rule: Pick<RoutingRule, "when" | "give_to">,
  routing: Pick<Routing, "forms" | "people">,
): string {
  const line = ruleLine(rule, routing);
  return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line;
}

const plain = (text: string) =>
  text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Whether a rule's own name already says what its line says (the form and
 *  who gets it, like "Form: Sales Executive dec → Ankita"), so the list need
 *  not show it twice. An empty name repeats it too. */
export function nameRepeatsLine(
  rule: Pick<RoutingRule, "name" | "when" | "give_to">,
  routing: Pick<Routing, "forms" | "people">,
): boolean {
  const name = plain(rule.name);
  if (!name) return true;
  const first = peopleWords(rule.give_to.slice(0, 1), routing).split(/\s+/)[0];
  return (
    name.includes(plain(formsWords(rule.when, routing))) &&
    name.includes(plain(first))
  );
}
