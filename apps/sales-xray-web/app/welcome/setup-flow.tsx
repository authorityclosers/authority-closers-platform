"use client";

import { Camera, Check, Smile } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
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
import {
  applyTemplate,
  readJourney,
  readTemplates,
  type TemplateView,
} from "../leads/journey/journey-client";
import { newCallHref } from "../new-call-navigation";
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
import { DoorAccount } from "../door/account";
import {
  Door,
  DoorBack,
  DoorBrand,
  DoorField,
  DoorMain,
  DoorPlace,
  DoorPlaces,
  DoorPlate,
  DoorQuiet,
  DoorQuietLink,
  DoorRoom,
  DoorSplit,
  DoorTip,
  DoorWay,
  PLOT,
  SHOP,
  type DoorPicture,
  type PlaceState,
} from "../door/door";
import { InvitePage } from "../door/invite";
import { WayPicture } from "../door/marks";
import { WhereToWork } from "../door/where-to-work";
import {
  openPlace,
  placeFault,
  readSalesXrayWorkspaces,
  type SalesXrayWorkspace,
} from "../sales-xray-workspaces";
import { telemetry, type FlowStep } from "../telemetry";
import { useFlow } from "../telemetry-flows";
import { parseWorkspaceLeads } from "../workspace-leads-prompt";
import {
  businessPath,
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
  workDomain,
  type SetupPath,
  type SetupStep,
} from "./setup-state";
import { askForBlankLead } from "../leads/leads-client";
import type { Screen } from "./company/company-flow";
import { CompanyWay } from "./start/company-way";
import { nameOfWebsite, websiteIn } from "./start/start-client";
import { joinedWith } from "./joined";
import styles from "./setup-flow.module.css";
import { TRIAL_TERMS } from "../billing/trial-copy";

/**
 * /welcome: first-run setup, one question per step (setup-state.ts says when it
 * shows). An answer is one tap: picking it saves it and goes on (22 Dec 2026).
 * It only uses what the app already does: create an organisation, set its lead
 * stages from a kind of business, invite people, accept an invite.
 */

const ADD_LEAD_HREF = "/leads#add=lead";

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
  /** /welcome?company=new: one more company, asked for its name first. */
  another?: boolean;
  /** Where to work, right after a sign-in (/welcome?pick=1). */
  pick?: Readonly<{
    workspaces: readonly SalesXrayWorkspace[];
    /** The one sign-in opened: where this person's data is. */
    selected: string | null;
    /** Leads in each, when the count could be read. */
    leads: Readonly<Record<string, number>> | null;
  }>;
};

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

/** How long the choice may wait for the counts: they order it, so they never
 *  come after it stands there. */
const COUNTS_MS = 1_200;

/** Leads per workspace, or null: the choice works without the counts. */
async function readWorkspaceLeads(signal: AbortSignal) {
  const late = new AbortController();
  const stop = () => late.abort();
  const timer = window.setTimeout(stop, COUNTS_MS);
  signal.addEventListener("abort", stop, { once: true });
  try {
    const response = await fetch("/v1/me/sales-xray-workspaces/leads", {
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: late.signal,
      headers: { accept: "application/json" },
    });
    if (!response.ok) return null;
    const counts = parseWorkspaceLeads(await response.json());
    return counts ? Object.fromEntries(counts) : null;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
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

/** What a page says when an answer was not saved: the server's own reason, or
 *  what to do. */
const said = (error: unknown) =>
  error instanceof OrgApiError
    ? error.status < 500 && error.message
      ? error.message
      : "That did not work. Try again."
    : "No connection. Try again.";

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
  if (query.get("company") === "new")
    return {
      personId: body.person_id,
      email: profile?.email ?? null,
      name: profile?.name ?? null,
      profile,
      invite: null,
      personalId: null,
      another: organisations.length > 0,
    };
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
  const [applied, setApplied] = useState<string | null>(
    preview?.applied ?? null,
  );
  const [inviteText, setInviteText] = useState("");
  const [invited, setInvited] = useState<string[]>(preview?.invited ?? []);
  const [busy, setBusy] = useState(false);
  // The answer that was tapped, while it is being saved.
  const [taken, setTaken] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState("");
  // What did not work, on the page's own line.
  const [fault, setFault] = useState("");
  const [placeState, setPlaceState] = useState<Record<string, PlaceState>>({});
  const creating = useRef(false);
  const createRequest = useRef<{ name: string; key: string } | null>(null);
  // Another company made to try things out, and where to look for this one.
  const [trying, setTrying] = useState(false);
  const [website, setWebsite] = useState<string | null>(null);
  const acceptRequest = useRef<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const teamHint = useId();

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
        // Their first company is the one of their work address; the next is not.
        setOrgName(found.another ? "" : suggestedBusinessName(found.email));
        setTrying(
          new URLSearchParams(window.location.search).get("test") === "1",
        );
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
      setFault("");
      setIndex(typeof at === "number" ? at : 0);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // A new step moves focus to its question, for screen readers and keyboards.
  const entered = useRef(index);
  useEffect(() => {
    if (entered.current === index) return;
    entered.current = index;
    document.getElementById("door-title")?.focus({ preventScroll: true });
  }, [index]);

  const steps = stepsFor(path);
  const step = steps[Math.min(index, steps.length - 1)];
  // The faces on offer, for the photo step (a review picture shows the choice).
  // Read on the steps before, so their button is there when the step opens.
  const faces =
    useCharacters(
      (step === "role" || step === "first" || step === "photo") && !preview,
    ).length > 0 || !!preview;

  // Where people stop in setup (the weekly friction report); review fixtures
  // record nothing.
  // Where to work (the pick) is not a setup step the usage events know.
  const flow = useFlow("onboarding", {
    via: path === "pick" ? undefined : path === "company" ? "business" : path,
  });
  const live = !preview && person !== null;
  // What the company sells is asked, and reported, by its own flow.
  const selling = step === "company" || person?.sells !== undefined;
  // A business's first page asks its name.
  const told =
    selling || step === "workspace"
      ? null
      : step === "start" && path === "company"
        ? "name"
        : step;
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
    setFault("");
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
    // The photo is asked after "You are in": it goes back there.
    if (from === "photo" && nextPath === "join") go("first", nextPath);
    else if (next) go(next, nextPath);
    else exit("done", HOME_HREF);
  }

  async function refreshProfile() {
    if (preview) return;
    const latest = await readAccountProfile().catch(() => null);
    if (latest) setProfile(latest);
  }

  async function saveRole(choice: string) {
    if (busy) return;
    setFault("");
    setRole(choice);
    const title = roleTitle(choice, roleWords);
    if (!title) {
      setFieldError("Type your role.");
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
      setFault(
        said(
          error instanceof ProfileDetailsError
            ? new OrgApiError(error.status, error.message)
            : error,
        ),
      );
    }
    setBusy(false);
  }

  async function choosePhoto(file: File | undefined) {
    if (!file || busy) return;
    setFault("");
    setBusy(true);
    try {
      const photo = await squarePhoto(file).catch(() => {
        throw new ProfileDetailsError(0, "unreadable");
      });
      await uploadProfilePhoto(photo);
      await refreshProfile();
    } catch (error) {
      const status = error instanceof ProfileDetailsError ? error.status : -1;
      setFault(
        status === 0
          ? "This photo could not be read. Choose a JPEG, PNG or WebP photo."
          : status === 413
            ? "Choose a photo up to 2 MB."
            : status === 422 && error instanceof Error && error.message
              ? error.message
              : "Your photo is not saved. Try again.",
      );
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
    if (answer === "business" || answer === "company") {
      setPath(answer);
      return go("name", answer);
    }
    setFault("");
    setFieldError("");
    setBusy(true);
    setTaken(answer);
    try {
      if (answer === "join" && person.invite) {
        acceptRequest.current ??= requestKey();
        const joined = await acceptInvite(
          person.invite.inviteId,
          acceptRequest.current,
        );
        await openPlace(joined.tenantId);
      } else if (person.personalId) {
        await openPlace(person.personalId);
      }
      setPath(answer);
      advance("start", answer);
    } catch (error) {
      setFault(said(error));
    }
    setBusy(false);
    setTaken(null);
  }

  async function openWorkspace(tenantId: string | null) {
    if (!person || busy || !tenantId) return;
    setPlaceState({});
    setFault("");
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
      if (open !== person.pick?.selected) await openPlace(open);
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
      if (tenantId === "invite") setFault(said(error));
      else setPlaceState({ [tenantId]: placeFault(error) });
      setBusy(false);
      setTaken(null);
    }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || creating.current) return;
    const after = path === "company" ? "company" : "business";
    if (created) return go(after);
    // A website says the name too; what its page says is read right after.
    const typed = websiteIn(orgName);
    const clean = (typed ? nameOfWebsite(typed) : orgName)
      .trim()
      .replace(/\s+/g, " ");
    if (clean.length < 2 || clean.length > 80) {
      setFieldError(clean ? "Use 2 to 80 letters." : "Type a name or website.");
      flow.blocked("name");
      return;
    }
    const asked = trying ? `test:${clean}` : clean;
    if (createRequest.current?.name !== asked)
      createRequest.current = { name: asked, key: requestKey() };
    // A second submit can arrive before React disables the button.
    creating.current = true;
    setBusy(true);
    try {
      const organisation = await createOrganisation(
        clean,
        createRequest.current.key,
        trying,
      );
      await openPlace(organisation.tenantId);
      setWebsite(
        typed ??
          (!person?.another && clean === suggestedBusinessName(person?.email)
            ? workDomain(person?.email)
            : null),
      );
      setCreated(organisation.name);
      setCreatedTenant(organisation.tenantId);
      if (after === "business") void loadStages();
      go(after);
    } catch (error) {
      setFieldError(said(error));
    } finally {
      creating.current = false;
      setBusy(false);
    }
  }

  async function applyStages(answer: string) {
    if (busy) return;
    setFault("");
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
      setFault(said(error));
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
      <Door
        screen="no-answer"
        main
        waiting={!failed}
        picture={PLOT}
        title="No connection"
      >
        <DoorMain
          data-sx-feature="welcome_setup_flow_try_again"
          onClick={() => {
            setFailed(false);
            setAttempt((value) => value + 1);
          }}
        >
          Try again
        </DoorMain>
        <DoorQuietLink
          data-sx-feature="welcome_setup_flow_go_to_home"
          href={HOME_HREF}
        >
          Go to Home
        </DoorQuietLink>
      </Door>
    );

  const facts = {
    name: person.name,
    email: person.email,
    photoUrl: (profile ?? person.profile)?.photo_url,
  };
  if (step === "workspace" && person.pick)
    return (
      <WhereToWork
        places={person.pick.workspaces}
        leads={person.pick.leads}
        selected={person.pick.selected}
        opening={taken}
        failed={placeState}
        fault={fault}
        person={facts}
        invite={
          person.invite
            ? {
                company: person.invite.organisationName,
                onJoin: () => void openWorkspace("invite"),
              }
            : null
        }
        features={{
          pick: "welcome_setup_flow_pick",
          join: "welcome_setup_flow_pick",
        }}
        onPick={(tenantId) => void openWorkspace(tenantId)}
      />
    );

  // A team waits for them: that comes before any business of their own.
  if (step === "start" && person.invite && !created)
    return (
      <InvitePage
        main
        invite={person.invite}
        joining={taken === "join"}
        fault={fault}
        right={<DoorAccount person={facts} />}
        feature="welcome_setup_flow_pick"
        onJoin={() => void start("join")}
      >
        <DoorQuiet
          data-sx-feature="welcome_invite_own_business"
          disabled={busy}
          onClick={() => void start(preview ? "business" : businessPath())}
        >
          Start my own business
        </DoorQuiet>
      </InvitePage>
    );

  if (path === "company" && (selling || step === "name" || step === "start"))
    return (
      <CompanyWay
        address={website}
        test={trying && created !== null ? true : undefined}
        naming={
          selling
            ? null
            : {
                value: created ?? orgName,
                error: fieldError || fault,
                wrong: fieldError !== "",
                busy: busy && taken === null,
                made: created !== null,
                first: index === 0,
                test: person.another
                  ? { on: trying, onChange: setTrying }
                  : null,
                onChange: (value) => {
                  setOrgName(value);
                  setFieldError("");
                  setFault("");
                },
                onSubmit: (event) => void create(event),
                solo:
                  created === null && !person.another
                    ? {
                        opening: taken === "solo",
                        onPick: () => void start("solo"),
                      }
                    : null,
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

  // The business this person is setting up or joining (none on their own calls).
  const business =
    path === "about"
      ? (person.business ?? "")
      : path === "join"
        ? (person.invite?.organisationName ?? "")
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
  // Someone who joined has the team's leads waiting; an owner starts theirs.
  const joined = joinedWith(person.invite?.role ?? "member");
  const shop: DoorPicture = { ...SHOP, name: business || SHOP.name };
  const page = {
    main: true,
    screen: step,
    picture: shop,
    count: path === "business" ? `${index + 1} of ${steps.length}` : undefined,
    left:
      index > 0 ? (
        <DoorBack
          data-sx-feature="welcome_setup_flow_back"
          disabled={busy}
          onClick={() => window.history.back()}
        />
      ) : (
        <DoorBrand markOnly={path === "business"} />
      ),
  } as const;
  /** The bar's own way out: this question for later, or Home at the end. */
  const later = (act: () => void, name: string, feature: string): ReactNode => (
    <DoorTip data-sx-feature={feature} disabled={busy} onClick={act}>
      {name}
    </DoorTip>
  );
  const leaveForLater = later(
    () => exit("skipped", HOME_HREF),
    "Later",
    "welcome_setup_flow_exit",
  );
  const home = later(
    () => exit("done", HOME_HREF),
    "Home",
    "welcome_setup_flow_exit",
  );

  if (step === "start")
    return (
      <Door
        {...page}
        picture={PLOT}
        title="How will you use Sales XRay?"
        right={leaveForLater}
        fault={fault}
      >
        <DoorMain
          data-sx-feature="welcome_setup_flow_pick"
          data-sx-kind="change"
          disabled={busy}
          // The second tap of a double tap would answer the next question.
          onClick={(event) => {
            if (event.detail < 2)
              void start(preview ? "business" : businessPath());
          }}
        >
          For my business
        </DoorMain>
        <DoorSplit>
          <DoorPlate
            data-sx-feature="welcome_setup_flow_pick"
            data-sx-kind="change"
            busy={taken === "solo"}
            disabled={busy}
            onClick={(event) => {
              if (event.detail < 2) void start("solo");
            }}
          >
            Just my own calls
          </DoorPlate>
        </DoorSplit>
      </Door>
    );

  if (step === "name")
    return (
      <Door
        {...page}
        picture={PLOT}
        title="Your business name"
        right={leaveForLater}
        fault={fieldError}
      >
        <form onSubmit={(event) => void create(event)} noValidate>
          <DoorField
            data-sx-feature="welcome_setup_flow_your_business_name"
            aria-label="Your business name"
            wrong={fieldError !== ""}
            value={created ?? orgName}
            onChange={(event) => {
              setOrgName(event.target.value);
              setFieldError("");
            }}
            maxLength={80}
            autoComplete="organization"
            enterKeyHint="next"
            readOnly={created !== null}
          />
          <DoorMain
            data-sx-feature="welcome_setup_flow_create_my_business"
            data-sx-kind="submit"
            type="submit"
            busy={busy}
          >
            Next
          </DoorMain>
        </form>
      </Door>
    );

  if (step === "business")
    return (
      <Door
        {...page}
        title="What do you sell?"
        line={
          templates?.length === 0
            ? "The list did not load. Choose later in Leads."
            : "Your lead stages follow it."
        }
        right={later(
          () => advance("business"),
          "Later",
          "welcome_business_name_skip",
        )}
        fault={fault}
      >
        {templates === null ? (
          Array.from({ length: 6 }, (_, item) => <DoorRoom key={item} />)
        ) : (
          <DoorPlaces>
            {templates.map((item) => (
              <DoorPlace
                key={item.id}
                data-sx-feature="welcome_setup_flow_picked"
                sign={false}
                name={item.name}
                aria-pressed={applied === item.id}
                state={busy && taken === item.id ? "opening" : undefined}
                disabled={busy}
                onPick={() => void applyStages(item.id)}
              />
            ))}
          </DoorPlaces>
        )}
      </Door>
    );

  if (step === "role")
    return (
      <Door
        {...page}
        title={
          business
            ? `What do you do at ${business}?`
            : "What do you do at work?"
        }
        right={later(
          () => advance("role"),
          "Later",
          "welcome_business_type_skip",
        )}
        fault={fieldError || fault}
      >
        <DoorPlaces>
          {ROLE_CHOICES.map((title) => (
            <DoorPlace
              key={title}
              data-sx-feature="welcome_setup_flow_pick"
              data-sx-kind="change"
              sign={false}
              name={title}
              aria-current={role === title || undefined}
              state={busy && taken === title ? "opening" : undefined}
              disabled={busy}
              onPick={() => {
                setFieldError("");
                void saveRole(title);
              }}
            />
          ))}
          {role === OTHER_ROLE ? null : (
            <DoorPlace
              data-sx-feature="welcome_setup_flow_pick"
              data-sx-kind="change"
              sign={false}
              name="Something else"
              disabled={busy}
              onPick={() => {
                setRole(OTHER_ROLE);
                setFieldError("");
              }}
            />
          )}
        </DoorPlaces>
        {role === OTHER_ROLE ? (
          <form
            className={styles.own}
            onSubmit={(event) => {
              event.preventDefault();
              void saveRole(OTHER_ROLE);
            }}
            noValidate
          >
            <DoorField
              data-sx-feature="welcome_setup_flow_for_example_site_visit"
              label="Your role"
              wrong={fieldError !== ""}
              value={roleWords}
              onChange={(event) => {
                setRoleWords(event.target.value);
                setFieldError("");
              }}
              maxLength={ROLE_MAX}
              autoFocus
              autoComplete="organization-title"
            />
            <DoorMain
              data-sx-feature="welcome_setup_flow_pick_one_to_continue"
              data-sx-kind="submit"
              type="submit"
              busy={busy && taken === OTHER_ROLE}
              disabled={busy}
            >
              Save
            </DoorMain>
          </form>
        ) : null}
      </Door>
    );

  if (step === "photo")
    return (
      <Door
        {...page}
        title="Add your photo"
        line={business ? "Your team sees it." : undefined}
        fault={fault}
      >
        {/* Tap the picture to choose one: the gallery only, no camera, as in
            Profile. */}
        <button
          data-sx-feature="welcome_setup_flow_photo"
          type="button"
          className={styles.photo}
          aria-label={photo ? "Change your photo" : "Add your photo"}
          disabled={busy}
          onClick={() => photoPicker.current?.click()}
        >
          <Avatar name={myName} photoUrl={photo} size={96} />
          <span aria-hidden="true">
            <Camera size={16} />
          </span>
        </button>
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
        {photo ? (
          <DoorMain
            data-sx-feature="welcome_setup_flow_advance"
            disabled={busy}
            onClick={() => advance("photo")}
          >
            Continue
          </DoorMain>
        ) : (
          <DoorMain
            data-sx-feature="welcome_photo_picker_open"
            busy={busy}
            onClick={() => photoPicker.current?.click()}
          >
            Choose a photo
          </DoorMain>
        )}
        {photo || faces ? (
          <DoorSplit>
            {photo ? (
              <DoorPlate
                data-sx-feature="welcome_photo_picker_open"
                busy={busy}
                onClick={() => photoPicker.current?.click()}
              >
                Change photo
              </DoorPlate>
            ) : null}
            {faces ? (
              <DoorPlate
                data-sx-feature="welcome_setup_flow_choose_a_character"
                icon={<Smile size={20} aria-hidden="true" />}
                disabled={busy}
                onClick={() => setChoosing(true)}
              >
                Choose a face
              </DoorPlate>
            ) : null}
          </DoorSplit>
        ) : null}
        {photo ? null : (
          <DoorQuiet
            data-sx-feature="welcome_setup_flow_advance"
            disabled={busy}
            onClick={() => advance("photo")}
          >
            Later
          </DoorQuiet>
        )}
      </Door>
    );

  if (step === "team") {
    const count = inviteEmails(inviteText).valid.length;
    return (
      <Door
        {...page}
        title="Who sells with you?"
        line="They join as sellers."
        right={later(
          () => go("first"),
          invited.length ? "Next" : "Later",
          "welcome_setup_flow_go",
        )}
      >
        <form onSubmit={(event) => void invite(event)} noValidate>
          <textarea
            data-sx-feature="welcome_setup_flow_name_company_com_another"
            className={styles.emails}
            rows={3}
            aria-label="Their emails"
            value={inviteText}
            onChange={(event) => {
              setInviteText(event.target.value);
              setFieldError("");
            }}
            placeholder="Their emails, with commas"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={fieldError ? teamHint : undefined}
          />
          {fieldError ? (
            <p id={teamHint} role="alert" className={styles.why}>
              {fieldError}
            </p>
          ) : null}
          {invited.length ? (
            <ul className={styles.sent} aria-label="Invited">
              {invited.map((email) => (
                <li key={email}>
                  <Check size={16} aria-hidden="true" />
                  {email}
                </li>
              ))}
            </ul>
          ) : null}
          <DoorMain
            data-sx-feature="welcome_setup_flow_send_invite"
            data-sx-kind="submit"
            type="submit"
            busy={busy}
            disabled={!count}
          >
            {count > 1 ? `Send ${count} invites` : "Send invite"}
          </DoorMain>
        </form>
      </Door>
    );
  }

  if (path === "join")
    return (
      <Door {...page} left={<DoorBrand />} title={`You are in ${business}`}>
        <DoorMain
          data-sx-feature="welcome_setup_flow_exit"
          onClick={() => exit("done", joined.href)}
        >
          {joined.label}
        </DoorMain>
        {photo ? null : (
          <DoorQuiet
            data-sx-feature="welcome_joined_add_photo"
            onClick={() => go("photo")}
          >
            Add my photo
          </DoorQuiet>
        )}
      </Door>
    );

  if (path === "solo")
    return (
      <Door
        {...page}
        title="Start with one call"
        // Owner, 25 Nov 2026: "fifteen days or three hours, no card, whichever ends".
        line={`Free for ${TRIAL_TERMS}, whichever ends first. No card needed.`}
        right={home}
      >
        <DoorWay
          data-sx-feature="welcome_setup_flow_exit"
          picture={<WayPicture of="call" />}
          onClick={() => exit("done", newCallHref("/"))}
        >
          Choose a recording
        </DoorWay>
      </Door>
    );

  return (
    <Door
      {...page}
      count={undefined}
      title={`${business} is ready`}
      line={
        invited.length
          ? `${invited.length} ${invited.length === 1 ? "invite" : "invites"} sent.`
          : undefined
      }
      right={home}
    >
      <DoorWay
        data-sx-feature="welcome_setup_flow_exit"
        picture={<WayPicture of="lead" />}
        onClick={() => exit("done", ADD_LEAD_HREF)}
      >
        Add a lead
      </DoorWay>
      <DoorSplit>
        <DoorPlate
          data-sx-feature="welcome_setup_flow_connect_apps"
          onClick={() => exit("done", "/settings/apps")}
        >
          Connect ads or WhatsApp
        </DoorPlate>
        <DoorPlate
          data-sx-feature="welcome_setup_flow_analyse_a_call_instead"
          onClick={() => exit("done", newCallHref("/"))}
        >
          Try a call
        </DoorPlate>
      </DoorSplit>
    </Door>
  );
}
