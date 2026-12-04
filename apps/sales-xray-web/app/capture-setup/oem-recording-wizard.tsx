"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useWorkspaceAccess } from "../workspace-access";
import { Button } from "../ui/kit";
import { newCallHref } from "../new-call-navigation";
import {
  askCallAccess,
  onPhoneSignal,
  pickRecordingsFolder,
  recorderOpen,
  recorderStatus,
  recordingHealth,
  setupStatus,
  setupTest,
  type RecorderProfile,
  type RecordingVerification,
  type SetupStatus,
} from "../leads/native-phone";
import { oemGuide } from "./oem-recording-guide";
import styles from "./oem-recording-wizard.module.css";

type Props = {
  titleId?: string;
  status: SetupStatus;
  onDone: () => void;
  onLater: () => void;
  onRefresh?: () => Promise<unknown>;
};
/** Remount per authenticated account/session so pending native results cannot cross accounts. */
export function OemRecordingWizard(props: Props) {
  const access = useWorkspaceAccess();
  if (!access?.authenticated || access.status !== "ready" || !access.context)
    return (
      <p role="status">
        Sign in and select your workspace to check recording on this phone.
      </p>
    );
  const { tenantId, personId, sessionId } = access.context;
  return (
    <Wizard
      key={`${tenantId}:${personId}:${sessionId}`}
      {...props}
      identity={`${tenantId}:${personId}`}
    />
  );
}
function Wizard({
  titleId,
  status: initial,
  identity,
  onDone,
  onLater,
  onRefresh,
}: Props & { identity: string }) {
  const [status, setStatus] = useState(initial);
  const [profile, setProfile] = useState<RecorderProfile | null>(
    initial.recorder,
  );
  const [test, setTest] = useState<RecordingVerification | null>(null);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [noRecorder, setNoRecorder] = useState(false);
  const alive = useRef(true);
  const sequence = useRef(0);
  const guide = oemGuide(status.family);
  const unusable =
    !profile || profile.kind === "private" || profile.kind === "unsupported";
  // Local health first: no connection needed after the account was bound. Binding itself is authenticated natively.
  useEffect(() => {
    alive.current = true;
    const token = ++sequence.current;
    void (async () => {
      const health =
        (await recordingHealth(identity)) ??
        (await recordingHealth(identity, "captureHealthBind"));
      const verification = await setupTest(identity, "setupTestStatus");
      if (alive.current && token === sequence.current) {
        setNoRecorder(health?.state === "no_recorder");
        setTest(verification);
      }
    })();
    return () => {
      alive.current = false;
      sequence.current = token + 1;
    };
  }, [identity]);
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setNote(null);
    try {
      await action();
    } catch {
      if (alive.current)
        setNote(
          "The phone could not finish that check. Reconnect and try again.",
        );
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const refresh = async () => {
    const token = ++sequence.current;
    const [current, next, verification] = await Promise.all([
      recorderStatus(),
      setupStatus(),
      setupTest(identity, "setupTestStatus"),
    ]);
    if (!alive.current || token !== sequence.current) return;
    setProfile(current);
    setTest(verification);
    if (next) {
      setStatus(next);
      setNoRecorder(next.captureHealth?.state === "no_recorder");
    }
    if (!current) setNote("The Phone app could not be checked. Try again.");
    else
      setNote(
        `Detected: ${current.dialerLabel}. ${current.kind === "unsupported" ? "This default Phone app cannot provide call recordings. Choose another Phone app." : current.kind === "private" ? "Its recordings are private; use Share or choose another Phone app." : "Check its recording setting, then continue."}`,
      );
    await onRefresh?.();
  };
  const readLatest = useRef(refresh);
  useEffect(() => {
    readLatest.current = refresh;
  });
  useEffect(
    () =>
      onPhoneSignal((event) => {
        if (event === "resume") void readLatest.current();
      }),
    [identity],
  );
  const open = async (what: "settings" | "defaultDialer" | "odialer") => {
    if (!(await recorderOpen(what)) && alive.current)
      setNote(
        "That screen is unavailable. Follow the steps in Android Settings, then Check again.",
      );
  };
  const no = async (value: boolean) => {
    const token = ++sequence.current;
    const health = await recordingHealth(
      identity,
      "captureHealthNoRecorder",
      value,
    );
    if (!alive.current || token !== sequence.current) return;
    if (!health || (health.state === "no_recorder") !== value) {
      setNote("The phone could not save that choice. Try again.");
      return;
    }
    setNoRecorder(value);
    setTest(null);
    await onRefresh?.();
  };
  const verify = async (method: "setupTestBegin" | "setupTestDetection") => {
    const token = ++sequence.current;
    const health =
      (await recordingHealth(identity)) ??
      (await recordingHealth(identity, "captureHealthBind"));
    if (!health) {
      if (alive.current)
        setNote("Reconnect to confirm this account, then try again.");
      return;
    }
    const value = await setupTest(identity, method);
    if (!alive.current || token !== sequence.current) return;
    setTest(value);
    if (!value)
      setNote(
        "Test detection is unavailable. Update the app, check work-call history access and your connection, then try again. Recording is not verified.",
      );
    await onRefresh?.();
  };
  return (
    <section className={styles.wizard} aria-label="Recording setup">
      <h1 id={titleId}>Set up call recording</h1>
      <ol className={styles.steps} aria-label="Recording setup steps">
        {["Auto-record", "Folder", "Verify"].map((label, i) => (
          <li key={label} aria-current={i === step ? "step" : undefined}>
            <button type="button" disabled={busy} onClick={() => setStep(i)}>
              {i + 1}. {label}
            </button>
          </li>
        ))}
      </ol>
      <p>
        Detected Phone app:{" "}
        <strong>{profile?.dialerLabel ?? "Unavailable"}</strong>
      </p>
      {noRecorder ? (
        <>
          <p role="status">
            This phone has no recorder. Recording reminders are off for this
            Phone app. You can still attach a recording manually.
          </p>
          <Link href={newCallHref()}>Attach a recording</Link>
          <Button onClick={() => void run(() => no(false))} disabled={busy}>
            Check recorder again
          </Button>
          <Button onClick={onLater}>Continue with manual attach</Button>
        </>
      ) : (
        <>
          {step === 0 ? (
            <>
              {profile?.kind === "unsupported" ? (
                <p role="status">
                  {profile.dialerLabel} cannot provide call recordings. Choose
                  the built-in Phone app or a supported recorder.
                </p>
              ) : null}
              <ol className={styles.guide}>
                {guide.steps.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ol>
              <p>
                Menu names and recording availability vary by Android version,
                region and carrier. Tell the other person before recording.
              </p>
              {guide.family === "xiaomi" ? (
                <details>
                  <summary>Only Google Phone is listed?</summary>
                  <p>
                    On some Xiaomi / Redmi / POCO phones, manually entering
                    *#*#556688#*#* in Google Phone opens Alternate Phone and
                    Contacts. Some versions use *#*#4838#*#*. If the page
                    appears, enable the built-in Phone app and choose it in
                    Default apps. These optional codes do not work on every
                    phone. If unavailable, use Google Phone Share or manual
                    attach.
                  </p>
                </details>
              ) : null}
              <div className={styles.actions}>
                <Button
                  disabled={busy}
                  onClick={() => void run(() => open("settings"))}
                >
                  Open Phone settings
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => void run(() => open("defaultDialer"))}
                >
                  Choose default Phone app
                </Button>
                {guide.oplus ? (
                  <Button
                    disabled={busy}
                    onClick={() => void run(() => open("odialer"))}
                  >
                    Find ODialer
                  </Button>
                ) : null}
                <Button disabled={busy} onClick={() => void run(refresh)}>
                  I&apos;ve switched → Check again
                </Button>
                <Button disabled={busy || unusable} onClick={() => setStep(1)}>
                  Continue to Folder
                </Button>
              </div>
            </>
          ) : step === 1 ? (
            <>
              <p>
                Choose the folder your Phone app saves calls in, then tap Use
                this folder → Allow. Choose the actual Call recordings folder,
                not its parent.
              </p>
              {profile?.folders.map((folder) => (
                <p className={styles.metadata} key={folder.path}>
                  {folder.path}
                </p>
              ))}
              <p>
                {status.folderPicked
                  ? "Recordings folder chosen. The test will check live access."
                  : "No recordings folder chosen yet."}
              </p>
              <div className={styles.actions}>
                <Button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await pickRecordingsFolder();
                      await refresh();
                    })
                  }
                >
                  Choose recordings folder
                </Button>
                <Button
                  disabled={busy || !status.folderPicked || unusable}
                  onClick={() => setStep(2)}
                >
                  Continue to Verify
                </Button>
              </div>
            </>
          ) : (
            <>
              <p>
                Start the test before making a new call to a lead in this
                workspace. Tell the lead about recording and speak for at least
                10 seconds. After hanging up, wait 15 seconds for the Phone app
                to save it, then tap Test detection. This check keeps files on
                this phone.
              </p>
              <p role="status">
                {test?.passed
                  ? `Recording verified · ${test.callSeconds} seconds`
                  : test?.state === "expired"
                    ? "Test expired. Start a new test and make a new lead call."
                    : test?.state === "setup_changed"
                      ? "Phone app or access changed. Start a new test."
                      : "Waiting for your first recorded call"}
              </p>
              {test ? (
                <div className={styles.metadata}>
                  <p>
                    Recordings found: {test.recordingsFound}
                    {test.countLimited ? "+" : ""}
                  </p>
                  <p>Latest file: {test.latestFile ?? "None found"}</p>
                  <p>
                    Hours since latest recording:{" "}
                    {test.hoursSinceLatest === null
                      ? "Unknown"
                      : test.hoursSinceLatest.toFixed(1)}
                  </p>
                </div>
              ) : null}
              <p>
                Old files and short, unknown or ambiguous matches cannot pass.
                If a file saves late, try Test detection again. Work-call
                history access and a current lead book are required.
              </p>
              <div className={styles.actions}>
                <Button
                  disabled={busy || unusable || !status.folderPicked}
                  onClick={() => void run(() => verify("setupTestBegin"))}
                >
                  Start a new test
                </Button>
                <Button
                  disabled={busy || unusable || test?.state !== "waiting"}
                  onClick={() => void run(() => verify("setupTestDetection"))}
                >
                  Test detection
                </Button>
                <Button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await askCallAccess();
                      await refresh();
                    })
                  }
                >
                  Allow work-call history
                </Button>
                <Link href="/leads">Open leads to make the test call</Link>
                <Button
                  disabled={busy || !test?.passed || unusable}
                  onClick={() =>
                    void run(async () => {
                      const current = await setupTest(
                        identity,
                        "setupTestStatus",
                      );
                      if (!alive.current) return;
                      setTest(current);
                      if (current?.passed) {
                        await onRefresh?.();
                        if (alive.current) onDone();
                      } else
                        setNote(
                          "Recording is not verified. Check the Phone app, folder and test again.",
                        );
                    })
                  }
                >
                  Finish recording setup
                </Button>
              </div>
            </>
          )}
          {profile?.kind === "private" ? (
            <p>
              Google Phone keeps recordings inside the Phone app. Open Phone →
              Recents → the recorded call → Share → Sales X-Ray, when Share is
              offered. Sharing stays a manual choice.
            </p>
          ) : null}
          <Link href={newCallHref()}>Attach a recording manually</Link>
          <Button
            disabled={busy}
            variant="ghost"
            onClick={() => void run(() => no(true))}
          >
            My phone has no recorder
          </Button>
          <Button disabled={busy} variant="ghost" onClick={onLater}>
            Set up later
          </Button>
        </>
      )}
      {note ? <p role="alert">{note}</p> : null}
    </section>
  );
}
