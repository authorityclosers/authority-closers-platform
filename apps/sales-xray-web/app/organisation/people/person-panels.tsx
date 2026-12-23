"use client";

import { CALLS_PAGE_NAME } from "../../calls-page-name";
import { AudioLines, ChevronDown, GraduationCap, Pencil } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { callHref } from "../../acquisition-client";
import { unnamedCallName } from "../../call-label";
import { callDate } from "../../call-status";
import type { Coaching } from "../../coaching/coaching-client";
import { readCoaching } from "../../coaching/coaching-read";
import type { DisplayDates } from "../../display-dates";
import { formatClock } from "../../lightbox/time";
import {
  Avatar,
  Badge,
  Empty,
  Kpi,
  Meter,
  Panel,
  Spark,
  Skeleton,
  Tiles,
} from "../../ui/kit";
import { useWorkspaceAccess } from "../../workspace-access";
import { useTeamCoachingHere } from "../../coaching/team-coaching-access";
import type { OrgMember, OrgRole } from "../organisation-api";
import { RoleChoices } from "../role-choices";
import { ROLE_HINT, ROLE_LABEL, rolesToGive } from "../roles";
import type { TeamPatterns } from "../team-patterns";
import {
  callStatus,
  PERSON_WEEKS,
  skillStatus,
  SKILL_STATUS,
  type PersonActivity,
  type PersonCall,
  type SkillRow,
  type Week,
} from "./person-data";
import family from "../family.module.css";
import styles from "./person.module.css";
import { PersonDisplayName } from "./person-display-name";
import { PersonSettingsMenu } from "./person-settings-menu";

const shortDate = (at: number | string, dates: DisplayDates) =>
  new Intl.DateTimeFormat(dates.locale, {
    day: "numeric",
    month: "short",
    timeZone: dates.timeZone,
  }).format(new Date(at));

export const memberName = (member: OrgMember) =>
  member.name?.trim() || member.email || "Invited person";

/* ---------- Header ---------- */

export type PersonAction = { kind: "role"; role: OrgRole } | { kind: "remove" };

export function PersonHeader({
  member,
  isYou,
  test,
  canChangeRole,
  roleChoices = rolesToGive("owner"),
  canRemove,
  busy,
  dates,
  onAction,
  photoUrl = null,
  onRename,
  chips = null,
  actions = null,
  request = null,
}: {
  /** More chips after the role (their phone), and the hero's buttons. */
  chips?: ReactNode;
  actions?: ReactNode;
  /** Opens the sheet at a step from elsewhere on the page (Role & access,
      Remove from team); a new object each time. */
  request?: { step: "role" | "remove" } | null;
  member: OrgMember;
  isYou: boolean;
  test: boolean;
  canChangeRole: boolean;
  /** The roles you may give (roles.ts rolesToGive for your role). */
  roleChoices?: readonly OrgRole[];
  canRemove: boolean;
  busy: boolean;
  dates: DisplayDates;
  onAction: (action: PersonAction) => void;
  photoUrl?: string | null;
  onRename?: (name: string) => Promise<void>;
}) {
  const name = memberName(member);
  const [step, setStep] = useState<
    "menu" | "role" | "rename" | "confirm" | null
  >(null);
  const [confirming, setConfirming] = useState<PersonAction | null>(null);
  const [draft, setDraft] = useState(name);
  const [savingName, setSavingName] = useState(false);
  const invited = member.status === "invited";
  const close = () => {
    setStep(null);
    setConfirming(null);
  };
  const confirm = (action: PersonAction) => {
    setConfirming(action);
    setStep("confirm");
  };
  const valid = draft.trim().length > 0 && [...draft.trim()].length <= 40;
  // A request from the page opens the sheet at its step, once per request.
  const [seenRequest, setSeenRequest] = useState(request);
  if (request && request !== seenRequest) {
    setSeenRequest(request);
    if (request.step === "role") setStep("role");
    else {
      setConfirming({ kind: "remove" });
      setStep("confirm");
    }
  }
  return (
    <header className={`${family.hero} ${styles.header}`}>
      <Avatar name={name} size={64} photoUrl={photoUrl} />
      <div className={styles.who}>
        <div className={styles.nameLine}>
          <h1 className={styles.name}>
            <PersonDisplayName name={name} />
          </h1>
          {onRename ? (
            <button
              data-sx-feature="org_person_rename_open"
              type="button"
              className={styles.iconButton}
              aria-label={`Rename ${name}`}
              onClick={() => {
                setDraft(name);
                setStep("rename");
              }}
            >
              <Pencil size={16} aria-hidden />
            </button>
          ) : null}
        </div>
        <div className={family.chips}>
          <span className={family.chip}>{ROLE_LABEL[member.role]}</span>
          {isYou ? <span className={family.chip}>You</span> : null}
          {invited ? (
            <span className={family.chip} data-tone="amber">
              Invited
            </span>
          ) : null}
          {chips}
          {test ? <span className={family.chip}>Test account</span> : null}
        </div>
        <p className={styles.email} title={member.email ?? undefined}>
          {member.email}
        </p>
      </div>
      {actions ? (
        <div className={`${family.heroActions} ${styles.headerActions}`}>
          {actions}
        </div>
      ) : null}
      {canChangeRole || canRemove || onRename ? (
        <PersonSettingsMenu
          name={name}
          open={step !== null}
          onOpen={() => setStep("menu")}
          onClose={close}
          title={
            step === "role"
              ? "Change role"
              : step === "rename"
                ? "Display name"
                : step === "confirm"
                  ? "Confirm change"
                  : "Person settings"
          }
          footer={
            step === "confirm" && confirming ? (
              <button
                data-sx-feature="org_person_role_apply"
                type="button"
                className={styles.primary}
                disabled={busy}
                onClick={() => {
                  onAction(confirming);
                  close();
                }}
              >
                {confirming.kind === "remove"
                  ? invited
                    ? "Revoke invitation"
                    : "Remove person"
                  : "Change role"}
              </button>
            ) : step === "rename" ? (
              <button
                data-sx-feature="org_people_person_panels_save_display_name"
                type="button"
                className={styles.primary}
                disabled={!valid || savingName}
                onClick={async () => {
                  if (!onRename || savingName) return;
                  setSavingName(true);
                  try {
                    await onRename(draft.trim());
                    close();
                  } catch {
                    // Keep the draft open; the caller reports the save error.
                  } finally {
                    setSavingName(false);
                  }
                }}
              >
                {savingName ? "Saving…" : "Save display name"}
              </button>
            ) : undefined
          }
        >
          <div className={styles.menuChoices}>
            {step === "menu" ? (
              <>
                {onRename ? (
                  <button
                    data-sx-feature="org_people_person_panels_rename"
                    type="button"
                    onClick={() => {
                      setDraft(name);
                      setStep("rename");
                    }}
                  >
                    Rename
                  </button>
                ) : null}
                {canChangeRole ? (
                  <button
                    data-sx-feature="org_person_role_open"
                    type="button"
                    onClick={() => setStep("role")}
                  >
                    Change role
                  </button>
                ) : null}
                {canRemove ? (
                  <button
                    data-sx-feature="org_person_remove_open"
                    type="button"
                    onClick={() => confirm({ kind: "remove" })}
                  >
                    {invited ? "Revoke invitation" : "Remove person"}
                  </button>
                ) : null}
              </>
            ) : null}
            {step === "role" ? (
              <RoleChoices
                feature="org_person_role_select"
                label={`Role for ${name}`}
                roles={roleChoices}
                value={member.role}
                current={member.role}
                disabled={busy}
                onChoose={(role) => confirm({ kind: "role", role })}
              />
            ) : null}
            {step === "confirm" && confirming ? (
              <>
                <p>
                  {confirming.kind === "remove"
                    ? invited
                      ? `Revoke ${name}'s invitation?`
                      : `Remove ${name}? Their API keys stop working; their leads stay as they are. Their calls stay with the organisation.`
                    : `Make ${name} ${ROLE_LABEL[confirming.role].toLowerCase()}?`}
                </p>
                {confirming.kind === "role" ? (
                  <p>{ROLE_HINT[confirming.role]}</p>
                ) : null}
                <button
                  data-sx-feature="org_people_person_panels_cancel"
                  type="button"
                  onClick={() => setStep("menu")}
                >
                  Cancel
                </button>
              </>
            ) : null}
            {step === "rename" ? (
              <label className={styles.renameField}>
                <span>Display name</span>
                <input
                  data-sx-feature="org_person_rename_enter"
                  value={draft}
                  maxLength={40}
                  autoCapitalize="words"
                  autoComplete="name"
                  onChange={(event) => setDraft(event.target.value)}
                  aria-describedby="display-name-limit"
                />
                <small id="display-name-limit">
                  Use 1–40 characters. This is the name shown to the team.
                </small>
                {!valid ? (
                  <small role="alert">
                    Enter a display name of 40 characters or fewer.
                  </small>
                ) : null}
              </label>
            ) : null}
            {step === "menu" && member.joinedAt ? (
              <p className={styles.menuHint}>
                Joined {callDate(member.joinedAt, undefined, dates)}
              </p>
            ) : null}
          </div>
        </PersonSettingsMenu>
      ) : null}
    </header>
  );
}

/* ---------- Figures ---------- */

export function PersonTiles({
  data,
  weeks,
  dates,
}: {
  data: PersonActivity;
  weeks: Week[];
  dates: DisplayDates;
}) {
  const last = data.listed[0] ?? null;
  return (
    <Tiles label="Last 12 weeks">
      <Kpi
        label="Calls"
        value={data.calls}
        note="last 12 weeks"
        spark={
          <Spark
            values={weeks.map((week) => week.calls)}
            label={`Calls per week, oldest first: ${weeks.map((week) => week.calls).join(", ")}`}
          />
        }
      />
      <Kpi
        label="Minutes recorded"
        value={Math.round(data.minutes)}
        note="length of those calls"
        spark={
          <Spark
            values={weeks.map((week) => week.minutes)}
            label={`Minutes per week, oldest first: ${weeks.map((week) => week.minutes).join(", ")}`}
          />
        }
      />
      <Kpi
        label="Reports ready"
        value={data.reportsReady}
        note={`of ${data.calls} ${data.calls === 1 ? "call" : "calls"}`}
        spark={
          data.calls ? (
            <Meter
              value={data.reportsReady}
              max={data.calls}
              label={`${data.reportsReady} of ${data.calls} calls have a report`}
            />
          ) : undefined
        }
      />
      <Kpi
        label="Last call"
        value={
          data.lastCallAt
            ? callDate(data.lastCallAt, undefined, dates)
            : data.calls > 0
              ? "Unavailable"
              : "None"
        }
        note={
          last
            ? (last.label ?? unnamedCallName(last.createdAt, dates))
            : "in the last 12 weeks"
        }
      />
    </Tiles>
  );
}

/** Zero-based weekly bars with the largest value marked on the scale. */
export function WeekChart({
  title,
  weeks,
  metric,
  unit,
  dates,
}: {
  title: string;
  weeks: Week[];
  metric: "calls" | "minutes";
  unit: string;
  dates: DisplayDates;
}) {
  if (!weeks.length)
    return (
      <Panel title={title}>
        <p className={styles.quietLine}>Weekly activity is unavailable.</p>
      </Panel>
    );
  const values = weeks.map((week) => week[metric]);
  const top = Math.max(...values);
  const total = values.reduce((sum, value) => sum + value, 0);
  const scale = Math.max(1, top);
  return (
    <Panel title={title} sub={`${total} ${unit} · last ${PERSON_WEEKS} weeks`}>
      <figure className={styles.chart}>
        <div
          className={styles.plot}
          role="img"
          aria-label={`${title}, oldest week first: ${values.join(", ")}`}
        >
          <span className={styles.axisTop} aria-hidden="true">
            {top}
          </span>
          <span className={styles.axisZero} aria-hidden="true">
            0
          </span>
          {weeks.map((week, index) => (
            <span
              key={week.start}
              className={styles.bar}
              data-now={index === weeks.length - 1 ? "" : undefined}
              title={`Week of ${shortDate(week.start + 86_400_000, dates)}: ${week[metric]} ${unit}`}
            >
              <i
                style={{
                  height: `${week[metric] ? Math.max(3, (week[metric] / scale) * 100) : 0}%`,
                }}
              />
            </span>
          ))}
        </div>
        <figcaption className={styles.ticks} aria-hidden="true">
          <span>{shortDate(weeks[0].start + 86_400_000, dates)}</span>
          <span>{shortDate(weeks[6].start + 86_400_000, dates)}</span>
          <span>This week</span>
        </figcaption>
      </figure>
    </Panel>
  );
}

/* ---------- From the reports ---------- */

export function OutcomesPanel({
  tally,
  reading,
}: {
  tally: TeamPatterns;
  reading: boolean;
}) {
  const top = Math.max(1, ...tally.outcomes.map((item) => item.calls));
  return (
    <Panel
      title="How calls ended"
      sub={
        reading
          ? "Reading reports…"
          : `From ${tally.reports} ${tally.reports === 1 ? "report" : "reports"}`
      }
    >
      {tally.outcomes.length ? (
        <ul className={styles.bars}>
          {tally.outcomes.map((item) => (
            <li key={item.kind}>
              <span>{item.label}</span>
              <span className={styles.track} aria-hidden="true">
                <i style={{ width: `${(item.calls / top) * 100}%` }} />
              </span>
              <b>{item.calls}</b>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.quietLine}>
          {reading
            ? "Reading this person's reports…"
            : "No report says how a call ended yet."}
        </p>
      )}
    </Panel>
  );
}

export function SkillsPanel({
  rows,
  calls,
  reading,
  dates,
}: {
  rows: SkillRow[];
  calls: PersonCall[];
  reading: boolean;
  dates: DisplayDates;
}) {
  const byId = new Map(calls.map((call) => [call.id, call]));
  const columns = rows[0]?.cells ?? [];
  return (
    <Panel
      title="Skills across recent calls"
      sub={reading ? "Reading reports…" : "Oldest first · not a score"}
    >
      {rows.length ? (
        <div className={styles.skills}>
          <table className={styles.matrix}>
            <thead>
              <tr>
                <th scope="col">Skill</th>
                {columns.map((cell) => {
                  const call = byId.get(cell.callId);
                  return (
                    <th scope="col" key={cell.callId}>
                      <Link
                        data-sx-feature="org_people_person_panels_link_open"
                        href={callHref(cell.callId)}
                        prefetch={false}
                        title={
                          call
                            ? (call.label ??
                              unnamedCallName(call.createdAt, dates))
                            : "Open the call"
                        }
                      >
                        {call ? shortDate(call.createdAt, dates) : "Call"}
                      </Link>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <th scope="row">{row.label}</th>
                  {row.cells.map((cell) => {
                    const status = skillStatus(cell.status);
                    return (
                      <td key={cell.callId}>
                        <span
                          className={styles.mark}
                          data-mark={status.mark}
                          role="img"
                          aria-label={status.label}
                          title={status.label}
                        />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <p className={styles.legend}>
            {["observed", "partial", "insufficient_evidence", "conflicted"].map(
              (key) => (
                <span key={key}>
                  <span
                    className={styles.mark}
                    data-mark={SKILL_STATUS[key].mark}
                    aria-hidden="true"
                  />
                  {SKILL_STATUS[key].label}
                </span>
              ),
            )}
          </p>
        </div>
      ) : (
        <p className={styles.quietLine}>
          {reading
            ? "Reading this person's reports…"
            : "Skills appear once a report is ready."}
        </p>
      )}
    </Panel>
  );
}

/* ---------- Calls ---------- */

const CALLS_SHOWN = 8;

export function PersonCalls({
  data,
  dates,
  callsHref,
  opens = true,
}: {
  data: PersonActivity;
  dates: DisplayDates;
  /** Calls view; its rep filter applies to rows loaded there. */
  callsHref?: string;
  /** Whether this viewer may open the calls' reports; else rows are words. */
  opens?: boolean;
}) {
  const [all, setAll] = useState(false);
  const [search, setSearch] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const countId = useId();
  const query = search.trim().toLocaleLowerCase();
  const displayName = (call: PersonCall) =>
    call.label ?? unnamedCallName(call.createdAt, dates);
  const calls = query
    ? data.listed.filter((call) =>
        displayName(call).toLocaleLowerCase().includes(query),
      )
    : all
      ? data.listed
      : data.listed.slice(0, CALLS_SHOWN);
  return (
    <Panel
      data-sx-feature="org_people_person_panels_calls_open"
      title="Calls"
      sub={`${data.listed.length} in the last ${PERSON_WEEKS} weeks`}
      action={
        callsHref
          ? { href: callsHref, label: `Open in ${CALLS_PAGE_NAME}` }
          : undefined
      }
      foot={
        !data.complete ? (
          <span>
            {query ? "Searching" : "Showing"} the newest {data.listed.length} of{" "}
            {data.calls} calls.
          </span>
        ) : undefined
      }
    >
      {data.listed.length ? (
        <div className={styles.callSearch}>
          <label className={styles.callSearchField}>
            <span>Search these calls</span>
            <input
              data-sx-feature="org_people_person_panels_search"
              data-sx-search=""
              data-sx-results={calls.length}
              ref={searchInput}
              type="search"
              placeholder="Call name"
              value={search}
              aria-describedby={countId}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <button
            data-sx-feature="org_people_person_panels_clear_search"
            data-sx-clears="org_people_person_panels_search"
            type="button"
            className={styles.quiet}
            disabled={search.length === 0}
            onClick={() => {
              setSearch("");
              searchInput.current?.focus();
            }}
          >
            Clear search
          </button>
          <span id={countId} className={styles.callCount} role="status">
            {query ? "Matches:" : "Showing"} {calls.length} of{" "}
            {data.listed.length} listed calls
          </span>
        </div>
      ) : null}
      {calls.length ? (
        <>
          <ul className={styles.calls}>
            {calls.map((call) => {
              const status = callStatus(call);
              const inside = (
                <>
                    <AudioLines size={15} aria-hidden="true" />
                    <span className={styles.callName}>{displayName(call)}</span>
                    <span className={styles.callDate}>
                      {callDate(call.createdAt, undefined, dates)}
                    </span>
                    <span className={styles.callLength}>
                      {call.durationSeconds > 0
                        ? formatClock(call.durationSeconds * 1000)
                        : "—"}
                    </span>
                    <span className={styles.status} data-tone={status.tone}>
                      <i aria-hidden="true" />
                      {status.label}
                    </span>
                </>
              );
              return (
                <li key={call.id}>
                  {opens ? (
                    <Link
                      data-sx-feature="org_people_person_panels_call"
                      href={callHref(call.id)}
                      prefetch={false}
                      className={styles.callRow}
                    >
                      {inside}
                    </Link>
                  ) : (
                    <span className={styles.callRow}>{inside}</span>
                  )}
                </li>
              );
            })}
          </ul>
          {!query && data.listed.length > CALLS_SHOWN ? (
            <button
              data-sx-feature="org_people_person_panels_all"
              type="button"
              className={styles.more}
              aria-expanded={all}
              onClick={() => setAll(!all)}
            >
              {all ? "Show fewer" : `Show all ${data.listed.length} calls`}
              <ChevronDown size={14} aria-hidden="true" />
            </button>
          ) : null}
        </>
      ) : (
        <p className={styles.quietLine}>
          {query
            ? "No listed calls match this name."
            : data.calls > 0
              ? "Recent call details are unavailable."
              : `No calls in the last ${PERSON_WEEKS} weeks.`}
        </p>
      )}
    </Panel>
  );
}

/* ---------- Latest call ---------- */

export function LatestCallPanel({
  data,
  dates,
}: {
  data: PersonActivity;
  dates: DisplayDates;
}) {
  const latest = data.listed[0];
  if (!latest)
    return (
      <Panel title="Latest call">
        <p className={styles.quietLine}>Recent call details are unavailable.</p>
      </Panel>
    );
  const status = callStatus(latest);
  const ready = data.listed.find((call) => call.hasReport);
  return (
    <Panel title="Latest call" sub="From the last 12 weeks">
      <div className={styles.latestCall}>
        <p className={styles.latestName}>
          {latest.label ?? unnamedCallName(latest.createdAt, dates)}
        </p>
        <p className={styles.latestMeta}>
          <span>{callDate(latest.createdAt, undefined, dates)}</span>
          <span>
            {latest.durationSeconds > 0
              ? formatClock(latest.durationSeconds * 1000)
              : "Length unavailable"}
          </span>
          <span className={styles.status} data-tone={status.tone}>
            <i aria-hidden="true" />
            {status.label}
          </span>
        </p>
        <div className={styles.actions}>
          <Link
            data-sx-feature="org_people_person_panels_link_open"
            className={styles.actionLink}
            href={callHref(latest.id)}
            prefetch={false}
          >
            {latest.hasReport ? "Open report" : "View call"}
          </Link>
          {latest.hasReport ? (
            <Link
              data-sx-feature="org_people_person_panels_call_coaching"
              className={styles.actionLink}
              href={`/coaching?call=${encodeURIComponent(latest.id)}`}
              prefetch={false}
            >
              Call coaching
            </Link>
          ) : null}
        </div>
        {!latest.hasReport && ready ? (
          <p className={styles.previousReport}>
            Latest ready report:{" "}
            {ready.label ?? unnamedCallName(ready.createdAt, dates)}{" "}
            <Link
              data-sx-feature="org_people_person_panels_open_report"
              href={callHref(ready.id)}
              prefetch={false}
            >
              Open report
            </Link>
          </p>
        ) : null}
      </div>
    </Panel>
  );
}

/* ---------- Coaching ---------- */

/** The existing reader enforces own/shared/sandbox access; no focus is inferred. */
export function CoachingPanel({
  isYou,
  personId,
}: {
  isYou: boolean;
  personId: string;
}) {
  const context = useWorkspaceAccess()?.context;
  const tenantId = context?.tenantId;
  const sessionId = context?.sessionId;
  // A teammate's coaching only where the server answers it
  // (team-coaching-access.ts): anyone else reads one line, with no read
  // and no link to it.
  const teamCoaching = useTeamCoachingHere();
  const closed = !isYou && teamCoaching === false;
  // Nothing is read for a teammate until the server is known to answer.
  const asks = isYou || teamCoaching === true;
  const [attempt, setAttempt] = useState(0);
  const [coaching, setCoaching] = useState<
    | { status: "loading" }
    | { status: "ready"; value: Coaching }
    | { status: "unavailable"; message: string }
  >({ status: "loading" });
  useEffect(() => {
    if (!asks) return;
    const controller = new AbortController();
    void readCoaching(isYou ? null : `person:${personId}`, {
      signal: controller.signal,
    }).then((result) => {
      if (controller.signal.aborted) return;
      const value = result.data;
      if (
        value?.schema === "ac.sales-xray.coaching/1" &&
        value.person_id === personId &&
        value.tenant_id === tenantId &&
        (value.session_id == null || value.session_id === sessionId)
      )
        setCoaching({ status: "ready", value });
      else
        setCoaching({
          status: "unavailable",
          message: result.error ?? "Coaching is unavailable in this workspace.",
        });
    });
    return () => controller.abort();
  }, [asks, isYou, personId, tenantId, sessionId, attempt]);
  const value = coaching.status === "ready" ? coaching.value : null;
  return (
    <Panel
      title="Current focus"
      tools={
        closed ? null : (
          <Link
            data-sx-feature="org_people_person_panels_open_coaching"
            className={styles.actionLink}
            href={
              isYou
                ? "/coaching"
                : `/coaching?person=${encodeURIComponent(personId)}`
            }
            prefetch={false}
          >
            Open Coaching
          </Link>
        )
      }
    >
      {closed ? (
        <div className={styles.focusUnavailable}>
          <p>Only owners and admins can see a teammate&apos;s coaching.</p>
        </div>
      ) : coaching.status === "loading" ? (
        <div
          className={styles.focusLoading}
          role="status"
          aria-label="Reading coaching"
        >
          <Skeleton width="70%" height={20} />
          <Skeleton width="90%" height={13} />
          <Skeleton width="80%" height={13} />
        </div>
      ) : coaching.status === "unavailable" ? (
        <div className={styles.focusUnavailable}>
          <p>{coaching.message}</p>
          <button
            data-sx-feature="org_people_person_panels_try_again"
            type="button"
            className={styles.quiet}
            onClick={() => {
              setCoaching({ status: "loading" });
              setAttempt((current) => current + 1);
            }}
          >
            Try again
          </button>
        </div>
      ) : value?.focus ? (
        <div className={styles.focusContent}>
          {value.sandbox ? <Badge>Fictional sandbox coaching</Badge> : null}
          <p className={styles.focusName}>{value.focus.label}</p>
          <p className={styles.focusReason}>{value.focus.selected_reason}</p>
          {value.mission ? (
            <dl className={styles.coaching}>
              <div>
                <dt>Next call</dt>
                <dd>{value.mission.behavior}</dd>
              </div>
            </dl>
          ) : null}
        </div>
      ) : (
        <Empty
          icon={GraduationCap}
          title="No focus yet"
          text="A focus appears when enough relevant calls are available."
        />
      )}
    </Panel>
  );
}
