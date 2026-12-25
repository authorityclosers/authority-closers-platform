import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  AiFollowUp,
  AiLeadState,
  AiTurnState,
} from "../leads/ai-replies-client";
import { LeadsError } from "../leads/leads-client";
import { AiTurn } from "./ai-turn";
import type { ChatAi } from "./use-chat-ai";

const calls = vi.hoisted(() => ({
  setAiTurn: vi.fn(),
  answerChat: vi.fn(),
  notify: vi.fn(),
  setFollowUp: vi.fn(),
}));
vi.mock("../leads/leads-client", async (original) => ({
  ...(await original<typeof import("../leads/leads-client")>()),
  setFollowUp: calls.setFollowUp,
}));
vi.mock("../leads/ai-replies-client", () => ({
  setAiTurn: calls.setAiTurn,
  answerChat: calls.answerChat,
}));
vi.mock("../notice-center", () => ({ notify: calls.notify }));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const state = (
  turn?: AiTurnState,
  more: Partial<AiLeadState> = {},
): AiLeadState => ({
  channels: ["whatsapp"],
  mode: "auto",
  ready: true,
  available: true,
  handoffs: [],
  ...(turn ? { turns: { whatsapp: turn } } : {}),
  ...more,
});

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.resetAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const stale = vi.fn();
function Chat({ start }: { start: ChatAi }) {
  const [ai, setAi] = useState(start);
  return (
    <AiTurn
      ai={ai}
      leadId="fictional"
      channel="whatsapp"
      onAi={setAi}
      onStale={stale}
    />
  );
}
let round = 0;
const show = (ai: ChatAi) =>
  act(async () => root.render(<Chat key={(round += 1)} start={ai} />));
const button = () => host.querySelector("button");
const line = () => host.querySelector("[data-who]");

it("says AI is answering, and a person takes over and gives it back", async () => {
  calls.setAiTurn.mockResolvedValueOnce(
    state({ who: "person", why: "took_over", state: "quiet" }),
  );
  await show(state({ who: "ai", state: "ai" }));
  expect(line()?.textContent).toBe("AI is answeringTake over");
  await act(async () => button()?.click());
  expect(calls.setAiTurn).toHaveBeenCalledExactlyOnceWith(
    "fictional",
    "whatsapp",
    "person",
  );
  expect(line()?.textContent).toBe("You are answeringGive back to AI");
  calls.setAiTurn.mockResolvedValueOnce(state({ who: "ai", state: "quiet" }));
  await act(async () => button()?.click());
  expect(calls.setAiTurn).toHaveBeenLastCalledWith(
    "fictional",
    "whatsapp",
    "ai",
  );
  expect(line()?.textContent).toBe("AI is answeringTake over");
});

it("says when AI comes back, and one tap keeps the chat", async () => {
  const at = new Date();
  at.setHours(16, 12, 0, 0);
  calls.answerChat.mockResolvedValue(
    state({ who: "person", state: "waiting_for_person", why: "keep" }),
  );
  await show(
    state({
      who: "person",
      state: "person",
      backAt: at.toISOString(),
      newestId: "m7",
    }),
  );
  expect(line()?.textContent).toMatch(
    /^AI comes back at 4:12\s?pmKeep it with me$/i,
  );
  await act(async () => button()?.click());
  expect(calls.answerChat).toHaveBeenCalledExactlyOnceWith(
    "fictional",
    "whatsapp",
    "keep",
    "m7",
  );
  expect(line()?.textContent).toBe("Waiting for youNo reply needed");
});

it("says that they changed a message that was answered", async () => {
  await show(state({ who: "ai", state: "waiting_for_person", why: "changed" }));
  expect(line()?.textContent).toContain(
    "Waiting for you: they changed a message",
  );
});

it("says what waits for a person in every mode, and lets them be done", async () => {
  for (const mode of ["auto", "suggest", "off"] as const) {
    await show(
      state(
        {
          who: "person",
          state: "waiting_for_person",
          why: "price",
          newestId: "m9",
        },
        { mode },
      ),
    );
    expect(line()?.textContent).toBe("Waiting for you: priceNo reply needed");
  }
  calls.answerChat.mockResolvedValue(
    state({ who: "person", state: "quiet" }, { mode: "off" }),
  );
  await act(async () => button()?.click());
  expect(calls.answerChat).toHaveBeenLastCalledWith(
    "fictional",
    "whatsapp",
    "done",
    "m9",
  );
  // The line stays in its place, so nothing under it moves.
  expect(line()?.textContent).toBe("You are answering");
});

describe("a call they asked for that is not set yet", () => {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(11, 0, 0, 0);
  const at = tomorrow.toISOString();
  const waits = (followUp: Partial<AiFollowUp> = {}) =>
    state(
      { who: "person", state: "waiting_for_person", newestId: "m9" },
      {
        mode: "suggest",
        followUp: {
          whatsapp: { at, label: "", revision: 4, why: "asked", ...followUp },
        },
      },
    );
  const done = state({ who: "person", state: "quiet" }, { mode: "suggest" });
  /** A sheet that goes takes a moment. */
  const sheet = async () => {
    await act(() => new Promise((next) => setTimeout(next, 450)));
    return document.querySelector("dialog[open]");
  };
  const press = (words: string) =>
    act(async () =>
      [...document.querySelectorAll("button")]
        .find((one) => one.textContent === words)!
        .click(),
    );

  it("is asked about once before the chat is done", async () => {
    calls.answerChat.mockResolvedValue(done);
    calls.setFollowUp.mockResolvedValue({});
    await show(waits());
    await press("No reply needed");
    expect(calls.answerChat).not.toHaveBeenCalled();
    expect((await sheet())?.textContent).toContain(
      "Set the call for tomorrow, 11:00\u00a0am?",
    );
    await press("Set the call");
    expect(calls.setFollowUp).toHaveBeenCalledExactlyOnceWith(
      { lead_id: "fictional", revision: 4 },
      new Date(at),
      expect.any(String),
    );
    expect(calls.answerChat).toHaveBeenCalledExactlyOnceWith(
      "fictional",
      "whatsapp",
      "done",
      "m9",
    );
    expect(await sheet()).toBeNull();
  });

  it("lets the chat be done without it", async () => {
    calls.answerChat.mockRejectedValueOnce(new Error("line"));
    calls.answerChat.mockResolvedValue(done);
    await show(waits());
    await press("No reply needed");
    await press("No, don’t set it");
    expect(calls.setFollowUp).not.toHaveBeenCalled();
    expect(calls.answerChat).toHaveBeenCalledOnce();
    // That didn't go: tapped again, it isn't asked a second time.
    await press("No reply needed");
    expect(calls.answerChat).toHaveBeenCalledTimes(2);
  });

  it("keeps the chat open when the call could not be set", async () => {
    calls.setFollowUp.mockRejectedValue(new LeadsError("Changed.", 409));
    await show(waits());
    await press("No reply needed");
    await press("Set the call");
    expect(calls.answerChat).not.toHaveBeenCalled();
    expect(calls.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Follow-up not set",
        message: "Changed.",
      }),
    );
    expect(stale).toHaveBeenCalledOnce();
  });

  it("asks nothing about our own promise, or a time that has passed", async () => {
    calls.answerChat.mockResolvedValue(done);
    for (const other of [
      { why: "promised" as const },
      { at: new Date(Date.now() - 60_000).toISOString() },
    ]) {
      await show(waits(other));
      await press("No reply needed");
      expect(await sheet()).toBeNull();
    }
    expect(calls.answerChat).toHaveBeenCalledTimes(2);
  });
});

it("says since when they wait", async () => {
  const since = new Date(Date.now() - 12 * 60_000 - 5000).toISOString();
  await show(
    state({
      who: "person",
      state: "waiting_for_person",
      why: "price",
      waitingSince: since,
    }),
  );
  expect(line()?.textContent).toBe(
    "Waiting for you: price12 minNo reply needed",
  );
});

it("names the teammate who has the chat, and who writes in it now", async () => {
  await show(state({ who: "person", why: "wrote", name: "Asha Fictional" }));
  expect(line()?.textContent).toContain("Asha Fictional is answering");
  await show(state({ who: "ai", state: "ai", writing: "Asha Fictional" }));
  expect(line()?.textContent).toBe("Asha Fictional is writing");
});

it("does one thing however often it is tapped", async () => {
  let done: (value: AiLeadState) => void = () => {};
  calls.setAiTurn.mockReturnValue(
    new Promise<AiLeadState>((resolve) => {
      done = resolve;
    }),
  );
  await show(state({ who: "ai", state: "ai" }));
  await act(async () => button()?.click());
  await act(async () => button()?.click());
  expect(calls.setAiTurn).toHaveBeenCalledOnce();
  expect(button()?.getAttribute("aria-busy")).toBe("true");
  await act(async () => done(state({ who: "person", state: "quiet" })));
  expect(line()?.textContent).toBe("You are answeringGive back to AI");
});

it("keeps its place while it is read, and never offers AI where it can't", async () => {
  await show(undefined);
  expect(host.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
  for (const quiet of [
    state({ who: "ai" }, { mode: "suggest" }),
    state({ who: "ai" }, { available: false }),
    state({ who: "ai" }, { paused: true }),
    state({ who: "ai" }, { channels: ["messenger"] }),
  ]) {
    await show(quiet);
    expect(line()?.textContent).toBe("You are answering");
  }
  await show(null);
  expect(host.textContent).toBe("");
  await show(state());
  expect(host.textContent).toBe("");
});

it("says it plainly when the tap came too late, and reads again", async () => {
  calls.answerChat.mockRejectedValue(
    new LeadsError("They wrote again. Read it first.", 409),
  );
  await show(
    state({ who: "person", state: "waiting_for_person", newestId: "m1" }),
  );
  await act(async () => button()?.click());
  expect(calls.notify).toHaveBeenCalledWith(
    expect.objectContaining({
      tone: "info",
      title: "They wrote again. Read it first.",
    }),
  );
  expect(stale).toHaveBeenCalled();
  expect(line()?.textContent).toBe("Waiting for youNo reply needed");
});
