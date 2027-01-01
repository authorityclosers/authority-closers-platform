"use client";

import { ChevronRight, Plus } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { CallRowsSkeleton } from "../calls/call-rows-skeleton";
import css from "../calls/company-calls.module.css";
import { Initials } from "../organisation/family";
import { can } from "../organisation/roles";
import { Button } from "../ui/kit";
import { useWorkspaceAccess } from "../workspace-access";
import { AddLeadDialog } from "./capture-dialogs";
import {
  LEAD_ADDED_EVENT,
  takeHandedLead,
  type HandedLead,
} from "./lead-handoff";
import { LeadSheet } from "./lead-sheet";
import { linkedLead, readLeads, when, type LeadPage } from "./leads-client";

export function CompanyLeads({ follow }: { follow: boolean }) {
  const ctx = useWorkspaceAccess()?.context;
  const params = useSearchParams();
  const address = params.get("lead");
  const [opened, setOpened] = useState<HandedLead | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState("");
  const [version, setVersion] = useState(0);
  const refresh = () => setVersion((v) => v + 1);
  useEffect(() => {
    const take = () => {
      const item =
        takeHandedLead() ??
        linkedLead("lead=" + (address ?? "")) ??
        linkedLead(window.location.hash);
      if (item) setOpened(item);
    };
    take();
    window.addEventListener(LEAD_ADDED_EVENT, take);
    window.addEventListener("hashchange", take);
    return () => {
      window.removeEventListener(LEAD_ADDED_EVENT, take);
      window.removeEventListener("hashchange", take);
    };
  }, [address]);
  if (
    !ctx ||
    (!can(ctx.role, "leads.work") &&
      !can(ctx.role, "leads.manage") &&
      !can(ctx.role, "team.view"))
  )
    return <p>Ask your administrator for access to leads.</p>;
  const team = can(ctx.role, "leads.manage") || can(ctx.role, "team.view");
  return (
    <section className={css.page}>
      <h1>{follow ? "Follow-ups" : "Leads"}</h1>
      <div className={css.form}>
        <input
          type="search"
          aria-label="Search leads"
          placeholder="Search leads"
          maxLength={80}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        {can(ctx.role, "leads.work") && (
          <Button variant="primary" onClick={() => setAdding(true)}>
            <Plus size={18} />
            Add lead
          </Button>
        )}
      </div>
      <Rows
        key={JSON.stringify([follow, search, team, version])}
        team={team}
        follow={follow}
        search={search}
        open={(leadId) => setOpened({ leadId, call: false })}
      />
      {adding && (
        <AddLeadDialog
          open
          canManage={can(ctx.role, "leads.manage")}
          onClose={() => setAdding(false)}
          onAdded={(leadId) => {
            setAdding(false);
            setAdded(leadId);
            setOpened({ leadId, call: false });
            refresh();
          }}
        />
      )}
      {opened && (
        <LeadSheet
          key={opened.leadId}
          leadId={opened.leadId}
          me={null}
          intent={opened.log ? "log" : null}
          shown={opened}
          focusAt={opened.at}
          justAdded={added === opened.leadId}
          onChanged={refresh}
          onClose={() => {
            setAdded(null);
            setOpened(null);
            if (address || window.location.hash)
              window.history.replaceState(
                window.history.state,
                "",
                follow ? "/leads?view=follow_ups" : "/leads",
              );
          }}
        />
      )}
    </section>
  );
}

function Rows({
  team,
  follow,
  search,
  open,
}: {
  team: boolean;
  follow: boolean;
  search: string;
  open: (id: string) => void;
}) {
  const [page, setPage] = useState<LeadPage | null>(null);
  const [offset, setOffset] = useState(0);
  const [attempt, retry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const refresh = () => {
      setOffset(0);
      retry((n) => n + 1);
    };
    window.addEventListener("online", refresh);
    const timer = window.setTimeout(
      () => {
        setBusy(true);
        void readLeads(
          {
            scope: team ? "team" : "mine",
            search,
            offset,
            more: { view: follow ? "follow_ups" : "all", side: "all" },
          },
          signal,
        ).then(
          (next) => {
            if (signal.aborted) return;
            setPage((prev) =>
              offset && prev
                ? { ...next, leads: [...prev.leads, ...next.leads] }
                : next,
            );
            setFailed(false);
            setBusy(false);
          },
          () => {
            if (signal.aborted) return;
            setFailed(true);
            setBusy(false);
          },
        );
      },
      search ? 240 : 0,
    );
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.removeEventListener("online", refresh);
    };
  }, [team, follow, search, offset, attempt]);
  return (
    <>
      {failed && (
        <p role="status">
          Couldn’t load leads. {page && "Showing previous results."}{" "}
          <Button onClick={() => retry((n) => n + 1)}>Try again</Button>
        </p>
      )}
      {!page && !failed && <CallRowsSkeleton label="Loading leads" />}
      {page && !page.leads.length && (
        <p>
          {search
            ? "No matching leads."
            : follow
              ? "No follow-ups yet. Open a lead to set one."
              : "No leads yet."}
        </p>
      )}
      {page && (
        <div className={css.card}>
          {page.leads.map((l) => (
            <div className={css.item} key={l.lead_id}>
              <button
                type="button"
                data-lead-row=""
                data-row-key={l.lead_id}
                className={css.row}
                onClick={() => open(l.lead_id)}
              >
                <Initials id={l.lead_id} name={l.name} size={46} />
                <span className={css.info}>
                  <strong>{l.name}</strong>
                  <small>
                    {[l.company, l.stage_label, team && l.owner_name]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                  {l.next_action_at && (
                    <time dateTime={l.next_action_at}>
                      {when(l.next_action_at)}
                    </time>
                  )}
                </span>
                <ChevronRight aria-hidden />
              </button>
            </div>
          ))}
        </div>
      )}
      {page && page.next_offset !== null && !failed && (
        <Button disabled={busy} onClick={() => setOffset(page.next_offset!)}>
          {busy ? "Loading…" : "Show more"}
        </Button>
      )}
    </>
  );
}
