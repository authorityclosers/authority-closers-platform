import { beforeEach, expect, it, vi } from "vitest";

import { serverReads, serverApiOrigin } from "../server-reads";
import { serverLeads } from "./leads-server";
import type { WorkView } from "./leads-client";
import { firstPageFor, type ServerLeads } from "./leads-seed";
import { OPENING_COOKIE, withOpening, type ListSide } from "./opening-cookie";

let cookie = "";
vi.mock("next/headers", () => ({
  headers: async () => new Headers(cookie ? { cookie } : {}),
}));
vi.mock("../server-reads", () => ({
  SERVER_READ_BUDGET_MS: 800,
  serverApiOrigin: vi.fn(() => "http://api.example.test"),
  serverReads: vi.fn(),
  SESSION_PATHS: ["/v1/me/workspaces", "/v1/me/sales-xray-workspaces"],
}));
const identity = JSON.stringify([
  "fictional-person",
  "fictional-session",
  "fictional-workspace",
]);
const desk = {
  me: { person_id: "fictional-person", can_manage: true },
  queue: [],
  counts: { open: 2000 },
  numbers: { calls: 0 },
};
const page = { leads: [], total: 2000, next_offset: 50 };
const reads = () => ({
  "/v1/me/workspaces": {
    status: 200,
    body: {
      person_id: "fictional-person",
      session_id: "fictional-session",
      selected_tenant_id: "fictional-workspace",
    },
  },
  "/v1/me/sales-xray-workspaces": {
    status: 200,
    body: { selected_tenant_id: "fictional-workspace" },
  },
  "/v1/lead-desk": { status: 200, body: desk },
});
const load = (query: Record<string, string> = {}) =>
  serverLeads(Promise.resolve(query));
beforeEach(() => {
  cookie = "";
  vi.mocked(serverApiOrigin).mockReturnValue("http://api.example.test");
  vi.mocked(serverReads)
    .mockReset()
    .mockResolvedValueOnce(reads())
    .mockResolvedValueOnce({
      "/v1/lead-desk/leads?scope=team&side=inbound&view=to_call": {
        status: 200,
        body: page,
      },
    });
});
it("reads only the first page through the existing bounded private server reader", async () => {
  expect(await load()).toMatchObject({
    identity,
    firstPage: { scope: "team", page },
  });
  expect(serverReads).toHaveBeenNthCalledWith(
    1,
    ["/v1/me/workspaces", "/v1/me/sales-xray-workspaces", "/v1/lead-desk"],
    800,
  );
  // The list gets what is left of the same 800 ms.
  const left = vi.mocked(serverReads).mock.calls[1][1] as number;
  expect(left).toBeGreaterThan(0);
  expect(left).toBeLessThanOrEqual(800);
});
it("reads the sides' numbers beside the list, so the server can draw the rows", async () => {
  const sides = {
    inbound: { leads: 12, new: 6, to_call: 12, follow_ups: 6 },
    cold: { imported: 3, unworked: 1, attempted: 2 },
  };
  const list = "/v1/lead-desk/leads?scope=team&side=inbound&view=to_call";
  const answer = (body: unknown, status = 200) =>
    vi
      .mocked(serverReads)
      .mockReset()
      .mockResolvedValueOnce(reads())
      .mockResolvedValueOnce({
        [list]: { status: 200, body: page },
        "/v1/lead-desk/sides?scope=team": { status, body },
      });
  answer(sides);
  expect(await load()).toMatchObject({
    firstPage: { scope: "team", page },
    sides: { scope: "team", numbers: sides },
  });
  // One read for both, in what is left of the same budget.
  expect(vi.mocked(serverReads).mock.calls[1][0]).toEqual([
    list,
    "/v1/lead-desk/sides?scope=team",
  ]);
  // Bell lines are the browser's to raise with the rows: then the browser
  // reads the numbers itself, as before. So too for a failed or odd answer.
  for (const [body, status] of [
    [{ ...sides, bell_lines: [{ id: "fictional-line" }] }, 200],
    [sides, 500],
    [{ inbound: sides.inbound }, 200],
    [{ ...sides, cold: { ...sides.cold, imported: "3" } }, 200],
  ] as const) {
    answer(body, status);
    expect(await load()).toMatchObject({
      firstPage: { scope: "team", page },
      sides: null,
    });
  }
});
it("reads the side and view this person's Leads opens on, where the browser says them", async () => {
  const said = (person: string, side: ListSide, view: WorkView) =>
    (cookie = `other=1; ${OPENING_COOKIE}=${withOpening("", person, { side, view })}`);
  const answered = (path: string) =>
    vi
      .mocked(serverReads)
      .mockReset()
      .mockResolvedValueOnce(reads())
      .mockResolvedValueOnce({ [path]: { status: 200, body: page } });
  const me = "fictional-person:fictional-workspace";
  const cold = "/v1/lead-desk/leads?scope=team&side=cold&view=interested";
  said(me, "cold", "interested");
  answered(cold);
  const seed = await load();
  expect(seed).toMatchObject({
    kept: { side: "cold", view: "interested" },
    firstPage: { ask: { side: "cold", view: "interested" }, page },
  });
  const ask = { scope: "team", stage: "all", query: "" };
  expect(
    firstPageFor(seed, identity, {
      ...ask,
      more: { side: "cold", view: "interested" },
    }),
  ).toEqual(page);
  // Never for the opening list, or any other.
  expect(
    firstPageFor(seed, identity, {
      ...ask,
      more: { side: "inbound", view: "to_call" },
    }),
  ).toBeNull();
  // Both sides: asked without one, as the browser asks.
  said(me, "all", "to_call");
  answered("/v1/lead-desk/leads?scope=team&view=to_call");
  expect(await load()).toMatchObject({
    kept: { side: "all", view: "to_call" },
    firstPage: { page },
  });
  // An address that names the list is that list, whatever is kept, and says
  // nothing of where their own Leads opens.
  said(me, "cold", "interested");
  answered("/v1/lead-desk/leads?scope=team&side=inbound&view=to_call");
  expect(await load({ side: "inbound" })).toMatchObject({
    kept: { side: "cold", view: "to_call" },
    firstPage: { ask: { side: "inbound", view: "to_call" }, page },
  });
  cookie = "other=1";
  answered("/v1/lead-desk/leads?scope=team&side=inbound&view=to_call");
  expect(await load({ side: "inbound" })).toMatchObject({
    kept: null,
    firstPage: { page },
  });
  // Another person's or company's says nothing here: no guess is drawn.
  for (const other of [
    "other-person:fictional-workspace",
    "fictional-person:other-workspace",
  ]) {
    said(other, "cold", "to_call");
    answered("/v1/lead-desk/leads?scope=team&side=inbound&view=to_call");
    expect(await load()).toMatchObject({ kept: null });
  }
});
it("leaves the list to the browser once the budget is spent", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1000);
  vi.mocked(serverReads)
    .mockReset()
    .mockImplementationOnce(async () => {
      now.mockReturnValue(1800);
      return reads();
    });
  expect(await load()).toMatchObject({
    identity,
    firstPage: null,
    sides: null,
  });
  expect(serverReads).toHaveBeenCalledOnce();
  now.mockRestore();
});
it("falls back before reading query parameters in a static build", async () => {
  vi.mocked(serverApiOrigin).mockReturnValue(null);
  expect(await serverLeads(new Promise(() => {}))).toBeNull();
  expect(serverReads).not.toHaveBeenCalled();
});
it.each<Record<string, string>>([
  { tab: "desk" },
  { tab: "all", who: "mine" },
  { tab: "all", q: "fictional" },
  { tab: "all", stage: "won" },
  { side: "cold" },
  { view: "all" },
  { view: "follow_ups", when: "today" },
])(
  "leaves other views, saved filters and their scope to the normal reader (%j)",
  async (query) => {
    expect(await load(query)).toBeNull();
    expect(serverReads).not.toHaveBeenCalled();
  },
);
it("does not accept data when the selected workspace or desk person differs", async () => {
  const wrongWorkspace = reads();
  wrongWorkspace["/v1/me/workspaces"].body.selected_tenant_id =
    "other-workspace";
  vi.mocked(serverReads).mockReset().mockResolvedValueOnce(wrongWorkspace);
  expect(await load()).toBeNull();
  vi.mocked(serverReads)
    .mockReset()
    .mockResolvedValueOnce({
      ...reads(),
      "/v1/lead-desk": {
        status: 200,
        body: { ...desk, me: { ...desk.me, person_id: "other-person" } },
      },
    });
  expect(await load()).toBeNull();
});
it("keeps the desk when the list times out and rejects a malformed desk", async () => {
  vi.mocked(serverReads)
    .mockReset()
    .mockResolvedValueOnce(reads())
    .mockResolvedValueOnce(null);
  expect(await load()).toMatchObject({ identity, firstPage: null });
  vi.mocked(serverReads)
    .mockReset()
    .mockResolvedValueOnce({
      ...reads(),
      "/v1/lead-desk": { status: 200, body: null },
    });
  expect(await load()).toBeNull();
});
it("uses mine for a seller, leaving team permission to the ordinary API", async () => {
  vi.mocked(serverReads)
    .mockReset()
    .mockResolvedValueOnce({
      ...reads(),
      "/v1/lead-desk": {
        status: 200,
        body: { ...desk, me: { ...desk.me, can_manage: false } },
      },
    })
    .mockResolvedValueOnce({
      "/v1/lead-desk/leads?scope=mine&side=inbound&view=to_call": {
        status: 200,
        body: page,
      },
    });
  expect(await load()).toMatchObject({ firstPage: { scope: "mine", page } });
});
it("uses the team's for a Viewer, who sees the team but changes nothing", async () => {
  vi.mocked(serverReads)
    .mockReset()
    .mockResolvedValueOnce({
      ...reads(),
      "/v1/lead-desk": {
        status: 200,
        body: {
          ...desk,
          me: { ...desk.me, can_manage: false, can_see_team: true },
        },
      },
    })
    .mockResolvedValueOnce({
      "/v1/lead-desk/leads?scope=team&side=inbound&view=to_call": {
        status: 200,
        body: page,
      },
    });
  expect(await load()).toMatchObject({ firstPage: { scope: "team", page } });
});
it("a server page never answers another identity, scope, pipeline or filter", () => {
  const seed = {
    identity,
    desk,
    firstPage: { scope: "team", page },
  } as unknown as ServerLeads;
  const opening = { side: "inbound", view: "to_call" };
  const ask = { scope: "team", stage: "all", query: "", more: opening };
  expect(firstPageFor(seed, identity, ask)).toBe(page);
  expect(firstPageFor(null, undefined, ask)).toBeNull();
  expect(firstPageFor(seed, "other-identity", ask)).toBeNull();
  for (const change of [
    { scope: "mine" },
    { stage: "won" },
    { stage: "new" },
    // Leads opens on Inbound, To Call (Dipak's handoff, 31 Oct 2026).
    { more: { ...opening, side: "cold" } },
    { more: { ...opening, view: "follow_ups" } },
    { more: { ...opening, step: "new" } },
    { more: null },
    { query: "test" },
    { pipeline: "other" },
    { owner: "other" },
    { more: { ...opening, due: "today" } },
  ])
    expect(firstPageFor(seed, identity, { ...ask, ...change })).toBeNull();
});

it("leaves the rows to the browser when there are lists beside Sales", async () => {
  // Which one this person has open here only the browser knows.
  const answer = reads();
  const lists = [
    { key: null, name: "Sales", purpose: "sales", word: "lead", leads: 2 },
    { key: "a", name: "Partners", purpose: "partners", word: "one", leads: 1 },
  ];
  vi.mocked(serverReads)
    .mockReset()
    .mockResolvedValueOnce({
      ...answer,
      "/v1/lead-desk": { status: 200, body: { ...desk, lists } },
    });
  expect(await load()).toMatchObject({
    identity,
    desk: { lists },
    firstPage: null,
    sides: null,
  });
  expect(serverReads).toHaveBeenCalledOnce();
});
