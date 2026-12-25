// @vitest-environment happy-dom
/**
 * The head of Leads: a view inside it (Tasks, My work) says its name with Back
 * and the settings in the phone's top bar, once; and a computer's list has the
 * settings menu (export, share out, outreach) beside Add.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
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
import { resetStepsForTests, STEP_KEY } from "../shell/step-back";
import { OVERLAY_DEPTH_KEY } from "../ui/back-close";
import { WorkspaceAccessContext } from "../workspace-access";
import { LeadsRoute } from "./leads-page";
import type { ServerLeads } from "./leads-seed";
import { forgetSideNumbers } from "./side-numbers";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const PERSON = "fictional-person";
const SESSION = "fictional-session";
const TENANT = "fictional-workspace";
const row = (i: number) => ({
  lead_id: `00000000-0000-4000-8000-00000000010${i}`,
  revision: 1,
  name: `Fictional prospect ${i}`,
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
});
const seed = {
  identity: JSON.stringify([PERSON, SESSION, TENANT]),
  desk: {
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
    queue: [row(1), row(2)],
    call_mode: "phone",
    sandbox: false,
    generated_at: "2026-12-12T06:30:00Z",
  },
  firstPage: {
    scope: "mine",
    page: { leads: [row(1), row(2)], total: 2, next_offset: null },
  },
  sides: {
    scope: "mine",
    numbers: {
      inbound: { leads: 2, new: 2, to_call: 2, follow_ups: 0 },
      cold: { imported: 0, unworked: 0, attempted: 0 },
    },
  },
} as unknown as ServerLeads;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  forgetSideNumbers();
  resetStepsForTests();
  window.history.replaceState(null, "", "/leads");
  window.localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => undefined)),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  query = "";
  vi.unstubAllGlobals();
});

const draw = (initial = seed) =>
  act(async () =>
    root.render(
      <InitialSessionProvider
        value={{
          identity: { person_id: PERSON, session_id: SESSION },
          directory: { selected_tenant_id: TENANT },
        }}
      >
        <WorkspaceAccessContext.Provider
          value={{
            status: "ready",
            authenticated: true,
            context: { personId: PERSON, sessionId: SESSION, tenantId: TENANT },
            workspaces: [
              {
                tenant_id: TENANT,
                kind: "organisation",
                name: "Fictional Homes",
                role: "member",
                sales_xray_enabled: true,
              } as never,
            ],
            retry: () => {},
          }}
        >
          <LeadsRoute initial={initial} />
        </WorkspaceAccessContext.Provider>
      </InitialSessionProvider>,
    ),
  );

const barTitle = () => host.querySelector("[data-phone-title]")?.textContent;

it("says a view's name once, in the phone's top bar, whose Back shows the list", async () => {
  query = "tab=work";
  await draw();
  expect(barTitle()).toBe("My work");
  // The settings come along in the bar; the page has no pill of its own.
  expect(
    host.querySelector('[data-phone-head] [aria-label="Leads settings"]'),
  ).not.toBeNull();
  expect(
    [...host.querySelectorAll("button")].filter(
      (button) => button.textContent?.trim() === "Leads",
    ),
  ).toHaveLength(0);
  await act(async () =>
    host.querySelector<HTMLAnchorElement>("[data-phone-back]")!.click(),
  );
  expect(host.querySelectorAll("[data-lead-row]")).toHaveLength(2);
  expect(barTitle()).toBeUndefined();
});

it("keeps Back beside Analytics on a phone, over the page's own tools", async () => {
  query = "tab=numbers";
  await draw();
  expect(barTitle()).toBe("Analytics");
  // Numbers are read here: the list's own buttons stay with the list.
  const tools = [...host.querySelectorAll("header button")].map((button) =>
    button.textContent?.trim(),
  );
  expect(tools).not.toContain("Start calling");
  expect(tools).not.toContain("Add leads");
  expect(host.textContent).not.toMatch(/Taking leads|Not taking leads/);
  await act(async () =>
    host.querySelector<HTMLAnchorElement>("[data-phone-back]")!.click(),
  );
  expect(barTitle()).toBeUndefined();
});

it("shows Back and the name in a computer's bar for a view inside Leads", async () => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media.includes("min-width"),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  query = "tab=work";
  await draw();
  const back = host.querySelector<HTMLAnchorElement>(
    '[data-sx-feature="page_header_back"]',
  );
  expect(back?.textContent).toBe("Back to Leads");
});

it("goes back to the page that opened a view, Home for Home's tasks", async () => {
  const back = vi.spyOn(window.history, "back").mockReturnValue(undefined);
  query = "tab=tasks";
  // A page of the app stands behind this one.
  window.history.replaceState({ [STEP_KEY]: 2 }, "", "/leads?tab=tasks");
  await draw();
  expect(barTitle()).toBe("Tasks");
  await act(async () =>
    host.querySelector<HTMLAnchorElement>("[data-phone-back]")!.click(),
  );
  expect(back).toHaveBeenCalledTimes(1);
  back.mockRestore();
});

/** The open list's name, without its count (a dash while it is counted). */
const openList = () =>
  host
    .querySelector('[role="tablist"] [role="tab"][aria-selected="true"]')
    ?.textContent?.replace(/[\d—]+$/, "")
    .trim();
/** The address changes while Leads is open: a link in the side menu, or Back. */
const goTo = async (next: string, initial = seed, state: unknown = null) => {
  query = next;
  window.history.replaceState(state, "", next ? `/leads?${next}` : "/leads");
  await draw(initial);
};

it("shows the list a link names while Leads is open, and Back's", async () => {
  await draw();
  expect(openList()).toBe("To Call");
  await goTo("view=follow_ups&when=today");
  expect(openList()).toBe("Follow-ups");
  await goTo("tab=all&stage=open");
  expect(openList()).toBe("All Leads");
  // Back, twice.
  await goTo("view=follow_ups&when=today");
  expect(openList()).toBe("Follow-ups");
  await goTo("view=to_call");
  expect(openList()).toBe("To Call");
  // Leads alone, after a link's list, is the person's own again; Tasks is no
  // list and changes nothing.
  await goTo("view=all");
  await goTo("");
  expect(openList()).toBe("To Call");
  await goTo("tab=tasks");
  expect(barTitle()).toBe("Tasks");
  await goTo("");
  expect(openList()).toBe("To Call");
});

/** What Leads opens with next time, for this person here. */
const LAST_VIEW = `sx:leads-last-view:${PERSON}:${TENANT}`;
const lastKept = () => window.localStorage.getItem(LAST_VIEW);
/** A tap on one of the list's own tabs, and the address the page wrote. */
const pickList = async (name: string, initial = seed, over = false) => {
  const tab = [
    ...host.querySelectorAll<HTMLElement>('[role="tablist"] [role="tab"]'),
  ].find((item) => item.textContent?.startsWith(name))!;
  await act(async () => tab.click());
  const state: unknown = over ? window.history.state : null;
  await goTo(window.location.search.slice(1), initial, state);
};

it("goes back to the list they picked themselves after a link's", async () => {
  await draw();
  await pickList("Follow-ups");
  expect(lastKept()).toBe("view=follow_ups");
  await goTo("contact=never&view=to_call");
  expect(openList()).toBe("To Call");
  await goTo("");
  expect(openList()).toBe("Follow-ups");
  // A list picked on the page stays, whatever a link opened before it.
  await goTo("view=to_call");
  await pickList("All Leads");
  await pickList("To Call");
  expect(window.location.search).toBe("");
  expect(openList()).toBe("To Call");
});

it("leaves the list alone when a link only opens a lead or the import", async () => {
  await draw();
  await pickList("Follow-ups");
  const lead = row(1).lead_id;
  for (const once of [`lead=${lead}`, "import=file", "app=1", "nudge=1"]) {
    await goTo(once);
    expect(openList()).toBe("Follow-ups");
    expect(lastKept()).toBe("view=follow_ups");
    await goTo("");
    expect(openList()).toBe("Follow-ups");
  }
});

it("opens on a lead with the person's own list behind it", async () => {
  window.localStorage.setItem(LAST_VIEW, "view=follow_ups");
  query = `lead=${row(1).lead_id}`;
  window.history.replaceState(null, "", `/leads?${query}`);
  await draw();
  expect(openList()).toBe("Follow-ups");
  expect(lastKept()).toBe("view=follow_ups");
});

it.each([
  ["a nudge", "nudge=1"],
  ["a link without a filter", "tab=all"],
])("keeps the person's own list through %s", async (_, words) => {
  window.localStorage.setItem(LAST_VIEW, "view=follow_ups");
  query = words;
  window.history.replaceState(null, "", `/leads?${words}`);
  await draw();
  expect(openList()).toBe("To Call");
  expect(lastKept()).toBe("view=follow_ups");
});

it("shows the person's own list again when Leads is pressed after a nudge", async () => {
  window.localStorage.setItem(LAST_VIEW, "view=follow_ups");
  query = "nudge=1";
  window.history.replaceState(null, "", "/leads?nudge=1");
  await draw();
  await goTo("");
  expect(openList()).toBe("Follow-ups");
});

it("keeps a list picked over a sheet or a lead when it closes", async () => {
  await draw();
  await pickList("All Leads");
  const own = window.history.state as Record<string, unknown>;
  window.history.replaceState({ ...own, [OVERLAY_DEPTH_KEY]: 1 }, "");
  await pickList("Follow-ups", seed, true);
  expect(openList()).toBe("Follow-ups");
  // It closes. Chrome's router reads the entry under it, which still says All
  // Leads, before the page can write the pick there.
  await goTo("view=all", seed, own);
  expect(openList()).toBe("Follow-ups");
  expect(lastKept()).toBe("view=follow_ups");
  window.dispatchEvent(new PopStateEvent("popstate"));
  expect(window.location.search).toBe("?view=follow_ups");
  await goTo("view=follow_ups", seed, own);
  expect(openList()).toBe("Follow-ups");
  // A link to another list is a wish of its own again.
  await goTo("view=all");
  expect(openList()).toBe("All Leads");
});

it("keeps the person's own list for after Tasks", async () => {
  window.localStorage.setItem(LAST_VIEW, "view=follow_ups");
  query = "tab=tasks";
  window.history.replaceState(null, "", "/leads?tab=tasks");
  await draw();
  expect(barTitle()).toBe("Tasks");
  await goTo("");
  expect(openList()).toBe("Follow-ups");
  expect(lastKept()).toBe("view=follow_ups");
});

it("keeps the salesperson while a name is searched", async () => {
  const seller = "00000000-0000-4000-8000-0000000000aa";
  const manager = {
    ...seed,
    desk: {
      ...(seed as unknown as { desk: { me: object } }).desk,
      me: {
        person_id: PERSON,
        name: "Fictional Manager",
        role: "manager",
        can_manage: true,
      },
    },
  } as unknown as ServerLeads;
  await goTo(`who=team&seller=${seller}`, manager);
  await goTo(`who=team&seller=${seller}&q=asha`, manager);
  await goTo(window.location.search.slice(1), manager);
  const written = new URLSearchParams(window.location.search);
  expect(written.get("q")).toBe("asha");
  expect(written.get("seller")).toBe(seller);
  // Typed on the page: half a second later the address says it all.
  const box = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(box, "ravi");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await vi.waitFor(() => {
    const now = new URLSearchParams(window.location.search);
    expect(now.get("q")).toBe("ravi");
    expect(now.get("seller")).toBe(seller);
  });
  await goTo(window.location.search.slice(1), manager);
  expect(new URLSearchParams(window.location.search).get("seller")).toBe(
    seller,
  );
});

it("stays in All Leads when a filter is changed on its old address", async () => {
  const { sides } = seed as unknown as { sides: { numbers: object } };
  const both = {
    ...seed,
    sides: {
      ...sides,
      numbers: {
        ...sides.numbers,
        cold: { imported: 3, unworked: 3, attempted: 0 },
      },
    },
  } as unknown as ServerLeads;
  await goTo("tab=all&stage=open", both);
  expect(openList()).toBe("All Leads");
  const cold = host.querySelector<HTMLElement>('[data-side="cold"]')!;
  await act(async () => cold.click());
  const written = new URLSearchParams(window.location.search);
  expect(written.get("view")).toBe("all");
  expect(written.get("side")).toBe("cold");
  await goTo(written.toString(), both);
  expect(openList()).toBe("All Leads");
});

it("opens export, outreach and notes from the list's own menu", async () => {
  await draw();
  const menu = host.querySelector<HTMLButtonElement>(
    '[data-sx-feature="leads_more_open"]',
  )!;
  expect(menu.getAttribute("aria-label")).toBe("Leads settings");
  await act(async () => menu.click());
  await vi.waitFor(async () => {
    await act(async () => undefined);
    expect(document.body.textContent).toContain("Export leads");
  });
  expect(document.body.textContent).toContain("Outreach");
});

it("shows Home's list without test leads, and All leads with them", async () => {
  const asked = () =>
    vi
      .mocked(fetch)
      .mock.calls.map(([input]) => String(input))
      .filter((path) => path.includes("/leads?"));
  await goTo("tab=all&stage=interested&test=none&side=all");
  expect(asked().at(-1)).toContain("test=none");
  expect(host.textContent).toContain("No test leads");
  await goTo("tab=all&stage=open");
  // Never again for another list (one it has already may not be asked for).
  expect(asked().filter((path) => path.includes("test="))).toHaveLength(1);
  expect(host.textContent).not.toContain("No test leads");
});

it("clears the stage an address named with the other filters", async () => {
  // Growth's "Still new" opens this list; a day picked after it is a second chip.
  const chips = () =>
    [...host.querySelectorAll("button")]
      .map((button) => button.getAttribute("aria-label") ?? "")
      .filter((words) => /^Remove (stage )?filter /.test(words));
  await goTo(
    "tab=all&stage=new&side=inbound&since=2026-12-01&until=2026-12-20",
  );
  expect(chips()).toHaveLength(2);
  expect(chips().join()).toContain("Remove stage filter");
  const clear = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Clear",
  )!;
  await act(async () => clear.click());
  const written = new URLSearchParams(window.location.search);
  expect(written.get("stage")).toBeNull();
  expect(written.get("since")).toBeNull();
  // The tab the leads were on stays.
  expect(written.get("view")).toBe("all");
  await goTo(written.toString());
  expect(chips()).toEqual([]);
  expect(openList()).toBe("All Leads");
});
