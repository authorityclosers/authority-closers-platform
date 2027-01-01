"use client";

/**
 * The few pieces every Team screen is made of: one green button, a plate of
 * lines, a big choice, a number with less and more, a switch, the one field.
 */
import {
  Check,
  ChevronRight,
  Minus,
  Plus,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import {
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
} from "react";

import { tick } from "../../ui/haptics";
import { Initials } from "../family";
import type { Person } from "./people";
import knob from "../../ui/knob.module.css";
import styles from "./steps.module.css";

type Act = { onClick?: () => void; href?: string; newTab?: boolean };

/** A headline this long stands smaller, so it stays in a few lines. */
export const longWords = (words: string) =>
  words.length > 44 || words.split(/\s+/).some((word) => word.length > 19)
    ? ""
    : undefined;

/** The one main thing to do. */
export function Go({
  children,
  icon,
  onClick,
  href,
  newTab,
  disabled,
  busy,
  warn,
  feature,
}: Act & {
  children: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  busy?: boolean;
  /** Somebody loses something by it. */
  warn?: boolean;
  feature: string;
}) {
  const shared = {
    className: styles.go,
    "data-warn": warn ? "" : undefined,
  };
  const inside = (
    <>
      {icon}
      <span>{children}</span>
    </>
  );
  if (href)
    return newTab ? (
      <a
        data-sx-feature={feature}
        {...shared}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={onClick}
      >
        {inside}
      </a>
    ) : (
      <Link data-sx-feature={feature} {...shared} href={href}>
        {inside}
      </Link>
    );
  return (
    <button
      data-sx-feature={feature}
      {...shared}
      type="button"
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      onClick={() => {
        tick();
        onClick?.();
      }}
    >
      {inside}
    </button>
  );
}

/** The other way, quieter. */
export function Soft({
  children,
  icon,
  onClick,
  href,
  newTab,
  disabled,
  feature,
}: Act & {
  children: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  feature: string;
}) {
  return href ? (
    <a
      data-sx-feature={feature}
      className={styles.soft}
      href={href}
      onClick={onClick}
      {...(newTab ? { target: "_blank", rel: "noopener noreferrer" } : {})}
    >
      {icon}
      {children}
    </a>
  ) : (
    <button
      data-sx-feature={feature}
      className={styles.soft}
      type="button"
      disabled={disabled}
      onClick={onClick}
    >
      {icon}
      {children}
    </button>
  );
}

export function Lines({
  children,
  label,
}: {
  children: ReactNode;
  label?: string;
}) {
  return (
    <ul className={`${styles.plate} ${styles.list}`} aria-label={label}>
      {children}
    </ul>
  );
}

/** One line of a plate: what it is about and how it stands now. */
export function Line({
  icon: Icon,
  tone,
  label,
  value,
  onClick,
  href,
  feature,
}: Act & {
  icon: LucideIcon;
  tone?: "good" | "action";
  label: ReactNode;
  value?: ReactNode;
  feature?: string;
}) {
  const inside = (
    <>
      <Icon className={styles.lineIcon} data-tone={tone} aria-hidden="true" />
      <span className={styles.lineName}>{label}</span>
      {value ? <b className={styles.lineValue}>{value}</b> : <i />}
      {onClick || href ? (
        <ChevronRight className={styles.chevron} aria-hidden="true" />
      ) : (
        <i />
      )}
    </>
  );
  return (
    <li>
      {href ? (
        <Link data-sx-feature={feature} className={styles.line} href={href}>
          {inside}
        </Link>
      ) : onClick ? (
        <button
          data-sx-feature={feature}
          type="button"
          className={styles.line}
          onClick={onClick}
        >
          {inside}
        </button>
      ) : (
        <span className={styles.line}>{inside}</span>
      )}
    </li>
  );
}

export function Face({
  person,
  size,
}: {
  person: Pick<Person, "id" | "name"> & { photo?: string | null };
  size: number;
}) {
  return (
    <span className={styles.face}>
      <Initials
        name={person.name}
        id={person.id}
        photo={person.photo}
        size={size}
      />
    </span>
  );
}

/** Somebody in a list, with a word about them and one small thing to do. */
export function Who({
  person,
  said,
  tone,
  onOpen,
  act,
  feature,
}: {
  person: { id: string; name: string; photo?: string | null };
  said?: string | null;
  tone?: "action";
  onOpen?: () => void;
  act?: { label: string; onClick?: () => void; href?: string; feature: string };
  feature: string;
}) {
  return (
    <li className={styles.who} data-act={act ? "" : undefined}>
      <button
        data-sx-feature={feature}
        type="button"
        onClick={onOpen}
        disabled={!onOpen}
      >
        <Face person={person} size={40} />
        <span>
          <b>{person.name}</b>
          {said ? <small data-tone={tone}>{said}</small> : null}
        </span>
        {act || !onOpen ? null : (
          <ChevronRight className={styles.chevron} aria-hidden="true" />
        )}
      </button>
      {act ? (
        act.href ? (
          <a
            data-sx-feature={act.feature}
            className={styles.mini}
            href={act.href}
            target="_blank"
            rel="noopener noreferrer"
          >
            {act.label}
          </a>
        ) : (
          <button
            data-sx-feature={act.feature}
            className={styles.mini}
            type="button"
            onClick={act.onClick}
          >
            {act.label}
          </button>
        )
      ) : null}
    </li>
  );
}

/** One of a few big choices. */
export function Pick({
  title,
  text,
  face,
  on,
  onPick,
  disabled,
  feature,
}: {
  title: string;
  text?: string | null;
  face?: ReactNode;
  on: boolean;
  onPick: () => void;
  disabled?: boolean;
  feature: string;
}) {
  return (
    <button
      data-sx-feature={feature}
      data-sx-kind="change"
      type="button"
      className={styles.pick}
      aria-pressed={on}
      disabled={disabled}
      onClick={() => {
        tick();
        onPick();
      }}
    >
      <b>
        {face}
        {title}
      </b>
      {text ? <span>{text}</span> : null}
      {on ? <Check aria-hidden="true" /> : null}
    </button>
  );
}

/** A number with less and more. */
export function Count({
  value,
  label,
  onLess,
  onMore,
  less = true,
  more = true,
  small = false,
  feature,
}: {
  value: ReactNode;
  /** What is counted, for a screen reader. */
  label: string;
  onLess: () => void;
  onMore: () => void;
  less?: boolean;
  more?: boolean;
  small?: boolean;
  feature: string;
}) {
  return (
    <div
      className={small ? styles.countSmall : styles.count}
      role="group"
      aria-label={label}
    >
      <button
        data-sx-feature={feature}
        data-sx-kind="change"
        type="button"
        aria-label={`Less: ${label}`}
        disabled={!less}
        onClick={() => {
          tick();
          onLess();
        }}
      >
        <Minus aria-hidden="true" />
      </button>
      <output aria-live="polite">{value}</output>
      <button
        data-sx-feature={feature}
        data-sx-kind="change"
        type="button"
        aria-label={`More: ${label}`}
        disabled={!more}
        onClick={() => {
          tick();
          onMore();
        }}
      >
        <Plus aria-hidden="true" />
      </button>
    </div>
  );
}

export function Toggle({
  title,
  text,
  on,
  onChange,
  disabled,
  feature,
}: {
  title: string;
  text?: string;
  on: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  feature: string;
}) {
  return (
    <label className={styles.toggle}>
      <span>
        <b>{title}</b>
        {text ? <small>{text}</small> : null}
      </span>
      <input
        data-sx-feature={feature}
        data-sx-kind="change"
        type="checkbox"
        role="switch"
        className={knob.knob}
        checked={on}
        disabled={disabled}
        onChange={(event) => {
          tick();
          onChange(event.target.checked);
        }}
      />
    </label>
  );
}

/** The one field of a screen, with its question over it. */
export function Field({
  label,
  hint,
  feature,
  inputRef,
  ...input
}: {
  label?: string;
  /** Said under it, for a screen reader too. */
  hint?: string | null;
  feature: string;
  inputRef?: Ref<HTMLInputElement>;
} & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className={styles.fieldBox}>
      {label ? (
        <label className={styles.label} htmlFor={id}>
          {label}
        </label>
      ) : null}
      <input
        ref={inputRef}
        data-sx-feature={feature}
        id={id}
        className={styles.field}
        autoComplete="off"
        spellCheck={false}
        aria-describedby={hint ? `${id}-hint` : undefined}
        {...input}
      />
      {hint ? (
        <p className={styles.hint} id={`${id}-hint`} role="status">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export { styles };
