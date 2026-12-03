import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkQueue } from "./work-queue";
import {
  readWorkQueue,
  type WorkQueue as Queue,
  type LeadRow,
} from "../leads/leads-client";
vi.mock("../leads/leads-client", () => ({
  readWorkQueue: vi.fn(),
  when: () => "Today",
}));
vi.mock("../notice-center", () => ({ notify: vi.fn() }));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
const lead = {
  lead_id: "fictional-lead",
  name: "Fictional buyer",
  calls: 0,
  source_label: "Fictional website",
  created_at: "2026-12-01T06:00:00Z",
} as LeadRow;
const queue: Queue = {
  fresh: [],
  stale: [lead],
  hot: [lead],
  due: [],
  overdue: [],
  upcoming: [],
  visits: [
    { lead, starts_at: "2026-12-04T06:00:00Z", location: "Fictional site" },
  ],
  counts: {
    fresh: 1,
    stale: 1,
    hot: 1,
    due: 0,
    overdue: 0,
    upcoming: 0,
    visits: 1,
  },
  generated_at: "2026-12-03T06:00:00Z",
};
beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/dashboard");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(readWorkQueue).mockResolvedValue(queue);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
it("shows real counts, separates stale leads, and supports keyboard tabs", async () => {
  await act(async () => root.render(<WorkQueue />));
  const tabs = host.querySelectorAll<HTMLButtonElement>('[role="tab"]');
  expect(tabs).toHaveLength(7);
  await act(async () => tabs[1].click());
  expect(host.textContent).toContain(
    "Earlier leads still waiting for a first call (1)",
  );
  await act(async () =>
    tabs[1].dispatchEvent(
      new KeyboardEvent("keydown", { key: "End", bubbles: true }),
    ),
  );
  expect(tabs[6].getAttribute("aria-selected")).toBe("true");
  expect(host.querySelector('[role="tabpanel"]')?.textContent).toContain(
    "Fictional buyer",
  );
  await act(async () => tabs[5].click());
  expect(host.textContent).toContain("Fictional site");
});
it("does not show an empty queue while it is loading", async () => {
  vi.mocked(readWorkQueue).mockReturnValue(new Promise(() => {}));
  await act(async () => root.render(<WorkQueue />));
  expect(host.textContent).not.toContain("Nothing urgent right now");
  expect(host.textContent).toContain("Work queue");
});
