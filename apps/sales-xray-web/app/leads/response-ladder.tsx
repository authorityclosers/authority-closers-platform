"use client";

import { Timer } from "lucide-react";
import { useEffect, useState } from "react";
import { notify } from "../notice-center";
import { Picker } from "../ui/picker";
import styles from "./response-ladder.module.css";
import {
  AppCard,
  AppCardSkeleton,
  AppLogo,
  Group,
  SaveBar,
  SwitchRow,
  StatusPill,
  cardStyles,
} from "./app-card";
import {
  readResponseLadder,
  saveResponseLadder,
  type ResponseLadder,
  type ResponseLadderView,
} from "./leads-client";

export const LADDER_PRESETS = {
  Fast: [5, 10, 15],
  Standard: [15, 30, 60],
  Relaxed: [30, 60, 120],
} as const;
export function ladderPreset(draft: ResponseLadder): string {
  return (
    Object.entries(LADDER_PRESETS).find(
      ([, steps]) =>
        steps[0] === draft.agent_minutes &&
        steps[1] === draft.manager_minutes &&
        steps[2] === draft.final_minutes,
    )?.[0] ?? "Custom"
  );
}

export function ResponseLadderPanel({
  readOnly = false,
}: {
  readOnly?: boolean;
}) {
  const [base, setBase] = useState<ResponseLadderView | null>(null);
  const [draft, setDraft] = useState<ResponseLadder | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    readResponseLadder(controller.signal)
      .then((value) => {
        if (
          controller.signal.aborted ||
          !value?.settings ||
          !Array.isArray(value.agents)
        )
          return;
        setBase(value);
        setDraft(value.settings);
        setFailed(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setFailed(true);
        notify({
          id: "response-ladder-load",
          tone: "error",
          title: "Response ladder did not load",
          message: "Try again to see your saved rules.",
        });
      });
    return () => controller.abort();
  }, [attempt]);
  const logo = <AppLogo icon={Timer} />;
  if (!base || !draft)
    return failed ? (
      <button type="button" onClick={() => setAttempt((a) => a + 1)}>
        Reload response ladder
      </button>
    ) : (
      <AppCardSkeleton title="Response ladder" logo={logo} lines={3} />
    );
  const change = (next: ResponseLadder) => {
    setSaved(false);
    setDraft(next);
  };
  const dirty = JSON.stringify(draft) !== JSON.stringify(base.settings);
  const invalid =
    !(
      draft.agent_minutes < draft.manager_minutes &&
      draft.manager_minutes < draft.final_minutes
    ) ||
    (draft.on && draft.mode === "pool" && !draft.agents.length);
  const save = async () => {
    setBusy(true);
    try {
      const value = await saveResponseLadder(draft);
      setBase(value);
      setDraft(value.settings);
      setSaved(true);
    } catch (error) {
      notify({
        id: "response-ladder-save",
        tone: "error",
        title: "Ladder not saved",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <AppCard
      title="Response ladder"
      logo={logo}
      status={
        <StatusPill tone={base.settings.on ? "good" : "neutral"}>
          {base.settings.on
            ? `${ladderPreset(base.settings)} · ${base.settings.agent_minutes}/${base.settings.manager_minutes}/${base.settings.final_minutes} min`
            : "Off"}
        </StatusPill>
      }
      summary="Remind the agent with a call task, alert managers, then take your chosen last step. An answered call from the app or moving out of New stops the clock; messages and unanswered calls do not."
    >
      <fieldset disabled={readOnly || busy} className={styles.form}>
        <SwitchRow
          label="Monitor with a three-step ladder"
          hint="Applies to new inbound leads from now on. Replaces separate response and auto-reassign rules while on; imports are excluded."
          checked={draft.on}
          onChange={(on) => change({ ...draft, on })}
        />
        {draft.on ? (
          <Group title="Your three steps">
            <SwitchRow
              label="Count working hours only"
              hint="Pauses outside your workspace's hours and breaks. Without hours set, every minute counts."
              checked={draft.working_hours_only}
              onChange={(working_hours_only) =>
                change({ ...draft, working_hours_only })
              }
            />
            <Picker
              title="Preset"
              ariaLabel="Response preset"
              value={ladderPreset(draft)}
              options={[...Object.keys(LADDER_PRESETS), "Custom"].map(
                (key) => ({ key, label: key }),
              )}
              onChange={(key) => {
                const steps =
                  LADDER_PRESETS[key as keyof typeof LADDER_PRESETS];
                if (steps)
                  change({
                    ...draft,
                    agent_minutes: steps[0],
                    manager_minutes: steps[1],
                    final_minutes: steps[2],
                  });
              }}
            />
            {(
              [
                ["agent_minutes", "Remind agent and create call task", 1, 120],
                ["manager_minutes", "Alert managers", 2, 180],
                ["final_minutes", "Last step", 3, 240],
              ] as const
            ).map(([key, label, min, max], index) => (
              <label className={cardStyles.field} key={key}>
                <span className={cardStyles.fieldLabel}>
                  <strong>
                    {index + 1}. {label} (minutes)
                  </strong>
                </span>
                <input
                  className={styles.minutes}
                  type="number"
                  min={min}
                  max={max}
                  step={1}
                  required
                  value={draft[key]}
                  onChange={(event) =>
                    change({ ...draft, [key]: Number(event.target.value) })
                  }
                />
              </label>
            ))}
            <Picker
              title="If nobody has called by the last step"
              ariaLabel="Last step policy"
              value={draft.mode}
              options={[
                { key: "notify_only", label: "Do not reassign" },
                { key: "routing_rules", label: "Use my assignment rules" },
                { key: "pool", label: "Pick from backup agents" },
              ]}
              onChange={(key) =>
                key && change({ ...draft, mode: key as ResponseLadder["mode"] })
              }
            />
            {draft.mode === "pool" ? (
              <>
                <Group title="Backup agents">
                  {base.agents.length ? (
                    base.agents.map((agent) => (
                      <SwitchRow
                        key={agent.person_id}
                        label={agent.name}
                        hint={agent.role}
                        checked={draft.agents.includes(agent.person_id)}
                        onChange={(on) =>
                          change({
                            ...draft,
                            agents: on
                              ? [...draft.agents, agent.person_id]
                              : draft.agents.filter(
                                  (id) => id !== agent.person_id,
                                ),
                          })
                        }
                      />
                    ))
                  ) : (
                    <p>No active team members found.</p>
                  )}
                </Group>
                <Picker
                  title="How the backup agent is chosen"
                  ariaLabel="Backup strategy"
                  value={draft.strategy}
                  options={[
                    { key: "fewest_open", label: "Fewest open leads" },
                    { key: "turns", label: "Take turns" },
                  ]}
                  onChange={(key) =>
                    key &&
                    change({
                      ...draft,
                      strategy: key as ResponseLadder["strategy"],
                    })
                  }
                />
              </>
            ) : null}
            <p className={cardStyles.quietText}>
              The current agent and anyone switched off are skipped. If nobody
              else is available, the lead stays and managers receive a critical
              notice.
            </p>
            {invalid ? (
              <p role="alert">
                Each step must be later than the previous step. Choose at least
                one backup agent when using a pool.
              </p>
            ) : null}
          </Group>
        ) : null}
      </fieldset>
      {!readOnly ? (
        <SaveBar
          dirty={dirty}
          busy={busy || invalid}
          saved={saved}
          savedText="Response ladder saved."
          onSave={() => void save()}
          onDiscard={() => setDraft(base.settings)}
        />
      ) : null}
    </AppCard>
  );
}
