"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button, Panel } from "../ui/kit";
import { commandId } from "../leads/leads-client";
import { workspaceGeneration } from "../workspace-change";
import {
  displayFieldValue,
  readLeadFields,
  useCatalog,
  valuesForApi,
  saveLeadFields,
  type DefinitionView,
  type FieldValue,
  type LeadFields,
} from "./pack-client";
import styles from "./pack-fields.module.css";

const shown = (value: FieldValue | undefined) =>
  value == null
    ? ""
    : Array.isArray(value)
      ? value.join(", ")
      : value === true
        ? "Yes"
        : value === false
          ? "No"
          : String(value);

const localDateTime = (value: FieldValue | undefined) => {
  if (typeof value !== "string" || !value) return "";
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Date(date.getTime() - date.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16)
    : "";
};

export function FieldInputs({
  fields,
  values,
  onChange,
  disabled = false,
}: {
  fields: readonly DefinitionView[];
  values: Record<string, FieldValue>;
  onChange: (key: string, value: FieldValue) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const groups = new Map<string, DefinitionView[]>();
  for (const item of fields) {
    const group = item.definition.group;
    groups.set(group, [...(groups.get(group) ?? []), item]);
  }
  return (
    <div className={styles.stack}>
      {[...groups].map(([group, items]) => (
        <fieldset className={styles.group} key={group} disabled={disabled}>
          <legend>{group}</legend>
          <div className={styles.grid}>
            {items.map(({ definition: f }) => {
              const inputId = id + f.key;
              const value = values[f.key];
              const props = {
                id: inputId,
                disabled,
                "aria-describedby": f.sensitive
                  ? inputId + "-sensitive"
                  : undefined,
              };
              const options = (
                <>
                  <option value="">Not set</option>
                  {f.options.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </>
              );
              return (
                <label className={styles.field} htmlFor={inputId} key={f.key}>
                  <span>{f.label}</span>
                  {f.type === "yes_no" ? (
                    <select
                      {...props}
                      value={
                        value === true ? "yes" : value === false ? "no" : ""
                      }
                      onChange={(e) =>
                        onChange(
                          f.key,
                          e.target.value === ""
                            ? null
                            : e.target.value === "yes",
                        )
                      }
                    >
                      <option value="">Not set</option>
                      <option value="yes">Yes</option>
                      <option value="no">No</option>
                    </select>
                  ) : f.type === "select" || f.type === "select_dynamic" ? (
                    <select
                      {...props}
                      value={shown(value)}
                      onChange={(e) => onChange(f.key, e.target.value || null)}
                    >
                      {options}
                    </select>
                  ) : f.type === "multi_select" ? (
                    <select
                      {...props}
                      multiple
                      value={Array.isArray(value) ? [...value] : []}
                      onChange={(e) =>
                        onChange(
                          f.key,
                          [...e.target.selectedOptions].map((o) => o.value),
                        )
                      }
                    >
                      {f.options.map((o) => (
                        <option key={o} value={o}>
                          {o}
                        </option>
                      ))}
                    </select>
                  ) : f.type === "link_project" ? (
                    <input
                      {...props}
                      disabled
                      value={shown(value)}
                      placeholder="Available after projects are set up"
                      readOnly
                    />
                  ) : (
                    <input
                      {...props}
                      type={
                        f.type === "date"
                          ? "date"
                          : f.type === "datetime"
                            ? "datetime-local"
                            : f.type === "phone"
                              ? "tel"
                              : "text"
                      }
                      inputMode={
                        ["number", "money_inr", "percent"].includes(f.type)
                          ? "decimal"
                          : undefined
                      }
                      value={
                        f.type === "datetime"
                          ? localDateTime(value)
                          : shown(value)
                      }
                      maxLength={2000}
                      placeholder={
                        f.type === "money_inr"
                          ? "80 lakh or 1.2 crore"
                          : f.type === "datetime"
                            ? "2026-12-04T18:30:00+05:30"
                            : f.type === "tags"
                              ? "Separate values with commas"
                              : undefined
                      }
                      onChange={(e) => {
                        const raw = e.target.value;
                        const date =
                          f.type === "datetime" && raw ? new Date(raw) : null;
                        onChange(
                          f.key,
                          date && Number.isFinite(date.getTime())
                            ? date.toISOString()
                            : raw || null,
                        );
                      }}
                    />
                  )}{" "}
                  {f.type === "datetime" ? (
                    <small>Shown in your device time zone.</small>
                  ) : null}
                  {f.sensitive ? (
                    <small id={inputId + "-sensitive"}>
                      Sensitive · kept out of exports and ad platforms
                    </small>
                  ) : null}
                </label>
              );
            })}
          </div>
        </fieldset>
      ))}
    </div>
  );
}

export function LeadPackFields({
  leadId,
  onChanged,
}: {
  leadId: string;
  onChanged: () => void;
}) {
  const { catalog } = useCatalog();
  const [loaded, setLoaded] = useState<{
    leadId: string;
    generation: number;
    view: LeadFields;
  } | null>(null);
  const view =
    loaded?.leadId === leadId && loaded.generation === workspaceGeneration()
      ? loaded.view
      : null;
  const [draft, setDraft] = useState<Record<string, FieldValue>>({});
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savingGeneration, setSavingGeneration] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const command = useRef(commandId());
  const [opened, setOpened] = useState<{
    generation: number;
    leadId: string;
    view: LeadFields;
  } | null>(null);
  const generation = workspaceGeneration();
  const saving = savingGeneration === generation;
  const isEditing =
    editing && opened?.generation === generation && opened.leadId === leadId;
  useEffect(() => {
    if (!catalog?.fields.length) return;
    const controller = new AbortController();
    let current = true;
    readLeadFields(leadId, controller.signal).then(
      (next) => {
        if (current && generation === workspaceGeneration()) {
          setLoaded({ leadId, generation, view: next });
          setError(null);
        }
      },
      (reason) => {
        if (current && generation === workspaceGeneration())
          setError(
            reason instanceof Error
              ? reason.message
              : "The lead fields could not be read.",
          );
      },
    );
    return () => {
      current = false;
      controller.abort();
    };
  }, [leadId, generation, catalog?.token, catalog?.fields.length, attempt]);
  if (!catalog?.fields.length) return null;
  if (!view || !view.fields.length)
    return error ? (
      <Panel title="Lead fields">
        <p role="alert">
          {error}{" "}
          <Button onClick={() => setAttempt((v) => v + 1)}>Retry</Button>
        </p>
      </Panel>
    ) : null;
  const save = async () => {
    if (saving || !isEditing || generation !== workspaceGeneration()) return;
    setSavingGeneration(generation);
    setError(null);
    try {
      const opening = opened!.view;
      const next = await saveLeadFields(
        leadId,
        opening,
        valuesForApi(opening.fields, draft),
        command.current,
      );
      if (generation !== workspaceGeneration()) return;
      setLoaded({ leadId, generation, view: next });
      setEditing(false);
      onChanged();
    } catch (reason) {
      if (generation === workspaceGeneration())
        setError(
          reason instanceof Error
            ? reason.message
            : "The fields could not be saved.",
        );
    } finally {
      if (generation === workspaceGeneration()) setSavingGeneration(null);
    }
  };
  return (
    <Panel title="Lead fields">
      <div className={styles.stack}>
        {isEditing ? (
          <FieldInputs
            fields={opened!.view.fields}
            values={draft}
            disabled={saving}
            onChange={(key, value) => setDraft((v) => ({ ...v, [key]: value }))}
          />
        ) : (
          <dl className={styles.values}>
            {view.fields.map(({ definition: f }) => (
              <div key={f.key}>
                <dt>
                  {f.label}
                  {f.sensitive ? " · Sensitive" : ""}
                </dt>
                <dd>{displayFieldValue(f, view.values[f.key]) || "Not set"}</dd>
              </div>
            ))}
          </dl>
        )}
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        {view.can_edit ? (
          <div className={styles.actions}>
            {isEditing ? (
              <>
                <Button onClick={() => void save()} disabled={saving}>
                  {saving ? "Saving…" : "Save fields"}
                </Button>
                <Button onClick={() => setEditing(false)} disabled={saving}>
                  Cancel
                </Button>
              </>
            ) : (
              <Button
                onClick={() => {
                  command.current = commandId();
                  setOpened({ generation, leadId, view });
                  setDraft({ ...view.values });
                  setEditing(true);
                }}
              >
                Edit fields
              </Button>
            )}
          </div>
        ) : null}
      </div>
    </Panel>
  );
}
