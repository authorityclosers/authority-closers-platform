import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { resetOutbox } from "./outbox";
import { ThreadView } from "./thread-view";

const LEAD = "11111111-1111-4111-8111-111111111111";
const ACCOUNT = "33333333-3333-4333-8333-333333333333";
const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60000).toISOString();

let root: Root;
let host: HTMLDivElement;
let calls: { url: string; method: string; body?: Record<string, unknown> }[];
let whatsapp: Record<string, unknown>;
let ai: Record<string, unknown>;
let socialMessages: Record<string, unknown>[];

const json = (body: unknown, code = 200) =>
  new Response(JSON.stringify(body), {
    status: code,
    headers: { "content-type": "application/json" },
  });

const TEMPLATE = {
  name: "visit_reminder",
  language: "en",
  category: "UTILITY",
  status: "APPROVED",
  text: "Hi {{1}}, your site visit is on {{2}}.",
  parts: 2,
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls = [];
  socialMessages = [
    {
      id: "m1",
      direction: "in",
      kind: "text",
      text: "Can we visit on Saturday?",
      status: "received",
      at: ago(3),
    },
  ];
  whatsapp = {
    configured: true,
    connected: true,
    numbers: [
      {
        id: ACCOUNT,
        displayNumber: "+91 99990 10009",
        verifiedName: "Fictional Homes",
        autoReplies: { firstReply: { on: false }, outOfHours: { on: false } },
      },
    ],
    messages: [
      {
        id: "w1",
        direction: "in",
        kind: "text",
        text: "Please share the brochure",
        status: "received",
        at: ago(60 * 30),
      },
    ],
    windowOpen: false,
    windowClosesAt: null,
    optedIn: true,
    optInHow: "Wrote to us",
    templates: [
      TEMPLATE,
      { ...TEMPLATE, name: "draft_one", status: "PENDING" },
    ],
  };
  ai = {
    mode: "off",
    channels: [],
    ready: false,
    available: false,
    paused: false,
    handoffs: [],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (url.endsWith(`/leads/${LEAD}/ai`)) return json(ai);
      if (url.endsWith(`/leads/${LEAD}/ai-draft`))
        return json({
          replyId: "r1",
          status: "drafted",
          draft: "Hi Asha, Saturday at 11 works. Shall I book it?",
          handoff: false,
          words: "",
        });
      if (url.endsWith(`/leads/${LEAD}/whatsapp/opt-in`)) {
        whatsapp = { ...whatsapp, optedIn: true, optInHow: body?.how };
        return json(whatsapp);
      }
      if (url.endsWith(`/leads/${LEAD}/whatsapp`) && method === "POST") {
        whatsapp = {
          ...whatsapp,
          messages: [
            ...(whatsapp.messages as unknown[]),
            {
              id: "w2",
              direction: "out",
              kind: "template",
              template: body?.template,
              text: "Hi Asha, your site visit is on Saturday.",
              status: "sent",
              at: new Date().toISOString(),
            },
          ],
        };
        return json(whatsapp);
      }
      if (url.endsWith(`/leads/${LEAD}/whatsapp`)) return json(whatsapp);
      if (url.endsWith("/chats/media/messenger/m4/info"))
        return json({
          kind: "file",
          mime: "application/pdf",
          name: "Price list.pdf",
          size: 245760,
        });
      if (url.endsWith(`/leads/${LEAD}/social`))
        return json({
          configured: true,
          connected: true,
          threads: [
            {
              accountId: ACCOUNT,
              channel: "messenger",
              place: "Messenger · Fictional Homes",
              messages: socialMessages,
              windowOpen: true,
              windowClosesAt: new Date(
                Date.now() + 20 * 3600_000,
              ).toISOString(),
              humanAgent: false,
            },
          ],
        });
      return json({ detail: "Not here." }, 404);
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
  localStorage.clear();
  vi.unstubAllGlobals();
});

const settle = async () => {
  for (let index = 0; index < 6; index += 1)
    await act(async () => {
      await Promise.resolve();
    });
};

const type = async (field: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

const view = (
  channel: "whatsapp" | "messenger",
  onSeen?: (at: string, accountId: string | null) => void,
) => (
  <ThreadView
    thread={{
      key: `${channel}:${LEAD}`,
      channel,
      leadId: LEAD,
      accountId: null,
      leadName: "Asha Rao",
    }}
    onBack={() => undefined}
    onChanged={() => undefined}
    onSeen={onSeen}
  />
);

it("after 24 hours offers approved WhatsApp templates only, filled in and previewed", async () => {
  await act(async () => root.render(view("whatsapp")));
  await settle();
  expect(host.querySelector("textarea")).toBeNull();
  // One bar with the message as they will read it; a tap opens it.
  const bar = [...host.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Send a template"),
  )!;
  expect(bar.textContent).toContain("Hi Asha, your site visit is on (date).");
  await act(async () => bar.click());
  const picker = host.querySelector<HTMLButtonElement>(
    'button[aria-haspopup="listbox"]',
  )!;
  await act(async () => picker.click());
  const options = [...host.querySelectorAll('[role="option"]')].map(
    (o) => o.textContent,
  );
  expect(options).toEqual(["Visit reminder"]);
  await act(async () => picker.click());
  const send = host.querySelector<HTMLButtonElement>(
    '[aria-label="Send template"]',
  )!;
  // "Hi {{1}}" greets the lead: their first name is there already.
  expect(
    host.querySelector<HTMLInputElement>('[aria-label="Customer\'s name"]')!
      .value,
  ).toBe("Asha");
  const date = host.querySelector<HTMLInputElement>('[aria-label="Date"]')!;
  // An open part never goes out: Send leads to it.
  await act(async () => send.click());
  expect(document.activeElement).toBe(date);
  expect(calls.some((call) => call.method === "POST")).toBe(false);
  await type(date, "Saturday");
  await act(async () => send.click());
  await settle();
  expect(
    calls.find(
      (call) => call.method === "POST" && call.url.endsWith("/whatsapp"),
    )?.body,
  ).toMatchObject({
    template: "visit_reminder",
    language: "en",
    values: ["Asha", "Saturday"],
  });
});

it("before a yes, notes how they agreed instead", async () => {
  whatsapp = { ...whatsapp, optedIn: false, optInHow: null };
  await act(async () => root.render(view("whatsapp")));
  await settle();
  expect(host.textContent).toContain("Did they say yes to WhatsApp?");
  const yes = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Yes",
  )!;
  await act(async () => yes.click());
  await type(
    host.querySelector<HTMLInputElement>(
      "input[aria-label='How they agreed']",
    )!,
    "Said yes on the call",
  );
  const agreed = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Save",
  )!;
  await act(async () => agreed.click());
  await settle();
  expect(
    calls.find((call) => call.url.endsWith("/opt-in"))?.body,
  ).toMatchObject({ agreed: true, how: "Said yes on the call" });
  expect(host.textContent).toContain("Send a template");
});

it("shows no AI chip while AI replies are off", async () => {
  await act(async () => root.render(view("messenger")));
  await settle();
  expect(host.textContent).not.toContain("Suggest a reply");
});

it("puts the AI's suggested reply in the box to edit before sending", async () => {
  ai = {
    mode: "suggest",
    channels: ["messenger"],
    ready: true,
    available: true,
    paused: false,
    handoffs: [],
  };
  await act(async () => root.render(view("messenger")));
  await settle();
  const chip = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Suggest a reply",
  )!;
  await act(async () => chip.click());
  await settle();
  expect(host.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe(
    "Hi Asha, Saturday at 11 works. Shall I book it?",
  );
  expect(host.textContent).toContain("read it, change anything, then send");
  // Nothing was sent: the seller sends it themselves.
  expect(
    calls.some(
      (call) => call.method === "POST" && call.url.endsWith("/social"),
    ),
  ).toBe(false);
});

it.each([
  ["price", "Price question — best you answer this one."],
  ["off_topic", "Not a sales question — AI left this one for you."],
  ["not_text", "Not a text message — AI left this one for you."],
  ["unknown", "AI left this one for you."],
  [null, "The AI is slow right now — try again in a minute."],
])(
  "keeps a queued AI draft visible and explains %s",
  async (reason, expected) => {
    ai = {
      mode: "suggest",
      channels: ["messenger"],
      ready: true,
      available: true,
      handoffs: [],
    };
    const fetchOriginal = globalThis.fetch;
    let polls = 0;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const queued = {
        replyId: "r1",
        status: "queued",
        handoff: false,
        words: "",
      };
      if (path.endsWith("/ai-draft")) return Promise.resolve(json(queued));
      if (path.endsWith("/ai-draft/r1")) {
        polls += 1;
        const handoff = reason && polls >= 13;
        return Promise.resolve(
          json(
            handoff
              ? {
                  status: "handoff",
                  handoff: true,
                  reason,
                  words: "Generic provider text",
                }
              : queued,
          ),
        );
      }
      return fetchOriginal(input, init);
    });

    vi.useFakeTimers();
    try {
      await act(async () => root.render(view("messenger")));
      await settle();
      const chip = [...host.querySelectorAll("button")].find(
        (button) => button.textContent === "Suggest a reply",
      )!;
      await act(async () => chip.click());
      await act(async () => vi.advanceTimersByTimeAsync(65_000));
      expect(host.textContent).toContain("Still working…");
      expect(chip.disabled).toBe(true);
      await act(async () =>
        vi.advanceTimersByTimeAsync(reason ? 60_000 : 174_000),
      );
      if (!reason) {
        expect(chip.disabled).toBe(true);
        await act(async () => vi.advanceTimersByTimeAsync(1000));
      }
      expect(host.textContent).toContain(expected);
      expect(chip.disabled).toBe(false);
      expect(polls).toBeLessThan(36);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("shows photos, voice notes and files through Sales XRay, never Meta's link", async () => {
  socialMessages = [
    ...socialMessages,
    {
      id: "m2",
      direction: "in",
      kind: "image",
      text: null,
      status: "received",
      at: ago(2),
    },
    {
      id: "m3",
      direction: "in",
      kind: "audio",
      text: null,
      status: "received",
      at: ago(2),
    },
    {
      id: "m4",
      direction: "in",
      kind: "file",
      text: null,
      status: "received",
      at: ago(1),
    },
  ];
  await act(async () => root.render(view("messenger")));
  await settle();
  const photo = host.querySelector<HTMLImageElement>("img");
  expect(photo?.getAttribute("src")).toBe(
    "/v1/lead-desk/chats/media/messenger/m2?size=preview",
  );
  expect(photo?.getAttribute("loading")).toBe("lazy");
  const voice = host.querySelector<HTMLAudioElement>("audio");
  expect(voice?.getAttribute("src")).toBe(
    "/v1/lead-desk/chats/media/messenger/m3",
  );
  expect(voice?.getAttribute("preload")).toBe("none");
  const chip = host.querySelector<HTMLAnchorElement>("a[download]");
  expect(chip?.getAttribute("href")).toBe(
    "/v1/lead-desk/chats/media/messenger/m4",
  );
  expect(chip?.textContent).toContain("Price list.pdf");
  expect(chip?.textContent).toContain("240 KB");
  // The names alone are gone: the files themselves are in the bubbles.
  expect(host.textContent).not.toContain("Voice note");
});

it("says why a message didn't go and sends the same words again", async () => {
  socialMessages = [
    ...socialMessages,
    {
      id: "m5",
      direction: "out",
      kind: "text",
      text: "See you on Saturday at 11",
      status: "failed",
      error: "Meta has paused messages from this Page for now.",
      at: ago(1),
    },
  ];
  await act(async () => root.render(view("messenger")));
  await settle();
  expect(host.textContent).toContain(
    "Not sent: Meta has paused messages from this Page for now.",
  );
  const again = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Send again",
  )!;
  await act(async () => again.click());
  await settle();
  expect(
    calls.find((call) => call.method === "POST" && call.url.endsWith("/social"))
      ?.body,
  ).toMatchObject({ text: "See you on Saturday at 11", accountId: ACCOUNT });
});

it("puts no second button under a message its way on is about", async () => {
  const failed = (again: boolean) => ({
    ...whatsapp,
    messages: [
      {
        id: "w9",
        direction: "out",
        kind: "template",
        template: "welcome",
        text: "Hi Asha",
        status: "failed",
        error: "This number isn't on WhatsApp.",
        again,
        at: ago(1),
      },
    ],
    way: { key: "call", messageId: "w9" },
  });
  whatsapp = failed(false);
  await act(async () => root.render(view("whatsapp")));
  await settle();
  expect(host.textContent).toContain("This number isn’t on WhatsApp");
  expect(
    [...host.querySelectorAll("button, a")].filter((node) =>
      /^(Call|Send again)$/.test(node.textContent ?? ""),
    ),
  ).toHaveLength(1);
});

it("reports the newest message on screen as read", async () => {
  const seen = vi.fn();
  await act(async () => root.render(view("messenger", seen)));
  await settle();
  expect(seen).toHaveBeenCalledWith(socialMessages[0].at, ACCOUNT);
});

it("the day over the messages shows while they move and leaves once they rest", async () => {
  await act(async () => root.render(view("messenger")));
  await settle();
  const day = host.querySelector<HTMLElement>("[data-day]")!;
  const box = day.closest<HTMLElement>("[aria-live]")!;
  let from = 60;
  day.getBoundingClientRect = () => ({ top: from }) as DOMRect;
  day.parentElement!.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
  vi.useFakeTimers();
  try {
    // Held at the top, over the words: gone once the scrolling stops.
    box.dispatchEvent(new Event("scroll", { bubbles: true }));
    expect(box.hasAttribute("data-moving")).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(box.hasAttribute("data-moving")).toBe(false);
    expect(day.hasAttribute("data-over")).toBe(true);
    // In its own place it covers nothing, so it stays.
    from = 0;
    box.dispatchEvent(new Event("scroll", { bubbles: true }));
    vi.advanceTimersByTime(1_000);
    expect(day.hasAttribute("data-over")).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("stays at the newest message while the window is made narrower", async () => {
  await act(async () => root.render(view("messenger")));
  await settle();
  const box = host.querySelector<HTMLElement>("[aria-live][aria-busy]")!;
  const size = (width: number, height: number, all: number, top: number) =>
    Object.defineProperties(box, {
      clientWidth: { configurable: true, value: width },
      clientHeight: { configurable: true, value: height },
      scrollHeight: { configurable: true, value: all },
      scrollTop: { configurable: true, writable: true, value: top },
    });
  const scrolled = () =>
    act(async () => void box.dispatchEvent(new Event("scroll")));
  const back = () =>
    host.querySelector('[data-sx-feature="chats_thread_to_newest"]');
  size(900, 500, 2000, 1500);
  await scrolled();
  // The browser tells of a scroll when the next, narrower size is there.
  size(700, 500, 2400, 1500);
  await scrolled();
  expect(back()).toBeNull();
  // Their own scroll up, at a size that stands, still leaves the newest.
  size(700, 500, 2400, 1000);
  await scrolled();
  expect(back()).not.toBeNull();
});

it("a jump up right after the window was resized still leaves the newest", async () => {
  let resized = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(tell: () => void) {
        resized = tell;
      }
      observe() {}
      disconnect() {}
    },
  );
  await act(async () => root.render(view("messenger")));
  await settle();
  const box = host.querySelector<HTMLElement>("[aria-live][aria-busy]")!;
  const size = (width: number, top: number) =>
    Object.defineProperties(box, {
      clientWidth: { configurable: true, value: width },
      clientHeight: { configurable: true, value: 500 },
      scrollHeight: { configurable: true, value: 2000 },
      scrollTop: { configurable: true, writable: true, value: top },
    });
  const scrolled = () =>
    act(async () => void box.dispatchEvent(new Event("scroll")));
  size(900, 1500);
  await scrolled();
  // Wider, no line broke differently: the browser tells of no scroll.
  size(1000, 1500);
  act(() => resized());
  // One jump up (Page Up, a pull at the bar): one scroll, and it is theirs.
  size(1000, 400);
  await scrolled();
  expect(
    host.querySelector('[data-sx-feature="chats_thread_to_newest"]'),
  ).not.toBeNull();
});
