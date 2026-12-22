"use client";

/**
 * Settings → Privacy: "Analyse my calls automatically" (owner, 26 Oct 2026,
 * approved for v0.96). On, it is the kit's switch, and turning it off asks
 * first: calls from then on wait for their tap. Off or "ask", it says so and
 * offers Turn on, which opens the sheet with the owner's words. In a personal
 * workspace it shows nothing.
 */
import { Sparkles } from "lucide-react";
import { useEffect, useState } from "react";

import { OnOff } from "../organisation/setup/on-off";
import { useDesk } from "../ui/desk";
import { Panel, Skeleton } from "../ui/kit";
import { StateSwitch } from "../ui/state-switch";
import {
  chooseAutoAnalysis,
  readAutoAnalysis,
  type AutoAnalysis,
} from "./auto-analysis-client";
import { AutoCapturePanel } from "./auto-capture-panel";
import { AutoAnalysisSheet } from "./auto-analysis-sheet";
import { PhoneFold, PhoneRows, PhoneRowsGhost, PhoneSlot } from "./phone-rows";
import { resumeAfterAgreeing } from "./resume-after-agreeing";
import styles from "./sections.module.css";

export function AutoAnalysisPanel() {
  const [view, setView] = useState<AutoAnalysis | "loading" | "failed">(
    "loading",
  );
  const [asking, setAsking] = useState(false);
  const desk = useDesk();

  useEffect(() => {
    const controller = new AbortController();
    readAutoAnalysis(controller.signal).then(setView, () => {
      if (!controller.signal.aborted) setView("failed");
    });
    return () => controller.abort();
  }, []);

  if (view === "failed" || (view !== "loading" && view.state === "unavailable"))
    return null;
  if (view === "loading" && !desk)
    return <PhoneRowsGhost rows={[1]} label="Loading" />;
  if (view === "loading")
    return (
      <Panel title="Calls">
        <Skeleton height={56} />
      </Panel>
    );

  const title = view.notice?.title ?? "Automatic analysis";
  const running = (
    <StateSwitch
      data-sx-feature="settings_analysis_auto_toggle"
      icon={<Sparkles size={18} />}
      label={title}
      meaning={view.notice?.text ?? ""}
      onText={
        view.can_start
          ? "On: each call you record here is analysed as it arrives"
          : "On, but AI on calls is off for you: calls are saved, not analysed"
      }
      offText="Off: each call waits for your tap"
      chipOn="Automatic analysis on"
      chipOff="Automatic analysis off"
      on
      confirmOff={{
        title: "Stop analysing your calls automatically?",
        points: [
          "Calls you record from now on wait for your tap.",
          "Calls already analysed keep their reports.",
        ],
        confirm: "Turn off",
        keep: "Keep it on",
      }}
      onChange={async () =>
        setView(await chooseAutoAnalysis({ decision: "withdrawn" }))
      }
    />
  );
  const uploads = (
    <AutoCapturePanel
      consentOn={view.can_start}
      consentGiven={view.state === "on"}
    />
  );
  const agree = (
    <AutoAnalysisSheet
      open={asking}
      onClose={() => setAsking(false)}
      onSaved={(next) => {
        setView(next);
        if (next.state === "on") void resumeAfterAgreeing();
      }}
    />
  );

  if (!desk)
    return (
      <>
        <PhoneRows label="Calls">
          {view.state === "on" ? (
            <PhoneSlot>{running}</PhoneSlot>
          ) : (
            <PhoneFold
              icon={Sparkles}
              tone="calls"
              title={title}
              sub={
                view.state === "ask" && view.since
                  ? "The terms changed. Read them to turn it on."
                  : undefined
              }
              control={
                <OnOff
                  feature="settings_analysis_auto_toggle"
                  label={`Turn on ${title}`}
                  on={false}
                  onChange={() => setAsking(true)}
                />
              }
            />
          )}
        </PhoneRows>
        <div data-card="" className={styles.uploads}>
          {uploads}
        </div>
        {agree}
      </>
    );

  return (
    <Panel title="Calls">
      {view.state === "on" ? (
        running
      ) : (
        <div className={styles.note}>
          <span className={styles.noteIcon} aria-hidden="true">
            <Sparkles size={18} />
          </span>
          <span className={styles.noteText}>
            <strong>{title}</strong>
            <span>
              {view.state === "ask" && view.since
                ? "The words or the upload terms changed. Read them again to turn it back on."
                : "Off: each call waits for your tap."}
            </span>
          </span>
          {/* A switch like every other setting (v1.96): turning it on opens
              the sheet with the owner's words first. */}
          <button
            data-sx-feature="settings_auto_analysis_asking"
            type="button"
            role="switch"
            aria-checked={false}
            aria-label={`Turn on ${title}`}
            className={styles.offSwitch}
            onClick={() => setAsking(true)}
          />
        </div>
      )}
      {uploads}
      {agree}
    </Panel>
  );
}
