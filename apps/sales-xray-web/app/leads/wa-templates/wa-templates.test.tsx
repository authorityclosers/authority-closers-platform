// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined }),
  usePathname: () => "/settings/apps/whatsapp/templates",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../notice-center", () => ({ notify: () => undefined }));

import { RowsOnDesk } from "../../settings/phone-rows";
import { resetBackCloseForTests } from "../../ui/back-close";
import type { WaStatus, WaTemplate } from "../whatsapp-client";
import { LOOK_MS, MessageList } from "./message-list";
import { fitting, MessageChoice, startValues } from "./message-picker";
import { STARTERS } from "./starters";
import { WriterSheet, type Start } from "./writer";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const template = (more: Partial<WaTemplate> = {}): WaTemplate => ({
  name: "welcome",
  language: "en",
  category: "UTILITY",
  status: "APPROVED",
  text: "Hi {{1}}, thank you for contacting {{2}}. We will call you.",
  parts: 2,
  blanks: [
    { means: "name", label: "Their name", example: "Asha" },
    { means: "business", label: "Your business", example: "Example Homes" },
  ],
  editable: true,
  ...more,
});
const number: WaStatus["numbers"][number] = {
  id: "n-1",
  displayNumber: "+91 90000 00000",
  autoReplies: {
    firstReply: {
      on: true,
      template: "welcome",
      language: "en",
      who: "every_lead",
      agreed: true,
    },
    outOfHours: { on: false, text: "" },
  },
};
const status = (templates: WaTemplate[]): WaStatus => ({
  configured: true,
  business: "Example Homes",
  numbers: [number],
  templates,
});

let host: HTMLDivElement;
let root: Root;
let sent: { path: string; method: string; body?: Record<string, unknown> }[];
let refuse: string | null;

beforeEach(() => {
  localStorage.clear();
  sent = [];
  refuse = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      sent.push({
        path: String(url).replace("/v1/lead-desk", ""),
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return refuse
        ? Response.json({ detail: refuse }, { status: 422 })
        : Response.json(status([template()]));
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetBackCloseForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const button = (text: string) =>
  [...document.querySelectorAll("button")].find((item) =>
    item.textContent?.includes(text),
  );
const tap = async (text: string) => {
  const found = button(text);
  if (!found) throw new Error(`no button “${text}”`);
  await act(async () => {
    found.click();
    await new Promise((done) => setTimeout(done, 0));
  });
};
const answer = async (words: "Yes" | "No") =>
  act(async () => {
    [...document.querySelectorAll<HTMLElement>('[role="radio"]')]
      .find((item) => item.textContent?.startsWith(words))!
      .click();
  });
const write = async (value: string) =>
  act(async () => {
    const box = document.querySelector("textarea")!;
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(box, value);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
const writer = async (start: Start, onSent = vi.fn()) => {
  await act(async () =>
    root.render(
      <WriterSheet
        start={start}
        number={number}
        ours="Example Homes"
        onClose={() => undefined}
        onSent={onSent}
      />,
    ),
  );
  return onSent;
};

it("sends a ready message as it is with one tap", async () => {
  const starter = STARTERS.find((item) => item.key === "welcome")!;
  const onSent = await writer({ new: "ready", starter });
  await tap("Send for approval");
  expect(sent[0]).toMatchObject({
    path: "/whatsapp/numbers/n-1/templates",
    method: "POST",
    body: { name: "welcome", language: "en", category: "MARKETING" },
  });
  expect(sent[0].body?.body).toContain("{{1}}");
  expect(sent[0].body?.example).toContain("Example Homes");
  expect(onSent).toHaveBeenCalled();
});

it("works out the kind and the name of one's own message", async () => {
  await writer({ new: "own" });
  expect(button("Send for approval")?.disabled).toBe(true);
  await write("Hi there, 20% off everything this week. Come and see us.");
  await tap("Send for approval");
  expect(sent[0].body).toMatchObject({ category: "MARKETING", language: "en" });
  // The server makes the name.
  expect(sent[0].body).not.toHaveProperty("name");
});

it("asks whether they have booked or bought it, and takes No as marketing", async () => {
  await writer({ new: "own" });
  await write("We found a flat that fits what you told us. Shall we talk?");
  const dialog = () => document.querySelector("dialog")!.textContent;
  expect(dialog()).toContain("Have they already booked or bought this?");
  expect(dialog()).toContain("Something they booked or bought");
  expect(dialog()).toContain("A follow-up or an offer");
  // Nothing is assumed in their place.
  expect(document.querySelector('[aria-checked="true"]')).toBeNull();
  expect(button("Send for approval")?.disabled).toBe(true);
  await answer("No");
  await tap("Send for approval");
  expect(sent[0].body).toMatchObject({ category: "MARKETING" });
});

it("marks what follows up an enquiry as such in the ready messages", () => {
  expect(
    STARTERS.filter((item) => item.kind === "UTILITY").map((item) => item.key),
  ).toEqual([
    "meeting_confirmed",
    "meeting_reminder",
    "payment_reminder",
    "feedback",
  ]);
});

it("puts a part in by a button and shows it filled in", async () => {
  await writer({ new: "own" });
  await write("Hello");
  await tap("Their name");
  await write(
    `${document.querySelector("textarea")!.value}, we will call you.`,
  );
  expect(document.querySelector("textarea")!.value).toBe(
    "Hello [Their name], we will call you.",
  );
  expect(document.querySelector("dialog")!.textContent).toContain(
    "Hello Asha, we will call you.",
  );
  expect(document.body.textContent).not.toContain("{{");
});

it("stops what WhatsApp would refuse and says how to cure it", async () => {
  await writer({ new: "own" });
  await write("Your meeting is on");
  await tap("Day and time");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Add a few words after",
  );
  expect(button("Send for approval")?.disabled).toBe(true);
});

it("keeps the words when WhatsApp refuses, with its reason", async () => {
  refuse = "WhatsApp says: this is an offer.";
  const onSent = await writer({ new: "own" });
  await write("Your visit is booked for Monday, see you there.");
  await answer("Yes");
  await tap("Send for approval");
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(refuse);
  expect(document.querySelector("textarea")!.value).toContain("Your visit");
  expect(button("Send for approval")?.disabled).toBe(false);
  expect(onSent).not.toHaveBeenCalled();
});

it("keeps what was typed when the writer is closed, until it is sent", async () => {
  const words = "Your visit is booked for Monday, see you there.";
  const fresh = async (start: Start) => {
    await act(async () => root.unmount());
    root = createRoot(host);
    await writer(start);
    return document.querySelector("textarea")!.value;
  };
  await writer({ new: "own" });
  await write(words);
  await answer("Yes");
  expect(await fresh({ new: "own" })).toBe(words);
  // Each message has its own.
  const starter = STARTERS.find((item) => item.key === "welcome")!;
  expect(await fresh({ new: "ready", starter })).toContain("thank you for");
  expect(await fresh({ new: "own" })).toBe(words);
  await tap("Send for approval");
  expect(await fresh({ new: "own" })).toBe("");
});

it("drops kept words once the message itself was changed elsewhere", async () => {
  const change = template({ name: "visit_time", status: "REJECTED" });
  await writer({ change });
  await write("Hi [Their name], half a thought");
  await act(async () => root.unmount());
  root = createRoot(host);
  await writer({
    change: { ...change, text: "Hi {{1}}, {{2}} is open today." },
  });
  expect(document.querySelector("textarea")!.value).toBe(
    "Hi [Their name], [Your business] is open today.",
  );
});

const list = async (templates: WaTemplate[], look = vi.fn()) => {
  await act(async () =>
    root.render(
      <RowsOnDesk>
        <MessageList
          status={status(templates)}
          number={number}
          onSaved={() => undefined}
          onLook={look}
          newHref="/settings/apps/whatsapp/new-template"
        />
      </RowsOnDesk>,
    ),
  );
  return look;
};

it("opens a refused message with its reason and sends it again", async () => {
  await list([
    template({
      name: "visit_time",
      status: "REJECTED",
      why: "WhatsApp says: Add a few words after it.",
    }),
  ]);
  expect(host.textContent).toContain("Needs a fix");
  await tap("Visit time");
  await tap("Fix it");
  expect(document.querySelector("dialog")!.textContent).toContain(
    "WhatsApp says: Add a few words after it.",
  );
  await write("Hi [Their name], [Your business] will see you on Monday. Bye.");
  await tap("Send again");
  expect(sent[0]).toMatchObject({
    path: "/whatsapp/numbers/n-1/templates/visit_time/en",
    method: "PUT",
  });
});

it("looks again by itself only while WhatsApp is checking", async () => {
  vi.useFakeTimers();
  let look = await list([template()]);
  await act(async () => vi.advanceTimersByTime(LOOK_MS * 2));
  expect(look).not.toHaveBeenCalled();
  look = await list([template({ status: "PENDING" })]);
  await act(async () => vi.advanceTimersByTime(LOOK_MS + 1));
  expect(look).toHaveBeenCalled();
});

it("fills a chosen message by itself and asks only for the rest", async () => {
  const picked = vi.fn();
  await act(async () =>
    root.render(<MessageChoice templates={[template()]} onPick={picked} />),
  );
  expect(host.textContent).toContain("Hi Asha, thank you for contacting");
  await tap("Welcome");
  expect(picked.mock.calls[0][0].name).toBe("welcome");
  expect(
    startValues(template(), { name: "Asha", business: "Example Homes" }),
  ).toEqual(["Asha", "Example Homes"]);
  // No name known: left open, never a made-up one.
  expect(startValues(template(), { name: "", business: null })).toEqual([
    "",
    "",
  ]);
});

it("never welcomes somebody who has already written", () => {
  const other = template({ name: "call_back" });
  expect(fitting([template(), other], true)).toEqual([other]);
  expect(fitting([template(), other], false)).toHaveLength(2);
  // Whatever the team called it; a festival greeting is no welcome.
  const named = template({ name: "lead_welcome" });
  const wishes = template({ name: "festival_greeting" });
  expect(fitting([named, wishes, other], true)).toEqual([wishes, other]);
  // Nothing else approved: better one message than none.
  expect(fitting([template()], true)).toHaveLength(1);
});
