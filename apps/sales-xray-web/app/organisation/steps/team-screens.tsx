"use client";

/** Team's three tabs: today on the steps, the people, the month. */
import {
  Building2,
  CalendarOff,
  CheckCheck,
  ChevronRight,
  Crown,
  LogOut,
  Phone,
  Search,
  Settings2,
  Target,
  UserRoundPlus,
} from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";

import { useHomeRead } from "../../dashboard/home-load";
import { indiaToday } from "../../dashboard/home-day";
import { inr, readRevenue, type Revenue } from "../../dashboard/revenue-client";
import { WhatsAppLogo } from "../../leads/brand-glyphs";
import { whatsappHref } from "../../leads/leads-client";
import { DaySummaryRow } from "../../settings/day-summary";
import { Skeleton } from "../../ui/kit";
import { can, ROLE_LABEL } from "../roles";
import { count } from "../team/team-rows";
import { Face, Go, Line, Lines, longWords, styles, Who } from "./kit";
import {
  helpWords,
  nameFromEmail,
  needing,
  needWords,
  peopleGroups,
  type Person,
} from "./people";
import { Screen } from "./screen";
import { isMany, teamShot } from "./shots";
import { useTeam } from "./team-data";

/** How to help this person first: hand over what is late, or write to them.
 *  A colleague's number is not kept, so a call is theirs to make. */
function helpFor(person: Person, go: ReturnType<typeof useTeam>["go"]) {
  return person.need === "late"
    ? {
        label: "Hand over",
        onClick: () => go("handover", person.id),
        feature: "team_steps_hand_over",
      }
    : {
        label: "Write",
        href: whatsappHref("", helpWords(person)),
        feature: "team_steps_write",
      };
}

export function TodayScreen() {
  const team = useTeam();
  const { standing, wide, go, viewer } = team;
  const invites = can(viewer.role, "members.manage");
  const shot = teamShot(standing, wide);
  const alt = "Your team on three steps";
  if (standing.length <= 1)
    return (
      <Screen shot={shot} alt={alt}>
        <h1>Bring in your first seller</h1>
        {invites ? (
          <div className={styles.act}>
            <Go
              feature="team_steps_bring_in"
              icon={<UserRoundPlus aria-hidden="true" />}
              onClick={() => go("new")}
            >
              Bring someone in
            </Go>
          </div>
        ) : (
          <p className={styles.sub}>An owner can invite people.</p>
        )}
      </Screen>
    );
  if (!team.dayKnown)
    return (
      <Screen shot={shot} alt={alt}>
        <h1>Today did not load</h1>
        <p className={styles.sub}>Your people are here, their calls are not.</p>
        <div className={styles.act}>
          <Go feature="team_steps_try_again" onClick={team.refresh}>
            Try again
          </Go>
        </div>
      </Screen>
    );
  const first = needing(standing);
  const [top] = first;
  const away = standing.filter((person) => person.st === "off").length;
  const fine = standing.filter(
    (person) => person.st === "ok" && !person.you,
  ).length;
  const calm = [
    fine ? `${fine} ${fine === 1 ? "is" : "are"} working` : null,
    away ? `${away} away` : null,
  ]
    .filter(Boolean)
    .join(", ");
  if (!top)
    return (
      <Screen shot={shot} alt={alt}>
        <h1>
          {team.totals.calls ? "Everyone is working" : "No calls yet today"}
        </h1>
        <div className={`${styles.plate} ${styles.figures}`}>
          <div>
            <b>{team.totals.calls}</b>
            <span>Calls</span>
          </div>
          <div>
            <b>{team.totals.talked}</b>
            <span>Picked up</span>
          </div>
          <div>
            <b>{team.totals.late}</b>
            <span>Late</span>
          </div>
        </div>
      </Screen>
    );
  const help = helpFor(top, go);
  return (
    <Screen shot={shot} alt={alt}>
      <h1>{needWords(top)}</h1>
      <div className={styles.act}>
        {help.href ? (
          <Go
            feature={help.feature}
            href={help.href}
            newTab
            icon={<WhatsAppLogo size={21} />}
          >
            Write to {top.first}
          </Go>
        ) : (
          <Go feature={help.feature} onClick={help.onClick}>
            Hand over
          </Go>
        )}
      </div>
      <ul className={`${styles.plate} ${styles.list}`}>
        {first.slice(1, 3).map((person) => (
          <Who
            key={person.id}
            feature="team_steps_person_open"
            person={person}
            said={person.why}
            tone="action"
            onOpen={() => go("person", person.id)}
            act={helpFor(person, go)}
          />
        ))}
        {first.length > 3 || calm ? (
          <Line
            feature="team_steps_everyone"
            icon={CheckCheck}
            tone="good"
            label={
              first.length > 3 ? `${first.length - 3} more need you` : calm
            }
            value={
              team.totals.target
                ? `${team.totals.aimedCalls} of ${team.totals.target} calls`
                : count(team.totals.calls, "call")
            }
            onClick={() => team.tab("people")}
          />
        ) : null}
      </ul>
    </Screen>
  );
}

/* ---------- People ---------- */

type Gone = {
  id: string;
  name: string;
  said: string;
  open: () => void;
};

const DAY_MONTH = new Intl.DateTimeFormat("en-IN", {
  month: "long",
  timeZone: "Asia/Kolkata",
});

export function PeopleScreen() {
  const team = useTeam();
  const { people, go, wide, viewer } = team;
  const invites = can(viewer.role, "members.manage");
  const [asked, setAsked] = useState("");
  const many = isMany(people);
  const wanted = asked.trim().toLowerCase();
  const fits = (name: string) => name.toLowerCase().includes(wanted);
  const groups = peopleGroups(people.filter((person) => fits(person.name)));
  const away: Gone[] = [
    ...team.invited.map((member) => ({
      id: member.inviteId,
      name: nameFromEmail(member.email ?? "") || member.email || "Someone",
      said: `Invited, ${ROLE_LABEL[member.role]}`,
      open: () => go("invited", member.inviteId),
    })),
    ...team.expired.map((invite) => ({
      id: invite.inviteId,
      name: nameFromEmail(invite.email) || invite.email,
      said: "The invitation ran out",
      open: () => go("invited", invite.inviteId),
    })),
    ...(team.left ?? [])
      .filter((person) => !team.find(person.personId))
      .map((person) => ({
        id: person.personId,
        name: person.name ?? person.email ?? "Someone",
        said: person.leftAt
          ? `Left in ${DAY_MONTH.format(new Date(person.leftAt))}`
          : "Left",
        open: () => go("gone", person.personId),
      })),
  ].filter((person) => fits(person.name));
  const todayOf = (person: Person) =>
    person.you
      ? "You"
      : (person.why ??
        (person.st === "off"
          ? person.line
          : person.row?.calls
            ? person.row.target && !wide
              ? `${person.row.calls} of ${person.row.target} calls`
              : count(person.row.calls, "call")
            : person.stands && person.step === 0
              ? "No calls yet"
              : ROLE_LABEL[person.role]));
  const leadsOf = (person: Person) => {
    const rep = team.team?.reps.find((item) => item.person_id === person.id);
    if (person.step > 0 || !rep) return "None";
    return rep.available ? "In turn" : "Paused";
  };
  return (
    <Screen>
      <h1 className={styles.unseen}>People</h1>
      {many ? (
        <label className={styles.search}>
          <Search aria-hidden="true" />
          <input
            data-sx-feature="team_steps_search"
            type="search"
            value={asked}
            placeholder={`Search ${people.length} people`}
            aria-label="Search people"
            onChange={(event) => setAsked(event.target.value)}
          />
        </label>
      ) : null}
      {wide ? (
        <div className={styles.columns} aria-hidden="true">
          <span>Name</span>
          <span>Calls</span>
          <span>Late</span>
          <span>New leads</span>
          <span>Today</span>
          <span />
        </div>
      ) : null}
      {groups.map((group) => (
        <section key={group.key} aria-label={group.title}>
          <h2 className={styles.group}>
            {group.title}
            {many ? <em>{group.people.length}</em> : null}
            <span>{group.may}</span>
          </h2>
          <ul
            className={`${styles.plate} ${styles.list} ${styles.rowsWide ?? ""}`}
            style={{ marginTop: 14 }}
          >
            {group.people.map((person) =>
              wide ? (
                <li key={person.id}>
                  <button
                    data-sx-feature="team_steps_person_open"
                    type="button"
                    className={styles.row}
                    onClick={() => go("person", person.id)}
                  >
                    <Face person={person} size={36} />
                    <b>{person.name}</b>
                    <span>
                      {!person.row
                        ? ""
                        : person.row.target
                          ? `${person.row.calls} of ${person.row.target}`
                          : person.row.calls}
                    </span>
                    <span>{person.row ? person.row.late : ""}</span>
                    <span>{person.stands ? leadsOf(person) : ""}</span>
                    <span data-tone={person.why ? "action" : undefined}>
                      {todayOf(person)}
                    </span>
                    <ChevronRight
                      className={styles.chevron}
                      aria-hidden="true"
                    />
                  </button>
                </li>
              ) : (
                <Who
                  key={person.id}
                  feature="team_steps_person_open"
                  person={person}
                  said={todayOf(person)}
                  tone={person.why ? "action" : undefined}
                  onOpen={() => go("person", person.id)}
                />
              ),
            )}
          </ul>
        </section>
      ))}
      {!groups.length && !away.length ? (
        <p className={styles.sub}>Nobody here is called “{asked.trim()}”.</p>
      ) : null}
      {people.length === 1 && invites && !wanted ? (
        <div className={styles.act}>
          <Go
            feature="team_steps_bring_in"
            icon={<UserRoundPlus aria-hidden="true" />}
            onClick={() => go("new")}
          >
            Bring someone in
          </Go>
        </div>
      ) : null}
      {away.length ? (
        <section aria-label="Not here">
          <h2 className={styles.group}>Not here</h2>
          <ul
            className={`${styles.plate} ${styles.list} ${styles.rowsWide ?? ""}`}
            style={{ marginTop: 14 }}
          >
            {away.map((person) => (
              <Who
                key={person.id}
                feature="team_steps_not_here_open"
                person={person}
                said={person.said}
                onOpen={person.open}
              />
            ))}
          </ul>
        </section>
      ) : null}
      {wanted ? null : (
        <Lines label="More">
          <Line
            feature="team_steps_company"
            icon={Building2}
            label="The company"
            onClick={() => go("company")}
          />
          <Line
            feature="team_steps_owners"
            icon={Crown}
            label="Owners"
            value={
              people.filter((person) => person.role === "owner").length || ""
            }
            onClick={() => go("owners")}
          />
          <Line
            feature="team_steps_old_page"
            icon={Settings2}
            label="Places, phones and roles"
            href="/settings/team"
          />
          <DaySummaryRow />
        </Lines>
      )}
    </Screen>
  );
}

/* ---------- Month ---------- */

/** Days of this month still to come, today with them. */
const daysLeft = (today: string) =>
  new Date(
    Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0),
  ).getUTCDate() -
  Number(today.slice(8, 10)) +
  1;

/** The month's own headline: what is still to win. */
export function monthWords(
  revenue: Pick<Revenue, "won" | "target">,
  today: string,
) {
  const left = daysLeft(today);
  if (!revenue.target)
    return {
      title: revenue.won
        ? `${inr(revenue.won)} won this month`
        : "Nothing won yet this month",
      sub: "No target is set.",
    };
  const open = revenue.target - revenue.won;
  return {
    title: open > 0 ? `${inr(open)} to go` : "The target is done",
    sub: `${inr(revenue.won)} of ${inr(revenue.target)}, ${
      left === 1 ? "the last day" : `${left} days left`
    }`,
  };
}

export function MonthScreen() {
  const { standing, go, wide, viewer, find } = useTeam();
  const revenue = useHomeRead("steps:month", (signal) =>
    readRevenue("team", signal),
  );
  const sellers = useMemo(
    () =>
      [...(revenue.value?.sellers ?? [])].sort(
        (a, b) =>
          b.won - a.won ||
          (b.target ?? 0) - (a.target ?? 0) ||
          a.name.localeCompare(b.name),
      ),
    [revenue.value],
  );
  if (standing.length <= 1)
    return (
      <Screen>
        <h1>No month yet</h1>
        <p className={styles.sub}>It starts with your first seller.</p>
        {can(viewer.role, "members.manage") ? (
          <div className={styles.act}>
            <Go
              feature="team_steps_bring_in"
              icon={<UserRoundPlus aria-hidden="true" />}
              onClick={() => go("new")}
            >
              Bring someone in
            </Go>
          </div>
        ) : null}
      </Screen>
    );
  if (!revenue.value)
    return (
      <Screen>
        {revenue.failed ? (
          <>
            <h1>The month did not load</h1>
            <p className={styles.sub}>Check your connection and try again.</p>
          </>
        ) : (
          <div
            className={styles.loading}
            aria-busy="true"
            aria-label="Loading the month"
          >
            <Skeleton height={76} radius={18} />
            <Skeleton height={320} radius={24} />
          </div>
        )}
      </Screen>
    );
  const words = monthWords(revenue.value, indiaToday());
  const change = (
    <div className={styles.act}>
      <Go
        feature="team_steps_targets"
        icon={<Target aria-hidden="true" />}
        onClick={() => go("target")}
      >
        {revenue.value.target ? "Change the targets" : "Set the targets"}
      </Go>
    </div>
  );
  const long = sellers.length > 7;
  return (
    <Screen>
      <div className={styles.month}>
        <h1>{words.title}</h1>
        <p className={styles.sub}>{words.sub}</p>
      </div>
      {long && !wide ? change : null}
      {wide ? (
        <div className={styles.columns} data-month="" aria-hidden="true">
          <span>Name</span>
          <span>Won</span>
          <span>Target</span>
          <span>Sales</span>
          <span />
        </div>
      ) : null}
      <ul className={`${styles.plate} ${styles.list} ${styles.rowsWide ?? ""}`}>
        {sellers.map((seller) => {
          const known = find(seller.person_id);
          const person = {
            id: seller.person_id,
            name: known?.name ?? seller.name,
            photo: known?.photo,
          };
          const sales = seller.deals
            ? count(seller.deals, "sale")
            : "No sale yet";
          const open = () => go("person", seller.person_id);
          return wide ? (
            <li key={person.id}>
              <button
                data-sx-feature="team_steps_person_open"
                type="button"
                className={styles.row}
                data-month=""
                disabled={!known}
                onClick={open}
              >
                <Face person={person} size={36} />
                <b>{person.name}</b>
                <strong>{inr(seller.won)}</strong>
                <span>{seller.target ? inr(seller.target) : "None"}</span>
                <span>{sales}</span>
                <ChevronRight className={styles.chevron} aria-hidden="true" />
              </button>
            </li>
          ) : (
            <li key={person.id} className={styles.who}>
              <button
                data-sx-feature="team_steps_person_open"
                type="button"
                disabled={!known}
                onClick={open}
              >
                <Face person={person} size={40} />
                <span>
                  <b>{person.name}</b>
                  <small>{sales}</small>
                </span>
                <strong>
                  {inr(seller.won)}
                  <small>
                    {seller.target ? `of ${inr(seller.target)}` : "no target"}
                  </small>
                </strong>
              </button>
            </li>
          );
        })}
      </ul>
      {long && !wide ? null : change}
    </Screen>
  );
}

/* ---------- Everybody else ---------- */

/** What a seller sees: where they stand, and what is theirs to do. */
export function OwnScreen() {
  const { viewer, standing, owners, wide, go, you } = useTeam();
  const works = can(viewer.role, "leads.work");
  const others = (owners?.owners ?? []).filter((owner) => !owner.you);
  // A server that shows a seller only themselves still says who owns it.
  const shown = [
    ...standing.map((person) => ({
      ...person,
      line: person.you ? "You" : "",
      st: "ok" as const,
    })),
    ...others
      .filter((owner) => !standing.some((p) => p.id === owner.personId))
      .slice(0, 2)
      .map((owner) => ({
        id: owner.personId,
        name: owner.name ?? "An owner",
        step: 2 as const,
        st: "ok" as const,
        tone: "info" as const,
        line: "",
      })),
  ];
  const shot = teamShot(shown, wide);
  const names = others
    .map((owner) => owner.name)
    .filter(Boolean)
    .slice(0, 2)
    .join(" and ");
  return (
    <Screen
      shot={
        shown.length > 1
          ? shot
          : {
              ...shot,
              plates: shot.plates.filter((plate) => plate.k !== "new"),
            }
      }
      alt="Where you stand in the team"
    >
      <h1 data-long={longWords(viewer.company)}>
        {works
          ? `You sell for ${viewer.company}`
          : `You are with ${viewer.company}`}
      </h1>
      {works ? (
        <div className={styles.act}>
          <Go
            feature="team_steps_own_day"
            icon={<Phone aria-hidden="true" />}
            href={`/organisation/people/${encodeURIComponent(viewer.personId)}`}
          >
            See your day
          </Go>
        </div>
      ) : null}
      <Lines>
        {names ? (
          <Line
            icon={Crown}
            label={others.length > 1 ? "Owners" : "Owner"}
            value={names}
          />
        ) : null}
        {works && you ? (
          <Line
            feature="team_steps_away"
            icon={CalendarOff}
            label="Say you are away"
            onClick={() => go("away", viewer.personId)}
          />
        ) : null}
        {you ? (
          <Line
            feature="team_steps_leave_company"
            icon={LogOut}
            label="Leave the company"
            onClick={() => go("leave", viewer.personId)}
          />
        ) : null}
      </Lines>
      {can(viewer.role, "team.view") ? (
        <Link
          data-sx-feature="team_steps_old_page"
          className={styles.more}
          href="/settings/team"
        >
          Everyone in the company <ChevronRight aria-hidden="true" />
        </Link>
      ) : null}
    </Screen>
  );
}
