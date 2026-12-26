"use client";

/** One person: what they may do, their leads, target and days away; handing
 *  over what is late; and leaving. */
import {
  CalendarOff,
  ChevronRight,
  Check,
  Crown,
  Eye,
  Inbox,
  LogOut,
  Phone,
  Target,
  Unplug,
  UserRoundCheck,
  UserRoundPlus,
  UsersRound,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { indiaToday } from "../../dashboard/home-day";
import { useHomeRead } from "../../dashboard/home-load";
import {
  inr,
  monthName,
  readRevenueTargets,
  saveRevenueTargets,
} from "../../dashboard/revenue-client";
import { WhatsAppLogo } from "../../leads/brand-glyphs";
import {
  commandId,
  LeadsError,
  saveRep,
  whatsappHref,
} from "../../leads/leads-client";
import {
  readMyAvailability,
  saveAvailability,
  type Availability,
} from "../../leads/leave-client";
import { applyShare, leftWords } from "../../leads/team-engine-client";
import { notify } from "../../notice-center";
import { Skeleton } from "../../ui/kit";
import { lateLeads } from "../people/manager-day";
import { takeBack } from "../people/take-back";
import {
  addMember,
  changeRole,
  removeMember,
  type OrgRole,
} from "../organisation-api";
import { can, mayManage, ROLE_LABEL, rolesToGive } from "../roles";
import { useLeadSplit } from "../setup/lead-split";
import { TargetsSheet } from "../team/targets-sheet";
import { count } from "../team/team-rows";
import {
  Count,
  Face,
  Go,
  Line,
  Lines,
  longWords,
  Pick,
  Soft,
  styles,
  Toggle,
} from "./kit";
import { readLeaving, type Leaving } from "./owners-client";
import {
  backOn,
  dayAfter,
  firstOf,
  helpWords,
  sharesWith,
  stepOf,
  toneOf,
  type Person,
} from "./people";
import { Screen } from "./screen";
import {
  besideShot,
  cardsShot,
  mayShot,
  newShot,
  ownersShot,
  personShot,
  tenShot,
} from "./shots";
import { justDone, refusal, said, useSave, useTeam } from "./team-data";

export const MAY: Record<Exclude<OrgRole, "owner">, [string, string]> = {
  member: ["Sells", "Sees only own leads and calls"],
  manager: [
    "Leads the team",
    "Sees everyone’s leads, gives leads, sets targets",
  ],
  admin: ["Runs it with you", "Everything, but no bills and no new owners"],
  viewer: ["Only looks", "Sees the team’s work, changes nothing"],
  finance: ["Pays the bills", "Sees and pays bills, no leads"],
};
const mayWords = (role: OrgRole) =>
  role === "owner" ? "Everything" : MAY[role][0];

/** Nobody by this address: they left, or the link is another company's. */
export function NotHere() {
  const { tab } = useTeam();
  return (
    <Screen>
      <h1>This person is not here</h1>
      <p className={styles.sub}>They may have left, or the link is old.</p>
      <div className={styles.act}>
        <Go feature="team_steps_everyone" onClick={() => tab("people")}>
          See everyone
        </Go>
      </div>
    </Screen>
  );
}

/** What this viewer may do for this person. */
function useMay(person: Person) {
  const { viewer } = useTeam();
  const manages =
    can(viewer.role, "members.manage") &&
    !person.you &&
    person.role !== "owner" &&
    mayManage(viewer.role, person.role);
  return {
    manages,
    leads: can(viewer.role, "leads.manage"),
    makesOwner:
      viewer.role === "owner" && !person.you && person.role !== "owner",
  };
}

export function PersonScreen({ person }: { person: Person }) {
  const { standing, wide, go, team, viewer, owners, targets } = useTeam();
  const may = useMay(person);
  const revenue = useHomeRead(
    may.leads ? "steps:targets" : "steps:none:targets",
    async (signal) =>
      may.leads ? readRevenueTargets(undefined, signal) : null,
  );
  const month = revenue.value?.sellers.find(
    (seller) => seller.person_id === person.id,
  );
  const aim = month?.own ?? month?.split ?? null;
  const calls = targets
    .find((item) => item.person_id === person.id)
    ?.targets.find((line) => line.metric === "calls" && line.period === "day");
  const rep = team?.reps.find((item) => item.person_id === person.id) ?? null;
  const page = `/organisation/people/${encodeURIComponent(person.id)}`;
  const ownerCount =
    owners?.owners.filter((owner) => !owner.closing).length ??
    standing.filter((other) => other.step === 2).length;
  const youOwn = person.you && viewer.role === "owner";
  const away =
    person.away?.state === "on_leave"
      ? `Back ${backOn(person.away.ends_on, person.away.today, true) ?? "when they say"}`
      : person.away?.state === "scheduled"
        ? "Soon"
        : "Here";
  const canAway =
    !!person.away &&
    (person.you || may.leads) &&
    person.away.can_edit !== false;
  return (
    <Screen
      shot={
        person.stands
          ? youOwn
            ? ownersShot(standing, wide)
            : personShot(person, standing, wide)
          : null
      }
      size="low"
      alt={`${person.name}, ${mayWords(person.role)}`}
    >
      <h1 data-long={youOwn ? undefined : longWords(person.name)}>
        {youOwn
          ? ownerCount > 1
            ? "You are an owner"
            : "You are the only owner"
          : person.name}
      </h1>
      {youOwn ? null : person.why ? (
        <p className={styles.sub} data-tone="action">
          {person.why}
        </p>
      ) : person.st === "off" ? (
        <p className={styles.sub}>Away now</p>
      ) : person.row?.calls ? (
        <p className={styles.sub} data-tone="good">
          {count(person.row.calls, "call")} today
        </p>
      ) : (
        <p className={styles.sub}>{ROLE_LABEL[person.role]}</p>
      )}
      {youOwn && ownerCount <= 1 ? (
        <div className={styles.act}>
          <Go
            feature="team_steps_make_owner"
            icon={
              standing.length > 1 ? undefined : (
                <UserRoundPlus aria-hidden="true" />
              )
            }
            onClick={() => go(standing.length > 1 ? "owner-who" : "new")}
          >
            {standing.length > 1 ? "Make someone an owner" : "Bring someone in"}
          </Go>
        </div>
      ) : null}
      {person.need && may.leads ? (
        <div className={styles.act}>
          {person.need === "late" ? (
            <Go
              feature="team_steps_hand_over"
              onClick={() => go("handover", person.id)}
            >
              Hand over
            </Go>
          ) : (
            <Go
              feature="team_steps_write"
              icon={<WhatsAppLogo size={21} />}
              href={whatsappHref("", helpWords(person))}
              newTab
            >
              Write to {person.first}
            </Go>
          )}
        </div>
      ) : null}
      <Lines>
        {youOwn && ownerCount > 1 ? (
          <Line
            feature="team_steps_owners"
            icon={UsersRound}
            label="Owners"
            value={`${ownerCount}`}
            onClick={() => go("owners")}
          />
        ) : null}
        {may.makesOwner && person.step === 1 ? (
          <Line
            feature="team_steps_make_owner"
            icon={Crown}
            label={`Make ${person.first} an owner`}
            onClick={() => go("owner", person.id)}
          />
        ) : null}
        {youOwn ? null : (
          <Line
            feature="team_steps_may"
            icon={Eye}
            label="May do"
            value={mayWords(person.role)}
            onClick={may.manages ? () => go("may", person.id) : undefined}
          />
        )}
        {rep && may.leads && person.stands ? (
          <Line
            feature="team_steps_leads"
            icon={Inbox}
            label="New leads"
            value={
              person.step > 0 && !rep.available && !rep.on_leave
                ? "None"
                : rep.taking_leads === false ||
                    (!rep.available && !rep.on_leave)
                  ? "Paused"
                  : rep.on_leave
                    ? "Skips"
                    : "Taking"
            }
            onClick={() => go("leads", person.id)}
          />
        ) : null}
        {may.leads && (month || person.row || rep) ? (
          <Line
            feature="team_steps_target"
            icon={Target}
            label="Target"
            value={
              aim
                ? `${inr(aim)} this month`
                : calls?.value
                  ? `${calls.value} calls a day`
                  : "None"
            }
            onClick={() => go("target", person.id)}
          />
        ) : null}
        {canAway ? (
          <Line
            feature="team_steps_away"
            icon={CalendarOff}
            label="Away"
            value={away}
            onClick={() => go("away", person.id)}
          />
        ) : null}
        <Line
          feature="team_steps_person_page"
          icon={Phone}
          label={
            person.you ? "Your calls and page" : "Calls, tasks and coaching"
          }
          href={page}
        />
        {may.makesOwner && person.step !== 1 ? (
          <Line
            feature="team_steps_make_owner"
            icon={Crown}
            label={`Make ${person.first} an owner`}
            onClick={() => go("owner", person.id)}
          />
        ) : null}
        {may.manages ? (
          <Line
            feature="team_steps_leave"
            icon={LogOut}
            label={`${person.first} leaves`}
            onClick={() => go("leave", person.id)}
          />
        ) : null}
        {person.you && !youOwn ? (
          <Line
            feature="team_steps_leave_company"
            icon={LogOut}
            label="Leave the company"
            onClick={() => go("leave", person.id)}
          />
        ) : null}
        {youOwn && ownerCount > 1 ? (
          <Line
            feature="team_steps_step_down"
            icon={LogOut}
            label="Step down as owner"
            onClick={() => go("down")}
          />
        ) : null}
      </Lines>
    </Screen>
  );
}

/* ---------- What they may do ---------- */

/** The big choices: two for a team, the rarer ones behind one tap. */
export function MayPicks({
  value,
  onChange,
  give,
  feature,
}: {
  value: OrgRole;
  onChange: (role: Exclude<OrgRole, "owner">) => void;
  /** What this viewer may give. */
  give: readonly OrgRole[];
  feature: string;
}) {
  const main = ["member", "manager"] as const;
  const rare = (["admin", "viewer", "finance"] as const).filter((role) =>
    give.includes(role),
  );
  const [more, setMore] = useState(
    !(main as readonly string[]).includes(value),
  );
  return (
    <>
      <div className={styles.picks} role="group" aria-label="What they may do">
        {(more ? rare : main.filter((role) => give.includes(role))).map(
          (role) => (
            <Pick
              key={role}
              feature={feature}
              title={MAY[role][0]}
              text={MAY[role][1]}
              on={value === role}
              onPick={() => onChange(role)}
            />
          ),
        )}
      </div>
      {rare.length ? (
        <button
          data-sx-feature="team_steps_something_else"
          type="button"
          className={styles.more}
          onClick={() => setMore((was) => !was)}
        >
          {more ? "Sells or leads the team" : "Something else"}
          <ChevronRight aria-hidden="true" />
        </button>
      ) : null}
    </>
  );
}

export function MayScreen({ person }: { person: Person }) {
  const { standing, wide, viewer, refresh, back } = useTeam();
  const [role, setRole] = useState<OrgRole>(person.role);
  const { busy, save } = useSave("That was not saved");
  const stands = role !== "viewer" && role !== "finance";
  return (
    <Screen
      shot={mayShot(person, stands ? stepOf(role) : 0, standing, wide)}
      alt={`${person.first} on the step “${mayWords(role)}”`}
      foot={
        <Go
          feature="team_steps_may_save"
          disabled={role === person.role}
          busy={busy}
          onClick={() =>
            void save(async () => {
              await changeRole(person.id, role);
              said(`${person.first}: ${mayWords(role)}`);
              refresh();
              back();
            })
          }
        >
          Save
        </Go>
      }
    >
      <h1>What may {person.first} do?</h1>
      <MayPicks
        feature="team_steps_may_choose"
        value={role}
        onChange={setRole}
        give={rolesToGive(viewer.role)}
      />
    </Screen>
  );
}

/* ---------- New leads ---------- */

const CAP_STEP = 5;

export function LeadsScreen({ person }: { person: Person }) {
  const { team, wide, refresh, back } = useTeam();
  const split = useLeadSplit();
  const rep = team?.reps.find((item) => item.person_id === person.id) ?? null;
  const takers = split.parts.filter(
    (part) =>
      split.people.find((other) => other.person_id === part.id)?.available ||
      part.share > 0,
  );
  const listed = split.parts.find((part) => part.id === person.id) ?? null;
  const usual = split.on
    ? Math.round((listed?.share ?? 0) / 10)
    : Math.round(10 / Math.max(1, takers.length));
  const [chosen, setChosen] = useState<number | null>(null);
  const wasPaused = rep
    ? rep.taking_leads === false || (!rep.available && !rep.on_leave)
    : false;
  const [paused, setPaused] = useState<boolean | null>(null);
  const [cap, setCap] = useState<number | null | undefined>(undefined);
  const { busy, save } = useSave("That was not saved");
  // What the split will be once the new number is in it.
  const wanted = useRef(false);
  const ten = chosen ?? usual;
  const off = paused ?? wasPaused;
  const most = cap === undefined ? (rep?.max_open ?? null) : cap;
  const newShare = chosen !== null && chosen !== usual;
  const newRules =
    !!rep &&
    ((paused !== null && paused !== wasPaused) ||
      (cap !== undefined && cap !== rep.max_open));
  const canSplit =
    split.status === "ready" && split.canEdit && !!listed && takers.length > 1;
  const put = (next: number) => {
    const value = Math.max(0, Math.min(10, next));
    setChosen(value);
    const shares = sharesWith(
      split.parts.map((part) => ({
        id: part.id,
        // Switched on from "in turn": everybody taking leads starts even.
        share: split.on
          ? part.share
          : takers.some((taker) => taker.id === part.id)
            ? 100 / takers.length
            : 0,
      })),
      person.id,
      value,
    );
    split.setOn(true);
    for (const [id, share] of Object.entries(shares))
      split.setShare(id, String(share));
    wanted.current = true;
  };
  return (
    <Screen
      shot={tenShot(person, off ? 0 : ten, wide)}
      size="low"
      alt={`${off ? 0 : ten} of ten new leads stand lit before ${person.first}`}
      foot={
        <Go
          feature="team_steps_leads_save"
          disabled={!newShare && !newRules}
          busy={busy || split.busy}
          onClick={() =>
            void save(async () => {
              if (newRules && rep)
                await saveRep(rep, {
                  available: !off,
                  max_open: most,
                  languages: rep.languages,
                  areas: rep.areas,
                  interests: rep.interests,
                });
              if (newShare && !(await split.save()))
                throw new LeadsError("The share was not saved.", 0);
              said(
                off
                  ? `New leads skip ${person.first} now`
                  : newShare
                    ? `${ten} of the next 10 go to ${person.first}`
                    : "Saved",
              );
              refresh();
              back();
            })
          }
        >
          Save
        </Go>
      }
    >
      <h1>
        {off
          ? `No new leads for ${person.first}`
          : canSplit && (split.on || chosen !== null)
            ? `${ten} of the next 10 go to ${person.first}`
            : `${person.first} gets new leads in turn`}
      </h1>
      {canSplit && !off ? (
        <Count
          feature="team_steps_leads_count"
          label={`of the next ten leads for ${person.first}`}
          value={ten}
          less={ten > 0}
          more={ten < 10}
          onLess={() => put(ten - 1)}
          onMore={() => put(ten + 1)}
        />
      ) : null}
      <div className={`${styles.plate} ${styles.list}`}>
        <Toggle
          feature="team_steps_leads_pause"
          title="Pause new leads"
          on={off}
          disabled={!rep}
          onChange={setPaused}
        />
        <div className={styles.setting}>
          <span>Most open leads</span>
          <Count
            small
            feature="team_steps_leads_most"
            label="most open leads at one time"
            value={most === null ? "No limit" : most}
            less={most === null || most > CAP_STEP}
            more={most !== null}
            onLess={() => setCap(most === null ? 100 : most - CAP_STEP)}
            onMore={() =>
              setCap(most === null || most >= 100 ? null : most + CAP_STEP)
            }
          />
        </div>
      </div>
      {rep ? (
        <p className={styles.sub}>
          {person.first} has {count(rep.open_leads, "open lead")} now.
        </p>
      ) : null}
    </Screen>
  );
}

/* ---------- Targets ---------- */

/** A step up or down that suits the size of the number. */
export const moneyStep = (value: number) =>
  value >= 10_000_000 ? 1_000_000 : value >= 1_000_000 ? 100_000 : 50_000;

export function TargetScreen({ person }: { person: Person | null }) {
  const { standing, wide, rows, targets, setTargets, refresh, back, go, find } =
    useTeam();
  const read = useHomeRead("steps:targets", (signal) =>
    readRevenueTargets(undefined, signal),
  );
  const known = read.value;
  const seller = person
    ? known?.sellers.find((item) => item.person_id === person.id)
    : null;
  const now = person
    ? (seller?.own ?? seller?.split ?? 0)
    : (known?.organisation ??
      known?.sellers.reduce((sum, item) => sum + (item.own ?? 0), 0) ??
      0);
  const [value, setValue] = useState<number | null>(null);
  const [typing, setTyping] = useState(false);
  const [daily, setDaily] = useState(false);
  const { busy, save } = useSave("The target was not saved");
  const amount = value ?? now;
  const sale = known?.one_sale?.amount ?? known?.typical_deal ?? null;
  const sales = sale && amount ? Math.ceil(amount / sale) : 0;
  const people = person
    ? rows.filter((row) => row.personId === person.id)
    : rows;
  const calls = person
    ? targets
        .find((item) => item.person_id === person.id)
        ?.targets.find(
          (line) => line.metric === "calls" && line.period === "day",
        )?.value
    : undefined;
  const editable = !!known?.can_manage && (!person || !!seller);
  const month = known ? monthName(known.month) : "This month";
  return (
    <Screen
      shot={
        person?.stands
          ? personShot({ ...person, st: "ok", line: "" }, standing, wide)
          : null
      }
      size="low"
      alt={person ? `${person.first} on their step` : ""}
      foot={
        editable ? (
          <Go
            feature="team_steps_target_save"
            disabled={amount === now}
            busy={busy}
            onClick={() =>
              void save(async () => {
                await saveRevenueTargets(
                  known.month,
                  person
                    ? { sellers: [{ person_id: person.id, amount }] }
                    : { organisation: amount },
                );
                said(
                  amount
                    ? `${person ? person.first : "The team"}: ${inr(amount)} in ${month}`
                    : "The target is gone",
                );
                refresh();
                back();
              })
            }
          >
            Save
          </Go>
        ) : undefined
      }
    >
      <h1>{person ? `${person.first}’s ${month}` : `The team’s ${month}`}</h1>
      {!known && !read.failed ? <Skeleton height={72} radius={18} /> : null}
      {read.failed && !known ? (
        <p className={styles.sub}>
          The month’s target did not load. Calls a day still work.
        </p>
      ) : null}
      {editable ? (
        <>
          <Count
            feature="team_steps_target_count"
            label={person ? `${person.first}’s target` : "the team’s target"}
            value={inr(amount)}
            less={amount > 0}
            onLess={() => setValue(Math.max(0, amount - moneyStep(amount - 1)))}
            onMore={() => setValue(amount + moneyStep(amount))}
          />
          {sales ? (
            <p className={styles.sub} data-mid="">
              {count(sales, "sale")} at {inr(sale!)} each
            </p>
          ) : null}
        </>
      ) : null}
      <div className={`${styles.plate} ${styles.list}`}>
        {editable ? (
          <div className={styles.setting}>
            <span>Type it</span>
            <span className={styles.times}>
              ₹
              <input
                data-sx-feature="team_steps_target_type"
                data-sx-kind="change"
                inputMode="numeric"
                aria-label="Target in rupees"
                style={{ width: 130 }}
                value={
                  typing
                    ? amount || ""
                    : amount
                      ? amount.toLocaleString("en-IN")
                      : ""
                }
                placeholder="0"
                onFocus={() => setTyping(true)}
                onBlur={() => setTyping(false)}
                onChange={(event) =>
                  setValue(
                    Math.min(
                      10_000_000_000,
                      Number(event.target.value.replace(/\D/g, "")) || 0,
                    ),
                  )
                }
              />
            </span>
          </div>
        ) : null}
        <ul style={{ margin: 0, padding: 0, listStyle: "none" }}>
          {people.length ? (
            <Line
              feature="team_steps_calls_a_day"
              icon={Phone}
              label="Calls and meetings"
              value={person ? (calls ? `${calls} calls a day` : "Not set") : ""}
              onClick={() => setDaily(true)}
            />
          ) : null}
          {person ? (
            <Line
              feature="team_steps_target_team"
              icon={UsersRound}
              label="The whole team"
              value={known?.organisation ? inr(known.organisation) : ""}
              onClick={() => go("target")}
            />
          ) : null}
        </ul>
      </div>
      {!person && known?.sellers.length ? (
        <ul
          className={`${styles.plate} ${styles.list}`}
          aria-label="Each seller"
        >
          {known.sellers.map((item) => {
            const one = find(item.person_id);
            const theirs = item.own ?? item.split;
            return (
              <li key={item.person_id} className={styles.who}>
                <button
                  data-sx-feature="team_steps_target_person"
                  type="button"
                  disabled={!one}
                  onClick={() => go("target", item.person_id)}
                >
                  <Face
                    person={{
                      id: item.person_id,
                      name: one?.name ?? item.name,
                      photo: one?.photo,
                    }}
                    size={40}
                  />
                  <span>
                    <b>{one?.name ?? item.name}</b>
                    <small>
                      {item.own === null && item.split !== null
                        ? "An even part"
                        : ""}
                    </small>
                  </span>
                  <strong>{theirs ? inr(theirs) : "None"}</strong>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      <TargetsSheet
        open={daily}
        onClose={() => setDaily(false)}
        people={people}
        who={person ? person.first : "Everyone"}
        current={targets}
        onSaved={setTargets}
      />
    </Screen>
  );
}

/* ---------- Away ---------- */

const LONG_DAY = new Intl.DateTimeFormat("en-IN", {
  weekday: "long",
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});

/** The last day away for each quick choice. `today`: India's day. */
export function awayChoices(today: string) {
  const day = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7;
  return [
    { key: "today", label: "Tomorrow", ends: today },
    { key: "two", label: "The day after", ends: dayAfter(today) },
    // Sunday is the last day away; asked on a Sunday, that is next week's.
    {
      key: "monday",
      label: day === 6 ? "Next Monday" : "Monday",
      ends: dayAfter(today, day === 6 ? 7 : 6 - day),
    },
  ].filter(
    // A day said twice keeps its own name.
    (choice, at, all) =>
      at === 0 ||
      (choice.ends !== all[0].ends &&
        all.findLastIndex((other) => other.ends === choice.ends) === at),
  );
}

export function AwayScreen({ person }: { person: Person }) {
  const { wide, refresh, back, instead, viewer } = useTeam();
  // Your own days are yours to read, whatever you may see of the team.
  const [mine, setMine] = useState<Availability | null>(null);
  useEffect(() => {
    if (person.away || !person.you) return;
    const control = new AbortController();
    readMyAvailability(control.signal).then(setMine, () => undefined);
    return () => control.abort();
  }, [person.away, person.you]);
  const value = person.away ?? mine;
  const today = value?.today ?? indiaToday();
  const choices = awayChoices(today);
  const [key, setKey] = useState(choices.at(-1)!.key);
  const [day, setDay] = useState("");
  const { busy, save } = useSave("That was not saved");
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const ends =
    key === "day"
      ? day > today
        ? dayAfter(day, -1)
        : null
      : (choices.find((choice) => choice.key === key)?.ends ?? null);
  const isAway = value?.state === "on_leave" || value?.state === "scheduled";
  const name = person.you ? "You" : person.first;
  const send = (choice: Parameters<typeof saveAvailability>[1]) => {
    const what = JSON.stringify(choice);
    if (attempt.current?.key !== what)
      attempt.current = { key: what, id: commandId() };
    return saveAvailability(value!, choice, attempt.current.id);
  };
  const late = person.row?.late ?? 0;
  if (isAway && value)
    return (
      <Screen
        shot={besideShot(person, 0, "need", wide, { quiet: true })}
        size="low"
        alt={`${name} away`}
        foot={
          <Go
            feature="team_steps_away_back"
            icon={<UserRoundCheck aria-hidden="true" />}
            busy={busy}
            onClick={() =>
              void save(async () => {
                await send({ status: "available" });
                said(person.you ? "You are here" : `${person.first} is here`);
                refresh();
                back();
              })
            }
          >
            {person.you ? "I am here" : `${person.first} is here`}
          </Go>
        }
      >
        <h1>
          {value.state === "scheduled"
            ? `${name} will be away from ${LONG_DAY.format(new Date(`${value.starts_on}T12:00:00Z`))}`
            : `${name} ${person.you ? "are" : "is"} away`}
        </h1>
        <p className={styles.sub}>
          {value.ends_on
            ? `Back ${LONG_DAY.format(new Date(`${dayAfter(value.ends_on)}T12:00:00Z`))}.`
            : "Until somebody says otherwise."}{" "}
          New leads skip {person.you ? "you" : person.first} until then.
        </p>
      </Screen>
    );
  return (
    <Screen
      shot={besideShot(person, 0, "need", wide, {
        quiet: true,
        line: ends ? `Back ${backOn(ends, today)}` : "Away",
      })}
      size="low"
      alt={`${name}, away`}
      foot={
        <Go
          feature="team_steps_away_save"
          disabled={!value || !ends}
          busy={busy}
          onClick={() =>
            void save(async () => {
              await send({
                status: "on_leave",
                starts_on: today,
                ends_on: ends,
                reason: null,
              });
              said(`${name} ${person.you ? "are" : "is"} away`);
              refresh();
              if (late && !person.you && can(viewer.role, "leads.manage"))
                instead("handover", person.id);
              else back();
            })
          }
        >
          {late && !person.you ? "Next" : "Save"}
        </Go>
      }
    >
      <h1>
        {name} {person.you ? "come" : "comes"} back
      </h1>
      <div className={styles.chips} role="group" aria-label="Back on">
        {choices.map((choice) => (
          <button
            key={choice.key}
            data-sx-feature="team_steps_away_choose"
            data-sx-kind="change"
            type="button"
            aria-pressed={key === choice.key}
            onClick={() => setKey(choice.key)}
          >
            {choice.label}
          </button>
        ))}
        <button
          data-sx-feature="team_steps_away_choose"
          data-sx-kind="change"
          type="button"
          aria-pressed={key === "day"}
          onClick={() => setKey("day")}
        >
          Another day
        </button>
      </div>
      {key === "day" ? (
        <div className={`${styles.plate} ${styles.list}`}>
          <label className={styles.setting}>
            <span>Back on</span>
            <input
              data-sx-feature="team_steps_away_day"
              data-sx-kind="change"
              type="date"
              min={dayAfter(today)}
              value={day}
              onChange={(event) => setDay(event.target.value)}
            />
          </label>
        </div>
      ) : null}
      <p className={styles.sub}>
        New leads skip {person.you ? "you" : person.first} until then.
      </p>
    </Screen>
  );
}

/* ---------- Hand over what is late ---------- */

const EVERYONE = "everyone";

export function HandOverScreen({ person }: { person: Person }) {
  const { team, people, wide, refresh, tab } = useTeam();
  const late = person.row?.late ?? 0;
  const others = useMemo(
    () =>
      (team?.reps ?? [])
        .filter((rep) => rep.person_id !== person.id && rep.available)
        .map((rep) => ({
          rep,
          person: people.find((other) => other.id === rep.person_id) ?? null,
        }))
        .sort(
          (a, b) =>
            (a.person?.row?.late ?? 0) - (b.person?.row?.late ?? 0) ||
            a.rep.open_leads - b.rep.open_leads,
        ),
    [team, people, person.id],
  );
  const [to, setTo] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const chosen = to ?? others[0]?.rep.person_id ?? null;
  const taker = others.find((other) => other.rep.person_id === chosen) ?? null;
  const takerName = taker
    ? firstOf(taker.person?.name ?? taker.rep.name)
    : "the team";
  const { busy, save } = useSave("The leads were not moved");
  const shown = all ? others : others.slice(0, 3);
  const move = () =>
    void save(async () => {
      const command = commandId();
      const ids = await lateLeads(person.id);
      const done = ids.length
        ? await applyShare({
            command_id: command,
            lead_ids: ids,
            rule: "even",
            sellers: taker
              ? [taker.rep.person_id]
              : others.map((other) => other.rep.person_id),
            spread_all: true,
            preview: false,
          })
        : null;
      const moved = done?.moved ?? 0;
      notify({
        id: "hand-over",
        tone: moved ? "success" : "info",
        title: moved
          ? `${count(moved, "lead")} with ${takerName} now`
          : ids.length
            ? "No lead was moved"
            : "Nothing is late any more",
        message: (done && leftWords(done.left).join(", ")) || undefined,
        timeout: 10_000,
        action:
          moved && done?.undo_until
            ? {
                label: "Undo",
                icon: "none",
                run: () => void takeBack(command, person.first),
              }
            : undefined,
      });
      refresh();
      tab("today");
    });
  return (
    <Screen
      shot={besideShot(person, late, "need", wide)}
      size="low"
      alt={`${count(late, "late follow-up")} beside ${person.first}`}
      foot={
        late && others.length ? (
          <Go
            feature="team_steps_hand_over_save"
            busy={busy}
            disabled={!chosen}
            onClick={move}
          >
            {taker ? `Give them to ${takerName}` : "Share them out"}
          </Go>
        ) : undefined
      }
    >
      <h1>
        {late
          ? others.length
            ? `Who takes the ${late}?`
            : "Nobody else takes leads now"
          : `${person.first} has nothing late`}
      </h1>
      {late && others.length ? (
        <div className={styles.picks} role="group" aria-label="Who takes them">
          {shown.map(({ rep, person: other }) => (
            <Pick
              key={rep.person_id}
              feature="team_steps_hand_over_to"
              title={firstOf(other?.name ?? rep.name)}
              text={
                other?.row
                  ? `${count(other.row.calls, "call")} today, ${other.row.late} late`
                  : count(rep.open_leads, "open lead")
              }
              face={
                <Face
                  person={{
                    id: rep.person_id,
                    name: other?.name ?? rep.name,
                    photo: other?.photo,
                  }}
                  size={34}
                />
              }
              on={chosen === rep.person_id}
              onPick={() => setTo(rep.person_id)}
            />
          ))}
          {others.length > 1 ? (
            <Pick
              feature="team_steps_hand_over_to"
              title={
                others.length === 2 ? "Both, half each" : "Everyone, the same"
              }
              on={chosen === EVERYONE}
              onPick={() => setTo(EVERYONE)}
            />
          ) : null}
        </div>
      ) : null}
      {others.length > shown.length && late ? (
        <button
          data-sx-feature="team_steps_hand_over_more"
          type="button"
          className={styles.more}
          onClick={() => setAll(true)}
        >
          {others.length - shown.length} more{" "}
          <ChevronRight aria-hidden="true" />
        </button>
      ) : null}
    </Screen>
  );
}

/* ---------- Leaving ---------- */

export function LeaveScreen({ person }: { person: Person }) {
  const { wide, refresh, instead, go, seats } = useTeam();
  const [stays, setStays] = useState<Leaving | null | undefined>(undefined);
  useEffect(() => {
    const control = new AbortController();
    readLeaving(person.id, control.signal).then(
      (value) => setStays(value),
      () => {
        if (!control.signal.aborted) setStays(null);
      },
    );
    return () => control.abort();
  }, [person.id]);
  const { busy, save } = useSave(`${person.first} was not removed`);
  const leads = stays?.openLeads ?? null;
  const late = person.row?.late ?? 0;
  return (
    <Screen
      shot={besideShot(person, leads ?? 12, "ok", wide, {
        quiet: true,
        line: "Leaves",
      })}
      size="low"
      alt={`${person.first} is dim, the leads stay lit`}
      foot={
        <Go
          feature="team_steps_leave_save"
          warn
          // Not before it is known what stays and what stops.
          disabled={stays === undefined}
          busy={busy}
          onClick={() =>
            void save(async () => {
              await removeMember(person.id);
              refresh();
              justDone.left.set(person.id, { first: person.first, leads });
              instead("left", person.id);
            })
          }
        >
          {person.first} leaves
        </Go>
      }
    >
      <h1>
        {leads
          ? `${count(leads, "open lead")} ${leads === 1 ? "stays" : "stay"} in ${person.first}’s name`
          : `${person.first} leaves today?`}
      </h1>
      {stays?.expectCall ? (
        <p className={styles.sub} data-tone="action">
          {stays.expectCall} of them{" "}
          {stays.expectCall === 1 ? "expects" : "expect"} a call this week
        </p>
      ) : null}
      <Lines>
        <Line icon={X} label="Sign-in ends now" />
        {stays?.apps ? (
          <Line icon={Unplug} label="Connected apps stop" value={stays.apps} />
        ) : null}
        <Line icon={Check} tone="good" label="Calls, sales and notes stay" />
        {seats && !seats.exempt ? (
          <Line icon={Check} tone="good" label="One place is free again" />
        ) : null}
      </Lines>
      {late ? (
        <Soft
          feature="team_steps_hand_over"
          onClick={() => go("handover", person.id)}
        >
          First give away the {late} late ones
        </Soft>
      ) : null}
    </Screen>
  );
}

/** You leave: everybody may, but for an owner, who steps down first. */
export function LeaveCompanyScreen({ person }: { person: Person }) {
  const { wide, viewer, standing } = useTeam();
  const { busy, save } = useSave("You are still here");
  return (
    <Screen
      shot={
        person.stands
          ? besideShot(person, 12, "ok", wide, { quiet: true, line: "Leaves" })
          : ownersShot(
              standing.filter((other) => other.step === 2),
              wide,
            )
      }
      size="low"
      alt="You are dim, the leads stay lit"
      foot={
        <Go
          feature="team_steps_leave_company_save"
          warn
          busy={busy}
          onClick={() =>
            void save(async () => {
              await removeMember(person.id);
              // A whole new page: nothing of the company may stay on this one.
              // eslint-disable-next-line @next/next/no-location-assign-relative-destination
              window.location.assign("/dashboard");
            })
          }
        >
          Leave the company
        </Go>
      }
    >
      <h1 data-long={longWords(viewer.company)}>Leave {viewer.company}?</h1>
      <Lines>
        <Line icon={X} label="You see nothing here any more" />
        <Line icon={Check} tone="good" label="Leads and calls stay here" />
        <Line icon={Check} tone="good" label="An owner can invite you back" />
      </Lines>
    </Screen>
  );
}

/** `who`: the person who has just left, or left some day. */
export function LeftScreen({ who }: { who: string | null }) {
  const { wide, tab, left } = useTeam();
  const done = who ? justDone.left.get(who) : undefined;
  const known = left?.find((item) => item.personId === who);
  if (!done && !known) return <NotHere />;
  const name = done?.first ?? (known?.name ? firstOf(known.name) : "");
  const kept = (done ? done.leads : known?.leads) ?? 0;
  return (
    <Screen
      shot={cardsShot(kept || 20, wide)}
      size="tall"
      alt="The leads stand where they were"
      foot={
        <Go feature="team_steps_done" onClick={() => tab("today")}>
          Done
        </Go>
      }
    >
      <h1>{name || "That person"} has left</h1>
      <p className={styles.sub}>
        {kept
          ? `${count(kept, "lead")} still ${kept === 1 ? "carries" : "carry"} the name. `
          : "The leads still carry the name. "}
        {left
          ? `You can bring ${name || "them"} back any day, under People.`
          : ""}
      </p>
    </Screen>
  );
}

const DATE = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "long",
  timeZone: "Asia/Kolkata",
});

export function GoneScreen({ who }: { who: string | null }) {
  const { left, standing, wide, viewer, refresh, tab, seats } = useTeam();
  const { busy, save } = useSave("The invitation was not sent");
  const person = left?.find((item) => item.personId === who) ?? null;
  if (!person) return <NotHere />;
  const name = person.name ?? person.email ?? "Someone";
  const first = firstOf(name);
  const role = (
    rolesToGive(viewer.role).includes(person.role as OrgRole)
      ? person.role
      : "member"
  ) as Exclude<OrgRole, "owner">;
  const full = seats && !seats.exempt && seats.seatsAvailable < 1;
  const shot = newShot(name, 0, standing, wide, { close: true, line: "Left" });
  return (
    <Screen
      shot={{
        ...shot,
        lit: [0.2, 0, 0],
        plates: shot.plates.map((plate) =>
          plate.k === "new"
            ? { ...plate, st: "off" as const, tone: toneOf(person.personId) }
            : plate,
        ),
      }}
      size="low"
      alt={`${first} is dim`}
    >
      <h1 data-long={longWords(name)}>{name}</h1>
      {person.leftAt ? (
        <p className={styles.sub}>
          Left on {DATE.format(new Date(person.leftAt))}
        </p>
      ) : null}
      {person.email ? (
        <div className={styles.act}>
          <Go
            feature="team_steps_bring_back"
            icon={<UserRoundPlus aria-hidden="true" />}
            busy={busy}
            href={full ? "/settings/plan" : undefined}
            onClick={() =>
              void save(async () => {
                await addMember(person.email!, role);
                said(
                  `The invitation is on its way to ${first}`,
                  "The old leads come back with the same sign-in.",
                );
                refresh();
                tab("people");
              })
            }
          >
            {full ? "All places are taken" : `Bring ${first} back`}
          </Go>
        </div>
      ) : (
        <p className={styles.sub}>
          No e-mail is known, so an invitation can’t go out.
        </p>
      )}
      <Lines>
        {person.email ? (
          <Line icon={Eye} label="Will be" value={ROLE_LABEL[role]} />
        ) : null}
        <Line
          icon={Inbox}
          label="Leads in this name"
          value={person.leads.toLocaleString("en-IN")}
        />
        <Line
          icon={Phone}
          label="Calls"
          value={person.calls.toLocaleString("en-IN")}
        />
      </Lines>
    </Screen>
  );
}

export { refusal };
