"use client";

/**
 * The calls beside an open call on a computer (26 Dec 2026): the list it came
 * from, as it was filtered there, stands in the side panel, so the next call is
 * one click or J and Enter away and the list never has to be found again. The
 * report itself is not touched: the panel is as wide as it was. A call's story
 * covers the whole window, so nothing stands beside that.
 */

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";

import { CALLS_PATH, callPath } from "../analysis-routes";
import { CALLS_PAGE_NAME } from "../calls-page-name";
import { useDisplayDates } from "../display-clock";
import { useRowKeys } from "../ui/row-keys";
import { clockWords, OUTCOME_WORD } from "./call-words";
import styles from "./calls-beside.module.css";
import { avatarTone, initials } from "./face";
import { callsAt, leaveForList, rememberReturn } from "./list-address";
import type { ReportRow } from "./report-filter";
import { useCallPlace } from "./report-pager";

/** Rows on each side of the open call: enough to go on, light to draw. */
const AROUND = 40;

type BesideProps = {
  id: string;
  /** The panel's own pages, for a call no list holds and while none is read. */
  pages?: ReactNode;
};

export function CallsBeside(props: BesideProps) {
  return <Beside key={props.id} {...props} />;
}

function Beside({ id, pages = null }: BesideProps) {
  const { address, place, shelf } = useCallPlace(id);
  const dates = useDisplayDates();
  // Where the list it was opened from does not hold it, all calls do.
  const from = useMemo(() => {
    const rows = shelf?.rows ?? [];
    const asked = callsAt(rows, id, address);
    return asked.some((row) => row.id === id)
      ? { rows: asked, address }
      : { rows: callsAt(rows, id, CALLS_PATH), address: CALLS_PATH };
  }, [address, id, shelf]);
  const at = from.rows.findIndex((row) => row.id === id);
  const shown = place
    ? from.rows.slice(Math.max(0, at - AROUND), at + AROUND + 1)
    : [];
  const list = useRef<HTMLUListElement>(null);
  useRowKeys(
    list,
    {
      open: (row) =>
        list.current
          ?.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(row)}"]`)
          ?.click(),
    },
    true,
    true,
  );
  useKeepInSight(list, id, shown.length > 0);
  if (!shown.length) return pages;
  return (
    <nav className={styles.beside} aria-label="Calls in this list">
      <Link
        data-sx-feature="calls_beside_back"
        className={styles.back}
        href={address}
        onClick={() => leaveForList(id)}
      >
        <ArrowLeft size={16} aria-hidden="true" />
        {CALLS_PAGE_NAME}
      </Link>
      <ul ref={list} className={styles.list}>
        {shown.map((row) => (
          <Row
            key={row.id}
            row={row}
            href={callPath(row.id)}
            here={row.id === id}
            when={clockWords(row, dates)}
            onOpen={() => rememberReturn(from.address, row.id)}
          />
        ))}
      </ul>
    </nav>
  );
}

function Row({
  row,
  href,
  here,
  when,
  onOpen,
}: {
  row: ReportRow;
  href: string;
  here: boolean;
  when: string;
  onOpen: () => void;
}) {
  const name = row.prospect ?? row.topic;
  const outcome = row.outcome ? OUTCOME_WORD[row.outcome] : undefined;
  return (
    <li>
      <Link
        data-sx-feature="calls_beside_open"
        data-row-key={row.id}
        className={styles.row}
        href={href}
        // One entry for all of them: Back still leads to the list.
        replace
        prefetch={false}
        aria-current={here ? "true" : undefined}
        onClick={onOpen}
      >
        <span
          className={styles.face}
          data-tone={row.prospect ? avatarTone(name) : "muted"}
          aria-hidden="true"
        >
          {initials(name)}
        </span>
        <span className={styles.words}>
          <strong>{name}</strong>
          <small>
            {outcome ? (
              <span data-tone={outcome.tone}>{outcome.word}</span>
            ) : (
              when
            )}
          </small>
        </span>
      </Link>
    </li>
  );
}

/** The open call's row stands in sight, however long the list is. */
function useKeepInSight(
  list: RefObject<HTMLElement | null>,
  id: string,
  drawn: boolean,
) {
  useEffect(() => {
    if (!drawn) return;
    list.current
      ?.querySelector('[aria-current="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [drawn, id, list]);
}
