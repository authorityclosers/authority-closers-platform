"use client";

/**
 * Settings → This phone → Call uploads (SX-AUTOUPLOAD, owner 25 Nov 2026: "auto upload is not working for any of
 * the people who are using it currently ... fix that feature"). Status first (judged design U1 v01-2): whether this
 * phone's lead calls go up by themselves, the last one sent, what waits and what failed with Retry, then the
 * folder, mobile data and older calls. iPhone and Google's Phone app get the plain truth and the way that works.
 * Words and states: call-uploads-rules.ts.
 */
import { useCompanyApp } from "../../company-app";
import {
  CircleAlert,
  CircleCheck,
  CircleSlash,
  ChevronRight,
  Smartphone,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { openCaptureSetup } from "../../capture-setup/capture-setup-gate";
import { openSetupStep } from "../../capture-setup/permissions-gate";
import { isIPhoneApp } from "../../in-app";
import {
  autoCaptureRetry,
  autoCaptureRetryOne,
  autoCaptureSetup,
  autoCaptureStates,
  autoCaptureStatus,
  inPhoneApp,
  onPhoneSignal,
  pickRecordingsFolder,
  recorderOpen,
  setupOpen,
  setupStatus,
  type AutoCaptureItem,
  type AutoCaptureStatus,
  type SetupStatus,
} from "../../leads/native-phone";
import { notify } from "../../notice-center";
import { OnOff } from "../../organisation/setup/on-off";
import { Button } from "../../ui/kit";
import { AutoAnalysisSheet } from "../auto-analysis-sheet";
import {
  callLine,
  canRetry,
  counts,
  folderLine,
  GAP_STEP,
  gapHere,
  headline,
  holdWords,
  unrecordedLine,
  rowTap,
  type Headline,
  type Where,
} from "./call-uploads-rules";
import styles from "./call-uploads.module.css";

function whereAmI(): Where {
  if (inPhoneApp()) return "android";
  if (
    typeof navigator !== "undefined" &&
    isIPhoneApp(navigator.userAgent, window)
  )
    return "iphone";
  return "web";
}

export function CallUploads() {
  if (useCompanyApp()) return null;
  return <LegacyCallUploads />;
}

function LegacyCallUploads() {
  const [where, setWhere] = useState<Where | null>(null);
  const [status, setStatus] = useState<AutoCaptureStatus | null>(null);
  const [setup, setSetup] = useState<SetupStatus | null>(null);
  const [items, setItems] = useState<AutoCaptureItem[]>([]);
  const [now, setNow] = useState(() => Date.now());
  /** The phone has answered, or its time to answer has passed. */
  const [answered, setAnswered] = useState(false);
  /** Its list of calls is read: until then there are no figures, never a 0. */
  const [listed, setListed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [agreeing, setAgreeing] = useState(false);
  const [shareHelp, setShareHelp] = useState(false);

  const refresh = useCallback(() => {
    // The list takes a slow phone much longer: what is wrong doesn't wait for it.
    void Promise.all([autoCaptureStatus(), setupStatus()]).then(
      ([nextStatus, nextSetup]) => {
        setStatus(nextStatus);
        setSetup(nextSetup);
        setNow(Date.now());
        setAnswered(true);
      },
    );
    void autoCaptureStates().then((next) => {
      setItems(next);
      setNow(Date.now());
      setListed(true);
    });
  }, []);

  useEffect(() => {
    // Where this runs is known only in the browser: set on the next task, never synchronously in the effect.
    const known = window.setTimeout(() => setWhere(whereAmI()), 0);
    refresh();
    const tick = window.setInterval(() => setNow(Date.now()), 30_000);
    const off = onPhoneSignal((signal) => {
      if (signal === "resume" || signal === "recordings") refresh();
    });
    return () => {
      window.clearTimeout(known);
      window.clearInterval(tick);
      off();
    };
  }, [refresh]);

  const turnOn = async (wifiOnly: boolean) => {
    setBusy(true);
    try {
      setStatus(await autoCaptureSetup(true, wifiOnly));
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      if (code === "standing_consent_required") setAgreeing(true);
      else if (code === "profile_required")
        notify({
          id: "call-uploads",
          tone: "error",
          title: "Complete your profile first",
          message:
            "Calls upload only once your profile has your name and phone number.",
        });
      else {
        const gap = gapHere(status, setup);
        if (gap) openSetupStep(GAP_STEP[gap]);
        else
          notify({
            id: "call-uploads",
            tone: "error",
            title: "Uploads didn't turn on",
            message:
              "Allow upload notices and check the recordings folder, then try again.",
          });
      }
    } finally {
      setBusy(false);
      refresh();
    }
  };

  if (where === null) return null;
  // A small phone takes a few seconds to answer: until then nothing is claimed.
  const asking = where === "android" && !answered;
  const top: Headline = asking
    ? {
        tone: "blocked",
        title: "Checking this phone",
        line: "This takes a few seconds.",
        action: null,
      }
    : headline(where, status, setup, now);
  const { today, waiting, failed } = counts(items, now);
  const wifiOnly = status?.wifiOnly ?? false;
  const Icon = asking
    ? Smartphone
    : top.tone === "ok"
      ? CircleCheck
      : top.tone === "blocked"
        ? CircleSlash
        : CircleAlert;

  const act = () => {
    switch (top.action) {
      case "turn_on":
        return void turnOn(wifiOnly);
      case "again":
        setAnswered(false);
        return refresh();
      case "agree":
        return setAgreeing(true);
      case "notices":
      case "calls":
      case "folder":
        return openSetupStep(GAP_STEP[top.action]);
      case "recorder":
        return void recorderOpen("settings");
      case "battery":
        return void setupOpen("battery").then((opened) => {
          if (!opened)
            notify({
              id: "call-uploads",
              tone: "info",
              title: "Open your phone's battery settings",
              message:
                "Find Sales XRay in Settings → Apps → Battery and choose No restrictions.",
            });
        });
      case "share_help":
        return setShareHelp((open) => !open);
      default:
        return undefined;
    }
  };
  const actionLabel: Record<string, string> = {
    turn_on: "Turn uploads on",
    again: "Try again",
    agree: "Read and agree",
    notices: "Allow notices",
    calls: "Allow call history",
    folder: "Fix this",
    recorder: "Open Phone settings",
    battery: "Fix battery",
    share_help: shareHelp ? "Hide the steps" : "Show me how",
  };

  return (
    <div className={styles.screen}>
      <section
        className={styles.card}
        data-card=""
        data-tone={top.tone}
        aria-live="polite"
      >
        <div className={styles.head}>
          <Icon className={styles.icon} size={40} aria-hidden="true" />
          <div>
            <h2 className={styles.title}>{top.title}</h2>
            <p className={styles.line}>{top.line}</p>
          </div>
        </div>
        {top.action && actionLabel[top.action] ? (
          <Button
            data-sx-feature="settings_call_uploads_act"
            variant="primary"
            disabled={busy}
            onClick={act}
          >
            {actionLabel[top.action]}
          </Button>
        ) : null}
        {top.action === "upload" ? (
          <Link
            data-sx-feature="settings_call_uploads_upload_a_call"
            className={styles.primaryLink}
            href="/analysis/new"
          >
            Upload a call
          </Link>
        ) : null}
        {top.action === "profile" ? (
          <Link
            data-sx-feature="settings_auto_capture_open_profile"
            className={styles.primaryLink}
            href="/settings/profile"
          >
            Open Profile
          </Link>
        ) : null}
        {top.action === "open_app" ? (
          <Link
            data-sx-feature="settings_call_uploads_get_the_android_app"
            className={styles.primaryLink}
            href="/settings/devices"
          >
            Get the Android app
          </Link>
        ) : null}
        {shareHelp ? (
          <ol className={styles.steps}>
            <li>Open your Phone app and tap Recents.</li>
            <li>Tap the call with your lead, then its recording.</li>
            <li>Tap Share and choose Sales XRay.</li>
            <li>
              Sales XRay puts it on that lead&apos;s call and analyses it.
            </li>
          </ol>
        ) : null}
        {where === "iphone" ? (
          <ol className={styles.steps}>
            <li>
              iPhone records a call into Notes (iOS 18.1 and later), or use
              Voice Memos for an in-person meeting.
            </li>
            <li>
              In Notes or Voice Memos, tap the recording, then Share → Save to
              Files.
            </li>
            <li>Here, tap Upload a call and pick it from Files.</li>
          </ol>
        ) : null}
        {where === "android" &&
        status?.supported &&
        listed &&
        (top.tone === "ok" || top.tone === "attention") ? (
          <dl className={styles.figures}>
            <div>
              <dt>Sent today</dt>
              <dd data-tone="ok">{today}</dd>
            </div>
            <div>
              <dt>Waiting</dt>
              <dd>{waiting.length}</dd>
            </div>
            <div>
              <dt>Failed</dt>
              <dd data-tone={failed.length ? "bad" : undefined}>
                {failed.length}
              </dd>
            </div>
          </dl>
        ) : null}
        {where === "android" && status?.on && unrecordedLine(status) ? (
          <p className={styles.line}>{unrecordedLine(status)}</p>
        ) : null}
      </section>

      {failed.length ? (
        <section className={styles.card} data-card="" aria-label="Not uploaded">
          <h3 className={styles.cardTitle}>Not uploaded</h3>
          <ul className={styles.rows}>
            {failed.map((item) => (
              <li key={item.id ?? item.eventId} className={styles.row}>
                <span className={styles.rowText}>
                  <strong>{item.leadName ?? "A lead's call"}</strong>
                  <small>{holdWords(item.hold)}</small>
                  {callLine(item, now) ? (
                    <small>{callLine(item, now)}</small>
                  ) : null}
                </span>
                {rowTap(item) ? (
                  <Button
                    data-sx-feature="settings_call_uploads_retry"
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      void autoCaptureRetryOne(item.id as string).then(
                        (next) => {
                          if (next) setStatus(next);
                          refresh();
                        },
                      )
                    }
                  >
                    {rowTap(item)}
                  </Button>
                ) : item.leadId ? (
                  <Link
                    data-sx-feature="settings_call_uploads_open_lead"
                    className={styles.rowLink}
                    href={`/leads?lead=${encodeURIComponent(item.leadId)}`}
                  >
                    Open lead
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
          {failed.filter(canRetry).length > 1 ? (
            <Button
              data-sx-feature="settings_call_uploads_try_all_again"
              variant="ghost"
              disabled={busy}
              onClick={() =>
                void autoCaptureRetry().then((next) => {
                  if (next) setStatus(next);
                  refresh();
                })
              }
            >
              Try all again
            </Button>
          ) : null}
        </section>
      ) : null}

      {waiting.length ? (
        <section className={styles.card} data-card="" aria-label="Waiting">
          <h3 className={styles.cardTitle}>Waiting</h3>
          <ul className={styles.rows}>
            {waiting.map((item) => {
              const left = Math.max(
                0,
                Math.ceil(((item.due ?? 0) - now) / 1000),
              );
              return (
                <li key={item.id ?? item.eventId} className={styles.row}>
                  <span className={styles.rowText}>
                    <strong>{item.leadName ?? "A lead's call"}</strong>
                    <small>
                      {item.state === "uploading"
                        ? "Uploading now"
                        : left > 0
                          ? `Uploads in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} · Undo is in the notice`
                          : "Uploads when the phone has a connection"}
                    </small>
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {where === "android" && status?.supported && top.tone !== "blocked" ? (
        <section
          className={styles.card}
          data-card=""
          aria-label="Upload settings"
        >
          <h3 className={styles.cardTitle}>Settings</h3>
          <div className={styles.setting}>
            <span className={styles.rowText}>
              <strong>Recordings folder</strong>
              <small>{folderLine(status, setup)}</small>
            </span>
            <Button
              data-sx-feature="settings_call_uploads_change"
              variant="ghost"
              disabled={busy}
              onClick={() => void pickRecordingsFolder().then(refresh)}
            >
              Change
            </Button>
          </div>
          <div className={styles.setting}>
            <span className={styles.rowText}>
              <strong>Upload on mobile data</strong>
              <small>
                {wifiOnly ? "Off: waits for Wi-Fi" : "On: any network"}
              </small>
            </span>
            <OnOff
              label="Upload on mobile data"
              on={!wifiOnly}
              disabled={busy}
              onChange={(on) => {
                const wifi = !on;
                if (status.on) void turnOn(wifi);
                else setStatus({ ...status, wifiOnly: wifi });
              }}
            />
          </div>
          <Link
            data-sx-feature="settings_call_uploads_find_older_calls"
            className={styles.setting}
            href="/analysis/calls#old-calls"
          >
            <span className={styles.rowText}>
              <strong>Find older calls</strong>
              <small>
                Lead calls of the last 30 days recorded on this phone
              </small>
            </span>
            <ChevronRight size={18} aria-hidden="true" />
          </Link>
          <button
            type="button"
            data-sx-feature="settings_auto_capture_go_through_call_capture"
            className={styles.setting}
            onClick={() => openCaptureSetup()}
          >
            <span className={styles.rowText}>
              <strong>Go through the set-up again</strong>
              <small>What this phone allows, step by step</small>
            </span>
            <ChevronRight size={18} aria-hidden="true" />
          </button>
          {status.on ? (
            <Button
              data-sx-feature="settings_call_turn_uploads_off"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void autoCaptureSetup(false, wifiOnly)
                  .then(setStatus)
                  .finally(() => {
                    setBusy(false);
                    refresh();
                  });
              }}
            >
              Turn uploads off
            </Button>
          ) : null}
        </section>
      ) : null}

      <p className={styles.foot}>
        Only calls with your leads are uploaded. Every call shows a 60-second
        Undo first.
      </p>

      <AutoAnalysisSheet
        open={agreeing}
        onClose={() => setAgreeing(false)}
        onSaved={(view) => {
          setAgreeing(false);
          if (view.state !== "on") return;
          // Agreeing again turns this phone back on when the change of terms stopped it (older app builds);
          // newer builds kept uploads on and send the waiting calls by themselves.
          if (status?.supported && !status.on) void turnOn(wifiOnly);
          else void autoCaptureRetry().then(refresh);
        }}
      />
    </div>
  );
}
