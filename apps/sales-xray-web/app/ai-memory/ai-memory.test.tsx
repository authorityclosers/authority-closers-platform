// @vitest-environment happy-dom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Knows, KnownFact, LeadMemory } from "./client";
import { KnownCard } from "./known-card";
import { WhatItUses } from "./what-it-uses";
import {
  dayWords,
  fromWords,
  hintOf,
  isEmpty,
  shortName,
  wasWords,
} from "./words";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const notices = vi.hoisted(() => [] as { title: string; message?: string }[]);
vi.mock("../notice-center", async (real) => ({
  ...(await real<typeof import("../notice-center")>()),
  notify: (notice: { title: string }) => notices.push(notice),
}));

const fact = (changes: Partial<KnownFact> = {}): KnownFact => ({
  id: "f1",
  label: "Budget",
  value: "65 lakh",
  words: "ab 65 lakh tak",
  channel: "whatsapp",
  at: "2026-12-21T05:00:00Z",
  due: null,
  by: null,
  before: null,
  ...changes,
});
const memory = (changes: Partial<LeadMemory> = {}): LeadMemory => ({
  on: true,
  facts: [fact()],
  writes: "Hinglish, short messages",
  sent: [{ name: "Price list", at: "2026-12-21T05:00:00Z" }],
  calls: [],
  ...changes,
});
const knows = (changes: Partial<Knows> = {}): Knows => ({
  chats: false,
  brain: true,
  calls: false,
  hasBrain: true,
  hasCalls: true,
  canChange: true,
  answers: [
    {
      id: "q023",
      question: "Who is it for?",
      words: "Families.",
      told: true,
      fits: true,
    },
    { id: "q101", question: "The price?", words: "", told: false, fits: false },
  ],
  ...changes,
});

type Asked = { method: string; path: string; body: unknown };
let host: HTMLDivElement;
let root: Root;
let asked: Asked[];
let answer: (asked: Asked) => { status?: number; body: unknown };

beforeEach(() => {
  notices.length = 0;
  asked = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const one = {
        method: init?.method ?? "GET",
        path: String(input).replace(/^.*\/v1\/lead-desk/, ""),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      };
      asked.push(one);
      const { status = 200, body } = answer(one);
      return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const show = async (what: ReactElement) => {
  await act(async () => root.render(what));
  await act(async () => {});
};
const button = (words: string) =>
  [...document.querySelectorAll("button")].find((one) =>
    one.textContent?.includes(words),
  );
const press = async (words: string) => {
  await act(async () => button(words)!.click());
  await act(async () => {});
};
const openLine = () =>
  act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '[data-sx-feature="lead_ai_memory_line"]',
      )!
      .click(),
  );
const card = <KnownCard leadId="l1" name="Meera" />;

it("says where a line comes from and when", () => {
  const now = new Date("2026-12-26T06:00:00Z");
  expect(dayWords("2026-12-26T01:00:00Z", now)).toBe("today");
  expect(dayWords("2026-12-25T01:00:00Z", now)).toBe("yesterday");
  expect(dayWords("2025-12-21T05:00:00Z", now)).toBe("21 Dec 2025");
  expect(fromWords(fact(), now)).toBe("WhatsApp, 21 Dec");
  expect(fromWords(fact({ by: "Priya" }), now)).toBe("Priya, 21 Dec");
});

it("asks about a line that was not cleared up before anything else", () => {
  expect(hintOf(memory())).toBe("65 lakh");
  expect(hintOf(memory({ facts: [fact({ before: "50 lakh" })] }))).toBe(
    "Budget: 50 lakh or 65 lakh?",
  );
  expect(hintOf(memory({ on: false }))).toBe("Switched off");
  expect(wasWords(fact({ before: "50 lakh" }))).toBe("Or 50 lakh?");
});

it("takes a first name only where there is one", () => {
  expect(shortName("Meera Example")).toBe("Meera");
  expect(shortName("+91 90000 00000")).toBe("this lead");
  expect(shortName(" ")).toBe("this lead");
});

it("shows nothing while nothing is known or it is somebody else's lead", async () => {
  answer = () => ({ body: memory({ facts: [], sent: [], writes: null }) });
  await show(card);
  expect(host.textContent).toBe("");
  expect(isEmpty(memory({ facts: [], sent: [] }))).toBe(true);
  answer = () => ({ status: 403, body: { detail: "Not your lead." } });
  await show(<KnownCard leadId="l2" name="Asha" />);
  expect(host.textContent).toBe("");
});

it("is one shut row that opens to its lines", async () => {
  answer = () => ({
    body: memory({
      calls: [
        { label: "Reason", value: "Moves in June", at: "2026-12-20T05:00:00Z" },
      ],
    }),
  });
  await show(card);
  const head = button("What the AI knows about Meera")!;
  expect(head.getAttribute("aria-expanded")).toBe("false");
  await press("What the AI knows");
  expect(head.getAttribute("aria-expanded")).toBe("true");
  expect(host.textContent).toContain("WhatsApp, 21 Dec");
  expect(host.textContent).toContain("Hinglish, short messages");
  expect(host.textContent).toContain("Only when Google’s AI answers");
});

it("puts a line right and shows what stands now", async () => {
  answer = ({ method }) => ({
    body:
      method === "PUT"
        ? memory({
            facts: [fact({ value: "70 lakh", by: "Priya", words: "" })],
          })
        : memory(),
  });
  await show(card);
  await press("What the AI knows");
  await openLine();
  expect(document.body.textContent).toContain("“ab 65 lakh tak”");
  expect(button("Save")!.disabled).toBe(true);
  const input = document.querySelector<HTMLInputElement>("dialog input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "70 lakh");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    input.form!.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
  });
  expect(asked.at(-1)).toEqual({
    method: "PUT",
    path: "/leads/l1/ai-memory/f1",
    body: { value: "70 lakh", seen: "65 lakh" },
  });
  expect(host.textContent).toContain("70 lakh");
  expect(notices.at(-1)?.title).toBe("Saved");
});

it("offers both values of a line that was not cleared up", async () => {
  answer = ({ method }) => ({
    body:
      method === "PUT"
        ? memory({ facts: [fact({ value: "50 lakh", by: "Priya" })] })
        : memory({ facts: [fact({ before: "50 lakh" })] }),
  });
  await show(card);
  await press("What the AI knows");
  await openLine();
  const picks = [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[data-sx-feature="lead_ai_memory_pick"]',
    ),
  ];
  expect(picks.map((one) => one.textContent)).toEqual(["50 lakh", "65 lakh"]);
  expect(picks[1].getAttribute("aria-pressed")).toBe("true");
  await act(async () => picks[0].click());
  await act(async () => {
    document
      .querySelector("dialog form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(asked.at(-1)?.body).toEqual({ value: "50 lakh", seen: "65 lakh" });
});

it("says beside the words why they can't be kept", async () => {
  answer = ({ method }) =>
    method === "PUT"
      ? { status: 422, body: { detail: "The AI doesn't keep this." } }
      : { body: memory({ facts: [fact({ before: "50 lakh" })] }) };
  await show(card);
  await press("What the AI knows");
  await openLine();
  const told = notices.length;
  await act(async () => {
    document
      .querySelector("dialog form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  const why = document.querySelector('dialog [role="alert"]');
  expect(why?.textContent).toBe("The AI doesn't keep this.");
  expect(notices.length).toBe(told);
  await act(async () =>
    document
      .querySelector<HTMLElement>('[data-sx-feature="lead_ai_memory_pick"]')!
      .click(),
  );
  expect(document.querySelector('dialog [role="alert"]')).toBeNull();
});

it("reads the lead again when a new message changed the line meanwhile", async () => {
  answer = ({ method }) =>
    method === "POST"
      ? { status: 409, body: { detail: "This changed meanwhile." } }
      : { body: memory() };
  await show(card);
  await press("What the AI knows");
  await openLine();
  const before = asked.length;
  await press("Delete");
  expect(asked[before]).toMatchObject({
    method: "POST",
    path: "/leads/l1/ai-memory/f1/forget",
  });
  expect(asked.at(-1)?.method).toBe("GET");
  expect(notices.at(-1)).toMatchObject({
    title: "Not deleted",
    message: "This changed meanwhile.",
  });
});

const switches = () => [
  ...host.querySelectorAll<HTMLInputElement>('input[role="switch"]'),
];

it("has one switch for each source and one for each answer that has words", async () => {
  answer = ({ method, body }) => ({
    body: knows(
      method === "PUT" ? { chats: (body as { on: boolean }).on } : {},
    ),
  });
  await show(<WhatItUses />);
  expect(switches().map((one) => one.getAttribute("aria-label"))).toEqual([
    "Each customer’s chat",
    "Founders Brain",
    "Phone calls",
    "Who is it for?",
  ]);
  expect(host.textContent).not.toContain("The price?");
  await press("Other answers");
  expect(host.textContent).toContain("The price?");
  expect(switches()).toHaveLength(4); // only prices in it: nothing to switch
  await act(async () => switches()[0].click());
  expect(asked.at(-1)).toEqual({
    method: "PUT",
    path: "/ai-replies/knows",
    body: { source: "chats", on: true },
  });
  expect(switches()[0].checked).toBe(true);
});

it("keeps an answer where it stands when its switch is turned", async () => {
  answer = ({ method }) => ({
    body: knows(
      method === "PUT"
        ? {
            answers: knows().answers.map((one) => ({ ...one, told: false })),
          }
        : {},
    ),
  });
  await show(<WhatItUses />);
  await press("Who is it for?"); // shows every word, decides nothing
  expect(asked.every((one) => one.method === "GET")).toBe(true);
  await act(async () => switches()[3].click());
  expect(asked.at(-1)).toEqual({
    method: "PUT",
    path: "/ai-replies/knows/answers/q023",
    body: { told: false },
  });
  expect(switches()).toHaveLength(4);
  expect(switches()[3].checked).toBe(false);
});

it("asks for a yes to each answer, with the words that were read", async () => {
  const off = knows().answers.map((one) => ({ ...one, told: false }));
  answer = () => ({ body: knows({ answers: off }) });
  await show(<WhatItUses />);
  expect(switches()[3].checked).toBe(false); // it stands on top, switched off
  expect(host.textContent).toContain("Customers hear none of these yet");
  await act(async () => switches()[3].click());
  expect(asked.at(-1)?.body).toEqual({ told: true, seen: "Families." });
});

it("hides Founders Brain where the company has none", async () => {
  answer = () => ({
    body: knows({ hasBrain: false, brain: false, answers: [] }),
  });
  await show(<WhatItUses />);
  expect(host.textContent).not.toContain("Founders Brain");
  expect(switches()).toHaveLength(2);
});

it("shows no switch for calls where they are not offered", async () => {
  answer = () => ({ body: knows({ hasCalls: false }) });
  await show(<WhatItUses />);
  expect(host.textContent).not.toContain("Phone calls");
});

it("lets a sales manager look and change nothing", async () => {
  answer = () => ({ body: knows({ canChange: false }) });
  await show(<WhatItUses />);
  expect(switches().every((one) => one.disabled)).toBe(true);
  expect(host.textContent).toContain("Only the owner or an admin changes this");
});
