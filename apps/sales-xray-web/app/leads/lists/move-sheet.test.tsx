// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Told = {
  title: string;
  action?: { label: string; run: () => void };
};
const told = vi.hoisted(() => [] as unknown[]);
vi.mock("../../notice-center", async (original) => ({
  ...(await original<typeof import("../../notice-center")>()),
  notify: (notice: unknown) => void told.push(notice),
}));

import { resetBackCloseForTests } from "../../ui/back-close";
import { UNDONE_EVENT } from "../manage-bar";
import { MoveListSheet } from "./move-sheet";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const LISTS = [
  { key: null, name: "Sales" },
  { key: "creators", name: "Partners" },
  { key: "printers", name: "Suppliers" },
];
const preview = (extra: object = {}) => ({
  to: "creators",
  to_name: "Partners",
  total: 2,
  move: 2,
  already: 0,
  leaving: 2,
  joining: 0,
  won: 1,
  amount: 4200,
  archived: 0,
  test: 0,
  owners_without_access: [
    { person_id: "seller-1", name: "Nisha Example", leads: 2 },
  ],
  stages: [
    {
      key: "main:sent:quiet",
      from_pipeline: "main",
      from_step: "sent",
      label: "Proposal sent",
      count: 2,
      to: "asked",
      choices: ["asked", "talking"],
      no_reply: true,
    },
    {
      key: "main:new",
      from_pipeline: "main",
      from_step: "new",
      label: "New",
      count: 0,
      to: "asked",
      choices: ["asked"],
    },
  ],
  targets: [
    { key: "asked", label: "Asked", kind: "follow_up" },
    { key: "talking", label: "Talking", kind: "follow_up" },
  ],
  ...extra,
});
const job = {
  job_id: "job-1",
  action: "list_move",
  selection: "ids",
  selected: 2,
  changed: 2,
  unchanged: 0,
  not_found: 0,
  failed: [],
  lead_ids: [],
  words: "2 people moved to Partners",
  by_person_id: "person",
  at: "2026-12-26T06:30:00Z",
  undo_until: "2026-12-28T06:30:00Z",
  undoable: true,
  undone_at: null,
};

let host: HTMLDivElement;
let root: Root;
let sent: { path: string; body: Record<string, unknown> }[];
let answers: Record<string, () => Response>;
const onDone = vi.fn();
const onClose = vi.fn();
const settle = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 0));
    await new Promise((done) => setTimeout(done, 0));
  });
beforeEach(() => {
  resetBackCloseForTests();
  told.length = 0;
  sent = [];
  onDone.mockReset();
  onClose.mockReset();
  answers = {
    "/v1/lead-desk/lists/move/preview": () => Response.json(preview()),
    "/v1/lead-desk/lists/move": () => Response.json(job),
    "/v1/lead-desk/leads/bulk-jobs/job-1/undo": () =>
      Response.json({ job_id: "job-1", restored: 2, skipped: 0 }),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({
        path: String(url),
        body: init?.body ? JSON.parse(String(init.body)) : {},
      });
      return (
        answers[String(url)]?.() ??
        Response.json({ detail: "Sample data only." }, { status: 404 })
      );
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
});

const show = async (extra: object = {}) => {
  await act(async () =>
    root.render(
      <MoveListSheet
        open
        selection={{ kind: "ids", ids: ["lead-1", "lead-2"] }}
        lists={LISTS}
        onClose={onClose}
        onDone={onDone}
        {...extra}
      />,
    ),
  );
  await settle();
};
const button = (words: string | RegExp) =>
  [...document.querySelectorAll("button")].find((item) =>
    typeof words === "string"
      ? item.textContent === words
      : words.test(item.textContent ?? ""),
  );
const tap = async (words: string | RegExp) => {
  expect(button(words), String(words)).toBeDefined();
  await act(async () => button(words)!.click());
  await settle();
};
const said = () => document.body.textContent ?? "";
const moves = () =>
  sent.filter((item) => item.path === "/v1/lead-desk/lists/move");

it("asks where to, then says what leaves the sales numbers before anything moves", async () => {
  await show();
  // The list they stand in is no answer.
  expect(button("Sales")).toBeUndefined();
  expect(button("Move")!.disabled).toBe(true);
  expect(sent).toEqual([]);
  await tap("Partners");
  expect(sent[0]).toMatchObject({
    path: "/v1/lead-desk/lists/move/preview",
    body: { lead_ids: ["lead-1", "lead-2"], to: "creators" },
  });
  expect(said()).toContain("2 people will leave your sales numbers.");
  expect(said()).toContain("1 won deal, ₹4,200, will leave your revenue.");
  expect(said()).toContain("Contacted, no reply yet");
  // A stage with nobody in it is not asked about.
  expect(
    document.querySelectorAll('[aria-label="Where each stage goes"] li'),
  ).toHaveLength(1);
  expect(moves()).toEqual([]);
});

it("moves with the numbers it showed, and offers Undo at once", async () => {
  await show();
  await tap("Partners");
  await tap("Move 2");
  expect(moves()).toHaveLength(1);
  expect(moves()[0].body).toMatchObject({
    lead_ids: ["lead-1", "lead-2"],
    to: "creators",
    places: { "main:sent:quiet": "asked" },
    expected_total: 2,
    confirm_amount: 4200,
    let_owners_open: true,
  });
  expect(onDone).toHaveBeenCalledOnce();
  const notice = told.at(-1) as Told;
  expect(notice.title).toBe("2 people moved to Partners");
  expect(notice.action?.label).toBe("Undo");
  const undone = vi.fn();
  window.addEventListener(UNDONE_EVENT, undone);
  await act(async () => notice.action!.run());
  await settle();
  window.removeEventListener(UNDONE_EVENT, undone);
  expect(sent.at(-1)!.path).toBe("/v1/lead-desk/leads/bulk-jobs/job-1/undo");
  expect(undone).toHaveBeenCalledOnce();
});

it("says the new numbers first when the list changed meanwhile", async () => {
  await show();
  await tap("Partners");
  answers["/v1/lead-desk/lists/move"] = () =>
    Response.json({ detail: "This list changed." }, { status: 409 });
  answers["/v1/lead-desk/lists/move/preview"] = () =>
    Response.json(
      preview({ leaving: 1, move: 1, total: 1, won: 0, amount: 0 }),
    );
  await tap("Move 2");
  expect(onDone).not.toHaveBeenCalled();
  expect(said()).toContain("1 person will leave your sales numbers.");
  expect(said()).not.toContain("revenue");
  answers["/v1/lead-desk/lists/move"] = () => Response.json(job);
  await tap("Move 1");
  // The same command, so a retry never moves anybody twice.
  expect(moves()[1].body.command_id).toBe(moves()[0].body.command_id);
  expect(moves()[1].body.expected_total).toBe(1);
  expect(onDone).toHaveBeenCalledOnce();
});

it("names one person, and with one other list asks nothing", async () => {
  await show({
    selection: { kind: "ids", ids: ["lead-1"] },
    who: "meera madeup",
    lists: LISTS.slice(0, 2),
    from: "creators",
  });
  expect(said()).toContain("Move Meera Madeup");
  expect(said()).toContain("To Sales");
  expect(sent[0].body.to).toBe("main");
});
