import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Progress } from "../acquisition-client";
import { storyHref } from "../acquisition-client";
import { callIdFromPath, storyIdFromPath, storyPath } from "../analysis-routes";
import { CallStory, dayGone, dayWords, type StoryActions } from "./call-story";
import type { StoryStep } from "./story-steps";
import { standingOf, StoryWait } from "./story-wait";
import { STRETCHES, type Land } from "./voice-land";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let box: HTMLElement;
const cleanup = () => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
};
const render = (element: ReactElement) => {
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() => root!.render(element));
};
const nameOf = (item: Element) =>
  (item.getAttribute("aria-label") ?? item.textContent ?? "").trim();
const all = (what: "a" | "button", name: string) =>
  [...box.querySelectorAll<HTMLElement>(what)].filter(
    (item) => !item.ariaHidden && nameOf(item) === name,
  );
const press = (name: string) =>
  act(() => {
    const [found] = all("button", name);
    if (!found) throw new Error(`no button "${name}"`);
    found.click();
  });
const key = (name: string) =>
  act(() => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true }),
    );
  });
const touch = (kind: "touchstart" | "touchend", x: number, y: number) => {
  const event = new Event(kind, { bubbles: true });
  const finger = [{ clientX: x, clientY: y }];
  Object.assign(event, { touches: finger, changedTouches: finger });
  act(() => {
    box.querySelector("main")!.dispatchEvent(event);
  });
};
const swipe = (from: number, to: number) => {
  touch("touchstart", from, 300);
  touch("touchend", to, 310);
};

const ID = "00000000-0000-4000-8000-000000000078";
const land: Land = {
  seller: new Array<number>(STRETCHES).fill(0.5),
  customer: new Array<number>(STRETCHES).fill(0.3),
  durationMs: 60_000,
};
const steps: StoryStep[] = [
  {
    key: "result",
    tone: "open",
    title: "They are still deciding",
    named: true,
    meaning: "He will ask his partner.",
    money: null,
    next: { text: "Send the summary", date: null },
  },
  {
    key: "moment",
    title: "The price",
    decided: true,
    heard: {
      words: "We are at two lakh",
      side: "seller",
      startMs: 14_000,
      endMs: 16_000,
    },
    why: "The price came first.",
  },
  {
    key: "next",
    title: "Send the summary",
    who: "seller",
    date: null,
    heard: null,
  },
];
const show = (actions: StoryActions = {}, onLeave = vi.fn()) => {
  render(
    <CallStory
      steps={steps}
      land={land}
      name="Amit"
      people={{ customer: null, seller: null }}
      audioSrc="/call.mp3"
      reportHref={`/analysis/calls/${ID}`}
      actions={actions}
      onLeave={onLeave}
      still
    />,
  );
  return { onLeave };
};
const heading = () => box.querySelector("h1")!.textContent;

beforeEach(() => window.history.replaceState(null, "", "/"));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("moving through the story", () => {
  it("goes on by the button, the arrow keys and a swipe", async () => {
    show();
    expect(heading()).toBe("They are still deciding");
    press("See what decided it");
    expect(heading()).toContain("We are at two lakh");
    key("ArrowRight");
    expect(heading()).toBe("Send the summary");
    // The last step has no further one.
    key("ArrowRight");
    expect(heading()).toBe("Send the summary");
    swipe(200, 180);
    expect(heading()).toBe("Send the summary");
    await act(async () => {
      window.history.replaceState({ sxStory: 1 }, "");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(heading()).toContain("We are at two lakh");
    swipe(300, 100);
    expect(heading()).toBe("Send the summary");
  });

  it("leaves from the first step, and keeps the full report on every step", () => {
    const { onLeave } = show();
    for (const link of all("a", "Full report"))
      expect(link.getAttribute("href")).toBe(`/analysis/calls/${ID}`);
    press("Back");
    expect(onLeave).toHaveBeenCalledOnce();
    press("See what decided it");
    expect(all("a", "Full report").length).toBeGreaterThan(0);
  });

  it("plays the call from the second it speaks of, and only on a tap", () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockResolvedValue();
    show();
    press("See what decided it");
    expect(play).not.toHaveBeenCalled();
    press("Hear it");
    expect(play).toHaveBeenCalledOnce();
    expect(box.querySelector("audio")!.currentTime).toBe(14);
    expect(all("button", "Pause")).toHaveLength(1);
  });

  it("offers only what can be done for the call", () => {
    window.history.replaceState({ sxStory: 2 }, "");
    const followUp = vi.fn();
    show({ followUp, whatsapp: "https://wa.me/0" });
    press("Set follow-up");
    expect(followUp).toHaveBeenCalledOnce();
    expect(all("a", "WhatsApp")).toHaveLength(1);
    expect(all("a", "Call")).toHaveLength(0);
    cleanup();
    show();
    expect(all("button", "Set follow-up")).toHaveLength(0);
    expect(all("a", "WhatsApp")).toHaveLength(0);
  });
});

describe("the wait", () => {
  const at = (more: Partial<Progress>): Progress => ({
    state: "processing",
    local_state: null,
    failure_code: null,
    has_report: false,
    automatic_progression: true,
    stages: [],
    run_state: "working",
    ...more,
  });
  const wait = (progress: Progress) =>
    render(
      <StoryWait
        callId={ID}
        progress={progress}
        name={null}
        reportHref={`/analysis/calls/${ID}`}
        actions={{}}
        onLeave={vi.fn()}
        words={null}
        still
      />,
    );

  it("says the step the server is on, and no percentage", () => {
    wait(at({ current_stage: "C2" }));
    expect(heading()).toBe("Listening to your call");
    expect(box.querySelector("[role=status]")!.textContent).toBe(
      "Usually 2 to 3 minutes",
    );
    expect(box.textContent).not.toContain("%");
    cleanup();
    wait(at({ current_stage: "C5" }));
    expect(heading()).toBe("Writing your report");
  });

  it("says what is so when no report comes", () => {
    wait(at({ run_state: "failed", failure_code: "conversation_deadline" }));
    expect(heading()).toBe("This call has no report yet");
    expect(box.querySelector("[role=status]")).toBeNull();
    cleanup();
    wait(
      at({
        run_state: "failed",
        ai_skip: {
          level: "auto",
          reason: "no_conversation",
          stopped_before: "C4",
          can_upgrade: false,
        },
      }),
    );
    expect(heading()).toBe("Nobody talked");
  });

  it("never says that it goes on when nothing runs", () => {
    const ready = {
      state: "ready",
      local_state: "completed",
      automatic_progression: false,
    } as const;
    // The server says "queued" of a call whose analysis nobody accepted.
    wait(at({ ...ready, run_state: "queued" }));
    expect(heading()).toBe("Not started yet");
    expect(box.textContent).not.toContain("goes on by itself");
    cleanup();
    wait(at({ current_stage: "C4", failure_code: "budget_cap_reached" }));
    expect(heading()).toBe("Waiting for AI budget");
    expect(box.textContent).not.toContain("minutes");
    // Older servers give no run state: held is held.
    expect(
      standingOf(at({ ...ready, state: "held", run_state: undefined })),
    ).toBe("stopped");
    expect(standingOf(at({ run_state: "queued" }))).toBe("going");
  });

  it("follows the full report of a short call once somebody asked for it", () => {
    const ai_skip = {
      level: "auto",
      reason: "short_call",
      stopped_before: "C4",
      can_upgrade: true,
    } as const;
    expect(standingOf(at({ ai_skip, run_state: "failed" }))).toBe("skipped");
    expect(standingOf(at({ ai_skip, run_state: "working" }))).toBe("going");
  });
});

describe("the story's address", () => {
  it("is its own, beside the report's", () => {
    expect(storyPath(ID)).toBe(`/analysis/calls/${ID}/story`);
    expect(storyIdFromPath(storyPath(ID))).toBe(ID);
    expect(storyIdFromPath(`/analysis/calls/${ID}`)).toBeNull();
    expect(callIdFromPath(storyPath(ID))).toBeNull();
  });
  it("is not used where only the report can be shown", () => {
    expect(storyHref(ID)).toBe(storyPath(ID));
    expect(storyHref(ID, "/embedded?x=1")).toBe(`/embedded?x=1&call=${ID}`);
  });
});

describe("a promised day", () => {
  it("reads as a person says it, and stays as told when it is no date", () => {
    expect(dayWords("Sat 7 Nov · 3:00 pm")).toBe("Sat 7 Nov · 3:00 pm");
    const now = new Date(2026, 11, 26, 12);
    expect(dayWords("2026-12-27", now)).toBe("Tomorrow");
    expect(dayWords("2025-06-03", now)).toMatch(/^Tuesday,? 3 June 2025$/);
  });
  it("knows when it lies behind us", () => {
    const now = new Date(2026, 11, 26, 12);
    expect(dayGone("2026-12-25", now)).toBe(true);
    expect(dayGone("2026-12-26", now)).toBe(false);
    expect(dayGone("2026-12-26T09:00", now)).toBe(true);
    expect(dayGone("Friday", now)).toBe(false);
  });
});
