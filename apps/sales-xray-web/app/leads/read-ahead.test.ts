import { afterEach, expect, it, vi } from "vitest";

import {
  addNote,
  likelyNext,
  readLead,
  readLeadAhead,
  readNext,
  readNextAhead,
  setAheadScope,
  type LeadRow,
} from "./leads-client";
import {
  replayWrites,
  resetWrites,
  setWriteIdentity,
} from "../sync/write-queue";
import { announceWorkspaceChange } from "../workspace-change";

const detail = (id: string) => ({
  lead: { lead_id: id, name: "priya shah" },
  events: [],
});

function network() {
  const fetchMock = vi.fn<typeof fetch>(
    async (input) =>
      new Response(
        JSON.stringify(
          String(input).endsWith("/notes")
            ? detail("a")
            : detail(String(input).split("/").pop() ?? ""),
        ),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  setAheadScope(null);
  resetWrites();
  vi.unstubAllGlobals();
});

it("opens a lead read ahead without asking again, and only once", async () => {
  const fetchMock = network();
  setAheadScope("me");
  readLeadAhead("a");
  readLeadAhead("a");
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect((await readLead("a")).lead.lead_id).toBe("a");
  expect(fetchMock).toHaveBeenCalledTimes(1);
  // Taken once: the next opening reads again.
  await readLead("a");
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("drops what was read ahead after a write, or for another identity", async () => {
  const fetchMock = network();
  setAheadScope("me");
  readLeadAhead("a");
  await addNote("a", "Asked for a quote");
  await readLead("a");
  expect(fetchMock).toHaveBeenCalledTimes(3);

  readLeadAhead("b");
  setAheadScope("someone else");
  await readLead("b");
  expect(fetchMock).toHaveBeenCalledTimes(5);

  // Without an identity nothing is read ahead.
  setAheadScope(null);
  readLeadAhead("c");
  expect(fetchMock).toHaveBeenCalledTimes(5);
});

it("starts calling on the first lead read ahead, for the same pipeline only", async () => {
  const fetchMock = network();
  setAheadScope("me");
  readNextAhead("rentals");
  expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
    "/v1/lead-desk/next?pipeline=rentals",
  );
  await readNext(undefined, undefined, "rentals");
  expect(fetchMock).toHaveBeenCalledTimes(1);
  // Another pipeline (or all of them) reads for itself.
  readNextAhead("rentals");
  await readNext();
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it("a cancelled opening never takes the answer read ahead", async () => {
  network();
  setAheadScope("me");
  readLeadAhead("a");
  const controller = new AbortController();
  const read = readLead("a", controller.signal);
  controller.abort();
  await expect(read).rejects.toMatchObject({ name: "AbortError" });
});

it("reads ahead call backs, then overdue, then due now, never later today", () => {
  const row = (id: string, overrides: Partial<LeadRow> = {}) =>
    ({ lead_id: id, why_kind: "due", overdue: false, ...overrides }) as LeadRow;
  expect(
    likelyNext({
      call_back: [row("cb")],
      queue: [
        row("later", { why_kind: "later" }),
        row("now"),
        row("cb"),
        row("late", { overdue: true }),
        row("now2"),
      ],
    }),
  ).toEqual(["cb", "late", "now"]);
  expect(likelyNext({ queue: [row("later", { why_kind: "later" })] })).toEqual(
    [],
  );
});

it("native evidence refresh bypasses and retires an older read-ahead result", async () => {
  let known = false;
  const fetchMock = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          ...detail("a"),
          events: [
            {
              kind: "call",
              confirmation: known ? "call_log" : "not_confirmed",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  );
  vi.stubGlobal("fetch", fetchMock);
  setAheadScope("me");
  readLeadAhead("a");
  known = true;
  expect((await readLead("a", undefined, true)).events[0].confirmation).toBe(
    "call_log",
  );
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect((await readLead("a")).events[0].confirmation).toBe("call_log");
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it("the new layout's lead, read with its older marks, is asked for once too", async () => {
  const fetchMock = network();
  setAheadScope("me");
  readLeadAhead("a", true);
  await readLead("a", undefined, false, true);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(String(fetchMock.mock.calls[0][0])).toMatch(/older_marks=1$/);
});

it("nothing read ahead outlives a change of workspace, also one that is undone", async () => {
  const fetchMock = network();
  setAheadScope("me");
  for (const stage of ["leaving", "arrived", "stayed"] as const) {
    readLeadAhead("a");
    announceWorkspaceChange(stage);
    fetchMock.mockClear();
    await readLead("a");
    expect(fetchMock, stage).toHaveBeenCalledTimes(1);
  }
});

/** A line whose answers come when told, each read's as the lead was then. */
function slowNetwork() {
  const waiting: { url: string; answer: () => void }[] = [];
  const fetchMock = vi.fn<typeof fetch>(
    (input, init) =>
      new Promise((resolve, reject) => {
        const url = String(input);
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("Cancelled", "AbortError")),
        );
        waiting.push({
          url,
          answer: () => resolve(new Response(JSON.stringify(detail("a")))),
        });
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, waiting };
}

it("a change kept on this phone drops what was read ahead when it arrives", async () => {
  const fetchMock = network();
  setAheadScope("me");
  setWriteIdentity("person:workspace");
  fetchMock.mockRejectedValueOnce(new TypeError("offline"));
  await expect(addNote("a", "Asked for a quote")).rejects.toMatchObject({
    kept: true,
  });
  // Back on the line: the lead is read ahead, then the note arrives.
  readLeadAhead("a");
  await replayWrites({ force: true });
  fetchMock.mockClear();
  await readLead("a");
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("what was read ahead while a change was being saved is not shown after it", async () => {
  const { fetchMock, waiting } = slowNetwork();
  setAheadScope("me");
  const saving = addNote("a", "Asked for a quote");
  await vi.waitFor(() => expect(waiting).toHaveLength(1));
  readLeadAhead("a");
  expect(waiting).toHaveLength(2);
  waiting[0].answer();
  await saving;
  // Also when that read is still on its way: it isn't waited for.
  const opened = readLead("a");
  expect(fetchMock).toHaveBeenCalledTimes(3);
  waiting[2].answer();
  expect((await opened).lead.lead_id).toBe("a");
});
