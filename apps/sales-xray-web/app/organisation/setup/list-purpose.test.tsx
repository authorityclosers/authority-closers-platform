// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const told = vi.hoisted(() => [] as { title: string }[]);
vi.mock("../../notice-center", async (original) => ({
  ...(await original<typeof import("../../notice-center")>()),
  notify: (notice: { title: string }) => void told.push(notice),
}));
vi.mock("../organisation-api", async (original) => ({
  ...(await original<typeof import("../organisation-api")>()),
  readMembers: vi.fn(async () => [
    {
      status: "active",
      personId: "p-1",
      name: "nisha example",
      role: "member",
    },
    { status: "active", personId: "p-2", name: "owner example", role: "owner" },
    { status: "invited", personId: null, name: "later", role: "member" },
  ]),
}));

import { resetBackCloseForTests } from "../../ui/back-close";
import { OrganisationStages } from "./stages";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const D = "/v1/lead-desk";
const main = {
  key: "main",
  name: "Sales",
  position: 0,
  main: true,
  sources: [],
  industry: "simple",
  leads: 4,
};
const second = { ...main, key: "second", name: "Creators", main: false };
const partners = {
  ...second,
  purpose: "partners",
  word: "creator",
  people: [] as string[],
};
const pipes = (...pipelines: object[]) => ({
  pipelines,
  sources: { csv: "File imports" },
  canEdit: true,
});
const journey = {
  version: 1,
  industry: null,
  savedAt: null,
  savedBy: null,
  canEdit: true,
  kinds: {},
  meanings: {},
  stages: [
    {
      key: "a",
      label: "To contact",
      kind: "new",
      kindWords: "",
      milestone: "lead",
      meaning: "",
      archived: false,
      origin: "saved",
      leads: 1,
      visible: true,
      color: null,
      coldLabel: null,
    },
  ],
};
const job = {
  job_id: "job-1",
  action: "list_purpose",
  selection: "ids",
  selected: 4,
  changed: 4,
  unchanged: 0,
  not_found: 0,
  failed: [],
  lead_ids: [],
  words: "Creators is now for Partners",
  by_person_id: "p-2",
  at: "2026-12-26T06:30:00Z",
  undo_until: "2026-12-28T06:30:00Z",
  undoable: true,
  undone_at: null,
};
const preview = {
  key: "second",
  purpose: "partners",
  was: "sales",
  people: 4,
  joins: false,
  won: 1,
  amount: 900,
  owners_without_access: [
    { person_id: "p-1", name: "Nisha Example", leads: 3 },
  ],
  new_stages: true,
  stages_to_map: [
    {
      key: "second:new",
      from_pipeline: "second",
      from_step: "new",
      label: "New",
      count: 4,
      to: "a",
      choices: ["a"],
    },
  ],
  targets: [{ key: "a", label: "To contact", kind: "new" }],
};

let host: HTMLDivElement;
let root: Root;
let now: object[];
let sent: { method: string; path: string; body: Record<string, unknown> }[];
beforeEach(() => {
  resetBackCloseForTests();
  told.length = 0;
  sent = [];
  now = [main, second];
  window.history.replaceState(null, "", "/organisation/stages?pipeline=second");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (method !== "GET") sent.push({ method, path, body });
      if (path === `${D}/pipelines/second/purpose/preview`)
        return Response.json(preview);
      if (path === `${D}/pipelines/second` && method === "PATCH") {
        now = [main, { ...partners, ...body }];
        return Response.json({
          ...pipes(...now),
          ...(body.purpose ? { job } : {}),
        });
      }
      if (path === `${D}/pipelines` && method === "POST") {
        now = [...now, { ...partners, ...body, key: "made" }];
        return Response.json(pipes(...now));
      }
      if (path === `${D}/pipelines`) return Response.json(pipes(...now));
      if (path.startsWith(`${D}/journey/templates`)) return Response.json([]);
      if (path.startsWith(`${D}/journey`)) return Response.json(journey);
      if (path === `${D}/leads/bulk-jobs/job-1/undo`)
        return Response.json({ job_id: "job-1", restored: 4, skipped: 0 });
      if (path.startsWith(`${D}/leads/bulk-jobs`))
        return Response.json({ jobs: [job] });
      return Response.json({ detail: "Sample data only." }, { status: 404 });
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
const settle = async () => {
  for (let i = 0; i < 4; i += 1)
    await act(async () => {
      await new Promise((done) => setTimeout(done, 2));
    });
};
const show = async () => {
  await act(async () => root.render(<OrganisationStages />));
  await settle();
};
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].filter(
    (item) => item.textContent?.trim() === name,
  );
const tap = async (name: string, at = 0) => {
  expect(button(name)[at], name).toBeDefined();
  await act(async () => button(name)[at].click());
  await settle();
};
const said = () => document.body.textContent ?? "";

it("asks nothing about the first list: it is always Sales", async () => {
  window.history.replaceState(null, "", "/organisation/stages");
  now = [main];
  await show();
  expect(said()).not.toContain("What is this list for?");
  expect(said()).not.toContain("Recent changes");
  expect(button("New list")).toHaveLength(1);
});

it("says how many leave the sales numbers before a list's purpose changes", async () => {
  await show();
  await tap("Partners");
  expect(said()).toContain("4 people will leave your sales numbers.");
  expect(said()).toContain("1 won deal, ₹900, will leave your revenue.");
  expect(sent.map((item) => item.method)).toEqual(["POST"]);
  await tap("Change");
  expect(sent.at(-1)).toMatchObject({
    method: "PATCH",
    path: `${D}/pipelines/second`,
    body: {
      purpose: "partners",
      confirmPeople: 4,
      confirmAmount: 900,
      people: ["p-1"],
      places: { "second:new": "a" },
    },
  });
  expect(told.at(-1)?.title).toBe("Creators is now for Partners");
  expect(said()).toContain("Who can open it");
});

it("changes nothing when it is cancelled", async () => {
  await show();
  await tap("Partners");
  await tap("Cancel");
  expect(sent.filter((item) => item.method === "PATCH")).toEqual([]);
});

it("opens a list for a seller with one tap; owners need none", async () => {
  now = [main, partners];
  await show();
  const seller = [
    ...host.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"),
  ].filter((item) => item.textContent?.includes("Example"));
  expect(seller).toHaveLength(1);
  await act(async () => seller[0].click());
  await settle();
  expect(sent.at(-1)).toMatchObject({
    method: "PATCH",
    body: { people: ["p-1"] },
  });
});

it("undoes a change from Recent changes", async () => {
  now = [main, partners];
  await show();
  expect(said()).toContain("Recent changes");
  await tap("Undo");
  expect(sent.at(-1)?.path).toBe(`${D}/leads/bulk-jobs/job-1/undo`);
});

it("makes a list from its name and purpose, the rest filled in", async () => {
  now = [main];
  window.history.replaceState(null, "", "/organisation/stages");
  await show();
  await tap("New list");
  await tap("Suppliers");
  await tap("Make list");
  expect(sent.at(-1)).toMatchObject({
    method: "POST",
    path: `${D}/pipelines`,
    body: { name: "Suppliers", purpose: "suppliers", word: "supplier" },
  });
  expect(new URLSearchParams(window.location.search).get("pipeline")).toBe(
    "made",
  );
});
