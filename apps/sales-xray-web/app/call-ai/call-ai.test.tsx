import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Progress } from "../acquisition-client";
import { notify } from "../notice-center";
import { ProcessingStatusCopy } from "../processing-status-copy";
import {
  plan,
  recordingId,
  submissionId,
} from "../../tests/acquisition-fixture";
import { levelFor, parseCallAi } from "./call-ai-client";
import { RowsOnDesk } from "../settings/phone-rows";
import { CallAiSettingsSection } from "./call-ai-settings";

vi.mock("../notice-center", () => ({ notify: vi.fn() }));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  sessionStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const SELLER = "0b8f4f0e-5b9a-4c51-9a77-1f2e3d4c5b6a";
const settings = (overrides: Record<string, unknown> = {}) => ({
  revision: 3,
  default: "full",
  people: [{ person_id: SELLER, name: "Asha Fictional", level: "data_only" }],
  you: { level: "full", source: "organisation" },
  levels: [
    { id: "off", name: "Off", hint: "No AI reads them." },
    { id: "data_only", name: "Data only", hint: "Transcript and lead facts." },
    { id: "auto", name: "Auto", hint: "Picks per call." },
    { id: "full", name: "Full", hint: "The full report." },
  ],
  can_edit: true,
  ...overrides,
});

it("reads the levels and never breaks on a malformed answer", () => {
  const read = parseCallAi(settings());
  expect(levelFor(read, SELLER)).toEqual({ level: "data_only", own: true });
  expect(levelFor(read, "someone-else")).toEqual({ level: "full", own: false });
  const broken = parseCallAi({
    default: "cheap",
    people: [{ person_id: SELLER, level: "half" }, "nonsense"],
    levels: "nope",
  });
  expect(broken.default).toBe("full");
  expect(broken.people).toEqual([]);
  expect(broken.can_edit).toBe(false);
  expect(broken.levels.map((level) => level.id)).toEqual([
    "off",
    "data_only",
    "auto",
    "full",
  ]);
});

const levels = () => [
  ...host.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
];
const level = (name: string) =>
  levels().find((item) => item.textContent?.startsWith(name))!;

it("lets an owner or admin choose the organisation's default", async () => {
  const fetchMock = vi.fn<typeof fetch>(async (_url, init) =>
    init?.method === "PUT"
      ? new Response(
          JSON.stringify(settings({ revision: 4, default: "data_only" })),
        )
      : new Response(JSON.stringify(settings())),
  );
  vi.stubGlobal("fetch", fetchMock);
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <CallAiSettingsSection />
      </RowsOnDesk>,
    ),
  );
  expect(host.textContent).toContain("Calls get a full report");
  expect(host.textContent).toContain("Asha Fictional");
  expect(host.querySelector('a[href="/settings/team"]')).not.toBeNull();
  const save = () =>
    [...host.querySelectorAll("button")].find(
      (item) => item.textContent === "Save default",
    );
  // Nothing to save until another level is picked.
  expect(save()).toBeUndefined();
  await act(async () => level("Data only").click());
  await act(async () => save()!.click());
  const [url, init] = fetchMock.mock.calls[1];
  expect(String(url)).toBe("/v1/sales-xray/call-ai/default");
  expect(init?.method).toBe("PUT");
  expect(JSON.parse(init?.body as string)).toEqual({
    expected_revision: 3,
    level: "data_only",
  });
  expect(host.textContent).toContain("AI writes down what was said");
});

it("lists the levels as one list of rows, the default checked", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => new Response(JSON.stringify(settings()))),
  );
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <CallAiSettingsSection />
      </RowsOnDesk>,
    ),
  );
  const rows = levels();
  expect(rows).toHaveLength(4);
  // Each row has its mark; only the default reads as chosen.
  expect(rows.every((row) => row.querySelector("svg"))).toBe(true);
  const chosen = rows.filter(
    (row) => row.getAttribute("aria-pressed") === "true",
  );
  expect(chosen).toEqual([level("Full")]);
  // The way to a seller's own level is one row, not a sentence.
  const way = host.querySelector<HTMLAnchorElement>('a[href="/settings/team"]');
  expect(way?.textContent).toBe("One seller's level");
});

it("shows a seller only what applies to their own calls", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify(
            settings({
              can_edit: false,
              you: { level: "data_only", source: "person" },
            }),
          ),
        ),
    ),
  );
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <CallAiSettingsSection />
      </RowsOnDesk>,
    ),
  );
  expect(levels()).toEqual([]);
  // The short-call switch is for owners and admins only.
  expect(shortSwitch()).toBeNull();
  expect(host.textContent).not.toContain("Report for calls under a minute");
  expect(host.textContent).toContain("AI writes down what was said");
  expect(host.textContent).toContain("Set for you by your owner or admin");
});

const shortSwitch = () =>
  host.querySelector<HTMLButtonElement>(
    'button[role="switch"][aria-label="Report for calls under a minute"]',
  );

it("reads what short calls get, the full report unless held", () => {
  expect(parseCallAi(settings()).short_calls).toBe("report");
  expect(parseCallAi(settings({ short_calls: "hold" })).short_calls).toBe(
    "hold",
  );
  expect(parseCallAi(settings({ short_calls: "never" })).short_calls).toBe(
    "report",
  );
});

it("lets an owner or admin turn the report for calls under a minute off and on", async () => {
  let current = settings({ short_calls: "report" });
  const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
    if (init?.method === "PUT") {
      const body = JSON.parse(init.body as string) as { short_calls: string };
      current = settings({
        revision: (current.revision as number) + 1,
        short_calls: body.short_calls,
      });
    }
    return new Response(JSON.stringify(current));
  });
  vi.stubGlobal("fetch", fetchMock);
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <CallAiSettingsSection />
      </RowsOnDesk>,
    ),
  );
  const toggle = shortSwitch()!;
  // It starts as the organisation's choice: a full report, so on.
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  const note = document.getElementById(
    toggle.getAttribute("aria-describedby")!,
  )!;
  expect(note.textContent).toBe("Recordings are still kept.");

  await act(async () => toggle.click());
  const [url, init] = fetchMock.mock.calls[1];
  expect(String(url)).toBe("/v1/sales-xray/call-ai/short-calls");
  expect(init?.method).toBe("PUT");
  expect(JSON.parse(init?.body as string)).toEqual({
    expected_revision: 3,
    short_calls: "hold",
  });
  expect(shortSwitch()!.getAttribute("aria-checked")).toBe("false");
  expect(note.textContent).toBe(
    "Recordings are still kept. Transcript and lead details stay; Get full report on tap.",
  );

  // Back on, with the revision the last save returned.
  await act(async () => shortSwitch()!.click());
  expect(JSON.parse(fetchMock.mock.calls[2][1]?.body as string)).toEqual({
    expected_revision: 4,
    short_calls: "report",
  });
  expect(shortSwitch()!.getAttribute("aria-checked")).toBe("true");
  expect(note.textContent).toBe("Recordings are still kept.");
});

it("shows the switch off when short calls are held", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify(settings({ short_calls: "hold" }))),
    ),
  );
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <CallAiSettingsSection />
      </RowsOnDesk>,
    ),
  );
  expect(shortSwitch()!.getAttribute("aria-checked")).toBe("false");
  expect(host.textContent).toContain("Get full report on tap.");
});

it("puts the switch back and says why when someone else saved first", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (_url, init) =>
      init?.method === "PUT"
        ? new Response(
            JSON.stringify({
              detail: "Someone changed these settings. Open them again.",
            }),
            { status: 409 },
          )
        : new Response(JSON.stringify(settings())),
    ),
  );
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <CallAiSettingsSection />
      </RowsOnDesk>,
    ),
  );
  await act(async () => shortSwitch()!.click());
  expect(shortSwitch()!.getAttribute("aria-checked")).toBe("true");
  expect(host.textContent).toContain("Recordings are still kept.");
  expect(host.textContent).not.toContain("Get full report on tap.");
  expect(vi.mocked(notify)).toHaveBeenLastCalledWith(
    expect.objectContaining({
      tone: "error",
      message: "Someone changed these settings. Open them again.",
    }),
  );
});

const stopped = (
  canUpgrade: boolean,
  level: "off" | "data_only",
): Progress => ({
  state: "held",
  local_state: "completed",
  has_report: false,
  failure_code: level === "off" ? "ai_off" : "ai_data_only",
  automatic_progression: false,
  stages: [{ stage: "C2", state: "completed" }],
  recording_id: recordingId,
  run_state: "failed",
  minute_state: "released",
  retry_available: false,
  ai_skip: {
    level,
    reason: "level",
    stopped_before: level === "off" ? "C2" : "C4",
    can_upgrade: canUpgrade,
  },
});

const status = (progress: Progress) =>
  root.render(
    <ProcessingStatusCopy
      submissionId={submissionId}
      progress={progress}
      title="Call"
      paused={false}
      needsAttention
    />,
  );

it("says why a call has no report, and lets an admin get the full report", async () => {
  const fetchMock = vi.fn<typeof fetch>(
    async () => new Response(JSON.stringify(plan)),
  );
  vi.stubGlobal("fetch", fetchMock);
  await act(async () => status(stopped(true, "data_only")));
  // The reason once, as the title: no label over it.
  expect(host.textContent).toContain("No report for these calls");
  expect(host.textContent).not.toContain("wasn't analysed");
  // No price on a person's screen (owner, 19 Oct 2026).
  expect(host.textContent).not.toMatch(/₹|cost|price/i);
  const get = [...host.querySelectorAll("button")].find(
    (item) => item.textContent === "Get full report",
  )!;
  await act(async () => get.click());
  expect(String(fetchMock.mock.calls[0][0])).toContain(
    `/submissions/${submissionId}/full-report`,
  );
  expect(host.textContent).toContain("Accept and get full report");
});

it("tells a seller an owner or admin can get the full report", async () => {
  await act(async () => status(stopped(false, "off")));
  expect(host.textContent).toContain("AI is off for these calls");
  expect(host.textContent).toContain(
    "An owner or admin can get the full report",
  );
  expect(host.querySelector("button")).toBeNull();
});

it("says a short call keeps its transcript and lead details, with Get full report", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => new Response(JSON.stringify(plan))),
  );
  await act(async () =>
    status({
      ...stopped(true, "data_only"),
      failure_code: "ai_short_call",
      ai_skip: {
        level: "full",
        reason: "short_call",
        stopped_before: "C4",
        can_upgrade: true,
      },
    }),
  );
  expect(host.textContent).toContain("Short call, no report");
  expect(host.textContent).toContain("It's under a minute.");
  expect(host.textContent).not.toContain("No report for these calls");
  expect(
    [...host.querySelectorAll("button")].some(
      (item) => item.textContent === "Get full report",
    ),
  ).toBe(true);
});
