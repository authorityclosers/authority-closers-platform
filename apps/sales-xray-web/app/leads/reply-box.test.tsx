import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SocialThread } from "./social-thread";
import type { SocialConversation } from "./social-client";
import type { WaConversation, WaMessage } from "./whatsapp-client";
import { WhatsAppThread } from "./whatsapp-thread";

// The reply box on the lead's page: AI's words belong to the message they
// answer, as in Chats. Fictional people and words.
const ANSWER = "Yes, there is parking for two cars.";
const NEWER = "The lift reaches every floor.";
const KEY = "sx-draft:chat:whatsapp:l1";

const message = (id: string, text: string, more = {}): WaMessage =>
  ({
    id,
    direction: "in",
    kind: "text",
    text,
    status: "received",
    at: new Date(0).toISOString(),
    ...more,
  }) as WaMessage;
const PARKING = message("m1", "Is there parking?");
const LIFT = message("m2", "And a lift?");
const talk = (messages: WaMessage[]) =>
  ({
    configured: true,
    connected: true,
    numbers: [],
    messages,
    windowOpen: true,
    windowClosesAt: null,
    optedIn: true,
    templates: [],
  }) as unknown as WaConversation;

let root: Root;
let host: HTMLDivElement;
let ai: Record<string, unknown>;
let draft: Record<string, unknown>;
let posts: Record<string, unknown>[];
let answer: () => Response;
let now: WaConversation;

const json = (body: unknown, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  ai = {
    channels: ["whatsapp", "messenger"],
    mode: "suggest",
    ready: true,
    available: true,
    handoffs: [],
  };
  draft = { status: "drafted", handoff: false, words: "", draft: ANSWER };
  posts = [];
  now = talk([PARKING]);
  answer = () => json(now);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = String(input);
      if (url.endsWith("/ai-draft")) return json(draft);
      if (/\/ai$/.test(url)) return json(ai);
      if (init.method === "POST") {
        posts.push(JSON.parse(String(init.body)));
        return answer();
      }
      return json(now);
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const show = (chat: WaConversation) =>
  act(async () =>
    root.render(<WhatsAppThread leadId="l1" canSend shared={{ chat }} />),
  );
const box = () => host.querySelector("textarea")!;
const button = (name: string) =>
  [...host.querySelectorAll("button")].find(
    (one) => one.textContent?.trim() === name,
  );
const tap = (name: string) => act(async () => button(name)!.click());
const type = (text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(box(), text);
    box().dispatchEvent(new Event("input", { bubbles: true }));
  });

it("puts a newer draft in the last one's place, never under it", async () => {
  await show(talk([PARKING]));
  await tap("Suggest a reply");
  await tap("Suggest a reply");
  expect(box().value).toBe(ANSWER);
  draft = { ...draft, draft: NEWER };
  await tap("Suggest a reply");
  expect(box().value).toBe(NEWER);
});

it("lets AI's words leave when they write again, and keeps changed ones", async () => {
  await show(talk([PARKING]));
  await tap("Suggest a reply");
  await show(talk([PARKING, LIFT]));
  expect(box().value).toBe("");
  expect(localStorage.getItem(KEY)).toBeNull();
  expect(host.textContent).not.toContain("AI draft");

  await tap("Suggest a reply");
  await type(`${ANSWER} Come and see.`);
  await show(talk([PARKING, LIFT, message("m3", "Hello?")]));
  expect(box().value).toBe(`${ANSWER} Come and see.`);
  expect(host.textContent).toContain("Written for their earlier message");
  await tap("Clear");
  expect(box().value).toBe("");
});

it("sends AI's words only for the message on the screen", async () => {
  await show(talk([PARKING]));
  await tap("Suggest a reply");
  now = talk([PARKING, LIFT]);
  answer = () =>
    json({ detail: "They wrote again. Read it first." }, 409, {
      "x-chat-crossed": "1",
    });
  await tap("Send");
  expect(posts).toMatchObject([{ text: ANSWER, ready: true, seenId: "m1" }]);
  // What they wrote is read at once, and the old answer has left.
  expect(host.textContent).toContain("And a lift?");
  expect(host.textContent).toContain("They wrote again. Read it first.");
  expect(box().value).toBe("");
});

it("keeps what was typed when a send fails", async () => {
  await show(talk([PARKING]));
  await type("My own words");
  answer = () =>
    json(
      talk([
        PARKING,
        message("m9", "My own words", {
          direction: "out",
          status: "failed",
          error: "WhatsApp didn't take it.",
        }),
      ]),
    );
  await tap("Send");
  expect(posts[0].ready).toBeUndefined();
  expect(box().value).toBe("My own words");
});

it("hides Suggest while nothing waits, and says why AI wrote nothing", async () => {
  ai = { ...ai, turns: { whatsapp: { who: null, newestId: null } } };
  await show(talk([PARKING, message("m5", "Yes.", { direction: "out" })]));
  expect(button("Suggest a reply")).toBeUndefined();

  ai = { ...ai, turns: { whatsapp: { who: "person", newestId: "m2" } } };
  await show(
    talk([PARKING, message("m5", "Yes.", { direction: "out" }), LIFT]),
  );
  draft = {
    status: "handoff",
    handoff: true,
    reason: "unsure",
    words: "The answer isn't in your business profile.",
    earlier: true,
  };
  await tap("Suggest a reply");
  expect(host.textContent).toContain(
    "The answer isn't in your business profile. Tap again to ask once more.",
  );
});

it("never writes over typed words on Messenger", async () => {
  const chat = {
    configured: true,
    threads: [
      {
        channel: "messenger",
        accountId: "a1",
        place: "Fictional Page",
        windowOpen: true,
        humanAgent: false,
        messages: [PARKING],
      },
    ],
  } as unknown as SocialConversation;
  await act(async () =>
    root.render(<SocialThread leadId="l1" canSend shared={{ chat }} />),
  );
  await type("Hello Asha");
  await tap("Suggest a reply");
  expect(box().value).toBe(`Hello Asha\n${ANSWER}`);
});
