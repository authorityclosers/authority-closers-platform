// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { takeBlankLeadAsk } from "../../leads/leads-client";
import { SetupFlow } from "../setup-flow";
import { readSetupMark } from "../setup-state";
import { findTrades, type TradeOption } from "./company-client";
import { CompanyServer } from "./test-server";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const notices = vi.hoisted(() => [] as { title: string; message?: string }[]);
vi.mock("../../notice-center", async (real) => ({
  ...(await real<typeof import("../../notice-center")>()),
  notify: (notice: { title: string; message?: string }) => notices.push(notice),
}));
// The scene has its own tests; here only what it is told.
const model = vi.hoisted(() => ({ shown: {} as Record<string, unknown> }));
vi.mock("../model/model-world", () => ({
  ModelWorld: (props: Record<string, unknown>) => {
    model.shown = props;
    return null;
  },
}));

// What a company sells, asked on the website after its name.
const TRADES =
  "../../packages/python/ac_platform/lead_desk/company_profile/trades.json";
const PERSON = "6f4b8f9e-1c2d-4e5f-8a9b-0c1d2e3f4a5b";
const PERSONAL = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const ORG = "9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b";

let root: Root;
let host: HTMLDivElement;
let server: CompanyServer;
let exists: boolean;
let sent: { method: string; path: string; body?: unknown; by?: string }[];
/** The next write is answered with this. */
let refuse: { status: number; detail?: string } | null;
let assign: ReturnType<typeof vi.spyOn>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  server = new CompanyServer(TRADES);
  exists = false;
  sent = [];
  refuse = null;
  notices.length = 0;
  window.localStorage.clear();
  window.history.replaceState(null, "", "/welcome");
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
      const by = new Headers(init?.headers).get("x-lead-desk-sender");
      if (method !== "GET") sent.push({ method, path, body, by: by ?? "" });
      const own = path.indexOf("/company-profile");
      if (own > 0) {
        if (method !== "GET" && refuse) {
          const { status, detail } = refuse;
          refuse = null;
          return json({ detail }, status);
        }
        const answer = server.handle(method, path.slice(own + 16), body);
        return json(answer.body, answer.status);
      }
      if (path === "/v1/me/workspaces")
        return json({ person_id: PERSON, session_id: "s", workspaces: [] });
      if (path === "/v1/me/sales-xray-workspaces")
        return json({
          selected_tenant_id: exists ? ORG : PERSONAL,
          workspaces: [
            {
              tenant_id: PERSONAL,
              kind: "personal",
              name: "Personal",
              role: null,
              sales_xray_enabled: true,
            },
            ...(exists
              ? [
                  {
                    tenant_id: ORG,
                    kind: "organisation",
                    name: server.company,
                    role: "owner",
                    sales_xray_enabled: true,
                  },
                ]
              : []),
          ],
        });
      if (path === "/v1/organisation/invites") return json({ invites: [] });
      if (path === "/v1/organisation" && method === "POST") {
        exists = true;
        return json({ tenant_id: ORG, name: server.company });
      }
      if (path === "/v1/context") return json({ tenant_id: ORG });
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
    for (let index = 0; index < 20; index += 1) await Promise.resolve();
  });
/** What is said out loud as a problem now. */
const alerts = () =>
  [...host.querySelectorAll('[role="alert"]')]
    .map((node) => node.textContent)
    .filter(Boolean);
const heading = () => host.querySelector("h1")?.textContent;
const buttons = () => Array.from(document.querySelectorAll("button"));
const find = (name: string) =>
  buttons().find(
    (item) =>
      item.textContent?.trim() === name ||
      item.getAttribute("aria-label") === name,
  );
async function press(...names: string[]) {
  for (const name of names) {
    const button = find(name);
    if (!button) throw new Error(`Missing button: ${name}`);
    await act(async () => button.click());
    await settle();
  }
}
async function type(selector: string, value: string) {
  const field = document.querySelector<HTMLInputElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const answers = () =>
  sent
    .filter((item) => item.path.includes("/company-profile"))
    .map((item) => [item.path.split("/company-profile/")[1], item.body]);
/** The builder's stages, as the path screen has them. */
const STAGES = [
  "New enquiry",
  "Not connected",
  "Contacted",
  "Site visit booked",
  "Site visit done",
  "Negotiation",
  "Booked",
  "Lost",
];
async function open(query = "") {
  window.history.replaceState(null, "", `/welcome${query}`);
  await act(async () => root.render(<SetupFlow />));
  await settle();
}
/** From the sign-up's first question to "What do you sell?". */
async function toSells() {
  await open();
  // The set-up begins with the name: there is no question before it.
  expect(heading()).toBe("Business name or website");
  expect(find("Back")).toBeUndefined();
  await type("input", server.company);
  await press("Next");
}

const creationKeys = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => String(url) === "/v1/organisation")
    .map(([, init]) => new Headers(init?.headers).get("Idempotency-Key"));

it("creates once per name, keeps the same key on a retry, and says why it failed", async () => {
  await open();
  await type("input", " B ");
  await press("Next");
  expect(host.textContent).toContain("Use 2 to 80 letters.");
  expect(creationKeys()).toEqual([]);

  await type("input", "  Bright   Homes  ");
  const detail = "Verify your email before creating an organisation.";
  vi.mocked(fetch).mockResolvedValueOnce(json({ detail }, 403));
  await press("Next");
  expect(alerts()).toContain(detail);
  const [key] = creationKeys();
  expect(key).toMatch(/^[0-9a-f-]{36}$/);
  await press("Next");
  expect(creationKeys()).toEqual([key, key]);
  expect(sent).toContainEqual(
    expect.objectContaining({
      path: "/v1/organisation",
      body: { name: "Bright Homes" },
    }),
  );
  expect(heading()).toBe("What do you sell?");
});

it("sends one request with its command id when Create is pressed twice at once", async () => {
  await open();
  await type("input", server.company);
  const form = host.querySelector("form")!;
  await act(async () => {
    for (let tap = 0; tap < 2; tap += 1)
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
  });
  await settle();
  expect(creationKeys()).toHaveLength(1);
  expect(creationKeys()[0]).toMatch(/^[0-9a-f-]{36}$/);
  expect(sent.filter(({ path }) => path === "/v1/context")).toHaveLength(1);
  expect(heading()).toBe("What do you sell?");
});

it("asks what a new company sells and puts its own stages in place", async () => {
  await toSells();
  expect(heading()).toBe("What do you sell?");
  expect(host.querySelectorAll("[data-trade]")).toHaveLength(9);
  expect(model.shown).toMatchObject({ world: null, stage: "nothing" });

  await press("Property");
  expect(heading()).toBe("Which is closest?");
  expect(model.shown).toMatchObject({ world: "property", stage: "chosen" });
  await press("Builder");

  expect(heading()).toBe("What does one flat sell for?");
  // A property's keys start in lakh.
  expect(find("Lakh")?.getAttribute("aria-pressed")).toBe("true");
  expect(find("Next")?.disabled).toBe(true);
  await press("6", "5", "to", "8", "5");
  expect(model.shown).toMatchObject({ price: "₹65 to\u00a085\u00a0lakh" });
  await press("Next");

  expect(heading()).toBe("Your sales path is built");
  const steps = Array.from(host.querySelectorAll("ol li"), (item) =>
    item.textContent?.trim(),
  );
  // The sale on top, and no side ways: "Not connected", "Lost".
  expect(steps).toEqual([
    "Booked",
    "Negotiation",
    "Site visit done",
    "Site visit bookedGood call",
    "Contacted",
    "New enquiry",
  ]);
  await press("Use this");

  expect(heading()).toBe("Neelmoti Homes is ready");
  expect(answers()).toEqual([
    ["answers/sells", { trade: "property" }],
    // Each says which question it answers: another phone may change it.
    ["answers/closest", { branch: "builder", trade: "property" }],
    [
      "answers/usual_sale",
      {
        low: 6_500_000,
        high: 8_500_000,
        count: "once",
        asked: "What does one flat sell for?",
      },
    ],
    ["use", { expected_version: 1, stages: [...STAGES] }],
  ]);
  await press("Add a lead");
  expect(assign).toHaveBeenCalledWith("/leads");
  expect(takeBlankLeadAsk()).toBe(true);
});

it("changes a stage: its name, the good call, out and back in", async () => {
  await toSells();
  await press("Property", "Builder", "Later");
  const openStep = async (name: string) => {
    const step = Array.from(
      host.querySelectorAll<HTMLButtonElement>("ol button"),
    ).find((item) => item.textContent?.includes(name))!;
    await act(async () => step.click());
    await settle();
  };
  await openStep("Contacted");
  await type('[aria-label="Name of this stage"]', "First talk");
  await press("Save");
  expect(answers().at(-1)).toEqual([
    "answers/path",
    {
      labels: { contacted: "First talk" },
      removed: [],
      stages: STAGES,
    },
  ]);
  await openStep("Negotiation");
  await press("Take it out");
  // The whole change goes each time: the new name stays.
  expect(answers().at(-1)).toEqual([
    "answers/path",
    expect.objectContaining({
      labels: { contacted: "First talk" },
      removed: ["negotiation"],
    }),
  ]);
  expect(host.querySelector("ol")?.textContent).not.toContain("Negotiation");
  await press("Negotiation");
  expect(answers().at(-1)).toEqual([
    "answers/path",
    expect.objectContaining({
      labels: { contacted: "First talk" },
      removed: [],
    }),
  ]);
  await openStep("Site visit done");
  await press("A good call should end here");
  expect(answers().at(-1)).toEqual([
    "answers/good_call",
    expect.objectContaining({ key: "site_visit_done" }),
  ]);
  expect(host.querySelector("[data-good]")?.textContent).toContain(
    "Site visit done",
  );
});

it("skips a question with Later, and everything if asked to", async () => {
  await toSells();
  await press("Later");
  expect(heading()).toBe("What is one usual sale worth?");
  await press("Later");
  expect(heading()).toBe("Neelmoti Homes is ready");
  // Nothing was put in place: the company is as a company is today.
  expect(answers()).toEqual([
    ["answers/sells", { later: true }],
    ["answers/usual_sale", { later: true }],
  ]);
  await press("Home");
  expect(assign).toHaveBeenCalledWith("/dashboard");
});

it("leaves the stages alone when the path is for later", async () => {
  await toSells();
  await press("Property", "Builder", "Later", "Later");
  expect(assign).toHaveBeenCalledWith("/dashboard");
  expect(server.choice).toBe("open");
});

it("goes back one question at a time and keeps what was said", async () => {
  await toSells();
  await press("Property", "Builder");
  await press("Back");
  await settle();
  expect(heading()).toBe("Which is closest?");
  expect(find("Builder")?.getAttribute("aria-pressed")).toBe("true");
  await press("Back");
  await settle();
  expect(heading()).toBe("What do you sell?");
  await press("Back");
  await settle();
  expect(heading()).toBe("Business name or website");
  // It exists now: Next goes on and makes no second one.
  await press("Next");
  expect(heading()).toBe("What does one flat sell for?");
  expect(sent.filter((item) => item.path === "/v1/organisation")).toHaveLength(
    1,
  );
});

it("stays on the question when a save is refused, and says why", async () => {
  await toSells();
  refuse = { status: 403, detail: "Only an owner can change this." };
  await press("Clinic");
  expect(heading()).toBe("What do you sell?");
  expect(alerts()).toEqual(["Not saved. Only an owner can change this."]);
  await press("Clinic");
  expect(heading()).toBe("Which is closest?");
  expect(alerts()).toEqual([]);
});

it("finds a trade by the words people use, and takes their own", async () => {
  await toSells();
  await press("Something else");
  // The nine behind the sheet are found by typing, not listed again.
  const listed = () =>
    Array.from(
      document.querySelectorAll('ul[aria-label="Kinds of business"] li'),
      (row) => row.textContent,
    );
  expect(listed()).toContain("Travel");
  expect(listed()).not.toContain("Loans");
  await type('[type="search"]', "home loan");
  await settle();
  expect(listed()[0]).toBe("Loans");
  await type('[type="search"]', "gym");
  await settle();
  await press("Gym & wellness");
  // No kinds of gym to choose from: straight to the price, by the month too.
  expect(heading()).toBe("What does one membership cost?");
  await press("A month", "9", "0", "0", "Next");
  expect(answers().at(-1)).toEqual([
    "answers/usual_sale",
    { low: 900, count: "month", asked: "What does one membership cost?" },
  ]);
  expect(model.shown).toMatchObject({ world: "neutral" });
});

it("takes a kind from the list with Done, and own words only when none fits", async () => {
  const done = async (words: string) => {
    await type('[type="search"]', words);
    await settle();
    await act(async () => {
      document
        .querySelector('[type="search"]')!
        .closest("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    });
    await settle();
  };
  await toSells();
  await press("Something else");
  // Several fit, or one only partly: nothing is taken for them.
  const before = answers().length;
  await done("furniture");
  await done("insurance brokers");
  expect(answers()).toHaveLength(before);
  expect(document.activeElement?.textContent).toBe("Insurance");
  await done("flat");
  expect(answers().at(-1)).toEqual(["answers/sells", { trade: "property" }]);
});

it("works fully for a business that is on no list", async () => {
  await toSells();
  await press("Something else");
  await type('[type="search"]', "  Handmade   candles ");
  await settle();
  await press("Use “Handmade candles”");
  expect(answers().at(-1)).toEqual([
    "answers/sells",
    { trade: "other", words: "Handmade candles" },
  ]);
  expect(heading()).toBe("What is one usual sale worth?");
  await press("Later", "Use this");
  expect(heading()).toBe("Neelmoti Homes is ready");
});

it("says that the second amount is lower before it is sent", async () => {
  await toSells();
  await press("Property", "Builder", "8", "5", "to", "6", "5", "Next");
  expect(heading()).toBe("What does one flat sell for?");
  expect(alerts()).toEqual(["The second amount is lower."]);
  expect(answers()).toHaveLength(2);
});

it("types the price on a computer's keyboard", async () => {
  await toSells();
  await press("Property", "Builder");
  const key = (name: string) =>
    act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: name }));
    });
  for (const each of ["4", "5", "0", "Backspace", "-", "6", "0"])
    await key(each);
  expect(model.shown).toMatchObject({ price: "₹45 to\u00a060\u00a0lakh" });
  // A key clicked with the mouse does not keep the focus: Enter is "Next".
  const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
  document
    .querySelector('[data-sx-feature="welcome_company_price_key"]')!
    .dispatchEvent(down);
  expect(down.defaultPrevented).toBe(true);
  await key("Enter");
  await settle();
  expect(heading()).toBe("Your sales path is built");
});

it("goes on at the question another device stopped at", async () => {
  exists = true;
  server.handle("PUT", "/answers/sells", { trade: "solar" });
  await open("?sell=1");
  expect(heading()).toBe("Which is closest?");
  expect(model.shown).toMatchObject({ world: "solar", name: "Neelmoti Homes" });
  // Back from where this visit began goes to the question before.
  await press("Back");
  expect(heading()).toBe("What do you sell?");
  await press("Back");
  expect(assign).toHaveBeenCalledWith("/dashboard");
});

it("saves no answer to a question another phone has changed meanwhile", async () => {
  exists = true;
  server.handle("PUT", "/answers/sells", { trade: "property" });
  server.handle("PUT", "/answers/closest", { branch: "builder" });
  await open("?sell=1");
  await press("6", "5");
  // The other phone says it is a gym after all.
  server.handle("PUT", "/answers/sells", { trade: "gym" });
  await press("Next");
  expect(server.answers.usual_sale).toBeUndefined();
  // The question of now stands here, empty, and says why.
  expect(heading()).toBe("What does one membership cost?");
  expect(alerts()).toEqual([
    "Not saved. This was changed on another phone. Look again.",
  ]);
  expect(find("Next")?.disabled).toBe(true);
  await press("Later");
  expect(heading()).toBe("Your sales path is built");

  // The same for the stages: a loan agent's never come from a gym's screen.
  server.handle("PUT", "/answers/sells", { trade: "loans" });
  await press("Use this");
  expect(server.choice).toBe("open");
  expect(host.querySelector("ol")?.textContent).toContain("Sent to lender");
  expect(alerts()).toHaveLength(1);
});

it("says for which company it answers, and saves nothing in another", async () => {
  await toSells();
  await press("Clinic");
  expect(sent.at(-1)?.by).toBe(`${PERSON}:${ORG}`);
  refuse = { status: 425, detail: "It is saved once you are back there." };
  await press("Dental");
  // Nothing waits here to be saved later: no promise that it does.
  expect(alerts()).toEqual([
    "Not saved. You’re in another company now. Open this page again.",
  ]);
});

it("leaves the question about their own role and photo to the next sign-in", async () => {
  await toSells();
  await press("Later", "Later", "Home");
  expect(assign).toHaveBeenCalledWith("/dashboard");
  expect(readSetupMark(PERSON)).toBeNull();
  // Without a company it is behind them, as before.
  await act(async () => root.unmount());
  root = createRoot(host);
  exists = false;
  await open();
  await press("Later");
  expect(readSetupMark(PERSON)).toBe("skipped");
});

it("keeps the stages of a company that has its own, unless it says new", async () => {
  exists = true;
  server = new CompanyServer(TRADES, "Old Oak Homes", "stages");
  await open("?sell=1");
  await press("Property", "Builder", "Later");
  expect(heading()).toBe("Keep your own stages?");
  expect(host.querySelector("ol")?.textContent).toContain("Deal closed");
  expect(find("Keep mine")).toBeTruthy();
  await press("New");
  expect(host.querySelector("ol")?.textContent).toContain("Site visit done");
  await press("Use this");
  expect(answers().at(-1)).toEqual([
    "use",
    { expected_version: 1, replace_mine: true, stages: STAGES },
  ]);
});

it("offers no other stages to a company with leads in its own", async () => {
  exists = true;
  server = new CompanyServer(TRADES, "Old Oak Homes", "leads");
  await open("?sell=1");
  await press("Property", "Builder", "Later");
  expect(heading()).toBe("Your stages stay");
  expect(find("New")).toBeUndefined();
  await press("Keep mine");
  expect(answers().at(-1)).toEqual(["keep", {}]);
  expect(heading()).toBe("Old Oak Homes is ready");
});

it("goes back Home with Later when it was opened from there", async () => {
  exists = true;
  await open("?sell=1");
  await press("Later");
  expect(answers()).toEqual([["answers/sells", { later: true }]]);
  expect(assign).toHaveBeenCalledWith("/dashboard");
});

it("offers to try again when the questions don't load", async () => {
  exists = true;
  const whole = server.handle.bind(server);
  let down = true;
  server.handle = (...asked) =>
    down ? { status: 503, body: {} } : whole(...asked);
  await open("?sell=1");
  expect(heading()).toBe("This didn’t load");
  down = false;
  await press("Try again");
  expect(heading()).toBe("What do you sell?");
});

it("starts without a business from the first page", async () => {
  await open();
  await press("Just my own calls");
  expect(heading()).toBe("Start with one call");
  expect(sent).toEqual([
    expect.objectContaining({
      path: "/v1/context",
      body: { tenant_id: PERSONAL },
    }),
  ]);
});

it("asks the same in the phone apps", async () => {
  vi.stubGlobal("SXPhone", {});
  await open();
  expect(heading()).toBe("Business name or website");
  expect(host.textContent).toContain("1 of 4");
});

it("searches names first, then the words people use", () => {
  const { trades } = server.handle("GET", "/trades").body as {
    trades: TradeOption[];
  };
  const names = (typed: string) => findTrades(trades, typed).map((t) => t.id);
  expect(names("solar")[0]).toBe("solar");
  expect(names("flat")).toContain("property");
  // In their own letters too, however the keyboard writes them.
  expect(names("फ्लॅट")).toEqual(["property"]);
  expect(names("विमा")).toEqual(["insurance"]);
  expect(names("गाड़ी".normalize("NFD"))).toEqual(["vehicles"]);
  expect(names("handmade candles")).toEqual([]);
  // More words than the list knows: the trade that has most of them.
  expect(names("insurance agent")).toEqual(["insurance"]);
  expect(names("flats in Pune")).toEqual(["property"]);
  expect(names("packers and movers")).toEqual(["logistics"]);
  expect(names("interior designer")[0]).toBe("interiors");
  expect(names("in and of")).toEqual([]);
  // A showroom before the loan for a vehicle.
  expect(names("vehicle")).toEqual(["vehicles", "loans"]);
  expect(names("vehicles")).toEqual(["vehicles", "loans"]);
  // "Something else" is its own line, never a match.
  expect(names("")).not.toContain("other");
  expect(names("")).toHaveLength(trades.length - 1);
});
