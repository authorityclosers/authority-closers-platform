// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("./leads-client", async (original) => ({
  ...(await original<typeof import("./leads-client")>()),
  readSourceOptions: vi.fn(async () => ({})),
}));
vi.mock("../notice-center", () => ({
  notify: vi.fn(),
  dismissNotice: vi.fn(),
}));

import { notify, dismissNotice } from "../notice-center";
import { moreParams, readSourceOptions } from "./leads-client";
import { resetBackCloseForTests } from "../ui/back-close";
import { ArrivedPick } from "./arrived-pick";
import {
  ActiveFilters,
  FilterSheet,
  SortPick,
  filterNames,
  filtersOn,
  type LeadFilters,
} from "./lead-filters";
import { StagePicker } from "./work-views";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Leads header (Liquid Glass, 22 Oct 2026): one Filter chip; its sheet holds the
// name or number, whose leads and the pipeline; filters that are on are chips.
const NONE: LeadFilters = { who: "team", pipeline: null, q: "" };
const PIPES = [
  { key: "main", name: "Enquiries" },
  { key: "partner", name: "Partner outreach" },
];

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.mocked(readSourceOptions).mockResolvedValue({});
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetBackCloseForTests();
  vi.clearAllMocks();
});

const openChoices = (label: string) =>
  act(async () => {
    [
      ...document.querySelectorAll<HTMLElement>(
        'button[aria-haspopup="listbox"]',
      ),
    ]
      .find((item) => item.textContent?.startsWith(label))!
      .click();
  });

const option = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (item) => item.textContent?.trim() === label,
  )!;

const button = (label: string) =>
  [...document.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === label,
  )!;

it("retries source choices from a corner card and clears it after recovery", async () => {
  vi.mocked(readSourceOptions)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({
      campaign: [{ value: "Spring", label: "Spring" }],
    });
  await act(async () =>
    root.render(
      <FilterSheet
        open
        onClose={() => undefined}
        filters={NONE}
        defaultWho="team"
        canPickWho
        pipes={[]}
        onApply={() => undefined}
      />,
    ),
  );
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "Source choices did not load",
      action: expect.objectContaining({ label: "Retry" }),
    }),
  );
  const notice = vi.mocked(notify).mock.calls[0][0];
  await act(async () => notice.action!.run());
  expect(readSourceOptions).toHaveBeenCalledTimes(2);
  expect(dismissNotice).toHaveBeenCalledWith("lead-source-choices");
  await openChoices("CampaignAny");
  expect(option("Spring")).toBeDefined();
});

it("keeps the page's own picks when the next filter is chosen", async () => {
  // On a phone Stage, Came in and Tag are rows the page draws and applies: the
  // open sheet hears of them through its filters (23 Dec 2026).
  const onApply = vi.fn();
  const sheet = (filters: LeadFilters) =>
    act(async () =>
      root.render(
        <FilterSheet
          open
          onClose={() => undefined}
          filters={filters}
          defaultWho="team"
          canPickWho
          pipes={[]}
          onApply={onApply}
        />,
      ),
    );
  await sheet(NONE);
  await sheet({ ...NONE, more: { created: "today", tag: "vip" } });
  await openChoices("Lead source");
  await act(async () => option("Added by hand").click());
  expect(onApply.mock.lastCall?.[0].more).toMatchObject({
    created: "today",
    tag: "vip",
    source: "manual",
  });
});

// Each is one row like the rest of the sheet, not a box of its own (22 Dec 2026).
it("lists campaigns, ad sets, ads and forms by name and filters by their id", async () => {
  vi.mocked(readSourceOptions).mockResolvedValue({
    campaign: [{ value: "23861185319800791", label: "AI Video | 08 Dec" }],
    ad_set: [{ value: "S1", label: "Set one" }],
    ad: [{ value: "A1", label: "Clip" }],
    form: [{ value: "1060168546711649", label: "1 Dec" }],
  });
  const onApply = vi.fn();
  await act(async () =>
    root.render(
      <FilterSheet
        open
        onClose={() => undefined}
        filters={NONE}
        defaultWho="team"
        canPickWho
        pipes={[]}
        onApply={onApply}
      />,
    ),
  );
  expect(document.querySelectorAll("form select")).toHaveLength(0);
  for (const [row, key, value, name] of [
    ["CampaignAny", "campaign", "23861185319800791", "AI Video | 08 Dec"],
    ["Ad setAny", "ad_set", "S1", "Set one"],
    ["AdAny", "ad", "A1", "Clip"],
    ["FormAny", "form", "1060168546711649", "1 Dec"],
  ]) {
    await openChoices(row);
    const field = [...document.querySelectorAll("form > *")].find((item) =>
      item.textContent?.startsWith(row),
    )!;
    expect(
      [...field.querySelectorAll('[role="option"]')].map((item) =>
        item.textContent?.trim(),
      ),
    ).toEqual(["Any", name]);
    await act(async () => option(name).click());
    expect(onApply).toHaveBeenLastCalledWith(
      expect.objectContaining({
        more: expect.objectContaining({ [key]: value }),
      }),
    );
  }
});

it("counts only the filters that narrow the list", () => {
  expect(filtersOn(NONE, "team")).toBe(0);
  expect(filtersOn({ who: "mine", pipeline: null, q: " " }, "team")).toBe(1);
  expect(filtersOn({ who: "mine", pipeline: null, q: "" }, "mine")).toBe(0);
  expect(
    filtersOn({ who: "unassigned", pipeline: "partner", q: "pune" }, "team"),
  ).toBe(3);
});

// Robot J181 (2 Nov 2026): an empty filtered list names the filters on, in their
// chips' words; a sort hides nothing, and Follow-ups' own split isn't a filter.
it("names the filters that narrow the list, in their chips' words", () => {
  expect(
    filterNames(
      {
        who: "mine",
        pipeline: null,
        q: "",
        more: {
          source: "manual",
          created: "month",
          when: "upcoming",
          sort: "name",
        },
      },
      "team",
    ),
  ).toEqual([
    "Mine",
    "Follow-up upcoming",
    "Came in the last 30 days",
    "Added by hand",
  ]);
  expect(
    filterNames(
      {
        who: "team",
        pipeline: null,
        q: "",
        more: { view: "follow_ups", when: "today" },
      },
      "team",
    ),
  ).toEqual([]);
});

it("applies who the leads are assigned to and a pipeline", async () => {
  const onApply = vi.fn();
  await act(async () =>
    root.render(
      <FilterSheet
        open
        onClose={() => undefined}
        filters={NONE}
        defaultWho="team"
        canPickWho
        pipes={PIPES}
        onApply={onApply}
      />,
    ),
  );
  // Search is on the Leads page itself (Dipak's handoff, 31 Oct 2026).
  expect(document.querySelector('input[type="search"]')).toBeNull();
  await openChoices("Assigned to");
  await act(async () => option("Mine").click());
  await openChoices("Pipeline");
  await act(async () => option("Partner outreach").click());
  expect(onApply).toHaveBeenLastCalledWith({
    who: "mine",
    pipeline: "partner",
    q: "",
    owner: null,
  });
});

// The owner (10 Nov 2026, his OnePlus): tapping Show as "changes everything
// below, and it's unclear what happened". Choosing List or Table applies the
// sheet and closes it, so the list shows the change at once.
it("applies and closes the sheet when Show as is chosen", async () => {
  const onApply = vi.fn();
  const onClose = vi.fn();
  let slot = null as HTMLElement | null;
  await act(async () =>
    root.render(
      <FilterSheet
        open
        onClose={onClose}
        filters={NONE}
        defaultWho="team"
        canPickWho
        pipes={PIPES}
        onApply={onApply}
        layoutSlot={(node) => {
          slot = node;
        }}
      />,
    ),
  );
  const table = document.createElement("button");
  table.type = "button";
  table.textContent = "Table";
  slot!.append(table);
  await act(async () => {
    table.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(onApply).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalled();
});

it("a seller sees no Assigned to, and Clear filters clears", async () => {
  const onApply = vi.fn();
  await act(async () =>
    root.render(
      <FilterSheet
        open
        onClose={() => undefined}
        filters={{ who: "mine", pipeline: null, q: "pune" }}
        defaultWho="mine"
        canPickWho={false}
        pipes={[]}
        onApply={onApply}
      />,
    ),
  );
  expect(document.body.textContent).not.toContain("Assigned to");
  await act(async () => button("Clear filters").click());
  expect(onApply).toHaveBeenCalledWith({
    who: "mine",
    pipeline: null,
    q: "",
    more: {},
  });
});

it("each filter that is on has its own remove", async () => {
  const onChange = vi.fn();
  const on: LeadFilters = { who: "unassigned", pipeline: "partner", q: "pune" };
  await act(async () =>
    root.render(
      <ActiveFilters
        filters={on}
        defaultWho="team"
        pipes={PIPES}
        onChange={onChange}
      />,
    ),
  );
  const labels = [...host.querySelectorAll("button")].map((item) =>
    item.getAttribute("aria-label"),
  );
  expect(labels).toEqual([
    "Remove filter “pune”",
    "Remove filter Unassigned",
    "Remove filter Partner outreach",
  ]);
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '[aria-label="Remove filter Unassigned"]',
      )!
      .click(),
  );
  expect(onChange).toHaveBeenCalledWith({ ...on, who: "team" });
});

// Owner, 24 Oct 2026: "filters and sorting both on mobile as well as PC"; Dipak's
// handoff, 31 Oct 2026 (items 50-53): lead source, date and follow-up.
it("filters by source, date and follow-up, and sorts the whole list", async () => {
  const onApply = vi.fn();
  await act(async () =>
    root.render(
      <FilterSheet
        open
        onClose={() => undefined}
        filters={NONE}
        defaultWho="team"
        canPickWho
        pipes={[]}
        onApply={onApply}
      />,
    ),
  );
  await openChoices("Lead source");
  await act(async () => option("File upload").click());
  await openChoices("Date");
  await act(async () => option("Came in today").click());
  await openChoices("Follow-up");
  await act(async () => option("Overdue").click());
  await openChoices("Sort by");
  await act(async () => option("Name").click());
  expect(onApply).toHaveBeenCalledWith({
    ...NONE,
    more: {
      source: "csv",
      created: "today",
      when: "overdue",
      due: null,
      sort: "name",
      order: null,
    },
  });
  expect(
    filtersOn({ ...NONE, more: { due: "today", sort: "name" } }, "team"),
  ).toBe(1);
  // In Follow-ups the split is the view's own tabs, not a filter.
  expect(filtersOn({ ...NONE, more: { when: "today" } }, "team")).toBe(1);
  expect(
    filtersOn({ ...NONE, more: { view: "follow_ups", when: "today" } }, "team"),
  ).toBe(0);
});

it("Old leads open in All Leads, never under To Call", async () => {
  const onApply = vi.fn();
  await act(async () =>
    root.render(
      <FilterSheet
        open
        onClose={() => undefined}
        filters={{ ...NONE, more: { view: "to_call", when: "today" } }}
        defaultWho="team"
        canPickWho
        pipes={[]}
        onApply={onApply}
      />,
    ),
  );
  await openChoices("Date");
  await act(async () => option("Old leads").click());
  expect(onApply).toHaveBeenCalledWith({
    ...NONE,
    more: { created: "history", view: "all", when: null },
  });
});

it("the new filters show as chips that remove themselves; the sort is no chip", async () => {
  const onChange = vi.fn();
  const on: LeadFilters = {
    ...NONE,
    more: { due: "late", source: "csv", sort: "name", order: "desc" },
  };
  await act(async () =>
    root.render(
      <ActiveFilters
        filters={on}
        defaultWho="team"
        pipes={PIPES}
        onChange={onChange}
      />,
    ),
  );
  const labels = [...host.querySelectorAll("button")].map((item) =>
    item.getAttribute("aria-label"),
  );
  // The sort shows only in "Sort: ..." over the list (owner's review, 17 Nov
  // 2026: its chip took a row on top).
  expect(labels).toEqual(["Remove filter Late", "Remove filter File upload"]);
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="Remove filter Late"]')!
      .click(),
  );
  expect(onChange).toHaveBeenCalledWith({
    ...on,
    more: { ...on.more, due: null },
  });
});

it("asks for the pipeline first, then Assigned to, then source, date and follow-up", async () => {
  await act(async () =>
    root.render(
      <FilterSheet
        open
        onClose={() => undefined}
        filters={NONE}
        defaultWho="team"
        canPickWho
        pipes={PIPES}
        onApply={() => undefined}
      />,
    ),
  );
  // Pipeline first (orchestrator, 25 Oct 2026: the most important filter for AC).
  const fields = [...document.querySelectorAll("form > *")].map(
    (field) => field.textContent ?? "",
  );
  expect(fields[0]).toContain("Pipeline");
  expect(fields[1]).toContain("Assigned to");
  expect(fields).toHaveLength(14);
  expect(fields[2]).toContain("Lead source");
  [
    // What the person wants, as set after a call (SX-AFTERCALL, 19 Dec 2026).
    "Interested in",
    "Catalogue item",
    "Campaign",
    "Ad set",
    "Ad",
    "Form",
    "Social page",
    "Import file",
  ].forEach((label, index) => expect(fields[index + 3]).toContain(label));
  expect(fields[11]).toContain("Date");
  expect(fields[12]).toContain("Follow-up");
  expect(fields[13]).toContain("Sort by");
});

// Redmi QA F1 (10 Nov 2026): "Sort: Next due" at the top and "Sort by Any" at
// the foot. With the list's sort first in the sheet, no second sort row.
it("has one sort row when the list's sort is first in the sheet", async () => {
  await act(async () =>
    root.render(
      <FilterSheet
        open
        onClose={() => undefined}
        filters={NONE}
        defaultWho="team"
        canPickWho
        pipes={PIPES}
        onApply={() => undefined}
        sort={{ defaultLabel: "Next due", same: "next_action" }}
      />,
    ),
  );
  const fields = [...document.querySelectorAll("form > *")].map(
    (field) => field.textContent ?? "",
  );
  expect(fields.filter((text) => text.startsWith("Sort"))).toHaveLength(1);
  expect(fields.some((text) => text.includes("Sort by"))).toBe(false);
});

it("sorts oldest first: the newest-first order, reversed", async () => {
  const onApply = vi.fn();
  await act(async () =>
    root.render(
      <FilterSheet
        open
        onClose={() => undefined}
        filters={NONE}
        defaultWho="team"
        canPickWho
        pipes={[]}
        onApply={onApply}
      />,
    ),
  );
  await openChoices("Sort by");
  expect(option("Newest first")).toBeTruthy();
  await act(async () => option("Oldest first").click());
  expect(onApply).toHaveBeenCalledWith({
    who: "team",
    pipeline: null,
    q: "",
    more: { sort: "created", order: "asc" },
  });
});

// Bugs 126 and 127 (orchestrator, 3 Nov 2026): the list's sort, one tap away in
// its head where the "N leads" line was: the list's own order first.
it("sorts from the list's head: its own order, then the Filter's choices", async () => {
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      <SortPick
        more={{}}
        defaultLabel="Newest"
        same="created"
        onChange={onChange}
      />,
    ),
  );
  // The chevron says the button opens a list.
  expect(
    document.querySelector('button[aria-haspopup="listbox"] svg'),
  ).toBeTruthy();
  await openChoices("Sort:");
  // The list's own order once: "Newest", never "Newest" and "Newest first".
  expect(
    [...document.querySelectorAll('[role="option"]')].map((item) =>
      item.textContent?.trim(),
    ),
  ).toEqual(["Newest", "Due soonest", "Last contact", "Name", "Oldest first"]);
  await act(async () => option("Oldest first").click());
  expect(onChange).toHaveBeenLastCalledWith({ sort: "created", order: "asc" });
});

// Leads part 03 (design-research 03-filter-sort.md, 15 Nov 2026): every choice
// applies as it is made; the sheet's button only goes back to the list.
it("applies each choice as it is made, and View N leads goes back to the list", async () => {
  const onApply = vi.fn();
  const onClose = vi.fn();
  await act(async () =>
    root.render(
      <FilterSheet
        open
        onClose={onClose}
        filters={NONE}
        defaultWho="team"
        canPickWho
        pipes={[]}
        onApply={onApply}
        matching={5}
        sortOnList
      />,
    ),
  );
  // The list's own row holds the sort: none here.
  expect(document.body.textContent).not.toContain("Sort");
  await openChoices("Lead source");
  await act(async () => option("File upload").click());
  expect(onApply).toHaveBeenCalledTimes(1);
  expect(onApply).toHaveBeenLastCalledWith({
    ...NONE,
    more: { source: "csv" },
  });
  await act(async () => button("View 5 leads").click());
  expect(onClose).toHaveBeenCalled();
  expect(onApply).toHaveBeenCalledTimes(1);
});

it("names one seller in Assigned to, and its chip says whose leads they are", async () => {
  const onApply = vi.fn();
  const sellers = [
    { id: "p1", name: "Farah Shaikh" },
    { id: "p2", name: "Rahul Joshi" },
  ];
  await act(async () =>
    root.render(
      <FilterSheet
        open
        onClose={() => undefined}
        filters={NONE}
        defaultWho="team"
        canPickWho
        pipes={[]}
        onApply={onApply}
        sellers={sellers}
      />,
    ),
  );
  await openChoices("Assigned to");
  expect(
    [
      ...document.querySelectorAll(
        '[role="listbox"][aria-label="Assigned to"] [role="option"]',
      ),
    ].map((item) => item.textContent?.trim()),
  ).toEqual(["Any", "Mine", "Farah Shaikh", "Rahul Joshi", "Unassigned"]);
  await act(async () => option("Farah Shaikh").click());
  expect(onApply).toHaveBeenLastCalledWith({ ...NONE, owner: "p1" });
  await act(async () => root.unmount());
  root = createRoot(host);
  const onClear = vi.fn();
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      <ActiveFilters
        filters={{ ...NONE, owner: "p1" }}
        defaultWho="team"
        pipes={[]}
        sellers={sellers}
        onChange={onChange}
        onClear={onClear}
      />,
    ),
  );
  expect(filtersOn({ ...NONE, owner: "p1" }, "team")).toBe(1);
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '[aria-label="Remove filter Owner: Farah"]',
      )!
      .click(),
  );
  expect(onChange).toHaveBeenCalledWith({ ...NONE, owner: null });
  await act(async () => button("Clear").click());
  expect(onClear).toHaveBeenCalled();
});

it("Clear filters keeps the sort", async () => {
  const onApply = vi.fn();
  await act(async () =>
    root.render(
      <FilterSheet
        open
        onClose={() => undefined}
        filters={{ ...NONE, more: { source: "csv", sort: "name" } }}
        defaultWho="team"
        canPickWho
        pipes={[]}
        onApply={onApply}
      />,
    ),
  );
  await act(async () => button("Clear filters").click());
  expect(onApply).toHaveBeenCalledWith({
    ...NONE,
    more: { sort: "name", order: null },
  });
});

it("over the list, the sort says it is one at any width", async () => {
  await act(async () =>
    root.render(
      <SortPick
        more={{}}
        defaultLabel="Next call first"
        same={null}
        onChange={() => undefined}
      />,
    ),
  );
  expect(
    document.querySelector('button[aria-haspopup="listbox"]')?.textContent,
  ).toBe("Sort: Next call first");
});

// SX-AFTERCALL (19 Dec 2026): "Interested in" is a filter of its own, in the
// address, counted and shown as a chip like the others.
it("counts Interested in as a filter, with its chip and its address", () => {
  const on: LeadFilters = { ...NONE, more: { interest: "Fictional Course A" } };
  expect(filtersOn(on, "team")).toBe(1);
  expect(filterNames(on, "team")).toEqual(["Interested in"]);
  expect(moreParams(on.more)).toEqual([["interest", "Fictional Course A"]]);
});

it("counts a list without test leads as filtered, with its chip and its address", () => {
  const on: LeadFilters = { ...NONE, more: { test: "none" } };
  expect(filtersOn(on, "team")).toBe(1);
  expect(filterNames(on, "team")).toEqual(["No test leads"]);
  expect(moreParams(on.more)).toEqual([["test", "none"]]);
});

// The sheet said "All stages", "Any day", "All sellers", "Every source", "Any"
// and "All" for one and the same thing (22 Dec 2026).
it("says Any on every row that filters nothing", async () => {
  await act(async () =>
    root.render(
      <FilterSheet
        open
        onClose={() => undefined}
        filters={NONE}
        defaultWho="team"
        canPickWho
        pipes={PIPES}
        onApply={() => undefined}
        sellers={[{ id: "p1", name: "Farah Shaikh" }]}
        index={{
          stage: (
            <StagePicker
              inline
              stages={[]}
              side="inbound"
              value={null}
              onChange={() => undefined}
            />
          ),
          came: <ArrivedPick inline more={{}} onChange={() => undefined} />,
          tag: null,
        }}
      />,
    ),
  );
  const rows = [
    ...document.querySelectorAll<HTMLElement>(
      '[data-sx-feature="leads_filter_index"] button[aria-haspopup="listbox"]',
    ),
  ].map((item) => item.textContent?.trim() ?? "");
  expect(rows.length).toBeGreaterThan(6);
  expect(rows.filter((row) => !row.endsWith("Any"))).toEqual([]);
});

// The phone's index: Clear filters keeps its room and comes with the first
// choice; the sort alone gives it nothing to do (25 Dec 2026).
it("shows Clear filters in the phone's index only once something is on", async () => {
  const draw = (more: Record<string, string>, staged = false) =>
    act(async () =>
      root.render(
        <FilterSheet
          open
          onClose={() => undefined}
          filters={{ ...NONE, more }}
          defaultWho="team"
          canPickWho
          pipes={[]}
          onApply={() => undefined}
          index={{ stage: null, came: null, tag: null, staged }}
        />,
      ),
    );
  const idle = () => button("Clear filters").hasAttribute("data-idle");
  await draw({ sort: "name", view: "to_call" });
  expect(idle()).toBe(true);
  await draw({ source: "csv" });
  expect(idle()).toBe(false);
  await draw({ step: "won" });
  expect(idle()).toBe(false);
  await draw({}, true);
  expect(idle()).toBe(false);
});

it("filters by what they said only where people are asked before calling", async () => {
  const onApply = vi.fn();
  const sheet = (asksFirst: boolean) => (
    <FilterSheet
      open
      onClose={() => undefined}
      filters={NONE}
      defaultWho="team"
      canPickWho
      pipes={[]}
      onApply={onApply}
      asksFirst={asksFirst}
    />
  );
  await act(async () => root.render(sheet(false)));
  expect(document.body.textContent).not.toContain("Phone call");
  await act(async () => root.render(sheet(true)));
  await openChoices("Phone call");
  await act(async () => option("Yes, not called yet").click());
  expect(onApply).toHaveBeenLastCalledWith(
    expect.objectContaining({
      more: expect.objectContaining({ call_permit: "yes_not_called" }),
    }),
  );
  const on: LeadFilters = {
    ...NONE,
    more: { call_permit: "yes_not_called", whatsapp_permit: "no" },
  };
  expect(filtersOn(on, "team")).toBe(2);
  expect(filterNames(on, "team", [])).toEqual([
    "Phone call: yes, not called yet",
    "WhatsApp: no",
  ]);
  expect(moreParams(on.more)).toEqual([
    ["call_permit", "yes_not_called"],
    ["whatsapp_permit", "no"],
  ]);
});
