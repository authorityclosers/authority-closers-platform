// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/reports/map",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));
// No WebGL in a test: the flat India stands in, with the same slab.
const phone = vi.hoisted(() => ({ webgl: false, saveData: true }));
vi.mock("../welcome/model/fallback", async (real) => ({
  ...(await real<object>()),
  readPhone: () => ({
    webgl: phone.webgl,
    reducedMotion: false,
    saveData: phone.saveData,
    foundSlow: false,
  }),
}));

const start = vi.hoisted(() => vi.fn());
vi.mock("./map-scene", () => ({ startScene: start }));

import { example as market } from "../market/market-example";
import type { MarketOn } from "../market/market-client";
import type { LeadMap } from "./map-client";
import { example } from "./map-example";
import { MapView } from "./map-page";

const NOTHING: LeadMap = {
  ...example,
  leads: 0,
  customers: 0,
  without: 0,
  unplaced: 0,
  unplaced_most: [],
  places: [],
};
let box: HTMLDivElement;
let root: Root;
let sent: string[];
let people: () => Response;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  phone.webgl = false;
  phone.saveData = true;
  start.mockReset();
  sent = [];
  people = () =>
    Response.json({
      key: "in-27-pune",
      name: "Pune",
      total: 412,
      people: [
        {
          lead_id: "a1",
          name: "Asha Sample",
          company: "Sample Homes",
          typed: "Baner, Pune",
          stage: "interested",
          no_reply: true,
          owner_name: "Rahul Example",
          ad: "meta",
        },
      ],
      next_offset: 30,
    });
  vi.stubGlobal("fetch", async (url: string | URL) => {
    sent.push(String(url));
    return String(url).startsWith("/v1/")
      ? people()
      : new Response(null, { status: 404 });
  });
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

const show = async (
  read: Parameters<typeof MapView>[0]["read"],
  others: MarketOn | null = market as MarketOn,
  onAgain = () => {},
) => {
  await act(async () =>
    root.render(<MapView read={read} market={others} onAgain={onAgain} />),
  );
  await act(async () => new Promise((done) => setTimeout(done, 5)));
};
const here = (is: LeadMap) => ({ at: "here", is }) as const;
const button = (words: string) =>
  [...box.querySelectorAll("button")].find((one) =>
    (one.getAttribute("aria-label") ?? one.textContent ?? "").includes(words),
  )!;
const press = (words: string) =>
  act(async () => {
    button(words).click();
    await new Promise((done) => setTimeout(done, 5));
  });

it("counts the leads it can place, and says which it cannot", async () => {
  await show(here(example));
  const placed = example.places.reduce((sum, one) => sum + one.leads, 0);
  expect(box.textContent).toContain(placed.toLocaleString("en-IN"));
  expect(box.textContent).toContain("Not on the map");
  expect(box.textContent).toContain("31 people without a city");
  expect(box.textContent).toContain("“Islampur”");
});

it("goes from India to a state, a city and its people", async () => {
  await show(here(example));
  await press("Maharashtra");
  expect(box.querySelector("h2")?.textContent).toContain("Maharashtra");
  expect(box.textContent).toContain("Census 2011");
  await press("Pune");
  expect(sent.at(-1)).toBe(
    "/v1/lead-desk/map/places/in-27-pune?kind=leads&offset=0",
  );
  const lead = box.querySelector('a[href="/leads?lead=a1"]');
  expect(lead?.textContent).toContain("Asha Sample");
  expect(lead?.textContent).toContain("Contacted, no reply yet");
  await press("Close Pune");
  expect(box.querySelector("h2")?.textContent).not.toContain("Pune");
});

it("says so when a place's people do not load", async () => {
  people = () => new Response("{}", { status: 503 });
  await show(here(example));
  await press("Maharashtra");
  await press("Pune");
  expect(box.textContent).toContain("These people");
  expect(button("Try again")).toBeTruthy();
});

it("shows rivals by name and price, and says where they are not known", async () => {
  await show(here(example));
  await press("Rivals");
  const first = (market as MarketOn).rivals[0];
  expect(box.textContent).toContain(first.name);
  await press(first.name);
  expect(box.querySelector("h2")?.textContent).toContain(first.name);
  expect(box.textContent).toContain("On the map");
});

it("has no Ads button for who is not told, and none for rivals nobody may look up", async () => {
  await show(here({ ...example, shows_ads: false }), null);
  expect(button("Ads")).toBeUndefined();
  expect(button("Rivals")).toBeUndefined();
  expect(button("Leads")).toBeTruthy();
});

it("tells who manages leads that rivals are not on yet, never a bare zero", async () => {
  await show(here(example), null);
  await press("Rivals");
  expect(box.textContent).toContain("No rivals yet");
  expect(box.textContent).toContain("isn’t on for your company yet");
});

it("has words for a first day", async () => {
  await show(here(NOTHING), null);
  expect(box.textContent).toContain("No leads yet");
  expect(box.textContent).toContain("Each new lead lands on its city");
  await press("People");
  expect(box.textContent).toContain("121 crore");
  expect(box.textContent).toContain("Nobody of yours yet");
});

it("offers to read again when the leads did not load", async () => {
  const again = vi.fn();
  await show({ at: "failed" }, null, again);
  expect(box.textContent).toContain("Here without your leads for now");
  await press("Try again");
  expect(again).toHaveBeenCalledOnce();
});

it("asks before the live map where data is saved", async () => {
  phone.webgl = true;
  await show(here(example));
  expect(button("Open the live map")).toBeTruthy();
  expect(box.querySelector("[data-map]")?.getAttribute("data-map")).toBe(
    "flat",
  );
});

it("offers the live map again each time it broke off, without a reload", async () => {
  phone.webgl = true;
  phone.saveData = false;
  const at = () => box.querySelector("[data-map]")?.getAttribute("data-map");
  start.mockRejectedValue(new Error("Failed to load chunk"));
  await show(here(example));
  for (let times = 1; times <= 3; times += 1) {
    expect(start).toHaveBeenCalledTimes(times);
    expect(at()).toBe("flat");
    if (times < 3) await press("Try the live map again");
  }
  const nothing = () => undefined;
  start.mockResolvedValue({
    stop: nothing,
    show: nothing,
    india: nothing,
    pad: nothing,
    repaint: nothing,
    choose: nothing,
  });
  await press("Try the live map again");
  expect(at()).toBe("live");
  expect(button("Try the live map again")).toBeFalsy();
  // The phone took the picture away: the same way back.
  await act(async () => start.mock.lastCall![0].onLost());
  expect(at()).toBe("flat");
  expect(button("Try the live map again")).toBeTruthy();
});

it("keeps the flat map if the phone loses WebGL during startup", async () => {
  phone.webgl = true;
  phone.saveData = false;
  const stop = vi.fn();
  const india = vi.fn();
  start.mockImplementation(async ({ onLost }: { onLost: () => void }) => {
    onLost();
    return { stop, india, show: vi.fn() };
  });
  await show(here(example));
  expect(stop).toHaveBeenCalledOnce();
  expect(india).not.toHaveBeenCalled();
  expect(box.querySelector("[data-map]")?.getAttribute("data-map")).toBe(
    "flat",
  );
  expect(button("Try the live map again")).toBeTruthy();
  await press("Maharashtra");
  expect(box.querySelector("h2")?.textContent).toContain("Maharashtra");
});
