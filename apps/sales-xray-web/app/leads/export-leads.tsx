"use client";

import { useRef, useState } from "react";
import { notify } from "../notice-center";
import { Button } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import { exportLeads, type LeadFilter } from "./leads-client";
import styles from "./list-tools.module.css";

export function ExportLeadsSheet({
  open,
  onClose,
  filter,
}: {
  open: boolean;
  onClose: () => void;
  filter: LeadFilter;
}) {
  const [format, setFormat] = useState<"csv" | "xlsx">("csv");
  const [preset, setPreset] = useState<"reimport" | "details">("reimport");
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const download = async () => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      const file = await exportLeads(filter, format, preset);
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = `leads.${format}`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      onClose();
    } catch (error) {
      notify({
        id: "lead-export",
        tone: "error",
        title: "The export did not finish",
        message: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Export leads"
      description="Download the leads that match this list. Up to 2,000 per file."
      footer={
        <Button
          variant="primary"
          className={styles.primary}
          disabled={busy}
          onClick={() => void download()}
        >
          {busy ? "Preparing…" : "Download leads"}
        </Button>
      }
    >
      <div className={styles.form}>
        <label>
          File type
          <select
            value={format}
            onChange={(event) => setFormat(event.target.value as typeof format)}
          >
            <option value="csv">CSV</option>
            <option value="xlsx">Excel</option>
          </select>
        </label>
        <label>
          Fields
          <select
            value={preset}
            onChange={(event) => setPreset(event.target.value as typeof preset)}
          >
            <option value="reimport">Ready to import</option>
            <option value="details">Contact and work details</option>
          </select>
        </label>
        <p>
          Ready to import keeps names, numbers and contact details. Import it
          with “Skip known leads” to keep one lead per person.
        </p>
      </div>
    </Sheet>
  );
}
