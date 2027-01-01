"use client";

/**
 * What to say when this lead names another company (Your market, 26 Dec 2026):
 * the owner's own words, given to the team on /reports/market. A company this
 * lead named on a call comes first, and the row says so. Nothing here where the
 * market is off or nothing was given. Its room is kept from the first frame, so
 * the page never moves under a thumb.
 */
import { ChevronDown, MessageCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { brainWho } from "../ask-dipak/brain-kept";
import { saysFor, type LeadSay } from "../market/market-client";
import { useWorkspaceAccess } from "../workspace-access";
import styles from "./say-this.module.css";

const KEY = "sx:say-this";
const OLD_MS = 6 * 3_600_000;
/** After the lead's own page, where nothing is known to stand here. */
const AFTER_MS = 2_500;
type Kept = Readonly<{ who: string; stood: boolean; at: number }>;
function read(who: string): Kept | null {
  try {
    const kept = JSON.parse(
      window.localStorage.getItem(KEY) ?? "null",
    ) as Partial<Kept> | null;
    return kept?.who === who &&
      typeof kept.stood === "boolean" &&
      typeof kept.at === "number"
      ? (kept as Kept)
      : null;
  } catch {
    return null;
  }
}
function keep(who: string, stood: boolean) {
  try {
    window.localStorage.setItem(
      KEY,
      JSON.stringify({ who, stood, at: Date.now() } satisfies Kept),
    );
  } catch {
    // Not kept: it is asked again with the next lead.
  }
}

function Cards({ lead, who }: { lead: string; who: string }) {
  const [says, setSays] = useState<readonly LeadSay[] | null>(null);
  const [kept] = useState(() => read(who));
  const room = kept?.stood === true;
  const [open, setOpen] = useState(false);
  const slab = useRef<HTMLElement>(null);
  // Opened low on the page, it comes up from behind the Call bar.
  useEffect(() => {
    if (!open) return;
    const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    slab.current?.scrollIntoView?.({
      block: "nearest",
      behavior: calm?.matches ? "auto" : "smooth",
    });
  }, [open]);
  const [at, setAt] = useState(0);
  useEffect(() => {
    // Off for most companies: they are asked now and then, not per lead.
    if (kept && !kept.stood && Date.now() - kept.at < OLD_MS) return;
    let gone = false;
    const timer = window.setTimeout(
      () => {
        saysFor(lead)
          .then((answer) => {
            const given = answer.enabled ? answer.says : [];
            // A supplier's page says nothing about the next lead's.
            if (!answer.enabled || answer.sells !== false)
              keep(who, given.length > 0);
            // No room was kept: it stands from the next lead on.
            if (!gone && room) setSays(given);
          })
          .catch(() => {
            // The lead's page never waits for this.
            if (!gone && room) setSays([]);
          });
      },
      room ? 0 : AFTER_MS,
    );
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [lead, who, kept, room]);
  if (says === null) return room ? <div className={styles.room} /> : null;
  if (!says.length) return null;
  const card = says[Math.min(at, says.length - 1)];
  // Shut, the row speaks of the first; open, of the one it shows.
  const others = says.filter((one) => one !== card);
  const words = card.named
    ? `They named ${card.who}`
    : open
      ? `If they name ${card.who}`
      : "If they name another company";
  return (
    <section
      ref={slab}
      className={styles.say}
      data-named={card.named ? "" : undefined}
      data-open={open ? "" : undefined}
    >
      <button
        type="button"
        className={styles.row}
        aria-expanded={open}
        data-sx-feature="lead_say_open"
        onClick={() => setOpen((was) => !was)}
      >
        <MessageCircle size={20} strokeWidth={2.1} aria-hidden="true" />
        <span>{words}</span>
        <ChevronDown size={20} strokeWidth={2.2} aria-hidden="true" />
      </button>
      {open ? (
        <div className={styles.open}>
          <blockquote key={card.id}>{card.say}</blockquote>
          {others.length ? (
            <div
              className={styles.who}
              role="group"
              aria-label="Another company"
            >
              <span aria-hidden="true">Or</span>
              {others.map((one) => (
                <button
                  key={one.id}
                  type="button"
                  data-sx-feature="lead_say_who"
                  onClick={() => setAt(says.indexOf(one))}
                >
                  {one.who}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export function SayThis({ lead }: { lead: string }) {
  const who = brainWho(useWorkspaceAccess()?.context);
  return who ? <Cards key={`${who}:${lead}`} lead={lead} who={who} /> : null;
}
