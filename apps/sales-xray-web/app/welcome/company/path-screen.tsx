"use client";

/**
 * The lead stages that come from the answers: one solid step for each, from
 * the enquiry at the bottom to the sale at the top, with the good call
 * marked. A tap opens a step to change it. A company with stages of its own
 * sees those first and keeps them unless it picks the new ones.
 */

import { Flag, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";

import { StageGlyph } from "../../leads/journey/stage-glyph";
import type { Kind } from "../../leads/journey/journey-client";
import { oneGreen } from "../../ui/one/one";
import { Sheet } from "../../ui/sheet";
import type { CompanyPath, PathStage } from "./company-client";
import styles from "./company-flow.module.css";
import { Heading, once, Turning, type Head } from "./company-screens";

const NAME_MAX = 40;
/** The meanings that have a mark of their own (journey/templates.py). */
const MILESTONES: Readonly<Record<string, string>> = {
  "A meeting or visit is booked": "appointment_booked",
  "The meeting or visit happened": "appointment_done",
};

type Change = (
  question: "good_call" | "path",
  body: Readonly<Record<string, unknown>>,
) => Promise<boolean>;

export function PathScreen({
  path,
  steps,
  seen,
  taken,
  onSee,
  onChange,
  onSettle,
  ...head
}: Head & {
  path: CompanyPath;
  /** The steps that stand on the screen, first to last. */
  steps: readonly PathStage[];
  seen: "mine" | "new";
  taken: string | null;
  onSee: (which: "mine" | "new") => void;
  onChange: Change;
  onSettle: (choice: "use" | "keep") => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const both = path.choices.length > 1;
  const mine = path.choices.includes("keep") && (!both || seen === "mine");
  const stage = steps.find((each) => each.key === open) ?? null;
  const busy = taken !== null;
  const choice = mine ? "keep" : "use";

  /** What the company changed so far, with one more change. */
  const changed = (more: {
    label?: readonly [key: string, label: string];
    remove?: string;
    restore?: string;
  }) => {
    const labels: Record<string, string> = Object.fromEntries(
      path.stages
        .filter((each) => each.label !== each.usual)
        .map((each) => [each.key, each.label]),
    );
    if (more.label) labels[more.label[0]] = more.label[1];
    if (more.remove) delete labels[more.remove];
    return {
      labels,
      removed: [
        ...path.removed
          .map((each) => each.key)
          .filter((key) => key !== more.restore),
        ...(more.remove ? [more.remove] : []),
      ],
    };
  };

  return (
    <>
      <Heading {...head}>
        {!mine
          ? "Your sales path is built"
          : both
            ? "Keep your own stages?"
            : "Your stages stay"}
      </Heading>
      {both ? (
        <div className={styles.counts} role="group" aria-label="Lead stages">
          {(["mine", "new"] as const).map((which) => (
            <button
              key={which}
              data-sx-feature="welcome_company_path_side"
              data-sx-kind="change"
              data-sx-value={which === "mine" ? "mine" : "new"}
              type="button"
              aria-pressed={seen === which}
              disabled={busy}
              onClick={() => onSee(which)}
            >
              {which === "mine" ? "Yours" : "New"}
            </button>
          ))}
        </div>
      ) : null}
      {/* The sale stands on top, as the path runs up to the door. */}
      <ol className={styles.stair} reversed aria-label="Lead stages">
        {[...steps].reverse().map((each, index) => (
          <li
            key={each.key}
            style={{ "--down": index, "--of": steps.length } as never}
          >
            <button
              data-sx-feature="welcome_company_stage_open"
              type="button"
              className={styles.step}
              data-good={each.good_call ? "" : undefined}
              data-won={each.kind === "won" ? "" : undefined}
              disabled={mine && !each.can_be_good_call}
              onClick={() => setOpen(each.key)}
            >
              <StageGlyph
                kind={each.kind as Kind}
                milestone={MILESTONES[each.meaning]}
                color="currentColor"
                size={26}
              />
              <span className={styles.stage}>
                <strong>{each.label}</strong>
                {each.good_call ? (
                  <span className={styles.good}>
                    <Flag size={14} strokeWidth={2.6} aria-hidden="true" />
                    Good call
                  </span>
                ) : null}
              </span>
              {mine && !each.can_be_good_call ? null : (
                <Pencil
                  className={styles.pen}
                  size={16}
                  strokeWidth={2.2}
                  aria-hidden="true"
                />
              )}
            </button>
          </li>
        ))}
      </ol>
      {!mine && path.removed.length ? (
        <ul className={styles.gone} aria-label="Taken out">
          {path.removed.map((each) => (
            <li key={each.key}>
              <button
                data-sx-feature="welcome_company_stage_restore"
                data-sx-kind="change"
                type="button"
                disabled={busy}
                onClick={() =>
                  void onChange("path", changed({ restore: each.key }))
                }
              >
                <Plus size={16} strokeWidth={2.4} aria-hidden="true" />
                {each.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className={styles.foot}>
        <button
          data-sx-feature="welcome_company_path_use"
          data-sx-kind="submit"
          type="button"
          className={styles.primary}
          disabled={busy}
          onClick={once(() => onSettle(choice))}
        >
          {taken === "use" || taken === "keep" ? <Turning /> : null}
          {mine ? "Keep mine" : "Use this"}
        </button>
      </div>
      <StageSheet
        // A new step starts with its own name in the field.
        key={open ?? "none"}
        stage={stage}
        fixed={mine}
        busy={busy}
        onClose={() => setOpen(null)}
        onGood={async (key) => {
          if (await onChange("good_call", { key })) setOpen(null);
        }}
        onName={async (key, label) => {
          if (await onChange("path", changed({ label: [key, label] })))
            setOpen(null);
        }}
        onRemove={async (key) => {
          if (await onChange("path", changed({ remove: key }))) setOpen(null);
        }}
      />
    </>
  );
}

function StageSheet({
  stage,
  fixed,
  busy,
  onClose,
  onGood,
  onName,
  onRemove,
}: {
  stage: PathStage | null;
  /** The company's own stage: only the good call can move here. */
  fixed: boolean;
  busy: boolean;
  onClose: () => void;
  onGood: (key: string) => Promise<void>;
  onName: (key: string, label: string) => Promise<void>;
  onRemove: (key: string) => Promise<void>;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const label = (typed ?? stage?.label ?? "").trim().replace(/\s+/g, " ");
  const renamed = !!stage && !!label && label !== stage.label;
  return (
    <Sheet
      data-sx-feature="welcome_company_stage_sheet"
      open={stage !== null}
      onClose={onClose}
      title={stage?.label ?? ""}
      wide="center"
      {...oneGreen()}
    >
      {stage ? (
        <form
          className={styles.edit}
          onSubmit={(event) => {
            event.preventDefault();
            if (renamed && !busy) void onName(stage.key, label);
          }}
        >
          {fixed ? null : (
            <div className={styles.rename}>
              <input
                data-sx-feature="welcome_company_stage_name"
                className={styles.field}
                value={typed ?? stage.label}
                onChange={(event) => setTyped(event.target.value)}
                maxLength={NAME_MAX}
                autoComplete="off"
                enterKeyHint="done"
                aria-label="Name of this stage"
              />
              <button
                data-sx-feature="welcome_company_stage_name_save"
                data-sx-kind="submit"
                type="submit"
                className={styles.primary}
                disabled={!renamed || busy}
              >
                Save
              </button>
            </div>
          )}
          {stage.can_be_good_call ? (
            <button
              data-sx-feature="welcome_company_stage_good_call"
              data-sx-kind="change"
              type="button"
              className={styles.act}
              aria-pressed={stage.good_call}
              disabled={busy || stage.good_call}
              onClick={() => void onGood(stage.key)}
            >
              <Flag size={20} aria-hidden="true" />
              {stage.good_call
                ? "A good call ends here"
                : "A good call should end here"}
            </button>
          ) : null}
          {!fixed && stage.can_remove ? (
            <button
              data-sx-feature="welcome_company_stage_remove"
              data-sx-kind="change"
              type="button"
              className={styles.act}
              data-out=""
              disabled={busy}
              onClick={() => void onRemove(stage.key)}
            >
              <Trash2 size={20} aria-hidden="true" />
              Take it out
            </button>
          ) : null}
        </form>
      ) : null}
    </Sheet>
  );
}
