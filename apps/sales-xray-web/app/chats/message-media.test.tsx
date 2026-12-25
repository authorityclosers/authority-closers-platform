// @vitest-environment happy-dom
/** Voice notes and videos: their length once they are looked at, never a sound. */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { toMessage } from "./chats-client";
import { MessageMedia } from "./message-media";

let host: HTMLElement;
let root: Root;
let watched: Map<Element, (seen: boolean) => void>;
const play = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  watched = new Map();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      mine: Element[] = [];
      constructor(readonly tell: (entries: object[]) => void) {}
      observe(target: Element) {
        this.mine.push(target);
        watched.set(target, (isIntersecting) =>
          this.tell([{ target, isIntersecting }]),
        );
      }
      disconnect() {
        for (const target of this.mine) watched.delete(target);
      }
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const chat = () =>
  act(() =>
    root.render(
      Array.from({ length: 40 }, (_, at) => (
        <MessageMedia
          key={at}
          channel="whatsapp"
          message={toMessage({
            id: `m-${at}`,
            direction: "in",
            kind: at % 2 ? "video" : "audio",
            text: null,
            status: "received",
            at: "2026-12-18T08:12:00Z",
          })}
        />
      )),
    ),
  );
const players = () => [
  ...host.querySelectorAll<HTMLMediaElement>("audio, video"),
];
/** The ones that ask the server for anything. */
const asking = () =>
  players()
    .filter((one) => one.getAttribute("preload") !== "none")
    .map((one) => one.getAttribute("src")?.split("/").at(-1));
const look = (at: number, seen: boolean) =>
  act(() => watched.get(players()[at])?.(seen));
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

it("reads the length of the ones in view only, and never starts a sound", () => {
  chat();
  expect(players()).toHaveLength(40);
  expect(asking()).toEqual([]);
  for (const at of [37, 38, 39]) look(at, true);
  // Passed by while scrolling: nothing is read for it.
  look(20, true);
  look(20, false);
  wait(1_000);
  expect(asking()).toEqual(["m-37", "m-38", "m-39"]);
  for (const at of [37, 38, 39])
    expect(players()[at].getAttribute("preload")).toBe("metadata");
  // Looked at again: it stands as it is, and is watched no more.
  expect(watched.size).toBe(37);
  expect(play).not.toHaveBeenCalled();
  expect(host.querySelector("[autoplay]")).toBeNull();
});

it("waits for play where the browser can't tell what is in view", () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  chat();
  wait(1_000);
  expect(asking()).toEqual([]);
});
