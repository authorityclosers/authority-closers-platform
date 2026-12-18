"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { tick } from "../ui/haptics";

/** Five minutes is plenty for a seller's voice note, and stays well under
 *  WhatsApp's 16 MB. */
export const VOICE_MAX_SECONDS = 300;
const BARS = 32;
/** Safari records AAC in MP4; Chrome records Opus in WebM. The server turns
 *  either into WhatsApp's own voice note. */
const TYPES = [
  "audio/ogg;codecs=opus",
  "audio/webm;codecs=opus",
  "audio/mp4",
  "audio/webm",
];

export type Recording = { file: File; seconds: number };
export type RecorderState =
  | { status: "idle" }
  | { status: "asking" }
  | { status: "recording" };

export function canRecord(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof MediaRecorder !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia)
  );
}

/**
 * Hold a voice note while it is recorded: the seconds so far and how loud the
 * last moments were. `finish` hands over the file; `discard` throws it away.
 * Leaving the chat stops the microphone.
 */
export function useRecorder() {
  const [state, setState] = useState<RecorderState>({ status: "idle" });
  const [seconds, setSeconds] = useState(0);
  const [levels, setLevels] = useState<number[]>([]);
  const live = useRef<{
    recorder: MediaRecorder;
    stream: MediaStream;
    sound: AudioContext | null;
    chunks: Blob[];
    startedAt: number;
    timer: number;
  } | null>(null);
  const gone = useRef(false);
  // Deleted while the phone still asks for the microphone: that asking ends.
  const asked = useRef(0);

  const release = useCallback(() => {
    const now = live.current;
    live.current = null;
    if (!now) return;
    window.clearInterval(now.timer);
    now.stream.getTracks().forEach((track) => track.stop());
    void now.sound?.close().catch(() => undefined);
    if (gone.current) return;
    setState({ status: "idle" });
    setSeconds(0);
    setLevels([]);
  }, []);

  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      const now = live.current;
      if (now?.recorder.state === "recording") now.recorder.stop();
      release();
    };
  }, [release]);

  /** Starts, or throws the browser's own reason (no microphone, refused). */
  const start = useCallback(async () => {
    if (live.current) return;
    const turn = ++asked.current;
    const over = () => gone.current || turn !== asked.current;
    setState({ status: "asking" });
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (reason) {
      if (over()) return;
      setState({ status: "idle" });
      throw reason;
    }
    if (over()) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    const type = TYPES.find((each) => MediaRecorder.isTypeSupported(each));
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(
        stream,
        type ? { mimeType: type, audioBitsPerSecond: 32_000 } : undefined,
      );
    } catch (reason) {
      // Never a microphone left on with nothing to show for it.
      stream.getTracks().forEach((track) => track.stop());
      setState({ status: "idle" });
      throw reason;
    }
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    // How loud it is, for the moving bars only.
    let sound: AudioContext | null = null;
    let ear: AnalyserNode | null = null;
    try {
      sound = new AudioContext();
      ear = sound.createAnalyser();
      ear.fftSize = 512;
      sound.createMediaStreamSource(stream).connect(ear);
    } catch {
      ear = null;
    }
    const heard = new Uint8Array(512);
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      const passed = (Date.now() - startedAt) / 1000;
      setSeconds(passed);
      if (ear) {
        ear.getByteTimeDomainData(heard);
        const peak = heard.reduce(
          (most, value) => Math.max(most, Math.abs(value - 128)),
          0,
        );
        const level = Math.min(1, peak / 72);
        setLevels((now) => [...now, level].slice(-BARS));
      }
      if (passed >= VOICE_MAX_SECONDS && recorder.state === "recording")
        recorder.pause();
    }, 90);
    live.current = { recorder, stream, sound, chunks, startedAt, timer };
    recorder.start(250);
    tick();
    setState({ status: "recording" });
  }, []);

  const finish = useCallback(
    () =>
      new Promise<Recording | null>((resolve) => {
        const now = live.current;
        if (!now) return resolve(null);
        const length = Math.min(
          VOICE_MAX_SECONDS,
          (Date.now() - now.startedAt) / 1000,
        );
        const done = () => {
          const type = (now.recorder.mimeType || "audio/webm").split(";")[0]!;
          const ending = type === "audio/mp4" ? "m4a" : type.split("/")[1];
          const blob = new Blob(now.chunks, { type });
          release();
          resolve(
            blob.size
              ? {
                  file: new File([blob], `voice-note.${ending}`, { type }),
                  seconds: length,
                }
              : null,
          );
        };
        // The microphone may have gone by itself (a call came in, a headset
        // was pulled out): what was heard until then still goes.
        if (now.recorder.state === "inactive") return done();
        now.recorder.onstop = done;
        now.recorder.stop();
      }),
    [release],
  );

  const discard = useCallback(() => {
    asked.current += 1;
    const now = live.current;
    if (!now) return setState({ status: "idle" });
    if (now.recorder.state !== "inactive") now.recorder.stop();
    release();
  }, [release]);

  return { state, seconds, levels, start, finish, discard, bars: BARS };
}
