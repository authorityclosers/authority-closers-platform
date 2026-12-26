/**
 * A call in the list on a computer: one line that says who it was with, what
 * happened, how it ended and whose call it was, so a person can pick the one
 * to read without opening each. The whole row opens the report. A phone keeps
 * its own row (report-library.tsx).
 */
import { Bookmark, ChevronRight, FileText, Phone } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef } from "react";

import { storyPath } from "../analysis-routes";
import type { DisplayDates } from "../display-dates";
import { Picker } from "../ui/picker";
import { VoiceMark } from "../voice-stage/voice-mark";
import {
  clockWords,
  firstSentence,
  lengthWords,
  OUTCOME_WORD,
  statusWord,
  verdictLine,
} from "./call-words";
import { avatarTone, firstName, initials } from "./face";
import { takeLastRead } from "./list-address";
import {
  MY_CALLS,
  SAVED_LABEL,
  sellerOf,
  type ReportRow,
} from "./report-filter";
import styles from "./desk-calls.module.css";

/** Rows shown at first on a computer, and added by each Show more. */
export const DESK_ROWS = 40;

/** One person who made calls in this list. */
export type Seller = Readonly<{ key: string; name: string; calls: number }>;

/** Everyone with a call here: the viewer first, then by name. `counted` are
 *  the calls their numbers are of, when a view shows only some. */
export function sellersOf(
  rows: readonly ReportRow[],
  counted: readonly ReportRow[] = rows,
): Seller[] {
  const calls = new Map<string, number>();
  for (const row of counted) {
    const key = sellerOf(row);
    if (key) calls.set(key, (calls.get(key) ?? 0) + 1);
  }
  const found = new Map<string, Seller>();
  for (const row of rows) {
    const key = sellerOf(row);
    if (!key) continue;
    found.set(key, {
      key,
      name: row.owner ?? "You",
      calls: calls.get(key) ?? 0,
    });
  }
  return [...found.values()].sort((a, b) =>
    a.key === MY_CALLS
      ? -1
      : b.key === MY_CALLS
        ? 1
        : a.name.localeCompare(b.name),
  );
}

function Face({ name }: { name: string }) {
  return (
    <i
      className={styles.sellerFace}
      data-tone={avatarTone(name)}
      aria-hidden="true"
    >
      {initials(name)}
    </i>
  );
}

/** Whose calls: everyone's, or one person's. Drawn only for a team's list. */
export function SellerPicker({
  sellers,
  value,
  onChange,
}: {
  sellers: readonly Seller[];
  value: string | null;
  onChange: (seller: string | null) => void;
}) {
  if (sellers.length < 2 && !value) return null;
  return (
    <Picker
      title="Whose calls"
      ariaLabel="Whose calls"
      data-sx-feature="calls_seller_filter"
      className={styles.sellerPicker}
      mode="float"
      // Until this person's calls are read there is no name to show.
      placeholder="One seller"
      value={value}
      all={{
        label: "Everyone",
        count: sellers.reduce((sum, seller) => sum + seller.calls, 0),
      }}
      options={sellers.map((seller) => ({
        key: seller.key,
        label: seller.name,
        count: seller.calls,
        icon: <Face name={seller.name} />,
      }))}
      onChange={onChange}
    />
  );
}

/** What the row says happened: the Report's first sentence about the buyer,
 *  else the one thing to do next time. */
function happened(row: ReportRow): string | null {
  const text = verdictLine(row.summary) ?? row.nextFocus ?? null;
  return text ? firstSentence(text) : null;
}

export function DeskCallRow({
  row,
  dates,
  team,
  onOpen,
  onSave,
}: {
  row: ReportRow;
  dates: DisplayDates;
  /** The list holds several people's calls: each row says whose. */
  team: boolean;
  onOpen: (id: string) => void;
  onSave: (row: ReportRow) => void;
}) {
  const name = row.prospect ?? row.topic;
  const letters = initials(row.prospect);
  const heading = row.prospect ? `${row.prospect} · ${row.topic}` : row.topic;
  const outcome = row.outcome ? OUTCOME_WORD[row.outcome] : undefined;
  const status = statusWord(row);
  const reading = row.report?.state === "reading";
  const line = row.ready ? happened(row) : null;
  const seller = row.owner ?? "You";
  const box = useRef<HTMLElement>(null);
  // Back from its report: the list stands at this call, not at its top.
  useEffect(() => {
    if (!takeLastRead(row.id)) return;
    requestAnimationFrame(() =>
      box.current?.scrollIntoView?.({ block: "center" }),
    );
  }, [row.id]);
  return (
    <article
      ref={box}
      className={styles.row}
      data-report-card={row.id}
      data-source={row.source}
      data-saved={row.saved ? "" : undefined}
      data-team={team ? "" : undefined}
    >
      <span
        className={styles.face}
        data-tone={letters ? avatarTone(name) : "muted"}
        aria-hidden="true"
      >
        {letters ?? <Phone size={16} />}
      </span>
      <span className={styles.who}>
        <h3>
          <Link
            href={storyPath(row.id)}
            className={styles.open}
            aria-label={heading}
            onClick={() => onOpen(row.id)}
          >
            {name}
          </Link>
        </h3>
        <span className={styles.meta}>
          {lengthWords(row.durationSeconds)} · {clockWords(row, dates)}
        </span>
      </span>
      <span className={styles.what}>{line}</span>
      <span className={styles.end}>
        {row.ready ? (
          outcome ? (
            <span className={styles.word} data-tone={outcome.tone}>
              {outcome.word}
            </span>
          ) : null
        ) : (
          <span
            className={styles.word}
            data-tone={status.tone}
            data-report-status=""
            data-ready={row.report?.state}
          >
            {reading ? (
              <VoiceMark className={styles.beingMade} />
            ) : status.tone === "open" ? (
              <FileText size={14} aria-hidden="true" />
            ) : null}
            <span aria-hidden={status.label ? true : undefined}>
              {status.word}
            </span>
            {status.label ? (
              <span className={styles.srOnly}>{status.label}</span>
            ) : null}
          </span>
        )}
      </span>
      {team ? (
        <span className={styles.seller} title={seller}>
          <Face name={seller} />
          <span aria-hidden="true">{firstName(seller)}</span>
          <span className={styles.srOnly}>{seller}</span>
        </span>
      ) : null}
      <button
        type="button"
        className={styles.save}
        aria-pressed={row.saved}
        aria-label={
          row.saved ? `${SAVED_LABEL}: ${heading}` : `Save report: ${heading}`
        }
        title={row.saved ? SAVED_LABEL : "Save report"}
        onClick={() => onSave(row)}
      >
        <Bookmark size={18} aria-hidden="true" />
      </button>
      <ChevronRight className={styles.go} size={18} aria-hidden="true" />
    </article>
  );
}
