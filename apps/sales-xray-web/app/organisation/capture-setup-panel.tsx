"use client";
import { useCompanyApp } from "../company-app";
import { everyWhileSeen } from "../ui/while-seen";
import type { CaptureCoverage } from "../capture-guard/capture-coverage";

/**
 * Team: who has set up call capture, and why not (owner, 30 Oct 2026: "the
 * organisation owner sees who hasn't set it up"). Owners, admins and managers;
 * the sellers who still need it come first. A seller's line never shows a phone
 * number, only the phone's model.
 */

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

import {
  phoneNeedsHelp,
  readCaptureTeam,
  rememberedCaptureTeam,
  type CaptureRecording,
  type CaptureTeam,
  type CaptureTeamDevice,
  type CaptureTeamRow,
  type CaptureTeamState,
} from "../capture-setup/capture-setup-client";
import { openCaptureSetup } from "../capture-setup/capture-setup-gate";
import { openSetupStep } from "../capture-setup/permissions-gate";
import own from "../capture-setup/capture-setup.module.css";
import { unrecorded } from "../capture-setup/missing-words";
import { named } from "../capture-setup/product-name";
import { useIPhoneApp } from "../in-app-client";
import { inPhoneApp, setupStatus } from "../leads/native-phone";
import { CopyButton } from "../settings/copy-button";
import { PhoneRows, PhoneRowsGhost } from "../settings/phone-rows";
import { useDesk } from "../ui/desk";
import { Sheet } from "../ui/sheet";
import { useWorkspaceAccess } from "../workspace-access";
import { PersonDisplayName } from "./people/person-display-name";
import { MemberFace } from "../people/member-photos";
import { PhoneCapture } from "./people/phone-capture";
import { faultMessage, phoneFault, whosePhone } from "./phone-fault";
import family from "./family.module.css";
import { Ring } from "./family";

// "Set up" is always something to do (Settings' Phone setup); a seller who has
// done it is Ready (phone personas ph1-38, 1 Nov 2026: the same words meant
// done here and an action there). Ready only while the phone records: never
// beside a red "Call recording off" (ph1-46).
const BADGE: Record<CaptureTeamState, string> = {
  set_up: "Ready",
  recording_off: "Recording off",
  // One word for a phone not set up, begun or not: the fix is the same.
  phone_pending: "Not set up",
  declined: "Said not now",
  turned_off: "Turned off",
  consent_changed: "Asked again",
  not_started: "Not set up",
};

function day(at: string | null): string | null {
  if (!at) return null;
  const moment = new Date(at);
  return Number.isNaN(moment.getTime())
    ? null
    : moment.toLocaleDateString("en-IN", {
        day: "numeric",
        month: "short",
        timeZone: "Asia/Kolkata",
      });
}

/** "5 calls without a recording today, 2 of them incoming"; null when every call has its recording. */
function withoutRecording(row: CaptureTeamRow): string | null {
  const said = unrecorded(row.missing_today ?? 0, row.incoming_today ?? 0);
  return said && `${said.calls} without a recording today${said.part}`;
}

/** Of those, the recordings their phone found that weren't attached: that phone records. */
function foundNotAttached(row: CaptureTeamRow): string | null {
  const found = row.refused_today ?? 0;
  if (found <= 0) return null;
  return `${found} ${found === 1 ? "recording" : "recordings"} found, not attached`;
}

const RECORDING_FIX: Record<NonNullable<CaptureRecording["fix"]>, string> = {
  folder: "Allow folder",
  recorder: "Turn on call recording",
  test: "Place a test call",
};

/** How long ago, in Team's few words: "12 min ago", "3 h ago", "yesterday". */
function since(at: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return minutes < 48 * 60
    ? "yesterday"
    : `on ${day(new Date(at).toISOString())}`;
}

/** The day, as a seller would say it: "Tue", or "28 Oct" further back. */
function dayName(at: number, now: number): string {
  return now - at < 6 * 86_400_000
    ? new Date(at).toLocaleDateString("en-IN", {
        weekday: "short",
        timeZone: "Asia/Kolkata",
      })
    : (day(new Date(at).toISOString()) ?? "");
}

/**
 * Recording on a seller's phone, in one line with its fix (competitor teardown
 * #7, 1 Nov 2026): "Recording OK · last file 12 min ago", "No recordings since
 * Tue · Turn on call recording", "No recordings folder · Allow folder".
 */

/**
 * My own phone: in the phone app, the one setup panel, a permission a screen
 * (owner, 12 Dec 2026); in a browser, capture setup's steps as before. The
 * recording check (the dialer's own recording) keeps capture setup's step.
 */
export function setUpMine(step?: "recordings") {
  if (!step && inPhoneApp()) openSetupStep();
  else openCaptureSetup(step);
}

export function recordingLine(
  recording: CaptureRecording | null | undefined,
  now: number,
): string | null {
  const parts = recordingParts(recording, now);
  return parts ? [parts.what, parts.fix].filter(Boolean).join(" · ") : null;
}

/** The line's words, and its fix apart: the fix is a button (ph1-46: it was dead text). */
export function recordingParts(
  recording: CaptureRecording | null | undefined,
  now: number,
): { what: string; fix: string | null } | null {
  if (!recording) return null;
  const last = recording.last_at ? Date.parse(recording.last_at) : NaN;
  const fix = recording.fix ? RECORDING_FIX[recording.fix] : null;
  if (recording.state === "ok")
    return {
      what: Number.isFinite(last)
        ? `Recording OK · last file ${since(last, now)}`
        : "Recording OK",
      fix: null,
    };
  const what =
    recording.state === "off"
      ? recording.fix === "folder"
        ? "No recordings folder"
        : "Call recording off"
      : Number.isFinite(last)
        ? `No recordings since ${dayName(last, now)}`
        : "No call recording found yet";
  return { what, fix };
}

/** What a seller does on their own phone for each fix (Selling's Set up opens the check). */
const FIX_STEP: Record<NonNullable<CaptureRecording["fix"]>, string> = {
  folder: "Choose the recordings folder when Android asks.",
  recorder:
    "Turn on call recording in the Phone app, as the check shows for that phone.",
  test: "Place the 10-second test call the check asks for.",
};

/**
 * A recording line's fix, as a button (phone personas ph1-46, v1.25: "Turn on
 * call recording" was dead text). A seller's own row opens the recording check
 * on this phone; anyone else's says what that seller does on their phone.
 */
function RecordingFixButton({
  row,
  recording,
  label,
  mine,
}: {
  row: CaptureTeamRow;
  recording: CaptureRecording;
  label: string;
  mine: boolean;
}) {
  const [open, setOpen] = useState(false);
  const iPhone = useIPhoneApp();
  const phone = recording.phone ?? row.phone ?? "their phone";
  const step =
    recording.fix === "folder" && iPhone
      ? "Choose the recordings folder when the phone asks."
      : recording.fix
        ? FIX_STEP[recording.fix]
        : null;
  return (
    <>
      <button
        data-sx-feature="org_capture_setup_activate"
        type="button"
        className={own.fixLink}
        onClick={() => (mine ? setUpMine("recordings") : setOpen(true))}
      >
        {label}
      </button>
      {mine ? null : (
        <Sheet
          data-sx-feature="org_capture_recording_fix_sheet"
          open={open}
          onClose={() => setOpen(false)}
          title={`${label}: ${row.name}`}
        >
          <ol className={own.fixSteps}>
            <li>{`On ${phone}, open Sales XRay.`}</li>
            <li>Settings, Selling, Phone setup, then Set up.</li>
            {step ? <li>{step}</li> : null}
          </ol>
          <p className={own.fixAfter}>
            This line reads Recording OK once a call&apos;s recording arrives.
          </p>
        </Sheet>
      )}
    </>
  );
}

/** The one line under a seller's name, with today's calls that have no recording
    and a phone with work-call logging off (the rule Connections uses, ph1-23). */
export function captureLine(row: CaptureTeamRow): string {
  return [
    withoutRecording(row),
    foundNotAttached(row),
    row.call_log_off
      ? `Call logging off on ${row.call_log_off}: on that phone, Settings, Selling, Log work calls`
      : null,
    stateLine(row),
  ]
    .filter(Boolean)
    .join(" · ");
}

function stateLine(row: CaptureTeamRow): string {
  const on = day(row.at);
  // Every phone they finished on, not only the newest (ph1-46).
  const phones = row.phones?.length ? row.phones : row.phone ? [row.phone] : [];
  switch (row.state) {
    case "set_up":
    case "recording_off":
      return [...phones, on ? `since ${on}` : null].filter(Boolean).join(" · ");
    // The badge beside the name says the state ("Not set up", "Said not
    // now"); a sentence repeating it made Team a wall of text (owner, bug 183,
    // 6 Nov 2026). Only the day is added.
    case "phone_pending":
    case "not_started":
      return "";
    case "declined":
    case "turned_off":
      return on ? `on ${on}` : "";
    case "consent_changed":
      return "New terms to agree to";
  }
}

/** A seller's recording counts in a few words: "No calls yet" when nothing
 *  was answered, otherwise each period's share; data quality only when it
 *  has something to say (owner, 12 Dec 2026). */
export function coverageFacts(value: CaptureCoverage, shares = true): string {
  const counted = value.periods.filter((period) => period.rate !== null);
  return [
    !counted.length
      ? "No calls yet"
      : shares
        ? `Recordings ${counted.map((period) => `${period.days} days: ${period.rate}% (${period.found}/${period.answered})`).join(", ")}`
        : null,
    value.notes.unmatched_calls
      ? `${value.notes.unmatched_calls} not confirmed`
      : null,
    value.notes.dials_without_outcome
      ? `${value.notes.dials_without_outcome} without an outcome`
      : null,
    value.notes.no_sync_24h ? "No sync in 24 h" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** A state that needs someone to act: anything but a recording phone with logging on. */
export const needsAction = phoneNeedsHelp;

/** The chip's colour: red for a phone that doesn't record, amber for set up to do. */
const TONE: Record<CaptureTeamState, string | undefined> = {
  set_up: "good",
  recording_off: "red",
  phone_pending: "amber",
  not_started: "amber",
  consent_changed: "amber",
  declined: undefined,
  turned_off: undefined,
};

export function captureBadge(row: CaptureTeamRow): {
  label: string;
  tone?: string;
} {
  const health = row.devices
    ?.map((d) => d.capture_health)
    .find((h) => h && (h.stale || h.state !== "ready"));
  if (health)
    return {
      label: health.stale ? "Recording status old" : healthLabel(health),
      tone: "amber",
    };
  return { label: BADGE[row.state], tone: TONE[row.state] };
}

/** Team's word for a person's phone: ready only when nothing about it needs anyone. */
export function phoneChip(row: CaptureTeamRow): {
  label: string;
  tone?: string;
} {
  if (!needsAction(row)) return { label: "Phone ready", tone: "good" };
  const badge = captureBadge(row);
  if (badge.tone === "good")
    return { label: "Call logging off", tone: "amber" };
  return badge;
}

/**
 * Refresh phone state while the admin keeps Phones open; scope every result to
 * its account. Opens with what this tab read last, and a read that fails keeps
 * what is on screen.
 */
export function useCaptureTeam(on = true): {
  team: CaptureTeam | null;
  /** The last read failed: "refused" when this account may not see the phones. */
  failed: false | "refused" | "failed";
  retry: () => void;
} {
  const context = useWorkspaceAccess()?.context;
  const account = context ? `${context.tenantId}:${context.personId}` : "";
  const [reading, setReading] = useState<{
    account: string;
    team: CaptureTeam;
  } | null>(null);
  const [failed, setFailed] = useState<false | "refused" | "failed">(false);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (!on) return;
    const controller = new AbortController();
    let busy = false;
    const read = async () => {
      if (busy) return;
      busy = true;
      try {
        const team = await readCaptureTeam(controller.signal, account);
        if (!controller.signal.aborted) {
          setReading({ account, team });
          setFailed(false);
        }
      } catch (reason) {
        if (!controller.signal.aborted)
          setFailed(
            [401, 403].includes((reason as { status?: number }).status ?? 0)
              ? "refused"
              : "failed",
          );
      }
      busy = false;
    };
    void read();
    const stop = everyWhileSeen(() => void read(), 60_000);
    return () => {
      controller.abort();
      stop();
    };
  }, [on, account, turn]);
  return {
    team:
      failed === "refused"
        ? null
        : reading?.account === account
          ? reading.team
          : rememberedCaptureTeam(account),
    failed,
    retry: () => {
      setFailed(false);
      setTurn((value) => value + 1);
    },
  };
}

/** "2 phones need an update"; null when none does (R17). */
export function updateWords(rows: readonly CaptureTeamRow[]): string | null {
  const count = rows.reduce(
    (sum, row) => sum + (row.devices ?? []).filter((d) => d.update_app).length,
    0,
  );
  if (!count) return null;
  return count === 1
    ? "1 phone needs an update"
    : `${count} phones need an update`;
}

/** Which of a seller's phones that is: named only when they have several. */
function updateFact(row: CaptureTeamRow): string | null {
  const old = (row.devices ?? []).filter((device) => device.update_app);
  if (!old.length) return null;
  return (row.devices ?? []).length > 1
    ? `App update needed on ${old.map((device) => device.name).join(", ")}`
    : "App update needed";
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

/** The one button for whoever still has it to do. How many is the ring's to say. */
export const helpWords = (rows: readonly CaptureTeamRow[]) =>
  rows.length !== 1
    ? "Help them set up"
    : phoneFault(rows[0])
      ? `Fix ${firstName(rows[0].name)}'s phone`
      : `Help ${firstName(rows[0].name)} set up`;

/** The button's place while the phones are read: the card is as tall then as after. */
export function KeptHelp() {
  return (
    <div className={family.heroActions} data-kept="" aria-hidden="true">
      <span className={`${family.primary} ${family.helpWords}`}>
        {helpWords([])}
      </span>
    </div>
  );
}

/**
 * What each seller who still needs it does on their own phone, in a sheet
 * (there is no link to send: the steps are said plainly). Your own row opens
 * the setup on this phone instead.
 */
/** The same steps as a message to send, for a team that is not in the room. */
const STEPS_MESSAGE = [
  "Set up Sales XRay on your phone:",
  "1. Open Sales XRay.",
  "2. Settings, Selling, Phone setup, then Set up.",
  "3. Allow call recording and place the 10-second test call.",
].join("\n");

export function SetupStepsSheet({
  rows,
  open,
  onClose,
}: {
  rows: readonly CaptureTeamRow[];
  open: boolean;
  onClose: () => void;
}) {
  // One phone that worked before: what is wrong with it, and only that.
  const fault = rows.length === 1 ? phoneFault(rows[0]) : null;
  const title =
    rows.length === 1 ? helpWords(rows) : `Help ${rows.length} people set up`;
  return (
    <Sheet
      data-sx-feature="org_capture_setup_steps_sheet"
      open={open}
      onClose={onClose}
      title={title}
      wide="center"
    >
      <div className={family.sheetForm}>
        {rows.length > 1 ? (
          <p className={family.note}>
            {rows.map((row) => firstName(row.name)).join(", ")} each do this on
            their own phone.
          </p>
        ) : null}
        {fault ? <p className={family.note}>{fault.what}</p> : null}
        {fault ? (
          <ol className={family.steps}>
            <li>
              On {whosePhone(firstName(rows[0].name), fault.phone)}, open Sales
              XRay.
            </li>
            {fault.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        ) : (
          <ol className={family.steps}>
            <li>
              On {rows.length === 1 ? `${firstName(rows[0].name)}'s` : "their"}{" "}
              phone, open Sales XRay.
            </li>
            <li>Settings, Selling, Phone setup, then Set up.</li>
            <li>Allow call recording and place the 10-second test call.</li>
          </ol>
        )}
        <CopyButton
          text={fault ? faultMessage(fault) : STEPS_MESSAGE}
          label="Copy the steps to send"
          words="Copy the steps to send"
          variant="primary"
        />
        <p className={family.hint}>
          {fault
            ? "Their line here clears once this phone reports that it works."
            : "Their line here reads Ready once a call's recording arrives."}
        </p>
      </div>
    </Sheet>
  );
}

export function CaptureSetupPanel() {
  if (useCompanyApp()) return null;
  return <LegacyCaptureSetupPanel />;
}

function LegacyCaptureSetupPanel() {
  const desk = useDesk();
  const me = useWorkspaceAccess()?.context?.personId ?? null;
  const { team, failed, retry } = useCaptureTeam();
  const [now] = useState(() => Date.now());
  // This phone's install, in the phone app: its own fix opens here.
  const [here, setHere] = useState<string | null>(null);
  const [helping, setHelping] = useState<readonly CaptureTeamRow[] | null>(
    null,
  );
  const [shownHelp, setShownHelp] = useState(helping);
  const [logging, setLogging] = useState<CaptureTeamRow | null>(null);
  const [shownLog, setShownLog] = useState(logging);
  if (logging && logging !== shownLog) setShownLog(logging);
  if (helping && helping !== shownHelp) setShownHelp(helping);

  useEffect(() => {
    if (!inPhoneApp()) return;
    let live = true;
    void setupStatus().then(
      (status) => {
        if (live) setHere(status?.device ?? null);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);

  const rows = team?.people ?? null;
  if (rows ? !rows.length : failed === "refused") return null;
  if (!rows && failed)
    return (
      <section className={family.stack} aria-labelledby="org-capture-setup">
        <div className={family.hero} data-ringless="" role="alert">
          <div className={family.heroBody}>
            <h2 id="org-capture-setup" className={family.heroTitle}>
              The phones didn&apos;t load
            </h2>
            <div className={family.heroActions}>
              <button
                data-sx-feature="org_capture_setup_try_again"
                type="button"
                className={family.primary}
                onClick={retry}
              >
                Try again
              </button>
            </div>
          </div>
        </div>
      </section>
    );
  const waiting = rows?.filter(needsAction) ?? [];
  const ready = rows?.filter((row) => !needsAction(row)) ?? [];
  // Whoever is counted here is whoever the button helps, never fewer.
  const readyLine = `${ready.length} of ${rows?.length ?? 0} phones ready`;
  const missing =
    rows?.filter(
      (row) =>
        row.state !== "set_up" ||
        row.devices?.some(
          (d) =>
            d.capture_health &&
            (d.capture_health.stale || d.capture_health.state !== "ready"),
        ),
    ).length ?? 0;
  // Never "Everyone is set up" while Connections names a phone (ph1-23).
  const logOff = rows?.filter((row) => row.call_log_off).length ?? 0;
  // Owner, 30 Oct 2026 (fix 5): "calls without recordings today".
  const lacking = unrecorded(team?.missingToday ?? 0, team?.incomingToday ?? 0);
  const updates = updateWords(rows ?? []);
  const others = waiting.filter((row) => row.person_id !== me);
  const mine = waiting.find((row) => row.person_id === me) ?? null;
  const summary = !rows
    ? null
    : [
        missing
          ? `${missing} ${missing === 1 ? "phone needs" : "phones need"} your action`
          : logOff
            ? `Call logging off on ${logOff === 1 ? "1 phone" : `${logOff} phones`}`
            : "Everyone is set up",
        lacking
          ? `${lacking.calls} without a recording today${lacking.part}`
          : null,
        updates,
      ]
        .filter(Boolean)
        .join(" · ");

  const renderRow = (row: CaptureTeamRow) => {
    // Each phone's own recording line (ph1-55, ph1-46); an older server's
    // one line for the seller otherwise.
    const lines: readonly CaptureTeamDevice[] = row.devices?.length
      ? row.devices
      : row.recording
        ? [
            {
              device: null,
              name: row.recording.phone ?? row.phone ?? "Phone",
              recording: row.recording,
              call_log_off: false,
            },
          ]
        : [];
    const several = lines.length > 1 || (row.phones?.length ?? 0) > 1;
    const badge = captureBadge(row);
    const hasFix = lines.some((line) => line.recording?.fix);
    const isMe = row.person_id === me;
    // A row with nothing inline to tap opens its steps (or, your own, the
    // setup on this phone): the whole row, with a chevron.
    const opens = needsAction(row) && !hasFix && row.state !== "set_up";
    // One compact row (owner, 12 Dec 2026, Settings › Phones: "each seller
    // card is a wall of text"): name with its one status, one line of facts,
    // one next step, and a way into the person's page.
    // Each phone model once; an unnamed "phone" says nothing (owner's
    // screenshot: "phone · phone").
    const phones = [
      ...new Set(
        (row.phones?.length
          ? row.phones
          : several
            ? lines.map((line) => line.name)
            : [lines[0]?.name ?? row.phone]
        ).filter(
          (name): name is string =>
            !!name && name.trim().toLowerCase() !== "phone",
        ),
      ),
    ];
    const confirmation = row.call_confirmation;
    const facts = [
      updateFact(row),
      withoutRecording(row),
      foundNotAttached(row),
      ...phones,
      row.at && (row.state === "set_up" || row.state === "recording_off")
        ? `since ${day(row.at)}`
        : null,
      // A phone draws each period's share as a bar of its own.
      row.capture_coverage ? coverageFacts(row.capture_coverage, desk) : null,
      confirmation
        ? [
            `${confirmation.rate ?? 0}% confirmed by phone`,
            confirmation.manual
              ? `${confirmation.manual} picked manually`
              : null,
            confirmation.not_confirmed
              ? `${confirmation.not_confirmed} not confirmed`
              : null,
          ]
            .filter(Boolean)
            .join(" · ")
        : null,
      ...lines.map((line) =>
        line.capture_health?.consecutive_misses
          ? `${line.capture_health.consecutive_misses} missed in a row`
          : null,
      ),
      (row.state === "declined" || row.state === "turned_off") && row.at
        ? `on ${day(row.at)}`
        : null,
      row.state === "consent_changed" ? "New terms to agree to" : null,
    ].filter((fact): fact is string => !!fact);
    // A phone's recording, one short line each, only when there are several
    // phones or it needs fixing; its fix is the button in that line.
    const recordingLines = lines.filter(
      (line) =>
        !line.capture_health &&
        line.recording &&
        (several || line.recording.state !== "ok"),
    );
    const step = (() => {
      if (row.call_log_off)
        return (
          <button
            data-sx-feature="org_capture_setup_turn_on_call_logging"
            type="button"
            className={family.rowStep}
            onClick={() => setLogging(row)}
          >
            Turn on call logging
          </button>
        );
      if (recordingLines.some((line) => line.recording?.fix)) return null;
      if (opens || (needsAction(row) && row.state === "set_up"))
        return (
          <button
            data-sx-feature="org_capture_setup_set_up_phone"
            type="button"
            className={family.rowStep}
            aria-label={`${row.name}: ${badge.label}. ${isMe ? "Set up my phone" : "Show the steps"}`}
            onClick={() =>
              isMe &&
              (row.state !== "set_up" || lines.some((l) => l.device === here))
                ? setUpMine(row.state === "set_up" ? "recordings" : undefined)
                : setHelping([row])
            }
          >
            {isMe
              ? "Set up my phone"
              : phoneFault(row)
                ? "Fix phone"
                : "Set up phone"}
          </button>
        );
      return null;
    })();
    const fixes = recordingLines.map((line, at) => {
      const parts = recordingParts(line.recording, now);
      if (!line.recording || !parts) return null;
      return (
        <small
          key={line.device ?? at}
          className={`${own.recording} ${family.rowSub}`}
          data-wrap=""
          data-state={line.recording.state}
        >
          <span>
            {several ? `${line.name}: ` : ""}
            {parts.what}
            {parts.fix ? (
              <>
                {" · "}
                <RecordingFixButton
                  row={row}
                  recording={{ ...line.recording, phone: line.name }}
                  label={parts.fix}
                  mine={
                    isMe &&
                    (lines.length === 1 ||
                      (line.device !== null && line.device === here))
                  }
                />
              </>
            ) : null}
          </span>
        </small>
      );
    });
    if (!desk)
      return (
        <PhoneCapture
          key={row.person_id}
          face={<MemberFace id={row.person_id} name={row.name} size={38} />}
          name={row.name}
          href={`/organisation/people/${encodeURIComponent(row.person_id)}`}
          status={badge.label}
          tone={badge.tone}
          coverage={row.capture_coverage}
          facts={facts.length ? named(facts.join(" · ")) : null}
        >
          {fixes}
          {step}
        </PhoneCapture>
      );
    return (
      <li key={row.person_id}>
        <div className={`${family.row} ${family.personRow} ${family.phoneRow}`}>
          <MemberFace id={row.person_id} name={row.name} size={40} />
          <span className={family.rowText}>
            <span className={family.rowHead}>
              <strong className={family.rowTitle}>
                <PersonDisplayName name={row.name} />
              </strong>
              <span
                className={family.chip}
                data-tone={badge.tone}
                data-state={row.state}
              >
                {badge.label}
              </span>
            </span>
            {facts.length ? (
              <small className={family.rowSub} data-wrap="">
                {named(facts.join(" · "))}
              </small>
            ) : null}
            {fixes}
          </span>
          <span className={family.rowEnd}>
            {step}
            <Link
              data-sx-feature="org_capture_setup_organisation_open"
              href={`/organisation/people/${encodeURIComponent(row.person_id)}`}
              className={family.rowOpen}
              aria-label={`Open ${row.name}`}
            >
              <ChevronRight className={family.chevron} aria-hidden="true" />
            </Link>
          </span>
        </div>
      </li>
    );
  };

  return (
    <section className={family.stack} aria-labelledby="org-capture-setup">
      <div
        className={family.hero}
        data-tone={rows && waiting.length ? "amber" : undefined}
      >
        <Ring
          done={ready.length}
          total={rows?.length ?? 0}
          label={rows ? readyLine : "Checking"}
        >
          <b>{rows ? ready.length : "…"}</b>
          <small>{rows ? `of ${rows.length}` : "phones"}</small>
        </Ring>
        <div className={family.heroBody}>
          <h2 id="org-capture-setup" className={family.heroTitle}>
            {!rows
              ? "Checking phones…"
              : waiting.length
                ? desk
                  ? readyLine
                  : `${waiting.length} ${waiting.length === 1 ? "phone needs" : "phones need"} you`
                : "Every phone is ready"}
          </h2>
          {desk ? (
            // Said once, in the title; the line that comes stands as a ghost.
            summary === null ? (
              <i
                className={`${family.ghostName} ${family.ghostLine}`}
                aria-hidden="true"
              />
            ) : (
              <p className={family.heroLine}>{summary}</p>
            )
          ) : (
            <>
              {lacking ? (
                <p className={family.heroLine}>
                  {lacking.calls} not recorded today{lacking.part}
                </p>
              ) : null}
              {updates ? <p className={family.heroLine}>{updates}</p> : null}
            </>
          )}
          {!rows ? (
            <KeptHelp />
          ) : mine || others.length ? (
            <div className={family.heroActions}>
              {others.length ? (
                <button
                  data-sx-feature="org_capture_setup_helping"
                  type="button"
                  className={`${family.primary} ${family.helpWords}`}
                  onClick={() => setHelping(others)}
                >
                  {helpWords(others)}
                </button>
              ) : (
                <button
                  data-sx-feature="org_capture_setup_set_up_my_phone"
                  type="button"
                  className={family.primary}
                  onClick={() => setUpMine()}
                >
                  Set up my phone
                </button>
              )}
            </div>
          ) : null}
        </div>
      </div>

      {desk ? (
        <div className={family.card}>
          {!rows ? (
            // Rows on their way, the shape and height of real ones.
            <ul className={family.ghosts} aria-hidden="true">
              {[34, 46, 28, 40, 32].map((width) => (
                <li key={width} className={family.row}>
                  <i className={family.ghostFace} />
                  <i
                    className={family.ghostName}
                    style={{ inlineSize: `${width}%` }}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <>
              {rows.some((row) => row.capture_coverage) ? (
                <p className={family.phonesNote}>
                  Recordings: recordings found out of answered lead calls; found
                  ones count even when a seller chooses Don&apos;t upload.
                  Confirmed: calls the phone confirmed, last 7 days.
                </p>
              ) : null}
              {waiting.length ? (
                <>
                  <h3 className={family.sectionLabel}>
                    Needs action ({waiting.length})
                  </h3>
                  <ul
                    className={family.plainList}
                    aria-label="Phones that need action"
                  >
                    {waiting.map(renderRow)}
                  </ul>
                </>
              ) : null}
              {ready.length ? (
                <>
                  <h3 className={family.sectionLabel}>
                    Working ({ready.length})
                  </h3>
                  <ul className={family.plainList} aria-label="Phones ready">
                    {ready.map(renderRow)}
                  </ul>
                </>
              ) : null}
            </>
          )}
        </div>
      ) : !rows ? (
        <PhoneRowsGhost rows={[6]} label="Loading phones" />
      ) : (
        <>
          {waiting.length ? (
            <PhoneRows label="Not recording yet">
              {waiting.map(renderRow)}
            </PhoneRows>
          ) : null}
          {ready.length ? (
            <PhoneRows label="Recording">{ready.map(renderRow)}</PhoneRows>
          ) : null}
        </>
      )}
      <SetupStepsSheet
        rows={shownHelp ?? []}
        open={helping !== null}
        onClose={() => setHelping(null)}
      />
      <Sheet
        data-sx-feature="org_capture_team_setup_sheet"
        open={logging !== null}
        onClose={() => setLogging(null)}
        title={`Turn on call logging: ${shownLog ? firstName(shownLog.name) : ""}`}
        wide="center"
      >
        <div className={family.sheetForm}>
          <ol className={family.steps}>
            <li>{`On ${shownLog?.call_log_off ?? "their phone"}, open Sales XRay.`}</li>
            <li>Settings, Selling, then turn on Log work calls.</li>
          </ol>
          <p className={family.hint}>
            Their line here clears once the phone logs its next call.
          </p>
        </div>
      </Sheet>
    </section>
  );
}

const HEALTH_LABELS = {
  ready: "Capture ready",
  needs_folder: "Choose recordings folder",
  not_recording: "No recordings found",
  switch_dialer: "Check Phone app",
  third_party_dialer: "Phone app cannot record",
  google_share: "Share recordings from Phone",
  no_recorder: "No call recorder",
  permission_lost: "Recording access lost",
  off: "Automatic capture off",
};

function healthLabel(health: NonNullable<CaptureTeamDevice["capture_health"]>) {
  if (health.cause === "folder_access_lost") return "Folder access lost";
  if (health.cause === "call_permission_lost")
    return "Call history access lost";
  if (health.cause === "recorder_off") return "Phone recorder off";
  if (health.cause === "waiting_first_call")
    return "Waiting for first recorded call";
  return HEALTH_LABELS[health.state];
}
