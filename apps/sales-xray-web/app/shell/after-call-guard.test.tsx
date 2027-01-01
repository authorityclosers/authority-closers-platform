import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { NativeCall } from "../leads/native-phone";
import {
  answeredCallFor,
  callToAnswer,
  leadDidntOpen,
  leadOpened,
  OPEN_WAIT_MS,
  releaseCallToAnswer,
  rememberDial,
} from "../leads/pending-answer";
import { AfterCallGuard, showingLead } from "./after-call-guard";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const phone = vi.hoisted(() => ({
  inApp: true,
  listeners: [] as ((call: NativeCall) => void)[],
  signals: [] as ((event: string) => void)[],
  /** The lead's own read: null answers nothing. */
  lead: null as { ok: boolean; status?: number } | null,
  reads: 0,
  handed: [] as string[],
  last: null as NativeCall | null,
  pending: [] as NativeCall[],
}));

vi.mock("../leads/native-phone", () => ({
  inPhoneApp: () => phone.inApp,
  setCallAccount: vi.fn(),
  readPendingCalls: async () => phone.pending,
  onPhoneCall: (listener: (call: NativeCall) => void) => {
    phone.listeners.push(listener);
    return () => {
      phone.listeners = phone.listeners.filter((item) => item !== listener);
    };
  },
  onPhoneSignal: (listener: (event: string) => void) => {
    phone.signals.push(listener);
    return () => {
      phone.signals = phone.signals.filter((item) => item !== listener);
    };
  },
  readLastCall: async (leadId: string) =>
    phone.last?.leadId === leadId ? phone.last : null,
}));
vi.mock(import("../leads/leads-client"), async (original) => {
  const real = await original();
  return {
    ...real,
    readLead: (async (leadId: string) => {
      phone.reads += 1;
      if (!phone.lead?.ok)
        throw new real.LeadsError("Not now", phone.lead?.status ?? 0);
      return { lead: { lead_id: leadId } };
    }) as unknown as typeof real.readLead,
  };
});
vi.mock("../leads/lead-handoff", () => ({
  handOverAnswer: (leadId: string) => phone.handed.push(leadId),
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    context: { personId: "person-1", tenantId: "tenant-1" },
  }),
}));

const ACCOUNT = "tenant-1:person-1";
let root: Root;
let host: HTMLDivElement;
const opened: string[] = [];

const ended = (leadId: string, connected: boolean | null): NativeCall => ({
  leadId,
  number: "+919876543210",
  startedMs: Date.now() - 60_000,
  endedMs: Date.now() - 5_000,
  durationSeconds: null,
  connected,
  result: connected === false ? "no_answer" : "answered",
  recording: null,
  final: true,
});

const hear = (call: NativeCall) =>
  act(() => phone.listeners.forEach((listen) => listen(call)));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(Date.parse("2026-11-19T12:00:00Z"));
  phone.inApp = true;
  phone.listeners = [];
  phone.signals = [];
  leadOpened("lead-1");
  phone.lead = null;
  phone.reads = 0;
  phone.handed = [];
  phone.last = null;
  phone.pending = [];
  opened.length = 0;
  localStorage.clear();
  window.history.replaceState(null, "", "/home");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const mount = () =>
  act(() =>
    root.render(<AfterCallGuard openLead={(href) => opened.push(href)} />),
  );

it("brings the seller back to the lead's question after a call, until it is answered", () => {
  mount();
  hear(ended("lead-1", null));
  expect(phone.handed).toEqual(["lead-1"]);
  expect(opened).toEqual(["/leads?lead=lead-1"]);

  // On the lead: nothing more. Navigating away: back again.
  window.history.replaceState(null, "", "/leads?lead=lead-1");
  act(() => vi.advanceTimersByTime(4_000));
  expect(opened).toHaveLength(1);
  window.history.replaceState(null, "", "/calls");
  act(() => vi.advanceTimersByTime(2_000));
  expect(opened).toEqual(["/leads?lead=lead-1", "/leads?lead=lead-1"]);

  // Saved: the seller goes where they like.
  act(() => answeredCallFor(ACCOUNT, "lead-1"));
  window.history.replaceState(null, "", "/home");
  act(() => vi.advanceTimersByTime(6_000));
  expect(opened).toHaveLength(2);
});

// The question is drawn on its lead: while that lead doesn't open there is
// nothing to answer, and the seller can go on with the app meanwhile.
const LEAD = "/leads?lead=lead-1";
const go = (href: string, stay = 2_000) => {
  window.history.replaceState(null, "", href);
  return act(async () => vi.advanceTimersByTime(stay));
};

it("lets the seller go on while the lead doesn't open, and asks again once it does", async () => {
  mount();
  hear(ended("lead-1", null));
  expect(opened).toEqual([LEAD]);
  // A moment for the lead to open: still brought back.
  await go(LEAD);
  await go("/home");
  expect(opened).toEqual([LEAD, LEAD]);
  // It hasn't opened: the seller stays where they went, and it is read again
  // out of sight, twice a minute at most.
  await go(LEAD, OPEN_WAIT_MS);
  await go("/home", 60_000);
  await go("/calls", 60_000);
  expect(opened).toHaveLength(2);
  expect(phone.reads).toBeGreaterThan(1);
  expect(phone.reads).toBeLessThan(6);
  expect(callToAnswer(ACCOUNT)?.leadId).toBe("lead-1");

  // Online again: it opens, and its question is back.
  phone.lead = { ok: true };
  await act(async () => window.dispatchEvent(new Event("online")));
  await go("/calls");
  expect(opened).toHaveLength(3);
  expect(phone.handed.at(-1)).toBe("lead-1");
});

it("lets the seller leave at once when the lead says it didn't open, and looks again back in the app", async () => {
  mount();
  hear(ended("lead-1", null));
  leadDidntOpen(callToAnswer(ACCOUNT)!);
  await go("/home", 5_000);
  const reads = phone.reads;
  await act(async () => phone.signals.forEach((signal) => signal("resume")));
  expect(phone.reads).toBe(reads + 1);
  await go("/home", 5_000);
  expect(opened).toHaveLength(1);
  phone.lead = { ok: true };
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await go("/home");
  expect(opened).toHaveLength(2);
});

it("still knows the lead didn't open when a page loads anew", async () => {
  const call = { leadId: "lead-1", startedMs: Date.now() - 60_000 };
  leadDidntOpen(call);
  vi.resetModules();
  const anew = await import("../leads/pending-answer");
  expect(anew.leadStaysShut(call)).toBe(true);
  // Another call to that lead is asked about as always.
  expect(anew.leadStaysShut({ ...call, startedMs: Date.now() })).toBe(false);
});

it("brings the seller to a lead that is no longer theirs, which lets the call go", async () => {
  mount();
  hear(ended("lead-1", null));
  leadDidntOpen(callToAnswer(ACCOUNT)!);
  phone.lead = { ok: false, status: 404 };
  await go("/home");
  await go("/home");
  expect(opened).toHaveLength(2);
});

it("holds the seller to a lead that opened, and to its next call", async () => {
  mount();
  hear(ended("lead-1", null));
  const left = leadOpened("lead-1");
  await go(LEAD, 60_000);
  left();
  await go("/home");
  expect(opened).toHaveLength(2);
  // A lead that didn't open for one call is asked for again after the next.
  leadDidntOpen(callToAnswer(ACCOUNT)!);
  act(() => answeredCallFor(ACCOUNT, "lead-1"));
  await go("/home", 60_000);
  expect(opened).toHaveLength(2);
  hear(ended("lead-1", null));
  expect(opened).toHaveLength(3);
});

it("holds nobody after a call the phone knows didn't connect", () => {
  mount();
  hear(ended("lead-1", false));
  act(() => vi.advanceTimersByTime(4_000));
  expect(opened).toEqual([]);
});

it("leaves a lead alone that is open without an address, in the company app", () => {
  const agent = vi
    .spyOn(window.navigator, "userAgent", "get")
    .mockReturnValue("Android SalesXrayApp/1.0.219 SalesXrayCompany/1");
  window.history.replaceState(null, "", "/leads/");
  const closed = leadOpened("lead-1");
  mount();
  hear(ended("lead-1", null));
  act(() => vi.advanceTimersByTime(6_000));
  // Opened a second time, the phone's Back would only close the copy.
  expect(opened).toEqual([]);
  closed();
  act(() => vi.advanceTimersByTime(2_000));
  expect(opened).toEqual(["/leads?lead=lead-1"]);
  agent.mockRestore();
});

it("does nothing in a browser", () => {
  phone.inApp = false;
  mount();
  expect(phone.listeners).toHaveLength(0);
});

it("still holds after the app is closed and opened again", () => {
  mount();
  hear(ended("lead-2", true));
  act(() => root.unmount());
  opened.length = 0;
  root = createRoot(host);
  window.history.replaceState(null, "", "/home");
  mount();
  expect(opened).toEqual(["/leads?lead=lead-2"]);
});

it("knows when the lead is the one open", () => {
  const at = (href: string) =>
    new URL(href, "https://x.test") as unknown as Location;
  expect(showingLead(at("/leads?lead=a"), "a")).toBe(true);
  expect(showingLead(at("/leads/?lead=a&view=all"), "a")).toBe(true);
  expect(showingLead(at("/leads?lead=b"), "a")).toBe(false);
  expect(showingLead(at("/home?lead=a"), "a")).toBe(false);
});

it("holds a call whose end the page never heard, read from the phone on return", async () => {
  // Android closed the page during a long call: no "call ended" event came.
  rememberDial("lead-3");
  phone.last = ended("lead-3", null);
  await act(async () => {
    root.render(<AfterCallGuard openLead={(href) => opened.push(href)} />);
    await Promise.resolve();
  });
  expect(opened).toEqual(["/leads?lead=lead-3"]);
});

it("lets the seller go when the called lead was given to someone else (Wise Life, 23 Nov 2026)", async () => {
  mount();
  rememberDial("lead-4");
  hear(ended("lead-4", true));
  expect(opened).toEqual(["/leads?lead=lead-4"]);

  // The lead sheet's read comes back 404 ("isn't on your desk any more"): the
  // hold goes, and Close, the tab bar and coming back to the app all stay put.
  act(() => releaseCallToAnswer(ACCOUNT, "lead-4"));
  window.history.replaceState(null, "", "/home");
  act(() => vi.advanceTimersByTime(6_000));
  phone.last = ended("lead-4", true);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
  });
  act(() => vi.advanceTimersByTime(6_000));
  expect(opened).toEqual(["/leads?lead=lead-4"]);
});

it("replays several durable native calls in order, even after a day offline", async () => {
  const first = {
    ...ended("lead-1", null),
    appCallId: "pin-1",
    identity: ACCOUNT,
    startedMs: Date.now() - 2 * 86400000,
    endedMs: Date.now() - 86400000,
  };
  const second = {
    ...ended("lead-2", true),
    appCallId: "pin-2",
    identity: ACCOUNT,
  };
  phone.pending = [first, second];
  await act(async () =>
    root.render(<AfterCallGuard openLead={(href) => opened.push(href)} />),
  );
  expect(phone.handed).toContain("lead-1");
  await act(async () => answeredCallFor(ACCOUNT, "lead-1"));
  expect(phone.handed).toContain("lead-2");
});
