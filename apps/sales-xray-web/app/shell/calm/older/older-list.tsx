"use client";

import { controlChoiceValue } from "../../../ui/kit";
import { Archive, Clock, RotateCcw, Search, UsersRound } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

import { AcquisitionShell } from "../../../acquisition-shell";
import { displayName } from "../../../display-name";
import {
  readJourney,
  readPipelines,
  type StageView,
} from "../../../leads/journey/journey-client";
import { LeadSheet } from "../../../leads/lead-sheet";
import {
  readMe,
  readTeam,
  type LeadPage,
  type LeadRow,
  type Desk,
  type RepView,
} from "../../../leads/leads-client";
import { LoadAssignSheet } from "../../../leads/load-assign-sheet";
import { ShelfSheet } from "../../../leads/manage-bar";
import { notify } from "../../../notice-center";
import { can } from "../../../organisation/roles";
import { Button, Empty, SkeletonRow } from "../../../ui/kit";
import { useWorkspaceAccess } from "../../../workspace-access";
import { SignedOutWelcome } from "../../signed-out-welcome";
import { useBringBack } from "./bring-back";
import {
  AGE_BANDS,
  KEEP_FRESH_PATH,
  OLDER_CHANGED,
  needsCaller,
  olderChanged,
  readOlder,
  touchAge,
} from "./older-client";
import styles from "./older.module.css";

type Me = Desk["me"];
type StageGroup = { key: string; name: string; stages: StageView[] };

const SOURCES = [
  ["meta", "Facebook and Instagram"],
  ["webhook", "Website"],
  ["csv", "File"],
  ["sheet", "Google Sheets"],
  ["manual", "Added by hand"],
  ["referral", "Referral"],
] as const;
const KINDS = {
  came_in: "Came in",
  call: "Call",
  stage_change: "Stage change",
  given_to: "Given to",
};

export function OlderRoute() {
  const access = useWorkspaceAccess();
  const context = access?.status === "ready" ? access.context : null;
  // Until it is known who is here, the frame waits as every page does; it
  // never offers Sign in to somebody who is signed in.
  const waiting = !access || access.status === "loading";
  return (
    <AcquisitionShell
      authenticated={access?.authenticated === true}
      loading={waiting}
      active="leads"
      pageName="Older"
    >
      {context ? (
        <OlderWorkspace key={`${context.tenantId}:${context.personId}`} />
      ) : waiting ? (
        <Loading />
      ) : (
        <SignedOutWelcome
          title="Sign in to see your older leads"
          text="Leads nobody has touched for a while, and one tap to bring them back."
        />
      )}
    </AcquisitionShell>
  );
}

function OlderWorkspace() {
  const [me, setMe] = useState<Me | null>(null);
  const [failed, setFailed] = useState(false);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void readMe(controller.signal).then(setMe, () => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [turn]);
  if (me) return <OlderList me={me} />;
  if (!failed) return <Loading />;
  return (
    <NotRead
      onRetry={() => {
        setFailed(false);
        setTurn((value) => value + 1);
      }}
    />
  );
}

function NotRead({ onRetry }: { onRetry: () => void }) {
  return (
    <div className={styles.empty} role="alert">
      <p>Older leads could not load.</p>
      <Button data-sx-feature="shell_calm_older_try_again" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

function Loading() {
  return (
    <div className={styles.loading}>
      {Array.from({ length: 6 }, (_, index) => (
        <SkeletonRow key={index} />
      ))}
    </div>
  );
}

function OlderList({ me }: { me: Me }) {
  const params = useSearchParams();
  const teamScope = can(me.role, "team.view");
  const canWork = can(me.role, "leads.work");
  const canChoose = can(me.role, "org.manage");
  const canSeeSettings = can(me.role, "leads.manage");
  const scope = teamScope ? "team" : "mine";
  const [people, setPeople] = useState<RepView[]>([]);
  const [stages, setStages] = useState<StageGroup[]>([]);
  const [version, setVersion] = useState(0);
  const [leadId, setLeadId] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"archive" | "assign" | null>(null);
  const [selected, setSelected] = useState<{
    question: string;
    ids: string[];
  } | null>(null);
  const [loaded, setLoaded] = useState<{ key: string; page: LeadPage } | null>(
    null,
  );
  const [failed, setFailed] = useState<string | null>(null);
  const [paging, setPaging] = useState(false);
  const search = params.get("q") ?? "";
  const owner = teamScope ? (params.get("owner") ?? "") : "";
  const source = params.get("source") ?? "";
  const stageChoice = params.get("step") ?? "";
  const [step, pipeline] = stageChoice.split(":");
  const age = params.get("age") ?? "";
  const question = JSON.stringify([search, owner, source, stageChoice, age]);
  const key = `${question}:${version}`;
  const page = loaded?.key === key ? loaded.page : null;
  const picked = selected?.question === question ? selected.ids : [];
  const rows = page?.leads ?? [];
  const checked = rows.filter((row) => picked.includes(row.lead_id));
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  const afterChange = () => {
    setSelected(null);
    setSheet(null);
    olderChanged();
  };
  const bring = useBringBack(() => setSelected(null));

  useEffect(() => {
    const controller = new AbortController();
    if (teamScope)
      void readTeam(controller.signal).then(
        (team) => setPeople(team.reps),
        () => undefined,
      );
    void readPipelines()
      .then(
        (result) => result.pipelines,
        () => [{ key: "main", name: "Leads" }],
      )
      .then((pipelines) =>
        Promise.all(
          pipelines.map(async ({ key, name }) => {
            const journey = await readJourney(key);
            return {
              key,
              name,
              stages: journey.stages.filter(
                (stage) =>
                  !stage.archived &&
                  !["lost", "won", "junk"].includes(stage.kind),
              ),
            };
          }),
        ),
      )
      .then(
        (groups) => {
          if (!controller.signal.aborted) setStages(groups);
        },
        () => undefined,
      );
    return () => controller.abort();
  }, [teamScope]);

  useEffect(() => {
    window.addEventListener(OLDER_CHANGED, refresh);
    return () => window.removeEventListener(OLDER_CHANGED, refresh);
  }, [refresh]);

  const rawFilters = JSON.stringify({
    ...(search.trim() ? { search: search.trim().slice(0, 80) } : {}),
    ...(owner === "none" || owner === "left"
      ? { owner_state: owner }
      : owner
        ? { owner }
        : {}),
    ...(source ? { source } : {}),
    ...(step ? { step, ...(pipeline ? { pipeline } : {}) } : {}),
    ...(AGE_BANDS.some((band) => band === age) ? { age } : {}),
  });
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(
      () => {
        void readOlder(
          scope,
          JSON.parse(rawFilters),
          0,
          controller.signal,
        ).then(
          (answer) => {
            if (!controller.signal.aborted) setLoaded({ key, page: answer });
          },
          () => {
            if (!controller.signal.aborted) setFailed(key);
          },
        );
      },
      search ? 160 : 0,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [key, rawFilters, scope, search]);

  function filter(name: string, value: string) {
    const url = new URL(window.location.href);
    if (value) url.searchParams.set(name, value);
    else url.searchParams.delete(name);
    window.history.replaceState(null, "", url.pathname + url.search);
  }

  async function loadMore() {
    if (!page?.next_offset || paging) return;
    setPaging(true);
    try {
      const next = await readOlder(
        scope,
        JSON.parse(rawFilters),
        page.next_offset,
      );
      setLoaded((current) =>
        current?.key === key
          ? {
              key,
              page: {
                ...next,
                age_counts: current.page.age_counts,
                leads: [
                  ...current.page.leads,
                  ...next.leads.filter(
                    (row) =>
                      !current.page.leads.some(
                        (known) => known.lead_id === row.lead_id,
                      ),
                  ),
                ],
              },
            }
          : current,
      );
    } catch {
      notify({
        id: "older-more",
        title: "Could not load more leads",
        tone: "error",
      });
    } finally {
      setPaging(false);
    }
  }

  useEffect(() => {
    if (!picked.length || sheet || bring.picker) return;
    const clear = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !document.querySelector("dialog[open]")
      )
        setSelected(null);
    };
    window.addEventListener("keydown", clear);
    return () => window.removeEventListener("keydown", clear);
  }, [picked.length, sheet, bring.picker]);

  const all = rows.length > 0 && checked.length === rows.length;
  const threshold = page?.older_after_days;
  const filtered = !!(search || owner || source || step || age);
  // Nothing here at all: no filters over an empty page.
  const none = page !== null && !rows.length && !filtered;
  const setting = canSeeSettings ? (
    <Link
      className={styles.threshold}
      data-sx-feature="shell_calm_older_view_setting"
      href={KEEP_FRESH_PATH}
    >
      {canChoose ? "Change" : "View setting"}
    </Link>
  ) : null;
  const mayBring = (row: LeadRow) =>
    canWork &&
    (me.can_manage || row.owner_person_id === me.person_id) &&
    (canChoose || !needsCaller(row));
  const selection = {
    kind: "ids" as const,
    ids: checked.map((lead) => lead.lead_id),
  };
  return (
    <section className={styles.screen}>
      {/* The top bar says the page's name. */}
      <h1 className={styles.srOnly}>Older</h1>
      {none ? null : (
        <header className={styles.heading}>
          <p>
            {page?.older ? (
              <b>{page.older.toLocaleString("en-IN")}</b>
            ) : (
              "Leads"
            )}{" "}
            nobody has touched
            {typeof threshold === "number" ? ` for ${threshold} days` : ""}.
            They come back with a call, a follow-up or a new enquiry.
          </p>
          {setting}
        </header>
      )}
      <div
        className={styles.filters}
        aria-label="Filter Older leads"
        hidden={none}
      >
        <input
          data-sx-feature="shell_calm_older_search"
          data-sx-search=""
          data-sx-results={page?.total}
          type="search"
          aria-label="Name or phone"
          placeholder="Name or phone"
          maxLength={80}
          value={search}
          onChange={(event) => filter("q", event.target.value)}
        />
        {teamScope ? (
          <select
            data-sx-feature="shell_calm_older_owner"
            aria-label="Owner"
            value={owner}
            onChange={(event) => filter("owner", event.target.value)}
          >
            <option value="" data-sx-value="all">
              Owner
            </option>
            <option value="none" data-sx-value="none">
              No person
            </option>
            <option value="left" data-sx-value="owner_left">
              Owner left the team
            </option>
            {people.map((person) => (
              <option
                key={person.person_id}
                value={person.person_id}
                data-sx-value="custom"
              >
                {person.name}
              </option>
            ))}
          </select>
        ) : null}
        <select
          data-sx-feature="shell_calm_older_source"
          aria-label="Source"
          value={source}
          onChange={(event) => filter("source", event.target.value)}
        >
          <option value="" data-sx-value="all">
            Source
          </option>
          {SOURCES.map(([value, label]) => (
            <option
              key={value}
              value={value}
              data-sx-value={controlChoiceValue(
                ["meta", "webhook", "csv", "sheet", "manual", "referral"],
                value,
              )}
            >
              {label}
            </option>
          ))}
        </select>
        <select
          data-sx-feature="shell_calm_older_stage"
          aria-label="Stage"
          value={stageChoice}
          onChange={(event) => filter("step", event.target.value)}
        >
          <option value="" data-sx-value="all">
            Stage
          </option>
          {stages.map((group) => (
            <optgroup key={group.key} label={group.name}>
              {group.stages.map((stage) => (
                <option
                  key={stage.key}
                  value={`${stage.key}:${group.key}`}
                  data-sx-value={
                    stage.origin === "custom"
                      ? "custom"
                      : controlChoiceValue(
                          ["new", "not_connected", "follow_up", "interested"],
                          stage.kind,
                        )
                  }
                >
                  {stage.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <fieldset className={styles.ages}>
          <legend>Age</legend>
          <button
            data-sx-feature="shell_calm_older_all"
            type="button"
            aria-pressed={!age}
            onClick={() => filter("age", "")}
          >
            All {page?.older?.toLocaleString("en-IN")}
          </button>
          {AGE_BANDS.filter(
            (band) =>
              typeof threshold !== "number" ||
              band.endsWith("+") ||
              Number(band.split("-")[1]) > threshold,
          ).map((band) => (
            <button
              data-sx-feature="shell_calm_older_days"
              key={band}
              type="button"
              aria-pressed={age === band}
              onClick={() => filter("age", band)}
            >
              {band.replace("-", "–")} days{" "}
              {page?.age_counts?.[band]?.toLocaleString("en-IN")}
            </button>
          ))}
        </fieldset>
      </div>
      {page ? (
        rows.length ? (
          <div className={styles.tableWrap}>
            <table className={styles.table} aria-label="Older leads">
              <thead>
                <tr>
                  <th scope="col">
                    {canWork ? (
                      <input
                        data-sx-feature="shell_calm_older_select_all_shown_leads"
                        type="checkbox"
                        aria-label="Select all shown leads"
                        checked={all}
                        onChange={() =>
                          setSelected(
                            all
                              ? null
                              : {
                                  question,
                                  ids: rows.map((row) => row.lead_id),
                                },
                          )
                        }
                      />
                    ) : null}
                  </th>
                  <th scope="col">Name · phone</th>
                  <th scope="col" aria-sort="ascending">
                    Last touched
                  </th>
                  <th scope="col">Owner</th>
                  <th scope="col">Form · source</th>
                  <th scope="col">Stage</th>
                  <th scope="col">
                    <span className={styles.srOnly}>Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const active = picked.includes(row.lead_id);
                  return (
                    <tr
                      key={row.lead_id}
                      data-lead-row=""
                      data-row-key={row.lead_id}
                      data-selected={active || undefined}
                    >
                      <td>
                        {canWork ? (
                          <input
                            data-sx-feature="shell_calm_older_enter"
                            type="checkbox"
                            aria-label={`Select ${displayName(row.name)}`}
                            checked={active}
                            onChange={() =>
                              setSelected({
                                question,
                                ids: active
                                  ? picked.filter((id) => id !== row.lead_id)
                                  : [...picked, row.lead_id],
                              })
                            }
                          />
                        ) : null}
                      </td>
                      <td>
                        <button
                          data-sx-feature="shell_calm_older_lead_id"
                          type="button"
                          className={styles.name}
                          onClick={() => setLeadId(row.lead_id)}
                        >
                          {displayName(row.name)}
                        </button>
                        <small>
                          {row.phone ??
                            (row.phone_last4 ? `•••• ${row.phone_last4}` : "")}
                        </small>
                      </td>
                      <td>
                        {row.last_activity_at ? (
                          <>
                            <strong>{touchAge(row.last_activity_at)}</strong>
                            <small>
                              {row.last_activity_kind
                                ? KINDS[row.last_activity_kind]
                                : ""}{" "}
                              ·{" "}
                              {new Date(
                                row.last_activity_at,
                              ).toLocaleDateString("en-IN", {
                                day: "numeric",
                                month: "short",
                                timeZone: "Asia/Kolkata",
                              })}
                            </small>
                          </>
                        ) : null}
                      </td>
                      <td>
                        <span
                          data-owner={
                            row.owner_left
                              ? "left"
                              : !row.owner_person_id
                                ? "none"
                                : undefined
                          }
                        >
                          {row.owner_left
                            ? "Owner left the team"
                            : row.owner_name
                              ? displayName(row.owner_name)
                              : "No person"}
                        </span>
                      </td>
                      <td>
                        {row.source_label}
                        <small>
                          {SOURCES.find(([kind]) => kind === row.source)?.[1] ??
                            ""}
                        </small>
                      </td>
                      <td>{row.stage_label}</td>
                      <td>
                        {mayBring(row) ? (
                          <button
                            data-sx-feature="shell_older_row_restore"
                            className={styles.rowAction}
                            type="button"
                            disabled={bring.busy}
                            onClick={() => bring.start([row])}
                          >
                            <RotateCcw size={14} aria-hidden="true" /> Bring
                            back
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {page.next_offset !== null ? (
              <div className={styles.more}>
                <Button
                  data-sx-feature="shell_calm_older_load_more"
                  data-sx-kind="more"
                  variant="ghost"
                  disabled={paging}
                  onClick={() => void loadMore()}
                >
                  {paging ? "Loading…" : "Show more"}
                </Button>
              </div>
            ) : null}
          </div>
        ) : (
          <Empty
            icon={filtered ? Search : Clock}
            title={
              filtered
                ? "No older leads match"
                : threshold === "never"
                  ? "Older is off"
                  : "No older leads"
            }
            text={
              filtered
                ? "Change a filter, or look at all of them."
                : threshold === "never"
                  ? "Every lead stays in your lists, however old it gets."
                  : `Leads nobody touches${
                      typeof threshold === "number"
                        ? ` for ${threshold} days`
                        : ""
                    } move here.`
            }
            action={
              filtered
                ? { href: "/leads/older", label: "Clear filters" }
                : canSeeSettings
                  ? {
                      href: KEEP_FRESH_PATH,
                      label: canChoose ? "Change the days" : "View setting",
                    }
                  : { href: "/leads", label: "Back to Leads" }
            }
            data-sx-feature={
              filtered
                ? "shell_calm_older_clear_filters"
                : canSeeSettings
                  ? "shell_calm_older_view_setting"
                  : "shell_calm_older_back_to_leads"
            }
          />
        )
      ) : failed === key ? (
        <NotRead onRetry={refresh} />
      ) : (
        <Loading />
      )}
      {checked.length ? (
        <div className={styles.bulk} aria-label="Selected leads">
          <strong>{checked.length} selected</strong>
          <Button
            data-sx-feature="shell_older_bulk_restore"
            disabled={bring.busy || !checked.every(mayBring)}
            onClick={() => bring.start(checked)}
          >
            <RotateCcw size={15} aria-hidden="true" /> Bring back
          </Button>
          {canChoose ? (
            <>
              <button
                data-sx-feature="shell_calm_older_archive"
                className={styles.subtle}
                type="button"
                disabled={bring.busy}
                onClick={() => setSheet("archive")}
              >
                <Archive size={15} aria-hidden="true" /> Archive
              </button>
              <button
                data-sx-feature="shell_calm_older_sheet"
                className={styles.subtle}
                type="button"
                disabled={bring.busy}
                onClick={() => setSheet("assign")}
              >
                <UsersRound size={15} aria-hidden="true" /> Assign…
              </button>
            </>
          ) : null}
          <span>Bring back sets a follow-up for today.</span>
          <button
            data-sx-feature="shell_calm_older_clear"
            className={styles.subtle}
            type="button"
            disabled={bring.busy}
            onClick={() => setSelected(null)}
          >
            Clear
          </button>
        </div>
      ) : null}
      {sheet === "archive" ? (
        <ShelfSheet
          open
          action="archive"
          selection={selection}
          onClose={() => setSheet(null)}
          onDone={afterChange}
        />
      ) : null}
      {sheet === "assign" ? (
        <LoadAssignSheet
          open
          explicitPerson
          selection={selection}
          side="inbound"
          owners={
            new Map(checked.map((row) => [row.lead_id, row.owner_person_id]))
          }
          onClose={() => setSheet(null)}
          onDone={afterChange}
        />
      ) : null}
      {bring.picker}
      {leadId ? (
        <LeadSheet
          leadId={leadId}
          me={me}
          onClose={() => setLeadId(null)}
          onChanged={() => olderChanged()}
        />
      ) : null}
    </section>
  );
}
