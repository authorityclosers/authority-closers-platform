"use client";

/**
 * Move people to another list: which one, where each stage goes, and what
 * leaves the sales numbers, on one sheet. A sale that leaves is said with its
 * amount before anything moves. Undo shows at once and stays for 48 hours in
 * Lead stages.
 */

import { useEffect, useId, useRef, useState } from "react";

import { displayName } from "../../display-name";
import { Button } from "../../ui/kit";
import { Sheet } from "../../ui/sheet";
import {
  commandId,
  LeadsError,
  moveToList,
  previewListMove,
  type ListMovePreview,
} from "../leads-client";
import {
  failWords,
  selectionCount,
  selectionRequest,
  tellJob,
  type Selection,
} from "../manage-bar";
import { forgetPipelines } from "../use-pipelines";
import { MAIN_PIPELINE } from "../journey/journey-client";
import styles from "./list-sheets.module.css";
import {
  heldStages,
  NumbersNote,
  OwnersLine,
  StageMap,
  SwitchLine,
} from "./stage-map";
import { says, salesNumbersWords, type ListCount } from "./lists";

const people = (count: number) =>
  `${says(count)} ${count === 1 ? "person" : "people"}`;

export function MoveListSheet({
  open,
  selection,
  who = null,
  lists,
  from = null,
  onClose,
  onDone,
}: {
  open: boolean;
  selection: Selection;
  /** One person by name: the sheet says who moves. */
  who?: string | null;
  lists: readonly Pick<ListCount, "key" | "name">[];
  /** The list they stand in; null is Sales, undefined several. */
  from?: string | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const others = lists.filter((item) => item.key !== from);
  // One other list is the answer already.
  const [to, setTo] = useState<string | null>(() =>
    others.length === 1 ? (others[0].key ?? MAIN_PIPELINE) : null,
  );
  const [unarchive, setUnarchive] = useState(false);
  const [letOpen, setLetOpen] = useState(true);
  const [places, setPlaces] = useState<Record<string, string>>({});
  const [seen, setSeen] = useState<{
    ask: string;
    preview: ListMovePreview;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [again, setAgain] = useState(0);
  // One command per sheet: a retry never moves anybody twice.
  const [command] = useState(commandId);
  const label = useId();
  const request = useRef(selectionRequest(selection));
  const count = selectionCount(selection);
  const ask = `${to}:${unarchive}:${again}`;

  useEffect(() => {
    if (!open || !to) return;
    let live = true;
    const { lead_ids, filter } = request.current;
    previewListMove({ lead_ids, filter, to, unarchive }).then(
      (preview) => {
        if (!live) return;
        setSeen({ ask, preview });
        setPlaces({});
      },
      (reason: unknown) => {
        if (live)
          setError(failWords(reason, "Check your connection and try again."));
      },
    );
    return () => {
      live = false;
    };
  }, [open, to, unarchive, ask]);

  const preview = seen?.ask === ask ? seen.preview : null;
  // While the next answer is on its way the last one stays, so nothing jumps.
  const shown = seen?.preview ?? null;
  const name = lists.find((item) => (item.key ?? MAIN_PIPELINE) === to)?.name;
  const move = async () => {
    if (!preview || !to || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { lead_ids, filter } = request.current;
      const job = await moveToList(
        {
          lead_ids,
          filter,
          to,
          unarchive,
          places: Object.fromEntries(
            heldStages(preview.stages).map((row) => [
              row.key,
              places[row.key] ?? row.to,
            ]),
          ),
          expected_total: preview.total,
          confirm_amount: preview.won ? preview.amount : undefined,
          let_owners_open: preview.owners_without_access.length > 0 && letOpen,
        },
        command,
      );
      tellJob(job);
      forgetPipelines();
      onDone();
    } catch (reason) {
      setError(failWords(reason, "Check your connection and try again."));
      // Somebody changed the list meanwhile: say the new numbers first.
      if (reason instanceof LeadsError && reason.status === 409)
        setAgain((value) => value + 1);
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={`Move ${who ? displayName(who) : people(count)}`}
      wide="center"
      data-sx-feature="lists_move_sheet"
      footer={
        <span className={styles.actions}>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            data-sx-feature="lists_move"
            onClick={() => void move()}
            disabled={!preview?.move || busy}
          >
            {busy
              ? "Moving…"
              : preview?.move && !who
                ? `Move ${says(preview.move)}`
                : "Move"}
          </Button>
        </span>
      }
    >
      <div
        className={styles.sheet}
        data-waits={to && !preview ? "" : undefined}
      >
        {others.length > 1 ? (
          <div className={styles.chips} role="radiogroup" aria-label="To">
            {others.map((item) => {
              const key = item.key ?? MAIN_PIPELINE;
              return (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={to === key}
                  className={styles.chip}
                  data-sx-feature="lists_move_to"
                  disabled={busy}
                  onClick={() => {
                    setError(null);
                    setTo(key);
                  }}
                >
                  {item.name}
                </button>
              );
            })}
          </div>
        ) : (
          <p className={styles.toOne}>To {name}</p>
        )}
        {shown && to ? (
          <>
            <NumbersNote lines={salesNumbersWords(shown)} />
            {shown.already ? (
              <p className={styles.quiet}>
                {people(shown.already)} already there.
              </p>
            ) : null}
            <section aria-labelledby={label} className={styles.part}>
              {heldStages(shown.stages).length ? (
                <h3 id={label}>Where they go</h3>
              ) : null}
              <StageMap
                stages={shown.stages}
                targets={shown.targets}
                places={places}
                onPlace={(row, stage) =>
                  setPlaces((now) => ({ ...now, [row]: stage }))
                }
              />
            </section>
            {shown.archived ? (
              <SwitchLine
                feature="lists_move_unarchive"
                label="Bring back from Archive"
                note={`${people(shown.archived)} archived.`}
                on={unarchive}
                onChange={setUnarchive}
              />
            ) : null}
            <OwnersLine
              owners={shown.owners_without_access}
              list={shown.to_name}
              on={letOpen}
              onChange={setLetOpen}
            />
          </>
        ) : null}
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}
