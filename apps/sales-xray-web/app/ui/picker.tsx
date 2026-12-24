"use client";

/**
 * The one picker (owner, 31 Oct 2026): a choice from a short list, such as a
 * pipeline stage or a lead source. Phones: the shared bottom sheet rises on its
 * spring. Computers: a popover under the button fades and grows in. Inside a
 * sheet ("inline"), the list opens in place, growing in height as it fades in,
 * and scrolls into view above the sheet's buttons.
 *
 * Each row has its colour dot, name, live count and a check on the chosen one;
 * the row that clears the choice ("All stages") comes first. A listbox: the
 * arrows, Home and End move, Enter or Space picks, Escape closes. Reduce
 * motion: fades only.
 *
 * It stands in for every native select (picker sweep, 31 Oct 2026): it can be
 * disabled, show a placeholder, carry a form field's value and sit inside a
 * label, where a tap on a row must not reach the label and reopen the list.
 */
import { Check, ChevronDown } from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal } from "react-dom";

import { trackControlChange } from "../telemetry-controls";
import styles from "./picker.module.css";
import { SHEET_PHONE_QUERY, Sheet } from "./sheet";
import { TOP_PLACE_LAYER, topPlace } from "./top-place";

/** A tapped item as telemetry reads it: a code-defined key the caller lists
 *  in `sxKeys` (lowercase, digits and _; at most 48), and "custom" for
 *  anything a person made (a tag, a person, a pipeline, their own stage), so
 *  no name or id ever leaves as telemetry (sx-ship, TELEM, 16 Dec 2026). */
const sxValue = (key: unknown, sxKeys?: readonly string[]) =>
  sxKeys?.includes(String(key))
    ? String(key ?? "")
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, "_")
        .slice(0, 48)
    : "custom";

export type PickerOption = {
  key: string;
  label: string;
  /** The row's colour dot, as CSS (a palette token). */
  tone?: string | null;
  /** Its live count; null or undefined shows none. */
  count?: number | null;
  /** A drawn mark in place of the dot (a stage's own icon). */
  icon?: ReactNode;
  /** Its share of the whole, 0-1: a thin bar under its name. */
  share?: number | null;
  /** A heading the row sits under; rows of one group come together. */
  group?: string;
};

type Row = Omit<PickerOption, "key"> & { key: string | null };

const watchPhone = (change: () => void) => {
  const query = window.matchMedia?.(SHEET_PHONE_QUERY);
  query?.addEventListener?.("change", change);
  return () => query?.removeEventListener?.("change", change);
};

function usePhone(): boolean {
  return useSyncExternalStore(
    watchPhone,
    () => !!window.matchMedia?.(SHEET_PHONE_QUERY).matches,
    () => false,
  );
}

const reducedMotion = () =>
  !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function focusRow(list: HTMLElement | null, index: number) {
  list
    ?.querySelectorAll<HTMLElement>('[role="option"]')
    [index]?.focus({ preventScroll: false });
}

function Dot({ tone }: { tone?: string | null }) {
  return (
    <span
      className={styles.dot}
      data-none={tone ? undefined : ""}
      style={tone ? ({ "--dot": tone } as CSSProperties) : undefined}
      aria-hidden="true"
    />
  );
}

function Options({
  id,
  title,
  rows,
  value,
  open,
  onPick,
  onEscape,
  sxKeys,
  feature,
  overlay,
}: {
  feature?: string;
  overlay: boolean;
  sxKeys?: readonly string[];
  id: string;
  title: string;
  rows: readonly Row[];
  value: string | null;
  open: boolean;
  onPick: (key: string | null) => void;
  /** Escape closes the list; a sheet's own Escape closes the sheet instead. */
  onEscape?: () => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  const chosen = Math.max(
    0,
    rows.findIndex((row) => row.key === value),
  );
  // Each opening starts from the chosen row (the list is drawn afresh).
  const [active, setActive] = useState(chosen);
  const dots = rows.some((row) => row.tone);
  const icons = rows.some((row) => row.icon);
  useEffect(() => {
    if (!open) return;
    // Opening puts focus on the chosen row once the list is up.
    const frame = requestAnimationFrame(() => focusRow(list.current, chosen));
    return () => cancelAnimationFrame(frame);
  }, [open, chosen]);
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const last = rows.length - 1;
    const moves: Record<string, number> = {
      ArrowDown: Math.min(last, active + 1),
      ArrowUp: Math.max(0, active - 1),
      Home: 0,
      End: last,
    };
    const to = moves[event.key];
    if (to !== undefined) {
      event.preventDefault();
      setActive(to);
      focusRow(list.current, to);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onPick(rows[active].key);
    } else if (event.key === "Escape" && onEscape) {
      event.preventDefault();
      event.stopPropagation();
      onEscape();
    }
  };
  return (
    <ul
      ref={list}
      id={id}
      role="listbox"
      data-sx-feature={overlay ? feature : undefined}
      data-sx-overlay={overlay ? "" : undefined}
      aria-label={title}
      className={styles.list}
      data-plain={dots || icons ? undefined : ""}
      data-icons={icons ? "" : undefined}
      onKeyDown={onKeyDown}
    >
      {rows.map((row, index) => (
        <Fragment key={row.key ?? ""}>
          {row.group && row.group !== rows[index - 1]?.group ? (
            <li role="presentation" className={styles.groupHead}>
              <span>{row.group}</span>
              <span className={styles.groupCount}>
                {rows
                  .filter((other) => other.group === row.group)
                  .reduce((sum, other) => sum + (other.count ?? 0), 0)
                  .toLocaleString("en-IN")}
                <small> leads</small>
              </span>
            </li>
          ) : null}
          <li
            role="option"
            data-sx-feature={feature}
            data-sx-kind={feature ? "managed" : undefined}
            data-key={row.key ?? ""}
            data-sx-value={row.key === null ? "all" : sxValue(row.key, sxKeys)}
            aria-selected={row.key === value}
            tabIndex={index === active ? 0 : -1}
            className={styles.option}
            // Nothing in it: listed, tappable, muted (Leads part 03).
            data-empty={row.count === 0 ? "" : undefined}
            onFocus={() => setActive(index)}
            onClick={() => onPick(row.key)}
            style={
              icons && row.tone
                ? ({ "--dot": row.tone } as CSSProperties)
                : undefined
            }
          >
            {icons ? (
              <span className={styles.icon} aria-hidden="true">
                {row.icon}
              </span>
            ) : dots ? (
              <Dot tone={row.tone} />
            ) : null}
            <span className={styles.name}>
              {row.label}
              {row.share != null ? (
                <span
                  className={styles.share}
                  style={
                    {
                      "--share": Math.max(0, Math.min(1, row.share)),
                      "--dot": row.tone ?? undefined,
                    } as CSSProperties
                  }
                  aria-hidden="true"
                />
              ) : null}
            </span>
            {row.count != null ? (
              <span className={styles.count}>
                {row.count.toLocaleString("en-IN")}
              </span>
            ) : (
              <span />
            )}
            <Check size={18} aria-hidden="true" className={styles.check} />
          </li>
        </Fragment>
      ))}
    </ul>
  );
}

export function Picker({
  title,
  label,
  value,
  options,
  all,
  onChange,
  onAgain,
  mode = "auto",
  defaultOpen = false,
  className,
  id,
  ariaLabel,
  describedBy,
  invalid,
  disabled,
  placeholder,
  name,
  buttonRef,
  icon = null,
  variant,
  display,
  footer,
  sxKeys,
  "data-sx-feature": feature,
}: {
  /** The option keys that are code constants (sort orders, date ranges),
   *  sent as telemetry values; every other option is sent as "custom". */
  sxKeys?: readonly string[];
  /** The list's name: the sheet's title and the listbox's label. */
  title: string;
  "data-sx-feature"?: string;
  /** Words before the choice on the button ("Pipeline stage:"). */
  label?: string;
  /** The chosen key, or null for the `all` row. */
  value: string | null;
  options: readonly PickerOption[];
  /** The first row, which clears the choice ("All stages"). */
  all?: { label: string; count?: number | null; icon?: ReactNode };
  onChange: (key: string | null) => void;
  /** A tap on the row that is chosen already, for one that opens more of its
   *  own ("Your own dates"); without it such a tap only closes the list. */
  onAgain?: (key: string | null) => void;
  /** "inline": the list opens in place, for a picker inside a sheet. "cell": a
      table cell's editor, whose list floats above the page (no table box clips
      it) and is never a sheet. "float": a sheet on a phone, and on a computer
      a list floating above the page, for a picker inside a card that clips
      (Team sounds, issue 234, 22 Nov 2026). */
  mode?: "auto" | "inline" | "cell" | "float";
  /** Open from the start, as when a click opened the editor holding it. */
  defaultOpen?: boolean;
  className?: string;
  /** The button's id, for a label elsewhere (`htmlFor`). */
  id?: string;
  /** The button's name for screen readers when no words show before the choice. */
  ariaLabel?: string;
  describedBy?: string;
  invalid?: boolean;
  disabled?: boolean;
  /** Shown, muted, while no row is chosen and there is no `all` row. */
  placeholder?: string;
  /** A form field's name: a hidden input carries the chosen key. */
  name?: string;
  buttonRef?: Ref<HTMLButtonElement | null>;
  /** A small mark before the choice, inside the same button (the list's sort: ⇅). */
  icon?: ReactNode;
  /** "chip": the button is a chip at the head of a chip row (Leads' "All
      stages", owner bug 193, 9 Nov 2026), checked while the `all` row is the
      choice, its chevron saying it opens a list. */
  variant?: "chip";
  /** The button's own words in place of the choice's ("All stages 929"). */
  display?: ReactNode;
  /** A quiet action under the choices, such as "Manage tags" (v1.94); a tap
      in it closes the list. */
  footer?: ReactNode;
}) {
  const phone = usePhone();
  const [open, setOpen] = useState(defaultOpen);
  const root = useRef<HTMLDivElement | null>(null);
  // Only where the browser has no popovers: the page's end, or the sheet's.
  const [place, setPlace] = useState<Element | null>(null);
  const holdRoot = useCallback((node: HTMLDivElement | null) => {
    root.current = node;
    setPlace(topPlace(node));
  }, []);
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  useImperativeHandle(buttonRef, () => button.current as HTMLButtonElement, []);
  const listId = useId();
  const inline = mode === "inline";
  const cell = mode === "cell";
  const sheet = !inline && !cell && phone;
  // A cell's list, and a chip's on a computer, float in the top layer: no
  // scrolling box (a table, a chip row) clips them.
  const floats =
    cell ||
    (mode === "float" && !sheet) ||
    (variant === "chip" && !sheet && !inline);
  const rows: Row[] = [
    ...(all
      ? [{ key: null, label: all.label, count: all.count, icon: all.icon }]
      : []),
    ...options,
  ];
  const chosen: Partial<Row> & { empty?: boolean } = rows.find(
    (row) => row.key === value,
  ) ??
    (placeholder !== undefined
      ? { label: placeholder, empty: true }
      : value
        ? { key: value, label: value }
        : rows[0]) ?? { label: "" };

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus && !sheet) button.current?.focus();
  };
  const pick = (key: string | null) => {
    if (key !== value)
      trackControlChange(
        feature,
        "change",
        key === null ? "all" : sxValue(key, sxKeys),
      );
    const apply = key === value ? onAgain : onChange;
    // On a phone the sheet shows the tapped row chosen, then goes (Leads part
    // 03: a tap applies at once and the sheet closes after it).
    if (sheet && !reducedMotion()) {
      apply?.(key);
      window.setTimeout(() => close(false), 120);
      return;
    }
    close();
    apply?.(key);
  };

  // A popover closes on a tap or click anywhere else.
  useEffect(() => {
    if (!open || sheet || inline) return;
    const away = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!root.current?.contains(target) && !pop.current?.contains(target))
        setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open, sheet, inline]);

  // A list opening in place comes into view, clear of the sheet's buttons.
  useEffect(() => {
    if (!open || !inline) return;
    const timer = window.setTimeout(
      () =>
        root.current?.scrollIntoView?.({
          block: "nearest",
          behavior: reducedMotion() ? "auto" : "smooth",
        }),
      230,
    );
    return () => window.clearTimeout(timer);
  }, [open, inline]);

  // A cell's list floats in the top layer, under its cell (or above it when
  // the screen has no room below), and closes when the page scrolls under it.
  useLayoutEffect(() => {
    const floating = pop.current;
    const anchor = button.current;
    if (!open || !floats || !floating || !anchor) return;
    if (place) floating.style.zIndex = TOP_PLACE_LAYER;
    else floating.showPopover?.();
    const box = anchor.getBoundingClientRect();
    floating.style.minWidth = `${box.width}px`;
    const below = window.innerHeight - box.bottom - 8;
    const up = floating.offsetHeight > below && box.top > below;
    const left = Math.min(
      box.left,
      window.innerWidth - floating.offsetWidth - 8,
    );
    floating.style.left = `${Math.max(8, left)}px`;
    floating.style.top = `${
      up ? Math.max(8, box.top - floating.offsetHeight - 6) : box.bottom + 6
    }px`;
    const scrolled = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && floating.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener("scroll", scrolled, true);
    return () => window.removeEventListener("scroll", scrolled, true);
  }, [open, floats, place]);

  const list = (
    <Options
      key={open ? "open" : "shut"}
      id={listId}
      title={title}
      rows={rows}
      value={value}
      open={open}
      onPick={pick}
      onEscape={sheet ? undefined : () => close()}
      sxKeys={sxKeys}
      feature={feature}
      overlay={open && !sheet && !!feature}
    />
  );
  const tail = footer ? (
    <div
      data-sx-feature="ui_picker_close"
      className={styles.footer}
      onClick={() => close(false)}
    >
      {footer}
    </div>
  ) : null;
  const popped = (
    <div
      ref={pop}
      className={styles.pop}
      popover={floats ? "manual" : undefined}
    >
      {list}
      {tail}
    </div>
  );
  return (
    <div
      data-sx-feature="ui_picker_root"
      ref={holdRoot}
      className={[styles.root, className].filter(Boolean).join(" ")}
      data-mode={inline ? "inline" : cell ? "cell" : undefined}
      data-variant={variant}
      onClick={(event) => {
        // Inside a label, a tap on a row would reach the label, which clicks
        // the button and opens the list again.
        if (!button.current?.contains(event.target as Node))
          event.preventDefault();
      }}
      onBlur={(event) => {
        // Tabbing away closes a popover.
        if (
          open &&
          !sheet &&
          !inline &&
          event.relatedTarget &&
          !root.current?.contains(event.relatedTarget as Node) &&
          !pop.current?.contains(event.relatedTarget as Node)
        )
          setOpen(false);
      }}
    >
      <button
        ref={button}
        id={id}
        type="button"
        className={styles.button}
        data-sx-feature={feature}
        data-value={value ?? ""}
        data-current={variant === "chip" && value === null ? "" : undefined}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-describedby={describedBy}
        // A button can't carry aria-invalid; the words it points at say what's wrong.
        data-invalid={invalid ? "" : undefined}
        onClick={() => setOpen((now) => !now)}
        onKeyDown={(event) => {
          if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        {ariaLabel ? (
          <span className={styles.srOnly}>{`${ariaLabel} `}</span>
        ) : null}
        {display !== undefined ? (
          <>
            {variant === "chip" && value === null ? (
              <svg
                className={styles.chipCheck}
                viewBox="0 0 16 16"
                aria-hidden="true"
              >
                <path d="M3.5 8.5l3 3 6-7" />
              </svg>
            ) : null}
            {display}
          </>
        ) : (
          <>
            {label ? <span className={styles.label}>{label}</span> : null}
            <span className={styles.value}>
              {icon}
              {chosen.tone ? <Dot tone={chosen.tone} /> : null}
              <span
                className={styles.valueWords}
                data-empty={chosen.empty ? "" : undefined}
              >
                {chosen.label}
              </span>
            </span>
          </>
        )}
        <ChevronDown size={18} aria-hidden="true" className={styles.mark} />
      </button>
      {name ? <input type="hidden" name={name} value={value ?? ""} /> : null}
      {inline ? (
        <div
          className={styles.drawer}
          data-open={open ? "" : undefined}
          inert={!open}
        >
          <div className={styles.drawerInner}>
            {list}
            {tail}
          </div>
        </div>
      ) : sheet ? (
        <Sheet
          open={open}
          onClose={() => close(false)}
          title={title}
          data-sx-feature={feature}
        >
          {list}
          {tail}
        </Sheet>
      ) : open ? (
        floats && place ? (
          createPortal(popped, place)
        ) : (
          popped
        )
      ) : null}
    </div>
  );
}
