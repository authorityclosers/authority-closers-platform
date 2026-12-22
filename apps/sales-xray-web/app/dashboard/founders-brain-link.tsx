"use client";

/**
 * Founders Brain on the owner's Home (Dipak, 18 Dec 2026: easy to find): one
 * row under the month's target, on a phone's Team view. A tap opens the
 * interview where it was left; Back returns to Home. Only for those who may
 * answer, where an operator has turned it on, as in Ask Dipak's menu.
 *
 * Its place never moves what is under it (the owner's rule): the last count
 * this device read draws it from the first frame. The very first time, it shows
 * if its read is back before Home has drawn; else it waits for Home's next
 * opening rather than push a screen someone is reading.
 */
import { BrainCircuit, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  brainWho,
  keepBrain,
  parseKept,
  readKept,
  type KeptBrain,
} from "../ask-dipak/brain-kept";
import { readBrain } from "../ask-dipak/founders-brain-client";
import { useDesk } from "../ui/desk";
import { useWorkspaceAccess } from "../workspace-access";
import styles from "./founders-brain-link.module.css";

const subscribeNothing = () => () => {};

/** What was kept as this row first drew: a later write never adds it. */
function useKeptBrain(): KeptBrain | null {
  const first = useRef<string | null | undefined>(undefined);
  return parseKept(
    useSyncExternalStore(
      subscribeNothing,
      () => {
        if (first.current === undefined) first.current = readKept();
        return first.current;
      },
      () => null,
    ),
  );
}

function Row({ counts }: { counts: KeptBrain }) {
  return (
    <Link
      data-sx-feature="home_founders_brain_open"
      className={styles.row}
      href="/ask-dipak?view=brain&from=home"
    >
      <BrainCircuit size={20} aria-hidden="true" />
      <span className={styles.words}>
        <strong>Founders Brain</strong>
        <span>
          {counts.answered} of {counts.total} answered
        </span>
      </span>
      <ChevronRight size={18} aria-hidden="true" className={styles.go} />
    </Link>
  );
}

function ForPerson({ who, drawn }: { who: string; drawn: boolean }) {
  const kept = useKeptBrain();
  const mine = kept?.who === who ? kept : null;
  /** The read's answer; undefined until there is one to show. */
  const [read, setRead] = useState<KeptBrain | null | undefined>(undefined);
  const late = useRef(false);
  useEffect(() => {
    late.current = drawn && !mine;
  }, [drawn, mine]);
  useEffect(() => {
    let live = true;
    readBrain()
      .then((brain) => {
        if (!live) return;
        const next = keepBrain(who, brain);
        if (!late.current) setRead(next);
      })
      .catch(() => {
        // The last count stays; Home is never held up by it.
      });
    return () => {
      live = false;
    };
  }, [who]);
  const counts = read === undefined ? mine : read;
  return counts ? <Row counts={counts} /> : null;
}

export function FoundersBrainLink({ drawn }: { drawn: boolean }) {
  const desk = useDesk();
  const who = brainWho(useWorkspaceAccess()?.context);
  return desk || !who ? null : <ForPerson key={who} who={who} drawn={drawn} />;
}

/** Its place in Home's outline, before the page knows who is looking. */
export function FoundersBrainOutline() {
  const desk = useDesk();
  const kept = useKeptBrain();
  return kept && !desk ? <div className={styles.row} /> : null;
}
