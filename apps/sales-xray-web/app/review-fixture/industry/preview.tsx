"use client";

/** Development-only real components. The evidence runner intercepts every API call. */
import { useEffect, useState } from "react";
import { BusinessSettings } from "../../industry/business-settings";
import { FieldSettings } from "../../industry/field-settings";
import { LeadPackFields } from "../../industry/pack-fields";
import { SourceFields } from "../../industry/source-fields";
import { FieldFilter } from "../../industry/field-filter";
import { AddLeadDialog } from "../../leads/capture-dialogs";
import { LeadsTable } from "../../leads/leads-table";
import type { LeadRow, ListMore } from "../../leads/leads-client";
import { Button } from "../../ui/kit";
import styles from "./preview.module.css";

const LEAD: LeadRow = {
  lead_id: "00000000-0000-4000-8000-000000000011",
  revision: 1,
  name: "Fictional enquiry",
  company: null,
  city: "Pune",
  language: "English",
  interest: null,
  phone_last4: "0011",
  stage: "new",
  stage_label: "New",
  source: "webhook",
  source_label: "Fictional form",
  owner_person_id: null,
  owner_name: null,
  why: "New lead",
  why_kind: "new",
  next_action_at: null,
  created_at: "2026-12-04T12:00:00Z",
  attempts: 0,
  calls: 0,
  last_result: null,
  last_result_label: null,
  test_data: true,
};

export function IndustryPreview() {
  const [ready, setReady] = useState(false);
  const [add, setAdd] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const [filter, setFilter] = useState<ListMore>({});
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    document.documentElement.dataset.theme =
      params.get("theme") === "dark" ? "dark" : "light";
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <main className={styles.page}>
      <h1>Fictional industry workspace</h1>
      {ready ? (
        <>
          <BusinessSettings settings />
          <FieldSettings />
          <SourceFields />
          <section aria-label="Lead actions">
            <Button onClick={() => setAdd(true)}>Add a lead</Button>
            {added ? <p role="status">Added: {added}</p> : null}
          </section>
          <LeadPackFields leadId={LEAD.lead_id} onChanged={() => undefined} />
          <FieldFilter
            current={filter}
            onChange={(next) => setFilter((old) => ({ ...old, ...next }))}
          />
          <LeadsTable rows={[LEAD]} onOpen={() => undefined} showOwner />
          {add ? (
            <AddLeadDialog
              open
              canManage
              onClose={() => setAdd(false)}
              onAdded={(id) => {
                setAdded(id);
                setAdd(false);
              }}
            />
          ) : null}
        </>
      ) : null}
    </main>
  );
}
