/**
 * Money to collect (/v1/lead-desk/money): what customers owe, what came in, a
 * list from a file, reminders and where the money goes. Amounts are rupees
 * with their paise (1180.5), days are "2026-12-31". The server decides who sees which customer.
 */

import { deskHeaders } from "../../sync/write-queue";

/** A payment by link and a typed one of the same amount: one, or two? */
export type SamePayment = {
  pay_id: string;
  amount: number;
  typed_at: string;
  link_at: string;
};
export type PersonRow = {
  lead_id: string;
  name: string;
  phone_last4: string | null;
  phone: string | null;
  owner_person_id: string | null;
  owner_name: string | null;
  left: number;
  due: string | null;
  days_late: number;
  promised: string | null;
  reminded_at: string | null;
  can_change: boolean;
  /** Asked beside `left`; absent from an older server. */
  same?: SamePayment[];
};
export type Due = {
  due_id: string;
  amount: number;
  left: number;
  due: string | null;
  days_late: number;
  what: string | null;
  ref: string | null;
  source: string;
  file: string | null;
  by: string | null;
  at: string | null;
};
export type Pay = {
  pay_id: string;
  amount: number;
  how: string;
  by: string | null;
  at: string;
  undone_by: string | null;
  undone_at: string | null;
};
export type PersonMoney = {
  person: PersonRow;
  dues: Due[];
  pays: Pay[];
  /** Money of theirs that is not asked for, and why. */
  note?: string | null;
};
export type CameIn = {
  lead_id: string;
  name: string;
  pay_id: string;
  amount: number;
  how: string;
  by: string | null;
  at: string;
  can_change: boolean;
};
export type MoneyPageData = {
  total: number;
  people: number;
  late: number;
  late_left: number;
  most_days: number;
  promised: number;
  came_in: number;
  rows: PersonRow[];
  more: number;
  /** Customers with such a question, also where nothing is left to pay. */
  asks?: PersonRow[];
  came: CameIn[];
  sold: number;
  last_list: { file_id: string; name: string; rows: number; at: string } | null;
  can_add: boolean;
  can_manage: boolean;
};
export type SoldLead = {
  lead_id: string;
  name: string;
  amount: number | null;
  won_at: string | null;
  owner_name: string | null;
};

export type Fate =
  | "new"
  | "changed"
  | "same"
  | "paid"
  | "taken_off"
  | "twice"
  | "nothing"
  | "total"
  | "fault";
export type ListRow = {
  row: number;
  name: string;
  phone: string | null;
  amount: number | null;
  due: string | null;
  what: string | null;
  ref: string | null;
  fate: Fate;
  note: string | null;
  before: number | null;
  already: number | null;
  /** Only its amount says it is here already: a person can say it is new. */
  maybe_new?: boolean;
};
export type Column = "name" | "phone" | "amount" | "due" | "ref" | "what";
export type ListCheck = {
  file_name: string;
  digest: string;
  headers: string[];
  columns: Partial<Record<Column, string>>;
  tabs: { name: string; rows: number }[];
  tab: string | null;
  truncated: boolean;
  rows: ListRow[];
  people: number;
  adds: number;
  counts: Partial<Record<Fate, number>>;
  /** In an earlier list and still open here, but not in this one. */
  not_in: { lead_id: string; name: string; left: number }[];
  not_in_count: number;
};
export type ListDone = {
  file_id: string;
  people: number;
  added: number;
  changed: number;
  rupees: number;
};

export type Language = "en" | "hi" | "mr";
export type Ask = {
  can_send: boolean;
  how: "words" | "template" | null;
  text: string | null;
  language: Language;
  languages: Language[];
  amount: number;
  day: string | null;
  with_qr: boolean;
  /** Who the QR pays, and the mark of what was read: it goes back with Send. */
  upi?: string | null;
  payee?: string | null;
  mark?: string | null;
  needs_yes: boolean;
  why: string | null;
  words: string | null;
};
export type Step = "before" | "day" | "after3" | "after7";
export type MoneySettings = {
  revision: number;
  upi: string | null;
  payee: string | null;
  suggested_upi: string | null;
  company: string;
  ladder: boolean;
  steps: Step[];
  whatsapp: "ready" | "no_number" | "no_template";
  template: string | null;
  /** That message as a made-up customer reads it. */
  sample: string | null;
  can_set_upi: boolean;
  can_manage: boolean;
  /** The company's own Razorpay is connected; absent from an older server. */
  pay_link?: boolean;
};
export type How = "upi" | "cash" | "bank" | "other";

export class MoneyError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const BASE = "/v1/lead-desk/money";

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      ...init,
      headers: {
        accept: "application/json",
        ...(init.headers ?? {}),
        ...deskHeaders(),
      },
    });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new MoneyError("No internet. Try again.", 0);
  }
  if (!response.ok) {
    let detail = "That didn’t work. Try again.";
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === "string") detail = body.detail;
    } catch {
      // No words from the server: the plain ones stay.
    }
    throw new MoneyError(detail, response.status);
  }
  return (await response.json()) as T;
}

const send = <T>(method: string, path: string, body: object) =>
  call<T>(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
/** The same two for commission (commission/commission-client.ts). */
export { call as moneyCall, send as moneySend };
const at = (lead: string) => `/${encodeURIComponent(lead)}`;

/** One try's own mark: the same try sent twice is done once. */
export const newCommand = () => crypto.randomUUID();

export const readMoney = (signal?: AbortSignal) =>
  call<MoneyPageData>("", { signal });
export const readPerson = (lead: string, signal?: AbortSignal) =>
  call<PersonMoney>(at(lead), { signal });
export const readSold = (signal?: AbortSignal) =>
  call<{ leads: SoldLead[] }>("/sold", { signal });

export const addDue = (due: {
  command_id: string;
  lead_id?: string;
  name?: string;
  phone?: string;
  amount: number;
  due: string | null;
  what?: string | null;
  source?: "hand" | "sale";
}) => send<PersonMoney>("POST", "", due);
export const changeDue = (
  lead: string,
  due: string,
  next: {
    command_id: string;
    amount: number;
    due: string | null;
    what: string | null;
    /** The entry as it was read: a change by someone else meanwhile is said. */
    seen_amount: number;
    seen_due: string | null;
  },
) =>
  send<PersonMoney>("PUT", `${at(lead)}/dues/${encodeURIComponent(due)}`, next);
export const takeOff = (
  lead: string,
  due: string,
  command_id: string,
  back = false,
) =>
  send<PersonMoney>("POST", `${at(lead)}/dues/${encodeURIComponent(due)}/off`, {
    command_id,
    back,
  });
export const markPaid = (
  lead: string,
  pay: {
    command_id: string;
    amount: number | null;
    how: How;
    /** What was left as it was read: a payment by someone else meanwhile is said. */
    seen_left: number;
  },
) => send<PersonMoney>("POST", `${at(lead)}/paid`, pay);
export const undoPaid = (lead: string, pay: string, command_id: string) =>
  send<PersonMoney>(
    "POST",
    `${at(lead)}/paid/${encodeURIComponent(pay)}/undo`,
    { command_id },
  );
/** "Same ₹4,000?" answered. */
export const saidSame = (
  lead: string,
  pay: string,
  command_id: string,
  same: boolean,
) =>
  send<PersonMoney>(
    "POST",
    `${at(lead)}/paid/${encodeURIComponent(pay)}/same`,
    { command_id, same },
  );
export const promiseDay = (
  lead: string,
  command_id: string,
  day: string | null,
) => send<PersonMoney>("POST", `${at(lead)}/promise`, { command_id, day });

export const readAsk = (
  lead: string,
  language: Language | null,
  signal?: AbortSignal,
) =>
  call<Ask>(`${at(lead)}/remind${language ? `?language=${language}` : ""}`, {
    signal,
  });
export const remind = (
  lead: string,
  ask: {
    command_id: string;
    language: Language;
    agreed: boolean;
    qr: string | null;
    mark: string | null;
  },
) =>
  send<{ sent: boolean; problem: string | null; money: PersonMoney }>(
    "POST",
    `${at(lead)}/remind`,
    ask,
  );

/** They sent it from their own WhatsApp: their word, we never saw it. */
export const saidReminded = (lead: string, command_id: string) =>
  send<PersonMoney>("POST", `/${lead}/reminded`, { command_id });
export const readMoneySettings = (signal?: AbortSignal) =>
  call<MoneySettings>("/settings", { signal });
type NextSettings = {
  upi?: string | null;
  payee?: string | null;
  ladder?: boolean;
  steps?: Step[];
};
/** The lead settings share one version: when someone changed another part of
 *  them meanwhile, this goes on top; when it was this part, it is said. */
export async function saveMoneySettings(
  now: MoneySettings,
  next: NextSettings,
): Promise<MoneySettings> {
  const put = (expected_revision: number) =>
    send<MoneySettings>("PUT", "/settings", { expected_revision, ...next });
  try {
    return await put(now.revision);
  } catch (error) {
    if (!(error instanceof MoneyError) || error.status !== 409) throw error;
    const fresh = await readMoneySettings();
    // It stands already: saved the first time, and only the answer was lost.
    const stands = (Object.keys(next) as (keyof NextSettings)[]).every(
      (key) => JSON.stringify(fresh[key]) === JSON.stringify(next[key]),
    );
    if (stands) return fresh;
    const same =
      fresh.revision !== now.revision &&
      fresh.upi === now.upi &&
      fresh.payee === now.payee &&
      fresh.ladder === now.ladder &&
      fresh.steps.join() === now.steps.join();
    if (!same) throw error;
    return put(fresh.revision);
  }
}

/** Columns the person picked; an empty one says the list has none. */
export type Picks = Partial<
  Record<"name" | "phone" | "amount" | "due", string>
>;

function listQuery(file: File, tab: string | null, picks: Picks) {
  const query = new URLSearchParams({ file: file.name.slice(-200) || "list" });
  if (tab) query.set("tab", tab);
  for (const [name, header] of Object.entries(picks))
    query.set(`pick_${name}`, header);
  return query;
}
const bytes = { "content-type": "application/octet-stream" };

export const checkList = (file: File, tab: string | null, picks: Picks) =>
  call<ListCheck>(`/list/check?${listQuery(file, tab, picks)}`, {
    method: "POST",
    headers: bytes,
    body: file,
  });
export function takeList(
  file: File,
  tab: string | null,
  picks: Picks,
  digest: string,
  command_id: string,
  /** Rows a person said are new (`maybe_new`). */
  fresh: number[] = [],
) {
  const query = listQuery(file, tab, picks);
  query.set("digest", digest);
  query.set("command_id", command_id);
  for (const row of fresh) query.append("new", String(row));
  return call<ListDone>(`/list?${query}`, {
    method: "POST",
    headers: bytes,
    body: file,
  });
}
export const undoList = (file_id: string, command_id: string) =>
  send<ListDone>("POST", `/list/${encodeURIComponent(file_id)}/undo`, {
    command_id,
  });
