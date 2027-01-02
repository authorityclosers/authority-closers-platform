// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  notices: [] as Array<Record<string, unknown>>,
  dismissed: [] as string[],
  pushed: [] as string[],
}));
vi.mock("../shell/app-router", () => ({
  useAppRouter: () => ({ push: (href: string) => mocks.pushed.push(href) }),
}));
vi.mock("../notice-center", () => ({
  notify: (notice: Record<string, unknown>) => mocks.notices.push(notice),
  dismissNotice: (id: string) => mocks.dismissed.push(id),
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    status: "ready",
    authenticated: true,
    context: { personId: "p-asha", sessionId: "s1", tenantId: "t-homes" },
  }),
}));

const {
  ASIDE_AFTER,
  discardWrite,
  replayWrites,
  resetWrites,
  sendWrite,
  setWriteIdentity,
  unsentWrites,
} = await import("./write-queue");
const { announceWorkspaceChange } = await import("../workspace-change");
const { WriteSync, WAITING_NOTICE, WAITING_GRACE_MS } = await import(
  "./write-sync"
);

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const LEAD = "11111111-1111-4111-8111-111111111111";
const DISPOSE = `/v1/lead-desk/leads/${LEAD}/dispose`;
const body = (command: string) => ({
  method: "POST",
  body: JSON.stringify({
    command_id: command,
    connected: true,
    remark: "Wants a site visit",
  }),
});
const answer = (code: number) => new Response("{}", { status: code });

let root: Root;
let host: HTMLDivElement;
const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => await Promise.resolve());
};
const titles = () => mocks.notices.map((notice) => notice.title);

beforeEach(() => {
  resetWrites();
  mocks.notices.length = 0;
  mocks.dismissed.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetWrites();
  vi.unstubAllGlobals();
});

it("shows what waits, sends it at the start, then says all changes are saved", async () => {
  setWriteIdentity("p-asha:t-homes");
  const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError("offline"));
  vi.stubGlobal("fetch", fetchMock);
  await sendWrite(DISPOSE, body("c-1"));
  setWriteIdentity(null);
  // The next start: still not answering, then it is.
  fetchMock
    .mockReset()
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValue(answer(200));
  await act(async () => root.render(<WriteSync />));
  await settle();
  expect(titles()).toContain("1 change not sent yet");
  const card = mocks.notices.find((notice) => notice.id === WAITING_NOTICE) as {
    action: { label: string; run: () => void };
    message: string;
  };
  expect(card.message).toContain("Kept on this phone");
  await act(async () => card.action.run());
  await settle();
  expect(unsentWrites()).toEqual([]);
  expect(mocks.dismissed).toContain(WAITING_NOTICE);
  expect(titles()).toContain("All changes saved");
});

it("has the task lists read again once a task that waited has gone", async () => {
  setWriteIdentity("p-asha:t-homes");
  const fetchMock = vi.fn().mockRejectedValue(new TypeError("offline"));
  vi.stubGlobal("fetch", fetchMock);
  const read = vi.fn();
  window.addEventListener("sx:tasks-changed", read);
  await act(async () => root.render(<WriteSync />));
  await act(async () => {
    await sendWrite("/v1/lead-desk/tasks", {
      method: "POST",
      body: JSON.stringify({
        command_id: "t-1",
        title: "Print the price list",
      }),
    });
  });
  await settle();
  expect(read).not.toHaveBeenCalled();
  fetchMock.mockResolvedValue(answer(200));
  await act(async () => window.dispatchEvent(new Event("online")));
  await settle();
  window.removeEventListener("sx:tasks-changed", read);
  expect(unsentWrites()).toEqual([]);
  expect(read).toHaveBeenCalledTimes(1);
});

// Redmi QA G2 (10 Nov 2026): every save flashed "1 change not sent yet" over
// its sheet while online. A change that goes at once shows no card at all.
it("shows nothing for a change that goes at once", async () => {
  setWriteIdentity("p-asha:t-homes");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(200)));
  await act(async () => root.render(<WriteSync />));
  await settle();
  await act(async () => {
    await sendWrite(DISPOSE, body("c-quick"));
  });
  await settle();
  expect(unsentWrites()).toEqual([]);
  expect(titles()).not.toContain("1 change not sent yet");
  expect(titles()).not.toContain("All changes saved");
});

it("says a change waits once it has been on its way a while", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    setWriteIdentity("p-asha:t-homes");
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    await act(async () => root.render(<WriteSync />));
    await settle();
    await act(async () => {
      void sendWrite(DISPOSE, body("c-slow"));
    });
    await settle();
    expect(titles()).not.toContain("1 change not sent yet");
    await act(async () => {
      vi.advanceTimersByTime(WAITING_GRACE_MS + 100);
    });
    await settle();
    expect(titles()).toContain("1 change not sent yet");
  } finally {
    vi.useRealTimers();
  }
});

it("shows a change the server refused, with the words typed and the way back to the lead", async () => {
  setWriteIdentity("p-asha:t-homes");
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValue(answer(409)),
  );
  await sendWrite(DISPOSE, body("c-1"));
  await act(async () => root.render(<WriteSync />));
  await settle();
  // Sent again at the start; refused: kept for a look, not forced.
  const refused = mocks.notices.find(
    (notice) => notice.id === "writes-check-c-1",
  ) as {
    title: string;
    message: string;
    action: { label: string };
    tone: string;
  };
  expect(refused.title).toBe("A call result wasn't saved");
  expect(refused.tone).toBe("error");
  expect(refused.message).toContain(
    "The lead changed before this could be sent.",
  );
  expect(refused.message).toContain("Wants a site visit");
  expect(refused.action.label).toBe("Open lead");
  // Not "saved": the change is still waiting for a look.
  expect(titles()).not.toContain("All changes saved");
});

// QA robot 18bb2450 (3 Nov 2026): Open lead reloaded the whole page, blank for
// over a second on a slow network. It moves in the app.
it("opens the lead in the app, never with a reload", async () => {
  mocks.pushed.length = 0;
  setWriteIdentity("p-asha:t-homes");
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValue(answer(409)),
  );
  await sendWrite(DISPOSE, body("c-7"));
  await act(async () => root.render(<WriteSync />));
  await settle();
  const refused = mocks.notices.find(
    (notice) => notice.id === "writes-check-c-7",
  ) as { action: { run: () => void } };
  const assign = vi
    .spyOn(window.location, "assign")
    .mockImplementation(() => {});
  await act(async () => refused.action.run());
  expect(mocks.pushed).toEqual([`/leads?lead=${LEAD}`]);
  expect(assign).not.toHaveBeenCalled();
  assign.mockRestore();
});

// Opening the lead is a look, not a decision: the change stays on the phone and
// its card sends it again, on the lead as it is now.
it("keeps the change when its lead is opened, and sends it again when asked", async () => {
  mocks.pushed.length = 0;
  setWriteIdentity("p-asha:t-homes");
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValue(answer(409)),
  );
  await sendWrite(DISPOSE, {
    method: "POST",
    body: JSON.stringify({
      command_id: "c-8",
      expected_revision: 3,
      connected: true,
      remark: "Wants a site visit",
    }),
  });
  await act(async () => root.render(<WriteSync />));
  await settle();
  const card = () =>
    mocks.notices.findLast((notice) => notice.id === "writes-check-c-8") as {
      message: string;
      action: { label: string; run: () => void };
    };
  await act(async () => card().action.run());
  await settle();
  expect(unsentWrites()).toEqual([
    expect.objectContaining({ id: "c-8", state: "check" }),
  ]);
  expect(card().action.label).toBe("Send again");
  expect(card().message).toContain("Wants a site visit");

  const online = vi
    .fn()
    .mockImplementation(
      async () => new Response(JSON.stringify({ lead: { revision: 7 } })),
    );
  vi.stubGlobal("fetch", online);
  await act(async () => card().action.run());
  await settle();
  const sent = online.mock.calls.find((call) =>
    String(call[0]).endsWith("/dispose"),
  );
  expect(JSON.parse(String((sent?.[1] as RequestInit).body))).toMatchObject({
    command_id: "c-8",
    expected_revision: 7,
    remark: "Wants a site visit",
  });
  expect(unsentWrites()).toEqual([]);
  expect(mocks.dismissed).toContain("writes-check-c-8");
});

// Persona QA, 31 Oct 2026 (production): a card for another workspace's lead in a
// new empty organisation, back after closing, its Open lead across workspaces.
it("never shows another workspace's change", async () => {
  setWriteIdentity("p-asha:t-other");
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValue(answer(409)),
  );
  await sendWrite(DISPOSE, body("c-9"));
  await act(async () => root.render(<WriteSync />));
  await settle();
  expect(mocks.notices.some((notice) => notice.id === "writes-check-c-9")).toBe(
    false,
  );
});

it("offers no Open lead for a lead this workspace doesn't have", async () => {
  setWriteIdentity("p-asha:t-homes");
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValue(answer(404)),
  );
  await sendWrite(DISPOSE, body("c-4"));
  await act(async () => root.render(<WriteSync />));
  await settle();
  const refused = mocks.notices.find(
    (notice) => notice.id === "writes-check-c-4",
  );
  expect(refused).toBeDefined();
  expect(refused?.action).toBeUndefined();
  expect(refused?.message).toBe(
    "This lead isn't on your desk any more. You wrote: “Wants a site visit”",
  );
});

it("says which task wasn't saved, and when it was for", async () => {
  setWriteIdentity("p-asha:t-homes");
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValue(answer(404)),
  );
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(16, 30, 0, 0);
  await sendWrite(DISPOSE.replace("/dispose", "/tasks"), {
    method: "POST",
    body: JSON.stringify({
      command_id: "t-1",
      kind: "other",
      title: "Send the floor plan",
      note: "The one with the balcony",
      starts_at: tomorrow.toISOString(),
    }),
  });
  await act(async () => root.render(<WriteSync />));
  await settle();
  const refused = mocks.notices.find(
    (notice) => notice.id === "writes-check-t-1",
  );
  expect(refused?.title).toBe("A task wasn't saved");
  expect(refused?.message).toBe(
    "This lead isn't on your desk any more. You wrote: “Send the floor plan. The one with the balcony”, tomorrow 4:30\u00a0pm",
  );
});

it("takes a card away when its change is closed or the workspace changes", async () => {
  setWriteIdentity("p-asha:t-homes");
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValue(answer(409)),
  );
  await sendWrite(DISPOSE, body("c-5"));
  await sendWrite(`/v1/lead-desk/leads/${LEAD}/notes`, {
    method: "POST",
    body: JSON.stringify({ command_id: "c-6", text: "Call after Diwali" }),
  });
  await act(async () => root.render(<WriteSync />));
  await settle();
  // Closed elsewhere: its card goes.
  await act(async () => discardWrite("c-5"));
  await settle();
  expect(mocks.dismissed).toContain("writes-check-c-5");
  // A switch in place: the rest go at once.
  await act(async () => announceWorkspaceChange("leaving"));
  expect(mocks.dismissed).toContain("writes-check-c-6");
});

it("shows a change the server keeps failing on, to send again or to drop", async () => {
  setWriteIdentity("p-asha:t-homes");
  const other = "22222222-2222-4222-8222-222222222222";
  const fetchMock = vi.fn().mockRejectedValue(new TypeError("offline"));
  vi.stubGlobal("fetch", fetchMock);
  await sendWrite(DISPOSE, body("c-1"));
  await sendWrite(`/v1/lead-desk/leads/${other}/notes`, body("c-2"));
  fetchMock.mockImplementation(async (url: string) =>
    answer(url === DISPOSE ? 500 : 200),
  );
  await act(async () => root.render(<WriteSync />));
  await settle();
  for (let round = 0; round < ASIDE_AFTER; round++)
    await act(async () => await replayWrites({ force: true }));
  await settle();
  const cards = () =>
    mocks.notices.filter((notice) => notice.id === "writes-check-c-1") as {
      title: string;
      message: string;
      action: { label: string; run: () => void };
      onDismiss: () => Promise<void>;
    }[];
  const card = cards().at(-1)!;
  expect(card.title).toBe("A call result isn't saved yet");
  expect(card.message).toContain("Wants a site visit");
  expect(card.action.label).toBe("Send again");
  // The rest is through: no card that something waits to go by itself.
  expect(mocks.dismissed).toContain(WAITING_NOTICE);
  expect(titles()).not.toContain("All changes saved");

  await act(async () => card.action.run());
  await settle();
  expect(titles()).toContain("Not sent yet");
  expect(unsentWrites()).toHaveLength(1);
  await act(async () => await cards().at(-1)!.onDismiss());
  expect(unsentWrites()).toEqual([]);
});

it("sets the next round after each one, though its time stays the same", async () => {
  setWriteIdentity("p-asha:t-homes");
  await act(async () => root.render(<WriteSync />));
  await settle();
  vi.useFakeTimers();
  const other = "22222222-2222-4222-8222-222222222222";
  const fetchMock = vi.fn().mockImplementation(async () => answer(500));
  vi.stubGlobal("fetch", fetchMock);
  await act(async () => {
    await sendWrite(DISPOSE, body("c-1"));
    for (let round = 0; round < ASIDE_AFTER; round++)
      await replayWrites({ force: true });
  });
  // Another change comes due (5 s after its first try) at the same moment as
  // the one set aside. It goes first and fails; the one aside is still due.
  const due = unsentWrites()[0].nextAt;
  await act(async () => {
    vi.setSystemTime(due - 5_000);
    await sendWrite(`/v1/lead-desk/leads/${other}/notes`, body("c-2"));
  });
  expect(unsentWrites().map((item) => item.nextAt)).toEqual([due, due]);
  fetchMock.mockClear();
  await act(async () => await vi.advanceTimersByTimeAsync(12 * 60_000));
  const urls = fetchMock.mock.calls.map(([url]) => url);
  expect(urls).toContain(DISPOSE);
  vi.useRealTimers();
});

it("has the task lists read again once a stuck change is saved", async () => {
  setWriteIdentity("p-asha:t-homes");
  const fetchMock = vi.fn().mockRejectedValue(new TypeError("offline"));
  vi.stubGlobal("fetch", fetchMock);
  const read = vi.fn();
  window.addEventListener("sx:tasks-changed", read);
  await sendWrite(DISPOSE, body("c-1"));
  await sendWrite("/v1/lead-desk/tasks", body("t-1"));
  fetchMock.mockImplementation(async (url: string) =>
    answer(url === DISPOSE ? 200 : 500),
  );
  await act(async () => root.render(<WriteSync />));
  await settle();
  for (let round = 0; round < ASIDE_AFTER; round++)
    await act(async () => await replayWrites({ force: true }));
  await settle();
  expect(unsentWrites().map((item) => item.stuck)).toEqual([true]);
  read.mockClear();
  fetchMock.mockImplementation(async () => answer(200));
  await act(async () => await replayWrites({ force: true }));
  await settle();
  window.removeEventListener("sx:tasks-changed", read);
  expect(unsentWrites()).toEqual([]);
  expect(read).toHaveBeenCalledTimes(1);
});
