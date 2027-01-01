import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MentorComposer, type Recognition } from "./mentor-composer";
import { SLOW_START_MS, SURELY_OPEN_MS } from "./use-dictation";

const notices = vi.hoisted(() => vi.fn());
vi.mock("../notice-center", () => ({ notify: notices }));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
const recognitions: Array<Recognition & { abort: ReturnType<typeof vi.fn> }> =
  [];
const latest = () => recognitions.at(-1)!;
const send = vi.fn();
beforeEach(() => {
  recognitions.length = 0;
  send.mockClear();
  notices.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  class Speech {
    lang = "";
    continuous = false;
    interimResults = false;
    onresult: Recognition["onresult"] = null;
    onerror: Recognition["onerror"] = null;
    onend: Recognition["onend"] = null;
    start = vi.fn();
    abort = vi.fn();
    constructor() {
      recognitions.push(this);
    }
  }
  vi.stubGlobal("SpeechRecognition", Speech);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const button = (label: string) =>
  Array.from(host.querySelectorAll("button")).find(
    (item) =>
      item.getAttribute("aria-label") === label || item.textContent === label,
  )!;
async function mount() {
  await act(async () => root.render(<MentorComposer onSend={send} />));
}
async function click(label: string) {
  await act(async () => button(label).click());
}
async function type(text: string) {
  const input = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function submit() {
  await act(async () => {
    host
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

it("lets the seller review and correct speech before sending; never auto-sends", async () => {
  await mount();
  await type("My buyer");
  await click("Speak question");
  expect(latest().lang).toBe("hi-IN");
  await act(async () =>
    latest().onresult?.({ results: [[{ transcript: "price is high" }]] }),
  );
  expect(send).not.toHaveBeenCalled();
  expect(host.querySelector("textarea")!.value).toBe("My buyer price is high");
  await type("My buyer compared two offers");
  await submit();
  expect(send).toHaveBeenCalledExactlyOnceWith("My buyer compared two offers");
  expect(latest().abort).toHaveBeenCalledOnce();
});

it("puts the keyboard away with a sent question on a phone, and keeps the box ready on a computer", async () => {
  const phone = (yes: boolean) =>
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width: 899.98px") && yes,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  phone(true);
  await mount();
  const box = host.querySelector("textarea")!;
  await act(async () => box.focus());
  await type("My buyer wants a discount");
  await submit();
  expect(send).toHaveBeenCalledOnce();
  expect(document.activeElement).not.toBe(box);
  phone(false);
  await act(async () => root.render(null));
  await mount();
  const wide = host.querySelector("textarea")!;
  await act(async () => wide.focus());
  await type("And a second offer");
  await submit();
  expect(document.activeElement).toBe(wide);
});
it("keeps a typed draft when microphone permission fails", async () => {
  await mount();
  await type("Keep these words");
  await click("Speak question");
  await act(async () => latest().onerror?.());
  expect(host.querySelector("textarea")!.value).toBe("Keep these words");
  expect(notices).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
  await submit();
  expect(send).toHaveBeenCalledWith("Keep these words");
});

it("supports text without browser speech and never starts speech automatically", async () => {
  vi.stubGlobal("SpeechRecognition", undefined);
  await mount();
  await click("Speak question");
  expect(notices).toHaveBeenCalledOnce();
  await type("A typed question");
  await submit();
  expect(send).toHaveBeenCalledWith("A typed question");
});

it("says the microphone is still opening until it really listens", async () => {
  vi.useFakeTimers();
  try {
    await mount();
    const says = () => host.querySelector('[role="status"]')!.textContent;
    await click("Speak question");
    // Open at once: nothing about waiting is ever shown.
    await act(async () => latest().onstart?.());
    await act(async () => vi.advanceTimersByTime(SLOW_START_MS * 2));
    expect(says()).toContain("Listening…");
    await click("Stop microphone");
    // A phone's first tap asks for the microphone first.
    await click("Speak question");
    await act(async () => vi.advanceTimersByTime(SLOW_START_MS));
    expect(says()).toBe("Opening the microphone…");
    await act(async () => latest().onstart?.());
    expect(says()).toContain("Listening…");
    await click("Stop microphone");
    // Where nothing says that it is open, the wait still ends.
    await click("Speak question");
    await act(async () => vi.advanceTimersByTime(SLOW_START_MS));
    expect(says()).toBe("Opening the microphone…");
    await act(async () => vi.advanceTimersByTime(SURELY_OPEN_MS));
    expect(says()).toContain("Listening…");
  } finally {
    vi.useRealTimers();
  }
});

it("stops on language change/unmount and ignores a late result after Stop", async () => {
  await mount();
  const select = host.querySelector("select")!;
  await act(async () => {
    select.value = "mr-IN";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await click("Speak question");
  expect(latest().lang).toBe("mr-IN");
  const late = latest().onresult;
  await click("Stop microphone");
  await act(async () => late?.({ results: [[{ transcript: "late" }]] }));
  expect(host.querySelector("textarea")!.value).toBe("");
  await click("Speak question");
  const last = latest();
  await act(async () => root.render(<div />));
  expect(last.abort).toHaveBeenCalledOnce();
});

it("hides an unsupported chat mic, explains it once and keeps editable typing", async () => {
  sessionStorage.clear();
  vi.stubGlobal("SpeechRecognition", undefined);
  await act(async () => root.render(<MentorComposer compact onSend={send} />));
  expect(button("Speak question")).toBeUndefined();
  expect(button("Send")).toBeUndefined();
  expect(notices).toHaveBeenCalledOnce();
  await type("Typed without a mic");
  expect(button("Send")).toBeDefined();
  await submit();
  expect(send).toHaveBeenCalledWith("Typed without a mic");
  await act(async () => root.render(<div />));
  await act(async () => root.render(<MentorComposer compact onSend={send} />));
  expect(notices).toHaveBeenCalledOnce();
});

it("cancels voice back to the original draft and follows the reply-language picker", async () => {
  await act(async () =>
    root.render(<MentorComposer compact voiceLanguage="mr-IN" onSend={send} />),
  );
  // Typing hides the mic, as on ChatGPT's phone app (owner, 16 Dec 2026).
  await type("Typed first");
  expect(button("Speak question")).toBeUndefined();
  expect(button("Send")).toBeDefined();
  await type("");
  await click("Speak question");
  expect(latest().lang).toBe("mr-IN");
  await act(async () =>
    latest().onresult?.({ results: [[{ transcript: "spoken addition" }]] }),
  );
  expect(host.querySelector("textarea")!.value).toContain("spoken addition");
  await click("Cancel");
  expect(host.querySelector("textarea")!.value).toBe("");
  expect(send).not.toHaveBeenCalled();
  await click("Speak question");
  const previous = latest();
  await act(async () =>
    root.render(<MentorComposer compact voiceLanguage="en-IN" onSend={send} />),
  );
  expect(previous.abort).toHaveBeenCalledOnce();
});

it("uses recognition Stop to receive final words without sending automatically", async () => {
  await act(async () => root.render(<MentorComposer compact onSend={send} />));
  await click("Speak question");
  latest().stop = vi.fn();
  await click("Stop microphone");
  expect(latest().stop).toHaveBeenCalledOnce();
  await act(async () =>
    latest().onresult?.({ results: [[{ transcript: "final words" }]] }),
  );
  expect(host.querySelector("textarea")!.value).toBe("final words");
  expect(send).not.toHaveBeenCalled();
});

it("explains speech processing after iPhone dictation while the question is editable", async () => {
  vi.stubGlobal("Capacitor", { getPlatform: () => "ios" });
  await mount();
  await click("Speak question");
  await act(async () =>
    latest().onresult?.({ results: [[{ transcript: "A question" }]] }),
  );
  await act(async () => latest().onend?.());
  expect(host.textContent).toContain(
    "Apple may process your speech. Edit your question before sending it.",
  );
  expect(send).not.toHaveBeenCalled();
});
