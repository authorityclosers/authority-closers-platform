"use client";

import {
  AudioLines,
  ChevronRight,
  Clock3,
  FileText,
  TriangleAlert,
} from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import { storyHref, type LibrarySubmission } from "../acquisition-client";
import { unnamedCallName } from "../call-label";
import { ownerLabel } from "../call-ownership";
import {
  callDate,
  callTone,
  submissionState,
  type CallTone,
} from "../call-status";
import { formatClock } from "../lightbox/time";
import { VoiceMark } from "../voice-stage/voice-mark";
import { SlideText } from "../report-library/call-parts";
import styles from "./recent-calls.module.css";

/** Row height and gap in px; the stylesheet reads them from --row and --gap. */
const ROW = 44;
const GAP = 0;

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (
    parts.length > 1 ? parts[0][0] + parts[1][0] : name.slice(0, 2)
  ).toUpperCase();
}

function callLength(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return formatClock(seconds * 1000).replace(/^0(?=\d:)/, "");
}

/** What a call's state looks like: a report, a warning, a wait; while its
 *  report is being made, the call's own voice. */
const MARK: Record<Exclude<CallTone, "active">, typeof FileText> = {
  ready: FileText,
  attention: TriangleAlert,
  idle: Clock3,
};

function StateMark({ tone }: { tone: CallTone }) {
  if (tone === "active") return <VoiceMark className={styles.voice} />;
  const Mark = MARK[tone];
  return <Mark size={14} strokeWidth={2} aria-hidden="true" />;
}

/**
 * The dashboard's latest calls as one clean list. It shows only the rows that
 * fit the space left on screen, so the dashboard never scrolls; the rest are
 * one click away in View all calls.
 */
export function RecentCallsList({
  calls,
  onHiddenChange,
  viewerId = null,
  onOpen,
}: {
  calls: LibrarySubmission[];
  /** How many calls did not fit, for the card header. */
  onHiddenChange?: (count: number) => void;
  /** The signed-in person, so their own calls read "You". */
  viewerId?: string | null;
  /** Opens a call in place (New analysis) instead of following its link. */
  onOpen?: (call: LibrarySubmission) => void;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  const [fit, setFit] = useState<number | null>(null);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const height = list.clientHeight;
      setFit(
        height > 0
          ? Math.max(1, Math.floor((height + GAP) / (ROW + GAP)))
          : null,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  const shown = fit === null ? calls : calls.slice(0, fit);
  // Owners and admins see the team's calls: then every row says whose.
  const owners = calls.some((call) => call.owner);
  const hidden = calls.length - shown.length;
  useEffect(() => {
    onHiddenChange?.(hidden);
  }, [hidden, onHiddenChange]);

  return (
    <div className={styles.root}>
      <ul
        ref={listRef}
        className={styles.list}
        data-owners={owners ? "" : undefined}
        aria-label="Recent calls"
        style={{ "--row": `${ROW}px`, "--gap": `${GAP}px` } as CSSProperties}
      >
        {shown.map((call, index) => {
          const name = call.label?.displayName ?? null;
          const clock = callLength(call.durationSeconds);
          const owner = owners
            ? call.owner
              ? ownerLabel(call.owner, viewerId)
              : "You"
            : null;
          return (
            <li
              key={call.id}
              className={styles.item}
              style={{ "--i": index } as CSSProperties}
            >
              <Link
                data-sx-feature="home_recent_calls_link_open"
                href={storyHref(call.id)}
                className={styles.row}
                data-tone={callTone(call)}
                onClick={
                  onOpen
                    ? (event) => {
                        // A new tab or window still follows the link.
                        if (
                          event.button !== 0 ||
                          event.metaKey ||
                          event.ctrlKey ||
                          event.shiftKey ||
                          event.altKey
                        )
                          return;
                        event.preventDefault();
                        onOpen(call);
                      }
                    : undefined
                }
              >
                <span className={styles.icon} aria-hidden="true">
                  <AudioLines size={15} />
                </span>
                <span
                  className={styles.name}
                  data-untitled={name ? undefined : ""}
                  title={name ?? undefined}
                >
                  <SlideText>
                    {name ?? unnamedCallName(call.createdAt)}
                  </SlideText>
                </span>
                {owner ? (
                  <span
                    className={styles.owner}
                    data-mine={owner === "You" ? "" : undefined}
                    title={owner}
                  >
                    <i aria-hidden="true">
                      {owner === "You" ? "Y" : initials(owner)}
                    </i>
                    <span>{owner}</span>
                  </span>
                ) : null}
                <span className={styles.date}>{callDate(call.createdAt)}</span>
                <span
                  className={styles.length}
                  title={clock ? `${clock} long` : "Length unknown"}
                >
                  {clock ?? "—"}
                </span>
                <span className={styles.status} data-tone={callTone(call)}>
                  <StateMark tone={callTone(call)} />
                  {submissionState(call)}
                </span>
                <ChevronRight
                  className={styles.chevron}
                  size={16}
                  aria-hidden="true"
                />
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Recent calls while the list loads: the list's five rows, final shape. */
export function RecentCallsSkeleton({ rows = 5 }: { rows?: number } = {}) {
  return (
    <div
      className={styles.root}
      role="status"
      aria-busy="true"
      aria-label="Loading recent calls"
    >
      <ul className={styles.list} aria-hidden="true">
        {[46, 30, 58, 38, 52].slice(0, rows).map((width, index) => (
          <li
            key={width}
            className={styles.skeletonRow}
            style={{ "--i": index, "--w": `${width}%` } as CSSProperties}
          >
            <i />
            <span />
            <em />
          </li>
        ))}
      </ul>
    </div>
  );
}
