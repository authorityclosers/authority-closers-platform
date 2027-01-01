// @vitest-environment happy-dom
/** Leads with lists beside Sales: the switch, what it remembers, what a link
 *  opens, and a company with only sales as it always was. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const address = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/leads",
  useSearchParams: () => new URLSearchParams(address.search),
  useRouter: () => ({
    push: () => undefined,
    replace: () => undefined,
    prefetch: () => undefined,
    back: () => undefined,
    refresh: () => undefined,
  }),
}));

import { InitialSessionProvider } from "../../initial-session";
import { WorkspaceAccessContext } from "../../workspace-access";
import { LeadsRoute } from "../leads-page";
import { forgetSideNumbers } from "../side-numbers";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const PERSON = "fictional-person";
const SESSION = "fictional-session";
const LISTS = [
  { key: null, name: "Sales", purpose: "sales", word: "lead", leads: 2 },
  {
    key: "creators",
    name: "Partners",
    purpose: "partners",
    word: "creator",
    leads: 1,
    waiting: 1,
  },
];
const row = (name: string, extra: object = {}) => ({
  lead_id: `00000000-0000-4000-8000-${String(name.length).padStart(12, "0")}`,
  revision: 1,
  name,
  company: null,
  city: null,
  language: null,
  interest: null,
  phone_last4: "0000",
  stage: "new",
  stage_label: "New",
  source: "manual",
  source_label: "Added by hand",
  owner_person_id: PERSON,
  owner_name: "Fictional Seller",
  why: "New lead",
  why_kind: "new",
  next_action_at: null,
  created_at: "2026-12-12T06:30:00Z",
  attempts: 0,
  calls: 0,
  ...extra,
});
let lists: typeof LISTS | undefined;
let asked: string[];
const desk = () => ({
  me: {
    person_id: PERSON,
    name: "Fictional Seller",
    role: "member",
    can_manage: false,
  },
  numbers: {
    calls: 0,
    connected: 0,
    talk_seconds: 0,
    follow_ups_done: 0,
    new_assigned: 0,
  },
  counts: {
    open: 2,
    new: 2,
    follow_up_due: 0,
    not_connected: 0,
    later_today: 0,
    unassigned: null,
  },
  queue: [row("Sample Buyer")],
  call_mode: "phone",
  sandbox: false,
  generated_at: "2026-12-12T06:30:00Z",
  ...(lists ? { lists } : {}),
});
function answer(url: string): unknown {
  const [path, query = ""] = url.split("?");
  const pipeline = new URLSearchParams(query).get("pipeline");
  if (path === "/v1/lead-desk") return desk();
  if (path === "/v1/lead-desk/sides")
    return {
      inbound: { leads: 2, new: 2, to_call: 2, follow_ups: 0 },
      cold: { imported: 0, unworked: 0, attempted: 0 },
      ...(lists ? { lists } : {}),
    };
  if (path === "/v1/lead-desk/leads")
    return {
      leads: [
        pipeline === "creators"
          ? row("Fictional Creator", { stage_label: "To contact" })
          : row("Sample Buyer"),
      ],
      total: 1,
      next_offset: null,
      stage_counts: { new: 1 },
      view_counts: { to_call: 1, follow_ups: 0, interested: 0, all: 1 },
    };
  return null;
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  forgetSideNumbers();
  window.localStorage.clear();
  window.sessionStorage.clear();
  lists = LISTS;
  asked = [];
  address.search = "";
  window.history.replaceState(null, "", "/leads");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      asked.push(url);
      const body = answer(url);
      return body === null
        ? Response.json({ detail: "Sample data only." }, { status: 404 })
        : Response.json(body);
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

const page = (tenant: string) => (
  <InitialSessionProvider
    value={{
      identity: { person_id: PERSON, session_id: SESSION },
      directory: { selected_tenant_id: tenant },
    }}
  >
    <WorkspaceAccessContext.Provider
      value={{
        status: "ready",
        authenticated: true,
        context: { personId: PERSON, sessionId: SESSION, tenantId: tenant },
        workspaces: [
          {
            tenant_id: tenant,
            kind: "organisation",
            name: "Fictional Homes",
            role: "member",
            sales_xray_enabled: true,
          } as never,
        ],
        retry: () => {},
      }}
    >
      <LeadsRoute key={tenant} initial={null} />
    </WorkspaceAccessContext.Provider>
  </InitialSessionProvider>
);
const settle = async () => {
  for (let i = 0; i < 6; i += 1)
    await act(async () => {
      await new Promise((done) => setTimeout(done, 5));
    });
};
const open = async (tenant = "company-one", search = "") => {
  address.search = search;
  window.history.replaceState(null, "", `/leads${search ? `?${search}` : ""}`);
  await act(async () => root.render(page(tenant)));
  await settle();
};
const again = async (tenant?: string, search?: string) => {
  await act(async () => root.unmount());
  forgetSideNumbers();
  root = createRoot(host);
  asked = [];
  await open(tenant, search);
};
const choices = () => [
  ...host.querySelectorAll<HTMLElement>('[aria-label="List"] [role="radio"]'),
];
const chosen = () =>
  choices().find((item) => item.getAttribute("aria-checked") === "true")
    ?.textContent;
const tap = async (name: string) => {
  const item = choices().find((one) => one.textContent?.startsWith(name));
  expect(item, name).toBeDefined();
  await act(async () => item!.click());
  await settle();
};
const sides = () => host.querySelector('[data-sx-value="inbound"]');

it("a company with only sales never sees the switch, and asks as it always did", async () => {
  lists = undefined;
  await open();
  expect(choices()).toEqual([]);
  expect(host.textContent).toContain("Sample Buyer");
  expect(asked.filter((url) => url.includes("pipeline="))).toEqual([]);
  expect(host.textContent).not.toMatch(/Partners|To contact today/);
});

it("opens on Sales; one tap opens another list in its own words", async () => {
  await open();
  expect(choices().map((item) => item.textContent)).toEqual([
    "Sales2",
    "Partners",
  ]);
  expect(host.textContent).toContain("Sample Buyer");
  await tap("Partners");
  expect(chosen()).toBe("Partners1");
  expect(host.textContent).toContain("Fictional Creator");
  expect(host.textContent).not.toContain("Sample Buyer");
  expect(host.textContent).toContain("To contact today");
  expect(host.textContent).toContain("Add creator");
  // No sides, no interest and no money where nobody is sold to.
  expect(sides()).toBeNull();
  expect(host.textContent).not.toMatch(/Interested|₹|To Call/);
  const list = asked.filter(
    (url) =>
      url.startsWith("/v1/lead-desk/leads?") && url.includes("pipeline="),
  );
  expect(list.length).toBeGreaterThan(0);
  expect(list.every((url) => url.includes("pipeline=creators"))).toBe(true);
  await tap("Sales");
  expect(host.textContent).toContain("Sample Buyer");
});

it("remembers the list for this person in this company only", async () => {
  await open("company-one");
  await tap("Partners");
  await again("company-one");
  expect(chosen()).toBe("Partners1");
  await again("company-two");
  expect(chosen()).toBe("Sales2");
  await again("company-one");
  expect(chosen()).toBe("Partners1");
});

it("a link opens its list and changes nothing that was remembered", async () => {
  await open("company-one", "pipeline=creators");
  expect(chosen()).toBe("Partners1");
  await again("company-one");
  expect(chosen()).toBe("Sales2");
});

it("a remembered list that is closed to them now opens Sales", async () => {
  await open();
  await tap("Partners");
  lists = undefined;
  await again();
  expect(choices()).toEqual([]);
  expect(host.textContent).toContain("Sample Buyer");
});
