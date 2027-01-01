/**
 * The signed-in person's companies (/v1/me/companies): which are tests, and
 * the ones they deleted that can still come back. The workspace list itself
 * keeps its own route; this only says more about each.
 */

import { useSyncExternalStore } from "react";

export type MyCompany = Readonly<{
  id: string;
  name: string;
  role: string;
  test: boolean;
  /** "Clear all tests" takes it: theirs, made as a test, and nobody and
   *  nothing real in it. Every other one goes by its name. */
  clears: boolean;
  /** Test leads in it that may be real people: asked about when the company
   *  is no test any more. */
  people?: number;
}>;
export type ClosedCompany = Readonly<{
  id: string;
  name: string;
  test: boolean;
  closed_at: string;
  until: string;
  by: string;
  /** "tests": cleared away with all tests. */
  via: string;
}>;
export type MyCompanies = Readonly<{
  companies: readonly MyCompany[];
  closed: readonly ClosedCompany[];
}>;
export type WhatGoes = Readonly<{
  id: string;
  name: string;
  test: boolean;
  people: number;
  leads: number;
  recordings: number;
  connections: number;
  paid_seats: number;
  plan_renews: boolean;
  other_owners: readonly string[];
  days_back: number;
  fresh_sign_in: boolean;
  fresh_minutes: number;
}>;

export class CompaniesError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = "CompaniesError";
  }
}

const BASE = "/v1/me/companies";
const NO_ANSWER = "Check your connection and try again.";

/** Who asks, and for which company. After a change of company in another tab
 *  the server saves nothing here (lead_desk/sender.py). */
export type Sender = Readonly<{ personId: string; tenantId: string }>;
/** As sync/write-queue.ts sends it; that file is too big for this screen. */
const SENDER_HEADER = "x-lead-desk-sender";
const ELSEWHERE = "You’re in another company now. Open this page again.";

export async function send<T>(
  path: string,
  method: "GET" | "PUT" | "POST" = "GET",
  body?: unknown,
  signal?: AbortSignal,
  sender?: Sender | null,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal,
      headers: {
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(sender
          ? { [SENDER_HEADER]: `${sender.personId}:${sender.tenantId}` }
          : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new CompaniesError(NO_ANSWER, 0);
  }
  const said = (await response.json().catch(() => null)) as {
    detail?: unknown;
  } | null;
  if (!response.ok) {
    const detail = said?.detail;
    const told =
      detail && typeof detail === "object"
        ? (detail as { code?: unknown; message?: unknown })
        : null;
    throw new CompaniesError(
      typeof told?.message === "string"
        ? told.message
        : response.status === 425
          ? ELSEWHERE
          : response.status < 500 && typeof detail === "string"
            ? detail
            : "Try again in a moment.",
      response.status,
      typeof told?.code === "string" ? told.code : null,
    );
  }
  if (!said) throw new CompaniesError(NO_ANSWER, 0);
  return said as T;
}

/* ---------- Which companies are tests, for every place that names one ---------- */

const KEPT = "sx-test-companies";
const EMPTY: ReadonlySet<string> = new Set();
let tests: ReadonlySet<string> | null = null;
const listeners = new Set<() => void>();

function keptTests(): ReadonlySet<string> {
  if (tests) return tests;
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(KEPT) ?? "[]");
    tests = new Set(
      Array.isArray(kept)
        ? kept.filter((id): id is string => typeof id === "string")
        : [],
    );
  } catch {
    tests = EMPTY;
  }
  return tests;
}

function heard(found: MyCompanies): MyCompanies {
  const now = found.companies.filter((each) => each.test).map(({ id }) => id);
  const before = keptTests();
  if (now.length !== before.size || now.some((id) => !before.has(id))) {
    tests = new Set(now);
    try {
      window.localStorage.setItem(KEPT, JSON.stringify(now));
    } catch {
      // Read again on the next visit.
    }
    for (const tell of listeners) tell();
  }
  return found;
}

/** One read for each load of the app, when the page is quiet. */
let read: Promise<unknown> | null = null;
let soon: ReturnType<typeof setTimeout> | null = null;
const readOnce = () => (read ??= readMyCompanies().catch(() => null));
function askSoon() {
  if (read || soon) return;
  soon = setTimeout(() => {
    soon = null;
    void readOnce();
  }, 1_500);
}
function notSoon() {
  if (soon) clearTimeout(soon);
  soon = null;
}

const watch = (tell: () => void) => {
  listeners.add(tell);
  return () => {
    listeners.delete(tell);
    // Nobody shows a company any more: nothing to ask for.
    if (!listeners.size) notSoon();
  };
};

/** The ids of this person's test companies; kept on the device, so the mark is
 *  there with the name and nothing moves when the answer comes. */
export function useTestCompanies(on = true): ReadonlySet<string> {
  const found = useSyncExternalStore(watch, keptTests, () => EMPTY);
  if (on && typeof window !== "undefined") askSoon();
  return found;
}

/** Known on this device, or after one read. */
export async function isTestCompany(id: string): Promise<boolean> {
  if (keptTests().has(id)) return true;
  await readOnce();
  return keptTests().has(id);
}

export const forgetTestsForTest = () => {
  tests = null;
  read = null;
  notSoon();
};

/* ---------- Reading and changing ---------- */

/** The last day a deleted company can come back. */
export const lastDay = (at: string) =>
  new Date(at).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

export const readMyCompanies = (signal?: AbortSignal) =>
  send<MyCompanies>(BASE, "GET", undefined, signal).then(heard);
export const readWhatGoes = (id: string, signal?: AbortSignal) =>
  send<WhatGoes>(`${BASE}/${id}/closing`, "GET", undefined, signal);
export const deleteCompany = (id: string, confirm: string) =>
  send<MyCompanies & { until: string }>(`${BASE}/${id}/close`, "POST", {
    confirm,
  }).then((found) => {
    heard(found);
    return found;
  });
export const takeBackCompany = (id: string) =>
  send<MyCompanies>(`${BASE}/${id}/return`, "POST", {}).then(heard);
/** `peopleReal`: the test leads in it that may be people are real leads now. */
export const markTestCompany = (
  id: string,
  test: boolean,
  peopleReal = false,
) =>
  send<MyCompanies>(`${BASE}/${id}/test`, "PUT", {
    test,
    ...(peopleReal ? { people_real: true } : {}),
  }).then(heard);
export const clearTestCompanies = () =>
  send<MyCompanies>(`${BASE}/clear-tests`, "POST", {}).then(heard);

/* ---------- The test leads of the open company ---------- */

export type TestLead = Readonly<{
  id: string;
  name: string;
  stage: string;
  created_at: string;
}>;
export type TestLeads = Readonly<{
  company_is_test: boolean;
  total: number;
  /** The ones nobody made up here: they may be real people. */
  others?: number;
  /** Those, by the way they came. */
  kinds?: readonly Readonly<{ source: string; label: string; count: number }>[];
  leads: readonly TestLead[];
  /** Cleared ones that can come back. */
  cleared: number;
}>;

const TESTS = "/v1/lead-desk/tests";
const command = () => ({ command_id: crypto.randomUUID() });

export const readTestLeads = (signal?: AbortSignal) =>
  send<TestLeads>(TESTS, "GET", undefined, signal);
export const makeTestLeads = (sender: Sender | null) =>
  send<TestLeads>(`${TESTS}/leads`, "POST", command(), undefined, sender);
/** The made-up ones go. The `others` go too, once their number is given back. */
export const clearTestLeads = (sender: Sender | null, others?: number) =>
  send<TestLeads>(
    `${TESTS}/clear`,
    "POST",
    { ...command(), ...(others === undefined ? {} : { others }) },
    undefined,
    sender,
  );
export const bringTestLeadsBack = (sender: Sender | null) =>
  send<TestLeads>(`${TESTS}/back`, "POST", command(), undefined, sender);
export const markTestLead = (
  id: string,
  test: boolean,
  sender: Sender | null,
) =>
  send<{ test: boolean }>(
    `${TESTS}/leads/${id}`,
    "PUT",
    { ...command(), test },
    undefined,
    sender,
  );
