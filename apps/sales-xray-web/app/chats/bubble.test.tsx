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
    "Ask them to write it again.",
  );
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
