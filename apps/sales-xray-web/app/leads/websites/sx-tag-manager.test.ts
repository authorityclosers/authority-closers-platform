/**
 * The website line's Google Tag Manager, Clarity and LinkedIn (public/sx.js), and what it
 * says of the tags on a page: Tag Manager starts first and never beside the page's own, a
 * tag it carries is not started again, a lead is told once with one id, and the news to
 * Sales XRay names kinds and public IDs only.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const SOURCE = readFileSync(resolve(process.cwd(), "public/sx.js"), "utf8");
const KEY = "sxw_fictionalkeyfictionalkey0001";
const GTM = "GTM-FICT123";
const GA4 = "G-FICT123456";
const GTM_FILE = `https://www.googletagmanager.com/gtm.js?id=${GTM}`;
const CLARITY_FILE = "https://www.clarity.ms/tag/ab12cd34ef";
const LINKEDIN_FILE = "https://snap.licdn.com/li.lms-analytics/insight.min.js";

type News = Record<string, { s: string; id?: string; x?: number }>;
type Told = { u: string; tg: News; ev?: string[]; c?: number };
const page = window as unknown as Record<string, unknown> & {
  dataLayer?: unknown[];
  clarity?: ((...args: unknown[]) => void) & { q?: IArguments[]; v?: string };
  lintrk?: ((...args: unknown[]) => void) & { q: unknown[][] };
  sx?: (command: string, data?: unknown) => void;
};
type Added = Parameters<Document["addEventListener"]>;
let added: Added[] = [];
// The line listens to the page's address; each test starts with the browser's own.
const { pushState, replaceState } = window.history;
let leads: { eid?: string }[] = [];
let told: Told[] = [];

function clean() {
  for (const name of [
    "sx",
    "fbq",
    "_fbq",
    "dataLayer",
    "google_tag_manager",
    "__salesXray",
    "clarity",
    "lintrk",
    "_linkedin_partner_id",
    "_linkedin_data_partner_ids",
    "_already_called_lintrk",
  ])
    delete page[name];
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  leads = [];
  told = [];
  vi.spyOn(navigator, "webdriver", "get").mockReturnValue(false);
  (
    window as unknown as {
      happyDOM: { settings: { handleDisabledFileLoadingAsSuccess: boolean } };
    }
  ).happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;
  clean();
  window.history.replaceState(null, "", "/book");
  document.body.innerHTML = `
    <form id="lead" name="Book" novalidate>
      <input name="name" value="Asha Fictional">
      <input name="phone" type="tel" value="98765 00041">
    </form>`;
});

afterEach(() => {
  for (const [type, listener, options] of added)
    document.removeEventListener(type, listener, options);
  added = [];
  Object.assign(window.history, { pushState, replaceState });
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.head.innerHTML = "";
  clean();
});

async function open(
  tags: Record<string, unknown> | undefined,
  { attributes = "", site = "active" } = {},
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (url.endsWith("/lead")) leads.push(body);
      if (url.endsWith("/tags")) told.push(body);
      return new Response(
        JSON.stringify({ ok: true, site, ...(tags && { tags }) }),
        { status: url.endsWith("/hello") ? 200 : 202 },
      );
    }),
  );
  document.head.insertAdjacentHTML(
    "beforeend",
    `<script src="https://sx.example/sx.js" data-key="${KEY}" ${attributes} async></script>`,
  );
  const listen = Document.prototype.addEventListener;
  document.addEventListener = function (this: Document, ...args: Added) {
    added.push(args);
    listen.apply(this, args);
  } as Document["addEventListener"];
  new Function(SOURCE)();
  await vi.advanceTimersByTimeAsync(1000);
}

const scripts = () =>
  [...document.querySelectorAll("script")]
    .map((item) => item.src)
    .filter((src) => !src.startsWith("https://sx.example"));
const pushed = (event: string) =>
  (page.dataLayer ?? []).filter(
    (said) => (said as { event?: string }).event === event,
  );
async function submit() {
  document.dispatchEvent(new KeyboardEvent("keydown"));
  document
    .getElementById("lead")!
    .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await vi.advanceTimersByTimeAsync(20);
}

it("starts Tag Manager once and first, and tells it of a lead with the lead's own id", async () => {
  await open({ gtm: GTM, ga4: GA4 });
  expect(scripts()).toEqual([GTM_FILE]);
  expect(pushed("gtm.js")).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(6000);
  expect(scripts()).toEqual([
    GTM_FILE,
    `https://www.googletagmanager.com/gtag/js?id=${GA4}`,
  ]);
  await submit();
  const id = leads[0].eid!;
  expect(id).toMatch(/^[A-Za-z0-9-]{16,40}$/);
  expect(pushed("sales_xray_lead")).toEqual([
    { event: "sales_xray_lead", event_id: id },
  ]);
  expect(JSON.stringify(page.dataLayer)).not.toMatch(/asha|98765/i);
  // The same person again, and another page of the site: still one of each.
  await vi.advanceTimersByTimeAsync(60_000);
  await submit();
  window.history.pushState(null, "", "/thanks");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(pushed("sales_xray_lead")).toHaveLength(1);
  expect(scripts()).toHaveLength(2);
});

const analytics = () =>
  (page.dataLayer ?? [])
    .map((said) => [...((said as unknown[]).length ? (said as unknown[]) : [])])
    .filter((said) => said[1] === "generate_lead");

it("a lead sent while Tag Manager starts reaches our own tags once they run, once", async () => {
  await open({ gtm: GTM, ga4: GA4, linkedin: "1234567", liconv: "7654321" });
  await submit();
  const id = leads[0].eid!;
  expect(analytics()).toEqual([]);
  await vi.advanceTimersByTimeAsync(6000);
  expect(analytics()).toEqual([
    ["event", "generate_lead", { send_to: GA4, event_id: id }],
  ]);
  expect(page.lintrk!.q).toEqual([
    ["track", { conversion_id: 7654321, event_id: id }],
  ]);
  expect(pushed("sales_xray_lead")).toHaveLength(1);
  window.history.pushState(null, "", "/thanks");
  await vi.advanceTimersByTimeAsync(20_000);
  expect(analytics()).toHaveLength(1);
  expect(localStorage.getItem("sx_l")).toBeNull();
});

it("tells it on the next page where the form left this one, and never after a no", async () => {
  const next = async () => {
    // The page before goes with everything that listened on it.
    for (const [type, listener, options] of added)
      document.removeEventListener(type, listener, options);
    added = [];
    clean();
    document.head.innerHTML = "";
    await open({ gtm: GTM, ga4: GA4 });
  };
  await next();
  await submit();
  const id = leads[0].eid!;
  await next();
  await vi.advanceTimersByTimeAsync(6000);
  expect(analytics()).toEqual([
    ["event", "generate_lead", { send_to: GA4, event_id: id }],
  ]);

  document.querySelector<HTMLInputElement>("[name=phone]")!.value =
    "98765 00042";
  await next();
  await submit();
  expect(leads).toHaveLength(2);
  page.sx!("consent", false);
  await next();
  await vi.advanceTimersByTimeAsync(6000);
  expect(analytics()).toEqual([]);
});

it("leaves such a lead to the container for a tag it carries", async () => {
  await open({ gtm: GTM, ga4: GA4 });
  await submit();
  page.google_tag_manager = { [GTM]: {}, [GA4]: {} };
  await vi.advanceTimersByTimeAsync(6000);
  expect(analytics()).toEqual([]);
  expect(pushed("sales_xray_lead")).toHaveLength(1);
});

it("does not start a tag the container already carries", async () => {
  await open({ gtm: GTM, ga4: GA4 });
  page.google_tag_manager = { [GTM]: {}, [GA4]: {} };
  await vi.advanceTimersByTimeAsync(6000);
  expect(scripts()).toEqual([GTM_FILE]);
});

it("keeps the page's own container, and tells that one of the lead", async () => {
  page.google_tag_manager = { "GTM-OWN1234": {} };
  page.dataLayer = [];
  await open({ gtm: GTM });
  expect(scripts()).toEqual([]);
  await submit();
  expect(pushed("sales_xray_lead")).toEqual([
    { event: "sales_xray_lead", event_id: leads[0].eid },
  ]);
  expect(told.at(-1)).toMatchObject({
    tg: { gtm: { s: "own", id: "GTM-OWN1234" } },
    ev: ["gtm"],
  });
});

it("Tag Manager, Clarity and LinkedIn wait for the visitor's yes", async () => {
  await open(
    { gtm: GTM, clarity: "ab12cd34ef", linkedin: "1234567", liconv: "7654321" },
    { attributes: 'data-consent="wait"' },
  );
  await submit();
  expect(scripts()).toEqual([]);
  expect(pushed("sales_xray_lead")).toEqual([]);
  expect(leads[0]).not.toHaveProperty("eid");
  await vi.advanceTimersByTimeAsync(6000);
  expect(told.at(-1)!.tg).toEqual({
    gtm: { s: "waits" },
    clarity: { s: "waits" },
    linkedin: { s: "waits" },
  });
  page.sx!("consent", true);
  await vi.advanceTimersByTimeAsync(6000);
  expect(scripts()).toEqual([GTM_FILE, CLARITY_FILE, LINKEDIN_FILE]);
  // A no afterwards: the container's tags are told, Clarity stops.
  page.sx!("consent", false);
  const last = page.dataLayer!.at(-1) as IArguments;
  expect([...last].slice(0, 2)).toEqual(["consent", "update"]);
  expect(last[2]).toMatchObject({
    ad_storage: "denied",
    analytics_storage: "denied",
  });
  expect(page.clarity!.q!.map((call) => call[0])).toEqual(["consent", "stop"]);
  document.querySelector<HTMLInputElement>("[name=phone]")!.value =
    "98765 00042";
  await vi.advanceTimersByTimeAsync(20_000);
  await submit();
  expect(pushed("sales_xray_lead")).toEqual([]);
});

it("Tag Manager waits while the page's banner refuses any of it", async () => {
  page.dataLayer = [
    [
      "consent",
      "default",
      { ad_storage: "denied", analytics_storage: "granted" },
    ],
  ];
  await open({ gtm: GTM, clarity: "ab12cd34ef" });
  expect(scripts()).toEqual([CLARITY_FILE]);
});

it("LinkedIn hears of a lead only with its conversion, once, with the id", async () => {
  await open({ linkedin: "1234567", liconv: "7654321" });
  await submit();
  expect(page._linkedin_partner_id).toBe("1234567");
  expect(page.lintrk!.q).toEqual([
    ["track", { conversion_id: 7654321, event_id: leads[0].eid }],
  ]);
});

it("leaves the page's own Clarity and LinkedIn alone", async () => {
  const own = vi.fn();
  page.clarity = own as unknown as typeof page.clarity;
  page.lintrk = own as unknown as typeof page.lintrk;
  await open({ clarity: "ab12cd34ef", linkedin: "1234567", liconv: "7654321" });
  await submit();
  expect(scripts()).toEqual([]);
  expect(own).not.toHaveBeenCalled();
});

it("says which tags run, a few times a day, and which were told of a lead", async () => {
  await open({ gtm: GTM, ga4: GA4 });
  page.google_tag_manager = { [GTM]: {} };
  // The others wait up to 5 s for the container, then the page is given 5 s more.
  await vi.advanceTimersByTimeAsync(11_000);
  // Google Analytics may still be on its way: nothing is said of it yet.
  expect(told).toEqual([
    {
      k: KEY,
      v: "1",
      u: `${location.origin}/book`,
      tg: { gtm: { s: "ours", id: GTM } },
    },
  ]);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(told).toHaveLength(2);
  expect(told[1].tg.ga4).toEqual({ s: "blocked" });
  window.history.pushState(null, "", "/again");
  await vi.advanceTimersByTimeAsync(20_000);
  expect(told).toHaveLength(2);
  await submit();
  expect(told).toHaveLength(3);
  expect(told[2].ev).toEqual(["gtm"]); // Google Analytics never came: it heard nothing
  expect(JSON.stringify(told)).not.toMatch(/asha|98765/i);
});

it("one Google tag for several products is the page's own, never a tag that didn't load", async () => {
  page.google_tag_manager = { "GT-FICT12": {} };
  await open({ ga4: GA4 });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(scripts()).toEqual([]);
  expect(told.at(-1)!.tg).toEqual({ ga4: { s: "own" } });
});

it("a page with several IDs: the owner's own is named when it runs", async () => {
  page.google_tag_manager = { "G-OTHER12345": {}, [GA4]: {} };
  const pixels = [{ id: "999999999999999" }, { id: "123456789012345" }];
  page.fbq = Object.assign(() => {}, {
    callMethod: () => {},
    getState: () => ({ pixels }),
  });
  await open({ ga4: GA4, meta: "123456789012345" });
  await vi.advanceTimersByTimeAsync(6000);
  expect(told[0].tg).toEqual({
    ga4: { s: "own", id: GA4 },
    meta: { s: "own", id: "123456789012345" },
  });
});

it("Clarity that stopped itself has run: only a file that never came didn't load", async () => {
  await open({ clarity: "ab12cd34ef" });
  // Its own file puts another function there; stopped, that one carries no version.
  page.clarity = (() => {}) as unknown as typeof page.clarity;
  await vi.advanceTimersByTimeAsync(6000);
  expect(told[0].tg).toEqual({ clarity: { s: "ours", id: "ab12cd34ef" } });
});

it("says a container that is on the page twice", async () => {
  document.head.innerHTML = `<script src="${GTM_FILE}"></script><script src="${GTM_FILE}"></script>`;
  page.google_tag_manager = { [GTM]: {} };
  await open(undefined);
  await vi.advanceTimersByTimeAsync(6000);
  expect(told[0].tg).toEqual({ gtm: { s: "own", id: GTM, x: 2 } });
});

it("says nothing from a paused site, a page without tags, or an address with a phone", async () => {
  await open(undefined);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(told).toEqual([]);
  page.google_tag_manager = { [GTM]: {} };
  window.history.pushState(null, "", "/thanks?phone=9876500041");
  await vi.advanceTimersByTimeAsync(20_000);
  expect(told).toEqual([]);
});
