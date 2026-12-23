import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { onEntry } from "../leads/notes/left-at";
import { NO_FILTERS, type LeakageLeadsRead } from "./leakage-client";
import type { LeakageLead } from "./leakage-types";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
const handOver = vi.hoisted(() => vi.fn());
const read = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("../ui/late", () => ({
  late: () =>
    Object.assign(
      function Player({ evidence }: { evidence: { quote: string } }) {
        return <li data-player="">{evidence.quote}</li>;
      },
      { load: async () => {} },
    ),
}));
vi.mock("../leads/lead-handoff", () => ({ handOverLead: handOver }));
vi.mock("./leakage-client", async (original) => ({
  ...(await original<typeof import("./leakage-client")>()),
  useLeakageLeads: () => read.value,
}));

const { LeadProof } = await import("./leakage-leads");

const lead = (own: Partial<LeakageLead> = {}): LeakageLead => ({
  lead_id: "l1",
  name: "Asha Example",
  course: "Course A",
  source: "website",
  arrived_at: "2026-02-02T15:40:00Z",
  counts_from: "2026-02-03T04:30:00Z",
  person_id: "p1",
  at: "2026-02-03T11:19:00Z",
  figure: 409,
  counted: true,
  result: "paid",
  result_at: "2026-02-20T06:00:00Z",
  lost_reason: null,
  amount: 26000,
  submission_id: null,
  quote: null,
  start_ms: null,
  end_ms: null,
  ...own,
});
const list = (own: Partial<LeakageLeadsRead> = {}): LeakageLeadsRead => ({
  leads: [lead()],
  total: 1,
  people: [],
  more: false,
  loadMore: vi.fn(),
  failed: false,
  busy: false,
  again: vi.fn(),
  ...own,
});
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const draw = (node: React.ReactNode) => act(async () => root.render(node));
/** The first button or link whose name has these words. */
const control = (words: string) =>
  [...host.querySelectorAll<HTMLElement>("button, a")].find((item) =>
    (item.getAttribute("aria-label") ?? item.textContent ?? "")
      .replaceAll("\u00a0", " ")
      .includes(words),
  )!;
const tap = (item: HTMLElement) => act(async () => item.click());
const text = () => (host.textContent ?? "").replaceAll("\u00a0", " ");

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  read.value = list();
  window.history.replaceState({}, "", "/reports/leakage?reason=x");
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

const show = (
  own: Partial<Parameters<typeof LeadProof>[0]> = {},
  reason = "late_first_call",
) =>
  draw(
    <LeadProof
      reason={reason}
      of="affected"
      filters={NO_FILTERS}
      asOf="2026-03-31T12:00:00Z"
      workDay={540}
      people={[{ person_id: "p1", name: "Meera Sample", photo_url: null }]}
      {...own}
    />,
  );

describe("the leads as proof", () => {
  it("says who, when it asked, the clock, the first call, how late and the result", async () => {
    await show();
    for (const part of [
      "Asha Example",
      "Meera Sample",
      "Asked",
      "2 Feb",
      "First call",
      "3 Feb",
      "6 h 49 m",
      "The clock started 3 Feb, 10:00 am",
      "Bought ₹26,000",
    ])
      expect(text()).toContain(part);
  });

  it("shows a lead whose own dates are missing, without them", async () => {
    read.value = list({
      leads: [
        lead({ arrived_at: "", counts_from: null, at: null, result_at: null }),
      ],
    });
    await show();
    expect(text()).toContain("Asha Example");
    expect(text()).not.toContain("Asked");
    await show({ of: "now" }, "gone_quiet");
    expect(text()).toContain("Asha Example");
    expect(text()).not.toMatch(/Asked|Invalid|NaN/u);
  });

  it("puts one line before the leads that count under an earlier problem", async () => {
    read.value = list({
      leads: [
        lead(),
        lead({ lead_id: "l2", counted: false }),
        lead({ lead_id: "l3", counted: false }),
      ],
      total: 3,
    });
    const said = "These had an earlier problem too.";
    const order = () =>
      [...host.querySelectorAll("li")].map(
        (row) => row.dataset.leftRow ?? row.textContent,
      );
    await show({ counts: "money" });
    expect(order()).toEqual([
      "l1",
      `${said} Their money counts there.`,
      "l2",
      "l3",
    ]);
    // Without an amount on the page nobody speaks of money.
    await show({ counts: "leads" });
    expect(order()[1]).toBe(`${said} They count there.`);
    await show({ counts: null });
    expect(order()).toEqual(["l1", "l2", "l3"]);
  });

  it("says it on the row where the list is parted by the answer", async () => {
    read.value = list({
      leads: [lead({ counted: false }), lead({ lead_id: "l2" })],
      total: 2,
    });
    const split = { at: 1, before: "No clear answer", after: "Answered well" };
    await show({ split, counts: "money" });
    expect(text()).toContain("Its money counts under another reason");
    await show({ split, counts: "leads" });
    expect(text()).toContain("Counts under another reason");
    expect(text()).not.toContain("money");
  });

  it("shows a sale that came after all as a sale, not as a lead that waits", async () => {
    read.value = list({
      leads: [
        lead({
          result: "paid",
          amount: 26000,
          result_at: "2026-03-12T07:00:00Z",
        }),
      ],
    });
    await show({ of: "now" }, "won_back");
    expect(text()).toContain("Bought ₹26,000");
    expect(text()).toContain("12 Mar");
    // The way between asking and buying says how long it took.
    expect(text()).toContain("37 days");
    expect(text()).not.toContain("Now");
  });

  it("plays what was said at its moment, and shows no player without a recording", async () => {
    read.value = list({
      leads: [
        lead({
          submission_id: "s1",
          quote: "I will think about it.",
          start_ms: 61000,
          end_ms: 64000,
        }),
        lead({ lead_id: "l2", quote: "Let me ask at home." }),
      ],
    });
    await show({}, "objection_think");
    expect(host.querySelectorAll("[data-player]")).toHaveLength(1);
    expect(host.querySelector("[data-player]")?.textContent).toBe(
      "I will think about it.",
    );
    expect(text()).toContain("“Let me ask at home.”");
  });

  it("opens a lead the app's way and remembers the row, its height and how many were there", async () => {
    read.value = list({ leads: [lead(), lead({ lead_id: "l2" })], total: 2 });
    await show();
    const row = host.querySelector<HTMLElement>("[data-left-row='l2']")!;
    row.getBoundingClientRect = () => ({ top: 312.4 }) as DOMRect;
    await tap(row.querySelector("button")!);
    expect(handOver).toHaveBeenCalledWith("l2", false, null, true);
    expect(router.push).toHaveBeenCalledWith("/leads");
    expect(onEntry("sxRow")).toBe("l2");
    expect(onEntry("sxLeakTop")).toBe("312");
    expect(onEntry("sxLeakRows")).toBe("2");
  });

  it("comes back to the same row at the same height, loading up to it first", async () => {
    const back = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(() => undefined);
    window.history.replaceState(
      { sxRow: "l2", sxLeakTop: "312", sxLeakRows: "2" },
      "",
      "/reports/leakage?reason=x",
    );
    const first = list({ more: true, total: 2 });
    read.value = first;
    await show();
    expect(first.loadMore).toHaveBeenCalledTimes(1);
    expect(back).not.toHaveBeenCalled();
    read.value = list({ leads: [lead(), lead({ lead_id: "l2" })], total: 2 });
    await show();
    expect(back).toHaveBeenCalledTimes(1);
    expect((back.mock.contexts[0] as HTMLElement).dataset.leftRow).toBe("l2");
    // Once: the next visit starts at the top.
    expect(onEntry("sxRow")).toBe("");
    back.mockRestore();
  });

  it("asks once for the rest on the way back, and leaves Try again when it doesn't come", async () => {
    const back = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(() => undefined);
    window.history.replaceState(
      { sxRow: "l9", sxLeakTop: "312", sxLeakRows: "6" },
      "",
      "/reports/leakage?reason=x",
    );
    const first = list({ more: true, total: 9 });
    read.value = first;
    await show();
    expect(first.loadMore).toHaveBeenCalledTimes(1);
    const failed = list({ more: true, total: 9, failed: true });
    read.value = failed;
    await show();
    await show();
    expect(failed.loadMore).not.toHaveBeenCalled();
    expect(text()).toContain("The next leads didn't load");
    // Later rows are the person's own: the page doesn't jump to that row.
    await tap(control("Try again"));
    expect(failed.again).toHaveBeenCalledTimes(1);
    read.value = list({
      leads: [lead(), lead({ lead_id: "l9" })],
      total: 9,
    });
    await show();
    expect(back).not.toHaveBeenCalled();
    back.mockRestore();
  });

  it("parts a buyer's words into not answered and answered", async () => {
    read.value = list({
      leads: [lead(), lead({ lead_id: "l2" }), lead({ lead_id: "l3" })],
      total: 9,
    });
    await show({
      split: { at: 1, before: "No clear answer", after: "Answered well" },
    });
    expect(text()).toContain("No clear answer 1");
    expect(text()).toContain("Answered well 8");
  });

  it("loads more, and says how many are left", async () => {
    const more = list({ more: true, total: 90 });
    read.value = more;
    await show();
    await tap(control("89 leads left"));
    expect(more.loadMore).toHaveBeenCalledTimes(1);
  });

  it("offers another try when the list didn't load, and says when it is empty", async () => {
    const failed = list({ leads: [], failed: true });
    read.value = failed;
    await show();
    await tap(host.querySelector("button")!);
    expect(failed.again).toHaveBeenCalledTimes(1);
    read.value = list({ leads: [], total: 0 });
    await show();
    expect(text()).toBe("No leads here in this time.");
  });
});
