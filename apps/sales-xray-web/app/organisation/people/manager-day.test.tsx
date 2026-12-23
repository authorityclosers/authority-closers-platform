import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { resetHomeReads } from "../../dashboard/home-load";
import { setKeptStoreForTests } from "../../shell/kept-data";
import type { TeamRow } from "../team/team-rows";
import { ManagerDay, messageChoices, taskTimes } from "./manager-day";

const notices = vi.hoisted(() => ({ notify: vi.fn(), dismissNotice: vi.fn() }));
vi.mock("../../notice-center", () => notices);
vi.mock("next/navigation", () => ({
  usePathname: () => "/organisation/people/x",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const id = (n: number) =>
  `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;
const lead = (n: number) =>
  `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;
const NAMES = ["Asha Menon", "Ravi Kumar", "Meera Shah"];

let late: number;
let away: number[];
let targets: unknown[];
let refuse: string | null;
let answered: unknown[] | null;
let noTeam: boolean;
let handed: Record<string, unknown>[];
let undone: { restored: number; skipped: number };
let sent: { url: string; method: string; body: Record<string, unknown> }[];
let asked: string[];
let host: HTMLDivElement;
let root: Root;

const side = (calls = 0, waiting = 0) => ({
  attempted: calls,
  connected: 0,
  talk_seconds: 0,
  leads_attempted: 0,
  reached: 0,
  interested: 0,
  meetings: 0,
  won: 0,
  worked_interested: 0,
  backlog: 0,
  eligible: 0,
  first_call_minutes: null,
  late: waiting,
  missed_calls: 0,
  not_called_back: 0,
});

function answer(url: string): unknown {
  if (url.startsWith("/v1/lead-desk/performance/sellers"))
    return {
      days: 1,
      start: "2026-12-23",
      end: "2026-12-23",
      team: true,
      sellers: NAMES.map((name, index) => ({
        person_id: id(index),
        name,
        inbound: side(index === 0 ? 12 : 3, index === 0 ? late : 0),
        cold: side(),
        breaks: [],
        unplanned_break_minutes: 0,
        first_call_at: null,
        last_call_at: new Date().toISOString(),
        tasks_late: 0,
        missing_recordings: 0,
      })),
      inbound: side(),
      cold: side(),
      missing_recordings: 0,
    };
  if (url === "/v1/lead-desk/targets/team") return { sellers: targets };
  if (url.startsWith("/v1/lead-desk/leads/bulk-jobs?given_from="))
    return { jobs: handed };
  if (url === "/v1/lead-desk/team" && noTeam) return null;
  if (url === "/v1/lead-desk/team")
    return {
      reps: NAMES.map((name, index) => ({
        person_id: id(index),
        name,
        role: "member",
        available: !away.includes(index),
        on_leave: away.includes(index),
        open_leads: 10 - index,
      })),
      settings: {},
    };
  if (url.startsWith("/v1/lead-desk/leads?")) {
    const offset = Number(
      new URL(url, "http://test").searchParams.get("offset") ?? 0,
    );
    // Two to a page, so one page is never taken for the whole list.
    const rows = Array.from({ length: late }, (_, n) => ({
      lead_id: lead(n),
    })).slice(offset, offset + 2);
    return {
      leads: rows,
      total: late,
      next_offset: offset + 2 < late ? offset + 2 : null,
    };
  }
  return null;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  late = 5;
  away = [];
  targets = [];
  refuse = null;
  answered = null;
  noTeam = false;
  handed = [];
  undone = { restored: 5, skipped: 0 };
  sent = [];
  asked = [];
  notices.notify.mockClear();
  resetHomeReads();
  setKeptStoreForTests(null);
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if ((init?.method ?? "GET") !== "GET") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sent.push({ url, method: init?.method ?? "", body });
        if (refuse) return json({ detail: refuse }, 403);
        if (url.endsWith("/leads/distribute"))
          return json({
            moved: (body.lead_ids as string[]).length,
            leads: (body.lead_ids as string[]).length,
            left: {},
            given: [],
            sources: {},
            cities: {},
            words: "",
            undo_until: "2099-01-01T18:30:00+00:00",
          });
        if (url.endsWith("/undo")) {
          handed = [];
          return json({ job_id: "x", ...undone });
        }
        if (url.endsWith("/targets/team"))
          return json({
            sellers: answered ?? [
              {
                person_id: id(0),
                targets: body.targets,
                progress: [
                  {
                    metric: "calls",
                    period: "day",
                    target: 40,
                    done: 12,
                    behind: false,
                  },
                ],
              },
            ],
          });
        return json({ task_id: lead(99) });
      }
      asked.push(url);
      const body = answer(url);
      return body ? json(body) : json({ detail: "Not found." }, 404);
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const settle = async () => {
  for (let turn = 0; turn < 12; turn += 1)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
};
const draw = async (person = 0) => {
  await act(async () =>
    root.render(<ManagerDay personId={id(person)} firstName="Asha" />),
  );
  await settle();
};
const press = async (feature: string, text?: string) => {
  const found = [
    ...document.querySelectorAll<HTMLElement>(`[data-sx-feature="${feature}"]`),
  ].find((item) => !text || item.textContent?.includes(text));
  expect(found, `${feature} ${text ?? ""}`).toBeTruthy();
  await act(async () => found!.click());
  await settle();
};
const type = async (feature: string, value: string) => {
  const box = document.querySelector<HTMLTextAreaElement>(
    `[data-sx-feature="${feature}"]`,
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(box, value);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

it("hands every late follow-up to one teammate, past the first page", async () => {
  await draw();
  expect(host.textContent).toContain("5 late follow-ups");
  await press("person_hand_over_open");
  // The fewest open leads first, and never the seller themselves.
  const names = [
    ...document.querySelectorAll('[data-sx-feature="person_hand_over_to"]'),
  ].map((item) => item.textContent);
  expect(names[1]).toContain("Meera Shah");
  expect(names.join()).not.toContain("Asha");
  await press("person_hand_over_to", "Meera Shah");
  await press("person_hand_over_save");
  // The very list Home's number opens.
  const list = new URL(
    asked.find((url) => url.startsWith("/v1/lead-desk/leads?"))!,
    "http://test",
  ).searchParams;
  expect(Object.fromEntries(list)).toMatchObject({
    scope: "team",
    owner: id(0),
    side: "inbound",
    view: "to_call",
    due: "late",
  });
  expect(sent).toHaveLength(1);
  expect(sent[0].url).toBe("/v1/lead-desk/leads/distribute");
  expect(sent[0].body).toMatchObject({
    sellers: [id(2)],
    spread_all: true,
    preview: false,
  });
  expect(sent[0].body.lead_ids).toEqual([0, 1, 2, 3, 4].map(lead));
  expect(notices.notify).toHaveBeenLastCalledWith(
    expect.objectContaining({ title: "5 leads with Meera Shah now" }),
  );
});

it("takes a hand-over back from its notice", async () => {
  await draw();
  await press("person_hand_over_open");
  await press("person_hand_over_to", "Meera Shah");
  await press("person_hand_over_save");
  const { action } = notices.notify.mock.lastCall![0] as {
    action: { label: string; run: () => void };
  };
  expect(action.label).toBe("Undo");
  undone = { restored: 3, skipped: 2 };
  await act(async () => action.run());
  await settle();
  // The very request that moved them is the one taken back.
  expect(sent[1].url).toBe(
    `/v1/lead-desk/leads/bulk-jobs/${sent[0].body.command_id}/undo`,
  );
  expect(notices.notify).toHaveBeenLastCalledWith(
    expect.objectContaining({
      title: "3 leads back with Asha",
      message: "2 leads were worked on or moved since, so they stay.",
    }),
  );
});

it("keeps the way back on the seller's page for the day", async () => {
  const job = (n: number, more = {}) => ({
    job_id: lead(70 + n),
    words: `${n} leads given to Meera Shah`,
    undoable: true,
    from_person_id: id(0),
    ...more,
  });
  handed = [job(5), job(4, { undoable: false })];
  await draw();
  const lines = () =>
    document.querySelectorAll('[data-sx-feature="person_hand_over_take_back"]');
  expect(host.textContent).toContain("5 leads given to Meera Shah");
  expect(lines()).toHaveLength(1);
  await press("person_hand_over_take_back");
  expect(sent[0].url).toBe(`/v1/lead-desk/leads/bulk-jobs/${lead(75)}/undo`);
  expect(lines()).toHaveLength(0);
});

it("leaves the line when the leads could not come back", async () => {
  handed = [
    {
      job_id: lead(75),
      words: "5 leads given to Meera Shah",
      undoable: true,
      from_person_id: id(0),
    },
  ];
  refuse = "Try again in a moment.";
  await draw();
  await press("person_hand_over_take_back");
  expect(notices.notify).toHaveBeenLastCalledWith(
    expect.objectContaining({ tone: "error", message: refuse }),
  );
  expect(host.textContent).toContain("5 leads given to Meera Shah");
});

it("shares them over the whole team, without whoever is away", async () => {
  await draw();
  await press("person_hand_over_open");
  await press("person_hand_over_to", "The whole team");
  await press("person_hand_over_save");
  expect(sent[0].body.sellers).toEqual([id(2), id(1)]);
});

it("offers nobody who takes no leads, and says when nobody can", async () => {
  away = [1, 2];
  await draw();
  await press("person_hand_over_open");
  expect(document.body.textContent).toContain(
    "Nobody else is taking leads now.",
  );
  expect(
    document.querySelector('[data-sx-feature="person_hand_over_save"]'),
  ).toBeNull();
});

it("says what the server refused and moves nothing", async () => {
  refuse = "Only owners, admins and sales managers can do this.";
  await draw();
  await press("person_hand_over_open");
  await press("person_hand_over_to", "Ravi Kumar");
  await press("person_hand_over_save");
  expect(notices.notify).toHaveBeenLastCalledWith(
    expect.objectContaining({ tone: "error", message: refuse }),
  );
});

it("shows no hand-over while nothing is late", async () => {
  late = 0;
  await draw();
  expect(host.textContent).not.toContain("late");
  expect(host.textContent).toContain("No daily target");
});

it("sets this seller's target alone and shows it at once", async () => {
  await draw();
  await press("person_targets_open");
  await press("team_targets_pick", "40");
  await press("team_targets_save");
  expect(sent[0]).toMatchObject({
    url: "/v1/lead-desk/targets/team",
    method: "PUT",
    body: {
      person_ids: [id(0)],
      targets: [{ metric: "calls", period: "day", value: 40 }],
    },
  });
  expect(host.textContent).toContain("12 of 40 calls today");
});

it("gives a ready task, or one in the manager's own words", async () => {
  await draw();
  await press("person_task_open");
  const save = () =>
    document.querySelector<HTMLButtonElement>(
      '[data-sx-feature="person_task_save"]',
    )!;
  expect(save().disabled).toBe(true);
  await press("person_task_ready", "Listen to your last call");
  await press("person_task_when", "Tomorrow");
  await type("person_task_words", "Call the site visit leads back");
  await press("person_task_save");
  expect(sent[0]).toMatchObject({
    url: "/v1/lead-desk/tasks",
    method: "POST",
    body: {
      owner_person_id: id(0),
      kind: "other",
      title: "Call the site visit leads back",
    },
  });
  expect(notices.notify).toHaveBeenLastCalledWith(
    expect.objectContaining({ title: "The task is on Asha's list" }),
  );
});

it("prepares the message, and WhatsApp asks who to", async () => {
  await draw();
  await press("person_message_write");
  const link = () =>
    document.querySelector<HTMLAnchorElement>(
      '[data-sx-feature="person_message_open"]',
    )!;
  const said = () => new URL(link().href).searchParams.get("text");
  expect(said()).toBe(
    "Hi Asha, 5 follow-ups are late. Please call them first.",
  );
  await press("person_message_kind", "Praise");
  expect(said()).toBe("Well done, Asha! 12 calls today. Keep it up.");
  await type("person_message_words", "See you at 6");
  expect(said()).toBe("See you at 6");
  expect(new URL(link().href).pathname).toBe("/");
});

it("draws nothing for somebody who works no leads", async () => {
  await draw(7);
  expect(host.textContent).toBe("");
});

it("offers this evening only while there is time left for it", () => {
  const at = (time: string) => Date.parse(`2026-12-23T${time}:00+05:30`);
  expect(taskTimes(at("11:00")).map((time) => time.at.toISOString())).toEqual([
    "2026-12-23T12:30:00.000Z",
    "2026-12-24T05:00:00.000Z",
  ]);
  expect(taskTimes(at("17:45")).map((time) => time.key)).toEqual(["tomorrow"]);
  // Past midnight in India, still yesterday in UTC.
  expect(taskTimes(at("00:30"))[0].at.toISOString()).toBe(
    "2026-12-23T12:30:00.000Z",
  );
});

it("praises first where the day is good, and never invents calls", () => {
  const row: TeamRow = {
    personId: id(0),
    name: "Asha Menon",
    photo: null,
    calls: 0,
    talked: 0,
    late: 0,
    target: null,
    behind: false,
    onLeave: false,
    status: "",
    needs: [],
  };
  const [first, second] = messageChoices(row, "Asha");
  expect(first.text).toBe("Well done, Asha! Good work. Keep it up.");
  expect(second.text).toBe(
    "Hi Asha, no calls yet today. Need any help to start?",
  );
  expect(
    messageChoices({ ...row, calls: 41, target: 40 }, "Asha")[0].text,
  ).toBe("Well done, Asha! 41 calls today, target done. Keep it up.");
  expect(
    messageChoices({ ...row, late: 1, needs: ["late"] }, "Asha")[0].text,
  ).toBe("Hi Asha, 1 follow-up is late. Please call it first.");
});

it("shows a target that was taken away as gone", async () => {
  targets = [
    {
      person_id: id(0),
      targets: [{ metric: "calls", period: "day", value: 5 }],
      progress: [
        { metric: "calls", period: "day", target: 5, done: 12, behind: false },
      ],
    },
  ];
  // The server names everyone who has a target; this seller has none now.
  answered = [];
  await draw();
  expect(host.textContent).toContain("12 of 5 calls today");
  await press("person_targets_open");
  await press("team_targets_less");
  await press("team_targets_save");
  expect(sent[0].body.targets).toEqual([
    { metric: "calls", period: "day", value: 0 },
  ]);
  expect(host.textContent).toContain("No daily target");
});

it("offers no hand over while the team's list didn't load", async () => {
  noTeam = true;
  await draw();
  expect(host.textContent).toContain("5 late follow-ups");
  expect(
    document.querySelector('[data-sx-feature="person_hand_over_open"]'),
  ).toBeNull();
});

it("asks for the same task as one request, and for another as another", async () => {
  await draw();
  refuse = "The server is busy. Try again.";
  await press("person_task_open");
  await press("person_task_ready", "Call every late follow-up first");
  await press("person_task_save");
  await press("person_task_save");
  await press("person_task_ready", "Practise your opening");
  refuse = null;
  await press("person_task_save");
  const ids = sent.map((item) => item.body.command_id);
  expect(ids).toHaveLength(3);
  expect(ids[1]).toBe(ids[0]);
  expect(ids[2]).not.toBe(ids[0]);
});
