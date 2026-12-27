"use client";

/**
 * What the Team screens know, read once for all of them: the people, their
 * day (Home's own reads, so the page opens with them), who is away, the
 * owners, the places and who has left. Only what this person may ask is
 * asked, and what an older server does not have is null.
 */
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";

import {
  retryHome,
  useHomeAutoRefresh,
  useHomeRead,
} from "../../dashboard/home-load";
import { LeadsError, readTeam, type Team } from "../../leads/leads-client";
import { readAvailability, type Availability } from "../../leads/leave-client";
import {
  readTeamTargets,
  type SellerTargets,
} from "../../leads/team-engine-client";
import { notify } from "../../notice-center";
import { readEffort } from "../../performance/performance-client";
import { haptic } from "../../ui/haptics";
import {
  OrgApiError,
  readExpiredInvites,
  readMemberPhotos,
  readMembers,
  readSeats,
  type ExpiredInvite,
  type OrgMember,
  type OrgRole,
  type OrgSeats,
} from "../organisation-api";
import { can } from "../roles";
import { teamRows, teamTotals, type TeamRow } from "../team/team-rows";
import type { ScreenName, Tab } from "./address";
import {
  readLeft,
  readOwners,
  type LeftPerson,
  type Owners,
} from "./owners-client";
import { buildPeople, type Person } from "./people";

export type Viewer = {
  personId: string;
  tenantId: string;
  role: OrgRole;
  company: string;
};

export type TeamKnown = {
  viewer: Viewer;
  wide: boolean;
  /** Nothing to show yet. */
  waiting: boolean;
  /** The people could not be read. */
  failed: boolean;
  people: Person[];
  /** Those in the picture. */
  standing: Person[];
  find: (id: string | null) => Person | null;
  you: Person | null;
  rows: TeamRow[];
  totals: ReturnType<typeof teamTotals>;
  /** The day's calls are known. */
  dayKnown: boolean;
  team: Team | null;
  targets: SellerTargets[];
  setTargets: (sellers: SellerTargets[]) => void;
  away: Availability[];
  invited: Extract<OrgMember, { status: "invited" }>[];
  expired: ExpiredInvite[];
  left: LeftPerson[] | null;
  /** Undefined: not read yet; null: this server has one owner only. */
  owners: Owners | null | undefined;
  seats: OrgSeats | null;
  /** Reads everything again. */
  refresh: () => void;
  go: (screen: ScreenName, who?: string | null) => void;
  tab: (tab: Tab) => void;
  back: () => void;
  /** Goes there in this screen's place: Back does not come here again. */
  instead: (screen: ScreenName | Tab, who?: string | null) => void;
};

const Known = createContext<TeamKnown | null>(null);
export const TeamProvider = Known.Provider;
export function useTeam(): TeamKnown {
  const known = useContext(Known);
  if (!known) throw new Error("A Team screen outside the Team page.");
  return known;
}

const everyMinute = (tell: () => void) => {
  const timer = window.setInterval(tell, 30_000);
  return () => window.clearInterval(timer);
};
const thisMinute = () => Math.floor(Date.now() / 60_000);

export function useTeamRead(
  viewer: Viewer,
): Omit<TeamKnown, "go" | "tab" | "back" | "instead" | "wide"> {
  useHomeAutoRefresh();
  const leads = can(viewer.role, "leads.manage");
  const manages = can(viewer.role, "members.manage");
  const may = <T,>(
    allowed: boolean,
    read: (signal: AbortSignal) => Promise<T>,
  ): ((signal: AbortSignal) => Promise<{ value: T | null }>) =>
    allowed
      ? (signal: AbortSignal) => read(signal).then((value) => ({ value }))
      : async () => ({ value: null });
  // Home's own reads, for whoever leads; anybody else asks for nothing.
  const day = <T,>(
    key: string,
    read: (signal: AbortSignal) => Promise<T>,
  ): [string, (signal: AbortSignal) => Promise<T | null>] =>
    leads ? [key, read] : [`steps:none:${key}`, async () => null];
  const effort = useHomeRead(
    ...day("effort:1", (signal) => readEffort(1, signal)),
  );
  // Never an earlier day's: nothing here says from when they are, as Home does.
  const team = useHomeRead(...day("team:reps", readTeam), false);
  const aims = useHomeRead(...day("team:targets", readTeamTargets), false);
  const members = useHomeRead("steps:members", readMembers);
  const photos = useHomeRead("steps:photos", readMemberPhotos);
  const away = useHomeRead("steps:away", may(leads, readAvailability));
  const owners = useHomeRead("steps:owners", may(true, readOwners));
  const seats = useHomeRead("steps:seats", may(manages, readSeats));
  const expired = useHomeRead(
    "steps:expired",
    may(manages, readExpiredInvites),
  );
  const left = useHomeRead("steps:left", may(manages, readLeft));
  const [saved, setSaved] = useState<{
    over: unknown;
    sellers: SellerTargets[];
  } | null>(null);
  const minute = useSyncExternalStore(everyMinute, thisMinute, () => 0);

  const targets = useMemo(
    () =>
      (saved?.over === aims.value ? saved?.sellers : null) ??
      aims.value?.sellers ??
      [],
    [saved, aims.value],
  );
  const rows = useMemo(
    () =>
      effort.value
        ? teamRows({
            effort: effort.value,
            team: team.value,
            targets,
            now: minute * 60_000,
          })
        : [],
    [effort.value, team.value, targets, minute],
  );
  const leaves = useMemo(() => away.value?.value?.people ?? [], [away.value]);
  const people = useMemo(
    () =>
      buildPeople({
        members: members.value ?? [],
        rows,
        away: leaves,
        photos: photos.value ?? {},
        me: viewer.personId,
      }),
    [members.value, rows, leaves, photos.value, viewer.personId],
  );
  const standing = useMemo(
    () => people.filter((person) => person.stands),
    [people],
  );
  const find = useCallback(
    (id: string | null) =>
      people.find((person) => person.id === id?.toLowerCase()) ?? null,
    [people],
  );
  const setTargets = useCallback(
    (sellers: SellerTargets[]) => setSaved({ over: aims.value, sellers }),
    [aims.value],
  );
  const settled = (read: { value: unknown; failed: boolean }) =>
    read.value !== null || read.failed;
  return {
    viewer,
    // All together, so nobody changes colour once they stand there.
    waiting:
      !settled(members) ||
      (leads && (!settled(effort) || !settled(team) || !settled(aims))),
    failed: members.failed && !members.value,
    people,
    standing,
    find,
    you: people.find((person) => person.you) ?? null,
    rows,
    totals: teamTotals(rows),
    dayKnown: !!effort.value,
    team: team.value,
    targets,
    setTargets,
    away: leaves,
    invited: (members.value ?? []).filter(
      (member) => member.status === "invited",
    ),
    expired: expired.value?.value ?? [],
    left: left.value?.value ?? null,
    owners: owners.value ? owners.value.value : undefined,
    seats: seats.value?.value ?? null,
    refresh: retryHome,
  };
}

/** The words of a refusal, or what to do about none. */
export const refusal = (error: unknown): string =>
  (error instanceof OrgApiError || error instanceof LeadsError) && error.message
    ? error.message
    : "Check your connection and try again.";

/** What was just done here, for the screen that says so: a name never stands
 *  in an address, and an address alone says nothing was done. */
export const justDone = {
  /** How many owners there were once this person became one. */
  owner: new Map<string, number>(),
  left: new Map<string, { first: string; leads: number | null }>(),
};

/** One save at a time; what went wrong is said in the corner. */
export function useSave(title: string) {
  const [busy, setBusy] = useState(false);
  const save = async (work: () => Promise<void>): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    try {
      await work();
      haptic("success");
      return true;
    } catch (error) {
      haptic("error");
      notify({
        id: "team-steps",
        tone: "error",
        title,
        message: refusal(error),
      });
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, save };
}

export const said = (title: string, message?: string) =>
  notify({ id: "team-steps", tone: "success", title, message, timeout: 5000 });
