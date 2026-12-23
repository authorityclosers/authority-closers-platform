"use client";

import { ArrowRight, RefreshCw, Search, UsersRound } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { AcquisitionShell } from "../acquisition-shell";
import { useWorkspaceAccess } from "../workspace-access";
import { whenWords } from "../outreach/outreach-words";
import { prospectRow } from "../prospect-brief-model";
import {
  fetchProspectsList,
  ProspectsContractError,
  type ProspectSummary,
} from "../prospects-client";
import { SlideText } from "../report-library/call-parts";
import { Avatar } from "../ui/kit";
import informationStyles from "../prospect-information.module.css";
import { ProspectsAccessState } from "./prospects-access-state";
import styles from "./prospects-page.module.css";

const calls = (count: number) => `${count} ${count === 1 ? "call" : "calls"}`;

/** "20 Dec, 6:00 pm" as its day and its time: a phone's row has room for the
 *  day alone. */
function DayAndTime({ at }: { at: string }) {
  const words = whenWords(at);
  const day = words.replace(/,?\s+\d{1,2}:\d{2}.*$/, "");
  return (
    <span>
      {day}
      <span className={styles.clock}>{words.slice(day.length)}</span>
    </span>
  );
}

/** What nobody has said yet: a dash in the table, no line at all on a phone. */
const NONE = <span className={styles.none}>–</span>;

/** The list's own shape while it is read. */
export function ProspectsGhost({ label }: { label: string }) {
  return (
    <div className={styles.list} aria-busy="true" aria-label={label}>
      {Array.from({ length: 6 }, (_, index) => (
        <span key={index} className={styles.ghost} aria-hidden="true">
          <i />
          <b />
          <u />
        </span>
      ))}
    </div>
  );
}

export function ProspectsListView() {
  const access = useWorkspaceAccess();
  const authenticated =
    access?.authenticated === true &&
    access.status === "ready" &&
    !!access.context;

  const [prospects, setProspects] = useState<ProspectSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  // No stage is stored yet; stage filters appear once the API offers stages.
  const [stagesOffered, setStagesOffered] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [stageFilter, setStageFilter] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const who = `${access?.context?.personId}:${access?.context?.tenantId}:${access?.context?.sessionId}`;
  const contextKey = `${who}:${searchQuery}:${stageFilter}`;
  const [loadedContext, setLoadedContext] = useState<string | null>(null);
  // Whose list is on screen: it stays while a new search is on its way.
  const [loadedWho, setLoadedWho] = useState<string | null>(null);
  const [errorContext, setErrorContext] = useState<string | null>(null);
  const pagination = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!authenticated) return;
    const controller = new AbortController();

    void fetchProspectsList({
      search: searchQuery,
      stage: stageFilter,
      offset: 0,
      signal: controller.signal,
    })
      .then((page) => {
        if (controller.signal.aborted) return;
        setProspects(page.prospects);
        setTotal(page.total);
        setNextOffset(page.next_offset);
        setStagesOffered(page.stage_filters.length > 0);
        setLoadedContext(contextKey);
        setLoadedWho(who);
        setError(null);
        setLoading(false);
        setLoadingMore(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const msg =
          // A contract mismatch is our fault: never show its technical text.
          err instanceof Error && !(err instanceof ProspectsContractError)
            ? err.message
            : "Prospects didn't load. Try again.";
        setError(msg);
        setErrorContext(contextKey);
        setLoading(false);
      });

    return () => {
      controller.abort();
      pagination.current?.abort();
    };
  }, [authenticated, searchQuery, stageFilter, attempt, contextKey, who]);

  const handleSearchChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(e.target.value);
  };

  const handleRetry = () => {
    setLoading(true);
    setError(null);
    setAttempt((a) => a + 1);
  };

  const handleLoadMore = () => {
    if (
      !authenticated ||
      loadedContext !== contextKey ||
      nextOffset === null ||
      loadingMore
    )
      return;
    setLoadingMore(true);
    setError(null);
    const controller = new AbortController();
    pagination.current = controller;
    void fetchProspectsList({
      search: searchQuery,
      stage: stageFilter,
      offset: nextOffset,
      signal: controller.signal,
    })
      .then((page) => {
        if (controller.signal.aborted) return;
        setProspects((prev) => [...prev, ...page.prospects]);
        setNextOffset(page.next_offset);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const msg =
          // A contract mismatch is our fault: never show its technical text.
          err instanceof Error && !(err instanceof ProspectsContractError)
            ? err.message
            : "Prospects didn't load. Try again.";
        setError(msg);
        setErrorContext(contextKey);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingMore(false);
      });
  };

  const current = authenticated && loadedContext === contextKey;
  const visibleError =
    authenticated && errorContext === contextKey ? error : null;
  // The list stays while a search is on its way (no ghosts at every letter)
  // and when more of it couldn't be read; only a new list that failed goes.
  const kept =
    authenticated && loadedWho === who && !loading && prospects.length > 0;
  const visibleProspects = current || (kept && !visibleError) ? prospects : [];
  const showLoading =
    authenticated && (loading || (!current && !kept && !visibleError));

  const narrowed = !!searchQuery || stageFilter !== null;
  const nothing = !showLoading && !visibleError && !visibleProspects.length;

  if (!authenticated)
    return (
      <AcquisitionShell
        authenticated={access?.authenticated === true}
        loading={
          !access ||
          access.authenticated === null ||
          access.status === "loading"
        }
        active="prospects"
      >
        <div className={styles.page}>
          <ProspectsAccessState access={access} />
        </div>
      </AcquisitionShell>
    );

  // A column stands only once somebody has something in it.
  const stages = visibleProspects.some((prospect) => prospect.stage);
  const problems = visibleProspects.some(
    (prospect) => prospectRow(prospect).problem,
  );

  return (
    <AcquisitionShell
      authenticated={authenticated}
      loading={!access}
      active="prospects"
    >
      <div className={styles.page}>
        <h1 className={styles.title}>Prospects</h1>

        {visibleError ? (
          <div className={informationStyles.cornerError} role="alert">
            <span>{visibleError}</span>
            <button
              data-sx-feature="prospects_list_try_again"
              type="button"
              className={styles.button}
              onClick={current ? handleLoadMore : handleRetry}
            >
              <RefreshCw size={14} aria-hidden="true" />
              Try again
            </button>
          </div>
        ) : null}

        {/* Nothing to search yet: the empty state's one action leads (v1.96
            device polish: a search over an empty list). */}
        <div className={styles.tools} hidden={nothing && !narrowed}>
          <label className={styles.search}>
            <Search aria-hidden="true" />
            <input
              data-sx-feature="prospects_list_search"
              data-sx-search=""
              data-sx-results={current && !visibleError ? total : undefined}
              type="search"
              placeholder="Search by name"
              value={searchQuery}
              onChange={handleSearchChange}
              aria-label="Search prospects"
            />
          </label>

          {stagesOffered || stageFilter !== null ? (
            <div
              className={styles.stages}
              role="group"
              aria-label="Stage filters"
            >
              <button
                data-sx-feature="prospects_filter_all_stages"
                data-sx-kind="change"
                data-sx-value="all"
                type="button"
                onClick={() => setStageFilter(null)}
                aria-pressed={stageFilter === null}
              >
                All
              </button>
              <button
                data-sx-feature="prospects_filter_missing_stage"
                data-sx-kind="toggle"
                data-sx-value={
                  stageFilter === "__missing__" ? "all" : "missing"
                }
                type="button"
                onClick={() =>
                  setStageFilter((prev) =>
                    prev === "__missing__" ? null : "__missing__",
                  )
                }
                aria-pressed={stageFilter === "__missing__"}
              >
                Missing stage
              </button>
            </div>
          ) : null}

          {visibleProspects.length ? (
            <span className={styles.total}>
              {total.toLocaleString("en-IN")}{" "}
              {total === 1 ? "prospect" : "prospects"}
            </span>
          ) : null}
        </div>

        {showLoading ? (
          <ProspectsGhost label="Loading prospects" />
        ) : visibleError && !visibleProspects.length ? null : nothing ? (
          <div
            className={`${styles.list} ${styles.empty}`}
            data-testid="empty-prospects"
          >
            <span className={styles.emptyMark}>
              <UsersRound aria-hidden="true" />
            </span>
            <p className={styles.emptyTitle}>
              {narrowed ? "Nobody by that name" : "No prospects yet"}
            </p>
            {narrowed ? (
              <button
                type="button"
                className={styles.button}
                data-sx-feature="prospects_list_clear_search"
                onClick={() => {
                  setSearchQuery("");
                  setStageFilter(null);
                }}
              >
                Show everyone
              </button>
            ) : (
              <>
                <p className={styles.emptyText}>
                  Save one from any call report.
                </p>
                <Link
                  data-sx-feature="prospects_list_open_my_calls"
                  className={styles.button}
                  href="/analysis/calls"
                >
                  Open my calls
                </Link>
              </>
            )}
          </div>
        ) : (
          <div
            className={styles.list}
            data-problems={problems ? "" : undefined}
            data-stages={stages ? "" : undefined}
          >
            <div className={styles.head} aria-hidden="true">
              <span />
              <span>Prospect</span>
              {problems ? <span>Main problem</span> : null}
              <span>Next step</span>
              {stages ? <span>Stage</span> : null}
              <span>Last call</span>
            </div>
            <div role="feed" aria-label="Prospects list">
              {visibleProspects.map((prospect) => {
                const row = prospectRow(prospect);
                return (
                  <Link
                    data-sx-feature="prospects_list_detected"
                    key={prospect.prospect_id}
                    href={`/prospects/${prospect.prospect_id}`}
                    className={styles.row}
                    data-testid={`prospect-row-${prospect.prospect_id}`}
                    aria-label={`Open prospect ${prospect.name}`}
                  >
                    <span className={styles.face}>
                      <Avatar name={prospect.name} size={36} />
                    </span>
                    <span className={styles.name}>
                      <span className={styles.nameLine}>
                        <SlideText>{prospect.name}</SlideText>
                      </span>
                      {row.detected || row.subtitle ? (
                        <span className={styles.role}>
                          {row.detected ? (
                            <span className={styles.waiting}>
                              Not confirmed
                            </span>
                          ) : null}
                          {row.detected && row.subtitle ? " · " : null}
                          {row.subtitle}
                        </span>
                      ) : null}
                    </span>
                    {problems ? (
                      <span className={styles.problem}>
                        {row.problem ?? NONE}
                      </span>
                    ) : null}
                    <span className={styles.next}>
                      {row.nextStep ? (
                        <>
                          <ArrowRight aria-hidden="true" />
                          {row.nextStep}
                        </>
                      ) : (
                        NONE
                      )}
                    </span>
                    {stages ? (
                      <span className={styles.stage}>
                        {prospect.stage ? (
                          <span className={styles.chip} data-quiet="">
                            <SlideText>{prospect.stage}</SlideText>
                          </span>
                        ) : (
                          NONE
                        )}
                      </span>
                    ) : null}
                    <span className={styles.last}>
                      {prospect.last_call ? (
                        <DayAndTime at={prospect.last_call} />
                      ) : (
                        NONE
                      )}
                      <small>{calls(prospect.call_count)}</small>
                    </span>
                  </Link>
                );
              })}
            </div>
          </div>
        )}

        {current && !showLoading && nextOffset !== null ? (
          <button
            data-sx-feature="prospects_list_handle_load_more"
            data-sx-kind="more"
            type="button"
            className={`${styles.button} ${styles.more}`}
            onClick={handleLoadMore}
            disabled={loadingMore}
          >
            {loadingMore ? "Loading more..." : "Load more prospects"}
          </button>
        ) : null}
      </div>
    </AcquisitionShell>
  );
}
