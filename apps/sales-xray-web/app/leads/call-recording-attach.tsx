"use client";

import { useCompanyApp } from "../company-app";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  MAX_ACQUISITION_FILE_BYTES,
  type UploadPolicy,
} from "../acquisition-client";
import { notify } from "../notice-center";
import { Button } from "../ui/kit";
import { useWorkspaceAccess } from "../workspace-access";
import { readLead, type LeadDetail } from "./leads-client";
import { Sheet } from "./sheet-frame";
import {
  attemptId,
  readUploadPolicy,
  runRecordingUpload,
} from "./simulated-call";
import { notifyLeadEvidenceChanged } from "./use-phone-evidence-refresh";
import styles from "./call-recording-attach.module.css";

type Target = { leadId: string; eventId: string };
type Ready = { lead: LeadDetail; policy: UploadPolicy };

/** A manual recording must join this call, never a separate analysis. */
export function CallRecordingAttach({
  visible = true,
  ...target
}: Target & { visible?: boolean }) {
  const access = useWorkspaceAccess();
  const identity =
    access?.status === "ready" && access.authenticated && access.context
      ? JSON.stringify([
          access.context.tenantId,
          access.context.personId,
          access.context.sessionId,
        ])
      : null;
  // Switching away and back creates a new instance; old files and consent cannot return.
  return (
    <AttachForCall
      key={JSON.stringify([identity, target.leadId, target.eventId])}
      {...target}
      identity={identity}
      visible={visible}
    />
  );
}

function ownsCall(lead: LeadDetail, target: Target, ownSubmission?: string) {
  return (
    lead.can_edit &&
    lead.lead.lead_id === target.leadId &&
    lead.events.some(
      (event) =>
        event.kind === "call" &&
        event.event_id === target.eventId &&
        (!event.recording ||
          (!!ownSubmission && event.submission_id === ownSubmission)),
    )
  );
}

function AttachForCall({
  identity,
  visible,
  ...target
}: Target & { identity: string | null; visible: boolean }) {
  const company = useCompanyApp();
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState<Ready | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const task = useRef<AbortController | null>(null);
  const sending = useRef(false);
  const attempt = useRef("");
  useEffect(() => () => task.current?.abort(), []);

  const close = () => {
    task.current?.abort();
    task.current = null;
    sending.current = false;
    setOpen(false);
    setReady(null);
    setFile(null);
    setAgreed(false);
    setBusy(false);
  };
  const problem = () =>
    notify({
      id: "call-recording-attach",
      tone: "error",
      title: "Recording needs another try",
      message: "Open this call again and try once more.",
    });
  const start = async () => {
    if (!identity || task.current) return;
    const controller = new AbortController();
    task.current = controller;
    setOpen(true);
    try {
      const [lead, policy] = await Promise.all([
        readLead(target.leadId, controller.signal, true),
        readUploadPolicy(controller.signal),
      ]);
      if (controller.signal.aborted) return;
      if (!ownsCall(lead, target)) throw new Error("Call unavailable");
      setReady({ lead, policy });
    } catch {
      if (controller.signal.aborted) return;
      problem();
      close();
    }
  };
  const choose = (picked: File | undefined) => {
    if (!picked || !ready || sending.current) return;
    if (
      !picked.size ||
      picked.size >
        Math.min(ready.policy.maximum_file_bytes, MAX_ACQUISITION_FILE_BYTES)
    ) {
      setFile(null);
      setAgreed(false);
      notify({
        id: "call-recording-file",
        tone: "error",
        title: "Choose another recording",
        message: "This file is empty or too large.",
      });
      return;
    }
    setFile(picked);
    attempt.current = crypto.randomUUID();
    setAgreed(false);
  };
  const send = async () => {
    const controller = task.current;
    if (
      !identity ||
      !controller ||
      controller.signal.aborted ||
      !ready ||
      !file ||
      !agreed ||
      sending.current
    )
      return;
    sending.current = true;
    setBusy(true);
    try {
      // Same submission identity as runRecordingUpload: a failure after attachment
      // can resume this attempt, but can never replace another recording.
      const ownSubmission = await attemptId(
        `lead-recording:${target.leadId}:${attempt.current}`,
      );
      if (controller.signal.aborted) return;
      const lead = await readLead(target.leadId, controller.signal, true);
      if (controller.signal.aborted) return;
      if (!ownsCall(lead, target, ownSubmission))
        throw new Error("Call unavailable");
      await runRecordingUpload({
        lead,
        file,
        policy: ready.policy,
        callEventId: target.eventId,
        attempt: attempt.current,
        consent: "accepted",
        onStep: () => undefined,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      notify({
        id: "call-recording-attach",
        tone: "success",
        title: "Recording attached",
      });
      notifyLeadEvidenceChanged(target.leadId);
      window.dispatchEvent(
        new CustomEvent("sx-phone", { detail: { event: "recordings" } }),
      );
      close();
    } catch {
      if (controller.signal.aborted) return;
      sending.current = false;
      setBusy(false);
      problem();
    }
  };
  return (
    <>
      {visible ? (
        <button
          type="button"
          className={styles.trigger}
          disabled={!identity}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            void start();
          }}
        >
          {company ? "Add a recording" : "Attach a recording"}
        </button>
      ) : null}
      {open
        ? createPortal(
            <CallAttachmentSheet
              open={open}
              policy={ready?.policy ?? null}
              selected={!!file}
              agreed={agreed}
              busy={busy}
              onClose={close}
              onChoose={choose}
              onAgree={setAgreed}
              onSend={() => void send()}
            />,
            document.body,
          )
        : null}
    </>
  );
}

/** Pure sheet view for synthetic screenshots; no reads, upload, or native calls. */
export function CallAttachmentSheet({
  open,
  policy,
  selected,
  agreed,
  busy,
  onClose,
  onChoose,
  onAgree,
  onSend,
}: {
  open: boolean;
  policy: UploadPolicy | null;
  selected: boolean;
  agreed: boolean;
  busy: boolean;
  onClose: () => void;
  onChoose: (file: File | undefined) => void;
  onAgree: (agreed: boolean) => void;
  onSend: () => void;
}) {
  return (
    <Sheet
      open={open}
      label="Attach this call’s recording"
      onClose={onClose}
      footer={
        <div className={styles.footer}>
          <Button
            variant="primary"
            disabled={!policy || !selected || !agreed || busy}
            onClick={onSend}
          >
            {busy ? "Attaching recording…" : "Attach and analyse"}
          </Button>
        </div>
      }
    >
      <div className={styles.body}>
        <h2>Attach this call’s recording</h2>
        <p>The recording and report will stay with this call on the lead.</p>
        {policy ? (
          <>
            <label className={styles.picker}>
              Choose this call’s recording
              <input
                aria-label="Choose this call’s recording"
                type="file"
                accept="audio/*,video/mp4,.amr,.3gp"
                disabled={busy}
                onChange={(event) => onChoose(event.target.files?.[0])}
              />
            </label>
            {selected ? <p role="status">Recording selected</p> : null}
            <details>
              <summary>{policy.title}</summary>
              <p>{policy.description}</p>
            </details>
            <label className={styles.consent}>
              <input
                type="checkbox"
                checked={agreed}
                disabled={busy}
                onChange={(event) => onAgree(event.target.checked)}
              />
              The customer knows this call is recorded, and I agree to these
              terms
            </label>
          </>
        ) : (
          <div role="status">
            <p>Getting this call and the recording terms…</p>
            <div className={styles.loading} aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
          </div>
        )}
      </div>
    </Sheet>
  );
}
