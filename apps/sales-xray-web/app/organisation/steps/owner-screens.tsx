"use client";

/**
 * Several owners. Who becomes one is chosen, then the company's name is typed;
 * they rise to the top step as it is written. On a server that knows one owner
 * only, the same screens pass the company on instead, and say so.
 */
import { LogOut, UserRoundPlus } from "lucide-react";
import { useRef, useState } from "react";

import { displayName } from "../../display-name";
import { commandId } from "../../leads/leads-client";
import { useWorkspaceAccess } from "../../workspace-access";
import { transferOwnership } from "../organisation-api";
import { sameName } from "../organisation-view";
import { ROLE_LABEL } from "../roles";
import { Field, Go, Line, Lines, longWords, styles, Who } from "./kit";
import { addOwner, stepDown, type Owner } from "./owners-client";
import { firstOf, type Person } from "./people";
import { Screen } from "./screen";
import { downShot, gapShot, ownersShot, riseShot } from "./shots";
import { justDone, said, useSave, useTeam } from "./team-data";
import { NotHere } from "./person-screens";

const NUMBER = ["No", "One", "Two", "Three", "Four", "Five", "Six"];

const SINCE = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  timeZone: "Asia/Kolkata",
});
const YEAR = new Intl.DateTimeFormat("en-IN", {
  month: "short",
  year: "numeric",
  timeZone: "Asia/Kolkata",
});
const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" });

/** "Since today", "Since 4 Dec", "Since Mar 2025". */
export function sinceWords(since: string | null, now = new Date()): string {
  if (!since) return "";
  const at = new Date(since);
  if (DAY.format(at) === DAY.format(now)) return "Since today";
  return now.getTime() - at.getTime() < 300 * 86_400_000
    ? `Since ${SINCE.format(at)}`
    : `Since ${YEAR.format(at)}`;
}

/** How much of the name is typed right, 0 to 1. */
export function typedPart(typed: string, name: string): number {
  const tidy = (words: string) =>
    words.trimStart().replace(/\s+/g, " ").toLowerCase();
  const [has, wants] = [tidy(typed), tidy(name).trim()];
  let same = 0;
  while (same < has.length && same < wants.length && has[same] === wants[same])
    same += 1;
  return wants ? same / wants.length : 0;
}

/** One key for one wish: sent again after a lost answer, it is done once. */
function useWish() {
  const kept = useRef<{ wish: string; key: string } | null>(null);
  return (wish: string) => {
    if (kept.current?.wish !== wish) kept.current = { wish, key: commandId() };
    return kept.current.key;
  };
}

export function OwnersScreen() {
  const { owners, people, standing, wide, viewer, go, find } = useTeam();
  const list: Owner[] =
    owners?.owners ??
    people
      .filter((person) => person.role === "owner")
      .map((person) => ({
        personId: person.id,
        name: person.name,
        you: !!person.you,
        since: null,
        closing: false,
      }));
  const here = list.filter((owner) => !owner.closing);
  const shown = here.map((owner) => ({
    ...(find(owner.personId) ?? {
      id: owner.personId,
      name: owner.name ?? "An owner",
      tone: "info" as const,
    }),
    step: 2 as const,
    st: "ok" as const,
    line: owner.you ? "You" : "Owner",
  }));
  const mine = viewer.role === "owner";
  const add = mine && (owners ? owners.canAdd : standing.length > 1);
  return (
    <Screen
      shot={ownersShot(shown, wide)}
      size="low"
      alt={`${here.length} on the top step`}
    >
      <h1>
        {here.length > 1
          ? `${NUMBER[here.length] ?? here.length} owners`
          : here[0]?.you
            ? "You are the only owner"
            : `${firstOf(here[0]?.name ?? "One person")} is the owner`}
      </h1>
      <Lines>
        {list.map((owner) => {
          const name = owner.name ?? "An owner";
          const person = find(owner.personId);
          return (
            <Who
              key={owner.personId}
              feature="team_steps_person_open"
              person={{ id: owner.personId, name, photo: person?.photo }}
              said={
                owner.closing
                  ? "Closing the account"
                  : owner.you
                    ? ["You", sinceWords(owner.since).replace("Since", "since")]
                        .filter(Boolean)
                        .join(", ")
                    : sinceWords(owner.since)
              }
              onOpen={
                person && !owner.you
                  ? () => go("person", owner.personId)
                  : undefined
              }
            />
          );
        })}
        {add ? (
          <Line
            feature="team_steps_make_owner"
            icon={UserRoundPlus}
            label={
              owners === null
                ? "Make someone the owner"
                : "Make someone an owner"
            }
            onClick={() => go("owner-who")}
          />
        ) : null}
        {owners?.canStepDown ? (
          <Line
            feature="team_steps_step_down"
            icon={LogOut}
            label="Step down as owner"
            onClick={() => go("down")}
          />
        ) : null}
      </Lines>
      {mine && owners?.whyNot === "only_owner" ? (
        <p className={styles.sub}>
          With a second owner, you could step down one day.
        </p>
      ) : null}
    </Screen>
  );
}

export function OwnerWhoScreen() {
  const { people, standing, wide, go, viewer, owners } = useTeam();
  const could = people.filter((person) => person.step < 2);
  const [all, setAll] = useState(false);
  if (viewer.role !== "owner")
    return (
      <Screen shot={ownersShot(standing, wide)} size="low" alt="The owners">
        <h1>Only an owner makes owners</h1>
        <p className={styles.sub}>Ask an owner of {viewer.company}.</p>
      </Screen>
    );
  const shown = all ? could : could.slice(0, 12);
  return (
    <Screen
      shot={gapShot(standing, wide)}
      alt="The top step waits for one more"
    >
      <h1>
        {!could.length
          ? "Bring someone in first"
          : owners === null
            ? "Who becomes the owner?"
            : "Who becomes an owner?"}
      </h1>
      {could.length ? (
        <Lines>
          {shown.map((person) => (
            <Who
              key={person.id}
              feature="team_steps_owner_choose"
              person={person}
              said={ROLE_LABEL[person.role]}
              onOpen={() => go("owner", person.id)}
            />
          ))}
          {could.length > shown.length ? (
            <Line
              feature="team_steps_owner_more"
              icon={UserRoundPlus}
              label={`${could.length - shown.length} more`}
              onClick={() => setAll(true)}
            />
          ) : null}
        </Lines>
      ) : (
        <div className={styles.act}>
          <Go
            feature="team_steps_bring_in"
            icon={<UserRoundPlus aria-hidden="true" />}
            onClick={() => go("new")}
          >
            Bring someone in
          </Go>
        </div>
      )}
    </Screen>
  );
}

export function OwnerScreen({ person }: { person: Person }) {
  const { standing, wide, viewer, owners, refresh, instead } = useTeam();
  const access = useWorkspaceAccess();
  const [typed, setTyped] = useState("");
  const { busy, save } = useSave(`${person.first} is not an owner yet`);
  const keyFor = useWish();
  if (viewer.role !== "owner" || person.role === "owner")
    return <OwnersScreen />;
  // Undefined: not known yet, so nothing is promised or sent.
  const passes = owners === null;
  const right = sameName(typed, viewer.company);
  return (
    <Screen
      shot={riseShot(
        standing,
        person,
        typedPart(typed, viewer.company),
        false,
        wide,
      )}
      alt={`${person.first} rises to the top step`}
      foot={
        <Go
          feature="team_steps_owner_save"
          disabled={!right || owners === undefined}
          busy={busy}
          onClick={() =>
            void save(async () => {
              if (passes) {
                await transferOwnership(person.id, typed);
                access?.retry();
                said(
                  `${person.first} is the owner now`,
                  "You are an admin. You both got a mail about it.",
                );
                refresh();
                instead("today");
                return;
              }
              const count = await addOwner(
                person.id,
                typed,
                keyFor(`owner:${person.id}`),
              );
              justDone.owner.set(person.id, count);
              refresh();
              instead("owner-done", person.id);
            })
          }
        >
          {passes
            ? `Make ${person.first} the owner`
            : `Make ${person.first} an owner`}
        </Go>
      }
    >
      <h1 data-long={longWords(person.first)}>
        {passes
          ? `Make ${person.first} the owner?`
          : `Make ${person.first} an owner?`}
      </h1>
      <p className={styles.sub}>
        {passes
          ? `${person.first} gets everything, bills too. You become an admin.`
          : `${person.first} can do everything you can. You stay owner.`}
      </p>
      <Field
        feature="team_steps_owner_name"
        label="Type the company’s name"
        placeholder={viewer.company}
        value={typed}
        maxLength={200}
        autoCapitalize="words"
        enterKeyHint="done"
        onChange={(event) => setTyped(event.target.value)}
      />
    </Screen>
  );
}

/** `who`: the new owner. An address alone makes nobody one. */
export function OwnerDoneScreen({ who }: { who: string | null }) {
  const { find, standing, wide, instead } = useTeam();
  const person = find(who);
  const done = who ? justDone.owner.get(who) : undefined;
  if (!person) return <NotHere />;
  if (!done && person.role !== "owner") return <OwnersScreen />;
  const count = done ?? standing.filter((other) => other.step === 2).length;
  return (
    <Screen
      shot={riseShot(standing, person, 1, true, wide)}
      size="tall"
      alt={`${person.first} stands with you on the top step`}
      foot={
        <Go feature="team_steps_done" onClick={() => instead("owners")}>
          Done
        </Go>
      }
    >
      <h1>{person.first} is an owner now</h1>
      <p className={styles.sub}>
        {count > 2
          ? `All ${(NUMBER[count] ?? String(count)).toLowerCase()} owners`
          : "You both"}{" "}
        got a mail about it.
      </p>
    </Screen>
  );
}

export function DownScreen() {
  const { standing, owners, wide, viewer, you, refresh, instead } = useTeam();
  const access = useWorkspaceAccess();
  const [typed, setTyped] = useState("");
  const { busy, save } = useSave("You are still an owner");
  const keyFor = useWish();
  if (!owners?.canStepDown || !you) return <OwnersScreen />;
  const other =
    standing.find((person) => person.step === 2 && !person.you) ?? null;
  const rest = owners.owners.filter((owner) => !owner.you && !owner.closing);
  const names = rest
    .map((owner) => (owner.name ? firstOf(displayName(owner.name)) : null))
    .filter(Boolean)
    .slice(0, 2)
    .join(" and ");
  return (
    <Screen
      shot={downShot(you, other, typedPart(typed, viewer.company), wide)}
      alt="You go one step down"
      foot={
        <Go
          feature="team_steps_step_down_save"
          warn
          disabled={!sameName(typed, viewer.company)}
          busy={busy}
          onClick={() =>
            void save(async () => {
              await stepDown(typed, keyFor("down"));
              access?.retry();
              said("You are an admin now", "Every owner got a mail about it.");
              refresh();
              instead("today");
            })
          }
        >
          Step down
        </Go>
      }
    >
      <h1>Step down as owner?</h1>
      <p className={styles.sub}>
        You still run the company{names ? ` with ${names}` : ""}, but without
        bills and owners.
      </p>
      <Field
        feature="team_steps_step_down_name"
        label="Type the company’s name"
        placeholder={viewer.company}
        value={typed}
        maxLength={200}
        autoCapitalize="words"
        enterKeyHint="done"
        onChange={(event) => setTyped(event.target.value)}
      />
    </Screen>
  );
}
