// @vitest-environment happy-dom
/**
 * A link to a lead (/leads#lead=<id>) opens that lead, once per link: on a
 * fresh page, where Leads is there from before, and where another lead is open.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { act, Activity, useInsertionEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  usePathname: () => "/leads",
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({
    push,
    replace: () => undefined,
    prefetch: () => undefined,
    back: () => undefined,
    refresh: () => undefined,
  }),
}));
vi.mock("../shell/app-router", () => ({ useAppRouter: () => ({ push }) }));

import { InitialSessionProvider } from "../initial-session";
import { leaveTo } from "../shell/leave-to";
import { SCREEN_GOING_EVENT } from "../shell/screen-transition";
import { resetBackCloseForTests } from "../ui/back-close";
import { WorkspaceAccessContext } from "../workspace-access";
import { HANDED_FOR_MS, handOverLead, takeHandedLead } from "./lead-handoff";
import { handOverLink, linkWords } from "./lead-link";
import { setAheadScope } from "./leads-client";
import { LeadsRoute } from "./leads-page";
import type { ServerLeads } from "./leads-seed";
import { useLeadLink } from "./use-lead-link";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const PERSON = "fictional-person";
const SESSION = "fictional-session";
const TENANT = "fictional-workspace";
const ONE = "00000000-0000-4000-8000-000000000201";
const TWO = "00000000-0000-4000-8000-000000000202";
const seed = {
  identity: JSON.stringify([PERSON, SESSION, TENANT]),
  desk: {
    me: {
      person_id: PERSON,
      name: "Fictional Manager",
      role: "owner",
      can_manage: true,
    },
    numbers: {
      calls: 0,
      connected: 0,
      talk_seconds: 0,
      follow_ups_done: 0,
      new_assigned: 0,
    },
    counts: {
      open: 0,
      new: 0,
      follow_up_due: 0,
      not_connected: 0,
      later_today: 0,
      unassigned: 0,
    },
    queue: [],
    call_mode: "phone",
    sandbox: false,
    generated_at: "2026-12-12T06:30:00Z",
  },
  firstPage: {
    scope: "team",
    page: { leads: [], total: 0, next_offset: null },
  },
  sides: {
    scope: "team",
    numbers: {
      inbound: { leads: 2, new: 2, to_call: 2, follow_ups: 0 },
      cold: { imported: 0, unworked: 0, attempted: 0 },
    },
  },
} as unknown as ServerLeads;

let host: HTMLDivElement;
let root: Root;
let asked: string[] = [];
/** The leads read since the last look, by the end of their numbers. */
const opened = () => {
  const ids = asked.flatMap(
    (path) => /\/leads\/[0-9a-f-]{33}([0-9a-f]{3})$/.exec(path)?.[1] ?? [],
  );
  asked = [];
  return [...new Set(ids)];
};

beforeEach(() => {
  push.mockReset();
  asked = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      asked.push(new URL(String(input), "https://app.example.test").pathname);
      return new Promise<Response>(() => undefined);
    }),
  );
  window.history.replaceState(null, "", "/leads");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  await act(() => new Promise((done) => setTimeout(done, 5)));
  host.remove();
  takeHandedLead();
  resetBackCloseForTests();
  setAheadScope(null);
  vi.unstubAllGlobals();
});

/** The router writes the address as the new page comes on screen. */
function Address({ next }: { next: string | null }) {
  useInsertionEffect(() => {
    if (next) window.history.pushState(null, "", next);
  }, [next]);
  return null;
}

const wait = (ms: number) =>
  act(() => new Promise((done) => setTimeout(done, ms)));
/** A lead's outline is painted first; the lead then takes its place. */
const settle = async () => {
  await wait(60);
  for (
    let tries = 0;
    tries < 40 &&
    document.querySelector('[data-sx-feature="leads_lead_coming_close"]');
    tries += 1
  )
    await wait(25);
};
const show = async (address: string | null = null, there = true) => {
  await act(async () =>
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
            context: {
              personId: PERSON,
              sessionId: SESSION,
              tenantId: TENANT,
            },
            workspaces: [
              {
                tenant_id: TENANT,
                kind: "organisation",
                name: "Fictional Homes",
                role: "owner",
                sales_xray_enabled: true,
              } as never,
            ],
            retry: () => {},
          }}
        >
          <Address next={address} />
          <Activity mode={there ? "visible" : "hidden"}>
            <LeadsRoute initial={seed} />
          </Activity>
        </WorkspaceAccessContext.Provider>
      </InitialSessionProvider>,
    ),
  );
  await settle();
};
const leave = async () => {
  await act(async () => root.render(null));
  await settle();
  window.history.pushState(null, "", "/chats");
};
const router = { push };

it("opens the lead of an address the router writes as Leads comes on screen", async () => {
  // Leads reads its lead sheet's code first.
  await import("./lead-sheet");
  window.history.replaceState(null, "", "/chats");
  await show(`/leads#lead=${TWO}`);
  expect(opened()).toEqual(["202"]);
  expect(window.location.hash).toBe("");
  await leave();
  await show(`/leads#lead=${ONE}`);
  expect(opened()).toEqual(["201"]);
  await leave();
  // Leads by its own tab: no lead of an earlier link.
  await show("/leads");
  expect(opened()).toEqual([]);
});

it("opens the lead that was asked for where the address still names an older one", async () => {
  await import("./lead-sheet");
  window.history.replaceState(null, "", "/chats");
  await show(`/leads#lead=${ONE}#lead=${TWO}`);
  expect(opened()).toEqual(["202"]);
  expect(window.location.hash).toBe("");
  await leave();
  // Handed over from another page, by a notice and by a lead's own link: the
  // plain address comes with the lead this page was first opened with.
  setAheadScope("notice");
  leaveTo(`/leads#lead=${TWO}`, router);
  await show(`/leads#lead=${ONE}`);
  expect(opened()).toEqual(["202"]);
  expect(window.location.hash).toBe("");
  await leave();
  setAheadScope("link");
  handOverLead(TWO);
  await show(`/leads?again=1#lead=${ONE}`);
  expect(opened()).toEqual(["202"]);
  expect(window.location.hash).toBe("");
});

it("opens a notice's lead where Leads is on screen, also over another lead, and again when tapped again", async () => {
  await show();
  expect(opened()).toEqual([]);
  await act(async () => leaveTo(`/leads#lead=${ONE}`, router));
  await settle();
  expect(opened()).toEqual(["201"]);
  await act(async () => leaveTo(`/leads#lead=${TWO}`, router));
  await settle();
  expect(opened()).toEqual(["202"]);
  await act(async () => leaveTo(`/leads#lead=${ONE}`, router));
  await settle();
  expect(opened()).toEqual(["201"]);
  // Leads stays where it is, with its list and filters.
  expect(push).not.toHaveBeenCalled();
});

it("opens the lead on the Leads that stayed from before, and the same one again once it is closed", async () => {
  await show();
  for (const id of [TWO, ONE, ONE]) {
    // Another tab is on screen: Leads is kept, out of the page.
    await show("/chats", false);
    leaveTo(`/leads#lead=${id}`, router);
    await show("/leads");
    expect(opened()).toEqual([id.slice(-3)]);
    // Back closes the lead.
    await act(async () => {
      window.history.replaceState({}, "", "/leads");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await settle();
    expect(opened()).toEqual([]);
  }
  // By its own tab it comes back as it was left: with no lead over it.
  await show("/chats", false);
  await show("/leads");
  expect(opened()).toEqual([]);
});

it("hands a notice's lead over from another page, once", async () => {
  window.history.replaceState(null, "", "/dashboard");
  leaveTo(`/leads#lead=${TWO}&call=1`, router);
  expect(push).toHaveBeenLastCalledWith("/leads");
  await show("/leads");
  expect(opened()).toEqual(["202"]);
  await leave();
  await show("/leads");
  expect(opened()).toEqual([]);
  // Any other address goes as it is.
  leaveTo("/leads/alerts", router);
  expect(push).toHaveBeenLastCalledWith("/leads/alerts");
  leaveTo("/leads#add=lead", router);
  expect(push).toHaveBeenLastCalledWith("/leads#add=lead");
});

it("forgets a notice's lead when its page never came: after another page, and after a while", () => {
  window.history.replaceState(null, "", "/dashboard");
  const going = (to: string) =>
    window.dispatchEvent(
      new CustomEvent(SCREEN_GOING_EVENT, { detail: { to, move: null } }),
    );
  const link = `/leads#lead=${ONE}`;
  handOverLink(link);
  going("/leads");
  expect(linkWords()).toContain(`#lead=${ONE}`);
  going("/chats");
  expect(linkWords()).toBe("");

  handOverLink(link);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now");
  clock.mockReturnValue(now + HANDED_FOR_MS - 1_000);
  expect(linkWords()).not.toBe("");
  clock.mockReturnValue(now + HANDED_FOR_MS + 1_000);
  expect(linkWords()).toBe("");
  clock.mockRestore();
});

it("opens the phone app's push over an open lead, and the same push twice", async () => {
  await show();
  const arrive = async (id: string) => {
    window.history.replaceState(null, "", `/leads#lead=${id}`);
    await act(async () => window.dispatchEvent(new Event("hashchange")));
    await settle();
    return opened();
  };
  expect(await arrive(ONE)).toEqual(["201"]);
  expect(await arrive(TWO)).toEqual(["202"]);
  expect(window.location.hash).toBe("");
  // Its first read is still on its way and would be taken: forgotten, so that
  // the second opening shows.
  setAheadScope("again");
  expect(await arrive(ONE)).toEqual(["201"]);
});

it("gives a link its lead's address, and hands the lead over on a plain tap", async () => {
  function Row() {
    const leadLink = useLeadLink();
    return <a aria-label="Call Asha" {...leadLink(ONE, true)} />;
  }
  window.history.replaceState(null, "", "/chats");
  await act(async () => root.render(<Row />));
  const link = host.querySelector("a")!;
  expect(link.getAttribute("href")).toBe(`/leads#lead=${ONE}&call=1`);
  const tap = (init: MouseEventInit = {}) => {
    const event = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      ...init,
    });
    // The page itself stays: only what the link does is looked at.
    window.addEventListener("click", (late) => late.preventDefault(), {
      once: true,
    });
    link.dispatchEvent(event);
  };
  tap({ metaKey: true });
  expect(push).not.toHaveBeenCalled();
  expect(takeHandedLead()).toBeNull();
  tap();
  expect(push).toHaveBeenCalledWith("/leads");
  expect(takeHandedLead()).toMatchObject({
    leadId: ONE,
    call: true,
    back: true,
    from: "/chats",
  });
});

it("links to a lead by its number only through the shared link", () => {
  const app = join(__dirname, "..");
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory())
        return name === "review-fixture" ? [] : files(path);
      return /\.tsx?$/.test(name) && !/\.(test|dev)\.tsx?$/.test(name)
        ? [path]
        : [];
    });
  const direct = files(app).filter((path) =>
    /[`"'{]\/leads\/?#lead=/.test(
      readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, ""),
    ),
  );
  expect(
    direct.map((path) => relative(app, path).split(sep).join("/")),
  ).toEqual(["leads/use-lead-link.ts"]);
});
