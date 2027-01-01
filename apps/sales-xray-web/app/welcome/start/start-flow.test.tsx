// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { forgetTestsForTest } from "../../companies/my-companies";
import { CompanyServer } from "../company/test-server";
import { SetupFlow } from "../setup-flow";
import { nameOfWebsite, websiteIn } from "./start-client";
import { CompaniesServer, StartServer } from "./test-server";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../model/model-world", () => ({ ModelWorld: () => null }));

// A new company's one way: its name or website, what we find, the brain, the
// first leads.
const TRADES =
  "../../packages/python/ac_platform/lead_desk/company_profile/trades.json";
const PERSONAL = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const ORG = "9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b";
const FIRST = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";

let root: Root;
let host: HTMLDivElement;
let start: StartServer;
let profile: CompanyServer;
let mine: CompaniesServer;
let places: { tenant_id: string; name: string }[];
let sent: { path: string; body?: unknown }[];
let assign: ReturnType<typeof vi.spyOn>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  start = new StartServer();
  profile = new CompanyServer(TRADES);
  mine = new CompaniesServer([], ORG);
  places = [];
  sent = [];
  forgetTestsForTest();
  window.localStorage.clear();
  assign = vi
    .spyOn(window.location, "assign")
    .mockImplementation(() => undefined);
  vi.spyOn(window.location, "replace").mockImplementation(() => undefined);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo, init?: RequestInit) => {
      const path = String(input).split("?")[0];
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (method !== "GET") sent.push({ path, body });
      const after = (prefix: string) =>
        path.startsWith(prefix) ? path.slice(prefix.length) : null;
      const say = (said: { status: number; body: unknown }) =>
        json(said.body, said.status);
      const way = after("/v1/lead-desk/company-start");
      if (way !== null) return say(start.handle(method, way, body));
      const own = after("/v1/lead-desk/company-profile");
      if (own !== null) return say(profile.handle(method, own, body));
      const brain = /\/(answers|skips)\/q\d+$/.exec(path);
      if (brain) return say(start.brain(method, brain[0])!);
      const companies = after("/v1/me/companies");
      if (companies !== null) return say(mine.handle(method, companies, body));
      if (path === "/v1/me/workspaces")
        return json({
          person_id: "p",
          session_id: "s",
          selected_tenant_id: places[0]?.tenant_id ?? PERSONAL,
          workspaces: [],
        });
      if (path === "/v1/me/sales-xray-workspaces")
        return json({
          selected_tenant_id: places[0]?.tenant_id ?? PERSONAL,
          workspaces: [
            {
              tenant_id: PERSONAL,
              kind: "personal",
              name: "Personal",
              role: null,
              sales_xray_enabled: true,
            },
            ...places.map((place) => ({
              ...place,
              kind: "organisation",
              role: "owner",
              sales_xray_enabled: true,
            })),
          ],
        });
      if (path === "/v1/me/sales-xray-profile")
        return json({
          name: "Asha Rao",
          email: "asha@neelmoti.example",
          phone_number_e164: null,
          phone_verified: false,
          profile_complete: true,
          revision: 1,
        });
      if (path === "/v1/organisation/invites") return json({ invites: [] });
      if (path === "/v1/organisation" && method === "POST") {
        places.unshift({ tenant_id: ORG, name: body.name });
        mine.companies.push({
          id: ORG,
          name: body.name,
          role: "owner",
          test: body.test === true,
        });
        return json({ tenant_id: ORG, name: body.name });
      }
      if (path === "/v1/context") return json({ tenant_id: body.tenant_id });
      return json({}, 404);
    }),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const settle = () =>
  act(async () => {
    for (let index = 0; index < 30; index += 1) await Promise.resolve();
  });
const heading = () => host.querySelector("h1")?.textContent;
const find = (name: string) =>
  [...host.querySelectorAll("button")].find(
    (item) =>
      item.textContent?.trim() === name ||
      item.getAttribute("aria-label")?.startsWith(name),
  );
async function press(...names: string[]) {
  for (const name of names) {
    const button = find(name);
    if (!button) throw new Error(`Missing button: ${name}`);
    await act(async () => button.click());
    await settle();
  }
}
async function type(value: string) {
  const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    "input, textarea",
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field),
      "value",
    )!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function open(query = "") {
  window.history.replaceState(null, "", `/welcome${query}`);
  await act(async () => root.render(<SetupFlow />));
  await settle();
}
const facts = () =>
  [...host.querySelectorAll('[role="checkbox"]')].map((tick) => [
    tick.getAttribute("aria-label"),
    tick.getAttribute("aria-checked"),
  ]);
const wrote = (part: string) =>
  sent
    .filter(({ path }) => path.includes(part))
    .map(({ path, body }) => [path.split(part)[1], body]);

it("goes from a website to its facts, the brain's questions and the first leads", async () => {
  await open();
  expect(heading()).toBe("Business name or website");
  await type("https://www.neelmoti-homes.example/about");
  await press("Next");

  // The address names the company, and is read at once.
  expect(sent[0]).toEqual({
    path: "/v1/organisation",
    body: { name: "Neelmoti Homes" },
  });
  expect(wrote("/company-start")).toEqual([
    ["/find", { address: "https://www.neelmoti-homes.example/about" }],
    ["/find/more", {}],
  ]);
  expect(heading()).toBe("What we found");
  expect(host.textContent).toContain("2 of 4");
  expect(host.textContent).toContain("4 Baner Road, Pune 411045");
  expect(facts()).toHaveLength(7);
  expect(facts().every(([, on]) => on === "true")).toBe(true);

  // One is left out, one is corrected in its place.
  await press("Keep email");
  expect(find("Keep these 6")).toBeDefined();
  await press("Phone: +91 98765 00001");
  await type("+91 98765 00002");
  await press("Save");
  expect(host.textContent).toContain("+91 98765 00002");
  await press("Keep these 6");

  expect(host.textContent).toContain("3 of 4");
  expect(heading()).toBe("Who buys from you most often, and why?");
  await type("Families moving to Pune for work");
  await press("Next");
  expect(heading()).toBe("What do people ask before they pay?");
  await press("Skip", "Skip");
  expect(heading()).toBe("Your brain knows 7 things");
  await press("First leads");

  expect(host.textContent).toContain("4 of 4");
  expect(heading()).toBe("What do you sell?");
  expect(start.step).toBe("leads");
});

it("goes on where it was left, and back one page at a time", async () => {
  places = [{ tenant_id: ORG, name: "Neelmoti Homes" }];
  start = new StartServer("brain");
  await open("?sell=1");
  expect(heading()).toBe("Who buys from you most often, and why?");
  await press("Back");
  expect(heading()).toBe("What we found");
  await press("Later");
  expect(assign).toHaveBeenCalledWith("/dashboard");
  expect(start.step).toBe("brain");
  // Home has the way back from its first paint.
  expect(window.localStorage.getItem("sx:what-you-sell")).toContain(
    "Finish setting up your company",
  );
});

it("asks whether a page it only guessed is theirs before keeping a word of it", async () => {
  start = new StartServer("found", "guessed");
  await open();
  await type("Neelmoti Homes");
  await press("Next");
  expect(wrote("/company-start")[0]).toEqual(["/find", {}]);
  expect(heading()).toBe("Is this you?");
  expect(facts()).toEqual([]);
  await press("Not us");
  expect(heading()).toBe("Tell us about Neelmoti Homes");
  expect(host.textContent).not.toContain("Baner");
  // Nothing found is no dead end: they say it themselves.
  await press("What do you do?");
  await type("Flats in Pune");
  await press("Save");
  expect(facts()).toEqual([["Keep what you do", "true"]]);
  await press("Keep this");
  expect(host.textContent).toContain("Founders Brain");
});

it("keeps going when the website cannot be read", async () => {
  start = new StartServer("found", "down");
  await open();
  await type("neelmoti.example");
  await press("Next");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Try again in a moment.",
  );
  expect(heading()).toBe("Tell us about Neelmoti");
  await press("Next");
  expect(host.textContent).toContain("3 of 4");
});

it("makes one more company, and says on every page that it is a test", async () => {
  places = [{ tenant_id: FIRST, name: "Neelmoti Homes" }];
  await open("?company=new&test=1");
  expect(heading()).toBe("Business name or website");
  // Their work address is their first company's: it names no second one.
  expect(host.querySelector("input")?.value).toBe("");
  expect(find("Just my own calls")).toBeUndefined();
  expect(host.querySelector('[role="switch"]')?.textContent).toBe(
    "Just a test",
  );
  await type("Trying it out");
  await press("Next");
  expect(sent[0]).toEqual({
    path: "/v1/organisation",
    body: { name: "Trying it out", test: true },
  });
  expect(host.querySelector("em")?.textContent).toBe("Test");
  await press("Keep these 7");
  expect(host.querySelector("em")?.textContent).toBe("Test");
});

it("opens a company from before this at what it sells, as it always did", async () => {
  places = [{ tenant_id: ORG, name: "Neelmoti Homes" }];
  start = new StartServer(null);
  await open("?sell=1");
  expect(heading()).toBe("What do you sell?");
  expect(host.textContent).toContain("1 of 3");
});

it("tells a website from a name", () => {
  for (const website of [
    "neelmoti.example",
    "www.neelmoti-homes.in",
    "https://neelmoti.co.in/about?x=1",
    "NEELMOTI.COM",
  ])
    expect(websiteIn(website), website).toBe(website);
  for (const name of [
    "Neelmoti Homes",
    "Dr. Rao",
    "A.B. Traders",
    "asha@neelmoti.in",
    "Neelmoti Pvt.Ltd",
    "3.5",
  ])
    expect(websiteIn(name), name).toBeNull();
  expect(nameOfWebsite("https://www.neelmoti-homes.in/x")).toBe(
    "Neelmoti Homes",
  );
});
