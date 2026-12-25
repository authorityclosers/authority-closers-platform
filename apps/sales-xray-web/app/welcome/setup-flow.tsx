"use client";

import {
  ArrowLeft,
  AudioLines,
  Briefcase,
  Building2,
  Camera,
  Car,
  Check,
  ChevronRight,
  GraduationCap,
  HeartPulse,
  House,
  Landmark,
  LoaderCircle,
  MonitorSmartphone,
  PenLine,
  Phone,
  Plane,
  Plug,
  ShieldCheck,
  ShoppingBag,
  Smile,
  Sparkles,
  UserPlus,
  Users,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from "react";

import {
  readAccountProfile,
  type AccountProfileRecord,
} from "../account-profile-client";
import { displayName } from "../display-name";
import { useCharacters } from "../people/characters";
import { CharacterSheet } from "../settings/character-sheet";
import {
  profileDetails,
  ProfileDetailsError,
  saveProfileDetails,
  squarePhoto,
  uploadProfilePhoto,
} from "../settings/profile-details-client";
import { Avatar } from "../ui/kit";
import { oneGreen } from "../ui/one/one";
import {
  applyTemplate,
  readJourney,
  readTemplates,
  type TemplateView,
} from "../leads/journey/journey-client";
import { movedAccess } from "../last-access";
import { newCallHref } from "../new-call-navigation";
import { notify } from "../notice-center";
import {
  acceptInvite,
  addMember,
  createOrganisation,
  OrgApiError,
  readOrganisationSettings,
  readPendingInvites,
  saveOrganisationSettings,
  seatsFull,
  type PendingInvite,
} from "../organisation/organisation-api";
import { can, roleLabel } from "../organisation/roles";
import {
  readSalesXrayWorkspaces,
  type SalesXrayWorkspace,
} from "../sales-xray-workspaces";
import { BrandMark } from "../shell/brand-lockup";
import { telemetry, type FlowStep } from "../telemetry";
import { useFlow } from "../telemetry-flows";
import { parseWorkspaceLeads } from "../workspace-leads-prompt";
import {
  businessPath,
  firstName,
  forgetFreshSignIn,
  inviteEmails,
  markSetup,
  needsAbout,
  needsPick,
  OTHER_ROLE,
  ROLE_CHOICES,
  ROLE_MAX,
  roleChoiceOf,
  roleTitle,
  stepsFor,
  SELL_PATH,
  suggestedBusinessName,
  type SetupPath,
  type SetupStep,
} from "./setup-state";
import { askForBlankLead } from "../leads/leads-client";
import { CompanyFlow, type Screen } from "./company/company-flow";
import styles from "./setup-flow.module.css";
import { TRIAL_TERMS } from "../billing/trial-copy";

/**
 * /welcome: first-run setup, one question per step (setup-state.ts says when it
 * shows). An answer is one tap: picking it saves it and goes on (22 Dec 2026).
 * It only uses what the app already does: create an organisation, set its lead
 * stages from a kind of business, invite people, accept an invite.
 */

// The same icons Leads → Lead stages gives each kind of business (journey-view.tsx).
const ICONS: Record<string, LucideIcon> = {
  spark: Sparkles,
  building: Building2,
  cap: GraduationCap,
  shield: ShieldCheck,
  heart: HeartPulse,
  briefcase: Briefcase,
  car: Car,
  bank: Landmark,
  home: House,
  screen: MonitorSmartphone,
  plane: Plane,
  bag: ShoppingBag,
};
const ADD_LEAD_HREF = "/leads#add=lead";

const ROLE_ICONS: Record<string, LucideIcon> = {
  "Owner or founder": Building2,
  "Sales manager": Users,
  Salesperson: Briefcase,
  Telecaller: Phone,
};

type Person = {
  personId: string;
  email: string | null;
  name: string | null;
  invite: PendingInvite | null;
  personalId: string | null;
  /** The account profile: its role (job title) and photo prefill the steps. */
  profile?: AccountProfileRecord | null;
  /** Never added a role or a photo: asked after picking where to work. */
  about?: boolean;
  /** /welcome?about=1: already in this business; role and photo only. */
  business?: string | null;
  /** /welcome?sell=1: this company says what it sells. */
  sells?: Readonly<{ tenantId: string; name: string }>;
  /** Where to work, right after a sign-in (/welcome?pick=1). */
  pick?: Readonly<{
    workspaces: readonly SalesXrayWorkspace[];
    /** The one sign-in opened: where this person's data is. */
    selected: string | null;
    /** Leads in each, when the count could be read. */
    leads: Readonly<Record<string, number>> | null;
  }>;
};

/** What an invite makes you, inside a sentence: "a seller", "an admin". */
const AS_ROLE: Record<string, string> = {
  admin: "an admin",
  manager: "a sales manager",
  viewer: "a viewer",
  finance: "their finance person",
};
const asRole = (role: string) => AS_ROLE[role] ?? "a seller";

/** What waits for someone who joined, in what their role may open. */
export function joinedWith(role: string): {
  line: string;
  label: string;
  href: string;
  /** They may add leads and calls of their own. */
  works: boolean;
} {
  if (can(role, "leads.work"))
    return {
      line: "The leads you get wait for you in Leads.",
      label: "Open my leads",
      href: "/leads",
      works: true,
    };
  if (can(role, "team.view"))
    return {
      line: "You see the team’s leads, calls and results.",
      label: "See the team’s day",
      href: HOME_HREF,
      works: false,
    };
  return {
    line: "The plan, seats and invoices are yours to look after.",
    label: "Open Plan & billing",
    href: "/settings/plan",
    works: false,
  };
}

/** Why these people got no invite, and what to do about it: a taken seat is
 *  not a wrong address. */
export function notInvited(emails: readonly string[], reason: unknown): string {
  const who = emails.join(", ");
  if (seatsFull(reason))
    return `Every seat is taken, so ${who} ${emails.length === 1 ? "has" : "have"} no invite yet. Invite them from Team when a seat is free.`;
  if (reason instanceof OrgApiError && reason.status < 500)
    return `We couldn’t invite ${who}. ${reason.message}`;
  return `We couldn’t invite ${who} just now. Try again, or invite them later from Team.`;
}

/** The same for a list of refusals: the addresses refused for one reason
 *  together, each reason on a line of its own, in the order they came. */
export function whyNotInvited(
  refused: readonly { email: string; reason: unknown }[],
): string {
  const together = new Map<string, { emails: string[]; reason: unknown }>();
  for (const { email, reason } of refused) {
    const key = notInvited([], reason);
    const same = together.get(key);
    if (same) same.emails.push(email);
    else together.set(key, { emails: [email], reason });
  }
  return [...together.values()]
    .map(({ emails, reason }) => notInvited(emails, reason))
    .join("\n");
}

/** Leads per workspace, or null: the choice works without the counts. */
async function readWorkspaceLeads(signal: AbortSignal) {
  try {
    const response = await fetch("/v1/me/sales-xray-workspaces/leads", {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal,
      headers: { accept: "application/json" },
    });
    if (!response.ok) return null;
    const counts = parseWorkspaceLeads(await response.json());
    return counts ? Object.fromEntries(counts) : null;
  } catch {
    return null;
  }
}

/** Organisations first, most leads first; your own calls last. */
export function orderWorkspaces(
  workspaces: readonly SalesXrayWorkspace[],
  leads: Readonly<Record<string, number>> | null,
) {
  return [...workspaces].sort(
    (a, b) =>
      Number(a.kind === "personal") - Number(b.kind === "personal") ||
      (leads?.[b.tenant_id] ?? 0) - (leads?.[a.tenant_id] ?? 0),
  );
}

/** "Owner · 383 leads", "Seller · no leads yet", "Your own calls and coaching". */
export function workspaceWords(
  workspace: SalesXrayWorkspace,
  leads: Readonly<Record<string, number>> | null,
) {
  if (workspace.kind === "personal")
    return "Your own calls and coaching, just for you.";
  const role = workspace.role ? roleLabel(workspace.role) : null;
  const count = leads?.[workspace.tenant_id];
  const many =
    count === undefined
      ? null
      : count === 0
        ? "no leads yet"
        : `${count.toLocaleString("en-IN")} ${count === 1 ? "lead" : "leads"}`;
  return [role, many].filter(Boolean).join(" · ") || "Your organisation";
}

export type SetupPreview = Readonly<{
  step: SetupStep;
  path: SetupPath;
  person: Person;
  templates?: TemplateView[];
  orgName?: string;
  applied?: string;
  invited?: string[];
  /** Review fixtures: where the flow would go next, instead of going there. */
  onLeave?: (href: string) => void;
}>;

/** A request key for retries; randomUUID is missing on the plain-http dev edge. */
function requestKey() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10).join("")}`;
}

async function selectWorkspace(tenantId: string) {
  const response = await fetch("/v1/context", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ tenant_id: tenantId }),
  });
  if (!response.ok) throw new Error("workspace_selection_rejected");
  movedAccess(tenantId);
}

async function readPerson(
  signal: AbortSignal,
): Promise<Person | "signed-out" | "set-up"> {
  const response = await fetch("/v1/me/workspaces", {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
    headers: { accept: "application/json" },
  });
  if (response.status === 401) return "signed-out";
  if (!response.ok) throw new Error("identity_unavailable");
  const body = (await response.json()) as {
    person_id?: unknown;
    session_id?: unknown;
  };
  if (typeof body.person_id !== "string") throw new Error("identity_shape");
  // This page has no app frame: usage events carry the session from here.
  if (typeof body.session_id === "string")
    telemetry.setSession(body.session_id);
  const [directory, profile, invites] = await Promise.all([
    readSalesXrayWorkspaces(signal),
    readAccountProfile(signal).catch(() => null),
    readPendingInvites(signal).catch(() => null),
  ]);
  const invite = invites?.[0] ?? null;
  const organisations = directory.workspaces.filter(
    (item) => item.kind === "organisation",
  );
  const enabled = directory.workspaces.filter(
    (item) => item.sales_xray_enabled,
  );
  const asked = new URLSearchParams(window.location.search).get("pick") === "1";
  const about = profile ? needsAbout(profileDetails(profile)) : false;
  if (asked && needsPick(enabled.length)) {
    if (organisations.length) markSetup(body.person_id, "not-needed");
    return {
      personId: body.person_id,
      email: profile?.email ?? null,
      name: profile?.name ?? null,
      profile,
      about,
      invite,
      personalId:
        directory.workspaces.find((item) => item.kind === "personal")
          ?.tenant_id ?? null,
      pick: {
        workspaces: enabled,
        selected: directory.selected_tenant_id,
        leads: await readWorkspaceLeads(signal),
      },
    };
  }
  // The company they are in says what it sells: opened from Home, or this page
  // loaded again half way through a sign-up.
  const query = new URLSearchParams(window.location.search);
  if (query.get("sell") === "1" && businessPath() === "company") {
    const selected = organisations.find(
      (item) => item.tenant_id === directory.selected_tenant_id,
    );
    if (selected)
      return {
        personId: body.person_id,
        email: profile?.email ?? null,
        name: profile?.name ?? null,
        profile,
        invite: null,
        personalId: null,
        sells: { tenantId: selected.tenant_id, name: selected.name },
      };
  }
  // Already in a business, with nothing to join: only their role and photo,
  // when the first-run gate sent them for those (?about=1); else home.
  if (organisations.length > 0 && !invite) {
    const wanted =
      new URLSearchParams(window.location.search).get("about") === "1";
    if (!wanted || !about) {
      markSetup(body.person_id, "not-needed");
      return "set-up";
    }
    const selected =
      organisations.find(
        (item) => item.tenant_id === directory.selected_tenant_id,
      ) ?? organisations[0];
    return {
      personId: body.person_id,
      email: profile?.email ?? null,
      name: profile?.name ?? null,
      profile,
      about,
      business: selected?.name ?? null,
      invite: null,
      personalId: null,
    };
  }
  return {
    personId: body.person_id,
    email: profile?.email ?? null,
    name: profile?.name ?? null,
    profile,
    about,
    invite,
    personalId:
      directory.workspaces.find((item) => item.kind === "personal")
        ?.tenant_id ?? null,
  };
}

/** What the usage events call a screen of the company's own flow. */
const FLOW_STEP: Record<Exclude<Screen, "name">, FlowStep> = {
  sells: "business",
  closest: "closest",
  usual_sale: "usual_sale",
  path: "path",
  ready: "first",
};

/** Home by its own name: "/" is New analysis in the phone apps' web copy. */
const HOME_HREF = "/dashboard";

function leave(
  personId: string | undefined,
  mark: "done" | "skipped",
  href: string,
) {
  if (personId) markSetup(personId, mark);
  // A full load: the app frame must read the workspace chosen here.
  window.location.assign(href === ADD_LEAD_HREF ? askForBlankLead() : href);
}

export function SetupFlow({ preview }: { preview?: SetupPreview }) {
  const [person, setPerson] = useState<Person | null>(preview?.person ?? null);
  const [failed, setFailed] = useState(false);
  const [path, setPath] = useState<SetupPath>(
    preview?.path ?? (preview?.person.invite ? "join" : "business"),
  );
  const [index, setIndex] = useState(() =>
    preview ? Math.max(0, stepsFor(preview.path).indexOf(preview.step)) : 0,
  );
  const [orgName, setOrgName] = useState(
    preview?.orgName ?? suggestedBusinessName(preview?.person.email),
  );
  const [created, setCreated] = useState<string | null>(
    preview?.orgName ? preview.orgName : null,
  );
  const [createdTenant, setCreatedTenant] = useState<string | null>(null);
  // Your role and photo (owner, 10 Dec 2026): the account profile, re-read
  // after each save, so the steps show what is saved.
  const [profile, setProfile] = useState<AccountProfileRecord | null>(
    preview?.person.profile ?? null,
  );
  const [role, setRole] = useState<string | null>(
    () =>
      roleChoiceOf(
        preview?.person.profile
          ? profileDetails(preview.person.profile).title
          : null,
      ).choice,
  );
  const [roleWords, setRoleWords] = useState(
    () =>
      roleChoiceOf(
        preview?.person.profile
          ? profileDetails(preview.person.profile).title
          : null,
      ).written,
  );
  const [choosing, setChoosing] = useState(false);
  const photoPicker = useRef<HTMLInputElement>(null);
  const [templates, setTemplates] = useState<TemplateView[] | null>(
    preview?.templates ?? null,
  );
  const [version, setVersion] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [applied, setApplied] = useState<string | null>(
    preview?.applied ?? null,
  );
  const [inviteText, setInviteText] = useState("");
  const [invited, setInvited] = useState<string[]>(preview?.invited ?? []);
  const [busy, setBusy] = useState(false);
  // The answer that was tapped, while it is being saved.
  const [taken, setTaken] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState("");
  const createRequest = useRef<{ name: string; key: string } | null>(null);
  const acceptRequest = useRef<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const titleId = useId();
  const nameId = useId();
  const nameHint = useId();
  const teamId = useId();
  const teamHint = useId();
  const roleId = useId();
  const roleHint = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (preview) return;
    const controller = new AbortController();
    void readPerson(controller.signal)
      .then((found) => {
        if (controller.signal.aborted) return;
        if (found === "signed-out") return window.location.replace("/");
        if (found === "set-up") return window.location.replace(HOME_HREF);
        setPerson(found);
        setProfile(found.profile ?? null);
        const saved = roleChoiceOf(
          found.profile ? profileDetails(found.profile).title : null,
        );
        setRole(saved.choice);
        setRoleWords(saved.written);
        setOrgName(suggestedBusinessName(found.email));
        if (found.sells) {
          setPath("company");
          setCreatedTenant(found.sells.tenantId);
        } else if (found.pick) setPath("pick");
        else if (found.business !== undefined) setPath("about");
        else if (found.invite) setPath("join");
        else setPath(businessPath());
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [preview, attempt]);

  // Back (button, gesture or key) returns to the previous step, one per press.
  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const at = (event.state as { sxSetup?: unknown } | null)?.sxSetup;
      setFieldError("");
      setIndex(typeof at === "number" ? at : 0);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // A new step moves focus to its question, for screen readers and keyboards.
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [index]);

  const steps = stepsFor(path);
  const step = steps[Math.min(index, steps.length - 1)];
  // The faces on offer, for the photo step (a review picture shows the choice).
  // Read on the step before, so their button is there when the step opens.
  const faces =
    useCharacters((step === "role" || step === "photo") && !preview).length >
      0 || !!preview;

  // Where people stop in setup (the weekly friction report); review fixtures
  // record nothing.
  // Where to work (the pick) is not a setup step the usage events know.
  const flow = useFlow("onboarding", {
    via: path === "pick" ? undefined : path === "company" ? "business" : path,
  });
  const live = !preview && person !== null;
  // What the company sells is asked, and reported, by its own flow.
  const selling = step === "company" || person?.sells !== undefined;
  const told = selling || step === "workspace" ? null : step;
  useEffect(() => {
    if (live && told) flow.step(told, index, steps.length);
  }, [flow, live, told, index, steps.length]);

  function exit(mark: "done" | "skipped", href: string) {
    if (step !== "workspace") {
      if (mark === "done") flow.done({ step: told ?? undefined });
      else flow.skip(told ?? undefined);
    }
    if (preview?.onLeave) preview.onLeave(href);
    // Their role and photo were not asked here: the next sign-in asks, which
    // it does for nobody whose set-up counts as behind them (first-run.ts).
    else if (path === "company" && createdTenant) {
      forgetFreshSignIn();
      leave(undefined, mark, href);
    } else leave(person?.personId, mark, href);
  }

  function go(next: SetupStep, nextPath: SetupPath = path) {
    const at = stepsFor(nextPath).indexOf(next);
    setFieldError("");
    setIndex(at);
    try {
      window.history.pushState(
        { ...window.history.state, sxSetup: at },
        "",
        // Loaded again, or opened later, it goes on with this company.
        next === "company" ? SELL_PATH : undefined,
      );
    } catch {
      // The step still changes; Back then leaves the page.
    }
  }

  /** The step after `from` on this path; the last one leaves for Home. */
  function advance(from: SetupStep, nextPath: SetupPath = path) {
    const list = stepsFor(nextPath);
    const next = list[list.indexOf(from) + 1];
    if (next) go(next, nextPath);
    else exit("done", HOME_HREF);
  }

  async function refreshProfile() {
    if (preview) return;
    const latest = await readAccountProfile().catch(() => null);
    if (latest) setProfile(latest);
  }

  async function saveRole(choice: string) {
    if (busy) return;
    setRole(choice);
    const title = roleTitle(choice, roleWords);
    if (!title) {
      setFieldError("Write your role, or skip for now.");
      flow.blocked("role");
      return;
    }
    const details = profile ? profileDetails(profile) : null;
    if (!details || details.title === title || preview) return advance("role");
    setBusy(true);
    setTaken(choice);
    try {
      await saveProfileDetails({
        handle: details.handle,
        title,
        team: details.team ?? "",
        expected_revision: details.revision,
      });
      await refreshProfile();
      advance("role");
    } catch (error) {
      failure(
        "Your role wasn’t saved",
        error instanceof ProfileDetailsError && error.message
          ? new OrgApiError(error.status, error.message)
          : error,
      );
    }
    setBusy(false);
  }

  async function choosePhoto(file: File | undefined) {
    if (!file || busy) return;
    setBusy(true);
    try {
      const photo = await squarePhoto(file).catch(() => {
        throw new ProfileDetailsError(0, "unreadable");
      });
      await uploadProfilePhoto(photo);
      await refreshProfile();
    } catch (error) {
      const status = error instanceof ProfileDetailsError ? error.status : -1;
      notify({
        id: "welcome-setup",
        tone: "error",
        title: "Photo not saved",
        message:
          status === 0
            ? "This photo could not be read. Choose a JPEG, PNG or WebP photo."
            : status === 413
              ? "Choose a photo up to 2 MB."
              : status === 422 && error instanceof Error && error.message
                ? error.message
                : "Try again in a moment.",
      });
    }
    setBusy(false);
  }

  /** What the business sells, on its company details too (Settings → Company). */
  async function noteIndustry(tenantId: string, industry: string) {
    try {
      const settings = await readOrganisationSettings(tenantId);
      if (settings.industry.trim()) return;
      await saveOrganisationSettings(
        tenantId,
        { ...settings, industry: industry.slice(0, 100) },
        requestKey(),
      );
    } catch {
      // The lead stages are saved; the company's industry can wait for Settings.
    }
  }

  function failure(title: string, error: unknown) {
    notify({
      id: "welcome-setup",
      tone: "error",
      title,
      message:
        error instanceof OrgApiError && error.message
          ? error.message
          : "Check your connection and try again.",
    });
  }

  async function loadStages() {
    try {
      const [list, journey] = await Promise.all([
        readTemplates(),
        readJourney(),
      ]);
      setTemplates(list);
      setVersion(journey.version);
      if (journey.industry) setApplied(journey.industry);
    } catch {
      setTemplates([]);
    }
  }

  async function start(answer: SetupPath) {
    if (!person || busy) return;
    setPath(answer);
    if (answer === "business" || answer === "company")
      return go("name", answer);
    setBusy(true);
    setTaken(answer);
    try {
      if (answer === "join" && person.invite) {
        acceptRequest.current ??= requestKey();
        const joined = await acceptInvite(
          person.invite.inviteId,
          acceptRequest.current,
        );
        await selectWorkspace(joined.tenantId);
      } else if (person.personalId) {
        await selectWorkspace(person.personalId);
      }
      advance("start", answer);
    } catch (error) {
      failure(
        answer === "join"
          ? `You didn’t join ${person.invite?.organisationName ?? "the team"}`
          : "That didn’t open",
        error,
      );
    }
    setBusy(false);
  }

  async function openWorkspace(tenantId: string | null) {
    if (!person || busy || !tenantId) return;
    setBusy(true);
    setTaken(tenantId);
    try {
      let open = tenantId;
      if (tenantId === "invite" && person.invite) {
        acceptRequest.current ??= requestKey();
        open = (
          await acceptInvite(person.invite.inviteId, acceptRequest.current)
        ).tenantId;
      }
      if (open !== person.pick?.selected) await selectWorkspace(open);
      if (person.about) {
        // The business just opened names the role question ("at Bright Homes").
        const opened = person.pick?.workspaces.find(
          (item) => item.tenant_id === open,
        );
        setPerson({
          ...person,
          business:
            tenantId === "invite"
              ? (person.invite?.organisationName ?? null)
              : opened?.kind === "organisation"
                ? opened.name
                : null,
        });
        setBusy(false);
        setPath("about");
        go("role", "about");
        return;
      }
      exit("done", HOME_HREF);
    } catch (error) {
      failure("That workspace didn’t open", error);
      setBusy(false);
    }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const after = path === "company" ? "company" : "business";
    if (created) return go(after);
    const clean = orgName.trim().replace(/\s+/g, " ");
    if (clean.length < 2 || clean.length > 80) {
      setFieldError("Use 2 to 80 characters.");
      flow.blocked("name");
      return;
    }
    if (createRequest.current?.name !== clean)
      createRequest.current = { name: clean, key: requestKey() };
    setBusy(true);
    try {
      const organisation = await createOrganisation(
        clean,
        createRequest.current.key,
      );
      await selectWorkspace(organisation.tenantId);
      setCreated(organisation.name);
      setCreatedTenant(organisation.tenantId);
      if (after === "business") void loadStages();
      go(after);
    } catch (error) {
      if (error instanceof OrgApiError && error.status < 500 && error.message)
        setFieldError(error.message);
      else failure("Your business wasn’t created", error);
    }
    setBusy(false);
  }

  async function applyStages(answer: string) {
    if (busy) return;
    setPicked(answer);
    if (answer === applied) return advance("business");
    setBusy(true);
    setTaken(answer);
    try {
      const journey = await applyTemplate(version, answer);
      setVersion(journey.version);
      setApplied(answer);
      const kind = templates?.find((item) => item.id === answer)?.name;
      if (createdTenant && kind) void noteIndustry(createdTenant, kind);
      advance("business");
    } catch (error) {
      failure("Those stages weren’t saved", error);
    }
    setBusy(false);
  }

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const { valid, invalid } = inviteEmails(inviteText);
    if (invalid.length) {
      setFieldError(
        `Check ${invalid.length === 1 ? "this address" : "these addresses"}: ${invalid.join(", ")}`,
      );
      flow.blocked("team");
      return;
    }
    if (!valid.length) return go("first");
    setBusy(true);
    const sent: string[] = [];
    const refused: { email: string; reason: unknown }[] = [];
    let full: unknown = null;
    for (const email of valid) {
      // With every seat taken, the rest would be refused the same way.
      if (full) {
        refused.push({ email, reason: full });
        continue;
      }
      try {
        await addMember(email, "member");
        sent.push(email);
      } catch (reason) {
        refused.push({ email, reason });
        if (seatsFull(reason)) full = reason;
      }
    }
    setInvited((list) => [...list, ...sent]);
    setBusy(false);
    if (refused.length) {
      setInviteText(refused.map(({ email }) => email).join(", "));
      setFieldError(whyNotInvited(refused));
      return;
    }
    setInviteText("");
    go("first");
  }

  if (!person)
    return (
      <main className={styles.page} aria-busy={!failed}>
        <div className={styles.centre}>
          {failed ? (
            <>
              <p className={styles.lead}>
                We couldn’t open your setup just now.
              </p>
              <div className={styles.inlineActions}>
                <button
                  data-sx-feature="welcome_setup_flow_try_again"
                  type="button"
                  className={styles.primary}
                  onClick={() => {
                    setFailed(false);
                    setAttempt((value) => value + 1);
                  }}
                >
                  Try again
                </button>
                <Link
                  data-sx-feature="welcome_setup_flow_go_to_home"
                  className={styles.secondary}
                  href={HOME_HREF}
                >
                  Go to Home
                </Link>
              </div>
            </>
          ) : (
            <p className={styles.lead} role="status">
              <LoaderCircle
                className={styles.spin}
                size={18}
                aria-hidden="true"
              />
              Getting your account ready…
            </p>
          )}
        </div>
      </main>
    );

  if (path === "company" && (selling || step === "name"))
    return (
      <CompanyFlow
        naming={
          selling
            ? null
            : {
                value: orgName,
                error: fieldError,
                busy,
                made: created !== null,
                onChange: (value) => {
                  setOrgName(value);
                  setFieldError("");
                },
                onSubmit: (event) => void create(event),
              }
        }
        name={person.sells?.name ?? created ?? orgName.trim()}
        sender={
          createdTenant
            ? { personId: person.personId, tenantId: createdTenant }
            : null
        }
        fromHome={person.sells !== undefined}
        onLeave={exit}
        onName={person.sells ? undefined : () => window.history.back()}
        onScreen={(screen, profile) => {
          const at = profile?.steps.findIndex((each) => each === screen) ?? -1;
          const many = profile?.steps.length ?? 0;
          if (live && screen !== "name")
            flow.step(FLOW_STEP[screen], 2 + (at < 0 ? many : at), 3 + many);
        }}
        onSet={(profile) => {
          const kind = profile.answers.sells?.words ?? profile.trade?.name;
          if (createdTenant && kind) void noteIndustry(createdTenant, kind);
        }}
      />
    );

  const greeting = firstName(person.name);
  const inviteName = person.invite?.organisationName ?? "";
  // The business this person is setting up or joining (none on their own calls).
  const business =
    path === "about"
      ? (person.business ?? "")
      : path === "join"
        ? inviteName
        : path === "solo"
          ? ""
          : (created ?? orgName.trim());
  const me = profile ? profileDetails(profile) : null;
  const myName =
    displayName(profile?.name?.trim() ?? person.name?.trim() ?? "") ||
    person.email ||
    "You";
  // Without a photo your team sees your initials: a face is only ever your own
  // pick, and it arrives as your photo.
  const photo = me?.avatarUrl ?? null;
  const appliedName = templates?.find((item) => item.id === applied)?.name;
  // Someone who joined has the team's leads waiting; an owner starts theirs.
  const joinedRole = person.invite?.role ?? "member";
  const joined = joinedWith(joinedRole);
  const firstAction =
    path === "solo"
      ? { label: "Analyse your first call", href: newCallHref("/") }
      : path === "join"
        ? { label: joined.label, href: joined.href }
        : { label: "Add your first lead", href: ADD_LEAD_HREF };

  return (
    <main
      {...(businessPath() === "company"
        ? oneGreen(styles.page)
        : { className: styles.page })}
      aria-labelledby={titleId}
    >
      <header className={styles.top}>
        <div className={styles.topRow}>
          {index > 0 ? (
            <button
              data-sx-feature="welcome_setup_flow_back"
              type="button"
              className={styles.iconButton}
              aria-label="Back"
              disabled={busy}
              onClick={() => window.history.back()}
            >
              <ArrowLeft size={20} aria-hidden="true" />
            </button>
          ) : (
            <span className={styles.brand} aria-label="Sales XRay">
              <BrandMark />
            </span>
          )}
          <button
            data-sx-feature="welcome_setup_flow_exit"
            type="button"
            className={styles.skip}
            disabled={busy}
            onClick={() =>
              exit(step === "first" ? "done" : "skipped", HOME_HREF)
            }
          >
            {step === "first"
              ? "Go to Home"
              : step === "workspace"
                ? "Not now"
                : "Skip setup"}
          </button>
        </div>
        {steps.length > 1 && path !== "company" ? (
          <div className={styles.progress}>
            <span className={styles.progressText}>
              Step {index + 1} of {steps.length}
            </span>
            <span
              className={styles.track}
              role="progressbar"
              aria-label="Setup progress"
              aria-valuemin={1}
              aria-valuemax={steps.length}
              aria-valuenow={index + 1}
            >
              {steps.map((each, at) => (
                <span
                  key={each}
                  className={styles.part}
                  data-done={at <= index || undefined}
                />
              ))}
            </span>
          </div>
        ) : null}
      </header>

      {step === "workspace" && person.pick ? (
        <WorkspaceStep
          person={person}
          taken={busy ? taken : null}
          busy={busy}
          titleId={titleId}
          headingRef={headingRef}
          onOpen={(tenantId) => void openWorkspace(tenantId)}
        />
      ) : step === "start" ? (
        <section className={styles.body} key="start">
          <p className={styles.eyebrow}>
            {greeting ? `Welcome, ${greeting}` : "Welcome to Sales XRay"}
          </p>
          <h1 id={titleId} ref={headingRef} tabIndex={-1}>
            How will you use Sales XRay?
          </h1>
          <p className={styles.lead}>You can change this later.</p>
          <div
            className={styles.choices}
            role="group"
            aria-labelledby={titleId}
          >
            {person.invite ? (
              <Choice
                icon={UserPlus}
                title={`Join ${inviteName}`}
                text={`${inviteName} invited you as ${asRole(person.invite.role)}.`}
                busy={busy && taken === "join"}
                disabled={busy}
                onPick={() => void start("join")}
              />
            ) : null}
            <Choice
              icon={Building2}
              title="For my business"
              text="Leads, calls and your sales team in one place."
              disabled={busy}
              onPick={() => void start(preview ? "business" : businessPath())}
            />
            <Choice
              icon={AudioLines}
              title="Just my own calls"
              text="Analyse your sales calls and get coaching. Add a business any time."
              busy={busy && taken === "solo"}
              disabled={busy}
              onPick={() => void start("solo")}
            />
          </div>
          <span className={styles.end} />
        </section>
      ) : step === "name" ? (
        <form
          className={styles.body}
          key="name"
          onSubmit={(event) => void create(event)}
          noValidate
        >
          <p className={styles.eyebrow}>Your business</p>
          <h1 id={titleId} ref={headingRef} tabIndex={-1}>
            What’s your business called?
          </h1>
          <p className={styles.lead}>
            You’ll be its owner. Your team sees this name when they join.
          </p>
          <label className={styles.label} htmlFor={nameId}>
            Business name
          </label>
          <input
            data-sx-feature="welcome_setup_flow_your_business_name"
            id={nameId}
            className={styles.input}
            value={created ?? orgName}
            onChange={(event) => {
              setOrgName(event.target.value);
              setFieldError("");
            }}
            maxLength={80}
            autoComplete="organization"
            placeholder="Your business name"
            readOnly={created !== null}
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={nameHint}
          />
          <p
            id={nameHint}
            className={fieldError ? styles.fieldError : styles.hint}
          >
            {fieldError ||
              (created
                ? "Created. Your business is ready."
                : "Use the name your customers know.")}
          </p>
          <footer className={styles.actions}>
            <button
              data-sx-feature="welcome_setup_flow_create_my_business"
              data-sx-kind="submit"
              type="submit"
              className={styles.primary}
              disabled={busy}
            >
              {busy ? (
                <LoaderCircle
                  className={styles.spin}
                  size={18}
                  aria-hidden="true"
                />
              ) : null}
              {created ? "Choose what you sell" : "Create my business"}
            </button>
          </footer>
        </form>
      ) : step === "business" ? (
        <section className={styles.body} key="business">
          <p className={styles.eyebrow}>{business || "Your business"}</p>
          <h1 id={titleId} ref={headingRef} tabIndex={-1}>
            What does your business sell?
          </h1>
          <p className={styles.lead}>
            Pick the closest one. You get lead stages that fit, and can change
            them later in Leads.
          </p>
          <ul className={styles.kinds} aria-label="Kinds of business">
            {templates === null
              ? Array.from({ length: 6 }, (_, item) => (
                  <li key={item} aria-hidden="true">
                    <span className={styles.kind} data-skeleton="true" />
                  </li>
                ))
              : templates.map((item) => {
                  const Icon = ICONS[item.icon] ?? Sparkles;
                  const on = item.id === picked;
                  return (
                    <li key={item.id}>
                      <button
                        data-sx-feature="welcome_setup_flow_picked"
                        type="button"
                        className={styles.kind}
                        aria-pressed={on}
                        disabled={busy}
                        onClick={(event) => {
                          if (event.detail < 2) void applyStages(item.id);
                        }}
                      >
                        <span className={styles.kindIcon} aria-hidden="true">
                          <Icon size={18} strokeWidth={1.9} />
                        </span>
                        <span className={styles.kindText}>
                          <strong>{item.name}</strong>
                          <small>{item.blurb}</small>
                        </span>
                        <Next busy={busy && taken === item.id} />
                      </button>
                    </li>
                  );
                })}
          </ul>
          {templates !== null && templates.length === 0 ? (
            <p className={styles.hint}>
              Kinds of business didn’t load. Skip for now and choose in Leads
              later.
            </p>
          ) : null}
          <footer className={styles.actions}>
            <button
              data-sx-feature="welcome_business_name_skip"
              type="button"
              className={styles.secondary}
              disabled={busy}
              onClick={() => advance("business")}
            >
              Skip for now
            </button>
          </footer>
        </section>
      ) : step === "role" ? (
        <form
          className={styles.body}
          key="role"
          onSubmit={(event) => {
            event.preventDefault();
            void saveRole(OTHER_ROLE);
          }}
          noValidate
        >
          <p className={styles.eyebrow}>
            {greeting ? `About you, ${greeting}` : "About you"}
          </p>
          <h1 id={titleId} ref={headingRef} tabIndex={-1}>
            What’s your role{business ? ` at ${business}` : ""}?
          </h1>
          <p className={styles.lead}>
            Your team sees it next to your name. You can change it later in
            Profile.
          </p>
          <div
            className={styles.choices}
            role="group"
            aria-labelledby={titleId}
          >
            {ROLE_CHOICES.map((item) => (
              <Choice
                key={item.title}
                icon={ROLE_ICONS[item.title] ?? Briefcase}
                title={item.title}
                text={item.text}
                on={role === item.title}
                busy={busy && taken === item.title}
                disabled={busy}
                onPick={() => {
                  setFieldError("");
                  void saveRole(item.title);
                }}
              />
            ))}
            <Choice
              icon={PenLine}
              title="Something else"
              text="Write your own role."
              on={role === OTHER_ROLE}
              opens
              disabled={busy}
              onPick={() => {
                setRole(OTHER_ROLE);
                setFieldError("");
              }}
            />
          </div>
          {role === OTHER_ROLE ? (
            <>
              <label className={styles.label} htmlFor={roleId}>
                Your role
              </label>
              <input
                data-sx-feature="welcome_setup_flow_for_example_site_visit"
                id={roleId}
                className={styles.input}
                value={roleWords}
                onChange={(event) => {
                  setRoleWords(event.target.value);
                  setFieldError("");
                }}
                maxLength={ROLE_MAX}
                autoFocus
                autoComplete="organization-title"
                placeholder="For example, Site visit lead"
                aria-invalid={fieldError ? true : undefined}
                aria-describedby={roleHint}
              />
            </>
          ) : null}
          {fieldError ? (
            <p id={roleHint} className={styles.fieldError} role="alert">
              {fieldError}
            </p>
          ) : null}
          <footer className={styles.actions}>
            {role === OTHER_ROLE ? (
              <button
                data-sx-feature="welcome_setup_flow_pick_one_to_continue"
                data-sx-kind="submit"
                type="submit"
                className={styles.primary}
                disabled={busy}
              >
                {busy && taken === OTHER_ROLE ? (
                  <LoaderCircle
                    className={styles.spin}
                    size={18}
                    aria-hidden="true"
                  />
                ) : null}
                Save my role
              </button>
            ) : null}
            <button
              data-sx-feature="welcome_business_type_skip"
              type="button"
              className={styles.secondary}
              disabled={busy}
              onClick={() => advance("role")}
            >
              Skip for now
            </button>
          </footer>
        </form>
      ) : step === "photo" ? (
        <section className={styles.body} key="photo">
          <p className={styles.eyebrow}>
            {greeting ? `About you, ${greeting}` : "About you"}
          </p>
          <h1 id={titleId} ref={headingRef} tabIndex={-1}>
            Add a photo
          </h1>
          <p className={styles.lead}>
            Your team sees it on Home, on leads and on your calls. A clear photo
            of your face works best.
          </p>
          <div className={styles.photoRow}>
            {/* Tap the picture to choose one: the gallery only, no camera,
                as in Profile. */}
            <button
              data-sx-feature="welcome_setup_flow_photo"
              type="button"
              className={styles.photoButton}
              aria-label={photo ? "Change your photo" : "Add a photo"}
              disabled={busy}
              onClick={() => photoPicker.current?.click()}
            >
              <Avatar name={myName} photoUrl={photo} size={96} />
              <span className={styles.photoBadge} aria-hidden="true">
                <Camera size={16} />
              </span>
            </button>
            <span className={styles.photoText}>
              <strong>{myName}</strong>
              {me?.title ? <small>{me.title}</small> : null}
            </span>
          </div>
          <input
            data-sx-feature="welcome_photo_file_choose"
            ref={photoPicker}
            className={styles.picker}
            type="file"
            accept="image/*"
            aria-label="Choose a photo"
            tabIndex={-1}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              void choosePhoto(file);
            }}
          />
          {preview ? null : (
            <CharacterSheet
              open={choosing}
              current={me?.character ?? null}
              replacesPhoto={!!photo && !me?.character}
              onClose={() => setChoosing(false)}
              onChosen={() => {
                setChoosing(false);
                void refreshProfile();
              }}
            />
          )}
          <footer className={styles.actions}>
            {photo ? (
              <button
                data-sx-feature="welcome_setup_flow_advance"
                type="button"
                className={styles.primary}
                disabled={busy}
                onClick={() => advance("photo")}
              >
                Continue
              </button>
            ) : null}
            <button
              data-sx-feature="welcome_photo_picker_open"
              type="button"
              className={photo ? styles.secondary : styles.primary}
              disabled={busy}
              onClick={() => photoPicker.current?.click()}
            >
              {busy ? (
                <LoaderCircle
                  className={styles.spin}
                  size={18}
                  aria-hidden="true"
                />
              ) : (
                <Camera size={18} aria-hidden="true" />
              )}
              {photo ? "Change photo" : "Choose a photo"}
            </button>
            {faces ? (
              <button
                data-sx-feature="welcome_setup_flow_choose_a_character"
                type="button"
                className={styles.secondary}
                disabled={busy}
                onClick={() => setChoosing(true)}
              >
                <Smile size={18} aria-hidden="true" />
                Choose a face
              </button>
            ) : null}
            {photo ? null : (
              <button
                data-sx-feature="welcome_setup_flow_advance"
                type="button"
                className={styles.quiet}
                disabled={busy}
                onClick={() => advance("photo")}
              >
                Skip for now
              </button>
            )}
          </footer>
        </section>
      ) : step === "team" ? (
        <form
          className={styles.body}
          key="team"
          onSubmit={(event) => void invite(event)}
          noValidate
        >
          <p className={styles.eyebrow}>{business || "Your team"}</p>
          <h1 id={titleId} ref={headingRef} tabIndex={-1}>
            Who sells with you?
          </h1>
          <p className={styles.lead}>
            Invite your team by email. Each person joins once they accept.
          </p>
          <label className={styles.label} htmlFor={teamId}>
            Email addresses
          </label>
          <textarea
            data-sx-feature="welcome_setup_flow_name_company_com_another"
            id={teamId}
            className={styles.input}
            rows={3}
            value={inviteText}
            onChange={(event) => {
              setInviteText(event.target.value);
              setFieldError("");
            }}
            placeholder="name@company.com, another@company.com"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={teamHint}
          />
          <p
            id={teamHint}
            className={fieldError ? styles.fieldError : styles.hint}
          >
            {fieldError ||
              "Separate addresses with commas or new lines. They join as sellers."}
          </p>
          {invited.length ? (
            <ul className={styles.sent} aria-label="Invited">
              {invited.map((email) => (
                <li key={email}>
                  <Check size={14} aria-hidden="true" />
                  {email}
                </li>
              ))}
            </ul>
          ) : null}
          <footer className={styles.actions}>
            <button
              data-sx-feature="welcome_setup_flow_send_invite"
              data-sx-kind="submit"
              type="submit"
              className={styles.primary}
              disabled={busy || !inviteEmails(inviteText).valid.length}
            >
              {busy ? (
                <LoaderCircle
                  className={styles.spin}
                  size={18}
                  aria-hidden="true"
                />
              ) : null}
              {(() => {
                const count = inviteEmails(inviteText).valid.length;
                return count > 1 ? `Send ${count} invites` : "Send invite";
              })()}
            </button>
            <button
              data-sx-feature="welcome_setup_flow_go"
              type="button"
              className={styles.secondary}
              disabled={busy}
              onClick={() => go("first")}
            >
              {invited.length ? "Continue" : "Skip for now"}
            </button>
          </footer>
        </form>
      ) : (
        <section className={styles.body} key="first">
          <p className={styles.eyebrow}>You’re ready</p>
          <h1 id={titleId} ref={headingRef} tabIndex={-1}>
            {path === "join"
              ? `You’re in ${inviteName}`
              : path === "solo"
                ? "Analyse your first call"
                : "Add your first lead"}
          </h1>
          <p className={styles.lead}>
            {path === "solo"
              ? // Owner, 25 Nov 2026: "fifteen days or three hours, no card, whichever ends".
                `Free for ${TRIAL_TERMS}, whichever ends first. No card needed. Upload a recording to get your report and coaching.`
              : path === "join"
                ? `You joined as ${asRole(joinedRole)}. ${joined.line}`
                : "Add one now, or connect the apps your leads come from."}
          </p>
          {path === "business" ? (
            <ul className={styles.summary} aria-label="Set up">
              <li>
                <Check size={16} aria-hidden="true" />
                <span>
                  <strong>{business}</strong> is ready, with you as owner
                </span>
              </li>
              <li data-done={applied ? "true" : undefined}>
                <Check size={16} aria-hidden="true" />
                <span>
                  {appliedName
                    ? `Lead stages for ${appliedName.toLowerCase()}`
                    : "Standard lead stages; choose a kind of business in Leads any time"}
                </span>
              </li>
              <li data-done={invited.length ? "true" : undefined}>
                <Check size={16} aria-hidden="true" />
                <span>
                  {invited.length
                    ? `${invited.length} ${invited.length === 1 ? "invite" : "invites"} sent`
                    : "Invite your team any time from Team"}
                </span>
              </li>
            </ul>
          ) : null}
          <footer className={styles.actions}>
            <button
              data-sx-feature="welcome_setup_flow_exit"
              type="button"
              className={styles.primary}
              onClick={() => exit("done", firstAction.href)}
            >
              {firstAction.label}
            </button>
            {path === "join" ? (
              joined.works ? (
                <button
                  data-sx-feature="welcome_setup_flow_add_a_lead"
                  type="button"
                  className={styles.secondary}
                  onClick={() => exit("done", ADD_LEAD_HREF)}
                >
                  <UserPlus size={16} aria-hidden="true" />
                  Add lead
                </button>
              ) : null
            ) : path === "business" ? (
              <button
                data-sx-feature="welcome_setup_flow_connect_apps"
                type="button"
                className={styles.secondary}
                onClick={() => exit("done", "/settings/apps")}
              >
                <Plug size={16} aria-hidden="true" />
                Connect ads or WhatsApp
              </button>
            ) : null}
            {path === "solo" || (path === "join" && !joined.works) ? null : (
              <button
                data-sx-feature="welcome_setup_flow_analyse_a_call_instead"
                type="button"
                className={styles.quiet}
                onClick={() => exit("done", newCallHref("/"))}
              >
                Analyse a call
              </button>
            )}
          </footer>
        </section>
      )}
    </main>
  );
}

/**
 * Where to work, right after a sign-in (owner, 25 Oct 2026: a tester got lost
 * between her organisation and her own account): each workspace as one card
 * with its role and leads, the one sign-in opened marked, and an invite to
 * join on top. One tap opens it; the top bar switches later.
 */
function WorkspaceStep({
  person,
  taken,
  busy,
  titleId,
  headingRef,
  onOpen,
}: {
  person: Person;
  /** The one that was tapped, while it opens. */
  taken: string | null;
  busy: boolean;
  titleId: string;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onOpen: (tenantId: string | null) => void;
}) {
  const pick = person.pick!;
  const ordered = orderWorkspaces(pick.workspaces, pick.leads);
  const inviteName = person.invite?.organisationName ?? "";
  const greeting = firstName(person.name);
  return (
    <section className={styles.body} key="workspace">
      <p className={styles.eyebrow}>
        {greeting ? `Welcome back, ${greeting}` : "Welcome back"}
      </p>
      <h1 id={titleId} ref={headingRef} tabIndex={-1}>
        Where do you want to work?
      </h1>
      <p className={styles.lead}>
        Each one keeps its own leads and calls. Switch any time from the top
        bar.
      </p>
      <div className={styles.choices} role="group" aria-labelledby={titleId}>
        {person.invite ? (
          <Choice
            icon={UserPlus}
            title={`Join ${inviteName}`}
            text={`${inviteName} invited you as ${asRole(person.invite.role)}.`}
            busy={taken === "invite"}
            disabled={busy}
            onPick={() => onOpen("invite")}
          />
        ) : null}
        {ordered.map((workspace) => (
          <Choice
            key={workspace.tenant_id}
            icon={workspace.kind === "personal" ? AudioLines : Building2}
            title={
              workspace.kind === "personal"
                ? "Just my own calls"
                : workspace.name
            }
            text={workspaceWords(workspace, pick.leads)}
            on={pick.selected === workspace.tenant_id}
            busy={taken === workspace.tenant_id}
            disabled={busy}
            onPick={() => onOpen(workspace.tenant_id)}
          />
        ))}
      </div>
      <span className={styles.end} />
    </section>
  );
}

/** The end of an answer's row: a tap goes on; while it is saved, it turns. */
function Next({ busy = false }: { busy?: boolean }) {
  return busy ? (
    <LoaderCircle
      className={`${styles.next} ${styles.spin}`}
      size={18}
      aria-hidden="true"
    />
  ) : (
    <ChevronRight className={styles.next} size={18} aria-hidden="true" />
  );
}

/** One answer: a tap takes it and goes on. */
function Choice({
  icon: Icon,
  title,
  text,
  on = false,
  opens = false,
  busy = false,
  disabled = false,
  onPick,
}: {
  icon: LucideIcon;
  title: string;
  text: string;
  /** What is set now. */
  on?: boolean;
  /** It asks for a few words first, under the answers. */
  opens?: boolean;
  busy?: boolean;
  disabled?: boolean;
  onPick: () => void;
}) {
  return (
    <button
      data-sx-feature="welcome_setup_flow_pick"
      data-sx-kind="change"
      type="button"
      aria-current={on || undefined}
      aria-expanded={opens ? on : undefined}
      aria-busy={busy || undefined}
      disabled={disabled}
      className={styles.choice}
      // The second tap of a double tap would answer the next question.
      onClick={(event) => {
        if (event.detail < 2) onPick();
      }}
    >
      <span className={styles.choiceIcon} aria-hidden="true">
        <Icon size={20} strokeWidth={1.9} />
      </span>
      <span className={styles.choiceText}>
        <strong>{title}</strong>
        <small>{text}</small>
      </span>
      {opens ? (
        <PenLine className={styles.next} size={18} aria-hidden="true" />
      ) : (
        <Next busy={busy} />
      )}
    </button>
  );
}
