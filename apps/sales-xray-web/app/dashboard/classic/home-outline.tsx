// Classic computer Home, frozen as v1.122.0 shipped it (b651c72). Shown only at
// 900 px and wider on the Classic layout; phones and New use ../ (sx-uiux gate rule:
// existing desktop stays unchanged; new desktop work goes behind New). 12 Dec 2026.
"use client";

/**
 * Home's outline before it has read anything: the route's loading screen, and
 * the page until the workspace list says who is looking. A seller sees Dipak's
 * own blocks, an owner the team's floor, each in its place and waiting, as the
 * page draws them while its reads are on the way, so the page takes over
 * without a jump. Which one: the role this device saw last, a seller's until
 * it has seen one (orchestrator, 9 Nov 2026: the route drew the old
 * dashboard's outline, "Last 30 days" and a chart, for 1 to 7 s on 3G).
 */

import { OutcomeTiles, TILE_SETS } from "./outcome-tiles";
import { TeamMore, useKeptSides } from "./sales-home";
import { SellerOutline } from "./seller-home";
import { FloorOutline } from "./team-floor";
import { ScopeRow } from "./scope-row";
import styles from "./sales-home.module.css";

const nothing = () => {};

export function HomeOutline({ manager }: { manager: boolean }) {
  const sides = useKeptSides(null);
  return (
    <div
      className={styles.home}
      aria-busy="true"
      aria-label="Loading Home"
      inert
    >
      {manager ? (
        <>
          <ScopeRow value="team" onChange={nothing} />
          <div className={styles.mode} data-mode="team" data-still="">
            <FloorOutline
              outcomes={
                <OutcomeTiles
                  period={7}
                  onPeriod={nothing}
                  performance={null}
                  failed={false}
                  tiles={TILE_SETS.outcomes}
                  layout="grid"
                />
              }
              more={<TeamMore sellers={0} />}
            />
          </div>
        </>
      ) : (
        <div className={styles.mode} data-mode="mine" data-still="">
          <SellerOutline access={sides} />
        </div>
      )}
    </div>
  );
}
