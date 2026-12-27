/**
 * The website line's tracking codes (public/sx.js): nothing at all until the site's owner
 * entered an ID, never a second one beside the page's own, never without the consent the
 * page asks for, one event per lead, and nobody's name, phone or email in any of it.
 */

import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const SOURCE = readFileSync(resolve(process.cwd(), "public/sx.js"), "utf8");
const KEY = "sxw_fictionalkeyfictionalkey0001";
const META = "123456789012345";
const GA4 = "G-FICT123456";
const ADS = "AW-123456789";
const ALL = { meta: META, ga4: GA4, ads: ADS, label: "FictLabel_01" };

type Page = Window & {
  sx?: ((command: string, data?: unknown) => void) & { q?: unknown[] };
  fbq?: { queue: IArguments[] } & ((...args: unknown[]) => void);
  _fbq?: unknown;
  dataLayer?: unknown[];
  google_tag_manager?: Record<string, unknown>;
  __salesXray?: unknown;
};
const page = window as unknown as Page;
type Added = Parameters<Document["addEventListener"]>;
let added: Added[] = [];
const routes = {
  pushState: window.history.pushState,
  replaceState: window.history.replaceState,
};
type News = { s: string; id?: string; l?: number };
let leads: { eid?: string; px?: News; cs?: string }[] = [];
/** What the line said about the Meta pixel on its own, apart from a lead. */
let news: News[] = [];

function clean() {
  for (const name of [
    "sx",
    "fbq",
    "_fbq",
    "dataLayer",
    "google_tag_manager",
    "__salesXray",
    `ga-disable-${GA4}`,
  ])
    delete (page as unknown as Record<string, unknown>)[name];
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  leads = [];
  news = [];
  // A visitor's browser, not the test's own (which says it is driven); nothing is fetched.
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
      <input name="email" type="email" value="asha@fictional.example.com">
    </form>`;
});

afterEach(() => {
  for (const [type, listener, options] of added)
    document.removeEventListener(type, listener, options);
  added = [];
  // A page has one copy of the line; the last test's must not go on listening here.
  Object.assign(window.history, routes);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.head.innerHTML = "";
  clean();
});

/** The line on a page, its hello answered with these codes. */
async function open(
  tags: Record<string, unknown> | undefined,
  { attributes = "", site = "active" } = {},
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const lead = url.endsWith("/lead");
      const body = JSON.parse(String(init.body));
      if (lead) leads.push(body);
      else if (body.px) news.push(body.px);
      return new Response(
        JSON.stringify(
          lead ? { received: true } : { ok: true, site, ...(tags && { tags }) },
        ),
        { status: lead ? 202 : 200 },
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
const meta = () => (page.fbq?.queue ?? []).map((call) => [...call]);
const google = () =>
  (page.dataLayer ?? []).map((call) => [...(call as unknown[])]);
const events = () => [
  ...meta().filter((call) => call[2] === "Lead"),
  ...google().filter((call) => call[0] === "event"),
];
async function submit() {
  document.dispatchEvent(new KeyboardEvent("keydown"));
  document
    .getElementById("lead")!
    .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await vi.advanceTimersByTimeAsync(20);
}

it("loads and says nothing new until the owner entered an ID", async () => {
  await open(undefined);
  await submit();
  expect(scripts()).toEqual([]);
  expect(page.fbq).toBeUndefined();
  expect(page.dataLayer).toBeUndefined();
  expect(leads).toHaveLength(1);
  expect(leads[0]).not.toHaveProperty("eid");
  expect(localStorage.getItem("sx_e")).toBeNull();
});

it("starts the owner's codes and tells each of a lead once, with one id and no person", async () => {
  await open(ALL);
  expect(scripts()).toEqual([
    "https://connect.facebook.net/en_US/fbevents.js",
    `https://www.googletagmanager.com/gtag/js?id=${GA4}`,
  ]);
  expect(meta()).toEqual([
    ["init", META],
    ["trackSingle", META, "PageView"],
  ]);
  expect(google().filter((call) => call[0] === "config")).toEqual([
    ["config", GA4],
    ["config", ADS],
  ]);
  await submit();
  const id = leads[0].eid!;
  expect(id).toMatch(/^[A-Za-z0-9-]{16,40}$/);
  expect(events()).toEqual([
    ["trackSingle", META, "Lead", {}, { eventID: id }],
    ["event", "generate_lead", { send_to: GA4, event_id: id }],
    [
      "event",
      "conversion",
      { send_to: `${ADS}/${ALL.label}`, transaction_id: id },
    ],
  ]);
  expect(JSON.stringify([meta(), google()])).not.toMatch(/asha|98765/i);

  // The same person sends the form again a little later: the same lead, no second event.
  await vi.advanceTimersByTimeAsync(60_000);
  await submit();
  expect(leads.map((lead) => lead.eid)).toEqual([id, id]);
  expect(events()).toHaveLength(3);
  // Another page of the site: the codes are not started twice.
  window.history.pushState(null, "", "/thanks");
  await vi.advanceTimersByTimeAsync(1000);
  expect(scripts()).toHaveLength(2);
});

it("leaves a page's own pixel and Google tag alone", async () => {
  const own = Object.assign(vi.fn(), { queue: [] });
  page.fbq = own as unknown as Page["fbq"];
  page.google_tag_manager = { "GTM-FICT": {}, "G-OWNTAG0001": {} };
  await open(ALL);
  await submit();
  expect(own).not.toHaveBeenCalled();
  // Its Google Analytics stays the page's; Google Ads, which it lacks, is ours.
  expect(google().filter((call) => call[0] === "config")).toEqual([
    ["config", ADS],
  ]);
  expect(events().map((call) => call[1])).toEqual(["conversion"]);
});

it("waits for Google's consent mode, and starts after the visitor's yes", async () => {
  page.dataLayer = [
    [
      "consent",
      "default",
      { ad_storage: "denied", analytics_storage: "denied" },
    ],
  ];
  await open(ALL);
  await submit();
  expect(scripts()).toEqual([]);
  expect(events()).toEqual([]);
  page.dataLayer.push([
    "consent",
    "update",
    { ad_storage: "granted", analytics_storage: "granted" },
  ]);
  document.body.click();
  await vi.advanceTimersByTimeAsync(600);
  expect(scripts()).toHaveLength(2);
});

it("a no for some regions only: Google's tag judges it, Meta's pixel waits", async () => {
  page.dataLayer = [
    [
      "consent",
      "default",
      { ad_storage: "denied", analytics_storage: "denied", region: ["DE"] },
    ],
    [
      "consent",
      "default",
      { ad_storage: "granted", analytics_storage: "granted" },
    ],
  ];
  await open(ALL);
  expect(page.fbq).toBeUndefined();
  expect(scripts()).toEqual([
    `https://www.googletagmanager.com/gtag/js?id=${GA4}`,
  ]);
});

it('data-consent="wait" starts nothing until sx("consent", true), also when called early', async () => {
  await open(ALL, { attributes: 'data-consent="wait"' });
  await submit();
  expect(scripts()).toEqual([]);
  expect(leads).toHaveLength(1); // the visitor sent the form: the lead still comes
  page.sx!("consent", true);
  expect(scripts()).toHaveLength(2);
  page.sx!("consent", false);
  expect(meta().at(-1)).toEqual(["consent", "revoke"]);
  (document.querySelector("[name=phone]") as HTMLInputElement).value =
    "98765 00042";
  await vi.advanceTimersByTimeAsync(20_000);
  await submit();
  expect(events()).toEqual([]);
});

it("hears a yes said before it loaded, and never replaces a site's own sx", async () => {
  const stand = Object.assign(() => undefined, { q: [["consent", true]] });
  page.sx = stand as unknown as Page["sx"];
  await open(ALL, { attributes: 'data-consent="wait"' });
  expect(scripts()).toHaveLength(2);
  expect(page.sx).not.toBe(stand);
});

it("takes IDs only: anything else never reaches an address", async () => {
  await open({
    meta: "1');alert(1)//",
    ga4: "G-AB&x=https://evil.example",
    ads: "<script>",
    label: 5,
  });
  expect(scripts()).toEqual([]);
  expect(page.fbq).toBeUndefined();
});

it("a bot's form tells no platform", async () => {
  document
    .getElementById("lead")!
    .insertAdjacentHTML(
      "beforeend",
      '<input name="website" tabindex="-1" autocomplete="off" value="spam">',
    );
  await open(ALL);
  await submit();
  expect(leads).toHaveLength(1);
  expect(events()).toEqual([]);
});

it("starts nothing where the address, or the one before it, holds a phone or email", async () => {
  // A plain form sends its answers in the next page's address, and a pixel reports that.
  window.history.replaceState(
    null,
    "",
    "/thanks?your-name=Asha&your-phone=98765+00041&e=asha%40fictional.example.com",
  );
  await open(ALL);
  expect(scripts()).toEqual([]);
  expect(page.fbq).toBeUndefined();
  // The next page without them: as usual. Campaign tags and long ids are nobody's phone.
  window.history.pushState(
    null,
    "",
    "/offer?utm_medium=email&utm_id=120212345678901234&contact=form",
  );
  await vi.advanceTimersByTimeAsync(1500);
  expect(scripts()).toHaveLength(2);
});

it("starts nothing right after a page whose address held a phone", async () => {
  vi.spyOn(document, "referrer", "get").mockReturnValue(
    `${location.origin}/thanks?phone=9876500041`,
  );
  await open(ALL);
  expect(scripts()).toEqual([]);
});

it("leaves no half pixel behind on a page that refuses the script", async () => {
  // Trusted Types: setting a script's address throws.
  const make = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation(((name: string) => {
    const made = make(name);
    if (name === "script")
      Object.defineProperty(made, "src", {
        set() {
          throw new TypeError("This document requires 'TrustedScriptURL'");
        },
      });
    return made;
  }) as typeof document.createElement);
  await open(ALL);
  expect(page.fbq).toBeUndefined();
  expect(page._fbq).toBeUndefined();
  await submit();
  expect(leads).toHaveLength(1);
});

it("one event per lead also where the browser keeps nothing", async () => {
  const blocked = () => {
    throw new Error("blocked");
  };
  vi.stubGlobal("localStorage", {
    getItem: blocked,
    setItem: blocked,
    removeItem: blocked,
  });
  await open(ALL);
  await submit();
  await vi.advanceTimersByTimeAsync(60_000);
  await submit();
  expect(leads).toHaveLength(2);
  expect(leads[1].eid).toBe(leads[0].eid);
  expect(events()).toHaveLength(3);
});

it("says whether the company's pixel really started, a few times a day at most", async () => {
  await open(ALL);
  await vi.advanceTimersByTimeAsync(5000);
  // Meta's own file never ran here: a blocker does the same.
  expect(news).toEqual([{ s: "blocked" }]);
  Object.assign(page.fbq!, { callMethod: () => undefined });
  await submit();
  expect(leads[0].px).toEqual({ s: "ours" });
  window.history.pushState(null, "", "/thanks");
  await vi.advanceTimersByTimeAsync(6000);
  const said = news.length;
  window.history.pushState(null, "", "/again");
  await vi.advanceTimersByTimeAsync(6000);
  expect(news).toHaveLength(said);
});

it("names the page's own pixel, so two can be told apart", async () => {
  page.fbq = Object.assign(vi.fn(), {
    queue: [],
    callMethod: () => undefined,
    getState: () => ({ pixels: [{ id: "999888777666555" }] }),
  }) as unknown as Page["fbq"];
  await open(undefined);
  await vi.advanceTimersByTimeAsync(5000);
  expect(news).toEqual([{ s: "own", id: "999888777666555" }]);
});

it("tells whether the page's own pixel counts leads, or only visits", async () => {
  let seen: (names: string[]) => void = () => undefined;
  vi.stubGlobal(
    "PerformanceObserver",
    class {
      constructor(hear: (list: unknown) => void) {
        seen = (names) =>
          hear({ getEntries: () => names.map((name) => ({ name })) });
      }
      observe() {}
    },
  );
  page.fbq = Object.assign(vi.fn(), {
    queue: [],
    callMethod: () => undefined,
    getState: () => ({ pixels: [{ id: "999888777666555" }] }),
  }) as unknown as Page["fbq"];
  await open(undefined);
  seen(["https://www.facebook.com/tr/?id=999888777666555&ev=PageView&dl=x"]);
  await vi.advanceTimersByTimeAsync(5000);
  await submit();
  expect(leads[0].px).toEqual({ s: "own", id: "999888777666555" });
  seen(["https://www.facebook.com/tr/?id=999888777666555&ev=Lead&dl=x"]);
  await vi.advanceTimersByTimeAsync(5000);
  expect(news.at(-1)).toEqual({ s: "own", id: "999888777666555", l: 1 });
});

it("hears the page's own pixel tell of a lead at once, before the page is left", async () => {
  const call = vi.fn();
  page.fbq = Object.assign(vi.fn(), {
    queue: [],
    callMethod: call,
    getState: () => ({ pixels: [{ id: "999888777666555" }] }),
  }) as unknown as Page["fbq"];
  await open(undefined);
  const pixel = page.fbq as unknown as {
    callMethod: (...args: unknown[]) => void;
  };
  pixel.callMethod("track", "PageView");
  pixel.callMethod("trackSingle", "999888777666555", "ViewContent");
  expect(news).toEqual([]);
  pixel.callMethod("track", "Lead", { value: 1 });
  expect(news).toEqual([{ s: "own", id: "999888777666555", l: 1 }]);
  // The page's own calls go on as they were, and the same news isn't said twice.
  pixel.callMethod("trackSingle", "999888777666555", "Lead");
  await vi.advanceTimersByTimeAsync(5000);
  expect(call.mock.calls.map((args) => args[0])).toEqual([
    "track",
    "trackSingle",
    "track",
    "trackSingle",
  ]);
  expect(call.mock.calls[2]).toEqual(["track", "Lead", { value: 1 }]);
  expect(news).toHaveLength(1);
});

it("says nothing about a pixel where there is none", async () => {
  await open(undefined);
  await vi.advanceTimersByTimeAsync(5000);
  await submit();
  expect(news).toEqual([]);
  expect(leads[0]).not.toHaveProperty("px");
  expect(leads[0]).not.toHaveProperty("cs");
});

it("carries the visitor's no with the lead, so no ad platform is told", async () => {
  page.dataLayer = [
    ["consent", "default", { ad_storage: "denied", ad_user_data: "denied" }],
  ];
  await open(ALL);
  await submit();
  expect(leads[0].cs).toBe("no");
  page.dataLayer.push([
    "consent",
    "update",
    { ad_storage: "granted", ad_user_data: "granted" },
  ]);
  (document.querySelector("[name=phone]") as HTMLInputElement).value =
    "98765 00042";
  await vi.advanceTimersByTimeAsync(20_000);
  await submit();
  expect(leads[1]).not.toHaveProperty("cs");
});

it("stays small", () => {
  expect(gzipSync(SOURCE).length).toBeLessThan(13_000);
});
