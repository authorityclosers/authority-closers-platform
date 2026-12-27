// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { CompanyServer } from "../welcome/company/test-server";
import { AskedScreen } from "./asked-screen";
import type { TrainingView } from "./client";
import { forgetTraining } from "./store";
import { TrainingServer, type Known } from "./test-server";
import { TrainingFlow } from "./training-flow";
import { hubSays, TrainingHub } from "./training-hub";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const where = vi.hoisted(() => ({
  path: "/settings/ai-replies/train",
  search: "",
  gone: [] as string[],
}));
vi.mock("next/navigation", () => ({
  usePathname: () => where.path,
  useSearchParams: () => new URLSearchParams(where.search),
  useRouter: () => ({
    replace: (href: string) => where.gone.push(href),
    push: (href: string) => where.gone.push(href),
  }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
const notices = vi.hoisted(() => [] as { title: string }[]);
vi.mock("../notice-center", async (real) => ({
  ...(await real<typeof import("../notice-center")>()),
  notify: (notice: { title: string }) => notices.push(notice),
}));
// The scene has its own tests; here only what it is told.
const desk = vi.hoisted(() => ({ shown: null as unknown as DeskSaid }));
type DeskSaid = {
  lit: boolean[];
  here: number | null;
  lamp: boolean;
  asks: number;
};
vi.mock("./desk/desk", () => ({
  Desk: ({ shown }: { shown: DeskSaid }) => {
    desk.shown = shown;
    return null;
  },
}));

const TRADES =
  "../../packages/python/ac_platform/lead_desk/company_profile/trades.json";
let root: Root;
let host: HTMLDivElement;
let server: TrainingServer;
let company: CompanyServer;
let sent: { method: string; path: string; body: Record<string, unknown> }[];

beforeEach(() => {
  forgetTraining();
  sent = [];
  notices.length = 0;
  where.search = "";
  where.gone = [];
  window.localStorage.clear();
  window.history.replaceState(null, "", "/settings/ai-replies/train");
  // Nothing flies here: the answer lights its place at once.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("reduced-motion"),
    addEventListener() {},
    removeEventListener() {},
  }));
  company = new CompanyServer(TRADES);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo, init?: RequestInit) => {
      const path = String(input).replace("/v1/lead-desk", "");
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (method !== "GET") sent.push({ method, path, body });
      const own = path.indexOf("/company-profile");
      const answer =
        own >= 0
          ? company.handle(method, path.slice(own + 16), body)
          : server.handle(method, path, body);
      if (own >= 0 && method === "PUT" && company.trade)
        server.view.trade = {
          id: company.trade.id,
          name: company.trade.name,
          scene: company.trade.scene,
          branch: null,
        };
      return new Response(JSON.stringify(answer.body), {
        status: answer.status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const settle = () =>
  act(async () => {
    for (let index = 0; index < 40; index += 1) await Promise.resolve();
    await new Promise((done) => setTimeout(done, 0));
  });
async function open(
  known: Known,
  search = "",
  screen: ReactNode = <TrainingFlow />,
  change: Partial<TrainingView> = {},
) {
  server = new TrainingServer(known, change);
  where.search = search;
  await act(async () => root.render(screen));
  await settle();
}
const title = () => host.querySelector("h1")?.textContent;
const button = (name: string | RegExp) =>
  [...document.querySelectorAll<HTMLElement>("button, a")].find((each) => {
    const words = each.getAttribute("aria-label") ?? each.textContent ?? "";
    return typeof name === "string" ? words === name : name.test(words);
  });
async function tap(name: string | RegExp) {
  const found = button(name);
  if (!found) throw new Error(`No button ${name}: ${host.textContent}`);
  await act(async () => found.click());
  await settle();
}
async function type(label: string, words: string) {
  const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `input[aria-label="${label}"], textarea[aria-label="${label}"]`,
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field) as object,
      "value",
    )!.set!.call(field, words);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function submit() {
  await act(async () => {
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await settle();
}

it("reads the company's website and shows what it found", async () => {
  await open("nothing_known");
  expect(title()).toBe("Your AI is new here");
  expect(host.textContent).toContain("It answers nobody until you say so.");
  await type("Your website", "fictionalhomes.example");
  await submit();
  expect(sent[0]).toMatchObject({
    method: "POST",
    path: "/ai-replies/training/website",
    body: { address: "fictionalhomes.example" },
  });
  expect(title()).toBe("It knows this already");
  // Found is not confirmed: no place is lit.
  expect(desk.shown.lit.some(Boolean)).toBe(false);
});

it("asks what is sold when there is no website, and which kind", async () => {
  await open("nothing_known");
  await tap("No website");
  expect(title()).toBe("What do you sell?");
  await tap("Property");
  expect(title()).toBe("Which is closest?");
  await tap(/Builder/);
  expect(title()).toContain("What do you do?");
});

it("says so when the website can't be read and goes on", async () => {
  await open("nothing_known");
  server.reads = false;
  await type("Your website", "fictionalhomes.example");
  await submit();
  expect(title()).toBe("What do you sell?");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "We could not read it. Tap your answers.",
  );
});

it("keeps everything it found with one tap", async () => {
  await open("found_things");
  await tap("All correct");
  expect(
    sent
      .filter(({ path }) => path.includes("/cards/"))
      .map(({ path, body }) => [
        path.split("/").pop(),
        body.value,
        body.source,
      ]),
  ).toEqual(
    ["sells", "hours", "place", "next"].map((id) => [
      id,
      { keep: true },
      "found",
    ]),
  );
  expect(sent.at(-1)?.path).toBe("/whatsapp/things/website");
  expect(title()).toContain("How much is it?");
  expect(desk.shown.lit.slice(0, 6)).toEqual([
    true,
    false,
    true,
    true,
    false,
    true,
  ]);
});

it("asks the price of each thing, then the questions of the trade", async () => {
  await open("two_to_go");
  expect(title()).toBe("“How much is it?”");
  expect(desk.shown.here).toBe(1);
  await tap("Change the price");
  expect(title()).toBe("How much is 2 BHK?");
  for (const key of ["6", "5"]) await tap(key);
  await tap("Next");
  expect(title()).toBe("How much is 3 BHK?");
  await tap("Skip");
  expect(sent[0]).toMatchObject({
    path: "/ai-replies/training/cards/price",
    body: {
      value: {
        tell: true,
        from: false,
        lines: [{ name: "2 BHK", low: 6500000, high: null, count: "once" }],
      },
      source: "typed",
    },
  });
  expect(title()).toBe("“Is it ready to move in?”");
  await tap("Yes");
  expect(sent[1]).toMatchObject({
    path: "/ai-replies/training/facts",
    body: { question: "Is it ready to move in?", answer: "Yes", person: false },
  });
  // Three are handled: the try comes next, and the AI may answer.
  expect(title()).toBe("Ask like a customer");
  expect(desk.shown.lit.slice(0, 6).every(Boolean)).toBe(true);
});

it("leaves the price to a person with one tap", async () => {
  await open("two_to_go");
  await tap("A person tells it");
  expect(sent[0].body.value).toEqual({ tell: false });
  expect(title()).toBe("“Is it ready to move in?”");
});

it("only confirms a price it knows", async () => {
  await open("found_things", "card=price");
  expect(button(/^Tell the price/)?.textContent).toContain("₹65");
  await tap(/^Only say/);
  expect(sent[0].body).toMatchObject({
    value: { tell: true, from: true },
    source: "typed",
  });
});

it("takes the hours as they are, and moves them with the sliders", async () => {
  await open("found_things", "card=hours");
  expect(title()).toBe("“When are you open?”");
  expect(button("That’s right")).toBeTruthy();
  const closes = host.querySelector<HTMLInputElement>(
    'input[aria-label="Closes"]',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(closes, "1230");
    closes.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await tap("Sunday");
  await tap("Next");
  expect(sent[0].body.value).toEqual({
    days: [0, 1, 2, 3, 4, 5, 6],
    start: "10:00",
    end: "20:30",
  });
});

it("saves nothing that was said before Keep it", async () => {
  await open("two_to_go", "card=facts");
  await tap("Type");
  await type("Your answer", "In March");
  expect(sent).toEqual([]);
  await submit();
  expect(sent[0].body).toMatchObject({ answer: "In March", source: "typed" });
});

it("stays on the question when it is refused, and says why", async () => {
  await open("two_to_go");
  server.refuse = {
    status: 409,
    detail: "This was changed just now. Look at it again.",
  };
  await tap("A person tells it");
  expect(title()).toBe("“How much is it?”");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Not saved. This was changed just now. Look at it again.",
  );
});

it("never writes over an answer somebody gave meanwhile", async () => {
  await open("two_to_go");
  await tap("A person tells it");
  const fact = server.view.facts.find(
    ({ question }) => question === "Is it ready to move in?",
  )!;
  Object.assign(fact, { state: "done", answer: "In March" });
  await tap("Yes");
  expect(sent[1].body).toMatchObject({ answer: "Yes", seen: null });
  expect(fact.answer).toBe("In March");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Not saved. This was changed just now. Look at it again.",
  );
});

it("goes back one question and leaves for later from anywhere", async () => {
  await open("two_to_go");
  await tap("Change the price");
  await act(async () =>
    window.dispatchEvent(
      new PopStateEvent("popstate", { state: { sxTrain: { step: "price" } } }),
    ),
  );
  expect(title()).toBe("“How much is it?”");
  await tap("Later");
  // Its own steps leave the history first.
  await vi.waitFor(() => expect(where.gone).toEqual(["/settings/ai-replies"]));
});

it("tries a question like a customer and changes that very answer", async () => {
  await open("two_to_go", "card=trial");
  await tap("Is parking included?");
  expect(host.textContent).toContain("2 BHK homes are from ₹65 lakh");
  await tap("Change this answer");
  expect(title()).toBe("“Is parking included?”");
  await tap("Change");
  await type("Your answer", "One place for each home");
  server.reply = { ...server.reply, draft: "One place for each home." };
  await submit();
  expect(title()).toBe("Ask like a customer");
  // The same question is asked again by itself.
  expect(host.textContent).toContain("Is parking included?");
  expect(host.textContent).toContain("One place for each home.");
});

it("says when the AI leaves a message to a person", async () => {
  await open("two_to_go", "card=trial");
  server.reply = {
    status: "handoff",
    handoff: true,
    draft: null,
    reason: "discount",
    words: "They want a better price.",
  };
  await tap("Is parking included?");
  expect(host.textContent).toContain("It leaves this one to you");
  expect(host.textContent).toContain("They want a better price");
});

it("lets it answer only when it knows enough", async () => {
  await open("two_to_go", "card=ready");
  expect(title()).toBe("2 answers to go");
  expect(button("Let it answer")).toBeUndefined();
  await act(async () => root.render(null));
  forgetTraining();
  window.history.replaceState(null, "", "/settings/ai-replies/train");
  await open("ready", "card=ready");
  await tap("Let it answer");
  expect(sent.at(-1)?.body).toEqual({ mode: "auto" });
  expect(title()).toBe("AI answers now");
});

it("lets only the owner or an admin teach", async () => {
  await open("sales_manager_reads");
  expect(title()).toBe("Only the owner or an admin teaches the AI");
  expect(host.querySelectorAll("main button").length).toBeLessThanOrEqual(2);
});

it("says so when somebody may not even read it", async () => {
  server = new TrainingServer("two_to_go");
  const denied = { status: 403, body: { detail: "Only an admin." } };
  server.handle = () => denied;
  for (const screen of [<TrainingFlow key="1" />, <AskedScreen key="2" />]) {
    await act(async () => root.render(screen));
    await settle();
    expect(title()).toBe("Only the owner or an admin teaches the AI");
  }
});

it("treats an answer that is no state as a failed read", async () => {
  server = new TrainingServer("two_to_go");
  server.handle = () => ({ status: 200, body: { hello: 1 } });
  await act(async () => root.render(<TrainingHub />));
  await settle();
  expect(host.textContent).toContain("This didn’t load");
  expect(button("All details")).toBeTruthy();
});

it("lists every answer by itself and changes just that one", async () => {
  await open("ready", "card=knows");
  const told = server.view.facts.filter((fact) => fact.state === "done");
  const second = told[1];
  await tap(
    `${second.question} ${second.answer ?? "A person tells this"}. Change`,
  );
  expect(title()).toBe(`“${second.question}”`);
  await tap(second.answer ? "Change" : "Type");
  await type("Your answer", "Ask at the gate");
  await submit();
  expect(sent.at(-1)?.body).toMatchObject({
    question: second.question,
    answer: "Ask at the gate",
  });
  expect(title()).toBe("What it knows");
});

it("keeps the company's own words for price and hours", async () => {
  await open("ready", "card=hours");
  const own = (id: string, words: string) =>
    Object.assign(server.view.cards.find((card) => card.id === id)!, {
      state: "done",
      value: null,
      found: null,
      words,
    });
  own("hours", "Open day and night");
  own("price", "Ask us, each home differs");
  forgetTraining();
  await act(async () => root.render(null));
  await act(async () => root.render(<TrainingFlow />));
  await settle();
  expect(host.textContent).toContain("Open day and night");
  await tap("That’s right");
  expect(sent.at(-1)?.body).toMatchObject({ value: { keep: true } });
  expect(server.view.cards.find((card) => card.id === "hours")?.words).toBe(
    "Open day and night",
  );
  await act(async () => root.render(null));
  window.history.replaceState(null, "", "/settings/ai-replies/train");
  where.search = "card=price";
  await act(async () => root.render(<TrainingFlow />));
  await settle();
  await tap(/^Tell the price/);
  expect(sent.at(-1)?.body).toMatchObject({ value: { keep: true } });
});

it("keeps an answer when he goes back before it is saved", async () => {
  await open("two_to_go");
  const real = globalThis.fetch;
  let letGo = () => {};
  vi.stubGlobal("fetch", async (input: RequestInfo, init?: RequestInit) => {
    if (init?.method && init.method !== "GET")
      await new Promise<void>((done) => (letGo = done));
    return real(input, init);
  });
  await tap("A person tells it");
  await act(async () =>
    window.dispatchEvent(
      new PopStateEvent("popstate", { state: { sxTrain: { step: "sells" } } }),
    ),
  );
  expect(title()).toContain("What do you do?");
  await act(async () => letGo());
  await settle();
  expect(title()).toContain("What do you do?");
  expect(server.view.places.price).toBe(true);
});

it("closes a question another admin answered first", async () => {
  await open("two_to_go", "", <AskedScreen />);
  await tap(/Do you give EMI/);
  server.view.asked.cards = server.view.asked.cards.slice(1);
  await tap("Keep it");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "This question was answered already.",
  );
  expect(title()).toBe("1 new question");
});

it("teaches a new question and shows who still waits", async () => {
  await open("two_to_go", "", <AskedScreen />);
  expect(title()).toBe("2 new questions");
  expect(desk.shown.asks).toBe(2);
  await tap(/Do you give EMI/);
  expect(host.textContent).toContain("Asha wrote: Yes, up to 12 months.");
  await tap("Keep it");
  expect(sent[0]).toMatchObject({
    path: "/ai-replies/training/asked/ask_1a2b3c4d5e6f",
    body: {
      what: "answer",
      question: "Do you give EMI?",
      answer: "Yes, up to 12 months.",
    },
  });
  expect(title()).toBe("Asked by 2 who still wait");
  expect(button("Ravi Fictional")?.getAttribute("href")).toMatch(/^\/.*chat=/);
  await tap("Next question");
  expect(title()).toBe("1 new question");
});

it("opens the question of one chat", async () => {
  await open("two_to_go", "lead=5a0f&channel=whatsapp", <AskedScreen />);
  expect(title()).toBe("“Do you give EMI?”");
  await tap("Not ours");
  expect(sent[0].body).toEqual({ what: "no" });
});

it("says in the hub what there is to do", async () => {
  const said = (known: Known, change: Partial<TrainingView> = {}) => {
    const { title, main, second } = hubSays(
      new TrainingServer(known, change).view as TrainingView,
    );
    return [title, main?.word, second?.word];
  };
  expect(said("nothing_known")).toEqual([
    "Your AI is new here",
    "Teach it",
    undefined,
  ]);
  expect(said("two_to_go")).toEqual(["2 answers to go", "Go on", "Try it"]);
  expect(said("ready")).toEqual(["Ready to answer", "Let it answer", "Try it"]);
  expect(said("auto")).toEqual(["AI answers", "Try it", "Stop it"]);
  expect(said("auto_but_not_all_taught")).toEqual([
    "AI answers",
    "Teach it more",
    "Stop it",
  ]);
  const gate = { open: false, missing: ["price"] as const, ran: true };
  expect(said("two_to_go", { gate })).toEqual([
    "It writes drafts now",
    "Let it answer",
    "Teach it more",
  ]);
  expect(said("auto", { paused: true })[0]).toBe("AI answers are paused");
  expect(said("ready", { available: false })).toEqual([
    "AI answers are not on yet",
    undefined,
    undefined,
  ]);
});

it("stops it from the hub, and the old fields stay one tap away", async () => {
  await open("auto", "", <TrainingHub />);
  expect(desk.shown.lamp).toBe(true);
  await tap("Stop it");
  expect(sent[0].body).toEqual({ mode: "suggest" });
  expect(notices[0].title).toBe("It only writes drafts now");
  expect(desk.shown.lamp).toBe(false);
  expect(button("All details")?.getAttribute("href")).toBe(
    "/settings/ai-replies/details",
  );
});

it("gives a sales manager the picture and no buttons", async () => {
  await open("sales_manager_reads", "", <TrainingHub />);
  expect(host.textContent).toContain(
    "Only the owner or an admin teaches the AI.",
  );
  expect(host.querySelectorAll("a, button")).toHaveLength(0);
});
