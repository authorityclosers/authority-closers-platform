/**
 * Founders Brain: off by default, the menu row only for owners and admins
 * where it is on. It opens on today's one question; after Save it shows what
 * landed, in the founder's own words, and goes on; after a few it is done for
 * today. Every question stays one tap away, a free thought is added to the
 * answer it fits, and a seller reads what is new first. In the chat the
 * founder's answer is the reply. A fake server holds fictional answers.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { forgetTyped } from "../leads/typed-text";
import { notify } from "../notice-center";
import { ChatMessage } from "./chat-message";
import { FounderReply } from "./founder-reply";
import {
  FoundersBrainRow,
  FoundersBrainScreen,
  LEARNED_MS,
} from "./founders-brain";
import { handedAsk, takeAsk } from "./nav";
import type { Recognition } from "./use-dictation";

vi.mock("../notice-center", () => ({ notify: vi.fn() }));
/** Who is signed in, and in which workspace. */
const signedIn = vi.hoisted(() => ({
  context: null as { tenantId: string; personId: string } | null,
}));
vi.mock("../workspace-access", async (original) => ({
  ...(await original<typeof import("../workspace-access")>()),
  useWorkspaceAccess: () => ({ context: signedIn.context }),
}));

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
  /** When an answer was given, for the ones a test dates. */
  dates: Record<string, string>;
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
      answered_at: state.dates[q.id] ?? null,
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
    dates: {},
    skipped: [],
  };
  writes = [];
  signedIn.context = null;
  window.localStorage.clear();
  takeAsk();
  // Less motion: nothing waits for a movement, and nothing goes on by itself.
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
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
    (item) =>
      item.textContent?.trim() === text ||
      item.getAttribute("aria-label") === text,
  );
const click = async (text: string) => {
  await act(async () => {
    button(text)!.click();
    await new Promise((done) => setTimeout(done, 10));
  });
};
const heading = () => host.querySelector("h1")?.textContent;
const open = (props: Partial<Parameters<typeof FoundersBrainScreen>[0]> = {}) =>
  act(async () =>
    root.render(<FoundersBrainScreen back={() => {}} {...props} />),
  );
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

it("says what it is once, before the first answer", async () => {
  state.answers = {};
  await open();
  expect(heading()).toBe("Teach your team once");
  expect(host.textContent).toContain("Shown only to people in your company");
  expect(host.querySelector("textarea")).toBeNull();
  await click("Start");
  expect(heading()).toBe("When did you start the company?");
  expect(host.textContent).toContain("“It’s my first day.”");
  await act(async () => root.unmount());
  root = createRoot(host);
  await open();
  expect(heading()).toBe("When did you start the company?");
});

it("opens on today's one question, with a count for today only", async () => {
  await open();
  expect(heading()).toBe("What gave you the idea?");
  expect(host.textContent).toContain("1 of 2 today");
  expect(host.textContent).toContain("How the company began");
  // Not how long the whole list is, and no opening line in a part under way.
  expect(host.textContent).not.toContain("of 4");
  expect(host.textContent).not.toContain("It’s my first day.");
  // Nothing to save yet, so no Save.
  expect(button("Save")).toBeUndefined();
  expect(button("Skip")).toBeDefined();
});

it("shows what landed after Save, in his words, then asks the next", async () => {
  await open();
  await type("  A friend’s shop lost leads. We wrote each one down.  ");
  await click("Save");
  expect(writes).toEqual([
    {
      path: "/answers/q002",
      body: { text: "A friend’s shop lost leads. We wrote each one down." },
    },
  ]);
  expect(heading()).toContain("Learned");
  expect(heading()).toContain("Story, 2 of 2 answered");
  const lines = [...host.querySelectorAll("ul li")].map((li) => li.textContent);
  expect(lines).toEqual([
    "A friend’s shop lost leads.",
    "We wrote each one down.",
  ]);
  await click("Next question");
  expect(heading()).toBe("Who is our best-fit customer?");
  expect(host.textContent).toContain("2 of 2 today");
  await click("Skip");
  expect(writes.at(-1)).toEqual({ path: "/skips/q003", body: null });
  // Two today (the fake's per_sitting): done, and more only when he wants.
  expect(heading()).toBe("Done for today");
  await click("Keep going");
  expect(heading()).toBe("What do they buy first?");
  await type("The starter plan.");
  await click("Save");
  await click("Next question");
  // Only the skipped question is left: it comes back now.
  expect(heading()).toBe("Who is our best-fit customer?");
});

it("goes on by itself after a moment, unless less motion is asked for", async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    await open();
    await type("A friend’s shop lost leads.");
    await act(async () => {
      button("Save")!.click();
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(heading()).toContain("Learned");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LEARNED_MS);
    });
    expect(heading()).toBe("Who is our best-fit customer?");
  } finally {
    vi.useRealTimers();
  }
});

it("starts today's count from what was answered earlier today", async () => {
  state.answers = { q001: "In 2019.", q002: "A friend." };
  state.dates = {
    q001: new Date().toISOString(),
    q002: new Date().toISOString(),
  };
  await open();
  expect(heading()).toBe("Done for today");
  await act(async () => root.unmount());
  root = createRoot(host);
  // Home's button asks for a question, so there is one.
  await open({ ask: "today" });
  expect(heading()).toBe("Who is our best-fit customer?");
});

it("keeps every question a tap away, and unsaved words with them", async () => {
  state.skipped = ["q003"];
  await open();
  await type("Half an answer");
  await click("All questions");
  expect(host.textContent).toContain("1 of 4 answered");
  expect(host.textContent).toContain("Skipped");
  expect(host.querySelectorAll("details")).toHaveLength(2);
  // An answered question opens with its answer, ready to change.
  await act(async () =>
    [...host.querySelectorAll("button")]
      .find((item) => item.textContent?.includes("When did you start"))!
      .click(),
  );
  expect(host.querySelector("textarea")?.value).toBe("In 2019.");
  expect(button("Save")).toBeUndefined();
  await type("In 2019, in a garage.");
  await click("Save");
  expect(heading()).toContain("Updated");
  await click("Done");
  expect(heading()).toBe("All questions");
  await click("Founders Brain");
  expect(host.querySelector("textarea")?.value).toBe("Half an answer");
});

it("keeps unsaved words when he leaves, for him in this workspace only", async () => {
  const box = () => host.querySelector("textarea")?.value;
  const again = async (tenantId: string, personId: string) => {
    await act(async () => root.unmount());
    root = createRoot(host);
    signedIn.context = { tenantId, personId };
    await open();
  };
  const kept = () =>
    Object.keys(window.localStorage).filter((key) =>
      key.startsWith("sx-draft:"),
    );
  signedIn.context = { tenantId: "t", personId: "p" };
  await open();
  await type("A long answer, not saved yet.");
  await again("t", "q");
  expect(box()).toBe("");
  await again("u", "p");
  expect(box()).toBe("");
  await again("t", "p");
  expect(heading()).toBe("What gave you the idea?");
  expect(box()).toBe("A long answer, not saved yet.");
  // Saved: nothing waits any more, also when he leaves before the next one.
  await click("Save");
  expect(kept()).toEqual([]);
  await again("t", "p");
  expect(box()).toBe("");
  // Something new to say is kept the same way, and logging out forgets it.
  await click("Add something new");
  await type("Free delivery above ten.");
  await again("t", "p");
  await click("Add something new");
  expect(box()).toBe("Free delivery above ten.");
  forgetTyped();
  expect(kept()).toEqual([]);
});

it("adds a new thought to the answer it fits, never over it", async () => {
  await open();
  await click("Add something new");
  await type("We start every company meeting with one customer story.");
  expect(host.textContent).toContain("Goes with");
  const [first] = host.querySelectorAll<HTMLInputElement>("input[type=radio]");
  expect(first.checked).toBe(true);
  expect(first.parentElement?.textContent).toBe(
    "When did you start the company?",
  );
  expect(writes).toEqual([]);
  await click("Add");
  expect(writes).toEqual([
    {
      path: "/answers/q001",
      body: {
        text: "In 2019.\n\nWe start every company meeting with one customer story.",
      },
    },
  ]);
  // Only the new words are shown as learned.
  expect(host.querySelectorAll("ul li")).toHaveLength(1);
});

it("lets him pick where a thought belongs", async () => {
  await open({ ask: "new" });
  await type("Free delivery above ten.");
  await click("Choose a question");
  expect(heading()).toBe("Where does it belong?");
  await act(async () =>
    [...host.querySelectorAll("button")]
      .find((item) => item.textContent?.includes("What do they buy first?"))!
      .click(),
  );
  expect(host.querySelector("textarea")?.value).toBe(
    "Free delivery above ten.",
  );
  await click("Add");
  expect(writes).toEqual([
    { path: "/answers/q004", body: { text: "Free delivery above ten." } },
  ]);
});

it("hands the question to the chat to try it", async () => {
  await open();
  await type("A friend’s shop lost leads.");
  await click("Save");
  await click("Try it");
  expect(takeAsk()).toBe("What gave you the idea?");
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
  const notices = vi.mocked(notify);
  notices.mockClear();
  await open();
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
  expect(button("Save")).toBeUndefined();
  expect(button("Skip")).toBeUndefined();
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
  await click("Save");
  expect(writes).toEqual([
    {
      path: "/answers/q002",
      body: { text: "It began in Pune. A friend lost leads" },
    },
  ]);
  // The next question keeps the language, and leaving it lets the mic go.
  await click("Next question");
  expect(host.querySelector("select")!.value).toBe("mr-IN");
  await click("Speak");
  await click("All questions");
  expect(heard[2].abort).toHaveBeenCalledOnce();
});

it("keeps typing only where speech isn't supported", async () => {
  await open();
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

it("puts what is new since the last visit on top for a seller", async () => {
  state.can_edit = false;
  state.answers.q003 = "An office of ten people that is moving.";
  state.dates = {
    q001: new Date(Date.now() - 86_400_000).toISOString(),
    q003: new Date(Date.now() - 60_000).toISOString(),
  };
  window.localStorage.setItem(
    "sx:founders-brain:seen:null",
    String(Date.now() - 3_600_000),
  );
  await open();
  const fresh = host.querySelector('[aria-label="New answers"]')!;
  expect(fresh.querySelector("h2")?.textContent).toBe("New · 1");
  expect(fresh.textContent).toContain("An office of ten people");
  expect(fresh.textContent).not.toContain("In 2019.");
  // The button leads to Chat, not to Lessons, and asks nothing by itself.
  await click("Ask a question");
  expect(handedAsk()).toBe(true);
  expect(takeAsk()).toBe("");
  // A tap opens the whole answer.
  const answer = fresh.querySelector("button")!;
  expect(answer.getAttribute("aria-expanded")).toBe("false");
  await act(async () => answer.click());
  expect(answer.getAttribute("aria-expanded")).toBe("true");
});

it("says so, and offers nothing, where the brain is off", async () => {
  state.enabled = false;
  await act(async () => root.render(<FoundersBrainScreen back={() => {}} />));
  expect(host.textContent).toContain(
    "Founders Brain isn’t on for your company yet.",
  );
  expect(host.querySelector("textarea")).toBeNull();
});

it("answers in the chat with the founder's words, then Dipak's tip", async () => {
  const more = vi.fn();
  await act(async () =>
    root.render(
      <FounderReply
        message={{
          id: "f1",
          role: "assistant",
          source: "founder",
          text: "Show the cost of the problem first, then the price.",
          founder_question: "How do you explain the price?",
        }}
        tip={{
          id: "t1",
          role: "assistant",
          source: "approved",
          tip: true,
          lesson_id: "PB03",
          text: "Ask what they compare it with.",
          suggestions: [{ id: "PB04", text: "What if it is the budget?" }],
        }}
        active
        reveal={false}
        busy={false}
        onSuggestion={() => {}}
        onRevealed={() => {}}
        onMore={more}
      />,
    ),
  );
  const said = host.textContent!;
  const order = [
    "How do you explain the price?",
    "Show the cost of the problem first",
    "Dipak’s tip",
    "Ask what they compare it with.",
    "See the lesson",
    "What if it is the budget?",
  ].map((words) => said.indexOf(words));
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(order[0]).toBeGreaterThanOrEqual(0);
  // One reply, and Dipak's longer guidance only when asked for.
  expect(host.querySelectorAll("article")).toHaveLength(1);
  expect(more).not.toHaveBeenCalled();
  await click("More from Dipak");
  expect(more).toHaveBeenCalledWith("More from Dipak");
});

it.each([
  ["a reply kept from before", { text: "" }],
  [
    "a line for older versions of the app",
    { text: "For this, go by your founder’s answer.", way_only: true },
  ],
])(
  "gives only the way to the lesson where the founder's words are the facts: %s",
  async (_name, sent) => {
    await act(async () =>
      root.render(
        <FounderReply
          message={{
            id: "f1",
            role: "assistant",
            source: "founder",
            text: "Ten percent, and only above twenty chairs.",
          }}
          tip={{
            id: "t1",
            role: "assistant",
            source: "approved",
            tip: true,
            lesson_id: "PB03",
            ...sent,
          }}
          active={false}
          reveal={false}
          busy={false}
          onSuggestion={() => {}}
          onRevealed={() => {}}
          onMore={() => {}}
        />,
      ),
    );
    expect(host.textContent).not.toContain("Dipak’s tip");
    expect(host.textContent).not.toContain("go by your founder");
    expect(button("See the lesson")).toBeDefined();
    expect(button("More from Dipak")).toBeUndefined();
  },
);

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
