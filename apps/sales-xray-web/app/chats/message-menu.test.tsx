import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ChatMessage } from "./chats-client";
import { MessageMenu, REACTIONS, useBubbleTouch } from "./message-menu";

const message = {
  id: "m1",
  direction: "in",
  kind: "text",
  text: "Can we visit on Saturday?",
  status: "received",
  at: "2026-12-18T05:00:00Z",
} as ChatMessage;

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const draw = (node: ReactNode) => act(async () => root.render(node));
const labels = () =>
  [...document.querySelectorAll("dialog button")].map(
    (node) => node.getAttribute("aria-label") ?? node.textContent,
  );
const press = (name: string) =>
  act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>("dialog button")]
      .find(
        (node) =>
          (node.getAttribute("aria-label") ?? node.textContent) === name,
      )!
      .click(),
  );

it("shows only what the chat takes", async () => {
  const none = () => {};
  await draw(
    <MessageMenu
      message={message}
      onClose={none}
      onReply={none}
      onReact={none}
    />,
  );
  expect(labels()).toEqual([
    ...REACTIONS.map((emoji) => `React ${emoji}`),
    "Reply",
    "Copy",
  ]);
  await draw(<MessageMenu message={message} onClose={none} onReact={none} />);
  expect(labels()).not.toContain("Reply");
  await draw(<MessageMenu message={message} onClose={none} onReply={none} />);
  expect(labels()).toEqual(["Reply", "Copy"]);
});

it("gives a reaction, and takes the same one back", async () => {
  const onReact = vi.fn();
  await draw(
    <MessageMenu message={message} onClose={() => {}} onReact={onReact} />,
  );
  await press("React 👍");
  expect(onReact).toHaveBeenLastCalledWith(message, "👍");
  const reacted = {
    ...message,
    // Theirs is not ours to take back.
    reactions: [
      { emoji: "🙏", direction: "in" as const },
      { emoji: "👍", direction: "out" as const },
    ],
  };
  await draw(
    <MessageMenu message={reacted} onClose={() => {}} onReact={onReact} />,
  );
  await press("React 👍");
  expect(onReact).toHaveBeenLastCalledWith(reacted, "");
  await press("React 🙏");
  expect(onReact).toHaveBeenLastCalledWith(reacted, "🙏");
});

function Held({ act: does }: { act: Parameters<typeof useBubbleTouch>[0] }) {
  return <p {...useBubbleTouch(does)}>Hello</p>;
}
const point = (type: string, x: number, y = 0, pointerType = "touch") =>
  act(async () => {
    const event = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
    });
    Object.defineProperty(event, "pointerType", { value: pointerType });
    host.querySelector("p")!.dispatchEvent(event);
  });

it("opens on a hold, and leaves scrolling, tapping and the mouse alone", async () => {
  const onMenu = vi.fn();
  const onReply = vi.fn();
  await draw(<Held act={{ onMenu, onReply }} />);
  const hold = () => act(async () => void vi.advanceTimersByTime(500));
  await point("pointerdown", 10);
  await hold();
  expect(onMenu).toHaveBeenCalledTimes(1);
  // A scroll, a quick tap, a mouse press: nothing.
  await point("pointerdown", 10);
  await point("pointermove", 12, 40);
  await hold();
  await point("pointerdown", 10);
  await point("pointerup", 10);
  await hold();
  await point("pointerdown", 10, 0, "mouse");
  await hold();
  expect(onMenu).toHaveBeenCalledTimes(1);
  expect(onReply).not.toHaveBeenCalled();
});

it("replies on a swipe to the right, far enough, where replies go", async () => {
  const onMenu = vi.fn();
  const onReply = vi.fn();
  const swipe = async (to: number) => {
    await point("pointerdown", 10);
    await point("pointermove", 40);
    await point("pointermove", to);
    await point("pointerup", to);
  };
  await draw(<Held act={{ onMenu, onReply }} />);
  await swipe(60);
  expect(onReply).not.toHaveBeenCalled();
  await swipe(130);
  expect(onReply).toHaveBeenCalledTimes(1);
  // The bubble is back in its place.
  expect(host.querySelector("p")!.style.transform).toBe("");
  await draw(<Held act={{ onMenu }} />);
  await swipe(130);
  expect(host.querySelector("p")!.style.transform).toBe("");
  expect(onReply).toHaveBeenCalledTimes(1);
});
