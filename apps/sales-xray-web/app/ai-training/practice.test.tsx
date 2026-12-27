// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { TrainingView } from "./client";
import { PracticeScreen } from "./practice";
import { forgetTraining } from "./store";
import { TrainingServer, type Known } from "./test-server";
import { TrainingHub } from "./training-hub";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const where = vi.hoisted(() => ({ gone: [] as string[] }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/settings/ai-replies/practice",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({
    replace: (href: string) => where.gone.push(href),
    push: (href: string) => where.gone.push(href),
  }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("./desk/desk", () => ({ Desk: () => null }));

type Sent = { method: string; path: string; body: Record<string, unknown> };
let root: Root;
let host: HTMLDivElement;
let server: TrainingServer;
let sent: Sent[];

beforeEach(() => {
  forgetTraining();
  sent = [];
  where.gone = [];
  window.localStorage.clear();
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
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
      const answer = server.handle(method, path, body);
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
  screen: ReactNode = <PracticeScreen />,
  change: Partial<TrainingView> = {},
) {
  server = new TrainingServer(known, change);
  await act(async () => root.render(screen));
  await settle();
}
const button = (name: string) =>
  [...host.querySelectorAll("button")].find(
    (one) =>
      one.textContent?.includes(name) ||
      one.getAttribute("aria-label") === name,
  );
async function tap(name: string) {
  const found = button(name);
  if (!found) throw new Error(`No button "${name}" in: ${host.textContent}`);
  await act(async () => found.click());
  await settle();
  await settle();
}
async function type(label: string, words: string) {
  const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    `[aria-label="${label}"]`,
  )!;
  const proto = Object.getPrototypeOf(field) as object;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, words);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const posted = (end: string) => sent.filter(({ path }) => path.endsWith(end));
const text = () => host.textContent ?? "";

it("shows what it can do and the weakest three", async () => {
  await open("auto");
  expect(host.querySelector("h1")?.textContent).toMatch(/^It can do 7 of 12$/);
  const next = host.querySelector('[aria-label="Teach next"]')!;
  expect(next.querySelectorAll("li")).toHaveLength(3);
  expect(button("Wants it cheaper")?.textContent).toContain("It can");
  expect(button("Tricky questions")).toBeTruthy();
});

it("goes from a place to its card and from the questions to theirs", async () => {
  await open("two_to_go");
  const next = [
    ...host.querySelectorAll<HTMLElement>('[aria-label="Teach next"] button'),
  ];
  for (const one of next) await act(async () => one.click());
  expect(where.gone.length).toBeGreaterThan(0);
  expect(where.gone.join(" ")).toMatch(/asked|train\?card=/);
});

it("lets a customer talk, and Good takes his next line", async () => {
  await open("auto");
  await tap("English");
  await tap("Cheated before");
  expect(posted("/say")[0].body).toMatchObject({
    kind: "burnt",
    tongue: "en",
    talk: null,
    used: [],
  });
  expect(text()).toContain("dhokha");
  expect(text()).toContain("Wahan kya gadbad hui thi?");
  await tap("Good");
  expect(posted("/mark")[0].body).toEqual({
    kind: "burnt",
    line: "l0",
    good: true,
  });
  expect(posted("/say")[1].body).toMatchObject({
    talk: "talk-1",
    used: ["l0"],
  });
  expect(text()).toContain("Sab yahi bolte hai.");
  expect(text()).toContain("1 of 4 good");
  // The language stays for the next visit.
  expect(window.localStorage.getItem("sx.ai-training.tongue")).toBe("en");
});

it("keeps what it should have said only after a yes, and asks again", async () => {
  await open("auto");
  await tap("Cheated before");
  await tap("Say it better");
  expect(posted("/keep")).toHaveLength(0);
  expect(button("For everyone cheated before")?.disabled).toBe(true);
  await type("How should it say it?", "Say sorry, then ask what went wrong.");
  await tap("For everyone cheated before");
  expect(posted("/keep")[0].body).toEqual({
    kind: "burnt",
    scope: "moment",
    words: "Say sorry, then ask what went wrong.",
    question: "Pehle ek company ne mujhe dhokha diya hai.",
    line: "l0",
  });
  expect(text()).toContain("It knows this now");
  expect(text()).toContain("Say sorry, then ask what went wrong.");
  await tap("Ask it again");
  // The same line, in a talk that has not heard the old answer.
  expect(posted("/say")[1].body).toMatchObject({ talk: null, line: "l0" });
});

it("shows what it was taught for everyone, takes it back, and Undo keeps it", async () => {
  await open("auto");
  expect(text()).not.toContain("What you taught");
  await tap("Cheated before");
  await tap("Say it better");
  await type("How should it say it?", "Say sorry, then ask what went wrong.");
  await tap("For everyone cheated before");
  await tap("Back");
  const taught = () => host.querySelector('[aria-label="What you taught"]');
  expect(taught()?.textContent).toContain("Say sorry, then ask");
  await tap("Take back: Say sorry, then ask what went wrong.");
  expect(posted("/drop")[0].body).toEqual({
    words: "Say sorry, then ask what went wrong.",
  });
  expect(taught()?.textContent).toContain("Taken back");
  await tap("Undo");
  expect(posted("/keep")[1].body).toMatchObject({
    kind: "burnt",
    scope: "moment",
    line: null,
  });
  expect(taught()?.textContent).not.toContain("Taken back");
});

it("says why words are not kept, and keeps them on the screen", async () => {
  await open("auto");
  await tap("Cheated before");
  await tap("Say it better");
  await type("How should it say it?", "Give them 20% off");
  await tap("For everyone cheated before");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Keep amounts out of it",
  );
  expect(host.querySelector("textarea")?.value).toBe("Give them 20% off");
  await tap("Only for this question");
  expect(posted("/keep")[1].body).toMatchObject({ scope: "question" });
});

it("shows what the customer reads where a person takes over", async () => {
  await open("auto");
  server.reply = {
    status: "handoff",
    handoff: true,
    draft: null,
    reason: "discount",
    words: "They want a better price.",
    told: "A person from our team will write to you here.",
  };
  await tap("Wants it cheaper");
  expect(text()).toContain("A person from our team will write to you here.");
  expect(text()).toContain("They want a better price");
  // No words of ours would change that: a person answers a bargain.
  expect(button("Say it better")).toBeUndefined();
  expect(button("Good")?.disabled).toBe(false);
});

it("asks your own question as the customer", async () => {
  await open("auto");
  await tap("Confused");
  await type("Write as the customer", "Do you work on Sunday?");
  await tap("Send");
  expect(posted("/say")[1].body).toMatchObject({
    words: "Do you work on Sunday?",
    talk: "talk-1",
  });
  await tap("Good");
  expect(posted("/mark")).toHaveLength(0); // no line of his own
});

it("waits while AI answers are off, and an older server has no talk", async () => {
  await open("auto", <PracticeScreen />, { available: false });
  expect(text()).toContain("It opens when AI answers are on.");
  expect(posted("/say")).toHaveLength(0);
});

it("asks once about a teammate's better words", async () => {
  await open("auto", <TrainingHub />);
  expect(text()).toContain("Learn this from Priya?");
  expect(text()).toContain("7 of 12");
  await tap("Yes");
  expect(posted("/better/bq1")[0].body).toEqual({
    keep: true,
    seen: "m1",
  });
  expect(text()).not.toContain("Learn this from Priya?");
});

it("shows a teammate's newer answer before anybody says yes to it", async () => {
  await open("auto", <TrainingHub />);
  const card = server.view.better!.cards[0];
  Object.assign(card, {
    words: "Only two cars fit near gate two.",
    mark: "m2",
  });
  await tap("Yes");
  expect(server.view.better!.cards).toHaveLength(1);
  expect(text()).toContain("Only two cars fit near gate two.");
  await tap("Yes");
  expect(posted("/better/bq1")[1].body).toEqual({ keep: true, seen: "m2" });
  expect(text()).not.toContain("Learn this from Priya?");
});
