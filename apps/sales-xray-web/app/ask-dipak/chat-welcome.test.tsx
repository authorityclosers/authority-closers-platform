// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("./mark-sound", () => ({ playMarkSound: vi.fn() }));

import { ChatWelcome, HELLO_QUESTIONS, STARTERS } from "./chat-welcome";
import { playMarkSound } from "./mark-sound";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

// Owner, live bench, 12 Dec 2026: the mark's sound as it draws, and a new
// question under the hello every few seconds.
it("plays the mark's sound once and rolls to a new question, the first kept for readers", async () => {
  await act(async () =>
    root.render(
      <ChatWelcome
        busy={false}
        report={null}
        history={[]}
        onResume={() => undefined}
        onAsk={() => undefined}
      />,
    ),
  );
  expect(playMarkSound).toHaveBeenCalledTimes(1);
  const title = host.querySelector("h2")!;
  const shown = () =>
    [...title.querySelectorAll("[data-shown]")]
      .map((line) => line.textContent)
      .join();
  expect(shown()).toBe(HELLO_QUESTIONS[0]);
  await act(async () => vi.advanceTimersByTime(3400));
  expect(shown()).toBe(HELLO_QUESTIONS[1]);
  expect(title.textContent).toContain(HELLO_QUESTIONS[0]);
  expect(host.textContent).toContain("Hey! Dipak this side.");
});

it("starts with the two objections every seller hears, asked in full", async () => {
  const onAsk = vi.fn();
  await act(async () =>
    root.render(
      <ChatWelcome
        busy={false}
        report={null}
        history={[]}
        onResume={() => undefined}
        onAsk={onAsk}
      />,
    ),
  );
  const cards = [
    ...host.querySelectorAll<HTMLButtonElement>(
      '[data-sx-feature="askdipak_chat_welcome_ask"]',
    ),
  ];
  expect(
    cards.slice(0, 2).map((card) => card.querySelector("strong")!.textContent),
  ).toEqual(["“I will get back to you”", "“Your price is too high”"]);
  await act(async () => cards[0].click());
  await act(async () => cards[1].click());
  // The server knows these very words (tests/unit/ask_dipak/test_objections.py).
  expect(onAsk.mock.calls.map(([text]) => text)).toEqual([
    "The buyer says “I will get back to you”. What do I say?",
    "The buyer says “Your price is too high”. What do I say?",
  ]);
  // One question, three things to ask: no more on the first screen.
  expect(cards).toHaveLength(3);
  expect(STARTERS).toHaveLength(4);
});

it("keeps the last chat one tap away and the rest behind one button", async () => {
  const onResume = vi.fn();
  const onAll = vi.fn();
  await act(async () =>
    root.render(
      <ChatWelcome
        busy={false}
        report="call-1"
        history={[
          { id: "a", title: "Price talk" },
          { id: "b", title: "Older one" },
        ]}
        onResume={onResume}
        onAsk={() => undefined}
        onAll={onAll}
      />,
    ),
  );
  expect(host.textContent).toContain("Price talk");
  expect(host.textContent).not.toContain("Older one");
  expect(host.querySelectorAll("li")).toHaveLength(3);
  const tap = (name: string) =>
    act(async () =>
      host.querySelector<HTMLElement>(`[data-sx-feature="${name}"]`)!.click(),
    );
  await tap("askdipak_chat_welcome_continue");
  await tap("askdipak_chat_welcome_all_chats");
  expect(onResume).toHaveBeenCalledWith("a");
  expect(onAll).toHaveBeenCalledTimes(1);
});
