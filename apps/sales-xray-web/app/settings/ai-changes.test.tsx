// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => ({ notify: vi.fn(), dismissNotice: vi.fn() }));
vi.mock("../notice-center", () => notices);

import { AiWritesPanel, AppChangesPanel } from "./ai-changes";
import { accessWords, changeWords, parseAppChanges } from "./ai-apps-client";
import { RowsOnDesk } from "./phone-rows";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const CHANGE = {
  change_id: "c1",
  action: "note",
  lead_id: "l1",
  lead_name: "Fictional Lead",
  via: "ChatGPT",
  at: "2026-10-25T10:00:00Z",
  status: "applied",
  can_undo: true,
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  notices.notify.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const settle = () =>
  act(async () => new Promise((done) => setTimeout(done, 0)));

it("says what an app may add, and reads changes strictly", () => {
  expect(accessWords(["leads:read", "leads:write"])).toBe(
    "Reads leads · adds leads",
  );
  expect(accessWords(["leads:read", "leads:notes", "leads:tasks"])).toBe(
    "Reads leads · adds notes and tasks",
  );
  expect(accessWords(["leads:notes"])).toBe("Adds notes");
  expect(changeWords("task")).toBe("Added a task");
  expect(parseAppChanges({ changes: [CHANGE] })?.[0]).toMatchObject({
    id: "c1",
    leadName: "Fictional Lead",
    via: "ChatGPT",
    canUndo: true,
  });
  expect(
    parseAppChanges({ changes: [{ ...CHANGE, status: "deleted" }] }),
  ).toBeNull();
  expect(
    parseAppChanges({ changes: [{ ...CHANGE, lead_name: null }] })?.[0]
      .leadName,
  ).toBeNull();
});

it("lists changes from AI apps with Undo, and undoes one", async () => {
  const calls: { url: string; method: string }[] = [];
  let undone = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET" });
      if (url.endsWith("/undo")) {
        undone = true;
        return Response.json({ status: "undone" });
      }
      return Response.json({
        changes: [
          undone ? { ...CHANGE, status: "undone", can_undo: false } : CHANGE,
        ],
      });
    }),
  );
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <AppChangesPanel />
      </RowsOnDesk>,
    ),
  );
  await settle();
  expect(host.textContent).toContain("Fictional LeadAdded a note · ChatGPT");
  const button = [...host.querySelectorAll("button")].find(
    (item) => item.textContent === "Undo",
  )!;
  await act(async () => button.click());
  await settle();
  expect(calls.find((call) => call.url.endsWith("/undo"))).toMatchObject({
    url: "/v1/lead-desk/ai-changes/c1/undo",
    method: "POST",
  });
  expect(notices.notify).toHaveBeenCalledWith(
    expect.objectContaining({ tone: "success", title: "Undone" }),
  );
  expect(host.textContent).toContain("Undone");
});

it("shows nothing where there is no lead desk", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 403 })),
  );
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <AppChangesPanel />
      </RowsOnDesk>,
    ),
  );
  await settle();
  expect(host.textContent).toBe("");
});

it("says the changes didn't load, with Try again, not grey rows for ever", async () => {
  let up = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      up
        ? Response.json({ changes: [CHANGE] })
        : new Response("{}", { status: 503 }),
    ),
  );
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <AppChangesPanel />
      </RowsOnDesk>,
    ),
  );
  await settle();
  expect(host.querySelector('[aria-busy="true"]')).toBeNull();
  const card = host.querySelector("[data-didnt-load]");
  expect(card?.textContent).toContain("Changes from AI apps didn't load");
  up = true;
  await act(async () => card!.querySelector("button")!.click());
  await settle();
  expect(host.querySelector("[data-didnt-load]")).toBeNull();
  expect(host.textContent).toContain("Fictional LeadAdded a note · ChatGPT");
});

it("lets an owner pause changes from apps, and hides the switch from others", async () => {
  const sent: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        sent.push(body);
        return Response.json({ ...body, revision: 2 });
      }
      return Response.json({
        revision: 1,
        paused: false,
        note: true,
        task: true,
        outcome: true,
        can_change: true,
      });
    }),
  );
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <AiWritesPanel />
      </RowsOnDesk>,
    ),
  );
  await settle();
  // One list: the switch for all of it, then what it lets in.
  expect(
    [...host.querySelectorAll('li [role="switch"]')].map((item) =>
      item.getAttribute("aria-label"),
    ),
  ).toEqual([
    "Let AI apps and API keys add to leads",
    "Notes",
    "Tasks and reminders",
    "Lead details",
  ]);
  const master = host.querySelector<HTMLButtonElement>('[role="switch"]')!;
  expect(master.getAttribute("aria-checked")).toBe("true");
  await act(async () => master.click());
  await settle();
  expect(sent).toEqual([
    {
      expected_revision: 1,
      paused: true,
      note: true,
      task: true,
      outcome: true,
      // An older server sends no update flag: lead details from apps stay off.
      update: false,
    },
  ]);
  // Paused: nothing is let in, so there is nothing to choose.
  expect(
    [...host.querySelectorAll('[role="switch"]')].filter(
      (item) => !item.closest("[inert]"),
    ),
  ).toHaveLength(1);

  await act(async () => root.unmount());
  root = createRoot(host);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        revision: 1,
        paused: false,
        note: true,
        task: true,
        outcome: true,
        can_change: false,
      }),
    ),
  );
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <AiWritesPanel />
      </RowsOnDesk>,
    ),
  );
  await settle();
  expect(host.textContent).toBe("");
});

it("shows that Try again was pressed when the read before it never answered", async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => {})),
    );
    await act(async () => root.render(<AppChangesPanel />));
    await act(async () => vi.advanceTimersByTime(8_000));
    const again = host.querySelector<HTMLButtonElement>(
      "[data-didnt-load] button",
    )!;
    await act(async () => again.click());
    expect(host.querySelector("[data-didnt-load]")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
