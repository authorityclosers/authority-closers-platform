/**
 * Duplicate leads (docs/product/lead-desk/duplicates.md): the pairs that wait
 * for an owner or manager, one pair side by side, and what they decide: merge,
 * two people, take a merge back. Requests and words only; the screen is
 * duplicates.tsx.
 */
import { useSyncExternalStore } from "react";

import { deskJson, deskRequest, LeadsError } from "../../leads/leads-client";

export type DuplicateBand = "certain" | "probable" | "possible";

/** One of the two leads of a pair. */
export type DuplicateLead = {
  lead_id: string;
  name: string;
  company: string | null;
  city: string | null;
  phone_last4: string | null;
  /** The whole number, where the company shows full numbers. */
  phone: string | null;
  email: string | null;
  stage_label: string;
  owner_person_id: string | null;
  owner_name: string | null;
  source_label: string;
  received_at: string;
  /** People's own work on it (calls, notes, messages), in the comparison only. */
  activity: number | null;
};

export type DuplicatePair = {
  pair_id: string;
  band: DuplicateBand;
  score: number;
  reasons: readonly string[];
  against: readonly string[];
  first: DuplicateLead;
  second: DuplicateLead;
  computed_at: string;
};

export type DuplicateQueue = {
  /** The likeliest first, 50 at most. */
  pairs: readonly DuplicatePair[];
  total: number;
};

export type DuplicateCompare = {
  pair: DuplicatePair;
  /** The lead a merge keeps, unless the manager keeps the other. */
  keep_lead_id: string;
  owner_person_id: string | null;
  owner_name: string | null;
  owner_why: string;
  /** Two sellers worked on them lately: the manager says who keeps it. */
  choose_owner: boolean;
  owner_choices: readonly { person_id: string; name: string }[];
};

export type Merge = {
  merge_id: string;
  kept_lead_id: string;
  kept_name: string;
  merged_lead_id: string;
  merged_name: string;
  owner_person_id: string | null;
  owner_name: string | null;
  owner_why: string;
  created_at: string;
  undo_until: string;
  undone_at: string | null;
};

const pairPath = (pairId: string) =>
  `/duplicates/${encodeURIComponent(pairId)}`;

/** A decision waits this long for its answer; the same tap may be sent again. */
export const DECISION_WAIT_MS = 20_000;
/** Comparing every lead of a big company takes longer. */
export const LOOK_WAIT_MS = 60_000;

/** A write whose answer never comes says so, instead of a button that hangs. */
async function answered<T>(
  sent: Promise<T>,
  ms: number = DECISION_WAIT_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      sent,
      new Promise<never>((_, refuse) => {
        timer = setTimeout(
          () =>
            refuse(
              new LeadsError("Sales XRay isn't answering. Try again.", 0),
            ),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export const readDuplicates = (signal?: AbortSignal) =>
  deskRequest<DuplicateQueue>("/duplicates", { signal });

/** Compare the leads again now, as the scan every six hours does. */
export const lookAgain = () =>
  answered(
    deskRequest<DuplicateQueue>("/duplicates/scan", deskJson("POST", {})),
    LOOK_WAIT_MS,
  );

export const readPair = (pairId: string, signal?: AbortSignal) =>
  deskRequest<DuplicateCompare>(pairPath(pairId), { signal });

/** Two people after all: the pair leaves the list for good. */
export const twoPeople = (pairId: string, commandId: string) =>
  answered(
    deskRequest<DuplicateQueue>(
      `${pairPath(pairId)}/not-same`,
      deskJson("POST", { command_id: commandId }),
    ),
  );

export type MergeCommand = {
  /** One tap is one merge, however often it is sent. */
  commandId: string;
  leadIds: readonly [string, string];
  keep: string;
  /** Who keeps it, where the manager said so. */
  owner?: string | null;
};

export const mergeLeads = ({ commandId, leadIds, keep, owner }: MergeCommand) =>
  answered(
    deskRequest<Merge>(
      "/duplicates/merge",
      deskJson("POST", {
        command_id: commandId,
        lead_ids: leadIds,
        keep,
        ...(owner ? { owner_person_id: owner } : {}),
      }),
    ),
  );

export const takeBack = (mergeId: string, commandId: string) =>
  answered(
    deskRequest<Merge>(
      `/merges/${encodeURIComponent(mergeId)}/undo`,
      deskJson("POST", { command_id: commandId }),
    ),
  );

/** The merges that can still be taken back, the newest first. */
export const readMerges = async (signal?: AbortSignal) =>
  (await deskRequest<{ merges: readonly Merge[] }>("/merges", { signal }))
    .merges;

/* ---------- How many wait, for the menu ---------- */

let waiting: { owner: string; total: number } | null = null;
const listeners = new Set<() => void>();

/** What the last answer said waits: the menu follows the page at once. */
export function sayWaiting(owner: string | null, total: number): void {
  if (!owner || (waiting?.owner === owner && waiting.total === total)) return;
  waiting = { owner, total };
  listeners.forEach((tell) => tell());
}

/** How many pairs wait for this person here; undefined until it is known. */
export function useWaitingPairs(owner: string | null): number | undefined {
  return useSyncExternalStore(
    (tell) => {
      listeners.add(tell);
      return () => {
        listeners.delete(tell);
      };
    },
    () => (owner && waiting?.owner === owner ? waiting.total : undefined),
    () => undefined,
  );
}

/* ---------- The engine's reasons, as a salesperson says them ---------- */

/** One reason in plain words; the server's own for any it adds later. */
export function reasonWords(reason: string): string {
  const alike = reason.match(/^names (\d+)% alike$/);
  if (alike) return Number(alike[1]) >= 90 ? "almost the same name" : "similar names";
  const work = reason.match(/^same work email domain \((.+)\)$/);
  if (work) return `both write from ${work[1]}`;
  switch (reason) {
    case "the same source record":
      return "same enquiry";
    case "same last 10 digits of the phone":
      return "same phone number";
    case "same email apart from a typo":
      return "same email with a typo";
    case "same form or campaign":
      return "same form";
    case "came in within 10 minutes":
      return "came in minutes apart";
    default:
      return reason;
  }
}

const sentence = (words: string) =>
  words.charAt(0).toUpperCase() + words.slice(1);

/**
 * Why two leads stand here, in one line: "Same phone number, similar names",
 * or "Same email, but different phones". The strongest reasons come first, as
 * the server sends them.
 */
export function pairReason(
  pair: Pick<DuplicatePair, "reasons" | "against">,
  most = pair.against.length ? 1 : 2,
): string {
  const reasons = [...new Set(pair.reasons.map(reasonWords))].slice(0, most);
  const against = pair.against.slice(0, 1);
  if (!reasons.length) return sentence(against.join(""));
  return sentence(
    against.length
      ? `${reasons.join(", ")}, but ${against[0]}`
      : reasons.join(", "),
  );
}

const plain = (name: string) =>
  name.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-IN");

export const sameWords = (one: string | null, other: string | null) =>
  !!one && !!other && plain(one) === plain(other);

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

/** First names where room is short; whole ones where two people share one. */
export function shortNames(names: readonly string[]): string[] {
  const short = names.map(firstName);
  return new Set(short).size === new Set(names).size ? short : [...names];
}

/** The two names, or the one they share. */
export const pairName = (one: string, other: string) =>
  sameWords(one, other) ? one : `${one} and ${other}`;

/** "Asha V into Asha Verma", or the one name they share. */
export const mergeName = (merge: Pick<Merge, "kept_name" | "merged_name">) =>
  sameWords(merge.kept_name, merge.merged_name)
    ? merge.kept_name
    : `${merge.merged_name} into ${merge.kept_name}`;

/** The last day a merge can be taken back: "22 Jan", in India's day. */
export const lastDay = (at: string) =>
  new Date(at).toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
  });

/** "22 Jan", in India's day; the year too once it is another one. */
export function dayWords(at: string, now: Date = new Date()): string {
  const day = new Date(at);
  if (Number.isNaN(day.getTime())) return "";
  const zone = { timeZone: "Asia/Kolkata" } as const;
  const year = (date: Date) =>
    date.toLocaleDateString("en-IN", { ...zone, year: "numeric" });
  return day.toLocaleDateString("en-IN", {
    ...zone,
    day: "numeric",
    month: "short",
    ...(year(day) === year(now) ? {} : { year: "numeric" }),
  });
}

/** What two leads say about one thing. */
export type Fact = {
  key: string;
  label: string;
  first: string | null;
  second: string | null;
  same: boolean;
};

const phoneOf = (lead: DuplicateLead) =>
  lead.phone ?? (lead.phone_last4 ? `••• ${lead.phone_last4}` : null);

const workOf = ({ activity }: DuplicateLead) =>
  activity === null || activity === undefined
    ? null
    : activity === 0
      ? "Not yet"
      : activity === 1
        ? "Once"
        : `${activity} times`;

/**
 * The two leads, thing by thing: what both say once, what differs side by
 * side. Nothing neither of them says.
 */
export function pairFacts(
  pair: Pick<DuplicatePair, "first" | "second" | "against">,
  now: Date = new Date(),
): Fact[] {
  const { first, second } = pair;
  const fact = (
    key: string,
    label: string,
    one: string | null,
    other: string | null,
    same = sameWords(one, other),
  ): Fact => ({ key, label, first: one, second: other, same });
  return [
    fact(
      "phone",
      "Phone",
      phoneOf(first),
      phoneOf(second),
      // Four last digits may match by chance: the engine knows the whole number.
      sameWords(phoneOf(first), phoneOf(second)) &&
        !pair.against.includes("different phones"),
    ),
    fact("email", "Email", first.email, second.email),
    fact("company", "Company", first.company, second.company),
    fact("city", "City", first.city, second.city),
    fact("stage", "Stage", first.stage_label, second.stage_label),
    fact(
      "seller",
      "Seller",
      first.owner_name,
      second.owner_name,
      !!first.owner_person_id &&
        first.owner_person_id === second.owner_person_id,
    ),
    fact("source", "From", first.source_label, second.source_label),
    fact(
      "came",
      "Came in",
      dayWords(first.received_at, now),
      dayWords(second.received_at, now),
    ),
    fact("work", "Worked on", workOf(first), workOf(second)),
  ].filter(({ first: one, second: other }) => one || other);
}
