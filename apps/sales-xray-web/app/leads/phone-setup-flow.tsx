"use client";

/**
 * "Set up this phone": one guided flow (owner, 24 Oct 2026: "all these
 * settings are terrible for UX we need to make it simpler least steps
 * workflows"). It replaces the first-run screens and the checklist's page per
 * line: one screen for each thing this phone still needs, one sentence on
 * why, one button, Android's own question, and on to the next by itself.
 * Anything already allowed is skipped. Later moves on; closing keeps the rest
 * for next time, which starts at the first thing still to do. Work-call
 * logging is offered, never turned on without a tap.
 *
 * What Sales X-Ray reads and what leaves the phone stay worded as Google Play
 * needs them (phone-setup-words.ts, 3d8e6aed), small under the reason.
 */

import {
  Bell,
  BatteryCharging,
  FileAudio,
  History,
  Mic,
  Phone,
  Power,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  LOG_BY_HAND_ACTION,
  inCompanyWorkspace,
  logCallsByHand,
} from "../capture-setup/company-call-log";
import { WalkFrame } from "../capture-setup/setup-walk";
import walk from "../capture-setup/setup-walk.module.css";
import { batteryLines, folderPath } from "../capture-setup/setup-walk-words";
import { WalkArt, type ArtProps } from "../capture-setup/walk-art/walk-art";
import { notify } from "../notice-center";
import { useFlow } from "../telemetry-flows";
import { useBackClose } from "../ui/back-close";
import { Button } from "../ui/kit";
import { useWorkspaceAccess } from "../workspace-access";
import {
  askCallAccess,
  askNotifications,
  askRecordingAccess,
  buzz,
  callLogSetup,
  callLogStatus,
  callRecorderOpen,
  callRecorderStart,
  callRecorderStatus,
  onPhoneSignal,
  pickRecordingsFolder,
  recorderOpen,
  setupMark,
  setupOpen,
  setupStatus,
  type CallLogStatus,
  type CallRecorderStatus,
  type SetupStatus,
} from "./native-phone";
import {
  ALL_FILES_EXPLAINER,
  PRIVATE_DIALLER_EXPLAINER,
  CHECK_TODO,
  FOLDER_EXPLAINER,
  explainerFor,
  recorderGuide,
} from "./phone-setup-words";
import styles from "./phone-onboarding.module.css";
import {
  allFiles,
  blocked,
  done,
  flowSteps,
  folderPick,
  markPrivateDiallerSeen,
  privateDialler,
  type FlowStep,
} from "./phone-setup-steps";
import {
  startAsk,
  telemetryStep,
  trackPrompt,
  type Ask,
} from "./phone-setup-telemetry";

export { blocked, flowSteps } from "./phone-setup-steps";
export type { FlowStep } from "./phone-setup-steps";

export type FlowScreen = {
  icon: LucideIcon;
  title: string;
  /** One sentence on why. */
  why: string;
  /** Play's wording, when the step reads or sends anything. */
  reads?: string;
  sends?: string;
  action: string;
  /** The button opens one of Android's settings screens; the flow waits for the way back. */
  away: boolean;
  /** Steps to follow in that screen (the call recorder). */
  steps?: string[];
};

const nothing = (words: string | undefined) =>
  !words || words.startsWith("Nothing");

/** A step's screen, for this phone and this build of the app. */
export function flowScreen(
  step: FlowStep,
  status: SetupStatus,
  recorder: CallRecorderStatus | null,
): FlowScreen {
  if (step === "battery")
    return {
      icon: BatteryCharging,
      title: "Battery unrestricted",
      why:
        status.store === "play"
          ? "So your lead alerts arrive on time. Sales X-Ray uses very little battery."
          : "So your calls are logged and alerts arrive on time. Sales X-Ray uses very little battery.",
      action: "Open battery settings",
      away: true,
    };
  if (step === "autostart")
    return {
      icon: Power,
      title: "Autostart",
      why: "So alerts still come after your phone restarts: switch Sales X-Ray on, then come back.",
      action: "Open Autostart",
      away: true,
    };
  if (step === "callLog")
    return {
      icon: History,
      title: "Log work calls",
      why: `${CHECK_TODO.callLog} Other numbers never leave your phone.`,
      action: "Turn on",
      away: false,
    };
  if (step === "recorder") {
    if (recorder?.available)
      return {
        icon: Mic,
        title: "Record your calls",
        why: "Sales X-Ray can record work calls on phones whose dialer doesn't. Tell the other person the call is recorded.",
        action: "Open Accessibility",
        away: true,
      };
    const guide = recorderGuide(status.recorder, status.family);
    // Google's Phone app keeps its recordings to itself: another Phone app, or none.
    if (guide.closed)
      return {
        icon: Mic,
        title: "Call recording",
        why: guide.lead ?? "",
        steps: guide.steps,
        action: status.recorder?.switchTo ? "Choose the Phone app" : "Got it",
        away: Boolean(status.recorder?.switchTo),
      };
    return {
      icon: Mic,
      title: "Turn on call recording",
      why:
        guide.lead ??
        `${status.recorder?.dialerLabel ?? "Your Phone app"} can save every call, so a call can get its Report.`,
      steps: guide.steps,
      action: "Open call recording settings",
      away: true,
    };
  }
  const privately = step === "recordings" && privateDialler(status);
  const words = privately
    ? PRIVATE_DIALLER_EXPLAINER
    : step === "recordings" && allFiles(status)
      ? ALL_FILES_EXPLAINER
      : step === "recordings" && folderPick(status)
        ? FOLDER_EXPLAINER
        : explainerFor(step, status.store);
  // Android won't show its question again: the button opens the settings.
  const stuck = !privately && blocked(step, status);
  return {
    icon:
      step === "calls" ? Phone : step === "notifications" ? Bell : FileAudio,
    title: words?.title ?? "Phone setup",
    why: stuck
      ? "Android won't ask again here. Allow it in Settings, then come back."
      : (words?.why ?? ""),
    reads: nothing(words?.reads) ? undefined : words?.reads,
    sends: nothing(words?.sends) ? undefined : words?.sends,
    action: stuck ? "Open settings" : (words?.allow ?? "Allow"),
    away: stuck || (!privately && step === "recordings" && allFiles(status)),
  };
}

async function act(
  step: FlowStep,
  status: SetupStatus,
  recorder: CallRecorderStatus | null,
  sim: string,
): Promise<unknown> {
  // A private dialler's recordings: nothing to ask, said once.
  if (step === "recordings" && privateDialler(status)) {
    markPrivateDiallerSeen();
    return undefined;
  }
  if (blocked(step, status))
    return setupOpen(
      step === "notifications" ? "notifications" : "appSettings",
    );
  switch (step) {
    case "calls":
      return askCallAccess();
    case "notifications":
      return askNotifications();
    case "recordings":
      if (allFiles(status)) return setupOpen("allFiles");
      if (folderPick(status)) return pickRecordingsFolder();
      return askRecordingAccess();
    case "battery":
      return setupOpen("battery");
    case "autostart":
      return setupOpen("autostart");
    case "callLog":
      return callLogSetup(true, sim);
    case "recorder":
      if (recorder?.available) {
        await callRecorderStart();
        return callRecorderOpen("accessibility");
      }
      if (recorderGuide(status.recorder, status.family).closed)
        return status.recorder?.switchTo
          ? recorderOpen("defaultDialer")
          : false;
      return setupOpen("recorder");
  }
}

/** The picture of the phone screen a step opens, where there is one. */
export function artOf(
  step: FlowStep,
  status: SetupStatus,
  stuck: boolean,
): ArtProps | null {
  if (step === "notifications")
    return { kind: stuck ? "alerts-settings" : "alerts" };
  if (step === "calls")
    return stuck
      ? { kind: "calls-settings" }
      : {
          kind: "calls",
          questions: [
            "Allow Sales X-Ray to make and manage phone calls?",
            ...(status.callLogSupported
              ? ["Allow Sales X-Ray to access your phone call logs?"]
              : []),
          ],
        };
  if (step === "recordings" && folderPick(status))
    return { kind: "recordings", path: folderPath(status) };
  if (step === "recordings" && privateDialler(status))
    return { kind: "recordings-private" };
  const [battery, autostart] = batteryLines(status);
  if (step === "battery")
    return {
      kind: "battery",
      page: battery?.page,
      choose: battery?.choose,
      others:
        status.family === "xiaomi"
          ? ["Battery saver (recommended)", "Restrict background apps"]
          : ["Optimised", "Restricted"],
    };
  if (step === "autostart")
    return { kind: "autostart", page: autostart?.page ?? "Autostart" };
  return null;
}

/**
 * The flow over the page. `only` sets up that one thing (Settings' Fix);
 * otherwise everything still to do, in order. `onClose` gets the phone's
 * state when it ends.
 */
export function PhoneSetupFlow({
  only,
  onClose,
}: {
  only?: FlowStep;
  onClose: (status: SetupStatus | null) => void;
}) {
  const [plan, setPlan] = useState<{
    steps: FlowStep[];
    status: SetupStatus;
    recorder: CallRecorderStatus | null;
  } | null>(null);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [away, setAway] = useState<FlowStep | null>(null);
  const [log, setLog] = useState<CallLogStatus | null>(null);
  const [sim, setSim] = useState("");
  const closed = useRef(false);
  // Work-call logging only in a company workspace (Plan A); null: not known.
  const company = inCompanyWorkspace(useWorkspaceAccess());
  const companyRef = useRef(company);
  useEffect(() => {
    companyRef.current = company;
  });
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  // Where people stop and what Android answered (the weekly friction report).
  const flow = useFlow("phone_setup", { via: only ? "fix" : "all" });
  const asked = useRef<Ask | null>(null);
  const answered = useCallback(
    (step: FlowStep, after: SetupStatus | null) => {
      const ask = asked.current;
      if (!ask || ask.step !== step) return;
      asked.current = null;
      trackPrompt({
        ...ask,
        after,
        fix: Boolean(only),
        ms: performance.now() - ask.at,
      });
    },
    [only],
  );

  const end = useCallback((status: SetupStatus | null, steps: FlowStep[]) => {
    if (closed.current) return;
    closed.current = true;
    const left = status
      ? flowSteps(status, null, companyRef.current).length
      : steps.length;
    // Said also when nothing was left as it opened, so Phone setup is never a
    // silent tap (phone personas ph1-37, 1 Nov 2026: "Set up does nothing").
    if (!status && !steps.length)
      notify({
        id: "phone-setup",
        tone: "info",
        title: "Update the Sales X-Ray app",
        message:
          "It didn't say how this phone is set up. Update it, then open Phone setup again.",
      });
    if (status) {
      if (steps.length) buzz("done");
      notify({
        id: "phone-setup",
        tone: left ? "info" : "success",
        title: left
          ? `${left} more ${left === 1 ? "thing" : "things"} to set up`
          : "Your phone is set up",
        message: left
          ? "Finish any time from Settings, Phone."
          : "Calls, alerts and recordings are ready.",
      });
    }
    onCloseRef.current(status);
  }, []);

  // What this phone still needs, read once when the flow opens.
  useEffect(() => {
    let alive = true;
    void (async () => {
      const status = await setupStatus();
      if (!alive) return;
      if (!status) {
        end(null, []);
        return;
      }
      const recorder = await callRecorderStatus();
      if (!alive) return;
      // Settings' Fix: that one line, whatever else is left.
      const steps = only
        ? done(status, only)
          ? []
          : [only]
        : flowSteps(status, recorder, companyRef.current);
      if (!steps.length) {
        end(status, []);
        return;
      }
      setPlan({ steps, status, recorder });
    })();
    return () => {
      alive = false;
    };
  }, [only, end]);

  const step = plan ? plan.steps[index] : undefined;

  useEffect(() => {
    if (plan && step) flow.step(telemetryStep(step), index, plan.steps.length);
  }, [flow, plan, step, index]);

  // Logging work calls on a phone with two SIMs: which one is for work.
  useEffect(() => {
    if (step !== "callLog") return;
    let alive = true;
    void callLogStatus().then((next) => {
      if (!alive || !next) return;
      setLog(next);
      setSim((current) => current || next.sim || next.sims[0]?.id || "");
    });
    return () => {
      alive = false;
    };
  }, [step]);

  const advance = useCallback(async () => {
    if (!plan) return;
    const read = await setupStatus();
    answered(plan.steps[index], read);
    const status = read ?? plan.status;
    if (index + 1 >= plan.steps.length) {
      flow.done({ left: flowSteps(status, null, companyRef.current).length });
      end(status, plan.steps);
      return;
    }
    setPlan({ ...plan, status });
    setIndex(index + 1);
  }, [plan, index, end, answered, flow]);

  // Back from one of Android's settings screens: on to the next step.
  useEffect(() => {
    if (!away) return;
    return onPhoneSignal((event) => {
      if (event !== "resume") return;
      setAway(null);
      void (async () => {
        // Android can't tell an app whether Autostart or the dialer's
        // recording is on: coming back from that screen counts.
        if (away === "autostart" || away === "recorder")
          await setupMark(away, true);
        await advance();
      })();
    });
  }, [away, advance]);

  // A modal dialog, so it sits above Phone setup's own sheet.
  const frame = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = frame.current;
    if (node && !node.open) node.showModal?.();
  }, [plan]);

  const close = useCallback(() => {
    flow.cancel();
    void setupStatus().then((status) =>
      end(status ?? plan?.status ?? null, plan?.steps ?? []),
    );
  }, [end, plan, flow]);
  useBackClose(plan !== null, close);

  if (!plan || !step) return null;
  const screen = flowScreen(step, plan.status, plan.recorder);
  const Icon = screen.icon;
  const go = async () => {
    setBusy(true);
    const ask = startAsk(
      step,
      plan.status,
      screen.away || blocked(step, plan.status),
    );
    asked.current = ask;
    let opened: unknown = null;
    try {
      opened = await act(step, plan.status, plan.recorder, sim);
    } catch {
      // Android said no, or the phone didn't answer: the step stays to do.
    }
    ask.opened = opened;
    setBusy(false);
    // Call history declined: logging by hand is the way on (Plan A).
    if (step === "callLog" && !(opened as CallLogStatus | null)?.on)
      logCallsByHand();
    // A settings screen that didn't open has no way back to wait for.
    if (screen.away && opened !== false) setAway(step);
    else await advance();
  };

  // The same one-ask screen as the first run's walk (owner, 20 Nov 2026,
  // style C): a picture of the phone screen that comes next, what to tap
  // ringed, the button pinned at the foot and a quiet Not now.
  const art = artOf(step, plan.status, blocked(step, plan.status));
  return (
    <dialog
      ref={frame}
      className={`${styles.page} ${walk.walk}`}
      aria-labelledby="sx-setup-title"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <WalkFrame
        titleId="sx-setup-title"
        progress={{ index, total: plan.steps.length }}
        onClose={close}
        title={screen.title}
        art={
          art ? (
            <WalkArt {...art} />
          ) : (
            <span className={styles.icon}>
              <Icon size={28} aria-hidden="true" />
            </span>
          )
        }
        actions={
          <>
            <Button
              variant="primary"
              className={walk.primary}
              disabled={busy || away !== null}
              aria-busy={busy || undefined}
              onClick={() => void go()}
            >
              {away ? "Waiting for you to come back…" : screen.action}
            </Button>
            <Button
              variant="ghost"
              className={walk.quiet}
              disabled={busy}
              onClick={() => {
                setAway(null);
                // Declining work-call logging: log calls by hand (Plan A).
                if (step === "callLog") logCallsByHand();
                void advance();
              }}
            >
              {step === "callLog" ? LOG_BY_HAND_ACTION : "Not now"}
            </Button>
          </>
        }
      >
        <p className={walk.line}>{screen.why}</p>
        {screen.steps ? (
          <ol className={styles.steps}>
            {screen.steps.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ol>
        ) : null}
        {step === "callLog" && log && log.sims.length > 1 ? (
          <div className={styles.sims} role="group" aria-label="Work SIM">
            {log.sims.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={sim === item.id}
                onClick={() => setSim(item.id)}
              >
                {item.label || "SIM"}
              </button>
            ))}
          </div>
        ) : null}
        {screen.reads || screen.sends ? (
          <dl className={styles.fine}>
            {screen.reads ? (
              <div>
                <dt>Reads</dt>
                <dd>{screen.reads}</dd>
              </div>
            ) : null}
            {screen.sends ? (
              <div>
                <dt>Leaves your phone</dt>
                <dd>{screen.sends}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}
      </WalkFrame>
    </dialog>
  );
}
