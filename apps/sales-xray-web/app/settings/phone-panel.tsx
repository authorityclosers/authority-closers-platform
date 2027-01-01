"use client";

/**
 * Settings → Phone & alerts: the person's own switches on one screen (owner,
 * 24 Oct 2026: "all these settings are terrible for UX we need to make it
 * simpler least steps workflows"). This file holds the phone's two parts:
 * what the phone still needs, each line one tap from its fix, and vibration.
 */
import { useCompanyApp } from "../company-app";
import { CompanyHistory } from "../capture-setup/company-start";
import {
  CheckCircle2,
  CircleAlert,
  Music2,
  Smartphone,
  Vibrate,
} from "lucide-react";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import {
  inPhoneApp,
  onPhoneSignal,
  setupStatus,
  type SetupStatus,
} from "../leads/native-phone";
import {
  FIXABLE,
  lineDone,
  lineTodo,
  reportSetup,
  setupLines,
  setupProgress,
} from "../leads/phone-setup";
import { PHONE_SETUP_PANEL_ATTRIBUTE } from "../capture-setup/capture-setup-rules";
import { openSetupStep } from "../capture-setup/permissions-gate";
import type { AskStep } from "../capture-setup/setup-walk-steps";
import { PhoneSetupFlow, type FlowStep } from "../leads/phone-setup-flow";
import { checkLabel } from "../leads/phone-setup-words";
import { hapticsOn, setHaptics } from "../ui/haptics";
import { StateSwitch } from "../ui/state-switch";
import { PhoneAction, PhoneLink, PhoneRows, PhoneSlot } from "./phone-rows";

/** The one setup panel's screen for a checklist line (owner, 12 Dec 2026). */
const WALK_STEP: Readonly<Record<string, AskStep>> = {
  calls: "phone",
  callLog: "call_log",
  notifications: "alerts",
  recordings: "recordings",
  battery: "battery",
  autostart: "battery",
};

/**
 * Phone setup inside the phone app: "N of M done", one button that opens the
 * one setup panel for everything still to do, and a Fix on each line that
 * opens it at that screen (the dialer's own recording keeps its guide).
 */
export function PhoneSetupPanel() {
  if (useCompanyApp()) return <CompanyHistory />;
  return <LegacyPhoneSetupPanel />;
}

function LegacyPhoneSetupPanel() {
  const [status, setStatus] = useState<SetupStatus | null>(null);
  // null: closed; "all": everything still to do; a line: just that one.
  const [flow, setFlow] = useState<FlowStep | "all" | null>(null);

  const take = useCallback((next: SetupStatus | null) => {
    if (!next) return;
    setStatus(next);
    void reportSetup(next);
  }, []);

  useEffect(() => {
    if (!inPhoneApp()) return;
    void setupStatus().then(take);
    return onPhoneSignal((event) => {
      if (event === "resume") void setupStatus().then(take);
    });
  }, [take]);

  // While this panel offers "Set up this phone", "Finish setting up" waits:
  // one offer of the same steps on a screen (tester report 217).
  const offering =
    status !== null && setupLines(status).some((key) => !lineDone(key, status));
  useEffect(() => {
    if (!offering) return;
    const html = document.documentElement;
    html.setAttribute(PHONE_SETUP_PANEL_ATTRIBUTE, "");
    return () => html.removeAttribute(PHONE_SETUP_PANEL_ATTRIBUTE);
  }, [offering]);

  if (!status) return null;
  const { done, total } = setupProgress(status);
  const lines = setupLines(status);
  // Lines are done as the count says: a picked recordings folder ticks Call
  // recordings (Redmi QA on production, 14 Nov 2026: "5 of 9 done" over a list
  // that still had Call recordings and its Fix).
  const missing = lines.filter((key) => !lineDone(key, status));
  const finished = lines
    .filter((key) => lineDone(key, status))
    .map((key) => checkLabel(key, status.store));
  const walk = flow ? (
    <PhoneSetupFlow
      only={flow === "all" ? undefined : flow}
      onClose={(next) => {
        setFlow(null);
        take(next);
      }}
    />
  ) : null;
  const fix = (key: string) =>
    WALK_STEP[key] ? openSetupStep(WALK_STEP[key]) : setFlow(key as FlowStep);

  return (
    <>
      <PhoneRows label={`Phone setup · ${done} of ${total} done`}>
        {missing.length ? (
          <PhoneAction
            feature="settings_phone_set_up"
            icon={Smartphone}
            tone="leads"
            title="Set up this phone"
            onTap={() => openSetupStep()}
          />
        ) : null}
        {missing.map((key) =>
          FIXABLE.has(key) ? (
            <PhoneAction
              feature="settings_phone_fix"
              key={key}
              icon={CircleAlert}
              tone="problem"
              title={checkLabel(key, status.store)}
              sub={lineTodo(key, status)}
              value="Fix"
              onTap={() => fix(key)}
            />
          ) : (
            <PhoneLink
              key={key}
              icon={CircleAlert}
              tone="problem"
              title={checkLabel(key, status.store)}
              sub={lineTodo(key, status)}
            />
          ),
        )}
        {finished.length ? (
          <PhoneLink
            icon={CheckCircle2}
            tone="leads"
            title={missing.length ? "Done" : "This phone is ready"}
            sub={finished.join(", ")}
          />
        ) : null}
      </PhoneRows>
      {walk}
    </>
  );
}

const never = () => () => undefined;
/** Only where a buzz can be felt: the phone app, or a touch screen that vibrates. */
const canBuzz = () =>
  inPhoneApp() ||
  (typeof navigator.vibrate === "function" &&
    window.matchMedia?.("(pointer: coarse)").matches === true);

/** Short buzzes on swipes, pull to refresh and finished steps; on unless turned off here. */
export function VibrationPanel() {
  const shown = useSyncExternalStore(never, canBuzz, () => false);
  const [chosen, setChosen] = useState<boolean | null>(null);
  if (!shown) return null;
  const vibration = (
    <StateSwitch
      data-sx-feature="settings_phone_vibration"
      icon={<Vibrate size={18} />}
      label="Vibration"
      meaning="A short buzz when you swipe a lead, pull to refresh or finish a step."
      onText="On"
      offText="Off"
      chipOn="Vibration on"
      chipOff="Vibration off"
      // Turning vibration off is never felt; turning it on is, once saved.
      haptics={false}
      on={chosen ?? hapticsOn()}
      onChange={async (next) => {
        setHaptics(next);
        setChosen(next);
      }}
    />
  );
  return (
    <PhoneRows name="Sounds and vibration">
      <PhoneSlot>{vibration}</PhoneSlot>
      <PhoneLink
        icon={Music2}
        tone="me"
        title="Sounds"
        href="/settings/sounds"
      />
    </PhoneRows>
  );
}
