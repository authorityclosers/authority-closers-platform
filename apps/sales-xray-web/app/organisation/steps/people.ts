/**
 * The team as the steps show it: each person's step from what they may do,
 * and one true thing about their day from the same numbers as Home and Team
 * today (team/team-rows.ts). Pure.
 */
import { displayName } from "../../display-name";
import type { Availability } from "../../leads/leave-client";
import { hueOf } from "../family";
import type { OrgMember, OrgRole } from "../organisation-api";
import { count, type TeamRow } from "../team/team-rows";
import type { PlateTone, Standing, StepNumber } from "./shots";

/** Fewer late follow-ups than this are a normal day. */
export const MANY_LATE = 10;

export type Person = Standing &
  Readonly<{
    first: string;
    role: OrgRole;
    email: string | null;
    row: TeamRow | null;
    /** What needs help, in words; null: nothing now. */
    why: string | null;
    need: "no_calls" | "late" | "quiet" | "behind" | null;
    /** In the picture; whoever only looks or pays is in the list alone. */
    stands: boolean;
    away: Availability | null;
  }>;

const STEP: Record<OrgRole, StepNumber> = {
  owner: 2,
  admin: 1,
  manager: 1,
  member: 0,
  viewer: 0,
  finance: 0,
};
export const stepOf = (role: OrgRole): StepNumber => STEP[role] ?? 0;

const TONES: readonly PlateTone[] = [
  "info",
  "good",
  "action",
  "calls",
  "problem",
];
/** Their colour everywhere else in the app (family.tsx). */
export const toneOf = (id: string): PlateTone => TONES[Number(hueOf(id))];

export function firstOf(name: string): string {
  const words = name.trim().split(/\s+/);
  // "Dr. Anjali Rao" is "Dr. Anjali", never "Dr.".
  return words.length > 1 && /^[A-Za-z]{2,4}\.$/.test(words[0])
    ? `${words[0]} ${words[1]}`
    : words[0] || name;
}

/** A name for somebody known by e-mail only: "asha.more@…" is Asha More. */
export function nameFromEmail(email: string): string {
  const local = (email.split("@")[0] ?? "").split("+")[0] ?? "";
  const parts = local
    .split(/[._-]+/)
    .map((part) => part.replace(/\d+$/, ""))
    .filter((part) => /^\p{L}{2,}$/u.test(part));
  return parts.length ? displayName(parts.slice(0, 2).join(" ")) : "";
}

const WEEKDAY = new Intl.DateTimeFormat("en-IN", {
  weekday: "short",
  timeZone: "UTC",
});
const DAY = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const noon = (day: string) => new Date(`${day}T12:00:00Z`);
export const dayAfter = (day: string, days = 1) =>
  new Date(noon(day).getTime() + days * 86_400_000).toISOString().slice(0, 10);

/** "Monday" within a week, else "4 Jan". `ends`: the last day away. */
export function backOn(
  ends: string | null,
  today: string,
  long = false,
): string | null {
  if (!ends) return null;
  const back = dayAfter(ends);
  if (back === dayAfter(today)) return "tomorrow";
  if (back <= dayAfter(today, 7))
    return long
      ? new Intl.DateTimeFormat("en-IN", {
          weekday: "long",
          timeZone: "UTC",
        }).format(noon(back))
      : WEEKDAY.format(noon(back));
  return DAY.format(noon(back));
}

function needOf(row: TeamRow | null): Person["need"] {
  if (!row || row.onLeave) return null;
  if (row.needs.includes("no_calls")) return "no_calls";
  if (row.late >= MANY_LATE) return "late";
  if (row.needs.includes("quiet")) return "quiet";
  return row.needs.includes("behind") ? "behind" : null;
}

/** The people here, the owner first, then by step; those who need help lead
 *  their step. */
export function buildPeople({
  members,
  rows,
  away,
  photos,
  me,
}: {
  members: readonly OrgMember[];
  rows: readonly TeamRow[];
  away: readonly Availability[];
  photos: Readonly<Record<string, string>>;
  me: string | null;
}): Person[] {
  const days = new Map(rows.map((row) => [row.personId, row]));
  const leaves = new Map(away.map((item) => [item.person_id, item]));
  const order = new Map(rows.map((row, at) => [row.personId, at]));
  return members
    .flatMap((member): Person[] => {
      if (member.status !== "active") return [];
      const id = member.personId;
      const name =
        member.name?.trim() ||
        nameFromEmail(member.email ?? "") ||
        member.email ||
        "Someone";
      const row = days.get(id) ?? null;
      const leave = leaves.get(id) ?? null;
      const gone = leave?.state === "on_leave" || row?.onLeave === true;
      const you = id === me;
      const need = gone || you ? null : needOf(row);
      const back = gone
        ? backOn(leave?.ends_on ?? null, leave?.today ?? "")
        : null;
      const line = gone
        ? back
          ? `Back ${back}`
          : "Away"
        : you
          ? "You"
          : need === "no_calls"
            ? "Not started"
            : need === "late"
              ? `${row!.late} late`
              : need === "quiet"
                ? "Quiet"
                : need === "behind"
                  ? "Behind"
                  : row?.calls
                    ? count(row.calls, "call")
                    : "";
      return [
        {
          id,
          name,
          first: firstOf(name),
          step: stepOf(member.role),
          st: gone ? "off" : need ? "need" : "ok",
          tone: toneOf(id),
          line,
          photo: photos[id] ?? null,
          you,
          role: member.role,
          email: member.email,
          row,
          need,
          why:
            need === "no_calls"
              ? "No call yet today"
              : need === "late"
                ? `${row!.late} follow-ups are late`
                : need === "quiet"
                  ? row!.status
                  : need === "behind"
                    ? `${row!.calls} of ${row!.target} calls today`
                    : null,
          stands: member.role !== "viewer" && member.role !== "finance",
          away: leave,
        },
      ];
    })
    .sort(
      (a, b) =>
        b.step - a.step ||
        Number(!!b.you) - Number(!!a.you) ||
        (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999) ||
        a.name.localeCompare(b.name),
    );
}

const WEIGHT = { no_calls: 4, late: 3, quiet: 2, behind: 1 } as const;
/** Who needs help, the most first. */
export const needing = (people: readonly Person[]): Person[] =>
  people
    .filter((person) => person.need)
    .sort(
      (a, b) =>
        WEIGHT[b.need!] - WEIGHT[a.need!] ||
        (b.row?.late ?? 0) - (a.row?.late ?? 0),
    );

/** What the biggest need is, said of one person. */
export function needWords(person: Person): string {
  switch (person.need) {
    case "no_calls":
      return `${person.first} has not started`;
    case "late":
      return `${person.first} has ${person.row?.late} late follow-ups`;
    case "quiet":
      return `${person.first} has gone quiet`;
    case "behind":
      return `${person.first} is behind today`;
    default:
      return person.name;
  }
}

/** The message that fits: a WhatsApp to send, never sent by itself. */
export function helpWords(person: Person): string {
  switch (person.need) {
    case "no_calls":
      return `Hi ${person.first}, no call from you yet today. Is anything stopping you?`;
    case "quiet":
      return `Hi ${person.first}, no call for a while now. Is everything all right?`;
    case "behind":
      return `Hi ${person.first}, ${count(person.row?.calls ?? 0, "call")} so far today. Can I help you catch up?`;
    default:
      return `Hi ${person.first}, `;
  }
}

/** The groups of the People list, highest step first. */
export function peopleGroups(people: readonly Person[]) {
  return [
    {
      key: "owners",
      title:
        people.filter((person) => person.step === 2).length > 1
          ? "Owners"
          : "Owner",
      may: "Everything",
      people: people.filter((person) => person.step === 2),
    },
    {
      key: "lead",
      title: "Lead the team",
      may: "See all leads, give leads",
      people: people.filter((person) => person.step === 1),
    },
    {
      key: "sell",
      title: "Sell",
      may: "See their own leads",
      people: people.filter((person) => person.role === "member"),
    },
    {
      key: "look",
      title: "Look or pay",
      may: "Change nothing",
      people: people.filter((person) => !person.stands),
    },
  ].filter((group) => group.people.length);
}

/* ----- Ten new leads ----- */

/** Somebody's part of the next ten leads, in percent for each person: the
 *  others keep their own proportion to each other. Adds up to 100. */
export function sharesWith(
  parts: readonly { id: string; share: number }[],
  id: string,
  ofTen: number,
): Record<string, number> {
  const mine = Math.max(0, Math.min(10, Math.round(ofTen))) * 10;
  const others = parts.filter((part) => part.id !== id);
  const theirs = 100 - mine;
  const had = others.reduce((sum, part) => sum + part.share, 0);
  const exact = others.map((part) => ({
    id: part.id,
    share: had
      ? (part.share / had) * theirs
      : theirs / Math.max(1, others.length),
  }));
  const given = Object.fromEntries(
    exact.map((part) => [part.id, Math.floor(part.share + 1e-9)]),
  );
  let left = theirs - Object.values(given).reduce((sum, n) => sum + n, 0);
  for (const part of [...exact].sort((a, b) => (b.share % 1) - (a.share % 1))) {
    if (left <= 0) break;
    given[part.id] += 1;
    left -= 1;
  }
  return { ...given, [id]: others.length ? mine : 100 };
}

/* ----- Holidays ----- */

const NATIONAL = [
  ["Republic Day", "01-26"],
  ["Maharashtra Day", "05-01"],
  ["Independence Day", "08-15"],
  ["Gandhi Jayanti", "10-02"],
  ["Christmas", "12-25"],
] as const;

/** The next time each fixed holiday comes, soonest first. */
export function holidaysAhead(today: string): { name: string; day: string }[] {
  const year = Number(today.slice(0, 4));
  return NATIONAL.map(([name, at]) => {
    const now = `${year}-${at}`;
    return { name, day: now >= today ? now : `${year + 1}-${at}` };
  }).sort((a, b) => a.day.localeCompare(b.day));
}
