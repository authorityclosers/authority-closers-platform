"use client";

/**
 * The rows every Settings screen is made of on a phone (owner, 18 Dec 2026:
 * "the same rows, the same columns, edit in place, nothing cut off"): one card,
 * rows of 52 px, an icon, a name, what it is set to now. A row that holds more
 * opens under itself, in place. A computer keeps its own cards: there these
 * draw only what is inside them, unless the screen is rows there too
 * (RowsOnDesk: a connected app's own screen).
 */
import {
  Check,
  ChevronDown,
  ChevronRight,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import {
  createContext,
  useContext,
  useId,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";

import { useDesk } from "../ui/desk";
import styles from "./phone-rows.module.css";

export type RowTone = "leads" | "calls" | "company" | "me" | "problem";

const OnDesk = createContext(false);

/** The rows inside are drawn as rows on a computer as well. */
export function RowsOnDesk({ children }: { children: ReactNode }) {
  return <OnDesk.Provider value>{children}</OnDesk.Provider>;
}

/** A computer that draws only what is inside the rows. */
function useBare(): boolean {
  const rows = useContext(OnDesk);
  return useDesk() && !rows;
}

export function RowIcon({
  icon: Icon,
  tone = "me",
}: {
  icon: LucideIcon;
  tone?: RowTone;
}) {
  return (
    <span className={styles.tile} data-tone={tone} aria-hidden="true">
      <Icon size={18} strokeWidth={2} />
    </span>
  );
}

/** What a row opens, under it: the rows below move down on the same clock. */
function FoldBody({
  id,
  open,
  children,
}: {
  id?: string;
  open: boolean;
  children: ReactNode;
}) {
  // Drawn from its first opening on, so a closed row costs nothing.
  const [seen, setSeen] = useState(open);
  if (open && !seen) setSeen(true);
  return (
    <div id={id} className={styles.body} inert={!open}>
      <div>
        {seen ? (
          <div className={styles.inside} data-inside="">
            {children}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** One card of rows. */
export function PhoneRows({
  label,
  name,
  children,
}: {
  /** Shown over the card, only when it says something the rows don't. */
  label?: string;
  /** For readers, when there is no label. */
  name?: string;
  children: ReactNode;
}) {
  const bare = useBare();
  if (bare) return <>{children}</>;
  return (
    <section aria-label={label ?? name} data-phone-rows="">
      {label ? <h2 className={styles.label}>{label}</h2> : null}
      <ul className={styles.card}>{children}</ul>
    </section>
  );
}

/**
 * A row with a switch or a value beside its name, and more under it: `open`
 * says it is open (a switch that is on), else a tap on the row opens it.
 */
export function PhoneFold({
  icon,
  tone,
  face,
  compact = false,
  title,
  sub,
  value,
  wants = false,
  adds = false,
  long = false,
  control,
  open,
  startsOpen = false,
  feature = "settings_row_open",
  onToggle,
  children,
}: {
  icon?: LucideIcon;
  tone?: RowTone;
  /** A person's photo or a brand's logo, in the icon's place. */
  face?: ReactNode;
  /** The face is as small as an icon: a 52 px row. */
  compact?: boolean;
  title: ReactNode;
  /** A few words under the name, only when they change from row to row. */
  sub?: ReactNode;
  value?: ReactNode;
  /** The value is waiting for you: amber. */
  wants?: boolean;
  /** Nothing here yet, the value says "Add": green. */
  adds?: boolean;
  /** The value is someone's own words: it takes more lines, never a cut. */
  long?: boolean;
  control?: ReactNode;
  open?: boolean;
  /** The link that led here was about this row: it is open already. */
  startsOpen?: boolean;
  /** data-sx-feature for the product's usage count. */
  feature?: string;
  onToggle?: (open: boolean) => void;
  children?: ReactNode;
}) {
  const bare = useBare();
  const id = useId();
  const [tapped, setTapped] = useState(startsOpen);
  const shown = open ?? tapped;
  if (bare) return <>{children}</>;
  const head = (
    <>
      {face ?? (icon ? <RowIcon icon={icon} tone={tone} /> : null)}
      <span className={styles.name}>
        {title}
        {sub ? <small className={styles.sub}>{sub}</small> : null}
      </span>
      {value ? (
        <span
          className={styles.value}
          data-wants={wants || undefined}
          data-adds={adds || undefined}
          data-long={long || undefined}
        >
          {value}
        </span>
      ) : null}
    </>
  );
  return (
    <li
      className={styles.fold}
      data-open={shown || undefined}
      data-face={face && !compact ? "" : undefined}
    >
      {control !== undefined ? (
        <div className={styles.row}>
          {head}
          {control}
        </div>
      ) : (
        <button
          data-sx-feature={feature}
          type="button"
          className={styles.row}
          aria-expanded={shown}
          aria-controls={id}
          onClick={() => {
            setTapped(!shown);
            onToggle?.(!shown);
          }}
        >
          {head}
          <ChevronDown size={16} aria-hidden="true" className={styles.down} />
        </button>
      )}
      {children ? (
        <FoldBody id={id} open={shown}>
          {children}
        </FoldBody>
      ) : null}
    </li>
  );
}

/** One of a few: the tick says which, and what it needs opens under it. */
export function PhoneChoice({
  icon,
  tone,
  title,
  sub,
  picked,
  disabled = false,
  feature = "settings_row_choose",
  onPick,
  children,
}: {
  icon: LucideIcon;
  tone?: RowTone;
  title: string;
  sub?: ReactNode;
  picked: boolean;
  disabled?: boolean;
  /** data-sx-feature for the product's usage count. */
  feature?: string;
  onPick: () => void;
  children?: ReactNode;
}) {
  return (
    <li className={styles.fold} data-open={picked || undefined}>
      <button
        type="button"
        className={styles.row}
        aria-pressed={picked}
        disabled={disabled}
        data-sx-feature={feature}
        onClick={onPick}
      >
        <RowIcon icon={icon} tone={tone} />
        <span className={styles.name}>
          {title}
          {sub ? <small className={styles.sub}>{sub}</small> : null}
        </span>
        {picked ? (
          <Check
            size={20}
            strokeWidth={2.5}
            aria-hidden="true"
            className={styles.tick}
          />
        ) : null}
      </button>
      {children ? <FoldBody open={picked}>{children}</FoldBody> : null}
    </li>
  );
}

/** A row that leads to another screen, or that only says something. */
export function PhoneLink({
  id,
  icon,
  tone,
  face,
  compact = false,
  title,
  sub,
  value,
  wants = false,
  href,
  away = false,
  onOpen,
  feature = "settings_row_link",
}: {
  /** A link from another page can land on this row. */
  id?: string;
  icon?: LucideIcon;
  tone?: RowTone;
  face?: ReactNode;
  /** The face is as small as an icon. */
  compact?: boolean;
  title: ReactNode;
  sub?: ReactNode;
  value?: string | null;
  /** The value is waiting for you: amber. */
  wants?: boolean;
  href?: string;
  /** It leaves the app: a store, a file, an email. */
  away?: boolean;
  /** Starts it in place where the phone app can (a sign-in in its browser). */
  onOpen?: (event: MouseEvent<HTMLAnchorElement>) => void;
  /** data-sx-feature for the product's usage count. */
  feature?: string;
}) {
  const inside = (
    <>
      {face ?? (icon ? <RowIcon icon={icon} tone={tone} /> : null)}
      <span className={styles.name}>
        {title}
        {sub ? <small className={styles.sub}>{sub}</small> : null}
      </span>
      {value ? (
        <span className={styles.value} data-wants={wants || undefined}>
          {value}
        </span>
      ) : null}
      {href ? (
        <ChevronRight size={16} aria-hidden="true" className={styles.next} />
      ) : null}
    </>
  );
  return (
    <li
      id={id}
      className={styles.fold}
      data-face={face && !compact ? "" : undefined}
    >
      {href && away ? (
        <a
          data-sx-feature={feature}
          href={href}
          rel="noopener"
          className={styles.row}
          onClick={onOpen}
        >
          {inside}
        </a>
      ) : href ? (
        <Link data-sx-feature={feature} href={href} className={styles.row}>
          {inside}
        </Link>
      ) : (
        <div className={styles.row}>{inside}</div>
      )}
    </li>
  );
}

/** A row drawn by a control the whole app shares (the kit's state switch). */
export function PhoneSlot({ children }: { children: ReactNode }) {
  // `data-slot`: the shared switch wears the rows' look (state-switch.module.css).
  return (
    <li className={styles.slot} data-slot="">
      {children}
    </li>
  );
}

/** A row that does one thing when tapped. */
export function PhoneAction({
  icon,
  tone,
  face,
  title,
  sub,
  value,
  adds = false,
  danger = false,
  opens = false,
  busy = false,
  disabled = false,
  label,
  feature = "settings_row_action",
  onTap,
}: {
  icon?: LucideIcon;
  tone?: RowTone;
  /** A brand's logo, in the icon's place. */
  face?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  value?: string | null;
  /** Nothing here yet, the value says "Add": green. */
  adds?: boolean;
  /** It ends something: the name is red. */
  danger?: boolean;
  /** It opens a sheet: the row ends as one that leads somewhere does. */
  opens?: boolean;
  busy?: boolean;
  disabled?: boolean;
  /** For readers, when the name alone doesn't say what it does. */
  label?: string;
  /** data-sx-feature for the product's usage count. */
  feature?: string;
  onTap: () => void;
}) {
  return (
    <li className={styles.fold}>
      <button
        type="button"
        className={styles.row}
        data-danger={danger || undefined}
        aria-busy={busy || undefined}
        aria-haspopup={opens ? "dialog" : undefined}
        aria-label={label}
        disabled={busy || disabled}
        data-sx-feature={feature}
        onClick={onTap}
      >
        {face ?? (icon ? <RowIcon icon={icon} tone={tone} /> : null)}
        <span className={styles.name}>
          {title}
          {sub ? <small className={styles.sub}>{sub}</small> : null}
        </span>
        {value ? (
          <span className={styles.value} data-adds={adds || undefined}>
            {value}
          </span>
        ) : null}
        {opens ? (
          <ChevronRight size={16} aria-hidden="true" className={styles.next} />
        ) : null}
      </button>
    </li>
  );
}

/** A name and a control on one line, inside a row that is open. */
export function PhoneLine({
  title,
  icon: Icon,
  children,
}: {
  title: ReactNode;
  icon?: LucideIcon;
  children?: ReactNode;
}) {
  return (
    <div className={styles.line}>
      {Icon ? <Icon size={18} aria-hidden="true" /> : null}
      <span className={styles.lineName}>{title}</span>
      {children}
    </div>
  );
}

/** Rows on their way, the height of real rows; a label makes it a status. */
export function PhoneRowsGhost({
  rows,
  label,
}: {
  rows: readonly number[];
  label?: string;
}) {
  return (
    <div
      className={styles.ghosts}
      {...(label
        ? { role: "status", "aria-busy": true, "aria-label": label }
        : { "aria-hidden": true })}
    >
      {rows.map((count, card) => (
        <div key={card} className={styles.card} aria-hidden="true">
          {Array.from({ length: count }, (_, row) => (
            <span key={row} className={styles.row}>
              <i className={styles.ghostTile} />
              <i
                className={styles.ghostName}
                style={{ inlineSize: `${38 + ((row * 13 + card * 7) % 24)}%` }}
              />
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}
