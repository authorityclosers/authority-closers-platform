/** Organisation reads and changes against the selected session workspace. */
import { acquisition, AcquisitionError } from "../acquisition-client";
import { earlyFetch } from "../early-reads";
import type { ActivityDay } from "../dashboard/dashboard-data";
import { displayName, displayNameOf } from "../display-name";

// Roles B (migration 0136): Sales manager, Viewer and Finance; sellers stay "member".
export const ORG_ROLES = [
  "owner",
  "admin",
  "manager",
  "member",
  "viewer",
  "finance",
] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export const organisationDetailFields = [
  "name",
  "legal_name",
  "gstin",
  "address",
  "industry",
  "team_size",
  "website",
  "city",
] as const;
export type OrganisationDetails = Record<
  (typeof organisationDetailFields)[number],
  string
>;
export type OrganisationSettings = OrganisationDetails & {
  tenant_id: string;
  logo_url: string | null;
};

export type Organisation = {
  tenantId: string;
  name: string;
  role: OrgRole;
  verifiedDomains: string[];
  autoJoin: boolean;
  memberCount: number;
};

export type OrgMember = {
  name: string | null;
  email: string | null;
  role: OrgRole;
  joinedAt: string | null;
  lastActiveAt: string | null;
  minutesUsed30d: number;
  calls30d: number;
} & (
  | { status: "active"; personId: string; inviteId: null }
  | { status: "invited"; personId: null; inviteId: string }
);

/** Counts over the same permitted calls that `calls` lists. */
export type ActivityCounts = {
  calls: number;
  recordedMinutes: number;
  reportsReady: number;
};

export type OrgActivity = {
  members: Array<{
    personId: string;
    calls: number;
    minutes: number;
    reportsReady: number;
    lastCallAt: string | null;
  }>;
  /** UTC days with at least one permitted call; empty on older servers. */
  perDay: Array<ActivityCounts & { date: string }>;
  /** People with at least one permitted call; empty on older servers. */
  perRep: Array<ActivityCounts & { personId: string; name: string }>;
  calls: Array<{
    id: string;
    ownerPersonId: string;
    ownerName: string | null;
    label: string | null;
    createdAt: string;
    durationSeconds: number;
    state: string;
    hasReport: boolean;
  }>;
};

export class OrgApiError extends Error {
  constructor(
    readonly status: number,
    detail?: string,
    /** The refusal's own name ("seats_full"), when the server gives one. */
    readonly code?: string,
  ) {
    super(detail || "That change was not saved. Try again.");
  }
}

/** Every seat is taken: this person can't be added until one is free. */
export const seatsFull = (error: unknown) =>
  error instanceof OrgApiError && error.code === "seats_full";

/** True when the organisation API is not deployed on this server yet. */
export const notLive = (error: unknown) =>
  error instanceof OrgApiError &&
  (error.status === 404 || error.status === 405);

export const noOrganisationSelected = (error: unknown) =>
  error instanceof OrgApiError &&
  error.status === 404 &&
  error.message === "No organisation selected.";

async function call(
  path: string,
  init: RequestInit & { signal?: AbortSignal } = {},
  requestKey?: string,
): Promise<unknown> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body && !headers.has("Content-Type"))
    headers.set("Content-Type", "application/json");
  if (init.method && init.method !== "GET")
    headers.set("Idempotency-Key", requestKey ?? crypto.randomUUID());
  // A page's first GETs may already have been started with the HTML.
  const response = await earlyFetch(`/v1/organisation${path}`, {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    ...init,
    headers,
  });
  if (!response.ok) {
    const problem = obj(await response.json().catch(() => null));
    throw new OrgApiError(
      response.status,
      text(problem.detail) ?? undefined,
      text(problem.code) ?? undefined,
    );
  }
  return response.status === 204 ? null : response.json();
}

/** For the organisation's newer reads that live in files of their own. */
export { call as organisationRequest };

const text = (value: unknown) => (typeof value === "string" ? value : null);
const num = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;
const list = (value: unknown) => (Array.isArray(value) ? value : []);
const obj = (value: unknown) =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

const exact = (value: unknown, keys: string[]) => {
  const data = obj(value);
  return (
    !Array.isArray(value) &&
    Object.keys(data).length === keys.length &&
    keys.every((key) => Object.hasOwn(data, key))
  );
};
const id = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value);
const nullableText = (value: unknown) =>
  value === null || typeof value === "string";
const date = (value: unknown) =>
  value === null ||
  (typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T/.test(value) &&
    Number.isFinite(Date.parse(value)));
const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const validRole = (value: unknown): value is OrgRole =>
  ORG_ROLES.includes(value as OrgRole);

export function parseOrganisation(value: unknown): Organisation {
  const data = obj(value);
  if (
    !exact(value, [
      "tenant_id",
      "name",
      "role",
      "verified_domains",
      "auto_join",
      "member_count",
    ]) ||
    !id(data.tenant_id) ||
    typeof data.name !== "string" ||
    !data.name.trim() ||
    !validRole(data.role) ||
    !Array.isArray(data.verified_domains) ||
    !data.verified_domains.every((item) => typeof item === "string") ||
    typeof data.auto_join !== "boolean" ||
    !count(data.member_count) ||
    !Number.isInteger(data.member_count)
  )
    throw new Error("Invalid organisation response.");
  return {
    tenantId: data.tenant_id,
    name: data.name,
    role: data.role,
    verifiedDomains: data.verified_domains,
    autoJoin: data.auto_join,
    memberCount: data.member_count,
  };
}

export function parseMembers(value: unknown): OrgMember[] {
  const data = obj(value);
  if (!exact(value, ["members"]) || !Array.isArray(data.members))
    throw new Error("Invalid organisation members response.");
  const identities = new Set<string>();
  return data.members.map((raw) => {
    const item = obj(raw);
    const identity =
      item.status === "active" && id(item.person_id) && item.invite_id === null
        ? {
            status: "active" as const,
            personId: item.person_id,
            inviteId: null,
          }
        : item.status === "invited" &&
            item.person_id === null &&
            id(item.invite_id) &&
            item.role !== "owner"
          ? {
              status: "invited" as const,
              personId: null,
              inviteId: item.invite_id,
            }
          : null;
    if (
      !exact(raw, [
        "person_id",
        "invite_id",
        "name",
        "email",
        "role",
        "status",
        "joined_at",
        "last_active_at",
        "minutes_used_30d",
        "calls_30d",
      ]) ||
      !identity ||
      !nullableText(item.name) ||
      !nullableText(item.email) ||
      !validRole(item.role) ||
      !date(item.joined_at) ||
      !date(item.last_active_at) ||
      !count(item.minutes_used_30d) ||
      !count(item.calls_30d) ||
      !Number.isInteger(item.calls_30d)
    )
      throw new Error("Invalid organisation member response.");
    const key = `${identity.status}:${identity.personId ?? identity.inviteId}`;
    if (identities.has(key))
      throw new Error("Duplicate organisation member response.");
    identities.add(key);
    return {
      ...identity,
      name: displayNameOf(item.name as string | null),
      email: item.email as string | null,
      role: item.role,
      joinedAt: item.joined_at as string | null,
      lastActiveAt: item.last_active_at as string | null,
      minutesUsed30d: item.minutes_used_30d,
      calls30d: item.calls_30d,
    };
  });
}

/**
 * The organisation's seats (30 Oct 2026): paid ones plus free ones from
 * Authority Closers, and who holds them. A pending invite holds a seat.
 */
export type OrgSeats = {
  paidSeats: number;
  complimentarySeats: number;
  /** A new company's seats while its trial runs (0 from older servers). */
  trialSeats?: number;
  totalSeats: number;
  activeMembers: number;
  pendingInvites: number;
  seatsAvailable: number;
  /** The owner and Finance buy seats; admins see them. */
  canBuy: boolean;
  /**
   * The organisation's exemption covers it: invites need no seat, so there
   * is no seat limit (false from a server that predates it).
   */
  exempt: boolean;
};

const SEAT_COUNTS = [
  "paid_seats",
  "complimentary_seats",
  "total_seats",
  "active_members",
  "pending_invites",
  "seats_available",
] as const;

export function parseSeats(value: unknown): OrgSeats {
  const data = obj(value);
  const trial = Object.hasOwn(data, "trial_seats") ? data.trial_seats : 0;
  if (
    !(
      exact(value, [...SEAT_COUNTS, "trial_seats", "can_buy", "exempt"]) ||
      exact(value, [...SEAT_COUNTS, "can_buy", "exempt"]) ||
      exact(value, [...SEAT_COUNTS, "can_buy"])
    ) ||
    !SEAT_COUNTS.every(
      (key) => count(data[key]) && Number.isInteger(data[key]),
    ) ||
    !count(trial) ||
    !Number.isInteger(trial) ||
    typeof data.can_buy !== "boolean" ||
    (Object.hasOwn(data, "exempt") && typeof data.exempt !== "boolean") ||
    (data.paid_seats as number) +
      (data.complimentary_seats as number) +
      trial !==
      data.total_seats
  )
    throw new Error("Invalid organisation seats response.");
  return {
    paidSeats: data.paid_seats as number,
    complimentarySeats: data.complimentary_seats as number,
    trialSeats: trial,
    totalSeats: data.total_seats as number,
    activeMembers: data.active_members as number,
    pendingInvites: data.pending_invites as number,
    seatsAvailable: data.seats_available as number,
    canBuy: data.can_buy,
    exempt: data.exempt === true,
  };
}

export async function readSeats(signal?: AbortSignal): Promise<OrgSeats> {
  return parseSeats(await call("/seats", { signal }));
}

export async function readOrganisation(
  signal?: AbortSignal,
): Promise<Organisation> {
  return parseOrganisation(await call("", { signal }));
}

export function parseOrganisationSettings(
  value: unknown,
  tenantId: string,
): OrganisationSettings {
  const data = obj(value);
  if (
    !exact(value, [...organisationDetailFields, "tenant_id", "logo_url"]) ||
    !id(data.tenant_id) ||
    data.tenant_id !== tenantId ||
    !organisationDetailFields.every(
      (field) => typeof data[field] === "string",
    ) ||
    !nullableText(data.logo_url)
  )
    throw new Error("Invalid organisation settings response.");
  return data as OrganisationSettings;
}

export async function readOrganisationSettings(
  tenantId: string,
  signal?: AbortSignal,
) {
  return parseOrganisationSettings(
    await call("/settings", { signal }),
    tenantId,
  );
}

export async function saveOrganisationSettings(
  tenantId: string,
  details: OrganisationDetails,
  requestKey: string,
  signal?: AbortSignal,
) {
  if (
    !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(
      requestKey,
    )
  )
    throw new Error("A canonical UUIDv4 request key is required.");
  const body = Object.fromEntries(
    organisationDetailFields.map((field) => [field, details[field]]),
  );
  return parseOrganisationSettings(
    await call(
      "/settings",
      {
        method: "PUT",
        body: JSON.stringify(body),
        signal,
      },
      requestKey,
    ),
    tenantId,
  );
}

/** The server keeps still PNG, JPG and WebP images up to 2 MB. */
export const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const MAX_LOGO_BYTES = 2 * 1024 * 1024;

/** Upload or replace the logo; the server keeps a 512 px centre square. */
export async function uploadOrganisationLogo(
  tenantId: string,
  file: Blob,
  requestKey: string,
  signal?: AbortSignal,
) {
  if (!(LOGO_TYPES as readonly string[]).includes(file.type))
    throw new Error("Choose a PNG, JPG or WebP image.");
  return parseOrganisationSettings(
    await call(
      "/logo",
      {
        method: "PUT",
        body: file,
        headers: { "Content-Type": file.type },
        signal,
      },
      requestKey,
    ),
    tenantId,
  );
}

export async function readMembers(signal?: AbortSignal): Promise<OrgMember[]> {
  return parseMembers(await call("/members", { signal }));
}

const PHOTO =
  /^\/v1\/people\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/photo\?v=[0-9a-f]{8}$/;

/** Each member's photo URL by person id (v0.93); only well-formed ones. */
export function parseMemberPhotos(value: unknown): Record<string, string> {
  return Object.fromEntries(
    Object.entries(obj(obj(value).photos)).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === "string" && PHOTO.test(entry[1]),
    ),
  );
}

/** Photos are a nicety: when they can't be read, initials stay. */
export async function readMemberPhotos(
  signal?: AbortSignal,
): Promise<Record<string, string>> {
  try {
    return parseMemberPhotos(await call("/members/photos", { signal }));
  } catch {
    return {};
  }
}

const counts = (item: Record<string, unknown>): ActivityCounts => ({
  calls: num(item.calls),
  recordedMinutes: num(item.recorded_minutes),
  reportsReady: num(item.reports_ready),
});

export async function readActivity(signal?: AbortSignal): Promise<OrgActivity> {
  return parseActivity(await call("/activity?days=30", { signal }));
}

/** The activity over the last `days` (the server takes 1-90). */
export async function readActivityDays(
  days: number,
  signal?: AbortSignal,
): Promise<OrgActivity> {
  const window = Math.min(90, Math.max(1, Math.round(days)));
  return parseActivity(await call(`/activity?days=${window}`, { signal }));
}

/** The 30-day activity answer, tolerant of missing fields (see readActivity). */
export function parseActivity(value: unknown): OrgActivity {
  const data = obj(value);
  return {
    perDay: list(data.per_day).map((raw) => {
      const item = obj(raw);
      return { date: text(item.date) ?? "", ...counts(item) };
    }),
    perRep: list(data.per_rep).map((raw) => {
      const item = obj(raw);
      return {
        personId: text(item.person_id) ?? "",
        name: displayName(text(item.name) ?? ""),
        ...counts(item),
      };
    }),
    members: list(data.members).map((raw) => {
      const item = obj(raw);
      return {
        personId: text(item.person_id) ?? "",
        calls: num(item.calls),
        minutes: num(item.minutes),
        reportsReady: num(item.reports_ready),
        lastCallAt: text(item.last_call_at),
      };
    }),
    calls: parseCalls(data.calls),
  };
}

// A row links to its call, so it needs a real call id and date.
function parseCalls(value: unknown): OrgActivity["calls"] {
  return list(value).flatMap((raw) => {
    const item = obj(raw);
    const callId = text(item.id)?.toLowerCase() ?? "";
    if (!id(callId) || !date(item.created_at) || item.created_at === null)
      return [];
    return {
      id: callId,
      ownerPersonId: text(item.owner_person_id) ?? "",
      ownerName: displayNameOf(text(item.owner_name)),
      label: text(item.label),
      createdAt: text(item.created_at) ?? "",
      durationSeconds: num(item.duration_seconds),
      state: text(item.state) ?? "",
      hasReport: item.has_report === true,
    };
  });
}

/** One person's calls week by week (GET /members/{id}/activity). */
export type PersonWeeks = {
  personId: string;
  /** Oldest first; `start` is when each 7-day week began (ISO). */
  weeks: Array<ActivityCounts & { start: string }>;
  totals: ActivityCounts;
  /** The newest calls (up to 50), newest first. */
  calls: OrgActivity["calls"];
};

export async function readPersonActivity(
  personId: string,
  weeks: number,
  signal?: AbortSignal,
): Promise<PersonWeeks> {
  return parsePersonActivity(
    await call(
      `/members/${encodeURIComponent(personId)}/activity?weeks=${weeks}`,
      { signal },
    ),
  );
}

/** Tolerant of missing fields, like parseActivity. */
export function parsePersonActivity(value: unknown): PersonWeeks {
  const data = obj(value);
  return {
    personId: text(data.person_id) ?? "",
    weeks: list(data.weeks).map((raw) => {
      const item = obj(raw);
      return { start: text(item.start) ?? "", ...counts(item) };
    }),
    totals: counts(obj(data.totals)),
    calls: parseCalls(data.calls),
  };
}

/**
 * Finished analyses from durable receipts (AUT-1392), for live owners and
 * admins. These count former members and claimed uploads, so they can differ
 * from the saved calls that `readActivity` lists.
 */
export type ReceiptActivity = {
  /** Exactly 30 India calendar days, oldest first; the last is today. */
  days: ActivityDay[];
  analysedLast30Days: number;
  analysedPrevious30Days: number;
  /** In the API's order. */
  people: Array<{
    personId: string;
    name: string;
    analysed: number;
    analysedSeconds: number;
    previous: number;
  }>;
};

export class ReceiptActivityError extends Error {}

const DAY_KEYS = ["date", "analysed", "analysed_seconds"];
const PERSON_KEYS = [
  "person_id",
  "name",
  "analysed_last_30_days",
  "analysed_seconds_last_30_days",
  "analysed_previous_30_days",
];
const whole = (value: unknown) => {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new ReceiptActivityError();
  return value as number;
};
const sum = <T>(items: T[], pick: (item: T) => number) =>
  items.reduce((total, item) => total + pick(item), 0);

/** Exact fields only, and every total must agree across days and people. */
export function parseReceiptActivity(value: unknown): ReceiptActivity {
  const data = obj(value);
  if (
    !exact(value, [
      "timezone",
      "days",
      "analysed_last_30_days",
      "analysed_previous_30_days",
      "people",
    ]) ||
    data.timezone !== "Asia/Kolkata" ||
    !Array.isArray(data.days) ||
    data.days.length !== 30 ||
    !Array.isArray(data.people)
  )
    throw new ReceiptActivityError();
  const days = data.days.map((raw: unknown): ActivityDay => {
    const day = obj(raw);
    if (
      !exact(raw, DAY_KEYS) ||
      typeof day.date !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(day.date)
    )
      throw new ReceiptActivityError();
    return {
      date: day.date,
      analysed: whole(day.analysed),
      analysedSeconds: whole(day.analysed_seconds),
    };
  });
  days.forEach((day, index) => {
    if (index > 0 && day.date <= days[index - 1].date)
      throw new ReceiptActivityError();
  });
  const seen = new Set<string>();
  const people = data.people.map((raw: unknown) => {
    const person = obj(raw);
    if (
      !exact(raw, PERSON_KEYS) ||
      !id(person.person_id) ||
      seen.has(person.person_id) ||
      typeof person.name !== "string"
    )
      throw new ReceiptActivityError();
    seen.add(person.person_id);
    return {
      personId: person.person_id,
      name: displayName(person.name),
      analysed: whole(person.analysed_last_30_days),
      analysedSeconds: whole(person.analysed_seconds_last_30_days),
      previous: whole(person.analysed_previous_30_days),
    };
  });
  const analysedLast30Days = whole(data.analysed_last_30_days);
  const analysedPrevious30Days = whole(data.analysed_previous_30_days);
  if (
    sum(days, (day) => day.analysed) !== analysedLast30Days ||
    sum(people, (person) => person.analysed) !== analysedLast30Days ||
    sum(days, (day) => day.analysedSeconds) !==
      sum(people, (person) => person.analysedSeconds) ||
    sum(people, (person) => person.previous) !== analysedPrevious30Days
  )
    throw new ReceiptActivityError();
  return { days, analysedLast30Days, analysedPrevious30Days, people };
}

/** Null when this server does not serve the read yet (404). */
export async function readReceiptActivity(
  signal?: AbortSignal,
): Promise<ReceiptActivity | null> {
  try {
    return parseReceiptActivity(
      await acquisition("/organisation/activity", { signal }),
    );
  } catch (error) {
    if (error instanceof AcquisitionError && error.status === 404) return null;
    throw error;
  }
}

export const addMember = (email: string, memberRole: OrgRole) =>
  call("/members", {
    method: "POST",
    body: JSON.stringify({ email, role: memberRole }),
  });

export const changeRole = (personId: string, memberRole: OrgRole) =>
  call(`/members/${encodeURIComponent(personId)}`, {
    method: "PATCH",
    body: JSON.stringify({ role: memberRole }),
  });

export const removeMember = (personId: string) =>
  call(`/members/${encodeURIComponent(personId)}`, { method: "DELETE" });

export const revokeInvite = (inviteId: string) =>
  call(`/invites/${encodeURIComponent(inviteId)}`, { method: "DELETE" });

/** Send a waiting or expired invite again: a fresh 7-day link and email. */
export const resendInvite = (inviteId: string) =>
  call(`/invites/${encodeURIComponent(inviteId)}/resend`, { method: "POST" });

/** An invite whose link ran out before anyone answered it (holds no seat). */
export type ExpiredInvite = {
  inviteId: string;
  email: string;
  role: Exclude<OrgRole, "owner">;
  invitedAt: string;
  expiredAt: string;
};

/** Strict per row: a row that doesn't match is left out, never guessed. */
export function parseExpiredInvites(value: unknown): ExpiredInvite[] {
  const data = obj(value);
  if (!exact(value, ["invites"]) || !Array.isArray(data.invites))
    throw new Error("Invalid expired invites response.");
  return data.invites.flatMap((raw) => {
    const item = obj(raw);
    if (
      !exact(raw, ["invite_id", "email", "role", "invited_at", "expired_at"]) ||
      !id(item.invite_id) ||
      typeof item.email !== "string" ||
      !validRole(item.role) ||
      item.role === "owner" ||
      typeof item.invited_at !== "string" ||
      !date(item.invited_at) ||
      typeof item.expired_at !== "string" ||
      !date(item.expired_at)
    )
      return [];
    return [
      {
        inviteId: item.invite_id,
        email: item.email,
        role: item.role,
        invitedAt: item.invited_at,
        expiredAt: item.expired_at,
      },
    ];
  });
}

/** Expired invites, for owners and admins; none when the server has no list. */
export async function readExpiredInvites(
  signal?: AbortSignal,
): Promise<ExpiredInvite[]> {
  try {
    return parseExpiredInvites(
      await call("/members/expired-invites", { signal }),
    );
  } catch (error) {
    if (signal?.aborted) throw error;
    return [];
  }
}

/** Make someone the owner. The organisation's name is typed, and the server
 * checks it too, so it is never one click (owner, 25 Oct 2026). */
export const transferOwnership = (personId: string, confirmName: string) =>
  call("/owner", {
    method: "POST",
    body: JSON.stringify({ person_id: personId, confirm_name: confirmName }),
  });

export const saveDomains = (verifiedDomains: string[], autoJoin: boolean) =>
  call("/domains", {
    method: "PUT",
    body: JSON.stringify({
      verified_domains: verifiedDomains,
      auto_join: autoJoin,
    }),
  });

/** An invitation waiting for the signed-in person (explicit acceptance). */
export type PendingInvite = {
  inviteId: string;
  tenantId: string;
  organisationName: string;
  role: Exclude<OrgRole, "owner">;
  invitedAt: string | null;
  expiresAt: string | null;
};

/** Strict per row: a row that doesn't match is left out, never guessed. */
export function parsePendingInvites(value: unknown): PendingInvite[] {
  return list(obj(value).invites).flatMap((raw) => {
    const item = obj(raw);
    const name = text(item.organisation_name)?.trim();
    if (
      !id(item.invite_id) ||
      !id(item.tenant_id) ||
      !name ||
      !validRole(item.role) ||
      item.role === "owner"
    )
      return [];
    return [
      {
        inviteId: item.invite_id,
        tenantId: item.tenant_id,
        organisationName: name,
        role: item.role,
        invitedAt: text(item.invited_at),
        expiresAt: text(item.expires_at),
      },
    ];
  });
}

/**
 * Invitations for the signed-in person. Null where this server has no
 * invitations yet, so nothing that depends on them is offered.
 */
export async function readPendingInvites(
  signal?: AbortSignal,
): Promise<PendingInvite[] | null> {
  try {
    return parsePendingInvites(await call("/invites", { signal }));
  } catch (error) {
    if (notLive(error)) return null;
    throw error;
  }
}

/**
 * Whether the signed-in person is already in the organisation an invitation was
 * for. Null when they are not (or this server can't say): the page then keeps
 * saying the invitation isn't open.
 */
export async function readInviteMembership(
  inviteId: string,
  signal?: AbortSignal,
): Promise<{ tenantId: string; organisationName: string } | null> {
  try {
    const value = obj(
      await call(`/invites/${encodeURIComponent(inviteId)}/membership`, {
        signal,
      }),
    );
    const name = text(value.organisation_name)?.trim();
    return value.member === true && id(value.tenant_id) && name
      ? { tenantId: value.tenant_id, organisationName: name }
      : null;
  } catch {
    return null;
  }
}

/** Joins the organisation. The same key makes a retry safe. */
export async function acceptInvite(
  inviteId: string,
  requestKey: string,
): Promise<{ tenantId: string; role: OrgRole }> {
  const value = obj(
    await call(
      `/invites/${encodeURIComponent(inviteId)}/accept`,
      { method: "POST" },
      requestKey,
    ),
  );
  if (
    value.status !== "accepted" ||
    !id(value.tenant_id) ||
    !validRole(value.role)
  )
    throw new OrgApiError(502, "The answer could not be read. Try again.");
  return { tenantId: value.tenant_id, role: value.role };
}

/** Creates an organisation with you as its owner. The same key makes a retry safe. */
export async function createOrganisation(
  name: string,
  requestKey: string,
  /** Made to try things out: marked as a test, and it uses up no trial. */
  test = false,
): Promise<{ tenantId: string; name: string }> {
  const value = obj(
    await call(
      "",
      {
        method: "POST",
        body: JSON.stringify(test ? { name, test: true } : { name }),
      },
      requestKey,
    ),
  );
  if (!id(value.tenant_id))
    throw new OrgApiError(502, "The answer could not be read. Try again.");
  return { tenantId: value.tenant_id, name: text(value.name) ?? name };
}
