// @vitest-environment happy-dom
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: unknown; href: string }) => (
    <a href={href}>{children as never}</a>
  ),
}));

import {
  arrivedShort,
  cameInAt,
  cameInWords,
  forgetSeen,
  isNewSince,
  SEEN_KEY,
  timelineWords,
  useMarkSeen,
  useSeenAt,
} from "./arrival";
import { ArrivedPick, dayInput, rangeOf, rangeWords } from "./arrived-pick";
import { LeadLine } from "./desk-view";
import { LeadTimeline } from "./lead-sheet";
import type { LeadRow } from "./leads-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Owner, 16 Nov 2026 (a client's admin asked "when did this lead actually
// generate?"): every row says when its lead came in, the lead page has a
// Timeline, and a new Meta lead nobody owns reads as one status line.
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.localStorage.clear();
  forgetSeen();
});

const NOW = new Date(2026, 10, 16, 15, 0);
const before = (minutes: number) =>
  new Date(NOW.getTime() - minutes * 60_000).toISOString();

const row = {
  lead_id: "11111111-1111-4111-8111-111111111111",
  revision: 1,
  name: "Fictional Shreya",
  company: null,
  city: "Pune",
  language: null,
  interest: null,
  phone_last4: "3210",
  stage: "new",
  stage_label: "New",
  source: "meta",
  source_label: "Meta ad",
  owner_person_id: null,
  owner_name: null,
  why: "Waiting for an owner",
  why_kind: "waiting",
  next_action_at: null,
  created_at: "2026-11-16T09:00:00Z",
  received_at: "2026-11-16T08:00:00Z",
  updated_at: "2026-11-16T09:30:00Z",
  assigned_at: null,
  attempts: 0,
  calls: 0,
  last_result: null,
  last_result_label: null,
  test_data: true,
  side: "inbound",
} as unknown as LeadRow;

it("says when a lead came in, short", () => {
  expect(arrivedShort(before(0), NOW)).toBe("now");
  expect(arrivedShort(before(12), NOW)).toBe("12 min");
  expect(arrivedShort(before(130), NOW)).toBe("2 h");
  expect(arrivedShort(new Date(2026, 10, 15, 22, 0).toISOString(), NOW)).toBe(
    "Yesterday",
  );
  expect(arrivedShort(new Date(2026, 10, 13, 9, 0).toISOString(), NOW)).toBe(
    "3 d",
  );
  expect(arrivedShort(new Date(2026, 9, 12, 9, 0).toISOString(), NOW)).toBe(
    "12 Oct",
  );
  expect(arrivedShort(new Date(2025, 9, 12, 9, 0).toISOString(), NOW)).toBe(
    "12 Oct 2025",
  );
  expect(timelineWords(before(130), NOW)).toMatch(/16 Nov 2026.* · 2 h ago$/);
});

it("says the original generated time, labelled Came in", () => {
  const filed = new Date(2026, 11, 9, 16, 5).toISOString();
  const sent = new Date(2026, 11, 9, 14, 31).toISOString();
  const now = new Date(2026, 11, 9, 17, 0);
  // A Meta lead: the form's time, not when Sales X-Ray filed it.
  expect(
    cameInWords({ source: "meta", created_at: filed, received_at: sent }, now),
  ).toBe("Came in 9 Dec, 2:31 pm");
  // Nothing from the source: when it was filed. By hand says Added.
  expect(cameInWords({ source: "webhook", created_at: filed }, now)).toBe(
    "Came in 9 Dec, 4:05 pm",
  );
  expect(cameInWords({ source: "manual", created_at: filed }, now)).toBe(
    "Added 9 Dec, 4:05 pm",
  );
  // A file's enquiry date has no clock time, so no made-up "12:00 am".
  expect(
    cameInAt(
      {
        source: "csv",
        created_at: filed,
        received_at: new Date(2026, 10, 3).toISOString(),
      },
      now,
    ),
  ).toBe("3 Nov");
});

it("marks a lead New only when it came in after the last visit", () => {
  const seen = Date.parse("2026-11-16T08:30:00Z");
  expect(isNewSince(row, null)).toBe(false);
  // Its source's time counts, not when it was brought in.
  expect(isNewSince(row, seen)).toBe(false);
  expect(isNewSince({ ...row, received_at: null }, seen)).toBe(true);
});

it("reads an unowned new Meta lead as one status line, with its time", async () => {
  // The last visit, before this lead came in.
  window.localStorage.setItem(
    SEEN_KEY,
    String(Date.parse("2026-11-16T07:00:00Z")),
  );
  forgetSeen();
  // Three days after the lead came in, so its age reads "3 d" on any day the
  // suite runs (from 23 Nov, a week on, the real clock gave "16 Nov").
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 19, 15, 0));
  try {
    await act(async () =>
      root.render(
        <ul>
          <LeadLine
            row={row}
            onOpen={() => undefined}
            compact
            showOwner
            stageWord="New"
          />
        </ul>,
      ),
    );
    expect(host.querySelector('[class*="leadSubWords"]')?.textContent).toMatch(
      /^New · Meta.* · No owner · 3 d$/,
    );
    expect(host.textContent).not.toContain("No owner yet");
    expect(host.textContent).not.toContain("Waiting for an owner");
    expect(host.querySelector("[data-lead-new]")?.textContent).toBe("New");
    expect(
      host.querySelector("[data-lead-age]")?.getAttribute("title"),
    ).toMatch(/^Came in 16 Nov 2026/);
  } finally {
    vi.useRealTimers();
  }
});

it("shows a seller only Received, and a manager the whole Timeline", async () => {
  await act(async () =>
    root.render(<LeadTimeline lead={row} full={false} now={NOW} />),
  );
  const keys = () =>
    [...host.querySelectorAll("[data-timeline]")].map((item) =>
      item.getAttribute("data-timeline"),
    );
  expect(keys()).toEqual(["received"]);
  expect(host.querySelector("time")?.getAttribute("datetime")).toBe(
    row.received_at,
  );
  await act(async () =>
    root.render(<LeadTimeline lead={row} full now={NOW} />),
  );
  expect(keys()).toEqual(["received", "added", "updated", "assigned"]);
  expect(host.textContent).toContain("Added to Sales XRay");
  expect(host.textContent).toContain("Not assigned yet");
  // An owner with no recorded hand-over time is not "not assigned".
  await act(async () =>
    root.render(
      <LeadTimeline
        lead={{ ...row, owner_person_id: "person-1", assigned_at: null }}
        full
        now={NOW}
      />,
    ),
  );
  expect(host.textContent).not.toContain("Not assigned yet");
  // A moment nobody recorded takes no row of its own.
  expect(keys()).toEqual(["received", "added", "updated"]);
  await act(async () =>
    root.render(
      <LeadTimeline lead={{ ...row, updated_at: undefined }} full now={NOW} />,
    ),
  );
  expect(keys()).toEqual(["received", "added", "assigned"]);
  expect(host.textContent).not.toContain("—");
});

it("turns the date choice into the days Leads per day reads", () => {
  expect(rangeOf({ created: "yesterday" }, NOW)).toEqual({
    since: "2026-11-15",
    until: "2026-11-15",
  });
  expect(rangeOf({}, NOW)).toEqual({
    since: dayInput(29, NOW),
    until: "2026-11-16",
  });
  expect(rangeOf({ since: "2026-11-01", until: "2026-11-09" }, NOW)).toEqual({
    since: "2026-11-01",
    until: "2026-11-09",
  });
  expect(rangeWords("2026-11-01", "2026-11-09")).toBe("1 Nov – 9 Nov");
});

it.each([
  [
    "2026-12-06T12:00:00Z",
    "2026-12-01",
    "2026-12-06",
    "2026-11-01",
    "2026-11-30",
  ],
  [
    "2026-12-31T20:00:00Z",
    "2027-01-01",
    "2027-01-01",
    "2026-12-01",
    "2026-12-31",
  ],
  [
    "2024-03-01T00:00:00Z",
    "2024-03-01",
    "2024-03-01",
    "2024-02-01",
    "2024-02-29",
  ],
  [
    "2025-03-01T00:00:00Z",
    "2025-03-01",
    "2025-03-01",
    "2025-02-01",
    "2025-02-28",
  ],
])(
  "uses calendar months for Leads per day at %s",
  (at, first, today, lastFirst, lastEnd) => {
    const now = new Date(at);
    expect(rangeOf({ created: "this_month" }, now)).toEqual({
      since: first,
      until: today,
    });
    expect(rangeOf({ created: "last_month" }, now)).toEqual({
      since: lastFirst,
      until: lastEnd,
    });
  },
);

it("keeps business date ranges when the device is in another timezone", () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = "America/Los_Angeles";
    const now = new Date("2026-12-31T20:00:00Z");
    expect(now.getDate()).toBe(31);
    expect(dayInput(0, now)).toBe("2027-01-01");
    expect(rangeOf({ created: "this_month" }, now)).toEqual({
      since: "2027-01-01",
      until: "2027-01-01",
    });
    expect(rangeOf({ created: "last_month" }, now)).toEqual({
      since: "2026-12-01",
      until: "2026-12-31",
    });
    expect(rangeOf({ created: "yesterday" }, now)).toEqual({
      since: "2026-12-31",
      until: "2026-12-31",
    });
    expect(rangeOf({ created: "week" }, now)).toEqual({
      since: "2026-12-26",
      until: "2027-01-01",
    });
    expect(rangeOf({ since: "2026-12-28" }, now)).toEqual({
      since: "2026-12-28",
      until: "2027-01-01",
    });
    expect(
      rangeOf(
        { since: "2026-12-28", until: "2026-12-30", created: "last_month" },
        now,
      ),
    ).toEqual({ since: "2026-12-28", until: "2026-12-30" });
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

it("offers Leads per day on the date chip only to those who may see it", async () => {
  const onPerDay = vi.fn();
  const onChange = vi.fn();
  const options = async () => {
    const chip = host.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="listbox"]',
    );
    await act(async () => chip?.click());
    const found = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ];
    expect(found.length).toBeGreaterThan(0);
    return found;
  };
  await act(async () =>
    root.render(<ArrivedPick more={{}} onChange={onChange} />),
  );
  expect(
    (await options()).some((o) => o.textContent?.includes("Leads per day")),
  ).toBe(false);
  await act(async () => root.unmount());
  root = createRoot(host);
  await act(async () =>
    root.render(
      <ArrivedPick more={{}} onChange={onChange} onPerDay={onPerDay} />,
    ),
  );
  const perDay = (await options()).find((o) =>
    o.textContent?.includes("Leads per day"),
  );
  expect(perDay).toBeTruthy();
  await act(async () => perDay?.click());
  expect(onPerDay).toHaveBeenCalledTimes(1);
  expect(onChange).not.toHaveBeenCalled();
});

it("keeps the last visit through a remount, and moves it on leaving", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(NOW);
  const before = NOW.getTime() - 3 * 86_400_000;
  window.localStorage.setItem(SEEN_KEY, String(before));
  forgetSeen();
  let shown: number | null = null;
  function Leads() {
    useMarkSeen();
    shown = useSeenAt();
    return null;
  }
  try {
    // Development mounts twice; New marks must survive it.
    await act(async () =>
      root.render(
        <StrictMode>
          <Leads />
        </StrictMode>,
      ),
    );
    await act(async () => vi.runAllTimers());
    expect(shown).toBe(before);
    expect(window.localStorage.getItem(SEEN_KEY)).toBe(String(before));
    // Leaving Leads makes this visit the last.
    await act(async () => root.render(<></>));
    await act(async () => vi.runAllTimers());
    expect(window.localStorage.getItem(SEEN_KEY)).toBe(String(NOW.getTime()));
  } finally {
    vi.useRealTimers();
  }
});
