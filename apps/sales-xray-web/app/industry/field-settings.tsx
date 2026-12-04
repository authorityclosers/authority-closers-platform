"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Panel } from "../ui/kit";
import { commandId, deskRequest } from "../leads/leads-client";
import { workspaceGeneration } from "../workspace-change";
import {
  saveDefinition,
  useCatalog,
  type Catalog,
  type DefinitionView,
  type FieldDefinition,
  type FieldType,
} from "./pack-client";
import styles from "./pack-fields.module.css";

const types: Record<FieldType, string> = {
  text: "Text",
  number: "Number",
  money_inr: "Money (₹, lakh / crore)",
  percent: "Percentage",
  select: "One choice",
  multi_select: "Several choices",
  tags: "Tags",
  date: "Date",
  datetime: "Date and time",
  yes_no: "Yes / No",
  phone: "Phone",
  link_project: "Project",
  select_dynamic: "Admin list",
};
const roles = [
  ["manager", "Sales managers"],
  ["member", "Sellers"],
  ["viewer", "Viewers"],
  ["finance", "Finance"],
];
const blank = (): FieldDefinition => ({
  key: "custom.",
  label: "",
  type: "text",
  group: "Details",
  options: [],
  subtypes: [],
  sensitive: false,
  visible_to: [],
  archived: false,
});

export function FieldSettings() {
  const { catalog, reload } = useCatalog();
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<{
    generation: number;
    fields: readonly DefinitionView[];
  } | null>(null);
  const [draft, setDraft] = useState<{
    generation: number;
    current: DefinitionView;
    value: FieldDefinition;
  } | null>(null);
  const [manualKey, setManualKey] = useState(false);
  const [options, setOptions] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [savingGeneration, setSavingGeneration] = useState<number | null>(null);
  const command = useRef<string | null>(null);
  const generation = workspaceGeneration();
  const saving = savingGeneration === generation;
  useEffect(() => {
    if (!open || !catalog?.workspace.can_manage) return;
    const controller = new AbortController();
    deskRequest<Catalog>("/field-definitions", {
      signal: controller.signal,
    }).then(
      (next) => {
        if (!controller.signal.aborted && generation === workspaceGeneration())
          setLoaded({ generation, fields: next.fields });
      },
      (reason) => {
        if (!controller.signal.aborted && generation === workspaceGeneration())
          setError(
            reason instanceof Error
              ? reason.message
              : "The fields could not be read.",
          );
      },
    );
    return () => controller.abort();
  }, [open, catalog?.workspace.can_manage, catalog?.token, generation]);
  if (!catalog?.workspace.can_manage || !catalog.workspace.choice.pack_id)
    return null;
  const fields = loaded?.generation === generation ? loaded.fields : [];
  const active = draft?.generation === generation ? draft : null;
  const begin = (current: DefinitionView) => {
    command.current = commandId();
    setManualKey(false);
    const value =
      current.definition.key === "custom."
        ? {
            ...current.definition,
            key: `custom.field_${command.current.replaceAll("-", "").slice(0, 12)}`,
          }
        : { ...current.definition };
    setDraft({ generation, current, value });
    setOptions(current.definition.options.join("\n"));
    setError(null);
  };
  const change = (patch: Partial<FieldDefinition>) =>
    setDraft((v) => {
      if (!v) return v;
      const slug = patch.label
        ?.normalize("NFKD")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 64);
      const key =
        slug &&
        !manualKey &&
        v.current.revision === 0 &&
        v.current.definition.key.startsWith("custom.")
          ? `custom.${/^[a-z]/.test(slug) ? slug : `field_${slug}`}`
          : v.value.key;
      return { ...v, value: { ...v.value, key, ...patch } };
    });
  const save = async () => {
    if (!active || saving || generation !== workspaceGeneration()) return;
    setSavingGeneration(generation);
    setError(null);
    try {
      const value = {
        ...active.value,
        options: ["select", "multi_select", "select_dynamic"].includes(
          active.value.type,
        )
          ? options
              .split("\n")
              .map((s) => s.trim())
              .filter(Boolean)
          : [],
      };
      await saveDefinition(
        active.current,
        value,
        catalog.workspace.tenant_id,
        command.current ?? commandId(),
      );
      if (generation !== workspaceGeneration()) return;
      setDraft(null);
      reload();
    } catch (reason) {
      if (generation === workspaceGeneration())
        setError(
          reason instanceof Error
            ? reason.message
            : "The field could not be saved.",
        );
    } finally {
      if (generation === workspaceGeneration()) setSavingGeneration(null);
    }
  };
  return (
    <Panel title="Lead fields">
      <div className={styles.stack}>
        {!open ? (
          <Button onClick={() => setOpen(true)}>Manage lead fields</Button>
        ) : (
          <>
            <p className={styles.hint}>
              Keep the fields your team uses, add your own, and choose who can
              see them. Owners and admins can always manage fields.
            </p>
            {!active ? (
              <>
                <div className={styles.actions}>
                  <Button
                    onClick={() => begin({ definition: blank(), revision: 0 })}
                  >
                    Add field
                  </Button>
                  <Button onClick={() => setOpen(false)}>Close</Button>
                </div>
                <dl className={styles.values}>
                  {fields.map((item) => (
                    <div key={item.definition.key}>
                      <dt>
                        {item.definition.group} · {types[item.definition.type]}
                        {item.definition.sensitive ? " · Sensitive" : ""}
                        {item.definition.archived ? " · Archived" : ""}
                      </dt>
                      <dd>
                        {item.definition.label}{" "}
                        <Button onClick={() => begin(item)}>
                          Edit {item.definition.label}
                        </Button>
                      </dd>
                    </div>
                  ))}
                </dl>
              </>
            ) : (
              <form
                className={styles.stack}
                onSubmit={(e) => {
                  e.preventDefault();
                  void save();
                }}
              >
                <div className={styles.grid}>
                  <label className={styles.field}>
                    Field name
                    <input
                      required
                      maxLength={120}
                      value={active.value.label}
                      disabled={saving}
                      onChange={(e) => change({ label: e.target.value })}
                    />
                  </label>
                  <details className={styles.field}>
                    <summary>API field key</summary>
                    <label className={styles.field}>
                      Field key
                      <input
                        required
                        pattern="custom\.[a-z][a-z0-9_]*"
                        value={active.value.key}
                        disabled={
                          saving ||
                          active.current.revision > 0 ||
                          !active.value.key.startsWith("custom.")
                        }
                        onChange={(e) => {
                          setManualKey(true);
                          change({ key: e.target.value });
                        }}
                      />
                    </label>
                  </details>
                  <label className={styles.field}>
                    Type
                    <select
                      value={active.value.type}
                      disabled={
                        saving ||
                        active.current.revision > 0 ||
                        !active.value.key.startsWith("custom.")
                      }
                      onChange={(e) =>
                        change({ type: e.target.value as FieldType })
                      }
                    >
                      {Object.entries(types).map(([key, label]) => (
                        <option key={key} value={key}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className={styles.field}>
                    Group
                    <input
                      required
                      maxLength={80}
                      value={active.value.group}
                      disabled={saving}
                      onChange={(e) => change({ group: e.target.value })}
                    />
                  </label>
                </div>
                {["select", "multi_select", "select_dynamic"].includes(
                  active.value.type,
                ) ? (
                  <label className={styles.field}>
                    Choices (one per line)
                    <textarea
                      rows={5}
                      maxLength={24000}
                      value={options}
                      disabled={saving}
                      onChange={(e) => setOptions(e.target.value)}
                    />
                  </label>
                ) : null}
                <label className={styles.check}>
                  <input
                    type="checkbox"
                    checked={active.value.sensitive}
                    disabled={saving || active.current.definition.sensitive}
                    onChange={(e) => change({ sensitive: e.target.checked })}
                  />
                  <span>
                    Sensitive · excluded from exports and ad platforms
                  </span>
                </label>
                <fieldset className={styles.group}>
                  <legend>Who can see this field?</legend>
                  <label className={styles.check}>
                    <input
                      type="checkbox"
                      checked={!active.value.visible_to.length}
                      disabled={saving}
                      onChange={(e) =>
                        change({
                          visible_to: e.target.checked
                            ? []
                            : ["owner", "admin"],
                        })
                      }
                    />
                    <span>Everyone in this workspace</span>
                  </label>
                  {active.value.visible_to.length
                    ? roles.map(([key, label]) => (
                        <label className={styles.check} key={key}>
                          <input
                            type="checkbox"
                            checked={active.value.visible_to.includes(key)}
                            disabled={saving}
                            onChange={(e) =>
                              change({
                                visible_to: e.target.checked
                                  ? [...active.value.visible_to, key]
                                  : active.value.visible_to.filter(
                                      (r) => r !== key,
                                    ),
                              })
                            }
                          />
                          <span>{label}</span>
                        </label>
                      ))
                    : null}
                </fieldset>
                <label className={styles.check}>
                  <input
                    type="checkbox"
                    checked={active.value.archived}
                    disabled={saving}
                    onChange={(e) => change({ archived: e.target.checked })}
                  />
                  <span>Archive this field · keep every saved value</span>
                </label>
                <div className={styles.actions}>
                  <Button type="submit" disabled={saving}>
                    {saving ? "Saving…" : "Save field"}
                  </Button>
                  <Button disabled={saving} onClick={() => setDraft(null)}>
                    Cancel
                  </Button>
                </div>
              </form>
            )}
          </>
        )}
        {error ? (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        ) : null}
      </div>
    </Panel>
  );
}
