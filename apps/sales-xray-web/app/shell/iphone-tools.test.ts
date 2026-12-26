// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  hasIPhoneTools,
  lastIPhoneCall,
  onIPhoneCall,
  placeIPhoneCall,
  startTalk,
  talkFile,
  waitingTalk,
} from "./iphone-tools";

type Answer = (message: Record<string, unknown>) => unknown;

function iPhone(answer: Answer) {
  const postMessage = vi.fn(async (message: Record<string, unknown>) =>
    answer(message),
  );
  vi.stubGlobal("webkit", { messageHandlers: { SXTools: { postMessage } } });
  return postMessage;
}

afterEach(() => vi.unstubAllGlobals());

const ended = {
  leadId: "lead-1",
  number: "",
  confirmation: "not_confirmed",
  startedMs: 1_000,
  endedMs: 61_000,
  durationSeconds: null,
  connected: null,
  result: "unknown",
  final: true,
};

describe("a call from the iPhone app", () => {
  it("is nothing in a browser", async () => {
    expect(hasIPhoneTools()).toBe(false);
    expect(await placeIPhoneCall("lead-1", "100")).toBe(false);
    expect(await lastIPhoneCall("lead-1")).toBeNull();
    expect(await waitingTalk("me:here")).toBeNull();
  });

  it("goes to the phone, and a refusal says so", async () => {
    const post = iPhone(() => ({ opened: true }));
    expect(await placeIPhoneCall("lead-1", "100")).toBe(true);
    expect(post).toHaveBeenCalledWith({
      method: "call",
      lead: "lead-1",
      number: "100",
    });
    iPhone(() => Promise.reject(new Error("bad_number")));
    expect(await placeIPhoneCall("lead-1", "100")).toBe(false);
  });

  it("tells its end, to its own lead only, and never makes up a length", async () => {
    iPhone(() => ended);
    expect(await lastIPhoneCall("lead-2")).toBeNull();
    expect(await lastIPhoneCall("lead-1")).toMatchObject({
      connected: null,
      durationSeconds: null,
      confirmation: "not_confirmed",
    });
    const heard = vi.fn();
    const stop = onIPhoneCall(heard);
    const tell = (detail: unknown) =>
      window.dispatchEvent(new CustomEvent("sx-iphone", { detail }));
    tell({ call: ended });
    tell({ recorder: { state: "idle" } });
    stop();
    tell({ call: ended });
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

describe("a conversation", () => {
  it("asks for the microphone once, and only when it was never asked", async () => {
    const answers: Record<string, unknown> = {
      status: { recorder: true, microphone: "unset" },
      microphone: { recorder: true, microphone: "on" },
      recordStart: { state: "recording", seconds: 0, level: 0 },
    };
    let post = iPhone(({ method }) => answers[String(method)]);
    expect((await startTalk("me:here")).ok).toBe(true);
    expect(post.mock.calls.map(([message]) => message.method)).toEqual([
      "status",
      "microphone",
      "recordStart",
    ]);
    answers.status = { recorder: true, microphone: "off" };
    post = iPhone(({ method }) => answers[String(method)]);
    expect(await startTalk("me:here")).toEqual({
      ok: false,
      why: "microphone",
    });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("says that an earlier recording waits", async () => {
    iPhone(({ method }) =>
      method === "status"
        ? { recorder: true, microphone: "on" }
        : Promise.reject(new Error("busy")),
    );
    expect(await startTalk("me:here")).toEqual({ ok: false, why: "busy" });
  });

  it("comes over in pieces as one AAC file", async () => {
    const whole = "abcdef";
    iPhone(({ offset }) => {
      const at = Number(offset);
      return { data: btoa(whole.slice(at, at + 4)), eof: at + 4 >= 6 };
    });
    const file = await talkFile("me:here", {
      id: "one",
      bytes: 6,
      startedMs: Date.now(),
    });
    expect(file.size).toBe(6);
    expect(file.type).toBe("audio/aac");
    expect(file.name).toMatch(/^Conversation .*\.aac$/);
  });

  it("is never half a file: a lost piece fails", async () => {
    iPhone(() => null);
    await expect(
      talkFile("me:here", { id: "one", bytes: 6, startedMs: 0 }),
    ).rejects.toThrow("no_piece");
    iPhone(() => ({ data: btoa("abc"), eof: true }));
    await expect(
      talkFile("me:here", { id: "one", bytes: 6, startedMs: 0 }),
    ).rejects.toThrow("no_piece");
  });
});
