/**
 * "Talk freely" and what the team asks, on the brain's own screen. The founder
 * talks for as long as he likes: his words show and stay on the phone, nothing
 * is sent before he keeps it, and what he keeps is what he said. A question of
 * the team is answered once, for everyone or for who asked alone; a seller
 * sees and takes back only his own. A made-up server and a made-up microphone.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ChatMessage } from "./chat-message";
import { FoundersBrainScreen } from "./founders-brain";
import type { AnsweredAsk, OwnAsk, TeamAsk } from "./founders-brain-client";
import { QUIET_MS, heardOf } from "./use-long-talk";
import { dictating } from "./use-dictation";

vi.mock("../notice-center", () => ({ notify: vi.fn() }));
vi.mock("../workspace-access", async (original) => ({
  ...(await original<typeof import("../workspace-access")>()),
  useWorkspaceAccess: () => ({
    context: { tenantId: "tenant", personId: "person" },
  }),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Said = { transcript: string }[] & { isFinal?: boolean };
/** The microphone a test speaks into. */
class Mic {
  static all: Mic[] = [];
  static get now() {
    return Mic.all.at(-1)!;
  }
  lang = "";
  continuous = false;
  interimResults = false;
  onresult: ((event: { results: Said[] }) => void) | null = null;
  onerror: ((event?: { error?: string }) => void) | null = null;
  onend: (() => void) | null = null;
  onstart: (() => void) | null = null;
  results: Said[] = [];
  live = false;
  constructor() {
    Mic.all.push(this);
  }
  start() {
    this.live = true;
    this.onstart?.();
  }
  stop() {
    this.live = false;
    this.onend?.();
  }
  abort() {
    this.live = false;
  }
  hear(words: string, isFinal = true) {
    const said = Object.assign([{ transcript: words }], { isFinal }) as Said;
    this.results = [
      ...this.results.filter((one) => one.isFinal),
      said,
    ] as Said[];
    this.onresult?.({ results: this.results });
  }
}

const QUESTIONS = [
  ["q002", 1, "When did you start the company?"],
  ["q097", 5, "What’s the standard price?"],
  ["q100", 5, "Are there any extra charges?"],
  ["q110", 5, "What’s the biggest discount I can give without approval?"],
  ["q129", 6, "There’s no reply. When do I try again?"],
  ["q142", 6, "When will I get it?"],
] as const;

const waits = (over: Partial<TeamAsk> = {}): TeamAsk => ({
  id: "a1",
  question: "Can I give EMI on ten chairs?",
  also: [],
  who: ["Rohan Kulkarni", "Isha Mehta", "Dev Patil"],
  people: 3,
  times: 6,
  asked_at: new Date().toISOString(),
  only_them: false,
  ...over,
});

let host: HTMLDivElement;
let root: Root;
let edits: boolean;
let waiting: TeamAsk[];
let answered: AnsweredAsk[];
let mine: OwnAsk[];
let answers: Record<string, string>;
let hidden: string[];
let own: { topic: string; question: string; answer: string }[];
let sent: { path: string; body: Record<string, unknown> | null }[];
/** What the next write comes back with, when it is no plain yes. */
let refuse: { status: number; detail: string } | null;
let known: { question: string; answer: string } | null;

const brain = () => ({
  enabled: true,
  can_edit: edits,
  title: "Founder’s Brain",
  framing: "",
  per_sitting: 5,
  days: [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, theme: `Day ${day}` })),
  questions: QUESTIONS.map(([id, day, text], at) => ({
    id,
    number: at + 1,
    day,
    part: `Part ${day}`,
    intro: null,
    topic: "Topic",
    text,
    answer: answers[id] ?? null,
    skipped: false,
  })),
  next: QUESTIONS.find(([id]) => !answers[id])?.[0] ?? null,
  answered: Object.keys(answers).length,
  total: QUESTIONS.length,
  own: own.map((item, at) => ({
    ...item,
    id: `o${at}`,
    owner_only: false,
    updated_at: null,
  })),
  owner_only: hidden,
  asks: edits ? { waiting, answered } : { mine },
});

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  edits = true;
  waiting = [];
  answered = [];
  mine = [];
  answers = { q002: "In 2019." };
  hidden = [];
  own = [];
  sent = [];
  refuse = null;
  known = null;
  Mic.all = [];
  window.localStorage.clear();
  vi.stubGlobal("SpeechRecognition", Mic);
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
      if (path.startsWith("/search")) return json({ hits: [] });
      if (init?.method !== "POST") return json(brain());
      const body = init.body ? JSON.parse(String(init.body)) : null;
      sent.push({ path, body });
      if (refuse) return json({ detail: refuse.detail }, refuse.status);
      if (path === "/talk") {
        for (const piece of body.pieces)
          if (piece.question_id) answers[piece.question_id] = piece.text;
          else own.push({ ...piece, answer: piece.text });
      }
      if (path === "/asks")
        return json(
          known && !body.anyway
            ? { known }
            : {
                ask: {
                  id: "m9",
                  question: body.question,
                  asked_at: new Date().toISOString(),
                  answered: false,
                  answer: null,
                  by: null,
                  answered_at: null,
                  only_you: false,
                },
              },
        );
      if (path.endsWith("/back")) mine = [];
      if (path.endsWith("/away") || path.endsWith("/answer"))
        waiting = waiting.slice(1);
      return json(brain());
    }),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const page = () => document.body.textContent ?? "";
const button = (text: string | RegExp) =>
  [...document.querySelectorAll("button")].find((item) =>
    [item.textContent?.trim(), item.getAttribute("aria-label")].some(
      (words) =>
        words && (typeof text === "string" ? words === text : text.test(words)),
    ),
  );
const settle = () => new Promise((done) => setTimeout(done, 5));
const click = (text: string | RegExp) =>
  act(async () => {
    const found = button(text);
    if (!found) throw new Error(`no button ${text}: ${page().slice(0, 900)}`);
    found.click();
    await settle();
  });
const open = (ask: "asks" | null = null) =>
  act(async () => {
    root.render(<FoundersBrainScreen back={() => {}} ask={ask} />);
    await settle();
  });
const hear = (words: string, isFinal = true) =>
  act(async () => Mic.now.hear(words, isFinal));
async function type(text: string, at = 0) {
  await act(async () => {
    const field = document.querySelectorAll("textarea")[at];
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field),
      "value",
    )!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const heading = () => host.querySelector("h1")?.textContent?.trim();

describe("one long talk", () => {
  it("shows his words as they come, listens on after a pause, and sends nothing", async () => {
    await open();
    await click(/talk freely/i);
    expect(Mic.now.interimResults).toBe(true);
    expect(dictating()).toBe(true);
    await hear("The Classic is", false);
    expect(page()).toContain("The Classic is");
    await hear("The Classic is ₹8,400.");
    // The phone ends it after a pause; it begins again by itself.
    await act(async () => {
      Mic.now.onend?.();
      await new Promise((done) => setTimeout(done, 80));
    });
    expect(Mic.all).toHaveLength(2);
    await hear("Delivery is free above five chairs.");
    expect(page()).toContain("The Classic is ₹8,400.");
    expect(page()).toContain("Delivery is free above five chairs.");
    expect(sent).toEqual([]);
    await click("Pause");
    expect(dictating()).toBe(false);
    expect(page()).toContain("Paused. Tap to go on.");
  });

  it("cuts it into answers in his words, and keeps them all at once", async () => {
    await open();
    await click(/talk freely/i);
    await hear("The Classic is ₹8,400.");
    await hear("Delivery is free above five chairs.");
    await hear("Our workshop is closed on the second Saturday.", false);
    await click("Done");
    expect(heading()).toBe("3 answers");
    await click("Keep all");
    expect(sent).toHaveLength(1);
    expect(sent[0].path).toBe("/talk");
    expect(sent[0].body?.pieces).toEqual([
      {
        key: 1,
        text: "The Classic is ₹8,400.",
        question_id: "q097",
        question: "",
        topic: "",
        owner_only: false,
      },
      {
        key: 2,
        text: "Delivery is free above five chairs.",
        question_id: "q100",
        question: "",
        topic: "",
        owner_only: false,
      },
      // Not made final by the phone, and still his words.
      expect.objectContaining({
        text: "Our workshop is closed on the second Saturday.",
        question_id: null,
        question: "Our workshop is closed on the second Saturday",
      }),
    ]);
    expect(heading()).toBe("3 answers kept");
    expect(page()).toContain("Still quiet");
    // The themes he has said least about, each with its own microphone.
    await click(/^Talk about Follow-up/);
    expect(Mic.now.live).toBe(true);
  });

  it("lets him drop one, keep one to himself and change one first", async () => {
    await open();
    await click(/talk freely/i);
    await hear("The Classic is ₹8,400.");
    await hear("Never more than five percent discount.");
    await hear("Our workshop is closed on the second Saturday.");
    await click("Done");
    await click(/The Classic is/);
    await click("Drop");
    expect(heading()).toBe("2 answers");
    await click(/five percent/);
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[role="switch"]')!.click(),
    );
    await click(/second Saturday/);
    await click("Change");
    await type("Our workshop is closed every second Saturday.");
    await type("When is the workshop closed?", 1);
    await click("Done");
    await click("Keep all");
    expect(sent[0].body?.pieces).toEqual([
      expect.objectContaining({ question_id: "q110", owner_only: true }),
      expect.objectContaining({
        text: "Our workshop is closed every second Saturday.",
        question: "When is the workshop closed?",
      }),
    ]);
  });

  it("keeps an answer private that was private before he spoke of it again", async () => {
    answers.q110 = "Ten percent, but only I decide.";
    hidden = ["q110"];
    await open();
    await click(/talk freely/i);
    await hear("Discount is ten percent for schools.");
    await click("Done");
    expect(page()).toContain("Goes under your earlier answer");
    await click("Keep it");
    expect(sent[0].body?.pieces).toEqual([
      expect.objectContaining({ question_id: "q110", owner_only: true }),
    ]);
  });

  it("loses nothing when he leaves, and nothing when it does not save", async () => {
    await open();
    await click(/talk freely/i);
    await hear("The Classic is ₹8,400.");
    await hear("Delivery is free", false);
    await act(async () => root.unmount());
    expect(dictating()).toBe(false);
    root = createRoot(host);
    await open();
    await click("Go on with your talk");
    expect(page()).toContain("The Classic is ₹8,400.");
    expect(page()).toContain("Delivery is free");
    await click("Done");
    refuse = { status: 409, detail: "Somebody else is saving. Try again." };
    await click("Keep all");
    expect(page()).toContain("Somebody else is saving. Try again.");
    refuse = null;
    const [first] = sent;
    await click("Keep all");
    // The same talk under the same mark: never kept twice.
    expect(sent[1].body?.talk).toBe(first.body?.talk);
    expect(heading()).toBe("2 answers kept");
    await click("Done");
    expect(button("Go on with your talk")).toBeUndefined();
  });

  it("numbers its answers for good, and sends more than forty in turns", async () => {
    localStorage.setItem(
      "sx-draft:founders-brain:tenant:person:talk",
      JSON.stringify({
        id: "00000000-0000-4000-8000-000000000001",
        lines: [],
        cut: 0,
        home: null,
        pieces: Array.from({ length: 43 }, (_, at) => ({
          key: at + 1,
          text: `Answer ${at + 1}`,
          asked: null,
          question: `Question ${at + 1}`,
          part: 0,
          dropped: at === 0,
        })),
      }),
    );
    await open();
    await click("42 answers wait to be kept");
    await click("Keep all");
    const pieces = sent.map(
      ({ body }) => body?.pieces as { key: number; question: string }[],
    );
    expect(pieces.map((some) => some.length)).toEqual([40, 2]);
    expect(pieces[0][0]).toMatchObject({ key: 2, question: "Question 2" });
    expect(new Set(sent.map(({ body }) => body?.talk)).size).toBe(1);
    expect(heading()).toBe("42 answers kept");
  });

  it("says where an answer goes when its question has one already", async () => {
    answers = { q110: "Five percent." };
    await open();
    await click(/talk freely/i);
    await hear("Never give more than ten percent discount.");
    await click("Done");
    expect(page()).toContain("Goes under your earlier answer");
    await click(/biggest discount/);
    await click(/Only you/);
    // Read by others than the earlier one: it can't stand under it.
    expect(page()).toContain("Goes beside your earlier answer");
  });

  it("says plainly that there is no line, and keeps the talk", async () => {
    await open();
    await click(/talk freely/i);
    await hear("The Classic is ₹8,400.");
    await click("Done");
    const line = globalThis.fetch;
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Load failed")));
    await click("Keep it");
    expect(page()).toContain("Couldn’t reach Sales XRay just now.");
    expect(page()).not.toContain("Load failed");
    vi.stubGlobal("fetch", line);
    await click("Keep it");
    expect(heading()).toBe("1 answer kept");
  });

  it("leads back to answers that wait, without a new word", async () => {
    await open();
    await click(/talk freely/i);
    await hear("The Classic is ₹8,400.");
    await hear("Delivery is free above five chairs.");
    await click("Done");
    await act(async () => root.unmount());
    root = createRoot(host);
    await open();
    await click("2 answers wait to be kept");
    expect(heading()).toBe("2 answers");
    await click("Say more");
    await click("Done");
    expect(heading()).toBe("2 answers");
    expect(sent).toEqual([]);
  });

  it("says what is wrong: no line, no microphone, a language it cannot hear", async () => {
    await open();
    await click(/talk freely/i);
    await hear("The Classic is ₹8,400.");
    await act(async () => Mic.now.onerror?.({ error: "network" }));
    expect(page()).toContain("No internet. Your words are kept on this phone.");
    expect(page()).toContain("The Classic is ₹8,400.");
    await click("Go on");
    await act(async () => Mic.now.onerror?.({ error: "not-allowed" }));
    expect(page()).toContain("The microphone is off for this app.");
    await click("Go on");
    // "I heard nothing" is no fault: it listens on.
    await act(async () => Mic.now.onerror?.({ error: "no-speech" }));
    expect(button("Pause")).toBeTruthy();
  });

  it("stops by itself when nobody speaks", async () => {
    await open();
    vi.useFakeTimers();
    await act(async () => {
      button(/talk freely/i)!.click();
      await vi.advanceTimersByTimeAsync(10);
    });
    for (let at = 0; at < QUIET_MS / 1000 + 3; at += 1)
      await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(page()).toContain("Paused. Tap to go on.");
    expect(dictating()).toBe(false);
  });

  it("is typed or pasted where the phone cannot hear", async () => {
    vi.stubGlobal("SpeechRecognition", undefined);
    await open();
    await click(/talk freely/i);
    await type("The Classic is ₹8,400.\nDelivery is free above five chairs.");
    await click("Done");
    expect(heading()).toBe("2 answers");
  });

  it("is not offered with a server that cannot keep it, nor to a seller", async () => {
    edits = false;
    await open();
    expect(button(/talk freely/i)).toBeUndefined();
  });

  it("reads Android's repeated results once", () => {
    const said = (words: string, isFinal = true) =>
      Object.assign([{ transcript: words }], { isFinal });
    expect(
      heardOf([
        said("we"),
        said("we sell"),
        said("we sell chairs"),
        said("we sell chairs"),
        said("and tables", false),
      ]),
    ).toEqual({ lines: ["we sell chairs"], live: "and tables" });
  });
});

describe("what the team asks", () => {
  it("is on the founder's first screen, answered once for everyone", async () => {
    waiting = [
      waits(),
      waits({
        id: "a2",
        question: "Is it washable?",
        people: 1,
        who: ["Isha"],
      }),
    ];
    await open();
    expect(page()).toContain("Rohan and 2 more ask");
    await click(/Can I give EMI/);
    await hear("Yes, three months.");
    await click("Stop");
    await click("Send");
    expect(sent.at(-1)).toMatchObject({
      path: "/asks/a1/answer",
      body: {
        text: "Yes, three months.",
        to: "everyone",
        question: "Can I give EMI on ten chairs?",
      },
    });
    expect(heading()).toBe("Rohan and 2 more have it");
    await click("Next: Isha asks");
    expect(heading()).toBe("Is it washable?");
  });

  it("goes back to one person alone when it is about a discount", async () => {
    waiting = [
      waits({
        question: "Can I give the school 12% discount?",
        who: ["Dev Patil"],
        people: 1,
        times: 1,
        only_them: true,
      }),
    ];
    await open("asks");
    expect(heading()).toBe("Asked, not answered");
    await click(/12% discount/);
    await click("Stop");
    expect(page()).toContain(
      "Only Dev gets it. Owners and admins can see it too.",
    );
    await type("Yes, this once.");
    await click("Send to Dev");
    expect(sent.at(-1)?.body).toEqual({
      text: "Yes, this once.",
      to: "askers",
    });
  });

  it("shows what another admin answered first, before his own goes over it", async () => {
    waiting = [waits({ also: ["Kya EMI milega?"] })];
    await open("asks");
    await click(/Can I give EMI/);
    expect(page()).toContain("Also asked as “Kya EMI milega?”");
    await click("Stop");
    await type("Yes, three months.");
    refuse = { status: 409, detail: "This is answered already." };
    answered = [
      { ...waits(), answer: "No EMI.", by: "Kavya Nair", answered_at: null },
    ];
    waiting = [];
    await click("Send");
    expect(page()).toContain("Kavya Nair answered this already: “No EMI.”.");
    expect(document.querySelector("textarea")?.value).toBe(
      "Yes, three months.",
    );
    expect(sent[0].body).not.toHaveProperty("change");
    refuse = null;
    await click("Send");
    expect(sent[1].body).toMatchObject({
      text: "Yes, three months.",
      change: true,
    });
  });

  it("is removed only on a second tap", async () => {
    waiting = [waits()];
    await open("asks");
    await click(/Can I give EMI/);
    await click("Stop");
    await click("Remove");
    expect(sent).toEqual([]);
    await click("Yes, remove");
    expect(sent.at(-1)?.path).toBe("/asks/a1/away");
    expect(heading()).toBe("Nothing waits for you");
  });

  it("a seller asks from the search, sees his own, and takes one back", async () => {
    edits = false;
    mine = [
      {
        id: "m1",
        question: "Is it washable?",
        asked_at: new Date().toISOString(),
        answered: false,
        answer: null,
        by: null,
        answered_at: null,
        only_you: false,
      },
    ];
    await open();
    expect(page()).toContain("Is it washable?");
    await click("Take back");
    expect(sent.at(-1)?.path).toBe("/asks/m1/back");
    await click("Ask your founder something new");
    await type("Can they visit the workshop?");
    known = {
      question: "Do we show the workshop?",
      answer: "Yes, on weekdays.",
    };
    await click("Ask");
    expect(page()).toContain("Yes, on weekdays.");
    await click("Ask anyway");
    expect(sent.at(-1)).toEqual({
      path: "/asks",
      body: { question: "Can they visit the workshop?", anyway: true },
    });
    expect(heading()).toBe("Your founder has it");
  });

  it("a seller asks from under a reply, and the answer comes back there", async () => {
    const reply = {
      id: "m2",
      role: "assistant" as const,
      text: "Say the price once.",
      source: "ai" as const,
      language: "en" as const,
    };
    const show = (over: object) =>
      act(async () =>
        root.render(
          <ChatMessage
            message={{ ...reply, ...over }}
            active
            reveal={false}
            busy={false}
            question="Can I give EMI?"
            thread="c1"
            onSuggestion={() => {}}
            onOther={() => {}}
          />,
        ),
      );
    await show({});
    expect(button("Ask your founder")).toBeUndefined();
    await show({ ask_founder: true });
    await click("Ask your founder");
    expect(document.querySelector("textarea")?.value).toBe("Can I give EMI?");
    await click("Ask");
    expect(sent.at(-1)?.body).toEqual({
      question: "Can I give EMI?",
      chat: "c1",
      message: "m2",
    });
    expect(page()).toContain("You get a notice when it is answered.");
    await show({
      founder_asked: {
        id: "m9",
        question: "Can I give EMI?",
        asked_at: "2026-12-26T00:00:00Z",
        answered: true,
        answer: "Yes, three months.",
        by: "Kavya Nair",
        answered_at: "2026-12-26T01:00:00Z",
        only_you: true,
      },
    });
    expect(page()).toContain("Kavya answered you");
    expect(page()).toContain("Yes, three months.");
    expect(page()).toContain("This answer is only for you");
  });

  it("offers it under the newest reply alone", async () => {
    const show = (active: boolean) =>
      act(async () =>
        root.render(
          <ChatMessage
            message={{
              id: "m2",
              role: "assistant",
              text: "Say the price once.",
              source: "ai",
              language: "en",
              ask_founder: true,
            }}
            active={active}
            reveal={false}
            busy={false}
            question="Can I give EMI?"
            thread="c1"
            onSuggestion={() => {}}
            onOther={() => {}}
          />,
        ),
      );
    await show(false);
    expect(button("Ask your founder")).toBeUndefined();
    await show(true);
    expect(button("Ask your founder")).toBeDefined();
  });
});
