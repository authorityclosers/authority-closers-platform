"use client";

/**
 * Targets, for one seller or for everyone: how many calls a day and how many
 * meetings a week. Tap a number, Save. They count from today and the seller
 * sees them on Home (lead_desk/targets.py keeps what was asked on each day).
 */
import { Minus, Plus } from "lucide-react";
import { useState } from "react";

import type { Metric } from "../../dashboard/my-day-client";
import { commandId, LeadsError } from "../../leads/leads-client";
import {
  saveTeamTargets,
  type SellerTargets,
  type TargetLine,
} from "../../leads/team-engine-client";
import { notify } from "../../notice-center";
import { haptic, tick } from "../../ui/haptics";
import { Sheet } from "../../ui/sheet";
import family from "../family.module.css";
import styles from "./team.module.css";

type Goal = {
  metric: Metric;
  period: "day" | "week";
  label: string;
  picks: readonly number[];
  step: number;
};

export const GOALS: readonly Goal[] = [
  {
    metric: "calls",
    period: "day",
    label: "Calls a day",
    picks: [20, 40, 60, 80],
    step: 5,
  },
  {
    metric: "meetings",
    period: "week",
    label: "Meetings a week",
    picks: [2, 3, 5, 10],
    step: 1,
  },
];

const keyOf = (line: Pick<TargetLine, "metric" | "period">) =>
  `${line.metric}:${line.period}`;

/** What everyone chosen has today; null where they differ. */
function shared(
  people: readonly { personId: string }[],
  current: readonly SellerTargets[],
  goal: Goal,
): number | null {
  const values = new Set(
    people.map(
      ({ personId }) =>
        current
          .find((item) => item.person_id === personId)
          ?.targets.find((line) => keyOf(line) === keyOf(goal))?.value ?? 0,
    ),
  );
  return values.size === 1 ? [...values][0] : null;
}

function GoalPicker({
  goal,
  value,
  onChange,
}: {
  goal: Goal;
  value: number | null;
  onChange: (value: number) => void;
}) {
  const now = value ?? 0;
  const set = (next: number) => {
    tick();
    onChange(Math.min(999, Math.max(0, next)));
  };
  return (
    <fieldset className={styles.goal}>
      <legend>{goal.label}</legend>
      <div className={styles.stepper}>
        <button
          data-sx-feature="team_targets_less"
          type="button"
          aria-label={`Fewer: ${goal.label}`}
          disabled={!now}
          onClick={() => set(now - goal.step)}
        >
          <Minus size={20} aria-hidden="true" />
        </button>
        <output aria-label={goal.label} data-none={now ? undefined : ""}>
          {value === null ? "Mixed" : now || "None"}
        </output>
        <button
          data-sx-feature="team_targets_more"
          type="button"
          aria-label={`More: ${goal.label}`}
          onClick={() => set(now + goal.step)}
        >
          <Plus size={20} aria-hidden="true" />
        </button>
      </div>
      <div className={styles.picks}>
        {goal.picks.map((pick) => (
          <button
            data-sx-feature="team_targets_pick"
            data-sx-kind="change"
            key={pick}
            type="button"
            aria-pressed={pick === value}
            aria-label={`${goal.label}: ${pick}`}
            onClick={() => set(pick)}
          >
            {pick}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export function TargetsSheet({
  open,
  onClose,
  people,
  who,
  current,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  people: readonly { personId: string }[];
  /** "Asha", or "Everyone". */
  who: string;
  current: readonly SellerTargets[];
  onSaved: (sellers: SellerTargets[]) => void;
}) {
  // Only what was touched is saved: another goal, or a target that differs
  // from person to person, stays as it is.
  const [picked, setPicked] = useState<Record<string, number>>({});
  const [id, setId] = useState(commandId);
  const [busy, setBusy] = useState(false);
  const close = () => {
    setPicked({});
    onClose();
  };
  const lines: TargetLine[] = GOALS.filter(
    (goal) =>
      picked[keyOf(goal)] !== undefined &&
      picked[keyOf(goal)] !== shared(people, current, goal),
  ).map((goal) => ({
    metric: goal.metric,
    period: goal.period,
    value: picked[keyOf(goal)],
  }));
  const save = async () => {
    if (busy || !lines.length) return;
    setBusy(true);
    try {
      const saved = await saveTeamTargets(
        people.map((person) => person.personId),
        lines,
        id,
      );
      haptic("success");
      setId(commandId());
      onSaved(saved.sellers);
      close();
      notify({
        id: "team-targets",
        tone: "success",
        title: people.length === 1 ? `${who}'s target is set` : "Targets set",
        timeout: 4000,
      });
    } catch (error) {
      haptic("error");
      notify({
        id: "team-targets",
        tone: "error",
        title: "The targets weren't saved",
        message:
          error instanceof LeadsError
            ? error.message
            : "Check your connection and try again.",
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      data-sx-feature="team_targets_sheet"
      open={open}
      onClose={close}
      title="Targets"
      description={who}
      wide="center"
      footer={
        <button
          data-sx-feature="team_targets_save"
          type="button"
          className={`${family.primary} ${styles.wide}`}
          disabled={busy || !lines.length}
          onClick={() => void save()}
        >
          {busy ? "Saving…" : "Save"}
        </button>
      }
    >
      <div className={styles.goals}>
        {GOALS.map((goal) => (
          <GoalPicker
            key={keyOf(goal)}
            goal={goal}
            value={picked[keyOf(goal)] ?? shared(people, current, goal)}
            onChange={(value) => {
              setPicked((now) => ({ ...now, [keyOf(goal)]: value }));
              // Another number is another request: under the old name the
              // server would keep the first number and call it saved.
              setId(commandId());
            }}
          />
        ))}
      </div>
    </Sheet>
  );
}
