"use client";

/**
 * Sales · Partners · Suppliers · Experts: whose list Leads shows. One slab over
 * the list; up to four names share it evenly, more of them (or larger text)
 * slide sideways, never cut. The chosen one says how many it holds. One tap,
 * nothing asked; the arrow keys move along it, as in any radio group.
 */

import { sideScrollFades, useSideScroll } from "@ac/ui/kit";
import { useLayoutEffect, type KeyboardEvent } from "react";

import { haptic } from "../../ui/haptics";
import { shortNumber } from "../../ui/short-number";
import { says, type ListCount } from "./lists";
import styles from "./list-switch.module.css";

const SALES = "sales";
const idOf = (list: ListCount) => list.key ?? SALES;

export function ListSwitch({
  lists,
  value,
  onChange,
}: {
  lists: readonly ListCount[];
  /** The list on screen; null is Sales. */
  value: string | null;
  onChange: (key: string | null) => void;
}) {
  const chosen = value ?? SALES;
  const { ref, edges } = useSideScroll<HTMLDivElement>(
    '[aria-checked="true"]',
    chosen,
  );
  // Where the light under the chosen name lies: in the row itself, so it slides
  // with it. Names and counts come in their own width.
  useLayoutEffect(() => {
    const row = ref.current;
    if (!row) return;
    const place = () => {
      const on = row.querySelector<HTMLElement>('[aria-checked="true"]');
      const track = on?.parentElement;
      if (!on || !track) return;
      track.style.setProperty("--at", `${on.offsetLeft}px`);
      track.style.setProperty("--wide", `${on.offsetWidth}px`);
      track.dataset.placed = "";
    };
    place();
    void document.fonts?.ready.then(place);
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(place);
    for (const item of row.querySelectorAll('[role="radio"]'))
      watch.observe(item);
    return () => watch.disconnect();
  }, [ref, chosen, lists]);
  const pick = (list: ListCount) => {
    if (idOf(list) === chosen) return;
    haptic("tap");
    onChange(list.key);
  };
  const onKey = (event: KeyboardEvent<HTMLButtonElement>, at: number) => {
    const step = ["ArrowRight", "ArrowDown"].includes(event.key)
      ? 1
      : ["ArrowLeft", "ArrowUp"].includes(event.key)
        ? -1
        : 0;
    if (!step) return;
    event.preventDefault();
    const next = lists[(at + step + lists.length) % lists.length];
    if (!next) return;
    pick(next);
    event.currentTarget.parentElement
      ?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
      [lists.indexOf(next)]?.focus();
  };
  return (
    <div className={styles.slab} data-lead-lists="">
      <div ref={ref} className={`${styles.row} ${sideScrollFades}`} {...edges}>
        <div className={styles.lists} role="radiogroup" aria-label="List">
          {lists.map((list, at) => {
            const on = idOf(list) === chosen;
            return (
              <button
                key={idOf(list)}
                type="button"
                role="radio"
                aria-checked={on}
                tabIndex={on ? 0 : -1}
                className={styles.list}
                data-sx-feature="leads_list_switch"
                data-sx-kind="change"
                data-sx-value={list.purpose}
                onClick={() => pick(list)}
                onKeyDown={(event) => onKey(event, at)}
              >
                <span>{list.name}</span>
                {on ? (
                  <small aria-label={says(list.leads)}>
                    {shortNumber(list.leads)}
                  </small>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
