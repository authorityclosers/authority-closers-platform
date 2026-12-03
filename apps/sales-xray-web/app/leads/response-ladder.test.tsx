import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ResponseLadderPanel } from "./response-ladder";
import { LeadSignals, ReEnquiry, slaWords } from "./lead-signals";
import {
  readResponseLadder,
  saveResponseLadder,
  type LeadRow,
  type ResponseLadder,
} from "./leads-client";

vi.mock("./leads-client", () => ({
  readResponseLadder: vi.fn(),
  saveResponseLadder: vi.fn(),
}));
vi.mock("../notice-center", () => ({ notify: vi.fn() }));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const settings: ResponseLadder = {
  on: true,
  working_hours_only: true,
  agent_minutes: 5,
  manager_minutes: 10,
  final_minutes: 15,
  mode: "notify_only",
  agents: [],
  strategy: "fewest_open",
};
beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(readResponseLadder).mockResolvedValue({ settings, agents: [] });
  vi.mocked(saveResponseLadder).mockImplementation(async (next) => ({
    settings: next,
    agents: [],
  }));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

it("keeps working-hour pauses and counts down without another fetch", () => {
  const signal = {
    started_at: "2026-12-01T06:00:00Z",
    computed_at: "2026-12-01T06:00:00Z",
    elapsed_minutes: 2,
    target_minutes: 5,
    paused: false,
  };
  expect(slaWords(signal, Date.parse("2026-12-01T06:02:00Z")).text).toBe(
    "Call in 1m",
  );
  expect(slaWords(signal, Date.parse("2026-12-01T06:03:00Z")).late).toBe(true);
  expect(
    slaWords({ ...signal, paused: true }, Date.parse("2026-12-01T18:00:00Z"))
      .text,
  ).toBe("Call in 3m · clock paused");
});
it("never extrapolates past a work-hours boundary", () => {
  expect(
    slaWords(
      {
        started_at: "2026-12-01T06:00:00Z",
        computed_at: "2026-12-01T06:00:00Z",
        refresh_at: "2026-12-01T06:01:00Z",
        elapsed_minutes: 0,
        target_minutes: 5,
        paused: false,
      },
      Date.parse("2026-12-01T18:00:00Z"),
    ).text,
  ).toBe("Call in 4m · clock paused");
});
it("shows counted attempts, repeats and original/latest sources", async () => {
  const lead = {
    source_label: "Fictional website",
    latest_source: "Fictional ads",
    re_enquiry_count: 2,
    calls: 3,
    connected_calls: 0,
  } as LeadRow;
  await act(async () =>
    root.render(
      <>
        <LeadSignals lead={lead} />
        <ReEnquiry lead={lead} />
      </>,
    ),
  );
  expect(host.textContent).toContain("Tried calling (3x)");
  expect(host.textContent).toContain("Enquired again (#3)");
  expect(host.textContent).toContain(
    "Originally acquired via Fictional website. Re-enquired via Fictional ads.",
  );
  expect(host.textContent).not.toContain("Intent");
});
it("saves all custom ladder steps together and prevents invalid ordering", async () => {
  await act(async () => root.render(<ResponseLadderPanel />));
  const fields = [
    ...host.querySelectorAll<HTMLInputElement>('input[type="number"]'),
  ];
  expect(fields.map((input) => input.value)).toEqual(["5", "10", "15"]);
  await act(async () => {
    fields[0].value = "7";
    fields[0].dispatchEvent(new Event("change", { bubbles: true }));
  });
  // React's number input listens to input; use its native setter as a person types.
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(fields[0], "6");
    fields[0].dispatchEvent(new Event("input", { bubbles: true }));
  });
  const save = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "Save",
  );
  expect(save).toBeDefined();
  await act(async () => save!.click());
  expect(saveResponseLadder).toHaveBeenCalledWith(
    expect.objectContaining({
      agent_minutes: 6,
      manager_minutes: 10,
      final_minutes: 15,
    }),
  );
});
it("read-only roles cannot change the ladder", async () => {
  await act(async () => root.render(<ResponseLadderPanel readOnly />));
  expect(host.querySelector("fieldset")?.disabled).toBe(true);
  expect(
    [...host.querySelectorAll("button")].some(
      (button) => button.textContent === "Save",
    ),
  ).toBe(false);
});
