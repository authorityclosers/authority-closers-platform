"use client";

import { useState } from "react";
import { CallTrack, trackFor } from "../../leads/auto-capture-state";
import { CallAttachmentSheet } from "../../leads/call-recording-attach";
import { CallReportProgress } from "../../leads/wrap-up";
import type { CaptureCall } from "../../leads/capture-guard-client";
import type { RecordingHealth } from "../../leads/native-phone";
import { Panel } from "../../ui/kit";
import { WorkspaceAccessContext } from "../../workspace-access";
import styles from "./preview.module.css";

// Fixed synthetic evidence, no API or native bridge installation.
const now = Date.parse("2026-12-06T12:00:00Z");
const call: CaptureCall = {
  event_id: "synthetic-call",
  lead_id: "synthetic-lead",
  person_id: "synthetic-person",
  at: new Date(now - 10 * 60_000).toISOString(),
  state: "waiting",
  submission_id: null,
  attention: false,
};
const health = (extra: Partial<RecordingHealth> = {}): RecordingHealth => ({
  state: "not_recording",
  cause: "recorder_off",
  fix: "recorder",
  checkedAt: now,
  title: "",
  body: "",
  consecutiveMisses: 3,
  lastFoundAt: null,
  ...extra,
});
const cases = [
  { id: "missing", title: "Recording not found", value: null },
  {
    id: "folder",
    title: "Folder access lost",
    value: health({
      state: "permission_lost",
      cause: "folder_access_lost",
      fix: "folder",
    }),
  },
  { id: "off", title: "Auto record is off", value: health() },
  {
    id: "stale",
    title: "Old phone status",
    value: health({ checkedAt: now - 10 * 60_000 }),
  },
  {
    id: "none",
    title: "No call recorder",
    value: health({
      state: "no_recorder",
      cause: "no_recorder",
      fix: "manual",
    }),
  },
  {
    id: "unsupported",
    title: "Phone app cannot record",
    value: health({
      state: "third_party_dialer",
      cause: "third_party_dialer",
      fix: "dialer",
    }),
  },
];
export function RecordingNudgePreview({ state = "all" }: { state?: string }) {
  const [sheetOpen, setSheetOpen] = useState(true);
  const show = (id: string) => state === "all" || state === id;
  const uploaded = trackFor(
    null,
    { ...call, state: "uploaded" },
    false,
    null,
    { pick: false, health: health() },
    now,
  )!;
  return (
    <WorkspaceAccessContext.Provider
      value={{
        status: "ready",
        authenticated: true,
        context: {
          tenantId: "synthetic-tenant",
          personId: "synthetic-person",
          sessionId: "synthetic-session",
        },
        retry: () => undefined,
      }}
    >
      <main className={styles.main} data-recording-nudge-fixture>
        <h1>Call recording</h1>
        <p>Find this call’s recording and check the next step.</p>
        {cases
          .filter(({ id }) => show(id))
          .map(({ title, value }) => (
            <Panel key={title} title={title}>
              <div className={styles.row}>
                <CallTrack
                  track={
                    trackFor(
                      null,
                      call,
                      false,
                      null,
                      { pick: false, health: value },
                      now,
                    )!
                  }
                />
              </div>
            </Panel>
          ))}
        {show("arrived") ? (
          <Panel title="Recording arrived">
            <div className={styles.row}>
              <CallTrack track={uploaded} />
            </div>
          </Panel>
        ) : null}
        {show("saved") ? (
          <Panel title="Saved call without a recorder">
            <div className={styles.row}>
              <CallReportProgress
                first="Taylor"
                track={trackFor(
                  null,
                  call,
                  false,
                  null,
                  {
                    pick: false,
                    health: health({
                      state: "no_recorder",
                      cause: "no_recorder",
                      fix: "manual",
                    }),
                  },
                  now,
                )}
              />
            </div>
          </Panel>
        ) : null}
        <CallAttachmentSheet
          open={sheetOpen && (state === "attach" || state === "attach-loading")}
          policy={
            state === "attach"
              ? {
                  title: "Call recording terms",
                  description: "Use a recording you have permission to share.",
                  policy_sha256: "synthetic",
                  maximum_file_bytes: 100_000_000,
                  maximum_call_seconds: 3600,
                  retention_days: 30,
                }
              : null
          }
          selected={state === "attach"}
          agreed={state === "attach"}
          busy={false}
          onClose={() => setSheetOpen(false)}
          onChoose={() => undefined}
          onAgree={() => undefined}
          onSend={() => undefined}
        />
      </main>
    </WorkspaceAccessContext.Provider>
  );
}
