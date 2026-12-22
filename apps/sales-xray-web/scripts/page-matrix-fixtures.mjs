// Fictional API answers for the Sales Xray page matrix (AUT-1663).
// Every name, email and number here is invented; nothing comes from a real
// account. A read the stub does not know answers 404, like a server that does
// not have that route yet: pages must show an honest state, never crash.

// manager, viewer and finance: the calm desktop's role gates (BUILD-PLAN S0, IA §1.2).
export const ROLES = [
  "guest",
  "member",
  "admin",
  "owner",
  "personal",
  "manager",
  "viewer",
  "finance",
];

const TENANT = "22222222-2222-4222-8222-222222222222";
const PERSONAL = "33333333-3333-4333-8333-333333333333";
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const CALL_ID = uuid(500);
export const PROSPECT_ID = uuid(900);

const PEOPLE = [
  [1, "Asha Menon", "asha@brightline.example.in", "owner"],
  [2, "Rahul Verma", "rahul@brightline.example.in", "admin"],
  [3, "Neha Kulkarni", "neha@brightline.example.in", "member"],
  [4, "Vikram Shah", "vikram@brightline.example.in", "member"],
  [5, "Quinn Fixture", "qa-quinn@example.test", "member"],
  [6, "Farah Qureshi", "farah@brightline.example.in", "manager"],
  [7, "Gopal Iyer", "gopal@brightline.example.in", "viewer"],
  [8, "Hema Desai", "hema@brightline.example.in", "finance"],
];
// The viewer for each signed-in role.
const VIEWER = {
  owner: 1,
  admin: 2,
  member: 3,
  personal: 1,
  manager: 6,
  viewer: 7,
  finance: 8,
};
// Who reads the team's calls (team.view): owners, admins, managers and viewers.
const TEAM_ROLES = new Set(["owner", "admin", "manager", "viewer"]);

// [owner, days ago, seconds, state, name]
const CALLS = [
  [1, 0, 1520, "completed", "Discovery · Amit, Pixel Digital"],
  [2, 0, 940, "processing", null],
  [3, 1, 2210, "completed", "Follow-up · Kavita, Urban Nest"],
  [1, 2, 1835, "completed", "समीर जोशी · Pune follow-up"],
  [4, 3, 610, "failed", null],
  [3, 6, 1980, "completed", null],
  [1, 9, 2405, "completed", "Closing · Meera, Bloom Studio"],
];

const IST = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" });

/**
 * Revenue leakage for the fixture company (/reports/leakage): two reasons with an
 * amount, one still counting, one lead that waits now. Every amount is leads a
 * month x the gap in 100 x what a sale is worth, as the server gives it.
 */
function leakageReport(now, canManage) {
  const day = (ago) => IST.format(new Date(now - ago * 86_400_000));
  const value = 45_000;
  const reason = (key, category, part) => {
    const gap = part.compared.rate - part.affected.rate;
    const amount = part.shown
      ? Math.round((part.per_month * gap * value) / 100)
      : null;
    return {
      key,
      category,
      state: part.shown ? "shown" : "few_leads",
      amount,
      more_sales: amount === null ? null : (part.per_month * gap) / 100,
      leads: part.affected.leads,
      counted: part.affected.leads,
      per_month: part.per_month,
      open: 0,
      affected: { ...part.affected, open: 0 },
      compared: { ...part.compared, open: 0 },
      gap,
      value,
      checks: [
        {
          key: "affected",
          ok: part.shown,
          have: part.affected.leads,
          need: 30,
        },
        { key: "compared", ok: true, have: part.compared.leads, need: 30 },
        { key: "results", ok: true, have: 330, need: 60 },
        { key: "gap", ok: true, have: null, need: null },
        { key: "value", ok: true, have: null, need: null },
      ],
      figure: part.figure,
      figure_kind: part.figure === null ? null : "minutes",
      target: part.figure === null ? null : 60,
      bands: [],
      people: [
        {
          person_id: uuid(3),
          leads: part.affected.leads,
          amount,
          figure: part.figure,
        },
      ],
    };
  };
  const reasons = [
    reason("late_first_call", "process", {
      shown: true,
      per_month: 50,
      affected: { leads: 150, paid: 9, rate: 6 },
      compared: { leads: 200, paid: 30, rate: 15 },
      figure: 330,
    }),
    reason("payment_options", "business", {
      shown: true,
      per_month: 20,
      affected: { leads: 60, paid: 3, rate: 5 },
      compared: { leads: 80, paid: 12, rate: 15 },
      figure: null,
    }),
    reason("no_next_step", "process", {
      shown: false,
      per_month: 7,
      affected: { leads: 21, paid: 1, rate: 4.8 },
      compared: { leads: 240, paid: 30, rate: 12.5 },
      figure: null,
    }),
  ];
  const amount = reasons.reduce((sum, item) => sum + (item.amount ?? 0), 0);
  const of = (category) => reasons.filter((item) => item.category === category);
  const hours = {
    set: true,
    days: [0, 1, 2, 3, 4, 5],
    start: "10:00",
    end: "19:00",
    days_off: [],
  };
  return {
    schema: "lead-desk/1",
    now: new Date(now).toISOString(),
    can_manage: canManage,
    period: {
      key: "quarter",
      start: day(136),
      end: day(46),
      finished: true,
      monthly: true,
      days: 91,
    },
    filters: {
      people: [{ person_id: uuid(3), name: "Neha Kulkarni", photo_url: null }],
      courses: [{ key: "example course", label: "Example course", leads: 420 }],
      sources: [{ key: "example form", label: "Example form", leads: 420 }],
      person_id: null,
      course: null,
      source: null,
    },
    headline: {
      state: "money",
      amount,
      now_amount: 14 * value,
      possible_amount: 14 * value + amount,
      percent: Math.round((amount / (14 * value)) * 100),
      more_sales: amount / value,
      leads: 231,
      need_now: 6,
      usual_amounts: 0,
    },
    categories: ["process", "skill", "business"].map((key) => ({
      key,
      leads: of(key).reduce((sum, item) => sum + item.leads, 0),
      amount: of(key).some((item) => item.amount !== null)
        ? of(key).reduce((sum, item) => sum + (item.amount ?? 0), 0)
        : null,
      reasons: of(key).length,
    })),
    reasons,
    act_now: [
      {
        key: "never_called",
        leads: 6,
        from_file: 0,
        oldest_at: new Date(now - 3 * 86_400_000).toISOString(),
      },
    ],
    objections: [],
    skills: [],
    people: [
      {
        person_id: uuid(3),
        had: 420,
        leads: 231,
        amount,
        reasons: reasons.map((item) => ({
          key: item.key,
          leads: item.leads,
          amount: item.amount,
          figure: item.figure,
        })),
      },
    ],
    sources: [],
    recovery: null,
    won_back: null,
    basis: {
      start: day(136),
      end: day(46),
      outcome_days: 45,
      leads: 420,
      paid: 42,
      not_paid: 288,
      no_result: 90,
      not_leads: 12,
      from_file: 0,
      calls: 610,
      calls_heard: 340,
      calls_rated: 300,
      need: 60,
      have: 330,
      hours,
      first_call_minutes: 60,
      first_call_set: true,
      grace_minutes: 60,
      quiet_days: 7,
      routine_tries: null,
      value,
      value_from: "own",
      value_deals: 42,
      cut: false,
    },
  };
}

/** One role's answers at a fixed time, keyed by path (and path?query). */
export function fixtureFor(role, now = Date.now()) {
  if (role === "guest") return {};
  const ago = (days, hour) => {
    const date = new Date(now - days * 86_400_000);
    date.setUTCHours(hour, 15, 0, 0);
    return date.toISOString();
  };
  const viewer = uuid(VIEWER[role]);
  const inOrg = role !== "personal";
  const team = TEAM_ROLES.has(role);
  const selected = inOrg ? TENANT : PERSONAL;
  const name = (n) => PEOPLE.find(([id]) => id === n)[1];
  const calls = CALLS.map(([who, days, seconds, state, label], index) => ({
    id: uuid(500 + index),
    who,
    created_at: ago(days, 4 + index),
    seconds,
    state,
    label,
    has_report: state === "completed",
  })).filter((call) => team || call.who === VIEWER[role]);

  const submissions = calls.map((call) => ({
    submission_id: call.id,
    created_at: call.created_at,
    duration_seconds: call.seconds,
    state: call.state,
    has_report: call.has_report,
    display_name: call.label,
    display_name_revision: call.label ? 1 : 0,
    ...(team
      ? { owner_person_id: uuid(call.who), owner_name: name(call.who) }
      : {}),
  }));

  const days = Array.from({ length: 30 }, (_, index) => ({
    date: IST.format(new Date(now - (29 - index) * 86_400_000)),
    analysed: 0,
    analysed_seconds: 0,
  }));
  const byDate = new Map(days.map((day) => [day.date, day]));
  for (const call of calls.filter((item) => item.who === VIEWER[role])) {
    const day = byDate.get(IST.format(new Date(call.created_at)));
    if (!day || !call.has_report) continue;
    day.analysed += 1;
    day.analysed_seconds += call.seconds;
  }
  const analysed = days.reduce((sum, day) => sum + day.analysed, 0);

  const table = {
    "/v1/me/workspaces": {
      person_id: viewer,
      session_id: uuid(800 + VIEWER[role]),
      selected_tenant_id: selected,
      workspaces: [
        { tenant_id: PERSONAL, name: "Personal" },
        { tenant_id: TENANT, name: "Brightline Coaching" },
      ],
    },
    "/v1/me/sales-xray-workspaces": {
      selected_tenant_id: selected,
      workspaces: [
        {
          tenant_id: PERSONAL,
          kind: "personal",
          name: "Personal",
          role: null,
          sales_xray_enabled: true,
        },
        {
          tenant_id: TENANT,
          kind: "organisation",
          name: "Brightline Coaching",
          role: role === "personal" ? "owner" : role,
          sales_xray_enabled: true,
        },
      ],
    },
    "/v1/conversation/acquisition/session": {
      allowance: {
        allowance_seconds: 36_000,
        committed_seconds: 7_260,
        available_seconds: 28_740,
        unlimited: false,
      },
    },
    "/v1/conversation/acquisition/submissions": {
      submissions,
      next_cursor: null,
    },
    "/v1/conversation/acquisition/submissions/summary": {
      total: calls.length,
      processing: calls.filter((call) => call.state === "processing").length,
      completed: calls.filter((call) => call.has_report).length,
      needs_attention: calls.filter((call) => call.state === "failed").length,
    },
    "/v1/conversation/acquisition/activity": {
      timezone: "Asia/Kolkata",
      days,
      analysed_last_30_days: analysed,
      analysed_previous_30_days: 2,
    },
    // The Personal-only owner has one invitation waiting; others have none.
    "/v1/organisation/invites": {
      invites:
        role === "personal"
          ? [
              {
                invite_id: uuid(900),
                tenant_id: uuid(901),
                organisation_name: "Northwind Sales",
                role: "member",
                invited_at: ago(1, 6),
                expires_at: new Date(now + 6 * 86_400_000).toISOString(),
              },
            ]
          : [],
    },
  };
  if (!inOrg) return table;

  const members = PEOPLE.map(([n, person, email, memberRole]) => ({
    person_id: uuid(n),
    invite_id: null,
    name: person,
    email,
    role: memberRole,
    status: "active",
    joined_at: ago(40 + n, 6),
    last_active_at: ago(n % 3, 6),
    minutes_used_30d: 0,
    calls_30d: 0,
  }));
  const counts = (rows) => ({
    calls: rows.length,
    recorded_minutes:
      Math.round(rows.reduce((sum, row) => sum + row.seconds, 0) / 6) / 10,
    reports_ready: rows.filter((row) => row.has_report).length,
  });
  const groups = (key) => {
    const out = new Map();
    for (const call of calls)
      out.set(key(call), [...(out.get(key(call)) ?? []), call]);
    return [...out];
  };
  Object.assign(table, {
    "/v1/organisation": {
      tenant_id: TENANT,
      name: "Brightline Coaching",
      role,
      verified_domains: ["brightline.example.in"],
      auto_join: false,
      member_count: members.length,
    },
    "/v1/organisation/members": { members },
    "/v1/organisation/activity?days=30": {
      members: [],
      calls: calls.map((call) => ({
        id: call.id,
        owner_person_id: uuid(call.who),
        owner_name: name(call.who),
        label: call.label,
        created_at: call.created_at,
        duration_seconds: call.seconds,
        state: call.state,
        has_report: call.has_report,
      })),
      per_day: groups((call) => call.created_at.slice(0, 10))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, rows]) => ({ date, ...counts(rows) })),
      per_rep: groups((call) => call.who).map(([who, rows]) => ({
        person_id: uuid(who),
        name: name(who),
        ...counts(rows),
      })),
    },
    "/v1/organisation/settings": {
      tenant_id: TENANT,
      name: "Brightline Coaching",
      legal_name: "Brightline Coaching Private Limited",
      gstin: "27AAACB1234F1Z5",
      address: "4th floor, 12 Example Road, Baner, Pune 411045",
      industry: "Sales coaching",
      team_size: "11-50",
      website: "https://brightline.example.in",
      city: "Pune",
      logo_url: null,
    },
  });
  // Revenue leakage counts everybody's leads: for those who read the team's.
  if (team)
    table["/v1/lead-desk/leakage"] = leakageReport(now, role !== "viewer");
  for (const call of calls.filter((item) => item.has_report))
    table[`/v1/conversation/acquisition/submissions/${call.id}/report`] = {
      report: {
        content: {
          dimensions: [
            {
              dimension_id: "discovery",
              label: "Discovery",
              status: "partial",
            },
            {
              dimension_id: "next_step",
              label: "Next step",
              status: "observed",
            },
          ],
          overview: {
            outcome: { kind: "follow_up" },
            final_assessment: { fix_first: "Ask what the budget is." },
          },
        },
      },
    };
  return table;
}

/** The stub's answer to one browser request. */
export function answer(table, role, method, pathname, search) {
  if (role === "guest")
    return { status: 401, body: { detail: "Sign in to continue." } };
  if (method !== "GET" && method !== "HEAD")
    return { status: 409, body: { detail: "The page matrix does not write." } };
  if (pathname === "/v1/lead-desk/leakage" && !(pathname in table))
    return {
      status: 403,
      body: { detail: "Only people who see the team can open this." },
    };
  const body = table[`${pathname}${search}`] ?? table[pathname];
  if (pathname === "/v1/organisation" && role === "personal")
    return { status: 404, body: { detail: "No organisation selected." } };
  return body === undefined
    ? { status: 404, body: { detail: "Not Found" } }
    : { status: 200, body };
}
