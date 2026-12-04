"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/kit";
import { onWorkspaceChange, workspaceGeneration } from "../workspace-change";
import { deskJson } from "../leads/leads-client";
import type { Catalog } from "./pack-client";
import styles from "./pack-fields.module.css";

/** Export this visible page through the server's role/sensitive projection. */
export function FieldExport({
  ids,
  catalog,
}: {
  ids: readonly string[];
  catalog: Catalog | null;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    const stop = onWorkspaceChange(() => {
      request.current?.abort();
      setBusy(false);
      setError(null);
    });
    return () => {
      stop();
      request.current?.abort();
    };
  }, []);
  if (
    !catalog?.fields.some((field) => !field.definition.sensitive) ||
    !ids.length
  )
    return null;
  const download = async () => {
    if (busy) return;
    const generation = workspaceGeneration();
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      // The CSV response stays in memory; the server excludes hidden/sensitive fields.
      const response = await fetch("/v1/lead-desk/lead-fields/export", {
        ...deskJson("POST", { lead_ids: ids }),
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: controller.signal,
      });
      if (!response.ok) {
        let message = "The fields could not be exported. Try again.";
        try {
          const body = await response.json();
          if (typeof body.detail === "string") message = body.detail;
          else if (typeof body.message === "string") message = body.message;
        } catch {}
        throw new Error(message);
      }
      const data = await response.blob();
      if (controller.signal.aborted || generation !== workspaceGeneration())
        return;
      const url = URL.createObjectURL(data);
      const link = document.createElement("a");
      link.href = url;
      link.download = "lead-fields.csv";
      link.click();
      URL.revokeObjectURL(url);
    } catch (reason) {
      if (!controller.signal.aborted && generation === workspaceGeneration())
        setError(
          reason instanceof Error
            ? reason.message
            : "The fields could not be exported.",
        );
    } finally {
      if (generation === workspaceGeneration()) setBusy(false);
    }
  };
  return (
    <span>
      <Button
        disabled={busy || ids.length > 200}
        onClick={() => void download()}
      >
        {busy ? "Exporting…" : "Export page fields"}
      </Button>
      {error ? (
        <span role="alert" className={styles.error}>
          {error}
        </span>
      ) : null}
    </span>
  );
}
