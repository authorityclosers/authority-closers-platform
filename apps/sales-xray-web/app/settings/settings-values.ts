"use client";

/**
 * What each setting is set to now, in a word or two, for the rows of Settings
 * and the side list on a computer: nobody has to open a page to see it.
 *
 * - Some values come with reads Settings makes anyway (the set-up card, the
 *   lead split, call recording, your AI apps), Call uploads from the phone app.
 * - The rest have one small read each (READS): only for the rows this person
 *   sees, a few at a time, once every few minutes, and again when the setting
 *   was opened in between.
 * - What a row said last is kept on the device for this person (kept-data.ts),
 *   so Settings opens with its values, and a slow or failed read changes none.
 *
 * Amber words are the ones waiting for you. Never a price.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { formatAnalysisTime } from "../analysis-time";
import { readCallAi, LEVEL_NAMES } from "../call-ai/call-ai-client";
import { liveBilling } from "../billing/billing-api";
import type { MePlan } from "../billing/contract";
import { identityOf } from "../calls-cache";
import { readAllowance } from "../dashboard/dashboard-data";
import { emailCall, type EmailSettings } from "../email/email-client";
import { useIPhoneApp } from "../in-app-client";
import type { AiSettings } from "../leads/ai-replies-client";
import { readJourney } from "../leads/journey/journey-client";
import { deskRequest, readMe } from "../leads/leads-client";
import {
  autoCaptureStatus,
  onPhoneSignal,
  type AutoCaptureStatus,
} from "../leads/native-phone";
import { readIntegrations } from "../organisation/integrations/integrations-client";
import { readPulse } from "../organisation/pulse/pulse-client";
import { roleLabel } from "../organisation/roles";
import { keepData, useKept } from "../shell/kept-data";
import { parseSignInMethods, type MethodKind } from "../sign-in-methods";
import { readSounds, type SoundsView } from "../sounds/prefs";
import { NONE } from "../sounds/sounds";
import { kindOf, type Kind as UpdateKind } from "../updates/update-state";
import { useAppUpdates } from "../updates/use-app-updates";
import { useWorkspaceAccess } from "../workspace-access";
import { useCanHere } from "../workspace-role";
import { analysisTimeHeadline } from "./analysis-time";
import {
  readDuplicates,
  sayWaiting,
  useWaitingPairs,
} from "./duplicates/duplicates-client";
import { splitValue, useLeadSplitLine } from "./lead-split-line";
import { readPreferences } from "./privacy";
import {
  useAiAppsValue,
  useRecording,
  type RecordingState,
} from "./settings-hub";
import type { SettingsSectionId } from "./settings-sections";
import {
  HOURS_HREF,
  INVITE_HREF,
  useSetup,
  type Setup,
  type SetupFacts,
} from "./setup-checklist";
import { uploadsWord } from "./uploads-word";
import { usePhoneSetup } from "./use-phone-setup";

/** What a row is set to; one that waits for you may open right at the fix. */
export type SettingValue = {
  text: string;
  wants?: boolean;
  href?: string;
} | null;
export type SettingValues = Partial<Record<SettingsSectionId, SettingValue>>;

const DAY = 24 * 60 * 60 * 1000;

/** "Trial, 9 days left", else the plan's name. */
export function planValue(
  me: Pick<MePlan, "plan" | "trial">,
  now = Date.now(),
): SettingValue {
  const ends = me.trial?.endsAt ? Date.parse(me.trial.endsAt) : Number.NaN;
  if (Number.isNaN(ends)) return { text: me.plan.name };
  const days = Math.max(0, Math.ceil((ends - now) / DAY));
  return {
    text:
      days === 0
        ? "Trial ended"
        : `Trial, ${days} ${days === 1 ? "day" : "days"} left`,
    wants: days <= 3 || undefined,
  };
}

const METHODS: Record<MethodKind, string> = {
  email_code: "Email",
  password: "Password",
  google: "Google",
  apple: "Apple",
  facebook: "Facebook",
  pulse: "Vitals OS",
};

/** "Email, Google"; more than two are counted. */
export function signInValue(kinds: readonly MethodKind[]): SettingValue {
  if (kinds.length === 0) return null;
  return {
    text:
      kinds.length > 2
        ? `${kinds.length} ways`
        : kinds.map((kind) => METHODS[kind]).join(", "),
  };
}

const REPLIES: Record<AiSettings["mode"], string> = {
  off: "Off",
  suggest: "Suggest",
  auto: "Auto",
};

/** How AI replies help, in the words of their page. */
export function aiRepliesValue(
  form: Pick<AiSettings, "available" | "mode" | "paused">,
): SettingValue {
  if (!form.available) return { text: "Coming soon" };
  if (form.paused && form.mode !== "off") return { text: "Paused" };
  return { text: REPLIES[form.mode] };
}

/** "2 h 40 min left": the row already says it is analysis time. */
export function timeValue(
  allowance: Parameters<typeof analysisTimeHeadline>[0],
): SettingValue {
  const line = analysisTimeHeadline(allowance);
  if (line === "None left") return { text: line, wants: true };
  return {
    text:
      allowance.unlimited || allowance.available_seconds <= 0
        ? line
        : `${formatAnalysisTime(allowance.available_seconds)} left`,
  };
}

/** As the Email page says it: only a mailbox that is signed in now counts. */
const emailValue = ({
  mailboxes,
  providers,
}: Pick<EmailSettings, "mailboxes" | "providers">): SettingValue => {
  const on = mailboxes.filter((box) => box.status === "connected").length;
  if (on > 0) return { text: on > 1 ? `${on} mailboxes` : "Connected" };
  if (mailboxes.some((box) => box.status === "reconnect"))
    return { text: "Connect again", wants: true };
  return {
    text: providers.some((provider) => provider.ready)
      ? "Not connected"
      : "Being set up",
  };
};

const mySounds = (view: SoundsView): SettingValue => {
  const mine = view.events.filter((event) => event.mine !== null).length;
  if (view.events.length > 0 && view.events.every((e) => e.plays === NONE))
    return { text: "All off" };
  if (mine > 0) return { text: `${mine} of your own` };
  return view.local ? null : { text: "Same as team" };
};
const everyonesSounds = (view: SoundsView): SettingValue => {
  const on = view.events.filter((event) => event.team !== NONE).length;
  return { text: on > 0 ? `${on} on` : "All off" };
};

/** Pairs that wait for you; none says nothing. */
export const duplicatesValue = (total: number): SettingValue =>
  total > 0
    ? { text: `${total.toLocaleString("en-IN")} to check`, wants: true }
    : null;

type Read = {
  ids: readonly SettingsSectionId[];
  read: (signal: AbortSignal, owner: string) => Promise<SettingValues>;
};

/** The small reads of settings that have no other, in the order rows show. */
const READS: readonly Read[] = [
  {
    ids: ["stages"],
    read: async () => {
      const { stages } = await readJourney();
      const count = stages.filter((stage) => !stage.archived).length;
      return {
        stages: { text: `${count} ${count === 1 ? "stage" : "stages"}` },
      };
    },
  },
  {
    ids: ["duplicates"],
    read: async (signal, owner) => {
      const { total } = await readDuplicates(signal);
      if (!signal.aborted) sayWaiting(owner, total);
      return { duplicates: duplicatesValue(total) };
    },
  },
  {
    ids: ["ai-replies"],
    read: async (signal) => ({
      "ai-replies": aiRepliesValue(
        await deskRequest<AiSettings>("/ai-replies/settings", { signal }),
      ),
    }),
  },
  {
    ids: ["call-ai"],
    read: async (signal) => ({
      "call-ai": { text: LEVEL_NAMES[(await readCallAi(signal)).default] },
    }),
  },
  {
    ids: ["analysis-time"],
    read: async (signal) => ({
      "analysis-time": timeValue(await readAllowance(signal)),
    }),
  },
  {
    ids: ["plan"],
    read: async (signal) => ({
      plan: planValue(await liveBilling.readMePlan(signal)),
    }),
  },
  {
    ids: ["selling"],
    read: async (signal) => {
      const { taking_leads: taking } = await readMe(signal);
      return {
        selling: {
          text: taking === false ? "Not taking leads" : "Taking leads",
        },
      };
    },
  },
  {
    ids: ["email"],
    read: async (signal) => ({
      email: emailValue(
        await emailCall<EmailSettings>("/settings", "GET", undefined, signal),
      ),
    }),
  },
  {
    ids: ["sounds", "team-sounds"],
    read: async (signal) => {
      const view = await readSounds(signal);
      return {
        sounds: mySounds(view),
        "team-sounds": everyonesSounds(view),
      };
    },
  },
  {
    ids: ["security"],
    read: async (signal) => {
      const response = await fetch("/v1/me/sign-in-methods", {
        credentials: "same-origin",
        cache: "no-store",
        signal,
        headers: { accept: "application/json" },
      });
      const parsed = response.ok
        ? parseSignInMethods(await response.json())
        : null;
      return {
        security: signInValue(
          parsed?.methods.map((method) => method.kind) ?? [],
        ),
      };
    },
  },
  {
    ids: ["developers"],
    read: async (signal) => {
      // The page lists the revoked and expired ones too: they open nothing.
      const keys = (await readIntegrations(signal)).keys.filter(
        (key) => key.state === "active",
      ).length;
      return {
        developers: {
          text: keys === 0 ? "No keys" : keys === 1 ? "1 key" : `${keys} keys`,
        },
      };
    },
  },
  {
    ids: ["pulse"],
    read: async (signal) => {
      const state = await readPulse(signal);
      return {
        pulse: state && { text: state.link ? "Linked" : "Not linked" },
      };
    },
  },
  {
    ids: ["privacy"],
    read: async (signal) => ({
      privacy: {
        text: (await readPreferences(signal)).you.enabled
          ? "Usage on"
          : "Usage off",
      },
    }),
  },
];

/** A value this old is read again the next time Settings opens. */
const FRESH_MS = 5 * 60 * 1000;
/** Small reads at one time: the page itself comes first. */
const AT_ONCE = 3;
/** A change made just before Back is saved by then. */
const AGAIN_MS = 4_000;
const KEPT = "settings:values";
const KEPT_SETUP = "settings:setup";
const NOTHING: SettingValues = {};

type Shelf = {
  owner: string | null;
  values: SettingValues;
  at: Partial<Record<SettingsSectionId, number>>;
};
let shelf: Shelf = { owner: null, values: NOTHING, at: {} };
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());

const shelfOf = (owner: string): Shelf => {
  if (shelf.owner !== owner) shelf = { owner, values: NOTHING, at: {} };
  return shelf;
};
const put = (owner: string, values: SettingValues) => {
  const before = shelfOf(owner);
  const at = { ...before.at };
  for (const id of Object.keys(values) as SettingsSectionId[])
    at[id] = Date.now();
  shelf = { owner, values: { ...before.values, ...values }, at };
  tell();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** What Settings said last, for the side list beside a setting. */
let said: { owner: string | null; values: SettingValues } = {
  owner: null,
  values: NOTHING,
};
/** Settings whose page was opened since then: they may be set by now. */
let opened: ReadonlySet<SettingsSectionId> = new Set();
/** Opened, and not read a second time yet: the first read may be too early. */
const changing = new Set<SettingsSectionId>();
/** The rows that say what another page's setting does. */
const ALSO: Partial<Record<SettingsSectionId, readonly SettingsSectionId[]>> = {
  sounds: ["team-sounds"],
  "team-sounds": ["sounds"],
  plan: ["analysis-time"],
};

/** A setting's page was opened: its row is read again on the way back. */
export function settingOpened(id: SettingsSectionId): void {
  const these = [id, ...(ALSO[id] ?? [])];
  const at = { ...shelf.at };
  for (const one of these) {
    delete at[one];
    changing.add(one);
  }
  shelf = { ...shelf, at };
  opened = new Set([...opened, ...these]);
  tell();
}

/** Tests: nothing read, nothing opened. */
export function forgetSettingValues(): void {
  shelf = { owner: null, values: NOTHING, at: {} };
  said = { owner: null, values: NOTHING };
  opened = new Set();
  changing.clear();
  tell();
}

/** The small reads of these rows, a few at a time, in the order they show. */
function useReadValues(
  owner: string | null,
  ids: readonly SettingsSectionId[],
): SettingValues {
  const values = useSyncExternalStore(
    subscribe,
    () => (owner && shelf.owner === owner ? shelf.values : NOTHING),
    () => NOTHING,
  );
  const wanted = ids.join(" ");
  useEffect(() => {
    if (!owner) return;
    const { at } = shelfOf(owner);
    const now = Date.now();
    const rows = new Set(wanted.split(" "));
    const mine = (which: (id: SettingsSectionId) => boolean) =>
      READS.filter(({ ids: said }) =>
        said.some((id) => rows.has(id) && which(id)),
      );
    const due = mine(
      (id) => changing.has(id) || now - (at[id] ?? 0) > FRESH_MS,
    );
    const twice = mine((id) => changing.has(id));
    const controller = new AbortController();
    const run = (reads: readonly Read[]) => {
      let next = 0;
      const work = async () => {
        while (next < reads.length && !controller.signal.aborted) {
          const { read } = reads[next++];
          try {
            const answer = await read(controller.signal, owner);
            if (controller.signal.aborted) return;
            put(owner, answer);
          } catch {
            // The row keeps what it said last, or says nothing.
          }
        }
      };
      for (let lane = 0; lane < AT_ONCE; lane += 1) void work();
    };
    // After the page itself has painted.
    const start = window.setTimeout(() => run(due), 0);
    const again = window.setTimeout(() => {
      for (const id of twice.flatMap((read) => read.ids)) changing.delete(id);
      run(twice);
    }, AGAIN_MS);
    return () => {
      window.clearTimeout(start);
      window.clearTimeout(again);
      controller.abort();
    };
  }, [owner, wanted]);
  return values;
}

/** From the set-up card's reads: people, phones, apps, the company, hours. */
export function setupValues(facts: SetupFacts): SettingValues {
  const values: SettingValues = {};
  if (facts.appsConnected !== undefined)
    values.apps = facts.appsToFix
      ? { text: `${facts.appsToFix} to fix`, wants: true }
      : facts.appsConnected
        ? { text: `${facts.appsConnected} on` }
        : { text: "None yet", wants: true };
  if (facts.sourcesOn !== undefined)
    values.sources = {
      text: facts.sourcesOn ? `${facts.sourcesOn} on` : "None yet",
    };
  if (facts.phonesTotal !== undefined)
    values.phones = {
      text: facts.phonesTotal
        ? `${facts.phonesReady ?? 0} of ${facts.phonesTotal} ready`
        : "None yet",
      wants: (facts.phonesReady ?? 0) < facts.phonesTotal,
    };
  if (facts.people !== undefined)
    values.team =
      facts.people + (facts.invited ?? 0) > 1
        ? {
            text: `${facts.people} ${facts.people === 1 ? "person" : "people"}`,
          }
        : { text: "Invite", wants: true, href: INVITE_HREF };
  if (facts.companyDone === false)
    values.organisation = { text: "Add logo", wants: true };
  if (facts.hoursSet === false)
    values["lead-rules"] = { text: "Set hours", wants: true, href: HOURS_HREF };
  return values;
}

const RECORDING: Record<RecordingState["kind"], SettingValue> = {
  on: { text: "Ready" },
  "no-phone": { text: "Set up", wants: true },
  fix: { text: "Needs a fix", wants: true },
  off: { text: "Recording off", wants: true },
};

/**
 * This phone's uploads, by its own word: undefined until it answers, null
 * where no phone app does.
 */
function usePhoneUploads(): AutoCaptureStatus | null | undefined {
  const [status, setStatus] = useState<AutoCaptureStatus | null | undefined>(
    undefined,
  );
  useEffect(() => {
    let gone = false;
    const read = () =>
      void autoCaptureStatus().then((next) => {
        if (!gone) setStatus(next);
      });
    read();
    const stop = onPhoneSignal((signal) => {
      if (signal === "resume" || signal === "recordings") read();
    });
    return () => {
      gone = true;
      stop();
    };
  }, []);
  return status;
}

/** Leaves out the ones not known yet, so they never hide what was. */
const known = (values: SettingValues): SettingValues =>
  Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  );

/** Is this the newest version; undefined while that is still being checked. */
function updatesWord(kind: UpdateKind): SettingValue | undefined {
  if (kind === "waiting") return { text: "Ready", wants: true };
  if (kind === "store" || kind === "old")
    return { text: "Update", wants: true };
  if (kind === "newest") return { text: "Newest" };
  if (kind === "checking") return undefined;
  return kind === "downloading" ? { text: "On its way" } : null;
}

/**
 * What each of these rows is set to: now, and until a read answers, what it
 * said last time.
 */
export function useSettingValues(
  kind: "owner" | "personal",
  ids: readonly SettingsSectionId[],
): {
  values: SettingValues;
  setup: Setup | null;
  recording: RecordingState | null | undefined;
} {
  const canHere = useCanHere();
  const access = useWorkspaceAccess();
  const iPhone = useIPhoneApp();
  const signedIn = access?.authenticated === true;
  const here = access?.workspaces?.find(
    (workspace) => workspace.tenant_id === access.context?.tenantId,
  );
  const owner = identityOf(access?.context);
  const live = useSetup();
  const lastSetup = useKept<Setup>(owner, KEPT_SETUP);
  // The card counts all its steps; until the slowest is in, what it said last.
  const setup = live?.whole ? live : (lastSetup ?? live);
  const split = splitValue(
    useLeadSplitLine(kind === "owner" && canHere("leads.manage") === true),
  );
  const recording = useRecording(signedIn);
  const uploads = usePhoneUploads();
  const phone = usePhoneSetup();
  const ai = useAiAppsValue();
  const appUpdates = useAppUpdates();
  // The iPhone app says nothing about plans outside the plan's own page.
  const read = useReadValues(
    signedIn ? owner : null,
    iPhone ? ids.filter((id) => id !== "plan") : ids,
  );
  const before = useKept<SettingValues>(owner, KEPT);
  const pairs = useWaitingPairs(owner);
  const role = here?.kind === "organisation" ? roleLabel(here.role) : null;
  const facts = live?.facts;
  const fresh = useMemo(() => {
    const now: SettingValues = { ...read };
    if (split) now["lead-rules"] = { text: split };
    // The bar above names the company; this says what you are in it.
    if (role) now.profile = { text: role };
    if (ai) now["ai-apps"] = { text: ai };
    // Their page counts down as they are decided, and this row with it.
    if (pairs !== undefined) now.duplicates = duplicatesValue(pairs);
    // Each says what is so now, or nothing: never what was so before.
    if (recording) {
      const { state } = recording;
      now.notifications = state && RECORDING[state.kind];
      now.devices =
        state?.kind === "on" && state.app ? { text: state.app } : null;
    }
    // Turned off in Privacy, this phone's uploads stop; asked again, its calls wait for your yes.
    if (uploads !== undefined && phone !== undefined)
      now["call-uploads"] = uploadsWord(uploads, recording?.consent, phone);
    now["app-updates"] = updatesWord(kindOf(appUpdates));
    return { ...now, ...(facts ? setupValues(facts) : {}) };
  }, [
    ai,
    appUpdates,
    facts,
    pairs,
    phone,
    read,
    recording,
    role,
    split,
    uploads,
  ]);
  const values = useMemo(() => {
    const all = { ...before, ...known(fresh) };
    if (iPhone) delete all.plan;
    // Working hours were missing and are set now: the split speaks again.
    if (facts?.hoursSet && all["lead-rules"]?.href === HOURS_HREF)
      delete all["lead-rules"];
    if (facts?.companyDone) delete all.organisation;
    return all;
  }, [before, facts, fresh, iPhone]);
  useEffect(() => {
    if (live?.whole && live.items.length > 0) keepData(owner, KEPT_SETUP, live);
  }, [live, owner]);
  const now = JSON.stringify(values);
  useEffect(() => {
    if (now === "{}") return;
    const spoken = JSON.parse(now) as SettingValues;
    keepData(owner, KEPT, spoken);
    said = { owner, values: spoken };
    opened = new Set();
    tell();
  }, [now, owner]);
  return { values, setup, recording: recording && recording.state };
}

/**
 * What still waits for you, for the side list on a computer: what Settings
 * said last, without a read of its own, and nothing about a page that was
 * opened since.
 */
export function useWaitingSettings(): SettingValues {
  const owner = identityOf(useWorkspaceAccess()?.context);
  const kept = useKept<SettingValues>(owner, KEPT);
  const last = useSyncExternalStore(
    subscribe,
    () => said,
    () => said,
  );
  const seen = useSyncExternalStore(
    subscribe,
    () => opened,
    () => opened,
  );
  const pairs = useWaitingPairs(owner);
  const values = owner && last.owner === owner ? last.values : kept;
  return useMemo(() => {
    const waiting: SettingValues = Object.fromEntries(
      Object.entries(values ?? NOTHING).filter(
        ([id, value]) => value?.wants && !seen.has(id as SettingsSectionId),
      ),
    );
    // Duplicates says its own number as the pairs are decided.
    if (pairs !== undefined) {
      delete waiting.duplicates;
      if (pairs > 0) waiting.duplicates = duplicatesValue(pairs);
    }
    return waiting;
  }, [pairs, seen, values]);
}
