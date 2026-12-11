"use client";

import Image from "next/image";
import { ChevronDown, MessageSquare, Phone } from "lucide-react";
import { useRef, type CSSProperties, type RefObject } from "react";

import { displayName } from "../../display-name";
import { useRowKeys } from "../../ui/row-keys";
import { arrivedAt, arrivedShort, hasClockTime } from "../arrival";
import type { RowActions } from "../desk-view";
import { stageTone as defaultStageTone } from "../journey/stage-look";
import { ago, displayPhone, when, type LeadRow } from "../leads-client";
import { maskedPhone } from "../pipeline/words";
import styles from "./leads-grid.module.css";

const clock = new Intl.DateTimeFormat("en-IN", {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});
const day = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
});

function Arrival({ row, now }: { row: LeadRow; now: Date }) {
  const iso = arrivedAt(row);
  const at = new Date(iso);
  const elapsed = now.getTime() - at.getTime();
  const late = elapsed >= 3_600_000 && row.attempts === 0 && row.overdue;
  const previous = new Date(now);
  previous.setDate(now.getDate() - 1);
  const age =
    at.toDateString() === now.toDateString()
      ? ago(iso, now)
      : at.toDateString() === previous.toDateString()
        ? `Yesterday, ${day.format(at)}`
        : day.format(at);
  return (
    <time dateTime={iso} title={at.toLocaleString("en-IN")}>
      {hasClockTime(row) ? clock.format(at).toUpperCase() : day.format(at)}
      <small data-late={late || undefined}>
        {late
          ? `Not called · ${arrivedShort(iso, now)}`
          : hasClockTime(row)
            ? age
            : null}
      </small>
    </time>
  );
}

export function OwnerMark({
  name,
  photo,
}: {
  name: string;
  photo?: string | null;
}) {
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
  const tone =
    Array.from(name.toLowerCase()).reduce(
      (sum, letter) => sum + letter.charCodeAt(0),
      0,
    ) % 4;
  return (
    <span className={styles.ownerMark} data-tone={tone} aria-hidden="true">
      {photo ? (
        <Image src={photo} alt="" width={22} height={22} unoptimized />
      ) : (
        initials
      )}
    </span>
  );
}

type Props = {
  rows: LeadRow[];
  selected: ReadonlyMap<string, string>;
  current?: string | null;
  canPick: boolean;
  compact: boolean;
  sortDirection: "asc" | "desc" | null;
  onSort?: (order: "asc" | "desc") => void;
  onOpen: (id: string) => void;
  onToggle: (row: LeadRow) => void;
  onToggleMany?: (rows: LeadRow[], on: boolean) => void;
  onToggleAll?: (on: boolean) => void;
  actions?: RowActions;
  stageWord?: (row: LeadRow) => string | undefined;
  stageTone?: (row: LeadRow) => string | undefined;
  boxRef: RefObject<HTMLDivElement | null>;
};

export function CalmLeadsGrid({
  rows,
  selected,
  current,
  canPick,
  compact,
  sortDirection,
  onSort,
  onOpen,
  onToggle,
  onToggleMany,
  onToggleAll,
  actions,
  stageWord,
  stageTone,
  boxRef,
}: Props) {
  const anchor = useRef<string | null>(null);
  const ticked = rows.filter((row) => selected.has(row.lead_id)).length;
  const allTicked = rows.length > 0 && ticked === rows.length;
  const byId = (id: string) => rows.find((row) => row.lead_id === id);
  const now = new Date();
  const call = (id: string) => {
    const row = byId(id);
    if (row?.phone_last4 || row?.phone) actions?.onCall?.(row);
  };
  const tick = (row: LeadRow, shift = false) => {
    const from = rows.findIndex((item) => item.lead_id === anchor.current);
    anchor.current = row.lead_id;
    if (shift && from >= 0 && onToggleMany) {
      const to = rows.indexOf(row);
      onToggleMany(
        rows.slice(Math.min(from, to), Math.max(from, to) + 1),
        !selected.has(row.lead_id),
      );
    } else {
      onToggle(row);
    }
  };
  useRowKeys(boxRef, {
    open: onOpen,
    call,
    log: (id) => {
      const row = byId(id);
      if (row) actions?.onLog?.(row);
    },
    tick: canPick
      ? (id) => {
          const row = byId(id);
          if (row) tick(row);
        }
      : undefined,
  });

  return (
    <div className={styles.grid} ref={boxRef}>
      <table
        className={styles.table}
        data-compact={compact || undefined}
        aria-label="Leads"
      >
        <thead>
          <tr>
            {canPick ? (
              <th scope="col" className={styles.check}>
                <input
                  type="checkbox"
                  aria-label="Select leads on this page"
                  checked={allTicked}
                  ref={(box) => {
                    if (box) box.indeterminate = ticked > 0 && !allTicked;
                  }}
                  onChange={() => onToggleAll?.(!allTicked)}
                />
              </th>
            ) : null}
            <th scope="col" className={styles.nameColumn}>
              Name · phone
            </th>
            <th
              scope="col"
              className={styles.arrivalColumn}
              aria-sort={
                sortDirection === "asc"
                  ? "ascending"
                  : sortDirection === "desc"
                    ? "descending"
                    : undefined
              }
            >
              {onSort ? (
                <button
                  type="button"
                  onClick={() =>
                    onSort(sortDirection === "desc" ? "asc" : "desc")
                  }
                >
                  Came in{" "}
                  <ChevronDown
                    size={12}
                    className={
                      sortDirection === "asc" ? styles.reverse : undefined
                    }
                    aria-hidden="true"
                  />
                </button>
              ) : (
                "Came in"
              )}
            </th>
            <th scope="col" className={styles.formColumn}>
              Form
            </th>
            <th scope="col" className={styles.ownerColumn}>
              Owner
            </th>
            <th scope="col" className={styles.stageColumn}>
              Stage
            </th>
            <th scope="col" className={styles.budgetColumn}>
              Budget
            </th>
            <th scope="col" className={styles.taskColumn}>
              Next task
            </th>
            <th scope="col" className={styles.actionsColumn}>
              <span className={styles.srOnly}>Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const name = displayName(row.name);
            const phone = row.phone
              ? displayPhone(row.phone)
              : maskedPhone(row.phone_last4);
            const stage = stageWord?.(row) ?? row.stage_label;
            const owner = row.owner_name ? displayName(row.owner_name) : null;
            const form = row.form_name ?? row.source_label;
            const task = row.next_action_note;
            return (
              <tr
                key={row.lead_id}
                data-row-key={row.lead_id}
                tabIndex={-1}
                data-current={current === row.lead_id || undefined}
                onClick={() => onOpen(row.lead_id)}
              >
                {canPick ? (
                  <td
                    className={styles.check}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      aria-label={`Select ${name}`}
                      checked={selected.has(row.lead_id)}
                      onChange={() => undefined}
                      onClick={(event) => {
                        event.stopPropagation();
                        tick(row, event.shiftKey);
                      }}
                    />
                  </td>
                ) : null}
                <th scope="row">
                  <button
                    type="button"
                    className={styles.person}
                    onClick={(event) => {
                      event.stopPropagation();
                      onOpen(row.lead_id);
                    }}
                    aria-current={current === row.lead_id || undefined}
                  >
                    <strong title={name}>{name}</strong>
                    {row.test_data ? (
                      <span className={styles.test}>Test</span>
                    ) : null}
                    {phone ? <small>{phone}</small> : null}
                  </button>
                </th>
                <td>
                  <Arrival row={row} now={now} />
                </td>
                <td>
                  <span className={styles.clip} title={form}>
                    {form}
                  </span>
                </td>
                <td>
                  <span className={styles.owner} title={owner ?? undefined}>
                    {owner ? (
                      <OwnerMark name={owner} photo={row.owner_photo_url} />
                    ) : (
                      <span className={styles.noOwner} aria-hidden="true" />
                    )}
                    <span className={styles.clip}>
                      {owner?.split(" ")[0] || "No person"}
                    </span>
                  </span>
                </td>
                <td>
                  <span className={styles.stage} title={stage}>
                    <i
                      aria-hidden="true"
                      data-new={row.stage === "new" || undefined}
                      style={
                        {
                          "--stage":
                            stageTone?.(row) ??
                            defaultStageTone({ kind: row.stage }),
                        } as CSSProperties
                      }
                    />
                    <span className={styles.clip}>{stage}</span>
                  </span>
                </td>
                <td className={styles.budgetColumn}>
                  {row.budget_label ?? (
                    <span className={styles.missing}>–</span>
                  )}
                </td>
                <td className={styles.taskColumn} title={task ?? undefined}>
                  {task ??
                    (row.next_action_at ? (
                      when(row.next_action_at, now)
                    ) : (
                      <span className={styles.missing}>–</span>
                    ))}
                  {task && row.next_action_at ? (
                    <small>{when(row.next_action_at, now)}</small>
                  ) : null}
                </td>
                <td className={styles.actionsColumn}>
                  {phone ? (
                    <span
                      className={styles.rowActions}
                      onClick={(event) => event.stopPropagation()}
                    >
                      {actions?.onCall ? (
                        <button
                          type="button"
                          aria-label={`Call ${name}`}
                          title={`Call ${name}`}
                          onClick={() => call(row.lead_id)}
                        >
                          <Phone size={14} aria-hidden="true" />
                        </button>
                      ) : null}
                      {actions?.onMessage ? (
                        <button
                          type="button"
                          aria-label={`WhatsApp ${name}`}
                          title={`WhatsApp ${name}`}
                          onClick={() => actions.onMessage?.(row)}
                        >
                          <MessageSquare size={14} aria-hidden="true" />
                        </button>
                      ) : null}
                    </span>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
