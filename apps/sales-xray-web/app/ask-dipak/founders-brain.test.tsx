/**
 * Founders Brain v0 (owner's order, 18 Dec 2026): off by default, the menu row
 * only for owners and admins where it is on, one question per screen, and the
 * founder's answer shown in the chat with its own label and no lesson actions.
 * A fake server holds fictional answers.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ChatMessage } from "./chat-message";
import { FoundersBrainRow, FoundersBrainScreen } from "./founders-brain";
import { firstOpen } from "./founders-brain-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const QUESTIONS = [
  { id: "fb01", text: "What does your company sell?" },
  { id: "fb02", text: "Who is your ideal customer?" },
  { id: "fb03", text: "Why do customers choose you?" },
];

let host: HTMLDivElement;
let root: Root;
let state: {
  enabled: boolean;
  can_edit: boolean;
  answers: Record<string, string>;
};
let writes: { path: string; body: unknown }[];

function brain() {
  if (!state.enabled) return { enabled: false };
  return {
    enabled: true,
    can_edit: state.can_edit,
    questions: QUESTIONS.map((q) => ({
      ...q,
      answer: state.answers[q.id] ?? null,
    })),
    answered: Object.keys(state.answers).length,
    total: QUESTIONS.length,
  };
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  state = { enabled: true, can_edit: true, answers: { fb01: "Training." } };
  writes = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace("/v1/sales-xray/founders-brain", "");
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status });
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { text: string };
        writes.push({ path, body });
        state.answers[decodeURIComponent(path.split("/").at(-1)!)] = body.text;
      }
      return json(brain());
    }),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const button = (text: string) =>
  [...host.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === text,
  );
const click = async (text: string) => {
  await act(async () => button(text)!.click());
};
async function type(text: string) {
  const field = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("draws no menu row while the brain is off or for a seller", async () => {
  state.enabled = false;
  await act(async () => root.render(<FoundersBrainRow />));
  expect(host.textContent).toBe("");
  state.enabled = true;
  state.can_edit = false;
  await act(async () => root.render(<FoundersBrainRow key="seller" />));
  expect(host.textContent).toBe("");
});

it("shows owners how many questions they have answered", async () => {
  await act(async () => root.render(<FoundersBrainRow />));
  expect(host.textContent).toContain("Founders Brain");
  expect(host.textContent).toContain("1 of 3 answered");
});

it("asks one question at a time, from the first unanswered, and saves", async () => {
  await act(async () => root.render(<FoundersBrainScreen back={() => {}} />));
  expect(host.querySelector("h1")?.textContent).toBe(
    "Who is your ideal customer?",
  );
  expect(host.textContent).toContain("Question 2 of 3");
  await click("Save and next");
  expect(host.textContent).toContain(
    "Write your answer, or skip this question.",
  );
  expect(writes).toEqual([]);
  await type("  Owners of small sales teams.  ");
  await click("Save and next");
  expect(writes).toEqual([
    { path: "/answers/fb02", body: { text: "Owners of small sales teams." } },
  ]);
  expect(host.querySelector("h1")?.textContent).toBe(
    "Why do customers choose you?",
  );
  await click("Skip for now");
  expect(host.querySelector("h1")?.textContent).toBe("Your answers are in");
  expect(host.querySelectorAll("ol li")).toHaveLength(3);
  // An answered question opens with its answer, ready to change.
  await click("Who is your ideal customer?");
  expect(host.querySelector("textarea")?.value).toBe(
    "Owners of small sales teams.",
  );
});

it("says so, and offers nothing, where the brain is off", async () => {
  state.enabled = false;
  await act(async () => root.render(<FoundersBrainScreen back={() => {}} />));
  expect(host.textContent).toContain(
    "Founders Brain isn’t on for your company yet.",
  );
  expect(host.querySelector("textarea")).toBeNull();
});

it("opens at the first unanswered question", () => {
  expect(
    firstOpen([
      { id: "a", text: "A", answer: "x" },
      { id: "b", text: "B", answer: null },
    ]),
  ).toBe(1);
  expect(firstOpen([{ id: "a", text: "A", answer: "x" }])).toBe(0);
});

it("labels the founder's answer in the chat and gives it no lesson actions", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  await act(async () =>
    root.render(
      <ChatMessage
        message={{
          id: "f1",
          role: "assistant",
          source: "founder",
          label: "Founder's answer",
          text: "Show the cost of the problem first, then the price.",
        }}
        active={false}
        reveal={false}
        busy={false}
        onSuggestion={() => {}}
        onOther={() => {}}
      />,
    ),
  );
  expect(host.textContent).toContain("Founder's answer");
  expect(host.textContent).toContain("Show the cost of the problem first");
  expect(host.textContent).not.toContain("Dipak's lesson");
  expect(host.textContent).not.toContain("Translated");
  expect(host.textContent).not.toContain("Practise with me");
});
