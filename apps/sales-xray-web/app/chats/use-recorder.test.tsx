import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useRecorder, VOICE_MAX_SECONDS } from "./use-recorder";

let root: Root;
let host: HTMLDivElement;
let voice: ReturnType<typeof useRecorder>;
let stopped: number;
let recorders: FakeRecorder[];
let broken: boolean;
let ask: () => Promise<MediaStream>;

class FakeRecorder {
  static isTypeSupported = (type: string) => type === "audio/mp4";
  state = "inactive";
  mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(_: MediaStream, options?: { mimeType?: string }) {
    if (broken) throw new DOMException("No encoder", "NotSupportedError");
    this.mimeType = options?.mimeType ?? "";
    recorders.push(this);
  }
  start() {
    this.state = "recording";
  }
  pause() {
    this.state = "paused";
  }
  hear(words: string) {
    this.ondataavailable?.({ data: new Blob([words]) });
  }
  stop() {
    if (this.state === "inactive")
      throw new DOMException("Not recording", "InvalidStateError");
    this.state = "inactive";
    queueMicrotask(() => this.onstop?.());
  }
}
const stream = () =>
  ({
    getTracks: () => [{ stop: () => (stopped += 1) }],
  }) as unknown as MediaStream;

function Probe() {
  const recorder = useRecorder();
  useEffect(() => {
    voice = recorder;
  });
  return null;
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  stopped = 0;
  recorders = [];
  broken = false;
  ask = async () => stream();
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: () => ask() },
  });
  host = document.createElement("div");
  root = createRoot(host);
  await act(async () => root.render(<Probe />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  Reflect.deleteProperty(navigator, "mediaDevices");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("records, counts, and hands over one file", async () => {
  await act(async () => voice.start());
  expect(voice.state.status).toBe("recording");
  await act(async () => void vi.advanceTimersByTime(3000));
  expect(voice.seconds).toBeGreaterThan(2.8);
  recorders[0]!.hear("hello");
  let note: Awaited<ReturnType<typeof voice.finish>> = null;
  await act(async () => {
    note = await voice.finish();
  });
  expect(note!.file.name).toBe("voice-note.m4a");
  expect(note!.file.type).toBe("audio/mp4");
  expect(voice.state.status).toBe("idle");
  expect(stopped).toBe(1);
});

it("holds at five minutes and keeps what was said", async () => {
  await act(async () => voice.start());
  recorders[0]!.hear("long");
  await act(
    async () => void vi.advanceTimersByTime((VOICE_MAX_SECONDS + 5) * 1000),
  );
  expect(recorders[0]!.state).toBe("paused");
  await act(async () => {
    expect((await voice.finish())!.seconds).toBe(VOICE_MAX_SECONDS);
  });
});

it("keeps what was heard when the microphone goes by itself", async () => {
  await act(async () => voice.start());
  recorders[0]!.hear("half a sentence");
  recorders[0]!.state = "inactive";
  await act(async () => {
    expect((await voice.finish())!.file.size).toBeGreaterThan(0);
  });
  expect(voice.state.status).toBe("idle");
});

it("never leaves the microphone on: refused, broken, deleted or left", async () => {
  ask = async () => {
    throw new DOMException("No", "NotAllowedError");
  };
  await act(async () => {
    await expect(voice.start()).rejects.toThrow("No");
  });
  expect(voice.state.status).toBe("idle");

  // Permission given, but this browser can't record.
  ask = async () => stream();
  broken = true;
  await act(async () => {
    await expect(voice.start()).rejects.toThrow("No encoder");
  });
  expect(voice.state.status).toBe("idle");
  expect(stopped).toBe(1);

  // Deleted while the phone was still asking.
  broken = false;
  let allow: (given: MediaStream) => void = () => {};
  ask = () => new Promise((done) => (allow = done));
  let started: Promise<void>;
  await act(async () => {
    started = voice.start();
  });
  expect(voice.state.status).toBe("asking");
  await act(async () => voice.discard());
  await act(async () => {
    allow(stream());
    await started;
  });
  expect(voice.state.status).toBe("idle");
  expect(recorders).toHaveLength(0);
  expect(stopped).toBe(2);

  // The chat was left mid-note.
  ask = async () => stream();
  await act(async () => voice.start());
  await act(async () => root.render(null));
  expect(stopped).toBe(3);
});
