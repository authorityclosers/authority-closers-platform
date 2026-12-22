"use client";

/**
 * A Settings screen's rows at every width: on a phone the phone's own
 * (phone-rows.tsx), on a computer the Settings list's. The same names in the
 * same order, what each is set to at its end, and a row that holds more opens
 * under itself, in place.
 */
import { ChevronDown, type LucideIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { useDesk } from "../ui/desk";
import { PhoneFold, PhoneRows, type RowTone } from "./phone-rows";
import styles from "./setting-rows.module.css";
import list from "./settings-index.module.css";

/** One card of rows, with its name over it. */
export function SettingRows({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const desk = useDesk();
  if (!desk) return <PhoneRows label={label}>{children}</PhoneRows>;
  return (
    <section aria-label={label}>
      <h2 className={list.label}>{label}</h2>
      <ul className={list.card}>{children}</ul>
    </section>
  );
}

/** One row: what it holds opens under it; with nothing to open it only says. */
export function SettingRow({
  icon: Icon,
  tone = "me",
  face,
  title,
  sub,
  value,
  wants = false,
  adds = false,
  control,
  open,
  startsOpen = false,
  feature = "settings_row_open",
  onToggle,
  children,
}: {
  icon?: LucideIcon;
  tone?: RowTone;
  /** A brand's logo, in the icon's place. */
  face?: ReactNode;
  title: string;
  sub?: ReactNode;
  value?: string;
  /** The value is waiting for you: amber. */
  wants?: boolean;
  /** Something to add: green. */
  adds?: boolean;
  /** The one thing to press, at the row's end. */
  control?: ReactNode;
  open?: boolean;
  startsOpen?: boolean;
  /** data-sx-feature for the product's usage count. */
  feature?: string;
  onToggle?: (open: boolean) => void;
  children?: ReactNode;
}) {
  const desk = useDesk();
  const id = useId();
  const [tapped, setTapped] = useState(startsOpen);
  const shown = open ?? tapped;
  // Drawn from its first opening on, so a closed row costs nothing.
  const [seen, setSeen] = useState(shown);
  if (shown && !seen) setSeen(true);

  if (!desk)
    return (
      <PhoneFold
        {...{ icon: Icon, tone, face, title, sub, value, wants, adds }}
        {...{ open, startsOpen, feature, onToggle }}
        // With nothing under it, a row only says: no arrow, nothing to press.
        control={children ? control : (control ?? null)}
        compact
      >
        {children}
      </PhoneFold>
    );

  const head = (
    <>
      {face ??
        (Icon ? (
          <span className={list.tile} data-tone={tone} aria-hidden="true">
            <Icon size={18} strokeWidth={2} />
          </span>
        ) : null)}
      <span className={list.name}>
        {title}
        {sub ? <small className={styles.sub}>{sub}</small> : null}
      </span>
      {value ? (
        <span
          className={`${list.value} ${styles.value}`}
          data-wants={wants || undefined}
          data-adds={adds || undefined}
        >
          {value}
        </span>
      ) : null}
    </>
  );
  return (
    <li className={styles.fold} data-open={shown || undefined}>
      {control !== undefined || !children ? (
        <div className={list.row}>
          {head}
          {control}
        </div>
      ) : (
        <button
          data-sx-feature={feature}
          type="button"
          className={list.row}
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
        <div id={id} className={styles.body} inert={!shown}>
          <div>
            {seen ? <div className={styles.inside}>{children}</div> : null}
          </div>
        </div>
      ) : null}
    </li>
  );
}
