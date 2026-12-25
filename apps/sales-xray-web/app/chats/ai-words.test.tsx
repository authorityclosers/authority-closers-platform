import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { Composer } from "./chat-composer";
import type { ChatDetail, ChatMessage } from "./chats-client";
import { resetHere } from "./here";
import { outgoing, resetOutbox } from "./outbox";
import { markMore } from "./use-more";

// The words AI put in the reply box belong to the message they answer.
// Fictional people and words.
const LEAD = "11111111-1111-4111-8111-111111111111";
const ACCOUNT = "33333333-3333-4333-8333-333333333333";
const KEY = `chat:whatsapp:${LEAD}`;
const ANSWER = "Yes, there is parking for two cars.";
const NEWER = "The lift reaches every floor.";

let root: Root;
let host: HTMLDivElement;
let ai: Record<string, unknown> | null;
let draft: Record<string, unknown>;
let posts: Record<string, unknown>[];
let asked: number;
/** What a send answers with; null: the chat as it stands. */
let refuse: (() => Response) | null;
let line: boolean;
/** Holds the draft back until it is let go. */
let held: Promise<void> | null;

const message = (
  id: string,
  text: string,
  more: Partial<ChatMessage> = {},
): ChatMessage => ({
  id,
  direction: "in",
  kind: "text",
  text,
  status: "received",
  at: new Date(0).toISOString(),
  ...more,
});
const PARKING = message("m1", "Is there parking?");
const LIFT = message("m2", "And a lift?");
const ours = (id: string, text: string, more: Partial<ChatMessage> = {}) =>
  message(id, text, { direction: "out", status: "sent", ...more });

const works = (more: Record<string, unknown> = {}) => ({
  channels: ["whatsapp"],
  mode: "suggest",
  ready: true,
  available: true,
  handoffs: [],
  turns: { whatsapp: { who: "person", state: "person" } },
  ...more,
});
const readyFor = (messageId: string, text: string) =>
  works({ readyNow: { whatsapp: { messageId, text, byAi: true } } });
const talk = (messages: ChatMessage[]) => ({
  configured: true,
  connected: true,
  numbers: [{ id: ACCOUNT, displayNumber: "+91 00000 00000" }],
  messages,
  windowOpen: true,
  windowClosesAt: null,
  optedIn: true,
  templates: [],
  can: ["things"],
});
const json = (body: unknown, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  localStorage.clear();
  ai = works();
  draft = { status: "drafted", handoff: false, words: "", draft: ANSWER };
  posts = [];
  asked = 0;
  refuse = null;
  line = true;
  held = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = String(input);
      if (!line) throw new TypeError("Failed to fetch");
      if (url.endsWith("/ai-draft")) {
        asked += 1;
        await held;
        return json(draft);
      }
      if (/\/ai$/.test(url)) return ai ? json(ai) : json({}, 404);
      if (init.method === "POST" && url.endsWith("/whatsapp")) {
        posts.push(JSON.parse(String(init.body)));
        return refuse ? refuse() : json(talk(shown));
      }
      return json({ things: [], questions: [], canManage: false });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  resetOutbox();
  resetHere();
  host.remove();
  document.querySelectorAll("dialog").forEach((node) => node.remove());
  localStorage.clear();
  vi.unstubAllGlobals();
});

let shown: ChatMessage[] = [];
async function show(messages: ChatMessage[], more: Partial<ChatDetail> = {}) {
  shown = messages;
  await act(async () =>
    root.render(
      <Composer
        detail={
          {
            channel: "whatsapp",
            accountId: ACCOUNT,
            others: [],
            ...talk(messages),
            ...more,
          } as unknown as ChatDetail
        }
        to={{ channel: "whatsapp", leadId: LEAD, accountId: ACCOUNT }}
        leadName="Asha Fictional"
        draftKey={KEY}
        quote={null}
        onQuoteDone={() => {}}
        onChat={() => {}}
      />,
    ),
  );
  await act(async () => {
    for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
  });
}
async function leave() {
  await act(async () => root.unmount());
  root = createRoot(host);
}
const box = () => host.querySelector("textarea")!.value;
const node = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (one) =>
      (one.getAttribute("aria-label") ?? one.textContent ?? "").trim() === name,
  );
async function tap(name: string) {
  const found = node(name);
  expect(found, name).toBeDefined();
  await act(async () => found!.click());
  await act(async () => new Promise((r) => setTimeout(r, 0)));
}
async function type(words: string) {
  const field = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(field, words);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const feature = (name: string) =>
  host.querySelector<HTMLButtonElement>(`[data-sx-feature="${name}"]`);
/** The ready answer's words go into the box, to be changed. */
async function change() {
  await act(async () => feature("chats_ready_edit")!.click());
}
const EARLIER = "Written for their earlier message";

it("a draft takes the place of the ready answer in the box, never a second copy", async () => {
  ai = readyFor("m1", ANSWER);
  await show([PARKING]);
  await change();
  expect(box()).toBe(ANSWER);
  await tap("Suggest a reply");
  expect(box()).toBe(ANSWER);
  // Another draft for the same message: the newest one alone.
  draft = { ...draft, draft: "Two cars fit." };
  await tap("Suggest a reply");
  expect(box()).toBe("Two cars fit.");
});

it("a draft joins typed words, and a newer draft replaces only the first one", async () => {
  await show([PARKING]);
  await type("Namaste Asha,");
  await tap("Suggest a reply");
  expect(box()).toBe(`Namaste Asha,\n${ANSWER}`);
  await tap("Suggest a reply");
  expect(box()).toBe(`Namaste Asha,\n${ANSWER}`);
  draft = { ...draft, draft: "Two cars fit." };
  await tap("Suggest a reply");
  expect(box()).toBe("Namaste Asha,\nTwo cars fit.");
});

it("the same draft is never put under AI's words somebody went on with", async () => {
  await show([PARKING]);
  await tap("Suggest a reply");
  await type(`${ANSWER} See you on Sunday.`);
  await tap("Suggest a reply");
  expect(box()).toBe(`${ANSWER} See you on Sunday.`);
  // Nor beside them with a word changed inside.
  await type("Yes, there is parking for three cars.");
  await tap("Suggest a reply");
  expect(box()).toBe("Yes, there is parking for three cars.");
});

it("another draft is read above an answer somebody changed, and takes its place with a tap", async () => {
  await show([PARKING]);
  await tap("Suggest a reply");
  await type("Yes, there is parking for three cars.");
  draft = { ...draft, draft: "Yes, two cars can park here." };
  await tap("Suggest a reply");
  expect(box()).toBe("Yes, there is parking for three cars.");
  expect(host.textContent).toContain("Yes, two cars can park here.");
  expect(host.textContent).not.toContain("under your words");
  // Put away: the words stay as they are.
  await tap("Keep my words");
  expect(host.textContent).not.toContain("two cars can park");
  expect(box()).toBe("Yes, there is parking for three cars.");
  await tap("Suggest a reply");
  await tap("Use this instead");
  expect(box()).toBe("Yes, two cars can park here.");
  expect(node("Use this instead")).toBeUndefined();
  // It is AI's, as it came: it leaves when they write again.
  await show([PARKING, LIFT]);
  expect(box()).toBe("");
});

it("a draft above the box goes when they write again or the box is emptied", async () => {
  await show([PARKING]);
  await tap("Suggest a reply");
  await type("Yes, there is parking for three cars.");
  draft = { ...draft, draft: NEWER };
  await tap("Suggest a reply");
  await show([PARKING, LIFT]);
  expect(node("Use this instead")).toBeUndefined();
  expect(box()).toBe("Yes, there is parking for three cars.");
  await tap("Suggest a reply");
  expect(node("Use this instead")).toBeDefined();
  await type("");
  expect(node("Use this instead")).toBeUndefined();
});

it("the ready words stand at once after a tap that ended without a draft", async () => {
  await show([PARKING]);
  draft = {
    status: "handoff",
    handoff: true,
    reason: "unsure",
    words: "",
    draft: null,
  };
  ai = readyFor("m1", "I'll check and tell you here.");
  await tap("Suggest a reply");
  await act(async () => new Promise((r) => setTimeout(r, 0)));
  expect(feature("chats_ready_edit")?.textContent).toContain(
    "I'll check and tell you here.",
  );
});

it("says above the box when today's drafts by itself are used up, and a tap still works", async () => {
  ai = works({
    turns: {
      whatsapp: {
        who: "person",
        state: "waiting_for_person",
        why: null,
        newestId: "m1",
      },
    },
    ended: {
      whatsapp: {
        messageId: "m1",
        status: "paused",
        reason: "chat_cap",
        words: "AI wrote enough in this chat today. Tap Suggest for one more.",
      },
    },
  });
  await show([PARKING]);
  expect(host.textContent!.split("AI wrote enough").length).toBe(2);
  await tap("Suggest a reply");
  expect(box()).toBe(ANSWER);
});

it.each([
  ["time", "unsure", true],
  ["price", "chat_cap", true],
  ["price", "price", false],
])(
  "waiting for %s, left for %s: AI's own line stands: %s",
  async (why, reason, stands) => {
    const words = "AI wrote nothing here.";
    ai = works({
      turns: {
        whatsapp: {
          who: "person",
          state: "waiting_for_person",
          why,
          newestId: "m1",
        },
      },
      ended: {
        whatsapp: { messageId: "m1", status: "handoff", reason, words },
      },
    });
    await show([PARKING]);
    expect(host.textContent!.includes(words)).toBe(stands);
  },
);

it("marks a draft of which even a few pixels are hidden", async () => {
  const node = document.createElement("div");
  node.setAttribute("data-edge", "");
  const words = document.createElement("span");
  node.append(words);
  document.body.append(node);
  const size = (scroll: number, room: string) => {
    words.style.paddingBottom = room;
    Object.defineProperties(words, {
      scrollHeight: { configurable: true, value: scroll },
      clientHeight: { configurable: true, value: 100 },
    });
    markMore(words);
    return node.hasAttribute("data-more");
  };
  expect(size(105, "0px")).toBe(true);
  expect(size(101, "0px")).toBe(false);
  // The room under the last line is no more words.
  expect(size(111, "11px")).toBe(false);
  expect(size(125, "11px")).toBe(true);
  node.remove();
});

it("untouched AI words leave when they write again, and the new answer stands", async () => {
  ai = readyFor("m1", ANSWER);
  await show([PARKING]);
  await change();
  ai = readyFor("m2", NEWER);
  await show([PARKING, LIFT]);
  expect(box()).toBe("");
  expect(feature("chats_ready_edit")?.textContent).toContain(NEWER);
  expect(host.textContent).not.toContain(EARLIER);
  // Not kept on this device either.
  expect(JSON.stringify({ ...localStorage })).not.toContain("parking");
});

it("AI words somebody changed stay, and say which message they are for", async () => {
  await show([PARKING]);
  await tap("Suggest a reply");
  await type("Yes, there is parking for one car.");
  expect(host.textContent).not.toContain(EARLIER);
  await show([PARKING, LIFT]);
  expect(box()).toBe("Yes, there is parking for one car.");
  expect(host.textContent).toContain(EARLIER);
  // One tap clears them, and the answer to the new message can stand.
  ai = readyFor("m2", NEWER);
  await show([PARKING, { ...LIFT, text: "And a lift, please?" }]);
  await tap("Clear");
  expect(box()).toBe("");
  expect(feature("chats_ready_edit")?.textContent).toContain(NEWER);
  expect(host.textContent).not.toContain(EARLIER);
});

it("typed words never leave and are never called old", async () => {
  await show([PARKING]);
  await type("I am on my way");
  await show([PARKING, LIFT]);
  expect(box()).toBe("I am on my way");
  expect(host.textContent).not.toContain(EARLIER);
  // Nor words of their own, written where AI's stood.
  await type("");
  await tap("Suggest a reply");
  await type("My own answer");
  await show([PARKING, LIFT, message("m3", "Hello?")]);
  expect(box()).toBe("My own answer");
  expect(host.textContent).not.toContain(EARLIER);
});

it("typed words before the draft stay when the draft leaves", async () => {
  await show([PARKING]);
  await type("Namaste Asha,");
  await tap("Suggest a reply");
  await show([PARKING, LIFT]);
  expect(box()).toBe("Namaste Asha,");
});

it("knows on coming back whose words stand there and what they answer", async () => {
  await show([PARKING]);
  await tap("Suggest a reply");
  await leave();
  await show([PARKING]);
  expect(box()).toBe(ANSWER);
  await leave();
  // They wrote while nobody looked.
  await show([PARKING, LIFT]);
  expect(box()).toBe("");
  await type("Half a thought");
  await leave();
  await show([PARKING, LIFT, message("m3", "Hello?")]);
  expect(box()).toBe("Half a thought");
});

it("untouched AI words leave when the message they answer is changed or taken back", async () => {
  for (const now of [
    { text: "Is there a garden?", edited: true },
    { text: null, deleted: true },
  ]) {
    await show([PARKING]);
    await tap("Suggest a reply");
    // A capital changes nothing.
    await show([{ ...PARKING, text: "IS THERE PARKING" }]);
    expect(box()).toBe(ANSWER);
    await show([{ ...PARKING, ...now }]);
    expect(box()).toBe("");
  }
});

it("what WhatsApp only hints at is no newer message", async () => {
  await show([PARKING]);
  await tap("Suggest a reply");
  await show([
    PARKING,
    message("u1", "", { text: null, kind: "unsupported", what: "unshown" }),
  ]);
  expect(box()).toBe(ANSWER);
});

it("untouched AI words leave when somebody else has answered", async () => {
  await show([PARKING]);
  await tap("Suggest a reply");
  // One that didn't go answered nobody.
  await show([PARKING, ours("o0", "Yes", { status: "failed" })]);
  expect(box()).toBe(ANSWER);
  await show([PARKING, ours("o1", "Yes, there is", { by: "Neha" })]);
  expect(box()).toBe("");
});

it("a draft that comes after they wrote again stays out of the box", async () => {
  let go = () => {};
  held = new Promise((done) => (go = done));
  await show([PARKING]);
  await tap("Suggest a reply");
  await show([PARKING, LIFT]);
  await act(async () => go());
  await act(async () => new Promise((r) => setTimeout(r, 5)));
  expect(box()).toBe("");
  expect(host.textContent).toContain("They wrote again");
});

it("untouched AI words go out as the ready answer: only for the message they answer", async () => {
  await show([PARKING]);
  await tap("Suggest a reply");
  await tap("Send");
  expect(posts).toEqual([
    expect.objectContaining({ text: ANSWER, ready: true, seenId: "m1" }),
  ]);
  await show([PARKING, LIFT]);
  await tap("Suggest a reply");
  await type(`${ANSWER} Come and see.`);
  await tap("Send");
  expect(posts[1].ready).toBeUndefined();
});

it("AI's words are for that one message also while a failed one stands in the chat", async () => {
  await show([PARKING]);
  await type("My own words");
  refuse = () => json({ detail: "No" }, 409);
  await tap("Send");
  expect(outgoing()).toMatchObject([{ state: "failed" }]);
  refuse = null;
  await tap("Suggest a reply");
  await tap("Send");
  expect(posts[1]).toMatchObject({ text: ANSWER, ready: true, seenId: "m1" });
});

it("one that can't go stays in the chat with its words, and the box stays free", async () => {
  await show([PARKING]);
  await tap("Suggest a reply");
  refuse = () => json({ detail: "No" }, 409);
  await tap("Send");
  expect(box()).toBe("");
  expect(outgoing()).toMatchObject([{ text: ANSWER, state: "failed" }]);
  // Back in the chat, the same answer isn't offered beside it.
  ai = readyFor("m1", ANSWER);
  await leave();
  await show([PARKING]);
  expect(feature("chats_ready_edit")).toBeNull();
  expect(box()).toBe("");
});

it("offers no second answer while one waits for the internet", async () => {
  ai = readyFor("m1", ANSWER);
  await show([PARKING]);
  line = false;
  await tap("Send this answer");
  expect(outgoing()).toMatchObject([{ text: ANSWER, state: "waiting" }]);
  await leave();
  line = true;
  // The line is back for the page, the message still waits its turn.
  refuse = () => json({}, 503);
  await show([PARKING]);
  expect(feature("chats_ready_edit")).toBeNull();
});

it("the ready answer goes the moment they write again, not when the next one is there", async () => {
  ai = readyFor("m1", ANSWER);
  await show([PARKING]);
  expect(feature("chats_ready_send")).not.toBeNull();
  line = false;
  await show([PARKING, LIFT]);
  expect(feature("chats_ready_send")).toBeNull();
});

it("a message that comes while the finger is on Send sends nothing unread", async () => {
  ai = readyFor("m1", ANSWER);
  await show([PARKING]);
  const press = () =>
    act(async () => {
      host
        .querySelector('[data-sx-feature="chats_ready_send"]')!
        .dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
  await press();
  ai = readyFor("m2", NEWER);
  await show([PARKING, LIFT]);
  await tap("Send this answer");
  expect(posts).toEqual([]);
  // Read, then tapped: it goes.
  await act(async () => new Promise((r) => setTimeout(r, 450)));
  await press();
  await tap("Send this answer");
  expect(posts).toMatchObject([{ text: NEWER, seenId: "m2" }]);
});

it("a draft with a thing takes the place of untouched AI words", async () => {
  await show([PARKING]);
  await tap("Suggest a reply");
  draft = {
    ...draft,
    draft: "See it here.",
    offer: {
      messageId: "m1",
      text: "See it here.",
      byAi: true,
      thing: null,
      buttons: [{ title: "Call me" }],
    },
  };
  await tap("Suggest a reply");
  expect(box()).toBe("");
  expect(feature("chats_ready_edit")?.textContent).toContain("Call me");
  // It answers that message only.
  await show([PARKING, LIFT]);
  expect(feature("chats_ready_edit")).toBeNull();
});

it("a line about one message goes when another comes or an answer goes", async () => {
  draft = { status: "handoff", handoff: true, reason: "price", words: "" };
  await show([PARKING]);
  await tap("Suggest a reply");
  expect(host.textContent).toContain("Price question");
  await show([PARKING, LIFT]);
  expect(host.textContent).not.toContain("Price question");
  await tap("Suggest a reply");
  expect(host.textContent).toContain("Price question");
  await show([PARKING, LIFT, ours("o1", "On Sunday")]);
  expect(host.textContent).not.toContain("Price question");
});

it("asks for nothing while nothing waits", async () => {
  const turn = (newestId: string | null, state: string) =>
    works({ turns: { whatsapp: { who: "person", state, newestId } } });
  ai = turn("m1", "person");
  await show([PARKING]);
  expect(node("Suggest a reply")).toBeDefined();
  ai = turn(null, "quiet");
  await show([PARKING, ours("o1", "Yes")]);
  expect(node("Suggest a reply")).toBeUndefined();
});

it("says by itself that AI found no answer, and that a second tap asks again", async () => {
  const words = "The answer isn't in your business profile.";
  ai = works({
    turns: { whatsapp: { who: "person", state: "person", newestId: "m1" } },
    ended: {
      whatsapp: { messageId: "m1", status: "handoff", reason: "unsure", words },
    },
  });
  await show([PARKING]);
  expect(host.textContent).toContain(words);
  draft = {
    status: "handoff",
    handoff: true,
    reason: "unsure",
    words,
    earlier: true,
  };
  await tap("Suggest a reply");
  expect(host.textContent).toContain(`${words} Tap again to ask once more.`);
  expect(asked).toBe(1);
  // About the message before: nothing about this one, not even for a moment.
  line = false;
  await show([PARKING, LIFT]);
  expect(host.textContent).not.toContain(words);
});
