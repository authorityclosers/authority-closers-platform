"use client";

/**
 * /ask-dipak?view=train: a new seller's own seven days, or the owner's side of
 * them. Whoever has neither hears that there is nothing for them.
 */
import { usePathname } from "next/navigation";
import { useState } from "react";

import { FullScreen } from "../../ai-training/training-frame";
import { useWorkspaceAccess } from "../../workspace-access";
import { ASK_PATH } from "../nav";
import { Ring } from "../practice/ring";
import { readBuyers } from "../practice/company-buyers";
import { Failed, Main, Stage, useRead, Waiting } from "../practice/stage";
import { readStanding } from "./client";
import { OwnerTraining } from "./owner";
import { SellerWeek } from "./seller";

export function Training({ back, to }: { back: () => void; to: string }) {
  const path = usePathname();
  const context = useWorkspaceAccess()?.context;
  const who = context ? `${context.personId}:${context.tenantId}` : "";
  const { data, problem, again, set } = useRead(`${who}:train`, readStanding);
  /** Without them, or on an older server, the days are as they were. */
  const cards = useRead(`${who}:buyers`, readBuyers);
  /** An admin on the path: their own days first, the team's a tap away. */
  const [team, setTeam] = useState(false);
  if (data && !data.mine && (data.manages || data.can_switch))
    return (
      <OwnerTraining
        who={who}
        standing={data}
        back={back}
        to={to}
        onStanding={set}
      />
    );
  if (data?.mine && team)
    return (
      <OwnerTraining
        who={who}
        standing={data}
        back={() => setTeam(false)}
        to="Your days"
        onStanding={set}
      />
    );
  return (
    <FullScreen path={path?.startsWith("/review-fixture/") ? path : ASK_PATH}>
      {data?.mine ? (
        <SellerWeek
          mine={data.mine}
          buyers={cards.data?.buyers}
          back={back}
          onChange={set}
          side={
            data.manages
              ? {
                  word: "Your team",
                  feature: "train_team",
                  onTap: () => setTeam(true),
                }
              : null
          }
        />
      ) : data ? (
        <Stage
          screen="none"
          title="No training for you now"
          object={<Ring pieces={[]} />}
          onBack={back}
        >
          <Main feature="train_none_back" onClick={back}>
            Go back
          </Main>
        </Stage>
      ) : problem ? (
        <Failed words={problem.message} onBack={back} onRetry={() => again()} />
      ) : (
        <Waiting onBack={back} />
      )}
    </FullScreen>
  );
}
