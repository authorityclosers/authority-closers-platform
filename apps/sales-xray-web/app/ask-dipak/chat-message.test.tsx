// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ChatMessage, wordsToSay } from "./chat-message";
import type { ChatMessage as Message } from "./chat-state";
import { forgetVideos } from "./lesson-videos";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const QUICK =
  "When a buyer says the price is too high, do not offer a discount.\n\n" +
  "Calmly ask: ‘What are you comparing this amount with?’ Decide the next step after hearing their answer.";
const lesson: Message = {
  id: "reply",
  role: "assistant",
  text: `${QUICK}\n\nBetter thinking: First understand the comparison.`,
  source: "approved",
  lesson_id: "PB03",
  language: "en",
};

let host: HTMLDivElement;
let root: Root;
let videos: Record<string, unknown>;
beforeEach(() => {
  videos = {};
  forgetVideos();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ videos }))),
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
const show = (message: Message, reveal = false) =>
  act(async () =>
    root.render(
      <ChatMessage
        message={message}
        mode="chat"
        active
        reveal={reveal}
        busy={false}
        onSuggestion={() => undefined}
        onOther={() => undefined}
      />,
    ),
  );

it("sets the words to say word for word on their own, and changes none of them", async () => {
  await show(lesson);
  expect(host.querySelector("strong")!.textContent).toBe(
    "‘What are you comparing this amount with?’",
  );
  const flat = (text: string) => text.replace(/\s+/g, "");
  expect(flat(host.querySelector("article")!.textContent!)).toContain(
    flat(QUICK),
  );
});

it("finds the words in every script, and none where a lesson quotes nothing to say", () => {
  const cut = (text: string) => {
    const at = wordsToSay(text);
    return at && text.slice(...at);
  };
  expect(
    cut("शांत होकर पूछिए: ‘बिल्कुल। किस हिस्से पर सोचना है?’ फिर सुनिए।"),
  ).toBe("‘बिल्कुल। किस हिस्से पर सोचना है?’");
  expect(cut("शांत होकर पूछिए: “किसके comparison में ज्यादा है?” फिर")).toBe(
    "“किसके comparison में ज्यादा है?”",
  );
  expect(cut("‘I’ll think about it’ may mean many things.")).toBeNull();
  expect(cut("Set the date: Friday at five.")).toBeNull();
});

it("plays the lesson's video under its answer only when the server has one", async () => {
  await show(lesson);
  expect(host.querySelector("[data-lesson-video]")).toBeNull();
  await act(async () => root.unmount());
  forgetVideos();
  videos = {
    PB03: { src: "/media/a.mp4", poster: "/media/a.jpg", seconds: 60 },
  };
  root = createRoot(host);
  await show(lesson);
  await act(async () => undefined);
  expect(
    host.querySelector('[data-lesson-video="PB03"] button'),
  ).not.toBeNull();
  // An answer made by the AI is no lesson: no video.
  await show({ ...lesson, source: "ai" });
  expect(host.querySelector("[data-lesson-video]")).toBeNull();
});
