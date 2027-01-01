"use client";

/**
 * How a role play went: five plain things, each with one line about what was
 * said, and one sentence to try next. A talk too short, an AI that is off or
 * marks that don't stand on the talk give no score, and the screen says which.
 */
import { ArrowRight, Check, Minus } from "lucide-react";

import { useWorkspaceAccess } from "../../workspace-access";
import { askInChat, go } from "../nav";
import { FactsScore } from "./facts";
import { readMine, scorePlay, type Thing } from "./client";
import styles from "./practice.module.css";
import { Ring, type Piece } from "./ring";
import { times } from "./say";
import { Failed, Main, Stage, useRead } from "./stage";
import { Wave } from "./wave";

const PIECE: readonly Piece[] = ["clear", "part", "good"];
const SAYS = ["Not in this talk", "Partly", "Done"] as const;
const ICON = [ArrowRight, Minus, Check] as const;

function Told({ thing }: { thing: Thing }) {
  const Icon = ICON[thing.level];
  return (
    <li className={styles.thing} data-level={thing.level}>
      <span className={styles.mark}>
        <Icon size={16} strokeWidth={3} aria-hidden="true" />
      </span>
      <span className={styles.rowWords}>
        <strong>
          {thing.name}
          <span className={styles.heard}>. {SAYS[thing.level]}.</span>
        </strong>
        <span>{thing.line}</span>
      </span>
    </li>
  );
}

export function Score({
  who,
  chat,
  back,
}: {
  who: string;
  chat: string;
  back: () => void;
}) {
  // Not kept: after more answers the same chat has another score.
  const { data, problem, again } = useRead(
    `${who}:score:${chat}`,
    () => scorePlay(chat),
    false,
  );
  const mine = useRead(`${who}:mine`, readMine).data;
  const access = useWorkspaceAccess();
  const here = access?.workspaces?.find(
    (one) => one.tenant_id === access.context?.tenantId,
  );
  /** Only a seller's and a manager's marks stand on the team's page. */
  const seen =
    here?.kind === "organisation" &&
    (here.role === "member" || here.role === "manager");
  if (problem)
    return (
      <Failed
        words={problem.message}
        onBack={back}
        onRetry={
          problem.status === 404 || problem.status === 403
            ? null
            : () => again()
        }
      />
    );
  if (!data)
    return (
      <Stage
        screen="listening"
        title="Going through your talk"
        lead="This takes a few seconds"
        object={<Wave mood="heard" />}
        onBack={back}
      />
    );
  if (data.facts) {
    const buyer = mine?.buyers.find((one) => one.id === data.buyer_id);
    return (
      <FactsScore
        data={data}
        facts={data.facts}
        conversation={
          data.score ? (
            <ul className={styles.things}>
              {data.score.things.map((thing) => (
                <Told key={thing.id} thing={thing} />
              ))}
            </ul>
          ) : null
        }
        manager={seen}
        back={back}
        onAgain={() =>
          buyer
            ? askInChat(buyer.ask, "Practice")
            : go({ kind: "practice", screen: "buyers" })
        }
        onRetry={() => again(true)}
      />
    );
  }
  if (data.state === "scored" && data.score) {
    const { score } = data;
    const buyer = mine?.buyers.find((one) => one.id === data.buyer_id);
    return (
      <Stage
        screen="score"
        title={score.try_next}
        lead="Try this next time"
        object={
          <Ring pieces={score.things.map((thing) => PIECE[thing.level])}>
            <strong>{score.right}</strong>
            <span>of {score.total}</span>
          </Ring>
        }
        onBack={back}
      >
        <ul className={styles.things}>
          {score.things.map((thing) => (
            <Told key={thing.id} thing={thing} />
          ))}
        </ul>
        <Main
          feature="practice_score_try_again"
          onClick={() =>
            buyer
              ? askInChat(buyer.ask, "Practice")
              : go({ kind: "practice", screen: "buyers" })
          }
        >
          Try again
        </Main>
        <p className={styles.small}>
          A practice score by AI. It can be wrong.
          {seen ? " Your manager sees the marks, never the talk." : ""}
        </p>
      </Stage>
    );
  }
  const more = Math.max(1, data.turns_needed - data.turns);
  const [title, lead, way] =
    data.state === "too_short"
      ? ([
          "A little more talk first",
          data.turns >= data.turns_needed
            ? "Your answers were very short. Say a full sentence or two."
            : `${times(more, "more answer")}, then there is enough to score.`,
          "Go on talking",
        ] as const)
      : data.state === "off"
        ? ([
            "Scores aren’t switched on here yet",
            "They need Ask Dipak’s AI. Your talk is kept in your chats.",
            "Back to the talk",
          ] as const)
        : ([
            "No score this time",
            "It didn’t come out right, so nothing is shown. Your talk is kept.",
            "Try again",
          ] as const);
  return (
    <Stage
      screen={data.state}
      title={title}
      lead={lead}
      object={
        <Ring pieces={Array.from({ length: 5 }, () => "clear" as const)} />
      }
      onBack={back}
    >
      <Main
        feature="practice_score_way_on"
        onClick={data.state === "later" ? () => again(true) : back}
      >
        {way}
      </Main>
    </Stage>
  );
}
