"use client";

/**
 * A seller's pinned skills, for the owner or manager on their day (Dipak's
 * call of 12 Dec 2026: the seller pins a few of the 150, and the owner sees
 * how often each was handled the Dipak way). From the after-call answers
 * (Ask Dipak's GET /team); "Didn't come up" is never counted as a miss.
 */

import { Pin } from "lucide-react";
import { useEffect, useState } from "react";

import { readTeam, type TeamSkill } from "../ask-dipak/coaching-client";
import styles from "./performance.module.css";

/** "Yes on 4 of 6 calls", or how it stands before any answer. */
export function skillLine(skill: TeamSkill): string {
  const asked =
    skill.done_calls + (skill.partly_calls ?? 0) + skill.not_done_calls;
  if (!asked)
    return skill.no_opportunity_calls
      ? "Hasn’t come up on a call yet"
      : "Not asked after a call yet";
  const partly = skill.partly_calls ? ` · partly on ${skill.partly_calls}` : "";
  return `Yes on ${skill.done_calls} of ${asked} ${asked === 1 ? "call" : "calls"}${partly}`;
}

export function SellerPinned({ person }: { person: string }) {
  const [skills, setSkills] = useState<readonly TeamSkill[] | null>(null);
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    let live = true;
    readTeam().then(
      (team) => {
        if (!live) return;
        const seller = (team?.people ?? []).find(
          (item) => item.person_id === person,
        );
        setSkills(seller?.missions.filter((skill) => skill.active) ?? []);
      },
      // Not a team reader, or the read failed: the day stays as it was.
      () => {
        if (live) setHidden(true);
      },
    );
    return () => {
      live = false;
    };
  }, [person]);
  if (hidden || skills === null) return null;
  return (
    <section className={styles.pinned} aria-labelledby="seller-pinned">
      <h3 id="seller-pinned" className={styles.dayTitle}>
        Pinned skills
      </h3>
      {skills.length ? (
        <ul className={styles.pinnedList}>
          {skills.map((skill) => (
            <li key={skill.question_id}>
              <Pin size={16} aria-hidden="true" />
              <span>
                <strong>{skill.title}</strong>
                <span>{skillLine(skill)}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.quiet}>No pinned skills yet.</p>
      )}
    </section>
  );
}
