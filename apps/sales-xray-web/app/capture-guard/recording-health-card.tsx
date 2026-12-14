"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button, Panel } from "../ui/kit";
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

export function RecordingHealthView({
  health,
  onFix,
  onNoRecorder,
}: {
  health: RecordingHealth | null;
  onFix: () => void;
  onNoRecorder: (noRecorder: boolean) => void;
}) {
  return (
    <Panel title="Call recording">
      <div
        className={styles.content}
        role="status"
        data-state={health?.state ?? "unknown"}
      >
        <strong>{health?.title ?? "Recording status unavailable"}</strong>
        <p>
          {health?.body ??
            "Open Phone setup to check recording on this phone. Reconnect if its account has not been checked yet."}
        </p>
        {health && health.consecutiveMisses > 0 ? (
          <p>
            {health.consecutiveMisses} consecutive calls without a matched
            recording.
          </p>
        ) : null}
        <div className={styles.state}>
          {health?.fix === "manual" ? (
            <Link
              data-sx-feature="capture_guard_recording_health_card_attach_a"
              href={newCallHref()}
            >
              Attach a recording
            </Link>
          ) : health?.fix === "uploads" ? (
            <Link
              data-sx-feature="capture_guard_recording_health_card_call_uploads"
              href="/settings/call-uploads"
            >
              Call uploads
            </Link>
          ) : (
            <Button
              data-sx-feature="capture_guard_recording_health_card_fix"
              variant="ghost"
              onClick={onFix}
            >
              {health?.fix === "folder" ? "Choose folder" : "Check recording"}
            </Button>
          )}
          <Button
            data-sx-feature="capture_guard_recording_health_card_no_recorder"
            variant="ghost"
            onClick={() => onNoRecorder(health?.state !== "no_recorder")}
          >
            {health?.state === "no_recorder"
              ? "Check recorder again"
              : "This phone has no recorder"}
          </Button>
        </div>
      </div>
    </Panel>
  );
}

function PhoneHealth({ identity }: { identity: string }) {
  const [health, setHealth] = useState<RecordingHealth | null>(null);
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
      if (active && token === sequence.current) setHealth(value);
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
