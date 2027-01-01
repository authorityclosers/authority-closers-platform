/**
 * A new seller's seven days on the screen: one answer or question at a time, a
 * must-know that went wrong comes back, "This changed" alone, and the owner's
 * side: nothing before he turns it on, days without answers say so, and
 * calling opens with his tap. A fake server with made-up answers.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { takeAsk } from "../nav";
import type { CompanyBuyers } from "../practice/company-buyers";
import { forgetPractice } from "../practice/stage";
import type { Managed, Mine, PathDay, PathQuestion, Standing } from "./client";
import { moveStep, planOf, standsAt } from "./owner";
import { nextIn, nextOf } from "./seller";
import { Training } from "./training";

vi.mock("next/navigation", () => ({
  usePathname: () => "/ask-dipak",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams("view=train"),
}));
vi.mock("../../workspace-access", async (original) => ({
  ...(await original<typeof import("../../workspace-access")>()),
  useWorkspaceAccess: () => ({ context: { personId: "p", tenantId: "t" } }),
}));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const step = (key: string, more = {}) => ({
  key,
  question: `What is ${key}?`,
  answer: `Fictional ${key}`,
  words: "w",
  must: false,
  read: false,
  ...more,
});
const question = (key: string, more = {}): PathQuestion => ({
  key,
  question: `Pick ${key}`,
  must: false,
  options: [
    { id: "a", text: `Wrong ${key}` },
    { id: "b", text: `Right ${key}` },
    { id: "c", text: `Other ${key}` },
  ],
  result: null,
  ...more,
});
const day = (at: number, more: Partial<PathDay> = {}): PathDay => ({
  day: at,
  title: `Made-up day ${at}`,
  minutes: 4,
  done: false,
  steps: [],
  checks: [],
  ...more,
});
const week = (days: PathDay[], more: Partial<Mine> = {}): Mine => ({
  state: "learning",
  calling: null,
  new: [],
  day: 1,
  days,
  changed: [],
  left: { steps: 1, questions: 1, must: 1 },
  must: { total: 1, right: 0 },
  ...more,
});
const wrong = { picked: "a", right: false, answer: "Fictional" };
const right = { picked: "b", right: true, answer: "Fictional" };

const managed = (more: Partial<Managed> = {}): Managed => ({
  approves: true,
  owner: true,
  version: "v1",
  waiting: 2,
  short: 0,
  days: Array.from({ length: 7 }, (_, at) => ({
    day: at + 1,
    title: `Made-up day ${at + 1}`,
    steps: at ? [] : ["x", "y"],
    checks: [],
  })),
  must: ["x"],
  facts: Object.fromEntries(
    ["x", "y", "z"].map((key) => [
      key,
      {
        topic: "",
        question: `What is ${key}?`,
        answer: `Fictional ${key}`,
        words: "w",
        by: "Asha",
        at: "2026-12-26T08:00:00Z",
        day: 1,
      },
    ]),
  ),
  rests: {},
  spare: ["z"],
  checks: {},
  people: [
    {
      id: "s1",
      name: "Rohan Made-up",
      since: "2026-12-26T08:00:00Z",
      state: "learning",
      ready_at: null,
      calling: null,
      day: 1,
      steps: 2,
      steps_done: 1,
      must: 1,
      must_right: 0,
      missing: ["What is x?"],
      new: [],
      asked: 0,
      first_try: 0,
      wrong_first: [],
      last: "2026-12-26T08:00:00Z",
    },
  ],
  team: [],
  ...more,
});

let host: HTMLDivElement;
let root: Root;
let standing: Standing;
let desk: Managed;
let cards: CompanyBuyers;
let sent: { path: string; method: string; body: unknown }[];

beforeEach(() => {
  forgetPractice();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  sent = [];
  desk = managed();
  cards = { on: false };
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace("/v1/sales-xray/seller-path", "");
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      if (init?.method && init.method !== "GET")
        sent.push({ path, method: init.method, body });
      if (path.startsWith("/v1/sales-xray/practice-buyers")) {
        if (path.endsWith("/new"))
          cards = {
            ...cards,
            starters: [],
            buyers: [
              {
                ...body,
                id: "b1",
                ask: `Be ${body.name}`,
                stands: null,
                version: 1,
              },
            ],
          };
        return new Response(JSON.stringify(cards));
      }
      if (path === "/switch") standing = { ...standing, on: body.on };
      const mine = standing.mine;
      if (path === "/answers" && mine)
        standing = {
          ...standing,
          mine: {
            ...mine,
            days: mine.days.map((one) => ({
              ...one,
              checks: one.checks.map((part) =>
                part.map((asked) =>
                  asked.key === body.key
                    ? { ...asked, result: body.choice === "b" ? right : wrong }
                    : asked,
                ),
              ),
            })),
          },
        };
      if (path === "/read" && mine)
        standing = {
          ...standing,
          mine: {
            ...mine,
            changed: mine.changed.filter(({ key }) => key !== body.key),
            days: mine.days.map((one) => ({
              ...one,
              steps: one.steps.map((now) =>
                now.key === body.key ? { ...now, read: true } : now,
              ),
            })),
          },
        };
      const owner = ["/manage", "/plan", "/questions", "/people"].some((road) =>
        path.startsWith(road),
      );
      return new Response(JSON.stringify(owner ? desk : standing));
    }),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const open = () =>
  act(async () => root.render(<Training back={() => {}} to="Ask Dipak" />));
const tap = async (text: string) => {
  const button = [...document.querySelectorAll("button")].find((one) =>
    one.textContent?.includes(text),
  );
  expect(button, text).toBeTruthy();
  await act(async () => {
    button!.click();
    await new Promise((done) => setTimeout(done, 5));
  });
};
const heading = () => document.querySelector("h1")?.textContent;
const text = () => document.body.textContent ?? "";

it("asks for what is open first, then for a missed must-know, never for more", () => {
  const read = day(1, { steps: [step("a")], checks: [[question("a")]] });
  expect(nextIn(read)).toMatchObject({ kind: "read", key: "a" });
  // Whoever knows it goes straight to the question.
  expect(nextIn(read, false)).toMatchObject({ kind: "ask", key: "a" });
  const missed = day(1, {
    done: true,
    steps: [step("a", { read: true })],
    checks: [[question("a", { must: true, result: wrong })]],
  });
  expect(nextIn(missed)).toMatchObject({ kind: "ask", key: "a" });
  // A wrong answer that is no must-know is not asked again.
  const minor = day(1, { checks: [[question("a", { result: wrong })]] });
  expect(nextIn(minor)).toBeNull();
  // Today comes before what was missed in a finished day.
  const today = day(2, { steps: [step("b")] });
  expect(nextOf(week([missed, today]))).toMatchObject({ day: 2, key: "b" });
  expect(nextOf(week([missed]))).toMatchObject({ day: 1, key: "a" });
});

it("counts only the days with answers, one after the other", async () => {
  standing = {
    on: true,
    mine: week([
      day(1, { done: true }),
      day(3, { steps: [step("a")] }),
      day(6, { steps: [step("b")] }),
    ]),
  };
  await open();
  expect(text()).toContain("Day2of 3");
  const list = document.querySelector('[aria-label="Your days"]')!;
  expect(
    [...list.querySelectorAll("li")].map((row) => row.textContent),
  ).toEqual(["Made-up day 1", "2Made-up day 34 min", "3Made-up day 64 min"]);
});

it("walks a seller from an answer to its question and shows the founder's words", async () => {
  standing = {
    on: true,
    mine: week([
      day(1, {
        steps: [step("a", { must: true })],
        checks: [[question("a", { must: true })]],
      }),
    ]),
  };
  await open();
  expect(heading()).toBe("Made-up day 1");
  expect(text()).toContain(
    "1 answer and 1 question, about\u00a04\u00a0minutes",
  );
  expect(text()).toContain("Until you are ready");
  await tap("Start");
  expect(heading()).toBe("What is a?");
  expect(text()).toContain("Fictional a");
  await tap("Got it");
  expect(sent.at(-1)).toMatchObject({
    path: "/read",
    body: { key: "a", words: "w" },
  });
  expect(heading()).toBe("Pick a");
  await tap("Wrong a");
  expect(sent.at(-1)?.body).toEqual({ day: 1, key: "a", choice: "a" });
  expect(heading()).toBe("Not this one");
  expect(text()).toContain("Your founder says");
  // It is a must-know: it comes again.
  await tap("Next");
  expect(heading()).toBe("Pick a");
  await tap("Right a");
  expect(heading()).toBe("That’s right");
  await tap("Next");
  expect(heading()).toBe("Day 1 is done");
});

it("shows one changed answer alone, and nothing done is asked again", async () => {
  standing = {
    on: true,
    mine: week(
      [
        day(1, {
          done: true,
          steps: [step("a", { read: true })],
          checks: [[question("a", { result: right })]],
        }),
      ],
      {
        state: "ready",
        calling: { by: "Asha", at: "2026-12-26T08:00:00Z", early: false },
        changed: [step("a", { answer: "Fictional new price" })],
        left: { steps: 0, questions: 0, must: 0 },
      },
    ),
  };
  await open();
  expect(heading()).toBe("One answer changed");
  await tap("Read it");
  expect(heading()).toBe("This changed");
  expect(text()).toContain("Fictional new price");
  await tap("Got it");
  expect(heading()).toBe("You can call now");
});

it("tells a ready seller that the founder opens calling", async () => {
  standing = {
    on: true,
    mine: week([day(1, { done: true })], {
      state: "ready",
      left: { steps: 0, questions: 0, must: 0 },
    }),
  };
  await open();
  expect(heading()).toBe("You are ready");
  expect(text()).toContain("opens calling for you");
  expect(document.querySelector('a[href="/leads"]')).toBeNull();
});

it("tells a seller who was ready what is new to learn; calls stay open", async () => {
  standing = {
    on: true,
    mine: week(
      [
        day(1, { done: true, steps: [step("a", { read: true })] }),
        day(3, { steps: [step("law", { must: true })] }),
      ],
      {
        state: "early",
        calling: { by: "Asha", at: "2026-12-26T08:00:00Z", early: false },
        new: ["What is law?"],
      },
    ),
  };
  await open();
  expect(heading()).toBe("1 new answer to learn");
  expect(text()).toContain("You may call already");
  await tap("Go on");
  expect(heading()).toBe("What is law?");
});

it("has nothing for whoever is not on the path", async () => {
  standing = { on: false };
  await open();
  expect(heading()).toBe("No training for you now");
});

it("is off until the owner turns it on", async () => {
  standing = { on: false, can_switch: true };
  await open();
  expect(heading()).toBe("Train a new seller from your own answers");
  expect(text()).not.toContain("In training");
  await tap("Turn it on");
  expect(sent).toEqual([
    { path: "/switch", method: "PUT", body: { on: true } },
  ]);
  expect(heading()).toBe("Train new sellers");
});

it("says which days need answers and asks twice before letting somebody through early", async () => {
  standing = { on: true, can_switch: true, manages: true, mine: null };
  await open();
  expect(text().match(/Needs your answers/g)).toHaveLength(6);
  expect(
    document.querySelector('a[href="/ask-dipak?view=brain&ask=yes"]')
      ?.textContent,
  ).toBe("2 answers wait for a yes");
  await tap("Rohan Made-up");
  expect(text()).toContain("What is x?");
  await tap("Let them call");
  expect(sent).toEqual([]);
  expect(text()).toContain("Rohan is not ready yet");
  await tap("Yes, let them call");
  expect(sent).toEqual([
    { path: "/people/s1/call", method: "PUT", body: { on: true } },
  ]);
});

it("arranges a day here first and sends it with Save", async () => {
  standing = { on: true, can_switch: true, manages: true, mine: null };
  await open();
  await tap("Made-up day 2");
  expect(text()).toContain("We never fill it in for you");
  await tap("What is z?");
  expect(sent).toEqual([]);
  await tap("Save the days");
  expect(sent[0]).toMatchObject({ path: "/plan", method: "PUT" });
  const body = sent[0].body as { seen: string; days: { steps: string[] }[] };
  expect(body.seen).toBe("v1");
  expect(body.days.map(({ steps }) => steps)).toEqual([
    ["x", "y"],
    ["z"],
    [],
    [],
    [],
    [],
    [],
  ]);
});

it("asks for the question of a must-know as it is marked", async () => {
  standing = { on: true, can_switch: true, manages: true, mine: null };
  await open();
  await tap("Made-up day 1");
  // One that is marked and has none says so.
  expect(text()).toContain("Must know, write its question");
  await tap("What is y?");
  await act(async () =>
    document
      .querySelector<HTMLElement>('[data-sx-feature="train_plan_must"]')!
      .click(),
  );
  expect(heading()).toBe("One question");
  expect(text()).toContain("What is y?");
  expect(sent).toEqual([]);
});

it("shows the owner a must-know whose answer changed", async () => {
  standing = { on: true, can_switch: true, manages: true, mine: null };
  const written = { question: "Pick x", right: "Yes", wrong: ["No", "Never"] };
  desk = managed({ checks: { x: { ...written, rests: true } } });
  await open();
  await tap("1 must-know changed. Look at its question.");
  expect(heading()).toBe("The answer changed. Still right?");
});

it("lets an admin who may not say yes only look", async () => {
  standing = { on: true, manages: true, mine: null };
  desk = managed({ approves: false, owner: false, version: "" });
  await open();
  expect(text()).not.toContain("Start somebody");
  expect(text()).not.toContain("These days are good");
  expect(text()).not.toContain("Turn training off");
  await tap("Made-up day 1");
  expect(text()).not.toContain("Add an answer");
  await tap("What is x?");
  expect(text()).not.toContain("Take out");
});

it("moves an answer between days and forgets its must-know when it is taken out", () => {
  const plan = planOf(managed());
  expect(moveStep(plan, "x", 1, 1).days[0].steps).toEqual(["y", "x"]);
  const moved = moveStep(plan, "x", 3);
  expect(moved.days[2].steps).toEqual(["x"]);
  expect(moved.must).toEqual(["x"]);
  expect(moveStep(plan, "x", null).must).toEqual([]);
});

it("says where somebody stands in plain words", () => {
  const [rohan] = managed().people;
  expect(standsAt(rohan)).toBe("Learning, on day\u00a01");
  expect(standsAt({ ...rohan, last: null })).toBe("Not started yet");
  expect(standsAt({ ...rohan, state: "early" })).toBe(
    "Let through early, on day\u00a01",
  );
  expect(standsAt({ ...rohan, state: "ready" })).toBe("Ready. You say when.");
  const again = { ...rohan, new: ["What is the law?"] };
  expect(standsAt(again)).toBe("1 new answer to learn");
  const calling = { by: "Asha", at: "2026-12-26T08:00:00Z", early: false };
  expect(standsAt({ ...again, state: "early", calling })).toBe(
    "Calling, with 1 new answer to learn",
  );
});

it("puts a buyer on a day of the seller's, and asks for a wrong must-know again", async () => {
  standing = {
    on: true,
    mine: week([day(1, { steps: [step("a", { read: true })] }), day(2)]),
  };
  const buyer = {
    id: "b1",
    name: "Shop owner",
    who: "Runs a shop",
    line: "Kami kara.",
    ask: "Practise with me. Be our buyer: Shop owner. You start.",
    day: 1,
    stands: "again" as const,
  };
  cards = { on: true, buyers: [buyer] };
  await open();
  expect(text()).not.toContain("Shop owner");
  await tap("Made-up day 1");
  expect(text()).toContain("Practise with: Shop ownerPractise again");
  await tap("Practise with");
  expect(takeAsk()).toBe(buyer.ask);
});

it("shows the owner buyers to begin with, and nobody meets one before the yes", async () => {
  standing = { on: true, can_switch: true, manages: true, mine: null };
  cards = {
    on: true,
    approves: true,
    buyers: [],
    starters: [
      {
        id: "brand",
        name: "Brand owner",
        who: "Runs a small brand",
        line: "Kami kara.",
        wants: "A lower price",
      },
    ],
  };
  await open();
  expect(text()).toContain("None yet. Five are ready to look at.");
  await tap("Buyers to practise with");
  await tap("Brand owner");
  expect(text()).toContain("Sellers meet this buyer after your yes.");
  await tap("Yes, sellers may practise with them");
  expect(sent.at(-1)).toMatchObject({
    method: "POST",
    body: { name: "Brand owner", wants: "A lower price", day: 0, seen: 0 },
  });
  expect(heading()).toBe("Buyers to practise with");
  expect(text()).not.toContain("To begin with");
});

it("has no buyers where none are kept", async () => {
  standing = { on: true, can_switch: true, manages: true, mine: null };
  await open();
  expect(text()).not.toContain("Buyers to practise with");
});
