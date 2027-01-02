"use client";

import { useCompanyApp } from "../company-app";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Upload } from "lucide-react";
import { Button } from "../ui/kit";
import { Picker } from "../ui/picker";
import { notify } from "../notice-center";
import {
  autoCaptureStatus,
  autoCaptureSetup,
  pickRecordingsFolder,
  askNotifications,
  type AutoCaptureStatus,
  onPhoneSignal,
} from "../leads/native-phone";

import { CaptureHealth } from "../capture-guard/capture-health";
import { openCaptureSetup } from "../capture-setup/capture-setup-gate";
import type { AutoAnalysisState } from "./auto-analysis-client";
import { PhoneLink } from "./phone-rows";
import { uploadsWord } from "./uploads-word";
import { usePhoneSetup } from "./use-phone-setup";
import styles from "./auto-capture-panel.module.css";

/**
 * This phone's uploads, as they are now: null in a browser. A seller who turned
 * automatic analysis off has no uploads either: a phone still sending is
 * switched off. New terms to agree to are no such choice: the phone keeps its
 * switch, holds the calls by itself and sends them once the seller agrees.
 */
function useUploads(choice: AutoAnalysisState) {
  const [status, setStatus] = useState<AutoCaptureStatus | null>(null);
  useEffect(() => {
    const refresh = () =>
      void autoCaptureStatus()
        .then(async (next) => {
          if (next?.on && choice === "off")
            setStatus(await autoCaptureSetup(false, next.wifiOnly));
          else setStatus(next);
        })
        .catch(() => undefined);
    refresh();
    return onPhoneSignal((signal) => {
      if (signal === "resume" || signal === "recordings") refresh();
    });
  }, [choice]);
  return [status, setStatus] as const;
}

const UPLOADS_ROW = "automatic-call-uploads";

/**
 * On a phone, uploads are one row of the page: whether they run, amber when
 * calls wait, and one tap to Call uploads, which holds every switch and fix.
 */
export function UploadsRow(
  props: React.ComponentProps<typeof LegacyUploadsRow>,
) {
  if (useCompanyApp()) return null;
  return <LegacyUploadsRow {...props} />;
}

function LegacyUploadsRow({ choice }: { choice: AutoAnalysisState }) {
  const [status] = useUploads(choice);
  const setup = usePhoneSetup();
  const word = setup === undefined ? null : uploadsWord(status, choice, setup);
  // A link about uploads lands on this row: it loads after the page, so the
  // browser's own jump missed it.
  useEffect(() => {
    const at = window.location.hash;
    if (at === "#automatic-call-uploads" || at === "#calls-setup")
      document.getElementById(UPLOADS_ROW)?.scrollIntoView?.({
        block: "center",
      });
  }, []);
  return (
    <PhoneLink
      id={UPLOADS_ROW}
      feature="settings_auto_capture_open_uploads"
      icon={Upload}
      tone="calls"
      title="Call uploads"
      value={word?.text}
      wants={word?.wants}
      href="/settings/call-uploads"
    />
  );
}

/** Seller: choose a folder and enable upload after the native disclosure. */
export function AutoCapturePanel(
  props: React.ComponentProps<typeof LegacyAutoCapturePanel>,
) {
  if (useCompanyApp()) return null;
  return <LegacyAutoCapturePanel {...props} />;
}

function LegacyAutoCapturePanel({
  consentOn,
  choice = consentOn ? "on" : "ask",
}: {
  /** A call may start by itself: agreed to, and AI on calls is on for them. */
  consentOn: boolean;
  /** What the seller chose about automatic analysis. */
  choice?: AutoAnalysisState;
}) {
  const consentGiven = choice === "on";
  const [status, setStatus] = useUploads(choice);
  const word = uploadsWord(status, choice, usePhoneSetup());
  const [needsProfile, setNeedsProfile] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!status?.supported)
    return <CaptureHealth status={status} consentOn={consentGiven} />;
  // After a sign-out the phone holds its calls until uploads are turned on
  // again: the check above names this very button.
  const turnsOff = status.on && status.health !== "signed_out";
  const save = async (on: boolean, wifi: boolean) => {
    setBusy(true);
    try {
      setStatus(await autoCaptureSetup(on, wifi));
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      // The edge refuses every upload while the profile is incomplete (Redmi test, 30 Oct 2026).
      if (code === "profile_required") {
        setNeedsProfile(true);
        notify({
          id: "auto-capture",
          tone: "error",
          title: "Complete your profile first",
          message:
            "Sales XRay uploads calls only once your profile has your name and phone number.",
        });
      } else
        notify({
          id: "auto-capture",
          tone: "error",
          title: "Automatic upload didn't change",
          message:
            "Check your folder grant, notifications and automatic analysis consent, then try again.",
        });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={styles.capture}>
      <CaptureHealth
        status={status}
        consentOn={consentGiven}
        onStatus={setStatus}
      />
      <div id="automatic-call-uploads" />
      <p>
        <strong>Automatic call uploads</strong>
      </p>
      <p>
        {status.on && consentOn
          ? word?.text === "By hand"
            ? "This phone can't send calls by itself. Add each call's recording on its lead."
            : word?.wants
              ? "On, but lead calls wait on this phone. The check above says why."
              : "On: matched lead calls upload in the background after a 60-second Undo window."
          : status.on
            ? "Agree to automatic analysis to resume uploads. You can still choose a recording to analyse."
            : status.offSinceMs
              ? "Off: recordings stay on your phone. Turning uploads on again asks whether to include the calls saved while off."
              : "Off: recordings stay on your phone until you choose to upload them."}
      </p>
      <p>
        <Button
          data-sx-feature="settings_auto_capture_choose_recordings_folder"
          variant="ghost"
          disabled={busy}
          onClick={() => void pickRecordingsFolder()}
        >
          Choose recordings folder
        </Button>
      </p>
      <p>
        <Button
          data-sx-feature="settings_auto_capture_allow_upload_notices"
          variant="ghost"
          disabled={busy}
          onClick={() => void askNotifications()}
        >
          Allow upload notices
        </Button>
      </p>
      <label>
        Upload using{" "}
        <Picker
          data-sx-feature="settings_auto_capture_upload_network"
          sxKeys={["wifi", "any"]}
          title="Upload network"
          ariaLabel="Upload network"
          disabled={busy}
          value={status.wifiOnly ? "wifi" : "any"}
          options={[
            { key: "wifi", label: "Wi-Fi only" },
            { key: "any", label: "Any network" },
          ]}
          onChange={(key) => {
            const wifi = key === "wifi";
            if (status.on) void save(true, wifi);
            else setStatus({ ...status, wifiOnly: wifi });
          }}
        />
      </label>
      <p>
        <Button
          data-sx-feature="settings_auto_capture_save"
          variant={turnsOff ? "ghost" : "primary"}
          disabled={busy || (!turnsOff && !consentOn)}
          onClick={() => void save(!turnsOff, status.wifiOnly)}
        >
          {turnsOff ? "Turn uploads off" : "Turn uploads on"}
        </Button>
      </p>
      {!consentOn ? (
        <p>Uploads need standing consent and AI on calls enabled for you.</p>
      ) : null}
      <p>
        <Button
          data-sx-feature="settings_auto_capture_go_through_call_capture"
          variant="ghost"
          disabled={busy}
          onClick={() => openCaptureSetup()}
        >
          Go through call capture setup
        </Button>
      </p>
      {needsProfile ? (
        <p role="status">
          Complete your profile first: uploads need your name and phone number.{" "}
          <Link
            data-sx-feature="settings_auto_capture_open_profile"
            href="/settings/profile"
          >
            Open Profile
          </Link>
        </p>
      ) : null}
    </div>
  );
}
