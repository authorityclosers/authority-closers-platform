import { expect, it } from "vitest";

import { fillTemplate } from "../leads/leads-client";
import { runningChat } from "../leads/lead-chats";
import type { WaConversation, WaTemplate } from "../leads/whatsapp-client";
import { dayAndTime, type ChatMessage } from "./chats-client";
import { BUILT_IN, quickText } from "./quick-replies";
import { priceLine, sentToday } from "./template-composer";
import { startValues } from "./template-parts";
import { unreadFrom } from "./unread-from";

// Fictional names, words and prices.
const missed = BUILT_IN[0].text;
const company = {
  me: "Fictional Homes",
  business: "Fictional Homes Pvt. Ltd.",
};

it("says the company's name once where the login carries it", () => {
  expect(quickText(missed, { fill: company }, "Asha")).toBe(
    "Hi Asha, this is Fictional Homes Pvt. Ltd. I tried calling you just now. When is a good time to talk?",
  );
  expect(
    quickText(missed, { fill: { ...company, me: "Ravi Sample" } }, "Asha"),
  ).toContain("this is Ravi Sample from Fictional Homes Pvt. Ltd.");
  expect(
    fillTemplate("Thank you. - {my_name}, {org}", {
      leadName: "Asha",
      myName: company.me,
      org: company.business,
    }),
  ).toBe("Thank you. - Fictional Homes Pvt. Ltd.");
});

it("leaves a person's name open in a template where only the company's is known", () => {
  const template = {
    text: "Hello {{1}}, this is {{2}} from {{3}}.",
    parts: 3,
  } as WaTemplate;
  expect(startValues(template, { fill: company }, "Asha")).toEqual([
    "Asha",
    "",
    company.business,
  ]);
});

it("says what a template costs, or that none is needed", () => {
  expect(priceLine({}, { cost: 1.5 })).toBe(
    "About ₹1.50 to send (our estimate).",
  );
  expect(priceLine({ freely: true }, { cost: 1.5 })).toBe(
    "You can write freely now.",
  );
  expect(priceLine({}, { cost: null })).toBeNull();
  expect(priceLine({}, {})).toBeNull();
});

const said = (id: string, minute: number, more = {}): ChatMessage =>
  ({
    id,
    direction: "in",
    kind: "text",
    text: id,
    status: "received",
    at: new Date(minute * 60_000).toISOString(),
    ...more,
  }) as ChatMessage;

it("says that a template went to them today, not another one, an older one or one that failed", () => {
  const now = new Date(2027, 0, 4, 15, 0);
  const went = (more: Partial<ChatMessage>) =>
    ({
      id: "t1",
      direction: "out",
      kind: "text",
      text: "Hi",
      template: "welcome",
      status: "read",
      at: new Date(2027, 0, 4, 13, 48).toISOString(),
      ...more,
    }) as ChatMessage;
  expect(sentToday([went({})], "welcome", now)).toBe(
    "Sent today, 1:48\u00a0pm",
  );
  for (const other of [
    { template: "visit" },
    { status: "failed" },
    { at: new Date(2027, 0, 3, 13, 48).toISOString() },
  ])
    expect(sentToday([went(other)], "welcome", now)).toBeNull();
});

it("counts every message since the last opening, not only those in the list", () => {
  const messages = [said("a", 1), said("b", 2), said("c", 3), said("d", 4)];
  // The list knew one new message; two more came before the chat opened.
  expect(unreadFrom({ messages }, 1, { lastId: "b" })).toEqual({
    id: "b",
    count: 3,
  });
  expect(unreadFrom({ messages }, 1, { lastAt: messages[1].at })).toEqual({
    id: "b",
    count: 3,
  });
  expect(unreadFrom({ messages }, 0, { lastId: "d" })).toBeNull();
  // What WhatsApp only hints at is no message to read.
  expect(
    unreadFrom({ messages: [...messages, said("e", 5, { what: "edit" })] }, 1, {
      lastId: "d",
    }),
  ).toEqual({ id: "d", count: 1 });
  // Answered from another device meanwhile: read there.
  expect(
    unreadFrom(
      { messages: [...messages, said("o", 5, { direction: "out" })] },
      2,
      { lastId: "d" },
    ),
  ).toBeNull();
});

it("names the day with its date, and today as today", () => {
  const now = new Date(2027, 0, 4, 0, 30);
  expect(dayAndTime(new Date(2027, 0, 4, 18, 0).toISOString(), now)).toBe(
    "today, 6:00\u00a0pm",
  );
  expect(dayAndTime(new Date(2027, 0, 5, 17, 0).toISOString(), now)).toBe(
    "Tue 5 Jan, 5:00\u00a0pm",
  );
  expect(dayAndTime("soon", now)).toBe("");
});

it("opens the running chat from the lead, and nothing where none runs", () => {
  const chat = (messages: ChatMessage[], more = {}) =>
    ({
      configured: true,
      connected: true,
      messages,
      ...more,
    }) as unknown as WaConversation;
  const failed = said("o", 1, { direction: "out", status: "failed" });
  expect(runningChat("l1", chat([said("a", 1)]))).toContain("/chats");
  expect(runningChat("l1", chat([failed]))).toBeNull();
  expect(runningChat("l1", chat([]))).toBeNull();
  expect(
    runningChat("l1", chat([said("a", 1)], { connected: false })),
  ).toBeNull();
  expect(runningChat("l1", undefined)).toBeNull();
});
