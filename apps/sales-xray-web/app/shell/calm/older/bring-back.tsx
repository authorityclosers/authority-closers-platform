"use client";

import { RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";

import {
  LeadsError,
  readLead,
  readTeam,
  type LeadDetail,
  type LeadRow,
  type RepView,
} from "../../../leads/leads-client";
import { notify } from "../../../notice-center";
import { Button } from "../../../ui/kit";
import { Sheet } from "../../../ui/sheet";
import { bringBack, needsCaller, olderChanged, touchAge } from "./older-client";
import styles from "./older.module.css";

export function useBringBack(onChanged: () => void) {
  const [asking, setAsking] = useState<LeadRow[] | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(rows: LeadRow[], person?: string) {
    setBusy(true);
    let done = 0;
    let problem = "";
    for (const row of rows) {
      try {
        await bringBack(row, needsCaller(row) ? person : undefined);
        done += 1;
      } catch (reason) {
        problem = reason instanceof LeadsError ? reason.message : "Try again.";
      }
    }
    if (done) {
      notify({
        id: "older-bring-back",
        tone: "success",
        title: done === 1 ? "Lead brought back" : `${done} leads brought back`,
        message: "Follow-up set for today.",
        timeout: 4200,
      });
    }
    if (problem) {
      notify({
        id: "older-bring-back-error",
        tone: "error",
        title: "Some leads could not be brought back",
        message: problem,
      });
    }
    setAsking(null);
    setBusy(false);
    olderChanged();
    onChanged();
  }

  return {
    busy,
    start(rows: LeadRow[]) {
      if (!rows.length || busy || asking) return;
      if (rows.some(needsCaller)) setAsking(rows);
      else void save(rows);
    },
    picker: asking ? (
      <CallerPicker
        count={asking.filter(needsCaller).length}
        busy={busy}
        onClose={() => {
          if (!busy) setAsking(null);
        }}
        onChoose={(person) => void save(asking, person)}
      />
    ) : null,
  };
}

function CallerPicker({
  count,
  busy,
  onClose,
  onChoose,
}: {
  count: number;
  busy: boolean;
  onClose: () => void;
  onChoose: (person: string) => void;
}) {
  const [people, setPeople] = useState<RepView[] | null>(null);
  const [error, setError] = useState(false);
  const [choice, setChoice] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void readTeam(controller.signal).then(
      (team) => setPeople(team.reps),
      () => {
        if (!controller.signal.aborted) setError(true);
      },
    );
    return () => controller.abort();
  }, []);
  return (
    <Sheet
      data-sx-feature="shell_calm_older_bring_who_should_call_sheet"
      open
      wide="center"
      title="Who should call?"
      description={
        count === 1
          ? "Choose a salesperson to follow up today."
          : `Choose a salesperson for ${count} leads that need someone to call.`
      }
      onClose={onClose}
      footer={
        <Button
          data-sx-feature="shell_older_seller_confirm"
          disabled={!choice || busy}
          onClick={() => onChoose(choice)}
        >
          Bring back
        </Button>
      }
    >
      <label className={styles.picker}>
        Salesperson
        <select
          data-sx-feature="shell_calm_older_bring_choice"
          value={choice}
          onChange={(event) => setChoice(event.target.value)}
          disabled={busy || !people?.length}
        >
          <option value="">
            {error
              ? "Team could not load"
              : people
                ? "Choose a salesperson"
                : "Loading team…"}
          </option>
          {people?.map((person) => (
            <option
              key={person.person_id}
              value={person.person_id}
              data-sx-value="custom"
            >
              {person.name}
            </option>
          ))}
        </select>
      </label>
    </Sheet>
  );
}

export function OlderDetailLine({
  detail,
  canChoose,
  onChanged,
}: {
  detail: LeadDetail;
  canChoose: boolean;
  onChanged: (detail: LeadDetail) => void;
}) {
  const lead = detail.lead;
  const action = useBringBack(() => {
    void readLead(lead.lead_id, undefined, true, true).then(
      onChanged,
      () => undefined,
    );
  });
  if (!lead.last_activity_at) return null;
  return (
    <div className={styles.detail}>
      <span>Older · last touched {touchAge(lead.last_activity_at)}</span>
      {detail.can_edit && (!needsCaller(lead) || canChoose) ? (
        <button
          data-sx-feature="shell_older_detail_restore"
          type="button"
          className={styles.subtle}
          disabled={action.busy}
          onClick={() => action.start([lead])}
        >
          <RotateCcw size={14} aria-hidden="true" /> Bring back
        </button>
      ) : null}
      {action.picker}
    </div>
  );
}
