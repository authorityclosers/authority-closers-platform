"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button, Panel } from "../ui/kit";
import { commandId } from "../leads/leads-client";
import { workspaceGeneration } from "../workspace-change";
import {
  displayFieldValue,
  formatTagInput,
  localDateTime,
  dateTimeValue,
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
      ? formatTagInput(value)
      : value === true
        ? "Yes"
        : value === false
          ? "No"
          : String(value);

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
                        onChange(
                          f.key,
                          f.type === "datetime"
                            ? dateTimeValue(raw)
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
  const { catalog, reload } = useCatalog();
  const generation = workspaceGeneration();
  const token = catalog?.token ?? "";
  const [loaded, setLoaded] = useState<{
    leadId: string;
    generation: number;
    view: LeadFields;
  } | null>(null);
  const view =
    loaded?.leadId === leadId &&
    loaded.generation === generation &&
    loaded.view.catalog_token === token
      ? loaded.view
      : null;
  const [draft, setDraft] = useState<Record<string, FieldValue>>({});
  const [editing, setEditing] = useState(false);
  const [failure, setFailure] = useState<{
    leadId: string;
    generation: number;
    token: string;
    message: string;
  } | null>(null);
  const [pending, setPending] = useState<{
    leadId: string;
    generation: number;
    token: string;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const command = useRef(commandId());
  const [opened, setOpened] = useState<{
    generation: number;
    leadId: string;
    view: LeadFields;
    fieldsKey: string;
  } | null>(null);
  const current = useRef<{
    leadId: string;
    generation: number;
    token: string;
  } | null>(null);
  useEffect(() => {
    const identity = { leadId, generation, token };
    current.current = identity;
    return () => {
      if (current.current === identity) current.current = null;
    };
  }, [leadId, generation, token]);
  const saving =
    pending?.leadId === leadId &&
    pending.generation === generation &&
    pending.token === token;
  const error =
    failure?.leadId === leadId &&
    failure.generation === generation &&
    failure.token === token
      ? failure.message
      : null;
  const fieldsKey =
    catalog?.fields
      .map((field) => field.definition.key)
      .sort()
      .join(",") ?? "";
  const isEditing =
    Boolean(view?.can_edit) &&
    editing &&
    opened?.generation === generation &&
    opened.leadId === leadId &&
    opened.fieldsKey === fieldsKey;
  useEffect(() => {
    if (!catalog?.fields.length) return;
    const controller = new AbortController();
    let live = true;
    readLeadFields(leadId, controller.signal).then(
      (next) => {
        if (live && generation === workspaceGeneration()) {
          setLoaded({ leadId, generation, view: next });
          setFailure(null);
        }
      },
      (reason) => {
        if (live && generation === workspaceGeneration())
          setFailure({
            leadId,
            generation,
            token,
            message:
              reason instanceof Error
                ? reason.message
                : "The lead fields could not be read.",
          });
      },
    );
    return () => {
      live = false;
      controller.abort();
    };
  }, [leadId, generation, token, catalog?.fields.length, attempt]);
  if (!catalog?.fields.length) return null;
  if (!view || !view.fields.length) {
    const changed =
      loaded?.leadId === leadId &&
      loaded.generation === generation &&
      loaded.view.catalog_token !== token;
    return error || changed ? (
      <Panel title="Lead fields">
        <p role={error ? "alert" : "status"}>
          {error ??
            "The workspace fields changed. Refresh to see the current fields."}
        </p>
        <Button
          onClick={() => {
            reload();
            setAttempt((value) => value + 1);
          }}
        >
          {changed ? "Refresh fields" : "Retry"}
        </Button>
      </Panel>
    ) : null;
  }
  const save = async () => {
    if (saving || !isEditing || generation !== workspaceGeneration()) return;
    const requestId = command.current;
    const stillHere = () =>
      current.current?.leadId === leadId &&
      current.current.generation === generation &&
      current.current.token === token &&
      command.current === requestId;
    setPending({ leadId, generation, token });
    setFailure(null);
    try {
      const opening = opened!.view;
      const next = await saveLeadFields(
        leadId,
        opening,
        valuesForApi(opening.fields, draft),
        requestId,
      );
      if (!stillHere()) return;
      setLoaded({ leadId, generation, view: next });
      setEditing(false);
      onChanged();
    } catch (reason) {
      if (stillHere())
        setFailure({
          leadId,
          generation,
          token,
          message:
            reason instanceof Error
              ? reason.message
              : "The fields could not be saved.",
        });
    } finally {
      if (stillHere()) setPending(null);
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
            onChange={(key, value) =>
              setDraft((values) => ({ ...values, [key]: value }))
            }
          />
        ) : (
          <dl className={styles.values}>
            {view.fields.map(({ definition: field }) => (
              <div key={field.key}>
                <dt>
                  {field.label}
                  {field.sensitive ? " · Sensitive" : ""}
                </dt>
                <dd>
                  {displayFieldValue(field, view.values[field.key]) ||
                    "Not set"}
                </dd>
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
                  setOpened({ generation, leadId, view, fieldsKey });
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
