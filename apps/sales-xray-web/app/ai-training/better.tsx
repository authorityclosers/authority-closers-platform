"use client";

/** Somebody of the team answered in other words than the AI's draft: one yes
 *  or no, and nothing is learned before it. */
import { useState } from "react";

import { LeadsError } from "../leads/leads-client";
import { notify } from "../notice-center";
import { haptic } from "../ui/haptics";
import flow from "../welcome/company/company-flow.module.css";
import { once, Turning } from "../welcome/company/company-screens";
import { settleBetter, type Better, type TrainingView } from "./client";
import own from "./practice.module.css";
import { reasonOf } from "./training-flow";
import styles from "./training.module.css";

export function BetterCard({
  card,
  count,
  onDone,
  onChanged,
}: {
  card: Better;
  count: number;
  onDone: (view: TrainingView) => void;
  /** Another answer stands here by now: it is read, and shown for a new yes. */
  onChanged: () => Promise<unknown>;
}) {
  const [taken, setTaken] = useState<"yes" | "no" | null>(null);
  async function settle(keep: boolean) {
    if (taken) return;
    setTaken(keep ? "yes" : "no");
    try {
      const next = await settleBetter(card, keep);
      haptic(keep ? "success" : "tap");
      onDone(next);
    } catch (error) {
      haptic("error");
      notify({
        id: "ai-training-better",
        tone: "error",
        title: "Not saved",
        message: reasonOf(error),
      });
      if (error instanceof LeadsError && error.status === 409)
        await onChanged();
    }
    setTaken(null);
  }
  return (
    <section
      className={own.better}
      aria-label="Learn from your team"
      key={card.id}
    >
      <h3>
        {`Learn this from ${card.by}?`}
        {count > 1 ? <span>{`1 of ${count}`}</span> : null}
      </h3>
      <p className={own.theirs}>{card.question}</p>
      <p className={own.draft}>
        <span>AI wrote</span>
        {card.draft}
      </p>
      <p className={own.mates}>
        <span>{`${card.by} wrote`}</span>
        {card.words}
      </p>
      <div className={styles.pair}>
        <button
          data-sx-feature="ai_training_better_no"
          data-sx-kind="change"
          type="button"
          className={flow.quiet}
          disabled={taken !== null}
          onClick={once(() => void settle(false))}
        >
          {taken === "no" ? <Turning /> : null}
          <span>No</span>
        </button>
        <button
          data-sx-feature="ai_training_better_yes"
          data-sx-kind="submit"
          type="button"
          className={flow.primary}
          disabled={taken !== null}
          onClick={once(() => void settle(true))}
        >
          {taken === "yes" ? <Turning /> : null}
          Yes
        </button>
      </div>
    </section>
  );
}
