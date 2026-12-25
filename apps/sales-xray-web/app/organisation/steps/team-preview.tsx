"use client";

/**
 * The Team screens with invented people, for looking at them while they are
 * made. Nothing leaves this browser. `?with=forty|twelve|seven|six|alone|calm`, `&as=member`,
 * `&server=old`, `&two`, `&admins`, `&long`.
 */
import { useCallback, useEffect, useState } from "react";

import { dayAfter } from "./people";
import { WorkspaceAccessContext } from "../../workspace-access";
import { TEAM_PATH } from "./address";
import { TeamSteps } from "./team-steps";

const TENANT = "00000000-0000-4000-8000-0000000000ff";
const SESSION = "00000000-0000-4000-8000-0000000000fe";
const idOf = (n: number) =>
  `00000000-0000-4000-8000-${String(n + 1).padStart(12, "0")}`;
const COMPANY = "Nandadeep Solar";

type Made = {
  name: string;
  role: string;
  calls: number;
  late: number;
  won: number;
  target: number;
};
const FIVE: Made[] = [
  { name: "Vikram Rane", role: "owner", calls: 0, late: 0, won: 0, target: 0 },
  {
    name: "Neha Kulkarni",
    role: "manager",
    calls: 14,
    late: 2,
    won: 640_000,
    target: 800_000,
  },
  {
    name: "Rohit Pawar",
    role: "member",
    calls: 11,
    late: 14,
    won: 480_000,
    target: 600_000,
  },
  {
    name: "Sneha Patil",
    role: "member",
    calls: 0,
    late: 3,
    won: 150_000,
    target: 500_000,
  },
  {
    name: "Imran Shaikh",
    role: "member",
    calls: 9,
    late: 5,
    won: 320_000,
    target: 600_000,
  },
];
const FIRST = [
  "Aarti",
  "Kiran",
  "Meera",
  "Nikhil",
  "Pooja",
  "Sagar",
  "Tanvi",
  "Omkar",
  "Farah",
  "Ganesh",
];
const LAST = ["Joshi", "Desai", "Iyer", "Khan"];
const LONG_NAMES = [
  "Venkatanarasimharajuvaripeta Subramaniam Chandrasekharan",
  "Balasubrahmanyeshwari Lakshminarasimhan Krishnamoorthy",
  "Dr. Annapoorneshwari Devi Ramachandran Pillai (Pune East)",
];
const LONG_COMPANY =
  "Shree Venkateshwara Renewable Energy Systems and Engineering Services Private Limited";

function made(which: string | null): Made[] {
  if (which === "alone") return FIVE.slice(0, 1);
  if (which === "calm")
    return FIVE.map((person) =>
      person.role === "owner"
        ? person
        : { ...person, calls: 9 + person.late, late: 1 },
    );
  const more = { forty: 35, twelve: 9, seven: 3, six: 2 }[which ?? ""];
  if (!more) return FIVE;
  return [
    ...FIVE,
    ...LAST.flatMap((last, a) =>
      FIRST.map((first, b) => ({
        name: `${first} ${last}`,
        role: more > 9 && a === 0 && b < 3 ? "manager" : "member",
        calls: (a * 7 + b * 5) % 23,
        late: (a * 5 + b * 3) % 16,
        won: ((a * 3 + b * 7) % 9) * 60_000,
        target: 400_000,
      })),
    ).slice(0, more),
  ];
}

const side = (calls = 0, late = 0) => ({
  attempted: calls,
  connected: Math.round(calls * 0.6),
  talk_seconds: calls * 90,
  leads_attempted: calls,
  reached: 0,
  interested: 0,
  meetings: 0,
  won: 0,
  worked_interested: 0,
  backlog: 0,
  eligible: 0,
  first_call_minutes: null,
  late,
  missed_calls: 0,
  not_called_back: 0,
});

function install(options: URLSearchParams) {
  const people = [...made(options.get("with"))];
  if (options.has("two")) people[1] = { ...people[1], role: "owner" };
  if (options.has("admins"))
    for (const n of [1, 2]) people[n] = { ...people[n], role: "admin" };
  if (options.has("long"))
    people.forEach((person, n) => {
      people[n] = {
        ...person,
        name: LONG_NAMES[n % LONG_NAMES.length],
      };
    });
  const old = options.get("server") === "old";
  const full = options.has("full");
  const now = new Date();
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
  }).format(now);
  const ago = (days: number) =>
    new Date(now.getTime() - days * 86_400_000).toISOString();
  const away = options.has("away") ? 2 : -1;
  const owners = () =>
    people.filter((person) => person.role === "owner").length;
  const member = (person: Made, n: number) => ({
    person_id: idOf(n),
    invite_id: null,
    name: person.name,
    email: `${person.name.toLowerCase().replace(" ", ".")}@example.com`,
    role: person.role,
    status: "active",
    joined_at: ago(200),
    last_active_at: ago(0),
    minutes_used_30d: 10,
    calls_30d: 40,
  });
  let hours = {
    days: [0, 1, 2, 3, 4, 5],
    start: "10:00",
    end: "19:00",
    pause_leads: true,
    inside: true,
    next_start: null,
    breaks: [{ start: "13:30", end: "14:00" }],
    days_off: [] as string[],
  };
  const rep = (person: Made, n: number) => ({
    person_id: idOf(n),
    name: person.name,
    role: person.role,
    revision: 1,
    available: person.role === "member" && n !== away,
    taking_leads: person.role === "member",
    on_leave: n === away,
    max_open: 40,
    languages: [],
    areas: [],
    interests: [],
    open_leads: 60 + n * 9,
    due_now: person.late,
    calls_today: person.calls,
    connected_today: 0,
  });
  const leave = (person: Made, n: number) => ({
    person_id: idOf(n),
    name: person.name,
    revision: 0,
    status: n === away ? "on_leave" : "available",
    state: n === away ? "on_leave" : "available",
    starts_on: n === away ? today : null,
    ends_on: n === away ? dayAfter(today, 2) : null,
    reason: null,
    assigned_leads: 60,
    today,
    can_edit: true,
  });
  const sellers = () => people.map((person, n) => ({ person, n }));
  const answer = (
    path: string,
    method: string,
    body: Record<string, unknown>,
  ) => {
    if (path === "/v1/organisation/members")
      return {
        members: [
          ...people.map(member),
          ...(people.length > 1
            ? [
                {
                  ...member({ ...people[0], name: "", role: "member" }, 90),
                  person_id: null,
                  invite_id: idOf(90),
                  name: null,
                  email: "asha.more@example.com",
                  status: "invited",
                  last_active_at: null,
                },
              ]
            : []),
        ],
      };
    if (path === "/v1/organisation/members/expired-invites")
      return { invites: [] };
    if (path === "/v1/organisation/seats")
      return {
        paid_seats: full ? people.length : people.length + 3,
        complimentary_seats: 0,
        total_seats: full ? people.length : people.length + 3,
        active_members: people.length,
        pending_invites: full ? 0 : 1,
        seats_available: full ? 0 : 2,
        can_buy: true,
        exempt: false,
      };
    if (path === "/v1/organisation/members/left" && !old)
      return {
        people:
          people.length > 1
            ? [
                {
                  person_id: idOf(80),
                  name: "Tejas Shinde",
                  email: "tejas.shinde@example.com",
                  role: "member",
                  left_at: ago(72),
                  leads: 38,
                  calls: 412,
                },
              ]
            : [],
      };
    if (path.endsWith("/leaving") && !old)
      return {
        person_id: idOf(2),
        name: "Rohit Pawar",
        open_leads: 142,
        expect_call_this_week: 9,
        api_keys: 0,
        connected_apps: 2,
      };
    if (path === "/v1/organisation/owners" && !old) {
      if (method === "POST") {
        const at = people.findIndex((_, n) => idOf(n) === body.person_id);
        people[at] = { ...people[at], role: "owner" };
        return {
          person_id: body.person_id,
          name: people[at].name,
          owner_count: owners(),
        };
      }
      return {
        owners: people.flatMap((person, n) =>
          person.role === "owner"
            ? [
                {
                  person_id: idOf(n),
                  name: person.name,
                  you: n === 0 && !options.has("as"),
                  since: ago(n ? 0 : 640),
                  closing: false,
                },
              ]
            : [],
        ),
        can_add: !options.has("as"),
        can_step_down: owners() > 1 && !options.has("as"),
        why_not: options.has("as")
          ? "not_owner"
          : owners() > 1
            ? null
            : "only_owner",
      };
    }
    if (path === "/v1/organisation/settings")
      return {
        tenant_id: TENANT,
        name: COMPANY,
        legal_name: "",
        gstin: "",
        address: "",
        industry: "",
        team_size: "",
        website: "",
        city: "Pune",
        logo_url: null,
      };
    if (path.startsWith("/v1/lead-desk/performance/sellers"))
      return {
        days: 1,
        start: today,
        end: today,
        team: true,
        sellers: sellers()
          .filter(({ person }) => person.role !== "owner")
          .map(({ person, n }) => ({
            person_id: idOf(n),
            name: person.name,
            inbound: side(person.calls, person.late),
            cold: side(),
            breaks: [],
            unplanned_break_minutes: 0,
            first_call_at: null,
            last_call_at: person.calls ? now.toISOString() : null,
            tasks_late: 0,
            missing_recordings: 0,
          })),
        inbound: side(),
        cold: side(),
        missing_recordings: 0,
      };
    if (path === "/v1/lead-desk/targets/team")
      return {
        sellers: sellers()
          .filter(({ person }) => person.role === "member")
          .map(({ person, n }) => ({
            person_id: idOf(n),
            targets: [{ metric: "calls", period: "day", value: 20 }],
            progress: [
              {
                metric: "calls",
                period: "day",
                target: 20,
                done: person.calls,
                behind: false,
              },
            ],
          })),
      };
    if (path === "/v1/lead-desk/team")
      return {
        reps: people.map(rep),
        settings: { revision: 1, work_hours: hours },
        by_stage: {},
        by_source: {},
      };
    if (path === "/v1/lead-desk/work-hours") {
      hours = { ...hours, ...(body as typeof hours) };
      return {
        reps: people.map(rep),
        settings: { revision: 2, work_hours: hours },
      };
    }
    if (path === "/v1/lead-desk/availability")
      return { people: people.map(leave) };
    if (path === "/v1/lead-desk/availability/me") return leave(people[0], 0);
    if (path === "/v1/lead-desk/routing-rules")
      return {
        schema: "1",
        revision: 1,
        can_edit: true,
        value_answer: null,
        rules: options.has("shares")
          ? [
              {
                id: "split",
                name: "Split",
                enabled: true,
                when: [],
                give_to: [idOf(2), idOf(3), idOf(4)],
                shares: [40, 30, 30],
              },
            ]
          : [],
        sources: {},
        people: sellers()
          .filter(({ person }) => person.role === "member")
          .map(({ person, n }) => ({
            person_id: idOf(n),
            name: person.name,
            role: "member",
            available: n !== away,
            on_leave: n === away,
          })),
        questions: [],
      };
    if (path.startsWith("/v1/lead-desk/revenue/targets"))
      return {
        month: today.slice(0, 7),
        currency: "INR",
        organisation: 2_500_000,
        sellers: sellers()
          .filter(({ person }) => person.target)
          .map(({ person, n }) => ({
            person_id: idOf(n),
            name: person.name,
            own: person.target,
            split: null,
          })),
        sellers_set_own: false,
        typical_deal: 165_000,
        revision: 1,
        can_manage: true,
      };
    if (path.startsWith("/v1/lead-desk/revenue"))
      return {
        scope: "team",
        month: today.slice(0, 7),
        currency: "INR",
        month_gone: 0.8,
        target: 2_500_000,
        target_source: "organisation",
        won: people.reduce((sum, person) => sum + person.won, 0),
        deals: 9,
        amount_not_set: 0,
        needs: null,
        sellers: sellers()
          .filter(({ person }) => person.target)
          .map(({ person, n }) => ({
            person_id: idOf(n),
            name: person.name,
            won: person.won,
            deals: Math.round(person.won / 150_000),
            target: person.target,
            amount_not_set: 0,
          })),
      };
    if (path === "/v1/lead-desk/company-profile")
      return {
        company: COMPANY,
        next: "ready",
        steps: ["sells", "usual_sale", "path"],
        answers: {
          sells: { state: "typed", trade: "solar", words: null },
          closest: null,
          usual_sale: {
            state: "typed",
            low: 165_000,
            high: null,
            count: "once",
          },
        },
        trade: {
          id: "solar",
          tile: "Solar",
          name: "Solar",
          scene: "solar",
          branch: null,
        },
        sale: { ask: "", counts: ["once"], unit: null },
        path: {
          state: "used",
          choices: [],
          why: null,
          version: 1,
          good_call: "meeting",
          stages: ["new", "called", "meeting", "price", "follow", "won"].map(
            (key) => ({
              key,
              label: key,
              usual: key,
              kind: "open",
              meaning: "",
              good_call: key === "meeting",
              can_be_good_call: true,
              can_remove: true,
            }),
          ),
          removed: [],
          mine: null,
        },
      };
    if (path === "/v1/lead-desk/owner-alerts")
      return {
        first_call: false,
        missed_call: false,
        no_follow_up: false,
        seller_idle: false,
        first_call_minutes: 5,
        first_call_by_target: false,
        work_hours: true,
        summary_days: [],
        phones: 1,
      };
    return null;
  };
  const original = window.fetch;
  window.fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      window.location.origin,
    );
    if (!url.pathname.startsWith("/v1/")) return original(input, init);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const said =
      method(init) === "GET" ||
      url.pathname.endsWith("/owners") ||
      url.pathname.endsWith("/work-hours")
        ? answer(url.pathname + url.search, method(init), body)
        : {};
    return new Response(
      JSON.stringify(said ?? { detail: "Not in this preview.", code: "none" }),
      {
        status: said ? 200 : 404,
        headers: { "Content-Type": "application/json" },
      },
    );
  };
  return () => {
    window.fetch = original;
  };
}
const method = (init?: RequestInit) => init?.method ?? "GET";

export function TeamPreview() {
  const [query, setQuery] = useState<URLSearchParams | null>(null);
  useEffect(() => {
    const options = new URLSearchParams(window.location.search);
    options.delete("do");
    options.delete("who");
    options.delete("tab");
    const clean = install(options);
    queueMicrotask(() => setQuery(options));
    return clean;
  }, []);
  const extra = query?.toString() ?? "";
  const at = useCallback(
    (href: string) => {
      if (!href.startsWith(TEAM_PATH)) return href;
      const [, own = ""] = href.split("?");
      return `/review-fixture/team?${[own, extra].filter(Boolean).join("&")}`;
    },
    [extra],
  );
  if (!query) return null;
  const role = query.get("as") ?? "owner";
  return (
    <WorkspaceAccessContext.Provider
      value={{
        status: "ready",
        retry: () => undefined,
        authenticated: true,
        context: {
          personId: idOf(
            role === "owner"
              ? 0
              : role === "manager"
                ? 1
                : role === "admin"
                  ? 2
                  : 4,
          ),
          sessionId: SESSION,
          tenantId: TENANT,
        },
        workspaces: [
          {
            tenant_id: TENANT,
            kind: "organisation",
            name: query.has("long") ? LONG_COMPANY : COMPANY,
            role: role as "owner",
            sales_xray_enabled: true,
          },
        ],
      }}
    >
      <TeamSteps at={at} />
    </WorkspaceAccessContext.Provider>
  );
}
