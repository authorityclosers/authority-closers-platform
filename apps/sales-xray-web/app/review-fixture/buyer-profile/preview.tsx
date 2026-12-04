"use client";

/** Local fictional evidence; the browser proof intercepts every API request. */
import { useEffect, useState } from "react";
import { BuyerProfileCard } from "../../leads/buyer-profile-card";
import { AddLeadDialog } from "../../leads/capture-dialogs";
import { LeadLine } from "../../leads/desk-view";
import { LeadsTable } from "../../leads/leads-table";
import type { LeadRow } from "../../leads/leads-client";
import { Button, PageHeader } from "../../ui/kit";
import styles from "./preview.module.css";

export function BuyerPreview() {
  const [revision, setRevision] = useState(4);
  const [adding, setAdding] = useState(false);
  const [created, setCreated] = useState(false);
  const lead: LeadRow = {
    lead_id: "00000000-0000-4000-8000-000000000001",
    revision,
    name: "Fictional buyer",
    company: null,
    city: "Fictional Pune",
    language: null,
    interest: null,
    phone_last4: "0001",
    stage: "new",
    stage_label: "New enquiry",
    source: "manual",
    source_label: "Added by hand",
    owner_person_id: null,
    owner_name: "Fictional seller",
    why: "Call booked",
    why_kind: "new",
    next_action_at: null,
    created_at: "2026-12-04T01:00:00Z",
    calls: 0,
    attempts: 0,
    last_result: null,
    last_result_label: null,
    test_data: true,
    buyer_profile: {
      bhk_preferences: ["2_bhk"],
      budget_min: 8000000,
      budget_max: 10000000,
      purchase_timeline: "60_90_days",
      preferred_location: "Fictional Baner",
    },
  };
  useEffect(() => {
    document.documentElement.dataset.theme =
      new URLSearchParams(window.location.search).get("theme") === "dark"
        ? "dark"
        : "light";
  }, []);
  return (
    <main className={styles.page}>
      <PageHeader title="Fictional buyer" context={["Buyer profile preview"]} />
      <Button onClick={() => setAdding(true)}>Add fictional lead</Button>
      {created ? <p role="status">Fictional lead created.</p> : null}
      <section aria-label="Phone list preview" className={styles.phone}>
        <ul>
          <LeadLine row={lead} compact onOpen={() => {}} />
        </ul>
      </section>
      <section aria-label="Desktop list preview" className={styles.desktop}>
        <LeadsTable rows={[lead]} showOwner={false} onOpen={() => {}} />
      </section>
      {adding ? (
        <AddLeadDialog
          open
          canManage={false}
          onClose={() => setAdding(false)}
          onAdded={() => {
            setCreated(true);
            setAdding(false);
          }}
        />
      ) : null}
      <BuyerProfileCard
        leadId="00000000-0000-4000-8000-000000000001"
        revision={revision}
        onChanged={() => setRevision((old) => old + 1)}
      />
    </main>
  );
}
