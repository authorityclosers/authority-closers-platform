// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { LeadRow } from "./leads-client";
import {
  fitColumns,
  LeadsTable,
  stepDay,
  wideColumns,
  wideStretch,
  wideWidth,
} from "./leads-table";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Leads as a table on a computer (owner P0, 23 Oct 2026): one lead per line,
// sortable, the same rows and taps as the list.
const id = (index: number) =>
  `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

const row = (index: number, overrides: Partial<LeadRow> = {}): LeadRow => ({
  lead_id: id(index),
  revision: 1,
  name: "meera fictional",
  company: null,
  city: "Pune",
  language: null,
  interest: null,
  phone_last4: "3210",
  stage: "new",
  stage_label: "New enquiry",
  source: "manual",
  source_label: "Added by hand",
  owner_person_id: null,
  owner_name: "swamini fictional",
  why: "New",
  why_kind: "new",
  next_action_at: null,
  created_at: "2026-10-22T06:30:00Z",
  attempts: 0,
  calls: 0,
  last_result: null,
  last_result_label: null,
  test_data: false,
  pipeline: "main",
  ...overrides,
});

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
});

const headers = () =>
  Array.from(host.querySelectorAll("thead th"), (cell) =>
    cell.textContent?.trim(),
  );
const names = () =>
  Array.from(host.querySelectorAll("tbody tr strong"), (cell) =>
    cell.textContent?.trim(),
  );

it("shows each lead on one line, with names capitalised and the columns asked for", async () => {
  const onOpen = vi.fn();
  await act(async () =>
    root.render(
      <LeadsTable
        rows={[
          row(1, {
            calls: 2,
            last_result_label: "Busy",
            company: "Fictional Homes",
          }),
          row(2, { name: "ravi sample", owner_name: null, phone_last4: null }),
        ]}
        onOpen={onOpen}
        showOwner
        pipelineNames={
          new Map([
            ["main", "Enrolment"],
            ["partner_outreach", "Partner outreach"],
          ])
        }
      />,
    ),
  );
  expect(headers()).toEqual([
    "Name",
    "Phone",
    "Stage",
    "Pipeline",
    "Owner",
    "Source",
    "Next step",
    "Last call",
    "Came in",
  ]);
  const first = host.querySelector("tbody tr")!;
  expect(first.textContent).toContain("Meera Fictional");
  expect(first.textContent).toContain("Fictional Homes");
  expect(first.textContent).toContain("•• 3210");
  expect(first.textContent).toContain("Enrolment");
  // The owner as a small avatar and a first name (pick M2-A, 17 Nov 2026).
  expect(first.textContent).toContain("Swamini");
  expect(first.querySelector('[title="Swamini Fictional"]')).not.toBeNull();
  expect(first.textContent).toContain("Busy · 2 calls");
  const second = host.querySelectorAll("tbody tr")[1];
  // A narrow column: a short word that is never cut, the whole of it as a tip.
  expect(second.querySelector('[title="No number"]')?.textContent).toBe("None");
  expect(second.textContent).toContain("No owner");
  expect(second.textContent).toContain("Not called");
  // A line's tap opens the lead; its name is the row key's stop.
  await act(async () => (second as HTMLElement).click());
  expect(onOpen).toHaveBeenCalledWith(id(2));
  expect(
    host.querySelector(`[data-row-key="${id(1)}"]`)?.tagName.toLowerCase(),
  ).toBe("button");
});

it("tells a lead's calls once, in Last call when the table has it", async () => {
  const called = row(1, { calls: 2, attempts: 2, last_result: "no_answer" });
  await act(async () =>
    root.render(
      <LeadsTable rows={[called]} onOpen={() => undefined} showOwner />,
    ),
  );
  expect(headers().join(" ")).toContain("Last call");
  expect(host.textContent).not.toContain("Tried calling");
});

it("says a hand-added lead's source whole in its column, the full name on hover", async () => {
  await act(async () =>
    root.render(
      <LeadsTable
        rows={[row(1, { source: "manual", source_label: "Added by hand" })]}
        onOpen={vi.fn()}
        showOwner
      />,
    ),
  );
  const source = host.querySelector('[title="Added by hand"]');
  expect(source?.textContent).toBe("By hand");
});

it("shows the whole number when the organisation shows full numbers", async () => {
  await act(async () =>
    root.render(
      <LeadsTable
        rows={[row(1, { phone: "+919876543210" }), row(2)]}
        onOpen={vi.fn()}
        showOwner={false}
      />,
    ),
  );
  const [first, second] = host.querySelectorAll("tbody tr");
  expect(first.textContent).toContain("+91 98765 43210");
  expect(first.textContent).not.toContain("•• 3210");
  expect(second.textContent).toContain("•• 3210");
});

it("leaves out Owner on my own leads and Pipeline with one pipeline", async () => {
  await act(async () =>
    root.render(
      <LeadsTable rows={[row(1)]} onOpen={() => undefined} showOwner={false} />,
    ),
  );
  expect(headers()).toEqual([
    "Name",
    "Phone",
    "Stage",
    "Source",
    "Next step",
    "Last call",
    "Came in",
  ]);
});

// Lead OS: a column picker this browser remembers.
it("shows and hides columns from the picker", async () => {
  await act(async () =>
    root.render(
      <LeadsTable rows={[row(1)]} onOpen={() => undefined} showOwner={false} />,
    ),
  );
  const pick = (label: string) =>
    Array.from(host.querySelectorAll("label"))
      .find((item) => item.textContent?.trim() === label)
      ?.querySelector("input");
  await act(async () =>
    Array.from(host.querySelectorAll("button"))
      .find((button) => button.textContent?.trim() === "Columns")
      ?.click(),
  );
  await act(async () => pick("Phone")?.click());
  await act(async () => pick("Reason")?.click());
  expect(headers()).toEqual([
    "Name",
    "Stage",
    "Source",
    "Next step",
    "Last call",
    "Reason",
    "Came in",
  ]);
  // Kept for this browser; the next test starts from the first columns.
  expect(window.localStorage.getItem("sx-leads-table-columns")).toContain(
    "reason",
  );
  window.localStorage.removeItem("sx-leads-table-columns");
});

it("sorts by a column, then the other way, then back to the list's order", async () => {
  await act(async () =>
    root.render(
      <LeadsTable
        rows={[
          row(1, { name: "meera fictional" }),
          row(2, { name: "asha example" }),
          row(3, { name: "ravi sample" }),
        ]}
        onOpen={() => undefined}
        showOwner={false}
      />,
    ),
  );
  const sortBy = async (label: string) => {
    const button = Array.from(host.querySelectorAll("thead button")).find(
      (item) => item.textContent?.trim() === label,
    ) as HTMLButtonElement;
    await act(async () => button.click());
  };
  await sortBy("Name");
  expect(names()).toEqual(["Asha Example", "Meera Fictional", "Ravi Sample"]);
  expect(
    host.querySelector('th[data-column="name"]')?.getAttribute("aria-sort"),
  ).toBe("ascending");
  await sortBy("Name");
  expect(names()).toEqual(["Ravi Sample", "Meera Fictional", "Asha Example"]);
  await sortBy("Name");
  expect(names()).toEqual(["Meera Fictional", "Asha Example", "Ravi Sample"]);
});

it("ticks leads while selecting instead of opening them", async () => {
  const onOpen = vi.fn();
  const onToggle = vi.fn();
  await act(async () =>
    root.render(
      <LeadsTable
        rows={[row(1), row(2)]}
        onOpen={onOpen}
        showOwner={false}
        selecting
        chosen={new Map([[id(2), "meera fictional"]])}
        onToggle={onToggle}
      />,
    ),
  );
  const boxes = host.querySelectorAll<HTMLInputElement>(
    'tbody input[type="checkbox"]',
  );
  expect(Array.from(boxes, (box) => box.checked)).toEqual([false, true]);
  await act(async () =>
    (host.querySelector("tbody tr") as HTMLElement).click(),
  );
  expect(onToggle).toHaveBeenCalledWith(
    expect.objectContaining({ lead_id: id(1) }),
  );
  expect(onOpen).not.toHaveBeenCalled();
});

// Phones (owner, 25 Oct 2026: "sideways scrolling is hard"): the key columns
// that fit stay in the row, the rest open under it; nothing scrolls sideways.
it("fits Name and the key columns to the pane's width", () => {
  const shown = ["phone", "stage", "source", "next", "last", "age"];
  const order = ["stage", "next", "owner", "last", "source", "age", "phone"];
  expect(fitColumns(0, shown, order, false)).toBeNull();
  expect(fitColumns(900, shown, order, false)).toBeNull();
  // A 360 px phone leaves 328 and a 390 px one 358: Name and Stage (with the
  // next action under it), 144 px, the rest (140 and 170) for the name.
  expect(fitColumns(328, shown, order, false)).toEqual({
    keys: ["stage"],
    keyWidth: 144,
  });
  expect(fitColumns(358, shown, order, false)).toEqual({
    keys: ["stage"],
    keyWidth: 144,
  });
  // The tick column while selecting still leaves room for Stage at 390.
  expect(fitColumns(358, shown, order, true)?.keys).toEqual(["stage"]);
  // 130% text on a small phone: no room for a column; all goes under the name.
  expect(fitColumns(234, shown, order, false)?.keys).toEqual([]);
  // A narrow pane holds three, in the table's own order; from 640 px a
  // computer's pane is the wide table (pick M2-A, 17 Nov 2026).
  expect(fitColumns(600, shown, order, false)).toEqual({
    keys: ["stage", "next", "last"],
    keyWidth: 141,
  });
  expect(fitColumns(736, shown, order, false)).toBeNull();
});

// Pick M2-A at 1280 (17 Nov 2026: "Ravi Samp", "New Lea"): every name and
// stage word whole; the lowest-value columns go first where the pane is short.
it("keeps a whole name in a computer's pane, dropping Created, then Last call", () => {
  const all = [
    "name",
    "phone",
    "stage",
    "owner",
    "source",
    "next",
    "last",
    "created",
  ] as const;
  expect(wideColumns(0, all, true)).toEqual([...all]);
  // 1440 x 900 beside the sidebar: Stage and Last call whole (v1.93), so
  // Created goes for an owner's ticks and Owner column.
  expect(wideColumns(1042, all, true)).toEqual([
    "name",
    "phone",
    "stage",
    "owner",
    "source",
    "next",
    "last",
  ]);
  // A seller's (no ticks, no Owner): every column.
  const mine = all.filter((column) => column !== "owner");
  expect(wideColumns(1042, mine, false)).toEqual([...mine]);
  // 1280 x 800: 882 px, Last call goes too.
  expect(wideColumns(882, all, true)).toEqual([
    "name",
    "phone",
    "stage",
    "owner",
    "source",
    "next",
  ]);
  // 1100 x 800: 708 px, then Source and Phone.
  expect(wideColumns(708, all, true)).toEqual([
    "name",
    "stage",
    "owner",
    "next",
  ]);
  // Narrower still: Owner.
  expect(wideColumns(620, all, true)).toEqual(["name", "stage", "next"]);
  // Whole numbers take more room than the last four digits.
  expect(wideColumns(882, all, true, true)).not.toContain("created");
});

// A big desk screen (22 Dec 2026: at 1920 the name stood 630 px wide beside
// 80 px of phone): the spare width goes to every column in its share.
it("shares a big screen's spare width between the columns", () => {
  const all = [
    "name",
    "phone",
    "stage",
    "owner",
    "source",
    "next",
    "last",
    "created",
  ] as const;
  // The width isn't known yet, and 1440 x 900: as measured.
  expect(wideStretch(0, all, true)).toBe(1);
  expect(wideStretch(1042, wideColumns(1042, all, true), true)).toBe(1);
  // 1920 x 1080: 1530 px of pane.
  const stretch = wideStretch(1530, all, true);
  const others = all.reduce(
    (sum, column) =>
      sum + Math.floor((wideWidth(column, false) ?? 0) * stretch),
    0,
  );
  const name = 1530 - 44 - others;
  expect(stretch).toBeGreaterThan(1.2);
  expect(name).toBeGreaterThan(320);
  expect(name).toBeLessThan(420);
});

it("says a next step's day, short", () => {
  const now = new Date(2026, 10, 17, 9, 0);
  expect(stepDay(new Date(2026, 10, 17, 15, 0).toISOString(), now)).toBe(
    "Today",
  );
  expect(stepDay(new Date(2026, 10, 18, 10, 0).toISOString(), now)).toBe(
    "Tomorrow",
  );
  expect(stepDay(new Date(2026, 10, 16, 10, 0).toISOString(), now)).toBe(
    "Yesterday",
  );
  expect(stepDay(new Date(2026, 10, 1, 10, 0).toISOString(), now)).toBe(
    "1 Nov",
  );
});

const atWidth = async (width: number, run: () => Promise<void>) => {
  const before = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "clientWidth",
  );
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => width,
  });
  try {
    await run();
  } finally {
    if (before)
      Object.defineProperty(HTMLElement.prototype, "clientWidth", before);
    else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  }
};

// The owner (10 Nov 2026, his OnePlus): "In Table format the table should
// scroll sideways", with no drop-down under the rows. A phone keeps every
// column in its row and scrolls the table in its card; a computer still fits.
it("scrolls the whole table sideways on a phone, every column in its row", async () => {
  const phone = vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: query.includes("max-width: 767.98px"),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
  try {
    await atWidth(358, async () => {
      await act(async () =>
        root.render(
          <LeadsTable
            rows={[
              row(1, { next_action_at: "2026-10-25T10:00:00Z" }),
              row(2, { name: "ravi sample" }),
            ]}
            onOpen={vi.fn()}
            showOwner={false}
          />,
        ),
      );
      expect(host.querySelector("[data-fit]")).toBeNull();
      expect(host.querySelector("[data-scroll]")).not.toBeNull();
      // Its columns snap at the pinned name's edge, measured (Redmi QA batch
      // 8, 13 Nov 2026: "ast call", "ot called" half under the name).
      expect(
        host
          .querySelector<HTMLElement>("[data-scroll]")
          ?.style.getPropertyValue("--pinned-w"),
      ).toMatch(/^\d+px$/);
      expect(
        host.querySelector("[data-scroll]")?.hasAttribute("data-snap"),
      ).toBe(true);
      expect(host.textContent).not.toContain("under each row");
      expect(headers()).not.toContain("More");
      expect(headers().length).toBeGreaterThan(3);
    });
  } finally {
    phone.mockRestore();
  }
});

it("opens the columns that don't fit under a row, without opening the lead", async () => {
  const onOpen = vi.fn();
  await atWidth(358, async () => {
    await act(async () =>
      root.render(
        <LeadsTable
          rows={[
            row(1, { next_action_at: "2026-10-25T10:00:00Z" }),
            row(2, { name: "ravi sample" }),
          ]}
          onOpen={onOpen}
          showOwner={false}
        />,
      ),
    );
    expect(host.querySelector("[data-fit]")).not.toBeNull();
    expect(headers()).toEqual(["Name", "Stage · next", "More"]);
    // Stage carries the next action; without one it says so.
    expect(host.querySelectorAll("tbody tr")[1].textContent).toContain(
      "No next step",
    );
    expect(host.textContent).toContain("4 more columns under each row");
    // No pencil beside a narrow name: renaming is on the lead page.
    expect(host.querySelector('[aria-label^="Rename"]')).toBeNull();
    const more = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Show more about Meera Fictional"]',
    )!;
    await act(async () => more.click());
    expect(onOpen).not.toHaveBeenCalled();
    expect(more.getAttribute("aria-expanded")).toBe("true");
    const under = host.querySelector(`#more-${id(1)}`)!;
    expect(
      Array.from(under.querySelectorAll("dt"), (term) => term.textContent),
    ).toEqual(["Phone", "Source", "Last call", "Came in"]);
    expect(under.textContent).toContain("•• 3210");
    // Only that row opened; the name still opens the lead.
    expect(host.querySelector(`#more-${id(2)}`)).toBeNull();
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>(`[data-row-key="${id(2)}"]`)!
        .click(),
    );
    expect(onOpen).toHaveBeenCalledWith(id(2));
    await act(async () => more.click());
    expect(host.querySelector(`#more-${id(1)}`)).toBeNull();
  });
});

it("puts stage and next step under the name when no column fits", async () => {
  await atWidth(234, async () => {
    await act(async () =>
      root.render(
        <LeadsTable
          rows={[row(1, { stage_label: "Follow up" })]}
          onOpen={() => undefined}
          showOwner={false}
        />,
      ),
    );
    expect(headers()).toEqual(["Name", "More"]);
    expect(host.querySelector("tbody tr small")?.textContent).toBe("Follow up");
  });
});

it("shows when the lead was generated, and sorts Came in by it", async () => {
  const filed = "2026-12-09T10:35:00Z";
  await act(async () =>
    root.render(
      <LeadsTable
        rows={[
          row(1, {
            name: "filed later",
            source: "meta",
            created_at: filed,
            received_at: "2026-12-01T09:01:00Z",
          }),
          row(2, {
            name: "filed first",
            source: "meta",
            created_at: "2026-12-02T10:00:00Z",
            received_at: "2026-12-08T09:01:00Z",
          }),
        ]}
        onOpen={() => undefined}
        showOwner={false}
      />,
    ),
  );
  expect(host.textContent).toContain("1 Dec");
  expect(host.textContent).toContain("8 Dec");
  expect(host.textContent).not.toContain("9 Dec");
  const title = host.querySelector<HTMLElement>("[title^='Came in']");
  expect(title?.title).toContain("Added to Sales XRay");
});

// 23 Dec 2026: on a laptop five new leads said "None" and "Not called", and
// nothing told which had waited five minutes and which five hours.
it("says how long a new lead has waited, and when it came where that column has no room", async () => {
  const ago = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000).toISOString();
  await atWidth(1030, async () => {
    await act(async () =>
      root.render(
        <LeadsTable
          rows={[
            row(1, { created_at: ago(12), side: "inbound" }),
            row(2, { created_at: ago(185), side: "inbound" }),
            row(3, { created_at: ago(12), side: "cold" }),
          ]}
          onOpen={() => undefined}
          showOwner
        />,
      ),
    );
    expect(headers()).not.toContain("Came in");
    const lines = [...host.querySelectorAll("tbody tr")].map(
      (line) => line.textContent,
    );
    expect(lines[0]).toContain("Waiting 12 min");
    expect(lines[0]).toMatch(/Not called Came (today|yesterday), \d/);
    expect(lines[1]).toContain("Waiting 3 h");
    // A cold list never waits on anyone.
    expect(lines[2]).not.toContain("Waiting");
  });
});

it("shows the owner's photo beside their name", async () => {
  await act(async () =>
    root.render(
      <LeadsTable
        rows={[
          row(1, { owner_photo_url: "/v1/people/fictional/photo" }),
          row(2),
        ]}
        onOpen={() => undefined}
        showOwner
      />,
    ),
  );
  expect(
    [...host.querySelectorAll("tbody img")].map((face) =>
      face.getAttribute("src"),
    ),
  ).toEqual(["/v1/people/fictional/photo"]);
});

it("offers what they said as columns only where people are asked first", async () => {
  const table = (rows: LeadRow[]) => (
    <LeadsTable rows={rows} onOpen={() => undefined} showOwner={false} />
  );
  const columns = () =>
    act(async () =>
      [...host.querySelectorAll("button")]
        .find((one) => one.textContent?.trim() === "Columns")!
        .click(),
    );
  const offered = () =>
    [...host.querySelectorAll("fieldset label")].map((one) =>
      one.textContent?.trim(),
    );
  await act(async () => root.render(table([row(1)])));
  await columns();
  expect(offered()).not.toContain("WhatsApp");
  await act(async () =>
    root.render(
      table([
        row(1, {
          permit: { call: "yes", whatsapp: "not_asked", may_call: true },
        }),
      ]),
    ),
  );
  expect(offered()).toEqual(expect.arrayContaining(["Phone call", "WhatsApp"]));
  await act(async () =>
    [...host.querySelectorAll<HTMLElement>("fieldset label")]
      .find((one) => one.textContent?.trim() === "Phone call")!
      .querySelector("input")!
      .click(),
  );
  expect(host.querySelector('td[data-column="may_call"]')?.textContent).toBe(
    "Yes",
  );
  window.localStorage.clear();
});
