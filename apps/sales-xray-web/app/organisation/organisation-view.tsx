"use client";

import { useCompanyApp } from "../company-app";
import { CompanyPeople } from "./people/company-people";
import { Button } from "../ui/kit";
import { everyWhileSeen } from "../ui/while-seen";
import { controlChoiceValue } from "../ui/kit";
import { LeaveForm, leaveLine } from "../leads/leave-control";
import {
  readAvailability,
  readMyAvailability,
  type Availability,
} from "../leads/leave-client";

import { CALLS_PAGE_NAME } from "../calls-page-name";
import {
  AtSign,
  AudioLines,
  Building2,
  CalendarOff,
  ChevronDown,
  ChevronRight,
  Info,
  Crown,
  Ellipsis,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  Target,
  Trash2,
  UserPlus,
  UserCog,
  Users,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

import { callHref } from "../acquisition-client";
import { CALL_LABEL_EVENT, type CallLabelChange } from "../call-label-client";
import { unnamedCallName } from "../call-label";
import { AcquisitionShell } from "../acquisition-shell";
import { callDate, callTone, submissionState } from "../call-status";
import { useDisplayDates } from "../display-clock";
import { useServerSeedAllowed } from "../initial-session";
import { personHref } from "./people/person-data";
import {
  seededOrganisation,
  type ServerOrganisation,
} from "./organisation-seed";
import { formatClock } from "../lightbox/time";
import { newCallHref } from "../new-call-navigation";
import { dismissNotice, notify } from "../notice-center";
import { openSettings } from "../settings-open";
import {
  readSalesXrayWorkspaces,
  type SalesXrayWorkspace as Workspace,
} from "../sales-xray-workspaces";
import { ActionList, ActionRow, Meter, Spark } from "../ui/kit";
import { PhoneFold, PhoneRows } from "../settings/phone-rows";
import { SlideText } from "../report-library/call-parts";
import { Address, NameOrAddress } from "../ui/address";
import { useDesk } from "../ui/desk";
import { OnOff } from "./setup/on-off";
import { screenHref } from "./steps/address";
import { readOwners } from "./steps/owners-client";
import { Sheet } from "../ui/sheet";
import { SectionBoundary } from "../ui/section-boundary";
import { useWorkspaceAccess } from "../workspace-access";
import { useCanHere } from "../workspace-role";
import { useBranding } from "../shell/branding-store";
import { useInvites } from "../shell/invites-store";
import { useLastAnswer } from "../shell/last-answer";
import { CREATE_ORGANISATION_EVENT } from "../shell/shell-store";
import { OrgLogo } from "../shell/org-logo";
import {
  CALLS_SHOWN,
  OrganisationSkeleton,
  SkeletonBlocks,
} from "./organisation-skeleton";
import { CompanyDetailsPanel } from "./company-details-panel";
import { type PulsePerson, readPulsePeople } from "./pulse/pulse-client";
import { PersonDisplayName } from "./people/person-display-name";
import { PhoneMember } from "./people/phone-member";
import {
  addMember,
  changeRole,
  noOrganisationSelected,
  notLive,
  OrgApiError,
  readActivity,
  readExpiredInvites,
  readMembers,
  ORG_ROLES,
  readMemberPhotos,
  readOrganisation,
  readSeats,
  removeMember,
  resendInvite,
  revokeInvite,
  saveDomains,
  transferOwnership,
  type ExpiredInvite,
  type OrgActivity,
  type OrgMember,
  type OrgRole,
  type OrgSeats,
  type Organisation,
} from "./organisation-api";
import { RoleChoices, RoleGuide } from "./role-choices";
import { can, mayManage, ROLE_HINT, ROLE_LABEL, rolesToGive } from "./roles";
import styles from "./organisation.module.css";
import { ReceiptActivitySection } from "./receipt-activity";
import {
  helpWords,
  KeptHelp,
  phoneChip,
  needsAction,
  setUpMine,
  SetupStepsSheet,
  useCaptureTeam,
} from "./capture-setup-panel";
import type { CaptureTeamRow } from "../capture-setup/capture-setup-client";
import { WhatsAppLogo } from "../leads/brand-glyphs";
import { readTeam, whatsappHref, type RepView } from "../leads/leads-client";
import family from "./family.module.css";
import { Initials, memberFace, PillSwitch, Ring } from "./family";
import { useCharacters } from "../people/characters";
import { inviteBlock } from "./seats-panel";
import { TeamPatternsSection } from "./team-patterns-section";
import {
  IntegrationsPanel,
  type IntegrationPart,
  type IntegrationsPanelOptions,
} from "./integrations/integrations-panel";

type Base =
  | { status: "loading" }
  | { status: "error" }
  | {
      status: "ready";
      workspaces: readonly Workspace[];
      selected: string | null;
    };
type Live<T> =
  | { status: "loading" }
  | { status: "off" }
  | { status: "missing" }
  | { status: "error" }
  | { status: "ready"; value: T };

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "members", label: "Members" },
  { id: "company", label: "Company" },
  // Owners and admins only (owner order 19 Oct: self-serve API keys and webhooks).
  { id: "integrations", label: "Integrations" },
] as const;
const MEMBER_TABS = TABS.filter((item) => item.id !== "integrations");
type Tab = (typeof TABS)[number]["id"];
const isTab = (value: string | null): value is Tab =>
  TABS.some((item) => item.id === value);

const WEEK_MS = 7 * 86_400_000;
const ORG_NOTICE = "organisation-load";
const ACTION_NOTICE = "organisation-action";

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (
    parts.length > 1 ? parts[0][0] + parts[1][0] : name.slice(0, 2)
  ).toUpperCase();
}

/** Reserved test domains (RFC 2606/6761) only; never guessed from names. */
export function isTestEmail(email: string | null) {
  const domain = email?.split("@")[1]?.toLowerCase() ?? "";
  return (
    /\.(test|example|invalid|localhost)$/.test(domain) ||
    /^example\.(com|net|org)$/.test(domain)
  );
}

const memberName = (member: OrgMember) =>
  member.name || member.email || "Unnamed member";

/** Whole minutes; a call shorter than a minute is "<1", not zero. */
function minutes(value: number) {
  if (value > 0 && value < 1) return "<1";
  return Math.round(value).toLocaleString();
}

async function readBase(signal: AbortSignal): Promise<Base> {
  const choices = await readSalesXrayWorkspaces(signal);
  return {
    status: "ready",
    workspaces: choices.workspaces,
    selected: choices.selected_tenant_id,
  };
}

function useLive<T>(
  read: (signal: AbortSignal) => Promise<T>,
  enabled: boolean,
  /** The value the server read for this page (dev): no first read here. */
  seeded?: T,
  /** What the last answer is kept under, for the next opening. */
  name: string | null = null,
  is?: (value: unknown) => boolean,
): [Live<T>, () => void, () => void] {
  const { last, keep, refused } = useLastAnswer<T>(enabled ? name : null, is);
  const [state, setState] = useState<Live<T>>(() =>
    seeded === undefined
      ? { status: "loading" }
      : { status: "ready", value: seeded },
  );
  const [attempt, setAttempt] = useState(0);
  // The seed answers this read only (a retry or another read reads again).
  const [seededRead] = useState(() => (seeded === undefined ? null : read));
  useEffect(() => {
    if (!enabled) return;
    if (attempt === 0 && read === seededRead) return;
    const controller = new AbortController();
    read(controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return;
        keep(value);
        setState({ status: "ready", value });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        refused(error);
        setState({
          status: noOrganisationSelected(error)
            ? "missing"
            : notLive(error)
              ? "off"
              : "error",
        });
      });
    return () => controller.abort();
  }, [read, enabled, attempt, seededRead, keep, refused]);
  // The last copy opens the page only: after a change or a retry it is the new
  // answer that counts.
  const opening = attempt === 0 && state.status === "loading" && last !== null;
  const shown = useMemo<Live<T>>(
    () => (opening && last ? { status: "ready", value: last } : state),
    [opening, last, state],
  );
  return [
    shown,
    useCallback(() => {
      setState({ status: "loading" });
      setAttempt((count) => count + 1);
    }, []),
    useCallback(() => setAttempt((count) => count + 1), []),
  ];
}

/** The app router, or null where the page is drawn without one (tests, previews). */
function useOptionalRouter() {
  try {
    return useRouter();
  } catch {
    return null;
  }
}

/** Company, members and the organisation's calls in the last 30 days. */
export function OrganisationView(
  props: React.ComponentProps<typeof OrganisationDetails>,
) {
  const company = useCompanyApp();
  const access = useWorkspaceAccess();
  const [people, setPeople] = useState(false);
  if (
    props.embedded &&
    props.sections?.length === 1 &&
    props.sections[0] === "members"
  ) {
    if (company) return <CompanyPeople />;
    if (can(access?.context?.role, "members.manage"))
      return (
        <>
          <Button onClick={() => setPeople(!people)}>
            {people ? "Back to members" : "Company logins and phones"}
          </Button>
          {people ? <CompanyPeople /> : <OrganisationDetails {...props} />}
        </>
      );
  }
  return <OrganisationDetails {...props} />;
}

function OrganisationDetails({
  initial = null,
  embedded = false,
  sections,
  integrationParts,
  integrationOptions,
  headless = false,
}: {
  /** The page's first reads made on the server (dev), or null. */
  initial?: ServerOrganisation | null;
  /**
   * Inside Settings (20 Oct): no app frame of its own and no tab bar; these
   * sections show together, in this order.
   */
  embedded?: boolean;
  sections?: readonly Tab[];
  /** Which parts of Integrations to show (Settings splits them into sections). */
  integrationParts?: readonly IntegrationPart[];
  /** Settings → Developers: what goes between the parts, and a new key. */
  integrationOptions?: IntegrationsPanelOptions;
  /** Inside the organisation hub, which has the header (org-hub.tsx). */
  headless?: boolean;
}) {
  const router = useOptionalRouter();
  const access = useWorkspaceAccess();
  // The section in the address, the same on the server and in the browser.
  const searchParams = useSearchParams() as URLSearchParams | null;
  const context = access?.context;
  const seedAllowed = useServerSeedAllowed(
    context
      ? JSON.stringify([context.personId, context.sessionId, context.tenantId])
      : null,
  );
  const [seed] = useState(() =>
    seedAllowed ? seededOrganisation(initial) : {},
  );
  const authenticated = access?.authenticated === true;
  const branding = useBranding();
  // The app's session check has just read the workspace directory: start
  // from it, so the organisation's own reads start at once instead of after
  // a second directory read (a client waterfall).
  const [base, setBase] = useState<Base>(() =>
    authenticated && access.workspaces && access.context
      ? {
          status: "ready",
          workspaces: access.workspaces,
          selected: access.context.tenantId,
        }
      : { status: "loading" },
  );
  const seededBase = useRef(
    base.status === "ready" ? access?.context?.tenantId : undefined,
  );
  const [baseAttempt, setBaseAttempt] = useState(0);
  const [tab, setTabState] = useState<Tab>(() => {
    if (sections?.length) return sections[0];
    const value = searchParams?.get("tab") ?? null;
    return isTab(value) ? value : "overview";
  });
  const shows = (id: Tab) => (sections ? sections.includes(id) : tab === id);
  // Settings → Developers and AI replies: the section's own title is enough.
  const integrationsOnly =
    embedded && sections?.length === 1 && sections[0] === "integrations";
  const [missing, setMissing] = useState(false);

  const setTab = useCallback((next: Tab) => {
    setTabState(next);
    const url = new URL(window.location.href);
    if (next === "overview") url.searchParams.delete("tab");
    else url.searchParams.set("tab", next);
    window.history.replaceState(window.history.state, "", url);
  }, []);

  useEffect(() => {
    if (!authenticated) return;
    // Started from the app's directory for this workspace: no second read
    // (a retry, or another workspace, reads again).
    const seeded = seededBase.current;
    seededBase.current = undefined;
    if (
      seeded !== undefined &&
      seeded === access?.context?.tenantId &&
      baseAttempt === 0
    )
      return;
    const controller = new AbortController();
    readBase(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setBase(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setBase({ status: "error" });
      });
    return () => controller.abort();
  }, [
    authenticated,
    access?.context?.tenantId,
    access?.context?.sessionId,
    baseAttempt,
  ]);

  const current =
    base.status === "ready"
      ? (base.workspaces.find((item) => item.tenant_id === base.selected) ??
        null)
      : null;
  const isOrganisation = current?.kind === "organisation";
  const tenantId =
    authenticated &&
    isOrganisation &&
    current.tenant_id === access?.context?.tenantId
      ? current.tenant_id
      : null;
  const readCurrentOrganisation = useCallback(
    async (signal: AbortSignal) => {
      const value = await readOrganisation(signal);
      if (value.tenantId !== tenantId)
        throw new Error("Organisation tenant mismatch.");
      return value;
    },
    [tenantId],
  );
  const [org, reloadOrg, refreshOrganisation] = useLive(
    readCurrentOrganisation,
    isOrganisation && tenantId !== null,
    seed.organisation?.tenantId === tenantId ? seed.organisation : undefined,
    "settings:organisation",
    (value) => (value as Organisation).tenantId === tenantId,
  );
  const [members, reloadMembers] = useLive(
    readMembers,
    isOrganisation,
    isOrganisation ? seed.members : undefined,
    "settings:members",
    Array.isArray,
  );
  const [readActivityState, reloadActivity] = useLive(
    readActivity,
    isOrganisation,
    isOrganisation ? seed.activity : undefined,
    "settings:activity",
    (value) => Array.isArray((value as OrgActivity).calls),
  );
  // A rename in the sidebar or a report shows here at once.
  const [renamed, setRenamed] = useState(
    () => new Map<string, string | null>(),
  );
  useEffect(() => {
    const onLabel = (event: Event) => {
      const { submissionId, label } = (event as CustomEvent<CallLabelChange>)
        .detail;
      setRenamed((current) =>
        new Map(current).set(submissionId, label.displayName),
      );
    };
    window.addEventListener(CALL_LABEL_EVENT, onLabel);
    return () => window.removeEventListener(CALL_LABEL_EVENT, onLabel);
  }, []);
  const activity = useMemo<Live<OrgActivity>>(
    () =>
      readActivityState.status === "ready" && renamed.size
        ? {
            ...readActivityState,
            value: {
              ...readActivityState.value,
              calls: readActivityState.value.calls.map((call) =>
                renamed.has(call.id)
                  ? { ...call, label: renamed.get(call.id) ?? null }
                  : call,
              ),
            },
          }
        : readActivityState,
    [readActivityState, renamed],
  );
  const live = org.status === "ready" && org.value.tenantId === tenantId;
  const myRole: OrgRole | null = live ? org.value.role : null;
  // What your role may do here (Roles B: tenancy/roles.py, role-capabilities.json).
  const canManage = live && can(myRole, "members.manage");
  const seesTeam = live && can(myRole, "team.view");
  const managesOrg = live && can(myRole, "org.manage");
  // Each person's phone, for Team's hero and rows (owners, admins, managers).
  const companyApp = useCompanyApp();
  const seesPhones = !companyApp && live && can(myRole, "leads.manage");
  const capture = useCaptureTeam(seesPhones && shows("members"));
  const captureByPerson = useMemo(
    () =>
      capture.team
        ? new Map(capture.team.people.map((row) => [row.person_id, row]))
        : null,
    [capture.team],
  );
  const refreshAccess = useCallback(() => {
    refreshOrganisation();
    access?.retry();
  }, [refreshOrganisation, access]);
  const showPersonal = useCallback(() => setMissing(true), []);
  // Owners, admins and Finance see seats; a member change reads them again.
  const seesSeats = live && (canManage || can(myRole, "billing.view"));
  const [seatsVersion, setSeatsVersion] = useState(0);
  const [orgSeats, setOrgSeats] = useState<OrgSeats | null>(null);
  // Seats are shown with billing now, in Settings › Plan & usage (owner's bug
  // 185, 6 Nov 2026: "Seats should be managed ... at a separate level"). Team
  // still reads them, so Invite closes with the reason when no seat is free.
  const onTeam = shows("members");
  useEffect(() => {
    if (!seesSeats || !onTeam) return;
    const controller = new AbortController();
    readSeats(controller.signal).then(
      (seats) => {
        if (!controller.signal.aborted) setOrgSeats(seats);
      },
      () => {
        if (!controller.signal.aborted) setOrgSeats(null);
      },
    );
    return () => controller.abort();
  }, [seesSeats, onTeam, tenantId, seatsVersion]);
  // Overview's Invite people opens Team with the invite sheet up.
  // ?invite=1 (Home's "Invite a seller", owner, live bench, 11 Dec 2026):
  // Members opens with the invite form up.
  const [inviteOnOpen, setInviteOnOpen] = useState(
    () => searchParams?.get("invite") === "1",
  );
  const personal =
    base.status === "ready" &&
    (!isOrganisation ||
      missing ||
      org.status === "missing" ||
      members.status === "missing");
  const orgFailed =
    base.status === "ready" &&
    !personal &&
    !live &&
    (org.status === "error" || org.status === "off" || tenantId === null);

  // A failed organisation read is a corner card, never a banner over the page.
  useEffect(() => {
    if (!orgFailed) return;
    notify({
      id: ORG_NOTICE,
      tone: "error",
      title: "The organisation could not be loaded.",
      message: "Names, roles and actions stay locked until it loads.",
      action: { label: "Try again", run: reloadOrg },
    });
    return () => dismissNotice(ORG_NOTICE);
  }, [orgFailed, reloadOrg]);

  const memberCount =
    org.status === "ready"
      ? org.value.memberCount
      : members.status === "ready"
        ? members.value.filter((member) => member.status === "active").length
        : null;
  const name = live ? org.value.name : (current?.name ?? "");

  const page = (
    <div
      className={styles.page}
      data-organisation-view
      data-embedded={embedded ? "" : undefined}
    >
      {access?.authenticated === false ? (
        <SignedOut onSignIn={access.requestAccountSignIn} />
      ) : base.status === "loading" || !authenticated ? (
        <OrganisationSkeleton />
      ) : base.status === "error" ? (
        <section className={styles.state} role="alert">
          <span className={styles.stateIcon} aria-hidden="true">
            <Building2 size={20} />
          </span>
          <h1>The organisation could not be loaded</h1>
          <p>Check your connection, then try again.</p>
          <button
            data-sx-feature="org_main_retry"
            type="button"
            className={styles.secondary}
            onClick={() => {
              setBase({ status: "loading" });
              setBaseAttempt((count) => count + 1);
            }}
          >
            <RefreshCw size={14} aria-hidden="true" />
            Try again
          </button>
        </section>
      ) : personal ? (
        <PersonalState
          organisations={base.workspaces.filter(
            (item) => item.kind === "organisation",
          )}
        />
      ) : (
        <>
          {/* Inside a Settings section the frame names the page: no second
              organisation header (sx-redesign board, owner 21 Nov 2026). */}
          {integrationsOnly || headless || (embedded && sections) ? null : (
            <header className={styles.header}>
              <span className={styles.orgTile} aria-hidden="true">
                <OrgLogo src={branding?.logoUrl} fallback={initials(name)} />
              </span>
              <div className={styles.headerCopy}>
                <h1>{name}</h1>
                <p>
                  <span>Organisation</span>
                  {memberCount !== null ? (
                    <span>
                      {memberCount} {memberCount === 1 ? "person" : "people"}
                    </span>
                  ) : null}
                  {myRole ? (
                    <span>
                      Your role: <b>{ROLE_LABEL[myRole]}</b>
                    </span>
                  ) : null}
                </p>
              </div>
            </header>
          )}

          {sections ? null : (
            <nav className={styles.tabs} aria-label="Organisation sections">
              {(managesOrg ? TABS : MEMBER_TABS).map(({ id, label }) => (
                <button
                  data-sx-feature="org_main_tab_select"
                  data-sx-kind="change"
                  data-sx-value={controlChoiceValue(
                    ["overview", "members", "company", "integrations"],
                    id,
                  )}
                  key={id}
                  type="button"
                  className={styles.tab}
                  aria-label={label}
                  aria-pressed={tab === id}
                  onClick={() => setTab(id)}
                >
                  {label}
                  {id === "members" && memberCount !== null ? (
                    <span className={styles.tabCount} aria-hidden="true">
                      {memberCount}
                    </span>
                  ) : null}
                </button>
              ))}
            </nav>
          )}

          <div key={tab} className={styles.panel}>
            {shows("overview") && (
              <OverviewPanel
                activity={activity}
                members={members}
                memberCount={memberCount}
                team={seesTeam}
                onInvite={() => {
                  if ((embedded || sections) && router)
                    router.push("/settings/team");
                  else {
                    setInviteOnOpen(true);
                    setTab("members");
                  }
                }}
                retry={reloadActivity}
                analysed={
                  seesTeam && tenantId !== null ? (
                    <SectionBoundary name="Calls analysed">
                      <ReceiptActivitySection
                        key={tenantId}
                        members={
                          members.status === "ready"
                            ? members.value.filter(
                                (member) => member.status === "active",
                              )
                            : null
                        }
                        onAccessLost={refreshAccess}
                      />
                    </SectionBoundary>
                  ) : null
                }
              />
            )}

            {/* The team's day, for whoever leads it. */}
            {shows("members") && seesPhones ? (
              <div className={family.card}>
                <Link
                  data-sx-feature="org_team_day_open"
                  className={family.row}
                  href="/organisation/team"
                >
                  <span className={family.tile}>
                    <Target aria-hidden="true" />
                  </span>
                  <span className={family.rowTitle}>Team today</span>
                  <ChevronRight className={family.chevron} aria-hidden="true" />
                </Link>
              </div>
            ) : null}

            {/* Its place is kept while the phones are read, so the people
                under it don't move down when they answer. */}
            {shows("members") &&
            seesPhones &&
            (capture.team ? capture.team.people.length : !capture.failed) ? (
              <SectionBoundary name="Phones ready">
                <TeamHero rows={capture.team?.people ?? null} />
              </SectionBoundary>
            ) : null}

            {shows("members") && (
              <SectionBoundary name="Members">
                {companyApp ? (
                  <CompanyPeople />
                ) : (
                  <MembersPanel
                    members={members}
                    reload={() => {
                      reloadMembers();
                      reloadOrg();
                      setSeatsVersion((value) => value + 1);
                    }}
                    canManage={canManage}
                    seesTeam={seesTeam}
                    isOwner={live && myRole === "owner"}
                    viewerRole={myRole}
                    orgName={name}
                    yourPersonId={access?.context?.personId ?? null}
                    onMissing={() => setMissing(true)}
                    inviteBlocked={seesSeats ? inviteBlock(orgSeats) : null}
                    inviteOnOpen={inviteOnOpen}
                    onInviteOpened={() => setInviteOnOpen(false)}
                    capture={captureByPerson}
                  />
                )}
              </SectionBoundary>
            )}

            {/* Call capture and seat use left Team (sx-redesign board, owner
                21 Nov 2026): each phone is on Sellers' phones, each person's
                minutes on Plan & billing. Team says how many phones are
                ready (the hero) and each person's phone in their row. */}

            {shows("integrations") && managesOrg && (
              <SectionBoundary name="Integrations">
                <IntegrationsPanel
                  parts={integrationParts}
                  {...integrationOptions}
                />
              </SectionBoundary>
            )}
            {sections?.includes("integrations") && live && !managesOrg ? (
              <section className={styles.state} role="status">
                <h2>Owners and admins only</h2>
                <p>
                  Ask an owner or admin of {name} to change this, or to make you
                  an admin in Team &amp; roles.
                </p>
              </section>
            ) : null}

            {shows("company") && (
              <SectionBoundary name="Company">
                <CompanyPanel
                  key={`${tenantId}:${org.status}`}
                  org={live ? org.value : null}
                  isOwner={live && myRole === "owner"}
                  reload={reloadOrg}
                  details={
                    <SectionBoundary name="Company details">
                      <CompanyDetailsPanel
                        key={`${access?.context?.sessionId}:${tenantId}`}
                        tenantId={tenantId}
                        role={myRole}
                        orgName={name}
                        authenticated={authenticated}
                        refresh={refreshOrganisation}
                        onAccessLost={refreshAccess}
                        onPersonal={showPersonal}
                      />
                    </SectionBoundary>
                  }
                />
              </SectionBoundary>
            )}
          </div>
        </>
      )}
    </div>
  );
  if (embedded) return page;
  return (
    <AcquisitionShell
      authenticated={authenticated}
      homeHref="/"
      active="organisation"
      mobileFit={false}
    >
      {page}
    </AcquisitionShell>
  );
}

/**
 * Team's one hero (sx-redesign board, pick 03 C): how many of the team's
 * phones are ready to record, and one button to help whoever isn't.
 */
function TeamHero({ rows }: { rows: readonly CaptureTeamRow[] | null }) {
  const me = useWorkspaceAccess()?.context?.personId ?? null;
  const [helping, setHelping] = useState(false);
  if (!rows)
    return (
      <div className={family.hero} aria-busy="true">
        <Ring done={0} total={0} label="Checking phones">
          <b>…</b>
          <small>phones</small>
        </Ring>
        <div className={family.heroBody}>
          <h2 className={family.heroTitle}>Checking phones…</h2>
          <KeptHelp />
        </div>
      </div>
    );
  // One list for the count and the title; the button helps everyone else on
  // it, and sets up my own phone when only mine is left (as on Sellers' phones).
  const waiting = rows.filter(needsAction);
  const others = waiting.filter((row) => row.person_id !== me);
  const ready = rows.length - waiting.length;
  const first = (name: string) => name.trim().split(/\s+/)[0] || name;
  const many = waiting.length !== 1;
  return (
    <div
      className={family.hero}
      data-tone={waiting.length ? "amber" : undefined}
    >
      <Ring
        done={ready}
        total={rows.length}
        label={`${ready} of ${rows.length} phones ready`}
      >
        <b>{ready}</b>
        <small>{`of ${rows.length}`}</small>
      </Ring>
      <div className={family.heroBody}>
        <h2 className={family.heroTitle}>
          {!waiting.length
            ? "Every phone is ready"
            : waiting.every((row) => row.state !== "set_up")
              ? `Set up ${waiting.length} more ${many ? "phones" : "phone"}`
              : `${waiting.length} ${many ? "phones need" : "phone needs"} you`}
        </h2>
        <p className={family.heroLine} data-explain="">
          {waiting.length === 1
            ? `${first(waiting[0].name)}'s phone is not ready to record calls.`
            : waiting.length
              ? `${ready} of ${rows.length} team phones are ready to record calls.`
              : "Every call your team makes can be recorded."}
        </p>
        {waiting.length ? (
          <div className={family.heroActions}>
            <button
              data-sx-feature="org_organisation_helping"
              type="button"
              className={`${family.primary} ${family.helpWords}`}
              onClick={() => (others.length ? setHelping(true) : setUpMine())}
            >
              {others.length ? helpWords(others) : "Set up my phone"}
            </button>
          </div>
        ) : null}
      </div>
      <SetupStepsSheet
        rows={others}
        open={helping}
        onClose={() => setHelping(false)}
      />
    </div>
  );
}

/** A signed-out visitor is told what this page is and how to get in. */
function SignedOut({ onSignIn }: { onSignIn?: () => void }) {
  return (
    <section className={styles.state}>
      <span className={styles.stateIcon} aria-hidden="true">
        <Building2 size={20} />
      </span>
      <h1>Sign in to see your organisation</h1>
      <p>Your team, its calls and their reports appear after you sign in.</p>
      <Link
        data-sx-feature="org_organisation_sign_in"
        className={styles.primary}
        href="/login"
        onClick={(event) => {
          if (!onSignIn) return;
          event.preventDefault();
          onSignIn();
        }}
      >
        Sign in
      </Link>
    </section>
  );
}

function PersonalState({ organisations }: { organisations: Workspace[] }) {
  const invites = useInvites();
  const waiting = invites.invites.length;
  return (
    <section className={styles.state}>
      <span className={styles.stateIcon} aria-hidden="true">
        <Building2 size={20} />
      </span>
      <h1>You are on your personal account</h1>
      <p>
        An organisation brings your sales team together: its people, their calls
        and their reports in one place.
      </p>
      {organisations.length > 0 ? (
        <p className={styles.stateHint}>
          To open {organisations.map((item) => item.name).join(", ")}, switch
          workspace from the workspace menu: at the top of the sidebar, or under
          More on a phone.
        </p>
      ) : null}
      {/* One action, and only one the server can keep. */}
      {waiting > 0 ? (
        <Link
          data-sx-feature="org_organisation_invites_open"
          className={styles.primary}
          href="/organisation/invites"
        >
          {waiting === 1
            ? `See your invitation from ${invites.invites[0].organisationName}`
            : `See your ${waiting} invitations`}
        </Link>
      ) : invites.live && organisations.length === 0 ? (
        <button
          data-sx-feature="org_organisation_create_an_organisation"
          type="button"
          className={styles.primary}
          onClick={() =>
            window.dispatchEvent(new Event(CREATE_ORGANISATION_EVENT))
          }
        >
          Create an organisation
        </button>
      ) : null}
    </section>
  );
}

/** A new or quiet organisation: the one next step, nothing else. */
function GetStarted({
  team,
  alone,
  onInvite,
}: {
  team: boolean;
  alone: boolean;
  onInvite: () => void;
}) {
  const invite = team && alone;
  return (
    <section className={styles.getStarted} aria-labelledby="org-get-started">
      <span className={styles.stateIcon} aria-hidden="true">
        {invite ? <UserPlus size={18} /> : <AudioLines size={18} />}
      </span>
      <h2 id="org-get-started">
        {invite
          ? "Bring your team in"
          : "No analysed calls in the last 30 days"}
      </h2>
      <p>
        {invite
          ? "Invite your sales team. Their calls, who made them and each report’s status appear here."
          : team
            ? "Calls show here once their recording is saved. A call logged on a lead without its recording isn't analysed: add the recording from the lead after the call."
            : "Calls show here once their recording is saved, with their report status. After a call, add its recording from the lead."}
      </p>
      {invite ? (
        <button
          data-sx-feature="org_organisation_invite_people"
          type="button"
          className={styles.primary}
          onClick={onInvite}
        >
          <UserPlus size={14} aria-hidden="true" />
          Invite people
        </button>
      ) : (
        <Link
          data-sx-feature="org_organisation_analyse_a_call"
          className={styles.primary}
          href={newCallHref("/")}
        >
          <Plus size={14} aria-hidden="true" />
          Analyse a call
        </Link>
      )}
    </section>
  );
}

type ActivityCall = OrgActivity["calls"][number];

/** Calls in the period: the server's daily counts, else the calls listed. */
const totalCalls = ({ perDay, calls }: OrgActivity) =>
  perDay.length > 0
    ? perDay.reduce((sum, day) => sum + day.calls, 0)
    : calls.length;

/** Every figure comes from the same permitted calls that the table lists. */
function summarise(activity: OrgActivity) {
  const { calls, perDay, perRep } = activity;
  const fromDays = perDay.length > 0;
  const total = fromDays
    ? perDay.reduce(
        (sum, day) => ({
          calls: sum.calls + day.calls,
          minutes: sum.minutes + day.recordedMinutes,
          reports: sum.reports + day.reportsReady,
        }),
        { calls: 0, minutes: 0, reports: 0 },
      )
    : {
        calls: calls.length,
        minutes:
          calls.reduce((sum, call) => sum + call.durationSeconds, 0) / 60,
        reports: calls.filter((call) => call.hasReport).length,
      };
  const people =
    perRep.length > 0
      ? perRep.filter((rep) => rep.calls > 0).length
      : new Set(calls.map((call) => call.ownerPersonId)).size;
  const byDay = new Map(perDay.map((day) => [day.date, day]));
  const today = new Date();
  // The last 14 days, oldest first (today last): the tiles' sparklines.
  const days = Array.from({ length: 14 }, (_, index) => {
    const day = new Date(
      Date.UTC(
        today.getUTCFullYear(),
        today.getUTCMonth(),
        today.getUTCDate() - (13 - index),
      ),
    );
    return byDay.get(day.toISOString().slice(0, 10));
  });
  return {
    ...total,
    people,
    series: days.map((day) => day?.calls ?? 0),
    minuteSeries: days.map((day) => Math.round(day?.recordedMinutes ?? 0)),
  };
}

/** A tile as on the Dashboard: label, value, then a sparkline or share bar. */
function Kpi({
  label,
  value,
  context,
  accessory,
}: {
  label: string;
  value: ReactNode;
  context: ReactNode;
  accessory?: ReactNode;
}) {
  return (
    <div className={styles.kpi}>
      <dt>{label}</dt>
      <dd>
        <b>{value}</b>
        {accessory ? (
          <span className={styles.kpiAccessory}>{accessory}</span>
        ) : null}
      </dd>
      <dd className={styles.kpiContext}>{context}</dd>
    </div>
  );
}

function OverviewPanel({
  activity,
  members,
  memberCount,
  team,
  retry,
  analysed,
  onInvite,
}: {
  activity: Live<OrgActivity>;
  members: Live<OrgMember[]>;
  memberCount: number | null;
  team: boolean;
  retry: () => void;
  /** Calls analysed across the organisation; owners and admins only. */
  analysed: ReactNode;
  /** Opens Members, where owners and admins invite people. */
  onInvite: () => void;
}) {
  if (activity.status === "loading")
    return (
      <div
        className={styles.skeleton}
        role="status"
        aria-busy="true"
        aria-label="Loading activity"
      >
        <SkeletonBlocks team={team} />
      </div>
    );
  if (activity.status !== "ready")
    return (
      <div className={styles.overview}>
        <section className={styles.state}>
          <h2>
            {activity.status === "off"
              ? "Activity is not available on this server yet"
              : "Activity could not be loaded"}
          </h2>
          <p>Calls, minutes and reports for the last 30 days appear here.</p>
          {activity.status === "error" ? (
            <button
              data-sx-feature="org_overview_retry"
              type="button"
              className={styles.secondary}
              onClick={retry}
            >
              <RefreshCw size={14} aria-hidden="true" />
              Try again
            </button>
          ) : null}
        </section>
        {analysed}
      </div>
    );

  // Nothing yet: one Get started panel instead of zero tiles and empty tables.
  if (totalCalls(activity.value) === 0)
    return (
      <div className={styles.overview}>
        <GetStarted
          team={team}
          alone={memberCount !== null && memberCount <= 1}
          onInvite={onInvite}
        />
        {analysed}
      </div>
    );

  return (
    <div className={styles.overview}>
      <SectionBoundary name="Last 30 days">
        <PeriodStrip
          activity={activity.value}
          memberCount={memberCount}
          team={team}
        />
      </SectionBoundary>

      <div className={styles.columns} data-team={team ? "" : undefined}>
        <SectionBoundary name={team ? "Team calls" : "Your calls"}>
          <CallsTable
            calls={activity.value.calls}
            total={totalCalls(activity.value)}
            team={team}
          />
        </SectionBoundary>
        {team ? (
          <SectionBoundary name="Calls by person">
            <PeopleActivity activity={activity.value} members={members} />
          </SectionBoundary>
        ) : null}
      </div>
      {team ? (
        <SectionBoundary name="What keeps coming up">
          <TeamPatternsSection calls={activity.value.calls} />
        </SectionBoundary>
      ) : null}
      {analysed}
    </div>
  );
}

function PeriodStrip({
  activity,
  memberCount,
  team,
}: {
  activity: OrgActivity;
  memberCount: number | null;
  team: boolean;
}) {
  const totals = summarise(activity);
  return (
    <section className={styles.section} aria-labelledby="org-period">
      <div className={styles.sectionHead}>
        <h2 id="org-period">Last 30 days</h2>
        <span>
          {team
            ? "Everyone in the organisation"
            : "Your calls in this organisation"}
        </span>
      </div>
      <dl className={styles.strip} data-columns={team ? 4 : 3}>
        <Kpi
          label="Calls"
          value={totals.calls}
          context={totals.calls === 1 ? "call saved" : "calls saved"}
          accessory={
            <Spark
              values={totals.series}
              label={`Calls per day, last 14 days: ${totals.series.join(", ")}`}
            />
          }
        />
        <Kpi
          label="Minutes recorded"
          value={minutes(totals.minutes)}
          context="length of those calls"
          accessory={
            <Spark
              values={totals.minuteSeries}
              label={`Minutes recorded per day, last 14 days: ${totals.minuteSeries.join(", ")}`}
            />
          }
        />
        <Kpi
          label="Reports ready"
          value={totals.reports}
          context={`of ${totals.calls} ${totals.calls === 1 ? "call" : "calls"}`}
          accessory={
            totals.calls > 0 ? (
              <span className={styles.kpiShare}>
                <Meter
                  value={totals.reports}
                  max={totals.calls}
                  label={`${Math.round((totals.reports / totals.calls) * 100)}% of calls have a ready report`}
                />
              </span>
            ) : null
          }
        />
        {team ? (
          <Kpi
            label="People with calls"
            value={totals.people}
            context={
              memberCount !== null
                ? `of ${memberCount} ${memberCount === 1 ? "member" : "members"}`
                : "members"
            }
            accessory={
              memberCount ? (
                <span className={styles.kpiShare}>
                  <Meter
                    value={totals.people}
                    max={memberCount}
                    label={`${totals.people} of ${memberCount} members made calls`}
                  />
                </span>
              ) : null
            }
          />
        ) : null}
      </dl>
    </section>
  );
}

function CallsTable({
  calls,
  total,
  team,
}: {
  calls: ActivityCall[];
  total: number;
  team: boolean;
}) {
  const [all, setAll] = useState(false);
  const dates = useDisplayDates();
  const shown = all ? calls : calls.slice(0, CALLS_SHOWN);
  const title = team ? "Team calls" : "Your calls";
  return (
    <section className={styles.section} aria-labelledby="org-calls">
      <div className={styles.sectionHead}>
        <h2 id="org-calls">
          {title}
          <span className={styles.count}>{total}</span>
        </h2>
        <Link
          data-sx-feature="org_organisation_calls_open"
          className={styles.textLink}
          href="/analysis/calls"
          prefetch={false}
        >
          Open {CALLS_PAGE_NAME}
        </Link>
      </div>
      {calls.length === 0 ? (
        <div className={styles.empty}>
          <b>No calls in the last 30 days</b>
          <p>
            {team
              ? "Calls saved by anyone in the organisation appear here with their report status."
              : "Your calls in this organisation appear here with their report status."}
          </p>
          <Link
            data-sx-feature="org_organisation_analyse_a_call"
            className={styles.secondary}
            href={newCallHref("/")}
          >
            <Plus size={14} aria-hidden="true" />
            Analyse a call
          </Link>
        </div>
      ) : (
        <div className={styles.surface}>
          <div className={styles.callTable} role="table" aria-label={title}>
            <div
              className={styles.callHead}
              role="row"
              data-team={team ? "" : undefined}
            >
              <span role="columnheader">Call</span>
              {team ? <span role="columnheader">Person</span> : null}
              <span role="columnheader">Date</span>
              <span role="columnheader" className={styles.num}>
                Length
              </span>
              <span role="columnheader">Report</span>
            </div>
            {shown.map((call) => {
              const submission = {
                id: call.id,
                createdAt: call.createdAt,
                durationSeconds: call.durationSeconds,
                state: call.state,
                hasReport: call.hasReport,
                label: null,
              };
              const person = call.ownerName ?? "Member";
              return (
                <Link
                  data-sx-feature="org_organisation_call"
                  key={call.id}
                  href={callHref(call.id)}
                  prefetch={false}
                  className={styles.callRow}
                  role="row"
                  data-team={team ? "" : undefined}
                >
                  <span role="cell" className={styles.callName}>
                    {call.label ? (
                      <b>{call.label}</b>
                    ) : (
                      <b data-unnamed="">
                        {unnamedCallName(call.createdAt, dates)}
                      </b>
                    )}
                    <small className={styles.callMeta}>
                      {team ? `${person} · ` : ""}
                      {callDate(call.createdAt, undefined, dates)}
                      {call.durationSeconds > 0
                        ? ` · ${formatClock(call.durationSeconds * 1000)}`
                        : ""}
                    </small>
                  </span>
                  {team ? (
                    <span role="cell" className={styles.callPerson}>
                      <i aria-hidden="true">{initials(person)}</i>
                      <span>{person}</span>
                    </span>
                  ) : null}
                  <span
                    role="cell"
                    className={styles.callDate}
                    title={new Intl.DateTimeFormat(dates.locale, {
                      dateStyle: "medium",
                      timeStyle: "short",
                      timeZone: dates.timeZone,
                    }).format(new Date(call.createdAt))}
                  >
                    {callDate(call.createdAt, undefined, dates)}
                  </span>
                  <span
                    role="cell"
                    className={`${styles.num} ${styles.callLength}`}
                  >
                    {call.durationSeconds > 0
                      ? formatClock(call.durationSeconds * 1000)
                      : "—"}
                  </span>
                  <span
                    role="cell"
                    className={styles.callStatus}
                    data-tone={callTone(submission)}
                  >
                    <i aria-hidden="true" />
                    {submissionState(submission)}
                  </span>
                </Link>
              );
            })}
          </div>
          {calls.length > CALLS_SHOWN ? (
            <button
              data-sx-feature="org_organisation_all"
              type="button"
              className={styles.more}
              aria-expanded={all}
              onClick={() => setAll(!all)}
            >
              {all ? "Show fewer" : `Show all ${calls.length} calls`}
              <ChevronDown size={14} aria-hidden="true" />
            </button>
          ) : null}
          {total > calls.length ? (
            <p className={styles.footnote}>
              Showing the latest {calls.length} of {total} calls.
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}

function PeopleActivity({
  activity,
  members,
}: {
  activity: OrgActivity;
  members: Live<OrgMember[]>;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  // Weekly bars need every call; the server lists up to 500 in 30 days.
  const complete =
    activity.calls.length >=
    activity.perRep.reduce((sum, rep) => sum + rep.calls, 0);
  const weekly = useMemo(() => callsPerWeek(activity.calls), [activity]);
  const rows = useMemo(() => {
    const directory = members.status === "ready" ? members.value : [];
    const reps = new Map(activity.perRep.map((rep) => [rep.personId, rep]));
    const last = new Map<string, string>();
    for (const call of activity.calls)
      if (!last.has(call.ownerPersonId))
        last.set(call.ownerPersonId, call.createdAt);
    const people = directory
      .filter((member) => member.status === "active")
      .map((member) => {
        const rep = reps.get(member.personId ?? "");
        return {
          id: member.personId as string,
          name: memberName(member),
          searchName: member.name ?? "",
          email: member.email,
          test: isTestEmail(member.email),
          calls: rep?.calls ?? 0,
          minutes: rep?.recordedMinutes ?? 0,
          reports: rep?.reportsReady ?? 0,
          lastCall: last.get(member.personId ?? "") ?? null,
        };
      });
    // Reps whose directory row is not readable still count; never drop calls.
    for (const rep of activity.perRep)
      if (!people.some((person) => person.id === rep.personId))
        people.push({
          id: rep.personId,
          name: rep.name || "Member",
          searchName: rep.name ?? "",
          email: null,
          test: false,
          calls: rep.calls,
          minutes: rep.recordedMinutes,
          reports: rep.reportsReady,
          lastCall: last.get(rep.personId) ?? null,
        });
    const names = new Map<string, number>();
    for (const person of people)
      names.set(person.name, (names.get(person.name) ?? 0) + 1);
    return people
      .map((person) => ({
        ...person,
        duplicate: (names.get(person.name) ?? 0) > 1,
      }))
      .sort(
        (a, b) =>
          Number(a.test) - Number(b.test) ||
          b.calls - a.calls ||
          b.minutes - a.minutes ||
          a.name.localeCompare(b.name),
      );
  }, [activity, members]);
  const active = rows.filter((row) => row.calls > 0 && !row.test);
  const quiet = rows.filter((row) => row.calls === 0 || row.test);
  const top = Math.max(1, ...rows.map((row) => row.calls));
  const topWeek = Math.max(1, ...[...weekly.values()].flat());
  const query = search.trim().toLocaleLowerCase();
  const allRows = [...active, ...quiet];
  const shown = query
    ? allRows.filter((row) =>
        row.searchName.toLocaleLowerCase().includes(query),
      )
    : open
      ? allRows
      : active;

  return (
    <section className={styles.section} aria-labelledby="org-people">
      <div className={styles.sectionHead}>
        <h2 id="org-people">Calls by person</h2>
        {complete ? <span>Bars: each of the last 4 weeks</span> : null}
      </div>
      <div className={styles.surface}>
        <div className={styles.peopleSearch}>
          <label className={styles.peopleSearchField}>
            <span>Search people</span>
            <input
              data-sx-feature="org_organisation_search"
              data-sx-search=""
              data-sx-results={shown.length}
              ref={searchInput}
              type="search"
              placeholder="Name"
              value={search}
              aria-describedby="org-people-count"
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <button
            data-sx-feature="org_organisation_clear_search"
            data-sx-clears="org_organisation_search"
            type="button"
            className={styles.secondary}
            disabled={search.length === 0}
            onClick={() => {
              setSearch("");
              searchInput.current?.focus();
            }}
          >
            Clear search
          </button>
          <span
            id="org-people-count"
            className={styles.peopleCount}
            role="status"
          >
            {query ? "Matches:" : "Showing"} {shown.length} of {rows.length}{" "}
            people
          </span>
        </div>
        {members.status === "loading" ? (
          <p className={styles.footnote}>Loading people…</p>
        ) : null}
        {query && shown.length === 0 ? (
          <p className={styles.footnote}>No people match this name.</p>
        ) : null}
        {!query && active.length === 0 && members.status !== "loading" ? (
          <p className={styles.footnote}>
            Nobody has saved a call in the last 30 days.
          </p>
        ) : null}
        <ul className={styles.people}>
          {shown.map((row) => (
            <li key={row.id} data-quiet={row.calls === 0 ? "" : undefined}>
              <Link
                data-sx-feature="org_organisation_test"
                href={personHref(row.id)}
                prefetch={false}
                className={styles.personRow}
              >
                <i className={styles.avatar} aria-hidden="true">
                  {initials(row.name)}
                </i>
                <span className={styles.personName}>
                  <b>
                    <span className={styles.nameText} title={row.name}>
                      {row.name}
                    </span>
                    {row.test ? <span className={styles.tag}>Test</span> : null}
                  </b>
                  {row.duplicate && row.email ? (
                    <small>
                      <Address value={row.email} />
                    </small>
                  ) : null}
                </span>
                {complete ? (
                  <WeekBars
                    name={row.name}
                    weeks={weekly.get(row.id) ?? [0, 0, 0, 0]}
                    top={topWeek}
                  />
                ) : (
                  <span className={styles.personBar} aria-hidden="true">
                    <i style={{ width: `${(row.calls / top) * 100}%` }} />
                  </span>
                )}
                <span className={styles.personFigures}>
                  <b>
                    {row.calls} {row.calls === 1 ? "call" : "calls"}
                  </b>
                  <small>
                    {row.calls > 0
                      ? `${minutes(row.minutes)} min · ${row.reports} ${row.reports === 1 ? "report" : "reports"}`
                      : "No calls"}
                  </small>
                </span>
              </Link>
            </li>
          ))}
        </ul>
        {!query && quiet.length > 0 ? (
          <button
            data-sx-feature="org_organisation_show_only_people_with"
            type="button"
            className={styles.more}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open
              ? "Show only people with calls"
              : `${quiet.length} more ${quiet.length === 1 ? "person" : "people"} with no calls or test accounts`}
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** Each person's calls in the last four 7-day weeks, oldest first. */
function callsPerWeek(calls: ActivityCall[]) {
  const now = Date.now();
  const out = new Map<string, number[]>();
  for (const call of calls) {
    const age = Math.floor((now - Date.parse(call.createdAt)) / WEEK_MS);
    if (age > 3) continue;
    const weeks = out.get(call.ownerPersonId) ?? [0, 0, 0, 0];
    weeks[3 - Math.max(0, age)] += 1;
    out.set(call.ownerPersonId, weeks);
  }
  return out;
}

/** Calls in each of the last four 7-day weeks, oldest first; this week solid. */
function WeekBars({
  name,
  weeks,
  top,
}: {
  name: string;
  weeks: number[];
  top: number;
}) {
  const label = `${name}: ${weeks.join(", ")} calls per week, oldest first; this week ${weeks[3]}`;
  return (
    <span className={styles.weeks} role="img" aria-label={label} title={label}>
      {weeks.map((count, index) => (
        <i
          key={index}
          data-zero={count === 0 ? "" : undefined}
          style={{
            height: `${count === 0 ? 0 : Math.max(18, (count / top) * 100)}%`,
          }}
        />
      ))}
    </span>
  );
}

/** Typed as shown, ignoring case and extra spaces (the server checks the same). */
export const sameName = (typed: string, name: string) =>
  typed.trim().replace(/\s+/g, " ").toLowerCase() ===
  name.trim().replace(/\s+/g, " ").toLowerCase();

/** The invitation for a chat: the same link as in its mail. It opens for the
 *  invited address only, so the chat says to sign in with that. */
export const inviteWords = (organisation: string, inviteId: string): string =>
  `Join ${organisation} on Sales XRay: ${window.location.origin}/organisation/invites?invite_id=${inviteId}\nSign in with the email address the invitation was sent to.`;

/** One action in a member's More sheet. */
type MemberAction = {
  key: string;
  label: string;
  icon: ReactNode;
  tone: "accent" | "bad";
  run?: () => void;
  /** Opens this address instead. */
  href?: string;
};

/** Three sellers or more, and nobody who is, or is invited as, their manager. */
export const needsManager = (
  rows: readonly Pick<OrgMember, "role" | "status" | "email">[],
): boolean => {
  const real = rows.filter((row) => !isTestEmail(row.email));
  return (
    real.filter((row) => row.role === "member" && row.status === "active")
      .length >= 3 && !real.some((row) => row.role === "manager")
  );
};

function MembersPanel({
  members,
  reload,
  canManage,
  seesTeam = canManage,
  isOwner,
  viewerRole = null,
  orgName = "",
  yourPersonId,
  onMissing,
  inviteBlocked = null,
  inviteOnOpen = false,
  onInviteOpened,
  capture = null,
}: {
  /** Each person's phone, by person id (Sellers' phones), when it was read. */
  capture?: ReadonlyMap<string, CaptureTeamRow> | null;
  members: Live<OrgMember[]>;
  reload: () => void;
  canManage: boolean;
  /** Sees everyone's row (team.view), not only their own. */
  seesTeam?: boolean;
  isOwner: boolean;
  /** Your role here: what you may give, change or remove (roles.ts rolesToGive). */
  viewerRole?: OrgRole | null;
  /** Typed to confirm an ownership transfer. */
  orgName?: string;
  yourPersonId: string | null;
  onMissing: () => void;
  /** Why no invite can go out now (no free seat), or null. */
  inviteBlocked?: string | null;
  /** Opens the invite sheet as the panel shows (Overview's Invite people). */
  inviteOnOpen?: boolean;
  onInviteOpened?: () => void;
}) {
  const router = useOptionalRouter();
  const [email, setEmail] = useState("");
  // Invite is its own sheet, opened from the + by People (owner's bug 185,
  // 6 Nov 2026: "just a plus, for giving you a nicer pop-up way to invite
  // people"), not a form above the list.
  const [inviting, setInviting] = useState(inviteOnOpen && canManage);
  // Home's "Invite a seller" opens the form once this person may invite,
  // even when the organisation arrives after the page (bug review, 12 Dec
  // 2026): the ask is kept until then.
  const [askAnswered, setAskAnswered] = useState(inviteOnOpen && canManage);
  if (inviteOnOpen && canManage && !askAnswered) {
    setAskAnswered(true);
    setInviting(true);
  }
  useEffect(() => {
    if (inviteOnOpen && canManage) onInviteOpened?.();
  }, [inviteOnOpen, canManage, onInviteOpened]);
  // Photos, titles and teams from the organisation's Pulse link, when it has one.
  const [pulsePeople, setPulsePeople] = useState<Record<string, PulsePerson>>(
    {},
  );
  useEffect(() => {
    const controller = new AbortController();
    readPulsePeople(controller.signal).then(setPulsePeople, () => undefined);
    return () => controller.abort();
  }, []);
  const [newRole, setNewRole] = useState<OrgRole>("member");
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState("");
  const [confirming, setConfirming] = useState<{
    message: string;
    verb: string;
    danger?: boolean;
    /** What happens, one line each (an ownership transfer). */
    points?: string[];
    /** A name that must be typed before the change goes ahead. */
    typeName?: string;
    action: (typed: string) => Promise<unknown>;
    added?: boolean;
  } | null>(null);
  const [typed, setTyped] = useState("");
  // One person's row actions (make owner, remove, revoke), in one More sheet
  // instead of icons beside the role (owner bugs #182, #185).
  const [more, setMore] = useState<{
    name: string;
    actions: MemberAction[];
  } | null>(null);
  const [shownMore, setShownMore] = useState(more);
  // Whose role is being changed, from their row.
  const [roleFor, setRoleFor] = useState<{
    personId: string;
    name: string;
    role: OrgRole;
  } | null>(null);
  const [shownRoleFor, setShownRoleFor] = useState(roleFor);
  if (roleFor && roleFor !== shownRoleFor) setShownRoleFor(roleFor);
  const desk = useDesk();
  // Leave from a phone's ⋯, on the revision it was opened with.
  const [leaveFor, setLeaveFor] = useState<{
    value: Availability;
    self: boolean;
  } | null>(null);
  if (more && more !== shownMore) setShownMore(more);
  // The confirmation keeps its words while its sheet slides away.
  const [shownConfirm, setShownConfirm] = useState(confirming);
  if (confirming && confirming !== shownConfirm) setShownConfirm(confirming);
  // Who you may invite, change or remove (the server's rule, team audit B2-B4).
  const giver = viewerRole ?? (isOwner ? "owner" : canManage ? "admin" : null);
  const giveable = rolesToGive(giver);
  const additionRole = giveable.includes(newRole) ? newRole : "member";
  // Invites whose link ran out (team audit B5b): shown as Expired, with Resend.
  const [expired, setExpired] = useState<ExpiredInvite[]>([]);
  useEffect(() => {
    if (!canManage) return;
    const controller = new AbortController();
    readExpiredInvites(controller.signal).then(setExpired, () => undefined);
    return () => controller.abort();
  }, [canManage, members]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    dismissNotice(ACTION_NOTICE);
    try {
      await action();
      reload();
      return true;
    } catch (error) {
      if (noOrganisationSelected(error)) onMissing();
      else
        notify({
          id: ACTION_NOTICE,
          tone: "error",
          title: "That change was not saved.",
          message:
            error instanceof OrgApiError
              ? error.message
              : "Check your connection and try again.",
        });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    const address = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setInvalid("Enter a full email address.");
      return;
    }
    setInvalid("");
    // The invite sheet is the deliberate step (it shows the role's hint), so
    // its Invite sends, with no second sheet to confirm (owner's bug 185).
    void run(async () => {
      const answer = await addMember(address, additionRole);
      // Older servers add people at once; newer ones invite them.
      const invitedNow =
        !answer ||
        typeof answer !== "object" ||
        (answer as { status?: unknown }).status !== "active";
      notify({
        id: ACTION_NOTICE,
        tone: "success",
        title: invitedNow ? `${address} is invited` : `${address} was added`,
        message: invitedNow
          ? "When they sign in with this email, the invitation waits in their workspace menu."
          : undefined,
      });
    }).then((saved) => {
      if (!saved) return;
      setEmail("");
      setInviting(false);
    });
  };

  // Members' photos (v0.93), read once; initials while they load or when there are none.
  const [photos, setPhotos] = useState<Record<string, string>>({});
  useEffect(() => {
    const control = new AbortController();
    void readMemberPhotos(control.signal).then(setPhotos);
    return () => control.abort();
  }, []);
  // Without a photo, someone's character: the face the header, Profile and
  // Leads already show for them, not their initials here (owner, 10 Dec 2026:
  // profile pictures "don't show well"). Initials until the characters load.
  const characters = useCharacters(process.env.NODE_ENV !== "test");
  const faceOf = (personId: string | null) =>
    memberFace(personId, photos, characters);
  const rows =
    members.status === "ready"
      ? members.value
          .filter((member) => seesTeam || member.personId === yourPersonId)
          .sort(
            (a, b) =>
              Number(isTestEmail(a.email)) - Number(isTestEmail(b.email)) ||
              ORG_ROLES.indexOf(a.role) - ORG_ROLES.indexOf(b.role) ||
              Number(a.status === "invited") - Number(b.status === "invited") ||
              memberName(a).localeCompare(memberName(b)),
          )
      : [];
  const disabled =
    !canManage || busy || confirming !== null || members.status !== "ready";
  // Removing someone or revoking an invite stays open: that frees a seat.
  const addDisabled = disabled || Boolean(inviteBlocked);
  const invited =
    rows.filter((member) => member.status === "invited").length +
    (canManage ? expired.length : 0);
  // People or Invites (sx-redesign board, owner 21 Nov 2026): one list at a
  // time. Someone who can't manage sees only their own row.
  const [list, setList] = useState<"people" | "invites">("people");
  const shownRows = canManage
    ? rows.filter(
        (member) => (list === "invites") === (member.status === "invited"),
      )
    : rows;
  const [rolesOpen, setRolesOpen] = useState(false);
  const [availability, setAvailability] = useState<Map<string, Availability>>(
    new Map(),
  );
  const [leaveFailed, setLeaveFailed] = useState(false);
  const [leaveVersion, setLeaveVersion] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const load = () => {
      const request = seesTeam
        ? readAvailability(controller.signal).then((value) => value.people)
        : readMyAvailability(controller.signal).then((value) => [value]);
      void request
        .then((people) => {
          if (!controller.signal.aborted) {
            setAvailability(
              new Map(people.map((value) => [value.person_id, value])),
            );
            setLeaveFailed(false);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) setLeaveFailed(true);
        });
    };
    load();
    const stop = everyWhileSeen(load, 60000);
    return () => {
      controller.abort();
      stop();
    };
  }, [seesTeam, leaveVersion]);
  // Who isn't taking leads today (the lead desk's own switch), for managers.
  const [reps, setReps] = useState<Map<string, RepView> | null>(null);
  useEffect(() => {
    if (!canManage) return;
    const controller = new AbortController();
    readTeam(controller.signal).then(
      (team) => setReps(new Map(team.reps.map((rep) => [rep.person_id, rep]))),
      () => undefined,
    );
    return () => controller.abort();
  }, [canManage]);
  const awayNames = reps
    ? rows
        .filter(
          (member) =>
            member.status === "active" &&
            reps.get(member.personId)?.available === false,
        )
        .map((member) => memberName(member).split(/\s+/)[0])
    : [];

  // Whoever adds people has a row above the list: its room is kept while the
  // list loads, so nothing moves down when it is here.
  const adds = useCanHere()("members.manage") === true;

  return (
    <section className={family.stack} aria-labelledby="org-members">
      <h2 id="org-members" className={styles.srOnly}>
        People
      </h2>
      <div className={family.toolbar}>
        {canManage && members.status === "ready" ? (
          <PillSwitch
            label="People or invites"
            value={list}
            onChange={setList}
            options={[
              { key: "people", label: `People (${rows.length - invited})` },
              {
                key: "invites",
                label: invited ? `Invites (${invited})` : "Invites",
              },
            ]}
          />
        ) : (
          <span
            className={
              adds && members.status === "loading"
                ? styles.toolbarWait
                : undefined
            }
          />
        )}
        {canManage ? (
          <button
            data-sx-feature="org_organisation_invite_people"
            type="button"
            className={family.neutral}
            aria-label="Invite people"
            disabled={members.status !== "ready"}
            onClick={() => setInviting(true)}
          >
            <Plus size={16} aria-hidden="true" />
            Invite
          </button>
        ) : null}
      </div>
      <div className={family.card}>
        {!canManage && members.status === "ready" ? (
          <p className={`${family.note} ${styles.cardNote}`}>
            {seesTeam
              ? "Only owners and admins add people or change roles."
              : "You see only yourself here. Owners and admins add people and change roles."}
          </p>
        ) : null}

        <Sheet
          data-sx-feature="org_organisation_invite_people_sheet"
          open={inviting}
          onClose={() => setInviting(false)}
          title="Invite people"
          wide="center"
        >
          <form className={styles.inviteForm} onSubmit={add} noValidate>
            <label
              className={styles.field}
              data-invalid={invalid ? "" : undefined}
            >
              <UserPlus size={15} aria-hidden="true" />
              <input
                data-sx-feature="org_organisation_email_to_invite"
                type="email"
                placeholder="Their email address"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  setInvalid("");
                }}
                disabled={addDisabled}
                aria-label="Email to invite"
                aria-describedby={
                  invalid
                    ? "org-add-error"
                    : inviteBlocked
                      ? "org-add-blocked"
                      : undefined
                }
              />
            </label>
            <span className={styles.inviteLabel}>What they will do</span>
            <RoleChoices
              feature="org_organisation_role_for_the_new"
              label="Role for the new person"
              roles={giveable}
              value={additionRole}
              disabled={addDisabled}
              onChoose={setNewRole}
            />
            {inviteBlocked && !invalid ? (
              <small
                id="org-add-blocked"
                className={styles.fieldNote}
                role="status"
              >
                {inviteBlocked}
              </small>
            ) : null}
            {inviteBlocked && !invalid ? (
              <Link
                data-sx-feature="org_organisation_plan_open"
                className={styles.seatsLink}
                href="/settings/plan"
              >
                See seats in Plan &amp; billing
              </Link>
            ) : null}
            {invalid ? (
              <small
                id="org-add-error"
                className={styles.fieldError}
                role="alert"
              >
                {invalid}
              </small>
            ) : null}
            <button
              data-sx-feature="org_organisation_invite"
              data-sx-kind="submit"
              type="submit"
              className={styles.primary}
              disabled={addDisabled}
            >
              {busy ? "Sending…" : "Invite"}
            </button>
          </form>
        </Sheet>

        <Sheet
          data-sx-feature="org_organisation_sheet"
          open={more !== null}
          onClose={() => setMore(null)}
          title={shownMore ? <NameOrAddress value={shownMore.name} /> : ""}
          wide="center"
        >
          {shownMore ? (
            <ActionList label={`Actions for ${shownMore.name}`}>
              {shownMore.actions.map((item) => (
                <ActionRow
                  data-sx-feature="org_member_menu_action"
                  key={item.key}
                  icon={item.icon}
                  tone={item.tone}
                  title={item.label}
                  chevron={false}
                  href={item.href}
                  disabled={busy || confirming !== null}
                  onClick={() => {
                    setMore(null);
                    item.run?.();
                  }}
                />
              ))}
            </ActionList>
          ) : null}
        </Sheet>

        <Sheet
          data-sx-feature="org_organisation_change_role_sheet"
          open={roleFor !== null}
          onClose={() => setRoleFor(null)}
          title="Change role"
          description={shownRoleFor?.name}
          wide="center"
        >
          {shownRoleFor ? (
            <RoleChoices
              feature="org_organisation_change_role"
              label={`Role for ${shownRoleFor.name}`}
              roles={giveable}
              value={shownRoleFor.role}
              current={shownRoleFor.role}
              disabled={busy}
              onChoose={(role) => {
                const { personId, name } = shownRoleFor;
                setRoleFor(null);
                setConfirming({
                  message: `Make ${name} ${ROLE_LABEL[role].toLowerCase()}?`,
                  points: [ROLE_HINT[role]],
                  verb: "Change role",
                  action: async () => {
                    await changeRole(personId, role);
                    notify({
                      id: ACTION_NOTICE,
                      tone: "success",
                      title: `${name} is now ${ROLE_LABEL[role]}`,
                      timeout: 4000,
                    });
                  },
                });
              }}
            />
          ) : null}
        </Sheet>

        {leaveFor ? (
          <LeaveForm
            value={leaveFor.value}
            self={leaveFor.self}
            close={() => setLeaveFor(null)}
            changed={(value) => {
              setAvailability((previous) =>
                new Map(previous).set(value.person_id, value),
              );
              setLeaveVersion((count) => count + 1);
            }}
          />
        ) : null}

        {/* Design system v2: a member change is confirmed in a sheet, a
            card in the middle on computers and from the bottom on phones. */}
        <Sheet
          data-sx-feature="org_organisation_confirm_member_change_sheet"
          open={confirming !== null}
          onClose={() => {
            if (!busy) setConfirming(null);
          }}
          title="Confirm member change"
          hideTitle
          closeButton={false}
          wide="center"
          footer={
            <div className={styles.confirmActions}>
              <button
                data-sx-feature="org_organisation_cancel"
                type="button"
                className={styles.ghost}
                disabled={busy}
                onClick={() => setConfirming(null)}
              >
                Cancel
              </button>
              <button
                data-sx-feature="org_organisation_danger"
                type="button"
                className={
                  shownConfirm?.danger ? styles.danger : styles.primary
                }
                disabled={
                  busy ||
                  !confirming ||
                  (confirming.typeName !== undefined &&
                    (!confirming.typeName ||
                      !sameName(typed, confirming.typeName)))
                }
                onClick={() => {
                  const current = confirming;
                  if (!current) return;
                  void run(() => current.action(typed)).then((saved) => {
                    if (saved) {
                      if (current.added) setEmail("");
                      setConfirming(null);
                    }
                  });
                }}
              >
                {busy ? "Saving…" : shownConfirm?.verb}
              </button>
            </div>
          }
        >
          <p className={styles.confirmMessage}>{shownConfirm?.message}</p>
          {shownConfirm?.points ? (
            <ul className={styles.footnote}>
              {shownConfirm.points.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
          ) : null}
          {shownConfirm?.typeName !== undefined ? (
            <label className={styles.field}>
              <span className={styles.footnote}>
                Type <strong>{shownConfirm.typeName}</strong> to confirm
              </span>
              <input
                data-sx-feature="org_organisation_organisation_name"
                value={typed}
                autoComplete="off"
                spellCheck={false}
                aria-label="Organisation name"
                onChange={(event) => setTyped(event.target.value)}
              />
            </label>
          ) : null}
        </Sheet>

        <div
          className={`${family.plainList} ${styles.teamList}`}
          role="table"
          aria-label="People"
        >
          {shownRows.map((member) => {
            const isYou =
              member.personId !== null && member.personId === yourPersonId;
            const name = memberName(member);
            const manageable =
              canManage &&
              !isYou &&
              member.role !== "owner" &&
              (member.status === "invited" || mayManage(giver, member.role));
            // The same actions, checks and confirmations as before; only
            // where they sit changed (owner bugs #182, #185).
            const actions: MemberAction[] = [];
            if (manageable && member.status === "active")
              actions.push({
                key: "role",
                label: "Change role",
                icon: <UserCog size={20} />,
                tone: "accent",
                run: () =>
                  setRoleFor({
                    personId: member.personId,
                    name,
                    role: member.role,
                  }),
              });
            if (manageable && isOwner && member.status === "active")
              actions.push({
                key: "owner",
                label: "Make owner",
                icon: <Crown size={20} />,
                tone: "accent",
                run: async () => {
                  // Several owners: their own screen. An older server knows
                  // one owner only, so there it is passed on, as before.
                  const several = await readOwners().catch(() => undefined);
                  if (several) {
                    const there = screenHref("owner", member.personId);
                    if (router) router.push(there);
                    else window.location.assign(there);
                    return;
                  }
                  if (several === undefined) {
                    notify({
                      id: ACTION_NOTICE,
                      tone: "error",
                      title: "That did not open",
                      message: "Check your connection and try again.",
                    });
                    return;
                  }
                  setTyped("");
                  setConfirming({
                    message: `Make ${name} the owner of ${orgName}?`,
                    points: [
                      `${name} gets everything, including billing.`,
                      "You become an admin.",
                      `Only ${name} can give ownership back.`,
                      "You both get an email.",
                    ],
                    typeName: orgName,
                    verb: "Make owner",
                    danger: true,
                    action: (confirmName) =>
                      transferOwnership(member.personId, confirmName),
                  });
                },
              });
            if (
              manageable &&
              member.status === "invited" &&
              mayManage(giver, member.role)
            )
              actions.push({
                key: "resend",
                label: "Resend invite",
                icon: <Send size={20} />,
                tone: "accent",
                run: () =>
                  void run(async () => {
                    await resendInvite(member.inviteId);
                    notify({
                      id: ACTION_NOTICE,
                      tone: "success",
                      title: `Invite sent again to ${member.email ?? name}`,
                      message: "The new link works for 7 days.",
                    });
                  }),
              });
            // The mail is easily missed; the same invitation, where they do look.
            if (
              manageable &&
              member.status === "invited" &&
              mayManage(giver, member.role)
            )
              actions.push({
                key: "whatsapp",
                label: "Send on WhatsApp",
                icon: <WhatsAppLogo size={20} />,
                tone: "accent",
                run: () => {
                  window.open(
                    whatsappHref("", inviteWords(orgName, member.inviteId)),
                    "_blank",
                    "noopener",
                  );
                },
              });
            // An invite is taken back by whoever may give its role.
            if (
              manageable &&
              (member.status !== "invited" || mayManage(giver, member.role))
            )
              actions.push(
                member.status === "invited"
                  ? {
                      key: "revoke",
                      label: "Revoke invite",
                      icon: <X size={20} />,
                      tone: "bad",
                      run: () =>
                        setConfirming({
                          message: `Revoke the invite for ${name}? Its seat becomes free for someone else.`,
                          verb: "Revoke invite",
                          danger: true,
                          action: () => revokeInvite(member.inviteId),
                        }),
                    }
                  : {
                      key: "remove",
                      label: "Remove",
                      icon: <Trash2 size={20} />,
                      tone: "bad",
                      run: () =>
                        setConfirming({
                          message: `Remove ${name} from the organisation? Their API keys stop working and their seat becomes free; their leads stay as they are. Their calls stay with the organisation.`,
                          verb: "Remove",
                          danger: true,
                          action: () => removeMember(member.personId),
                        }),
                    },
              );
            const phone = member.personId
              ? (capture?.get(member.personId) ?? null)
              : null;
            const badge = phone ? phoneChip(phone) : null;
            const leave = member.personId
              ? availability.get(member.personId)
              : undefined;
            const away =
              leave?.state === "on_leave" || leave?.state === "scheduled";
            const openLeads =
              leave && seesTeam
                ? {
                    words: `${leave.assigned_leads} open ${leave.assigned_leads === 1 ? "lead" : "leads"}`,
                    href: `/leads?who=team&side=inbound&stage=open&seller=${encodeURIComponent(leave.person_id)}`,
                  }
                : null;
            const leaveAction: MemberAction | null =
              leave && leave.can_edit !== false && (isYou || canManage)
                ? {
                    key: "leave",
                    label: away ? "Manage leave" : "Schedule leave",
                    icon: <CalendarOff size={20} />,
                    tone: "accent",
                    run: () => setLeaveFor({ value: leave, self: isYou }),
                  }
                : null;
            const profileAction: MemberAction | null = isYou
              ? {
                  key: "profile",
                  label: "Edit your profile",
                  icon: <Pencil size={20} />,
                  tone: "accent",
                  run: () => openSettings("profile"),
                }
              : null;
            if (!desk) {
              const extra: MemberAction[] = [];
              if (profileAction) extra.push(profileAction);
              if (openLeads)
                extra.push({
                  key: "leads",
                  // Their list holds won and lost leads too: no count to disagree with.
                  label: "See their leads",
                  icon: <Users size={20} />,
                  tone: "accent",
                  href: openLeads.href,
                });
              if (leaveAction) extra.push(leaveAction);
              const all = [...extra, ...actions];
              return (
                <PhoneMember
                  key={`${member.status}:${member.personId ?? member.inviteId}`}
                  face={
                    <Initials
                      name={name}
                      id={member.personId ?? member.inviteId}
                      photo={faceOf(member.personId)}
                    />
                  }
                  name={name}
                  href={personHref(member.personId ?? member.inviteId)}
                  you={isYou}
                  sub={[
                    ROLE_LABEL[member.role],
                    member.status === "invited"
                      ? "invited"
                      : away && leave
                        ? leaveLine(leave)
                        : openLeads?.words,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  away={away}
                  phone={member.status === "invited" ? null : badge}
                  invited={member.status === "invited"}
                  disabled={busy || confirming !== null}
                  onMore={
                    all.length > 0
                      ? () => setMore({ name, actions: all })
                      : undefined
                  }
                />
              );
            }
            return (
              <div
                key={`${member.status}:${member.personId ?? member.inviteId}`}
                className={`${family.row} ${family.personRow} ${styles.teamRow}`}
                role="row"
                data-invited={member.status === "invited" ? "" : undefined}
                data-you={isYou ? "" : undefined}
              >
                <Initials
                  name={name}
                  id={member.personId ?? member.inviteId}
                  photo={faceOf(member.personId)}
                />
                <div role="cell" className={family.rowText}>
                  <span className={styles.memberName}>
                    <Link
                      data-sx-feature="org_organisation_member"
                      href={personHref(member.personId ?? member.inviteId)}
                      prefetch={false}
                      className={`${family.rowTitle} ${styles.memberLink}`}
                    >
                      <PersonDisplayName name={name} />
                    </Link>
                    {isYou ? <span className={styles.you}>(you)</span> : null}
                    {member.status === "invited" ? null : (
                      <span
                        className={family.chip}
                        data-role={member.role}
                        data-tone={member.role === "owner" ? "info" : undefined}
                      >
                        {member.role === "owner" ? (
                          <Crown size={12} aria-hidden="true" />
                        ) : null}
                        {ROLE_LABEL[member.role]}
                      </span>
                    )}
                    {isTestEmail(member.email) ? (
                      <span className={family.chip}>Test</span>
                    ) : null}
                  </span>
                  <small
                    className={`${family.rowSub} ${styles.memberSub}`}
                    data-away={away ? "" : undefined}
                  >
                    {away && leave
                      ? leaveLine(leave)
                      : member.status === "invited"
                        ? [
                            ROLE_LABEL[member.role],
                            member.name ? member.email : null,
                            "Has not joined yet",
                          ]
                            .filter(Boolean)
                            .join(" · ")
                        : (member.personId &&
                            [
                              pulsePeople[member.personId]?.title,
                              pulsePeople[member.personId]?.team,
                            ]
                              .filter(Boolean)
                              .join(", ")) ||
                          member.email}
                  </small>
                </div>
                <span role="cell" className={styles.teamSide}>
                  {openLeads ? (
                    <Link
                      data-sx-feature="org_member_leads_open"
                      href={openLeads.href}
                      prefetch={false}
                      className={styles.teamLeads}
                      aria-label={`See ${openLeads.words} of ${name}`}
                    >
                      {openLeads.words}
                    </Link>
                  ) : null}
                  {member.status === "invited" ? (
                    <span className={family.chip} data-tone="info">
                      Invited
                    </span>
                  ) : badge ? (
                    <span className={family.chip} data-tone={badge.tone}>
                      {badge.label}
                    </span>
                  ) : null}
                </span>
                <span className={styles.teamEnd}>
                  {isYou && !leaveAction ? (
                    // Everyone keeps their own name, phone and photo current.
                    <button
                      data-sx-feature="org_organisation_edit_your_profile"
                      type="button"
                      className={styles.icon}
                      title="Edit your profile"
                      aria-label="Edit your profile"
                      onClick={() => openSettings("profile")}
                    >
                      <Pencil size={15} />
                    </button>
                  ) : leaveAction || actions.length > 0 ? (
                    <button
                      data-sx-feature="org_member_menu_open"
                      type="button"
                      className={styles.icon}
                      title="More"
                      aria-label={`More actions for ${name}`}
                      aria-haspopup="dialog"
                      disabled={busy || confirming !== null}
                      onClick={() =>
                        setMore({
                          name,
                          actions: [
                            ...(profileAction ? [profileAction] : []),
                            ...(leaveAction ? [leaveAction] : []),
                            ...actions,
                          ],
                        })
                      }
                    >
                      <Ellipsis size={18} aria-hidden="true" />
                    </button>
                  ) : (
                    <ChevronRight
                      className={family.chevron}
                      aria-hidden="true"
                    />
                  )}
                </span>
              </div>
            );
          })}
          {canManage && list === "invites" && members.status === "ready"
            ? expired.map((invite) => {
                const may = mayManage(giver, invite.role);
                const actions: MemberAction[] = may
                  ? [
                      {
                        key: "resend",
                        label: "Resend invite",
                        icon: <Send size={20} />,
                        tone: "accent",
                        run: () =>
                          void run(async () => {
                            await resendInvite(invite.inviteId);
                            notify({
                              id: ACTION_NOTICE,
                              tone: "success",
                              title: `Invite sent again to ${invite.email}`,
                              message: "The new link works for 7 days.",
                            });
                          }),
                      },
                      {
                        key: "revoke",
                        label: "Remove from list",
                        icon: <X size={20} />,
                        tone: "bad",
                        run: () =>
                          void run(() => revokeInvite(invite.inviteId)),
                      },
                    ]
                  : [];
                if (!desk)
                  return (
                    <PhoneMember
                      key={`expired:${invite.inviteId}`}
                      face={
                        <Initials name={invite.email} id={invite.inviteId} />
                      }
                      name={invite.email}
                      sub={`${ROLE_LABEL[invite.role]} · invite expired`}
                      away
                      invited
                      disabled={busy || confirming !== null}
                      onMore={
                        actions.length > 0
                          ? () => setMore({ name: invite.email, actions })
                          : undefined
                      }
                    />
                  );
                return (
                  <div
                    key={`expired:${invite.inviteId}`}
                    className={`${family.row} ${family.personRow} ${styles.teamRow}`}
                    role="row"
                    data-invited=""
                  >
                    <Initials name={invite.email} id={invite.inviteId} />
                    <div role="cell" className={family.rowText}>
                      <span className={styles.memberName}>
                        <span className={family.rowTitle}>
                          <PersonDisplayName name={invite.email} />
                        </span>
                      </span>
                      <small className={`${family.rowSub} ${styles.memberSub}`}>
                        {ROLE_LABEL[invite.role]} · The link expired before they
                        joined
                      </small>
                    </div>
                    <span role="cell" className={styles.teamSide}>
                      <span className={family.chip} data-tone="amber">
                        Expired
                      </span>
                    </span>
                    <span className={styles.teamEnd}>
                      {actions.length > 0 ? (
                        <button
                          data-sx-feature="org_invite_menu_open"
                          type="button"
                          className={styles.icon}
                          title="More"
                          aria-label={`More actions for ${invite.email}`}
                          aria-haspopup="dialog"
                          disabled={busy || confirming !== null}
                          onClick={() =>
                            setMore({ name: invite.email, actions })
                          }
                        >
                          <Ellipsis size={18} aria-hidden="true" />
                        </button>
                      ) : null}
                    </span>
                  </div>
                );
              })
            : null}
          {members.status === "loading" ? (
            <div
              className={styles.rowSkeleton}
              role="status"
              aria-busy="true"
              aria-label="Loading members"
            >
              {/* The rows' own shape: a face, a name and the line under it. */}
              {[34, 46, 38, 42].map((width) => (
                <span key={width}>
                  <i />
                  <i style={{ inlineSize: `${width}%` }} />
                  <i style={{ inlineSize: `${width + 12}%` }} />
                </span>
              ))}
            </div>
          ) : members.status !== "ready" ? (
            <div className={styles.tableNote}>
              <span>Members could not be loaded.</span>
              <button
                data-sx-feature="org_members_retry"
                type="button"
                className={styles.secondary}
                onClick={reload}
              >
                <RefreshCw size={14} aria-hidden="true" />
                Try again
              </button>
            </div>
          ) : members.status === "ready" &&
            shownRows.length === 0 &&
            !(list === "invites" && canManage && expired.length) ? (
            <p className={`${family.note} ${styles.cardNote}`}>
              {list === "invites"
                ? "No invites waiting. Invite someone with the button above."
                : "No one here yet."}
            </p>
          ) : null}
        </div>
      </div>
      {/* Who isn't taking leads, said once for the list (sx-redesign fix
          round): each person's page says it too. */}
      {awayNames.length && list === "people" ? (
        <p className={family.note}>Not taking leads: {awayNames.join(", ")}</p>
      ) : null}
      {/* An owner who leads three sellers or more alone: once, quietly. */}
      {isOwner && list === "people" && needsManager(rows) ? (
        <div className={styles.managerHint}>
          <p className={family.note}>
            A sales manager can run the team for you, without billing or
            settings.
          </p>
          <button
            data-sx-feature="org_organisation_invite_manager"
            type="button"
            className={family.link}
            disabled={disabled}
            onClick={() => {
              setNewRole("manager");
              setInviting(true);
            }}
          >
            Invite a sales manager
          </button>
        </div>
      ) : null}
      {leaveFailed ? (
        <p role="status" className={family.note}>
          Availability could not be loaded.{" "}
          <button
            data-sx-feature="org_leave_state_retry"
            type="button"
            className={family.link}
            onClick={() => setLeaveVersion((value) => value + 1)}
          >
            Try again
          </button>
        </p>
      ) : null}
      <button
        data-sx-feature="org_organisation_who_can_do_what"
        type="button"
        className={family.link}
        onClick={() => setRolesOpen(true)}
      >
        <Info size={16} aria-hidden="true" />
        Who can do what
      </button>
      <Sheet
        data-sx-feature="org_organisation_who_can_do_what_sheet"
        open={rolesOpen}
        onClose={() => setRolesOpen(false)}
        title="Who can do what"
        wide="center"
      >
        <RoleGuide />
      </Sheet>
    </section>
  );
}

function CompanyPanel({
  org,
  isOwner,
  reload,
  details,
}: {
  org: Organisation | null;
  isOwner: boolean;
  reload: () => void;
  details: ReactNode;
}) {
  const desk = useDesk();
  const [domains, setDomains] = useState<string[]>(org?.verifiedDomains ?? []);
  const [autoJoin, setAutoJoin] = useState(org?.autoJoin ?? false);
  const [draft, setDraft] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );
  // What is saved now; Save domains shows only when the choice differs from it.
  const [saved, setSaved] = useState<{
    domains: string[];
    autoJoin: boolean;
  } | null>(null);
  const base = saved ?? {
    domains: org?.verifiedDomains ?? [],
    autoJoin: org?.autoJoin ?? false,
  };
  const changed =
    autoJoin !== base.autoJoin ||
    [...domains].sort().join(" ") !== [...base.domains].sort().join(" ");

  const addDomain = () => {
    const domain = draft.trim().toLowerCase().replace(/^@/, "");
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) || domains.includes(domain))
      return;
    setDomains([...domains, domain]);
    setDraft("");
    setState("idle");
  };

  const save = async () => {
    setState("saving");
    try {
      await saveDomains(domains, autoJoin);
      setSaved({ domains, autoJoin });
      setState("saved");
      reload();
    } catch {
      setState("error");
    }
  };

  const list = (
    <>
      <div className={styles.chips}>
        {domains.map((domain) => (
          <span key={domain} className={styles.chip}>
            <span>
              <SlideText>@{domain}</SlideText>
            </span>
            {isOwner ? (
              <button
                data-sx-feature="org_organisation_domains"
                type="button"
                aria-label={`Remove ${domain}`}
                onClick={() => {
                  setDomains(domains.filter((item) => item !== domain));
                  setState("idle");
                }}
              >
                <X size={12} />
              </button>
            ) : null}
          </span>
        ))}
        {domains.length === 0 ? (
          <span className={styles.muted}>No domains yet.</span>
        ) : null}
      </div>
      {isOwner ? (
        <div className={styles.addRow}>
          <label className={styles.field}>
            <span className={styles.at} aria-hidden="true">
              @
            </span>
            <input
              data-sx-feature="org_organisation_domain_to_add"
              placeholder="company.com"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addDomain();
                }
              }}
              aria-label="Domain to add"
            />
          </label>
          <button
            data-sx-feature="org_organisation_add_domain"
            type="button"
            className={styles.secondary}
            onClick={addDomain}
          >
            <Plus size={14} aria-hidden="true" /> Add domain
          </button>
        </div>
      ) : null}
    </>
  );
  const saveRow = (
    <div className={styles.saveRow}>
      {isOwner && (changed || state === "saving") ? (
        <button
          data-sx-feature="org_organisation_save"
          type="button"
          className={styles.primary}
          disabled={state === "saving"}
          onClick={() => void save()}
        >
          {state === "saving" ? "Saving…" : "Save domains"}
        </button>
      ) : null}
      <small
        className={styles.hint}
        role={state === "error" ? "alert" : "status"}
        data-tone={state === "error" ? "error" : undefined}
      >
        {!org
          ? "Domains appear once the organisation loads."
          : !isOwner
            ? "Only an owner can change domains."
            : state === "saved"
              ? "Saved."
              : state === "error"
                ? "Not saved. Try again."
                : ""}
      </small>
    </div>
  );

  // A phone: the two things about staff emails as rows; Save comes once one
  // of them changed.
  if (!desk)
    return (
      <div className={family.stack}>
        {details}
        <PhoneRows name="Staff emails">
          <PhoneFold
            icon={AtSign}
            tone="company"
            title="Staff email domains"
            value={domains.length ? String(domains.length) : "None"}
          >
            <div className={styles.settingBody}>{list}</div>
          </PhoneFold>
          <PhoneFold
            icon={UserPlus}
            tone="company"
            title="Join without an invite"
            open={false}
            control={
              <OnOff
                feature="org_organisation_join_automatically"
                label="Join automatically"
                on={autoJoin}
                disabled={!isOwner}
                onChange={(on) => {
                  setAutoJoin(on);
                  setState("idle");
                }}
              />
            }
          />
        </PhoneRows>
        {saveRow}
      </div>
    );

  return (
    <div className={family.stack}>
      {details}
      <section
        className={`${family.card} ${styles.domainsCard}`}
        aria-labelledby="org-domains"
      >
        <div className={styles.settingIntro}>
          <h2 id="org-domains">Email domains</h2>
          <p>
            People who sign in with an email on these domains are recognised as
            your staff.
          </p>
        </div>
        <div className={styles.settingBody}>
          {list}
          <label className={styles.toggle}>
            <input
              data-sx-feature="org_organisation_auto_join"
              type="checkbox"
              checked={autoJoin}
              onChange={(event) => {
                setAutoJoin(event.target.checked);
                setState("idle");
              }}
              disabled={!isOwner}
            />
            <span className={styles.switch} aria-hidden="true" />
            <span>
              <b>Join automatically</b>
              <small>
                People who sign in with these domains join as members without an
                invite.
              </small>
            </span>
          </label>
          {saveRow}
        </div>
      </section>
    </div>
  );
}
