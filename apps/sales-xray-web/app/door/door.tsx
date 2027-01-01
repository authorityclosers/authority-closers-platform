"use client";

/**
 * One page for every step after sign-in (26 Dec 2026): where to work, an
 * invitation, the first set-up. The sign-in page itself is door-frame.tsx. Always in this order: the bar, the picture,
 * the title, one line, then the controls with exactly one main button. A fault
 * stands on the line, so nothing moves. The picture is the set-up's own model,
 * standing still; only the set-up itself brings it to life.
 */
import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  LoaderCircle,
} from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useRef,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type MouseEvent,
  type MouseEventHandler,
  type ReactNode,
  type Ref,
} from "react";

import { BrandMark } from "../shell/brand-lockup";
import { OrgLogo } from "../shell/org-logo";
import { Avatar, initials } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import { ModelWorld, type ModelWorldProps } from "../welcome/model/model-world";
import { TestMark } from "../welcome/start/test-mark";
import styles from "./place.module.css";

type Feature = { "data-sx-feature": string };
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & Feature;

/* ---------- The page ---------- */

export type DoorPicture = Readonly<
  Partial<Omit<ModelWorldProps, "className" | "still">> & {
    /** A company whose Sales XRay is off stands there without its colour. */
    off?: boolean;
  }
>;

/** The neutral shop with a name on its board. */
export const SHOP: DoorPicture = {
  world: "neutral",
  stage: "ready",
  name: "Your business",
  flag: -1,
};
/** The empty plot: nothing stands here yet. */
export const PLOT: DoorPicture = { world: null, stage: "nothing" };

/** A long company name stands smaller: the answers under it stay in sight. */
const LONG_TITLE = 44;

export function Door({
  screen,
  picture = SHOP,
  left = <DoorBrand />,
  right,
  count,
  title,
  titleId = "door-title",
  line,
  fault,
  faultRef,
  children,
  waiting = false,
  wide = false,
  main = false,
  inside = false,
  preview = false,
}: {
  /** The step's name: a new one moves the focus to its title. */
  screen: string;
  picture?: DoorPicture;
  left?: ReactNode;
  right?: ReactNode;
  /** "1 of 4", in the set-up only. */
  count?: string;
  title: string;
  titleId?: string;
  line?: ReactNode;
  /** What went wrong. It takes the line's place. */
  fault?: ReactNode;
  faultRef?: Ref<HTMLParagraphElement>;
  children?: ReactNode;
  /** The server is asked first: the same page, its words still empty. */
  waiting?: boolean;
  /** Many companies: two columns on a computer. */
  wide?: boolean;
  /** The page has no other <main> around it. */
  main?: boolean;
  /** Under the app's own bars: only the content takes this order. */
  inside?: boolean;
  preview?: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(screen);
  useEffect(() => {
    if (shown.current === screen) return;
    shown.current = screen;
    heading.current?.focus({ preventScroll: true });
    // A step is read from its top.
    if (window.scrollY > 0) window.scrollTo?.(0, 0);
  }, [screen]);
  const Page = main ? "main" : "section";
  const { off, ...model } = picture;
  return (
    <Page
      className={styles.page}
      data-door={inside ? undefined : screen}
      data-inside={inside ? "" : undefined}
      data-wide={wide ? "" : undefined}
      data-review-preview={preview ? "true" : undefined}
      aria-labelledby={titleId}
      aria-busy={waiting || undefined}
    >
      {inside ? null : (
        <div className={styles.bar}>
          <div className={styles.side}>{left}</div>
          {count ? <span className={styles.count}>{count}</span> : null}
          <div className={styles.side}>{right}</div>
        </div>
      )}
      <div className={styles.table}>
        <div className={styles.haze} aria-hidden="true" />
        <ModelWorld
          world={model.world ?? null}
          stage={model.stage ?? "ready"}
          name={model.name}
          price={model.price}
          flag={model.flag}
          className={off ? `${styles.model} ${styles.off}` : styles.model}
          still
        />
      </div>
      {waiting ? (
        <div className={styles.words} data-waiting="" key="waiting">
          <h1 id={titleId} className={styles.title}>
            One moment
          </h1>
        </div>
      ) : (
        <div className={styles.words} key={screen}>
          <h1
            id={titleId}
            ref={heading}
            tabIndex={-1}
            className={styles.title}
            data-long={title.length > LONG_TITLE ? "" : undefined}
          >
            {title}
          </h1>
          <div className={styles.line}>
            {fault ? (
              <p
                ref={faultRef}
                tabIndex={-1}
                role="alert"
                className={styles.fault}
              >
                <CircleAlert size={18} aria-hidden="true" />
                <span>{fault}</span>
              </p>
            ) : line ? (
              <p>{line}</p>
            ) : null}
          </div>
          <div className={styles.controls}>{children}</div>
        </div>
      )}
    </Page>
  );
}

/* ---------- The bar's pieces ---------- */

export function DoorBrand({
  href,
  markOnly = false,
  "data-sx-feature": feature = "door_bar_home_open",
}: {
  /** Where the logo leads, when it leads anywhere. */
  href?: string;
  markOnly?: boolean;
  "data-sx-feature"?: string;
}) {
  return href ? (
    <Link
      data-sx-feature={feature}
      className={styles.brand}
      href={href}
      aria-label="Sales XRay home"
    >
      <BrandMark markOnly={markOnly} />
    </Link>
  ) : (
    <span className={styles.brand} role="img" aria-label="Sales XRay">
      <BrandMark markOnly={markOnly} />
    </span>
  );
}

export function DoorBack({
  label = "Back",
  ...button
}: { label?: string } & ButtonProps) {
  return (
    <button
      type="button"
      className={styles.icon}
      aria-label={label}
      {...button}
    >
      <ChevronLeft size={22} aria-hidden="true" />
    </button>
  );
}

/** The one quiet key on the right of the bar. */
export function DoorTip({ children, ...button }: ButtonProps) {
  return (
    <button type="button" className={styles.tip} {...button}>
      {children}
    </button>
  );
}

/* ---------- Controls ---------- */

const Ring = ({ size = 20 }: { size?: number }) => (
  <LoaderCircle className={styles.turn} size={size} aria-hidden="true" />
);

/** The second tap of a double tap would land on what the first one opened. */
const once =
  (act?: MouseEventHandler<HTMLButtonElement>) =>
  (event: MouseEvent<HTMLButtonElement>) => {
    if (event.detail > 1) event.preventDefault();
    else act?.(event);
  };

/** The one main button. `busy`: it keeps its size and turns a ring. */
export function DoorMain({
  busy = false,
  icon,
  children,
  disabled,
  ...button
}: {
  busy?: boolean;
  icon?: ReactNode;
} & ButtonProps) {
  return (
    <button
      type="button"
      className={styles.main}
      aria-busy={busy || undefined}
      disabled={disabled || busy}
      {...button}
      onClick={once(button.onClick)}
    >
      {busy ? <Ring /> : icon}
      <span>{children}</span>
    </button>
  );
}

export function DoorSplit({ children }: { children: ReactNode }) {
  return <div className={styles.split}>{children}</div>;
}

export function DoorPlate({
  size,
  busy = false,
  icon,
  children,
  disabled,
  ...button
}: {
  /** "tall": as high as the main button. "icon": a small key, named. */
  size?: "tall" | "icon";
  busy?: boolean;
  icon?: ReactNode;
} & ButtonProps) {
  return (
    <button
      type="button"
      className={styles.plate}
      data-size={size}
      aria-busy={busy || undefined}
      disabled={disabled || busy}
      {...button}
      onClick={once(button.onClick)}
    >
      {busy ? <Ring /> : icon}
      {children ? <span>{children}</span> : null}
    </button>
  );
}

/** A plate's room, kept for one that may still come. */
export function DoorRoom() {
  return <span className={styles.room} aria-hidden="true" />;
}

/** A plate that leads to another address. */
export function DoorPlateLink({
  href,
  children,
  ...link
}: { href: string; children: ReactNode } & Feature) {
  return (
    <a className={styles.plate} href={href} {...link}>
      {children}
    </a>
  );
}

export function DoorQuiet({ children, ...button }: ButtonProps) {
  return (
    <button
      type="button"
      className={styles.quiet}
      {...button}
      onClick={once(button.onClick)}
    >
      {children}
    </button>
  );
}

export function DoorQuietLink({
  href,
  children,
  ...link
}: { href: string; children: ReactNode } & Feature) {
  return (
    <Link className={styles.quiet} href={href} {...link}>
      {children}
    </Link>
  );
}

/* ---------- Fields ---------- */

type InputProps = InputHTMLAttributes<HTMLInputElement> &
  Feature & { ref?: Ref<HTMLInputElement> };

/** A field with its label inside, always in sight; without `label` its title
 *  is the page's own, given as `aria-label`. */
export function DoorField({
  label,
  wrong = false,
  end,
  ...input
}: {
  label?: string;
  wrong?: boolean;
  end?: ReactNode;
} & InputProps) {
  const field = <input aria-invalid={wrong || undefined} {...input} />;
  return (
    <div
      className={styles.field}
      data-wrong={wrong ? "" : undefined}
      data-bare={label ? undefined : ""}
    >
      {label ? (
        <label>
          <span>{label}</span>
          {field}
        </label>
      ) : (
        field
      )}
      {end}
    </div>
  );
}

/** Eight companies fit; from nine on their names can be searched. */
export function DoorSearch({
  icon,
  ...input
}: { icon: ReactNode } & InputProps) {
  return (
    <div className={styles.field} data-find="" data-bare="">
      {icon}
      <input
        type="search"
        autoComplete="off"
        enterKeyHint="search"
        {...input}
      />
    </div>
  );
}

/* ---------- Who ---------- */

export type DoorPersonFacts = Readonly<{
  name: string | null;
  email: string | null;
  photoUrl?: string | null;
}>;

export function DoorPerson({ name, email, photoUrl }: DoorPersonFacts) {
  const first = name?.trim() || email;
  if (!first) return null;
  return (
    <div className={styles.person}>
      <Avatar name={first} photoUrl={photoUrl} size={48} />
      <div>
        <strong>{first}</strong>
        {email && email !== first ? <small>{email}</small> : null}
      </div>
    </div>
  );
}

/* ---------- Where ---------- */

export function DoorPlaces({
  tight = false,
  labelledBy = "door-title",
  children,
}: {
  /** Eight or more. */
  tight?: boolean;
  labelledBy?: string;
  children: ReactNode;
}) {
  return (
    <ul
      className={styles.places}
      data-tight={tight ? "" : undefined}
      aria-labelledby={labelledBy}
    >
      {children}
    </ul>
  );
}

/** What a tapped place says in its own row. */
export type PlaceState = "opening" | "refused" | "again";

const PLACE_SAYS: Record<PlaceState, string> = {
  opening: "Opening",
  refused: "You can’t open this one",
  again: "Try again",
};

export function DoorPlace({
  name,
  note,
  test = false,
  sign = true,
  logoUrl,
  first = false,
  state,
  disabled = false,
  onPick,
  ...button
}: {
  name: string;
  /** One small line. Its room is kept when it may still come. */
  note?: string | null;
  /** A company made to try things out. */
  test?: boolean;
  /** Off for a plain answer: words and a chevron only. */
  sign?: boolean;
  logoUrl?: string | null;
  /** The page's main button. */
  first?: boolean;
  state?: PlaceState;
  disabled?: boolean;
  onPick: () => void;
} & Feature &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, "name">) {
  const small = state ? PLACE_SAYS[state] : note;
  const refused = state === "refused";
  return (
    <li>
      <button
        type="button"
        className={styles.place}
        data-first={first ? "" : undefined}
        data-bare={sign ? undefined : ""}
        data-refused={refused ? "" : undefined}
        data-again={state === "again" ? "" : undefined}
        aria-busy={state === "opening" || undefined}
        aria-disabled={refused || undefined}
        disabled={disabled}
        // The second tap of a double tap would answer the next question.
        onClick={(event) => {
          if (!refused && event.detail < 2) onPick();
        }}
        {...button}
      >
        {sign ? (
          <span className={styles.sign} aria-hidden="true">
            <OrgLogo src={logoUrl} fallback={initials(name)} />
          </span>
        ) : null}
        <span className={styles.placeWords}>
          <strong>{name}</strong>
          {small || test || note !== undefined ? (
            <small role={refused || state === "again" ? "alert" : undefined}>
              {test ? <TestMark /> : null}
              {small}
            </small>
          ) : null}
        </span>
        {state === "opening" ? (
          <Ring />
        ) : refused ? null : (
          <ChevronRight size={20} aria-hidden="true" />
        )}
      </button>
    </li>
  );
}

export const doorNote = styles.none;

/** A big answer with its own small picture. */
export function DoorWay({
  picture,
  children,
  ...button
}: { picture: ReactNode } & ButtonProps) {
  return (
    <button type="button" className={styles.way} {...button}>
      {picture}
      <span>{children}</span>
      <ChevronRight size={20} aria-hidden="true" />
    </button>
  );
}

/* ---------- Sheet ---------- */

/** What nearly nobody needs, one tap away. */
export function DoorSheet({
  open,
  onClose,
  title,
  children,
  ...feature
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
} & Feature) {
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title}
      wide="center"
      className={styles.sheet}
      {...feature}
    >
      <div className={styles.sheetBody}>{children}</div>
    </Sheet>
  );
}
