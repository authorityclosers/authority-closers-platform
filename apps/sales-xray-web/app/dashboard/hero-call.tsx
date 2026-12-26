/**
 * The two things to press in a picture on top of Home: the thick green glass
 * that calls, and WhatsApp's own mark beside it at the same height.
 */
import type { ButtonHTMLAttributes, ReactNode } from "react";

import styles from "./hero-call.module.css";

type Press = ButtonHTMLAttributes<HTMLButtonElement>;

/** WhatsApp's own mark. */
export function WhatsAppMark() {
  return (
    <svg viewBox="2 2 20 20" aria-hidden="true">
      <path
        fill="#25D366"
        d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91C21.95 6.45 17.5 2 12.04 2Z"
      />
      <path
        fill="white"
        d="M16.94 14.37c-.27-.14-1.6-.79-1.85-.88-.25-.09-.43-.14-.61.14-.18.27-.7.88-.86 1.06-.16.18-.32.2-.59.07-.27-.14-1.15-.42-2.19-1.35-.81-.72-1.36-1.61-1.52-1.88-.16-.27-.02-.42.12-.56.12-.12.27-.32.41-.48.14-.16.18-.27.27-.45.09-.18.05-.34-.02-.48-.07-.14-.61-1.47-.84-2.01-.22-.53-.44-.46-.61-.46h-.52c-.18 0-.48.07-.73.34-.25.27-.95.93-.95 2.27s.97 2.63 1.11 2.81c.14.18 1.91 2.92 4.63 4.09.65.28 1.15.45 1.55.57.65.21 1.24.18 1.71.11.52-.08 1.6-.65 1.83-1.29.23-.63.23-1.18.16-1.29-.07-.11-.25-.18-.52-.32Z"
      />
    </svg>
  );
}

export function HeroCall({
  children,
  phone = true,
  mark,
  ...press
}: Press & {
  children: ReactNode;
  /** With the handset: it calls. */
  phone?: boolean;
  /** Another mark in the handset's place. */
  mark?: ReactNode;
}) {
  return (
    <button type="button" className={styles.go} {...press}>
      {mark ??
        (phone ? (
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2Z" />
          </svg>
        ) : null)}
      <span>{children}</span>
    </button>
  );
}

export function HeroWhatsApp(press: Press) {
  return (
    <button type="button" className={styles.whatsapp} {...press}>
      <WhatsAppMark />
    </button>
  );
}
