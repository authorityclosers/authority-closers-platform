// @vitest-environment happy-dom
/**
 * Calls (sx-redesign pick 08-calls, 21 Nov 2026) on Reports V4 (Dipak's spec,
 * 13 Nov 2026): the hero, the switch, the day groups, and every check in the
 * spec's section 25, on the real page, sheet and calendar with fictional
 * reports from the list API.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  prefetch: vi.fn(),
}));
const api = vi.hoisted(() => ({ acquisition: vi.fn() }));
const access = vi.hoisted(() => ({
  kind: "organisation" as string,
  personId: "00000000-0000-4000-8000-0000000000a1",
  sessionId: "00000000-0000-4000-8000-0000000000a2",
  tenantId: "00000000-0000-4000-8000-0000000000a3",
}));
const handOff = vi.hoisted(() => ({ files: [] as File[] }));
const phone = vi.hoisted(() => ({ native: false, health: vi.fn() }));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string;
    children: React.ReactNode;
  }) => (
    <a {...props} href={href}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(window.location.search),
  usePathname: () => window.location.pathname,
}));
vi.mock("../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: React.ReactNode }) => (
    <div data-shell="">{children}</div>
  ),
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    authenticated: true,
    status: "ready",
    context: {
      personId: access.personId,
      sessionId: access.sessionId,
      tenantId: access.tenantId,
    },
    workspaces: [{ tenant_id: access.tenantId, kind: access.kind }],
  }),
}));
vi.mock("../capture-setup/recording-check", () => ({
  RecordingLine: () => null,
}));
vi.mock("../leads/native-phone", async (original) => ({
  ...(await original<typeof import("../leads/native-phone")>()),
  inPhoneApp: () => phone.native,
  recordingHealth: phone.health,
  onPhoneSignal: () => () => {},
}));
vi.mock("../calls/phone-calls", () => ({
  callsFilter: (params: URLSearchParams) =>
    params.get("day") ? { day: params.get("day") } : null,
  PhoneCalls: ({ filter }: { filter: unknown }) => (
    <section data-phone-calls={filter ? "filtered" : "all"} />
  ),
}));
vi.mock("../calls/old-calls/old-calls-card", () => ({
  OldCallsCard: () => <div data-old-calls="" />,
}));
vi.mock("../display-clock", () => ({
  useDisplayDates: () => ({
    locale: "en-IN",
    timeZone: "Asia/Kolkata",
    today: "2026-11-13",
  }),
}));
vi.mock("../notice-center", () => ({
  notify: vi.fn(),
  dismissNotice: vi.fn(),
}));
vi.mock("../acquisition-client", async (original) => ({
  ...(await original<typeof import("../acquisition-client")>()),
  acquisition: api.acquisition,
}));
vi.mock("./upload-handoff", async (original) => ({
  ...(await original<typeof import("./upload-handoff")>()),
  handOverRecording: (...files: File[]) => handOff.files.push(...files),
}));

import { notify } from "../notice-center";
import { AcquisitionError } from "../acquisition-client";
import {
  callsCsv,
  countWords,
  dialShare,
  firstName,
  moreWords,
  nextStepOf,
  OUTCOME_WORD,
  ReportLibrary,
  verdictLine,
  talkWords,
} from "./report-library";
import { setKeptStoreForTests, type KeptStore } from "../shell/kept-data";
import { STEP_KEY } from "../shell/step-back";
import { forgetReports } from "./report-rows";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

type Fixture = {
  n: number;
  at: string;
  name?: string;
  title?: string;
  upload: "auto" | "manual";
  side: "inbound" | "cold" | null;
  saved?: boolean;
  summary?: string;
  /** No report yet: never analysed, so it needs review. */
  waiting?: boolean;
  outcome?: string | null;
};

/** Fictional reports; times in UTC (India is 5:30 ahead). */
const FIXTURES: Fixture[] = [
  {
    n: 1,
    at: "2026-11-13T13:10:00Z",
    name: "rohit example",
    title: "Discovery call",
    upload: "auto",
    side: "inbound",
    summary: "Good connection. The business impact needed more exploration.",
  },
  {
    n: 2,
    at: "2026-11-13T08:45:00Z",
    name: "priya fictional",
    upload: "auto",
    side: "inbound",
    saved: true,
  },
  {
    n: 3,
    at: "2026-11-12T12:40:00Z",
    title: "Pricing discussion",
    upload: "manual",
    side: null,
  },
  {
    n: 4,
    at: "2026-11-11T11:15:00Z",
    name: "aarav sample",
    upload: "auto",
    side: "cold",
  },
  {
    n: 5,
    at: "2026-11-05T07:05:00Z",
    name: "neha sample",
    upload: "manual",
    side: "inbound",
    waiting: true,
  },
  {
    n: 6,
    at: "2026-11-01T04:30:00Z",
    name: "ravi sample",
    upload: "auto",
    side: "cold",
    saved: true,
  },
];

function submission(fixture: Fixture) {
  return {
    submission_id: id(fixture.n),
    created_at: fixture.at,
    duration_seconds: 21 * 60 + 4,
    state: fixture.waiting ? "awaiting_upload" : "report_ready",
    has_report: !fixture.waiting,
    display_name: fixture.title ?? null,
    display_name_revision: fixture.title ? 1 : 0,
    summary: {
      outcome: fixture.outcome === undefined ? "follow_up" : fixture.outcome,
      assessment: fixture.summary ?? null,
      fix_first: null,
      next_focus: null,
      strengths: 1,
      missed: 0,
    },
    ...(fixture.name
      ? {
          lead: {
            lead_id: id(100 + fixture.n),
            name: fixture.name,
            stage: "follow_up",
            step: null,
            pipeline: "main",
          },
        }
      : {}),
    upload: fixture.upload,
    lead_side: fixture.side,
    saved: fixture.saved ?? false,
  };
}

let root: Root;
let host: HTMLDivElement;

const width = (px: number) =>
  (
    window as unknown as {
      happyDOM: { setViewport: (size: { width: number }) => void };
    }
  ).happyDOM.setViewport({ width: px });
/** The phone's list; a computer's has its own checks (desk-calls.test.tsx). */
const onPhone = () => width(390);
const onComputer = () => width(1280);

beforeEach(() => {
  vi.mocked(notify).mockClear();
  onPhone();
  forgetReports();
  setKeptStoreForTests(null);
  access.kind = "organisation";
  handOff.files = [];
  phone.native = false;
  phone.health.mockReset();
  phone.health.mockResolvedValue({
    state: "permission_lost",
    cause: "folder_access_lost",
    title: "Folder access lost",
    body: "Choose the folder again.",
    fix: "folder",
    consecutiveMisses: 3,
    lastFoundAt: null,
    checkedAt: 1234,
  });
  for (const spy of Object.values(router)) spy.mockReset();
  api.acquisition.mockReset();
  api.acquisition.mockImplementation(
    async (path: string, init?: RequestInit) => {
      if (init?.method === "PUT") return JSON.parse(String(init.body));
      expect(path).toContain("order=newest");
      expect(path).toContain("include_kind=true");
      expect(path).toContain("include_saved=true");
      // Two pages, oldest last, as the server pages them.
      if (!path.includes("before="))
        return {
          submissions: FIXTURES.slice(0, 4).map(submission),
          next_cursor: id(4),
        };
      return {
        submissions: FIXTURES.slice(4).map(submission),
        next_cursor: null,
      };
    },
  );
  window.history.replaceState(null, "", "/analysis/calls");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const flush = () =>
  act(async () => {
    for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0));
  });

async function open(address = "/analysis/calls") {
  window.history.replaceState(null, "", address);
  await act(async () => root.render(<ReportLibrary />));
  await flush();
}

it.each([
  "/analysis/calls",
  "/analysis/calls?view=calls",
  "/analysis/calls?day=2026-11-13",
])(
  "shows the phone's recording status in the active Calls view %s",
  async (address) => {
    phone.native = true;
    await open(address);
    expect(
      host.querySelector('[data-state="permission_lost"]')?.textContent,
    ).toContain("Folder access lost");
    expect(host.textContent).toContain("3 consecutive calls");
    expect(host.textContent).toContain("Choose folder");
    expect(phone.health).toHaveBeenCalledExactlyOnceWith(
      "00000000-0000-4000-8000-0000000000a3:00000000-0000-4000-8000-0000000000a1",
    );
  },
);

it("keeps the recording status over a number's calls on a phone, whose own head has the way back", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  phone.native = true;
  await open("/analysis/calls?day=today");
  expect(host.querySelector('[data-reports-calls="day"]')).not.toBeNull();
  expect(
    host.querySelector('[data-state="permission_lost"]')?.textContent,
  ).toContain("Choose the folder again.");
  expect(host.textContent).not.toContain("Back to Calls");
});

it.each(["/analysis/calls", "/analysis/calls?view=calls"])(
  "keeps phone-only recording status out of the web Calls view %s",
  async (address) => {
    await open(address);
    expect(host.querySelector('[data-state="permission_lost"]')).toBeNull();
    expect(host.textContent).not.toContain("This phone has no recorder");
    expect(phone.health).not.toHaveBeenCalled();
  },
);

const $ = <T extends Element = HTMLElement>(selector: string) =>
  host.querySelector<T>(selector);
const all = <T extends Element = HTMLElement>(selector: string) =>
  Array.from(host.querySelectorAll<T>(selector));
const byText = (selector: string, text: string) =>
  all<HTMLElement>(selector).find((node) => node.textContent?.trim() === text);
const cards = () =>
  all("[data-report-card]").map((card) =>
    card.getAttribute("data-report-card"),
  );
const click = (node: Element | null | undefined) =>
  act(async () => (node as HTMLElement).click());
const count = () => $("[data-report-count]")?.textContent;
const sheet = () => $('[data-filter-sheet="open"]');
const applyButton = () => $<HTMLButtonElement>("[data-apply]");

async function type(value: string) {
  const input = $<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function openFilters() {
  await click($('button[aria-label^="Filters"]'));
  await flush();
}

/** The Lead type picker's button: its name is hidden text inside it. */
const leadTypeButton = () =>
  all<HTMLButtonElement>("button").find((button) =>
    button.textContent?.startsWith("Lead type "),
  );

async function chooseLeadType(label: string) {
  await click(leadTypeButton());
  await click(
    all('[role="option"]').find((row) => row.textContent?.includes(label)),
  );
}

describe("Calls page", () => {
  it("opens on every call, with no view switch under the hero", async () => {
    await open();
    expect($('[role="tablist"]')).toBeNull();
    expect($("[data-view-chip]")).toBeNull();
    expect($("h1")?.textContent).toBe("Calls");
  });

  it("leads with the reports ready; a call that needs a look is a small link", async () => {
    await open();
    const hero = $("[data-calls-hero]")!;
    expect(hero.getAttribute("data-calls-hero")).toBe("review");
    expect(hero.querySelector("h2")?.textContent).toBe("5 reports");
    await click($("[data-needs-link]"));
    expect($("[data-view-chip]")?.getAttribute("data-view-chip")).toBe(
      "review",
    );
    expect(cards()).toEqual([id(5)]);
    expect(
      $(`[data-report-card="${id(5)}"] [data-report-status]`)?.textContent,
    ).toBe("Needs review");
    // The chip clears it back to every call.
    await click($("[data-view-chip]"));
    expect($("[data-view-chip]")).toBeNull();
    // Analyse a call opens the file picker right in the card.
    const input = $<HTMLInputElement>(
      "[data-calls-hero] [data-recording-input]",
    )!;
    const picked = vi.spyOn(input, "click");
    await click(byText("button", "Analyse a call"));
    expect(picked).toHaveBeenCalled();
  });

  it("counts the reports ready when nothing waits, and the button is Analyse a call", async () => {
    api.acquisition.mockImplementation(async () => ({
      submissions: FIXTURES.slice(0, 2).map(submission),
      next_cursor: null,
    }));
    await open();
    const hero = $("[data-calls-hero]")!;
    expect(hero.getAttribute("data-calls-hero")).toBe("ready");
    expect(hero.querySelector("h2")?.textContent).toBe("2 reports");
    expect($("[data-analyse-link]")).toBeNull();
    // Analyse a call opens the file picker right in the card; the chosen
    // recording goes straight to New analysis (no screen between).
    const input = hero.querySelector<HTMLInputElement>(
      "[data-recording-input]",
    )!;
    const picked = vi.spyOn(input, "click");
    await click(byText("button", "Analyse a call"));
    expect(picked).toHaveBeenCalled();
    const file = new File([new Uint8Array([1, 2, 3])], "call.m4a", {
      type: "audio/mp4",
    });
    Object.defineProperty(input, "files", { value: [file] });
    await act(async () =>
      input.dispatchEvent(new Event("change", { bubbles: true })),
    );
    expect(handOff.files).toEqual([file]);
    expect(router.push).toHaveBeenCalledWith("/analysis/new");
  });

  it("takes many recordings at once, dropped on the card or picked", async () => {
    await open();
    const hero = $("[data-calls-hero]")!;
    expect(
      hero.querySelector<HTMLInputElement>("[data-recording-input]")?.multiple,
    ).toBe(true);
    const files = ["one.m4a", "two.mp3"].map(
      (name) => new File([new Uint8Array([1])], name, { type: "audio/mp4" }),
    );
    const drag = (kind: string) => {
      const event = new Event(kind, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", {
        value: { files, types: ["Files"], dropEffect: "none" },
      });
      return act(async () => void hero.dispatchEvent(event));
    };
    await drag("dragenter");
    await drag("dragover");
    expect(hero.hasAttribute("data-dropping")).toBe(true);
    await drag("drop");
    expect(hero.hasAttribute("data-dropping")).toBe(false);
    expect(handOff.files).toEqual(files);
    expect(router.push).toHaveBeenCalledWith("/analysis/new");
  });

  it("never says how many calls there are when they did not load", () => {
    const load = { rows: [], complete: false };
    expect(countWords({ ...load, status: "error" }, 0)).toBeNull();
    // Nor while they are on their way: no "Calls 0" that then jumps to 269.
    expect(countWords({ ...load, status: "loading" }, 0)).toBeNull();
    expect(countWords({ ...load, status: "ready" }, 100)).toBe("100+");
    expect(
      countWords({ rows: [], complete: true, status: "ready" }, 1240),
    ).toBe("1,240");
  });

  it("exports the calls on screen: the search, the filters and the dates", async () => {
    const saved: Blob[] = [];
    const url = vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      saved.push(blob as Blob);
      return "blob:calls";
    });
    await open();
    await type("ROHIT");
    const names: string[] = [];
    const press = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        names.push(this.download);
      });
    await click($('[data-sx-feature="calls_export"]'));
    press.mockRestore();
    url.mockRestore();
    // Excel reads Hindi names as written only with the mark at the front.
    expect(
      [...new Uint8Array(await saved[0]!.arrayBuffer())].slice(0, 3),
    ).toEqual([0xef, 0xbb, 0xbf]);
    const lines = (await saved[0]!.text()).split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('"Rohit Example"');
    expect(names).toEqual(["calls-2026-11-13-to-2026-11-13.csv"]);
  });

  it("ends a call's line at its time when it names no seller", async () => {
    api.acquisition.mockImplementation(async () => ({
      submissions: [
        {
          ...submission(FIXTURES[0]!),
          owner_person_id: id(77),
          owner_name: "Fictional Seller",
        },
        submission(FIXTURES[1]!),
      ],
      next_cursor: null,
    }));
    await open();
    const lines = all('[class*="rowMeta"]');
    // The dot after the time is drawn only for a line with a seller after it.
    expect(lines.map((line) => line.hasAttribute("data-owned"))).toEqual([
      true,
      false,
    ]);
    expect(all('[class*="chipOwner"]')).toHaveLength(1);
  });

  it("writes one plain row a call", () => {
    expect(
      callsCsv(
        [
          {
            id: id(9),
            createdAt: "2026-11-05T09:00:00Z",
            createdMs: 0,
            day: "2026-11-05",
            prospect: "=Aarav Sample",
            topic: "Discovery call",
            summary: null,
            durationSeconds: 90,
            status: "Report ready",
            ready: true,
            active: false,
            source: "manual",
            saved: false,
            owner: null,
          },
        ],
        "https://calls.test",
      ).split("\n"),
    ).toEqual([
      '"Lead","Call","Date","Length (min)","Lead type","Report","Link"',
      `"'=Aarav Sample","Discovery call","2026-11-05","1.5","Manually Uploaded","Ready","https://calls.test/analysis/calls/${id(9)}"`,
    ]);
  });

  it("opens a link to the reports on the switch's Reports, with no second name for them", async () => {
    await open("/analysis/calls?tab=ready");
    const chosen = () =>
      $('[data-sx-feature="calls_list_switch"] [aria-checked="true"]');
    expect(chosen()?.textContent).toMatch(/^Reports/);
    expect($("[data-view-chip]")).toBeNull();
    expect(host.textContent).not.toContain("Reports ready");
    expect(all("[data-report-item]").length).toBeGreaterThan(0);
    expect(all("[data-report-card]")).toHaveLength(0);
    // The switch's own address is the link's, so a side list keeps its place.
    await click($('[data-sx-value="calls"]'));
    expect(window.location.search).toBe("");
    await click($('[data-sx-value="reports"]'));
    expect(window.location.search).toBe("?tab=ready");
  });

  it("names the reports on a computer, which has no switch, with a chip that clears them", async () => {
    vi.unstubAllGlobals();
    onComputer();
    await open("/analysis/calls?tab=ready");
    const chip = () => $('[data-view-chip="ready"]');
    expect(chip()?.textContent).toBe("Reports");
    expect(cards()).toEqual([1, 2, 3, 4, 6].map(id));
    expect(all("[data-report-item]")).toHaveLength(0);
    await click(chip());
    expect(chip()).toBeNull();
    expect(cards()).toHaveLength(FIXTURES.length);
    expect(window.location.search).toBe("");
  });

  it("groups the calls under their day, newest first", async () => {
    await open();
    expect(cards()).toEqual(FIXTURES.map((fixture) => id(fixture.n)));
    expect(all("h2[id^=calls-day-]").map((h) => h.textContent)).toEqual([
      "Today",
      "Yesterday",
      "11 Nov",
      "5 Nov",
      "1 Nov",
    ]);
    // Each day says how many calls and how long in all (16 Dec 2026).
    for (const words of all("h2[id^=calls-day-] + span").map(
      (strip) => strip.textContent,
    ))
      expect(words).toMatch(/^\d+ calls? · \d+ (min|sec|h)/);
  });

  it("counts a whole day in its heading, even past the first page of calls", async () => {
    api.acquisition.mockImplementation(async () => ({
      submissions: Array.from({ length: 25 }, (_, k) =>
        submission({
          n: 200 + k,
          at: `2026-11-13T${String(13 - Math.floor(k / 4)).padStart(2, "0")}:${String((k % 4) * 10).padStart(2, "0")}:00Z`,
          upload: "auto",
          side: "inbound",
        }),
      ),
      next_cursor: null,
    }));
    await open();
    expect(cards()).toHaveLength(20);
    expect(all("h2[id^=calls-day-]").map((h) => h.textContent)).toEqual([
      "Today",
    ]);
    // 25 calls of 21 min 4 sec: the heading counts all of them, not the 20 shown.
    expect($("h2[id^=calls-day-] + span")?.textContent).toBe(
      "25 calls · 8 h 47 min",
    );
  });

  it("groups a report by what happens next, and never makes Won or Lost from AI signals", () => {
    // Only a person records Won or Lost (callOutcome; Codex review on #837):
    // an AI "closed" or "no sale", or a "Won:"/"Lost:" verdict, is Other.
    expect(nextStepOf({ outcome: "closed", summary: null })).toBe("other");
    expect(nextStepOf({ outcome: "no_sale", summary: null })).toBe("other");
    expect(nextStepOf({ outcome: null, summary: "Won: Buyer signed" })).toBe(
      "other",
    );
    expect(nextStepOf({ outcome: null, summary: "Lost: Buyer declines" })).toBe(
      "other",
    );
    // A decision put off is not a meeting booked.
    expect(nextStepOf({ outcome: "future_date", summary: null })).toBe("later");
    expect(
      nextStepOf({
        outcome: null,
        summary: "Follow-up Set: Buyer wants a review",
      }),
    ).toBe("follow_up");
    expect(
      nextStepOf({ outcome: null, summary: "Meeting Booked: Buyer agreed" }),
    ).toBe("follow_up");
    expect(nextStepOf({ outcome: "disqualified", summary: null })).toBe(
      "not_fit",
    );
    expect(nextStepOf({ outcome: "unclear", summary: null })).toBe("unclear");
    expect(nextStepOf({ outcome: null, summary: "A plain summary" })).toBe(
      "other",
    );
    expect(nextStepOf({ outcome: null, summary: null })).toBe("other");
  });

  it("never puts an AI-made Won or Lost chip on a call row", () => {
    // closed / no_sale are the analysis' kinds; only a person records Won or
    // Lost, so those rows show no outcome chip at all.
    expect(OUTCOME_WORD.closed).toBeUndefined();
    expect(OUTCOME_WORD.no_sale).toBeUndefined();
    const words = Object.values(OUTCOME_WORD).map((item) => item.word);
    expect(words).not.toContain("Won");
    expect(words).not.toContain("Lost");
    expect(OUTCOME_WORD.follow_up).toEqual({
      word: "Follow-up",
      tone: "action",
    });
    expect(OUTCOME_WORD.disqualified).toEqual({
      word: "Not a fit",
      tone: "muted",
    });
    // A decision put off is not a meeting booked.
    expect(OUTCOME_WORD.future_date.word).toBe("Decision later");
  });

  it("shows what the buyer decided without the verdict word", () => {
    expect(verdictLine("Lost: buyer declines the service")).toBe(
      "Buyer declines the service",
    );
    expect(verdictLine("A plain summary")).toBe("A plain summary");
    expect(verdictLine("The buyer said: call me in March")).toBe(
      "The buyer said: call me in March",
    );
    expect(verdictLine(null)).toBeNull();
  });

  it("switches Calls to Reports, which lists only calls with a report", async () => {
    await open("/analysis/calls?tab=reports");
    const items = all("[data-report-item]");
    expect(items.length).toBeGreaterThan(0);
    expect(all("[data-report-card]")).toHaveLength(0);
    expect(all("[data-step]").length).toBeGreaterThan(0);
  });

  it("counts the calls on the switch, and the reports once: on the card above", async () => {
    await open();
    const sides = all("[role=radio]").map((side) => side.textContent ?? "");
    expect(sides.some((side) => /^Calls\s*\d/.test(side))).toBe(true);
    expect(sides).toContain("Reports");
  });

  it("says how many calls the next page adds", () => {
    expect(moreWords(45)).toBe("Show 20 more calls");
    expect(moreWords(3)).toBe("Show 3 more calls");
    expect(moreWords(1)).toBe("Show 1 more call");
  });

  it("ends a fully loaded list with every call counted", async () => {
    await open();
    const end = all("[data-calls-end]");
    expect(end).toHaveLength(1);
    expect(end[0].textContent).toMatch(/^That.s every call\d+ calls? · /);
    // Not under a search: those are only the calls that match it.
    await type("rohit");
    expect(cards()).toHaveLength(1);
    expect(all("[data-calls-end]")).toHaveLength(0);
  });

  it("says how many reports came this week, never how many calls", async () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-11-13T15:00:00Z"),
    });
    try {
      const [ready, , , , waiting, old] = FIXTURES;
      const list = (fixtures: Fixture[]) =>
        api.acquisition.mockImplementation(async () => ({
          submissions: fixtures.map(submission),
          next_cursor: null,
        }));
      list([ready, { ...waiting, at: "2026-11-12T07:05:00Z" }, old]);
      await open();
      const hero = () => $("[data-calls-hero]")!.textContent;
      expect(hero()).toContain("2 reports");
      expect(hero()).toContain("+1 this week");
      // A week without one says nothing, not "+0".
      await act(async () => root.unmount());
      root = createRoot(host);
      forgetReports();
      list([old]);
      await open();
      expect(hero()).toContain("1 report");
      expect(hero()).not.toContain("this week");
    } finally {
      vi.useRealTimers();
    }
  });

  it("names the seller by first name on a call row", () => {
    expect(firstName("Priya Deshmukh")).toBe("Priya");
    expect(firstName("  Vikram  Ramakrishnan ")).toBe("Vikram");
    expect(firstName("Farah")).toBe("Farah");
  });

  it("fills the length dial on a half-hour curve, so short calls still read", () => {
    expect(dialShare(0)).toBe(0);
    expect(dialShare(180)).toBeCloseTo(0.32, 2);
    expect(dialShare(600)).toBeCloseTo(0.58, 2);
    expect(dialShare(1800)).toBe(1);
    expect(dialShare(5400)).toBe(1);
  });

  it("puts a day's talk time in minutes, then hours", () => {
    expect(talkWords(45)).toBe("45 sec");
    expect(talkWords(20 * 60)).toBe("20 min");
    expect(talkWords(60 * 60)).toBe("1 h");
    expect(talkWords(75 * 60)).toBe("1 h 15 min");
  });

  it("keeps the phone's own calls and Find my old calls a tap away in a workspace", async () => {
    await open();
    expect(
      $<HTMLAnchorElement>("[data-your-calls]")?.getAttribute("href"),
    ).toBe("/analysis/calls?view=calls");
    expect($("[data-old-calls]")).not.toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);
    await open("/analysis/calls?view=calls");
    expect($("[data-phone-calls]")?.getAttribute("data-phone-calls")).toBe(
      "all",
    );
    // A number from Home or Team still opens that day's calls.
    await act(async () => root.unmount());
    root = createRoot(host);
    await open("/analysis/calls?day=today&outcome=connected");
    expect($("[data-phone-calls]")?.getAttribute("data-phone-calls")).toBe(
      "filtered",
    );
  });

  it("has no phone calls link in a personal workspace", async () => {
    access.kind = "personal";
    await open();
    expect($("[data-your-calls]")).toBeNull();
  });
});

describe("Call rows", () => {
  it("searches while typing, any case, and the count follows", async () => {
    await open();
    expect(count()).toBeUndefined();
    await type("ROHIT");
    expect(cards()).toEqual([id(1)]);
    expect(count()).toBe("1 of 6 calls");
    await type("pricing");
    expect(cards()).toEqual([id(3)]);
    await type("");
    expect(cards()).toHaveLength(6);
  });

  it("opens each row's own report", async () => {
    await open();
    for (const fixture of FIXTURES) {
      const card = $(`[data-report-card="${id(fixture.n)}"]`)!;
      expect(card.querySelector("a")?.getAttribute("href")).toBe(
        `/analysis/calls/${id(fixture.n)}/story`,
      );
    }
    const first = $(`[data-report-card="${id(1)}"]`)!;
    expect(first.querySelector("h3")?.textContent).toBe("Rohit Example");
    expect(first.querySelector("a")?.getAttribute("aria-label")).toBe(
      "Rohit Example · Discovery call",
    );
    expect(first.textContent).toContain("21 min 4 s · 6:40 pm");
    // How it ended in one word, then the report.
    expect(
      Array.from(first.querySelectorAll("[data-tone]"), (n) => n.textContent),
    ).toEqual(["RE", "Follow-up", "Report ready"]);
    const manual = $(`[data-report-card="${id(3)}"]`)!;
    expect(manual.querySelector("h3")?.textContent).toBe("Pricing discussion");
  });

  it("saves a report for this person, and the row says so", async () => {
    await open();
    const save = $(`[data-report-card="${id(4)}"] button[aria-pressed]`)!;
    expect(save.getAttribute("aria-pressed")).toBe("false");
    await click(save);
    await flush();
    expect(api.acquisition).toHaveBeenCalledWith(
      `/submissions/${id(4)}/saved`,
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ saved: true }),
      }),
    );
    expect(
      $(`[data-report-card="${id(4)}"] button[aria-pressed]`)?.getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
  });
});

describe("Filters: lead type", () => {
  it("opens the sheet with All lead types chosen", async () => {
    await open();
    await openFilters();
    expect(sheet()).not.toBeNull();
    expect(host.textContent).toContain("Filter calls");
    expect(leadTypeButton()?.textContent).toContain("All lead types");
    expect(applyButton()?.textContent).toBe("Show all calls");
  });

  for (const [label, expected] of [
    ["Inbound leads (Auto-uploaded)", [1, 2]],
    ["Cold leads (Auto-uploaded)", [4, 6]],
    ["Manually Uploaded", [3, 5]],
    ["Saved Reports", [2, 6]],
  ] as const) {
    it(`shows only ${label}`, async () => {
      await open();
      await openFilters();
      await chooseLeadType(label);
      expect(applyButton()?.textContent).toBe(`Show ${expected.length} calls`);
      await click(applyButton());
      await flush();
      expect(sheet()).toBeNull();
      expect(cards()).toEqual(expected.map(id));
      expect(count()).toBe(`${expected.length} of 6 calls · Filtered`);
      expect(
        $('button[aria-label^="Filters"]')?.getAttribute("aria-label"),
      ).toBe("Filters, 1 active filter");
      expect($('[aria-label="Applied filters"]')?.textContent).toContain(label);
    });
  }
});

describe("Filters: date range", () => {
  /** The calendar unfolds at a tap on From. */
  const unfold = () => click($('[data-slot="from"]'));

  it("keeps the calendar folded until From or To is tapped", async () => {
    await open();
    await openFilters();
    // The sheet opens at its two choices, with nothing to clear yet.
    expect($("[data-calendar]")).toBeNull();
    expect($("[data-date-hint]")).toBeNull();
    expect(byText("button", "Clear dates")).toBeFalsy();
    expect(all('[data-slot][aria-pressed="true"]')).toHaveLength(0);
    await click($('[data-slot="to"]'));
    expect($("[data-calendar]")).not.toBeNull();
    expect($('[data-slot="to"]')?.getAttribute("aria-pressed")).toBe("true");
    expect($("[data-date-hint]")?.textContent).toContain("Tap a start date");
    // Reset all folds it again.
    await click(byText("button", "Reset all"));
    expect($("[data-calendar]")).toBeNull();
  });

  it("opens on the current month and moves between months", async () => {
    await open();
    await openFilters();
    await unfold();
    expect($("[data-calendar-month]")?.textContent).toBe("November 2026");
    await click($('button[aria-label="Previous month"]'));
    expect($("[data-calendar-month]")?.textContent).toBe("October 2026");
    await click($('button[aria-label="Next month"]'));
    await click($('button[aria-label="Next month"]'));
    expect($("[data-calendar-month]")?.textContent).toBe("December 2026");
  });

  it("selects From and To, highlights the range, includes both days", async () => {
    await open();
    await openFilters();
    await unfold();
    await click($('[data-day="2026-11-05"]'));
    expect($('[data-slot="from"]')?.textContent).toContain("5 Nov 2026");
    await click($('[data-day="2026-11-12"]'));
    expect($('[data-slot="to"]')?.textContent).toContain("12 Nov 2026");
    expect($('[data-day="2026-11-05"]')?.hasAttribute("data-edge")).toBe(true);
    expect($('[data-day="2026-11-12"]')?.hasAttribute("data-edge")).toBe(true);
    expect(
      all("[data-between]").map((day) => day.getAttribute("data-day")),
    ).toEqual([
      "2026-11-06",
      "2026-11-07",
      "2026-11-08",
      "2026-11-09",
      "2026-11-10",
      "2026-11-11",
    ]);
    expect(applyButton()?.textContent).toBe("Show 3 calls");
    await click(applyButton());
    await flush();
    // 5 Nov 12:35 IST and 12 Nov 18:10 IST are the edges, both shown.
    expect(cards()).toEqual([id(3), id(4), id(5)]);
    expect($('[aria-label="Applied filters"]')?.textContent).toContain(
      "5 Nov – 12 Nov 2026",
    );
  });

  it("takes the calendar's whole month in one tap, today its last day", async () => {
    await open();
    await openFilters();
    expect(byText("button", "All of November")).toBeFalsy();
    await unfold();
    await click(byText("button", "All of November"));
    expect($('[data-slot="from"]')?.textContent).toContain("1 Nov 2026");
    expect(byText("button", "All of November")).toBeFalsy();
    await click($('button[aria-label="Previous month"]'));
    await click(byText("button", "All of October"));
    expect($('[data-slot="from"]')?.textContent).toContain("1 Oct 2026");
    expect($('[data-slot="to"]')?.textContent).toContain("31 Oct 2026");
    // Half a range is finished first; a month that has not begun isn't offered.
    await click(byText("button", "Clear dates"));
    await click($('button[aria-label="Previous month"]'));
    await click($('[data-day="2026-10-05"]'));
    expect(byText("button", "All of October")).toBeFalsy();
    await click($('[data-day="2026-10-20"]'));
    await click(byText("button", "All of October"));
    await click($('button[aria-label="Next month"]'));
    await click($('button[aria-label="Next month"]'));
    expect(byText("button", "All of December")).toBeFalsy();
    await click(applyButton());
    await flush();
    expect($('[aria-label="Applied filters"]')?.textContent).toContain(
      "1 Oct – 31 Oct 2026",
    );
  });

  it("refuses a range with only one date", async () => {
    await open();
    await openFilters();
    await unfold();
    await click($('[data-day="2026-11-05"]'));
    expect(applyButton()?.textContent).toBe("Select an end date");
    expect(applyButton()?.getAttribute("aria-disabled")).toBe("true");
    await click(applyButton());
    expect(sheet()).not.toBeNull();
    expect($("[data-date-hint]")?.textContent).toBe("Select an end date");
    expect(cards()).toHaveLength(6);
  });

  it("clears the dates but keeps the lead type", async () => {
    await open();
    await openFilters();
    await chooseLeadType("Cold leads (Auto-uploaded)");
    await unfold();
    await click($('[data-day="2026-11-01"]'));
    await click($('[data-day="2026-11-13"]'));
    await click(byText("button", "Clear dates"));
    expect($('[data-slot="from"]')?.textContent).toContain("Select start date");
    expect($('[data-slot="to"]')?.textContent).toContain("Select end date");
    expect(all("[data-edge]")).toHaveLength(0);
    expect(leadTypeButton()?.textContent).toContain("Cold leads");
  });

  it("works together with a lead type", async () => {
    await open();
    await openFilters();
    await chooseLeadType("Cold leads (Auto-uploaded)");
    await unfold();
    await click($('[data-day="2026-11-10"]'));
    await click($('[data-day="2026-11-13"]'));
    await click(applyButton());
    await flush();
    expect(cards()).toEqual([id(4)]);
    expect($('button[aria-label^="Filters"]')?.getAttribute("aria-label")).toBe(
      "Filters, 2 active filters",
    );
    // The applied range shows again when the sheet reopens, the calendar at
    // its month once unfolded.
    await openFilters();
    expect($('[data-slot="from"]')?.textContent).toContain("10 Nov 2026");
    expect($('[data-slot="to"]')?.textContent).toContain("13 Nov 2026");
    expect(byText("button", "Clear dates")).toBeTruthy();
    expect($("[data-calendar]")).toBeNull();
    await unfold();
    expect($('[data-day="2026-11-10"]')?.hasAttribute("data-edge")).toBe(true);
    expect($('[data-day="2026-11-13"]')?.hasAttribute("data-edge")).toBe(true);
  });
});

describe("Filters: chips, reset, empty state", () => {
  async function filtered() {
    await open("/analysis/calls?type=cold_auto&from=2026-11-01&to=2026-11-13");
  }

  it("reads filters from the address, so Back from a report keeps them", async () => {
    await filtered();
    expect(cards()).toEqual([id(4), id(6)]);
    expect(count()).toBe("2 of 6 calls · Filtered");
    // A card remembers its list for the way back.
    host.addEventListener("click", (event) => event.preventDefault(), {
      once: true,
    });
    await click($(`[data-report-card="${id(4)}"] a`));
    expect(sessionStorage.getItem("sx.reports.return")).toBe(
      "/analysis/calls?type=cold_auto&from=2026-11-01&to=2026-11-13",
    );
  });

  it("writes the view, search and filters into the address", async () => {
    await open();
    await click($("[data-needs-link]"));
    await type("sample");
    await flush();
    expect(window.location.search).toBe("?tab=review&q=sample");
    await click($("[data-view-chip]"));
    await flush();
    expect(window.location.search).toBe("?q=sample");
  });

  it("removes one filter with its chip and keeps the other", async () => {
    await filtered();
    await click($('button[aria-label="Remove lead type filter"]'));
    expect(cards()).toEqual(FIXTURES.map((fixture) => id(fixture.n)));
    expect($('[aria-label="Applied filters"]')?.textContent).toContain(
      "1 Nov – 13 Nov 2026",
    );
    await click($('button[aria-label="Remove date filter"]'));
    expect($('[aria-label="Applied filters"]')).toBeNull();
    expect(count()).toBeUndefined();
  });

  it("resets everything in the sheet, and closing without applying changes nothing", async () => {
    await filtered();
    await openFilters();
    await click(byText("button", "Reset all"));
    expect(leadTypeButton()?.textContent).toContain("All lead types");
    expect(all("[data-edge]")).toHaveLength(0);
    expect(applyButton()?.textContent).toBe("Show all calls");
    // Closed with ×: the applied filters stay.
    await click($('button[aria-label="Close"]'));
    await flush();
    expect(cards()).toEqual([id(4), id(6)]);
    // Reset and applied: everything again.
    await openFilters();
    await click(byText("button", "Reset all"));
    await click(applyButton());
    await flush();
    expect(cards()).toHaveLength(6);
    expect(count()).toBeUndefined();
  });

  it("says nothing matched, and one tap clears filters and search", async () => {
    await filtered();
    await type("nobody by this name");
    expect(cards()).toHaveLength(0);
    const empty = $("[data-no-match]")!;
    expect(empty.querySelector("h3")?.textContent).toBe("No matching calls");
    expect(empty.textContent).toContain("Your calls have not been removed.");
    await click(byText("button", "Clear filters & search"));
    expect(cards()).toEqual(FIXTURES.map((fixture) => id(fixture.n)));
    expect($<HTMLInputElement>('input[type="search"]')?.value).toBe("");
    expect(count()).toBeUndefined();
  });
});

describe("Analyse a call", () => {
  it("chooses a recording and hands it to New analysis", async () => {
    await open("/analysis/calls?view=analyse");
    expect($("h1")?.textContent).toBe("Analyse a call");
    expect(host.textContent).not.toContain("Make your next call better.");
    expect($("[data-chosen-file]")?.textContent).toBe("No file selected");
    expect(host.textContent).toContain("MP3 · WAV · M4A · AAC · OGG");
    const input = $<HTMLInputElement>("[data-recording-input]")!;
    expect(input.accept).toContain(".flac");
    const file = new File([new Uint8Array([1, 2, 3])], "call-with-sample.m4a", {
      type: "audio/mp4",
    });
    Object.defineProperty(input, "files", { value: [file] });
    await act(async () =>
      input.dispatchEvent(new Event("change", { bubbles: true })),
    );
    expect($("[data-chosen-file]")?.textContent).toBe(
      "Selected: call-with-sample.m4a",
    );
    expect(handOff.files).toEqual([file]);
    expect(router.replace).toHaveBeenCalledWith("/analysis/new");
  });

  it("goes back to where it was opened from, or to Calls when opened by a link", async () => {
    const stepped = vi
      .spyOn(window.history, "back")
      .mockImplementation(() => undefined);
    const back = () => $('button[aria-label="Back to Calls"]');
    await open("/analysis/calls?view=analyse");
    await click(back());
    expect(stepped).not.toHaveBeenCalled();
    expect(router.replace).toHaveBeenCalledExactlyOnceWith("/analysis/calls");
    window.history.replaceState({ [STEP_KEY]: 2 }, "");
    await click(back());
    expect(stepped).toHaveBeenCalledOnce();
    expect(router.replace).toHaveBeenCalledOnce();
    stepped.mockRestore();
  });
});

describe("library read failures", () => {
  it("keeps a successful page visible, ends older-call loading and retries from the corner", async () => {
    let fail!: (error: Error) => void;
    api.acquisition.mockReset();
    api.acquisition.mockResolvedValueOnce({
      submissions: FIXTURES.slice(0, 4).map(submission),
      next_cursor: id(4),
    });
    api.acquisition.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    await open();
    expect(cards()).toHaveLength(4);
    expect(host.textContent).toContain("Loading older calls");
    await act(async () => fail(new TypeError("Failed to fetch")));
    expect(cards()).toHaveLength(4);
    expect(host.textContent).not.toContain("Loading older calls");
    expect(host.textContent).toContain("Some calls couldn't load");
    expect(notify).not.toHaveBeenCalled();
    const again = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Try again",
    )!;
    const action = { run: () => again.click() };
    let finish!: (value: unknown) => void;
    api.acquisition.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await act(async () => action.run());
    expect(cards()).toHaveLength(4);
    expect(host.querySelector('[aria-label="Loading calls"]')).toBeNull();
    await act(async () =>
      finish({ submissions: FIXTURES.map(submission), next_cursor: null }),
    );
    await flush();
    expect(cards()).toHaveLength(6);
    expect(host.textContent).not.toContain("couldn't load");
  });

  it("makes a failed warm refresh visible and offers sign-in for an expired session", async () => {
    await open();
    expect(cards()).toHaveLength(6);
    api.acquisition.mockRejectedValueOnce(new AcquisitionError(401));
    await act(async () =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await flush();
    expect(cards()).toHaveLength(6);
    expect(host.textContent).toContain("Some calls couldn't load");
    expect(host.textContent).toContain("You're signed out.");
    expect(notify).not.toHaveBeenCalled();
    const signIn = [...host.querySelectorAll("a")].find(
      (link) => link.textContent === "Sign in",
    )!;
    expect(signIn.getAttribute("href")).toBe("/login?next=%2Fanalysis%2Fcalls");
  });

  it("says why an empty list didn't load, on the page and not in a pop-up", async () => {
    api.acquisition.mockReset();
    api.acquisition.mockRejectedValue(new AcquisitionError(422));
    await open();
    await flush();
    expect(host.textContent).toContain("Your calls didn't load");
    expect(host.textContent).toContain(
      "Sales XRay couldn't fetch them just now. Try again in a minute.",
    );
    expect(host.textContent).not.toContain("Check your connection");
    expect(notify).not.toHaveBeenCalled();
  });

  it("does not raise a late failure notice after the page is unmounted", async () => {
    let fail!: (error: Error) => void;
    api.acquisition.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    await open();
    await act(async () => root.render(null));
    await act(async () => fail(new TypeError("Failed to fetch")));
    expect(notify).not.toHaveBeenCalled();
  });
});

// 23 Dec 2026: after a new start of the app Calls was an outline until its
// first page had answered.
describe("a new start of the app", () => {
  type Kept = Awaited<ReturnType<KeptStore["all"]>>[number];
  let disk: Map<string, Kept>;
  const start = async () => {
    await act(async () => root.unmount());
    root = createRoot(host);
    forgetReports();
    setKeptStoreForTests({
      all: async () => [...disk.values()],
      put: async (entry) => {
        disk.set(`${entry.owner} ${entry.name}`, entry);
      },
      drop: async (entries) => {
        for (const { owner, name } of entries) disk.delete(`${owner} ${name}`);
      },
      clear: async () => disk.clear(),
    });
  };
  const onItsWay = () => new Promise<never>(() => {});
  const hero = () => $("[data-calls-hero] h2")?.textContent;
  const page = (fixtures: Fixture[], next: string | null = null) => ({
    submissions: fixtures.map(submission),
    next_cursor: next,
  });
  const { personId, sessionId, tenantId } = access;

  beforeEach(async () => {
    disk = new Map();
    await start();
  });
  afterEach(() => {
    Object.assign(access, { personId, sessionId, tenantId });
    setKeptStoreForTests(null);
  });

  it("opens on the list it showed last, before any answer, and reads it again behind", async () => {
    await open();
    const before = host.textContent;
    expect(before).toContain("5 reports");
    let answer!: (value: unknown) => void;
    api.acquisition.mockImplementation(
      () => new Promise((resolve) => (answer = resolve)),
    );
    await start();
    await open();
    expect(host.textContent).toBe(before);
    expect($('[aria-label="Loading calls"]')).toBeNull();
    const fresh: Fixture = {
      n: 7,
      at: "2026-11-13T14:00:00Z",
      name: "meera sample",
      upload: "auto",
      side: "inbound",
    };
    await act(async () => answer(page([fresh, ...FIXTURES])));
    await flush();
    expect(cards()).toEqual([7, 1, 2, 3, 4, 5, 6].map(id));
    expect(hero()).toBe("6 reports");
  });

  it("says how many there were until all of a long list is back", async () => {
    const many = Array.from(
      { length: 120 },
      (_, index): Fixture => ({
        n: index + 1,
        at: new Date(Date.UTC(2026, 10, 13, 12) - index * 3_600_000)
          .toISOString()
          .replace(".000", ""),
        name: "asha sample",
        upload: "auto",
        side: "inbound",
      }),
    );
    const [first, rest] = [many.slice(0, 100), many.slice(100)];
    api.acquisition.mockImplementation(async (path: string) =>
      path.includes("before=") ? page(rest) : page(first, id(100)),
    );
    await open();
    expect(hero()).toBe("120 reports");
    let last!: (value: unknown) => void;
    api.acquisition.mockImplementation(async (path: string) =>
      path.includes("before=")
        ? new Promise((resolve) => (last = resolve))
        : page(first, id(100)),
    );
    await start();
    // Its newest page has answered, the older calls have not.
    await open();
    expect(hero()).toBe("120 reports");
    expect($('[role="radio"]')?.textContent).toContain("120");
    expect(host.textContent).toContain("Loading older calls");
    await act(async () => last(page(rest.slice(0, 5))));
    await flush();
    expect(hero()).toBe("105 reports");
    expect(host.textContent).not.toContain("Loading older calls");
  });

  it.each(["personId", "sessionId", "tenantId"] as const)(
    "never shows it to another %s",
    async (who) => {
      await open();
      expect(host.textContent).toContain("Rohit Example");
      api.acquisition.mockImplementation(onItsWay);
      await start();
      access[who] = "00000000-0000-4000-8000-0000000000b9";
      await open();
      expect(host.textContent).not.toContain("Rohit Example");
      expect(hero()).toBeUndefined();
      expect($('[aria-label="Loading calls"]')).not.toBeNull();
      expect(disk.size).toBe(0);
    },
  );

  it("says when the read behind it failed", async () => {
    await open();
    api.acquisition.mockRejectedValue(new TypeError("Failed to fetch"));
    await start();
    await open();
    expect(cards()).toHaveLength(6);
    expect(host.textContent).toContain("Some calls couldn't load");
    expect(host.textContent).toContain("these are from your last visit");
  });

  it("puts the list away once the server says it is no longer theirs to see", async () => {
    await open();
    api.acquisition.mockRejectedValue(new AcquisitionError(403));
    await start();
    await open();
    expect(host.textContent).not.toContain("Rohit Example");
    expect(host.textContent).toContain("Your calls didn't load");
    // Nor does the next start draw it.
    api.acquisition.mockImplementation(onItsWay);
    await start();
    await open();
    expect(host.textContent).not.toContain("Rohit Example");
  });

  it("saves a report before the first read is back, and keeps it saved", async () => {
    await open();
    api.acquisition.mockImplementation(
      async (_path: string, init?: RequestInit) =>
        init?.method === "PUT" ? JSON.parse(String(init.body)) : onItsWay(),
    );
    const save = () => $(`[data-report-card="${id(4)}"] button[aria-pressed]`)!;
    await start();
    await open();
    expect(save().getAttribute("aria-pressed")).toBe("false");
    await click(save());
    await flush();
    expect(save().getAttribute("aria-pressed")).toBe("true");
    await start();
    await open();
    expect(save().getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps no full phone number on the device", async () => {
    api.acquisition.mockImplementation(async () =>
      page([{ ...FIXTURES[2], title: "Call back on 00000 12345" }]),
    );
    await open();
    expect(host.textContent).toContain("00000 12345");
    expect(disk.size).toBe(1);
    expect(JSON.stringify([...disk.values()])).not.toMatch(/00000 ?12345/);
    api.acquisition.mockImplementation(onItsWay);
    await start();
    await open();
    expect(host.textContent).toContain(
      "Call back on \u2022\u2022\u2022\u20222345",
    );
  });
});
