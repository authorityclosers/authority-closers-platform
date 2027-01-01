/**
 * What the pages about one person read, made up and kept in the browser:
 * notifications, sounds, privacy, AI apps, leave and analysis time. `?rights=
 * seller` answers as a seller's (nothing for the team), `&unread=1` leaves
 * every read to fail.
 */
import { SX_EVENTS } from "../../sounds/library";

const MINUTE = 60_000;
const ago = (minutes: number) =>
  new Date(Date.now() - minutes * MINUTE).toISOString();
const DAY = 24 * 60;

function pages(seller: boolean): Record<string, unknown> {
  return {
    "/v1/lead-desk/notifications": {
      new_enquiry: true,
      chats: true,
      follow_up_due: true,
      missed_follow_up: true,
      payments: true,
      hold_payments: false,
      hide_amounts: false,
      team_alerts: !seller,
      due_lead_minutes: 15,
      quiet: true,
      working_hours: "10:30–7:00, Mon–Sat",
      manager: !seller,
      phones: 1,
    },
    "/v1/lead-desk/sounds": {
      events: SX_EVENTS.map((event) => {
        const mine = event.id === "sx.report_ready" ? "warm-v1.success" : null;
        return {
          id: event.id,
          team: event.default,
          mine,
          plays: mine ?? event.default,
        };
      }),
      sellers_pick: true,
      manager: !seller,
      own_picks: 2,
    },
    "/v1/telemetry/preferences": {
      notice: {
        version: "sample",
        paragraphs: [
          "Sales X-Ray records how its app is used: which screens and report sections you open, your taps and how fast the app responds.",
          "It never records what is said on a call, a lead's name or a phone number.",
        ],
      },
      collecting: true,
      sandbox: false,
      you: { enabled: true, changed_at: null },
      workspace: { enabled: true, changed_at: null, can_change: !seller },
    },
    "/v1/sales-xray/call-ai/auto-analysis": {
      schema: "sales-xray-auto-analysis/1",
      state: "on",
      can_start: true,
      since: ago(20 * DAY),
      ai_level: "full",
      notice: {
        version: "sample",
        language: "en",
        title: "Analyse my calls automatically",
        text: "Each call you record is analysed as it arrives.",
        policy_sha256: "0".repeat(64),
      },
    },
    "/v1/me/connected-apps": {
      apps: [
        {
          id: "00000000-0000-4000-8000-0000000000c1",
          app: "ChatGPT",
          client_id: "sxc_sample_chatgpt",
          scopes: ["calls:read", "reports:read", "leads:read", "leads:write"],
          granted_by_person_id: "00000000-0000-4000-8000-0000000000b1",
          created_at: ago(3 * DAY),
          last_used_at: ago(25),
          revoked_at: null,
          tenant_id: "00000000-0000-4000-8000-000000000004",
          verified: false,
          maker: null,
        },
      ],
    },
    "/v1/me/connected-apps/plan": {
      tier: "organisation",
      label: "Organisation",
      includes: [
        {
          key: "connector_read",
          label: "Ask ChatGPT and Claude about your calls and leads",
          included: true,
          comes_with: null,
        },
        {
          key: "connector_writes",
          label: "Let ChatGPT and Claude add leads, notes and tasks",
          included: true,
          comes_with: null,
        },
      ],
    },
    "/v1/lead-desk/ai-changes": {
      changes: [
        {
          change_id: "c1",
          action: "note",
          lead_id: "l1",
          lead_name: "Neha Kapoor",
          via: "ChatGPT",
          at: ago(50),
          status: "applied",
          can_undo: true,
        },
        {
          change_id: "c2",
          action: "task",
          lead_id: "l2",
          lead_name: "Rohit Sample",
          via: "ChatGPT",
          at: ago(2 * DAY),
          status: "undone",
          can_undo: false,
        },
      ],
    },
    "/v1/lead-desk/ai-writes": {
      revision: 1,
      paused: false,
      note: true,
      task: true,
      outcome: true,
      update: false,
      can_change: !seller,
    },
    "/v1/lead-desk/availability/me": {
      person_id: "00000000-0000-4000-8000-0000000000b1",
      name: "Asha Fictional",
      revision: 1,
      status: "on_leave",
      state: "scheduled",
      starts_on: "2027-01-14",
      ends_on: "2027-01-16",
      reason: "Family wedding",
      assigned_leads: 12,
      today: "2026-12-26",
      can_edit: true,
    },
    ...(seller
      ? {}
      : {
          "/v1/me/analysis-time/team": {
            allowance: {},
            people: [
              { person_id: "p1", name: "Asha Fictional", used_seconds: 15_120 },
              { person_id: "p2", name: "Rohan Sample", used_seconds: 4_320 },
              { person_id: "p3", name: "Meera Example", used_seconds: 0 },
            ],
          },
        }),
  };
}

export function ownPagesFixture(): boolean {
  if (typeof window === "undefined") return false;
  const query = new URLSearchParams(window.location.search);
  if (query.get("unread")) return false;
  const answers = pages(query.get("rights") === "seller");
  const next = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const path = url.replace(/^https?:\/\/[^/]+/, "").split("?")[0]!;
    const known = answers[path];
    if (known === undefined) return next(input, init);
    // A switch turned on the page stays turned until it is opened again.
    if (init?.method === "PUT" && typeof init.body === "string")
      answers[path] = { ...(known as object), ...JSON.parse(init.body) };
    return Response.json(answers[path]);
  };
  return true;
}
