/**
 * Every state of the Chats page with fictional people, for the review fixture
 * (`/review-fixture/chats?state=...`). Nothing here leaves the browser.
 */

export const OWNER = "00000000-0000-4000-8000-000000000001";
export const SELLER = "00000000-0000-4000-8000-000000000002";
export const TENANT = "00000000-0000-4000-8000-000000000004";
const NUMBER = "00000000-0000-4000-8000-000000000009";
const PAGE = "00000000-0000-4000-8000-000000000010";
const MINUTE = 60_000;
const HOUR = 60;
const DAY = 24 * HOUR;

export const lead = (index: number) =>
  `00000000-0000-4000-8000-0000000005${String(index).padStart(2, "0")}`;

/** What stands on screen, by its name in the address. */
export const STATES = {
  list: "The list: unread, waiting, not sent, a number without a name",
  empty: "Before the first chat",
  new: "New chat",
  filters: "The filters, with the Bin",
  open: "An open chat inside 24 hours, with a quick reply",
  ai: "AI is answering: one tap takes the chat over",
  writes: "AI is typing",
  lands: "AI is typing, and its answer takes the bubble's place",
  types: "A teammate is typing",
  mine: "You are answering: one tap gives it back to AI",
  theirs: "A teammate answers",
  holds: "A teammate writes in this chat now: the box says so",
  back: "AI comes back by itself: one tap keeps the chat",
  waits: "A price waits for you, with a line ready to send",
  unsure: "AI didn't know it: teach it, or answer",
  ready: "AI's draft stands ready in the box",
  asked: "They want a call tomorrow: one tap makes it",
  owed: "We promised to write back, and their call stays",
  line: "Another chat needs you while you are in this one",
  kinds: "Links, a file, a place, a contact, a reaction, a quoted answer",
  changed:
    "Edited, deleted, an order, a form, a poll, a voice note they played",
  hidden: "WhatsApp hides their number",
  unread: "New messages since the last look",
  sending: "Messages and a photo on their way",
  refused: "A message the server refused",
  failed: "Messages WhatsApp gave back, with the reason",
  heldback: "WhatsApp held an offer back: they write first, or a call",
  nowhatsapp: "The number isn't on WhatsApp",
  nopayment: "WhatsApp needs a payment method",
  late: "Written an hour ago without a line: asks before it goes",
  offline: "No line",
  closed: "After 24 hours: one bar with the best template",
  template: "The template open, a part still to fill in",
  notemplate: "After 24 hours with no approved template",
  unnamed: "A number with a WhatsApp name: save it",
  yes: "They haven't agreed yet",
  stopped: "They asked to stop",
  disconnected: "The number isn't connected",
  paused: "Sending is paused",
  limit: "The month's WhatsApp limit is used up",
  bin: "The lead is in the Bin",
  older: "A long chat with earlier messages",
  team: "Team & partners",
} as const;
export type ChatState = keyof typeof STATES;
export const isState = (value: string | null): value is ChatState =>
  value !== null && value in STATES;

/** States of the list; the rest open a chat. */
export const ON_THE_LIST: ChatState[] = ["list", "empty", "new", "filters"];

const TEAM_WA = "910000054321";
export const TEAM_KEY = `whatsapp:${NUMBER}:ab00112233445566`;

type Row = Record<string, unknown>;

/** A person has to answer. */
const waits = (why: string): Row => ({
  who: "person",
  state: "waiting_for_person",
  why,
  newestId: "m2",
});

/** Whose turn it is in the chat a state opens. */
function aiOf(now: number, state: ChatState | null): Row | null {
  const ago = (minutes: number) =>
    new Date(now - minutes * MINUTE).toISOString();
  const turn: Partial<Record<ChatState, Row>> = {
    ai: { who: "ai", state: "ai" },
    writes: { who: "ai", state: "ai" },
    lands: { who: "ai", state: "ai" },
    types: { who: "person", state: "person", newestId: "m2" },
    mine: { who: "person", state: "quiet", why: "took_over" },
    theirs: { who: "person", state: "quiet", name: "Ravi Sample" },
    holds: { who: "ai", state: "ai", writing: "Ravi Sample" },
    back: {
      who: "person",
      state: "person",
      why: "reply",
      backAt: new Date(now + 4 * MINUTE).toISOString(),
      newestId: "m2",
    },
    waits: { ...waits("price"), waitingSince: ago(12) },
    unsure: { ...waits("unsure"), waitingSince: ago(12) },
    ready: { ...waits("reply"), waitingSince: ago(3) },
    asked: { ...waits("reply"), waitingSince: ago(3) },
    owed: { who: "person", state: "person", newestId: null },
    line: { who: "ai", state: "ai" },
  };
  if (!state || !turn[state]) return null;
  const draft = {
    waits: {
      messageId: "m2",
      text: "Thank you for asking. I'll check the exact price and write it here.",
      byAi: false,
    },
    ready: {
      messageId: "m2",
      text: "Yes, it is free this weekend. Would Saturday or Sunday suit you for a visit?",
      byAi: true,
    },
  }[state as "waits" | "ready"];
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(17, 0, 0, 0);
  return {
    channels: ["whatsapp", "messenger", "instagram"],
    mode: ["waits", "ready", "asked", "owed"].includes(state)
      ? "suggest"
      : "auto",
    ready: true,
    available: true,
    canTeach: true,
    handoffs: [],
    turns: { whatsapp: turn[state] },
    readyNow: draft ? { whatsapp: draft } : {},
    followUp:
      state === "asked"
        ? {
            whatsapp: {
              at: tomorrow.toISOString(),
              label: "Follow up tomorrow 5:00 pm",
              revision: 1,
              why: "asked",
            },
          }
        : {},
    owed:
      state === "owed"
        ? {
            whatsapp: {
              messageId: "00000000-0000-4000-8000-000000000071",
              at: new Date(now + 2 * HOUR * MINUTE).toISOString(),
              label: "Write back",
              keeps: tomorrow.toISOString(),
              task: {
                commandId: "00000000-0000-4000-8000-000000000072",
                kind: "whatsapp",
                title: "Write back, as promised",
              },
            },
          }
        : {},
    meanwhile:
      state === "mine"
        ? {
            whatsapp: {
              answered: 3,
              words: "AI sent 3 replies. They want a visit on Sunday.",
            },
          }
        : {},
  };
}

function threads(now: number, state: ChatState | null): Row[] {
  if (state === "empty") return [];
  const row = (index: number, minutes: number, more: Row): Row => ({
    channel: "whatsapp",
    leadId: lead(index),
    leadName: "asha fictional",
    lastText: "",
    lastKind: "text",
    lastAt: new Date(now - minutes * MINUTE).toISOString(),
    lastDirection: "in",
    lastStatus: "received",
    waiting: false,
    waitingSince: more.waiting
      ? new Date(now - minutes * MINUTE).toISOString()
      : null,
    windowOpen: true,
    accountId: NUMBER,
    place: "WhatsApp · Fictional Homes",
    ownerId: index % 2 ? SELLER : OWNER,
    ownerName: index % 2 ? "swamini fictional" : "priya owner",
    unread: 0,
    ...more,
  });
  return [
    row(0, 4, {
      lastText: "Is the 2 BHK still free this weekend?",
      waiting: true,
      turn: { who: "ai", state: "ai" },
      // Read already, so an open chat has its new-messages line only there.
      unread:
        state === null || ON_THE_LIST.includes(state) || state === "unread"
          ? 3
          : 0,
      binned: state === "bin",
    }),
    row(1, 22, {
      channel: "instagram",
      accountId: PAGE,
      place: "Fictional Homes",
      leadName: "ravi sample",
      lastText: "Price list please",
      waiting: true,
      turn: waits("price"),
    }),
    row(5, 48, {
      leadName: "+91 00000 12345",
      profile: "nita example",
      lastText: "Hello, I saw your ad",
      waiting: true,
      turn: waits("reply"),
      unread: 1,
    }),
    row(6, 60, {
      leadName: "Anandamurti Venkataraghavan Fictional-Narasimhan",
      lastText: "Your visit is on Sunday at 11.",
      lastDirection: "out",
      lastStatus: "failed",
      lastId: "f1",
      lastError: "They aren't on WhatsApp with this number",
    }),
    row(2, 95, {
      channel: "messenger",
      accountId: PAGE,
      place: "Fictional Homes",
      leadName: "meera fictional",
      lastText: "Sharing the site visit slots",
      lastDirection: "out",
      lastStatus: "read",
    }),
    {
      ...row(7, 130, {}),
      key: TEAM_KEY,
      leadId: null,
      waId: TEAM_WA,
      leadName: "Office partner",
      lastText: "The banner is ready",
      ownerId: null,
      ownerName: null,
    },
    row(3, 180, { leadName: "", lastText: null, lastKind: "image" }),
    row(4, 600, {
      leadName: "KARAN EXAMPLE",
      lastText: "Thanks, see you Sunday",
      lastDirection: "out",
      lastStatus: "delivered",
    }),
    row(8, 2 * DAY, {
      leadName: "binned fictional",
      lastText: "Please call me",
      waiting: true,
      binned: true,
    }),
  ];
}

const TEMPLATES = [
  {
    name: "visit_reminder",
    language: "en",
    category: "UTILITY",
    status: "APPROVED",
    text: "Hi {{1}}, this is {{2}} from {{3}}. Your visit is on {{4}}. Reply here if you need another time.",
    parts: 4,
  },
  {
    name: "still_looking",
    language: "en",
    category: "MARKETING",
    status: "APPROVED",
    text: "Hi {{1}}, are you still looking for a home? Write here and we'll help.",
    parts: 1,
  },
  {
    name: "lead_welcome",
    language: "en",
    category: "UTILITY",
    status: "APPROVED",
    text: "Hi {{1}}, thank you for your interest in {{2}}.",
    parts: 2,
  },
];

/** A message WhatsApp didn't take, with the one way on. */
const WAYS: Partial<Record<ChatState, { key: string; error: string }>> = {
  heldback: {
    key: "write_first",
    error:
      "WhatsApp limits how many offers one person gets from all businesses.",
  },
  nowhatsapp: {
    key: "call",
    error: "They aren't on WhatsApp with this number.",
  },
  nopayment: {
    key: "payment",
    error: "WhatsApp needs a working payment method from your business.",
  },
};

const QUICK = [
  {
    key: "missed_call",
    label: "Tried calling",
    text: "Hi {first_name}, I just tried calling you. When is a good time?",
  },
  {
    key: "location",
    label: "Our address",
    text: "Hi {first_name}, we are at Fictional Homes, Sample Road.",
  },
  {
    key: "thanks",
    label: "Thank you",
    text: "Thank you {first_name}! {my_name}, {org}",
  },
];

const LANDS_AFTER = 5000;
const began = Date.now();
const landed = (now: number) => now - began > LANDS_AFTER;

/** "Anything new?" (live.ts). */
function newsOf(now: number, state: ChatState | null): Row {
  const there = state === "lands" && landed(now);
  return {
    mark: `${state}:${there}`,
    chat: String(there),
    last: there ? "m3" : "m2",
    ai: state === "writes" || (state === "lands" && !there),
    typing: state === "types" ? "Meera" : null,
    list: "same",
  };
}

function messages(now: number, state: ChatState | null): Row[] {
  const closed = [
    "closed",
    "template",
    "notemplate",
    "unnamed",
    "stopped",
  ].includes(state ?? "");
  const shift = closed ? 2 * DAY : 0;
  const say = (
    id: string,
    direction: "in" | "out",
    text: string | null,
    minutes: number,
    more: Row = {},
  ): Row => ({
    id,
    direction,
    kind: "text",
    text,
    status: direction === "out" ? "read" : "received",
    by: direction === "out" ? "Priya" : null,
    at: new Date(now - (minutes + shift) * MINUTE).toISOString(),
    ...more,
  });
  if (state === "yes") return [];
  if (state === "older")
    return Array.from({ length: 60 }, (_, index) =>
      say(
        `o${index}`,
        index % 3 ? "in" : "out",
        index % 3 ? "Can we come on Saturday?" : "Yes, any time after ten.",
        (60 - index) * 7 * HOUR,
      ),
    );
  const talk = [
    say("m0", "in", "Hi, I saw your ad for the Baner flats", 40),
    say("m1", "out", "Hello Asha, thanks for writing. 2 BHK or 3 BHK?", 36),
    say("m2", "in", "2 BHK. Is it still free this weekend?", 5),
    ...(state === "lands" && landed(now)
      ? [
          say("m3", "out", "Yes, Sunday at 11 is free. Shall I book it?", 0, {
            status: "delivered",
            by: "AI",
            at: new Date(began + LANDS_AFTER).toISOString(),
          }),
        ]
      : []),
    ...(state === "unread"
      ? [
          say("m3", "in", "We are four people", 4.5),
          say("m4", "in", "Can we see it on Sunday?", 4),
        ]
      : []),
  ];
  if (state === "stopped")
    return [...talk, say("m9", "in", "STOP", 1, { kind: "text" })];
  if (state === "failed")
    return [
      ...talk,
      say("f1", "out", "Your visit is on Sunday at 11.", 3, {
        status: "failed",
        error: "They aren't on WhatsApp with this number.",
        again: true,
      }),
      say("f2", "out", "Thank you for your interest", 2, {
        status: "failed",
        kind: "template",
        error: "They were away for too long. Try again later.",
        auto: "first_reply",
        by: null,
      }),
    ];
  if (state && WAYS[state])
    return [
      say(
        "w1",
        "out",
        "Hi Asha, thank you for contacting Fictional Homes.",
        2,
        {
          status: "failed",
          kind: "template",
          template: "lead_welcome",
          error: WAYS[state].error,
          again: false,
        },
      ),
    ];
  if (state === "changed")
    return [
      ...talk.slice(0, 2),
      say("c1", "in", "3 BHK, and a parking place", 20, { edited: true }),
      say("c2", "in", null, 18, { deleted: true }),
      say("c3", "out", null, 16, { kind: "audio", played: true }),
      say("c4", "in", "Visit day: Sunday\nPeople: 4", 9, {
        kind: "interactive",
        what: "form",
      }),
      say("c5", "in", "2 × OAK-CHAIR, ₹4500\nPlease deliver by Friday", 6, {
        kind: "unsupported",
        what: "order",
      }),
      say("c6", "in", null, 4, { kind: "unsupported", what: "poll" }),
      say("c7", "in", null, 3, { kind: "unsupported", what: "unshown" }),
    ];
  if (state === "kinds")
    return [
      ...talk,
      say(
        "k1",
        "out",
        "Yes! Plans and prices: https://example.com/baner",
        4.8,
        {
          replyTo: {
            id: "m2",
            text: "2 BHK. Is it still free this weekend?",
            kind: "text",
            direction: "in",
          },
          reactions: [{ emoji: "👍", direction: "in" }],
        },
      ),
      say("k2", "in", "Our loan paper", 4, {
        kind: "document",
        filename: "loan-letter-fictional.pdf",
      }),
      say("k3", "in", null, 3.5, {
        kind: "location",
        place: {
          latitude: 18.5,
          longitude: 73.8,
          name: "Sample Garden",
          address: "Sample Road, Pune",
        },
      }),
      say("k4", "in", null, 3, {
        kind: "contacts",
        contacts: [{ name: "Vijay Example", phones: ["+91 00000 45678"] }],
      }),
      say("k5", "in", null, 2, { kind: "image" }),
    ];
  return talk;
}

function conversation(now: number, state: ChatState | null): Row {
  const closed = [
    "closed",
    "template",
    "notemplate",
    "unnamed",
    "stopped",
    "yes",
    ...Object.keys(WAYS),
  ].includes(state ?? "");
  const way = state ? WAYS[state] : undefined;
  const held =
    state === "disconnected"
      ? {
          key: "disconnected",
          words: "This WhatsApp number isn't connected.",
        }
      : state === "paused"
        ? { key: "paused", words: "WhatsApp sending is paused." }
        : state === "limit"
          ? {
              key: "budget",
              words:
                "This month's WhatsApp limit is reached. An owner or admin can raise it in WhatsApp settings.",
            }
          : state === "hidden"
            ? {
                key: "number_hidden",
                words:
                  "WhatsApp hides this number. Add their phone number to reply.",
              }
            : null;
  return {
    configured: true,
    connected: state !== "disconnected",
    numbers: [
      {
        id: NUMBER,
        displayNumber: "+91 00000 00000",
        verifiedName: "Fictional Homes",
        autoReplies: { firstReply: { on: true, template: "lead_welcome" } },
      },
    ],
    messages: messages(now, state),
    windowOpen: !closed,
    windowClosesAt: closed
      ? null
      : new Date(now + 23 * HOUR * MINUTE).toISOString(),
    optedIn: state !== "yes" && state !== "stopped",
    templates: state === "notemplate" || way ? [] : TEMPLATES,
    way: way
      ? {
          key: way.key,
          messageId: "w1",
          ...(way.key === "write_first"
            ? {
                link: "https://wa.me/910000000000?text=Hi%20Fictional%20Homes%2C%20I%27d%20like%20to%20know%20more.",
                text: "Hi Fictional Homes, I'd like to know more.",
                againAt: new Date(now + 23 * HOUR * MINUTE).toISOString(),
              }
            : {}),
        }
      : null,
    can: closed ? [] : ["files", "voice", "replies", "reactions"],
    older: state === "older",
    stopped: state === "stopped",
    held,
    fill: {
      name: state === "unnamed" ? null : "Asha",
      business: "Fictional Homes",
      me: "Priya",
    },
    quick: QUICK,
    profile: state === "unnamed" ? "nita example" : null,
    about: "Next: share the floor plan before Sunday's visit",
  };
}

/** The list's row of the chat a state opens. */
export const openedHash = (state: ChatState): string =>
  state === "team"
    ? `#chat=${TEAM_KEY}`
    : `#chat=whatsapp:${lead(state === "unnamed" ? 5 : 0)}`;

/** What the server would say; null: this fixture doesn't know the address. */
export function answers(
  now: number,
  path: string,
  state: ChatState | null,
): unknown {
  if (path === "/v1/lead-desk/chats")
    return { threads: threads(now, state), sla: { on: true, minutes: 15 } };
  if (path === "/v1/lead-desk/chats/news") return newsOf(now, state);
  if (path === "/v1/lead-desk/me")
    return {
      person_id: OWNER,
      name: "priya owner",
      role: "owner",
      can_manage: true,
    };
  if (path === "/v1/lead-desk/leads")
    return {
      leads: [
        ["asha fictional", "+91 00000 11111"],
        ["ravi sample", "+91 00000 22222"],
        ["Anandamurti Venkataraghavan Fictional", "+91 00000 33333"],
      ].map(([name, phone], index) => ({ lead_id: lead(index), name, phone })),
      total: 3,
    };
  if (path === "/v1/lead-desk/chats/here")
    return {
      turn: null,
      alerts:
        state === "line"
          ? [
              {
                key: `${lead(1)}:instagram`,
                leadId: lead(1),
                channel: "instagram",
                name: "Ravi Sample",
                said: "Is parking covered?",
                note: "answer ready",
                mark: `line:${now}`,
                messageId: "m2",
                ready: true,
                answer: "Yes, one covered parking comes with each flat.",
                canAi: false,
              },
            ]
          : [],
    };
  if (/\/(ai|ai-turn|chat-answer)$/.test(path)) return aiOf(now, state);
  if (/^\/v1\/lead-desk\/leads\/[^/]+\/whatsapp$/.test(path))
    return conversation(now, state);
  if (path === `/v1/lead-desk/whatsapp/chats/${NUMBER}/${TEAM_WA}`)
    return {
      ...conversation(now, null),
      messages: [
        {
          id: "t1",
          direction: "in",
          kind: "text",
          text: "The banner is ready",
          status: "received",
          at: new Date(now - 130 * MINUTE).toISOString(),
        },
      ],
      can: [],
      templates: [],
    };
  if (path.startsWith("/v1/lead-desk/chats/media/") && path.endsWith("/info"))
    return {
      kind: "document",
      mime: "application/pdf",
      name: "loan-letter-fictional.pdf",
      size: 420000,
    };
  return null;
}
