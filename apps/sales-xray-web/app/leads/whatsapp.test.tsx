import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SlaPanel } from "./sla-panel";
import {
  filled,
  inTimeShare,
  windowLine,
  type WaConversation,
} from "./whatsapp-client";
import { WhatsAppInbox } from "./whatsapp-inbox";
import { WhatsAppSettings } from "./whatsapp-settings";
import { WhatsAppThread } from "./whatsapp-thread";

vi.mock("next/navigation", () => ({
  useSearchParams: () =>
    new URLSearchParams("tab=integrations&whatsapp=connected"),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date("2027-01-15T10:00:00Z");
const TEMPLATE = {
  name: "welcome_lead",
  language: "en",
  category: "UTILITY",
  status: "APPROVED",
  text: "Hi {{1}}, thanks for your enquiry.",
  parts: 1,
};
const NUMBER = {
  id: "n1",
  displayNumber: "+91 80000 00000",
  verifiedName: "Fictional Homes",
  quality: "GREEN",
  autoReplies: {
    firstReply: {
      on: false,
      template: null,
      language: null,
      consentQuestion: null,
    },
    outOfHours: { on: false, text: null },
  },
};
const chat = (extra: Partial<WaConversation> = {}): WaConversation => ({
  configured: true,
  connected: true,
  numbers: [NUMBER],
  messages: [
    {
      id: "m1",
      direction: "in",
      kind: "text",
      text: "Is the 3 BHK available?",
      status: "received",
      at: NOW.toISOString(),
    },
  ],
  windowOpen: true,
  windowClosesAt: new Date(NOW.getTime() + 3 * 3600_000).toISOString(),
  optedIn: true,
  optInHow: "They messaged you on WhatsApp",
  templates: [TEMPLATE],
  ...extra,
});

let root: Root;
let host: HTMLDivElement;
let calls: { url: string; method: string; body?: Record<string, unknown> }[];
let current: WaConversation;
let late: {
  leadId: string;
  leadName: string;
  seller: string;
  minutesLate: number;
}[];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  calls = [];
  current = chat();
  late = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (url.endsWith("/leads/l1/whatsapp") && method === "GET")
        return json(current);
      if (url.endsWith("/leads/l1/whatsapp") && method === "POST") {
        current = chat({
          messages: [
            ...current.messages,
            {
              id: "m2",
              direction: "out",
              kind: body.template ? "template" : "text",
              text: body.text ?? filled(TEMPLATE.text, body.values),
              status: "sent",
              at: NOW.toISOString(),
              by: "Asha",
            },
          ],
        });
        return json(current);
      }
      if (url.endsWith("/opt-in"))
        return json(
          (current = chat({
            windowOpen: false,
            optedIn: true,
            optInHow: body.how,
          })),
        );
      if (url.endsWith("/whatsapp/status"))
        return json({
          configured: true,
          numbers: [NUMBER],
          templates: [TEMPLATE],
        });
      if (url.endsWith("/whatsapp/inbox"))
        return json([
          {
            leadId: "l1",
            leadName: "Asha Patil",
            lastText: "Hello?",
            lastAt: NOW.toISOString(),
            waiting: true,
            windowOpen: true,
          },
        ]);
      if (url.endsWith("/reports/sla"))
        return json({
          settings: {
            on: false,
            minutes: 15,
            alertManagers: false,
            targets: [5, 10, 15, 30, 60, 120],
          },
          start: "2027-01-09",
          end: "2027-01-15",
          sellers: [
            {
              personId: "p1",
              name: "Asha",
              leads: 4,
              inTime: 3,
              breached: 1,
              waiting: 0,
              medianMinutes: 4,
            },
          ],
          late,
        });
      if (url.endsWith("/sla") && method === "PUT")
        return json({ ...body, targets: [5, 10, 15, 30, 60, 120] });
      return json({}, 404);
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const button = (words: string) =>
  [...host.querySelectorAll("button")].find((item) =>
    item.textContent?.includes(words),
  ) as HTMLButtonElement;
const type = async (
  field: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) => {
  const proto =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  await act(async () => {
    setter?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const pick = async (picker: HTMLButtonElement, key: string) => {
  await act(async () => picker.click());
  await act(async () =>
    (
      picker.parentElement?.querySelector(
        `[role="option"][data-key="${key}"]`,
      ) as HTMLElement
    ).click(),
  );
};

it("says how long free replies last, fills templates, and shows the share in time", () => {
  expect(windowLine(chat(), NOW)).toBe(
    "You can reply freely for 3 more hours.",
  );
  expect(
    windowLine(
      chat({
        windowClosesAt: new Date(NOW.getTime() + 20 * 60000).toISOString(),
      }),
      NOW,
    ),
  ).toBe("You can reply freely for 20 more min.");
  expect(
    windowLine(chat({ windowOpen: false, windowClosesAt: null }), NOW),
  ).toBe("Send a template: you can write freely once they answer.");
  // Only our own message so far (a form lead's first reply): no "last message".
  const ours = chat().messages.map((message) => ({
    ...message,
    direction: "out" as const,
  }));
  expect(
    windowLine(
      chat({ windowOpen: false, windowClosesAt: null, messages: ours }),
      NOW,
    ),
  ).toBe("They haven't written yet: start with a template.");
  expect(filled("Hi {{1}}, see you {{2}}", ["Asha"])).toBe(
    "Hi Asha, see you {{2}}",
  );
  expect(
    inTimeShare({ name: "A", leads: 4, inTime: 3, breached: 1, waiting: 0 }),
  ).toBe("75%");
  expect(
    inTimeShare({ name: "A", leads: 1, inTime: 0, breached: 0, waiting: 1 }),
  ).toBe("–");
});

it("replies inside the 24-hour window", async () => {
  await act(async () => root.render(<WhatsAppThread leadId="l1" canSend />));
  expect(host.textContent).toContain("Is the 3 BHK available?");
  expect(host.textContent).toContain("Agreed · They messaged you on WhatsApp");
  await type(
    host.querySelector("textarea") as HTMLTextAreaElement,
    "Yes, it is!",
  );
  await act(async () => button("Send").click());
  const sent = calls.find((call) => call.method === "POST");
  expect(sent?.body).toMatchObject({ text: "Yes, it is!" });
  expect(host.textContent).toContain("Yes, it is!");
  expect(host.textContent).toContain("Sent");
});

it("after 24 hours offers a template with their name in it, never the welcome", async () => {
  current = chat({
    windowOpen: false,
    windowClosesAt: null,
    templates: [
      TEMPLATE,
      {
        ...TEMPLATE,
        name: "visit_day",
        text: "Hi {{1}}, your visit is on {{2}}.",
        parts: 2,
      },
    ],
  });
  await act(async () =>
    root.render(<WhatsAppThread leadId="l1" name="Asha Patil" canSend />),
  );
  expect(host.querySelector("textarea")).toBeNull();
  expect(host.textContent).toContain("Visit day");
  expect(host.textContent).not.toContain("Welcome lead");
  const send = host.querySelector<HTMLButtonElement>(
    '[aria-label="Send template"]',
  )!;
  await act(async () => send.click());
  // An open part never goes out.
  expect(calls.some((call) => call.method === "POST")).toBe(false);
  await type(
    host.querySelector('input[aria-label="Date"]') as HTMLInputElement,
    "Sunday",
  );
  await act(async () => send.click());
  const sent = calls.find((call) => call.method === "POST");
  expect(sent?.body).toMatchObject({
    template: "visit_day",
    language: "en",
    values: ["Asha", "Sunday"],
  });
});

it("says what to do when WhatsApp held the last one back, once", async () => {
  current = chat({
    windowOpen: false,
    windowClosesAt: null,
    templates: [],
    way: {
      key: "write_first",
      messageId: "m1",
      link: "https://wa.me/910000000000?text=Hi",
      text: "Hi",
      againAt: null,
    },
  });
  await act(async () =>
    root.render(<WhatsAppThread leadId="l1" name="Asha Patil" canSend />),
  );
  expect(host.textContent?.split("held this one back")).toHaveLength(2);
  expect(host.textContent).toContain("Let them write first");
  expect(host.querySelector('[aria-label="Send template"]')).toBeNull();
});
it("sends a message once when the answer got lost and it is tapped again", async () => {
  const closed = () =>
    chat({
      windowOpen: false,
      windowClosesAt: null,
      templates: [
        { ...TEMPLATE, name: "follow_up", text: "Hi {{1}}, any questions?" },
      ],
    });
  current = closed();
  const answers = globalThis.fetch;
  let lost = 1;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST" && lost-- > 0) {
        await answers(input, init);
        current = closed();
        throw new TypeError("Failed to fetch");
      }
      return answers(input, init);
    }),
  );
  await act(async () =>
    root.render(<WhatsAppThread leadId="l1" name="Asha Patil" canSend />),
  );
  const send = () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Send template"]')!;
  await act(async () => send().click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "nobody gets it twice",
  );
  await act(async () => send().click());
  const ids = calls
    .filter((call) => call.method === "POST")
    .map((call) => call.body?.commandId);
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe(ids[1]);
});

it("sends the same words again under the same id when the answer was lost", async () => {
  await act(async () => root.render(<WhatsAppThread leadId="l1" canSend />));
  const real = globalThis.fetch;
  let lost = true;
  const ids: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        ids.push(JSON.parse(String(init.body)).commandId);
        if (lost) throw new TypeError("offline");
      }
      return real(input, init);
    }),
  );
  await type(host.querySelector("textarea")!, "Yes, it is!");
  await act(async () => button("Send").click());
  expect(host.querySelector("textarea")!.value).toBe("Yes, it is!");
  lost = false;
  await act(async () => button("Send").click());
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe(ids[1]);
});

it("asks for the person's yes before the first message", async () => {
  current = chat({
    windowOpen: false,
    windowClosesAt: null,
    optedIn: false,
    optInHow: null,
    messages: [],
    noAt: "2026-12-27T10:00:00.123456Z",
  });
  await act(async () => root.render(<WhatsAppThread leadId="l1" canSend />));
  expect(host.textContent).toContain("Not agreed yet");
  await act(async () => button("Yes").click());
  await type(
    host.querySelector(
      'input[aria-label="How they agreed"]',
    ) as HTMLInputElement,
    "Said yes on the call",
  );
  await act(async () => button("Save").click());
  expect(
    calls.find((call) => call.url.endsWith("/opt-in"))?.body,
  ).toMatchObject({
    agreed: true,
    how: "Said yes on the call",
    noAt: "2026-12-27T10:00:00.123456Z",
  });
  expect(host.textContent).toContain("Agreed · Said yes on the call");
});

it("says that they asked to stop, and takes no reply then", async () => {
  current = chat({ optedIn: false, optInHow: "They wrote STOP on WhatsApp" });
  await act(async () => root.render(<WhatsAppThread leadId="l1" canSend />));
  expect(host.textContent).toContain("Asked to stop");
  expect(host.querySelector("textarea")).toBeNull();
  await act(async () => button("They said yes again").click());
  expect(calls.some((call) => call.method === "POST")).toBe(false);
  expect(host.textContent).toContain("Open in Chats");
});

it("offers no new yes where only their own message can change the stop", async () => {
  current = chat({
    optedIn: false,
    optInHow: "They wrote STOP on WhatsApp",
    stopFinal: true,
  });
  await act(async () => root.render(<WhatsAppThread leadId="l1" canSend />));
  expect(host.textContent).toContain("Only their own message can change that.");
  expect(host.textContent).not.toContain("They said yes again");
});

it("keeps the words typed for a lead when its page is closed", async () => {
  await act(async () => root.render(<WhatsAppThread leadId="l1" canSend />));
  const field = () => host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(field(), "The flat is free from June");
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => root.render(null));
  await act(async () => root.render(<WhatsAppThread leadId="l1" canSend />));
  expect(field().value).toBe("The flat is free from June");
  await act(async () => button("Send").click());
  expect(field().value).toBe("");
  // Sent, so Chats finds no words waiting for this lead either.
  expect(JSON.stringify({ ...localStorage })).not.toContain("free from June");
});

it("shows nothing on a lead while no WhatsApp number is connected", async () => {
  current = chat({ connected: false, numbers: [] });
  await act(async () => root.render(<WhatsAppThread leadId="l1" canSend />));
  expect(host.textContent).toBe("");
});

it("connects WhatsApp from Settings and lists the number's templates", async () => {
  await act(async () => root.render(<WhatsAppSettings />));
  expect(host.textContent).toContain("WhatsApp is connected.");
  expect(host.textContent).toContain("Fictional Homes");
  expect(host.textContent).toContain(
    "Meta bills your business for its messages",
  );
  const link = host.querySelector("a") as HTMLAnchorElement;
  expect(link.getAttribute("href")).toBe("/v1/lead-desk/whatsapp/start");
  expect(link.textContent).toBe("Add a number");
  expect(host.textContent).toContain("welcome_lead");
  expect(host.textContent).toContain("approved");
});

it("puts conversations waiting for a reply on the desk", async () => {
  const opened: string[] = [];
  await act(async () =>
    root.render(<WhatsAppInbox onOpen={(id) => opened.push(id)} />),
  );
  expect(host.textContent).toContain("1 waiting for a reply");
  await act(async () => button("Asha Patil").click());
  expect(opened).toEqual(["l1"]);
});

it("sets the first-response target and shows each seller's week", async () => {
  await act(async () => root.render(<SlaPanel />));
  expect(host.textContent).toContain("75%");
  expect(host.textContent).toContain("4 min");
  const on = host.querySelector('input[type="checkbox"]') as HTMLInputElement;
  await act(async () => on.click());
  await pick(
    host.querySelector('button[aria-haspopup="listbox"]') as HTMLButtonElement,
    "5",
  );
  await act(async () => button("Save").click());
  expect(calls.find((call) => call.method === "PUT")?.body).toEqual({
    on: true,
    minutes: 5,
    alertManagers: false,
  });
  expect(host.textContent).toContain("Target saved: 5 minutes.");
});

it("shows managers who is waiting past the target now and opens that lead", async () => {
  late = [
    { leadId: "l9", leadName: "Kiran Rao", seller: "Asha", minutesLate: 12 },
  ];
  const opened: string[] = [];
  await act(async () =>
    root.render(<SlaPanel onOpen={(leadId) => opened.push(leadId)} />),
  );
  expect(host.textContent).toContain("Waiting past the target now: 1 lead");
  expect(host.textContent).toContain("12 min late");
  await act(async () => button("Kiran Rao").click());
  expect(opened).toEqual(["l9"]);
});

it("greets every new lead only once the manager confirms people agreed to WhatsApp", async () => {
  await act(async () => root.render(<WhatsAppSettings />));
  const greet = Array.from(
    host.querySelectorAll<HTMLInputElement>('input[role="switch"]'),
  ).find((input) =>
    input.closest("label")?.textContent?.includes("Greet new leads at once"),
  ) as HTMLInputElement;
  await act(async () => greet.click());
  expect(host.textContent).toContain("The WhatsApp question on your form");
  await pick(
    host.querySelector(
      'button[aria-haspopup="listbox"][data-value="form_yes"]',
    ) as HTMLButtonElement,
    "every_lead",
  );
  expect(host.textContent).not.toContain("The WhatsApp question on your form");
  expect(host.textContent).toContain(
    "People who reach us agreed to hear from us on WhatsApp",
  );
  expect(host.textContent).toContain("Never file imports.");
});
