import {
  commandId,
  deskJson,
  deskRequest,
  type LeadPage,
  type LeadRow,
} from "../../../leads/leads-client";

export const OLDER_PATH = "/leads/older";
export const KEEP_FRESH_PATH = "/settings/keep-lists-fresh";
export const OLDER_CHANGED = "sx:older-changed";
export const AGE_BANDS = ["14-30", "30-60", "60-90", "90+"] as const;
export const DAYS = [14, 30, 60, 90] as const;
export type OlderDays = (typeof DAYS)[number];
export type OlderPreview = {
  older_after_days: OlderDays | null;
  open: number;
  by_days: Record<OlderDays, number>;
  can_edit: boolean;
};

export function readOlder(
  scope: "mine" | "team",
  filters: Record<string, string>,
  offset: number,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({ ...filters, scope, view: "older" });
  if (offset) query.set("offset", String(offset));
  return deskRequest<LeadPage>(`/leads?${query}`, { signal });
}

export function readOlderPreview(signal?: AbortSignal) {
  return deskRequest<OlderPreview>("/older-settings", { signal });
}

export function saveOlder(days: OlderDays | null) {
  return deskRequest<{ applied: boolean; run_id: string }>(
    "/older-settings",
    deskJson("PUT", {
      action: "set",
      request_id: commandId(),
      older_after_days: days,
    }),
  );
}

export function undoOlder(runId: string) {
  return deskRequest<{ applied: boolean }>(
    "/older-settings",
    deskJson("PUT", { action: "undo", request_id: commandId(), run_id: runId }),
  );
}

export function bringBack(
  lead: Pick<LeadRow, "lead_id" | "revision">,
  person?: string,
) {
  return deskRequest<{ scheduled: boolean }>(
    `/leads/${encodeURIComponent(lead.lead_id)}/bring-back`,
    deskJson("POST", {
      expected_revision: lead.revision,
      command_id: commandId(),
      person_id: person ?? null,
    }),
  );
}

export function needsCaller(
  row: Pick<LeadRow, "owner_person_id" | "owner_left">,
) {
  return !row.owner_person_id || row.owner_left === true;
}

export function touchAge(at: string, now = Date.now()) {
  const days = Math.max(0, Math.floor((now - Date.parse(at)) / 86_400_000));
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

export function olderChanged() {
  window.dispatchEvent(new Event(OLDER_CHANGED));
}
