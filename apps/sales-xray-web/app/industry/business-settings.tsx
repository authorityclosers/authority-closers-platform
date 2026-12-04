"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Panel } from "../ui/kit";
import { commandId } from "../leads/leads-client";
import { workspaceGeneration } from "../workspace-change";
import {
  featureNames,
  readPacks,
  saveChoice,
  useCatalog,
  type Choice,
  type Pack,
} from "./pack-client";
import styles from "./pack-fields.module.css";

export function BusinessSettings({
  force = false,
  settings = false,
  onDone,
}: {
  force?: boolean;
  settings?: boolean;
  onDone?: (stageProfile: string | null) => void;
}) {
  const { catalog, error, reload } = useCatalog();
  const [editing, setEditing] = useState(force);
  const [packAttempt, setPackAttempt] = useState(0);
  const [packError, setPackError] = useState<string | null>(null);
  const [packs, setPacks] = useState<readonly Pack[]>([]);
  const [draft, setDraft] = useState<Choice | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [savingGeneration, setSavingGeneration] = useState<number | null>(null);
  const opened = useRef<{ revision: number; generation: number } | null>(null);
  const command = useRef(commandId());
  const generation = workspaceGeneration();
  const saving = savingGeneration === generation;
  useEffect(() => {
    if (!catalog?.workspace.can_manage) return;
    const controller = new AbortController();
    readPacks(controller.signal).then(
      (next) => {
        if (
          !controller.signal.aborted &&
          generation === workspaceGeneration()
        ) {
          setPacks(next.packs);
          setPackError(null);
        }
      },
      () => {
        if (!controller.signal.aborted && generation === workspaceGeneration())
          setPackError("The business types could not be read.");
      },
    );
    return () => controller.abort();
  }, [catalog?.workspace.can_manage, generation, packAttempt]);
  if (!catalog)
    return force && error ? (
      <p role="alert">
        {error} <Button onClick={reload}>Retry</Button>
      </p>
    ) : null;
  const workspace = catalog.workspace;
  if (!workspace.can_manage)
    return force ? (
      <p>Only an owner or admin can change the business type.</p>
    ) : null;
  if (
    !force &&
    !workspace.offer_choice &&
    !workspace.choice.pack_id &&
    !settings
  )
    return null;
  const begin = () => {
    opened.current = { revision: workspace.revision, generation };
    command.current = commandId();
    setDraft({
      ...workspace.choice,
      features: { ...workspace.choice.features },
    });
    setFailure(null);
    setEditing(true);
  };
  const current = draft ?? workspace.choice;
  const selected = packs.find((p) => p.id === current.pack_id);
  const commit = async (choice: Choice) => {
    if (saving) return;
    const opening = opened.current ?? {
      revision: workspace.revision,
      generation,
    };
    if (opening.generation !== workspaceGeneration()) {
      setFailure("The workspace changed. Open its business settings again.");
      return;
    }
    setSavingGeneration(generation);
    setFailure(null);
    try {
      await saveChoice(
        { ...workspace, revision: opening.revision },
        choice,
        command.current,
      );
      if (opening.generation !== workspaceGeneration()) return;
      setEditing(false);
      setDraft(null);
      reload();
      onDone?.(
        packs.find((pack) => pack.id === choice.pack_id)?.stage_profiles[
          choice.subtype ?? ""
        ] ?? null,
      );
    } catch (reason) {
      if (opening.generation === workspaceGeneration())
        setFailure(
          reason instanceof Error
            ? reason.message
            : "The business settings could not be saved.",
        );
    } finally {
      if (opening.generation === workspaceGeneration())
        setSavingGeneration(null);
    }
  };
  if (
    settings &&
    !editing &&
    !workspace.choice.pack_id &&
    !workspace.offer_choice
  )
    return <Button onClick={begin}>Business type</Button>;
  return (
    <Panel
      title={
        workspace.choice.pack_id || !workspace.offer_choice
          ? "Business type"
          : "What business are you in?"
      }
    >
      <div className={styles.stack}>
        {packError ? (
          <p role="alert">
            {packError}{" "}
            <Button onClick={() => setPackAttempt((value) => value + 1)}>
              Retry
            </Button>
          </p>
        ) : null}
        {!editing ? (
          <>
            <p className={styles.hint}>
              {workspace.choice.pack_id
                ? `${packs.find((p) => p.id === workspace.choice.pack_id)?.name ?? workspace.choice.pack_id} · ${packs.flatMap((p) => p.subtypes).find((s) => s.id === workspace.choice.subtype)?.name ?? workspace.choice.subtype}`
                : "Choose the fields and features that fit your business."}
            </p>
            {!workspace.choice.pack_id && workspace.suggestion ? (
              <p className={styles.hint}>
                Your current pipeline suggests{" "}
                {packs.find((p) => p.id === workspace.suggestion)?.name ??
                  workspace.suggestion}
                . You choose whether to use it.
              </p>
            ) : null}
            <div className={styles.actions}>
              <Button onClick={begin}>
                {workspace.choice.pack_id
                  ? "Change business type"
                  : "Choose business"}
              </Button>
              {workspace.offer_choice ? (
                <Button
                  disabled={saving}
                  onClick={() =>
                    void commit({ ...workspace.choice, prompt_dismissed: true })
                  }
                >
                  Not now
                </Button>
              ) : null}
            </div>
          </>
        ) : (
          <>
            <p className={styles.hint}>
              Your existing stages and field values are kept. Changing stages
              uses Lead stages.
            </p>
            <div className={styles.choices} aria-label="Business type">
              {packs.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={styles.choice}
                  aria-pressed={current.pack_id === p.id}
                  disabled={saving}
                  onClick={() => {
                    if (!opened.current)
                      opened.current = {
                        revision: workspace.revision,
                        generation,
                      };
                    setDraft({
                      ...current,
                      pack_id: p.id,
                      subtype: null,
                      pack_version: p.version,
                      features: {},
                    });
                  }}
                >
                  {p.name}
                </button>
              ))}
            </div>
            {selected ? (
              <>
                <div className={styles.choices} aria-label="Business sub-type">
                  {selected.subtypes.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      title={s.note}
                      className={styles.choice}
                      aria-pressed={current.subtype === s.id}
                      disabled={saving}
                      onClick={() => setDraft({ ...current, subtype: s.id })}
                    >
                      {s.name}
                    </button>
                  ))}
                </div>
                <fieldset className={styles.group}>
                  <legend>Features for this workspace</legend>
                  {Object.entries(featureNames).map(([key, label]) => (
                    <label className={styles.check} key={key}>
                      <input
                        type="checkbox"
                        checked={
                          current.features[key] ?? selected.id === "real_estate"
                        }
                        disabled={saving}
                        onChange={(e) =>
                          setDraft({
                            ...current,
                            features: {
                              ...current.features,
                              [key]: e.target.checked,
                            },
                          })
                        }
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </fieldset>
              </>
            ) : null}
            <div className={styles.actions}>
              <Button
                disabled={saving || !selected || !current.subtype}
                onClick={() =>
                  void commit({ ...current, prompt_dismissed: true })
                }
              >
                {saving ? "Saving…" : "Use this business type"}
              </Button>
              <Button
                disabled={saving}
                onClick={() => {
                  if (force && onDone) {
                    void commit({
                      ...workspace.choice,
                      prompt_dismissed: true,
                    });
                    return;
                  }
                  setEditing(false);
                  setDraft(null);
                  opened.current = null;
                }}
              >
                {force && onDone ? "Not now" : "Cancel"}
              </Button>
            </div>
          </>
        )}
        {failure ? (
          <p className={styles.error} role="alert">
            {failure}
          </p>
        ) : null}
      </div>
    </Panel>
  );
}
