// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";

import { readEarlyWords } from "../../early-words";
import { observeSubmission } from "../../observe-submission";

const loaders: (() => Promise<unknown>)[] = [];
vi.mock("next/dynamic", () => ({
  default: (load: () => Promise<unknown>) => {
    loaders.push(load);
    return () => null;
  },
}));
vi.mock("../../acquisition-studio", () => ({ AcquisitionStudio: () => null }));

const CALL = {
  id: "00000000-0000-4000-8000-0000000000c1",
  recordingId: "00000000-0000-4000-8000-0000000000d1",
  sha: "0".repeat(64),
};
const signal = () => new AbortController().signal;

/** The preview's stand-in server, holding its made-up call at one moment. */
async function at(moment: string) {
  window.history.replaceState(null, "", `/?step=analysing&at=${moment}`);
  // One stand-in a page: each moment here is a page of its own.
  Reflect.deleteProperty(window, "__uploadFixture");
  vi.resetModules();
  loaders.length = 0;
  await import("./preview");
  await loaders[0]();
  vi.stubGlobal("fetch", window.fetch);
}

const realFetch = window.fetch;
const RealRequest = window.XMLHttpRequest;
afterEach(() => {
  vi.unstubAllGlobals();
  window.fetch = realFetch;
  window.XMLHttpRequest = RealRequest;
});

it.each([
  ["waiting", { state: "ready", has_report: false }],
  ["listening", { run_state: "working", current_stage: "C2" }],
  ["finding", { run_state: "working", current_stage: "C4" }],
  ["writing", { run_state: "working", current_stage: "C5" }],
  ["failed", { run_state: "failed", retry_available: true }],
  ["short", { run_state: "failed", retry_available: false }],
])("the app reads the made-up call while it is %s", async (moment, says) => {
  await at(moment);
  const { progress, result } = await observeSubmission(CALL, signal());
  expect(progress).toMatchObject(says);
  expect(result).toBeNull();
});

it("a finished call opens with its report and its words", async () => {
  await at("ready");
  const { progress, result } = await observeSubmission(CALL, signal());
  expect(progress.has_report).toBe(true);
  expect(result?.report.story).toBeTruthy();
  expect(result?.transcript.segments.length).toBeGreaterThan(10);
});

it("its words are there early only once the call has been listened to", async () => {
  await at("listening");
  expect(await readEarlyWords(CALL.id, signal())).toBeNull();
  await at("finding");
  expect(
    (await readEarlyWords(CALL.id, signal()))?.lines.length,
  ).toBeGreaterThan(5);
});
