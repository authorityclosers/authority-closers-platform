"use client";

/**
 * Moving between reports on a computer: the way back to the list this call
 * was opened from, and the call before and after it in that list's own order.
 * A slim row above the report's name, and two tiles after its last line, where
 * a person who finished reading goes on to the next call. A phone has its own
 * way back in its bar and shows neither.
 */
import { ArrowLeft, ChevronLeft, ChevronRight, Phone } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from "react";

import { CALLS_PATH, callIdFromPath, callPath } from "../analysis-routes";
import { CALLS_PAGE_NAME } from "../calls-page-name";
import { useDisplayDates } from "../display-clock";
import { useDesk } from "../ui/desk";
import { avatarTone, initials } from "./face";
import {
  leaveForList,
  placeInList,
  rememberReturn,
  returnAddress,
} from "./list-address";
import type { ReportRow } from "./report-filter";
import {
  readReports,
  shelveReports,
  shelvedReports,
  watchShelves,
} from "./report-rows";
import { useIdentity } from "./use-identity";
import { herePath, plainPath } from "../plain-path";
import styles from "./report-pager.module.css";

/** A report opened from outside the list reads the list once it has settled. */
const QUIET_MS = 1_500;
/** Pages read to find the call; one that isn't in them has no place to show. */
const FIND_PAGES = 3;

const nameOf = (row: ReportRow) => row.prospect ?? row.topic;

export function useCallPlace(id: string) {
  const { context, identity } = useIdentity();
  const shelf = useSyncExternalStore(
    watchShelves,
    () => (identity ? shelvedReports(identity) : null),
    () => null,
  );
  // The list is remembered as the report opens; it does not change after.
  const [address] = useState(() => returnAddress(id));
  const place = useMemo(() => {
    if (!shelf) return null;
    return (
      placeInList(shelf.rows, id, address) ??
      placeInList(shelf.rows, id, CALLS_PATH)
    );
  }, [address, id, shelf]);
  return { address, context, identity, place, shelf };
}

/** Whether the page before this one is the list: Back is one step then. */
function listIsBehind(): boolean {
  const { navigation } = window as Window & {
    navigation?: {
      currentEntry?: { index: number } | null;
      entries?: () => { url?: string | null }[];
    };
  };
  const index = navigation?.currentEntry?.index ?? 0;
  const before = index > 0 ? navigation?.entries?.()[index - 1]?.url : null;
  if (!before) return false;
  try {
    const url = new URL(before);
    return (
      url.origin === window.location.origin &&
      plainPath(url.pathname) === CALLS_PATH
    );
  } catch {
    return false;
  }
}

const plainClick = (event: MouseEvent) =>
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey;

/** The row above the report's name: Calls, then where this call stands. */
export function ReportPager() {
  return useDesk() ? <OpenedCall Part={PagerRow} /> : null;
}

/** After the report's last line: the call before this one, and the next. */
export function ReportNeighbours() {
  return useDesk() ? <OpenedCall Part={NeighbourTiles} /> : null;
}

/** Only a saved call's own page has a list around it. */
function OpenedCall({ Part }: { Part: (props: { id: string }) => ReactNode }) {
  const id = callIdFromPath(usePathname() ?? "");
  return id ? <Part key={id} id={id} /> : null;
}

/** A report opened from elsewhere reads the list around it, once it is quiet. */
function useListAround(
  id: string,
  { context, identity, place, shelf }: ReturnType<typeof useCallPlace>,
) {
  const { timeZone } = useDisplayDates();
  const viewerId = context?.personId ?? null;
  // The last call read so far may have more after it.
  const reading =
    place === null || (place.next === null && shelf?.complete === false);
  useEffect(() => {
    if (!identity || !reading) return;
    const controller = new AbortController();
    let pages = 0;
    const timer = window.setTimeout(() => {
      readReports(
        { timeZone },
        viewerId,
        controller.signal,
        (rows, complete) => {
          if (controller.signal.aborted) return;
          pages += 1;
          if (pages >= FIND_PAGES && !rows.some((row) => row.id === id))
            controller.abort();
          const known = shelvedReports(identity);
          // A partial read never hides rows the shelf already holds.
          if (complete || !known || rows.length >= known.rows.length)
            shelveReports(identity, { rows, complete });
        },
      ).catch(() => undefined);
    }, QUIET_MS);
    // Once the call and its neighbours are known the read stops.
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [id, identity, reading, timeZone, viewerId]);
}

function PagerRow({ id }: { id: string }) {
  const found = useCallPlace(id);
  const { address, place, shelf } = found;
  useListAround(id, found);
  // The browser's own Back leads to the same place in the list.
  useEffect(() => {
    const back = () => {
      if (herePath() === CALLS_PATH) leaveForList(id);
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, [id]);
  return (
    <nav className={styles.row} aria-label="This call in the list">
      <Link
        data-sx-feature="report_desk_back_to_calls"
        className={styles.back}
        href={address}
        onClick={(event) => {
          if (!plainClick(event)) return;
          leaveForList(id);
          if (!listIsBehind()) return;
          event.preventDefault();
          window.history.back();
        }}
      >
        <ArrowLeft size={16} aria-hidden="true" />
        {CALLS_PAGE_NAME}
      </Link>
      {place && place.total > 1 ? (
        <div className={styles.steps}>
          <span className={styles.count}>
            {place.at} of {place.total}
            {shelf?.complete ? "" : "+"}
          </span>
          <Step way="previous" row={place.previous} address={address} />
          <Step way="next" row={place.next} address={address} />
        </div>
      ) : null}
    </nav>
  );
}

const WAY = {
  previous: { word: "Previous call", Icon: ChevronLeft },
  next: { word: "Next call", Icon: ChevronRight },
} as const;

/** One step along the list. It takes this report's place in the history, so
 *  Back still leads to the list after any number of calls. */
function Step({
  way,
  row,
  address,
}: {
  way: keyof typeof WAY;
  row: ReportRow | null;
  address: string;
}) {
  const { word, Icon } = WAY[way];
  if (!row)
    return (
      <span className={styles.step} data-off="" aria-hidden="true">
        <Icon size={18} />
      </span>
    );
  return (
    <Link
      data-sx-feature={
        way === "next" ? "report_next_call" : "report_previous_call"
      }
      className={styles.step}
      href={callPath(row.id)}
      replace
      aria-label={`${word}: ${nameOf(row)}`}
      title={`${word}: ${nameOf(row)}`}
      onClick={() => rememberReturn(address, row.id)}
    >
      <Icon size={18} aria-hidden="true" />
    </Link>
  );
}

function NeighbourTiles({ id }: { id: string }) {
  const { address, place } = useCallPlace(id);
  if (!place?.previous && !place?.next) return null;
  return (
    <nav className={styles.beside} aria-label="More calls">
      <Tile way="previous" row={place.previous} address={address} />
      <Tile way="next" row={place.next} address={address} />
    </nav>
  );
}

function Tile({
  way,
  row,
  address,
}: {
  way: keyof typeof WAY;
  row: ReportRow | null;
  address: string;
}) {
  if (!row) return null;
  const { word, Icon } = WAY[way];
  const letters = initials(row.prospect);
  return (
    <Link
      data-sx-feature={
        way === "next" ? "report_end_next_call" : "report_end_previous_call"
      }
      className={styles.tile}
      data-way={way}
      href={callPath(row.id)}
      replace
      onClick={() => rememberReturn(address, row.id)}
    >
      <Icon className={styles.tileArrow} size={18} aria-hidden="true" />
      <span
        className={styles.face}
        data-tone={letters ? avatarTone(nameOf(row)) : "muted"}
        aria-hidden="true"
      >
        {letters ?? <Phone size={16} />}
      </span>
      <span className={styles.tileWords}>
        <small>{word}</small>
        <b>{nameOf(row)}</b>
      </span>
    </Link>
  );
}
