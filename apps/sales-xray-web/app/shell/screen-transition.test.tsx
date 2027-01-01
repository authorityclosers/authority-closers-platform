import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  moveScreen,
  placeOf,
  pressScreen,
  releasePress,
  SCREEN_GIVE_UP_MS,
  SCREEN_PRESS_HOLD_MS,
  screenMove,
  SCREEN_READY_WAIT_MS,
  slidingParts,
  takePress,
  useGlide,
  useScreenHeld,
  useScreenMotion,
  useTappedPlace,
} from "./screen-transition";
import { forgetPlacesForTests, setKeptTabs } from "./tab-places";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const animate = vi.fn(() => ({ finished: Promise.resolve() }));
beforeEach(() => {
  animate.mockClear();
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    value: animate,
  });
});
afterEach(() => {
  delete (HTMLElement.prototype as { animate?: unknown }).animate;
  window.history.replaceState(null, "", "/");
  vi.useRealTimers();
});

const CALL = "/analysis/calls/0b6e7c52-3f0e-4a8e-9a55-2d4f1c9e8b10";

it("orders the places as the tabs do, with pages under them a step deeper", () => {
  expect(placeOf("/dashboard")).toEqual({ index: 0, depth: 0 });
  expect(placeOf("/")).toEqual({ index: 0, depth: 0 });
  expect(placeOf("/leads/")).toEqual({ index: 1, depth: 0 });
  expect(placeOf(CALL)).toEqual({ index: 5, depth: 1 });
  expect(placeOf("/calls")).toEqual(placeOf("/analysis/calls"));
  expect(placeOf("/organisation/insights")?.index).not.toBe(
    placeOf("/organisation")?.index,
  );
  // Settings' sections are one place: moving between them is not a move.
  expect(placeOf("/settings/team")).toEqual(placeOf("/settings"));
  expect(placeOf("/login")).toBeNull();
});

it("moves forward along the tabs and into a page, back the other way", () => {
  expect(screenMove("/dashboard", "/leads")).toBe("forward");
  expect(screenMove("/analysis/calls", "/leads")).toBe("back");
  // Every tab answers a tap: Ask Dipak between Leads and Calls, Growth last.
  expect(screenMove("/leads", "/ask-dipak")).toBe("forward");
  expect(screenMove("/analysis/calls", "/ask-dipak")).toBe("back");
  expect(screenMove("/analysis/calls", "/growth")).toBe("forward");
  expect(screenMove("/analysis/calls", CALL)).toBe("forward");
  expect(screenMove(CALL, "/analysis/calls")).toBe("back");
  expect(screenMove("/leads", "/leads")).toBeNull();
  expect(screenMove("/settings/team", "/settings/apps")).toBeNull();
  expect(screenMove("/login", "/dashboard")).toBeNull();
});

it("leaves moves without a direction to the router", () => {
  const navigate = vi.fn();
  expect(moveScreen(navigate, "/leads", "/leads")).toBe(false);
  expect(moveScreen(navigate, "/dashboard", "/login")).toBe(false);
  expect(navigate).not.toHaveBeenCalled();
});

function Frame({ pathname }: { pathname: string }) {
  const ref = useRef<HTMLElement | null>(null);
  const standing = useScreenMotion(ref, pathname);
  return <main ref={ref}>{standing ?? "page"}</main>;
}

async function mount(pathname: string) {
  window.history.replaceState(null, "", pathname);
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(<Frame pathname={pathname} />));
  return {
    host,
    render: (next: string) =>
      act(async () => {
        window.history.replaceState(null, "", next);
        root.render(<Frame pathname={next} />);
      }),
    unmount: () => act(async () => root.unmount()),
  };
}

function Tapped({ pathname }: { pathname: string }) {
  const ref = useRef<HTMLElement | null>(null);
  const standing = useScreenMotion(ref, pathname);
  const tapped = useTappedPlace(pathname);
  return (
    <main ref={ref}>{`${standing ?? "page"} lit ${tapped ?? "none"}`}</main>
  );
}

it("opens a tab that is already here as itself: its tab lights, no outline flashes", async () => {
  vi.useFakeTimers();
  setKeptTabs(["/leads"]);
  window.history.replaceState(null, "", "/dashboard");
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(<Tapped pathname="/dashboard" />));
  await act(async () => {
    pressScreen("/dashboard", "/leads");
  });
  expect(host.textContent).toBe("page lit /leads");
  await act(async () => {
    takePress("/leads");
    window.history.replaceState(null, "", "/leads");
    root.render(<Tapped pathname="/leads" />);
  });
  expect(host.textContent).toBe("page lit none");
  await act(async () => vi.advanceTimersByTime(SCREEN_READY_WAIT_MS + 10));
  expect(host.textContent).toBe("page lit none");
  // Still not drawn after a moment: its outline stands in after all.
  await act(async () => {
    pressScreen("/leads", "/leads/x");
    releasePress();
    setKeptTabs(["/dashboard"]);
    pressScreen("/leads", "/dashboard");
    vi.advanceTimersByTime(SCREEN_READY_WAIT_MS + 10);
  });
  expect(host.textContent).toBe("/dashboard lit /dashboard");
  await act(async () => releasePress());
  expect(host.textContent).toBe("page lit none");
  await act(async () => root.unmount());
  forgetPlacesForTests();
});

it("shows the tapped place's outline at once, sliding in, until the router arrives", async () => {
  // A phone: the page area slides sideways (wide screens rise instead).
  const realMatchMedia = window.matchMedia;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({ matches: false }),
  });
  const frame = await mount("/dashboard");
  const navigate = vi.fn();
  await act(async () => {
    expect(moveScreen(navigate, "/dashboard", "/leads")).toBe(true);
  });
  expect(navigate).toHaveBeenCalledOnce();
  expect(frame.host.textContent).toBe("/leads");
  // Slid in from the side it moves towards (a phone), never a view
  // transition, whose overlay would take the click.
  const [frames] = animate.mock.calls[0] as unknown as [Keyframe[]];
  expect(frames[0]).toMatchObject({
    opacity: 0,
    transform: "translateX(28px)",
  });
  await frame.render("/leads");
  expect(frame.host.textContent).toBe("page");
  // The page taking the outline's place doesn't move again.
  expect(animate).toHaveBeenCalledOnce();
  // Coming back later shows the page, not the old outline.
  await frame.render("/dashboard");
  expect(frame.host.textContent).toBe("page");
  await frame.unmount();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: realMatchMedia,
  });
});

it("gives the page back when the router never arrives", async () => {
  vi.useFakeTimers();
  const frame = await mount("/dashboard");
  await act(async () => {
    moveScreen(() => {}, "/dashboard", "/prospects");
  });
  expect(frame.host.textContent).toBe("/prospects");
  await act(async () => {
    vi.advanceTimersByTime(SCREEN_GIVE_UP_MS);
  });
  expect(frame.host.textContent).toBe("page");
  await frame.unmount();
});

it("brings a move no tap started in from its side, and only fades a step Back", async () => {
  const frame = await mount("/leads");
  expect(animate).not.toHaveBeenCalled();
  await frame.render("/analysis/calls");
  const frames = () =>
    (animate.mock.calls as unknown as [Keyframe[]][]).map(([list]) => list[0]);
  expect(frames()).toEqual([
    { transform: expect.stringMatching(/^translate/) },
    { opacity: 0 },
  ]);
  animate.mockClear();
  // The phone moves the page itself on a step Back.
  window.history.replaceState(null, "", "/leads");
  window.dispatchEvent(new PopStateEvent("popstate"));
  await frame.render("/leads");
  expect(frames()).toEqual([{ opacity: 0 }]);
  await frame.unmount();
});

it("never slides a page's own fixed bar, nor what holds it", () => {
  const spy = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue({ top: 0, bottom: 40, width: 300 } as DOMRect);
  const page = document.createElement("main");
  document.body.append(page);
  page.innerHTML =
    '<div data-kept-tab><section id="a"><h1>Leads</h1></section><section id="b"><p>Rows</p><nav style="position: fixed">Call</nav></section></div>';
  // The browser's word for what is fixed; jsdom has none.
  Object.defineProperty(page.querySelector("nav"), "offsetParent", {
    value: null,
  });
  expect(slidingParts(page).map((one) => one.id || one.tagName)).toEqual([
    "a",
    "P",
  ]);
  page.innerHTML = '<section id="a"></section>';
  expect(slidingParts(page)).toEqual([page]);
  spy.mockRestore();
  document.body.replaceChildren();
});

it("opens a new screen at its top, and keeps the place on a step back (tester report 216)", async () => {
  let y = 568;
  const realScrollY = Object.getOwnPropertyDescriptor(window, "scrollY");
  Object.defineProperty(window, "scrollY", {
    configurable: true,
    get: () => y,
  });
  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(((
    options: ScrollToOptions,
  ) => {
    y = options.top ?? y;
  }) as typeof window.scrollTo);
  const frame = await mount("/organisation/insights");
  expect(scrollTo).not.toHaveBeenCalled();
  // The account sheet's Selling, with the old page scrolled down: the new
  // page shows from its top, not cut to the old scroll.
  y = 54;
  await frame.render("/settings/selling");
  expect(scrollTo).toHaveBeenCalledOnce();
  expect(scrollTo).toHaveBeenCalledWith({
    top: 0,
    left: 0,
    behavior: "instant",
  });
  expect(y).toBe(0);
  // A tap on a tab that moves left is a new screen too.
  y = 300;
  await frame.render("/dashboard");
  expect(y).toBe(0);
  // Back (history) keeps the place the browser and the page put back.
  y = 420;
  await act(async () => {
    // The browser has moved by the time it tells.
    window.history.replaceState(null, "", "/settings/selling");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await frame.render("/settings/selling");
  expect(y).toBe(420);
  // A sheet closed with Back stays on its page: the next screen is new.
  await act(async () => {
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await frame.render("/leads");
  expect(y).toBe(0);
  await frame.render("/settings/selling");
  // A new address in the same page (a query) moves nothing.
  scrollTo.mockClear();
  await frame.render("/settings/selling");
  expect(scrollTo).not.toHaveBeenCalled();
  await frame.unmount();
  scrollTo.mockRestore();
  if (realScrollY) Object.defineProperty(window, "scrollY", realScrollY);
});

it("knows a step back also when the router draws the page inside the same event", async () => {
  let y = 0;
  const realScrollY = Object.getOwnPropertyDescriptor(window, "scrollY");
  Object.defineProperty(window, "scrollY", {
    configurable: true,
    get: () => y,
  });
  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(((
    options: ScrollToOptions,
  ) => {
    y = options.top ?? y;
  }) as typeof window.scrollTo);
  // The router listens first and draws at once.
  const draws: Array<() => void> = [];
  const router = () => draws.forEach((draw) => draw());
  window.addEventListener("popstate", router);
  const frame = await mount("/leads");
  await frame.render("/growth");
  y = 420;
  draws.push(() => void frame.render("/leads"));
  await act(async () => {
    window.history.replaceState(null, "", "/leads");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(y).toBe(420);
  window.removeEventListener("popstate", router);
  await frame.unmount();
  scrollTo.mockRestore();
  if (realScrollY) Object.defineProperty(window, "scrollY", realScrollY);
});

it("shows the outline on the press, and the click only navigates", async () => {
  const frame = await mount("/dashboard");
  await act(async () => {
    expect(pressScreen("/dashboard", "/leads")).toBe(true);
  });
  // On the press itself, before any click or router.
  expect(frame.host.textContent).toBe("/leads");
  expect(takePress("/leads")).toBe(true);
  // Taken once: a second click would run its own move.
  expect(takePress("/leads")).toBe(false);
  await frame.render("/leads");
  expect(frame.host.textContent).toBe("page");
  await frame.unmount();
});

function Held({ pathname }: { pathname: string }) {
  const ref = useRef<HTMLElement | null>(null);
  const standing = useScreenMotion(ref, pathname);
  const held = useScreenHeld();
  return (
    <main ref={ref}>{`${standing ?? "page"} ${held ? "held" : "free"}`}</main>
  );
}

it.each([
  ["on a computer, until its click", true, "held"],
  ["never on a phone", false, "free"],
])("says a link is held down %s", async (_, wide, during) => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: wide && query === "(min-width: 900px)",
  }));
  window.history.replaceState(null, "", "/dashboard");
  const host = document.createElement("div");
  const root = createRoot(host);
  const press = () =>
    act(async () => {
      pressScreen("/dashboard", "/growth");
    });
  await act(async () => root.render(<Held pathname="/dashboard" />));
  expect(host.textContent).toBe("page free");
  // Already so in the frame the press itself draws.
  await press();
  expect(host.textContent).toBe(`/growth ${during}`);
  await act(async () => releasePress("/growth"));
  expect(host.textContent).toBe("page free");
  await press();
  await act(async () => {
    takePress("/growth");
  });
  expect(host.textContent).toBe("/growth free");
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("gives the page back when a press ends without a click", async () => {
  const frame = await mount("/dashboard");
  await act(async () => {
    pressScreen("/dashboard", "/prospects");
  });
  expect(frame.host.textContent).toBe("/prospects");
  await act(async () => releasePress("/prospects"));
  expect(frame.host.textContent).toBe("page");
  // A press held past the hold time lets go by itself.
  vi.useFakeTimers();
  await act(async () => {
    pressScreen("/dashboard", "/prospects");
  });
  expect(frame.host.textContent).toBe("/prospects");
  await act(async () => {
    vi.advanceTimersByTime(SCREEN_PRESS_HOLD_MS);
  });
  expect(frame.host.textContent).toBe("page");
  expect(takePress("/prospects")).toBe(false);
  await frame.unmount();
});

it("gives the page back at the place it was, and a new screen none of it", async () => {
  let y = 500;
  const realScrollY = Object.getOwnPropertyDescriptor(window, "scrollY");
  Object.defineProperty(window, "scrollY", {
    configurable: true,
    get: () => y,
  });
  const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(((
    options: ScrollToOptions,
  ) => {
    y = options.top ?? y;
  }) as typeof window.scrollTo);
  const frame = await mount("/dashboard");
  await act(async () => {
    pressScreen("/dashboard", "/prospects");
  });
  // The outline is short: the browser moves the document to its top.
  y = 0;
  await act(async () => releasePress("/prospects"));
  expect(frame.host.textContent).toBe("page");
  expect(y).toBe(500);
  // The router never arrives: the same.
  vi.useFakeTimers();
  await act(async () => {
    moveScreen(() => {}, "/dashboard", "/prospects");
  });
  y = 0;
  await act(async () => {
    vi.advanceTimersByTime(SCREEN_GIVE_UP_MS);
  });
  expect(y).toBe(500);
  vi.useRealTimers();
  // The new screen arrives: it opens at its own top.
  await act(async () => {
    moveScreen(() => {}, "/dashboard", "/prospects");
  });
  y = 0;
  await frame.render("/prospects");
  expect(y).toBe(0);
  await frame.unmount();
  scrollTo.mockRestore();
  if (realScrollY) Object.defineProperty(window, "scrollY", realScrollY);
});

it("never presses towards the place on screen", () => {
  expect(pressScreen("/leads", "/leads")).toBe(false);
  expect(takePress("/leads")).toBe(false);
});

function Tabs({ selected }: { selected: number }) {
  const ref = useRef<HTMLElement | null>(null);
  useGlide(ref, "[aria-current] i", selected);
  return (
    <nav ref={ref}>
      {[0, 1, 2].map((tab) => (
        <a key={tab} aria-current={tab === selected ? "page" : undefined}>
          <i data-tab={tab} />
        </a>
      ))}
    </nav>
  );
}

it("glides the selected tab's capsule from where it was", async () => {
  const rect = (left: number) =>
    ({ left, top: 0, width: 60, height: 40 }) as DOMRect;
  const spy = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      return rect(Number(this.dataset.tab ?? 0) * 70);
    });
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(<Tabs selected={0} />));
  expect(animate).not.toHaveBeenCalled();
  await act(async () => root.render(<Tabs selected={2} />));
  expect(animate).toHaveBeenCalledOnce();
  const [frames] = animate.mock.calls[0] as unknown as [Keyframe[]];
  // From tab 0 (left 0) to tab 2 (left 140): it starts 140 px back.
  expect(frames[0].transform).toBe("translate(-140px, 0px) scale(1, 1)");
  expect(frames[1].transform).toBe("none");
  spy.mockRestore();
  await act(async () => root.unmount());
});
