import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ChatHome } from "./chat-home";
import { EMPTY_CHAT_STATE, saveState, storageKey } from "./chat-state";

vi.mock("../workspace-access", () => ({ useWorkspaceAccess: () => null }));
vi.mock("../calls-cache", () => ({
  identityOf: () => '["consent-test","session","workspace"]',
  readCallsList: async () => ({ submissions: [] }),
}));
vi.mock("../notice-center", () => ({ notify: vi.fn() }));
vi.mock("./coaching-client", () => ({
  readGrowth: async () => ({ active: [] }),
}));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) SalesXrayApp/0.3";
const ANDROID =
  "Mozilla/5.0 (Linux; Android 14; wv) Chrome/141 SalesXrayApp/0.3.88";
let root: Root;
let host: HTMLDivElement;
let posts: string[];
let people = 0;
let person = "";

beforeEach(() => {
  person = `person-${(people += 1)}`;
  sessionStorage.clear();
  localStorage.clear();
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
      const reply = (body: unknown) =>
        new Response(JSON.stringify(body), {
          headers: { "content-type": "application/json" },
        });
      if (init?.method !== "POST") return reply({ conversations: [] });
      const { text, request_id } = JSON.parse(String(init.body));
      posts.push(text);
      return reply({
        id: path.split("/")[1],
        title: text,
        created_at: "2026-12-18T10:00:00Z",
        updated_at: "2026-12-18T10:00:00Z",
        messages: [
          { id: `u${posts.length}`, role: "user", text, request_id },
          { id: `a${posts.length}`, role: "assistant", text: "Ask why." },
        ],
      });
    }),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const on = (userAgent: string) =>
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
const mount = async (mode: "chat" | "mentor" = "mentor", who = person) => {
  saveState(storageKey(who, "workspace"), { ...EMPTY_CHAT_STATE, mode });
  await act(async () =>
    root.render(<ChatHome key={who} personId={who} tenantId="workspace" />),
  );
};
const sheet = () =>
  host.querySelector<HTMLDialogElement>(
    '[data-sx-feature="askdipak_ai_consent_sheet"][open]',
  );
const press = async (feature: string) => {
  const button = host.querySelector<HTMLButtonElement>(
    `[data-sx-feature="${feature}"]`,
  )!;
  await act(async () => button.click());
};
const draft = () => host.querySelector("textarea")!.value;
async function write(text: string) {
  // Lessons has no box of its own: a new chat brings it.
  if (!host.querySelector("textarea"))
    await press("askdipak_chat_home_new_chat");
  const field = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const ask = async (text: string) => {
  await write(text);
  await press("askdipak_send");
};

it.each(["chat", "mentor"] as const)(
  "asks before the first %s message, names Google Gemini and what goes, and sends nothing yet",
  async (mode) => {
    on(IPHONE);
    await mount(mode);
    expect(sheet()).toBeNull();
    await ask("How do I handle price?");
    expect(posts).toEqual([]);
    const words = sheet()!.textContent!;
    for (const said of [
      "Google Gemini",
      "Your question, as text",
      "Earlier messages in this chat",
      "lessons that match it",
      "does not add your name, leads, calls or recordings",
    ])
      expect(words).toContain(said);
    expect(sheet()!.querySelector("a")?.getAttribute("href")).toBe("/privacy");
  },
);

it("Not now sends nothing, keeps the words and asks again at the next send", async () => {
  on(IPHONE);
  await mount();
  await ask("How do I handle price?");
  await press("askdipak_ai_consent_not_now");
  await vi.waitFor(() => expect(sheet()).toBeNull());
  expect(posts).toEqual([]);
  expect(draft()).toBe("How do I handle price?");
  await press("askdipak_send");
  expect(sheet()).not.toBeNull();
  expect(posts).toEqual([]);
});

it("Agree sends the held message once and is remembered for that person only", async () => {
  on(IPHONE);
  await mount();
  await ask("How do I handle price?");
  await press("askdipak_ai_consent_agree");
  await vi.waitFor(() => expect(posts).toEqual(["How do I handle price?"]));
  await ask("And a discount?");
  await vi.waitFor(() => expect(posts).toHaveLength(2));
  await vi.waitFor(() => expect(sheet()).toBeNull());
  await mount("mentor", `${person}-colleague`);
  await ask("My first question");
  expect(sheet()).not.toBeNull();
  expect(posts).toHaveLength(2);
});

it("holds a tapped starter too, then sends it on Agree", async () => {
  on(IPHONE);
  await mount();
  const starter = [
    ...host.querySelectorAll<HTMLButtonElement>(
      '[aria-label="Start a conversation"] button',
    ),
  ][0];
  await act(async () => starter.click());
  expect(sheet()).not.toBeNull();
  expect(posts).toEqual([]);
  await press("askdipak_ai_consent_agree");
  await vi.waitFor(() => expect(posts).toHaveLength(1));
});

it.each([
  ["the Android app", ANDROID],
  ["a computer", "Mozilla/5.0 (Windows NT 10.0) Chrome/141"],
  [
    "Safari on an iPhone",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) Version/18.2 Safari/604.1",
  ],
])("never asks in %s", async (_, userAgent) => {
  on(userAgent);
  await mount();
  await ask("How do I handle price?");
  expect(sheet()).toBeNull();
  await vi.waitFor(() => expect(posts).toEqual(["How do I handle price?"]));
});
