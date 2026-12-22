import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { Composer } from "./chat-composer";
import type { ChatDetail, ChatMessage } from "./chats-client";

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
  calls = [];
  refuse = false;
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
      if (method === "POST" && refuse) return json({ detail: "No" }, 502);
      return json(talk(["files"]));
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.querySelectorAll("dialog").forEach((node) => node.remove());
  localStorage.clear();
  vi.unstubAllGlobals();
});

const sendReply = vi.fn(async () => null);

async function show(
  can: string[],
  quote: ChatMessage | null = null,
  draftKey = `chat:whatsapp:${LEAD}`,
) {
  sendReply.mockClear();
  await act(async () =>
    root.render(
      <Composer
        detail={detail(can)}
        leadId={LEAD}
        draftKey={draftKey}
        sendReply={sendReply}
        quote={quote}
        onQuoteDone={() => {}}
        inTurn={(send) => send()}
        onSent={() => {}}
        onPending={() => {}}
        onGone={() => {}}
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
  expect(sendReply).toHaveBeenCalledWith("The fee is 12,000 and");
  await leave();
  await show([]);
  expect(written()).toBe("");
});

it("keeps the words of a reply that failed after the person left the chat", async () => {
  await show([]);
  let fail: (reason: Error) => void = () => {};
  sendReply.mockImplementationOnce(
    () => new Promise<null>((_, reject) => (fail = reject)),
  );
  await type("We open at ten");
  await act(async () => button("Send")!.click());
  expect(written()).toBe("");
  await leave();
  await act(async () => fail(new Error("offline")));
  await show([]);
  expect(written()).toBe("We open at ten");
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
  expect(sendReply).toHaveBeenCalledWith("Yes, today", "m1");
});

it("keeps the file and its words when sending fails", async () => {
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
  const sent = calls.find((call) => call.url.includes("/whatsapp/file?"))!;
  expect(sent.method).toBe("POST");
  expect(sent.url).toContain("filename=campus.pdf");
  expect(sent.headers.get("x-caption")).toBe("Our%20prices");
  expect(host.textContent).toContain("campus.pdf");
  expect(host.querySelector("textarea")!.value).toBe("Our prices");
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
  const sent = calls.find((call) => call.url.includes("/whatsapp/file?"))!;
  expect(sent.headers.has("x-caption")).toBe(false);
  expect(sent.url).not.toContain("voice=1");
  expect(host.textContent).not.toContain("jingle.mp3");
  expect(host.querySelector("textarea")!.value).toBe("Listen to this");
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
  expect(host.textContent).toContain("Voice note");
  refuse = false;
  await act(async () => button("Send")!.click());
  expect(notes()).toHaveLength(2);
  expect(host.textContent).not.toContain("Voice note");
  Reflect.deleteProperty(navigator, "mediaDevices");
});
