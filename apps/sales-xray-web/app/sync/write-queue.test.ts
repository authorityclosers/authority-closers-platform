// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  addTask,
  dispose,
  LeadsError,
  taskAction,
} from "../leads/leads-client";
import { meetingDone, meetingNotHeld } from "../leads/pipeline/pipeline-client";
import { announceWorkspaceChange } from "../workspace-change";
import {
  ASIDE_AFTER,
  confirmLogOutWithUnsent,
  discardWrite,
  replayWrites,
  resendWrite,
  resetWrites,
  SAVE_WAIT_MS,
  SENDER_HEADER,
  STUCK_AFTER_MS,
  sendWrite,
  loadWriteMirror,
  ONE_WAIT_MS,
  retryStorage,
  setWriteMirror,
  writesMirrored,
  type QueuedWrite,
  type WriteMirror,
  setWriteIdentity,
  unsentWrites,
  writesNow,
  writeLabel,
} from "./write-queue";

const LEAD = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const DISPOSE = `/v1/lead-desk/leads/${LEAD}/dispose`;
const ME = "p-asha:t-homes";

const ok = (body: unknown = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
const status = (code: number) =>
  new Response(JSON.stringify({ detail: "No." }), {
    status: code,
    headers: { "content-type": "application/json" },
  });
const post = (command: string, remark = "Wants a site visit") => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    command_id: command,
    expected_revision: 3,
    connected: true,
    remark,
  }),
});
/** The changes sent (a look at the lead's version sends none). */
const sentBodies = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls
    .map(([, init]) => (init as RequestInit | undefined)?.body)
    .filter((body) => body !== undefined)
    .map((body) => JSON.parse(String(body)) as Record<string, unknown>);

beforeEach(() => {
  resetWrites();
  setWriteIdentity(ME);
});
afterEach(() => {
  resetWrites();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps a call result through a lost connection and sends it again with its command id", async () => {
  const fetchMock = vi
    .fn()
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValueOnce(ok());
  vi.stubGlobal("fetch", fetchMock);
  expect(await sendWrite(DISPOSE, post("c-1"))).toEqual({
    kind: "kept",
    onDevice: true,
  });
  expect(unsentWrites()).toHaveLength(1);
  expect(unsentWrites()[0]).toMatchObject({
    label: "A call result",
    lead: LEAD,
  });
  // Kept on the device itself, not only in memory.
  expect(window.localStorage.getItem("sx-writes:v1")).toContain("c-1");

  await replayWrites({ force: true });
  expect(unsentWrites()).toEqual([]);
  expect(sentBodies(fetchMock).map((body) => body.command_id)).toEqual([
    "c-1",
    "c-1",
  ]);
});

it("keeps it on a busy server or a lapsed sign-in, not on a refusal", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(status(503))
      .mockResolvedValueOnce(status(401))
      .mockResolvedValueOnce(status(422)),
  );
  expect((await sendWrite(DISPOSE, post("c-1"))).kind).toBe("kept");
  expect(
    (await sendWrite(`/v1/lead-desk/leads/${LEAD}/notes`, post("c-2"))).kind,
  ).toBe("kept");
  // Another lead's: the same lead's later change waits its turn (below).
  expect(
    (await sendWrite(`/v1/lead-desk/leads/${OTHER}/follow-up`, post("c-3")))
      .kind,
  ).toBe("refused");
  expect(unsentWrites().map((item) => item.id)).toEqual(["c-1", "c-2"]);
});

it("doesn't make a second change when the same one is saved again while it waits", async () => {
  const fetchMock = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
  vi.stubGlobal("fetch", fetchMock);
  await sendWrite(DISPOSE, post("c-1"));
  await sendWrite(DISPOSE, post("c-2"));
  expect(unsentWrites().map((item) => item.id)).toEqual(["c-1"]);
  expect(sentBodies(fetchMock).map((body) => body.command_id)).toEqual([
    "c-1",
    "c-1",
  ]);
  // A different change is its own.
  await sendWrite(DISPOSE, post("c-3", "Call back Monday"));
  expect(unsentWrites().map((item) => item.id)).toEqual(["c-1", "c-3"]);
});

it("sends a price after the answer that waits, and back to an earlier one last", async () => {
  const fetchMock = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
  vi.stubGlobal("fetch", fetchMock);
  const url = `/v1/lead-desk/leads/${LEAD}/price`;
  const price = (id: string, amount: number) => ({
    ...post(id),
    body: JSON.stringify({ command_id: id, said: "quoted", amount }),
  });
  await sendWrite(DISPOSE, post("c-1"));
  await sendWrite(url, price("c-2", 200_000));
  // The same tapped again is the same change.
  await sendWrite(url, price("c-3", 200_000));
  await sendWrite(url, price("c-4", 250_000));
  await sendWrite(url, price("c-5", 200_000));
  expect(unsentWrites().map((item) => [item.id, item.label])).toEqual([
    ["c-1", "A call result"],
    ["c-2", "A price"],
    ["c-4", "A price"],
    ["c-5", "A price"],
  ]);
  const sent = vi.fn().mockImplementation(async () => ok());
  vi.stubGlobal("fetch", sent);
  await replayWrites({ force: true });
  expect(sentBodies(sent).map((body) => body.command_id)).toEqual([
    "c-1",
    "c-2",
    "c-4",
    "c-5",
  ]);
  expect(unsentWrites()).toEqual([]);
});

it("holds a change the server refuses when sent again, never forcing it", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(status(409)),
  );
  await sendWrite(DISPOSE, post("c-1"));
  await replayWrites({ force: true });
  expect(unsentWrites()).toEqual([
    expect.objectContaining({ id: "c-1", state: "check", status: 409 }),
  ]);
});

it("sets the next call for now when its time went by while the answer waited", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const at = (time: string) =>
    vi.setSystemTime(new Date(`2026-12-23T${time}Z`));
  const answer = (command: string, more: Record<string, unknown>) => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      command_id: command,
      expected_revision: 3,
      connected: false,
      reason: "no_answer",
      ...more,
    }),
  });
  const fetchMock = vi.fn().mockRejectedValue(new TypeError("offline"));
  vi.stubGlobal("fetch", fetchMock);
  at("09:00:00");
  await sendWrite(
    DISPOSE,
    answer("c-1", { follow_up_at: "2026-12-23T10:00:00Z" }),
  );
  await sendWrite(
    `/v1/lead-desk/leads/${OTHER}/stage`,
    answer("c-2", { next_action_at: "2026-12-24T05:30:00Z" }),
  );
  // Never ahead: the server is to say no, as it does at once.
  await sendWrite(
    `/v1/lead-desk/leads/${OTHER}/follow-up`,
    answer("c-3", { at: "2026-12-22T05:30:00Z" }),
  );
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => ok());
  at("10:10:00");
  await replayWrites({ force: true });
  const sent = sentBodies(fetchMock);
  expect(sent.map((body) => body.command_id)).toEqual(["c-1", "c-2", "c-3"]);
  expect(sent[0].follow_up_at).toBe("2026-12-23T10:10:00.000Z");
  expect(sent[1].next_action_at).toBe("2026-12-24T05:30:00Z");
  expect(sent[2].at).toBe("2026-12-22T05:30:00Z");
});

describe("a new task", () => {
  const TASKS = `/v1/lead-desk/leads/${LEAD}/tasks`;
  const task = (command: string, more: Record<string, unknown>) => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ command_id: command, kind: "meeting", ...more }),
  });

  it("waits on the phone without internet and goes once, on a lead or one's own", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    const kept = await addTask(LEAD, {
      kind: "call_back",
      starts_at: "2099-01-05T05:30:00.000Z",
      title: "Call about the visit",
    }).catch((error: unknown) => error);
    expect((kept as LeadsError).kept).toBe(true);
    await sendWrite(
      "/v1/lead-desk/tasks",
      task("t-own", { title: "Print the price list" }),
    );
    expect(unsentWrites().map((item) => [item.label, item.lead])).toEqual([
      ["A task", LEAD],
      ["A task", null],
    ]);
    // Asked for again while it waits, at another moment: the same task.
    await addTask(LEAD, {
      kind: "call_back",
      starts_at: "2099-01-05T05:30:00.000Z",
      title: "Call about the visit",
    }).catch(() => undefined);
    expect(unsentWrites()).toHaveLength(2);

    const online = vi.fn().mockImplementation(async () => ok());
    vi.stubGlobal("fetch", online);
    await replayWrites({ force: true });
    expect(unsentWrites()).toEqual([]);
    expect(
      sentBodies(online)
        .map((body) => body.title)
        .sort(),
    ).toEqual(["Call about the visit", "Print the price list"]);
    // A time still ahead stays as it was picked.
    expect(
      sentBodies(online).find((body) => body.kind === "call_back")?.starts_at,
    ).toBe("2099-01-05T05:30:00.000Z");
  });

  it("is due now when its time went by while it waited, and keeps its length", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T09:00:00Z"));
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    await sendWrite(
      TASKS,
      task("t-1", {
        starts_at: "2026-12-21T10:00:00Z",
        ends_at: "2026-12-21T11:00:00Z",
      }),
    );
    // Due at the tap itself, with no end.
    await sendWrite(
      "/v1/lead-desk/tasks",
      task("t-2", { starts_at: "2026-12-21T09:00:00Z" }),
    );
    const online = vi.fn().mockImplementation(async () => ok());
    vi.stubGlobal("fetch", online);
    vi.setSystemTime(new Date("2026-12-23T04:00:00Z"));
    await replayWrites({ force: true });
    expect(sentBodies(online)).toEqual([
      expect.objectContaining({
        command_id: "t-1",
        starts_at: "2026-12-23T04:00:00.000Z",
        ends_at: "2026-12-23T05:00:00.000Z",
      }),
      expect.objectContaining({
        command_id: "t-2",
        starts_at: "2026-12-23T04:00:00.000Z",
      }),
    ]);
    expect(sentBodies(online)[1]).not.toHaveProperty("ends_at");
  });
});

it("sends again oldest first, and stops at the first that doesn't arrive", async () => {
  const fetchMock = vi.fn().mockRejectedValue(new TypeError("offline"));
  vi.stubGlobal("fetch", fetchMock);
  await sendWrite(DISPOSE, post("c-1"));
  await sendWrite(`/v1/lead-desk/leads/${LEAD}/notes`, post("c-2"));
  fetchMock.mockReset();
  fetchMock
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValue(ok());
  await replayWrites({ force: true });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(unsentWrites()).toHaveLength(2);
  await replayWrites({ force: true });
  expect(
    sentBodies(fetchMock)
      .slice(1)
      .map((body) => body.command_id),
  ).toEqual(["c-1", "c-2"]);
  expect(unsentWrites()).toEqual([]);
});

it("waits before sending again unless asked to send now", async () => {
  vi.useFakeTimers();
  const fetchMock = vi.fn().mockRejectedValue(new TypeError("offline"));
  vi.stubGlobal("fetch", fetchMock);
  await sendWrite(DISPOSE, post("c-1"));
  fetchMock.mockReset().mockResolvedValue(ok());
  await replayWrites();
  expect(fetchMock).not.toHaveBeenCalled();
  vi.advanceTimersByTime(5_000);
  await replayWrites();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("sends a change only for the person and workspace that made it", async () => {
  const fetchMock = vi.fn().mockRejectedValue(new TypeError("offline"));
  vi.stubGlobal("fetch", fetchMock);
  await sendWrite(DISPOSE, post("c-1"));
  setWriteIdentity("p-other:t-homes");
  expect(unsentWrites()).toEqual([]);
  fetchMock.mockReset().mockResolvedValue(ok());
  await replayWrites({ force: true });
  expect(fetchMock).not.toHaveBeenCalled();
  setWriteIdentity(ME);
  await replayWrites({ force: true });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

describe("a switch of workspace", () => {
  const senders = (fetchMock: ReturnType<typeof vi.fn>) =>
    fetchMock.mock.calls
      .map(([, init]) => init as RequestInit | undefined)
      .filter((init) => init?.body !== undefined)
      .map((init) => new Headers(init!.headers).get(SENDER_HEADER));

  it("says whose change it is, on the first try and when it is sent again", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue(ok());
    vi.stubGlobal("fetch", fetchMock);
    await sendWrite(DISPOSE, post("c-1"));
    await replayWrites({ force: true });
    expect(senders(fetchMock)).toEqual([ME, ME]);
    // The first try keeps the headers it was given.
    const [, first] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(first.headers).get("content-type")).toBe(
      "application/json",
    );
  });

  it("keeps a change waiting until the server is back in its workspace", async () => {
    let serverIn = "p-asha:t-other";
    const fetchMock = vi.fn(async (_: string, init?: RequestInit) =>
      new Headers(init?.headers).get(SENDER_HEADER) === serverIn
        ? ok()
        : status(425),
    );
    vi.stubGlobal("fetch", fetchMock);
    expect(await sendWrite(DISPOSE, post("c-1"))).toMatchObject({
      kind: "kept",
    });
    await replayWrites({ force: true });
    expect(unsentWrites()).toMatchObject([{ identity: ME, state: "waiting" }]);
    serverIn = ME;
    await replayWrites({ force: true });
    expect(unsentWrites()).toEqual([]);
  });

  it("sends nothing while the switch is under way, and goes on when it is given up", async () => {
    const fetchMock = vi.fn(async () => ok());
    vi.stubGlobal("fetch", fetchMock);
    announceWorkspaceChange("leaving");
    expect(await sendWrite(DISPOSE, post("c-1"))).toMatchObject({
      kind: "kept",
    });
    await replayWrites({ force: true });
    expect(fetchMock).not.toHaveBeenCalled();
    announceWorkspaceChange("stayed");
    await vi.waitFor(() => expect(unsentWrites()).toEqual([]));
    expect(senders(fetchMock)).toEqual([ME]);
  });

  it("leaves the rest of a round waiting once the person has moved on", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => status(503)),
    );
    await sendWrite(DISPOSE, post("c-1"));
    await sendWrite(DISPOSE.replace(LEAD, OTHER), post("c-2"));
    const fetchMock = vi.fn(async () => {
      // The tap on another workspace, while the first change is on its way.
      announceWorkspaceChange("leaving");
      return ok();
    });
    vi.stubGlobal("fetch", fetchMock);
    await replayWrites({ force: true });
    expect(sentBodies(fetchMock).map((body) => body.command_id)).toEqual([
      "c-1",
    ]);
    // The other workspace's frame is up: its own changes go, these wait.
    announceWorkspaceChange("arrived");
    setWriteIdentity("p-asha:t-other");
    await replayWrites({ force: true });
    expect(sentBodies(fetchMock)).toHaveLength(1);
    setWriteIdentity(ME);
    expect(unsentWrites().map((item) => item.id)).toEqual(["c-2"]);
  });

  it("files a change made on arrival with the workspace arrived in", async () => {
    const fetchMock = vi.fn(async () => ok());
    vi.stubGlobal("fetch", fetchMock);
    announceWorkspaceChange("leaving");
    announceWorkspaceChange("arrived");
    expect(await sendWrite(DISPOSE, post("c-1"))).toMatchObject({
      kind: "sent",
    });
    expect(senders(fetchMock)).toEqual([null]);
  });
});

it("lets settings and other changes fail as before, without keeping them", async () => {
  expect(writeLabel("PUT", "/v1/lead-desk/settings")).toBeNull();
  expect(writeLabel("POST", "/v1/lead-desk/leads/bulk")).toBeNull();
  expect(writeLabel("POST", "/v1/lead-desk/leads")).toBe("A new lead");
  expect(writeLabel("PATCH", `/v1/lead-desk/leads/${LEAD}`)).toBe(
    "A lead's details",
  );
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
  await expect(
    sendWrite("/v1/lead-desk/settings", { ...post("c-1"), method: "PUT" }),
  ).rejects.toThrow();
  expect(unsentWrites()).toEqual([]);
  // Signed out: nothing is kept for nobody.
  setWriteIdentity(null);
  await expect(sendWrite(DISPOSE, post("c-2"))).rejects.toThrow();
  setWriteIdentity(ME);
  expect(unsentWrites()).toEqual([]);
});

it("tells the after-call card its result is kept, not lost", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
  const failure = await dispose(
    { lead_id: LEAD, revision: 3 },
    { connected: true, remark: "Site visit" },
  ).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(LeadsError);
  expect((failure as LeadsError).kept).toBe(true);
  expect((failure as LeadsError).message).toContain("kept on this phone");
  expect(unsentWrites()).toEqual([
    expect.objectContaining({ label: "A call result" }),
  ]);
});

it("asks before logging out with changes waiting, and sends them when staying", async () => {
  const fetchMock = vi.fn().mockRejectedValue(new TypeError("offline"));
  vi.stubGlobal("fetch", fetchMock);
  expect(confirmLogOutWithUnsent()).toBe(true);
  await sendWrite(DISPOSE, post("c-1"));
  const confirm = vi.fn<(message?: string) => boolean>(() => false);
  vi.stubGlobal("confirm", confirm);
  fetchMock.mockReset().mockResolvedValue(ok());
  expect(confirmLogOutWithUnsent()).toBe(false);
  expect(confirm.mock.calls[0][0]).toContain(
    "1 change isn't on Sales XRay yet (a call result)",
  );
  await vi.waitFor(() => expect(unsentWrites()).toEqual([]));
  confirm.mockReturnValue(true);
  fetchMock.mockRejectedValue(new TypeError("offline"));
  await sendWrite(DISPOSE, post("c-2"));
  expect(confirmLogOutWithUnsent()).toBe(true);
  // Logging out keeps it for the next sign-in here.
  expect(unsentWrites()).toHaveLength(1);
});

it("holds a change the phone can't store, says so, and stores it when it can", async () => {
  const full = vi
    .spyOn(window.localStorage, "setItem")
    .mockImplementation(() => {
      throw new DOMException(
        "The quota has been exceeded.",
        "QuotaExceededError",
      );
    });
  const fetchMock = vi.fn().mockRejectedValue(new TypeError("offline"));
  vi.stubGlobal("fetch", fetchMock);
  expect(await sendWrite(DISPOSE, post("c-1"))).toEqual({
    kind: "kept",
    onDevice: false,
  });
  // Not dropped: held while the app runs, and the state says the phone is full.
  expect(unsentWrites().map((item) => item.id)).toEqual(["c-1"]);
  expect(writesNow()).toMatchObject({ waiting: 1, storageFull: true });
  full.mockRestore();
  fetchMock.mockRejectedValue(new TypeError("still offline"));
  await retryStorage();
  expect(window.localStorage.getItem("sx-writes:v1")).toContain("c-1");
  expect(writesNow().storageFull).toBe(false);
});

describe("a weak connection", () => {
  it("gives up waiting after 10 seconds and keeps the change on the phone", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const silent = vi.fn(() => new Promise<Response>(() => undefined));
    vi.stubGlobal("fetch", silent);
    const saving = sendWrite(DISPOSE, post("c-slow"));
    let result: unknown = null;
    void saving.then((value) => (result = value));
    await vi.advanceTimersByTimeAsync(SAVE_WAIT_MS - 100);
    expect(result).toBeNull();
    await vi.advanceTimersByTimeAsync(200);
    expect(result).toEqual({ kind: "kept", onDevice: true });
    expect(SAVE_WAIT_MS).toBe(10_000);
    expect(unsentWrites()).toHaveLength(1);
    // And it goes by itself once the line answers, with the same command id.
    const answers = vi.fn().mockImplementation(async () => ok());
    vi.stubGlobal("fetch", answers);
    await replayWrites({ force: true });
    expect(unsentWrites()).toEqual([]);
    expect(sentBodies(answers)[0].command_id).toBe("c-slow");
  });

  it("ends a change that doesn't wait here once it has had no answer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const silent = vi.fn<typeof fetch>(() => new Promise(() => undefined));
    vi.stubGlobal("fetch", silent);
    let said: unknown = null;
    void taskAction({ task_id: OTHER, revision: 2 }, "done").catch(
      (error: unknown) => (said = error),
    );
    await vi.advanceTimersByTimeAsync(ONE_WAIT_MS - 100);
    expect(said).toBeNull();
    await vi.advanceTimersByTimeAsync(200);
    expect(said).toMatchObject({
      message: "Sales XRay isn't answering. Try again.",
      kept: false,
    });
    expect(unsentWrites()).toEqual([]);
    // Many leads, or a file, may take their time: no limit on those.
    for (const long of ["/leads/bulk", "/leads/archive", "/imports"])
      void sendWrite(`/v1/lead-desk${long}`, post("c-long"));
    expect(silent.mock.calls.map(([, init]) => Boolean(init?.signal))).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });

  it("never lets one silent send hold up the next round for good", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    void sendWrite(DISPOSE, post("c-1"));
    await vi.advanceTimersByTimeAsync(SAVE_WAIT_MS + 100);
    const round = replayWrites({ force: true });
    let over = false;
    void round.then(() => (over = true));
    await vi.advanceTimersByTimeAsync(31_000);
    expect(over).toBe(true);
    expect(unsentWrites()).toHaveLength(1);
  });
});

describe("two changes to one lead", () => {
  const FOLLOW = `/v1/lead-desk/leads/${LEAD}/follow-up`;
  const moved = (revision: number) => ok({ lead: { revision } });

  it("sends the second on the version the first one left", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockRejectedValueOnce(new TypeError("offline"));
    vi.stubGlobal("fetch", fetchMock);
    await sendWrite(DISPOSE, post("c-1"));
    await sendWrite(FOLLOW, post("c-2", "Call after lunch"));
    expect(unsentWrites()).toHaveLength(2);

    const online = vi
      .fn()
      .mockImplementationOnce(async () => moved(4))
      .mockImplementationOnce(async () => moved(5));
    vi.stubGlobal("fetch", online);
    await replayWrites({ force: true });
    expect(
      sentBodies(online).map((body) => [
        body.command_id,
        body.expected_revision,
      ]),
    ).toEqual([
      ["c-1", 3],
      ["c-2", 4],
    ]);
    expect(unsentWrites()).toEqual([]);
  });

  it("keeps their order when the second is saved back online", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValueOnce(new TypeError("offline")),
    );
    await sendWrite(DISPOSE, post("c-1"));
    const online = vi
      .fn()
      .mockImplementationOnce(async () => moved(4))
      .mockImplementationOnce(async () => moved(5));
    vi.stubGlobal("fetch", online);
    const result = await sendWrite(FOLLOW, post("c-2", "Call after lunch"));
    expect(result.kind).toBe("sent");
    expect(sentBodies(online).map((body) => body.command_id)).toEqual([
      "c-1",
      "c-2",
    ]);
    expect(sentBodies(online)[1].expected_revision).toBe(4);
    expect(unsentWrites()).toEqual([]);
  });

  it("says no on screen when the second itself is refused", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValueOnce(new TypeError("offline")),
    );
    await sendWrite(DISPOSE, post("c-1"));
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementationOnce(async () => moved(4))
        .mockImplementationOnce(async () => status(422)),
    );
    const result = await sendWrite(FOLLOW, post("c-2"));
    expect(result.kind).toBe("refused");
    expect(unsentWrites()).toEqual([]);
  });
});

it("leaves a change alone while its own send is under way, and sends it again once that has ended", async () => {
  vi.useFakeTimers();
  try {
    const slow = vi.fn(() => new Promise<Response>(() => undefined));
    vi.stubGlobal("fetch", slow);
    const saving = sendWrite(DISPOSE, post("c-slow"));
    await vi.advanceTimersByTimeAsync(3000);
    await replayWrites();
    expect(sentBodies(slow)).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(SAVE_WAIT_MS);
    expect((await saving).kind).toBe("kept");
    const back = vi.fn(async () => ok());
    vi.stubGlobal("fetch", back);
    await replayWrites({ force: true });
    expect(sentBodies(back).map((body) => body.command_id)).toEqual(["c-slow"]);
    expect(unsentWrites()).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

it("sends a refused change again on the lead as it is now, once asked", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValue(status(409)),
  );
  await sendWrite(DISPOSE, post("c-1"));
  await replayWrites({ force: true });
  expect(unsentWrites()[0].state).toBe("check");

  // The lead can't be read: the change stays as it was.
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
  expect(await resendWrite("c-1")).toBe(false);
  expect(unsentWrites()[0].state).toBe("check");

  const online = vi
    .fn()
    .mockImplementationOnce(async () => ok({ lead: { revision: 9 } }))
    .mockImplementationOnce(async () => ok({ lead: { revision: 10 } }));
  vi.stubGlobal("fetch", online);
  expect(await resendWrite("c-1")).toBe(true);
  expect(online.mock.calls[0][0]).toBe(`/v1/lead-desk/leads/${LEAD}`);
  expect(
    JSON.parse(String((online.mock.calls[1][1] as RequestInit).body)),
  ).toMatchObject({ command_id: "c-1", expected_revision: 9 });
  expect(unsentWrites()).toEqual([]);
});

describe("the IndexedDB copy", () => {
  let disk: QueuedWrite[] | null;
  let previous: WriteMirror;
  const memoryDisk: WriteMirror = {
    read: async () => disk,
    write: async (list) => {
      disk = list;
    },
  };
  beforeEach(() => {
    disk = null;
    previous = setWriteMirror(memoryDisk);
  });
  afterEach(() => {
    setWriteMirror(previous);
  });

  it("keeps a change saved just before the app was swiped away, and sends it once", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("offline"));
    vi.stubGlobal("fetch", fetchMock);
    await sendWrite(DISPOSE, post("c-1"));
    await writesMirrored();
    // Swiped away before localStorage reached the disk: it starts empty.
    resetWrites();
    setWriteIdentity(ME);
    expect(unsentWrites()).toEqual([]);
    await loadWriteMirror();
    expect(unsentWrites().map((item) => item.id)).toEqual(["c-1"]);
    fetchMock.mockReset().mockResolvedValue(ok());
    await replayWrites({ force: true });
    expect(sentBodies(fetchMock).map((body) => body.command_id)).toEqual([
      "c-1",
    ]);
    expect(unsentWrites()).toEqual([]);
  });

  it("never brings back a change the person closed (persona QA, 31 Oct 2026)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    await sendWrite(DISPOSE, post("c-1"));
    await writesMirrored();
    const copy = disk;
    discardWrite("c-1");
    await writesMirrored();
    // The IndexedDB copy lagged and still holds it.
    disk = copy;
    await loadWriteMirror();
    expect(unsentWrites()).toEqual([]);
  });

  it("keeps a change in both copies as one change", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    await sendWrite(DISPOSE, post("c-1"));
    await writesMirrored();
    await loadWriteMirror();
    expect(unsentWrites().map((item) => item.id)).toEqual(["c-1"]);
  });

  it("carries on with localStorage alone when IndexedDB fails", async () => {
    setWriteMirror({
      read: async () => {
        throw new Error("IndexedDB is blocked");
      },
      write: async () => {
        throw new Error("IndexedDB is blocked");
      },
    });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    expect(await sendWrite(DISPOSE, post("c-1"))).toEqual({
      kind: "kept",
      onDevice: true,
    });
    await writesMirrored();
    await expect(loadWriteMirror()).resolves.toBeUndefined();
    expect(unsentWrites().map((item) => item.id)).toEqual(["c-1"]);
  });
});

describe("a change the server keeps failing on", () => {
  const note = (lead: string) => `/v1/lead-desk/leads/${lead}/notes`;
  const THIRD = "33333333-3333-4333-8333-333333333333";
  /** Notes on three leads made without internet; then only `bad` fails. */
  const offlineThenFailing = async (bad: string, answer: () => Response) => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("offline"));
    vi.stubGlobal("fetch", fetchMock);
    await sendWrite(note(LEAD), post("a-1"));
    await sendWrite(note(OTHER), post("b-1"));
    await sendWrite(note(THIRD), post("c-1"));
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string) =>
      url === note(bad) ? answer() : ok(),
    );
    return fetchMock;
  };
  const ids = (fetchMock: ReturnType<typeof vi.fn>) =>
    sentBodies(fetchMock).map((body) => body.command_id);

  it("lets the other leads' changes go, and shows the one that stays", async () => {
    const fetchMock = await offlineThenFailing(LEAD, () => status(500));
    for (let round = 0; round <= ASIDE_AFTER; round++)
      await replayWrites({ force: true });
    expect(ids(fetchMock)).toEqual(["a-1", "a-1", "a-1", "b-1", "c-1", "a-1"]);
    expect(unsentWrites().map((item) => item.id)).toEqual(["a-1"]);
    expect(writesNow().waiting).toBe(0);
    expect(writesNow().stuck.map((item) => item.id)).toEqual(["a-1"]);
  });

  it("shows the card as soon as another save succeeds in the same workspace", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => status(500));
    vi.stubGlobal("fetch", fetchMock);
    await sendWrite(note(LEAD), post("a-1"));
    for (let round = 1; round < ASIDE_AFTER; round++)
      await replayWrites({ force: true });
    const due = writesNow().nextAt;
    fetchMock.mockImplementation(async () => ok());
    setWriteIdentity("p-asha:t-other");
    await sendWrite(note(OTHER), post("b-1"));
    setWriteIdentity(ME);
    expect(writesNow().stuck).toEqual([]);
    await sendWrite(note(THIRD), post("c-1"));
    expect(writesNow().stuck.map((item) => item.id)).toEqual(["a-1"]);
    expect(writesNow().nextAt).toBe(due);
  });

  it.each(["done", "not-held"])(
    "keeps a meeting %s ahead of its lead's next change, but lets other leads go",
    async (result) => {
      const meeting = "44444444-4444-4444-8444-444444444444";
      const lead = { lead_id: LEAD, revision: 3 };
      const command = "55555555-5555-4555-8555-555555555555";
      const fetchMock = vi.fn().mockRejectedValue(new TypeError("offline"));
      vi.stubGlobal("fetch", fetchMock);
      const first =
        result === "done"
          ? meetingDone(
              lead,
              meeting,
              { outcome: "other", note: "Done" },
              command,
            )
          : meetingNotHeld(
              lead,
              meeting,
              { status: "missed", step: "later" },
              command,
            );
      await expect(first).rejects.toMatchObject({ kept: true });
      await sendWrite(note(OTHER), post("b-1"));
      fetchMock.mockReset();
      fetchMock.mockImplementation(async (url: string) =>
        url.includes("/meetings/") ? status(500) : ok(),
      );
      await sendWrite(`/v1/lead-desk/leads/${LEAD}/price`, post("a-2"));
      for (let round = 0; round <= ASIDE_AFTER; round++)
        await replayWrites({ force: true });
      expect(ids(fetchMock)).not.toContain("a-2");
      expect(ids(fetchMock)).toContain("b-1");
      expect(unsentWrites().map((item) => item.lead)).toEqual([LEAD, LEAD]);
      fetchMock.mockReset();
      fetchMock.mockImplementation(async () =>
        ok({ lead: { lead_id: LEAD, revision: 4 } }),
      );
      await replayWrites({ force: true });
      expect(ids(fetchMock)).toEqual([command, "a-2"]);
      expect(sentBodies(fetchMock)[0]).not.toHaveProperty("lead_id");
      expect(sentBodies(fetchMock)[1].expected_revision).toBe(4);
      expect(unsentWrites()).toEqual([]);
    },
  );

  it("keeps changes in order until a saved meeting without its lead returns its owner", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => status(500));
    vi.stubGlobal("fetch", fetchMock);
    await sendWrite(`/v1/lead-desk/meetings/${OTHER}/done`, post("old"));
    for (let round = 0; round < ASIDE_AFTER; round++)
      await replayWrites({ force: true });
    await sendWrite(note(LEAD), post("second"));
    expect(ids(fetchMock)).not.toContain("second");
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () =>
      ok({ lead: { lead_id: LEAD, revision: 4 } }),
    );
    await replayWrites({ force: true });
    expect(ids(fetchMock)).toEqual(["old", "second"]);
    expect(sentBodies(fetchMock)[1].expected_revision).toBe(4);
  });

  it("keeps later changes to the same lead behind it, in their order", async () => {
    const fetchMock = await offlineThenFailing(LEAD, () => status(500));
    await sendWrite(note(LEAD), post("a-2", "Second"));
    for (let round = 0; round <= ASIDE_AFTER; round++)
      await replayWrites({ force: true });
    expect(ids(fetchMock)).not.toContain("a-2");
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => ok());
    await replayWrites({ force: true });
    expect(ids(fetchMock)).toEqual(["a-1", "a-2"]);
    expect(unsentWrites()).toEqual([]);
  });

  it("sends it again when asked, or lets it go when closed", async () => {
    const fetchMock = await offlineThenFailing(LEAD, () => status(500));
    for (let round = 0; round <= ASIDE_AFTER; round++)
      await replayWrites({ force: true });
    expect(await resendWrite("a-1")).toBe(false);
    expect(writesNow().stuck).toHaveLength(1);
    fetchMock.mockImplementation(async () => ok());
    expect(await resendWrite("a-1")).toBe(true);
    expect(unsentWrites()).toEqual([]);
  });

  it("doesn't call it stuck in a short outage, and stops at the first that doesn't arrive", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockImplementation(async () => status(503));
    vi.stubGlobal("fetch", fetchMock);
    await sendWrite(note(LEAD), post("a-1"));
    await sendWrite(note(OTHER), post("b-1"));
    for (let round = 0; round < ASIDE_AFTER; round++)
      await replayWrites({ force: true });
    expect(writesNow()).toMatchObject({ waiting: 2, stuck: [] });
    // Down for long: shown, though nothing else has gone through either.
    vi.setSystemTime(Date.now() + STUCK_AFTER_MS);
    await replayWrites({ force: true });
    await replayWrites({ force: true });
    expect(writesNow().stuck.map((item) => item.id)).toContain("a-1");
    vi.useRealTimers();
  });

  it("never sets a change aside for having no internet", async () => {
    const fetchMock = await offlineThenFailing(LEAD, () => {
      throw new TypeError("offline");
    });
    for (let round = 0; round < 8; round++) await replayWrites({ force: true });
    expect(new Set(ids(fetchMock))).toEqual(new Set(["a-1"]));
    expect(writesNow()).toMatchObject({ waiting: 3, stuck: [] });
  });

  it("goes on by itself when the first of the line is due", async () => {
    vi.useFakeTimers();
    await offlineThenFailing(LEAD, () => status(500));
    await sendWrite(note(LEAD), post("a-2", "Second"));
    for (let round = 0; round <= ASIDE_AFTER; round++)
      await replayWrites({ force: true });
    const first = unsentWrites().find((item) => item.id === "a-1");
    expect(writesNow().nextAt).toBe(first?.nextAt);
    vi.useRealTimers();
  });

  it("goes when due though the queue's first isn't due yet", async () => {
    vi.useFakeTimers();
    const fetchMock = await offlineThenFailing(LEAD, () => status(500));
    for (let round = 0; round <= ASIDE_AFTER; round++)
      await replayWrites({ force: true });
    // Only the one set aside is left; another change then waits for its turn.
    const aside = unsentWrites().find((item) => item.id === "a-1")!;
    vi.setSystemTime(aside.nextAt - 1_000);
    fetchMock.mockImplementation(async () => {
      throw new TypeError("offline");
    });
    await sendWrite(note(OTHER), post("b-2"));
    const queued = unsentWrites().find((item) => item.id === "b-2")!;
    expect(queued.nextAt).toBeGreaterThan(aside.nextAt);
    vi.setSystemTime(aside.nextAt);
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => ok());
    await replayWrites();
    expect(ids(fetchMock)).toEqual(["a-1"]);
    expect(unsentWrites().map((item) => item.id)).toEqual(["b-2"]);
    expect(writesNow().nextAt).toBe(queued.nextAt);
    vi.useRealTimers();
  });

  it("asks to look at the lead first when it is refused in the end", async () => {
    const fetchMock = await offlineThenFailing(LEAD, () => status(500));
    for (let round = 0; round <= ASIDE_AFTER; round++)
      await replayWrites({ force: true });
    expect(writesNow().stuck).toHaveLength(1);
    fetchMock.mockImplementation(async () => status(409));
    await replayWrites({ force: true });
    expect(writesNow().stuck).toEqual([]);
    expect(writesNow().check).toMatchObject([
      { id: "a-1", status: 409, stuck: false },
    ]);
  });
});
