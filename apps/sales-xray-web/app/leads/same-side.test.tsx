// @vitest-environment happy-dom
/**
 * Leads opens on the same side and view each time: whatever the network does,
 * whatever comes in on the other side, and in the server's own page too.
 * Made-up people and numbers only.
 */
import { act } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let query = "";
vi.mock("next/navigation", () => ({
  usePathname: () => "/leads",
  useSearchParams: () => new URLSearchParams(query),
  useRouter: () => ({
    push: () => undefined,
    replace: () => undefined,
    prefetch: () => undefined,
    back: () => undefined,
    refresh: () => undefined,
  }),
}));

import { InitialSessionProvider } from "../initial-session";
import { WorkspaceAccessContext } from "../workspace-access";
import { LeadsRoute } from "./leads-page";
import type { ServerLeads } from "./leads-seed";
import { forgetSideNumbers } from "./side-numbers";
import { announceWorkspaceChange } from "../workspace-change";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// The tests wait in real time, some of them several visits in a row.
vi.setConfig({ testTimeout: 30_000 });

const PERSON = "fictional-person";
const SESSION = "fictional-session";
const HOMES = "fictional-homes";
const CLINIC = "fictional-clinic";

const row = (side: "inbound" | "cold", i: number) => ({
  lead_id: `00000000-0000-4000-8000-0000000${side === "cold" ? 9 : 1}010${i}`,
  revision: 1,
  name: `Fictional ${side} ${i}`,
  side,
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
  owner_name: "Fictional Owner",
  why: "New lead",
  why_kind: "new",
  next_action_at: null,
  created_at: "2026-12-12T06:30:00Z",
  attempts: 0,
  calls: 0,
});
const desk = {
  me: {
    person_id: PERSON,
    name: "Fictional Owner",
    role: "admin",
    can_manage: true,
    can_see_team: true,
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
    unassigned: 0,
  },
  queue: [row("inbound", 1)],
  call_mode: "phone",
  sandbox: false,
  generated_at: "2026-12-12T06:30:00Z",
};
const sidesOf = (inbound: number, cold: number) => ({
  inbound: { leads: inbound, new: inbound, to_call: inbound, follow_ups: 0 },
  cold: { imported: cold, unworked: cold, attempted: 0 },
});
type Sides = ReturnType<typeof sidesOf>;

let host: HTMLDivElement;
let root: Root | null = null;
/** What /sides answers now, and when: null never answers, "fail" is a 500. */
let sides: Sides | "fail" | null;
let hold: Promise<void> | null = null;
let asked: string[] = [];

const listAnswer = (url: string) => {
  const params = new URL(url, "http://example.test").searchParams;
  const side = params.get("side");
  const both = sides && sides !== "fail" ? sides : sidesOf(24, 7500);
  const total =
    side === "inbound"
      ? both.inbound.leads
      : side === "cold"
        ? both.cold.imported
        : both.inbound.leads + both.cold.imported;
  return {
    leads: [
      ...(side === "cold" ? [] : [row("inbound", 1)]),
      ...(side === "inbound" ? [] : [row("cold", 1), row("cold", 2)]),
    ],
    total,
    next_offset: null,
    view_counts: { to_call: total, follow_ups: 0, interested: 0, all: total },
  };
};

beforeEach(() => {
  query = "";
  asked = [];
  hold = null;
  sides = sidesOf(24, 7500);
  forgetSideNumbers();
  window.history.replaceState(null, "", "/leads");
  window.localStorage.clear();
  for (const pair of document.cookie.split("; "))
    document.cookie = `${pair.split("=")[0]}=; Max-Age=0; Path=/`;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      asked.push(url);
      if (url.includes("/v1/lead-desk/sides")) {
        if (sides === null) return new Promise<Response>(() => undefined);
        if (hold) await hold;
        return sides === "fail"
          ? Response.json({ detail: "no" }, { status: 500 })
          : Response.json(sides);
      }
      if (url.includes("/v1/lead-desk/leads?"))
        return Response.json(listAnswer(url));
      if (/\/v1\/lead-desk(\?|$)/.test(url)) return Response.json(desk);
      return Response.json({ detail: "none" }, { status: 404 });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(async () => {
  await leave();
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const page = (initial: ServerLeads | null = null, tenant = HOMES) => (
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
        workspaces: [HOMES, CLINIC].map(
          (id) =>
            ({
              tenant_id: id,
              kind: "organisation",
              name: `Made up ${id}`,
              role: "admin",
              sales_xray_enabled: true,
            }) as never,
        ),
        retry: () => {},
      }}
    >
      <LeadsRoute initial={initial} />
    </WorkspaceAccessContext.Provider>
  </InitialSessionProvider>
);
const wait = (ms = 60) =>
  act(() => new Promise<void>((done) => setTimeout(done, ms)));
async function leave() {
  if (root) await act(async () => root!.unmount());
  root = null;
}
/** Leads from its tab, as a new visit; the device keeps what it kept. */
async function visit(tenant = HOMES, address = "") {
  await leave();
  forgetSideNumbers(false);
  query = address;
  window.history.replaceState(
    null,
    "",
    address ? `/leads?${address}` : "/leads",
  );
  asked = [];
  root = createRoot(host);
  await act(async () => root!.render(page(null, tenant)));
  await wait();
}
/** The router hears of the address the page wrote. */
async function follow(tenant = HOMES) {
  query = window.location.search.slice(1);
  await act(async () => root!.render(page(null, tenant)));
  await wait();
}

const names = () => {
  const text = host.textContent ?? "";
  return {
    inbound: text.includes("Fictional inbound"),
    cold: text.includes("Fictional cold"),
  };
};
const INBOUND = { inbound: true, cold: false };
const COLD = { inbound: false, cold: true };
const NONE = { inbound: false, cold: false };
const option = (side: string) =>
  host.querySelector<HTMLButtonElement>(`[role="radio"][data-side="${side}"]`);
const pick = async (side: string) => {
  await act(async () => option(side)!.click());
  await follow();
};
const slowly = () => {
  let answer: () => void = () => undefined;
  hold = new Promise((done) => (answer = done));
  return async () => {
    answer();
    await wait();
  };
};

it("draws no side until it is known, however slow the numbers are, and then the right one", async () => {
  const answer = slowly();
  await visit();
  await wait(1200);
  expect(names()).toEqual(NONE);
  await answer();
  expect(names()).toEqual(COLD);
});

it("opens the same side on a fast network and on a slow one", async () => {
  await visit();
  expect(names()).toEqual(COLD);
  const answer = slowly();
  window.localStorage.removeItem(
    Object.keys(window.localStorage).find((key) =>
      key.startsWith("sx:leads-sides:"),
    ) ?? "",
  );
  await visit();
  await wait(1000);
  expect(names()).toEqual(COLD);
  await answer();
  expect(names()).toEqual(COLD);
});

it("stays when the first Inbound leads come to a company that lives from Cold", async () => {
  sides = sidesOf(0, 7500);
  await visit();
  expect(names()).toEqual(COLD);
  for (const inbound of [1, 24, 900]) {
    sides = sidesOf(inbound, 7500);
    // Old numbers first, then the fresh ones: neither moves the page.
    await visit();
    expect(names()).toEqual(COLD);
  }
  // Another device of a person who never picked, on the same day.
  sides = sidesOf(24, 7500);
  window.localStorage.clear();
  forgetSideNumbers();
  await visit();
  expect(names()).toEqual(COLD);
});

it("opens Inbound where there is Inbound work, and stays there after a big file", async () => {
  sides = sidesOf(40, 300);
  await visit();
  expect(names()).toEqual(INBOUND);
  sides = sidesOf(40, 3000);
  await visit();
  expect(names()).toEqual(INBOUND);
});

it("old numbers on this device do not draw one side and then the other", async () => {
  sides = sidesOf(0, 7500);
  await visit();
  sides = sidesOf(24, 7500);
  const answer = slowly();
  await visit();
  const first = names();
  await answer();
  expect(names()).toEqual(first);
  expect(first).toEqual(COLD);
});

it.each([
  ["inbound", INBOUND],
  ["all", { inbound: true, cold: true }],
  ["cold", COLD],
])("remembers the side picked last: %s", async (side, shown) => {
  sides = sidesOf(40, 300);
  await visit();
  await pick(side === "cold" ? "inbound" : "cold");
  await pick(side);
  for (const now of [sidesOf(1, 7500), sidesOf(900, 3), null]) {
    sides = now;
    await visit();
    await wait(900);
    expect(option(side)?.getAttribute("aria-checked")).toBe("true");
    expect(names()).toEqual(shown);
  }
});

it("a link shows the side it names and changes nothing that is remembered", async () => {
  await visit();
  expect(names()).toEqual(COLD);
  await visit(HOMES, "side=inbound&view=to_call&step=new");
  expect(names()).toEqual(INBOUND);
  // A second look at the same link, after a change of its own address.
  await follow();
  expect(names()).toEqual(INBOUND);
  await visit();
  expect(names()).toEqual(COLD);
});

it("marks a link's list, so the Leads tab opens the person's own again", async () => {
  await visit(HOMES, "side=inbound&due=late");
  expect(host.querySelector("[data-tab-visit]")).not.toBeNull();
  await visit();
  expect(host.querySelector("[data-tab-visit]")).toBeNull();
});

it("shows both sides where the numbers cannot be read, and keeps no guess", async () => {
  sides = "fail";
  await visit();
  expect(names()).toEqual({ inbound: true, cold: true });
  sides = sidesOf(24, 7500);
  await visit();
  expect(names()).toEqual(COLD);
});

it("a company switched in place opens its own list, not the last company's", async () => {
  sides = sidesOf(40, 300);
  await visit(CLINIC);
  expect(names()).toEqual(INBOUND);
  await visit(HOMES);
  await pick("cold");
  const tab = [...host.querySelectorAll<HTMLElement>("button, a")].find(
    (item) => /^Interested/.test(item.textContent?.trim() ?? ""),
  );
  await act(async () => tab!.click());
  await follow();
  expect(names()).toEqual(COLD);
  asked = [];
  await act(async () => root!.render(page(null, CLINIC)));
  await wait();
  await follow(CLINIC);
  expect(names()).toEqual(INBOUND);
  expect(window.location.search).toBe("");
  expect(asked.filter((url) => url.includes("view=interested"))).toEqual([]);
  // And back: the first company's own list is as it was.
  await act(async () => root!.render(page(null, HOMES)));
  await wait();
  await follow();
  expect(names()).toEqual(COLD);
  expect(new URLSearchParams(window.location.search).get("view")).toBe(
    "interested",
  );
});

it("a tab picked in a link's list keeps the view, never the link's side", async () => {
  await visit();
  await visit(HOMES, "side=inbound&due=late");
  const tab = [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (item) => /^Interested/.test(item.textContent?.trim() ?? ""),
  );
  await act(async () => tab!.click());
  await follow();
  expect(names()).toEqual(INBOUND);
  // The Leads tab opens their own again, now and at the next start.
  expect(host.querySelector("[data-tab-visit]")).not.toBeNull();
  await visit();
  await follow();
  expect(names()).toEqual(COLD);
  expect(window.location.search).toBe("?view=interested");
  // Their own pick of that side, in a link's list, is kept.
  await visit(HOMES, "side=all&due=late");
  await pick("inbound");
  await visit();
  expect(names()).toEqual(INBOUND);
});

it("decides nothing by a link while the numbers are slow", async () => {
  const answer = slowly();
  await visit(HOMES, "side=inbound&due=late");
  await wait(1000);
  await answer();
  query = "";
  window.history.replaceState(null, "", "/leads");
  await follow();
  expect(names()).toEqual(COLD);
});

it("opened anew by a switch, reads nothing from the last company's address", async () => {
  sides = sidesOf(40, 300);
  await visit(HOMES, "side=cold&view=interested");
  await act(async () => announceWorkspaceChange("arrived"));
  await visit(CLINIC, "side=cold&view=interested");
  await follow(CLINIC);
  expect(names()).toEqual(INBOUND);
  expect(window.location.search).toBe("");
  // The same words from a link later on are that link's list.
  await visit(CLINIC, "side=cold&view=interested");
  expect(names()).toEqual(COLD);
});

const seed = (extra: Partial<ServerLeads> = {}): ServerLeads =>
  ({
    identity: JSON.stringify([PERSON, SESSION, HOMES]),
    desk,
    firstPage: {
      scope: "team",
      page: {
        ...listAnswer("/v1/lead-desk/leads?side=inbound&view=to_call"),
      },
    },
    sides: { scope: "team", numbers: sidesOf(24, 7500) },
    ...extra,
  }) as unknown as ServerLeads;

it("the server's page draws no side it cannot know", async () => {
  const html = renderToString(page(seed()));
  expect(html).not.toContain("Fictional inbound");
  host.innerHTML = html;
  await act(async () => {
    root = hydrateRoot(host, page(seed()));
  });
  await wait();
  expect(names()).toEqual(COLD);
});

it("the server draws the remembered side's rows, and the browser keeps them", async () => {
  const kept = seed({
    kept: { side: "cold", view: "to_call" },
    firstPage: {
      scope: "team",
      ask: { side: "cold", view: "to_call" },
      page: listAnswer("/v1/lead-desk/leads?side=cold&view=to_call"),
    },
  } as unknown as Partial<ServerLeads>);
  await visit();
  await leave();
  const html = renderToString(page(kept));
  expect(html).toContain("Fictional cold");
  expect(html).not.toContain("Fictional inbound");
  host.innerHTML = html;
  const shown = host.querySelector("[data-lead-row]");
  const errors: unknown[] = [];
  await act(async () => {
    root = hydrateRoot(host, page(kept), {
      onRecoverableError: (error) => errors.push(error),
    });
  });
  expect(errors).toEqual([]);
  expect(host.querySelector("[data-lead-row]")).toBe(shown);
});

it("a first visit by an Inbound link, drawn by the server, is not remembered", async () => {
  const linked = seed({
    kept: null,
  });
  query = "side=inbound";
  window.history.replaceState(null, "", "/leads?side=inbound");
  const html = renderToString(page(linked));
  expect(html).toContain("Fictional inbound");
  host.innerHTML = html;
  await act(async () => {
    root = hydrateRoot(host, page(linked));
  });
  await wait();
  expect(names()).toEqual(INBOUND);
  // The numbers still decide what their own Leads opens on.
  await visit();
  expect(names()).toEqual(COLD);
});

it("says how many leads each side has, short on screen and exact aloud", async () => {
  sides = sidesOf(24, 7512);
  await visit();
  const seen = (side: string) =>
    option(side)?.querySelector("[aria-hidden]:not(svg)")?.textContent;
  expect(["all", "inbound", "cold"].map(seen)).toEqual(["7.5K", "24", "7.5K"]);
  expect(option("cold")?.textContent).toContain("7,512 leads");
  expect(option("all")?.textContent).toContain("7,536 leads");
  expect(option("inbound")?.textContent).toContain("24 leads");
  // The chosen side's number is its All Leads tab's.
  const all = [...host.querySelectorAll('[role="tab"]')].find((item) =>
    /^All Leads/i.test(item.textContent?.trim() ?? ""),
  );
  expect(all?.textContent).toContain("7.5K");
});
