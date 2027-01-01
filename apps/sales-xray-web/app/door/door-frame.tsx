"use client";

import { usePathname } from "next/navigation";
import { type ReactNode, useSyncExternalStore } from "react";

import { POLICY_LINKS } from "../policy-footer";
import { BrandMark } from "../shell/brand-lockup";
import styles from "./door.module.css";

export const DOOR_TITLE = "Sign in or create your account";
/** An invitation is for one address: signing in with another finds nothing. */
const INVITED = "Use the email that got the invitation.";

/**
 * The one page a signed-out person meets, wherever they came in: the mark, one
 * line and the ways in. Everything that draws it uses this frame, so the first
 * paint and the page that answers taps stand in the same places.
 */
export function DoorFrame({
  title,
  lead,
  notice,
  back,
  children,
  busy,
  preview,
  headingId,
}: {
  title: string;
  lead?: ReactNode;
  /** Said over the mark; the title and the ways stay where they are. */
  notice?: ReactNode;
  back?: ReactNode;
  children: ReactNode;
  busy?: boolean;
  preview?: boolean;
  headingId?: string;
}) {
  // Said here, so the first paint has it too and nothing moves.
  const invited = usePathname()?.startsWith("/organisation/invites") ?? false;
  const said = lead ?? (invited && title === DOOR_TITLE ? INVITED : null);
  return (
    <main
      className={`xray-app ${styles.door}`}
      aria-labelledby={headingId}
      aria-busy={busy}
      data-review-preview={preview ? "true" : undefined}
    >
      <div className={styles.pane}>
        <header className={styles.head}>
          {back ? <div className={styles.back}>{back}</div> : null}
          <div className={styles.brand} role="img" aria-label="Sales XRay">
            <BrandMark />
          </div>
          <h1 id={headingId}>{title}</h1>
          {said ? <p className={styles.lead}>{said}</p> : null}
          {notice}
        </header>
        <div className={styles.ways} data-roomy={lead ? undefined : ""}>
          {children}
        </div>
        {/* Website chrome: the phone app hides it (in-app.ts). */}
        <nav
          className={`${styles.policies} sx-web-only`}
          aria-label="Sales XRay policy pages"
        >
          {POLICY_LINKS.map(([label, href]) => (
            <a key={href} data-sx-feature="policy_footer_link_open" href={href}>
              {label}
            </a>
          ))}
        </nav>
      </div>
      <div className={styles.picture} aria-hidden="true">
        <span className={styles.phone} />
      </div>
    </main>
  );
}

/** Where a way in will stand once the server has said which there are. */
export function DoorGhosts() {
  return (
    <div className={styles.ghosts} aria-hidden="true">
      {["first", "second", "third", "fourth"].map((place) => (
        <span key={place} className={styles.ghost} />
      ))}
    </div>
  );
}

/** The page before it can answer: the same frame, its ways still blank. */
export function DoorGround() {
  return (
    <DoorFrame title={DOOR_TITLE} busy>
      <DoorGhosts />
      <span className={styles.ghostPassword} aria-hidden="true" />
      <span className={styles.ghostConsent} aria-hidden="true" />
    </DoorFrame>
  );
}

const never = () => () => {};

/**
 * In the server's page only: covers the signed-in outline while the app
 * starts, on a device whose last answer was "signed out" (door-mark.ts).
 */
export function DoorCover() {
  const starting = useSyncExternalStore(
    never,
    () => false,
    () => true,
  );
  return starting ? (
    <div className={styles.cover}>
      <DoorGround />
    </div>
  ) : null;
}
