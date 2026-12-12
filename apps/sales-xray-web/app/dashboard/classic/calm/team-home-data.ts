// Classic computer Home, frozen as v1.122.0 shipped it (b651c72). Shown only at
// 900 px and wider on the Classic layout; phones and New use ../ (sx-uiux gate rule:
// existing desktop stays unchanged; new desktop work goes behind New). 12 Dec 2026.
import {
  deskRequest,
  type LeadPage,
  type LeadRow,
} from "../../../leads/leads-client";
import { readRouting } from "../../../leads/routing-client";
import { readMetaPages } from "../../../settings/connected-apps-client";

export const FIRST_CALL_GOAL = 60;
export const TO_CALL_TODAY = "/leads?view=to_call&side=inbound&who=team";

export const arrival = (lead: LeadRow) => lead.received_at ?? lead.created_at;

export function waitingMinutes(lead: LeadRow, now: number) {
  return Math.max(0, Math.floor((now - Date.parse(arrival(lead))) / 60_000));
}

export async function readFirstCalls(
  newStep: string | null,
  signal: AbortSignal,
) {
  const queue = new URLSearchParams({
    scope: "team",
    side: "inbound",
    view: "to_call",
    fresh: "1",
  });
  const all = deskRequest<LeadPage>(`/leads?${queue}`, { signal });
  if (newStep) queue.set("step", newStep);
  else queue.set("stage", "new");
  queue.set("sort", "created");
  queue.set("order", "asc");
  const [first, today] = await Promise.all([
    deskRequest<LeadPage>(`/leads?${queue}`, { signal }),
    all,
  ]);
  const rows = first.leads.filter(
    (lead) => !lead.test_data && lead.attempts === 0 && lead.calls === 0,
  );
  const firstIds = new Set(rows.map((lead) => lead.lead_id));
  return {
    rows,
    more: first.next_offset != null,
    toCall: today.total,
    followUps: today.leads
      .flatMap((lead) => {
        const at = lead.next_action_at;
        return at && !lead.test_data && !firstIds.has(lead.lead_id)
          ? [{ lead, at }]
          : [];
      })
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
  };
}

export async function readLeadSetup(signal: AbortSignal) {
  const [pages, routing, tests] = await Promise.all([
    readMetaPages(signal),
    readRouting(signal),
    deskRequest<LeadPage>(
      "/leads?scope=team&side=inbound&test=only&source=meta",
      { signal },
    ),
  ]);
  const activePages = pages.filter((page) => page.active && !page.removed);
  return {
    connected: activePages.length > 0,
    forms: activePages.some(
      (page) => page.forms === "all" || page.forms.length > 0,
    ),
    routed: routing.rules.some(
      (rule) => rule.enabled && rule.give_to.length > 0,
    ),
    tested: tests.total > 0,
  };
}
