"use client";

/** The last screen: it answers by itself, or it writes and a person sends. */
import { ChevronRight } from "lucide-react";

import flow from "../../welcome/company/company-flow.module.css";
import {
  Heading,
  once,
  Turning,
  type Head,
} from "../../welcome/company/company-screens";
import { toGo, type TrainingView } from "../client";
import styles from "../training.module.css";

const WAYS = [
  { mode: "auto", label: "Let it answer", picture: "bell" },
  { mode: "suggest", label: "Write drafts, I send", picture: "draft" },
] as const;

export function ReadyScreen({
  view,
  busy,
  taken,
  onMode,
  onGo,
  onHome,
  ...head
}: Head & {
  view: TrainingView;
  busy: boolean;
  taken: string | null;
  onMode: (mode: "auto" | "suggest") => void;
  /** The next question that is still open. */
  onGo: () => void;
  onHome: () => void;
}) {
  const home = (
    <button
      data-sx-feature="ai_training_home"
      type="button"
      className={flow.primary}
      onClick={once(onHome)}
    >
      Home
    </button>
  );
  if (view.mode === "auto" && view.available)
    return (
      <>
        <Heading {...head}>AI answers now</Heading>
        {home}
      </>
    );
  if (!view.gate.open)
    return (
      <>
        <Heading {...head}>{toGo(view)}</Heading>
        <button
          data-sx-feature="ai_training_go_on"
          type="button"
          className={flow.primary}
          onClick={once(onGo)}
        >
          Go on
        </button>
      </>
    );
  if (!view.available)
    return (
      <>
        <Heading {...head}>It knows your answers</Heading>
        <p className={styles.note} data-start="">
          AI answers are not on yet.
        </p>
        {home}
      </>
    );
  return (
    <>
      <Heading {...head}>Ready to answer</Heading>
      <ul className={flow.ways}>
        {WAYS.map(({ mode, label, picture }, index) => (
          <li key={mode}>
            <button
              data-sx-feature="ai_training_mode"
              data-sx-kind="change"
              data-sx-value={mode === "auto" ? "auto" : "drafts"}
              type="button"
              className={flow.way}
              data-first={index === 0 ? "" : undefined}
              disabled={busy}
              onClick={once(() => onMode(mode))}
            >
              <span
                data-picture={picture}
                className={styles.picture}
                aria-hidden="true"
              />
              <strong>{label}</strong>
              {taken === mode ? (
                <Turning />
              ) : (
                <ChevronRight size={22} strokeWidth={2.4} aria-hidden="true" />
              )}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
