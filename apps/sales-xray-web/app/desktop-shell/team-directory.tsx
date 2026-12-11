// Ported from Vitals OS (Vitals Technology Pvt Ltd) ui-shell/kit, eb359fae4, for Authority Closers Sales X-Ray under the owner's instruction of 11 Dec 2026.
"use client";

import {
  Check,
  ChevronRight,
  Copy,
  Ellipsis,
  LayoutGrid,
  List,
  Minus,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  UserPlus,
  UsersRound,
} from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";

import type { CaptureTeamRow } from "../capture-setup/capture-setup-client";
import { Drawer, DrawerFooter, DrawerSection } from "../ds/drawer";
import { EmptyState, PRIMARY, ToneChip } from "../ds/page-kit";
import kit from "../ds/page-kit.module.css";
import { readLeads, type RepView } from "../leads/leads-client";
import { notify } from "../notice-center";
import { captureBadge, needsAction } from "../organisation/capture-setup-panel";
import { Initials } from "../organisation/family";
import {
  changeRole,
  ORG_ROLES,
  type ExpiredInvite,
  type OrgMember,
  type OrgRole,
} from "../organisation/organisation-api";
import { personHref } from "../organisation/people/person-data";
import { PersonDisplayName } from "../organisation/people/person-display-name";
import { memberName } from "../organisation/people/person-panels";
import { can, mayManage, rolesToGive } from "../organisation/roles";
import { copyInvitation, InvitePeople, RoleWords } from "./invite-people";
import { accessColumns, teamRoleLabel } from "./team-roles";
import styles from "./team.module.css";

type Member = Extract<OrgMember, { status: "active" }>;
type Tab = "people" | "invites" | "access";

function replaceView(patch: Record<string, string | null>) {
  const address = new URL(window.location.href);
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) address.searchParams.delete(key);
    else address.searchParams.set(key, value);
  }
  history.replaceState(null, "", address);
}

export function TeamDirectory({
  rows,
  expired,
  pending,
  failed,
  viewer,
  viewerId,
  phones,
  reps,
  face,
  hero,
  blocked,
  busy,
  openOnArrival,
  onChanged,
  onMissing,
  actionsFor,
  inviteActions,
  leaveFor,
}: {
  rows: readonly OrgMember[];
  expired: readonly ExpiredInvite[];
  pending: boolean;
  failed: boolean;
  viewer: OrgRole | null;
  viewerId: string | null;
  phones: ReadonlyMap<string, CaptureTeamRow> | null;
  reps: ReadonlyMap<string, RepView> | null;
  face: (id: string | null) => string | null;
  hero?: ReactNode;
  blocked: string | null;
  busy: boolean;
  openOnArrival: boolean;
  onChanged: () => void;
  onMissing: () => void;
  actionsFor: (member: OrgMember) => (() => void) | null;
  inviteActions: (invite: ExpiredInvite) => (() => void) | null;
  leaveFor: (member: Member) => ReactNode;
}) {
  const query = useSearchParams();
  const view = query?.get("view") === "list" ? "list" : "cards";
  const requestedTab = query?.get("tab");
  const roleChoices = rolesToGive(viewer);
  const editable = roleChoices.length > 0;
  const tab: Tab =
    requestedTab === "access"
      ? "access"
      : requestedTab === "invites" && editable
        ? "invites"
        : "people";
  const [text, setText] = useState("");
  const [role, setRole] = useState<OrgRole | "">("");
  const [phoneState, setPhoneState] = useState<"" | "ready" | "waiting">("");
  const [filters, setFilters] = useState(false);
  const [inviting, setInviting] = useState(openOnArrival);
  const [leadCounts, setLeadCounts] = useState<Record<string, number> | null>(
    null,
  );
  const leadAccess = can(viewer, "leads.manage");
  const inviteParam = query?.get("add");
  const inviteRole = roleChoices.find((candidate) => candidate === inviteParam);
  const inviteRequested = query?.get("invite") === "1" || Boolean(inviteParam);
  const members = rows.filter((row): row is Member => row.status === "active");
  const invites = rows.filter((row) => row.status === "invited");
  const count = invites.length + expired.length;
  const filterCount = Number(Boolean(role)) + Number(Boolean(phoneState));
  const needle = text.trim().toLowerCase();
  const matching = members.filter((member) => {
    const phone = phones?.get(member.personId);
    return (
      (!role || member.role === role) &&
      (!phoneState ||
        (phone && !needsAction(phone) === (phoneState === "ready"))) &&
      (!needle ||
        [memberName(member), member.email, teamRoleLabel(member.role)].some(
          (value) => value?.toLowerCase().includes(needle),
        ))
    );
  });

  useEffect(() => {
    if (!leadAccess) return;
    const controller = new AbortController();
    void readLeads(
      { scope: "team", more: { created: "today", view: "all" } },
      controller.signal,
    ).then(
      (page) => {
        if (!controller.signal.aborted)
          setLeadCounts(page.owner_counts ?? null);
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [leadAccess]);

  const clear = () => {
    setText("");
    setRole("");
    setPhoneState("");
  };
  const leaveInvite = () => {
    setInviting(false);
    if (inviteRequested) replaceView({ invite: null, add: null });
  };
  const tabItems = ["people", "invites"] as const;

  return (
    <section
      className={styles.directory}
      aria-label="Team directory"
      data-vshell-team=""
    >
      <div className={styles.directoryHeader}>
        <div>
          <h1>Team &amp; roles</h1>
          {!pending && !failed ? (
            <p>
              {members.length} {members.length === 1 ? "person" : "people"}
              {editable && count
                ? ` · ${count} ${count === 1 ? "invitation" : "invitations"}`
                : ""}
            </p>
          ) : null}
        </div>
        <div className={styles.tools}>
          <button
            type="button"
            className={kit.button}
            aria-pressed={tab === "access"}
            onClick={() =>
              replaceView({ tab: tab === "access" ? null : "access" })
            }
          >
            <ShieldCheck size={16} aria-hidden="true" />
            Who can do what
          </button>
          {editable ? (
            <button
              type="button"
              className={kit.primary}
              {...PRIMARY}
              disabled={pending || failed}
              onClick={() => setInviting(true)}
            >
              <UserPlus size={16} aria-hidden="true" />
              Invite people
            </button>
          ) : null}
        </div>
      </div>
      {pending ? (
        <div
          className={styles.loading}
          role="status"
          aria-busy="true"
          aria-label="Loading team"
        >
          <span />
          <span />
          <span />
        </div>
      ) : failed ? (
        <EmptyState
          icon={UsersRound}
          title="The team didn’t load"
          text="Check your connection and try again."
          action={{ label: "Try again", onClick: onChanged }}
        />
      ) : tab === "access" ? (
        <TeamAccess
          members={members}
          viewer={viewer}
          viewerId={viewerId}
          done={onChanged}
        />
      ) : (
        <>
          {tab === "people" ? hero : null}
          {editable ? (
            <div className={styles.tabs} role="group" aria-label="Team view">
              {tabItems.map((value) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={value === tab}
                  onClick={() =>
                    replaceView({ tab: value === "people" ? null : value })
                  }
                >
                  {value === "people" ? (
                    "People"
                  ) : (
                    <>
                      Invites <span>{count}</span>
                    </>
                  )}
                </button>
              ))}
            </div>
          ) : null}
          {tab === "invites" ? (
            <div className={styles.invites}>
              {invites.map((row) => (
                <InviteRow
                  key={row.inviteId}
                  id={row.inviteId}
                  name={memberName(row)}
                  role={row.role}
                  onMore={actionsFor(row)}
                  canCopy={mayManage(viewer, row.role)}
                  busy={busy}
                />
              ))}
              {expired.map((row) => (
                <InviteRow
                  key={row.inviteId}
                  id={row.inviteId}
                  name={row.email}
                  role={row.role}
                  onMore={inviteActions(row)}
                  expired
                  busy={busy}
                />
              ))}
              {!count ? (
                <EmptyState
                  icon={UsersRound}
                  title="No pending invitations"
                  text="The people you invite appear here until they join."
                />
              ) : null}
            </div>
          ) : (
            <>
              <div className={styles.toolbar}>
                <label className={styles.searchBox}>
                  <Search size={16} aria-hidden="true" />
                  <input
                    type="search"
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                    placeholder="Search name, email or role"
                    aria-label="Search the team"
                  />
                </label>
                <div className={styles.tools}>
                  <button
                    type="button"
                    className={kit.button}
                    aria-haspopup="dialog"
                    aria-expanded={filters}
                    onClick={() => setFilters(true)}
                  >
                    <SlidersHorizontal size={15} aria-hidden="true" />
                    Filters{filterCount ? ` (${filterCount})` : null}
                  </button>
                  {text || filterCount ? (
                    <button
                      type="button"
                      className={kit.button}
                      onClick={clear}
                    >
                      Clear
                    </button>
                  ) : null}
                  <div
                    className={styles.segmented}
                    role="group"
                    aria-label="Directory layout"
                    onKeyDown={(event) => {
                      if (!["ArrowLeft", "ArrowRight"].includes(event.key))
                        return;
                      event.preventDefault();
                      const next = view === "cards" ? "list" : "cards";
                      replaceView({ view: next === "list" ? next : null });
                      event.currentTarget
                        .querySelector<HTMLButtonElement>(`[data-view=${next}]`)
                        ?.focus();
                    }}
                  >
                    <button
                      type="button"
                      data-view="cards"
                      aria-label="Cards"
                      title="Cards"
                      aria-pressed={view === "cards"}
                      onClick={() => replaceView({ view: null })}
                    >
                      <LayoutGrid size={16} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      data-view="list"
                      aria-label="List"
                      title="List"
                      aria-pressed={view === "list"}
                      onClick={() => replaceView({ view: "list" })}
                    >
                      <List size={16} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
              {matching.length ? (
                <ul
                  className={styles.roster}
                  data-view={view}
                  aria-label="People"
                >
                  {matching.map((member) => {
                    const name = memberName(member);
                    const phone = phones?.get(member.personId);
                    const badge = phone ? captureBadge(phone) : null;
                    const phoneReady = phone ? !needsAction(phone) : false;
                    const rep = reps?.get(member.personId);
                    const today =
                      leadAccess &&
                      leadCounts &&
                      (rep || Object.hasOwn(leadCounts, member.personId))
                        ? (leadCounts[member.personId] ?? 0)
                        : null;
                    const leadState = !rep
                      ? null
                      : rep.on_leave
                        ? "On leave"
                        : (rep.taking_leads ?? rep.available)
                          ? "Taking new leads"
                          : "New leads paused";
                    const onMore = actionsFor(member);
                    return (
                      <li className={styles.personCard} key={member.personId}>
                        <Link
                          className={styles.personLink}
                          href={personHref(member.personId)}
                        >
                          <Initials
                            name={name}
                            id={member.personId}
                            photo={face(member.personId)}
                            size={44}
                          />
                          <span className={styles.personText}>
                            <strong>
                              <PersonDisplayName name={name} />
                              {member.personId === viewerId ? (
                                <small> · you</small>
                              ) : null}
                            </strong>
                            <span>{teamRoleLabel(member.role)}</span>
                            {member.email ? (
                              <span title={member.email}>{member.email}</span>
                            ) : null}
                          </span>
                          <ChevronRight
                            size={16}
                            className={styles.personArrow}
                            aria-hidden="true"
                          />
                        </Link>
                        {badge || leadState || today !== null ? (
                          <div className={styles.personFacts}>
                            {badge ? (
                              <ToneChip tone={phoneReady ? "done" : "waiting"}>
                                {phoneReady
                                  ? "Phone ready"
                                  : phone?.call_log_off
                                    ? "Call logging off"
                                    : badge.label}
                              </ToneChip>
                            ) : null}
                            {leadState ? <span>{leadState}</span> : null}
                            {today !== null ? (
                              <span>
                                {today} {today === 1 ? "lead" : "leads"} today
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                        <div className={styles.rowActions}>
                          {leaveFor(member)}
                          {onMore ? (
                            <button
                              type="button"
                              className={styles.iconButton}
                              aria-haspopup="dialog"
                              aria-label={`More actions for ${name}`}
                              disabled={busy}
                              onClick={onMore}
                            >
                              <Ellipsis size={18} aria-hidden="true" />
                            </button>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <EmptyState
                  icon={UsersRound}
                  title={members.length ? "Nobody matches" : "No people yet"}
                  text={
                    members.length
                      ? "Try a different search or clear the filters."
                      : "People appear here when they join the workspace."
                  }
                  action={
                    members.length
                      ? { label: "Clear filters", onClick: clear }
                      : undefined
                  }
                />
              )}
            </>
          )}
        </>
      )}
      <Drawer
        open={filters}
        title="Filter the team"
        onClose={() => setFilters(false)}
        footer={
          <DrawerFooter>
            <button type="button" className={kit.button} onClick={clear}>
              Clear filters
            </button>
            <button
              type="button"
              className={kit.primary}
              {...PRIMARY}
              onClick={() => setFilters(false)}
            >
              Show {matching.length}{" "}
              {matching.length === 1 ? "person" : "people"}
            </button>
          </DrawerFooter>
        }
      >
        <DrawerSection title="Role">
          <label className={styles.field}>
            Show people with this role
            <select
              className={styles.input}
              value={role}
              onChange={(event) => setRole(event.target.value as OrgRole | "")}
            >
              <option value="">All roles</option>
              {ORG_ROLES.filter((value) =>
                members.some((member) => member.role === value),
              ).map((value) => (
                <option key={value} value={value}>
                  {teamRoleLabel(value)}
                </option>
              ))}
            </select>
          </label>
        </DrawerSection>
        {phones?.size ? (
          <DrawerSection title="Call recording">
            <label className={styles.field}>
              Phone setup
              <select
                className={styles.input}
                value={phoneState}
                onChange={(event) =>
                  setPhoneState(event.target.value as typeof phoneState)
                }
              >
                <option value="">Any status</option>
                <option value="ready">Phone ready</option>
                <option value="waiting">Needs setup</option>
              </select>
            </label>
          </DrawerSection>
        ) : null}
      </Drawer>
      {editable && !pending && !failed ? (
        <InvitePeople
          open={inviting || inviteRequested}
          roles={roleChoices}
          preselected={inviteRole}
          blocked={blocked}
          onClose={leaveInvite}
          onChanged={onChanged}
          onMissing={onMissing}
        />
      ) : null}
    </section>
  );
}

function InviteRow({
  id,
  name,
  role,
  onMore,
  canCopy = false,
  expired = false,
  busy,
}: {
  id: string;
  name: string;
  role: OrgRole;
  onMore: (() => void) | null;
  canCopy?: boolean;
  expired?: boolean;
  busy: boolean;
}) {
  return (
    <div className={styles.inviteRow}>
      <Initials name={name} id={id} size={36} />
      <div className={styles.personText}>
        <strong>
          {expired ? name : <Link href={personHref(id)}>{name}</Link>}
        </strong>
        <span>{teamRoleLabel(role)}</span>
      </div>
      <ToneChip tone={expired ? "waiting" : "info"}>
        {expired ? "Link expired" : "Waiting to join"}
      </ToneChip>
      {canCopy ? (
        <button
          type="button"
          className={kit.button}
          onClick={() => void copyInvitation(id)}
        >
          <Copy size={14} aria-hidden="true" />
          Copy link
        </button>
      ) : null}
      {onMore ? (
        <button
          type="button"
          className={styles.iconButton}
          aria-haspopup="dialog"
          aria-label={`More actions for ${name}`}
          disabled={busy}
          onClick={onMore}
        >
          <Ellipsis size={18} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

function TeamAccess({
  members,
  viewer,
  viewerId,
  done,
}: {
  members: readonly Member[];
  viewer: OrgRole | null;
  viewerId: string | null;
  done: () => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [role, setRole] = useState<OrgRole>("member");
  const [details, setDetails] = useState<OrgRole | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const choices = rolesToGive(viewer);
  const changeable = (person: Member) =>
    person.personId !== viewerId && mayManage(viewer, person.role);
  const picked = members.filter(
    (person) =>
      selected.includes(person.personId) &&
      changeable(person) &&
      person.role !== role,
  );
  const apply = async () => {
    if (lock.current || !choices.includes(role)) return;
    lock.current = true;
    setBusy(true);
    const failed: string[] = [];
    try {
      for (const person of picked) {
        try {
          await changeRole(person.personId, role);
        } catch {
          failed.push(person.personId);
        }
      }
      setSelected(failed);
      setConfirm(false);
      if (picked.length > failed.length) done();
      notify({
        id: "team-role-bulk",
        tone: failed.length ? "error" : "success",
        title: failed.length
          ? `${failed.length} ${failed.length === 1 ? "role change needs" : "role changes need"} another try`
          : "Roles updated",
      });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return (
    <section className={styles.access} aria-label="Who can do what">
      <p>See what each person’s role allows. Select a role for its details.</p>
      <div
        className={styles.accessTable}
        tabIndex={0}
        role="region"
        aria-label="Team permissions"
      >
        <table>
          <thead>
            <tr>
              {choices.length ? (
                <th scope="col">
                  <span className={styles.srOnly}>Select</span>
                </th>
              ) : null}
              <th scope="col">Person</th>
              <th scope="col">Role</th>
              {accessColumns.map(({ capability, label }) => (
                <th scope="col" key={capability}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {members.map((person) => (
              <tr key={person.personId}>
                {choices.length ? (
                  <td>
                    {changeable(person) ? (
                      <input
                        type="checkbox"
                        aria-label={`Select ${memberName(person)}`}
                        checked={selected.includes(person.personId)}
                        onChange={(event) =>
                          setSelected((previous) =>
                            event.target.checked
                              ? [...previous, person.personId]
                              : previous.filter((id) => id !== person.personId),
                          )
                        }
                      />
                    ) : null}
                  </td>
                ) : null}
                <th scope="row">
                  <Link href={personHref(person.personId)}>
                    <PersonDisplayName name={memberName(person)} />
                  </Link>
                </th>
                <td>
                  <button
                    type="button"
                    className={styles.roleButton}
                    onClick={() => setDetails(person.role)}
                  >
                    {teamRoleLabel(person.role)}
                  </button>
                </td>
                {accessColumns.map(({ capability, allows }) => (
                  <td key={capability}>
                    {allows(person.role) ? (
                      <Check size={16} aria-label="Yes" />
                    ) : (
                      <Minus size={14} aria-label="No" />
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {choices.length && selected.length ? (
        <div className={styles.bulk}>
          <label className={styles.field}>
            Role for selected people
            <select
              className={styles.input}
              value={role}
              onChange={(event) => setRole(event.target.value as OrgRole)}
            >
              {choices.map((value) => (
                <option key={value} value={value}>
                  {teamRoleLabel(value)}
                </option>
              ))}
            </select>
          </label>
          <button
            className={kit.button}
            type="button"
            disabled={!picked.length}
            onClick={() => setConfirm(true)}
          >
            Review {picked.length} {picked.length === 1 ? "change" : "changes"}
          </button>
        </div>
      ) : null}
      {details ? (
        <Drawer
          open
          title={teamRoleLabel(details)}
          onClose={() => setDetails(null)}
        >
          <DrawerSection title="What this role allows">
            <RoleWords role={details} />
          </DrawerSection>
        </Drawer>
      ) : null}
      {confirm ? (
        <Drawer
          open
          title="Change team roles"
          onClose={() => {
            if (!busy) setConfirm(false);
          }}
          footer={
            <DrawerFooter>
              <button
                type="button"
                className={kit.button}
                disabled={busy}
                onClick={() => setConfirm(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={kit.primary}
                {...PRIMARY}
                disabled={busy || !picked.length}
                onClick={() => void apply()}
              >
                {busy ? "Saving…" : "Change roles"}
              </button>
            </DrawerFooter>
          }
        >
          <DrawerSection
            title={teamRoleLabel(role)}
            help="The following people will have this role."
          >
            <ul>
              {picked.map((person) => (
                <li key={person.personId}>{memberName(person)}</li>
              ))}
            </ul>
          </DrawerSection>
        </Drawer>
      ) : null}
    </section>
  );
}
