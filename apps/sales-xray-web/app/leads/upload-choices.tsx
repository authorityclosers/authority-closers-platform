"use client";

import { Fragment, useEffect, useState } from "react";

import { displayName } from "../display-name";
import { Segmented } from "../ui/kit";
import { readJourney, type StageView } from "./journey/journey-client";
import { stageName } from "./journey/stage-look";
import type { RepView } from "./leads-client";
import {
  countsFor,
  sharing,
  startStages,
  type Recipients,
  type UploadChoices,
} from "./bulk-upload";
import styles from "./upload-choices.module.css";

// One question, three answers (owner, 2 Nov 2026: leads go to sellers, not owners).
const RECIPIENTS: { key: Recipients; label: string }[] = [
  { key: "people", label: "Share between my sellers" },
  { key: "one", label: "One seller" },
  { key: "none", label: "Leave them for me to assign" },
];

/**
 * Bulk upload's choices (stages-views-sources.md section 5): where the new leads go, who
 * receives them and how many each (owners and admins), and the stage they start in. The
 * import's steps (competitor teardown 5) show where on the first, the rest on the last.
 */
export function UploadChoicesFields({
  canManage,
  team,
  fresh,
  pipeline,
  value,
  onChange,
  part = "all",
}: {
  /** "side": where they go only; "who": who receives them and the stage. */
  part?: "all" | "side" | "who";
  canManage: boolean;
  /** The team, for owners and admins; null while it is read. */
  team: RepView[] | null;
  /** About how many rows become new leads. */
  fresh: number;
  pipeline: string;
  value: UploadChoices;
  onChange: (next: UploadChoices) => void;
}) {
  const [stages, setStages] = useState<StageView[] | null>(null);
  useEffect(() => {
    // Where they go needs no stages.
    if (part === "side") return;
    let live = true;
    readJourney(pipeline || undefined).then(
      (next) => {
        if (live) setStages(next.stages);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [pipeline, part]);

  const starts = stages ? startStages(stages) : [];
  const counts = team ? countsFor(value, team, fresh) : {};
  const given = Object.values(counts).reduce((sum, count) => sum + count, 0);
  const left = fresh - given;

  return (
    <div className={styles.choices}>
      {part === "who" ? null : (
        <div className={styles.choice}>
          <span className={styles.label} aria-hidden="true">
            Where should these leads go?
          </span>
          <Segmented
            label="Where should these leads go?"
            value={value.side}
            onChange={(side) => onChange({ ...value, side })}
            items={[
              { key: "cold", label: "Cold" },
              { key: "live", label: "Inbound" },
              // Old leads kept as history (owner, 2 Nov 2026): owners and admins only.
              ...(canManage
                ? [{ key: "history" as const, label: "Old leads" }]
                : []),
            ]}
          />
          <small className={styles.help}>
            {value.side === "cold"
              ? "A list you call. They have not asked yet."
              : value.side === "history"
                ? "Leads you worked before. They keep their date, stage and salesperson, stay out of everyone's lists, and count in Analytics."
                : "People who asked: a form, an ad, a call or a message."}
          </small>
        </div>
      )}

      {part === "side" ? null : (
        <>
          {canManage ? (
            // The Page card's radios (ux-audit, 2 Nov 2026: the same question,
            // the same control).
            <fieldset className={`${styles.choice} ${styles.answers}`}>
              <legend className={styles.label}>Who gets these leads?</legend>
              {RECIPIENTS.map((item) => (
                <Fragment key={item.key}>
                  <label className={styles.answer}>
                    <input
                      type="radio"
                      name="who-gets"
                      checked={value.assign === item.key}
                      onChange={() => onChange({ ...value, assign: item.key })}
                    />
                    {item.label}
                  </label>
                  {/* The answer's sellers sit under it, never after the last
                      answer (ux-audit, 2 Nov 2026). */}
                  {item.key === value.assign ? (
                    <>
                      {(value.assign === "people" || value.assign === "one") &&
                      team !== null &&
                      team.length === 0 ? (
                        <small className={styles.help}>
                          No sellers yet: invite one in Team, or leave them for
                          you to assign.
                        </small>
                      ) : null}
                      {value.assign === "one" &&
                      team !== null &&
                      team.length ? (
                        <ul className={styles.people} aria-label="Sellers">
                          {team.map((rep) => (
                            <li key={rep.person_id} className={styles.person}>
                              <label className={styles.personName}>
                                <input
                                  type="radio"
                                  name="one-seller"
                                  checked={value.one === rep.person_id}
                                  onChange={() =>
                                    onChange({ ...value, one: rep.person_id })
                                  }
                                />
                                <span>{displayName(rep.name)}</span>
                              </label>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {value.assign === "people" ? (
                        team === null ? (
                          <small className={styles.help}>
                            Reading your team…
                          </small>
                        ) : team.length === 0 ? null : (
                          <>
                            <ul className={styles.people} aria-label="Sellers">
                              {team.map((rep) => {
                                const on = !value.off.includes(rep.person_id);
                                const name = displayName(rep.name);
                                return (
                                  <li
                                    key={rep.person_id}
                                    className={styles.person}
                                  >
                                    <label className={styles.personName}>
                                      <input
                                        type="checkbox"
                                        checked={on}
                                        onChange={(event) =>
                                          onChange({
                                            ...value,
                                            // Turning someone on or off splits evenly again.
                                            counts: null,
                                            off: event.target.checked
                                              ? value.off.filter(
                                                  (id) => id !== rep.person_id,
                                                )
                                              : [...value.off, rep.person_id],
                                          })
                                        }
                                      />
                                      <span>{name}</span>
                                    </label>
                                    <input
                                      className={styles.count}
                                      type="number"
                                      inputMode="numeric"
                                      min={0}
                                      max={fresh}
                                      aria-label={`New leads for ${name}`}
                                      disabled={!on}
                                      value={
                                        on ? (counts[rep.person_id] ?? 0) : ""
                                      }
                                      onChange={(event) =>
                                        onChange({
                                          ...value,
                                          counts: {
                                            ...counts,
                                            [rep.person_id]: Math.max(
                                              0,
                                              Math.floor(
                                                Number(event.target.value) || 0,
                                              ),
                                            ),
                                          },
                                        })
                                      }
                                    />
                                  </li>
                                );
                              })}
                            </ul>
                            {/* Nothing when every lead has a seller: the line under the
                              step says who gets how many (ux-audit, 2 Nov 2026). */}
                            {left ? (
                              <small
                                className={
                                  left < 0 ? styles.problem : styles.help
                                }
                                role={left < 0 ? "alert" : undefined}
                              >
                                {left < 0
                                  ? `That's ${-left} more than the ${fresh} new leads.`
                                  : `${left} stay unassigned.`}
                              </small>
                            ) : null}
                          </>
                        )
                      ) : null}
                    </>
                  ) : null}
                </Fragment>
              ))}
            </fieldset>
          ) : (
            <small className={styles.help}>They go on your desk.</small>
          )}

          {starts.length > 1 ? (
            <div className={styles.choice}>
              <span className={styles.label} aria-hidden="true">
                Starting stage
              </span>
              <div
                className={styles.chips}
                role="group"
                aria-label="Starting stage"
              >
                {starts.map((stage, index) => {
                  const key = index === 0 ? "" : stage.key;
                  return (
                    <button
                      key={stage.key}
                      type="button"
                      className={styles.chip}
                      aria-pressed={value.step === key}
                      onClick={() => onChange({ ...value, step: key })}
                    >
                      {stageName(
                        stage,
                        value.side === "cold" ? "cold" : "inbound",
                      )}
                    </button>
                  );
                })}
              </div>
              <small className={styles.help}>
                {/* Only the stages on offer here (ph1-48: it named Open Leads,
                which this list didn't offer). */}
                {`${starts
                  .slice(1)
                  .map((stage) =>
                    stageName(
                      stage,
                      value.side === "cold" ? "cold" : "inbound",
                    ),
                  )
                  .join(" or ")} only when the file has real past talks.`}
              </small>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

/** Who gets the new leads, in a line, before anything is written. */
export function sharesLine(
  value: UploadChoices,
  team: RepView[] | null,
  fresh: number,
): string {
  if (value.assign === "rules") return "Given out by the lead rules.";
  if (value.assign === "me") return `All ${fresh} on your desk.`;
  if (value.assign === "none") return `All ${fresh} stay unassigned.`;
  if (!team) return "";
  if (value.assign === "one") {
    const seller = team.find((rep) => rep.person_id === value.one);
    return seller
      ? `All ${fresh} to ${displayName(seller.name)}.`
      : "Pick the seller.";
  }
  const counts = countsFor(value, team, fresh);
  const named = team
    .filter((rep) => (counts[rep.person_id] ?? 0) > 0)
    .map((rep) => `${displayName(rep.name)} ${counts[rep.person_id]}`);
  const given = Object.values(counts).reduce((sum, count) => sum + count, 0);
  const left = Math.max(0, fresh - given);
  return `${[...named, ...(left ? [`${left} unassigned`] : [])].join(" · ")}.`;
}

/** Who the import would take past their open-lead limit, before anything is
 *  written (ph1-17, 1 Nov 2026: the warning came only after the import). */
export function overLimitLines(
  value: UploadChoices,
  team: RepView[] | null,
  fresh: number,
): string[] {
  // The limit counts Inbound only (ph1-17: a Cold list is handed over on purpose).
  if (!sharing(value.assign) || !team || value.side === "cold") return [];
  const counts = countsFor(value, team, fresh);
  return team.flatMap((rep) => {
    const given = counts[rep.person_id] ?? 0;
    const after = rep.open_leads + given;
    if (!given || rep.max_open === null || after <= rep.max_open) return [];
    return [
      // The server's own words after an import (store.over_limit), so the two
      // never disagree; "open Inbound leads", never the Open Leads stage (ph1-33).
      `${displayName(rep.name)} would have ${after} open Inbound leads, ${after - rep.max_open} over their limit of ${rep.max_open}.`,
    ];
  });
}
