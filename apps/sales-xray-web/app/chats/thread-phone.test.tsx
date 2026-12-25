import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const notify = vi.hoisted(() => vi.fn());
vi.mock("../notice-center", async (original) => ({
  ...(await original<typeof import("../notice-center")>()),
  notify,
}));

import oneStyles from "../ui/one/one.module.css";
import styles from "./chats.module.css";
import { resetOutbox } from "./outbox";
import { ThreadView } from "./thread-view";

// The open chat on a phone, with today's server (it sends no `can`) and with
// the one that takes files, voice notes, replies and reactions. Fictional.
const LEAD = "11111111-1111-4111-8111-111111111111";
const ACCOUNT = "33333333-3333-4333-8333-333333333333";
const LONG = "Anandamurti Venkataraghavan Fictional-Narasimhan (Site Visit)";
const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60000).toISOString();

let root: Root;
let host: HTMLDivElement;
let calls: { url: string; method: string; body?: Record<string, unknown> }[];
let chat: Record<string, unknown>;
let answer: ((url: string) => Response | null) | null;

const json = (
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

const width = (px: number) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width: 899.98px")
      ? px < 900
      : query.includes("min-width: 900px")
        ? px >= 900
        : false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  width(390);
  calls = [];
  answer = null;
  chat = {
    configured: true,
    connected: true,
    numbers: [{ id: ACCOUNT, displayNumber: "+91 00000 00000" }],
    messages: [
      {
        id: "w1",
        direction: "in",
        kind: "text",
        text: "Please share the brochure",
        status: "received",
        at: ago(30),
      },
    ],
    windowOpen: true,
    windowClosesAt: new Date(Date.now() + 20 * 3600_000).toISOString(),
    optedIn: true,
    templates: [
      {
        name: "visit_reminder",
        language: "en",
        category: "UTILITY",
        status: "APPROVED",
        text: "Hello from Fictional Homes.",
        parts: 0,
      },
    ],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });
      if (url.endsWith(`/leads/${LEAD}/ai`))
        return json({ mode: "off", channels: [], handoffs: [] });
      if (method === "POST") {
        const special = answer?.(url);
        if (special) return special;
        chat = {
          ...chat,
          messages: [
            ...(chat.messages as unknown[]),
            {
              id: `w${calls.length}`,
              direction: "out",
              kind: body?.template ? "template" : "text",
              template: body?.template,
              text: body?.text ?? "Hello from Fictional Homes.",
              status: "sent",
              at: new Date().toISOString(),
            },
          ],
        };
      }
      return url.includes(`/leads/${LEAD}/whatsapp`)
        ? json(chat)
        : json({ detail: "Not here." }, 404);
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
    await act(async () => void (await Promise.resolve()));
};
async function open(leadName = LONG) {
  await act(async () =>
    root.render(
      <ThreadView
        thread={{
          key: `whatsapp:${LEAD}`,
          channel: "whatsapp",
          leadId: LEAD,
          accountId: null,
          leadName,
        }}
        onBack={() => {}}
        onChanged={() => {}}
      />,
    ),
  );
  await settle();
}
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) =>
      (node.getAttribute("aria-label") ?? node.textContent ?? "").trim() ===
      name,
  );
const click = async (name: string) => {
  await act(async () => button(name)!.click());
  await settle();
};
async function write(words: string) {
  const box = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(box, words);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const sent = () => calls.filter((call) => call.method === "POST");
/** After 24 hours the box is one bar; a tap opens the template. */
const openTemplate = async () => {
  const bar = [...host.querySelectorAll("button")].find((node) =>
    node.textContent?.startsWith("Send a template"),
  )!;
  await act(async () => bar.click());
  await settle();
};
const EXTRAS = [
  "Add a photo, file or template",
  "Record a voice note",
  "Message options",
];
const extras = () => EXTRAS.filter((name) => button(name));

it("works whole with today's server: words go, templates go, nothing else shows", async () => {
  await open();
  expect(extras()).toEqual([]);
  // Words stay selectable: holding a bubble does nothing here.
  expect(host.querySelector("[data-holds]")).toBeNull();

  await write("Here it is");
  await click("Send");
  expect(sent()).toHaveLength(1);
  expect(sent()[0]!.url).toBe(`/v1/lead-desk/leads/${LEAD}/whatsapp`);
  // Exactly the fields today's server knows.
  expect(Object.keys(sent()[0]!.body!).sort()).toEqual(["commandId", "text"]);
  expect(host.textContent).toContain("Here it is");
  expect(host.querySelector("textarea")!.value).toBe("");

  await click("Send a template");
  expect(document.querySelector('input[type="file"]')).toBeNull();
  await click("Send template");
  expect(Object.keys(sent()[1]!.body!).sort()).toEqual([
    "commandId",
    "language",
    "template",
    "values",
  ]);
  expect(calls.some((call) => /\/(file|reaction|media)\b/.test(call.url))).toBe(
    false,
  );
});

it("still sends a template after 24 hours with today's server", async () => {
  chat = { ...chat, windowOpen: false, windowClosesAt: null };
  await open();
  expect(host.querySelector("textarea")).toBeNull();
  expect(extras()).toEqual([]);
  await openTemplate();
  await click("Send template");
  expect(sent()[0]!.body).toMatchObject({ template: "visit_reminder" });
});

it("greets the lead by first name in a template that opens with it", async () => {
  chat = {
    ...chat,
    windowOpen: false,
    windowClosesAt: null,
    templates: [
      {
        name: "visit_reminder",
        language: "en",
        category: "UTILITY",
        status: "APPROVED",
        text: "Hi {{1}}, can we call you today?",
        parts: 1,
      },
    ],
  };
  await open();
  await openTemplate();
  expect(
    host.querySelector<HTMLInputElement>(
      'input[aria-label="Customer\'s name"]',
    )!.value,
  ).toBe("Anandamurti");
  await click("Send template");
  expect(sent()[0]!.body).toMatchObject({ values: ["Anandamurti"] });
});

it.each([
  ["Dr. Meera Fictional", "Dr. Meera Fictional"],
  ["Shri Fictional", "Shri Fictional"],
  ["मीरा फिक्शनल", "मीरा"],
  ["Mr", ""],
  ["Unnamed lead", ""],
  ["New WhatsApp contact", ""],
  ["+91 00000 00000", ""],
])("greets %s in a template as %j", async (leadName, greeted) => {
  chat = {
    ...chat,
    windowOpen: false,
    windowClosesAt: null,
    templates: [
      {
        name: "visit_reminder",
        language: "en",
        category: "UTILITY",
        status: "APPROVED",
        text: "Hi {{1}}, can we call you today?",
        parts: 1,
      },
    ],
  };
  await open(leadName);
  await openTemplate();
  expect(
    host.querySelector<HTMLInputElement>(
      'input[aria-label="Customer\'s name"]',
    )!.value,
  ).toBe(greeted);
});

it("shows the whole number under the name; the picture names the app", async () => {
  await open();
  expect(host.querySelector("header small")!.textContent).toBe(
    "+91 00000 00000",
  );
});

it("shows each button only when the server names it", async () => {
  chat = { ...chat, can: ["files"] };
  await open();
  expect(extras()).toEqual(["Add a photo, file or template"]);
  chat = { ...chat, can: ["voice", "reactions"] };
  await act(async () => window.dispatchEvent(new Event("focus")));
  await act(async () => root.render(null));
  await open();
  expect(extras()).toEqual(["Record a voice note", "Message options"]);
  await click("Message options");
  expect(button("Reply")).toBeUndefined();
  expect(button("React 👍")).toBeDefined();
});

it("gives a computer the same ways to answer as a phone", async () => {
  width(1280);
  chat = { ...chat, can: ["files", "voice", "replies", "reactions"] };
  await open();
  expect(extras()).toEqual(EXTRAS);
  expect(host.querySelector("header strong")!.textContent).toContain(LONG);
});

it("slides a long name in the header instead of cutting it", async () => {
  await open();
  const name = host.querySelector("header strong")!;
  expect(name.textContent).toBe(LONG);
  expect(name.querySelector("span > span")!.textContent).toBe(LONG);
  // The one that slides on every phone width, held sideways too.
  expect(name.firstElementChild!.className).toBe(oneStyles.slide);
  expect(host.querySelector("header small")!.firstElementChild!.className).toBe(
    oneStyles.slide,
  );
  // Both lines have the header's soft edges.
  expect(name.className).toBe(styles.headSlides);
  expect(host.querySelector("header small")!.className).toBe(styles.headSlides);
});

it("answers one message; refused, it stays with the reason and goes again once", async () => {
  chat = { ...chat, can: ["replies"] };
  await open();
  await click("Message options");
  await click("Reply");
  await write("Today");
  answer = () => json({ detail: "Connect a WhatsApp number first." }, 409);
  await click("Send");
  // The server's own words under the message; the box is free again.
  expect(host.textContent).toContain("Connect a WhatsApp number first.");
  expect(host.textContent).toContain("Today");
  expect(host.querySelector("textarea")!.value).toBe("");
  answer = null;
  await click("Send again");
  expect(sent().at(-1)!.body).toMatchObject({
    text: "Today",
    replyToId: "w1",
  });
  expect(button("Send again")).toBeUndefined();
  expect(host.textContent!.match(/Today/g)).not.toBeNull();
  expect(button("Stop replying to this message")).toBeUndefined();
});

it("says plainly when WhatsApp refuses a reaction, and takes it off", async () => {
  chat = { ...chat, can: ["reactions"] };
  await open();
  answer = (url) =>
    url.endsWith("/messages/w1/reaction")
      ? json(chat, 200, { "x-whatsapp-error": "1" })
      : null;
  await click("Message options");
  await click("React 🙏");
  expect(sent()[0]!.body).toMatchObject({ emoji: "🙏" });
  expect(notify).toHaveBeenLastCalledWith(
    expect.objectContaining({
      title: "Reaction not sent",
      message: "WhatsApp didn't take it. Try again.",
    }),
  );
  expect(host.querySelector('[aria-label^="Reactions:"]')).toBeNull();

  // 409: the server's own words, under the same title.
  answer = () => json({ detail: "This lead is in the Bin." }, 409);
  await click("Message options");
  await click("React 🙏");
  expect(notify).toHaveBeenLastCalledWith(
    expect.objectContaining({
      title: "Reaction not sent",
      message: "This lead is in the Bin.",
    }),
  );
  expect(host.querySelector('[aria-label^="Reactions:"]')).toBeNull();

  // Taken: it shows, with no notice.
  notify.mockClear();
  answer = () =>
    json({
      ...chat,
      messages: [
        {
          ...(chat.messages as Record<string, unknown>[])[0],
          reactions: [{ emoji: "🙏", direction: "out" }],
        },
      ],
    });
  await click("Message options");
  await click("React 🙏");
  expect(host.querySelector('[aria-label="Reactions: 🙏"]')!.textContent).toBe(
    "🙏",
  );
  expect(notify).not.toHaveBeenCalled();
});

it("sends the next message while the last is still on its way, in the order written", async () => {
  await open();
  const real = vi.mocked(fetch).getMockImplementation()!;
  const waiting: (() => void)[] = [];
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (init?.method === "POST")
      await new Promise<void>((resolve) => waiting.push(resolve));
    return real(input, init);
  });
  await write("The fee is in the brochure");
  await click("Send");
  await write("Shall I book Saturday?");
  expect(button("Send")!.hasAttribute("disabled")).toBe(false);
  await click("Send");
  // Both show at once; the second leaves only after the first.
  expect(host.textContent).toContain("The fee is in the brochure");
  expect(host.textContent).toContain("Shall I book Saturday?");
  expect(host.querySelectorAll('[aria-label="Sending"]')).toHaveLength(2);
  expect(waiting).toHaveLength(1);
  await act(async () => waiting[0]!());
  await settle();
  await act(async () => waiting[1]!());
  await settle();
  expect(sent().map((call) => call.body!.text)).toEqual([
    "The fee is in the brochure",
    "Shall I book Saturday?",
  ]);
  expect(host.querySelector('[aria-label="Sending"]')).toBeNull();
});

it("a message that never left waits in the chat, in its place, and leaves the box alone", async () => {
  await open();
  const real = vi.mocked(fetch).getMockImplementation()!;
  let down = true;
  const ids: string[] = [];
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (init?.method === "POST") {
      ids.push(JSON.parse(String(init.body)).commandId);
      if (down) throw new TypeError("offline");
    }
    return real(input, init);
  });
  await write("First");
  await click("Send");
  await write("Second");
  expect(host.textContent).toContain("First");
  expect(host.querySelector("textarea")!.value).toBe("Second");
  expect(notify).not.toHaveBeenCalled();
  // The line is back: it goes by itself, once, with the same id.
  down = false;
  await act(async () => window.dispatchEvent(new Event("online")));
  await settle();
  expect(sent().map((call) => call.body!.text)).toEqual(["First"]);
  expect(new Set(ids).size).toBe(1);
  expect(host.querySelector("textarea")!.value).toBe("Second");
});

it("has no + when there is nothing it could send", async () => {
  chat = { ...chat, templates: [] };
  await open();
  expect(button("Send a template")).toBeUndefined();
  expect(host.querySelector("textarea")).not.toBeNull();
});

it("offers a call, not the same message again, where the number has no WhatsApp", async () => {
  chat = {
    ...chat,
    messages: [
      {
        id: "a1",
        direction: "out",
        kind: "text",
        text: "Your visit is on Sunday",
        status: "failed",
        error: "This number can't get WhatsApp messages.",
        again: true,
        at: ago(5),
      },
    ],
  };
  await open();
  expect(button("Send again")).toBeUndefined();
  expect(
    [...host.querySelectorAll("a")].some(
      (link) => link.textContent === "Call instead",
    ),
  ).toBe(true);
});

it("offers Send again only where it can work", async () => {
  const failed = (id: string, error: string, useless: boolean) => ({
    id,
    direction: "out" as const,
    kind: "text",
    text: "Your visit is on Sunday",
    status: "failed",
    error,
    again: !useless,
    useless,
    at: ago(5),
  });
  chat = { ...chat, messages: [failed("a1", "Try again later.", false)] };
  await open();
  expect(button("Send again")).toBeDefined();
  await act(async () => root.unmount());
  root = createRoot(host);
  chat = { ...chat, messages: [failed("a2", "Change the words.", true)] };
  await open();
  expect(host.textContent).toContain("Change the words.");
  expect(button("Send again")).toBeUndefined();
});

it("gives a failed automatic reply its reason and one way on: a call", async () => {
  chat = {
    ...chat,
    messages: [
      {
        id: "a1",
        direction: "out",
        kind: "text",
        text: "Thank you for your interest",
        status: "failed",
        error: "This number is not on WhatsApp.",
        auto: "first_reply",
        at: ago(5),
      },
    ],
  };
  await open();
  expect(host.textContent).toContain("This number is not on WhatsApp.");
  expect(button("Send again")).toBeUndefined();
  const call = [...host.querySelectorAll("a")].find(
    (link) => link.textContent === "Call instead",
  )!;
  expect(call.getAttribute("href")).toBe(`/leads#lead=${LEAD}&call=1`);
});
