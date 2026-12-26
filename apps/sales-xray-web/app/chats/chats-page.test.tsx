import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { WorkspaceAccessValue } from "../workspace-access";
import { ChatsRoute } from "./chats-page";
import { lookBack, resetChatsStore } from "./chats-store";
import { resetOutbox } from "./outbox";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), back: vi.fn() }),
}));
const mocks = vi.hoisted(() => ({
  access: null as WorkspaceAccessValue | null,
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => mocks.access,
}));
vi.mock("../acquisition-shell", () => ({
  AcquisitionShell: ({
    children,
    pageName,
  }: {
    children: ReactNode;
    pageName?: string;
  }) => <main data-page={pageName}>{children}</main>,
}));

const LEAD = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ACCOUNT = "33333333-3333-4333-8333-333333333333";
// A fixed midday, so a message minutes old is always "Today" (a run just
// after midnight read it as yesterday).
const now = new Date(2026, 9, 27, 12, 0);
const minutesAgo = (minutes: number) =>
  new Date(now.getTime() - minutes * 60000).toISOString();

let root: Root;
let host: HTMLDivElement;
let calls: { url: string; method: string; body?: Record<string, unknown> }[];
let messages: Record<string, unknown>[];
/** What the list counted as new in the first chat. */
let counted: number | null;

const json = (body: unknown, code = 200) =>
  new Response(JSON.stringify(body), {
    status: code,
    headers: { "content-type": "application/json" },
  });

const conversation = () => ({
  configured: true,
  connected: true,
  threads: [
    {
      accountId: ACCOUNT,
      channel: "messenger",
      place: "Messenger · Fictional Homes",
      messages,
      windowOpen: true,
      windowClosesAt: new Date(now.getTime() + 5 * 3600_000).toISOString(),
      humanAgent: false,
    },
  ],
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now });
  resetChatsStore();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.history.replaceState(null, "", "/chats");
  mocks.access = {
    status: "ready",
    authenticated: true,
    context: {
      personId: "p-me",
      sessionId: "s1",
      tenantId: "t1",
    },
    workspaces: [],
  } as unknown as WorkspaceAccessValue;
  calls = [];
  counted = null;
  messages = [
    {
      id: "m1",
      direction: "in",
      kind: "text",
      text: "Is the 2BHK still free?",
      status: "received",
      at: minutesAgo(6),
    },
    {
      id: "m2",
      direction: "out",
      kind: "text",
      text: "Yes, it is.",
      status: "read",
      at: minutesAgo(5),
      by: "Neha",
    },
    {
      id: "m3",
      direction: "in",
      kind: "image",
      text: null,
      status: "received",
      at: minutesAgo(4),
    },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (url.endsWith("/v1/lead-desk/me"))
        return json({
          person_id: "p-me",
          name: "Neha",
          role: "member",
          can_manage: false,
        });
      if (url.endsWith("/sla"))
        return json({
          on: true,
          minutes: 10,
          alertManagers: false,
          targets: [],
        });
      if (url.endsWith("/social/inbox"))
        return json([
          {
            leadId: LEAD,
            leadName: "Asha Rao",
            channel: "messenger",
            lastText: null,
            lastAt: minutesAgo(4),
            unread: counted,
            waiting: true,
            windowOpen: true,
          },
          {
            leadId: OTHER,
            leadName: "Ravi Iyer",
            channel: "instagram",
            lastText: "Thanks!",
            lastAt: minutesAgo(90),
            waiting: false,
            windowOpen: true,
          },
        ]);
      if (url.endsWith("/whatsapp/inbox"))
        return json({ detail: "WhatsApp isn't set up." }, 409);
      if (url.endsWith(`/leads/${LEAD}/social`) && method === "POST") {
        messages = [
          ...messages,
          {
            id: "m4",
            direction: "out",
            kind: "text",
            text: body?.text,
            status: "sent",
            at: new Date().toISOString(),
            by: "Neha",
          },
        ];
        return json(conversation());
      }
      if (url.endsWith(`/leads/${LEAD}/social`)) return json(conversation());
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
  vi.useRealTimers();
});

const settle = async () => {
  for (let index = 0; index < 6; index += 1)
    await act(async () => {
      await Promise.resolve();
    });
};

it("lists the newest chat first with its channel, unread dot and reply clock", async () => {
  await act(async () => root.render(<ChatsRoute />));
  await settle();
  const rows = [
    ...host.querySelectorAll<HTMLButtonElement>(
      "ul[aria-label='Chats'] button[data-row-key]",
    ),
  ];
  expect(rows.map((row) => row.querySelector("strong")?.textContent)).toEqual([
    "Asha Rao",
    "Ravi Iyer",
  ]);
  expect(rows[0].hasAttribute("data-unread")).toBe(true);
  expect(rows[0].textContent).toContain("A photo, file or sticker");
  expect(rows[0].textContent).toContain("Unread");
  expect(rows[1].hasAttribute("data-unread")).toBe(false);
  // A seller sees their own chats only: no Mine / Unassigned switch.
  expect(
    [...host.querySelectorAll('button[aria-haspopup="listbox"]')].some(
      (picker) => picker.textContent?.startsWith("Whose chats"),
    ),
  ).toBe(false);
  expect(host.querySelector("main")?.dataset.page).toBe("Chats (1)");
});

it("opens a chat with day lines, bubbles and ticks, and sends a reply", async () => {
  await act(async () => root.render(<ChatsRoute />));
  await settle();
  const first = host.querySelector<HTMLButtonElement>(
    "ul[aria-label='Chats'] button",
  )!;
  await act(async () => first.click());
  await settle();
  expect(window.location.hash).toBe(`#chat=messenger:${LEAD}`);
  const chat = host.querySelector("section[aria-label='Chat with Asha Rao']")!;
  expect(chat).not.toBeNull();
  expect(chat.textContent).toContain("Today");
  expect(chat.textContent).toContain("Is the 2BHK still free?");
  expect(chat.querySelector("[aria-label='Read']")).not.toBeNull();
  expect(chat.textContent).toContain("Messenger · Fictional Homes");
  // Opening it clears its dot.
  expect(first.hasAttribute("data-unread")).toBe(false);

  const box = chat.querySelector<HTMLTextAreaElement>("textarea")!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!;
    setter.call(box, "We can visit on Saturday.");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    chat.querySelector<HTMLButtonElement>("button[aria-label='Send']")!.click(),
  );
  await settle();
  const sent = calls.find(
    (call) =>
      call.method === "POST" && call.url.endsWith(`/leads/${LEAD}/social`),
  );
  expect(sent?.body).toMatchObject({
    channel: "messenger",
    accountId: ACCOUNT,
    text: "We can visit on Saturday.",
    humanAgent: false,
  });
  expect(chat.textContent).toContain("We can visit on Saturday.");
  expect(box.value).toBe("");
});

it("says when there are no older chats, and when they didn't load", async () => {
  await act(async () => root.render(<ChatsRoute />));
  await settle();
  const button = () =>
    host.querySelector<HTMLButtonElement>(
      '[data-sx-feature="chats_list_older"]',
    );
  const press = async () => {
    await act(async () => button()!.click());
    await settle();
    await settle();
  };
  const answers = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async () => json({}, 503));
  await press();
  expect(host.textContent).toContain("Older chats didn't load");
  expect(button()?.textContent).toBe("Try again");

  vi.mocked(fetch).mockImplementation(answers);
  await press();
  // Both steps back, 90 days and a year, in the one press.
  expect(calls.map((call) => call.url)).toEqual(
    expect.arrayContaining([
      expect.stringContaining("days=90"),
      expect.stringContaining("days=365"),
    ]),
  );
  expect(host.textContent).toContain("No older chats in the last year");
  expect(host.textContent).not.toContain("didn't load");
  expect(button()).toBeNull();
});

it("looks further back until a chat that shows, not one that doesn't", async () => {
  const answers = vi.mocked(fetch).getMockImplementation()!;
  let more = 0;
  vi.mocked(fetch).mockImplementation(async (...asked) => {
    const answer = await answers(...asked);
    if (!String(asked[0]).endsWith("/social/inbox")) return answer;
    const rows = (await answer.json()) as Record<string, unknown>[];
    more += 1;
    return json([
      ...rows,
      ...Array.from({ length: more }, (_, at) => ({
        ...rows[0],
        leadId: `older-${at}`,
      })),
    ]);
  });
  // Each step brings one more chat, and none of them is on screen.
  expect(await lookBack(() => 0)).toBe("none");
  resetChatsStore();
  expect(await lookBack()).toBe("more");
});

it("opens the chat a link asks for behind an older one, and Back shows the list", async () => {
  window.history.replaceState(
    null,
    "",
    `/chats#chat=whatsapp:${OTHER}#chat=messenger:${LEAD}`,
  );
  await act(async () => root.render(<ChatsRoute />));
  await settle();
  expect(
    host.querySelector("section[aria-label='Chat with Asha Rao']"),
  ).not.toBeNull();
  // The address is put right, so the next tap compares the right thing.
  expect(window.location.hash).toBe(`#chat=messenger:${LEAD}`);
  // The router can write both again: the chat stays the one that was asked for.
  await act(async () => {
    window.history.replaceState(
      window.history.state,
      "",
      `/chats#chat=whatsapp:${OTHER}#chat=messenger:${LEAD}`,
    );
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await settle();
  expect(
    host.querySelector("section[aria-label='Chat with Asha Rao']"),
  ).not.toBeNull();
  const back = vi
    .spyOn(window.history, "back")
    .mockImplementation(() => undefined);
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        "[data-sx-feature='chats_thread_back_to_chats']",
      )!
      .click(),
  );
  expect(back).toHaveBeenCalledOnce();
  back.mockRestore();
});

it("says plainly why a closed chat can't be answered", async () => {
  window.history.replaceState(null, "", `/chats#chat=messenger:${LEAD}`);
  const closed = conversation();
  closed.threads[0].windowOpen = false;
  const original = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith(`/leads/${LEAD}/social`)
        ? json(closed)
        : original(input, init),
    ),
  );
  await act(async () => root.render(<ChatsRoute />));
  await settle();
  const chat = host.querySelector("section[aria-label^='Chat']")!;
  expect(chat.textContent).toContain("You can answer when they write again.");
  expect(chat.querySelector("textarea")).toBeNull();
});

it.each([true, false])(
  "opens a Team & partners chat (reply window open: %s)",
  async (windowOpen) => {
    const waId = "919010000022";
    const key = `whatsapp:${ACCOUNT}:ab00112233445566`;
    const chatPath = `/v1/lead-desk/whatsapp/chats/${ACCOUNT}/${waId}`;
    const original = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/v1/lead-desk/chats"))
          return json({
            threads: [
              {
                key,
                waId,
                channel: "whatsapp",
                leadId: null,
                leadName: "Office partner",
                accountId: ACCOUNT,
                lastAt: minutesAgo(4),
                lastText: "Are you open?",
                waiting: true,
                windowOpen,
                unread: null,
              },
            ],
          });
        if (url !== chatPath) return original(input, init);
        const method = init?.method ?? "GET";
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ url, method, body });
        return json({
          configured: true,
          connected: true,
          numbers: [{ id: ACCOUNT, displayNumber: "+91 80000 00000" }],
          messages: [
            {
              id: "old",
              direction: "out",
              kind: "text",
              text: "We are open tomorrow.",
              status: "read",
              at: minutesAgo(1500),
            },
            {
              id: "latest",
              direction: "in",
              kind: "text",
              text: "Are you open?",
              status: "received",
              at: minutesAgo(4),
            },
            ...(method === "POST"
              ? [
                  {
                    id: "reply",
                    direction: "out",
                    kind: "text",
                    text: body.text,
                    status: "sent",
                    at: minutesAgo(0),
                    by: "Neha",
                  },
                ]
              : []),
          ],
          windowOpen,
          optedIn: false,
          templates: [],
        });
      }),
    );

    await act(async () => root.render(<ChatsRoute />));
    await settle();
    const row = host.querySelector<HTMLButtonElement>(
      "ul[aria-label='Chats'] button",
    )!;
    expect(row.disabled).toBe(false);
    expect(row.textContent).toContain("Team & partners");
    expect(row.textContent).not.toContain("Lead removed");
    await act(async () => row.click());
    await settle();
    expect(window.location.hash).toBe(`#chat=${key}`);
    const chat = host.querySelector(
      "section[aria-label='Chat with Office partner']",
    )!;
    expect(chat.textContent).toContain("Team & partners");
    expect(chat.textContent).toContain("We are open tomorrow.");
    expect(chat.textContent).toContain("Are you open?");
    expect(chat.querySelector("header button[aria-pressed]")).toBeNull();
    // Only who may change the Not leads list is offered a way out.
    expect(
      chat.querySelector('[data-sx-feature="chats_thread_menu"]'),
    ).toBeNull();

    const box = chat.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Write a reply"]',
    );
    if (!windowOpen) {
      expect(box).toBeNull();
      expect(chat.textContent).toContain(
        "You can answer when they write again.",
      );
      return;
    }
    expect(box).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!;
      setter.call(box, "Yes, until six.");
      box!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      chat
        .querySelector<HTMLButtonElement>('button[aria-label="Send"]')!
        .click(),
    );
    await settle();
    expect(
      calls.find((call) => call.url === chatPath && call.method === "POST")
        ?.body,
    ).toMatchObject({ commandId: expect.any(String), text: "Yes, until six." });
    expect(chat.textContent).toContain("Yes, until six.");
    expect(box?.value).toBe("");
  },
);

it("counts what came after the list was read as new too", async () => {
  counted = 1;
  messages = [
    ...messages,
    {
      id: "m4",
      direction: "in",
      kind: "text",
      text: "And a lift?",
      status: "received",
      at: minutesAgo(1),
    },
  ];
  window.history.replaceState(null, "", `/chats#chat=messenger:${LEAD}`);
  await act(async () => root.render(<ChatsRoute />));
  await settle();
  expect(host.textContent).toContain("2 new messages");
});
