import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Composer } from "./chat-composer";
import type { ChatDetail, ChatMessage } from "./chats-client";
import { dismissNotice, notify } from "../notice-center";
import { resetHere, startHere } from "./here";
import { outgoing, resetOutbox, retry } from "./outbox";

vi.mock("../notice-center", async (original) => ({
  ...(await original<typeof import("../notice-center")>()),
  notify: vi.fn(),
  dismissNotice: vi.fn(),
}));

const LEAD = "11111111-1111-4111-8111-111111111111";
const ACCOUNT = "33333333-3333-4333-8333-333333333333";
const FILE = {
  id: "44444444-4444-4444-8444-444444444444",
  label: "Price list",
  kind: "document",
  filename: "prices.pdf",
  sizeBytes: 420000,
  contentType: "application/pdf",
  createdAt: new Date(0).toISOString(),
};

let root: Root;
let host: HTMLDivElement;
let calls: { url: string; method: string; body: unknown; headers: Headers }[];
let refuse: boolean;
let ai: Record<string, unknown> | null;

const width = (px: number) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width") && px < 900,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));

const talk = (can?: string[]) => ({
  configured: true,
  connected: true,
  numbers: [{ id: ACCOUNT, displayNumber: "+91 00000 00000" }],
  messages: [],
  windowOpen: true,
  windowClosesAt: null,
  optedIn: true,
  templates: [],
  can,
});

const detail = (can: string[]): ChatDetail =>
  ({
    channel: "whatsapp",
    accountId: ACCOUNT,
    others: [],
    ...talk(can),
  }) as unknown as ChatDetail;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  width(390);
  vi.mocked(notify).mockClear();
  vi.mocked(dismissNotice).mockClear();
  calls = [];
  refuse = false;
  ai = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      calls.push({
        url: String(url),
        method,
        body: init.body,
        headers: new Headers(init.headers),
      });
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        });
      if (String(url).endsWith("/whatsapp/media")) return json([FILE]);
      if (/\/(ai(-turn)?|chat-answer)$/.test(String(url)))
        return ai ? json(ai) : json({ detail: "No" }, 404);
      if (method === "POST" && refuse) return json({ detail: "No" }, 409);
      return json(talk(["files"]));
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

/** What went to the server from here, as it was sent. */
const sent = () =>
  calls
    .filter((call) => call.method === "POST" && call.url.endsWith("/whatsapp"))
    .map((call) => JSON.parse(String(call.body)) as Record<string, unknown>);

async function show(
  can: string[],
  quote: ChatMessage | null = null,
  draftKey = `chat:whatsapp:${LEAD}`,
  more: Partial<ChatDetail> = {},
  binned = false,
  manages = false,
) {
  await act(async () =>
    root.render(
      <Composer
        detail={{ ...detail(can), ...more }}
        to={{ channel: "whatsapp", leadId: LEAD, accountId: ACCOUNT }}
        leadName="Asha Fictional"
        binned={binned}
        manages={manages}
        draftKey={draftKey}
        quote={quote}
        onQuoteDone={() => {}}
        onChat={() => {}}
      />,
    ),
  );
}

const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) =>
      (node.getAttribute("aria-label") ?? node.textContent ?? "").trim() ===
      name,
  );

async function type(words: string) {
  const box = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(box, words);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("keeps notices above the reply box, never over it", async () => {
  await show([]);
  expect(host.querySelector("[data-notice-bar] textarea")).not.toBeNull();
});

/** Leaves the chat, as Call, Back or another chat does. */
async function leave() {
  await act(async () => root.unmount());
  root = createRoot(host);
}
const written = () => host.querySelector("textarea")!.value;

it("says once whose chat it is, and only where a reply can go", async () => {
  ai = {
    channels: ["whatsapp"],
    mode: "auto",
    ready: true,
    available: true,
    handoffs: [],
    turns: { whatsapp: { who: "ai" } },
  };
  await show([]);
  const seats = () => host.querySelectorAll('[aria-label="Who answers"]');
  expect(seats().length).toBe(1);
  expect(host.querySelector("[role=status]")?.textContent).toBe("AI answers");
  // One thing about AI at a time: no draft to ask for while it answers itself.
  expect(button("Suggest a reply")).toBeUndefined();
  await show([], null, "chat:b", {
    held: { key: "budget", words: "This month's WhatsApp limit is reached." },
  });
  expect(host.textContent).toContain("limit is reached");
  expect(seats().length).toBe(0);
});

it("offers to teach what AI didn't know, only to who may teach it", async () => {
  const waits = (why: string, canTeach: boolean) => ({
    channels: ["whatsapp"],
    mode: "auto",
    ready: true,
    available: true,
    canTeach,
    handoffs: [],
    turns: {
      whatsapp: { who: "person", state: "waiting_for_person", why },
    },
  });
  const teach = () => host.querySelector('[data-sx-feature="chats_ai_teach"]');
  ai = waits("unsure", true);
  await show([], null, "chat:c");
  expect(teach()?.getAttribute("href")).toMatch(
    /^\/settings\/ai-replies\/asked\?lead=.+&channel=whatsapp$/,
  );
  for (const other of [waits("price", true), waits("unsure", false)]) {
    await leave();
    ai = other;
    await show([], null, "chat:c");
    expect(host.textContent).toContain("Needs you");
    expect(teach()).toBeNull();
  }
});

it("fills a template's title as well as its words", async () => {
  await show([], null, "chat:t", {
    windowOpen: false,
    templates: [
      {
        name: "visit",
        language: "en",
        category: "UTILITY",
        status: "APPROVED",
        title: "Visit to {{2}}",
        text: "Hi {{1}}, see you soon.",
        parts: 2,
        blanks: [
          { means: "name", label: "Their name", example: "" },
          { means: "other", label: "Project", example: "" },
        ],
      },
    ],
  });
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '[data-sx-feature="chats_template_composer_open"]',
      )!
      .click(),
  );
  await act(async () => button("Send template")!.click());
  expect(sent()).toEqual([]);
  const project = host.querySelector<HTMLInputElement>(
    'input[aria-label="Project"]',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(project, "Fictional Park");
    project.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Send template")!.click());
  expect(sent()[0]).toMatchObject({
    template: "visit",
    values: ["Asha", "Fictional Park"],
  });
});

const HELD_BACK = {
  key: "write_first",
  messageId: "m1",
  link: "https://wa.me/910000000000?text=Hi",
  text: "Hi",
  againAt: null,
};
const BOOKED = {
  name: "visit",
  language: "en",
  category: "UTILITY",
  status: "APPROVED",
  text: "Hi {{1}}, see you soon.",
  parts: 1,
  blanks: [{ means: "name" as const, label: "Their name", example: "" }],
};

it("shows the way on where the box was, and no template that can't go", async () => {
  await show([], null, "chat:t", { windowOpen: false, way: HELD_BACK });
  expect(host.textContent).toContain("WhatsApp held this one back");
  expect(button("Let them write first")).toBeTruthy();
  expect(
    host.querySelector('[data-sx-feature="chats_way_call"]'),
  ).not.toBeNull();
  expect(
    host.querySelector('[data-sx-feature="chats_template_composer_open"]'),
  ).toBeNull();
  // They have written: the box is back and nothing of it is left.
  await show([], null, "chat:t", { windowOpen: true, way: null });
  expect(host.querySelector("textarea")).not.toBeNull();
  expect(host.textContent).not.toContain("held this one back");
});

it("a template picked in a closed chat says so, only to a server that knows it", async () => {
  for (const [way, closed] of [
    [null, true],
    [undefined, undefined],
  ] as const) {
    await show([], null, "chat:t", {
      windowOpen: false,
      templates: [BOOKED],
      way,
    });
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>(
          '[data-sx-feature="chats_template_composer_open"]',
        )!
        .click(),
    );
    await act(async () => button("Send template")!.click());
    expect(sent().at(-1)).toMatchObject({ template: "visit" });
    expect(sent().at(-1)?.closed).toBe(closed);
    calls = [];
    await leave();
    resetOutbox();
  }
});

it("keeps a half-written reply in its own chat until it is sent", async () => {
  await show([]);
  await type("The fee is 12,000 and");
  await leave();
  await show([], null, "chat:whatsapp:someone-else");
  expect(written()).toBe("");
  await leave();
  await show([]);
  expect(written()).toBe("The fee is 12,000 and");
  await act(async () => button("Send")!.click());
  expect(sent()).toMatchObject([{ text: "The fee is 12,000 and" }]);
  await leave();
  await show([]);
  expect(written()).toBe("");
});

it("takes over a draft an earlier version kept under the number", async () => {
  localStorage.setItem(`sx-draft:chat:whatsapp:${LEAD}:${ACCOUNT}`, "Half");
  await act(async () =>
    root.render(
      <Composer
        detail={detail([])}
        to={{ channel: "whatsapp", leadId: LEAD, accountId: ACCOUNT }}
        draftKey={`chat:whatsapp:${LEAD}`}
        oldDraftKey={`chat:whatsapp:${LEAD}:${ACCOUNT}`}
        quote={null}
        onQuoteDone={() => {}}
        onChat={() => {}}
      />,
    ),
  );
  expect(written()).toBe("Half");
  expect(
    localStorage.getItem(`sx-draft:chat:whatsapp:${LEAD}:${ACCOUNT}`),
  ).toBeNull();
});

it("the box is free the moment Send is tapped, whatever the server does", async () => {
  await show([]);
  refuse = true;
  await type("We open at ten");
  await act(async () => button("Send")!.click());
  expect(written()).toBe("");
  // Refused: it stays in the chat with its reason, never lost.
  expect(outgoing()).toMatchObject([
    { text: "We open at ten", state: "failed", error: "No" },
  ]);
  refuse = false;
  await type("Come any time");
  await act(async () => button("Send")!.click());
  expect(sent().at(-1)).toMatchObject({ text: "Come any time" });
});

it("a quick reply joins what is typed, with their name in it", async () => {
  await show([], null, "chat:q", {
    fill: { name: "Asha", business: "Fictional Homes", me: "Neha Rao" },
    quick: [
      {
        key: "missed_call",
        label: "Tried calling",
        text: "Hi {first_name}, this is {my_name} from {org}.",
      },
    ],
  });
  await type("One more thing");
  await act(async () => button("Quick replies")!.click());
  const ready = [...document.querySelectorAll("button")].find((node) =>
    node.textContent?.startsWith("Tried calling"),
  )!;
  await act(async () => ready.click());
  expect(written()).toBe(
    "One more thing\nHi Asha, this is Neha Rao from Fictional Homes.",
  );
  expect(sent()).toEqual([]);
});

it.each([
  [
    "a number that isn't connected",
    { held: { key: "disconnected", words: "This number isn't connected." } },
    false,
    "This number isn't connected.",
  ],
  [
    "sending that is paused",
    { held: { key: "paused", words: "WhatsApp sending is paused." } },
    false,
    "WhatsApp sending is paused.",
  ],
  ["a lead in the Bin", {}, true, "This lead is in the Bin."],
  ["a STOP", { stopped: true }, false, "They asked you to stop."],
  [
    "a STOP that is final",
    { stopped: true, stopFinal: true },
    false,
    "Only their own message can change that.",
  ],
])("offers no box to write in for %s", async (_, more, binned, words) => {
  await show(["files", "voice"], null, "chat:h", more, binned);
  expect(host.querySelector("textarea")).toBeNull();
  expect(button("Record a voice note")).toBeUndefined();
  expect(button("Quick replies")).toBeUndefined();
  // Said in the reply area, which the app's own question never covers.
  expect(host.querySelector("[data-reply-area]")?.textContent).toContain(words);
});

it("a quick reply waiting in the box holds AI, as typed words do", async () => {
  startHere();
  await show([], null, "chat:hold", {
    quick: [{ key: "thanks", label: "Thank you", text: "Thank you!" }],
  });
  await act(async () => button("Quick replies")!.click());
  const ready = [...document.querySelectorAll("button")].find((node) =>
    node.textContent?.startsWith("Thank you"),
  )!;
  await act(async () => ready.click());
  const here = calls.filter((call) => call.url.endsWith("/chats/here"));
  expect(JSON.parse(String(here.at(-1)?.body))).toMatchObject({
    leadId: LEAD,
    doing: "typing",
  });
});

it.each([
  ["who can raise it goes straight there", true],
  ["who can't is told who can", false],
])("a full month: %s", async (_, manages) => {
  const full = "This month's WhatsApp limit is reached.";
  const who = " An owner or admin can raise it in WhatsApp settings.";
  const held = { key: "budget", words: full + who };
  await show([], null, "chat:full", { held }, false, manages);
  expect(host.querySelector("p")!.textContent).toBe(
    manages ? full : full + who,
  );
  const link = host.querySelector("a");
  expect(link?.getAttribute("href")).toBe(
    manages ? "/settings/apps/whatsapp/limit" : undefined,
  );
});

it("leads to the lead where only a phone number is missing", async () => {
  await show([], null, "chat:n", {
    held: { key: "number_hidden", words: "WhatsApp hides their number." },
  });
  expect(
    [...host.querySelectorAll("a")].map((one) => [
      one.textContent,
      one.getAttribute("href"),
    ]),
  ).toEqual([["Open the lead", `/leads#lead=${LEAD}`]]);
});

it("after a STOP only written words of their yes open the chat again", async () => {
  const noAt = "2026-12-27T10:00:00.123456Z";
  await show([], null, "chat:s", { stopped: true, optedIn: false, noAt });
  await act(async () => button("They said yes again")!.click());
  expect(button("Save")!.disabled).toBe(true);
  expect(calls.filter((call) => call.method === "POST")).toEqual([]);
  // Nothing ready to tap undoes a STOP, nor does a word the server won't take.
  expect(button("Said yes on a call")).toBeUndefined();
  const field = host.querySelector<HTMLInputElement>(
    'input[aria-label="How they agreed"]',
  )!;
  const write = (words: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(field, words);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await write("yes");
  expect(button("Save")!.disabled).toBe(true);
  await write("Asked for our prices by mail today");
  await act(async () => button("Save")!.click());
  const saved = calls.find((call) => call.url.endsWith("/opt-in"))!;
  expect(JSON.parse(String(saved.body))).toMatchObject({
    agreed: true,
    how: "Asked for our prices by mail today",
    noAt,
  });
});

it("offers the microphone only where the server takes voice notes", async () => {
  await show([]);
  expect(button("Record a voice note")).toBeUndefined();
  await show(["voice"]);
  expect(button("Record a voice note")).toBeDefined();
  // Words in the box: the same place sends them.
  await type("Hello");
  expect(button("Record a voice note")).toBeUndefined();
});

it("answers the quoted message", async () => {
  await show(["replies"], {
    id: "m1",
    direction: "in",
    kind: "text",
    text: "Can you share the fees?",
    status: "received",
    at: new Date(0).toISOString(),
  } as ChatMessage);
  await type("Yes, today");
  await act(async () => button("Send")!.click());
  expect(sent()).toMatchObject([{ text: "Yes, today", replyToId: "m1" }]);
});

it("sends the file with its words, and keeps both when it is refused", async () => {
  await show(["files"]);
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) {
    await act(async () => button("Add a photo, file or template")!.click());
  }
  const pick = document.querySelector<HTMLInputElement>(
    'input[aria-label="Choose a document"]',
  )!;
  const photo = new File(["fictional"], "campus.pdf", {
    type: "application/pdf",
  });
  Object.defineProperty(pick, "files", { value: [photo] });
  await act(async () => {
    pick.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await type("Our prices");
  refuse = true;
  await act(async () => button("Send")!.click());
  const file = calls.find((call) => call.url.includes("/whatsapp/file?"))!;
  expect(file.method).toBe("POST");
  expect(file.url).toContain("filename=campus.pdf");
  expect(file.headers.get("x-caption")).toBe("Our%20prices");
  expect(outgoing()).toMatchObject([
    { filename: "campus.pdf", text: "Our prices", state: "failed" },
  ]);
});

it("keeps typed words beside a sound file, which takes no caption", async () => {
  await show(["files"]);
  await type("Listen to this");
  await act(async () => button("Add a photo, file or template")!.click());
  const pick = document.querySelector<HTMLInputElement>(
    'input[aria-label="Choose a document"]',
  )!;
  Object.defineProperty(pick, "files", {
    value: [new File(["fictional"], "jingle.mp3", { type: "audio/mpeg" })],
  });
  await act(async () => {
    pick.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => button("Send")!.click());
  const file = calls.find((call) => call.url.includes("/whatsapp/file?"))!;
  expect(file.headers.has("x-caption")).toBe(false);
  expect(file.url).not.toContain("voice=1");
  expect(host.textContent).not.toContain("jingle.mp3");
  expect(host.querySelector("textarea")!.value).toBe("Listen to this");
});

it("starts no recording with the second tap of a double tap on Send", async () => {
  const microphone = vi.fn(async () => ({ getTracks: () => [] }));
  vi.stubGlobal("MediaRecorder", class {});
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: microphone },
  });
  await show(["voice"]);
  await type("Hello");
  await act(async () => button("Send")!.click());
  await act(async () => button("Record a voice note")!.click());
  expect(microphone).not.toHaveBeenCalled();
  Reflect.deleteProperty(navigator, "mediaDevices");
});

it("keeps a voice note that didn't go, and sends it again as one", async () => {
  class Recorder {
    static isTypeSupported = () => true;
    state = "inactive";
    mimeType = "audio/mp4";
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    start() {
      this.state = "recording";
      this.ondataavailable?.({ data: new Blob(["hello"]) });
    }
    stop() {
      this.state = "inactive";
      this.onstop?.();
    }
  }
  vi.stubGlobal("MediaRecorder", Recorder);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [] }) },
  });
  await show(["voice"]);
  await act(async () => button("Record a voice note")!.click());
  refuse = true;
  await act(async () => button("Send the voice note")!.click());
  const notes = () => calls.filter((call) => call.url.includes("voice=1"));
  expect(notes()).toHaveLength(1);
  expect(outgoing()).toMatchObject([{ voice: true, state: "failed" }]);
  refuse = false;
  await act(async () => retry(outgoing()[0].id));
  expect(notes()).toHaveLength(2);
  expect(outgoing()).toEqual([]);
  Reflect.deleteProperty(navigator, "mediaDevices");
});

const M1 = "55555555-5555-4555-8555-555555555551";
const M2 = "55555555-5555-4555-8555-555555555552";
const said = (id: string, direction: "in" | "out" = "in") =>
  ({ id, direction, kind: "text", text: "Price?", at: "" }) as ChatMessage;
const suggests = (more: Record<string, unknown> = {}) => ({
  channels: ["whatsapp"],
  mode: "suggest",
  ready: true,
  available: true,
  handoffs: [],
  turns: {
    whatsapp: {
      who: "person",
      state: "waiting_for_person",
      why: "price",
      newestId: M1,
    },
  },
  readyNow: {
    whatsapp: { messageId: M1, text: "I'll ask and write here.", byAi: true },
  },
  ...more,
});
const words = "I'll ask and write here.";
const ready = () =>
  host.querySelector('[data-sx-feature="chats_ready_edit"]')?.textContent;

it("has the ready answer in the box by itself, and one tap sends it once", async () => {
  ai = suggests();
  await show([], null, "chat:r1", { messages: [said(M1)] });
  expect(ready()).toBe(`AI draft${words}`);
  // Nothing to ask for while it stands there.
  expect(button("Suggest a reply")).toBeUndefined();
  expect(written()).toBe("");
  await act(async () => button("Send this answer")!.click());
  expect(sent()).toEqual([
    expect.objectContaining({ text: words, ready: true, seenId: M1 }),
  ]);
  expect(ready()).toBeUndefined();
  expect(button("Send this answer")).toBeUndefined();
});

it("asks once for a file too: the newest message on screen goes with it", async () => {
  ai = suggests();
  await show(["files"], null, "chat:r-file", { messages: [said(M1)] });
  await act(async () => button("Add a photo, file or template")!.click());
  const pick = document.querySelector<HTMLInputElement>(
    'input[aria-label="Choose a document"]',
  )!;
  Object.defineProperty(pick, "files", {
    value: [new File(["fictional"], "plan.pdf", { type: "application/pdf" })],
  });
  await act(async () => {
    pick.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => button("Send")!.click());
  const file = calls.find((call) => call.url.includes("/whatsapp/file?"))!;
  expect(new URL(file.url, "http://x").searchParams.get("seenId")).toBe(M1);
});

it("takes the ready answer to change, and what is typed is theirs", async () => {
  ai = suggests();
  await show([], null, "chat:r2", { messages: [said(M1)] });
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[data-sx-feature="chats_ready_edit"]')!
      .click(),
  );
  expect(written()).toBe(words);
  expect(ready()).toBeUndefined();
  // Emptied on purpose: it doesn't come back over the box.
  await type("");
  expect(ready()).toBeUndefined();

  await show([], null, "chat:r3", { messages: [said(M1)] });
  await leave();
  await show([], null, "chat:r3", { messages: [said(M1)] });
  expect(ready()).toContain(words);
  await type("H");
  expect(written()).toBe("H");
  expect(ready()).toBeUndefined();
});

it("never lays an answer over words that were there first", async () => {
  ai = suggests({ readyNow: {} });
  await show([], null, "chat:r4", { messages: [said(M1)] });
  await type("I was writing");
  ai = suggests({
    readyNow: { whatsapp: { messageId: M2, text: words, byAi: false } },
  });
  await show([], null, "chat:r4", { messages: [said(M1), said(M2)] });
  expect(written()).toBe("I was writing");
  expect(ready()).toBeUndefined();
  await type("");
  expect(ready()).toBe(`Ready answer${words}`);
});

it("sets the call back they asked for in one tap, also where AI only suggests", async () => {
  const at = "2027-01-05T11:30:00.000Z";
  ai = suggests({
    readyNow: {},
    followUp: {
      whatsapp: { at, label: "Follow up tomorrow 5:00 pm", revision: 4 },
    },
  });
  await show([], null, "chat:r5", { messages: [said(M1)] });
  ai = suggests({ readyNow: {} });
  // The day and the date: "tomorrow" may have been written after midnight.
  await act(async () => button("Follow up Tue 5 Jan, 11:30\u00a0am")!.click());
  const set = calls.filter((call) => call.url.endsWith("/follow-up"));
  expect(set).toHaveLength(1);
  expect(JSON.parse(String(set[0].body))).toMatchObject({
    expected_revision: 4,
    at,
  });
  // The chip itself says that it is set; no notice lies over their words.
  expect(host.textContent).toContain("Set for Tue 5 Jan, 11:30\u00a0am");
  expect(notify).not.toHaveBeenCalled();
  expect(button("Follow up Tue 5 Jan, 11:30\u00a0am")).toBeUndefined();
  // They wrote again: something else is on now.
  await show([], null, "chat:r5", { messages: [said(M1), said(M2)] });
  expect(host.textContent).not.toContain("Set for");
});

it("offers the follow-up we promised, and names the one it takes the place of", async () => {
  const today = new Date();
  today.setHours(18, 0, 0, 0);
  ai = suggests({
    readyNow: {},
    followUp: {
      whatsapp: {
        at: today.toISOString(),
        label: "Follow up today 6:00 pm",
        revision: 4,
        why: "promised",
        replaces: "2027-01-05T11:30:00.000Z",
      },
    },
  });
  await show([], null, "chat:r7", { messages: [said(M1), said(M2, "out")] });
  const chip = host.querySelector('[data-sx-feature="chats_follow_up_set"]')!;
  expect(chip.textContent).toBe(
    "Follow up today, 6:00\u00a0pminstead of Tue 5 Jan, 11:30\u00a0am",
  );
});

describe("what we promised", () => {
  const PROMISE = "00000000-0000-4000-8000-000000000071";
  const today = new Date();
  today.setHours(18, 0, 0, 0);
  const at = today.toISOString();
  const CALL = "2027-01-05T11:30:00.000Z";
  const owed = {
    messageId: PROMISE,
    at,
    label: "Write back today 6:00 pm",
    keeps: CALL,
    task: {
      commandId: "00000000-0000-4000-8000-000000000072",
      kind: "whatsapp",
      title: "Write back, as promised",
    },
  };
  const chat = { messages: [said(M1), said(M2, "out")] };
  const away = () => host.querySelector('[aria-label^="Not needed"]');
  const posted = (end: string) =>
    calls
      .filter((call) => call.method === "POST" && call.url.endsWith(end))
      .map((call) => JSON.parse(String(call.body)));

  it("stands beside the call they asked for, each with its own tap", async () => {
    ai = suggests({
      readyNow: {},
      followUp: {
        whatsapp: { at: CALL, label: "", revision: 4, why: "asked" },
      },
      owed: { whatsapp: owed },
    });
    await show([], null, "chat:o1", chat);
    expect(button("Follow up Tue 5 Jan, 11:30\u00a0am")).toBeDefined();
    const chip = host.querySelector<HTMLButtonElement>(
      '[data-sx-feature="chats_owed_set"]',
    )!;
    expect(chip.textContent).toBe(
      "Write back today, 6:00\u00a0pmfollow-up Tue 5 Jan, 11:30\u00a0am stays",
    );
    expect(host.textContent).not.toContain("instead of");
    ai = suggests({ readyNow: {} });
    await act(async () => chip.click());
    // A task under the server's own id; the follow-up is left alone.
    expect(posted("/tasks")).toEqual([
      expect.objectContaining({
        command_id: owed.task.commandId,
        kind: "whatsapp",
        title: "Write back, as promised",
        starts_at: at,
      }),
    ]);
    expect(posted("/follow-up")).toEqual([]);
    expect(host.textContent).toContain("Set for today, 6:00\u00a0pm");
  });

  it("can be put away; what they asked for can't", async () => {
    const promised = { at, label: "", revision: 4, why: "promised" };
    for (const [key, state] of [
      ["o2", { owed: { whatsapp: owed } }],
      ["o3", { followUp: { whatsapp: { ...promised, messageId: PROMISE } } }],
    ] as const) {
      calls = [];
      ai = suggests({ readyNow: {}, ...state });
      await show([], null, `chat:${key}`, chat);
      ai = suggests({ readyNow: {} });
      await act(async () => (away() as HTMLButtonElement).click());
      expect(posted("/chat-answer")).toEqual([
        { channel: "whatsapp", what: "put_away", messageId: PROMISE },
      ]);
      expect(away()).toBeNull();
      expect(host.textContent).not.toContain("6:00\u00a0pm");
      await leave();
    }
    ai = suggests({
      readyNow: {},
      followUp: {
        whatsapp: { at: CALL, label: "", revision: 4, why: "asked" },
      },
    });
    await show([], null, "chat:o4", chat);
    expect(button("Follow up Tue 5 Jan, 11:30\u00a0am")).toBeDefined();
    expect(away()).toBeNull();
  });
});

it.each([
  ["NotAllowedError", "Allow the microphone in your settings"],
  ["NotFoundError", "This device has no microphone"],
])(
  "says in the title what to do about the microphone: %s",
  async (name, title) => {
    vi.stubGlobal("MediaRecorder", class {});
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          throw new DOMException("No", name);
        },
      },
    });
    await show(["voice"], null, "chat:mic");
    await act(async () => button("Record a voice note")!.click());
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ title, timeout: 8000 }),
    );
    // Writing instead takes the notice away.
    await type("Hello");
    await act(async () => button("Send")!.click());
    expect(dismissNotice).toHaveBeenCalledWith("chats-voice");
    Reflect.deleteProperty(navigator, "mediaDevices");
  },
);

it("says once what AI did here, until they answer", async () => {
  ai = suggests({
    readyNow: {},
    meanwhile: {
      whatsapp: { answered: 3, words: "AI answered 3, they want a visit" },
    },
  });
  await show([], null, "chat:r6", { messages: [said(M1)] });
  expect(host.textContent).toContain("AI answered 3, they want a visit");
  await type("Sunday at 11 works.");
  await act(async () => button("Send")!.click());
  expect(host.textContent).not.toContain("AI answered 3");
});
