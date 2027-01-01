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
const line = () => host.querySelector("[data-tone]");
/** The words alone: the seats have signs and letters. */
const words = () => host.querySelector("[role=status]")?.textContent;
const seat = (name: string) =>
  host.querySelector<HTMLButtonElement>(`[role=radio][aria-label="${name}"]`);
const lit = () =>
  host
    .querySelector("[role=radio][aria-checked=true]")
    ?.getAttribute("aria-label");
const light = () =>
  host.querySelector("[data-turn]")?.getAttribute("data-turn");
const tap = (what: string) =>
  act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        `[data-sx-feature="chats_ai_turn"][data-sx-value="${what}"]`,
      )
      ?.click(),
  );

it("says AI answers, and one tap takes over, one gives it back", async () => {
  calls.setAiTurn.mockResolvedValueOnce(
    state({ who: "person", why: "took_over", state: "quiet" }),
  );
  await show(state({ who: "ai", state: "ai" }));
  expect([words(), lit(), light()]).toEqual(["AI answers", "AI answers", "ai"]);
  await tap("you");
  expect(calls.setAiTurn).toHaveBeenCalledExactlyOnceWith(
    "fictional",
    "whatsapp",
    "person",
  );
  expect([words(), lit(), light()]).toEqual([
    "You answer",
    "You answer",
    "you",
  ]);
  // It is theirs already: nothing to ask for.
  await tap("you");
  expect(calls.setAiTurn).toHaveBeenCalledOnce();
  calls.setAiTurn.mockResolvedValueOnce(state({ who: "ai", state: "quiet" }));
  await tap("ai_replies");
  expect(calls.setAiTurn).toHaveBeenLastCalledWith(
    "fictional",
    "whatsapp",
    "ai",
    undefined,
  );
  expect([words(), lit(), light()]).toEqual(["AI answers", "AI answers", "ai"]);
});

it("moves the seat at once, and back when the server says no", async () => {
  let no: (reason: Error) => void = () => {};
  calls.setAiTurn.mockReturnValue(
    new Promise<AiLeadState>((_, reject) => {
      no = reject;
    }),
  );
  await show(state({ who: "ai", state: "ai" }));
  await tap("you");
  expect([words(), lit(), light()]).toEqual([
    "You answer",
    "You answer",
    "you",
  ]);
  await act(async () => no(new Error("line")));
  expect([words(), lit(), light()]).toEqual(["AI answers", "AI answers", "ai"]);
  expect(calls.notify).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Not changed" }),
  );
});

it("says that they may want no more messages, and one tap that it was no stop", async () => {
  const waits: AiTurnState = {
    who: "ai",
    state: "waiting_for_person",
    why: "may_stop",
    newestId: "m1",
    rests: true,
    held: "2026-12-27T10:00:00.123456Z",
  };
  const note =
    "May want no more messages. Automatic ones wait until you answer.";
  calls.answerChat.mockResolvedValueOnce(
    state({ ...waits, why: "unsure", rests: false }),
  );
  await show(state(waits));
  expect([words(), light()]).toEqual([`Needs you${note}`, "needs"]);
  await tap("okay");
  expect(calls.answerChat).toHaveBeenCalledExactlyOnceWith(
    "fictional",
    "whatsapp",
    "go_on",
    "m1",
    undefined,
    "2026-12-27T10:00:00.123456Z",
  );
  expect(words()).toBe("Needs youAI doesn't know this");
  expect(host.querySelector('[data-sx-value="okay"]')).toBeNull();
  // Whatever else they asked for, and also when nothing waits any more.
  await show(state({ ...waits, why: "price" }));
  expect(words()).toBe(`Needs you${note}`);
  await show(state({ ...waits, state: "quiet", why: null }));
  expect(words()).toBe(`You answer${note}`);
  // Somebody answered: it ends when that has arrived, and the tap stays.
  await show(state({ ...waits, state: "quiet", why: null, answered: true }));
  expect(words()).toBe(
    "You answerMay want no more messages. Automatic ones wait until the answer has reached them.",
  );
  expect(host.querySelector('[data-sx-value="okay"]')).not.toBeNull();
  await show(state({ ...waits, why: "opt_out", rests: false }));
  expect(words()).toBe("Needs youThey said stop");
  expect(host.querySelector('[data-sx-value="okay"]')).toBeNull();
});

it("says that a firm stop waits for their yes or the tap, and that a person can answer", async () => {
  const note =
    "No automatic messages until they say yes or you tap “Not a stop”. You can still answer.";
  const firm: AiTurnState = {
    who: "ai",
    state: "waiting_for_person",
    why: "may_stop",
    newestId: "m1",
    rests: true,
    firm: true,
  };
  await show(state(firm));
  expect([words(), light()]).toEqual([`Needs you${note}`, "needs"]);
  // The words stand in full, and an answer doesn't take them away.
  expect(host.querySelector("small")?.dataset.whole).toBe("");
  for (const after of ["quiet", "person", "ai"] as const) {
    await show(state({ ...firm, state: after, why: null }));
    expect(words()).toBe(`You answer${note}`);
    expect(host.querySelector('[data-sx-value="okay"]')).not.toBeNull();
  }
  calls.answerChat.mockResolvedValueOnce(
    state({ ...firm, state: "quiet", why: null, rests: false, firm: false }),
  );
  await tap("okay");
  expect(words()).toBe("AI answers");
});

it.each([
  [true, "until they say yes or you tap “Not a stop”"],
  [false, "until you answer"],
])(
  "shows that they want a call, not messages (firm: %s)",
  async (firm, ends) => {
    await show(
      state({
        who: "ai",
        state: "waiting_for_person",
        why: "call_only",
        rests: true,
        firm,
      }),
    );
    expect(words()).toBe(
      `Needs youThey want a call, not messages. Automatic ones wait ${ends}.`,
    );
    expect(host.querySelector('[data-sx-value="okay"]')).not.toBeNull();
  },
);

it("says since when they wait in a sentence of its own after whole ones", async () => {
  const since = new Date(Date.now() - 12 * 60_000).toISOString();
  const waits: AiTurnState = {
    who: "ai",
    state: "waiting_for_person",
    why: "may_stop",
    rests: true,
    firm: true,
    waitingSince: since,
  };
  await show(state(waits));
  expect(words()).toMatch(/You can still answer\. Waiting 12 min\.$/);
  expect(line()?.getAttribute("data-rests")).toBe("");
  await show(state({ ...waits, why: "price", rests: false, firm: false }));
  expect(words()).toBe("Needs youPrice, 12 min");
  expect(line()?.hasAttribute("data-rests")).toBe(false);
});

it("lifts nothing that is not on the screen", async () => {
  const firm: AiTurnState = {
    who: "ai",
    state: "waiting_for_person",
    why: "may_stop",
    newestId: "m2",
    rests: true,
    firm: true,
    held: "2026-12-27T10:00:00.123456Z",
  };
  const mount = (shown: string[]) =>
    act(async () =>
      root.render(
        <AiTurn
          key={(round += 1)}
          ai={state(firm)}
          leadId="fictional"
          channel="whatsapp"
          shows={(id) => shown.includes(id)}
          onAi={() => undefined}
          onStale={stale}
        />,
      ),
    );
  await mount(["m1"]);
  await tap("okay");
  expect(calls.answerChat).not.toHaveBeenCalled();
  expect(stale).toHaveBeenCalledOnce();
  expect(calls.notify).toHaveBeenCalledWith(
    expect.objectContaining({ title: "They wrote again. Read it first." }),
  );
  // On another channel something of theirs still stands unread.
  calls.answerChat.mockResolvedValueOnce(state({ ...firm, newestId: null }));
  await mount(["m1", "m2"]);
  await tap("okay");
  expect(calls.answerChat).toHaveBeenCalledOnce();
  expect(calls.notify).toHaveBeenLastCalledWith(
    expect.objectContaining({
      message: "They wrote in another chat too. Read it there first.",
    }),
  );
});

it("changes seats with the arrow keys too", async () => {
  calls.setAiTurn.mockResolvedValue(
    state({ who: "person", why: "took_over", state: "quiet" }),
  );
  await show(state({ who: "ai", state: "ai" }));
  expect(seat("AI answers")?.tabIndex).toBe(0);
  expect(seat("You answer")?.tabIndex).toBe(-1);
  await act(async () => {
    seat("AI answers")?.focus();
    seat("AI answers")?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
  });
  expect(calls.setAiTurn).toHaveBeenCalledExactlyOnceWith(
    "fictional",
    "whatsapp",
    "person",
  );
  expect(document.activeElement).toBe(seat("You answer"));
});

it("lights up while AI writes, only where AI has the chat", async () => {
  const props = {
    leadId: "fictional",
    channel: "whatsapp" as const,
    onAi: () => {},
    writes: true,
  };
  const writes = () => host.querySelector("[data-writes]");
  await act(async () =>
    root.render(<AiTurn {...props} ai={state({ who: "ai", state: "ai" })} />),
  );
  expect(writes()).not.toBeNull();
  expect(words()).toBe("AI answers");
  await act(async () =>
    root.render(
      <AiTurn {...props} ai={state({ who: "person", state: "quiet" })} />,
    ),
  );
  expect(writes()).toBeNull();
});

it("says what AI did meanwhile under the words, not over a reason", async () => {
  const props = {
    leadId: "fictional",
    channel: "whatsapp" as const,
    onAi: () => {},
    news: "AI sent 1 reply.",
  };
  await act(async () =>
    root.render(<AiTurn {...props} ai={state({ who: "ai", state: "ai" })} />),
  );
  expect(words()).toBe("AI answersAI sent 1 reply.");
  await act(async () =>
    root.render(
      <AiTurn
        {...props}
        ai={state({ who: "person", state: "waiting_for_person", why: "price" })}
      />,
    ),
  );
  expect(words()).toBe("Needs youPrice");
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
  expect(words()).toMatch(/^You answerAI is back at 4:12\s?pm$/i);
  expect(lit()).toBe("You answer");
  await tap("hold");
  expect(calls.answerChat).toHaveBeenCalledExactlyOnceWith(
    "fictional",
    "whatsapp",
    "keep",
    "m7",
  );
  expect(line()?.textContent).toBe("Needs youNo reply needed");
});

it("says that they changed a message that was answered", async () => {
  await show(state({ who: "ai", state: "waiting_for_person", why: "changed" }));
  expect(words()).toBe("Needs youThey changed a message");
  expect(light()).toBe("needs");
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
    expect(line()?.textContent).toBe("Needs youPriceNo reply needed");
    // The chat is theirs already: no seats beside it.
    expect(host.querySelector("[role=radio]")).toBeNull();
  }
  calls.answerChat.mockResolvedValue(
    state({ who: "person", state: "quiet" }, { mode: "off" }),
  );
  await tap("no_reply");
  expect(calls.answerChat).toHaveBeenLastCalledWith(
    "fictional",
    "whatsapp",
    "done",
    "m9",
  );
  // The line stays in its place, so nothing under it moves.
  expect(line()?.textContent).toBe("You answer");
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
  expect(line()?.textContent).toBe("Needs youPrice, 12 minNo reply needed");
});

it("names the teammate who has the chat, and who writes in it now", async () => {
  await show(state({ who: "person", why: "wrote", name: "Asha Fictional" }));
  expect(words()).toBe("Asha Fictional answers");
  expect(lit()).toBe("Asha Fictional answers");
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
  await tap("you");
  await tap("ai_replies");
  await tap("you");
  expect(calls.setAiTurn).toHaveBeenCalledOnce();
  expect(
    host.querySelector("[role=radiogroup]")?.getAttribute("aria-busy"),
  ).toBe("true");
  await act(async () => done(state({ who: "person", state: "quiet" })));
  expect([words(), lit()]).toEqual(["You answer", "You answer"]);
});

it("keeps its place while it is read, and never offers AI where it can't", async () => {
  await show(undefined);
  expect(light()).toBe("none");
  expect(host.textContent).toBe("");
  for (const quiet of [
    state({ who: "ai" }, { mode: "suggest" }),
    state({ who: "ai" }, { available: false }),
    state({ who: "ai" }, { paused: true }),
    state({ who: "ai" }, { channels: ["messenger"] }),
  ]) {
    await show(quiet);
    expect(line()?.textContent).toBe("You answer");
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
  await tap("no_reply");
  expect(calls.notify).toHaveBeenCalledWith(
    expect.objectContaining({
      tone: "info",
      title: "They wrote again. Read it first.",
    }),
  );
  expect(stale).toHaveBeenCalled();
  expect(line()?.textContent).toBe("Needs youNo reply needed");
});
