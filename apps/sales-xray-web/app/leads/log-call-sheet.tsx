"use client";

/**
 * "Log a call": who was it, then how it went. For a call made from another
 * phone, so it starts with the person and not with a recording or a file.
 * The people called last come first; typing looks through all of them.
 */
import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";

import { CallRowsSkeleton } from "../calls/call-rows-skeleton";
import css from "../calls/company-calls.module.css";
import { Initials } from "../organisation/family";
import { Button } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import { readLeads, type LeadPage } from "./leads-client";

export function LogCallSheet({
  team,
  onClose,
  onPick,
}: {
  /** A manager may log for the whole team's leads. */
  team: boolean;
  onClose: () => void;
  onPick: (leadId: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [attempt, setAttempt] = useState(0);
  // An answer counts only for exactly the search it was asked for. Anybody
  // found for an earlier text is gone with the first letter that changes.
  const asking = JSON.stringify([team, search, attempt]);
  const [answer, setAnswer] = useState<{
    asking: string;
    /** None: this search failed. */
    page: LeadPage | null;
  } | null>(null);
  const current = answer?.asking === asking ? answer : null;
  const page = current?.page;
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(
      () =>
        void readLeads(
          {
            scope: team ? "team" : "mine",
            search,
            offset: 0,
            more: {
              view: "all",
              side: "all",
              sort: "last_contact",
              order: "desc",
            },
          },
          controller.signal,
        ).then(
          (next) => {
            if (!controller.signal.aborted) setAnswer({ asking, page: next });
          },
          () => {
            if (!controller.signal.aborted) setAnswer({ asking, page: null });
          },
        ),
      search ? 240 : 0,
    );
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [team, search, asking]);
  return (
    <Sheet open title="Who did you call?" onClose={onClose}>
      <div className={css.page}>
        <div className={css.form}>
          <input
            type="search"
            aria-label="Name or number"
            placeholder="Name or number"
            maxLength={80}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        {current && !page ? (
          <p role="status">
            Couldn’t load your leads.{" "}
            <Button onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
          </p>
        ) : null}
        {/* As tall as a full list: the sheet keeps its height while somebody
            types, so a finger on its way down does not land beside it. */}
        {!current ? <CallRowsSkeleton label="Loading leads" rows={12} /> : null}
        {page && !page.leads.length ? (
          <p>
            {search
              ? "Nobody by that name or number. Add them in Leads first."
              : "No leads yet. Add one in Leads first."}
          </p>
        ) : null}
        {page?.leads.length ? (
          <div className={css.card}>
            {page.leads.map((lead) => (
              <div className={css.item} key={lead.lead_id}>
                <button
                  type="button"
                  className={css.row}
                  data-sx-feature="log_call_pick_lead"
                  onClick={() => onPick(lead.lead_id)}
                >
                  <Initials id={lead.lead_id} name={lead.name} size={46} />
                  <span className={css.info}>
                    <strong>{lead.name}</strong>
                    {lead.company ? <small>{lead.company}</small> : null}
                  </span>
                  <ChevronRight aria-hidden />
                </button>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}
