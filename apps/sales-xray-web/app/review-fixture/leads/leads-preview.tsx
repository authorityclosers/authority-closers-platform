"use client";

/**
 * The real Leads page with a fictional organisation, for screenshots on GitHub
 * (wb-ci --visual). Lead Desk reads are answered here; nothing leaves the
 * browser. Names arrive in lower case on purpose: the page shows them with
 * capitals. `?tab=all&stage=…|team|sources|stages` opens that view, as on
 * /leads; `&tap=menu` then opens the ⋯ menu by itself, and with
 * `?tab=stages&tap=change` the kinds of business. `&pipelines=2` gives the
 * organisation two pipelines (enquiries and partner outreach; `&pipeline=`
 * picks one), and `?tab=stages&pipelines=2&tap=new` opens New pipeline.
 * `?tab=board` shows the pipeline board and `?tab=numbers` Pipeline numbers (Lead OS).
 * `?after-call=1` opens the first lead just after a call to it that the phone
 * logged with 1 min 22 s of talk, so "How did it go?" shows (Redmi #47: Save
 * says what it still needs); `&tap=next` then saves "Not connected" and
 * shows who is next. `?after-call=back` opens it back from a browser's dialler
 * instead: whether it connected is unknown, so only the "Log this" chip shows
 * (owner, 23 Oct 2026: the question only after a real call).
 * `?tab=all&stage=open&tap=bulk` ticks two leads and opens Select → Actions;
 * `tap=bulkwa` goes on to a WhatsApp template and who gets it.
 * `?loop=1&tap=loop` opens Start calling just back from a call, Not connected:
 * Call mode's "Save and call <name>", "Save and stop here" and who is next.
 * `?tab=all&stage=open&tap=filter` opens Filter (name or number, whose leads,
 * pipeline); add `&who=mine&q=pune` to see the filters that are on as chips.
 * `?hub=1&after-call=1` opens the first lead as the lead hub: a call with its
 * Report, a stage change, a note and a WhatsApp chat in one timeline.
 * `&views=1` keeps three saved views on this browser, one of them the view in use
 * (Open, Everyone); `&tap=views` then opens Views. `&q=` searches by name or city;
 * `?tab=all&stage=open&q=nagpurx` shows an empty list's "Clear filters".
 * `&tap=share` opens ⋯ → Share out leads (owner bug #55); `&unassigned=12` has
 * twelve open leads wait with no owner (one unless set), `&unassigned=0` none.
 * `&assign=1` gives an opened lead two people to hand it to, so its page shows
 * Reassign (with `&pipelines=2`, Move to another pipeline too).
 * `?same=1` opens the first lead, which may be the same person as another
 * (`3`: as three others, `long`: as one with a very long name); `?merged=1`
 * opens it merged into another lead (`locked`: one this person can't open).
 */

import type { LeadRow } from "../../leads/leads-client";
import { aiMemoryAnswer } from "../_fixtures/ai-memory";
import { Suspense, useEffect, useState, type ReactNode } from "react";

import { rememberCall } from "../../leads/leads-client";
import {
  fixtureBoard,
  fixtureReport,
} from "../lead-pipeline/lead-pipeline-data";
import { LeadsRoute } from "../../leads/leads-page";
import { WorkspaceAccessContext } from "../../workspace-access";

const OWNER = "00000000-0000-4000-8000-000000000001";
const SELLER = "00000000-0000-4000-8000-000000000002";
const SECOND = "00000000-0000-4000-8000-000000000003";
const TENANT = "00000000-0000-4000-8000-000000000004";
const SESSION = "00000000-0000-4000-8000-000000000005";
const MINUTE = 60_000;

type Stage =
  | "new"
  | "not_connected"
  | "follow_up"
  | "interested"
  | "won"
  | "lost";

const LEADS: [string, string | null, string | null, Stage, string, string][] = [
  ["asha fictional", "Pune", "2 BHK", "new", "New", "due"],
  ["RAVI SAMPLE", "Mumbai", "Site visit", "follow_up", "Follow up", "due"],
  [
    "meera fictional",
    "Nashik",
    "Plot",
    "not_connected",
    "Not contacted",
    "retry",
  ],
  [
    "karan example",
    "Pune",
    "Office space",
    "interested",
    "Interested",
    "later",
  ],
  ["neha fictional", "Thane", "Villa", "new", "New", "new"],
  ["sample buyer", null, null, "follow_up", "Follow up", "later"],
  ["priya example", "Pune", "3 BHK", "won", "Won", "closed"],
  ["amit fictional", "Nagpur", "Shop", "lost", "Lost", "closed"],
];

/** `&pipelines=2`: two pipelines, half the leads in each. */
/** `&hub=1`: the first lead has a day of history and a WhatsApp chat (lead hub). */
const hub = () =>
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("hub") === "1";

const afterCall = () =>
  typeof window === "undefined"
    ? null
    : new URLSearchParams(window.location.search).get("after-call");

/** A call the phone logged from its own dialler 95 s ago, 1 min 22 s of talk. */
function diallerCall(now: number) {
  return {
    kind: "call",
    at: new Date(now - 95_000).toISOString(),
    actor_name: "rahul example",
    stage: null,
    stage_label: null,
    reason: null,
    reason_label: null,
    connected: true,
    note: null,
    next_action_at: null,
    owner_name: null,
    previous_owner_name: null,
    allocation_reason: null,
    source_label: null,
    submission_id: null,
    simulated: null,
    duration_seconds: 82,
    via: "phone",
    direction: "outgoing",
  };
}

function hubEvents(now: number) {
  const at = (minutes: number) =>
    new Date(now - minutes * MINUTE).toISOString();
  const base = {
    actor_name: "rahul example",
    stage: null,
    stage_label: null,
    reason: null,
    reason_label: null,
    connected: null,
    note: null,
    next_action_at: null,
    owner_name: null,
    previous_owner_name: null,
    allocation_reason: null,
    source_label: null,
    submission_id: null,
    simulated: null,
    duration_seconds: null,
  };
  return [
    {
      ...base,
      kind: "note",
      at: at(20),
      note: "Wants a Saturday visit with the family",
    },
    {
      ...base,
      kind: "stage",
      at: at(118),
      stage: "interested",
      stage_label: "Site visit booked",
    },
    {
      ...base,
      kind: "call",
      at: at(120),
      connected: true,
      direction: "outgoing",
      duration_seconds: 254,
      submission_id: "00000000-0000-4000-8000-000000000900",
    },
    {
      ...base,
      kind: "call",
      at: at(60 * 26),
      connected: false,
      direction: "outgoing",
      reason: "did_not_pick",
      reason_label: "No answer",
    },
    { ...base, kind: "captured", at: at(60 * 27), source_label: "Facebook ad" },
  ];
}

function hubChat(now: number) {
  const at = (minutes: number) =>
    new Date(now - minutes * MINUTE).toISOString();
  const message = (
    id: string,
    minutes: number,
    direction: string,
    text: string,
  ) => ({
    id,
    direction,
    kind: "text",
    text,
    status: "read",
    at: at(minutes),
  });
  return {
    configured: true,
    connected: true,
    numbers: [],
    messages: [
      message("m1", 70, "in", "Is the 2 BHK still free this weekend?"),
      message("m2", 66, "out", "Yes, Saturday 11 am works."),
      message("m3", 64, "in", "Great, see you then"),
    ],
    windowOpen: true,
    windowClosesAt: at(-60 * 22),
    optedIn: true,
    optInHow: "Lead form",
    templates: [],
  };
}

/** `?path=long`: a seven-step path with longer names (Shivam's review, 17 Nov
 *  2026: the strip drew "Unworked" into "Follow-up" at 360 px), the lead's moves
 *  to every step, Lost and Junk with their reasons (wb_overlap.mjs), and the
 *  after-call's own stages the same (SX-KAVITA-1222: Used most). */
const longPath = () =>
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("path") === "long";

/** `?same=` and `?merged=`: another lead that is this person too. */
const asked = (name: string) =>
  typeof window === "undefined"
    ? null
    : new URLSearchParams(window.location.search).get(name);
const PAIR = "b0000000-0000-4000-8000-00000000000";
function another(now: number) {
  const same = asked("same");
  const merged = asked("merged");
  const other = rows(now)[1];
  const name =
    same === "long" || merged === "long"
      ? "venkatanarasimharajuvaripeta subrahmanyam lakshminarayana"
      : other.name;
  return {
    duplicates: same
      ? Array.from({ length: same === "3" ? 3 : 1 }, (_, index) => ({
          pair_id: `${PAIR}${index + 1}`,
          other_lead_id: other.lead_id,
          other_name: name,
          band: "probable",
          reasons: ["Same email"],
        }))
      : [],
    merged_into: merged
      ? {
          lead_id: other.lead_id,
          name,
          merged_at: new Date(now - 26 * 60 * MINUTE).toISOString(),
          can_open: merged !== "locked",
        }
      : null,
  };
}

/** `&assign=1`: the lead page as its owner sees it, with Reassign (Dipak, 20 Dec 2026). */
const assignOn = () =>
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("assign") === "1";

const ASSIGNABLE = [
  { person_id: SELLER, name: "nisha example", open_leads: 38, available: true },
  { person_id: SECOND, name: "rahul example", open_leads: 21, available: true },
];

const LONG_PATH = [
  ["Unworked", "new"],
  ["Follow-up", "follow_up"],
  ["Interested", "interested"],
  ["Demo booked", "interested"],
  ["Proposal sent", "interested"],
  ["Payment pending", "interested"],
  ["Won", "won"],
  ["Not interested", "lost"],
  ["Junk", "junk"],
] as const;

function longMoves() {
  return LONG_PATH.slice(1).map(([label, kind], index) => ({
    step: `long_${index + 1}`,
    label,
    kind,
    group:
      kind === "won" || kind === "lost" || kind === "junk" ? kind : "active",
    action:
      kind === "won" || kind === "lost" || kind === "junk" ? "close" : "move",
    needs: kind === "lost" || kind === "junk" ? ["reason"] : [],
    asks: [],
    reasons:
      kind === "lost" || kind === "junk"
        ? [{ key: "price", label: "Price too high" }]
        : [],
  }));
}

const twoPipelines = () =>
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("pipelines") === "2";

const PARTNER_STAGES = [
  ["New", "new"],
  ["Not connected", "not_connected"],
  ["Gatekeeper", "follow_up"],
  ["Spoke to owner", "follow_up"],
  ["Interested", "interested"],
  ["Meeting booked", "interested"],
  ["Partner signed", "won"],
  ["Not a fit", "lost"],
] as const;

function rows(now: number) {
  return LEADS.map(([name, city, interest, stage, label, why], index) => ({
    lead_id: `00000000-0000-4000-8000-0000000003${String(index).padStart(2, "0")}`,
    revision: 1,
    name,
    company: null,
    city,
    language: null,
    interest,
    phone_last4: "3210",
    stage,
    stage_label: label,
    source: index % 2 ? "meta" : "manual",
    source_label: index % 2 ? "Facebook ad" : "Added by hand",
    owner_person_id: index % 3 ? SELLER : SECOND,
    owner_name: index % 3 ? "nisha example" : "rahul example",
    why: why === "due" ? "Call back now" : why === "new" ? "New" : "Later",
    why_kind: why,
    next_action_at: new Date(now + (index - 2) * 30 * MINUTE).toISOString(),
    created_at: new Date(now - index * 90 * MINUTE).toISOString(),
    attempts: index % 3,
    calls: index % 4,
    last_result: null,
    last_result_label: null,
    test_data: false,
    overdue: index === 1,
    pipeline: index % 2 ? "main" : "partner_outreach",
    // One-tap Email on the cards that have an address.
    has_email: index % 3 === 0,
  }));
}

/** Tasks (?tab=tasks): a seller's fictional promises in each list. `&tasks=1`
 * also puts the first one on its lead. */
function fixtureTasks(now: number, view: string) {
  const leads = rows(now);
  const today = new Date(now);
  const at = (minutes: number) => new Date(now + minutes * MINUTE);
  const clock = (days: number, hour: number) =>
    new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() + days,
      hour,
    );
  const task = (
    n: number,
    bucket: "overdue" | "today" | "upcoming",
    kind: string,
    title: string,
    starts: Date,
    extra: Record<string, unknown> = {},
  ) => ({
    task_id: `00000000-0000-4000-a000-${String(n).padStart(12, "0")}`,
    lead_id: leads[n].lead_id,
    lead_name: leads[n].name,
    kind,
    title,
    note: null,
    starts_at: starts.toISOString(),
    ends_at: null,
    location: null,
    status: "open",
    done_at: null,
    original_due_at: starts.toISOString(),
    snoozes: 0,
    rollovers: 0,
    source: "seller",
    revision: 1,
    owner_person_id: OWNER,
    overdue: bucket === "overdue",
    bucket,
    ...extra,
  });
  const all = [
    task(0, "overdue", "call_back", `Call back ${leads[0].name}`, at(-40), {
      note: "Asked for the 2 BHK brochure and the price list",
    }),
    task(1, "today", "whatsapp", `WhatsApp ${leads[1].name}`, at(120)),
    task(2, "today", "meeting", `Meeting with ${leads[2].name}`, at(240), {
      ends_at: at(300).toISOString(),
      location: "Baner office",
    }),
    task(
      3,
      "upcoming",
      "send_file",
      `Send file to ${leads[3].name}`,
      clock(1, 10),
    ),
    task(4, "upcoming", "email", `Email ${leads[4].name}`, clock(3, 11), {
      note: "Floor plans for the corner flat",
    }),
  ];
  return {
    tasks: all.filter((item) => item.bucket === view),
    counts: { overdue: 1, today: 2, upcoming: 2 },
  };
}

const tasksOn = () =>
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("tasks") === "1";

/** A fictional event's note, when it has one. */
const noteOf = (item: { event: object }) =>
  (item.event as { note?: unknown }).note;

/** My work (?tab=work): a seller's fictional day, newest first. */
function fixtureWork(now: number) {
  const at = (minutes: number) =>
    new Date(now - minutes * 60_000).toISOString();
  const item = (
    n: number,
    name: string,
    stage: string,
    minutes: number,
    event: Record<string, unknown>,
  ) => ({
    event_id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    lead_id: `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`,
    lead_name: name,
    stage_label: stage,
    event: { at: at(minutes), actor_name: "Kavya Fictional", ...event },
  });
  return {
    items: [
      item(1, "Asha Fictional", "Interested (In Follow-Up)", 12, {
        kind: "result",
        connected: true,
        stage_label: "Interested (In Follow-Up)",
        note: "Wants pricing for two people",
      }),
      item(1, "Asha Fictional", "Interested (In Follow-Up)", 14, {
        kind: "call",
        via: "phone",
        direction: "outgoing",
        duration_seconds: 186,
      }),
      item(2, "Rohan Sample", "Meeting / Demo Scheduled", 40, {
        kind: "stage",
        v: 2,
        action: "move",
        stage_label: "Meeting / Demo Scheduled",
        from_label: "Interested (In Follow-Up)",
      }),
      item(3, "neha fictional", "Discussion Incomplete", 75, {
        kind: "note",
        note: "Driving; call after 7 pm. Asked for the brochure on WhatsApp first.",
      }),
      item(4, "Vikram Sample", "Not Connected", 130, {
        kind: "result",
        connected: false,
        reason: "did_not_pick",
        reason_label: "Didn't pick up",
      }),
      item(5, "Pooja Fictional", "Closed / Lost", 190, {
        kind: "stage",
        v: 2,
        action: "close",
        stage_label: "Closed / Lost",
        from_label: "Discussion Incomplete",
        outcome_reason_label: "Price or budget",
      }),
    ],
    next_before: null,
    counts: { result: 2, call: 1, stage: 2, note: 1 },
  };
}

/** `&unassigned=`: how many open leads wait with no owner (one unless set). */
function waiting(): number {
  const asked = new URLSearchParams(window.location.search).get("unassigned");
  const count = Number(asked ?? 1);
  return Number.isInteger(count) && count >= 0 ? count : 1;
}

/**
 * Share out leads (owner bug #55): the plan for the leads with no owner, split
 * over the sellers picked, two thirds from Facebook and half from Pune.
 */
function sharePlan(command: {
  rule: "even" | "balanced" | "by_source" | "by_city";
  sellers?: string[];
  groups?: Record<string, string[]>;
  preview: boolean;
}) {
  const leads = waiting();
  const team: Record<string, [string, number]> = {
    [SELLER]: ["nisha example", 38],
    [SECOND]: ["rahul example", 21],
  };
  const split = (first: string, second: string, share: number) => {
    const one = Math.ceil(leads * share);
    return Object.fromEntries(
      (
        [
          [first, one],
          [second, leads - one],
        ] as [string, number][]
      ).filter(([, count]) => count),
    );
  };
  const sources = split("Facebook", "Website", 2 / 3);
  const cities = split("Pune", "Mumbai", 1 / 2);
  const given: Record<string, number> = {};
  const spread = (count: number, people: string[]) =>
    people.forEach((person, index) => {
      given[person] =
        (given[person] ?? 0) +
        Math.floor(count / people.length) +
        (index < count % people.length ? 1 : 0);
    });
  if (command.rule === "by_source" || command.rule === "by_city")
    Object.entries(command.rule === "by_city" ? cities : sources).forEach(
      ([name, count]) => {
        const people = command.groups?.[name] ?? [];
        if (people.length) spread(count, people);
      },
    );
  else if (command.sellers?.length) spread(leads, command.sellers);
  const moved = Object.values(given).reduce((sum, count) => sum + count, 0);
  return {
    rule: command.rule,
    preview: command.preview,
    leads,
    moved,
    given: Object.entries(given).map(([person, count]) => ({
      person_id: person,
      name: team[person]?.[0] ?? "seller",
      leads: count,
      open_after: (team[person]?.[1] ?? 0) + count,
      max_open: 50,
    })),
    left: moved < leads ? { no_seller_for_it: leads - moved } : {},
    sources,
    cities,
    more: false,
    words: `${moved} leads given out.`,
  };
}

const OLDER_NAMES = [
  "Aruna Example",
  "Milan Sample",
  "Kavya Fictional",
  "Nikhil Example",
  "Dev Sample",
  "Anita Fictional",
  "Neha Example",
  "Asha Sample",
  "Vikram Fictional",
  "Tarun Example",
  "Meera Sample",
];

function olderRows(now: number): LeadRow[] {
  const examples = rows(now);
  return OLDER_NAMES.map((name, index) => {
    const example = examples[index % examples.length];
    const at = new Date(now - (142 - index * 9) * 86_400_000).toISOString();
    return {
      ...example,
      lead_id: `00000000-0000-4000-8000-000000009${String(index).padStart(3, "0")}`,
      name,
      phone: null,
      why_kind: "open",
      last_activity_at: at,
      last_activity_kind: (
        ["came_in", "call", "stage_change", "given_to"] as const
      )[index % 4],
      owner_left: index === 0,
      owner_person_id: index === 5 ? null : index % 2 ? SELLER : SECOND,
      owner_name:
        index === 5 ? null : index % 2 ? "Nisha Example" : "Rahul Example",
      next_action_at: null,
      stage: index % 2 ? "interested" : "new",
      stage_label: index % 2 ? "Site visit booked" : "Enquiry",
      source: index % 2 ? "meta" : "webhook",
      source_label: index % 2 ? "Home enquiry form" : "Website inquiry",
    };
  });
}

function answers(now: number, path: string): unknown {
  // To call's ?pipeline=: that pipeline's leads only, as the server answers.
  const [bare, query = ""] = path.split("?");
  const queryParams = new URLSearchParams(query);
  const freshOnly = queryParams.get("fresh") === "1";
  if (bare === "/v1/lead-desk/older-settings")
    return {
      older_after_days: 30,
      open: 1280,
      by_days: { 14: 586, 30: 412, 60: 224, 90: 93 },
      can_edit: true,
    };
  // "Interested in": the organisation's most used values (SX-AFTERCALL).
  if (bare === "/v1/lead-desk/leads/interests")
    return { values: ["2 BHK", "Site visit", "Plot", "Office space", "Villa"] };
  if (bare === "/v1/lead-desk/leads/source-options")
    return {
      interest: ["2 BHK", "Site visit", "Plot", "Office space", "Villa"].map(
        (value) => ({ value, label: value }),
      ),
    };
  if (bare === "/v1/lead-desk/me")
    return {
      person_id: OWNER,
      name: "Priya Example",
      role: "owner",
      can_manage: true,
      can_see_team: true,
    };
  if (bare === "/v1/lead-desk/badge" && freshOnly)
    return { overdue: 6, to_call: 12, older: 412 };
  // `&counts=1`: how many leads stand on each type, long numbers too.
  if (
    bare === "/v1/lead-desk/sides" &&
    new URLSearchParams(window.location.search).get("counts") === "1"
  )
    return {
      inbound: { leads: 1284, new: 6, to_call: 12, follow_ups: 6 },
      cold: { imported: 7540, unworked: 7000, attempted: 540 },
    };
  if (bare === "/v1/lead-desk/sides" && freshOnly)
    return {
      inbound: { leads: 12, new: 6, to_call: 12, follow_ups: 6 },
      cold: { imported: 0, unworked: 0, attempted: 0 },
      older: 412,
    };
  if (bare === "/v1/lead-desk/leads" && queryParams.get("view") === "older") {
    const words = queryParams.get("search")?.toLowerCase();
    const ownerState = queryParams.get("owner_state");
    const source = queryParams.get("source");
    const leads = olderRows(now).filter(
      (row) =>
        (!words || row.name.toLowerCase().includes(words)) &&
        (!source || row.source === source) &&
        (ownerState !== "left" || row.owner_left) &&
        (ownerState !== "none" || !row.owner_person_id),
    );
    return {
      leads,
      total: leads.length,
      next_offset: null,
      older: 412,
      older_after_days: 30,
      age_counts: { "14-30": 0, "30-60": 188, "60-90": 131, "90+": 93 },
    };
  }
  // Lead OS: the board and Pipeline numbers (?tab=board, ?tab=numbers).
  if (bare.startsWith("/v1/lead-desk/board")) return fixtureBoard();
  if (bare === "/v1/lead-desk/reports/pipeline") return fixtureReport();
  if (bare === "/v1/lead-desk/activity") return fixtureWork(now);
  // Notes (?tab=notes): the notes and outcome remarks of the same fictional day;
  // with words, those that say them.
  if (bare === "/v1/lead-desk/notes") {
    const words = (new URLSearchParams(query).get("q") ?? "").toLowerCase();
    const written = fixtureWork(now).items.filter((item) => {
      const note = noteOf(item);
      return (
        typeof note === "string" &&
        (!words || `${note} ${item.lead_name}`.toLowerCase().includes(words))
      );
    });
    return {
      items: written,
      next_before: null,
      counts: { note: written.length },
    };
  }
  if (bare === "/v1/lead-desk/search") {
    const words = (new URLSearchParams(query).get("q") ?? "").toLowerCase();
    const says = (text: unknown) =>
      typeof text === "string" && text.toLowerCase().includes(words);
    return {
      leads: rows(now)
        .filter((row) => says(row.name))
        .slice(0, 8),
      notes: fixtureWork(now).items.filter((item) => says(noteOf(item))),
      tasks: ["overdue", "today", "upcoming"]
        .flatMap((view) => fixtureTasks(now, view).tasks)
        .filter((task) => says(task.title) || says(task.note)),
    };
  }
  if (bare === "/v1/lead-desk/tasks")
    return fixtureTasks(now, new URLSearchParams(query).get("view") ?? "today");
  const asked =
    bare === "/v1/lead-desk" || bare === "/v1/lead-desk/next"
      ? new URLSearchParams(query).get("pipeline")
      : null;
  const all = rows(now).filter((row) => !asked || row.pipeline === asked);
  if (bare === "/v1/lead-desk")
    return {
      me: {
        person_id: OWNER,
        name: "priya owner",
        role: "owner",
        can_manage: true,
        taking_leads: true,
        paused_until: null,
      },
      ...(freshOnly ? { older: 412 } : {}),
      numbers: {
        calls: 14,
        connected: 6,
        talk_seconds: 2_460,
        follow_ups_done: 3,
        new_assigned: 4,
      },
      counts: {
        open: 6,
        new: 2,
        follow_up_due: 2,
        not_connected: 1,
        later_today: 2,
        unassigned: waiting(),
        overdue: 1,
        call_back: 0,
      },
      queue: all.filter((row) => row.why_kind !== "closed"),
      call_mode: "phone",
      sandbox: false,
      generated_at: new Date(now).toISOString(),
      upcoming: [],
      templates: [],
      call_back: [],
    };
  if (path.startsWith("/v1/lead-desk/leads?")) {
    const params = new URLSearchParams(path.split("?")[1]);
    const stage = params.get("stage");
    const pipeline = params.get("pipeline");
    // A search narrows by name or city, as the desk does (`&q=` on the page).
    const words = (params.get("search") ?? "").toLowerCase();
    const inPipeline = all.filter(
      (row) =>
        (!pipeline || row.pipeline === pipeline) &&
        (!words ||
          `${row.name} ${row.city ?? ""}`.toLowerCase().includes(words)),
    );
    const leads = inPipeline.filter((row) =>
      !stage || stage === "open"
        ? row.stage !== "won" && row.stage !== "lost"
        : row.stage === stage,
    );
    const stage_counts: Record<string, number> = {};
    for (const row of inPipeline)
      stage_counts[row.stage] = (stage_counts[row.stage] ?? 0) + 1;
    return {
      leads,
      total: leads.length,
      next_offset: null,
      stage_counts,
      ...(freshOnly ? { older: 412 } : {}),
    };
  }
  if (path === "/v1/lead-desk/whatsapp/status")
    return {
      numbers: [{ id: "00000000-0000-4000-8000-000000000700" }],
      templates: [
        {
          name: "welcome_lead",
          language: "en",
          status: "APPROVED",
          text: "Hi {{1}}, thanks for your enquiry. When can we call?",
          parts: 1,
        },
      ],
    };
  if (path === "/v1/lead-desk/leads/bulk-whatsapp/preview")
    return {
      ready: 1,
      skipped: [
        { reason: "no_yes", words: "haven't said yes to WhatsApp", count: 1 },
      ],
      sent: 0,
      failed: 0,
      text: "Hi {name}, thanks for your enquiry. When can we call?",
      limit: 100,
    };
  if (path.startsWith("/v1/lead-desk/next")) {
    // The lead after the one skipped (Call mode reads it ahead).
    const skip = new URLSearchParams(path.split("?")[1] ?? "").get("skip");
    const after = skip === all[1].lead_id ? all[2] : all[1];
    return {
      lead: after,
      phone: "+91 98765 43211",
      email: null,
      owner_reason: null,
      next_action_note: null,
      fields: [],
      source_fields: [],
      events: [],
      can_edit: true,
      can_assign: true,
      reps: [],
      call_mode: "phone",
    };
  }
  // A lead's chats (the lead hub reads them once): a WhatsApp chat with `&hub=1`.
  const chat =
    /^\/v1\/lead-desk\/leads\/([0-9a-f-]{36})\/(whatsapp|social)$/.exec(path);
  if (chat)
    return chat[2] === "whatsapp" && hub()
      ? hubChat(Date.now())
      : { configured: false, connected: false, threads: [], messages: [] };
  const one = /^\/v1\/lead-desk\/leads\/([0-9a-f-]{36})(\/dispose)?$/.exec(
    bare,
  );
  const row = one
    ? [
        ...all,
        ...(queryParams.get("older_marks") === "1" ? olderRows(now) : []),
      ].find((item) => item.lead_id === one[1])
    : undefined;
  if (row)
    return {
      // `&hub=1`: the first lead's record agrees with its day of history.
      lead:
        hub() && row.lead_id === all[0].lead_id
          ? {
              ...row,
              source: "meta",
              source_label: "Facebook ad",
              stage: "interested",
              stage_label: "Site visit booked",
              calls: 2,
              attempts: 2,
              created_at: new Date(Date.now() - 27 * 60 * MINUTE).toISOString(),
            }
          : longPath() && row.stage === "new"
            ? { ...row, stage_label: "Unworked" }
            : row,
      phone: "+91 98765 43210",
      email: null,
      owner_reason: null,
      next_action_note: null,
      fields: [],
      source_fields: [],
      events: [
        ...(afterCall() === "1" && row.lead_id === all[0].lead_id
          ? [diallerCall(Date.now())]
          : []),
        ...(hub() && row.lead_id === all[0].lead_id
          ? hubEvents(Date.now())
          : []),
      ],
      can_edit: true,
      can_assign: true,
      reps: assignOn() ? ASSIGNABLE : [],
      call_mode: "phone",
      ...(longPath() ? { moves: longMoves() } : {}),
      ...(row.lead_id === all[0].lead_id ? another(now) : {}),
      first_call_minutes: null,
      stage_suggestion: null,
      tasks:
        tasksOn() && row.lead_id === all[0].lead_id
          ? fixtureTasks(Date.now(), "overdue").tasks
          : [],
      stage_choices: longPath()
        ? LONG_PATH.slice(1)
            .map(([label, kind], index) => ({
              key: `long_${index + 1}`,
              label,
              kind,
              meaning: "",
            }))
            .filter((item) => item.kind !== "junk")
        : (
            [
              ["step_2", "Call back", "follow_up", "You spoke to them"],
              [
                "step_3",
                "Site visit booked",
                "interested",
                "A visit is booked",
              ],
              ["step_4", "Booked", "won", "They bought"],
              ["step_5", "Not interested", "lost", "They won't buy"],
            ] as const
          ).map(([key, label, kind, meaning]) => ({
            key,
            label,
            kind,
            meaning,
          })),
    };
  if (path === "/v1/lead-desk/pipelines" && twoPipelines())
    return {
      pipelines: [
        {
          key: "main",
          name: "Enquiries",
          position: 0,
          main: true,
          sources: [],
          industry: "real_estate",
          leads: 4,
        },
        {
          key: "partner_outreach",
          name: "Partner outreach",
          position: 1,
          main: false,
          sources: ["csv"],
          industry: null,
          leads: 4,
        },
      ],
      sources: {
        meta: "Facebook and Instagram lead ads",
        webhook: "Website forms and other apps",
        sheet: "Google Sheets",
        csv: "File imports",
        manual: "Added by hand",
        referral: "Referrals",
      },
      canEdit: true,
    };
  if (path === "/v1/lead-desk/journey?pipeline=partner_outreach")
    return {
      version: 3,
      industry: null,
      savedAt: null,
      savedBy: null,
      canEdit: true,
      kinds: {},
      meanings: {},
      pipeline: "partner_outreach",
      stages: PARTNER_STAGES.map(([label, kind], index) => ({
        key: `partner_${index}`,
        label,
        kind,
        kindWords: "",
        milestone: "",
        meaning: "",
        archived: false,
        origin: "",
        leads: 1,
      })),
    };
  if (path === "/v1/lead-desk/journey" && longPath())
    return {
      version: 2,
      industry: null,
      savedAt: null,
      savedBy: null,
      canEdit: true,
      kinds: {},
      meanings: {},
      stages: LONG_PATH.map(([label, kind], index) => ({
        key: `long_${index}`,
        label,
        kind,
        kindWords: "",
        milestone: "",
        meaning: "",
        archived: false,
        origin: "",
        leads: 1,
      })),
    };
  if (
    path === "/v1/lead-desk/journey" ||
    path === "/v1/lead-desk/journey?pipeline=main"
  )
    return {
      version: 2,
      industry: "real_estate",
      savedAt: null,
      savedBy: null,
      canEdit: true,
      kinds: {},
      meanings: {},
      stages: (
        [
          ["Enquiry", "new"],
          ["Not reachable", "not_connected"],
          ["Call back", "follow_up"],
          ["Site visit booked", "interested"],
          ["Booked", "won"],
          ["Not interested", "lost"],
        ] as const
      ).map(([label, kind], index) => ({
        key: `step_${index}`,
        label,
        kind,
        kindWords: "",
        milestone: "",
        meaning: "",
        archived: false,
        origin: "",
        leads: 1,
      })),
    };
  // AI on calls (a seller's level in their lead settings): the organisation
  // gives every call the full report.
  if (path === "/v1/sales-xray/call-ai")
    return {
      revision: 2,
      default: "full",
      people: [],
      you: { level: "full", source: "organisation" },
      levels: [
        [
          "off",
          "Off",
          "Calls are saved and logged on the lead. No AI reads them.",
        ],
        [
          "data_only",
          "Data only",
          "Transcript and lead facts, no report or coaching.",
        ],
        ["auto", "Auto", "Sales XRay picks per call."],
        ["full", "Full", "The full report and coaching on every call."],
      ].map(([id, name, hint]) => ({ id, name, hint })),
      can_edit: true,
    };
  // A seller's fit choices (owner bug #49): fictional areas, languages and
  // products on this organisation's leads, and how many a profile fits.
  if (path.startsWith("/v1/lead-desk/team/choices/fit"))
    return {
      days: 30,
      leads: 140,
      fits: 52,
      percent: 37,
      by: { language: 120, area: 61, product: 90 },
    };
  if (path.startsWith("/v1/lead-desk/team/choices"))
    return {
      schema: "lead-desk/1",
      days: 90,
      leads: 412,
      areas: [
        ["Pune", 120],
        ["Baner", 37],
        ["Wakad", 22],
        ["Kharadi", 5],
        ["Khadki", 2],
      ].map(([value, leads]) => ({
        value,
        key: String(value).toLowerCase(),
        leads,
      })),
      languages: [
        ["Marathi", "mr", 140],
        ["Hindi", "hi", 96],
        ["English", "en", 88],
        ["Gujarati", "gu", 9],
      ].map(([value, key, leads]) => ({ value, key, leads })),
      products: [
        ["2 BHK", 64],
        ["3 BHK", 41],
        ["Villa", 12],
        ["Plot", 6],
      ].map(([value, leads]) => ({
        value,
        key: String(value).toLowerCase(),
        leads,
      })),
      more: { areas: 0, languages: 0, products: 0 },
      industry: { id: "real_estate", name: "Real estate" },
      suggested_products: [],
    };
  if (path === "/v1/lead-desk/team")
    return {
      reps: [
        ["nisha example", SELLER, 38, 6, 22, 9],
        ["rahul example", SECOND, 21, 2, 11, 4],
      ].map(([name, id, open, due, calls, connected]) => ({
        person_id: id,
        name,
        role: "member",
        revision: 1,
        available: true,
        max_open: 50,
        languages: ["Marathi", "Hindi"],
        areas: ["Pune"],
        interests: [],
        open_leads: open,
        due_now: due,
        calls_today: calls,
        connected_today: connected,
        first_call_minutes: 6,
        phone: null,
      })),
      settings: {
        revision: 3,
        auto_reassign: false,
        reassign_minutes: 10,
        default_country: "91",
        work_hours: null,
        strict_language: false,
      },
      by_stage: { new: 2, follow_up: 2, interested: 1 },
      by_source: { meta: 4, manual: 4 },
      unassigned: waiting(),
      waiting_first_call: 1,
      first_call_minutes: 6,
    };
  // Who gets which leads (Settings → Lead rules): two fictional rules, one off.
  if (path === "/v1/lead-desk/routing-rules")
    return {
      schema: "lead-desk/1",
      revision: 4,
      can_edit: true,
      value_answer: "budget",
      rules: [
        {
          id: "rule-1",
          name: "Big budgets in Pune",
          enabled: true,
          when: [
            { field: "city", values: ["Pune"] },
            { field: "value", op: "at_least", low: 5000000, high: null },
          ],
          give_to: [SELLER, SECOND],
        },
        {
          id: "rule-2",
          name: "Website enquiries in Hindi",
          enabled: false,
          when: [
            { field: "source", values: ["webhook"] },
            { field: "language", values: ["Hindi"] },
          ],
          give_to: [SECOND],
        },
        {
          id: "rule-3",
          name: "Hiring form to Rahul",
          enabled: true,
          when: [{ field: "form", values: ["1111111111111111"] }],
          give_to: [SECOND],
        },
      ],
      forms: [
        {
          id: "1111111111111111",
          name: "Hiring form, Sales Executive",
          status: "ACTIVE",
          leads: 112,
          page_id: "p1",
          page_name: "Fictional Homes",
        },
        {
          id: "2222222222222222",
          name: "Site visit offer",
          status: "ACTIVE",
          leads: 340,
          page_id: "p1",
          page_name: "Fictional Homes",
        },
        {
          id: "3333333333333333",
          name: "Brochure download, June 2024",
          status: "ARCHIVED",
          leads: 18,
          page_id: "p1",
          page_name: "Fictional Homes",
        },
        {
          id: "4444444444444444",
          name: "Free consultation",
          status: "ACTIVE",
          leads: 57,
          page_id: "p2",
          page_name: "Fictional Clinics",
        },
      ],
      sources: {
        meta: "Facebook and Instagram lead ads",
        webhook: "Website forms and other apps",
        manual: "Added by hand",
      },
      people: [
        {
          person_id: SELLER,
          name: "priya example",
          available: true,
          open_leads: 38,
          max_open: 50,
        },
        {
          person_id: SECOND,
          name: "rahul example",
          available: true,
          open_leads: 21,
          max_open: null,
        },
      ],
      questions: [
        {
          key: "budget",
          label: "What is your budget?",
          answered: 42,
          examples: ["50 lakh", "1 crore"],
        },
      ],
    };
  if (path === "/v1/lead-desk/routing-rules/try")
    return {
      person_id: SELLER,
      name: "priya example",
      rule: 1,
      rule_name: "Big budgets in Pune",
      why: "City Pune and value ₹60,00,000 ≥ ₹50,00,000: rule 1",
      passed_over: [],
    };
  if (path === "/v1/lead-desk/journey/templates")
    return (
      [
        [
          "real_estate",
          "Real estate",
          "Flats, plots, villas",
          "building",
          [
            ["New enquiry", "new"],
            ["Not connected", "not_connected"],
            ["Contacted", "follow_up"],
            ["Site visit booked", "interested"],
            ["Site visit done", "interested"],
            ["Negotiation", "interested"],
            ["Booked", "won"],
            ["Lost", "lost"],
          ],
        ],
        [
          "education",
          "Education",
          "Courses, coaching, admissions",
          "cap",
          [
            ["New enquiry", "new"],
            ["Not connected", "not_connected"],
            ["Counselled", "follow_up"],
            ["Demo class booked", "interested"],
            ["Demo attended", "interested"],
            ["Application started", "interested"],
            ["Enrolled", "won"],
            ["Lost", "lost"],
          ],
        ],
        [
          "b2b_services",
          "B2B services",
          "Agencies, consultants, IT services",
          "briefcase",
          [
            ["New lead", "new"],
            ["Not connected", "not_connected"],
            ["Discovery call", "follow_up"],
            ["Qualified", "interested"],
            ["Meeting booked", "interested"],
            ["Proposal sent", "interested"],
            ["Won", "won"],
            ["Lost", "lost"],
          ],
        ],
      ] as const
    ).map(([id, name, blurb, icon, stages]) => ({
      id,
      name,
      blurb,
      icon,
      stages: stages.map(([label, kind]) => ({
        label,
        kind,
        milestone: "other",
      })),
    }));
  if (path === "/v1/lead-desk/journey/suggestions") return [];
  if (path === "/v1/lead-desk/journey/ads")
    return {
      version: 1,
      providers: [],
      recent: [],
      settling: 0,
      sendsAt: null,
    };
  if (path === "/v1/lead-desk/sources")
    return { sources: [], meta: "not_configured" };
  return null;
}

/** `&views=1`: three saved views (Leads → Views), kept as the page keeps them. */
function keepViews() {
  if (new URLSearchParams(window.location.search).get("views") !== "1") return;
  const view = (
    id: string,
    name: string,
    stage: string,
    who: string,
    q: string,
  ) => ({ id, name, stage, pipeline: null, who, q });
  try {
    window.localStorage.setItem(
      `sx.leads.views.v1:${OWNER}:${TENANT}`,
      JSON.stringify([
        view("v-open", "All open leads", "open", "team", ""),
        view("v-pune", "Mine in Pune", "open", "mine", "pune"),
        view("v-hot", "Interested, no owner", "interested", "unassigned", ""),
      ]),
    );
  } catch {
    // A browser that keeps nothing shows Views empty.
  }
}

function install() {
  if (typeof window === "undefined") return true;
  keepViews();
  // `?after-call=1|back`: a call to the first lead ended 95 s ago; it opens.
  if (afterCall() === "1" || afterCall() === "back") {
    const first = rows(Date.now())[0].lead_id;
    rememberCall(first, Date.now() - 95_000);
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${window.location.search}#lead=${first}`,
    );
  }
  if (asked("same") || asked("merged"))
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${window.location.search}#lead=${rows(Date.now())[0].lead_id}`,
    );
  // `?loop=1`: Start calling opens on the second lead, just back from its call
  // (Call mode: "Save and call <name>" then names the lead after it).
  if (new URLSearchParams(window.location.search).get("loop") === "1")
    rememberCall(rows(Date.now())[1].lead_id, Date.now() - 95_000);
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const path = url.replace(/^https?:\/\/[^/]+/, "");
    if (path === "/v1/lead-desk/leads/distribute")
      return new Response(
        JSON.stringify(sharePlan(JSON.parse(String(init?.body)))),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    // `&memory=1`: what the AI knows about each lead.
    const known = asked("memory")
      ? aiMemoryAnswer(
          init?.method ?? "GET",
          path.replace("/v1/lead-desk", ""),
          init?.body ? JSON.parse(String(init.body)) : {},
        )
      : null;
    const body =
      known ?? (path.startsWith("/v1/") ? answers(Date.now(), path) : null);
    if (body !== null)
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    if (path.startsWith("/v1/"))
      return new Response(JSON.stringify({ detail: "Sample data only." }), {
        status: 404,
      });
    return real(input, init);
  };
  return true;
}

/** `&tap=menu`: the ⋯ menu opens by itself once the page has drawn. */
function useTap() {
  useEffect(() => {
    const tap = new URLSearchParams(window.location.search).get("tap");
    const press = (text: string) =>
      Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
        .find((button) => button.textContent?.trim().startsWith(text))
        ?.click();
    // `?tab=all&stage=open&tap=filter`: the Filter sheet (Leads header).
    if (tap === "filter") {
      const timer = window.setTimeout(() => press("Filter"), 900);
      return () => window.clearTimeout(timer);
    }
    // `&tap=share`: ⋯ → Share out leads (owner bug #55).
    if (tap === "share") {
      const timers = [
        window.setTimeout(
          () =>
            document
              .querySelector<HTMLButtonElement>(
                'button[aria-label="Leads settings"]',
              )
              ?.click(),
          900,
        ),
        window.setTimeout(() => press("Share out leads"), 1300),
      ];
      return () => timers.forEach((timer) => window.clearTimeout(timer));
    }
    // `&tap=loop` (with `?loop=1`): Start calling, then Not connected.
    if (tap === "loop") {
      const timers = [
        window.setTimeout(() => press("Start calling"), 900),
        window.setTimeout(() => press("Not connected"), 2200),
      ];
      return () => timers.forEach((timer) => window.clearTimeout(timer));
    }
    if (tap === "next" || tap === "bulk" || tap === "bulkwa") {
      const steps =
        tap === "next"
          ? ["Not connected", "Save"]
          : tap === "bulk"
            ? ["Select", "", "", "Actions"]
            : [
                "Select",
                "",
                "",
                "Actions",
                "Send a WhatsApp message",
                "welcome lead",
                "Check who gets it",
              ];
      const timers = steps.map((text, index) =>
        window.setTimeout(
          () => {
            if (text) press(text);
            else
              document
                .querySelectorAll<HTMLButtonElement>(
                  'li button[aria-checked="false"]',
                )[0]
                ?.click();
          },
          900 + index * 300,
        ),
      );
      return () => timers.forEach((timer) => window.clearTimeout(timer));
    }
    if (tap !== "menu" && tap !== "change" && tap !== "new" && tap !== "views")
      return;
    const timer = window.setTimeout(
      () =>
        (tap === "menu"
          ? document.querySelector<HTMLButtonElement>(
              'button[aria-label="Leads settings"]',
            )
          : tap === "views"
            ? document.querySelector<HTMLButtonElement>(
                'button[aria-label^="Saved view"]',
              )
            : tap === "new"
              ? Array.from(
                  document.querySelectorAll<HTMLButtonElement>("button"),
                ).find(
                  (button) => button.textContent?.trim() === "New pipeline",
                )
              : Array.from(
                  document.querySelectorAll<HTMLButtonElement>(
                    'section[aria-label="Your kind of business"] button',
                  ),
                ).find((button) => button.textContent === "Change")
        )?.click(),
      900,
    );
    return () => window.clearTimeout(timer);
  }, []);
}

/** The fictional organisation, signed in, with its answers installed: for any
 * screen's fixture that reads the Lead Desk (Leads, and Settings since slice 5). */
export function FixtureWorkspace({ children }: { children: ReactNode }) {
  useState(install);
  return (
    <WorkspaceAccessContext.Provider
      value={{
        status: "ready",
        authenticated: true,
        context: { personId: OWNER, sessionId: SESSION, tenantId: TENANT },
        workspaces: [
          {
            tenant_id: TENANT,
            kind: "organisation",
            name: "Fictional Homes",
            role: "owner",
            sales_xray_enabled: true,
          },
        ],
        retry: () => {},
      }}
    >
      {children}
    </WorkspaceAccessContext.Provider>
  );
}

export function LeadsPreview() {
  useTap();
  return (
    <FixtureWorkspace>
      <Suspense fallback={null}>
        <LeadsRoute />
      </Suspense>
    </FixtureWorkspace>
  );
}
