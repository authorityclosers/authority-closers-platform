"use client";

/** Choose the buyer to practise with; the talk itself is Ask Dipak's chat. */
import { useState } from "react";

import { haptic } from "../../ui/haptics";
import { askInChat, go } from "../nav";
import { readMine } from "./client";
import styles from "./practice.module.css";
import { Failed, Main, Stage, useRead, Waiting } from "./stage";
import { Wave } from "./wave";

export function Buyers({ who, back }: { who: string; back: () => void }) {
  const { data, problem, again } = useRead(`${who}:mine`, readMine);
  const [picked, setPicked] = useState<string | null>(null);
  if (!data)
    return problem ? (
      <Failed
        words={problem.message}
        onBack={back}
        onRetry={problem.status === 403 ? null : () => again()}
      />
    ) : (
      <Waiting onBack={back} />
    );
  const buyer =
    data.buyers.find((one) => one.id === picked) ??
    // The company's own buyers stand first.
    data.buyers[data.buyers[0]?.own ? 0 : 1];
  if (!data.role_play_on)
    return (
      <Stage
        screen="buyers-off"
        title="Buyers aren’t switched on here yet"
        lead="They need Ask Dipak’s AI. The lessons and the weekly test work without it."
        object={<Wave mood="doubt" />}
        onBack={back}
      >
        <Main
          feature="practice_buyers_read_instead"
          onClick={() => go({ kind: "lesson", id: buyer.lesson_id })}
        >
          Read a lesson
        </Main>
      </Stage>
    );
  return (
    <Stage
      screen="buyers"
      title={`“${buyer.line}”`}
      object={<Wave mood={buyer.id} />}
      onBack={back}
    >
      <div className={styles.chips} role="group" aria-label="Choose your buyer">
        {data.buyers.map((one) => (
          <button
            data-sx-feature="practice_buyers_pick"
            key={one.id}
            type="button"
            aria-pressed={one === buyer}
            onClick={() => {
              haptic("tap");
              setPicked(one.id);
            }}
          >
            {one.name}
          </button>
        ))}
      </div>
      <Main
        feature="practice_buyers_start"
        onClick={() => askInChat(buyer.ask, "Practice")}
      >
        Start talking
      </Main>
      <p className={styles.small}>
        A made-up buyer. Answer {data.turns_needed} times and you get a score.
      </p>
    </Stage>
  );
}
