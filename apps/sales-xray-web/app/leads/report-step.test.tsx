// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { STEP_EVERY_MS, useReportStep } from "./report-step";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// 22 Dec 2026: just after a call its card says the same step as the call's own
// screen, from the same server read. Nothing moves on by itself.
const CALL = "00000000-0000-4000-8000-000000000701";
const OTHER = "00000000-0000-4000-8000-000000000702";

/** The server's answer for a call at a stage. */
const at = (
  stage: string | null,
  extra: Record<string, unknown> = {},
  id = CALL,
) => ({
  submission_id: id,
  recording_id: "00000000-0000-4000-8000-000000000801",
  source_sha256: "a".repeat(64),
  state: "active",
  local_state: "completed",
  failure_code: null,
  has_report: false,
  automatic_progression: true,
  stages: [],
  current_stage: stage,
  report: { id, state: "reading", eta_s: 95 },
  ...extra,
});

let host: HTMLDivElement;
let root: Root;
let answer: () => Response | Promise<Response>;
const asked = vi.fn();

function Step({ id }: { id: string | null }) {
  const said = useReportStep(id);
  return <output>{said ? JSON.stringify(said) : "nothing yet"}</output>;
}
const said = () => host.textContent;
const show = (id: string | null) =>
  act(async () => root.render(<Step id={id} />));
const later = (ms = STEP_EVERY_MS) =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => {
  vi.useFakeTimers();
  asked.mockClear();
  answer = () => Response.json(at("C1"));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      asked(String(input));
      return answer();
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("follows the server's step and time left, and stops once the report is ready", async () => {
  await show(CALL);
  await later(0);
  expect(asked.mock.lastCall?.[0]).toMatch(new RegExp(`/submissions/${CALL}$`));
  expect(said()).toBe('{"step":0,"etaSeconds":95,"state":"making"}');
  answer = () =>
    Response.json(
      at("C4", { report: { id: CALL, state: "reading", eta_s: 40 } }),
    );
  await later();
  expect(said()).toBe('{"step":1,"etaSeconds":40,"state":"making"}');
  answer = () =>
    Response.json(
      at("C6", {
        state: "completed",
        has_report: true,
        report: { id: CALL, state: "ready", eta_s: null },
      }),
    );
  await later();
  expect(said()).toBe('{"step":2,"etaSeconds":null,"state":"ready"}');
  const reads = asked.mock.calls.length;
  await later(10 * STEP_EVERY_MS);
  expect(asked).toHaveBeenCalledTimes(reads);
});

it("asks nothing without a call being made, or while the screen is hidden", async () => {
  await show(null);
  await later();
  expect(asked).not.toHaveBeenCalled();
  const hidden = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("hidden");
  await show(CALL);
  await later(3 * STEP_EVERY_MS);
  expect(asked).not.toHaveBeenCalled();
  hidden.mockReturnValue("visible");
  await later();
  expect(said()).toContain('"step":0');
});

it("keeps what it last heard through a failed read, and stops where the call isn't theirs", async () => {
  await show(CALL);
  await later(0);
  answer = () => new Response("{}", { status: 503 });
  await later();
  expect(said()).toContain('"step":0');
  answer = () => new Response("{}", { status: 404 });
  await later();
  const reads = asked.mock.calls.length;
  await later(10 * STEP_EVERY_MS);
  expect(asked).toHaveBeenCalledTimes(reads);
});

it("never shows one call's step for another", async () => {
  await show(CALL);
  await later(0);
  expect(said()).toContain('"step":0');
  answer = () => new Promise<Response>(() => {});
  await show(OTHER);
  await later(0);
  expect(said()).toBe("nothing yet");
});
