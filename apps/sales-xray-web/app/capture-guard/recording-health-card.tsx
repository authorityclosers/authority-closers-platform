"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Mic } from "lucide-react";
import { Button } from "../ui/kit";
import { useWorkspaceAccess } from "../workspace-access";
import {
  inPhoneApp,
  onPhoneSignal,
  recordingHealth,
  type RecordingHealth,
} from "../leads/native-phone";
import { openCaptureSetup } from "../capture-setup/capture-setup-gate";
import { newCallHref } from "../new-call-navigation";
import styles from "./capture-guard.module.css";

/** How a state reads at a glance: fine, needs a look, or not known yet. */
function toneOf(health: RecordingHealth | null, checking: boolean) {
  if (checking || !health) return "quiet";
  return health.state === "ready" ? "good" : "warn";
}

/**
 * Call recording on Calls, compact (owner, 15 Dec 2026, on his OnePlus: the
 * card filled the top of Calls, its words changed under him and its two
 * actions were bare text): one slim card, a microphone with a coloured dot,
 * the state in one line and what it means in two at most, then the next step
 * as a small pill and the no-recorder choice as a quiet link. While the phone
 * is still being asked it says so, at the same height, so nothing jumps.
 */
export function RecordingHealthView({
  health,
  onFix,
  onNoRecorder,
  checking = false,
}: {
  health: RecordingHealth | null;
  onFix: () => void;
  onNoRecorder: (noRecorder: boolean) => void;
  /** The phone has not answered yet. */
  checking?: boolean;
}) {
  return (
    <section
      className={styles.recCard}
      aria-label="Call recording"
      data-tone={toneOf(health, checking)}
    >
      <span className={styles.recIcon} aria-hidden="true">
        <Mic size={18} />
        <i />
      </span>
      <div
        className={styles.recWords}
        role="status"
        data-state={checking ? "checking" : (health?.state ?? "unknown")}
      >
        <strong>
          {checking
            ? "Checking call recording…"
            : (health?.title ?? "Recording status unavailable")}
        </strong>
        <p>
          {checking
            ? "Asking this phone how its calls are recorded."
            : (health?.body ??
              "Open Phone setup to check recording on this phone. Reconnect if its account has not been checked yet.")}
        </p>
        {!checking && health && health.consecutiveMisses > 0 ? (
          <p className={styles.recMiss}>
            {health.consecutiveMisses} consecutive calls without a matched
            recording.
          </p>
        ) : null}
      </div>
      {checking ? null : (
        <div className={styles.recActions}>
          {health?.fix === "manual" ? (
            <Link
              className={styles.recPrimary}
              data-sx-feature="capture_guard_recording_health_card_attach_a"
              href={newCallHref()}
            >
              Attach a recording
            </Link>
          ) : health?.fix === "uploads" ? (
            <Link
              className={styles.recPrimary}
              data-sx-feature="capture_guard_recording_health_card_call_uploads"
              href="/settings/call-uploads"
            >
              Call uploads
            </Link>
          ) : (
            <Button
              variant="ghost"
              className={styles.recPrimary}
              data-sx-feature="capture_guard_recording_health_card_fix"
              onClick={onFix}
            >
              {health?.fix === "folder" ? "Choose folder" : "Check recording"}
            </Button>
          )}
          <Button
            data-sx-feature="capture_guard_recording_health_card_no_recorder"
            variant="ghost"
            className={styles.recQuiet}
            onClick={() => onNoRecorder(health?.state !== "no_recorder")}
          >
            {health?.state === "no_recorder"
              ? "Check recorder again"
              : "This phone has no recorder"}
          </Button>
        </div>
      )}
    </section>
  );
}

function PhoneHealth({ identity }: { identity: string }) {
  const [health, setHealth] = useState<RecordingHealth | null>(null);
  // Until the phone first answers, the card says it is checking.
  const [answered, setAnswered] = useState(false);
  const [failedAction, setFailedAction] = useState(false);
  const sequence = useRef(0);
  useEffect(() => {
    let active = true;
    let reading = false;
    const read = async () => {
      if (reading) return;
      reading = true;
      const token = ++sequence.current;
      const local = await recordingHealth(identity);
      const value =
        local ?? (await recordingHealth(identity, "captureHealthBind"));
      if (active && token === sequence.current) {
        setHealth(value);
        setAnswered(true);
      }
      reading = false;
    };
    void read();
    const stop = onPhoneSignal(() => void read());
    const visible = () => {
      if (document.visibilityState === "visible") void read();
    };
    document.addEventListener("visibilitychange", visible);
    const timer = setInterval(() => void read(), 30_000);
    return () => {
      active = false;
      stop();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [identity]);
  const act = async (
    method: "captureHealthFix" | "captureHealthNoRecorder",
    noRecorder?: boolean,
  ) => {
    const token = ++sequence.current;
    const value = await recordingHealth(identity, method, noRecorder);
    if (token === sequence.current) {
      setHealth(value);
      setFailedAction(!value);
    }
  };
  return (
    <>
      <RecordingHealthView
        health={health}
        checking={!answered}
        onFix={() => {
          if (!health || health.fix === "setup") openCaptureSetup("recordings");
          else void act("captureHealthFix");
        }}
        onNoRecorder={(noRecorder) =>
          void act("captureHealthNoRecorder", noRecorder)
        }
      />
      {failedAction ? (
        <p role="alert">
          The phone could not confirm that change. Check Phone setup and try
          again.
        </p>
      ) : null}
    </>
  );
}
export function RecordingHealthCard() {
  const access = useWorkspaceAccess();
  if (
    access?.status !== "ready" ||
    !access.authenticated ||
    !access.context ||
    !inPhoneApp()
  )
    return null;
  const identity = `${access.context.tenantId}:${access.context.personId}`;
  return <PhoneHealth key={identity} identity={identity} />;
}
