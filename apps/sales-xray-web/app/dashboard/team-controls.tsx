"use client";

/**
 * Team controls (owner, 31 Oct 2026: "what settings would immediately matter
 * to an owner?"): one sheet of cards, each showing its value; one tap opens
 * its detail. No tabs and no list of every seller: an exception to a team rule
 * is picked inside its card ("Except…").
 *
 * 1. Working hours & breaks: they drive late, overdue and break detection.
 * 2. First call on new enquiries: the first-response target (5-30 minutes).
 * 3. Seller nudges: on for everyone, except the sellers picked.
 * 4. Alert me when… an enquiry isn't called in time, a missed call isn't
 *    returned, an Interested lead has no follow-up, a seller makes no call
 *    (owner-alerts.tsx; competitor teardown 19, 1 Nov 2026).
 * 5. The day's summary at 7 PM, on the days each owner picks (teardown 20).
 * 6. The month's revenue target.
 *
 * Only what works is here (the owner's rule, no dead ends; Dipak, ph1-19,
 * 1 Nov 2026).
 */

import { controlChoiceValue } from "../ui/kit";
import {
  AlarmClock,
  BellRing,
  CalendarClock,
  ChevronLeft,
  Check,
  ChevronRight,
  Clock3,
  PhoneIncoming,
  Plus,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";

import { displayName } from "../display-name";
import { notify } from "../notice-center";
import {
  readTeam,
  saveWorkHours,
  type Team,
  type WorkHours,
} from "../leads/leads-client";
import { saveNudges, type NudgeSettings } from "../leads/team-engine-client";
import { waCall, type Sla } from "../leads/whatsapp-client";
import { Sheet } from "../ui/sheet";
import {
  DailySummaryDetail,
  OwnerAlertsDetail,
  useOwnerAlerts,
} from "./owner-alerts";
import { alertsOn, summaryWhen } from "./owner-alerts-client";
import { RevenueTargetCard, RevenueTargetDetail } from "./revenue-target-card";
import knob from "../ui/knob.module.css";
import styles from "./team-controls.module.css";

type Card =
  | "hours"
  | "first_call"
  | "nudges"
  | "alerts"
  | "summary"
  | "revenue";
type Loaded = { team: Team; sla: Sla | null };

const TITLES: Record<Card, string> = {
  hours: "Working hours & breaks",
  first_call: "First call on new enquiries",
  nudges: "Seller nudges",
  alerts: "Alert me when…",
  summary: "Daily summary",
  revenue: "Monthly revenue target",
};

/** First-call limits an owner picks from (the server takes 5 to 120). */
const LIMITS = [5, 10, 15, 30] as const;
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
/** The owner's day when none is set yet: 10:30 to 7:00, lunch 1:30 to 2:15. */
const USUAL = {
  days: [0, 1, 2, 3, 4, 5],
  start: "10:30",
  end: "19:00",
  pause_leads: false,
  breaks: [{ start: "13:30", end: "14:15" }],
};

/** "19:00" as "7:00", the way the team says it. */
/** The days as words: "Every day", "Mon–Fri", "Mon–Sat", or the days themselves. */
const daysWord = (days: number[]) => {
  const set = [...new Set(days)].sort((a, b) => a - b);
  if (set.length === 7) return "Every day";
  if (!set.length) return "No days";
  const run = set.every((day, index) => day === set[0] + index);
  if (run && set.length > 2)
    return `${DAYS[set[0]]}–${DAYS[set[set.length - 1]]}`;
  return set.map((day) => DAYS[day]).join(", ");
};

/** A 24-hour time as the editor shows it: "09:30". */
const hhmm = (value: string) => value.padStart(5, "0");

/** The team and the first-call target, read when the sheet opens. */
function useControls(open: boolean, round: number) {
  const [state, setState] = useState<Loaded | "error" | null>(null);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    Promise.all([
      readTeam(controller.signal),
      waCall<Sla>("/sla", { signal: controller.signal }).catch(() => null),
    ])
      .then(([team, sla]) => setState({ team, sla }))
      .catch(() => {
        if (!controller.signal.aborted) setState("error");
      });
    return () => controller.abort();
  }, [open, round]);
  return state;
}

function Toggle({
  label,
  on,
  onChange,
  disabled = false,
}: {
  label: string;
  on: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      data-sx-feature="home_team_controls_toggle"
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      className={knob.knob}
      onClick={() => onChange(!on)}
    >
      <span aria-hidden="true" />
    </button>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.row}>
      <span className={styles.rowLabel}>{label}</span>
      {children}
    </div>
  );
}

const failed = (title: string) =>
  notify({
    id: "team-controls",
    tone: "error",
    title,
    message: "Someone may have changed it just now. Try again.",
  });

function HoursDetail({
  team,
  onSaved,
}: {
  team: Team;
  onSaved: (next: Team) => void;
}) {
  const set: WorkHours | null | undefined = team.settings.work_hours;
  const [days, setDays] = useState<number[]>(set?.days ?? USUAL.days);
  const [start, setStart] = useState(set?.start ?? USUAL.start);
  const [end, setEnd] = useState(set?.end ?? USUAL.end);
  const [breaks, setBreaks] = useState(set ? (set.breaks ?? []) : USUAL.breaks);
  const [pause, setPause] = useState(set?.pause_leads ?? false);
  const [busy, setBusy] = useState(false);
  // Saved shows on the button for a moment, not in a toast (piece 05).
  const [saved, setSaved] = useState(false);
  const afterId = useId();
  const valid =
    days.length > 0 &&
    start < end &&
    breaks.every(
      (gap) => gap.start < gap.end && gap.start >= start && gap.end <= end,
    );
  const save = async () => {
    setBusy(true);
    try {
      onSaved(
        await saveWorkHours(team.settings.revision, {
          days,
          start,
          end,
          pause_leads: pause,
          breaks,
        }),
      );
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2_500);
    } catch {
      failed("Working hours weren't saved");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={styles.detail}>
      <p className={styles.daysHead}>
        <span>Active days</span>
        <span>{daysWord(days)}</span>
      </p>
      <div className={styles.days} role="group" aria-label="Work days">
        {DAYS.map((name, index) => (
          <button
            data-sx-feature="home_work_hours_day_toggle"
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
              String(index),
            )}
            key={name}
            type="button"
            aria-pressed={days.includes(index)}
            className={styles.day}
            onClick={() =>
              setDays((now) =>
                now.includes(index)
                  ? now.filter((day) => day !== index)
                  : [...now, index].sort(),
              )
            }
          >
            {name}
          </button>
        ))}
      </div>
      <Row label="Starts">
        <input
          data-sx-feature="home_team_controls_work_starts"
          type="time"
          className={styles.time}
          value={start}
          onChange={(event) => setStart(event.target.value)}
          aria-label="Work starts"
        />
      </Row>
      <Row label="Ends">
        <input
          data-sx-feature="home_team_controls_work_ends"
          type="time"
          className={styles.time}
          value={end}
          onChange={(event) => setEnd(event.target.value)}
          aria-label="Work ends"
        />
      </Row>
      {/* A lead that arrives outside these hours: an explicit choice (piece 05),
          the same setting as before. */}
      <div
        className={styles.afterHours}
        role="radiogroup"
        aria-labelledby={afterId}
      >
        <p id={afterId} className={styles.afterTitle}>
          When a lead arrives outside these hours
        </p>
        {[
          {
            hold: false,
            title: "Assign at once",
            note: "It goes to a seller straight away, day or night.",
          },
          {
            hold: true,
            title: "Hold until work starts",
            note: "It waits, and goes to a seller when the next working hours begin.",
          },
        ].map((option) => (
          <button
            data-sx-feature="home_team_controls_pause"
            data-sx-kind="change"
            key={option.title}
            type="button"
            role="radio"
            aria-checked={pause === option.hold}
            className={styles.afterChoice}
            onClick={() => setPause(option.hold)}
          >
            <span className={styles.radio} aria-hidden="true" />
            <span>
              <b>{option.title}</b>
              <small>{option.note}</small>
            </span>
          </button>
        ))}
      </div>
      {breaks.map((gap, index) => (
        <Row key={index} label={index === 0 ? "Lunch" : "Break"}>
          <span className={styles.span}>
            <input
              data-sx-feature="home_work_hours_break_start"
              type="time"
              className={styles.time}
              value={gap.start}
              aria-label={`Break ${index + 1} starts`}
              onChange={(event) =>
                setBreaks((now) =>
                  now.map((item, at) =>
                    at === index
                      ? { ...item, start: event.target.value }
                      : item,
                  ),
                )
              }
            />
            <span aria-hidden="true">–</span>
            <input
              data-sx-feature="home_work_hours_break_end"
              type="time"
              className={styles.time}
              value={gap.end}
              aria-label={`Break ${index + 1} ends`}
              onChange={(event) =>
                setBreaks((now) =>
                  now.map((item, at) =>
                    at === index ? { ...item, end: event.target.value } : item,
                  ),
                )
              }
            />
            <button
              data-sx-feature="home_work_hours_break_remove"
              type="button"
              className={styles.remove}
              aria-label={`Remove break ${index + 1}`}
              onClick={() =>
                setBreaks((now) => now.filter((_, at) => at !== index))
              }
            >
              <X size={16} aria-hidden="true" />
            </button>
          </span>
        </Row>
      ))}
      {breaks.length < 3 ? (
        <button
          data-sx-feature="home_team_controls_add_a_break"
          type="button"
          className={styles.add}
          onClick={() =>
            setBreaks((now) => [...now, { start: "16:00", end: "16:15" }])
          }
        >
          <Plus size={16} aria-hidden="true" />
          Add a break
        </button>
      ) : null}
      <button
        data-sx-feature="home_work_hours_save"
        type="button"
        className={styles.save}
        disabled={!valid || busy}
        onClick={() => void save()}
      >
        {busy ? (
          "Saving…"
        ) : saved ? (
          <>
            <Check size={18} strokeWidth={2.5} aria-hidden="true" />
            Saved
          </>
        ) : set ? (
          "Save hours"
        ) : (
          "Use these hours"
        )}
      </button>
    </div>
  );
}

function FirstCallDetail({
  sla,
  onSaved,
}: {
  sla: Sla;
  onSaved: (next: Sla) => void;
}) {
  const [busy, setBusy] = useState(false);
  const save = async (next: Pick<Sla, "on" | "minutes" | "alertManagers">) => {
    setBusy(true);
    try {
      onSaved(
        await waCall<Sla>("/sla", {
          method: "PUT",
          body: JSON.stringify(next),
        }),
      );
    } catch {
      failed("The first-call limit wasn't saved");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={styles.detail}>
      <Row label="A limit for the first call">
        <Toggle
          label="A limit for the first call"
          on={sla.on}
          disabled={busy}
          onChange={(on) =>
            void save({
              on,
              minutes: sla.minutes,
              alertManagers: sla.alertManagers,
            })
          }
        />
      </Row>
      <div
        className={styles.choices}
        role="radiogroup"
        aria-label="Call new enquiries within"
      >
        {LIMITS.map((minutes) => (
          <button
            data-sx-feature="home_first_response_target_select"
            data-sx-value={controlChoiceValue(
              {
                "5": "minutes_5",
                "10": "minutes_10",
                "15": "minutes_15",
                "30": "minutes_30",
              },
              String(minutes),
            )}
            data-sx-kind="change"
            key={minutes}
            type="button"
            role="radio"
            aria-checked={sla.on && sla.minutes === minutes}
            disabled={busy}
            className={styles.choice}
            onClick={() =>
              void save({ on: true, minutes, alertManagers: sla.alertManagers })
            }
          >
            {`${minutes} min`}
          </button>
        ))}
      </div>
    </div>
  );
}

function NudgesDetail({
  team,
  onSaved,
}: {
  team: Team;
  onSaved: (next: Team) => void;
}) {
  const settings = team.settings as NudgeSettings;
  const on = settings.nudges !== false;
  const offFor = settings.nudges_off_for ?? [];
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const save = async (enabled: boolean, off: string[]) => {
    setBusy(true);
    try {
      onSaved(await saveNudges(settings.revision, enabled, off));
    } catch {
      failed("Nudges weren't changed");
    } finally {
      setBusy(false);
    }
  };
  const except = team.reps.filter((rep) => offFor.includes(rep.person_id));
  const others = team.reps.filter((rep) => !offFor.includes(rep.person_id));
  return (
    <div className={styles.detail}>
      <Row label="Nudge sellers who fall behind">
        <Toggle
          label="Nudge sellers who fall behind"
          on={on}
          disabled={busy}
          onChange={(next) => void save(next, offFor)}
        />
      </Row>
      {on ? (
        <div className={styles.except}>
          <span className={styles.rowLabel}>Except…</span>
          <ul className={styles.people}>
            {except.map((rep) => (
              <li key={rep.person_id}>
                {displayName(rep.name)}
                <button
                  data-sx-feature="home_nudges_resume_seller"
                  type="button"
                  aria-label={`Nudge ${displayName(rep.name)} again`}
                  disabled={busy}
                  onClick={() =>
                    void save(
                      true,
                      offFor.filter((id) => id !== rep.person_id),
                    )
                  }
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </li>
            ))}
            {others.length ? (
              <li>
                <button
                  data-sx-feature="home_team_controls_pick_a_seller"
                  type="button"
                  className={styles.add}
                  aria-expanded={picking}
                  onClick={() => setPicking((now) => !now)}
                >
                  <Plus size={16} aria-hidden="true" />
                  Pick a seller
                </button>
              </li>
            ) : null}
          </ul>
          {picking ? (
            <ul className={styles.pick} aria-label="Sellers">
              {others.map((rep) => (
                <li key={rep.person_id}>
                  <button
                    data-sx-feature="home_team_controls_picking"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setPicking(false);
                      void save(true, [...offFor, rep.person_id]);
                    }}
                  >
                    {displayName(rep.name)}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function AlertsDetail({
  sla,
  onSaved,
  onFirstCall,
}: {
  sla: Sla | null;
  onSaved: (next: Sla) => void;
  /** Opens First call on new enquiries, where the limit is set. */
  onFirstCall: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const live = !!sla?.on;
  const alertMe = async (alertManagers: boolean) => {
    if (!sla) return;
    setBusy(true);
    try {
      onSaved(
        await waCall<Sla>("/sla", {
          method: "PUT",
          body: JSON.stringify({
            on: sla.on,
            minutes: sla.minutes,
            alertManagers,
          }),
        }),
      );
    } catch {
      failed("The alert wasn't changed");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={styles.detail}>
      <Row label="An enquiry waits past the first-call limit">
        <Toggle
          label="An enquiry waits past the first-call limit"
          on={live && !!sla?.alertManagers}
          disabled={!sla || !live || busy}
          onChange={(next) => void alertMe(next)}
        />
      </Row>
      {sla && !live ? (
        <p className={styles.hint}>
          <button
            data-sx-feature="home_team_controls_set_a_first_call"
            type="button"
            className={styles.hintLink}
            onClick={onFirstCall}
          >
            Set a first-call limit
          </button>{" "}
          to use this.
        </p>
      ) : null}
    </div>
  );
}

/** The button's place until it is known who manages the team, so the lead
 *  types beside it never give way a moment later. */
export function ControlsRoom() {
  return (
    <span
      className={styles.gearRoom}
      aria-hidden="true"
      data-controls-room=""
    />
  );
}

export function TeamControls() {
  const [open, setOpen] = useState(false);
  const [card, setCard] = useState<Card | null>(null);
  const [round, setRound] = useState(0);
  const state = useControls(open, round);
  // Owner alerts and the summary: owners' and admins' own read (teardown 19,
  // 20); without it the alert card keeps the first-call one alone.
  const [owner, setOwner] = useOwnerAlerts(open, round);
  const [team, setTeam] = useState<Team | null>(null);
  const [sla, setSla] = useState<Sla | null>(null);
  const loaded = state && state !== "error" ? state : null;
  const shownTeam = team ?? loaded?.team ?? null;
  const shownSla = sla ?? loaded?.sla ?? null;
  const close = () => {
    setOpen(false);
    setCard(null);
    setTeam(null);
    setSla(null);
  };
  const hours = shownTeam?.settings.work_hours;
  const settings = shownTeam?.settings as NudgeSettings | undefined;
  const nudgesOn = settings ? settings.nudges !== false : false;
  const except = settings?.nudges_off_for?.length ?? 0;
  const alertCount = owner
    ? alertsOn(owner, shownSla)
    : shownSla?.on && shownSla.alertManagers
      ? 1
      : 0;
  const cards: {
    key: Card;
    icon: ReactNode;
    value: string;
    tone?: "off";
  }[] = [
    {
      key: "hours",
      icon: <Clock3 size={20} />,
      value: hours
        ? `${daysWord(hours.days)} · ${hhmm(hours.start)}–${hhmm(hours.end)}${
            hours.breaks?.[0]
              ? `\nLunch ${hhmm(hours.breaks[0].start)}–${hhmm(hours.breaks[0].end)}`
              : ""
          }`
        : "Not set",
      tone: hours ? undefined : "off",
    },
    {
      key: "first_call",
      icon: <PhoneIncoming size={20} />,
      value: shownSla?.on ? `Within ${shownSla.minutes} min` : "Off",
      tone: shownSla?.on ? undefined : "off",
    },
    {
      key: "nudges",
      icon: <BellRing size={20} />,
      value: nudgesOn
        ? except
          ? `On · all but ${except}`
          : "On · all sellers"
        : "Off",
      tone: nudgesOn ? undefined : "off",
    },
    {
      key: "alerts",
      icon: <AlarmClock size={20} />,
      value: owner ? `${alertCount} of 4 alerts on` : alertCount ? "On" : "Off",
      tone: alertCount ? undefined : "off",
    },
    ...(owner
      ? [
          {
            key: "summary" as const,
            icon: <CalendarClock size={20} />,
            value: summaryWhen(owner.summary_days),
            tone: owner.summary_days.length ? undefined : ("off" as const),
          },
        ]
      : []),
  ];
  return (
    <>
      <button
        data-sx-feature="home_team_controls"
        type="button"
        className={styles.gear}
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(true);
          setRound((value) => value + 1);
        }}
      >
        {/* A round button on the Inbound | Cold row (owner, live bench,
            11 Dec 2026); its name stays for screen readers. */}
        <SlidersHorizontal size={20} strokeWidth={2.25} aria-hidden="true" />
        <span className={styles.gearWord}>Controls</span>
      </button>
      <Sheet
        data-sx-feature="home_team_controls_sheet"
        open={open}
        onClose={close}
        title={card ? TITLES[card] : "Team controls"}
        lead={
          card ? (
            <button
              data-sx-feature="home_team_controls_back_to_team_controls"
              type="button"
              className={styles.backIcon}
              aria-label="Back to Team controls"
              onClick={() => setCard(null)}
            >
              <ChevronLeft size={22} strokeWidth={2.25} aria-hidden="true" />
            </button>
          ) : undefined
        }
      >
        {state === "error" ? (
          <p className={styles.quiet} role="status">
            The team didn&apos;t load. Close this and try again in a moment.
          </p>
        ) : !loaded || !shownTeam ? (
          <div className={styles.loading} aria-busy="true" />
        ) : card === null ? (
          <div className={styles.groups}>
            {[
              {
                title: "Team rules",
                items: cards.filter((item) =>
                  ["hours", "first_call", "nudges"].includes(item.key),
                ),
              },
              {
                title: "Your updates",
                items: cards.filter(
                  (item) => item.key === "alerts" || item.key === "summary",
                ),
              },
            ].map((group) => (
              <section key={group.title} className={styles.group}>
                <h3 className={styles.groupTitle}>{group.title}</h3>
                <ul className={styles.groupList}>
                  {group.items.map((item) => (
                    <li key={item.key}>
                      <button
                        data-sx-feature="home_team_controls_activate"
                        type="button"
                        className={styles.card}
                        data-control={item.key}
                        onClick={() => setCard(item.key)}
                      >
                        <span className={styles.icon} aria-hidden="true">
                          {item.icon}
                        </span>
                        <span className={styles.cardTitle}>
                          {TITLES[item.key]}
                        </span>
                        <span className={styles.chip} data-tone={item.tone}>
                          {item.value}
                        </span>
                        <ChevronRight
                          className={styles.chevron}
                          size={18}
                          aria-hidden="true"
                        />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {/* The month's revenue target: capture-setup's card, as a row. */}
            <section className={styles.group}>
              <h3 className={styles.groupTitle}>Targets</h3>
              <ul className={styles.groupList}>
                <li>
                  <RevenueTargetCard onOpen={() => setCard("revenue")} />
                </li>
              </ul>
            </section>
          </div>
        ) : (
          <div className={styles.page}>
            {card === "hours" ? (
              <HoursDetail team={shownTeam} onSaved={setTeam} />
            ) : card === "first_call" ? (
              shownSla ? (
                <FirstCallDetail sla={shownSla} onSaved={setSla} />
              ) : (
                <p className={styles.quiet}>
                  The first-call limit didn&apos;t load. Try again in a moment.
                </p>
              )
            ) : card === "nudges" ? (
              <NudgesDetail team={shownTeam} onSaved={setTeam} />
            ) : card === "alerts" ? (
              owner ? (
                <OwnerAlertsDetail
                  view={owner}
                  onView={setOwner}
                  sla={shownSla}
                  onSla={setSla}
                />
              ) : (
                <AlertsDetail
                  sla={shownSla}
                  onSaved={setSla}
                  onFirstCall={() => setCard("first_call")}
                />
              )
            ) : card === "summary" && owner ? (
              <DailySummaryDetail view={owner} onView={setOwner} />
            ) : (
              <RevenueTargetDetail />
            )}
          </div>
        )}
      </Sheet>
    </>
  );
}
