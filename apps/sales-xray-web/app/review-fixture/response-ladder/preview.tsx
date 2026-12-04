"use client";

/** Fictional, browser-only evidence. No API writes leave this fixture. */
import { useEffect, useState } from "react";
import { WorkQueue } from "../../dashboard/work-queue";
import { LeadCard } from "../../leads/lead-sheet";
import { LeadSignals, ReEnquiry } from "../../leads/lead-signals";
import { ResponseLadderPanel } from "../../leads/response-ladder";
import type {
  LeadRow,
  ResponseLadder,
  WorkQueue as Queue,
} from "../../leads/leads-client";
import styles from "./preview.module.css";

export function ResponsePreview() {
  const [header, setHeader] = useState(false);
  const [lead, setLead] = useState<LeadRow | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const state = params.get("state");
    document.documentElement.dataset.theme =
      params.get("theme") === "dark" ? "dark" : "light";
    const now = new Date().toISOString();
    const item = {
      lead_id: "00000000-0000-4000-8000-000000000011",
      revision: 1,
      name: "Fictional buyer",
      source_label: "Website form",
      latest_source: "Facebook form",
      re_enquiry_count: 1,
      calls: 2,
      connected_calls: 0,
      source: "webhook",
      stage: "new",
      stage_label: "New",
      company: null,
      city: null,
      language: null,
      interest: null,
      phone_last4: "0011",
      owner_person_id: null,
      owner_name: null,
      why: "New lead",
      why_kind: "new",
      next_action_at: null,
      created_at: now,
      last_result: null,
      last_result_label: null,
      test_data: true,
      sla: {
        started_at: now,
        elapsed_minutes: state === "late" ? 7 : 2,
        target_minutes: 5,
        computed_at: now,
        paused: state === "paused",
      },
    } as LeadRow;
    let settings: ResponseLadder = {
      on: true,
      working_hours_only: true,
      agent_minutes: 5,
      manager_minutes: 10,
      final_minutes: 15,
      mode: "pool",
      agents: ["00000000-0000-4000-8000-000000000012"],
      strategy: "fewest_open",
    };
    const queue: Queue = {
      fresh: state === "empty" ? [] : [item],
      stale: [],
      hot: state === "empty" ? [] : [item],
      due: [],
      overdue: [],
      upcoming: [],
      visits: [],
      counts: {
        fresh: state === "empty" ? 0 : 1,
        stale: 0,
        hot: state === "empty" ? 0 : 1,
        due: 0,
        overdue: 0,
        upcoming: 0,
        visits: 0,
      },
      generated_at: now,
    };
    const original = window.fetch;
    window.fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("/v1/lead-desk/response-ladder")) {
        if (state === "loading") return new Promise(() => {});
        if (init?.method === "PUT") settings = JSON.parse(String(init.body));
        return Response.json({
          settings,
          agents: [
            {
              person_id: "00000000-0000-4000-8000-000000000012",
              name: "Fictional agent",
              role: "member",
            },
          ],
        });
      }
      if (url.includes("/v1/lead-desk/work-queue")) {
        if (state === "loading") return new Promise(() => {});
        return Response.json(queue);
      }
      return original(input, init);
    };
    // Mount the real components on the next frame, after the browser fixture is installed.
    const frame = window.requestAnimationFrame(() => {
      setLead(item);
      setHeader(params.get("view") === "lead");
    });
    return () => {
      window.cancelAnimationFrame(frame);
      window.fetch = original;
    };
  }, []);
  if (!lead) return null;
  return (
    <main className={styles.page}>
      <h1>Response time</h1>
      {header ? (
        <LeadCard
          detail={{
            lead,
            phone: null,
            email: null,
            owner_reason: null,
            next_action_note: null,
            fields: [],
            source_fields: [],
            events: [],
            reps: [],
            can_edit: false,
            can_assign: false,
            moves: [],
            call_mode: "phone",
          }}
          me={null}
          onChanged={() => undefined}
          outcome={null}
        />
      ) : (
        <div className={styles.grid}>
          <ResponseLadderPanel />
          <div className={styles.side}>
            <WorkQueue />
            <section className={styles.row}>
              <strong>{lead.name}</strong>
              <LeadSignals lead={lead} />
            </section>
            <ReEnquiry lead={lead} />
          </div>
        </div>
      )}
    </main>
  );
}
