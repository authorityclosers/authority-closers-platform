// @vitest-environment happy-dom
/** What a message says of itself: changed, taken back, played, or no message. */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import type { WaMessage } from "../leads/whatsapp-client";
import { Bubble } from "./bubble";
import { toMessage } from "./chats-client";

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement("ul"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const show = (more: Partial<WaMessage>) => {
  const message = toMessage({
    id: "m-1",
    direction: "in",
    kind: "text",
    text: "3 BHK",
    status: "received",
    at: "2026-12-18T08:12:00Z",
    ...more,
  });
  act(() =>
    root.render(<Bubble channel="whatsapp" message={message} first last />),
  );
  return host.textContent;
};
const ticks = () =>
  host.querySelector('[role="img"]')?.getAttribute("aria-label");

it("says a message was edited beside its new words", () => {
  expect(show({ edited: true })).toMatch(/^3 BHKEdited/);
  expect(show({})).not.toContain("Edited");
});

it("says a message was deleted, and shows nothing of it", () => {
  const gone = { deleted: true, text: null };
  expect(show(gone)).toContain("They deleted this message");
  expect(show({ ...gone, kind: "image", filename: "a.jpg" })).not.toMatch(
    /Photo|a\.jpg/,
  );
  expect(host.querySelector("img, button")).toBeNull();
  expect(show({ ...gone, direction: "out", status: "read" })).toContain(
    "You deleted this message",
  );
  expect(ticks()).toBeUndefined();
});

it("names an order and a form's answers over their words", () => {
  expect(
    show({ kind: "unsupported", what: "order", text: "2 × CHAIR-1" }),
  ).toMatch(/^Order2 × CHAIR-1/);
  expect(
    show({ kind: "interactive", what: "form", text: "Visit day: Monday" }),
  ).toMatch(/^FormVisit day: Monday/);
  expect(host.textContent).not.toContain("can't show");
});

it("says what to do about something WhatsApp keeps to itself", () => {
  const kept = { kind: "unsupported", text: null };
  expect(show({ ...kept, what: "poll" })).toContain("They sent a poll.");
  expect(show({ ...kept, what: "unshown" })).toContain(
    "Ask them what changed.",
  );
  // They took it back: nobody asks them to write it again.
  expect(show({ ...kept, what: "revoked" })).toMatch(
    /^They deleted a message\. WhatsApp doesn't say which one\./,
  );
  expect(host.textContent).not.toContain("Ask them");
  expect(show(kept)).toContain("this app can't show");
  // Taken back before it came: no name over it.
  expect(show({ ...kept, what: "edit", deleted: true })).toMatch(
    /^They deleted this message/,
  );
});

it("says when they played our voice note", () => {
  const voice = { direction: "out" as const, kind: "audio", text: null };
  show({ ...voice, status: "read", played: true });
  expect(ticks()).toBe("Played");
  show({ ...voice, status: "read" });
  expect(ticks()).toBe("Read");
});

it("draws the answers to tap under our message, and their tap as their answer", () => {
  act(() =>
    show({
      direction: "out",
      kind: "interactive",
      text: "What would you like?",
      status: "sent",
      options: [{ title: "Price list" }, { title: "Call me" }],
    }),
  );
  const answers = host.querySelector('[aria-label="Answers they can tap"]')!;
  expect(answers.querySelectorAll("li")).toHaveLength(2);
  expect(answers.querySelector("button")).toBeNull();
  act(() =>
    show({
      kind: "interactive",
      text: "Price list",
      line: "All flats",
      replyTo: {
        id: "q",
        direction: "out",
        kind: "interactive",
        text: "What would you like?",
      },
    }),
  );
  expect(host.textContent).toContain("What would you like?");
  expect(host.textContent).toContain("Price list");
  expect(host.textContent).toContain("All flats");
  expect(host.textContent).not.toContain("Something this app can't show");
});

it("says the name on a contact card once, with its number to call", () => {
  const words = show({
    kind: "contacts",
    text: "Asha Fictional",
    contacts: [{ name: "Asha Fictional", phones: ["+91 90000 00001"] }],
  });
  expect(words?.split("Asha Fictional")).toHaveLength(2);
  expect(host.querySelector("a")?.getAttribute("href")).toBe(
    "tel:+919000000001",
  );
});

it("shows words between stars bold, and leaves other stars alone", () => {
  const bold = (text: string) => {
    show({ text });
    return [...host.querySelectorAll("p strong")].map((one) => one.textContent);
  };
  expect(bold("This is *very urgent*, *please* call")).toEqual([
    "very urgent",
    "please",
  ]);
  expect(host.querySelector("p")?.textContent).toBe(
    "This is very urgent, please call",
  );
  for (const text of [
    "2 * 3 * 4",
    "2*3*4",
    "* one\n* two",
    "*not\nthis*",
    "**",
    "https://shop.example/a*b*c and (https://shop.example/(*d*))",
  ]) {
    expect(bold(text)).toEqual([]);
    expect(host.querySelector("p")?.textContent).toBe(text);
  }
  expect(host.querySelector("a")?.getAttribute("href")).toBe(
    "https://shop.example/a*b*c",
  );
  // A link or a number inside the stars is still one to tap.
  expect(bold("*see https://shop.example/a* now")).toEqual([
    "see https://shop.example/a",
  ]);
  expect(host.querySelector("a")?.getAttribute("href")).toBe(
    "https://shop.example/a",
  );
});

it("shows bold beside Hindi and Marathi words, emoji and dashes, as WhatsApp does", () => {
  const bold = (text: string) => {
    show({ text });
    return [...host.querySelectorAll("p strong")].map((one) => one.textContent);
  };
  expect(bold("कृपया *आज ही*। नक्की *या*॥")).toEqual(["आज ही", "या"]);
  expect(bold("🔥*Offer*🔥 ❤️*Diwali*❤️ 1️⃣*Flat*")).toEqual([
    "Offer",
    "Diwali",
    "Flat",
  ]);
  expect(bold("*Price*- ₹500, *Rent*… “*Now*” /*here*/")).toEqual([
    "Price",
    "Rent",
    "Now",
    "here",
  ]);
  // Inside a word, in these letters too, a star is a star.
  for (const text of ["की*ती*", "*की*ती", "₹500* now, more* later", "XX*12*34"])
    expect(bold(text)).toEqual([]);
});

it("never cuts a link at a star, and still ends bold after one", () => {
  for (const address of [
    "https://shop.example/a*-b",
    "https://shop.example/a*,b",
  ]) {
    show({ text: `*see ${address} now` });
    expect(host.querySelector("a")?.getAttribute("href")).toBe(address);
    expect(host.querySelector("p strong")).toBeNull();
  }
  show({ text: "*see https://shop.example/a*, now" });
  expect(host.querySelector("p strong")?.textContent).toBe(
    "see https://shop.example/a",
  );
  expect(host.querySelector("a")?.getAttribute("href")).toBe(
    "https://shop.example/a",
  );
});

it("shows a contact card without a name, without a number, or with one twice", () => {
  const card = (name: string, phones: string[]) =>
    show({ kind: "contacts", text: name, contacts: [{ name, phones }] });
  // The server names it by its number then: said once, to call.
  expect(card("+91 90000 00001", ["+91 90000 00001"])).toMatch(
    /^Contact\+91 90000 00001(?!\d*\+91)/,
  );
  expect(card("Asha Fictional", [])).toMatch(/^Asha Fictional/);
  expect(host.querySelector("a")).toBeNull();
  card("Asha Fictional", ["+91 90000 00001", "+91 90000 00001"]);
  expect(host.querySelectorAll("a")).toHaveLength(1);
});
