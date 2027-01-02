"use client";
import { useCompanyApp } from "../company-app";
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../ui/kit";
import { openSetupStep } from "../capture-setup/permissions-gate";
import { notify } from "../notice-center";
import {
  GAP_STEP,
  GAPS,
  gapHere,
} from "../settings/call-uploads/call-uploads-rules";
import {
  setupStatus,
  setupOpen,
  recorderOpen,
  pickRecordingsFolder,
  onPhoneSignal,
  autoCaptureRetry,
  type SetupStatus,
  type AutoCaptureStatus,
} from "../leads/native-phone";
import styles from "./capture-guard.module.css";

// Optional evidence from newer native bridges; absence always means unknown.
type HealthEvidence = AutoCaptureStatus & {
  lastRecordingSeenMs?: number | null;
};

function waiting(calls: number | undefined): string {
  if (!calls) return "Your next lead calls wait on this phone.";
  return calls === 1
    ? "1 lead call waits on this phone."
    : `${calls} lead calls wait on this phone.`;
}
type Fix = "profile" | "retry" | "folder" | "battery" | "leads" | null;
// Why calls wait (Redmi real-call test, 30 Oct 2026: each of these used to lose a call silently).
const reasons: Record<
  string,
  { title: string; body: (calls?: number) => string; fix: Fix }
> = {
  profile: {
    title: "Add your name and phone to upload calls",
    body: (calls) =>
      `${waiting(calls)} Sales XRay uploads calls only once your profile has your name and phone number. They upload by themselves after.`,
    fix: "profile",
  },
  allowance: {
    title: "Call minutes used up",
    body: (calls) =>
      `${waiting(calls)} They upload by themselves when your workspace has minutes again.`,
    fix: "retry",
  },
  signed_out: {
    title: "This phone was signed out",
    body: (calls) =>
      `${waiting(calls)} Turn uploads on below and they go by themselves.`,
    fix: "retry",
  },
  consent: {
    title: "Automatic uploads turned off",
    body: () =>
      "Automatic analysis is off for you or its terms changed. Turn it on, then turn uploads on below.",
    fix: null,
  },
  // Apps #40 (25 Nov 2026): new upload terms hold calls on the phone instead of turning uploads off.
  terms: {
    title: "Agree to the new upload terms",
    body: (calls) =>
      `${waiting(calls)} Sales XRay's upload terms changed. Agree to them under Analyse my calls automatically and they upload by themselves.`,
    fix: null,
  },
  notices: {
    title: "Automatic uploads turned off",
    body: () =>
      "Upload notices are blocked, so Undo can't show. Allow upload notices, then turn uploads on below.",
    fix: null,
  },
  workspace: {
    title: "Calls wait for your organisation",
    body: (calls) =>
      `${waiting(calls)} Switch to your organisation workspace to upload them.`,
    fix: null,
  },
  folder: {
    title: "Pick your recordings folder again",
    body: (calls) =>
      `${waiting(calls)} Sales XRay can no longer read the recordings folder.`,
    fix: "folder",
  },
  network: {
    title: "Your phone is holding back uploads",
    body: (calls) =>
      `${waiting(calls)} Set Sales XRay's battery use to No restrictions so it can upload with the app closed.`,
    fix: "battery",
  },
  access: {
    title: "Uploads are waiting",
    body: (calls) =>
      `${waiting(calls)} Sales XRay tries again every hour, or now with Try again.`,
    fix: "retry",
  },
  review: {
    title: "A call needs you",
    body: (calls) =>
      `${calls === 1 ? "1 lead call" : `${calls ?? "Some"} lead calls`} couldn't upload by itself. Open the lead to upload its recording by hand.`,
    fix: "leads",
  },
  expired: {
    title: "Some calls were too old to upload",
    body: () =>
      "Recordings that waited too long are not uploaded by themselves. Open the lead to add one by hand.",
    fix: "leads",
  },
};
/** The one reason calls wait right now, with its fix; nothing when all is well or the app is older. */
export function CaptureAttention({
  status,
  onRetry,
  onFolder,
  onBattery,
}: {
  status: AutoCaptureStatus | null;
  onRetry?: () => void;
  onFolder: () => void;
  onBattery?: () => void;
}) {
  // Uploads are on and this phone doesn't allow what they need: said and asked for as on Call uploads.
  const gap = status?.on ? gapHere(status, null) : null;
  if (gap === "notices" || gap === "calls")
    return (
      <div className={styles.attention} role="status" data-reason={gap}>
        <span>
          <strong>{GAPS[gap].title}</strong>
          <small>{GAPS[gap].line}</small>
        </span>
        <Button
          data-sx-feature="capture_guard_health_allow"
          variant="ghost"
          onClick={() => openSetupStep(GAP_STEP[gap])}
        >
          {gap === "notices" ? "Allow notices" : "Allow call history"}
        </Button>
      </div>
    );
  const reason = reasons[gap ?? status?.health ?? ""];
  if (!reason) return null;
  return (
    <div
      className={styles.attention}
      role="status"
      data-reason={gap ?? status?.health}
    >
      <span>
        <strong>{reason.title}</strong>
        <small>{reason.body(status?.healthCalls)}</small>
      </span>
      {reason.fix === "profile" ? (
        <Link
          data-sx-feature="capture_guard_health_open_profile"
          href="/settings/profile"
        >
          Open Profile
        </Link>
      ) : reason.fix === "folder" ? (
        <Button
          data-sx-feature="capture_guard_health_pick_folder"
          variant="ghost"
          onClick={onFolder}
        >
          Pick folder
        </Button>
      ) : reason.fix === "battery" && onBattery ? (
        <Button
          data-sx-feature="capture_guard_health_fix_battery"
          variant="ghost"
          onClick={onBattery}
        >
          Fix battery
        </Button>
      ) : reason.fix === "leads" ? (
        <Link data-sx-feature="capture_guard_health_open_leads" href="/leads">
          Open Leads
        </Link>
      ) : reason.fix === "retry" && onRetry ? (
        <Button
          data-sx-feature="capture_guard_health_try_again"
          variant="ghost"
          onClick={onRetry}
        >
          Try again
        </Button>
      ) : null}
    </div>
  );
}
export function CaptureHealthView({
  setup,
  status,
  consentOn,
  onRecorder,
  onFolder,
  onRefresh,
  onRetry,
  onBattery,
  checkedAt = null,
}: {
  setup: SetupStatus | null;
  status: HealthEvidence | null;
  consentOn: boolean;
  /** When this phone last answered the check; the age is counted from it, never read in render. */
  checkedAt?: number | null;
  onRecorder: () => void;
  onFolder: () => void;
  onRefresh: () => void;
  onRetry?: () => void;
  onBattery?: () => void;
}) {
  const privateFiles = setup?.recorder?.kind === "private";
  const recording = setup?.recorder?.recording;
  const lastSeen = privateFiles
    ? null
    : (setup?.recorder?.newestMs ?? status?.lastRecordingSeenMs);
  const ago =
    lastSeen && checkedAt !== null && lastSeen <= checkedAt
      ? Math.max(0, Math.floor((checkedAt - lastSeen) / 60_000))
      : null;
  // A link to #calls-setup lands here: the check loads after the page, so the
  // browser's own jump missed it (phone personas, v1.21, 1 Nov 2026).
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (window.location.hash === "#calls-setup")
      section.current?.scrollIntoView?.({ block: "start" });
  }, []);
  return (
    <section
      ref={section}
      id="calls-setup"
      className={styles.health}
      aria-label="Calls setup check"
    >
      <h3>Calls setup check</h3>
      <CaptureAttention
        status={status}
        onRetry={onRetry}
        onFolder={onFolder}
        onBattery={onBattery}
      />
      {/* Only what still needs doing, each with one action that says where it
          goes (owner, production report 132, 3 Nov 2026). With no phone
          answering, one line says where to look instead of four unknowns. */}
      {setup ? null : (
        <p className={styles.checkNote}>
          Open Sales XRay on your phone to check its call recording.
        </p>
      )}
      {setup && (privateFiles || recording !== "on") ? (
        <div className={styles.check}>
          <span>
            <strong>Call recording</strong>
            <small>
              {privateFiles
                ? "This Phone app keeps recordings private. Sales XRay cannot read them."
                : recording === "off"
                  ? "Call recording is off."
                  : "Not confirmed by this phone yet."}
            </small>
          </span>
          <Button
            data-sx-feature="capture_guard_health_phone_settings"
            variant="ghost"
            onClick={onRecorder}
          >
            Phone settings
          </Button>
        </div>
      ) : null}
      {setup && !setup.folderPicked ? (
        <div className={styles.check}>
          <span>
            <strong>Recordings folder</strong>
            <small>No folder chosen yet.</small>
          </span>
          <Button
            data-sx-feature="capture_guard_health_choose_folder"
            variant="ghost"
            onClick={onFolder}
          >
            Choose folder
          </Button>
        </div>
      ) : null}
      {!status?.on || !consentOn ? (
        <div className={styles.check}>
          <span>
            <strong>Automatic uploads</strong>
            <small>
              {[
                status?.on
                  ? null
                  : status?.supported
                    ? "Off on this phone"
                    : "They run in the Sales XRay app on your phone",
                consentOn ? null : "Analyse my calls is off",
              ]
                .filter(Boolean)
                .join(" · ")}
            </small>
          </span>
          <Link
            data-sx-feature="capture_guard_health_settings_open"
            href={
              status?.supported
                ? "#automatic-call-uploads"
                : "/settings/devices"
            }
          >
            {status?.supported ? "Upload settings" : "Apps & devices"}
            <ChevronRight size={16} aria-hidden="true" />
          </Link>
        </div>
      ) : null}
      {setup ? (
        <p className={styles.checkNote}>
          {ago === null
            ? "This phone has not seen a recording yet."
            : ago < 1
              ? "Last recording saved less than a minute ago."
              : ago < 60
                ? `Last recording saved ${ago} minutes ago.`
                : `Last recording saved ${Math.floor(ago / 60)} hours ago.`}
          {status?.pending
            ? ` ${status.pending === 1 ? "1 call" : `${status.pending} calls`} on the way.`
            : ""}{" "}
          <button
            data-sx-feature="capture_guard_health_check_again"
            type="button"
            className={styles.again}
            onClick={onRefresh}
          >
            Check again
          </button>
        </p>
      ) : null}
      {privateFiles ? (
        <p>
          Company calling can record calls without reading this phone&apos;s
          private folder. It is being prepared for your company.{" "}
          <Link
            data-sx-feature="capture_guard_health_open_company_settings"
            href="/settings/organisation"
          >
            Open company settings
          </Link>
        </p>
      ) : null}
    </section>
  );
}
export function CaptureHealth(
  props: React.ComponentProps<typeof LegacyCaptureHealth>,
) {
  if (useCompanyApp()) return null;
  return <LegacyCaptureHealth {...props} />;
}

function LegacyCaptureHealth({
  status,
  consentOn,
  onStatus,
}: {
  status: AutoCaptureStatus | null;
  consentOn: boolean;
  /** The phone's answer after Try again. */
  onStatus?: (next: AutoCaptureStatus) => void;
}) {
  const [setup, setSetup] = useState<SetupStatus | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const answered = useCallback((next: SetupStatus | null) => {
    setSetup(next);
    setCheckedAt(Date.now());
  }, []);
  const refresh = useCallback(() => {
    void setupStatus().then(answered);
  }, [answered]);
  useEffect(() => {
    refresh();
    return onPhoneSignal((signal) => {
      if (signal === "resume" || signal === "recordings") refresh();
    });
  }, [refresh]);
  const explain = () =>
    notify({
      id: "capture-health",
      title: "Open your phone's recorder settings",
      message:
        "Use the Phone app on your phone to check call recording, then return here.",
      tone: "info",
    });
  return (
    <CaptureHealthView
      setup={setup}
      status={status}
      consentOn={consentOn}
      checkedAt={checkedAt}
      onRefresh={refresh}
      onRetry={() => {
        void autoCaptureRetry().then((next) => {
          if (next) onStatus?.(next);
          notify({
            id: "capture-retry",
            tone: "info",
            title: "Checking your waiting calls",
            message: "Calls whose problem is fixed upload in the next minute.",
            timeout: 5_000,
          });
        });
      }}
      onBattery={() => {
        void setupOpen("battery").then((opened) => {
          if (!opened)
            notify({
              id: "capture-health",
              title: "Open your phone's battery settings",
              message:
                "Find Sales XRay in Settings → Apps → Battery and choose No restrictions.",
              tone: "info",
            });
        });
      }}
      onRecorder={() => {
        void recorderOpen("settings").then((opened) => {
          if (!opened) explain();
        });
      }}
      onFolder={() => {
        void pickRecordingsFolder().then((next) => {
          if (next) answered(next);
          else explain();
        });
      }}
    />
  );
}
