import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetHomeReads } from "./home-load";
import { WorkQueue } from "./work-queue";
import {
  readWorkQueue,
  type WorkQueue as Queue,
  type LeadRow,
  type TaskView,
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
  resetHomeReads();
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
it("takes no room on a phone when every list is empty", async () => {
  const none = Object.fromEntries(
    Object.keys(queue.counts).map((key) => [key, 0]),
  ) as typeof queue.counts;
  vi.mocked(readWorkQueue).mockResolvedValue({
    ...queue,
    fresh: [],
    stale: [],
    hot: [],
    visits: [],
    counts: none,
  });
  const original = window.matchMedia;
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }) as unknown as typeof window.matchMedia;
  try {
    await act(async () => root.render(<WorkQueue />));
    expect(host.textContent).toBe("");
  } finally {
    window.matchMedia = original;
  }
});
it("opens on a list with work on a phone, with no empty list and no Refresh", async () => {
  vi.mocked(readWorkQueue).mockResolvedValue({
    ...queue,
    fresh: [],
    stale: [],
    hot: [],
    visits: [],
    due: [],
    overdue: [],
    counts: {
      ...(Object.fromEntries(
        Object.keys(queue.counts).map((key) => [key, 0]),
      ) as typeof queue.counts),
      upcoming: 1,
    },
  });
  const original = window.matchMedia;
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }) as unknown as typeof window.matchMedia;
  try {
    await act(async () => root.render(<WorkQueue />));
    expect(
      [...host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent),
    ).toEqual(["Upcoming (1)"]);
    expect(host.textContent).not.toContain("Refresh");
    expect(host.textContent).not.toContain("Nothing urgent");
  } finally {
    window.matchMedia = original;
  }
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

// Owner, live bench, 12 Dec 2026: a phone gets the same failed-queue card as a
// computer, not a bare grey button; Try again reads again.
it("keeps its card when the queue fails on a phone, and Try again reads again", async () => {
  vi.mocked(readWorkQueue).mockRejectedValue(new Error("offline"));
  await act(async () => root.render(<WorkQueue />));
  expect(host.textContent).toContain(
    "Your work queue didn't load. Your leads are safe.",
  );
  const retry = [...host.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Try again"),
  )!;
  vi.mocked(readWorkQueue).mockResolvedValue(queue);
  await act(async () => retry.click());
  expect(host.textContent).not.toContain("didn't load");
});

it("reveals a restored filter within its strip after the queue loads", async () => {
  window.history.replaceState(null, "", "/dashboard?queue=upcoming");
  const bounds = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      // The queue can be below the fold; only its horizontal strip should move.
      return new DOMRect(
        this.id === "queue-tab-upcoming" ? 480 : 100,
        1200,
        this.getAttribute("role") === "tablist" ? 300 : 120,
        44,
      );
    });
  try {
    await act(async () => root.render(<WorkQueue />));
    const strip = host.querySelector<HTMLElement>('[role="tablist"]')!;
    expect(strip.scrollLeft).toBe(200);
    expect(host.querySelector('[aria-selected="true"]')?.id).toBe(
      "queue-tab-upcoming",
    );
  } finally {
    bounds.mockRestore();
  }
});

it("puts overdue work before today's tasks and uncontacted hand-added leads", async () => {
  const task = (id: string, title: string) =>
    ({ task_id: id, title, starts_at: "2026-12-04T06:00:00Z" }) as TaskView;
  vi.mocked(readWorkQueue).mockResolvedValue({
    ...queue,
    fresh: [{ ...lead, source_label: "Added by hand" }],
    stale: [],
    visits: [],
    overdue: [task("late", "Call back from yesterday")],
    due: [task("today", "Send the details today")],
    counts: { ...queue.counts, overdue: 1, due: 1, visits: 0 },
  });
  await act(async () => root.render(<WorkQueue />));
  const rows = [...host.querySelectorAll('[role="tabpanel"] li')];
  expect(rows.map((row) => row.querySelector("strong")?.textContent)).toEqual([
    "Call back from yesterday",
    "Send the details today",
    "Fictional buyer",
  ]);
  // A hand-added lead remains legitimate work; its source/name is no test flag.
  expect(rows[2].textContent).toContain("Added by hand");
  await act(async () =>
    host.querySelector<HTMLButtonElement>("#queue-tab-fresh")!.click(),
  );
  expect(host.querySelector('[role="tabpanel"]')?.textContent).toContain(
    "Fictional buyer",
  );
  expect(host.querySelector('[role="tabpanel"]')?.textContent).not.toContain(
    "Call back from yesterday",
  );
});

it.each(["priority", "visits", "hot"])(
  "hides zero-count optional tabs and recovers the saved %s selection",
  async (saved) => {
    window.history.replaceState(null, "", `/dashboard?queue=${saved}`);
    vi.mocked(readWorkQueue).mockResolvedValue({
      ...queue,
      visits: [],
      hot: [],
      counts: { ...queue.counts, visits: 0, hot: 0 },
    });
    await act(async () => root.render(<WorkQueue />));
    const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs).toHaveLength(5);
    expect(host.querySelector("#queue-tab-visits")).toBeNull();
    expect(host.querySelector("#queue-tab-hot")).toBeNull();
    expect(host.querySelector('[aria-selected="true"]')?.id).toBe(
      "queue-tab-priority",
    );
    expect(
      host.querySelector('[role="tabpanel"]')?.getAttribute("aria-labelledby"),
    ).toBe("queue-tab-priority");
    // End and wrap use the visible tabs, including focus and selected panel.
    await act(async () =>
      tabs[0].dispatchEvent(
        new KeyboardEvent("keydown", { key: "End", bubbles: true }),
      ),
    );
    expect(document.activeElement).toBe(tabs[4]);
    expect(tabs[4].getAttribute("aria-selected")).toBe("true");
    await act(async () =>
      tabs[4].dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      ),
    );
    expect(document.activeElement).toBe(tabs[0]);
    await act(async () =>
      tabs[0].dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
      ),
    );
    expect(document.activeElement).toBe(tabs[4]);
  },
);

it.each(["visits", "hot"] as const)(
  "retains the non-empty %s tab independently",
  async (key) => {
    const other = key === "visits" ? "hot" : "visits";
    vi.mocked(readWorkQueue).mockResolvedValue({
      ...queue,
      counts: { ...queue.counts, [other]: 0 },
    });
    await act(async () => root.render(<WorkQueue />));
    expect(host.querySelector(`#queue-tab-${other}`)).toBeNull();
    const button = host.querySelector<HTMLButtonElement>(`#queue-tab-${key}`)!;
    expect(button.textContent).toContain("(1)");
    await act(async () => button.click());
    expect(button.getAttribute("aria-selected")).toBe("true");
    expect(host.querySelector('[role="tabpanel"]')?.textContent).toContain(
      "Fictional buyer",
    );
  },
);

it("returns to Priority when a refresh empties the selected optional tab", async () => {
  window.history.replaceState(null, "", "/dashboard?queue=hot");
  await act(async () => root.render(<WorkQueue />));
  expect(
    host.querySelector("#queue-tab-hot")?.getAttribute("aria-selected"),
  ).toBe("true");
  vi.mocked(readWorkQueue).mockResolvedValue({
    ...queue,
    hot: [],
    counts: { ...queue.counts, hot: 0 },
  });
  await act(async () =>
    [...host.querySelectorAll<HTMLButtonElement>("button")]
      .find((b) => b.textContent === "Refresh")!
      .click(),
  );
  expect(host.querySelector("#queue-tab-hot")).toBeNull();
  expect(host.querySelector('[aria-selected="true"]')?.id).toBe(
    "queue-tab-priority",
  );
  expect(
    host.querySelector('[role="tabpanel"]')?.getAttribute("aria-labelledby"),
  ).toBe("queue-tab-priority");
});

it("keeps the Site visits tab off a phone-width Home, and on desktop", async () => {
  const original = window.matchMedia;
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }) as unknown as typeof window.matchMedia;
  try {
    await act(async () => root.render(<WorkQueue />));
    expect(host.querySelector("#queue-tab-visits")).toBeNull();
    expect(host.querySelector("#queue-tab-hot")).not.toBeNull();
  } finally {
    window.matchMedia = original;
  }
  await act(async () => root.unmount());
  root = createRoot(host);
  await act(async () => root.render(<WorkQueue />));
  expect(host.querySelector("#queue-tab-visits")).not.toBeNull();
});

it("says a lead's name once on a phone, and late work in its own colour", async () => {
  const task = (id: string, title: string, lead_name: string | null) =>
    ({
      task_id: id,
      title,
      lead_name,
      starts_at: "2026-12-04T06:00:00Z",
    }) as TaskView;
  vi.mocked(readWorkQueue).mockResolvedValue({
    ...queue,
    fresh: [],
    stale: [],
    visits: [],
    overdue: [task("late", "Call back Asha Rao", "asha rao")],
    due: [
      task("today", "Send the details", "vikram shah"),
      task("short", "Come back tomorrow", "om"),
    ],
    counts: { ...queue.counts, overdue: 1, due: 2, visits: 0 },
  });
  const lines = () =>
    [...host.querySelectorAll('[role="tabpanel"] li small')].map((line) => [
      line.hasAttribute("data-late"),
      line.textContent?.includes("Asha Rao"),
      line.textContent?.includes("Vikram Shah"),
      line.textContent?.includes("Om"),
    ]);
  const original = window.matchMedia;
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }) as unknown as typeof window.matchMedia;
  try {
    await act(async () => root.render(<WorkQueue />));
    expect(lines()).toEqual([
      [true, false, false, false],
      [false, false, true, false],
      [false, false, false, true],
    ]);
    expect(host.textContent).toContain("Late · ");
  } finally {
    window.matchMedia = original;
  }
  // A computer's rows stay as they were.
  await act(async () => root.unmount());
  root = createRoot(host);
  await act(async () => root.render(<WorkQueue />));
  expect(lines()).toEqual([
    [false, true, false, false],
    [false, false, true, false],
    [false, false, false, true],
  ]);
});

// 25 Dec 2026: on a phone the Work queue is one row, opened by a tap or by a
// link to one of its lists.
it("is one row on a phone, and opens by a tap or by a link to a list", async () => {
  const original = window.matchMedia;
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }) as unknown as typeof window.matchMedia;
  const row = () =>
    host.querySelector<HTMLButtonElement>(
      '[data-sx-feature="home_work_queue_open"]',
    );
  const hidden = () =>
    host.querySelector('[role="tablist"]')?.closest("[inert]") !== null;
  try {
    await act(async () => root.render(<WorkQueue />));
    expect(row()?.getAttribute("aria-expanded")).toBe("false");
    expect(hidden()).toBe(true);
    await act(async () => row()?.click());
    expect(row()?.getAttribute("aria-expanded")).toBe("true");
    expect(hidden()).toBe(false);

    await act(async () => root.unmount());
    resetHomeReads();
    window.history.replaceState(null, "", "/dashboard?queue=stale");
    root = createRoot(host);
    await act(async () => root.render(<WorkQueue />));
    expect(row()?.getAttribute("aria-expanded")).toBe("true");
    expect(hidden()).toBe(false);
  } finally {
    window.matchMedia = original;
  }
});
