// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const notify = vi.hoisted(() => vi.fn());
vi.mock("../../notice-center", async (original) => ({
  ...(await original<typeof import("../../notice-center")>()),
  notify,
}));

import { ListFlow } from "./list-flow";
import type { ListCheck, ListRow } from "./money-client";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const row = (n: number, more: Partial<ListRow>): ListRow => ({
  row: n,
  name: `Fictional ${n}`,
  phone: "+919811100110",
  amount: 9000,
  due: null,
  what: null,
  ref: null,
  fate: "new",
  note: null,
  before: null,
  already: null,
  ...more,
});
const check = (more: Partial<ListCheck>): ListCheck => ({
  file_name: "due.csv",
  digest: "0".repeat(64),
  headers: ["Party", "Pending"],
  columns: { name: "Party", amount: "Pending" },
  tabs: [],
  tab: null,
  truncated: false,
  rows: [],
  people: 0,
  adds: 0,
  counts: {},
  not_in: [],
  not_in_count: 0,
  ...more,
});

/** The file is read before it is sent. */
const pause = () => new Promise((done) => setTimeout(done, 10));

/** Chooses a file the server says this of; what was asked of it. */
async function choose(answer: ListCheck) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      asked.push(String(url).split("?")[0]);
      return new Response(JSON.stringify(answer), { status: 200 });
    }),
  );
  await act(async () =>
    root.render(<ListFlow onChanged={() => {}} onDone={() => {}} />),
  );
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", {
    value: [new File(["a,b"], "due.csv", { type: "text/csv" })],
  });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await pause();
  });
  return asked;
}
const put = () =>
  host.querySelector<HTMLButtonElement>('[data-sx-feature="money_list_put"]');

it("shows what was understood, names a fault by its row, and saves nothing yet", async () => {
  const asked = await choose(
    check({
      rows: [
        row(1, {}),
        row(2, { fate: "fault", amount: null, note: "Amount not read: soon" }),
      ],
      people: 1,
      adds: 9000,
      counts: { new: 1, fault: 1 },
    }),
  );
  expect(host.textContent).toContain("₹9,000");
  expect(host.textContent).toContain("Row 2, Fictional 2");
  expect(host.textContent).toContain("Amount not read: soon");
  expect(put()!.textContent).toBe("Put in 1 customer");
  expect(asked).toEqual(["/v1/lead-desk/money/list/check"]);
});

it("says plainly when only amounts change, and when nothing does", async () => {
  await choose(
    check({
      rows: [
        row(1, { fate: "changed", before: 12000 }),
        row(2, { fate: "changed", before: 9000, due: "2027-01-05" }),
      ],
      counts: { changed: 2 },
    }),
  );
  expect(host.textContent).toContain("2\u00a0amounts\u00a0changed");
  expect(host.textContent).toContain("was ₹12,000");
  expect(host.textContent).toContain("new day");
  expect(put()!.textContent).toBe("Change 2 amounts");
  act(() => root.unmount());
  root = createRoot(host);
  await choose(
    check({ rows: [row(1, { fate: "same" })], counts: { same: 1 } }),
  );
  expect(host.textContent).toContain("This list is here already.");
  expect(put()).toBeNull();
});

it("names who an earlier list had and this one hasn't", async () => {
  await choose(
    check({
      rows: [row(1, { fate: "same" })],
      counts: { same: 1 },
      not_in: [{ lead_id: "x", name: "Fictional Gone", left: 450.5 }],
      not_in_count: 1,
    }),
  );
  const part = host.querySelector('[aria-label="Not in this list"]')!;
  expect(part.textContent).toContain("1 customer is not in this list");
  expect(part.textContent).toContain("Fictional Gone₹450.50");
});

it("asks what may be new, and puts in only what a person says is", async () => {
  const maybe = (n: number) =>
    row(n, {
      name: "Fictional Asha",
      fate: "paid",
      amount: 500,
      note: "Same amount as one paid on 3 Dec. New?",
      maybe_new: true,
    });
  const answer = check({
    rows: [maybe(2), maybe(3)],
    counts: { paid: 2 },
  });
  await choose(answer);
  const part = host.querySelector('[aria-label="Maybe new"]')!;
  expect(part.textContent).toContain("paid on 3 Dec. New?");
  expect(put()).toBeNull(); // here already, until someone says it is not
  const ticks = part.querySelectorAll("button");
  for (const at of [0, 1, 1]) await act(async () => ticks[at].click());
  expect(ticks[0].getAttribute("aria-pressed")).toBe("true");
  expect(put()!.textContent).toBe("Put in 1 customer");
  expect(host.textContent).toContain("₹500from 1 customer");
  const sent: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      sent.push(String(url));
      return new Response("{}", { status: 503 });
    }),
  );
  await act(async () => put()!.click());
  expect(new URLSearchParams(sent[0].split("?")[1]).getAll("new")).toEqual([
    "2",
  ]);
});

it("puts in only what is on screen after another column couldn't be read", async () => {
  await choose(
    check({
      headers: ["Party", "Pending", "Invoice total"],
      rows: [row(1, {})],
      people: 1,
      adds: 9000,
      counts: { new: 1 },
    }),
  );
  const sent: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({ url: String(url), body: init?.body });
      return new Response("{}", { status: 503 });
    }),
  );
  const amount = [...host.querySelectorAll("label")]
    .find((one) => one.textContent?.startsWith("Left to pay"))!
    .querySelector("select")!;
  await act(async () => {
    amount.value = "Invoice total";
    amount.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const said = async (one: { url: string; body: unknown }) =>
    decodeURIComponent(one.url).replaceAll("+", " ") +
    (one.body instanceof FormData
      ? JSON.stringify([...one.body.entries()])
      : String(one.body));
  expect(await said(sent[0]!)).toContain("Invoice total");
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(amount.value).toBe("Pending");
  await act(async () => put()!.click());
  expect(sent).toHaveLength(2);
  expect(await said(sent[1]!)).not.toContain("Invoice total");
});

it("sends the file as it was when chosen, also after it was saved again in Excel", async () => {
  const sent: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      sent.push(init.body);
      return new Response(JSON.stringify(check({})), { status: 200 });
    }),
  );
  await act(async () =>
    root.render(<ListFlow onChanged={() => {}} onDone={() => {}} />),
  );
  const chosen = new File(["Party,Pending"], "due.csv", { type: "text/csv" });
  const pick = () =>
    act(async () => {
      const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
      Object.defineProperty(input, "files", { value: [chosen] });
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await pause();
    });
  await pick();
  // The one on the disk can't be read any more once it changes there.
  expect(sent).toHaveLength(1);
  expect(sent[0]).not.toBe(chosen);
  expect((sent[0] as File).name).toBe("due.csv");
  expect(await (sent[0] as File).text()).toBe("Party,Pending");
  chosen.arrayBuffer = () => Promise.reject(new Error("changed"));
  await pick();
  expect(sent).toHaveLength(1);
  expect(host.querySelector('[role="alert"]')!.textContent).toBe(
    "It wasn’t read. Choose it again.",
  );
  expect(host.querySelector('[aria-busy="true"]')).toBeNull();
});

it("says what is true when a list went in with the first try, and holds the columns meanwhile", async () => {
  const answers = [
    { people: 0, added: 2, changed: 0, rupees: 18000 },
    { people: 0, added: 0, changed: 0, rupees: 0 },
  ];
  for (const [at, title] of [
    "2 amounts, ₹18,000",
    "This list is here already",
  ].entries()) {
    notify.mockClear();
    await choose(
      check({ rows: [row(1, {})], people: 1, adds: 9000, counts: { new: 1 } }),
    );
    let answer: (said: Response) => void = () => undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((done) => (answer = done))),
    );
    await act(async () => put()!.click());
    expect(
      [...host.querySelectorAll("select")].every((one) => one.disabled),
    ).toBe(true);
    await act(async () => {
      answer(new Response(JSON.stringify({ file_id: "x", ...answers[at] })));
      await pause();
    });
    expect(notify.mock.lastCall![0].title).toBe(title);
    expect(!!notify.mock.lastCall![0].action).toBe(at === 0);
    act(() => root.unmount());
    root = createRoot(host);
  }
});
