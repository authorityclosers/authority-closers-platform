"use client";

/**
 * Work hours on the lead rules page, in the settings family (v1.93, round-2
 * board 3, 22 Nov 2026): one card like the others (24 px inside, no header
 * strip), white time fields, the chosen days solid deep-green pills, the two
 * choices as the family's own check boxes. It edits a draft; the page's one
 * Save sends it with the same payload as before (`saveWorkHours`).
 */
import { controlChoiceValue } from "../../ui/kit";
import { Check, PhoneOff } from "lucide-react";
import { useEffect, useRef } from "react";
import type { WorkHours } from "../../leads/leads-client";
import { PhoneLine } from "../../settings/phone-rows";
import { useDesk } from "../../ui/desk";
import { DaysOff } from "./days-off";
import card from "./lead-split.module.css";
import { OnOff } from "./on-off";
import styles from "./rules.module.css";

export const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export type HoursDraft = {
  /** False: no work hours (the payload's empty days). */
  set: boolean;
  days: number[];
  start: string;
  end: string;
  pause: boolean;
  lunch: { start: string; end: string } | null;
  /** Holidays; null where the server doesn't keep them yet. */
  off: string[] | null;
};

const DEFAULT_DAYS = [0, 1, 2, 3, 4, 5];

export function hoursDraft(current: WorkHours | null | undefined): HoursDraft {
  const set = !!current?.days?.length;
  return {
    set,
    days: set ? [...current!.days] : DEFAULT_DAYS,
    start: current?.start ?? "09:30",
    end: current?.end ?? "19:00",
    pause: current?.pause_leads ?? true,
    lunch: current?.breaks?.[0] ? { ...current.breaks[0] } : null,
    off: current?.days_off ? [...current.days_off].sort() : current ? null : [],
  };
}

export function hoursChanged(
  draft: HoursDraft,
  current: WorkHours | null | undefined,
): boolean {
  const saved = hoursDraft(current);
  if (draft.set !== saved.set) return true;
  if (!draft.set) return false;
  return (
    draft.days.join() !== saved.days.join() ||
    draft.start !== saved.start ||
    draft.end !== saved.end ||
    draft.pause !== saved.pause ||
    JSON.stringify(draft.lunch) !== JSON.stringify(saved.lunch) ||
    !sameOff(draft, current)
  );
}

/** Why these hours can't be saved, in plain words; null when they can. */
export function hoursProblem(draft: HoursDraft): string | null {
  if (!draft.set) return null;
  if (!draft.days.length) return "Pick at least one work day.";
  if (draft.start >= draft.end)
    return "Work ends after it starts. Pick the hours again.";
  const { lunch } = draft;
  if (
    lunch &&
    !(
      draft.start <= lunch.start &&
      lunch.start < lunch.end &&
      lunch.end <= draft.end
    )
  )
    return "The break sits inside work hours. Pick its time again.";
  return null;
}

const sameOff = (
  draft: HoursDraft,
  current: WorkHours | null | undefined,
): boolean =>
  [...(draft.off ?? [])].sort().join() ===
  [...(current?.days_off ?? [])].sort().join();

/** The payload `saveWorkHours` takes; no days clears them. Holidays go only
 *  when they were changed here: left out, the server keeps its own. */
export function hoursPayload(draft: HoursDraft, current?: WorkHours | null) {
  return {
    days: draft.set ? draft.days : [],
    start: draft.start,
    end: draft.end,
    pause_leads: draft.pause,
    breaks: draft.lunch ? [draft.lunch] : [],
    ...(draft.off && !sameOff(draft, current) ? { days_off: draft.off } : {}),
  };
}

/** "9:30 am" from "09:30". */
export function clock(value: string): string {
  const [h = 0, m = 0] = value.split(":").map(Number);
  const hour = h % 12 || 12;
  return `${hour}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

/** "Mon–Sat", "Mon, Wed, Fri", "Every day". */
export function dayWords(days: readonly number[]): string {
  const sorted = [...days].sort((a, b) => a - b);
  if (sorted.length === 7) return "Every day";
  const run = sorted.every((day, at) => at === 0 || day === sorted[at - 1] + 1);
  if (run && sorted.length > 2)
    return `${DAYS[sorted[0]]}–${DAYS[sorted[sorted.length - 1]]}`;
  return sorted.map((day) => DAYS[day]).join(", ");
}

/** "Mon–Sat 9:30 am–7:00 pm", for the end of a row: a line breaks between the
 *  two times, never inside one. */
export function hoursShort(draft: HoursDraft): string {
  if (!draft.set || !draft.days.length) return "Not set";
  const whole = (value: string) => clock(value).replace(" ", "\u00a0");
  const days = draft.days.length === 7 ? "Daily" : dayWords(draft.days);
  return `${days} ${whole(draft.start)}–${whole(draft.end)}`;
}

function Box({
  checked,
  onChange,
  disabled,
  short,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  /** The same choice in a phone's few words. */
  short: string;
  children: string;
}) {
  const desk = useDesk();
  if (!desk)
    return (
      <PhoneLine title={short}>
        <OnOff
          label={children}
          on={checked}
          disabled={disabled}
          onChange={onChange}
        />
      </PhoneLine>
    );
  return (
    <label className={styles.check}>
      <input
        data-sx-feature="org_setup_work_hours_enter"
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className={styles.box} aria-hidden="true">
        <Check size={14} strokeWidth={3} />
      </span>
      <span>{children}</span>
    </label>
  );
}

function Time({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <label className={styles.time}>
      <span>{label}</span>
      <input
        data-sx-feature="org_setup_work_hours_enter"
        type="time"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

export function WorkHoursCard({
  draft,
  current,
  onChange,
  disabled = false,
  asked = false,
}: {
  draft: HoursDraft;
  current: WorkHours | null | undefined;
  onChange: (draft: HoursDraft) => void;
  disabled?: boolean;
  /** The link that led here was about this card: it comes into view. */
  asked?: boolean;
}) {
  const desk = useDesk();
  const here = useRef<HTMLElement>(null);
  useEffect(() => {
    if (asked) here.current?.scrollIntoView?.({ block: "center" });
  }, [asked]);
  const set = (part: Partial<HoursDraft>) => onChange({ ...draft, ...part });
  const problem = hoursProblem(draft);
  const status = current?.days?.length
    ? current.inside
      ? { tone: "good", words: "Open now" }
      : { tone: "amber", words: "Closed now" }
    : null;
  return (
    <section
      ref={here}
      className={card.card}
      aria-labelledby="work-hours-title"
      data-card=""
    >
      <div className={card.head}>
        <h3 id="work-hours-title" className={card.title}>
          <span data-twice="">Work hours</span>
          {status ? (
            <span className={styles.chip} data-tone={status.tone}>
              {status.words}
            </span>
          ) : null}
        </h3>
        {draft.set && current?.days?.length ? (
          <button
            data-sx-feature="org_setup_work_hours_clear"
            type="button"
            className={styles.quiet}
            disabled={disabled}
            onClick={() => set({ set: false })}
          >
            Clear
          </button>
        ) : null}
      </div>
      {draft.set ? (
        <>
          <p className={card.sub} data-explain="">
            India time. Calls outside these hours stay on the seller&apos;s
            phone and are never logged.
          </p>
          <div className={styles.days} role="group" aria-label="Work days">
            {DAYS.map((label, day) => (
              <button
                data-sx-feature="org_work_hours_day_toggle"
                data-sx-kind="toggle"
                data-sx-value={controlChoiceValue(
                  {
                    "0": "mon",
                    "1": "tue",
                    "2": "wed",
                    "3": "thu",
                    "4": "fri",
                    "5": "sat",
                    "6": "sun",
                  },
                  String(day),
                )}
                key={label}
                type="button"
                aria-pressed={draft.days.includes(day)}
                disabled={disabled}
                onClick={() =>
                  set({
                    days: draft.days.includes(day)
                      ? draft.days.filter((item) => item !== day)
                      : [...draft.days, day].sort((a, b) => a - b),
                  })
                }
              >
                {label}
              </button>
            ))}
          </div>
          <div className={styles.times}>
            <Time
              label="Starts"
              value={draft.start}
              disabled={disabled}
              onChange={(start) => set({ start })}
            />
            <Time
              label="Ends"
              value={draft.end}
              disabled={disabled}
              onChange={(end) => set({ end })}
            />
          </div>
          <div className={styles.checks}>
            <Box
              checked={draft.pause}
              disabled={disabled}
              onChange={(pause) => set({ pause })}
              short="Hold new leads till work starts"
            >
              New leads wait outside work hours, then go out when work starts
            </Box>
            <Box
              checked={draft.lunch !== null}
              disabled={disabled}
              onChange={(on) =>
                set({ lunch: on ? { start: "13:00", end: "14:00" } : null })
              }
              short="Lunch break"
            >
              A set break every work day (lunch), not counted against sellers
            </Box>
          </div>
          {draft.lunch ? (
            <div className={styles.times}>
              <Time
                label="Break starts"
                value={draft.lunch.start}
                disabled={disabled}
                onChange={(start) => set({ lunch: { ...draft.lunch!, start } })}
              />
              <Time
                label="Break ends"
                value={draft.lunch.end}
                disabled={disabled}
                onChange={(end) => set({ lunch: { ...draft.lunch!, end } })}
              />
            </div>
          ) : null}
          {draft.off ? (
            <div className={styles.holidays}>
              <h4>Holidays</h4>
              <DaysOff
                days={draft.off}
                disabled={disabled}
                onChange={(off) => set({ off })}
              />
            </div>
          ) : null}
          {desk ? null : (
            <PhoneLine
              icon={PhoneOff}
              title="Calls outside hours aren't logged"
            />
          )}
          {problem ? (
            <p className={styles.problem} role="status">
              {problem}
            </p>
          ) : null}
        </>
      ) : (
        <>
          <p className={card.sub} data-explain="">
            Not set: leads go out any time and every minute counts.
          </p>
          <button
            data-sx-feature="org_setup_work_hours_set_work_hours"
            type="button"
            className={styles.outline}
            disabled={disabled}
            onClick={() =>
              set({
                set: true,
                days: draft.days.length ? draft.days : DEFAULT_DAYS,
              })
            }
          >
            Set work hours
          </button>
        </>
      )}
    </section>
  );
}
