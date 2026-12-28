"use client";

/**
 * Where people go when their list changes: one line per stage that holds
 * somebody, the best guess filled in. Shared by a move between lists and by a
 * list's new purpose.
 */

import { ArrowRight } from "lucide-react";
import type { ReactNode } from "react";

import { Avatar } from "../../ui/kit";
import { OnOff } from "../../organisation/setup/on-off";
import { Picker } from "../../ui/picker";
import type { OwnerWithout, ListStage, StageRow } from "../leads-client";
import { NO_REPLY, says } from "./lists";
import styles from "./list-sheets.module.css";

/** The stages that hold somebody: the only ones worth asking about. */
export const heldStages = (stages: readonly StageRow[]) =>
  stages.filter((stage) => stage.count > 0);

export function StageMap({
  stages,
  targets,
  places,
  onPlace,
}: {
  stages: readonly StageRow[];
  targets: readonly ListStage[];
  /** Picked here, by a row's key; the rest stay on the guess. */
  places: Readonly<Record<string, string>>;
  onPlace: (row: string, stage: string) => void;
}) {
  const rows = heldStages(stages);
  if (!rows.length) return null;
  return (
    <ul className={styles.map} aria-label="Where each stage goes">
      {rows.map((row) => {
        const from = row.no_reply ? NO_REPLY : row.label;
        return (
          <li key={row.key} className={styles.place}>
            <span className={styles.from}>
              <strong>{from}</strong>
              <small>{says(row.count)}</small>
            </span>
            <ArrowRight size={16} aria-hidden="true" />
            <Picker
              data-sx-feature="lists_stage_map"
              mode="float"
              className={styles.to}
              title={`${from} goes to`}
              ariaLabel={`${from} goes to`}
              value={places[row.key] ?? row.to}
              options={targets
                .filter((stage) => row.choices.includes(stage.key))
                .map((stage) => ({ key: stage.key, label: stage.label }))}
              onChange={(key) => {
                if (key) onPlace(row.key, key);
              }}
            />
          </li>
        );
      })}
    </ul>
  );
}

/** What it does to the sales numbers, said large: this is the reason to stop. */
export function NumbersNote({ lines }: { lines: readonly string[] }) {
  if (!lines.length) return null;
  return (
    <p className={styles.note} role="status">
      {lines.map((line) => (
        <span key={line}>{line}</span>
      ))}
    </p>
  );
}

/** One switch line; the whole line is the name of what it switches. */
export function SwitchLine({
  label,
  note,
  on,
  onChange,
  feature,
  children,
}: {
  label: string;
  note?: string;
  on: boolean;
  onChange: (on: boolean) => void;
  feature: string;
  children?: ReactNode;
}) {
  return (
    <div className={styles.switchLine}>
      <span className={styles.switchWords}>
        <strong>{label}</strong>
        {note ? <small>{note}</small> : null}
        {children}
      </span>
      <OnOff label={label} on={on} onChange={onChange} feature={feature} />
    </div>
  );
}

/** Whoever has these people and could not open the list: let them in. */
export function OwnersLine({
  owners,
  list,
  on,
  onChange,
}: {
  owners: readonly OwnerWithout[];
  list: string;
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  if (!owners.length) return null;
  return (
    <SwitchLine
      feature="lists_owners_open"
      label={`Let them open ${list}`}
      note={on ? undefined : "They won't see their own people there."}
      on={on}
      onChange={onChange}
    >
      <span className={styles.faces}>
        {owners.map((owner) => (
          <span key={owner.person_id} className={styles.face}>
            <Avatar name={owner.name} size={18} />
            {owner.name}
          </span>
        ))}
      </span>
    </SwitchLine>
  );
}
