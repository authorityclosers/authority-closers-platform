import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatHome } from "./chat-home";
import { ChatMessage } from "./chat-message";
import { MentorComposer } from "./mentor-composer";
import {
  readState,
  saveState,
  storageKey,
  type ChatMessage as Message,
  type Conversation,
} from "./chat-state";

const { accessMock, callsMock } = vi.hoisted(() => ({
  accessMock: vi.fn(),
  callsMock: vi.fn(),
}));
vi.mock("../workspace-access", () => ({ useWorkspaceAccess: accessMock }));
vi.mock("../calls-cache", () => ({
  identityOf: () => ({}),
  readCallsList: callsMock,
}));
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
  accessMock.mockReturnValue(null);
  callsMock.mockResolvedValue({ submissions: [] });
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

it("opens the route-fallback history as a modal and filters without changing the draft", async () => {
  await act(async () =>
    root.render(
      <ChatHome personId="history-fallback-test" tenantId="workspace" />,
    ),
  );
  await type("Private buyer question");
  await click("Send");
  await type("Keep this draft");
  await act(async () =>
    root.render(
      <ChatHome
        personId="history-fallback-test"
        tenantId="workspace"
        showHistory
      />,
    ),
  );
  const dialog = host.querySelector("dialog")!;
  expect(dialog.open).toBe(true);
  expect(dialog.getAttribute("aria-label")).toBe("Conversation history");
  const search = dialog.querySelector<HTMLInputElement>(
    'input[type="search"]',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(search, "no match");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(dialog.textContent).toContain("No matching conversations.");
  expect(posts).toHaveLength(1);
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="Close history"]')!
      .click(),
  );
  expect(dialog.open).toBe(false);
  expect(host.querySelector("textarea")!.value).toBe("Keep this draft");
});

it("retains the translation label and exact stored better-thinking wording", async () => {
  const message: Message = {
    ...firstReply,
    text: "Ask what the buyer compares.\n\nBetter thinking: Compare equal value before price.",
  };
  await act(async () =>
    root.render(
      <ChatMessage
        message={message}
        active
        reveal={false}
        busy={false}
        onSuggestion={() => {}}
        onOther={() => {}}
      />,
    ),
  );
  expect(host.querySelector("blockquote")?.textContent).toBe(
    "Better thinkingCompare equal value before price.",
  );
  expect(host.textContent).toContain("Ask what the buyer compares.");
  expect(host.textContent).toContain("Translated · not reviewed by Dipak");
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Copy reply"]')!.click(),
  );
  expect(writeText).toHaveBeenCalledWith(message.text);
  expect(host.querySelector('[aria-label="Copied reply"]')).not.toBeNull();
});

it.each([false, true])(
  "keeps three starters when an accessible report exists: %s",
  async (report) => {
    accessMock.mockReturnValue({ status: "ready", context: {} });
    callsMock.mockResolvedValue({
      submissions: [
        { id: "unprocessed-call", hasReport: false },
        ...(report ? [{ id: "accessible-report", hasReport: true }] : []),
      ],
    });
    await act(async () =>
      root.render(
        <ChatHome personId={`starter-report-${report}`} tenantId="workspace" />,
      ),
    );
    const starters = host.querySelector('[aria-label="Start a conversation"]')!;
    expect(starters.querySelectorAll("button, a")).toHaveLength(3);
    expect(starters.textContent).toContain("Price objection");
    expect(starters.textContent).toContain("First call");
    expect(starters.querySelector("a")?.getAttribute("href") ?? null).toBe(
      report ? "/analysis/calls/accessible-report" : null,
    );
    expect(starters.textContent?.includes("Follow-up")).toBe(!report);
  },
);

it("keeps drawer actions disabled until saved-thread restoration finishes", async () => {
  const key = storageKey("drawer-loading-test", "workspace");
  saveState(key, {
    ...readState(key),
    active: "restoring-thread",
    draft: "Keep my draft",
  });
  let finishRestore: ((response: Response) => void) | undefined;
  const saved: Conversation = {
    id: "restoring-thread",
    title: "Saved question",
    created_at: "2026-12-03T00:00:00Z",
    updated_at: "2026-12-03T00:00:00Z",
    messages: [firstReply],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) =>
      input.endsWith("/restoring-thread")
        ? new Promise<Response>((resolve) => {
            finishRestore = resolve;
          })
        : json({ conversations: [saved] }),
    ),
  );
  await act(async () =>
    root.render(
      <ChatHome
        personId="drawer-loading-test"
        tenantId="workspace"
        showHistory
      />,
    ),
  );
  const start = button("Start new chat");
  expect(start.disabled).toBe(true);
  expect(button("Saved question").disabled).toBe(true);
  await act(async () => start.click());
  expect(readState(key).active).toBe("restoring-thread");
  await act(async () => finishRestore!(json(saved)));
  expect(start.disabled).toBe(false);
  await click("Start new chat");
  expect(host.querySelectorAll('[aria-label="Ask Dipak reply"]')).toHaveLength(
    0,
  );
  expect(readState(key).active).toBeNull();
  expect(host.querySelector("textarea")!.value).toBe("Keep my draft");
});

const diagnosisCases = [
  [
    "en",
    "Before offering a discount, ask what they are comparing the price with. ",
    "Which concern has the buyer actually shared?",
    "Understand your situation",
    "No right or wrong answer. Pick the closest.",
    "Dipak's lesson",
  ],
  [
    "hi",
    "छूट देने से पहले पूछिए कि ग्राहक किससे तुलना कर रहा है। ",
    "उसने इनमें से कौन-सी बात कही है?",
    "आपकी स्थिति समझें",
    "कोई सही या ग़लत जवाब नहीं। जो सबसे क़रीब लगे, वही चुनिए।",
    "दीपक का पाठ",
  ],
  [
    "mr",
    "सवलत देण्याआधी ग्राहक किंमत कशाशी तुलना करतोय ते विचारा. ",
    "त्याने यापैकी कोणती अडचण सांगितली आहे?",
    "तुमची परिस्थिती समजून घेऊया",
    "कोणतेही उत्तर बरोबर किंवा चूक नाही. सर्वात जवळचा पर्याय निवडा.",
    "दीपक यांचा धडा",
  ],
  [
    "hinglish",
    "Discount se pehle poochhiye ki buyer price kis se compare kar raha hai. ",
    "Usne asal mein kaunsi baat batayi hai?",
    "Aapki situation samjhein",
    "Koi sahi ya galat jawab nahi. Jo sabse kareeb lage, woh chuniye.",
    "Dipak ka lesson",
  ],
] as const;

it.each(diagnosisCases)(
  "shows a separate diagnosis question, reassurance and pencil Other action in %s",
  async (language, lead, question, citation, hint) => {
    const onOther = vi.fn();
    const onSuggestion = vi.fn();
    await act(async () =>
      root.render(
        <ChatMessage
          message={{
            id: "diagnosis",
            role: "assistant",
            source: "diagnosis",
            language,
            text: lead + question,
            suggestions: firstReply.suggestions,
            other: "Other",
          }}
          active
          reveal={false}
          busy={false}
          onSuggestion={onSuggestion}
          onOther={onOther}
        />,
      ),
    );
    const article = host.querySelector("article")!;
    expect(article.querySelector("strong")?.textContent).toBe(question);
    expect(
      article.querySelector("strong")?.previousElementSibling?.textContent,
    ).toBe(lead.trimEnd());
    expect(article.querySelector("p")?.textContent).toBe(citation);
    const options = article.querySelector(
      '[aria-label="Optional next questions"]',
    )!;
    expect(options.nextElementSibling?.textContent).toBe(hint);
    expect(button("Other").querySelector("svg")).not.toBeNull();
    await click("Other");
    expect(onOther).toHaveBeenCalledOnce();
    expect(onSuggestion).not.toHaveBeenCalled();
    expect(article.textContent).not.toMatch(/₹|stored (answer|guidance)/);
  },
);

it.each(diagnosisCases)(
  "localizes lesson citations and keeps the picked composer placeholder for %s",
  async (language, _lead, _question, _citation, _hint, lesson) => {
    for (const source of ["approved", "fallback"] as const) {
      await act(async () =>
        root.render(
          <ChatMessage
            message={{ ...firstReply, language, source }}
            active
            reveal={false}
            busy={false}
            onSuggestion={() => {}}
            onOther={() => {}}
          />,
        ),
      );
      const citation = host.querySelector("article p")!;
      expect(citation.textContent).toBe(`${lesson} · PB03`);
      expect(citation.querySelector("svg")).not.toBeNull();
      expect(host.textContent).not.toMatch(/₹|stored (answer|guidance)/);
    }
    await act(async () =>
      root.render(
        <MentorComposer
          compact
          voiceLanguage={
            language === "mr" ? "mr-IN" : language === "en" ? "en-IN" : "hi-IN"
          }
          onSend={() => {}}
        />,
      ),
    );
    expect(host.querySelector("textarea")?.placeholder).toBe(
      "Ask in English, हिंदी or मराठी",
    );
  },
);

it("preserves the AI fallback identity and review warning", async () => {
  const label = "AI guidance based on Dipak's material, not reviewed by Dipak";
  await act(async () =>
    root.render(
      <ChatMessage
        message={{ ...firstReply, source: "ai", label }}
        active
        reveal={false}
        busy={false}
        onSuggestion={() => {}}
        onOther={() => {}}
      />,
    ),
  );
  expect(host.querySelector("article p")?.textContent).toBe(label);
});
