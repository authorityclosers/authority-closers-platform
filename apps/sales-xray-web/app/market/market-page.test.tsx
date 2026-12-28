// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const access = vi.hoisted(() => ({ person: "p1" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/reports/market",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    authenticated: true,
    status: "ready",
    context: { tenantId: "t1", personId: access.person, sessionId: "s1" },
    workspaces: [],
    retry: () => {},
  }),
}));

import { MarketLink } from "../dashboard/market-link";
import { SayThis } from "../leads/say-this";
import type { MarketOn } from "./market-client";
import { example, leadExample } from "./market-example";
import { heardMarket } from "./market-on";
import { MarketRoute, MarketView } from "./market-page";

let box: HTMLDivElement;
let root: Root;
let sent: { url: string; method: string; body: unknown }[];
let answer: (url: string, method: string) => unknown;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  sent = [];
  answer = () => example;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      sent.push({
        url,
        method,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response(JSON.stringify(answer(url, method)));
    }),
  );
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function Held({ first }: { first: MarketOn }) {
  const [market, setMarket] = useState(first);
  return <MarketView market={market} onMarket={setMarket} />;
}
const show = (market: MarketOn) =>
  act(async () => root.render(<Held first={market} />));
const control = (name: string, at = 0) =>
  document.querySelectorAll<HTMLElement>(`[data-sx-feature="${name}"]`)[at];
const press = (name: string, at = 0) =>
  act(async () => control(name, at).click());
const part = (name: string) =>
  box.querySelector<HTMLElement>(`[data-part="${name}"]`)!;

it("shows every company with its page and day, and opens the page safely", async () => {
  await show(example);
  const near = part("near");
  expect(near.querySelector("h2")!.textContent).toBe("Gokul Interiors");
  expect(near.textContent).toContain("₹150 less than you");
  const link = control("market_source_open") as HTMLAnchorElement;
  expect(link.textContent).toBe("gokul.example, 20 Dec");
  expect(link.href).toBe("https://gokul.example/rates");
  expect(link.rel).toContain("noopener");
  // You stand among them, by price.
  const rows = [...near.querySelectorAll("ul li")].map(
    (row) => row.textContent,
  );
  expect(rows[0]).toContain("Madhav Woodworks");
  expect(rows[3]).toBe("You₹1,600");
  expect(rows.at(-1)).toContain("No price");
});

it("brings the pressed one to the front", async () => {
  await show(example);
  await press("market_rival_choose", 4);
  expect(part("near").querySelector("h2")!.textContent).toBe("Swara Spaces");
  expect(part("near").textContent).toContain("₹650 more than you");
});

it("shows at most this week's three things, each with its page", async () => {
  await show(example);
  const week = part("week");
  expect(week.querySelectorAll("li")).toHaveLength(3);
  for (const item of week.querySelectorAll("li"))
    expect(item.querySelector("a[href^='https://']")).not.toBeNull();
});

it("gives a card to the team only when the owner presses it", async () => {
  await show(example);
  expect(part("say").textContent).toContain("Read it first");
  expect(sent).toEqual([]);
  await press("market_say_give");
  expect(sent).toEqual([
    {
      url: "/v1/sales-xray/market-watch/says/gokul",
      method: "PUT",
      body: { state: "team" },
    },
  ]);
});

it("lets a manager read and change nothing", async () => {
  await show({ ...example, can_edit: false });
  for (const name of [
    "market_say_give",
    "market_say_change",
    "market_rival_more",
    "market_rival_add",
    "market_look_again",
    "market_asks_open",
  ])
    expect(control(name)).toBeUndefined();
  expect(control("market_source_open")).toBeDefined();
});

it("asks first what they sell, and sends what was typed", async () => {
  await show({ ...example, asks: null, rivals: [], news: [], says: [] });
  const type = (name: string, value: string) =>
    act(async () => {
      const input = control(name) as HTMLInputElement;
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  expect((control("market_sells") as HTMLInputElement).value).toBe(
    "Home interiors",
  );
  await press("market_asks_save");
  expect(box.querySelector("[role=alert]")!.textContent).toBe("Say your city.");
  expect(sent).toEqual([]);
  await type("market_city", "Pune");
  await type("market_price_from", "1600");
  await type("market_names", "Gokul Interiors, Mohini Decor");
  await press("market_price_unit", 1);
  await press("market_asks_save");
  expect(sent[0]).toEqual({
    url: "/v1/sales-xray/market-watch/asks",
    method: "PUT",
    body: {
      sells: "Home interiors",
      area: "",
      city: "Pune",
      price: { low: 1600, high: 1600, unit: "sq_ft" },
      names: ["Gokul Interiors", "Mohini Decor"],
    },
  });
});

it("promises no time while it waits, and shows nobody", async () => {
  await show({
    ...example,
    rivals: [],
    news: [],
    says: [],
    also_named: [],
    rivals_on: null,
    news_on: null,
    waiting: "rivals",
  });
  expect(part("near").textContent).toContain("Nobody stands here yet");
  expect(box.textContent).toContain("Waiting to be looked up.");
  // Nobody looked: it does not say that nothing happened.
  expect(part("week").textContent).toContain("Not looked up yet");
  expect(part("week").textContent).not.toContain("Nothing for you");
  expect(box.textContent).not.toMatch(/minute|hour|soon|today/i);
});

it("says so where the company does not have it", async () => {
  answer = () => ({ enabled: false });
  await act(async () => root.render(<MarketRoute />));
  await act(async () => {});
  expect(box.textContent).toContain("Not on for your company");
  expect(JSON.parse(localStorage.getItem("sx:market:on")!)).toMatchObject({
    who: "t1:p1",
    on: false,
  });
});

it("stands on Home to ask, then only while something is new", async () => {
  const home = async () => {
    act(() => root.unmount());
    root = createRoot(box);
    await act(async () => root.render(<MarketLink drawn />));
    return control("home_market_open")?.textContent;
  };
  expect(await home()).toBeUndefined();
  heardMarket("t1:p1", { enabled: false });
  expect(await home()).toBeUndefined();
  heardMarket("t1:p1", { ...example, asks: null, rivals: [] });
  expect(await home()).toBe("Who else sells this near you?");
  // Somebody who may not answer is not asked.
  heardMarket("t1:p1", {
    ...example,
    asks: null,
    rivals: [],
    can_edit: false,
  });
  expect(await home()).toBeUndefined();
  heardMarket("t1:p1", example);
  expect(await home()).toBe("New in your market");
  heardMarket("t1:p1", example, true);
  expect(await home()).toBeUndefined();
});

it("leaves a page's price the page's when Save changes nothing", async () => {
  await show(example);
  await press("market_rival_more");
  await press("market_rival_price_save");
  expect(sent).toEqual([]);
});

const stood = (value: boolean) =>
  localStorage.setItem(
    "sx:say-this",
    JSON.stringify({ who: "t1:p1", stood: value, at: Date.now() }),
  );
const lead = () => act(async () => root.render(<SayThis lead="l1" />));

it("puts the named company's words on the seller's lead", async () => {
  answer = () => leadExample;
  stood(true);
  vi.useFakeTimers();
  await lead();
  await act(async () => vi.advanceTimersByTimeAsync(10));
  expect(sent[0].url).toBe("/v1/sales-xray/market-watch/says/for/l1");
  expect(control("lead_say_open").textContent).toBe(
    "They named Gokul Interiors",
  );
  expect(box.querySelector("blockquote")).toBeNull();
  await press("lead_say_open");
  expect(box.querySelector("blockquote")!.textContent).toContain(
    "10 years warranty",
  );
  await press("lead_say_who");
  expect(control("lead_say_open").textContent).toBe(
    "If they name Madhav Woodworks",
  );
  expect(box.querySelector("blockquote")!.textContent).toContain(
    "good with wood",
  );
});

it("asks nothing per lead while it is off, and never pushes the page", async () => {
  vi.useFakeTimers();
  stood(false);
  await lead();
  await act(async () => vi.advanceTimersByTimeAsync(9000));
  expect(sent).toEqual([]);
  // Not known yet: it is asked after the page, and stands from the next lead.
  localStorage.clear();
  answer = () => leadExample;
  act(() => root.unmount());
  root = createRoot(box);
  await lead();
  await act(async () => vi.advanceTimersByTimeAsync(9000));
  expect(sent).toHaveLength(1);
  expect(box.textContent).toBe("");
  expect(JSON.parse(localStorage.getItem("sx:say-this")!).stood).toBe(true);
  // A supplier's page has no card, and that says nothing of the next lead's.
  answer = () => ({ enabled: true, sells: false, says: [] });
  act(() => root.unmount());
  root = createRoot(box);
  await lead();
  await act(async () => vi.advanceTimersByTimeAsync(10));
  expect(sent).toHaveLength(2);
  expect(box.textContent).toBe("");
  expect(JSON.parse(localStorage.getItem("sx:say-this")!).stood).toBe(true);
});
