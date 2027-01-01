import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetOutbox, startOutbox } from "./outbox";
import { ThreadView } from "./thread-view";

// How people know a chat from WhatsApp, one thing a test. Fictional people.
const LEAD = "11111111-1111-4111-8111-111111111111";
const ACCOUNT = "33333333-3333-4333-8333-333333333333";
const ACCOUNT_B = "44444444-4444-4444-8444-444444444444";
const ago = (m: number) => new Date(Date.now() - m * 60000).toISOString();
type Chat = Record<string, unknown> & {
  messages: Record<string, unknown>[];
  numbers: Record<string, unknown>[];
};
let root: Root;
let host: HTMLDivElement;
let calls: { url: string; method: string; body?: Record<string, unknown> }[];
let chat: Chat;
let ai: Record<string, unknown>;
let post: ((url: string) => Response | Promise<Response> | null) | null;
let get: ((url: string) => Response | null) | null;
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), {
    status: s,
    headers: { "content-type": "application/json" },
  });
const width = (px: number) =>
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q.includes("max-width: 899.98px")
      ? px < 900
      : q.includes("min-width: 900px")
        ? px >= 900
        : q.includes("pointer: fine")
          ? px >= 900
          : false,
    addEventListener() {},
    removeEventListener() {},
  }));
const msg = (
  id: string,
  direction: string,
  text: string | null,
  m: number,
  more = {},
) => ({
  id,
  direction,
  kind: "text",
  text,
  status: direction === "in" ? "received" : "sent",
  at: ago(m),
  ...more,
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  width(360);
  calls = [];
  post = null;
  get = null;
  ai = { mode: "off", channels: [], handoffs: [] };
  chat = {
    configured: true,
    connected: true,
    numbers: [{ id: ACCOUNT, displayNumber: "+91 00000 00000" }],
    messages: [msg("w1", "in", "Please share the brochure", 30)],
    windowOpen: true,
    windowClosesAt: new Date(Date.now() + 20 * 3600_000).toISOString(),
    optedIn: true,
    templates: [],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input),
        method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });
      if (url.includes("/ai"))
        return method === "GET"
          ? json(ai)
          : json({ status: "written", draft: "AI words" });
      if (method === "POST") {
        const special = await post?.(url);
        if (special) return special;
        chat = {
          ...chat,
          messages: [
            ...chat.messages,
            msg("s" + calls.length, "out", body?.text ?? null, 0),
          ],
        };
        return json(chat);
      }
      const special = get?.(url);
      if (special) return special;
      return url.includes("/whatsapp")
        ? json(chat)
        : json({ detail: "no" }, 404);
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  resetOutbox();
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const settle = () =>
  act(async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
  });
const open = async (
  more: Partial<Parameters<typeof ThreadView>[0]["thread"]> = {},
) => {
  await act(async () =>
    root.render(
      <ThreadView
        thread={{
          key: "k",
          channel: "whatsapp",
          leadId: LEAD,
          accountId: null,
          leadName: "Asha Fictional",
          ...more,
        }}
        onBack={() => {}}
        onChanged={() => {}}
        onLead={() => {}}
      />,
    ),
  );
  await settle();
};
const box = () => host.querySelector("textarea");
const type = async (words: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(box(), words);
    box()!.dispatchEvent(new Event("input", { bubbles: true }));
  });
const click = async (label: string) => {
  const b = [...document.querySelectorAll("button")].find(
    (x) =>
      x.getAttribute("aria-label") === label || x.textContent?.trim() === label,
  );
  if (!b) throw new Error("no button " + label);
  await act(async () => b.click());
  await settle();
};
const posts = () =>
  calls.filter((c) => c.method === "POST" && c.url.endsWith("/whatsapp"));

it("Send again replaces the failed bubble instead of leaving it to be sent once more", async () => {
  chat.messages.push(
    msg("f1", "out", "Price is ready", 5, {
      status: "failed",
      error: "Try again",
    }),
  );
  await open();
  await click("Send again");
  expect(posts()).toHaveLength(1);
  expect(
    [...host.querySelectorAll("button")].filter((b) =>
      b.textContent?.includes("Send again"),
    ),
  ).toHaveLength(0);
});
it("a send whose answer was lost goes again under the same id (no double message)", async () => {
  await open();
  let first = true;
  post = () => {
    if (first) {
      first = false;
      throw new TypeError("network");
    }
    return null;
  };
  await type("Hello");
  await click("Send");
  await click("Send");
  expect(posts()).toHaveLength(2);
  expect(posts()[1].body?.commandId).toBe(posts()[0].body?.commandId);
});
it("an AI draft keeps the words already typed", async () => {
  ai = {
    available: true,
    ready: true,
    paused: false,
    mode: "suggest",
    channels: ["whatsapp"],
    handoffs: [],
  };
  await open();
  await type("Sir, about your visit");
  await click("Suggest a reply");
  expect(box()!.value).toContain("Sir, about your visit");
});
it("an open chat says when it no longer refreshes", async () => {
  await open();
  get = () => {
    throw new TypeError("offline");
  };
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await settle();
  expect(
    calls.filter((c) => c.method === "GET" && c.url.endsWith("/whatsapp"))
      .length,
  ).toBeGreaterThan(1);
  expect(host.textContent).toMatch(
    /didn't load|offline|connection|not refresh/i,
  );
});
it("older messages can be asked for in a chat of 200", async () => {
  chat.messages = Array.from({ length: 200 }, (_, i) =>
    msg("m" + i, i % 2 ? "out" : "in", "Line " + i, 400 - i),
  );
  await open();
  expect(
    [...host.querySelectorAll("button,a")].some((b) =>
      /older|earlier/i.test(
        (b.textContent ?? "") + (b.getAttribute("aria-label") ?? ""),
      ),
    ),
  ).toBe(true);
});
it("a message that comes while reading above is announced with a way down", async () => {
  await open();
  const list = host.querySelector("[aria-live]")!;
  Object.defineProperties(list, {
    scrollHeight: { value: 5000 },
    clientHeight: { value: 500 },
  });
  list.scrollTop = 0;
  await act(async () => {
    list.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  chat = {
    ...chat,
    messages: [...chat.messages, msg("n1", "in", "Are you there?", 0)],
  };
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await settle();
  expect(host.textContent).toContain("Are you there?");
  expect(
    host.querySelector(
      '[aria-label*="newest" i],[aria-label*="new message" i],[aria-label*="latest" i],[aria-label*="bottom" i]',
    ),
  ).not.toBeNull();
});
it("a person who wrote STOP: the chat says so while the 24 hours are open", async () => {
  chat = { ...chat, optedIn: false, optInHow: "They wrote STOP on WhatsApp" };
  await open();
  expect(host.textContent).toMatch(/stop|asked not/i);
});
it("after STOP, one tap does not turn their no into a yes", async () => {
  chat = {
    ...chat,
    windowOpen: false,
    windowClosesAt: null,
    optedIn: false,
    optInHow: "They wrote STOP on WhatsApp",
  };
  await open();
  await click("They said yes again");
  expect(
    calls.filter((c) => c.url.endsWith("/opt-in")).map((c) => c.body),
  ).toEqual([]);
});
it("a link in a message can be tapped", async () => {
  chat.messages = [msg("w1", "in", "See https://example.com/flat", 3)];
  await open();
  expect(host.querySelector('a[href^="https://example.com"]')).not.toBeNull();
});
it("a number no longer connected: the box is closed, with the reason", async () => {
  chat = { ...chat, connected: false, numbers: [] };
  await open();
  expect(box()).toBeNull();
});
it("a paused number says so before I write", async () => {
  chat.numbers[0].dispatchPolicy = {
    mode: "LIVE",
    allowlist: [],
    paused: true,
    revision: 1,
    enforced: true,
    globalStop: false,
  };
  await open();
  expect(host.textContent).toMatch(/paused/i);
});
it("a photo that fails on a bad line can be tried again", async () => {
  chat.messages = [msg("p1", "in", null, 3, { kind: "image" })];
  await open();
  await act(async () => {
    host.querySelector("img[alt=Photo]")!.dispatchEvent(new Event("error"));
  });
  expect(host.textContent).not.toContain("not available from Meta any more");
});
it("a computer offers files and replies where the server takes them", async () => {
  width(1280);
  chat.can = ["files", "voice", "replies", "reactions"];
  await open();
  expect(
    host.querySelector('[data-sx-feature="chats_composer_add"]'),
  ).not.toBeNull();
  expect(
    host.querySelector('[data-sx-feature="chats_message_menu"]'),
  ).not.toBeNull();
});
it("words on their way survive the app being closed", async () => {
  await open();
  post = () => new Promise(() => {});
  await type("My long answer");
  await click("Send");
  expect(
    JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }),
  ).toContain("My long answer");
});
it("one stuck send does not hold the next one for ever", async () => {
  await open();
  post = () => new Promise(() => {});
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await type("One");
  await click("Send");
  await type("Two");
  await click("Send");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5 * 60_000);
  });
  expect(posts().length).toBeGreaterThan(1);
});
it("their reaction sits on the message, not as a message of its own", async () => {
  chat.messages.push(msg("r1", "in", "👍", 1, { kind: "reaction" }));
  await open();
  expect(host.textContent).not.toContain("Reaction");
});
it("a lead in the Bin: the box is closed, with the reason", async () => {
  await open({ binned: true });
  expect(box()).toBeNull();
});
it("with two numbers, the answer goes from the number they wrote to", async () => {
  chat.numbers = [
    { id: ACCOUNT, displayNumber: "A" },
    { id: ACCOUNT_B, displayNumber: "B" },
  ];
  await open({ accountId: ACCOUNT_B });
  await type("Hi");
  await click("Send");
  expect(posts()[0].body?.numberId).toBe(ACCOUNT_B);
});
it("a location can be opened on a map", async () => {
  chat.messages = [msg("l1", "in", "Site office", 3, { kind: "location" })];
  await open();
  expect(host.querySelector("a[href*=maps]")).not.toBeNull();
});
it("quick replies are offered", async () => {
  await open();
  expect(host.innerHTML).toMatch(/quick repl|saved repl/i);
});
it("words typed and sent show as a bubble", async () => {
  await open();
  await type("Hello Asha");
  await click("Send");
  expect(posts()[0].body?.text).toBe("Hello Asha");
  expect(host.textContent).toContain("Hello Asha");
  expect(box()!.value).toBe("");
});

it("a chat with a message still waiting opens at once, not at the next look", async () => {
  await open();
  post = () => {
    throw new TypeError("offline");
  };
  await type("On my way");
  await click("Send");
  await act(async () => root.render(null));
  await open();
  expect(host.textContent).toContain("Please share the brochure");
  expect(host.textContent).toContain("On my way");
});
it("a template that carries a file goes with the team's file", async () => {
  chat = {
    ...chat,
    windowOpen: false,
    windowClosesAt: null,
    templates: [
      {
        name: "brochure",
        language: "en",
        category: "UTILITY",
        status: "APPROVED",
        text: "Here it is.",
        parts: 0,
        file: "document",
      },
    ],
  };
  get = (url) =>
    url.endsWith("/whatsapp/media")
      ? json([
          {
            id: "f1",
            label: "Brochure",
            kind: "document",
            filename: "brochure.pdf",
            sizeBytes: 1000,
          },
        ])
      : null;
  await open();
  const bar = [...host.querySelectorAll("button")].find((node) =>
    node.textContent?.startsWith("Send a template"),
  )!;
  await act(async () => bar.click());
  await settle();
  await click("Send template");
  expect(posts()[0].body).toMatchObject({
    template: "brochure",
    mediaId: "f1",
  });
});
it("asks for a photo again only when WhatsApp no longer keeps it", async () => {
  chat.messages = [msg("p1", "in", null, 3, { kind: "image" })];
  let status = 404;
  get = (url) =>
    url.endsWith("/info") ? json({ detail: "Gone" }, status) : null;
  await open();
  const fail = async () => {
    await act(async () => {
      host.querySelector("img[alt=Photo]")!.dispatchEvent(new Event("error"));
    });
    await settle();
  };
  await fail();
  expect(host.textContent).toContain("Ask them to send it again.");
  expect(host.textContent).not.toContain("Try again");
  // A server that is only slow is one more try away.
  await act(async () => root.render(null));
  status = 502;
  await open();
  await fail();
  expect(host.textContent).toContain("Photo didn't load.");
  await click("Try again");
  expect(host.querySelector("img[alt=Photo]")).not.toBeNull();
});
it("a line stands where the new messages start", async () => {
  chat.messages.push(msg("w2", "in", "Hello?", 3), msg("w3", "in", "Sir?", 2));
  await open({ unread: 2 });
  expect(host.textContent).toContain("2 new messages");
  const [line] = [...host.querySelectorAll("li")].filter((node) =>
    node.textContent?.startsWith("2 new messages"),
  );
  expect(line.nextElementSibling?.textContent).toContain("Hello?");
  // An answer takes it away.
  await type("Here");
  await click("Send");
  expect(host.textContent).not.toContain("new message");
});
it("earlier messages join above the ones on screen", async () => {
  chat.older = true;
  get = (url) =>
    url.includes("before=")
      ? json({
          ...chat,
          older: false,
          messages: [msg("w0", "in", "The very first words", 90)],
        })
      : null;
  await open();
  const more = [...host.querySelectorAll("button")].find((node) =>
    /earlier/i.test(node.textContent ?? ""),
  )!;
  await act(async () => more.click());
  await settle();
  const words = host.textContent ?? "";
  expect(words.indexOf("The very first words")).toBeGreaterThan(-1);
  expect(words.indexOf("The very first words")).toBeLessThan(
    words.indexOf("Please share the brochure"),
  );
  expect(
    [...host.querySelectorAll("button")].some((node) =>
      /earlier/i.test(node.textContent ?? ""),
    ),
  ).toBe(false);
});
it("a contact they sent can be called", async () => {
  chat.messages = [
    msg("c1", "in", null, 3, {
      kind: "contacts",
      contacts: [{ name: "Vijay Example", phones: ["+91 00000 45678"] }],
    }),
  ];
  await open();
  expect(host.textContent).toContain("Vijay Example");
  expect(host.querySelector('a[href^="tel:"]')?.textContent).toContain("45678");
});
it("a number that wrote under a name can be saved with it", async () => {
  chat.profile = "nita example";
  await open({ leadName: "~Nita Example", unnamed: true });
  expect(host.querySelector("header")!.textContent).toContain("Save this name");
});

/* ---------- The second look (24 Dec 2026) ---------- */

const CLOSED = { windowOpen: false, windowClosesAt: null };
const template = (name: string, text: string, parts: number) => ({
  name,
  language: "en",
  category: "UTILITY",
  status: "APPROVED",
  text,
  parts,
  file: null,
});
const openBar = async () => {
  const bar = host.querySelector<HTMLButtonElement>(
    '[data-sx-feature="chats_template_composer_open"]',
  )!;
  await act(async () => bar.click());
  await settle();
};
const fill = async (field: HTMLInputElement, words: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(field, words);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

it("words too long for a caption go as their own message, whole", async () => {
  chat.can = ["files"];
  await open();
  const long = "a long answer ".repeat(120).trim();
  await type(long);
  const paper = document.querySelector<HTMLInputElement>(
    'input[aria-label="Choose a document"]',
  );
  // The sheet keeps its fields only while open.
  if (!paper) await click("Add a photo, file or template");
  const field = document.querySelector<HTMLInputElement>(
    'input[aria-label="Choose a document"]',
  )!;
  Object.defineProperty(field, "files", {
    configurable: true,
    value: [new File(["%PDF-"], "plan.pdf", { type: "application/pdf" })],
  });
  await act(async () => {
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
  await click("Send");
  const file = calls.find((c) => c.url.includes("/whatsapp/file"))!;
  expect(file).toBeDefined();
  expect(posts().map((c) => c.body?.text)).toEqual([long]);
});
it("a template on its way is not offered for a second time", async () => {
  chat = {
    ...chat,
    ...CLOSED,
    templates: [template("follow_up", "Hi {{1}}, following up.", 1)],
  };
  post = () => {
    throw new TypeError("offline");
  };
  await open();
  await openBar();
  await click("Send template");
  expect(host.textContent).not.toContain("Send a template");
  expect(host.textContent).toContain("Waiting for their answer");
});
it("a part typed into a template is still there after closing it", async () => {
  chat = {
    ...chat,
    ...CLOSED,
    templates: [template("visit", "Hi {{1}}, your visit is on {{2}}.", 2)],
  };
  await open();
  await openBar();
  await fill(host.querySelector('input[aria-label="Date"]')!, "Monday");
  await click("Close the template");
  await openBar();
  expect(
    host.querySelector<HTMLInputElement>('input[aria-label="Date"]')!.value,
  ).toBe("Monday");
});
it("after a STOP no ready-made yes is offered: it is written down", async () => {
  chat = { ...chat, ...CLOSED, optedIn: false, stopped: true };
  await open();
  await click("They said yes again");
  expect(host.textContent).not.toContain("Said yes on a call");
  expect(
    host.querySelector('input[aria-label="How they agreed"]'),
  ).not.toBeNull();
});
it("after a STOP that is final no yes is offered at all", async () => {
  chat = {
    ...chat,
    ...CLOSED,
    optedIn: false,
    stopped: true,
    stopFinal: true,
  };
  await open();
  expect(host.textContent).toContain("Only their own message can change that.");
  expect(host.textContent).not.toContain("They said yes again");
});
it("a chat given to somebody else says that, not that the line is lost", async () => {
  await open();
  get = () => json({ detail: "This lead isn't on your desk." }, 404);
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await settle();
  expect(host.textContent).toContain("This lead isn't on your desk.");
  expect(host.textContent).not.toContain("Connection lost");
});
it("one nobody can be sure about is never called not sent", async () => {
  chat.messages.push(
    msg("f1", "out", "Price is ready", 5, {
      status: "failed",
      again: true,
      error: "Not confirmed: WhatsApp didn't answer. It may have reached them.",
    }),
  );
  await open();
  expect(host.textContent).toContain("Not confirmed: WhatsApp didn't answer.");
  expect(host.textContent).not.toContain("Not sent");
});
it("no message falls out when the newest page moves on within one second", async () => {
  const at = ago(10);
  chat.older = true;
  chat.messages = [
    msg("a1", "in", "First of the second", 10, { at }),
    msg("a2", "in", "Second of the second", 10, { at }),
    msg("a3", "in", "Later words", 5),
  ];
  await open();
  chat = {
    ...chat,
    messages: [...chat.messages.slice(1), msg("a4", "in", "Newest", 0)],
  };
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await settle();
  expect(host.textContent).toContain("Newest");
  expect(host.textContent).toContain("First of the second");
});
it("yesterday's unsent words under today's messages stand once", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  chat.messages = [
    msg("y1", "in", "Yesterday's question", 26 * 60),
    msg("t1", "in", "Today's question", 0),
  ];
  localStorage.setItem(
    "sx.chats.out:o1",
    JSON.stringify({
      id: "o1",
      who: "p:t",
      chat: `whatsapp:${LEAD}`,
      to: { channel: "whatsapp", leadId: LEAD, accountId: null },
      at: ago(25 * 60),
      kind: "text",
      text: "Unsent since yesterday",
      state: "ask",
      tries: 1,
    }),
  );
  startOutbox("p:t");
  await open();
  expect(host.textContent!.split("Unsent since yesterday")).toHaveLength(2);
  expect(
    errors.mock.calls.filter((call) => /same key/.test(String(call[0]))),
  ).toEqual([]);
  errors.mockRestore();
});
it("shows what matters about them, one ready message, and another at a tap", async () => {
  chat = {
    ...chat,
    ...CLOSED,
    about: "Next: share the floor plan",
    templates: [
      template("follow_up", "Hi {{1}}, following up.", 1),
      template("price_list", "Hi {{1}}, here is the price list.", 1),
    ],
  };
  await open();
  await openBar();
  expect(host.textContent).toContain("Next: share the floor plan");
  const bubble = () => host.textContent!;
  const first = bubble().includes("following up.");
  await click("Another");
  expect(bubble().includes("following up.")).toBe(!first);
  // Round once: back at the first.
  await click("Another");
  expect(bubble().includes("following up.")).toBe(first);
});
it("offers no other message where there is only one", async () => {
  chat = {
    ...chat,
    ...CLOSED,
    templates: [template("follow_up", "Hi {{1}}, following up.", 1)],
  };
  await open();
  await openBar();
  expect(host.textContent).not.toContain("Another");
});

it("Send waits quietly until every part is written, and says that this one went today", async () => {
  chat = {
    ...chat,
    ...CLOSED,
    templates: [template("visit", "Hi {{1}}, your visit is on {{2}}.", 2)],
  };
  chat.messages.push(
    msg("t9", "out", "Hi Asha, your visit is on Sunday.", 0, {
      template: "visit",
      status: "read",
    }),
  );
  await open();
  await openBar();
  const send = () =>
    host.querySelector<HTMLButtonElement>(
      '[data-sx-feature="chats_template_composer_send"]',
    )!;
  expect(host.textContent).toMatch(/Sent today, \d+:\d\d\s[ap]m/);
  expect(send().hasAttribute("data-open")).toBe(true);
  // A tap leads to the part that is missing, and nothing goes.
  await act(async () => send().click());
  expect(posts()).toHaveLength(0);
  const field = document.activeElement as HTMLInputElement;
  expect(field.tagName).toBe("INPUT");
  await fill(field, "Monday");
  expect(send().hasAttribute("data-open")).toBe(false);
  await act(async () => send().click());
  await settle();
  expect(posts()).toHaveLength(1);
});
