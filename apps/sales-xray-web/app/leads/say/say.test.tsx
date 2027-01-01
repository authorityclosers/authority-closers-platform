/**
 * "What do I say?": an approved answer two taps from the lead, word for word;
 * without one, only the way to the founder, with the words that go shown
 * first. A fake server with made-up answers.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SayDoor } from "./say-door";
import { SaySwitches } from "./say-switches";
import type { SayAnswer, SayPage } from "./say-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const answer = (key: string, more: Partial<SayAnswer> = {}): SayAnswer => ({
  key,
  question: `What about ${key}?`,
  answer: `Fictional words on ${key}. And a second piece.`,
  line: `Fictional words on ${key}.`,
  by: "Asha Made-up",
  approved_at: "2026-12-20T08:00:00Z",
  fits: false,
  ...more,
});
const page = (more: Partial<SayPage> = {}): SayPage => ({
  can_ask: true,
  can_write: false,
  wrote: null,
  answers: [answer("paper"), answer("price")],
  asks: [],
  ...more,
});

let host: HTMLDivElement;
let root: Root;
let served: Record<string, unknown>;
const calls: { path: string; method: string; body: unknown }[] = [];
const copied = vi.fn(async () => undefined);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  calls.length = 0;
  copied.mockClear();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: copied },
  });
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      calls.push({
        path,
        method,
        body: init.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response(JSON.stringify(served[`${method} ${path}`] ?? {}), {
        status: 200,
      });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const show = async (node: React.ReactNode) => {
  await act(async () => root.render(node));
};
const settle = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};
const press = async (name: string) => {
  const found = [...document.querySelectorAll("button")].find(
    (one) =>
      (one.getAttribute("aria-label") ?? one.textContent)?.trim() === name,
  );
  expect(found, name).toBeDefined();
  await act(async () => found!.click());
  await settle();
};
const type = async (
  field: HTMLInputElement | HTMLTextAreaElement,
  words: string,
) => {
  const proto =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, words);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const search = () =>
  document.querySelector<HTMLInputElement>('[data-sx-feature="say_search"]')!;

it("shows an approved answer in two taps, whole, with a line to copy", async () => {
  served = { "GET /v1/lead-desk/leads/L1/say": page() };
  await show(<SayDoor lead="L1" on />);
  await press("What do I say?");
  await press("What about price?");
  expect(document.body.textContent).toContain(
    "Fictional words on price. And a second piece.",
  );
  await press("Copy this line");
  expect(copied).toHaveBeenLastCalledWith("Fictional words on price.");
  await press("Copy the answer");
  expect(copied).toHaveBeenLastCalledWith(
    "Fictional words on price. And a second piece.",
  );
  expect(calls).toHaveLength(1);
});

it("opens the answer to what they wrote last by itself", async () => {
  served = {
    "GET /v1/lead-desk/leads/L1/say": page({
      wrote: "price kitna hai",
      answers: [answer("price", { fits: true }), answer("paper")],
    }),
  };
  await show(<SayDoor lead="L1" on />);
  await press("What do I say?");
  expect(document.body.textContent).toContain("price kitna hai");
  expect(document.body.textContent).toContain("Fictional words on price.");
  expect(document.body.textContent).not.toContain("Fictional words on paper.");
});

it("puts the words into the box of a chat", async () => {
  served = { "GET /v1/lead-desk/leads/L1/say": page() };
  const words = vi.fn();
  await show(<SayDoor lead="L1" on onWords={words} />);
  await press("What do I say?");
  await press("What about paper?");
  await press("Use this line");
  expect(words).toHaveBeenCalledWith("Fictional words on paper.");
  expect(copied).not.toHaveBeenCalled();
});

it("without an approved answer shows only the way to the founder, words first", async () => {
  served = {
    "GET /v1/lead-desk/leads/L1/say": page(),
    "POST /v1/lead-desk/leads/L1/say/find": {
      answers: [],
      ask: "Can the customer get it in green?",
    },
    "POST /v1/lead-desk/leads/L1/say/ask": {
      known: null,
      asks: [
        {
          id: "a1",
          question: "Can the customer get it in green?",
          asked_at: "2026-12-27T08:00:00Z",
          answer: null,
          by: null,
          only_you: false,
          safe: "I will confirm with our founder and message you.",
        },
      ],
    },
  };
  await show(<SayDoor lead="L1" on />);
  await press("What do I say?");
  await type(search(), "Can Kiran get it in green?");
  await settle(400);
  expect(document.body.textContent).toContain(
    "No answer yet. Ask the founder?",
  );
  const goes = document.querySelector<HTMLTextAreaElement>(
    '[data-sx-feature="say_ask_words"]',
  )!;
  expect(goes.value).toBe("Can the customer get it in green?");
  expect(calls.some(({ path }) => path.endsWith("/ask"))).toBe(false);
  await press("Ask the founder");
  expect(calls.at(-1)?.body).toMatchObject({
    question: "Can the customer get it in green?",
  });
  expect(document.body.textContent).toContain(
    "Your founder hasn’t answered yet",
  );
  expect(document.body.textContent).toContain(
    "I will confirm with our founder and message you.",
  );
});

it("is not there where it is off, and only the owner switches it", async () => {
  served = {};
  await show(<SayDoor lead="L1" on={false} />);
  expect(host.innerHTML).toBe("");
  expect(calls).toHaveLength(0);

  const settings = {
    on: false,
    hold: false,
    after: 60,
    ready: true,
    can_set: false,
  };
  served = { "GET /v1/lead-desk/say": settings };
  await show(<SaySwitches key="seller" />);
  await settle();
  expect(host.innerHTML).toBe("");

  served = {
    "GET /v1/lead-desk/say": { ...settings, can_set: true },
    "PUT /v1/lead-desk/say": { ...settings, can_set: true, on: true },
  };
  await show(<SaySwitches key="owner" />);
  await settle();
  await press("What do I say?");
  expect(calls.find(({ method }) => method === "PUT")).toMatchObject({
    body: { on: true },
  });
  expect(host.textContent).toContain("1 hour");
  // A rule never reads them all, and says what it doesn't look at.
  expect(host.textContent).toContain("Some get through.");
  expect(host.textContent).toContain(
    "Not checked: AI replies, automations, campaigns, bulk messages, files",
  );
});
