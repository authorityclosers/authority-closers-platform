"use client";

/**
 * Settings → AI apps, part two (owner order, 25 Oct 2026; docs/product/ai-writes.md):
 * the notes and tasks AI apps and API keys added to leads in the last 30 days, each
 * with Undo for 7 days, and for owners and admins the workspace's switch that pauses
 * every change from apps. Shown only in an organisation, where leads live.
 */
import {
  ClipboardList,
  History,
  PencilLine,
  StickyNote,
  UserRoundPen,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { notify } from "../notice-center";
import { OnOff } from "../organisation/setup/on-off";
import { useDesk } from "../ui/desk";
import { DidntLoad, useLoadDeadline } from "../ui/didnt-load";
import { Badge, Button, List, Panel, Row, SkeletonRow } from "../ui/kit";
import {
  changeWords,
  dayWords,
  readAiWrites,
  readAppChanges,
  saveAiWrites,
  undoAppChange,
  type AiWritesSwitch,
  type AppChange,
} from "./ai-apps-client";
import { PhoneFold, PhoneLine, PhoneLink, PhoneRows } from "./phone-rows";
import styles from "./ai-apps.module.css";

/** A row's picture on a computer, the same tile as the cards above it. */
function Tile({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span className={styles.planTile} aria-hidden="true">
      <Icon size={18} />
    </span>
  );
}

export function AppChangesPanel() {
  const [changes, setChanges] = useState<AppChange[] | null | "none">(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const desk = useDesk();
  useEffect(() => {
    const control = new AbortController();
    readAppChanges(control.signal).then(
      (next) => {
        setChanges(next ?? "none");
        setFailed(false);
      },
      () => {
        if (!control.signal.aborted) setFailed(true);
      },
    );
    return () => control.abort();
  }, [attempt]);
  const load = () => {
    setFailed(false);
    setAttempt((n) => n + 1);
  };
  const late = useLoadDeadline(changes === null && !failed, undefined, attempt);

  if (changes === "none") return null;
  if (changes === null && (failed || late))
    return (
      <DidntLoad
        what="Changes from AI apps"
        note="Nothing is lost."
        onRetry={load}
      />
    );
  const undo = (change: AppChange) => {
    setBusy(change.id);
    undoAppChange(change.id).then(
      () => {
        setBusy(null);
        notify({
          id: "ai-changes",
          tone: "success",
          title: "Undone",
          message:
            change.action === "task"
              ? "The task is cancelled. The lead’s history keeps it."
              : "The note no longer shows. The lead’s history keeps it.",
        });
        load();
      },
      (reason: unknown) => {
        setBusy(null);
        notify({
          id: "ai-changes",
          tone: "error",
          title: "Not undone",
          message:
            reason instanceof Error && reason.message
              ? reason.message
              : "Try again in a moment.",
        });
      },
    );
  };
  if (!desk) {
    if (changes === null) return null;
    if (changes.length === 0)
      return (
        <PhoneRows name="Changes from AI apps">
          <PhoneLink
            icon={History}
            tone="me"
            title="Changes in 30 days"
            value="None"
          />
        </PhoneRows>
      );
    return (
      <PhoneRows label="Changes in 30 days">
        {changes.map((change) => (
          <PhoneFold
            key={change.id}
            icon={change.action === "task" ? ClipboardList : StickyNote}
            tone="me"
            title={change.leadName ?? "A deleted lead"}
            sub={`${changeWords(change.action)} · ${change.via} · ${dayWords(change.at)}`}
            value={change.status === "undone" ? "Undone" : null}
            control={
              change.status !== "undone" && change.canUndo ? (
                <button
                  data-sx-feature="settings_ai_changes_undo"
                  type="button"
                  className={styles.rowUndo}
                  disabled={busy === change.id}
                  onClick={() => undo(change)}
                >
                  {busy === change.id ? "Undoing…" : "Undo"}
                </button>
              ) : null
            }
          />
        ))}
      </PhoneRows>
    );
  }
  return (
    <Panel
      title="Changes from AI apps"
      sub={
        Array.isArray(changes) && changes.length
          ? `${changes.length}`
          : undefined
      }
    >
      {changes === null ? (
        <div className={styles.outline} aria-busy="true">
          <SkeletonRow />
          <SkeletonRow />
        </div>
      ) : changes.length === 0 ? (
        <p className={styles.planNote}>
          No changes yet. Notes and tasks an AI app adds show here for 30 days,
          with Undo for 7.
        </p>
      ) : (
        <List label="Changes from AI apps">
          {changes.map((change) => (
            <Row
              key={change.id}
              title={`${changeWords(change.action)} · ${change.leadName ?? "A deleted lead"}`}
              meta={[`via ${change.via}`, dayWords(change.at)]}
              end={
                change.status === "undone" ? (
                  <Badge>Undone</Badge>
                ) : change.canUndo ? (
                  <Button
                    data-sx-feature="settings_ai_changes_undo"
                    variant="secondary"
                    disabled={busy === change.id}
                    onClick={() => undo(change)}
                  >
                    {busy === change.id ? "Undoing…" : "Undo"}
                  </Button>
                ) : null
              }
            />
          ))}
        </List>
      )}
    </Panel>
  );
}

/** Owners and admins: pause every change from apps, or one kind. */
export function AiWritesPanel() {
  const [current, setCurrent] = useState<AiWritesSwitch | null>(null);
  const [busy, setBusy] = useState(false);
  const desk = useDesk();
  useEffect(() => {
    const control = new AbortController();
    readAiWrites(control.signal).then(setCurrent, () => undefined);
    return () => control.abort();
  }, []);
  if (!current || !current.canChange) return null;
  const save = (next: AiWritesSwitch) => {
    setBusy(true);
    saveAiWrites(next).then(
      (saved) => {
        setCurrent(saved);
        setBusy(false);
      },
      () => {
        setBusy(false);
        notify({
          id: "ai-writes",
          tone: "error",
          title: "Not saved",
          message: "Someone may have changed this. Open the page again.",
        });
      },
    );
  };
  if (!desk)
    return (
      <PhoneRows name="AI apps in this workspace">
        <PhoneFold
          icon={PencilLine}
          tone="leads"
          title="Apps can add to leads"
          control={
            <OnOff
              feature="settings_ai_changes_allow"
              label="Let AI apps and API keys add to leads"
              on={!current.paused}
              disabled={busy}
              onChange={(on) => save({ ...current, paused: !on })}
            />
          }
          open={!current.paused}
        >
          <PhoneLine title="Notes">
            <OnOff
              feature="settings_ai_changes_notes"
              label="Notes"
              on={current.note}
              disabled={busy}
              onChange={(on) => save({ ...current, note: on })}
            />
          </PhoneLine>
          <PhoneLine title="Tasks and reminders">
            <OnOff
              feature="settings_ai_changes_tasks"
              label="Tasks and reminders"
              on={current.task}
              disabled={busy}
              onChange={(on) => save({ ...current, task: on })}
            />
          </PhoneLine>
          <PhoneLine
            title={
              <>
                Lead details
                <small className={styles.lineSub}>
                  Never the phone number or email
                </small>
              </>
            }
          >
            <OnOff
              feature="settings_ai_changes_lead_details"
              label="Lead details"
              on={current.update}
              disabled={busy}
              onChange={(on) => save({ ...current, update: on })}
            />
          </PhoneLine>
        </PhoneFold>
      </PhoneRows>
    );
  const allow = !current.paused;
  return (
    <Panel title="AI apps in this workspace">
      <List>
        <Row
          icon={<Tile icon={PencilLine} />}
          title="Let AI apps and API keys add to leads"
          meta={["Off pauses every change at once. Reading still works."]}
          end={
            <OnOff
              feature="settings_ai_changes_allow"
              label="Let AI apps and API keys add to leads"
              on={allow}
              disabled={busy}
              onChange={(on) => save({ ...current, paused: !on })}
            />
          }
        />
        {allow ? (
          <>
            <Row
              icon={<Tile icon={StickyNote} />}
              title="Notes"
              end={
                <OnOff
                  feature="settings_ai_changes_notes"
                  label="Notes"
                  on={current.note}
                  disabled={busy}
                  onChange={(on) => save({ ...current, note: on })}
                />
              }
            />
            <Row
              icon={<Tile icon={ClipboardList} />}
              title="Tasks and reminders"
              end={
                <OnOff
                  feature="settings_ai_changes_tasks"
                  label="Tasks and reminders"
                  on={current.task}
                  disabled={busy}
                  onChange={(on) => save({ ...current, task: on })}
                />
              }
            />
            <Row
              icon={<Tile icon={UserRoundPen} />}
              title="Lead details"
              meta={[
                "Name, company, city, interest and language. Never the phone number or email.",
              ]}
              end={
                <OnOff
                  feature="settings_ai_changes_lead_details"
                  label="Lead details"
                  on={current.update}
                  disabled={busy}
                  onChange={(on) => save({ ...current, update: on })}
                />
              }
            />
          </>
        ) : null}
      </List>
    </Panel>
  );
}
