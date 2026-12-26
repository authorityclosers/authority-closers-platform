import { readFileSync } from "node:fs";
import { join } from "node:path";

import { LayoutRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  act,
  StrictMode,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { createRoot, hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

import ScreenError from "../error";
import { LeadPageFrame } from "../leads/lead-page-frame";
import { PhoneSelectTop } from "../leads/manage-bar";

import { addressOf, KeptTabs, nextKept, type KeptState } from "./kept-tabs";
import {
  forgetPlacesForTests,
  keepsAddress,
  placeReady,
  restoreScroll,
} from "./tab-places";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  forgetPlacesForTests();
  window.history.replaceState(null, "", "/");
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

type Layout = ComponentProps<typeof LayoutRouterContext.Provider>["value"];
const LAYOUT = {} as unknown as Layout;
const started: string[] = [];
const stopped: string[] = [];

/** A page that names itself, counts taps and says what address it reads. */
function Page() {
  const pathname = useContext(PathnameContext);
  const search = useContext(SearchParamsContext)?.toString() ?? "";
  const [opened] = useState(pathname);
  const [taps, setTaps] = useState(0);
  useEffect(() => {
    started.push(String(opened));
    return () => {
      stopped.push(String(opened));
    };
  }, [opened]);
  return (
    <button type="button" onClick={() => setTaps((count) => count + 1)}>
      {`${pathname}?${search} ${taps}`}
    </button>
  );
}

const PAGE = <Page />;

function Frame({
  url,
  owner,
  page,
}: {
  url: string;
  owner: string | null;
  page: ReactNode;
}) {
  const slot = useRef<HTMLDivElement | null>(null);
  const [pathname, query = ""] = url.split("?");
  return (
    <LayoutRouterContext.Provider value={LAYOUT}>
      <PathnameContext.Provider value={pathname}>
        <SearchParamsContext.Provider value={new URLSearchParams(query)}>
          <div ref={slot} data-page-slot="">
            <KeptTabs slot={slot} owner={owner}>
              {page}
            </KeptTabs>
          </div>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </LayoutRouterContext.Provider>
  );
}

async function mount(url: string, page: ReactNode = PAGE) {
  started.length = 0;
  stopped.length = 0;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const go = (next: string, owner = "a") =>
    act(async () => {
      window.history.replaceState(null, "", next);
      root.render(<Frame url={next} owner={owner} page={page} />);
    });
  await go(url);
  return {
    go,
    text: () => host.textContent,
    tap: () => act(async () => host.querySelector("button")?.click()),
    slot: () => host.querySelector("[data-page-slot]") as HTMLElement,
    unmount: () => act(async () => root.unmount()),
  };
}

it("brings a tab back as it was left, its effects stopped meanwhile", async () => {
  const app = await mount("/dashboard");
  await app.go("/leads");
  await app.tap();
  await app.tap();
  expect(app.text()).toBe("/leads? 2");
  await app.go("/analysis/calls");
  expect(app.text()).toBe("/analysis/calls? 0");
  // Out of the document while away: nothing on this screen can meet it.
  expect(document.querySelectorAll("button")).toHaveLength(1);
  expect(stopped).toContain("/leads");
  started.length = 0;
  await app.go("/leads");
  expect(app.text()).toBe("/leads? 2");
  // It reads again on return.
  expect(started).toEqual(["/leads"]);
  await app.unmount();
});

it("returns to the filter a tab was left on, and opens a link's own list anew", async () => {
  const app = await mount("/dashboard");
  await app.go("/leads");
  await app.go("/leads?tab=all");
  await app.tap();
  await app.go("/growth");
  const replace = vi.spyOn(window.history, "replaceState");
  await app.go("/leads");
  // The page never saw the bare address, and the filter's address is back.
  expect(app.text()).toBe("/leads?tab=all 1");
  expect(replace).toHaveBeenCalledWith(null, "", "/leads?tab=all");
  await app.go("/leads?tab=all");
  expect(app.text()).toBe("/leads?tab=all 1");
  await app.go("/growth");
  // A Home tile asks for its own list: a fresh page, never the kept one.
  await app.go("/leads?stage=new");
  expect(app.text()).toBe("/leads?stage=new 0");
  await app.unmount();
});

it("opens the person's own list, not the one a tile opened, from the tab; Back returns to the tile's", async () => {
  const app = await mount("/dashboard");
  await app.go("/leads?due=late");
  await app.tap();
  const visit = document.createElement("i");
  visit.setAttribute("data-tab-visit", "");
  app.slot().querySelector("[data-kept-tab]")?.append(visit);
  await app.go("/analysis/calls/22222222-2222-4222-8222-222222222222");
  // Back, to the list as it was left.
  await app.go("/leads?due=late");
  expect(app.text()).toBe("/leads?due=late 1");
  await app.go("/growth");
  expect(placeReady("/leads")).toBe(false);
  await app.go("/leads");
  expect(app.text()).toBe("/leads? 0");
  await app.unmount();
});

it("gives the phone apps' addresses back with their closing slash", async () => {
  const app = await mount("/dashboard/");
  await app.go("/leads/");
  await app.go("/leads/?tab=all");
  await app.go("/growth/");
  await app.go("/leads/");
  expect(window.location.pathname + window.location.search).toBe(
    "/leads/?tab=all",
  );
  await app.unmount();
});

it("comes back to an address the page changed without telling the router", async () => {
  const app = await mount("/dashboard");
  await app.go("/analysis/calls");
  await app.tap();
  vi.useFakeTimers();
  // A search typed on the page: only the address bar knows.
  window.history.replaceState(null, "", "/analysis/calls?q=visit");
  await act(async () => {
    document.body.click();
    vi.advanceTimersByTime(400);
  });
  vi.useRealTimers();
  await app.go("/analysis/calls/22222222-2222-4222-8222-222222222222");
  // Back: the browser returns to that address, and the page is as it was.
  await app.go("/analysis/calls?q=visit");
  expect(app.text()).toBe("/analysis/calls?q=visit 1");
  await app.unmount();
});

it("opens the list, not the same lead, when the tab is tapped again; Back returns to the lead", async () => {
  const app = await mount("/dashboard");
  await app.go("/leads?lead=11111111-1111-4111-8111-111111111111");
  await app.tap();
  await app.go("/analysis/calls/22222222-2222-4222-8222-222222222222");
  await app.go("/leads?lead=11111111-1111-4111-8111-111111111111");
  expect(app.text()).toContain(" 1");
  await app.go("/growth");
  expect(placeReady("/leads")).toBe(false);
  await app.go("/leads");
  expect(app.text()).toBe("/leads? 0");
  await app.unmount();
});

it("starts a tab afresh when it was left with a sheet open", async () => {
  const app = await mount("/dashboard");
  await app.go("/analysis/calls");
  await app.tap();
  const sheet = document.createElement("dialog");
  sheet.setAttribute("open", "");
  app.slot().querySelector("[data-kept-tab]")?.append(sheet);
  await app.go("/growth");
  expect(placeReady("/analysis/calls")).toBe(false);
  await app.go("/analysis/calls");
  expect(app.text()).toBe("/analysis/calls? 0");
  await app.unmount();
});

it("opens a screen that failed anew when its tab is opened again", async () => {
  const failed = renderToString(
    <ScreenError error={new Error("fictional")} reset={() => {}} />,
  );
  const app = await mount("/dashboard");
  await app.go("/growth");
  await app.tap();
  const part = document.createElement("div");
  part.innerHTML = failed;
  app.slot().querySelector("[data-kept-tab]")?.append(part);
  await app.go("/leads");
  await app.go("/growth");
  expect(app.text()).toBe("/growth? 0");
  await app.unmount();
});

it("lets go of the screen when a page is left with a modal drawn outside it", async () => {
  function WithModal() {
    const pathname = useContext(PathnameContext);
    return (
      <p>
        {pathname}
        {pathname === "/leads"
          ? createPortal(<dialog data-page-modal="" />, document.body)
          : null}
      </p>
    );
  }
  const app = await mount("/dashboard", <WithModal />);
  await app.go("/leads");
  const modal = document.querySelector<HTMLDialogElement>("[data-page-modal]");
  modal?.setAttribute("open", "");
  const close = vi.fn(() => modal?.removeAttribute("open"));
  Object.defineProperty(modal, "close", { configurable: true, value: close });
  // The React that Next ships hides it with its page (the one tests run on
  // hides the page alone).
  modal?.style.setProperty("display", "none", "important");
  await app.go("/growth");
  // Still mounted with its page, and no longer holding the screen.
  expect(modal?.isConnected).toBe(true);
  expect(close).toHaveBeenCalledOnce();
  await app.unmount();
});

it("keeps nothing for the next person or company", async () => {
  const app = await mount("/dashboard");
  await app.go("/leads");
  await app.tap();
  await app.go("/growth");
  expect(placeReady("/leads")).toBe(true);
  await app.go("/growth", "b");
  expect(placeReady("/leads")).toBe(false);
  await app.go("/leads", "b");
  expect(app.text()).toBe("/leads? 0");
  await app.unmount();
});

it("puts a returning tab's scroll back, and gives a new page none", async () => {
  const app = await mount("/dashboard");
  const scrollTo = vi.fn();
  Object.defineProperty(window, "scrollTo", {
    configurable: true,
    value: scrollTo,
  });
  await app.go("/leads");
  restoreScroll();
  scrollTo.mockClear();
  Object.defineProperty(window, "scrollY", { configurable: true, value: 640 });
  document.dispatchEvent(new Event("scroll"));
  await app.go("/growth");
  restoreScroll();
  scrollTo.mockClear();
  Object.defineProperty(window, "scrollY", { configurable: true, value: 12 });
  document.dispatchEvent(new Event("scroll"));
  await app.go("/leads");
  expect(restoreScroll()).toBe(true);
  expect(scrollTo).toHaveBeenLastCalledWith({
    left: 0,
    top: 640,
    behavior: "instant",
  });
  expect(restoreScroll()).toBe(false);
  await app.unmount();
  Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
});

it("keeps the place a tab was left at while the next screen's outline hides it", async () => {
  const app = await mount("/dashboard");
  const scrollTo = vi.fn();
  Object.defineProperty(window, "scrollTo", {
    configurable: true,
    value: scrollTo,
  });
  await app.go("/leads");
  restoreScroll();
  Object.defineProperty(window, "scrollY", { configurable: true, value: 640 });
  document.dispatchEvent(new Event("scroll"));
  // The press on another tab: its outline hides this page, so the browser
  // moves the document to its top before the new address is drawn.
  app.slot().setAttribute("data-standing-in", "");
  Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
  document.dispatchEvent(new Event("scroll"));
  app.slot().removeAttribute("data-standing-in");
  await app.go("/growth");
  restoreScroll();
  scrollTo.mockClear();
  await app.go("/leads");
  expect(restoreScroll()).toBe(true);
  expect(scrollTo).toHaveBeenLastCalledWith({
    left: 0,
    top: 640,
    behavior: "instant",
  });
  await app.unmount();
});

it("keeps the place a tab was left at when Back scrolls it for the page before", async () => {
  const app = await mount("/dashboard");
  const scrollTo = vi.fn();
  Object.defineProperty(window, "scrollTo", {
    configurable: true,
    value: scrollTo,
  });
  await app.go("/leads");
  restoreScroll();
  await app.go("/growth");
  restoreScroll();
  Object.defineProperty(window, "scrollY", { configurable: true, value: 640 });
  document.dispatchEvent(new Event("scroll"));
  // Back: the address changes first and the browser scrolls to the place it
  // kept for that address, with Growth still on screen.
  window.history.replaceState(null, "", "/leads");
  Object.defineProperty(window, "scrollY", { configurable: true, value: 90 });
  document.dispatchEvent(new Event("scroll"));
  await app.go("/leads");
  restoreScroll();
  scrollTo.mockClear();
  await app.go("/growth");
  expect(restoreScroll()).toBe(true);
  expect(scrollTo).toHaveBeenLastCalledWith({
    left: 0,
    top: 640,
    behavior: "instant",
  });
  await app.unmount();
  Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
});

it("has the last word on a tab's place when the browser scrolls too, on Back", async () => {
  const app = await mount("/dashboard");
  const scrollTo = vi.fn();
  Object.defineProperty(window, "scrollTo", {
    configurable: true,
    value: scrollTo,
  });
  await app.go("/leads");
  restoreScroll();
  Object.defineProperty(window, "scrollY", { configurable: true, value: 640 });
  document.dispatchEvent(new Event("scroll"));
  await app.go("/growth");
  restoreScroll();
  await app.go("/leads");
  scrollTo.mockClear();
  expect(restoreScroll(true)).toBe(true);
  expect(scrollTo).toHaveBeenCalledOnce();
  // The browser's own scroll follows, to the place it kept for the address.
  Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
  document.dispatchEvent(new Event("scroll"));
  await act(
    () =>
      new Promise<void>((done) => window.requestAnimationFrame(() => done())),
  );
  expect(scrollTo).toHaveBeenCalledTimes(2);
  expect(scrollTo).toHaveBeenLastCalledWith({
    left: 0,
    top: 640,
    behavior: "instant",
  });
  await app.unmount();
});

it("offers no place for a tab that opens for the first time, also when effects run twice", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const go = (url: string) =>
    act(async () => {
      window.history.replaceState(null, "", url);
      root.render(
        <StrictMode>
          <Frame url={url} owner="a" page={PAGE} />
        </StrictMode>,
      );
    });
  await go("/dashboard");
  await go("/leads");
  expect(restoreScroll()).toBe(false);
  await go("/growth");
  expect(restoreScroll()).toBe(false);
  await go("/leads");
  expect(restoreScroll()).toBe(true);
  await act(async () => root.unmount());
});

it("draws pages under a tab in place, and keeps none of them", async () => {
  const report = "/analysis/calls/22222222-2222-4222-8222-222222222222";
  const app = await mount(report);
  expect(app.slot().querySelector("[data-kept-tab]")).toBeNull();
  await app.tap();
  await app.go("/dashboard");
  expect(app.slot().querySelector("[data-kept-tab]")).not.toBeNull();
  await app.go(report);
  expect(app.slot().querySelector("[data-kept-tab]")).toBeNull();
  expect(app.text()).toBe(`${report}? 0`);
  await app.unmount();
});

// 23 Dec 2026: Back from a call's report opened the lead at its top when the
// app had been opened on that lead's page; every other tab came back as left.
it("keeps the page the app was opened on, in the HTML the server sent", async () => {
  started.length = 0;
  stopped.length = 0;
  const lead = "/leads?lead=11111111-1111-4111-8111-111111111111";
  window.history.replaceState(null, "", lead);
  const host = document.createElement("div");
  document.body.append(host);
  host.innerHTML = renderToString(
    <Frame url={lead} owner={null} page={PAGE} />,
  );
  const sent = host.querySelector("button");
  const wrong: unknown[] = [];
  let root!: ReturnType<typeof hydrateRoot>;
  await act(async () => {
    root = hydrateRoot(host, <Frame url={lead} owner={null} page={PAGE} />, {
      onRecoverableError: (error) => wrong.push(error),
    });
  });
  const go = (url: string, owner = "a") =>
    act(async () => {
      window.history.replaceState(null, "", url);
      root.render(<Frame url={url} owner={owner} page={PAGE} />);
    });
  // Whose screens these are is known a moment after the first drawing.
  await go(lead);
  expect(host.querySelector("button")).toBe(sent);
  await act(async () => sent?.click());
  await go("/analysis/calls/22222222-2222-4222-8222-222222222222");
  // Out of the document like the others, its effects stopped.
  expect(sent?.isConnected).toBe(false);
  expect(stopped).toEqual(["/leads"]);
  expect(document.querySelectorAll("button")).toHaveLength(1);
  started.length = 0;
  await go(lead);
  expect(host.querySelector("button")).toBe(sent);
  expect(host.textContent).toBe(`${lead} 1`);
  expect(started).toEqual(["/leads"]);
  // The tab itself opens the list, not the same lead: that page goes, and
  // nothing of it stays behind.
  await go("/growth");
  await go("/leads");
  expect(host.textContent).toBe("/leads? 0");
  expect(sent?.isConnected).toBe(false);
  expect(host.querySelectorAll("[data-page-slot] > *")).toHaveLength(1);
  expect(wrong).toEqual([]);
  await act(async () => root.unmount());
  expect(host.innerHTML).toBe("");
});

it("keeps nothing of a first page left before the app had taken it over", async () => {
  let arrive = false;
  const never = new Promise<never>(() => {});
  function Late() {
    if (typeof window !== "undefined" && !arrive && onDevice) throw never;
    return <Page />;
  }
  let onDevice = false;
  const page = <Late />;
  window.history.replaceState(null, "", "/dashboard");
  const host = document.createElement("div");
  document.body.append(host);
  host.innerHTML = renderToString(
    <Frame url="/dashboard" owner="a" page={page} />,
  );
  onDevice = true;
  const wrong: unknown[] = [];
  let root!: ReturnType<typeof hydrateRoot>;
  await act(async () => {
    root = hydrateRoot(host, <Frame url="/dashboard" owner="a" page={page} />, {
      onRecoverableError: (error) => wrong.push(error),
    });
  });
  expect(host.textContent).toBe("/dashboard? 0");
  const go = (url: string) =>
    act(async () => {
      window.history.replaceState(null, "", url);
      root.render(<Frame url={url} owner="a" page={page} />);
    });
  arrive = true;
  await go("/growth");
  expect(host.textContent).toBe("/growth? 0");
  expect(host.querySelectorAll("[data-kept-tab]")).toHaveLength(1);
  await go("/dashboard");
  expect(host.textContent).toBe("/dashboard? 0");
  expect(wrong).toEqual([]);
  await act(async () => root.unmount());
});

it("compares addresses without the phone apps' trailing slash", () => {
  expect(addressOf("/leads/", new URLSearchParams("tab=all"))).toBe(
    "/leads?tab=all",
  );
  expect(addressOf("/", null)).toBe("/");
  expect(keepsAddress("/leads?tab=all")).toBe(true);
  expect(keepsAddress("/leads?lead=x")).toBe(false);
  expect(keepsAddress("/leads#add=lead")).toBe(false);
  const start: KeptState = {
    pathname: "/dashboard/",
    url: "/dashboard",
    owner: "a",
    slots: [],
    showing: null,
    count: 0,
  };
  const leads = nextKept(start, {
    pathname: "/leads/",
    url: "/leads",
    owner: "a",
  });
  expect(leads.slots).toEqual([{ id: 1, place: "/leads", url: "/leads" }]);
});

// 24 Dec 2026: both are drawn straight into the body, so they stay in the
// document when their tab is left; the floating + steps aside for them only
// while they are seen (lightbox-shell.module.css).
it("marks a lead's page and a selection's bar while their tab is left", async () => {
  const noop = () => undefined;
  const app = await mount(
    "/settings",
    <>
      <LeadPageFrame open label="Asha Example" onClose={noop}>
        <p data-lead-head="">Asha Example</p>
      </LeadPageFrame>
      <PhoneSelectTop
        count={2}
        busy={false}
        allOnScreen
        onClose={noop}
        onSelectAll={noop}
        banner={null}
      />
    </>,
  );
  await app.go("/leads");
  const layers = document.querySelectorAll(
    "[data-lead-page], [data-select-bar]",
  );
  expect(layers).toHaveLength(2);
  const marked = () =>
    [...layers].map((layer) => layer.hasAttribute("data-left-behind"));
  expect(marked()).toEqual([false, false]);
  // A call opened from the lead: the lead waits under it for Back.
  await app.go("/analysis/calls/22222222-2222-4222-8222-222222222222");
  for (const layer of layers) expect(layer.isConnected).toBe(true);
  expect(marked()).toEqual([true, true]);
  await app.go("/leads");
  expect(marked()).toEqual([false, false]);
  await app.unmount();
  const css = readFileSync(
    join(process.cwd(), "app/shell/lightbox-shell.module.css"),
    "utf8",
  );
  expect(css).toContain("body:has([data-select-bar]:not([data-left-behind]))");
  expect(css).toContain(
    "body:has([data-lead-head]):not(:has([data-lead-page][data-left-behind]))",
  );
});
