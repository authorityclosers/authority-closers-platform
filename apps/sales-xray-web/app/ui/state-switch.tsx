"use client";

/**
 * Switches that matter (owner, 23 Oct 2026: "taking leads and not taking
 * leads… still hard to understand from a turn on/off point of view where the
 * user must feel the importance of that, and a popup"). One pattern for every
 * switch whose state changes what happens to someone's work: Taking new
 * leads, Logging calls, AI on calls, lead alerts.
 *
 * - The label names the thing; the line under it says the state in words
 *   ("On: you're receiving new leads"), never just a coloured knob.
 * - Turning it off asks first, in a sheet that says what will happen.
 *   Turning it back on needs no question.
 * - When something else has paused it (work hours), the row says why and
 *   until when, and offers the override when there is one.
 * - The chip (a page header) never flips on a tap: it opens the same row in a
 *   sheet, so a stray tap can't stop someone's leads.
 * - A tap answers at once (owner, 25 Oct 2026: tapping Take leads "just sits
 *   there"): a haptic on the tap itself, a pressed look, the new state shown
 *   before the save comes back, then a short confirmation and a success haptic;
 *   a failed save puts it back, with the error haptic and its corner card.
 */

import { useId, useState, type ReactNode } from "react";

import { trackControlChange } from "../telemetry-controls";
import { notify } from "../notice-center";
import { haptic, tick } from "./haptics";
import { Button } from "./kit";
import { Sheet } from "./sheet";
import knob from "./knob.module.css";
import styles from "./state-switch.module.css";

export type SwitchConfirm = {
  /** A question: "Stop taking new leads?" */
  title: string;
  /** What will happen, one plain sentence each. */
  points: string[];
  /** The action, as a verb: "Stop taking leads". */
  confirm: string;
  /** Keeping things as they are: "Keep taking leads". */
  keep: string;
};

export type SwitchHold = {
  /** Paused by something else although the switch is on: "Paused for work hours". */
  title: string;
  /** Why, and until when. */
  reason: string;
  /** The chip's words while paused: "Paused, after hours". */
  chip: string;
  /** A way past the pause, or words saying who can lift it. */
  override?: {
    label: string;
    note?: string;
    confirm: SwitchConfirm;
    run: () => Promise<void>;
  };
  /** When there is no override for this person: who can change it. */
  who?: string;
};

export type StateSwitchProps = {
  "data-sx-feature"?: string;
  icon: ReactNode;
  /** What the switch is: "Taking new leads". */
  label: string;
  /** What ON means, shown where there is room (the sheet). */
  meaning: string;
  /** The state in words. */
  onText: string;
  offText: string;
  /** A detail under the state while it runs: which SIM, when it last looked. */
  note?: string;
  /** The chip's words. */
  chipOn: string;
  chipOff: string;
  on: boolean;
  hold?: SwitchHold | null;
  /** Switches that matter ask before stopping; one without it turns off at once. */
  confirmOff?: SwitchConfirm;
  /** Saves the new state; a rejection's message is shown. */
  onChange: (next: boolean) => Promise<void>;
  place?: "row" | "chip";
  busy?: boolean;
  /** Whether a tap is felt: off for the switch that turns vibration itself off. */
  haptics?: boolean;
};

type Step = null | "status" | "off" | "override";

export function StateSwitch(props: StateSwitchProps) {
  const {
    "data-sx-feature": feature,
    icon,
    label,
    meaning,
    onText,
    offText,
    note,
    chipOn,
    chipOff,
    on,
    hold = null,
    confirmOff,
    onChange,
    place = "row",
    busy = false,
    haptics = true,
  } = props;
  const [step, setStep] = useState<Step>(null);
  const [saving, setSaving] = useState(false);
  const stateId = useId();
  // Paused by something else while the person's own switch is on.
  const held = on ? hold : null;
  const tone = !on ? "off" : held ? "held" : "on";
  const stateText = !on ? offText : held ? held.title : onText;
  // "Paused: new leads go to others": a phone's Settings shows the first word
  // and nothing where the switch already says it (owner, 18 Dec 2026).
  const [, head, rest] = /^([^:.]{2,24})(: .+)$/.exec(stateText) ?? [];
  const said = !held && (on || head === "Off");
  const back: Step = place === "chip" ? "status" : null;

  const save = async (run: () => Promise<void>, after: Step, done?: string) => {
    setSaving(true);
    try {
      await run();
      haptic("success");
      setStep(after);
      if (done)
        notify({
          id: `switch-${label}`,
          tone: "success",
          // "On" alone says little: "Vibration: On".
          title: done.length < 16 ? `${label}: ${done}` : done,
        });
    } catch (reason) {
      haptic("error");
      // A corner card, as every error in the app (owner, 29 Sep).
      notify({
        id: `switch-${label}`,
        tone: "error",
        title: `${label} didn't change`,
        message:
          reason instanceof Error && reason.message
            ? reason.message
            : "Not saved. Try again.",
      });
    } finally {
      setSaving(false);
    }
  };

  const change = async (next: boolean) => {
    await onChange(next);
    trackControlChange(feature, "toggle", next ? "on" : "off");
  };
  const flip = () => {
    // A tap while the last one saves changes nothing; every tap is felt.
    if (saving) return;
    if (haptics) tick();
    if (on && confirmOff) setStep("off");
    else if (on) void save(() => change(false), back, offText);
    else void save(() => change(true), back, onText);
  };

  const row = (
    <div className={styles.row} data-tone={tone}>
      <span className={styles.icon} aria-hidden="true">
        {icon}
      </span>
      <span className={styles.words}>
        <strong>{label}</strong>
        <small id={stateId} data-twice={said ? "" : undefined}>
          {head ? (
            <>
              {head}
              <span data-explain="">{rest}</span>
            </>
          ) : (
            stateText
          )}
        </small>
        {held ? (
          <small className={styles.reason}>{held.reason}</small>
        ) : on && note ? (
          <small className={styles.reason}>{note}</small>
        ) : null}
      </span>
      <button
        data-sx-feature={feature}
        data-sx-kind={feature ? "managed" : undefined}
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={label}
        aria-describedby={stateId}
        aria-busy={saving || undefined}
        className={knob.knob}
        data-held={held ? "" : undefined}
        disabled={busy}
        onClick={flip}
      >
        <span aria-hidden="true" />
      </button>
    </div>
  );

  const override = held?.override ? (
    <div className={styles.override}>
      <Button
        data-sx-feature={feature ? "settings_switch_override" : undefined}
        disabled={saving}
        onClick={() => setStep("override")}
      >
        {held.override.label}
      </Button>
      {held.override.note ? <small>{held.override.note}</small> : null}
    </div>
  ) : held?.who ? (
    <p className={styles.who}>{held.who}</p>
  ) : null;

  const asking: SwitchConfirm | null =
    step === "off"
      ? (confirmOff ?? null)
      : step === "override" && held?.override
        ? held.override.confirm
        : null;

  const sheet = (
    <Sheet
      data-sx-feature={feature}
      open={step !== null}
      onClose={() => setStep(asking ? back : null)}
      title={asking ? asking.title : label}
      footer={
        asking ? (
          <>
            <Button
              data-sx-feature={feature ? "settings_switch_keep" : undefined}
              disabled={saving}
              onClick={() => setStep(back)}
            >
              {asking.keep}
            </Button>
            <Button
              data-sx-feature={feature ? "settings_switch_confirm" : undefined}
              variant="primary"
              disabled={saving}
              onClick={() =>
                void save(
                  step === "off"
                    ? () => change(false)
                    : (held?.override?.run ?? (async () => undefined)),
                  back,
                  step === "off" ? offText : "Done",
                )
              }
            >
              {saving ? "Saving…" : asking.confirm}
            </Button>
          </>
        ) : undefined
      }
    >
      {asking ? (
        <ul className={styles.points}>
          {asking.points.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
      ) : (
        <div className={styles.status}>
          <p className={styles.meaning}>{meaning}</p>
          {row}
          {override}
        </div>
      )}
    </Sheet>
  );

  if (place === "chip")
    return (
      <>
        <button
          data-sx-feature={feature}
          type="button"
          className={styles.chip}
          data-tone={tone}
          aria-haspopup="dialog"
          aria-label={`${label}: ${stateText}`}
          disabled={busy}
          onClick={() => {
            if (haptics) tick();
            setStep("status");
          }}
        >
          <span className={styles.dot} aria-hidden="true" />
          {!on ? chipOff : held ? held.chip : chipOn}
        </button>
        {sheet}
      </>
    );

  return (
    <div className={styles.place}>
      {row}
      {override}
      {sheet}
    </div>
  );
}
