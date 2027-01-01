import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { Composer } from "./chat-composer";
import type { ChatDetail, ChatMessage } from "./chats-client";
import { resetHere } from "./here";
import { asMessage, outgoing, resetOutbox } from "./outbox";
import { whyNot, written, type Thing } from "./things-client";

const LEAD = "11111111-1111-4111-8111-111111111111";
const ACCOUNT = "33333333-3333-4333-8333-333333333333";

const thing = (more: Partial<Thing> & Pick<Thing, "id" | "kind">): Thing => ({
  name: more.id,
  words: "",
  state: "ready",
  mark: `mark-${more.id}`,
  ...more,
});
const PRICES = thing({
  id: "price_list",
  kind: "file",
  name: "Price list",
  words: "Here is our price list.",
  file: { id: "f1", kind: "document", filename: "prices.pdf", size: 420000 },
});
const PLACE = thing({
  id: "place",
  kind: "place",
  name: "Our location",
  fixed: "12 Fictional Road\nhttps://maps.example/x",
  place: {
    latitude: 18.5,
    longitude: 73.8,
    name: "Fictional Homes",
    address: "12 Fictional Road",
    link: "https://maps.example/x",
  },
});
const SITE = thing({
  id: "website",
  kind: "link",
  name: "Website",
  words: "Our website:",
  link: "https://homes.example",
  fixed: "https://homes.example",
});
const PAY = thing({
  id: "pay",
  kind: "text",
  name: "How to pay",
  text: "Pay at the office.",
  fixed: "Pay at the office.",
  personOnly: true,
});
const LOANS = thing({
  id: "ask_111111111111",
  kind: "text",
  name: "Do you help with a home loan?",
  text: "Yes, we do.",
  fixed: "Yes, we do.",
  question: true,
});
const LAMP = {
  product_id: "a".repeat(12),
  name: "Fictional Lamp",
  prices: [
    { from: 1, price: 200 },
    { from: 100, price: 150 },
  ],
  versions: [],
  stock: null,
  left: null,
  resting: false,
  out: false,
  picture: null,
  link: "",
  code: "",
  group: "",
  words: "",
  usual: false,
  mark: "1",
  asked: 0,
  won: 0,
  money: 0,
};
const BROCHURE = thing({ id: "brochure", kind: "file", state: "missing" });

let root: Root;
let host: HTMLDivElement;
let posts: Record<string, unknown>[];
let links: Record<string, unknown>[];
let drafts: Record<string, unknown>[];
let shelf: Record<string, unknown> | number;
let ai: Record<string, unknown> | null;
let refuse: string | null;
let line: boolean;
let sales: Record<string, unknown> | null;

const message = (more: Partial<ChatMessage>): ChatMessage => ({
  id: "m1",
  direction: "in",
  kind: "text",
  text: "Hello",
  status: "received",
  at: new Date().toISOString(),
  ...more,
});
const talk = (can: string[]) => ({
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

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  posts = [];
  links = [];
  drafts = [];
  ai = null;
  refuse = null;
  line = true;
  sales = null;
  shelf = {
    things: [PRICES, BROCHURE, PLACE, SITE, PAY],
    questions: [LOANS],
    unanswered: [],
    canManage: false,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit = {}) => {
      const url = String(input);
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        });
      if (!line) throw new TypeError("Failed to fetch");
      if (url.endsWith("/whatsapp/things"))
        return typeof shelf === "number"
          ? json({ detail: "No" }, shelf)
          : json(shelf);
      if (sales && url.endsWith(`/leads/${LEAD}`)) return json({ sales });
      if (sales && url.endsWith("/lead-desk/products"))
        return json({
          products: [LAMP],
          can_change: false,
          days: 90,
          price_list: [],
          most: 300,
        });
      if (url.includes("/razorpay/leads/")) {
        links.push(JSON.parse(String(init.body)));
        return json({
          link_id: "plink_x",
          url: "https://pay.example/x",
          message: "Fictional Lamp\nhttps://pay.example/x",
          sales,
        });
      }
      if (url.endsWith("/ai-draft")) {
        drafts.push(JSON.parse(String(init.body)));
        return json({
          replyId: "r1",
          status: "drafted",
          handoff: false,
          words: "",
          draft: "You can see it here.",
          offer: {
            messageId: "m1",
            text: "You can see it here.",
            byAi: true,
            thing: SITE,
            buttons: [{ title: "Price list", thing: "price_list" }],
          },
        });
      }
      if (/\/ai(-turn)?$/.test(url))
        return ai ? json(ai) : json({ detail: "No" }, 404);
      if (init.method === "POST" && /\/(whatsapp|social)$/.test(url)) {
        if (refuse) return json({ detail: refuse }, 409);
        posts.push(JSON.parse(String(init.body)));
        return json(
          url.endsWith("/social") ? { threads: [] } : talk(["things"]),
        );
      }
      return json({});
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  resetOutbox();
  resetHere();
  host.remove();
  document.querySelectorAll("dialog").forEach((node) => node.remove());
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function show(
  more: Partial<ChatDetail> = {},
  can: string[] = ["files", "things"],
) {
  const detail = {
    channel: "whatsapp",
    accountId: ACCOUNT,
    others: [],
    ...talk(can),
    ...more,
  } as unknown as ChatDetail;
  await act(async () =>
    root.render(
      <Composer
        detail={detail}
        to={{ channel: detail.channel, leadId: LEAD, accountId: ACCOUNT }}
        leadName="Asha Fictional"
        draftKey="chat:x"
        quote={null}
        onQuoteDone={() => {}}
        onChat={() => {}}
      />,
    ),
  );
}

const all = () => [
  ...document.querySelectorAll<HTMLButtonElement>("button, a"),
];
const button = (name: string) =>
  all().find(
    (node) =>
      (node.getAttribute("aria-label") ?? node.textContent ?? "").trim() ===
      name,
  );
const row = (name: string) =>
  all().find((node) => node.querySelector("strong")?.textContent === name);
const tap = (node?: Element | null) => {
  if (!node) throw new Error("Nothing to tap");
  return act(async () => (node as HTMLElement).click());
};
/** The sheet's own Send; the reply box has one too. */
const send = () =>
  document.querySelector<HTMLButtonElement>(
    '[data-sx-feature="chats_things_send"]',
  );
const sheet = () => document.querySelector("dialog")?.textContent ?? "";
async function type(node: Element | null | undefined, words: string) {
  const box = node as HTMLTextAreaElement | HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(box),
      "value",
    )!.set!.call(box, words);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("shows what is ready, the message as they will get it, and sends it once", async () => {
  await show();
  expect(button("Quick replies")).toBeUndefined();
  await tap(button("Things to send"));
  expect(row("Price list")).toBeTruthy();
  expect(row("Do you help with a home loan?")).toBeTruthy();
  // Nothing empty is ever offered, and a seller has nothing to fill here.
  expect(sheet()).not.toContain("brochure");
  expect(sheet()).not.toContain("Add or change");
  await tap(row("Price list"));
  expect(sheet()).toContain("prices.pdf");
  expect(
    document.querySelector<HTMLTextAreaElement>('[aria-label="Your words"]')
      ?.value,
  ).toBe("Here is our price list.");
  await tap(button("Buttons they can tap"));
  // How to pay is sent by a person only: on no button.
  expect(button("How to pay")).toBeUndefined();
  expect(button("Do you help with a home loan?")).toBeUndefined();
  await tap(button("Our location"));
  await tap(button("Call me"));
  const once = send();
  await act(async () => {
    once?.click();
    once?.click();
  });
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({
    thing: "price_list",
    mark: "mark-price_list",
    text: "Here is our price list.",
    options: [{ thing: "place", title: "Our location" }, { title: "Call me" }],
  });
  expect(posts[0].mediaId).toBeUndefined();
});

it("waits with its thing and its buttons while there is no line, then goes with the same id", async () => {
  await show();
  await tap(button("Things to send"));
  await tap(row("Website"));
  await tap(button("Buttons they can tap"));
  await tap(button("Yes"));
  line = false;
  await tap(send());
  const [entry] = outgoing();
  expect(entry).toMatchObject({ state: "waiting", thing: "website" });
  expect(localStorage.getItem(`sx.chats.out:${entry.id}`)).toContain(
    "mark-website",
  );
  // In the chat it stands whole, with its link and its button.
  expect(asMessage(entry)).toMatchObject({
    kind: "interactive",
    text: "Our website:\nhttps://homes.example",
    options: [{ title: "Yes" }],
  });
  line = true;
  await act(async () => window.dispatchEvent(new Event("online")));
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ commandId: entry.id, text: "Our website:" });
});

it("doesn't try a thing again that changed on the shelf meanwhile", async () => {
  await show();
  refuse = "This was changed just now. Look at it again.";
  await tap(button("Things to send"));
  await tap(row("Website"));
  await tap(send());
  expect(outgoing()[0]).toMatchObject({
    state: "failed",
    useless: true,
    error: refuse,
  });
});

it("asks a question with answers to tap, as a list after three", async () => {
  await show();
  await tap(button("Things to send"));
  await tap(button("Ask with buttons"));
  expect(send()?.hasAttribute("disabled")).toBe(true);
  await tap(button("Price list"));
  expect(sheet()).toContain("Write a line to go with the buttons.");
  await type(
    document.querySelector('[aria-label="Your words"]'),
    "What would you like?",
  );
  await tap(button("Our location"));
  await tap(button("Call me"));
  expect(sheet()).not.toContain("See the list");
  const own = document.querySelector('[aria-label="Your own button"]');
  await type(own, "साइट पाहायची आहे");
  await tap(button("Add"));
  expect(sheet()).toContain("See the list");
  await tap(button("Take “Call me” away"));
  expect(sheet()).not.toContain("See the list");
  await tap(send());
  expect(posts[0]).toMatchObject({
    text: "What would you like?",
    options: [
      { thing: "price_list" },
      { thing: "place" },
      { title: "साइट पाहायची आहे" },
    ],
  });
  expect(posts[0].thing).toBeUndefined();
});

it("says what to do with an empty shelf, by who looks at it", async () => {
  shelf = {
    things: [BROCHURE],
    questions: [],
    unanswered: [],
    canManage: false,
  };
  await show();
  await tap(button("Things to send"));
  expect(sheet()).toContain("Your manager adds the price list");
  // The ready messages still are one tap away, into the box.
  await tap(row("Tried calling"));
  expect(host.querySelector("textarea")?.value).toContain("Hi Asha");
  shelf = { ...shelf, canManage: true };
  await tap(button("Things to send"));
  expect(button("Add the first one")?.getAttribute("href")).toBe(
    "/settings/apps/whatsapp/things",
  );
});

it("keeps the ready messages when the list doesn't load", async () => {
  shelf = 500;
  await show();
  await tap(button("Things to send"));
  expect(sheet()).toContain("This list didn’t load.");
  expect(row("Following up")).toBeTruthy();
});

it("leaves an older server's chat as it was", async () => {
  await show({}, ["files"]);
  expect(button("Things to send")).toBeUndefined();
  expect(button("Quick replies")).toBeTruthy();
});

it("sends only words on Instagram: no file, no buttons", async () => {
  await show({ channel: "instagram", can: undefined });
  await tap(button("Things to send"));
  expect(row("Price list")).toBeUndefined();
  expect(button("Ask with buttons")).toBeUndefined();
  await tap(row("Our location"));
  expect(button("Buttons they can tap")).toBeUndefined();
  await tap(send());
  expect(posts[0]).toMatchObject({
    channel: "instagram",
    text: "12 Fictional Road\nhttps://maps.example/x",
  });
  expect(posts[0].thing).toBeUndefined();
});

it("puts what they tapped ready to send, with or without AI", async () => {
  await show({
    messages: [
      message({
        id: "t1",
        kind: "interactive",
        text: "Price list",
        thing: "price_list",
      }),
    ],
  });
  expect(host.textContent).toContain("Ready answer");
  expect(host.textContent).toContain("Price list");
  expect(posts).toEqual([]);
  // It came under the finger just now: nobody has read it yet.
  await tap(button("Send this answer"));
  expect(posts).toEqual([]);
  await act(async () => new Promise((done) => setTimeout(done, 450)));
  await tap(button("Send this answer"));
  expect(posts[0]).toMatchObject({
    thing: "price_list",
    ready: true,
  });
  expect(host.textContent).not.toContain("Ready answer");
});

const works = (more: Record<string, unknown> = {}) => ({
  channels: ["whatsapp"],
  mode: "suggest",
  ready: true,
  available: true,
  handoffs: [],
  ...more,
});

it("shows AI's words, thing and buttons as one, to send or to change", async () => {
  ai = works({
    offers: {
      whatsapp: {
        messageId: "m1",
        text: "You can see it here.",
        byAi: true,
        thing: SITE,
        buttons: [{ title: "Price list", thing: "price_list" }],
      },
    },
  });
  await show({ messages: [message({})] });
  expect(host.textContent).toContain("AI draft");
  await tap(
    button(
      "AI draft: You can see it here., with Website, buttons Price list. Change it",
    ),
  );
  expect(sheet()).toContain("https://homes.example");
  await tap(button("Take “Price list” away"));
  await type(
    document.querySelector('[aria-label="Your words"]'),
    "Please look here.",
  );
  await tap(send());
  expect(posts[0]).toMatchObject({
    thing: "website",
    text: "Please look here.",
  });
  expect(posts[0].options).toBeUndefined();
  expect(posts[0].ready).toBeUndefined();
});

const offer = (text: string, more: Record<string, unknown> = {}) =>
  works({
    offers: {
      whatsapp: {
        messageId: "m1",
        text,
        byAi: true,
        thing: SITE,
        buttons: [{ title: "Call me" }],
        ...more,
      },
    },
  });

it("says a ready answer is too long before Send, and opens it to shorten", async () => {
  const words = "a".repeat(1010);
  ai = offer(words);
  await show({ messages: [message({})] });
  // 1,010 letters, a new line and the link: 1,024 is the most.
  expect(host.textContent).toContain("This is 8 letters too long.");
  expect(button("Send this answer")).toBeUndefined();
  await tap(button("Shorten it first"));
  expect(posts).toEqual([]);
  expect(sheet()).toContain("This is 8 letters too long.");
  await type(document.querySelector('[aria-label="Your words"]'), "Look here.");
  await tap(send());
  expect(posts[0]).toMatchObject({ text: "Look here.", thing: "website" });
});

it("shows the answer for their changed words, also after one was put away", async () => {
  ai = offer("You can see it here.");
  await show({ messages: [message({})] });
  await tap(button("Write your own"));
  expect(host.textContent).not.toContain("AI draft");
  // A capital and a comma change nothing.
  await show({ messages: [message({ text: "hello," })] });
  expect(host.textContent).not.toContain("AI draft");
  ai = offer("Yes, there is parking.", { thing: undefined });
  await show({
    messages: [message({ text: "Is there parking?", edited: true })],
  });
  expect(host.textContent).toContain("Yes, there is parking.");
});

it("drops a draft asked for here when they change or take back their words", async () => {
  ai = works();
  for (const [id, now] of [
    ["m1", { text: "Is there parking?", edited: true }],
    ["m2", { text: null, deleted: true }],
  ] as const) {
    await show({ messages: [message({ id })] });
    await tap(button("Suggest a reply"));
    expect(host.textContent).toContain("AI draft");
    await show({ messages: [message({ id, text: "HELLO" })] });
    expect(host.textContent).toContain("AI draft");
    await show({ messages: [message({ id, ...now })] });
    expect(host.textContent).not.toContain("AI draft");
  }
});

it("puts nothing ready for a tap they took back, or while another message waits", async () => {
  const tapped = message({
    id: "t1",
    kind: "interactive",
    text: "Price list",
    thing: "price_list",
  });
  const older = message({ text: "Is there parking?", edited: true });
  ai = works({
    turns: { whatsapp: { who: "person", newestId: "t1" } },
  });
  await show({ messages: [older, tapped] });
  expect(host.textContent).toContain("Ready answer");
  await show({ messages: [older, { ...tapped, deleted: true }] });
  expect(host.textContent).not.toContain("Ready answer");
  ai = works({
    turns: { whatsapp: { who: "person", newestId: "m1" } },
  });
  await show({
    messages: [{ ...older, text: "Is there a lift?" }, tapped],
  });
  expect(host.textContent).not.toContain("Ready answer");
});

it("asks for things with a draft only over an empty box", async () => {
  ai = works();
  await show({ messages: [message({})] });
  await tap(button("Suggest a reply"));
  expect(drafts[0]).toMatchObject({ things: true });
  expect(host.textContent).toContain("AI draft");
  expect(host.querySelector("textarea")?.value).toBe("");
  await tap(button("Write your own"));
  await type(host.querySelector("textarea"), "Namaste");
  await tap(button("Suggest a reply"));
  expect(drafts[1].things).toBeUndefined();
  expect(host.querySelector("textarea")?.value).toBe(
    "Namaste\nYou can see it here.",
  );
});

it("knows WhatsApp's limits before anything leaves", () => {
  const long = [{ title: "x".repeat(21) }];
  expect(whyNot("Hi", null, long)).toContain("20 letters");
  // More than three are a list: its rows are longer.
  const rows = Array.from({ length: 4 }, (_, at) => ({
    title: `${at}${"x".repeat(23)}`,
  }));
  expect(whyNot("Hi", null, rows)).toBeNull();
  expect(whyNot("Hi", PRICES, rows)).toContain("3 buttons");
  expect(
    whyNot(
      "Hi",
      null,
      Array.from({ length: 11 }, (_, at) => ({ title: `${at}` })),
    ),
  ).toContain("10 answers");
  expect(whyNot("x".repeat(1030), null, [{ title: "Yes" }])).toContain(
    "6 letters too long",
  );
  expect(whyNot("x".repeat(1030), null, [])).toBeNull();
  // A pin alone; with words or buttons its link goes under them.
  expect(written("", PLACE, [])).toMatchObject({ kind: "location", pin: true });
  expect(written("Here", PLACE, []).body).toBe(
    "Here\n12 Fictional Road\nhttps://maps.example/x",
  );
});

it("sends a product at the price for as many as they want", async () => {
  sales = { products: true, pay: false, wants: [], total: null, links: [] };
  await show();
  await tap(button("Things to send"));
  expect(row("Payment link")).toBeUndefined();
  await tap(row("Products"));
  await act(async () => new Promise((done) => setTimeout(done, 0)));
  await tap(document.querySelector('[data-sx-feature="product_pick"]'));
  await tap(button("100 pieces"));
  expect(sheet()).toContain("₹15,000");
  await tap(send());
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({
    thing: `prd_${LAMP.product_id}`,
    offer: { productId: LAMP.product_id, pieces: 100 },
  });
  expect(String(posts[0].text)).toContain("100 × ₹150 = ₹15,000");
});

it("a payment link is made for the lead and waits in the reply box", async () => {
  sales = { products: false, pay: true, wants: [], total: 450, links: [] };
  await show();
  await tap(button("Things to send"));
  expect(row("Products")).toBeUndefined();
  await tap(row("Payment link"));
  await tap(document.querySelector('[data-sx-feature="lead_pay_make"]'));
  expect(links[0]).toMatchObject({ amount: 450 });
  // Nothing went out: a person reads it and sends it.
  expect(posts).toHaveLength(0);
  expect(
    [...document.querySelectorAll("textarea")].some((box) =>
      box.value.includes("https://pay.example/x"),
    ),
  ).toBe(true);
});

it("where the company sells nothing here, neither of them shows", async () => {
  await show();
  await tap(button("Things to send"));
  expect(row("Products")).toBeUndefined();
  expect(row("Payment link")).toBeUndefined();
});
