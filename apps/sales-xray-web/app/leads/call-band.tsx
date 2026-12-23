"use client";

/**
 * The screen's one Call in a band of its own, on Leads and on Home: apart from
 * Leads' work views (work-views.tsx), so Home opens without their code.
 */

import { PhoneCall } from "lucide-react";
import { useRef } from "react";

import lens from "../ui/call-lens/call-lens.module.css";
import { haptic } from "../ui/haptics";
import { shortNumber } from "../ui/short-number";
import { useSlide } from "../shell/use-slide";
import type { Side } from "./journey/stage-look";
import type { WorkView } from "./leads-client";
import styles from "./work-views.module.css";

/** Who the band opens, on one line: a name longer than its room slides to its
 *  end and back; with reduced motion it wraps. */
function BandWho({ who }: { who: string }) {
  const room = useRef<HTMLSpanElement>(null);
  const words = useRef<HTMLSpanElement>(null);
  useSlide(room, words, who);
  return (
    <span ref={room} className={styles.callBandWho}>
      <span ref={words}>{who}</span>
    </span>
  );
}

/**
 * Call Next Lead (Inbound) or Start Cold Calling as the screen's one Call
 * (Leads L1): Home's Call, its look and press, in a band docked above the tab
 * bar on a phone and at the list's foot on a computer, so it never covers a
 * row; the list ends above it.
 */
export function CallBand({
  side,
  view = "to_call",
  disabled,
  onStart,
  count = null,
  label = null,
  className,
  who = null,
}: {
  side: Side;
  /** Follow-ups says so: "Call Next Follow-up · 12" (spec §3). */
  view?: WorkView;
  disabled: boolean;
  onStart: () => void;
  /** How many the round would take: "Start Cold Calling · 900". */
  count?: number | null;
  /** Its own words in place of the list's: Home's "Call Asha" (the owner's
   *  pick, 13 Nov 2026: "Call band above tab bar"). */
  label?: string | null;
  /** The page's own class beside the band's (Home keeps it to phones). */
  className?: string;
  /** Who the tap opens, on a second line: "Rahul Joshi · New Lead" (Leads
   *  part 04). */
  who?: string | null;
}) {
  return (
    <div
      className={
        className ? `${styles.callBand} ${className}` : styles.callBand
      }
      data-call-band=""
    >
      <button
        type="button"
        className={`${lens.capsule} ${styles.callBandButton}`}
        disabled={disabled}
        onClick={() => {
          haptic("tap");
          onStart();
        }}
      >
        <PhoneCall
          className={lens.glyph}
          size={20}
          strokeWidth={2}
          aria-hidden="true"
        />
        <span className={styles.callBandWords}>
          <span>
            {label ??
              `${
                view === "follow_ups"
                  ? "Call Next Follow-up"
                  : side === "cold"
                    ? "Start Cold Calling"
                    : "Call Next Lead"
              }${count ? ` · ${shortNumber(count)}` : ""}`}
          </span>
          {who ? <BandWho key={who} who={who} /> : null}
        </span>
      </button>
    </div>
  );
}
