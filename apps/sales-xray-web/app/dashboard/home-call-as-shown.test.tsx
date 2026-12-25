// @vitest-environment happy-dom
// Home opens on what this device kept. Its Call dials the lead by itself only
// while the lead is as the card showed it; else it opens the lead.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const dialled = vi.hoisted(() => [] as unknown[]);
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
vi.mock("../shell/calm/desktop-ui", async (original) => ({
  ...(await original<typeof import("../shell/calm/desktop-ui")>()),
  useDesktopUi: () => false,
}));
vi.mock("../leads/native-phone", async (original) => ({
  ...(await original<typeof import("../leads/native-phone")>()),
  inPhoneApp: () => true,
  phoneStatus: async () => ({ callAccess: true, calling: true }),
  startPhoneCall: async (to: unknown) => {
    dialled.push(to);
  },
}));

import { setAheadScope } from "../leads/leads-client";
import { setKeptStoreForTests, type KeptStore } from "../shell/kept-data";
import { resetWrites, sendWrite, setWriteIdentity } from "../sync/write-queue";
import { WorkspaceAccessContext } from "../workspace-access";
import { resetHomeReads } from "./home-load";
import { SalesHome } from "./sales-home";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ID = "00000000-0000-4000-8000-000000000012";
const LEAD = {
  lead_id: ID,
  revision: 4,
  name: "Tara Example",
  company: null,
  city: "Nashik",
  language: null,
  interest: null,
  phone_last4: "0012",
  stage: "new",
  stage_label: "New",
  source: "manual",
  source_label: "Added by hand",
  owner_person_id: "p",
  owner_name: null,
  why: "New",
  why_kind: "new",
  next_action_at: null,
  created_at: "2026-12-23T05:30:00Z",
  attempts: 0,
  calls: 0,
  last_result: null,
  last_result_label: null,
  test_data: false,
};
const numbers = {
  calls: 5,
  connected: 2,
  talk_seconds: 300,
  follow_ups_done: 1,
  new_assigned: 0,
};
const side = (next: unknown) => ({
  counts: { new: 3, open_leads: 7, follow_ups_today: 1 },
  numbers,
  numbers_week: numbers,
  numbers_month: numbers,
  to_call_today: { left: 4, called: 2 },
  next_lead: next,
  upcoming: [],
  new_key: "new",
  open_key: "open_leads",
});
const home: Record<string, unknown> = {
  "/v1/lead-desk": {
    me: { person_id: "p", name: "asha", role: "member", can_manage: false },
    numbers,
    counts: {
      open: 3,
      new: 1,
      follow_up_due: 0,
      not_connected: 0,
      later_today: 0,
      unassigned: null,
    },
    queue: [],
    call_mode: "phone",
    sandbox: false,
    generated_at: new Date().toISOString(),
    sides: { inbound: side(LEAD), cold: side(null) },
  },
  "/v1/lead-desk/sides?scope=mine": { inbound: { leads: 3 } },
  "/v1/lead-desk/tasks?view=today": { tasks: [], counts: {} },
};
const detail = (lead: object) => ({
  lead,
  phone: "+910000000012",
  fields: [],
  source_fields: [],
  events: [],
  can_edit: true,
  reps: [],
  call_mode: "phone",
});
const CLOSED = {
  ...LEAD,
  revision: 5,
  stage: "lost",
  stage_label: "Not interested",
  attempts: 1,
  calls: 1,
  last_result: "lost",
  last_result_label: "Not interested",
};

type Kept = Awaited<ReturnType<KeptStore["all"]>>[number];
const disk = new Map<string, Kept>();
const startAgain = () => {
  resetHomeReads();
  // A lead read ahead lives in memory only: a new start has none.
  setAheadScope(null);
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
let root: Root | null = null;
let host: HTMLDivElement;
const open = async () => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated: true,
          context: { personId: "p", sessionId: "s", tenantId: "demo" },
          retry: () => undefined,
        }}
      >
        <SalesHome manager={false} />
      </WorkspaceAccessContext.Provider>,
    ),
  );
  for (let turn = 0; turn < 8; turn += 1)
    await act(async () => Promise.resolve());
};
const close = async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
};

beforeEach(() => {
  Element.prototype.scrollIntoView = () => undefined;
  window.history.replaceState(null, "", "/dashboard");
  window.localStorage.clear();
  window.localStorage.setItem("sx:home-sides", "10");
  resetWrites();
  setWriteIdentity("p:demo");
  dialled.length = 0;
  disk.clear();
});
afterEach(async () => {
  await close();
  resetWrites();
  setKeptStoreForTests(null);
  vi.unstubAllGlobals();
});

it.each([
  { now: "as the card shows it", lead: LEAD, waits: false, dials: 1 },
  { now: "called and closed since", lead: CLOSED, waits: false, dials: 0 },
  { now: "called, its result still here", lead: LEAD, waits: true, dials: 0 },
])(
  "Call now at the next start, the lead $now: dials $dials times",
  async ({ lead, waits, dials }) => {
    startAgain();
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) => {
        const found = home[String(input)];
        return found
          ? Response.json(found)
          : new Response("{}", { status: 503 });
      }),
    );
    await open();
    if (waits)
      await act(async () => {
        await sendWrite(`/v1/lead-desk/leads/${ID}/dispose`, {
          method: "POST",
          body: JSON.stringify({ command_id: "c-1", connected: false }),
        });
      });
    await close();

    // The app is opened again: Home's own reads are still out.
    startAgain();
    let read = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>((input) => {
        const url = String(input);
        if (!url.includes(ID)) return new Promise(() => undefined);
        if (!/leads\/[0-9a-f-]{36}(\?|$)/.test(url))
          return Promise.resolve(Response.json({ values: [], items: [] }));
        read += 1;
        return Promise.resolve(Response.json(detail(lead)));
      }),
    );
    await open();
    const call = [
      ...host.querySelectorAll<HTMLElement>(
        '[aria-labelledby="next-title"] a, [aria-labelledby="next-title"] button',
      ),
    ].find((one) => /call now/i.test(one.textContent ?? ""))!;
    await act(async () => {
      call.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });
    const pause = (ms: number) =>
      act(async () => {
        await new Promise((done) => setTimeout(done, ms));
      });
    for (let turn = 0; turn < 200 && !read; turn += 1) await pause(50);
    // Either way the lead opens, however long its page takes to load here.
    const opened = () => document.body.textContent!.includes("+91");
    for (let turn = 0; turn < 200 && !opened(); turn += 1) await pause(50);
    expect(opened()).toBe(true);
    // The page decides as it opens: a call it wants is under way by now, so
    // one empty turn is enough where none may go.
    await pause(0);
    for (let turn = 0; turn < 200 && dialled.length < dials; turn += 1)
      await pause(50);
    expect(dialled).toHaveLength(dials);
  },
  30_000,
);
