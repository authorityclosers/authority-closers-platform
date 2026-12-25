"use client";

import { CALLS_PAGE_NAME } from "../calls-page-name";
import { X } from "lucide-react";
import Link from "next/link";
import type { MouseEvent } from "react";

import { storyHref } from "../acquisition-client";
import {
  useUploadArrived,
  useUploadSession,
  useUploadSnapshot,
} from "../hooks/upload-session";
import { useInApp } from "../in-app-client";
import { VoiceMark, type VoiceMarkState } from "../voice-stage/voice-mark";
import styles from "./upload-indicator.module.css";

function fileSizeLabel(bytes: number) {
  if (bytes < 1048576) return `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

/**
 * The minimized state of an upload owned by the root layout, shown on views
 * that do not display it themselves: the call's own voice, small, and the same
 * words as the big screen. It reports transport facts only: bytes in flight,
 * the server-bound call, or an unconfirmed outcome.
 */
export function UploadIndicator({
  onOpenIntake,
}: {
  /** Lets the mounted studio show the live upload in place of another call. */
  onOpenIntake?: () => void;
}) {
  const store = useUploadSession();
  const snapshot = useUploadSnapshot();
  const arrived = useUploadArrived();
  // It goes on from page to page, but not once the app or the tab is closed.
  const open = useInApp() ? "keep the app open" : "keep this tab open";
  if (
    !store ||
    snapshot.phase === "idle" ||
    (snapshot.phase !== "account_changed" && snapshot.viewed)
  )
    return null;
  if (snapshot.phase === "account_changed")
    return (
      <aside
        className={styles.indicator}
        aria-label="Upload status"
        data-upload-indicator="account_changed"
      >
        <VoiceMark state="rest" className={styles.mark} />
        <div className={styles.copy} role="status" aria-live="polite">
          <strong>Upload state cleared after an account change</strong>
          <span className={styles.note}>
            Check Calls under the account that started it before uploading
            again.
          </span>
        </div>
        <div className={styles.actions}>
          <Link
            data-sx-feature="shell_upload_indicator_analysis_open"
            className={styles.action}
            href="/analysis/calls"
          >
            Open {CALLS_PAGE_NAME}
          </Link>
        </div>
      </aside>
    );
  const upload = snapshot;
  const analysis = upload.phase === "saved" ? upload.analysis : undefined;
  const sending = upload.phase === "preparing" || upload.phase === "uploading";
  const starting =
    analysis?.state === "checking" || analysis?.state === "starting";
  const settle = () => store.settle(upload.intentId);
  const openIntake = (event: MouseEvent<HTMLAnchorElement>) => {
    if (upload.phase === "interrupted") settle();
    if (!onOpenIntake) return;
    event.preventDefault();
    onOpenIntake();
  };
  const mark: VoiceMarkState =
    sending || starting
      ? "working"
      : upload.phase === "saved" && analysis?.state !== "needs_action"
        ? "done"
        : "rest";
  const [title, note] = sending
    ? ["Sending your call", `${open} until it’s sent.`]
    : analysis?.state === "checking"
      ? ["Checking your recording", "It’s saved. The analysis starts next."]
      : analysis?.state === "starting"
        ? ["Starting your analysis", "Your recording is saved."]
        : analysis?.state === "accepted"
          ? [
              "Your call report is on its way",
              `It will be in ${CALLS_PAGE_NAME} when it’s ready.`,
            ]
          : analysis?.state === "needs_action"
            ? ["Your recording is saved", analysis.message]
            : upload.phase === "saved"
              ? ["Your recording is saved", ""]
              : [
                  "Not sure it arrived",
                  upload.reconciliation === "missing"
                    ? "The server did not find it. Review the terms before trying again."
                    : "Check before you send it again.",
                ];
  return (
    <aside
      className={styles.indicator}
      aria-label="Upload status"
      data-upload-indicator={upload.phase}
      data-analysis-start={analysis?.state}
    >
      <VoiceMark state={mark} className={styles.mark} />
      <div className={styles.copy}>
        <div role="status" aria-live="polite" className={styles.said}>
          <strong>{title}</strong>
          <span className={styles.aloud}> {upload.fileName}. </span>
          {note ? (
            <span className={sending ? styles.aloud : styles.note}>{note}</span>
          ) : null}
        </div>
        {/* It counts up all the time, so it stands outside what is read out. */}
        {sending ? (
          <span className={styles.note} aria-hidden="true">
            {upload.phase === "uploading" && arrived !== null
              ? `${Math.round(arrived * 100)}% sent`
              : fileSizeLabel(upload.totalBytes)}
            {` · ${open}`}
          </span>
        ) : null}
      </div>
      <div className={styles.actions}>
        {upload.phase === "saved" ? (
          <Link
            data-sx-feature="shell_upload_indicator_open_call"
            className={styles.action}
            href={storyHref(upload.submissionId, upload.homeHref)}
            onClick={settle}
          >
            Open<span className={styles.aloud}> call</span>
          </Link>
        ) : (
          <Link
            data-sx-feature="shell_upload_indicator_open_intake"
            className={styles.action}
            href={upload.homeHref}
            onClick={openIntake}
          >
            {sending ? "View" : "Check"}
            <span className={styles.aloud}> upload</span>
          </Link>
        )}
        {upload.phase === "saved" && !starting ? (
          <button
            data-sx-feature="shell_upload_indicator_dismiss_upload_status"
            type="button"
            className={styles.dismiss}
            aria-label="Dismiss upload status"
            onClick={settle}
          >
            <X size={18} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </aside>
  );
}
