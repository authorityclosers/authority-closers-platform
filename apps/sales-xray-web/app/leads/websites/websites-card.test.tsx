import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  checkAddress,
  checkWords,
  LOOK_AFTER_MS,
  seenSince,
} from "./add-website";
import {
  BUILDERS,
  commandFor,
  lineFor,
  mailFor,
  messageFor,
  promptFor,
} from "./install-guide";
import { codeProblem } from "./tracking-codes";
import { WebsitesCard } from "./websites-card";
import {
  percent,
  seenAt,
  siteLine,
  websitesFrom,
  type Website,
  type Websites,
} from "./websites-client";

vi.mock("../../notice-center", () => ({ notify: vi.fn() }));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = "2026-10-30T05:12:00.000Z";
const KEY = "sxw_fictionalkeyfictionalkey0001";
const SNIPPET = `<script src="https://sx.example/sx.js" data-key="${KEY}" async></script>`;

const site = (extra: Partial<Website> = {}): Website => ({
  site_id: "s1",
  host: "fictionalclinic.example.com",
  label: "fictionalclinic.example.com",
  status: "active",
  platform: "wordpress",
  added: "seen",
  first_seen_at: NOW,
  last_seen_at: NOW,
  last_page: "https://fictionalclinic.example.com/book",
  last_lead_at: null,
  test: false,
  views: 120,
  forms: 2,
  fills: 4,
  leads: 3,
  blocked: 1,
  rate: 4 / 120,
  pages: [
    {
      path: "/book",
      title: "Book a consultation",
      views: 80,
      forms: 1,
      fills: 4,
      leads: 3,
      blocked: 1,
      rate: 0.05,
      last_day: "2026-10-30",
    },
  ],
  ...extra,
});

const card = (extra: Partial<Websites> = {}): Websites => ({
  on: true,
  key: KEY,
  script_url: "https://sx.example/sx.js",
  snippet: SNIPPET,
  period_days: 30,
  sites: [],
  views: 0,
  leads: 0,
  rate: null,
  now: NOW,
  ...extra,
});

let root: Root;
let host: HTMLDivElement;
let calls: { url: string; method: string; body: unknown }[];
let answers: Websites[];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  calls = [];
  answers = [card({ key: null, snippet: null })];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({
        url,
        method,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      if (url === "/v1/lead-desk/websites/start") answers = [card()];
      if (url.endsWith("/status") && method === "POST")
        answers = [
          card({ sites: [site({ status: "paused" })], now: answers[0].now }),
        ];
      if (url.endsWith("/check"))
        return json({
          host: "fictionalclinic.example.com",
          state: "blocked",
          platform: "shopify",
          tag_manager: false,
        });
      if (url.endsWith("/tags") && method === "PUT")
        answers = [
          card({ sites: [site({ tags: JSON.parse(String(init?.body)) })] }),
        ];
      if (url.endsWith("/test")) return json({ lead_id: "l1" }, 201);
      return json(answers.length > 1 ? answers.shift() : answers[0]);
    }),
  );
  vi.stubGlobal("open", vi.fn());
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

/** What a control says, without the marks a screen reader skips. */
const said = (item: Element | null) => {
  const copy = item?.cloneNode(true) as Element | undefined;
  copy
    ?.querySelectorAll('[aria-hidden="true"]')
    .forEach((mark) => mark.remove());
  return copy?.textContent?.trim();
};

const press = async (text: string) => {
  const button = [...document.querySelectorAll<HTMLElement>("button, a")].find(
    (item) => said(item) === text,
  );
  expect(button, text).toBeTruthy();
  await act(async () => button!.click());
  await settle();
};

it("starts with one action, and the sheet waits for the site to say hello", async () => {
  // The fixture site said hello at NOW; the card counts hellos from a minute before the tap.
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(NOW) });
  await act(async () => root.render(<WebsitesCard />));
  await settle();
  expect(host.textContent).toContain("Not connected");
  expect(host.textContent).toContain("Every form on your site becomes a lead");

  await press("Add website");
  expect(calls).toContainEqual({
    url: "/v1/lead-desk/websites/start",
    method: "POST",
    body: null,
  });
  const sheet = document.querySelector("dialog") as HTMLElement;
  expect(sheet.textContent).toContain("Where is your site made?");
  expect(sheet.textContent).toContain("Copy one thing");
  expect(sheet.querySelector("pre")?.textContent).toBe(SNIPPET);
  expect(sheet.textContent).toContain("Waiting for your site");
  // The builders' steps: WordPress first, Webflow on a tap.
  expect(sheet.textContent).toContain("WPCode");
  await press("Webflow");
  expect(sheet.textContent).toContain("Head code");

  // The site's first hello arrives: the sheet says so by itself.
  answers = [card({ sites: [site()], views: 1 })];
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3100);
  });
  await settle();
  expect(sheet.textContent).toContain(
    `We saw fictionalclinic.example.com at ${seenAt(NOW, new Date(NOW))}`,
  );
  expect(sheet.textContent).toContain("2 lead forms found");
  // The steps are done: they fold away until they are asked for.
  expect(sheet.textContent).not.toContain("Where is your site made?");
  await press("Show the line again");
  // The builder is found by itself only until someone picks one.
  expect(said(sheet.querySelector('[aria-checked="true"]'))).toBe("Webflow");
  // Right there: a test lead, and the site's tracking codes in its own sheet.
  await press("Send test lead");
  expect(calls).toContainEqual({
    url: "/v1/lead-desk/websites/s1/test",
    method: "POST",
    body: null,
  });
  expect(sheet.textContent).toContain("Sent, under Test leads");
  await press("Meta pixel, Google tag");
  expect(
    document.querySelector('input[aria-label="Meta pixel ID"]'),
  ).toBeTruthy();
});

const type = async (name: string, value: string) => {
  const input = document.querySelector<HTMLInputElement>(
    `input[aria-label="${name}"]`,
  )!;
  expect(input, name).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
};

it("says why a site isn't connected, by itself after a while, and picks its builder", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(NOW) });
  answers = [card()];
  await act(async () => root.render(<WebsitesCard />));
  await settle();
  await press("Add website");
  await type("Your site's address", "fictionalclinic.example.com");
  await press("Open site");
  expect(calls.some((call) => call.url.endsWith("/check"))).toBe(false);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(LOOK_AFTER_MS + 100);
  });
  await settle();
  expect(calls).toContainEqual({
    url: "/v1/lead-desk/websites/check",
    method: "POST",
    body: { address: "fictionalclinic.example.com" },
  });
  const sheet = document.querySelector("dialog") as HTMLElement;
  expect(sheet.textContent).toContain(
    "fictionalclinic.example.com blocks the line with its own security rule",
  );
  expect(sheet.textContent).toContain(
    "allow https://sx.example in script-src and connect-src",
  );
  expect(said(sheet.querySelector('[aria-checked="true"]'))).toBe("Shopify");
});

it("looks at the very page that was opened, not the home page", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(NOW) });
  answers = [card()];
  await act(async () => root.render(<WebsitesCard />));
  await settle();
  await press("Add website");
  await type("Your site's address", "fictionalclinic.example.com/offer");
  await press("Open site");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(LOOK_AFTER_MS + 100);
  });
  await settle();
  expect(calls).toContainEqual({
    url: "/v1/lead-desk/websites/check",
    method: "POST",
    body: { address: "fictionalclinic.example.com/offer" },
  });
});

it("one thing to copy: the line, a prompt, a command for code, or a message", async () => {
  const written = vi.fn(async () => undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText: written } });
  answers = [card()];
  await act(async () => root.render(<WebsitesCard />));
  await settle();
  await press("Add website");
  await press("Copy line");
  expect(written).toHaveBeenLastCalledWith(SNIPPET);
  await press("AI prompt");
  await press("Copy prompt");
  const line = {
    key: KEY,
    scriptUrl: "https://sx.example/sx.js",
    snippet: SNIPPET,
  };
  expect(written).toHaveBeenLastCalledWith(promptFor("wordpress", line));
  // A command only where there is a project folder to run it in.
  const names = () =>
    [...document.querySelectorAll("dialog button")].map((item) =>
      item.textContent?.trim(),
    );
  expect(names()).not.toContain("Command");
  await press("Next.js");
  await press("Command");
  await press("Copy command");
  expect(written).toHaveBeenLastCalledWith(
    `npx --yes https://sx.example/developers/connect-website.tgz ${KEY}`,
  );
  await press("Wix");
  expect(document.querySelector("dialog pre")?.textContent).toBe(SNIPPET);
});

it("tracking codes: IDs only, one save, and the same as another site in a tap", async () => {
  const tags = {
    meta_pixel: "123456789012345",
    google_analytics: null,
    google_ads: "AW-123456789",
    google_ads_label: "FictLabel_01",
  };
  answers = [
    card({
      sites: [
        site(),
        site({ site_id: "s2", host: "second.example.com", tags }),
      ],
    }),
  ];
  await act(async () => root.render(<WebsitesCard />));
  await settle();
  await act(async () =>
    host.querySelector<HTMLButtonElement>("ul button")!.click(),
  );
  await settle();
  const names = () =>
    [...document.querySelectorAll<HTMLButtonElement>("dialog button")].map(
      (item) => item.textContent?.trim(),
    );
  expect(names()).not.toContain("Save codes");
  await type("Meta pixel ID", "<script>alert(1)</script>");
  const save = () =>
    [...document.querySelectorAll<HTMLButtonElement>("dialog button")].find(
      (item) => item.textContent?.trim() === "Save codes",
    )!;
  expect(save().disabled).toBe(true);
  expect(document.body.textContent).toContain("Only the ID: 15 or 16 digits");
  await type("Meta pixel ID", "");
  await press("Same as second.example.com");
  await press("Save codes");
  expect(calls).toContainEqual({
    url: "/v1/lead-desk/websites/s1/tags",
    method: "PUT",
    body: tags,
  });
  expect(names()).not.toContain("Save codes");
});

it("each builder's line, prompt and message carry this organisation's key", () => {
  const line = {
    key: KEY,
    scriptUrl: "https://sx.example/sx.js",
    snippet: SNIPPET,
  };
  for (const builder of BUILDERS) {
    expect(lineFor(builder.id, line)).toContain(KEY);
    const prompt = promptFor(builder.id, line);
    expect(prompt).toContain(lineFor(builder.id, line));
    expect(prompt).toContain("?sx_check=1");
    expect(messageFor(builder.id, line)).toContain(KEY);
    expect(builder.steps.length).toBeGreaterThan(1);
  }
  // Tag Manager drops data-key from a plain script tag, so its code sets it itself.
  expect(lineFor("gtm", line)).toContain(`s.setAttribute("data-key","${KEY}")`);
  expect(lineFor("nextjs", line)).toMatch(/async \/>$/);
  expect(commandFor(line)).toContain(KEY);
});

it("why, in plain words, and IDs of the wrong shape", () => {
  const found = {
    host: "a.example.com",
    platform: null,
    tag_manager: false,
  };
  const words = (
    state: Parameters<typeof checkWords>[0]["state"],
    gtm = false,
  ) =>
    checkWords(
      { ...found, state, tag_manager: gtm },
      "https://sx.example/sx.js",
    );
  expect(words("no_line").title).toBe("The line isn't on a.example.com yet");
  expect(words("no_line", true).next).toContain("Publish the container");
  expect(words("other_key").title).toContain("another key");
  expect(words("found").next).toContain("ad blocker");
  expect(words("unreachable").title).toContain("didn't open");
  expect(codeProblem("google_ads", "AW-123456789/FictLabel_01")).toBeNull();
  expect(codeProblem("google_ads", "GTM-ABC")).toContain("AW-");
  expect(codeProblem("google_analytics", "g-ab12cd34ef")).toBeNull();
  expect(codeProblem("google_ads_label", "a b")).toContain("after the /");
  expect(codeProblem("meta_pixel", "")).toBeNull();
});

it("opening the site adds it and opens it with the check", async () => {
  answers = [card()];
  await act(async () => root.render(<WebsitesCard />));
  await settle();
  await press("Add website");
  const input = document.querySelector<HTMLInputElement>(
    'input[aria-label="Your site\'s address"]',
  )!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    setter.call(input, "www.FictionalClinic.example.com");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Open site");
  expect(window.open).toHaveBeenCalledWith(
    "https://www.fictionalclinic.example.com/?sx_check=1",
    "_blank",
    "noopener",
  );
  expect(calls).toContainEqual({
    url: "/v1/lead-desk/websites",
    method: "POST",
    body: { address: "www.fictionalclinic.example.com" },
  });
});

it("lists each site with its leads and opens its pages, test lead and pause", async () => {
  answers = [card({ sites: [site()], views: 120, leads: 3, rate: 4 / 120 })];
  await act(async () => root.render(<WebsitesCard />));
  await settle();
  expect(host.textContent).toContain("1 live");
  const row = host.querySelector("ul button") as HTMLButtonElement;
  expect(row.textContent).toContain("fictionalclinic.example.com");
  expect(row.textContent).toContain("Live · seen");
  expect(row.textContent).toContain("3 leads");
  expect(row.textContent).toContain("3.3% filled");
  expect(host.textContent).toContain(
    "120 visits · 3 new leads · 3.3% filled a form",
  );

  await act(async () => row.click());
  await settle();
  const sheet = [...document.querySelectorAll("dialog")].find((item) =>
    item.textContent?.includes("Book a consultation"),
  ) as HTMLElement;
  expect(sheet.textContent).toContain("/book · 80 visits · 1 form");
  expect(sheet.textContent).toContain("1 bot fill turned away");
  expect(sheet.textContent).toContain("built with WordPress");

  await press("Send test lead");
  expect(calls).toContainEqual({
    url: "/v1/lead-desk/websites/s1/test",
    method: "POST",
    body: null,
  });
  await press("Pause");
  expect(calls).toContainEqual({
    url: "/v1/lead-desk/websites/s1/status",
    method: "POST",
    body: { status: "paused" },
  });
  expect(sheet.textContent).toContain("Resume");

  await press("Remove this site");
  expect(sheet.textContent).toContain("Leads already here stay.");
  expect(calls.some((call) => call.method === "DELETE")).toBe(false);
});

it("a malformed answer is no answer", () => {
  expect(() => websitesFrom({ sources: [] })).toThrow();
  expect(() => websitesFrom({ ...card(), sites: [{ host: "x" }] })).toThrow();
  expect(websitesFrom(card()).key).toBe(KEY);
});

it("words, numbers and addresses", () => {
  const now = new Date(NOW);
  expect(percent(null)).toBe("–");
  expect(percent(0)).toBe("0%");
  expect(percent(0.0333)).toBe("3.3%");
  expect(percent(0.25)).toBe("25%");
  expect(siteLine(site({ last_seen_at: null }), now)).toBe(
    "Waiting for the first visit",
  );
  expect(siteLine(site({ status: "paused" }), now)).toBe(
    "Paused · its forms add no leads",
  );
  expect(siteLine(site({ forms: 0 }), now)).toMatch(/no lead forms seen yet$/);
  expect(seenAt("2026-10-29T05:12:00.000Z", now)).toMatch(/^Yesterday /);
  expect(seenAt("2026-10-20T05:12:00.000Z", now)).toBe("20 Oct");
  expect(checkAddress("fictionalclinic.example.com/offer")).toBe(
    "https://fictionalclinic.example.com/offer?sx_check=1",
  );
  expect(checkAddress("not a site")).toBeNull();
  expect(checkAddress("")).toBeNull();
  expect(
    seenSince(
      [
        site({ last_seen_at: "2026-10-30T05:00:00.000Z" }),
        site({ site_id: "s2" }),
      ],
      new Date(NOW).getTime() - 60_000,
    )?.site_id,
  ).toBe("s2");
  expect(seenSince([site()], new Date(NOW).getTime() + 1)).toBeUndefined();
  const mail = decodeURIComponent(
    mailFor(
      messageFor("webflow", {
        key: KEY,
        scriptUrl: "https://sx.example/sx.js",
        snippet: SNIPPET,
      }),
    ),
  );
  expect(mail).toContain(SNIPPET);
  expect(mail).toContain("just before </head>");
});
