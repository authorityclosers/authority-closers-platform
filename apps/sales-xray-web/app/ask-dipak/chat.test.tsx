import { act, Profiler } from "react";
import { renderToString } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatHome } from "./chat-home";
import { reconciledState } from "./chat-recovery";
import { ChatMessage } from "./chat-message";
import { lessonOfDay } from "./library";
import { MentorComposer } from "./mentor-composer";
import { askInChat, takeAsk } from "./nav";
import {
  EMPTY_CHAT_STATE,
  readState,
  saveState,
  storageKey,
  type ChatMessage as Message,
  type Conversation,
} from "./chat-state";

const { accessMock, callsMock, growthMock } = vi.hoisted(() => ({
  accessMock: vi.fn(),
  growthMock: vi.fn(),
  callsMock: vi.fn(),
}));
vi.mock("../workspace-access", () => ({ useWorkspaceAccess: accessMock }));
vi.mock("../calls-cache", () => ({
  identityOf: () => '["chat-test","session","workspace"]',
  readCallsList: callsMock,
}));
vi.mock("../notice-center", () => ({ notify: vi.fn() }));
vi.mock("./coaching-client", () => ({
  readGrowth: growthMock,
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
  growthMock.mockReset().mockResolvedValue({ active: ["PB03"] });
  accessMock.mockReturnValue(null);
  callsMock.mockResolvedValue({ submissions: [] });
  sessionStorage.clear();
  localStorage.clear();
  saveState(storageKey("chat-test", "workspace"), { ...EMPTY_CHAT_STATE });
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
      if (path === "/saved")
        return json({
          conversations: [...threads.values()].filter((t) =>
            t.messages.some((m) => m.saved),
          ),
        });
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
            {
              id: `u${posts.length}`,
              role: "user",
              text: command.text,
              request_id: command.request_id,
            },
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
  // Lessons has no box of its own: a new chat brings it.
  if (!host.querySelector("textarea"))
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="New chat"]')!.click(),
    );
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
    "Connection lost, tap to retry",
  );
  expect(host.textContent).toContain("Do not lose my question");
  expect(host.textContent).not.toContain("Please wait a moment");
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
    host
      .querySelector<HTMLButtonElement>('[aria-label="More answer actions"]')!
      .click(),
  );
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Copy reply"]')!.click(),
  );
  expect(writeText).toHaveBeenCalledWith(message.text);
  expect(host.querySelector('[aria-label="Copied reply"]')).not.toBeNull();
});

it.each([false, true])(
  "keeps three starters on Lessons when an accessible report exists: %s",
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
    expect(
      starters.querySelectorAll(":scope > button, :scope > a"),
    ).toHaveLength(3);
    expect(starters.textContent).toContain("Price objection");
    expect(starters.textContent).toContain("Practise closing");
    // Every starter answers in the chat; none leaves for Calls.
    expect(starters.querySelector("a")).toBeNull();
    expect(starters.textContent?.includes("Improve my last call")).toBe(report);
    expect(starters.textContent?.includes("Ask better questions")).toBe(
      !report,
    );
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
      // The lesson's code is ours, not a seller's word.
      expect(citation.textContent).toBe(lesson);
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
      "Ask Dipak anything",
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

function pendingServer() {
  let body: Conversation;
  const commands: { request_id: string }[] = [];
  let reads = 0;
  let finished = false;
  let storedFallback = false;
  let deleted = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = input.replace("/v1/sales-xray/ask-dipak/conversations", "");
      if (!path || path === "/saved") return json({ conversations: [] });
      if (init?.method === "POST") {
        const command = JSON.parse(String(init.body));
        commands.push(command);
        if (commands.length === 1) {
          body = {
            id: path.split("/")[1],
            title: command.text,
            created_at: "2026-12-03T00:00:00Z",
            updated_at: "2026-12-03T00:00:00Z",
            pending: true,
            messages: [
              {
                id: "accepted",
                role: "user",
                text: command.text,
                request_id: command.request_id,
              },
            ],
          };
          throw new TypeError("Failed to fetch");
        }
        return json(body!);
      }
      reads++;
      if (deleted)
        return new Response(
          JSON.stringify({ detail: "No such conversation." }),
          { status: 404 },
        );
      return json(
        finished
          ? {
              ...body!,
              pending: false,
              messages: [
                ...body!.messages,
                storedFallback
                  ? {
                      ...firstReply,
                      source: "fallback",
                      text: "Dipak’s stored recovery lesson",
                    }
                  : firstReply,
              ],
            }
          : body!,
      );
    }),
  );
  return {
    commands,
    get reads() {
      return reads;
    },
    finish: (stored = false) => {
      storedFallback = stored;
      finished = true;
    },
    delete: () => {
      deleted = true;
    },
  };
}

it("recovers connection loss → exact retry → pending → completion using GET-only polling", async () => {
  vi.useFakeTimers();
  await mount();
  const server = pendingServer();
  await type("Keep the accepted question");
  await click("Send");
  const key = storageKey("chat-test", "workspace");
  const pending = readState(key).pending;
  expect(pending).toBeDefined();
  expect(host.textContent).toContain("Keep the accepted question");
  expect(host.textContent).toContain("Connection lost, tap to retry");
  await click("Retry message");
  expect(server.commands[0]).toEqual(server.commands[1]);
  expect(readState(key).pending?.id).toBe(pending!.id);
  expect(readState(key).pending?.accepted).toBe(true);
  expect(readState(key).draft).toBe("Keep the accepted question");
  expect(host.querySelectorAll("[data-chat-user]")).toHaveLength(1);
  expect(host.querySelector('[role="status"]')?.textContent).toContain(
    "Please wait",
  );
  expect(button("Send").disabled).toBe(true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(750);
  });
  expect(server.reads).toBe(1);
  await type("A different draft while waiting");
  server.finish();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1500);
  });
  expect(host.textContent).toContain(firstReply.text);
  expect(readState(key).pending).toBeUndefined();
  expect(readState(key).draft).toBe("A different draft while waiting");
  const reads = server.reads;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000);
  });
  expect(server.reads).toBe(reads);
  expect(server.commands).toHaveLength(2);
});

it("polls interrupted work through the server's 240s stored fallback without another dispatch", async () => {
  vi.useFakeTimers();
  await mount();
  const server = pendingServer();
  await type("Interrupted request");
  await click("Send");
  await click("Retry message");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(239_000);
  });
  expect(readState(storageKey("chat-test", "workspace")).pending).toBeDefined();
  server.finish(true); // The HTTP lease/fallback is independently covered with real server time.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000);
  });
  expect(host.textContent).toContain("Dipak’s stored recovery lesson");
  expect(
    readState(storageKey("chat-test", "workspace")).pending,
  ).toBeUndefined();
  expect(host.querySelector("textarea")!.value).toBe("");
  expect(server.commands).toHaveLength(2);
  expect(server.reads).toBeGreaterThan(40);
});

it("restores accepted work on remount and stops on deletion without recreating it", async () => {
  vi.useFakeTimers();
  await mount();
  const server = pendingServer();
  await type("Retain my deleted-thread draft");
  await click("Send");
  await click("Retry message");
  await act(async () => root.render(<div>Other tab</div>));
  await mount();
  expect(host.querySelector('[role="status"]')?.textContent).toContain(
    "Please wait",
  );
  server.delete();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(750);
  });
  expect(host.textContent).toContain("This conversation was deleted");
  const key = storageKey("chat-test", "workspace");
  expect(readState(key).pending).toBeUndefined();
  expect(readState(key).draft).toBe("Retain my deleted-thread draft");
  const reads = server.reads;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000);
  });
  expect(server.reads).toBe(reads);
  expect(server.commands).toHaveLength(2);
});

it.each([
  ["hi", "कनेक्शन टूट गया", "फिर कोशिश करें"],
  ["mr", "कनेक्शन तुटले", "पुन्हा प्रयत्न करा"],
] as const)(
  "shows a calm localized %s reconnect action with no spinner",
  async (language, lost, retry) => {
    saveState(storageKey("chat-test", "workspace"), {
      ...EMPTY_CHAT_STATE,
      language,
    });
    await mount();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("Network error")),
    );
    await type("मेरा प्रश्न");
    await click("Send");
    expect(host.textContent).toContain(lost);
    expect(button(retry)).toBeDefined();
    expect(host.textContent).not.toContain("Please wait a moment");
    expect(host.querySelector("[data-chat-user]")?.textContent).toBe(
      "मेरा प्रश्न",
    );
  },
);

it("retries a lost poll with reads only and preserves the accepted turn", async () => {
  vi.useFakeTimers();
  await mount();
  const server = pendingServer();
  await type("Keep this through another network drop");
  await click("Send");
  await click("Retry message");
  const base = fetch;
  let drop = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/conversations/") && !init?.method && drop) {
        drop = false;
        throw new TypeError("Connection dropped during poll");
      }
      return base(input, init);
    }),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(750);
  });
  expect(host.textContent).toContain("Connection lost, tap to retry");
  expect(host.textContent).not.toContain("Please wait a moment");
  expect(
    readState(storageKey("chat-test", "workspace")).pending?.accepted,
  ).toBe(true);
  await click("Retry message");
  expect(server.commands).toHaveLength(2);
  expect(host.textContent).toContain("Please wait a moment");
  server.finish();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(750);
  });
  expect(host.textContent).toContain(firstReply.text);
  expect(server.commands).toHaveLength(2);
});

it("follows another device's pending turn after a conflict and keeps the rejected draft unsent", async () => {
  vi.useFakeTimers();
  await mount();
  let writes = 0;
  let ready = false;
  const remote: Conversation = {
    id: "remote",
    title: "Other device question",
    created_at: "2026-12-03T00:00:00Z",
    updated_at: "2026-12-03T00:00:00Z",
    pending: true,
    messages: [
      {
        id: "remote-user",
        role: "user",
        text: "Other device question",
        request_id: "other-device",
      },
    ],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        writes++;
        return new Response(
          JSON.stringify({
            detail:
              "The previous answer is still being prepared. Resume this chat.",
          }),
          { status: 409 },
        );
      }
      return json(
        ready
          ? {
              ...remote,
              pending: false,
              messages: [...remote.messages, firstReply],
            }
          : remote,
      );
    }),
  );
  await type("Keep this new unsent draft");
  await click("Send");
  expect(host.textContent).toContain("Please wait a moment");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(
    readState(storageKey("chat-test", "workspace")).pending,
  ).toBeUndefined();
  expect(host.querySelector("textarea")!.value).toBe(
    "Keep this new unsent draft",
  );
  ready = true;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(750);
  });
  expect(host.textContent).toContain(firstReply.text);
  expect(host.querySelector("textarea")!.value).toBe(
    "Keep this new unsent draft",
  );
  expect(button("Send").disabled).toBe(false);
  expect(writes).toBe(1);
});

it("does not confuse an older answer with completion, or carry a retry into another history thread", () => {
  const state = {
    ...EMPTY_CHAT_STATE,
    active: "current",
    draft: "Keep my unsent draft",
    pending: {
      id: "current-request",
      thread: "current",
      text: "Current question",
      after: "older-answer",
      language: "en" as const,
      accepted: true,
    },
  };
  const older: Conversation = {
    id: "current",
    title: "Current",
    created_at: "",
    updated_at: "",
    messages: [firstReply],
  };
  expect(reconciledState(state, older).pending).toEqual(state.pending);
  const switched = reconciledState(state, {
    ...older,
    id: "other-history-thread",
  });
  expect(switched.pending).toBeUndefined();
  expect(switched.active).toBe("other-history-thread");
  expect(switched.draft).toBe("Keep my unsent draft");
});

it("returns home in one tap, preserves a draft, and resumes the same saved chat", async () => {
  await mount();
  // What sat behind More ways to learn is on Mentor's page now (owner, 12 Dec 2026).
  expect(host.textContent).not.toContain("More ways to learn");
  expect(host.querySelector('[aria-label="Learning options"]')).not.toBeNull();
  await type("A buyer-specific question");
  await click("Send");
  await click("Show full reply");
  await type("Keep my next question");
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '[aria-label="Back to Ask Dipak home"]',
      )!
      .click(),
  );
  expect(host.querySelector('[aria-label="Ask Dipak home"]')).not.toBeNull();
  expect(readState(storageKey("chat-test", "workspace")).draft).toBe(
    "Keep my next question",
  );
  expect(posts).toHaveLength(1);
  await act(async () =>
    buttons()
      .find((b) => b.textContent?.includes("Continue learning"))!
      .click(),
  );
  expect(host.querySelector('[aria-label="Ask Dipak chat"]')).not.toBeNull();
  expect(host.querySelector("textarea")!.value).toBe("Keep my next question");
  expect(host.textContent).toContain(firstReply.text);
  expect(posts).toHaveLength(1);
  await act(async () =>
    window.dispatchEvent(new CustomEvent("sx:tab-again", { detail: "ask" })),
  );
  expect(host.querySelector('[aria-label="Ask Dipak home"]')).not.toBeNull();
  expect(readState(storageKey("chat-test", "workspace")).screen).toBe("home");
});

it("opens all seven answer actions and asks for a dialogue in the same thread", async () => {
  await mount();
  await type("price question");
  await click("Send");
  await click("Show full reply");
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="More answer actions"]')!
      .click(),
  );
  const sheet = host.querySelector<HTMLDialogElement>(
    'dialog[open]:not([aria-label="Conversation history"])',
  )!;
  for (const label of [
    "Explain simply",
    "More detail",
    "Give me a dialogue",
    "Test me",
    "Practise with me",
    "Open related sample lesson",
    "End for now",
  ])
    expect(sheet.textContent).toContain(label);
  await act(async () =>
    [...sheet.querySelectorAll("button")]
      .find((b) => b.textContent?.includes("Give me a dialogue"))!
      .click(),
  );
  expect(posts).toEqual(["price question", "Give me a dialogue"]);
  expect(threads.size).toBe(1);
});

it("saves the exact rendered answer without sending a new question", async () => {
  await mount();
  await type("price question");
  await click("Send");
  await click("Show full reply");
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (init?.method === "PUT" && String(input).endsWith("/saved")) {
      const id = String(input).split("/conversations/")[1].split("/")[0];
      const thread = threads.get(id)!;
      const saved = {
        ...thread,
        saved_answers: 1,
        messages: thread.messages.map((m) =>
          m.id === firstReply.id ? { ...m, saved: true } : m,
        ),
      };
      threads.set(id, saved);
      return json(saved);
    }
    return original(input, init);
  });
  await click("Save");
  expect(button("Saved").getAttribute("aria-pressed")).toBe("true");
  expect(threads.values().next().value!.messages.at(-1)!.text).toBe(
    firstReply.text,
  );
  expect(posts).toHaveLength(1);
});

it("keeps home visible when an earlier resume request finishes after the home tap", async () => {
  await mount();
  await type("price question");
  await click("Send");
  await click("Show full reply");
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '[aria-label="Back to Ask Dipak home"]',
      )!
      .click(),
  );
  const original = vi.mocked(fetch).getMockImplementation()!;
  let finish!: (response: Response) => void;
  vi.mocked(fetch).mockImplementation((input, init) =>
    String(input).includes("/conversations/") && !init?.method
      ? new Promise<Response>((resolve) => {
          finish = resolve;
        })
      : original(input, init),
  );
  await act(async () =>
    buttons()
      .find((b) => b.textContent?.includes("Continue learning"))!
      .click(),
  );
  await act(async () =>
    window.dispatchEvent(new CustomEvent("sx:tab-again", { detail: "ask" })),
  );
  await act(async () => finish(json([...threads.values()][0])));
  expect(host.querySelector('[aria-label="Ask Dipak home"]')).not.toBeNull();
  expect(readState(storageKey("chat-test", "workspace")).screen).toBe("home");
  expect(posts).toHaveLength(1);
});

it("does not reopen an old chat when Save finishes after New chat", async () => {
  await mount();
  await type("price question");
  await click("Send");
  await click("Show full reply");
  const previous = [...threads.values()][0];
  const original = vi.mocked(fetch).getMockImplementation()!;
  let finish!: (response: Response) => void;
  vi.mocked(fetch).mockImplementation((input, init) =>
    init?.method === "PUT" && String(input).endsWith("/saved")
      ? new Promise<Response>((resolve) => {
          finish = resolve;
        })
      : original(input, init),
  );
  await act(async () => button("Save").click());
  await click("New chat");
  await act(async () =>
    finish(
      json({
        ...previous,
        messages: previous.messages.map((m) => ({ ...m, saved: true })),
      }),
    ),
  );
  expect(host.querySelector('[aria-label="Ask Dipak reply"]')).toBeNull();
  expect(readState(storageKey("chat-test", "workspace")).active).toBeNull();
  expect(posts).toHaveLength(1);
});

it("reads growth once when resuming 100 answers and shares pinned missions", async () => {
  const id = "long-thread";
  threads.set(id, {
    id,
    title: "Long practice",
    created_at: "2026-12-02T20:00:00Z",
    updated_at: "2026-12-02T20:00:00Z",
    messages: Array.from({ length: 100 }, (_, index) => ({
      ...firstReply,
      id: `reply-${index}`,
      text: "Approved answer",
    })),
  });
  saveState(storageKey("chat-test", "workspace"), {
    ...EMPTY_CHAT_STATE,
    active: id,
    screen: "chat",
  });
  await mount();
  expect(host.querySelectorAll('[aria-label="Answer actions"]')).toHaveLength(
    100,
  );
  expect(growthMock).toHaveBeenCalledOnce();
  expect(
    buttons().filter((b) => b.textContent?.trim() === "Pinned"),
  ).toHaveLength(100);
});

it("shows saved answers from the dedicated list even outside recent history", async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) =>
    String(input).endsWith("/conversations/saved")
      ? Promise.resolve(
          json({
            conversations: [
              {
                id: "old-saved-thread",
                title: "Older saved answer",
                created_at: "2025-01-01T00:00:00Z",
                updated_at: "2025-01-01T00:00:00Z",
                saved_answers: 1,
              },
            ],
          }),
        )
      : original(input, init),
  );
  await mount();
  await click("History");
  expect(host.textContent).not.toContain("Older saved answer");
  await click("Saved answers");
  expect(host.textContent).toContain("Older saved answer");
});

it("keeps chat usable when the optional growth response has no active list", async () => {
  growthMock.mockResolvedValue({});
  await mount();
  expect(host.querySelector('[aria-label="Ask Dipak home"]')).not.toBeNull();
  await type("price question");
  await click("Send");
  await click("Show full reply");
  expect(host.textContent).toContain(firstReply.text);
  expect(button("Pin skill").disabled).toBe(false);
});

it("starts Chat with one box and one big button, Send only for a written question", async () => {
  vi.stubGlobal("SpeechRecognition", class {});
  await mount();
  await click("Chat");
  expect(host.querySelectorAll("textarea")).toHaveLength(1);
  expect(
    host.querySelector('[aria-label="Start a conversation"] textarea'),
  ).toBeNull();
  // The box stands on the page, before the starters and the chats.
  const page = host.querySelector("textarea")!;
  expect(
    page.compareDocumentPosition(
      host.querySelector('[aria-label="Start a conversation"]')!,
    ) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(button("Send")).toBeUndefined();
  expect(host.querySelector('[aria-label="Speak question"]')).not.toBeNull();
  // No language picker: Dipak follows the language you write in.
  expect(host.querySelector('[aria-label="Reply language"]')).toBeNull();
  await type("A question about my next call");
  expect(button("Send").disabled).toBe(false);
  await click("Send");
  const request = vi
    .mocked(fetch)
    .mock.calls.find(([, init]) => init?.method === "POST")!;
  expect(JSON.parse(String(request[1]?.body)).language).toBe("auto");
  // In a conversation the box is at the bottom, above the tab bar.
  expect(host.querySelector("[data-notice-bar] textarea")).not.toBeNull();
});

it("carries on the last chat from Chat's own page, the older ones one tap away", async () => {
  const chat = (id: string, title: string, ago: number): Conversation => ({
    id,
    title,
    created_at: "2026-12-01T09:00:00Z",
    updated_at: new Date(Date.now() - ago * 86_400_000).toISOString(),
    messages: [firstReply],
  });
  for (const thread of [
    chat("now", "Asked just now", 0),
    chat("old", "Asked last month", 40),
  ])
    threads.set(thread.id, thread);
  await mount();
  await click("Chat");
  // One question on the page, not a list: the newest chat, and a way to all.
  const all = host.querySelector('[aria-label="All chats"]')!;
  expect(all).not.toBeNull();
  expect(all.parentElement!.textContent).toBe("Carry onAsked just now");
  await act(async () =>
    [...host.querySelectorAll("button")]
      .find((item) => item.textContent === "Carry onAsked just now")!
      .click(),
  );
  expect(host.querySelector('[aria-label="Ask Dipak chat"]')).not.toBeNull();
  expect(host.textContent).toContain(firstReply.text);
  expect(posts).toHaveLength(0);
});

it("asks a question handed over by another screen in a chat of its own, once", async () => {
  askInChat("How do you explain the price?");
  await mount();
  expect(posts).toEqual(["How do you explain the price?"]);
  expect(button("Chat").getAttribute("aria-pressed")).toBe("true");
  // Back leads to where it was asked.
  expect(
    host.querySelector('[aria-label="Back to Founders Brain"]'),
  ).not.toBeNull();
  expect(takeAsk()).toBeNull();
});

it("draws the founder's answer and Dipak's tip as one reply, and more only when asked", async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  const bodies: { text: string; more?: boolean }[] = [];
  const founder: Message[] = [
    {
      id: "f1",
      role: "assistant",
      source: "founder",
      language: "en",
      text: "Never the price first.",
      founder_question: "How do you explain the price?",
    },
    {
      id: "t1",
      role: "assistant",
      source: "approved",
      language: "en",
      tip: true,
      lesson_id: "PB03",
      text: "Ask what they compare it with.",
      suggestions: firstReply.suggestions,
    },
  ];
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (init?.method !== "POST") return original(input, init);
    const body = JSON.parse(String(init.body));
    bodies.push(body);
    const id = String(input).split("/").at(-2)!;
    const thread: Conversation = {
      id,
      title: "Price",
      created_at: "2026-12-02T20:00:00Z",
      updated_at: "2026-12-02T20:00:00Z",
      messages: [
        ...(threads.get(id)?.messages ?? []),
        {
          id: `u${bodies.length}`,
          role: "user",
          text: body.text,
          request_id: body.request_id,
        },
        ...(body.more ? [secondReply] : founder),
      ],
    };
    threads.set(id, thread);
    return json(thread);
  });
  await mount();
  await click("Chat");
  await type("How do you explain the price?");
  await click("Send");
  await click("Show full reply");
  expect(host.querySelectorAll('[aria-label="Ask Dipak reply"]')).toHaveLength(
    1,
  );
  expect(host.textContent).toContain("Never the price first.");
  expect(host.textContent).toContain("Dipak’s tip");
  expect(bodies).toHaveLength(1);
  expect(bodies[0].more).toBeUndefined();
  await click("More from Dipak");
  expect(bodies[1]).toMatchObject({ text: "More from Dipak", more: true });
  expect(host.querySelectorAll('[aria-label="Ask Dipak reply"]')).toHaveLength(
    2,
  );
});

it("keeps learning on Lessons' page, and Saved answers opens saved history", async () => {
  await mount();
  const options = host.querySelector('[aria-label="Learning options"]')!;
  expect(options).not.toBeNull();
  // Explore topics went: Dipak's ten topics are open above.
  expect(options.textContent).not.toContain("Explore topics");
  await act(async () => {
    [...options.querySelectorAll<HTMLButtonElement>("button")]
      .find((b) => b.textContent?.trim() === "Saved answers")!
      .click();
  });
  expect(
    host.querySelector<HTMLDialogElement>('[aria-label="Conversation history"]')
      ?.open,
  ).toBe(true);
});

it("opens on Lessons, remembers the place per user and keeps private drafts in session storage", async () => {
  await mount();
  expect(button("Lessons").getAttribute("aria-pressed")).toBe("true");
  // No box on Lessons: a small Ask leads to Chat.
  expect(host.querySelector("textarea")).toBeNull();
  await click("Ask");
  await type("Keep my private question");
  expect(host.textContent).toContain("Win trust in two minutes");
  expect(host.querySelector('[aria-label="Learning options"]')).toBeNull();
  expect(host.querySelector("textarea")?.value).toBe(
    "Keep my private question",
  );
  const key = storageKey("chat-test", "workspace");
  expect(JSON.parse(localStorage.getItem(`${key}:preferences`)!).mode).toBe(
    "chat",
  );
  expect(localStorage.getItem(`${key}:preferences`)).not.toContain(
    "private question",
  );
  sessionStorage.removeItem(key);
  await act(async () =>
    root.render(<ChatHome personId="another-user" tenantId="workspace" />),
  );
  expect(button("Lessons").getAttribute("aria-pressed")).toBe("true");
  await act(async () =>
    root.render(<ChatHome personId="chat-test" tenantId="workspace" />),
  );
  expect(button("Chat").getAttribute("aria-pressed")).toBe("true");
});

it("goes from a conversation to Lessons without posting or losing its draft", async () => {
  await mount();
  await type("Customer says price is high");
  await click("Send");
  if (button("Show full reply")) await click("Show full reply");
  await type("My next question");
  const id = readState(storageKey("chat-test", "workspace")).active;
  await click("Chat");
  expect(readState(storageKey("chat-test", "workspace")).active).toBe(id);
  expect(posts).toHaveLength(1);
  expect(host.textContent).toContain(firstReply.text);
  expect(host.querySelector("textarea")?.value).toBe("My next question");
  await click("Lessons");
  expect(host.querySelector('[aria-label="Learning options"]')).not.toBeNull();
  expect(readState(storageKey("chat-test", "workspace")).draft).toBe(
    "My next question",
  );
  expect(posts).toHaveLength(1);
});

it("offers three starters on Lessons and no card that repeats the box", async () => {
  await mount();
  const starter = host.querySelector('[aria-label="Start a conversation"]')!;
  expect(starter.querySelectorAll(":scope > button")).toHaveLength(3);
  expect(starter.textContent).not.toContain("Type your own");
});

it("offers all fifteen practice formats and starts roleplay in the shared answer path", async () => {
  await mount();
  await click("All practice formats");
  const formats = host.querySelector('[aria-label="Practice formats"]')!;
  expect(formats.querySelectorAll("button")).toHaveLength(15);
  await act(async () =>
    [...formats.querySelectorAll("button")]
      .find((b) => b.textContent === "Customer roleplay")!
      .click(),
  );
  expect(posts).toEqual([
    "Practise a price objection with me as a fictional buyer",
  ]);
  expect(host.querySelector('[aria-label="Ask Dipak chat"]')).not.toBeNull();
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 350));
  });
  expect(host.querySelector('[aria-label="Learning options"]')).toBeNull();
});

it("keeps Chat's answer controls, and the learning actions when Lessons continues it", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  await mount();
  await click("Chat");
  await type("Customer says price is high");
  await click("Send");
  if (button("Show full reply")) await click("Show full reply");
  expect(button("See the lesson")).toBeDefined();
  expect(host.querySelector('[aria-label="More answer actions"]')).toBeNull();
  expect(button("Save")).toBeUndefined();
  expect(button("Listen")).toBeUndefined();
  expect(host.textContent).not.toContain("You could also ask");
  expect(
    host.querySelectorAll('[aria-label="Optional next questions"] svg'),
  ).toHaveLength(2);
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Copy reply"]')!.click(),
  );
  expect(writeText).toHaveBeenCalledExactlyOnceWith(firstReply.text);
  expect(host.querySelector('[aria-label="Copied reply"]')).not.toBeNull();
  await click("See the lesson");
  expect(window.location.search).toBe("?lesson=PB03");
  const id = readState(storageKey("chat-test", "workspace")).active;
  await click("Lessons");
  await act(async () =>
    buttons()
      .find((b) => b.textContent?.includes("Continue learning"))!
      .click(),
  );
  expect(
    host.querySelector('[aria-label="More answer actions"]'),
  ).not.toBeNull();
  expect(button("Save")).toBeDefined();
  expect(button("See the lesson")).toBeUndefined();
  expect(host.textContent).toContain("You could also ask");
  expect(readState(storageKey("chat-test", "workspace")).active).toBe(id);
  expect(posts).toHaveLength(1);
});

it("preserves live Chat diagnosis letters and follow-up taps", async () => {
  const onSuggestion = vi.fn();
  await act(async () =>
    root.render(
      <ChatMessage
        mode="chat"
        message={{ ...firstReply, source: "diagnosis", lesson_id: undefined }}
        active
        reveal={false}
        busy={false}
        onSuggestion={onSuggestion}
        onOther={() => {}}
      />,
    ),
  );
  const choices = [
    ...host.querySelectorAll('[aria-label="Optional next questions"] button'),
  ];
  expect(choices.map((b) => b.firstElementChild?.textContent)).toEqual([
    "A",
    "B",
  ]);
  await act(async () => (choices[1] as HTMLButtonElement).click());
  expect(onSuggestion).toHaveBeenCalledWith(firstReply.suggestions![1]);
  expect(host.querySelector('[aria-label="Copy reply"]')).toBeNull();
  expect(host.querySelector('[aria-label="More answer actions"]')).toBeNull();
});

it.each(["chat", "mentor"] as const)(
  "never commits the wrong mode before restoring %s preferences",
  async (mode) => {
    const person = `first-commit-${mode}`;
    // Only local preferences: no private session draft or in-memory state for this user.
    if (mode === "chat")
      localStorage.setItem(
        `${storageKey(person, "workspace")}:preferences`,
        JSON.stringify({ mode }),
      );
    const view = <ChatHome personId={person} tenantId="workspace" />;
    const server = renderToString(view);
    expect(server).toContain('aria-busy="true"');
    expect(server).not.toContain("aria-pressed");
    expect(server).not.toContain("Start a conversation");
    const commits: (string | null)[] = [];
    await act(async () =>
      root.render(
        <Profiler
          id="mode"
          onRender={() =>
            commits.push(
              host.querySelector(
                '[aria-label="Ask Dipak mode"] [aria-pressed="true"]',
              )?.textContent ?? null,
            )
          }
        >
          {view}
        </Profiler>,
      ),
    );
    expect(commits[0]).toBeNull();
    expect(
      commits.filter((selection) => selection !== null).length,
    ).toBeGreaterThan(0);
    expect(new Set(commits.filter((selection) => selection !== null))).toEqual(
      new Set([mode === "chat" ? "Chat" : "Lessons"]),
    );
    expect(
      button(mode === "chat" ? "Chat" : "Lessons").getAttribute("aria-pressed"),
    ).toBe("true");
  },
);

// Dipak, call of 12 Dec 2026: Lessons keeps his ten categories open on its
// first screen, not behind More ways to learn.
it("shows Dipak's ten topics on Lessons, each opening its lessons, search on top", async () => {
  await mount();
  const topics = host.querySelector('[aria-label="Dipak’s 10 topics"]')!;
  expect(topics).not.toBeNull();
  const tiles = [...topics.querySelectorAll("button")];
  expect(tiles).toHaveLength(10);
  expect(tiles[0].textContent).toContain("Sales Mindset & Psychology");
  expect(button("Search 150 lessons")).toBeDefined();
  await act(async () =>
    tiles
      .find((tile) => tile.textContent?.includes("Problem & Desire Discovery"))!
      .click(),
  );
  expect(window.location.search).toContain("category=04");
});

it("opens the day's own lesson as the daily challenge, on Lessons and in the menu", async () => {
  await mount();
  const today = lessonOfDay(new Date().toISOString().slice(0, 10));
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '[data-sx-feature="askdipak_learning_home_daily_2_minute_challenge"]',
      )!
      .click(),
  );
  expect(window.location.search).toBe(`?lesson=${today}`);
  window.history.replaceState(null, "", "/ask-dipak");
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="History"]')!.click(),
  );
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>(
        '[data-sx-feature="askdipak_chat_home_start"]',
      )!
      .click(),
  );
  expect(window.location.search).toBe(`?lesson=${today}`);
});

it("renders streamed text while the turn is pending, then replaces it with the saved reply", async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  const encoder = new TextEncoder();
  let emit!: (bytes: Uint8Array) => void;
  let finish!: () => void;
  let finalFrame!: string;
  const partial = "पहले ग्राहक से पूछिए कि उन्होंने कीमत की तुलना किससे की।";
  const reply = partial + " फिर सुनिए।";
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (init?.method !== "POST") return original(input, init);
    expect(new Headers(init.headers).get("accept")).toBe("text/event-stream");
    const command = JSON.parse(String(init.body));
    const id = String(input).split("/").at(-2)!;
    const conversation: Conversation = {
      id,
      title: command.text,
      created_at: "2026-12-13T13:00:00Z",
      updated_at: "2026-12-13T13:00:00Z",
      messages: [
        {
          id: "question",
          role: "user",
          text: command.text,
          request_id: command.request_id,
        },
        {
          id: "answer",
          role: "assistant",
          source: "ai",
          language: "hi",
          text: reply,
        },
      ],
    };
    finalFrame =
      "data: " + JSON.stringify({ type: "final", conversation }) + "\n\n";
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          emit = (bytes) => controller.enqueue(bytes);
          finish = () => controller.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  });
  await mount();
  await click("Chat");
  await type("How should I handle a new competitor?");
  await click("Send");
  expect(host.textContent).toContain("Thinking");
  const frame = encoder.encode(
    "data: " + JSON.stringify({ type: "preview", text: partial }) + "\n\n",
  );
  // End the first network read within a UTF-8 character.
  const split = frame.findIndex((byte) => byte >= 0xe0) + 1;
  await act(async () => emit(frame.slice(0, split)));
  expect(host.textContent).toContain("Thinking");
  await act(async () => emit(frame.slice(split)));
  expect(host.textContent).toContain(partial);
  expect(host.textContent).not.toContain("Thinking");
  expect(
    host
      .querySelector('[aria-label="Ask Dipak reply"]')
      ?.getAttribute("aria-busy"),
  ).toBe("true");
  await act(async () => {
    emit(encoder.encode(finalFrame));
    finish();
  });
  expect(host.textContent).toContain(reply);
  expect(host.querySelectorAll('[aria-label="Ask Dipak reply"]')).toHaveLength(
    1,
  );
  expect(button("Show full reply")).toBeUndefined();
});

it("takes a question at once while the list of old chats is still on its way", async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) =>
    !init?.method && !String(input).includes("/conversations/")
      ? new Promise<Response>(() => {})
      : original(input, init),
  );
  await mount();
  expect(host.querySelector('[aria-label="Next step"]')).not.toBeNull();
  await type("price question");
  expect(button("Send").disabled).toBe(false);
  await click("Send");
  expect(posts).toEqual(["price question"]);
  await click("Show full reply");
  expect(host.textContent).toContain(firstReply.text);
});

it("shows the shape of a chat on its way back, never the empty chat first", async () => {
  await mount();
  await type("price question");
  await click("Send");
  await click("Show full reply");
  await act(async () => root.render(null));
  const original = vi.mocked(fetch).getMockImplementation()!;
  let finish!: (response: Response) => void;
  vi.mocked(fetch).mockImplementation((input, init) =>
    /\/conversations\/(?!saved)/.test(String(input)) && !init?.method
      ? new Promise<Response>((resolve) => {
          finish = resolve;
        })
      : original(input, init),
  );
  await mount();
  expect(host.textContent).toContain("Opening your chat");
  expect(host.textContent).not.toContain("What would you like to ask?");
  await act(async () => finish(json([...threads.values()][0])));
  expect(host.textContent).not.toContain("Opening your chat");
  expect(host.textContent).toContain(firstReply.text);
});

it("fits the chat above the phone's keyboard with its top back in view", async () => {
  host.style.overflowY = "auto";
  const view = Object.assign(new EventTarget(), { height: 760, offsetTop: 0 });
  vi.stubGlobal("visualViewport", view);
  await mount();
  const chat = host.querySelector<HTMLElement>(
    '[aria-label="Ask Dipak home"]',
  )!;
  const set = (name: string) => chat.style.getPropertyValue(name);
  const box = (top: number, bottom: number) =>
    ({ top, bottom, height: bottom - top }) as DOMRect;
  host.getBoundingClientRect = () => box(0, 760);
  chat.getBoundingClientRect = () =>
    box(parseFloat(set("--chat-top") || "0") - host.scrollTop, 760);
  // The keyboard opens and the browser scrolls the page to the question box.
  host.scrollTop = 330;
  view.height = 389;
  await act(async () => void view.dispatchEvent(new Event("resize")));
  expect(host.scrollTop).toBe(0);
  expect(set("--chat-height")).toBe("389px");
  // An iPhone slides what shows down the page instead: the chat follows it.
  view.offsetTop = 300;
  await act(async () => void view.dispatchEvent(new Event("scroll")));
  expect([set("--chat-top"), set("--chat-height")]).toEqual(["300px", "389px"]);
  // The keyboard closes: the whole screen again.
  view.height = 760;
  view.offsetTop = 0;
  await act(async () => void view.dispatchEvent(new Event("resize")));
  expect([set("--chat-top"), set("--chat-height")]).toEqual(["0px", "760px"]);
});

it("puts Continue learning first on Lessons, by the last chat's own words, and says nothing twice", async () => {
  await mount();
  await type("Customer says price is high");
  await click("Send");
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '[aria-label="Back to Ask Dipak home"]',
      )!
      .click(),
  );
  const next = host.querySelector('[aria-label="Next step"]')!;
  const first = next.querySelector("button")!;
  expect(first.textContent).toBe(
    "Continue learningCustomer says price is high",
  );
  const labels = [
    ...host.querySelectorAll(
      "section[aria-label='Ask Dipak home'] > div button, section[aria-label='Ask Dipak home'] > div a",
    ),
  ].map((item) => item.textContent?.trim());
  for (const once of ["Continue learning", "Saved lessons", "Saved answers"])
    expect(labels.filter((label) => label?.startsWith(once))).toHaveLength(1);
  // The practice tiles come in even rows of three.
  const tools = host.querySelector('[aria-label="Learning options"]')!;
  expect(
    [...tools.querySelectorAll("button, a")]
      .slice(0, 6)
      .map((item) => item.textContent),
  ).toEqual([
    "Training",
    "Roleplay",
    "All lessons",
    "Saved lessons",
    "Saved answers",
    "My growth",
  ]);
});

it("opens its home at the top: only a conversation follows its newest words", async () => {
  const watched: Element[] = [];
  let grow!: () => void;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(changed: () => void) {
        grow = changed;
      }
      observe(node: Element) {
        watched.push(node);
      }
      disconnect() {}
    },
  );
  await mount();
  const panel = host.querySelector<HTMLElement>(
    'section[aria-label="Ask Dipak home"] > div',
  )!;
  Object.defineProperty(panel, "scrollHeight", { value: 2400 });
  await act(async () => grow());
  expect(watched).not.toContain(panel.firstElementChild);
  expect(panel.scrollTop).toBe(0);
});
