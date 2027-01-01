"use client";

/**
 * Who has the pictures on top of Home, and the page's shape before it has read
 * anything (hero-home.tsx). Apart from the pictures, so a seller's Home and the
 * loading screen never fetch them.
 */
import { createContext, useContext } from "react";

import { can } from "../organisation/roles";
import { useWorkspaceAccess } from "../workspace-access";
import deck from "./hero-deck.module.css";
import styles from "./hero-home.module.css";

/** Whether this page draws the pictures: the app's own Home does, the drawing
 *  board and the Classic Home keep theirs. */
export const HeroHomeOn = createContext(false);

/** Whether this person's team Home has the pictures: those who run the team
 *  and see its money. A Viewer keeps the page as it was. */
export function useRunsTeam(): boolean {
  const on = useContext(HeroHomeOn);
  const access = useWorkspaceAccess();
  const role = access?.workspaces?.find(
    (one) => one.tenant_id === access.context?.tenantId,
  )?.role;
  // Before the workspaces are known, as most who see a team run it.
  return on && (role === undefined || can(role, "leads.manage"));
}

/** The page before it has read anything: every part at its own height. `own`:
 *  somebody without a company, one picture with their seven days. */
function Waiting({ own }: { own: boolean }) {
  return (
    <div className={styles.home} aria-busy="true">
      <div className={deck.deck}>
        <div className={deck.window}>
          <div className={styles.waitHead}>
            <i />
            <i />
          </div>
          <div className={styles.waitSteps}>
            {Array.from({ length: own ? 7 : 14 }, (_, index) => (
              <i
                key={index}
                style={{ height: `${24 + index * (own ? 10 : 5)}%` }}
              />
            ))}
          </div>
        </div>
        {own ? null : <div className={deck.foot} />}
      </div>
      <div className={styles.waitNames} />
      <div className={styles.panels}>
        <div className={styles.plate} data-wait="" />
        <div className={styles.plate} data-wait="" data-second="" />
      </div>
    </div>
  );
}

export const HeroOutline = () => <Waiting own={false} />;
export const OwnHeroOutline = () => <Waiting own />;
