"use client";

/**
 * Home's outline before it has read anything: the route's loading screen, and
 * the page until the workspace list says who is looking. A seller sees Dipak's
 * own blocks, an owner the team's floor, each in its place and waiting, as the
 * page draws them while its reads are on the way, so the page takes over
 * without a jump. Which one: the role this device saw last, a seller's until
 * it has seen one (orchestrator, 9 Nov 2026: the route drew the old
 * dashboard's outline, "Last 30 days" and a chart, for 1 to 7 s on 3G).
 *
 * The phone apps' first screen is the same for everybody, and an owner's Home
 * opened on a seller's for as long as the app took to start (23 Dec 2026): it
 * holds every outline, and the stylesheet shows the one this device had last
 * (home-first.module.css).
 */

import { FoundersBrainOutline } from "./founders-brain-link";
import { WhatYouSellOutline } from "./what-you-sell";
import { useStarted } from "./home-first";
import type { HomeRole } from "./home-shape";
import first from "./home-first.module.css";
import { MoneyOutline } from "./money-card";
import { TeamDayWay } from "./day-cards";
import { HeroOutline, OwnHeroOutline, useRunsTeam } from "./hero-outline";
import { TeamDoors, TeamMore, useKeptSides } from "./sales-home";
import { SellerOutline } from "./seller-home";
import { FloorOutline } from "./team-floor";
import { ScopeRow } from "./scope-row";
import { one } from "../ui/one/one";
import styles from "./sales-home.module.css";

const nothing = () => {};

const ROLES: readonly HomeRole[] = ["seller", "manager", "none"];

export function HomeOutline({ role }: { role: HomeRole }) {
  const started = useStarted();
  return (started ? [role] : ROLES).map((name) => (
    <div
      key={name}
      className={first.role}
      data-guess={started ? undefined : name}
    >
      {name === "none" ? (
        <OwnOutline />
      ) : (
        <Outline manager={name === "manager"} started={started} />
      )}
    </div>
  ));
}

/** Somebody without a company: no team, no lead types (personal-home.tsx). */
const OwnOutline = () => (
  <div
    {...one(styles.home)}
    data-home=""
    aria-busy="true"
    aria-label="Loading Home"
    inert
  >
    <OwnHeroOutline />
  </div>
);

function Outline({ manager, started }: { manager: boolean; started: boolean }) {
  const sides = useKeptSides(null);
  const pictured = useRunsTeam();
  return (
    <div {...one(styles.home)} aria-busy="true" aria-label="Loading Home" inert>
      {manager && pictured ? (
        <HeroOutline />
      ) : manager ? (
        <>
          <ScopeRow value="team" onChange={nothing} undated={!started} />
          <WhatYouSellOutline>
            <FoundersBrainOutline />
          </WhatYouSellOutline>
          <div className={styles.mode} data-mode="team" data-still="">
            <FloorOutline
              more={<TeamMore sellers={0} />}
              helpRow={<TeamDayWay />}
              doors={() => <TeamDoors sellers={0} />}
              money={<MoneyOutline />}
            />
          </div>
        </>
      ) : (
        <>
          <FoundersBrainOutline />
          <div className={styles.mode} data-mode="mine" data-still="">
            <SellerOutline access={sides} />
          </div>
        </>
      )}
    </div>
  );
}
