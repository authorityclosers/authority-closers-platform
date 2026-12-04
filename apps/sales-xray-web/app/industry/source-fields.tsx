"use client";
import { useEffect, useRef, useState } from "react";
import { Button, Panel } from "../ui/kit";
import { commandId, deskJson, deskRequest } from "../leads/leads-client";
import { workspaceGeneration } from "../workspace-change";
import { useCatalog } from "./pack-client";
import styles from "./pack-fields.module.css";
type SourceMap = {
  tenant_id: string;
  source_id: string;
  token: string;
  mapping: Record<string, string>;
};
export function SourceFields() {
  const { catalog } = useCatalog();
  const generation = workspaceGeneration();
  const [open, setOpen] = useState(false);
  const [sources, setSources] = useState<{
    generation: number;
    rows: readonly {
      source_id: string;
      label: string;
      kind: string;
      active: boolean;
    }[];
  } | null>(null);
  const [source, setSource] = useState("");
  const [loaded, setLoaded] = useState<{
    generation: number;
    view: SourceMap;
    draft: Record<string, string>;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savingGeneration, setSavingGeneration] = useState<number | null>(null);
  const command = useRef(commandId());
  const saving = savingGeneration === generation;
  useEffect(() => {
    if (!open || !catalog?.workspace.can_manage) return;
    const c = new AbortController();
    deskRequest<{
      sources: readonly {
        source_id: string;
        label: string;
        kind: string;
        active: boolean;
      }[];
    }>("/field-mapping-sources", { signal: c.signal }).then(
      (v) => {
        if (!c.signal.aborted && generation === workspaceGeneration())
          setSources({ generation, rows: v.sources });
      },
      (reason) => {
        if (!c.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "Sources could not be read.",
          );
      },
    );
    return () => c.abort();
  }, [open, catalog?.workspace.can_manage, generation]);
  useEffect(() => {
    if (!source || !open) return;
    const c = new AbortController();
    deskRequest<SourceMap>(`/sources/${encodeURIComponent(source)}/fields`, {
      signal: c.signal,
    }).then(
      (v) => {
        if (!c.signal.aborted && generation === workspaceGeneration()) {
          setLoaded({ generation, view: v, draft: { ...v.mapping } });
          setError(null);
          command.current = commandId();
        }
      },
      (reason) => {
        if (!c.signal.aborted && generation === workspaceGeneration())
          setError(
            reason instanceof Error
              ? reason.message
              : "The field mapping could not be read.",
          );
      },
    );
    return () => c.abort();
  }, [source, open, generation]);
  if (!catalog?.workspace.can_manage || !catalog.fields.length) return null;
  const current =
    loaded?.generation === generation && loaded.view.source_id === source
      ? loaded
      : null;
  const save = async () => {
    if (!current || saving || generation !== workspaceGeneration()) return;
    setSavingGeneration(generation);
    setError(null);
    try {
      const mapping = Object.fromEntries(
        Object.entries(current.draft)
          .map(([k, v]) => [k, v.trim()])
          .filter(([, v]) => v),
      );
      const view = await deskRequest<SourceMap>(
        `/sources/${encodeURIComponent(source)}/fields`,
        deskJson("PUT", {
          tenant_id: current.view.tenant_id,
          command_id: command.current,
          expected_token: current.view.token,
          mapping,
        }),
      );
      if (generation !== workspaceGeneration()) return;
      setLoaded({ generation, view, draft: { ...view.mapping } });
      command.current = commandId();
    } catch (reason) {
      if (generation === workspaceGeneration())
        setError(
          reason instanceof Error
            ? reason.message
            : "The mapping could not be saved.",
        );
    } finally {
      if (generation === workspaceGeneration()) setSavingGeneration(null);
    }
  };
  return (
    <Panel title="Form answers and lead fields">
      <div className={styles.stack}>
        {!open ? (
          <Button onClick={() => setOpen(true)}>Map form answers</Button>
        ) : (
          <>
            <p className={styles.hint}>
              Choose where an answer goes. Mapped values use your lead fields
              and their privacy settings.
            </p>
            <label className={styles.field}>
              Lead source
              <select
                value={source}
                disabled={saving}
                onChange={(e) => setSource(e.target.value)}
              >
                <option value="">Choose a source</option>
                {(sources?.generation === generation ? sources.rows : []).map(
                  (s) => (
                    <option key={s.source_id} value={s.source_id}>
                      {s.label}
                      {s.active ? "" : " (off)"}
                    </option>
                  ),
                )}
              </select>
            </label>
            {current ? (
              <>
                {catalog.fields.map(({ definition: f }) => (
                  <label className={styles.field} key={f.key}>
                    {f.label}
                    {f.sensitive ? " · Sensitive" : ""}
                    <input
                      value={current.draft[f.key] ?? ""}
                      maxLength={120}
                      disabled={saving}
                      placeholder="Answer name in the source"
                      onChange={(e) =>
                        setLoaded((old) =>
                          old
                            ? {
                                ...old,
                                draft: {
                                  ...old.draft,
                                  [f.key]: e.target.value,
                                },
                              }
                            : null,
                        )
                      }
                    />
                  </label>
                ))}
                <Button onClick={() => void save()} disabled={saving}>
                  {saving ? "Saving…" : "Save field mapping"}
                </Button>
              </>
            ) : null}
            <Button disabled={saving} onClick={() => setOpen(false)}>
              Close
            </Button>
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
