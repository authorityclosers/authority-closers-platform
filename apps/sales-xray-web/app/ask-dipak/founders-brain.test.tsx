/**
 * Founders Brain v0 (owner's order, 18 Dec 2026): off by default, the menu row
 * only for owners and admins where it is on, Dipak's seven-day interview one
 * question per screen with a break after a few, picking up at the next open
 * one, and the founder's answer shown in the chat with its own label and no
 * lesson actions. A fake server holds fictional answers.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { notify } from "../notice-center";
import { ChatMessage } from "./chat-message";
import { FoundersBrainRow, FoundersBrainScreen } from "./founders-brain";
import type { Recognition } from "./use-dictation";

vi.mock("../notice-center", () => ({ notify: vi.fn() }));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const part = (day: number, name: string, intro: string | null) => ({
  day,
  part: name,
  intro,
  topic: "Topic",
});
const QUESTIONS = [
  { id: "q001", number: 1, text: "When did you start the company?" },
  { id: "q002", number: 2, text: "What gave you the idea?" },
  { id: "q003", number: 3, text: "Who is our best-fit customer?" },
  { id: "q004", number: 4, text: "What do they buy first?" },
].map((q) => ({
  ...q,
  ...(q.number < 3
    ? part(1, "How the company began", "It’s my first day.")
    : part(2, "Meet the customer", null)),
}));

let host: HTMLDivElement;
let root: Root;
let state: {
  enabled: boolean;
  can_edit: boolean;
  answers: Record<string, string>;
  skipped: string[];
};
let writes: { path: string; body: unknown }[];

function brain() {
  if (!state.enabled) return { enabled: false };
  return {
    enabled: true,
    can_edit: state.can_edit,
    title: "Founder’s Brain: The First Seven Days in Sales",
    framing: "Imagine I joined your sales team this morning.",
    per_sitting: 2,
    days: [
      { day: 1, theme: "The founder’s story" },
      { day: 2, theme: "The customer’s problem" },
    ],
    questions: QUESTIONS.map((q) => ({
      ...q,
      answer: state.answers[q.id] ?? null,
      skipped: state.skipped.includes(q.id) && !state.answers[q.id],
    })),
    next:
      QUESTIONS.find(
        (q) => !state.answers[q.id] && !state.skipped.includes(q.id),
      )?.id ??
      QUESTIONS.find((q) => !state.answers[q.id])?.id ??
      null,
    answered: Object.keys(state.answers).length,
    total: QUESTIONS.length,
  };
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  state = {
    enabled: true,
    can_edit: true,
    answers: { q001: "In 2019." },
    skipped: [],
  };
  writes = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace("/v1/sales-xray/founders-brain", "");
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status });
      const id = decodeURIComponent(path.split("/").at(-1)!);
      if (init?.method === "PUT" && path.startsWith("/skips/")) {
        writes.push({ path, body: null });
        state.skipped.push(id);
      } else if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { text: string };
        writes.push({ path, body });
        state.answers[id] = body.text;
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
  expect(host.textContent).toContain("1 of 4 answered");
});

it("says where Back leads: Ask Dipak, or Home when opened from there", async () => {
  const back = vi.fn();
  await act(async () => root.render(<FoundersBrainScreen back={back} />));
  expect(button("Ask Dipak")).toBeDefined();
  await act(async () =>
    root.render(<FoundersBrainScreen back={back} to="Home" />),
  );
  expect(button("Ask Dipak")).toBeUndefined();
  await click("Home");
  expect(back).toHaveBeenCalledOnce();
});

it("opens on Dipak's framing and picks up at the next open question", async () => {
  await act(async () => root.render(<FoundersBrainScreen back={() => {}} />));
  expect(host.querySelector("h1")?.textContent).toBe(
    "The first seven days in sales",
  );
  expect(host.textContent).toContain(
    "Imagine I joined your sales team this morning.",
  );
  expect(host.textContent).toContain("1 of 4 answered");
  expect(host.querySelectorAll("details")).toHaveLength(2);
  await click("Continue with question 2");
  expect(host.querySelector("h1")?.textContent).toBe("What gave you the idea?");
  expect(host.textContent).toContain("Day 1 · How the company began");
  expect(host.textContent).toContain("Question 2 of 4");
  expect(host.textContent).toContain("“It’s my first day.”");
});

it("asks one at a time, saves, skips, and pauses after a few", async () => {
  await act(async () => root.render(<FoundersBrainScreen back={() => {}} />));
  await click("Continue with question 2");
  await click("Save and next");
  expect(host.textContent).toContain(
    "Write your answer, or skip this question.",
  );
  expect(writes).toEqual([]);
  await type("  A friend’s shop kept losing leads.  ");
  await click("Save and next");
  expect(writes).toEqual([
    {
      path: "/answers/q002",
      body: { text: "A friend’s shop kept losing leads." },
    },
  ]);
  expect(host.querySelector("h1")?.textContent).toBe(
    "Who is our best-fit customer?",
  );
  expect(host.textContent).toContain("Day 2 · Meet the customer");
  await click("Skip for now");
  expect(writes.at(-1)).toEqual({ path: "/skips/q003", body: null });
  // Two in this sitting (the fake's per_sitting): a break, and where it resumes.
  expect(host.querySelector("h1")?.textContent).toBe("A good place to pause");
  expect(host.textContent).toContain("Next time, you start at question 4.");
  await click("Keep going");
  expect(host.querySelector("h1")?.textContent).toBe("What do they buy first?");
  await type("The starter plan.");
  await click("Save and next");
  // Only the skipped question is left: it comes back now.
  expect(host.querySelector("h1")?.textContent).toBe(
    "Who is our best-fit customer?",
  );
  await click("All questions");
  expect(host.textContent).toContain("3 of 4 answered");
  expect(host.textContent).toContain("Skipped");
  // An answered question opens with its answer, ready to change.
  await click("When did you start the company?");
  expect(host.querySelector("textarea")?.value).toBe("In 2019.");
});

it("takes a spoken answer for review, and saves only on Save", async () => {
  const heard: Recognition[] = [];
  class Speech {
    lang = "";
    continuous = false;
    interimResults = false;
    onresult: Recognition["onresult"] = null;
    onerror: Recognition["onerror"] = null;
    onend: Recognition["onend"] = null;
    start = vi.fn();
    stop = vi.fn();
    abort = vi.fn();
    constructor() {
      heard.push(this);
    }
  }
  vi.stubGlobal("SpeechRecognition", Speech);
  window.localStorage.clear();
  const notices = vi.mocked(notify);
  notices.mockClear();
  await act(async () => root.render(<FoundersBrainScreen back={() => {}} />));
  await click("Continue with question 2");
  const language = host.querySelector("select")!;
  await act(async () => {
    language.value = "mr-IN";
    language.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await type("It began in Pune.");
  await click("Speak");
  expect(heard[0].lang).toBe("mr-IN");
  expect(host.textContent).toContain("Listening…");
  // What is being said isn't in the box yet, so nothing can save over it.
  expect(button("Save and next")!.disabled).toBe(true);
  expect(button("Skip for now")!.disabled).toBe(true);
  await click("Stop");
  expect(heard[0].stop).toHaveBeenCalledOnce();
  await act(async () => {
    heard[0].onresult?.({ results: [[{ transcript: "A friend lost leads" }]] });
    heard[0].onend?.();
  });
  expect(host.querySelector("textarea")!.value).toBe(
    "It began in Pune. A friend lost leads",
  );
  expect(writes).toEqual([]);
  // A refused microphone keeps the words.
  await click("Speak");
  await act(async () => heard[1].onerror?.());
  expect(notices).toHaveBeenCalledOnce();
  expect(host.querySelector("textarea")!.value).toContain("A friend lost");
  await click("Save and next");
  expect(writes).toEqual([
    {
      path: "/answers/q002",
      body: { text: "It began in Pune. A friend lost leads" },
    },
  ]);
  // The next question keeps the language, and leaving it lets the mic go.
  expect(host.querySelector("select")!.value).toBe("mr-IN");
  await click("Speak");
  await click("All questions");
  expect(heard[2].abort).toHaveBeenCalledOnce();
});

it("keeps typing only where speech isn't supported", async () => {
  await act(async () => root.render(<FoundersBrainScreen back={() => {}} />));
  await click("Continue with question 2");
  expect(host.querySelector("textarea")).not.toBeNull();
  expect(button("Speak")).toBeUndefined();
  expect(host.querySelector("select")).toBeNull();
});

it("lets a seller read the founder's answers, and change nothing", async () => {
  // The bell's "Founders Brain updated" brings the whole team here.
  state.can_edit = false;
  await act(async () => root.render(<FoundersBrainScreen back={() => {}} />));
  expect(host.querySelector("h1")?.textContent).toBe("Your founder’s answers");
  expect(host.textContent).toContain("When did you start the company?");
  expect(host.textContent).toContain("In 2019.");
  expect(host.textContent).not.toContain("What gave you the idea?");
  expect(host.textContent).not.toContain("isn’t on");
  expect(host.querySelector("textarea")).toBeNull();
  await act(async () => root.unmount());
  root = createRoot(host);
  state.answers = {};
  await act(async () => root.render(<FoundersBrainScreen back={() => {}} />));
  expect(host.textContent).toContain("No answers yet.");
});

it("says so, and offers nothing, where the brain is off", async () => {
  state.enabled = false;
  await act(async () => root.render(<FoundersBrainScreen back={() => {}} />));
  expect(host.textContent).toContain(
    "Founders Brain isn’t on for your company yet.",
  );
  expect(host.querySelector("textarea")).toBeNull();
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
