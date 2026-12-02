"use client";

import { useSearchParams } from "next/navigation";
import { useState } from "react";
import {
  AnalyseScreen,
  CallRow,
  SavedRecordings,
} from "../../report-library/report-library";
import type { ReportRow } from "../../report-library/report-filter";
import styles from "../../report-library/report-library.module.css";

const dates = {
  locale: "en-IN",
  timeZone: "Asia/Kolkata",
  today: "2026-12-02",
};
const row: ReportRow = {
  id: "00000000-0000-4000-8000-000000000071",
  createdAt: "2026-12-02T03:00:00Z",
  createdMs: Date.parse("2026-12-02T03:00:00Z"),
  day: "2026-12-02",
  prospect: "Asha Fictional",
  topic: "Discovery call",
  summary: null,
  improvement: "Ask how the delay affects the team before offering a solution.",
  durationSeconds: 187,
  status: "Not analysed yet",
  ready: false,
  active: false,
  source: "manual",
  saved: false,
  storedRecording: true,
  owner: null,
};

/** Fictional rows, no API and no writes; ?view=saved|empty|loading|error|rows. */
export function RecordingSourcePreview() {
  const params = useSearchParams();
  const view = params.get("view");
  const [saved, setSaved] = useState(false);
  if (view === "rows")
    return (
      <main className={styles.page}>
        <h1 className={styles.uploadTitle}>Saved Reports</h1>
        <CallRow
          row={{ ...row, ready: true, status: "Report ready" }}
          dates={dates}
          onOpen={() => {}}
          onSave={() => {}}
        />
      </main>
    );
  if (saved || ["saved", "empty", "loading", "error"].includes(view ?? ""))
    return (
      <SavedRecordings
        load={{
          rows:
            view === "empty" || view === "loading" || view === "error"
              ? []
              : [row],
          status:
            view === "loading"
              ? "loading"
              : view === "error"
                ? "error"
                : "ready",
          complete: view !== "loading",
        }}
        dates={dates}
        retry={() => {}}
        onBack={() => setSaved(false)}
        onUpload={() => setSaved(false)}
      />
    );
  return (
    <AnalyseScreen onBack={() => {}} onChooseSaved={() => setSaved(true)} />
  );
}
