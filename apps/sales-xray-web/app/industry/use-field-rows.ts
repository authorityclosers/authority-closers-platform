"use client";
import { useEffect, useState } from "react";
import { workspaceGeneration } from "../workspace-change";
import { readFieldRows, useCatalog, type FieldRows } from "./pack-client";

export function useFieldRows(ids: readonly string[]) {
  const { catalog } = useCatalog();
  const generation = workspaceGeneration();
  const idsKey = ids.join(",");
  const [state, setState] = useState<{
    generation: number;
    ids: string;
    token: string;
    value: FieldRows | null;
    error: string | null;
  } | null>(null);
  useEffect(() => {
    if (!catalog?.fields.length || !idsKey) return;
    const controller = new AbortController();
    const token = catalog.token;
    readFieldRows(idsKey.split(","), controller.signal).then(
      (value) => {
        if (!controller.signal.aborted && generation === workspaceGeneration())
          setState({ generation, ids: idsKey, token, value, error: null });
      },
      (reason) => {
        if (!controller.signal.aborted && generation === workspaceGeneration())
          setState({
            generation,
            ids: idsKey,
            token,
            value: null,
            error:
              reason instanceof Error
                ? reason.message
                : "The lead fields could not be read.",
          });
      },
    );
    return () => controller.abort();
  }, [catalog?.fields.length, catalog?.token, generation, idsKey]);
  const current =
    state?.generation === generation &&
    state.ids === idsKey &&
    state.token === catalog?.token
      ? state
      : null;
  return {
    catalog,
    rows: current?.value?.values ?? {},
    error: current?.error ?? null,
  };
}
