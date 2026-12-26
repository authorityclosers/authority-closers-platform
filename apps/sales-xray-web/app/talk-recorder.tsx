"use client";

/**
 * Record a meeting in the iPhone app (New analysis). The phone itself records,
 * so it goes on with the screen locked, and keeps the recording until the
 * seller sends it here as a file they had chosen, with the same terms and
 * minutes, or deletes it. A browser, Android and an older iPhone app show
 * nothing. It can't hear a phone call: iOS gives no app that sound.
 */

import { Mic, Pause, Play, Square, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import {
  dropTalk,
  hasIPhoneTools,
  onTalk,
  onTalkSent,
  openIPhoneAppSettings,
  pauseTalk,
  resumeTalk,
  startTalk,
  stopTalk,
  talkFile,
  talkNow,
  waitingTalk,
  type TalkState,
  type WaitingTalk,
} from "./shell/iphone-tools";
import styles from "./talk-recorder.module.css";

const TICK_MS = 250;
const BARS = 28;
const PROBLEM = {
  microphone: "The microphone is off for Sales XRay.",
  busy: "Send or delete your last recording first.",
  failed: "Recording didn't start. Try again.",
  read: "That recording didn't open. Try again.",
} as const;

/** 0:07, 12:40, 1:02:09. */
export function clock(seconds: number): string {
  const two = (value: number) => String(value).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return hours
    ? `${hours}:${two(minutes)}:${two(seconds % 60)}`
    : `${minutes}:${two(seconds % 60)}`;
}

export function TalkRecorder({
  owner,
  disabled,
  onFile,
}: {
  /** The person and workspace it belongs to; nobody else on this phone gets it. */
  owner: string | null;
  disabled: boolean;
  /** Sales XRay says when it has the file (`talkSent`); then the phone lets it go. */
  onFile: (file: File) => void;
}) {
  const [now, setNow] = useState<TalkState | null>(null);
  const [levels, setLevels] = useState<number[]>([]);
  const [waiting, setWaiting] = useState<WaitingTalk | null>(null);
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const [problem, setProblem] = useState<keyof typeof PROBLEM | null>(null);
  const live = now !== null && now.state !== "idle";

  // What the phone has: also one that went on while this page was closed.
  const look = useCallback(async () => {
    if (!owner || !hasIPhoneTools()) return;
    const [state, left] = await Promise.all([
      talkNow(owner),
      waitingTalk(owner),
    ]);
    setNow(state);
    setWaiting(left);
  }, [owner]);

  useEffect(() => {
    if (!owner || !hasIPhoneTools()) return;
    const timer = window.setTimeout(() => void look(), 0);
    // It ended by itself (58 minutes, a full phone) or iOS paused it for a call.
    const stop = onTalk(() => void look());
    const stopSent = onTalkSent(() => void look());
    return () => {
      window.clearTimeout(timer);
      stop();
      stopSent();
    };
  }, [owner, look]);

  useEffect(() => {
    if (!live || !owner) return;
    let asked = false;
    const timer = window.setInterval(() => {
      if (asked || document.visibilityState !== "visible") return;
      asked = true;
      void talkNow(owner)
        .then((next) => {
          if (!next) return;
          setNow(next);
          if (next.state === "recording")
            setLevels((all) => [...all, next.level].slice(-BARS));
        })
        .finally(() => {
          asked = false;
        });
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [live, owner]);

  if (!owner || !now) return null;

  const act = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  };
  const use = async (talk: WaitingTalk) => {
    try {
      onFile(await talkFile(owner, talk));
    } catch {
      setProblem("read");
    }
  };
  const start = () =>
    act(async () => {
      setLevels([]);
      const begun = await startTalk(owner);
      if (begun.ok) setNow(begun.now);
      else setProblem(begun.why);
    });
  const finish = () =>
    act(async () => {
      await stopTalk();
      const left = await waitingTalk(owner);
      setNow({ state: "idle", seconds: 0, level: 0 });
      setWaiting(left);
      if (left) await use(left);
      else setProblem("read");
    });

  if (live)
    return (
      <section className={styles.live} aria-label="Recording">
        <p className={styles.clock} role="timer">
          {clock(now.seconds)}
        </p>
        <div
          className={styles.wave}
          data-still={now.state !== "recording" || undefined}
          aria-hidden="true"
        >
          {Array.from({ length: BARS }, (_, at) => (
            <i
              key={at}
              style={{
                transform: `scaleY(${Math.max(0.08, levels[levels.length - BARS + at] ?? 0)})`,
              }}
            />
          ))}
        </div>
        <p className={styles.said} role="status">
          {now.state === "waiting"
            ? "Waits for your phone call to end"
            : now.state === "paused"
              ? "Paused"
              : "Recording. You can lock your phone."}
        </p>
        <div className={styles.row}>
          <button
            type="button"
            className={styles.quiet}
            data-sx-feature="talk_recorder_pause"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const next = await (now.state === "recording"
                  ? pauseTalk()
                  : resumeTalk());
                if (next) setNow(next);
              })
            }
          >
            {now.state === "recording" ? (
              <Pause size={20} aria-hidden="true" />
            ) : (
              <Play size={20} aria-hidden="true" />
            )}
            {now.state === "recording" ? "Pause" : "Resume"}
          </button>
          <button
            type="button"
            className={styles.main}
            data-sx-feature="talk_recorder_stop"
            disabled={busy}
            onClick={() => void finish()}
          >
            <Square size={18} fill="currentColor" aria-hidden="true" />
            Done
          </button>
        </div>
      </section>
    );

  return (
    <section className={styles.idle} aria-label="Record a meeting">
      {waiting ? (
        <>
          <p className={styles.said}>
            {sure
              ? "Delete this recording for good?"
              : "Your last recording is still on this phone."}
          </p>
          <div className={styles.row}>
            <button
              type="button"
              className={styles.quiet}
              data-sx-feature="talk_recorder_delete"
              disabled={busy}
              onClick={() => {
                if (!sure) return setSure(true);
                setSure(false);
                void act(async () => {
                  await dropTalk(owner, waiting.id);
                  await look();
                });
              }}
            >
              <Trash2 size={18} aria-hidden="true" />
              Delete
            </button>
            <button
              type="button"
              className={styles.main}
              data-sx-feature="talk_recorder_use"
              disabled={busy || (!sure && disabled)}
              onClick={() =>
                sure ? setSure(false) : void act(() => use(waiting))
              }
            >
              {sure ? "Keep it" : busy ? "Opening…" : "Use it"}
            </button>
          </div>
        </>
      ) : (
        <>
          <button
            type="button"
            className={styles.main}
            data-sx-feature="talk_recorder_start"
            disabled={busy || disabled}
            onClick={() => void start()}
          >
            <Mic size={20} aria-hidden="true" />
            Record a meeting
          </button>
          <p className={styles.said}>Tell everyone you are recording.</p>
        </>
      )}
      {problem ? (
        <p className={styles.problem} role="alert">
          {PROBLEM[problem]}{" "}
          {problem === "microphone" ? (
            <button
              type="button"
              className={styles.link}
              data-sx-feature="talk_recorder_settings"
              onClick={openIPhoneAppSettings}
            >
              Open Settings
            </button>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}
