import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatHome } from "./chat-home";
import { ChatMessage } from "./chat-message";
import {
  readState,
  saveState,
  storageKey,
  type ChatMessage as Message,
  type Conversation,
} from "./chat-state";

vi.mock("../workspace-access", () => ({ useWorkspaceAccess: () => null }));
vi.mock("../notice-center", () => ({ notify: vi.fn() }));
vi.mock("./coaching-client", () => ({
  readGrowth: async () => ({ active: ["PB03"] }),
}));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
let threads: Map<string, Conversation>;
let posts: string[];
const firstReply: Message = {
  id: "reply-1",
  role: "assistant",
  text: "A practical approved answer. ".repeat(30),
  source: "approved",
  lesson_id: "PB03",
  language: "en",
  translated: true,
  suggestions: [
    { id: "PB04", text: "Is it genuinely a budget issue?" },
    { id: "PB05", text: "When should I offer a discount?" },
  ],
};
const secondReply: Message = {
  ...firstReply,
  id: "reply-2",
  lesson_id: "PB04",
  suggestions: [
    { id: "DP02", text: "Is this interest or readiness?" },
    { id: "NEW-033", text: "What payment terms are approved?" },
  ],
};
const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });
beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  threads = new Map();
  posts = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = input.replace("/v1/sales-xray/ask-dipak/conversations", "");
      if (!path) return json({ conversations: [...threads.values()] });
      const id = path.split("/")[1];
      if (init?.method === "POST") {
        const command = JSON.parse(String(init.body));
        posts.push(command.text);
        const old = threads.get(id);
        const thread: Conversation = {
          id,
          title: old?.title ?? command.text,
          created_at: "2026-12-02T20:00:00Z",
          updated_at: "2026-12-02T20:00:00Z",
          messages: [
            ...(old?.messages ?? []),
            { id: `u${posts.length}`, role: "user", text: command.text },
            old ? secondReply : firstReply,
          ],
        };
        threads.set(id, thread);
        return json(thread);
      }
      return json(threads.get(id));
    }),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const buttons = () => [...host.querySelectorAll("button")];
const button = (text: string) =>
  buttons().find((item) => item.textContent?.trim() === text)!;
const click = async (text: string) => {
  await act(async () => button(text).click());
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
const mount = async () => {
  await act(async () =>
    root.render(<ChatHome personId="chat-test" tenantId="workspace" />),
  );
};

it("keeps the latest suggestions inactive until reveal finishes or Show full reply is used", async () => {
  const send = vi.fn();
  await act(async () =>
    root.render(
      <ChatMessage
        message={firstReply}
        active
        reveal
        busy={false}
        onSuggestion={send}
        onOther={() => {}}
      />,
    ),
  );
  expect(
    host.querySelector('[aria-label="Optional next questions"]'),
  ).toBeNull();
  await click("Show full reply");
  expect(host.textContent).toContain(firstReply.text);
  await act(async () =>
    buttons()
      .find((item) => item.textContent?.includes("Is it genuinely"))!
      .click(),
  );
  expect(send).toHaveBeenCalledWith(firstReply.suggestions![0]);
});

it("shows reduced-motion replies immediately and never activates old messages", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  await act(async () =>
    root.render(
      <ChatMessage
        message={firstReply}
        active={false}
        reveal
        busy={false}
        onSuggestion={() => {}}
        onOther={() => {}}
      />,
    ),
  );
  expect(host.textContent).toContain(firstReply.text);
  expect(button("Show full reply")).toBeUndefined();
  expect(
    host.querySelector('[aria-label="Optional next questions"]'),
  ).toBeNull();
});

it("sends a suggestion in the same thread and replaces suggestions with relevant new choices", async () => {
  await mount();
  await type("price question");
  await click("Send");
  await click("Show full reply");
  await act(async () =>
    buttons()
      .find((item) => item.textContent?.includes("Is it genuinely"))!
      .click(),
  );
  await click("Show full reply");
  expect(threads.size).toBe(1);
  expect(posts).toEqual(["price question", "Is it genuinely a budget issue?"]);
  expect(host.querySelectorAll('[aria-label="Ask Dipak reply"]')).toHaveLength(
    2,
  );
  expect(
    host.querySelectorAll('[aria-label="Optional next questions"]'),
  ).toHaveLength(1);
  expect(host.textContent).toContain("Is this interest or readiness?");
});

it("restores the draft and exact transcript after leaving for another app tab; history reads never generate", async () => {
  await mount();
  await type("My buyer needs help");
  await click("Send");
  await click("Show full reply");
  await type("Keep this unsent draft");
  await act(async () => root.render(<div>Leads tab</div>));
  await mount();
  expect(host.querySelector("textarea")!.value).toBe("Keep this unsent draft");
  expect(host.textContent).toContain(firstReply.text);
  expect(button("Show full reply")).toBeUndefined();
  expect(posts).toHaveLength(1);
  await click("New chat");
  await click("History");
  await act(async () =>
    buttons()
      .find((item) => item.textContent?.startsWith("My buyer needs help"))!
      .click(),
  );
  expect(host.textContent).toContain(firstReply.text);
  expect(posts).toHaveLength(1);
});

it("isolates persisted drafts by both seller and workspace", () => {
  const key = storageKey("seller1", "tenant1");
  saveState(key, {
    active: null,
    draft: "Private question",
    language: "mr",
    introduced: true,
    challengeDismissed: null,
  });
  expect(readState(key).draft).toBe("Private question");
  expect(readState(storageKey("seller2", "tenant1")).draft).toBe("");
  expect(readState(storageKey("seller1", "tenant2")).draft).toBe("");
});

it("preserves draft and permits retry on an offline write", async () => {
  await mount();
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Offline")));
  await type("Do not lose my question");
  await click("Send");
  expect(host.querySelector("textarea")!.value).toBe("Do not lose my question");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Offline",
  );
  expect(button("Retry message")).toBeDefined();
});
