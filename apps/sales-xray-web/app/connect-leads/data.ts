import type { Plan } from "./plan";
import { metaRequest } from "../organisation/setup/meta-client";

export const root = "/connect-leads";
export type Step =
  | "source"
  | "page"
  | "plan"
  | "forms"
  | "review"
  | "done"
  | "manage";
export const stepHref = (step: Step) =>
  step === "source" ? root : `${root}/meta/${step}`;

export type Page = {
  page_id: string;
  name: string;
  active: boolean;
  picture?: string | null;
  picked_by: string | null;
  picked_by_you?: boolean;
  picked_at: string | null;
  forms: string[] | "all";
  form_count: number | null;
  forms_sending: number;
  last_lead_at: string | null;
  leads_7: number;
  problem: string | null;
  routing?: Plan | null;
  paused_forms?: string[];
  paused?: boolean;
};
export type Catalogue = { configured: boolean; hidden: number; pages: Page[] };
export type Form = {
  id: string;
  name: string;
  status: string;
  created_time: string | null;
  last_lead_at: string | null;
  leads_7: number;
  leads_30: number;
  ad_leads_30: number;
  group: "suggested" | "other" | "old";
  reason: string | null;
  possible_copy_of?: string | null;
  suggested?: boolean;
  confidence?: number | null;
  rank?: number | null;
  explanation?: string | null;
  explanation_pending?: boolean;
  questions: { key: string; label: string; type: string }[];
};
export type Draft = {
  page: string;
  forms?: string[];
  completed?: boolean;
  formScope?: "all" | "picked";
  testForm?: string;
  plan?: Plan;
};

export function readDraft(key: string): Draft | null {
  try {
    const draft = JSON.parse(
      localStorage.getItem(key) ?? "null",
    ) as Draft | null;
    return draft &&
      typeof draft.page === "string" &&
      /^\d+$/.test(draft.page) &&
      (draft.forms === undefined ||
        (Array.isArray(draft.forms) &&
          draft.forms.every((id) => typeof id === "string")))
      ? draft
      : null;
  } catch {
    return null;
  }
}

export function saveDraft(key: string, draft: Draft) {
  try {
    localStorage.setItem(key, JSON.stringify(draft));
  } catch {
    // Drafts survive in memory if the browser refuses local storage.
  }
}

export const pages = (signal?: AbortSignal) =>
  metaRequest<Catalogue>("/wizard/pages", undefined, signal);
export const formsFor = (id: string, signal?: AbortSignal, refresh = false) =>
  metaRequest<Form[]>(
    `/wizard/pages/${encodeURIComponent(id)}/forms${refresh ? "?refresh=true" : ""}`,
    {},
    signal,
  );
export const connect = (id: string, forms: string[] | "all", routing?: Plan) =>
  metaRequest(`/pages/${encodeURIComponent(id)}`, {
    forms,
    wizard: true,
    routing,
  });

export function initialForms(page: Page, forms: Form[]) {
  const existing = page.forms;
  const picked = forms.filter(
    (form) =>
      form.status === "ACTIVE" &&
      !page.paused_forms?.includes(form.id) &&
      (page.active
        ? existing === "all" || existing.includes(form.id)
        : form.group === "suggested"),
  );
  return picked.map((form) => form.id);
}

export function dateText(value: string | null, includeTime = false) {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    ...(includeTime && { hour: "numeric", minute: "2-digit" }),
  }).format(date);
}

export function compactDate(value: string | null) {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    ...(date.getFullYear() !== new Date().getFullYear() && { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function connectedBy(page: Page) {
  return page.picked_by_you
    ? page.picked_by
      ? `you (${page.picked_by})`
      : "you"
    : page.picked_by;
}

export function recent(value: string | null, now = Date.now()) {
  if (!value) return "No lead yet";
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "No lead yet";
  const minutes = Math.max(0, Math.floor((now - timestamp) / 60000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  if (minutes < 10080) return `${Math.floor(minutes / 1440)} days ago`;
  return dateText(value) ?? "No lead yet";
}

export function amount(count: number, word: string) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}
