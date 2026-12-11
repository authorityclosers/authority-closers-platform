import { beforeEach, expect, it, vi } from "vitest";

// sx-redesign (21 Nov 2026): /organisation reaches Settings on the server.
const state = vi.hoisted(() => ({
  built: true,
  cookies: new Map<string, string>(),
  reads: null as Record<
    string,
    { status: number; body: unknown } | null
  > | null,
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect ${to}`);
  }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => ({ name, value: state.cookies.get(name) }),
  }),
}));
vi.mock("next/navigation", () => ({ redirect: state.redirect }));
vi.mock("../server-reads", () => ({
  serverReadsBuilt: () => state.built,
  serverReads: async () => state.reads,
}));
vi.mock("./organisation-server", () => ({
  serverOrganisation: async () => null,
}));
vi.mock("./org-hub", () => ({ OrganisationHub: () => null }));

import OrganisationPage from "./page";
import { hubQueryTarget } from "../settings/settings-sections";

const open = (query: Record<string, string | string[] | undefined>) =>
  OrganisationPage({ searchParams: Promise.resolve(query) });

beforeEach(() => {
  state.built = true;
  state.cookies.clear();
  state.reads = { "/v1/organisation": { status: 200, body: {} } };
  state.redirect.mockClear();
});

it.each([
  ["a New layout cookie", {}, { "sx-ui-me": "calm" }],
  ["the first New preview", { ui: "calm" }, {}],
  [
    "Auto with a New workspace default",
    { ui: "auto" },
    { "sx-ui": "classic", "sx-ui-ws": "calm" },
  ],
])(
  "lets the browser route the company home from %s",
  async (_label, query, cookies) => {
    for (const [name, value] of Object.entries(cookies))
      if (value !== undefined) state.cookies.set(name, value);
    await expect(open(query)).resolves.toBeTruthy();
    expect(state.redirect).not.toHaveBeenCalled();
  },
);

it.each([
  ["the Classic preview", { ui: "classic" }, { "sx-ui-me": "calm" }],
  ["the global switch", { ui: "calm" }, { "sx-ui-off": "1" }],
])("keeps the Settings redirect under %s", async (_label, query, cookies) => {
  for (const [name, value] of Object.entries(cookies))
    if (value !== undefined) state.cookies.set(name, value);
  await expect(open(query)).rejects.toThrow(
    `redirect /settings?ui=${query.ui}`,
  );
});

it("sends an organisation's /organisation to its Settings section at once, query kept", async () => {
  await expect(open({})).rejects.toThrow("redirect /settings");
  await expect(
    open({ tab: "connections", part: "developers", connected: "meta" }),
  ).rejects.toThrow("redirect /settings/developers?connected=meta");
  await expect(open({ tab: "leads", part: "stages" })).rejects.toThrow(
    "redirect /settings/stages",
  );
});

it("keeps the page for Analytics, a personal workspace and a server without reads", async () => {
  await expect(open({ tab: "analytics" })).resolves.toBeTruthy();
  state.reads = { "/v1/organisation": { status: 404, body: null } };
  await expect(open({})).resolves.toBeTruthy();
  state.reads = null;
  await expect(open({})).resolves.toBeTruthy();
  state.built = false;
  state.reads = { "/v1/organisation": { status: 200, body: {} } };
  await expect(open({})).resolves.toBeTruthy();
  expect(state.redirect).not.toHaveBeenCalled();
});

it("works out the Settings address from the hub's query", () => {
  expect(hubQueryTarget(new URLSearchParams("tab=team&x=1"))).toBe(
    "/settings/team?x=1",
  );
  expect(hubQueryTarget(new URLSearchParams("tab=analytics"))).toBeNull();
  expect(hubQueryTarget(new URLSearchParams("tab=nonsense"))).toBe("/settings");
});
