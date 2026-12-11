"use client";

/**
 * A lead holds one recording per call, as many calls as it had (Dipak, 11 Dec
 * 2026: Rajesh's first call dropped after a minute and the phone captured it;
 * the 30-minute call came from his other number, was uploaded by hand, and
 * had no way onto Rajesh). On the lead the seller adds another call's
 * recording from their files, or adds a call they already uploaded: either
 * way it is a call of its own, whatever number it came from. The same audio
 * twice is still refused by the server (one recording, one call).
 */

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import {
  acquisition,
  parseSubmissionLibraryPage,
  type LibrarySubmission,
} from "../acquisition-client";
import { notify } from "../notice-center";
import { Button } from "../ui/kit";
import { LeadsError, when, type LeadDetail } from "./leads-client";
import { clockTime } from "./phone-call-text";
import { Sheet } from "./sheet-frame";
import { linkUploadedCall } from "./simulated-call";
import { notifyLeadEvidenceChanged } from "./use-phone-evidence-refresh";
import styles from "./another-recording.module.css";

/** True once a call on this lead has its recording. */
export function hasRecording(detail: LeadDetail): boolean {
  return detail.events.some(
    (event) => event.kind === "call" && event.recording,
  );
}

/**
 * The lead page's file picker words: another call's once one is recorded,
 * except right after a call, when it is that call's recording.
 */
export function recordingPickWords(
  detail: LeadDetail,
  found: boolean,
  afterCall = false,
): { label: string; sub: string } {
  if (found)
    return {
      label: "Pick a different recording",
      sub: "From your phone's recordings or files.",
    };
  if (!afterCall && hasRecording(detail))
    return {
      label: "Add another call’s recording",
      sub: "A second call, or one from another number. It’s saved as its own call with its own Report.",
    };
  return {
    label: "Add the recording",
    sub: "Pick the call your phone just recorded. Sales X-Ray analyses it and puts its Report here.",
  };
}

const DUPLICATE_START = "This recording is already on another call.";

/** The server's one-recording-one-call refusal, in words for a picked file. */
export function uploadProblem(reason: LeadsError): string {
  return reason.status === 409 && reason.message.startsWith(DUPLICATE_START)
    ? "This recording is already on another call. Pick the recording of the call you want to add."
    : reason.message;
}

/** The viewer's uploaded calls no lead names yet, newest first. */
export function unlinkedCalls(value: unknown): LibrarySubmission[] {
  return parseSubmissionLibraryPage(value).submissions.filter(
    (call) => !call.lead,
  );
}

function callName(call: LibrarySubmission): string {
  return call.label?.displayName?.trim() || "Uploaded call";
}

export function LinkUploadedCall({
  detail,
  onDone,
}: {
  detail: LeadDetail;
  onDone: (next: LeadDetail) => void;
}) {
  const [open, setOpen] = useState(false);
  const [calls, setCalls] = useState<LibrarySubmission[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);

  const close = () => {
    task.current?.abort();
    task.current = null;
    setOpen(false);
    setCalls(null);
    setFailed(false);
    setChosen(null);
    setBusy(false);
  };
  const start = () => {
    task.current?.abort();
    const controller = new AbortController();
    task.current = controller;
    setOpen(true);
    setFailed(false);
    acquisition("/submissions?include_leads=true", {
      signal: controller.signal,
    }).then(
      (value) => {
        if (controller.signal.aborted) return;
        try {
          setCalls(unlinkedCalls(value));
        } catch {
          setFailed(true);
        }
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
  };
  const add = async () => {
    const controller = task.current;
    if (!chosen || !controller || busy) return;
    setBusy(true);
    try {
      const next = await linkUploadedCall(detail, chosen, controller.signal);
      if (controller.signal.aborted) return;
      notify({
        id: "lead-link-call",
        tone: "success",
        title: `Call added to ${detail.lead.name}`,
      });
      notifyLeadEvidenceChanged(detail.lead.lead_id);
      onDone(next);
      close();
    } catch (reason) {
      if (controller.signal.aborted) return;
      setBusy(false);
      notify({
        id: "lead-link-call",
        tone: "error",
        title: "The call wasn’t added",
        message:
          reason instanceof LeadsError
            ? uploadProblem(reason)
            : "Check your connection and try again.",
      });
    }
  };

  return (
    <>
      <button type="button" className={styles.trigger} onClick={start}>
        Add a call you already uploaded
      </button>
      {open
        ? createPortal(
            <Sheet
              open={open}
              label="Add a call you uploaded"
              onClose={close}
              footer={
                <div className={styles.footer}>
                  <Button
                    variant="primary"
                    disabled={!chosen || busy}
                    onClick={() => void add()}
                  >
                    {busy ? "Adding the call…" : `Add to ${detail.lead.name}`}
                  </Button>
                </div>
              }
            >
              <div className={styles.body}>
                <h2>Add a call you uploaded</h2>
                <p>
                  Your uploaded calls that aren’t on a lead yet. The call joins
                  this lead as its own call, from any number.
                </p>
                {failed ? (
                  <p role="alert">
                    Your calls didn’t load. Close this and try again.
                  </p>
                ) : calls === null ? (
                  <p role="status">Getting your calls…</p>
                ) : calls.length === 0 ? (
                  <p role="status">
                    No uploaded calls without a lead. Add the recording from
                    your files instead.
                  </p>
                ) : (
                  <ul className={styles.list} aria-label="Uploaded calls">
                    {calls.map((call) => (
                      <li key={call.id}>
                        <label className={styles.row}>
                          <input
                            type="radio"
                            name="uploaded-call"
                            checked={chosen === call.id}
                            disabled={busy}
                            onChange={() => setChosen(call.id)}
                          />
                          <span>
                            <strong>{callName(call)}</strong>
                            <small>
                              {clockTime(call.durationSeconds)} ·{" "}
                              {when(call.createdAt)}
                            </small>
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </Sheet>,
            document.body,
          )
        : null}
    </>
  );
}
