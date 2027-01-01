"use client";

import {
  AlertCircle,
  BellRing,
  Bug,
  CheckCircle2,
  ChevronRight,
  Copy,
  ExternalLink,
  Info,
  PhoneIncoming,
  RotateCw,
  Undo2,
  X,
} from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

import {
  installReportShortcut,
  openBugReport,
  useReporterAvailable,
} from "./bug-report/open";
import { installErrorRecorder, recordError } from "./bug-report/recent-errors";
import { keepEndInView } from "./end-hold";
import { SCREEN_SETTLED_EVENT } from "./shell/screen-transition";
import { useSlide } from "./shell/use-slide";
import {
  AlertHost,
  clearAlert,
  NORMAL_ALERT_MS,
  useNormalAlert,
  type AppAlert,
} from "./ui/alerts";
import { trackControlGesture } from "./telemetry-controls";
import { inNextFrame } from "./ui/on-resize";
import styles from "./notice-center.module.css";

/** "work" and "due" are work alerts (ui/alerts.tsx); "due" is within the hour;
    "lead" is a new enquiry (competitor teardown 12). */
export type NoticeTone = "error" | "info" | "success" | "work" | "due" | "lead";
export type Notice = Readonly<{
  id: string;
  tone: NoticeTone;
  title: string;
  message?: string;
  /** How long ago it happened, on a new lead's card ("5h ago"); "now" without. */
  when?: string;
  /** A request reference the AC team can trace; shown short, copied in full. */
  reference?: string;
  /** "retry" by default; "open" for a way to another app or site; "none". */
  action?: Readonly<{
    label: string;
    run: () => void;
    icon?: "retry" | "open" | "none";
    /** A page in the app to open with it. */
    href?: string;
  }>;
  /** Milliseconds before it leaves by itself; errors stay until dismissed. */
  timeout?: number;
  /** A worded dismiss beside the action ("Later"); it dismisses like the X. */
  dismissLabel?: string;
  /** Permanent dismissal: retain the card until the API acknowledges it. */
  onDismiss?: () => Promise<void>;
  /** Arrive as the one-line pill: its owner knows it was seen (a tap opens it). */
  folded?: boolean;
  /** The same as folded (the recording card's first name for it). */
  slim?: boolean;
  /** Its action stays in the one-line pill: "New enquiry · Asha · Meta",
      Call now (competitor teardown 12, 1 Nov 2026). */
  pillAction?: boolean;
  /** Error cards offer "Report" (the bug reporter); not on the reporter's own. */
  noReport?: boolean;
  /** One line in a phone page's dock, as new enquiries and work alerts are. */
  dock?: boolean;
}>;

/** At most two cards show (owner via the orchestrator, 31 Oct 2026); older ones
    wait under "+N more", up to this many. */
const SHOWN = 2;
const KEPT = 8;

/** A corner card may never cover content (owner via the orchestrator, 31 Oct
    2026): once seen, a card folds to a one-line pill, and a tap opens it. It
    folds after this long, or as soon as the person taps elsewhere or scrolls. */
const FOLD_MS = 8000;
const FOLD_AFTER_MS = 1200;
const SEEN_KEY = "sx.corner.seen";

// Cards seen this visit come back folded (Home to Leads and back), until the
// person closes them; a new title is new news and opens again.
const seenKey = (notice: Notice) => `${notice.id}\n${notice.title}`;
function readSeen(): string[] {
  try {
    const list: unknown = JSON.parse(
      window.sessionStorage.getItem(SEEN_KEY) ?? "[]",
    );
    return Array.isArray(list)
      ? list.filter((item) => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}
function writeSeen(list: string[]) {
  try {
    window.sessionStorage.setItem(SEEN_KEY, JSON.stringify(list.slice(-30)));
  } catch {
    // Without storage a card simply opens again next time.
  }
}
const wasSeen = (key: string) => readSeen().includes(key);
// Cards on screen now, folded or not: a card that moves (out of a sheet that
// closed) comes back as it was, without arriving again (phone personas ph2-36,
// 1 Nov 2026: the after-call Undo jumped and vanished).
const placed = new Map<string, boolean>();
function markSeen(key: string) {
  const list = readSeen();
  if (!list.includes(key)) writeSeen([...list, key]);
}
const forgetSeen = (key: string) =>
  writeSeen(readSeen().filter((item) => item !== key));

let notices: readonly Notice[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

/** Show a small card in the corner. A repeated id replaces the older card. */
export function notify(notice: Notice) {
  if (notice.tone === "error") {
    recordError({
      kind: "notice",
      message: [notice.title, notice.message].filter(Boolean).join(": "),
      reference: notice.reference,
    });
  }
  notices = [...notices.filter((item) => item.id !== notice.id), notice].slice(
    -KEPT,
  );
  emit();
}

export function dismissNotice(id: string) {
  notices = notices.filter((item) => item.id !== id);
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether a card with this id is up now: one setup card at a time (Redmi QA
 *  on production, 10 Nov 2026: "Finish setting up" over "Recording isn't set
 *  up" on Home). */
export function useNoticeShown(id: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => notices.some((item) => item.id === id),
    () => false,
  );
}

const EMPTY: readonly Notice[] = [];

// ----- one line of the app's own, where a new lead's card lands ------------------------------

let topLine: ReactNode = null;
const topLineListeners = new Set<() => void>();
function subscribeTopLine(listener: () => void) {
  topLineListeners.add(listener);
  return () => {
    topLineListeners.delete(listener);
  };
}
const topLineNow = () => topLine;
const noTopLine = () => null;

/** A slim line over the page, under its top bar, never in its flow: a chat that
 *  needs a person (chats/chat-line.tsx). A new lead's card goes before it. */
export function showTopLine(line: ReactNode) {
  if (topLine === line) return;
  topLine = line;
  topLineListeners.forEach((listener) => listener());
}

// ----- the dock --------------------------------------------------------------------------

/** New enquiries and work alerts; app problems keep the corner (owner, 31 Oct 2026). */
const DOCKED_TONES: ReadonlySet<NoticeTone> = new Set(["lead", "work", "due"]);
const DOCK_MEDIA = "(max-width: 759.98px)";
let dock: HTMLElement | null = null;
const dockListeners = new Set<() => void>();
function setDock(node: HTMLElement | null) {
  if (dock === node) return;
  dock = node;
  dockListeners.forEach((listener) => listener());
}
function subscribeDock(listener: () => void) {
  dockListeners.add(listener);
  return () => {
    dockListeners.delete(listener);
  };
}
const noDock = () => null;

// Where each line sits on the current dock, decided once, when it first shows:
// true, in the dock; false, in the corner, over the page.
let placedOn: HTMLElement | null = null;
const inDockHere = new Map<string, boolean>();
// Lines that left this dock without being used or closed (their owner set them
// aside while a sheet was up or someone typed): back, they take their place in
// it again, never the corner over the rows (tester report 203, production 1.58,
// 14 Nov 2026: after any sheet "Finish setting up" left the top of Leads for
// the bottom, over the first lead row's due time, above Call Next Lead).
const asideHere = new Set<string>();

/** Whether the page under the dock is drawn and in sight, so a line put in
 *  the dock now would push it down. A loading outline is about to go, so a
 *  line landing with the page's first draw still docks (Leads raises its lines
 *  with the answer that draws it, side-numbers.ts). */
function pageShownUnder(node: HTMLElement): boolean {
  if (typeof document.elementFromPoint !== "function") return false;
  // The page is still on its way: the shell draws its outline under the dock
  // (lightbox-shell.tsx), which goes as the page comes.
  if (node.parentElement?.querySelector(":scope > [data-standing-in]"))
    return false;
  const y = node.getBoundingClientRect().bottom + 8;
  if (y >= window.innerHeight) return false;
  const under = document.elementFromPoint(window.innerWidth / 2, y);
  if (!under || node.contains(under)) return false;
  return !under.closest('[aria-busy="true"], [data-standing-in]');
}

/**
 * The dock takes the lines waiting when it is drawn, and later ones while the
 * page under it isn't drawn yet. A line arriving over a drawn page, or under
 * an open sheet, sits in the corner over it instead of pushing it down (QA
 * robot 4b12c389, 3 Nov 2026: "… is your lead now" came 4 to 8 s into Leads
 * Analytics and dropped it 52 px). The next page's dock takes it from its
 * first frame. Read during render: the page as last drawn, before the line.
 */
function placeLines(
  node: HTMLElement | null,
  ids: readonly string[],
  covered: boolean,
  /** Floats over the page (NoticeCard floats): never pushes it, so it docks
   *  whenever no sheet covers the page. */
  floating: (id: string) => boolean = () => false,
) {
  if (node !== placedOn) {
    placedOn = node;
    inDockHere.clear();
    asideHere.clear();
    if (node) for (const id of ids) inDockHere.set(id, true);
    return;
  }
  if (!node) return;
  for (const id of ids)
    if (!inDockHere.has(id))
      inDockHere.set(
        id,
        asideHere.delete(id) ||
          (!covered && (floating(id) || !pageShownUnder(node))),
      );
}

/**
 * Where a page puts its new-lead and work notices on a phone: one line in the
 * page above its rows, never over them, their Call buttons or the tab bar
 * (competitor teardown 12; the orchestrator, 1 Nov 2026: "Varun Chauhan is
 * your lead now" covered the second row's Open on Follow-ups at 360 px).
 * Computers keep the corner, which has room beside the page.
 *
 * It takes its lines before the page is first drawn, so lines already waiting
 * are there from the first frame instead of arriving one frame later and
 * moving the page down (the test robot, 3c6e780e, 1 Nov 2026: on 3G New
 * analysis jumped 68 px as they came in).
 */
export function NoticeDock() {
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!node || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(DOCK_MEDIA);
    const place = () => setDock(media.matches ? node : null);
    place();
    media.addEventListener("change", place);
    return () => {
      media.removeEventListener("change", place);
      if (dock === node) setDock(null);
    };
  }, [node]);
  return <div ref={setNode} className={styles.dock} data-notice-dock="" />;
}

// ----- a page's own corner card --------------------------------------------------------------

let ownHost: HTMLElement | null = null;
const ownHostListeners = new Set<() => void>();
function setOwnHost(node: HTMLElement | null) {
  if (ownHost === node) return;
  ownHost = node;
  ownHostListeners.forEach((listener) => listener());
}
function subscribeOwnHost(listener: () => void) {
  ownHostListeners.add(listener);
  return () => {
    ownHostListeners.delete(listener);
  };
}
const noOwnHost = () => null;

/**
 * A page's own card in the corner stack, with the cards notify() raises, for a
 * card with more than one action (New analysis's "That didn't go through").
 * The first-call guide rises above the stack, the page keeps room for it and
 * it sits above Report a problem, so they all keep clear of this card too
 * (the test robot, a5ceb915, 60244251 and 7ead7db2, 1 Nov 2026: the card
 * floated on its own, under the guide's Skip guide and Next and over Report a
 * problem). Without a notice centre (a test) it stays where it is.
 */
export function InCorner({ children }: { children: ReactNode }) {
  const node = useSyncExternalStore(subscribeOwnHost, () => ownHost, noOwnHost);
  return node ? createPortal(children, node) : children;
}

const ICON = {
  error: AlertCircle,
  info: Info,
  success: CheckCircle2,
  work: BellRing,
  due: BellRing,
  lead: PhoneIncoming,
};

/** A work alert (ui/alerts.tsx) as a corner card: one notification system,
    so it gets the page's room and the fold like every card (owner via the
    orchestrator, 31 Oct 2026: no banner over the top of the page). */
function fromAlert(alert: AppAlert): Notice {
  const action = alert.action;
  return {
    id: `alert:${alert.id}`,
    tone: alert.emphasis === "urgent" ? "due" : "work",
    title: alert.title,
    message: alert.message,
    when: alert.when,
    action: action
      ? {
          label: action.label,
          run: () => action.run?.(),
          href: action.href,
          icon: "none",
        }
      : undefined,
    timeout: alert.timeout ?? NORMAL_ALERT_MS,
    noReport: true,
  };
}

/** Under the pointer or holding keyboard focus: a card waits for it. */
function inUse(node: HTMLElement | null): boolean {
  if (!node) return false;
  try {
    if (node.matches(":hover")) return true;
  } catch {
    // A browser without :hover in matches: focus alone decides.
  }
  return node.contains(document.activeElement);
}

/** How far a card goes under the finger before it leaves, in px. */
const AWAY_PX = 72;

/** A card or its pill leaves with a swipe to either side, as a phone's own
 *  notifications do; short of that it comes back. */
function useSwipeAway(card: RefObject<HTMLElement | null>, away: () => void) {
  const from = useRef<{ id: number; x: number; y: number } | null>(null);
  const by = useRef(0);
  const show = (x: number, held: boolean) => {
    const node = card.current;
    if (!node) return;
    node.toggleAttribute("data-dragged", held);
    node.style.setProperty("--drag", `${x}px`);
    node.style.setProperty("--drag-fade", String(1 - Math.abs(x) / 320));
  };
  const end = (event: ReactPointerEvent) => {
    if (from.current?.id !== event.pointerId) return;
    from.current = null;
    if (Math.abs(by.current) < AWAY_PX || event.type === "pointercancel") {
      show(0, false);
      return;
    }
    trackControlGesture("shell_notice_card_dismiss", { kind: "close" });
    show(Math.sign(by.current) * 420, false);
    window.setTimeout(away, 180);
  };
  return {
    onPointerDown: (event: ReactPointerEvent) => {
      if (event.button !== 0) return;
      from.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
      };
      by.current = 0;
    },
    onPointerMove: (event: ReactPointerEvent) => {
      if (from.current?.id !== event.pointerId) return;
      const x = event.clientX - from.current.x;
      if (by.current === 0) {
        // The page scrolls under a finger that goes up or down.
        if (Math.abs(event.clientY - from.current.y) > 10) {
          from.current = null;
          return;
        }
        if (Math.abs(x) < 10) return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }
      by.current = x;
      show(x, true);
    },
    onPointerUp: end,
    onPointerCancel: end,
    // The tap that ends a swipe presses nothing under it.
    onClickCapture: (event: ReactMouseEvent) => {
      if (Math.abs(by.current) < 10) return;
      event.preventDefault();
      event.stopPropagation();
      by.current = 0;
    },
  };
}

function CardAction({
  action,
  onRun,
}: {
  action: NonNullable<Notice["action"]>;
  onRun: () => void;
}) {
  const icon =
    action.icon === "none" ? null : action.icon === "open" ? (
      <ExternalLink size={13} aria-hidden="true" />
    ) : action.label === "Undo" ? (
      <Undo2 size={15} aria-hidden="true" />
    ) : (
      <RotateCw size={13} aria-hidden="true" />
    );
  const run = () => {
    onRun();
    action.run();
  };
  return action.href ? (
    <Link
      data-sx-feature="shell_notice_center_run"
      className={styles.action}
      href={action.href}
      onClick={run}
    >
      {icon}
      {action.label}
    </Link>
  ) : (
    <button
      data-sx-feature="shell_notice_center_run"
      type="button"
      className={styles.action}
      onClick={run}
    >
      {icon}
      {action.label}
    </button>
  );
}

/** A new lead or work alert floating over a phone's top bar stays this long,
 *  then tucks into the bell (owner, live bench, 12 Dec 2026). */
const FLOAT_MS = 7000;
const TUCK_MS = 420;
/** When each floating line first showed, this visit: it floats FLOAT_MS in
 *  all, not again on every page it follows the seller to (Redmi QA, live
 *  bench in the Android app, 12 Dec 2026: "New lead" came back over every
 *  screen, its 7 s starting over each time). */
const floatedAt = new Map<string, number>();

/** The pill's one line. A lead's name longer than the room slides to its end
 *  and back, soon enough to be read before the pill goes. */
function PillText({ words }: { words: string }) {
  const room = useRef<HTMLSpanElement>(null);
  const line = useRef<HTMLSpanElement>(null);
  useSlide(room, line, words);
  return (
    <span ref={room} className={styles.pillText}>
      <span ref={line}>{words}</span>
    </span>
  );
}

function NoticeCard({
  notice,
  leave,
  docked = false,
  floats = false,
}: {
  notice: Notice;
  /** How the card goes away; by default it leaves the notice list. */
  leave?: () => void;
  /** In the page's dock: one line with its action, in the page's flow. */
  docked?: boolean;
  /** A new lead or work alert in the dock: over the top bar, out of the
   *  page's flow, so the rows never move down (owner, live bench, 12 Dec
   *  2026: "it pushes the list half a page down"); it tucks into the bell. */
  floats?: boolean;
}) {
  const reporter = useReporterAvailable();
  const report = notice.tone === "error" && !notice.noReport && reporter;
  const [copied, setCopied] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [dismissFailed, setDismissFailed] = useState(false);
  const [tucking, setTucking] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  // Under the page's own Back and Search too, as a new lead's card is.
  const landing = useLanding(card, floats);
  const floatStyle = landing.top
    ? ({
        "--float-top": `${Math.round(landing.top) + ISLAND_GAP}px`,
      } as CSSProperties)
    : undefined;
  const opened = useRef(false);
  const key = seenKey(notice);
  const overBar = useSyncExternalStore(subscribeOverBar, isOverBar, notOverBar);
  const arrivesFolded = () =>
    docked ||
    overBar ||
    onRowList() ||
    notice.folded === true ||
    notice.slim === true ||
    wasSeen(key);
  // Already on screen elsewhere (a sheet that closed): as it was, no arrival.
  const [again] = useState(() => placed.has(key));
  const [folded, setFolded] = useState(
    () => placed.get(key) ?? arrivesFolded(),
  );
  const [cardKey, setCardKey] = useState(key);
  if (cardKey !== key) {
    setCardKey(key);
    setFolded(arrivesFolded());
  }
  // Over a bar (a sheet's Save, a tab bar grown with large text) a card folds
  // to its pill at once. One opened from its pill stays open, above the bar,
  // until it folds again.
  const [held, setHeld] = useState(false);
  if (folded && held) setHeld(false);
  const [wasOver, setWasOver] = useState(overBar);
  if (wasOver !== overBar) {
    setWasOver(overBar);
    if (overBar && !docked && !held) setFolded(true);
  }
  useEffect(() => {
    placed.set(key, folded);
  }, [key, folded]);
  const Icon = ICON[notice.tone];
  const remove = useCallback(() => {
    placed.delete(key);
    // Used or closed from the dock: gone, not set aside (asideHere).
    if (docked) inDockHere.delete(notice.id);
    if (leave) leave();
    else dismissNotice(notice.id);
  }, [key, leave, notice.id, docked]);
  const dismiss = async () => {
    if (dismissing) return;
    setDismissing(true);
    setDismissFailed(false);
    try {
      await notice.onDismiss?.();
      forgetSeen(key);
      remove();
    } catch {
      setDismissFailed(true);
      setDismissing(false);
      setFolded(false);
    }
  };
  const swipe = useSwipeAway(card, () => void dismiss());
  useEffect(() => {
    const timeout =
      notice.timeout ?? (notice.tone === "error" ? undefined : 5000);
    // A line in the page's dock stays until it is used or closed: one that
    // went by itself lifted the whole page by its height (QA robot a4e9034c,
    // 1 Nov 2026: a layout shift of 0.1 on every Leads load at 390 px). In the
    // corner or a sheet the same line goes by itself like every card ("Yes,
    // let it fade", the owner on "<name> is your lead now", 8 Nov 2026); the
    // bell keeps it.
    // A floating line is over the top bar, not in the page: it goes by itself
    // without moving anything, tucking into the bell.
    if (!timeout || notice.onDismiss || (docked && !floats)) return;
    let timer = 0;
    // Never from under the pointer or keyboard focus; it tries again shortly.
    const go = () => {
      if (inUse(card.current)) {
        timer = window.setTimeout(go, 2000);
        return;
      }
      if (floats) {
        setTucking(true);
        timer = window.setTimeout(remove, TUCK_MS);
        return;
      }
      remove();
    };
    if (floats && !floatedAt.has(key)) floatedAt.set(key, Date.now());
    const left = floats
      ? Math.max(timeout, FLOAT_MS) - (Date.now() - (floatedAt.get(key) ?? 0))
      : timeout;
    timer = window.setTimeout(go, Math.max(0, left));
    return () => window.clearTimeout(timer);
  }, [notice, remove, docked, floats, key]);
  // The next tap or scroll elsewhere sends a floating line into the bell, as
  // it does a new lead's card: what is under it is free the moment someone
  // goes on working. A follow-up that is due has its seconds first.
  const waits = notice.tone === "due" ? FLOAT_MS : FOLD_AFTER_MS;
  const goesByItself = floats && !notice.onDismiss;
  useEffect(() => {
    if (!goesByItself || tucking) return;
    const away = (event: Event) => {
      if (event.target instanceof Node && card.current?.contains(event.target))
        return;
      setTucking(true);
      // Also when the tap opens a sheet, which takes this line off the page.
      window.setTimeout(remove, TUCK_MS);
    };
    const listen = window.setTimeout(() => {
      document.addEventListener("pointerdown", away, true);
      document.addEventListener("wheel", away, {
        capture: true,
        passive: true,
      });
    }, waits);
    return () => {
      window.clearTimeout(listen);
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("wheel", away, true);
    };
  }, [goesByItself, tucking, remove, waits]);
  useEffect(() => {
    if (folded) return;
    const node = card.current;
    // A pill opened by a tap keeps focus, so it stays open while it's read.
    if (opened.current) {
      opened.current = false;
      node?.focus({ preventScroll: true });
    }
    let timer = 0;
    const fold = (moved: boolean) => {
      // Not under the pointer or keyboard focus; it tries again shortly.
      if (!moved && inUse(node)) {
        timer = window.setTimeout(() => fold(false), 2000);
        return;
      }
      markSeen(key);
      setFolded(true);
    };
    const away = (event: Event) => {
      if (event.target instanceof Node && node?.contains(event.target)) return;
      fold(true);
    };
    timer = window.setTimeout(() => fold(false), FOLD_MS);
    const listen = window.setTimeout(() => {
      document.addEventListener("pointerdown", away, true);
      document.addEventListener("scroll", away, true);
    }, FOLD_AFTER_MS);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(listen);
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("scroll", away, true);
    };
  }, [folded, key]);
  if (folded)
    return (
      <div
        ref={card}
        className={styles.pill}
        data-tone={notice.tone}
        data-docked={docked || undefined}
        data-float={floats || undefined}
        data-glides={landing.glides || undefined}
        data-tucking={tucking || undefined}
        data-again={again || undefined}
        style={floatStyle}
        {...swipe}
      >
        <button
          data-sx-feature="shell_notice_center_open"
          type="button"
          className={styles.pillOpen}
          aria-expanded="false"
          onClick={() => {
            opened.current = true;
            setHeld(true);
            setFolded(false);
          }}
        >
          <Icon className={styles.icon} size={16} aria-hidden="true" />
          <PillText words={notice.title} />
        </button>
        {/* Its one tap stays, folded or not: what to do is half the news. */}
        {notice.action ? (
          <CardAction
            action={notice.action}
            onRun={() => {
              if (!notice.onDismiss) remove();
            }}
          />
        ) : null}
        <button
          data-sx-feature="shell_notice_center_dismiss"
          type="button"
          className={styles.close}
          aria-label="Dismiss"
          disabled={dismissing}
          onClick={() => void dismiss()}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>
    );
  return (
    <div
      ref={card}
      className={styles.card}
      data-tone={notice.tone}
      data-float={floats || undefined}
      data-glides={landing.glides || undefined}
      data-tucking={tucking || undefined}
      data-again={again || undefined}
      style={floatStyle}
      role={notice.tone === "error" ? "alert" : "status"}
      tabIndex={-1}
      {...swipe}
    >
      <Icon className={styles.icon} size={20} aria-hidden="true" />
      <div className={styles.body}>
        <p className={styles.title}>{notice.title}</p>
        {notice.message ? (
          <p className={styles.message}>{notice.message}</p>
        ) : null}
        {dismissFailed ? (
          <p role="alert">Could not dismiss. Try again.</p>
        ) : null}
      </div>
      <button
        data-sx-feature="shell_notice_center_dismiss"
        type="button"
        className={styles.close}
        aria-label="Dismiss"
        disabled={dismissing}
        onClick={() => void dismiss()}
      >
        <X size={15} aria-hidden="true" />
      </button>
      {notice.action || notice.dismissLabel || notice.reference || report ? (
        <div className={styles.actions}>
          {notice.action ? (
            <CardAction
              action={notice.action}
              onRun={() => {
                if (!notice.onDismiss) remove();
              }}
            />
          ) : null}
          {notice.dismissLabel ? (
            <button
              data-sx-feature="shell_notice_center_dismiss"
              type="button"
              className={styles.reference}
              disabled={dismissing}
              onClick={() => void dismiss()}
            >
              {notice.dismissLabel}
            </button>
          ) : null}
          {notice.reference ? (
            <button
              data-sx-feature="shell_notice_center_copied"
              type="button"
              className={styles.reference}
              title={`Copy reference ${notice.reference}`}
              onClick={() => {
                void navigator.clipboard
                  ?.writeText(notice.reference ?? "")
                  .then(() => setCopied(true))
                  .catch(() => {});
              }}
            >
              <Copy size={12} aria-hidden="true" />
              {copied ? "Copied" : `Ref ${notice.reference.slice(0, 8)}`}
            </button>
          ) : null}
          {report ? (
            <button
              data-sx-feature="shell_notice_center_report"
              type="button"
              className={styles.reference}
              onClick={() => {
                remove();
                openBugReport({
                  title: notice.title,
                  reference: notice.reference,
                });
              }}
            >
              <Bug size={12} aria-hidden="true" />
              Report
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The open modal dialog on top (a sheet), or none. */
function topModal(): HTMLDialogElement | null {
  const open = document.querySelectorAll<HTMLDialogElement>("dialog[open]");
  for (let index = open.length - 1; index >= 0; index -= 1) {
    try {
      if (open[index].matches(":modal")) return open[index];
    } catch {
      return null;
    }
  }
  return null;
}

// Whether the corner stack sits over a bar (NoticeCenter places it): its
// cards fold to pills there.
let overBar = false;
const barListeners = new Set<() => void>();
function setOverBar(next: boolean) {
  if (overBar === next) return;
  overBar = next;
  barListeners.forEach((listener) => listener());
}
function subscribeOverBar(listener: () => void) {
  barListeners.add(listener);
  return () => {
    barListeners.delete(listener);
  };
}
const isOverBar = () => overBar;

/** A list with row actions on screen (its Call band): a card arrives as its
 *  pill at once there, so it never sits over a row's Call or WhatsApp
 *  (orchestrator, Leads part 04, 15 Nov 2026; the 8 Nov sheet rule). */
const onRowList = () =>
  typeof document !== "undefined" &&
  document.querySelector("[data-call-band]") !== null;
const notOverBar = () => false;

/** Cards that can wait while a lead's after-call question is open: news,
 *  never a problem, a due follow-up or a work alert. */
const WAITS_FOR_ANSWER = new Set<NoticeTone>(["info", "lead", "success"]);

/**
 * A lead's "How did it go?" is open (data-after-call): the corner's news waits
 * until it is answered, as it waits under a sheet, and comes after it with its
 * full time (Home studio, 13 Nov 2026: "… is your lead now", lifted over Save &
 * Close, covered "Pick a time instead").
 */
function watchAsking(changed: () => void) {
  const watch = new MutationObserver(changed);
  watch.observe(document.body, {
    attributes: true,
    attributeFilter: ["data-after-call"],
    childList: true,
    subtree: true,
  });
  return () => watch.disconnect();
}
const askingNow = () => document.querySelector("[data-after-call]") !== null;
const notAsking = () => false;

/** The room kept between the corner stack and a bar under it. */
const BAR_GAP = 8;

/** The phone's floating + (shell/lightbox-shell.tsx): its own id, as the classic
 *  shell's markup stays as it is. */
const FLOATING_ADD = "shell_lightbox_add_a_lead_a";

/** The room between two cards in the stack. */
const CARD_GAP = 10;

/**
 * Each of the stack's cards keeps one place in the page's layout, the stack's
 * base line, and is lifted into its row by `translate`, the newest highest. A
 * card arriving, leaving, folding to a pill or growing then moves no other
 * card's layout box, so the stack makes no layout shift (QA robot 69792ae8,
 * Home at 363: 0.12 as "Couldn't load" came and went; the Home studio's
 * diagnosis, 8 Nov 2026). A card's first lift isn't animated; later ones
 * glide (notice-center.module.css, [data-placed]).
 */
function placeCards(stack: HTMLElement) {
  const items = Array.from(stack.children) as HTMLElement[];
  let rise = 0;
  for (let at = items.length - 1; at >= 0; at -= 1) {
    const item = items[at];
    const height = item.offsetHeight;
    if (height < 1) continue;
    item.style.setProperty("translate", `0 ${-(rise + height)}px`);
    if (!item.hasAttribute("data-placed"))
      requestAnimationFrame(() => item.setAttribute("data-placed", ""));
    rise += height + CARD_GAP;
  }
}

type Seen = Pick<DOMRect, "top" | "bottom" | "left" | "right" | "height">;

/**
 * The stack as it is seen: its own box, which holds still at its base line,
 * and its cards above it (placeCards).
 */
function stackBox(stack: HTMLElement): Seen {
  let { top, bottom, left, right } = stack.getBoundingClientRect();
  for (const item of Array.from(stack.children)) {
    const box = item.getBoundingClientRect();
    if (box.height < 1) continue;
    top = Math.min(top, box.top);
    bottom = Math.max(bottom, box.bottom);
    left = Math.min(left, box.left);
    right = Math.max(right, box.right);
  }
  return { top, bottom, left, right, height: bottom - top };
}

/** Has `observer` watch the stack and each card in it: a card that comes is
 *  added (it is reported once), one that left is dropped. */
function watchCards(
  observer: ResizeObserver,
  stack: HTMLElement,
  seen: Set<Element>,
  bars: Iterable<Element> = [],
) {
  const now = new Set<Element>([stack, ...Array.from(stack.children), ...bars]);
  for (const item of seen)
    if (!now.has(item)) {
      observer.unobserve(item);
      seen.delete(item);
    }
  for (const item of now)
    if (!seen.has(item)) {
      observer.observe(item);
      seen.add(item);
    }
}

/**
 * How high the corner stack must sit, from the window's bottom, so that no bar
 * is under it; 0 where it stands (it is measured there, unlifted). A bar is
 * the sheet's footer or a short bar held at the bottom, fixed or sticky with a
 * bottom: the tab bar, the lead's Save & Close row, a page's action bar.
 * A composer held by a flex layout opts in with data-notice-bar, even when
 * its CSS position is static. Content that scrolls keeps room for the stack.
 * `bar` says whether one of them folds the cards: the phone's floating + only
 * lifts them, or every card on a page with a + would arrive as its pill, its
 * words never seen or announced (18 Dec 2026).
 */
function liftOverBars(
  stack: HTMLElement,
  scope: HTMLElement,
): { lift: number; bar: boolean } {
  const none = { lift: 0, bar: false };
  if (typeof document.elementsFromPoint !== "function") return none;
  const home = stackBox(stack);
  if (home.height < 1) return none;
  const view = window.innerHeight;
  const seen = new Map<Element, HTMLElement | null>();
  // The bar the topmost thing at a point belongs to, if any.
  const barAt = (node: Element | undefined): HTMLElement | null => {
    if (!node || !scope.contains(node)) return null;
    const path: Element[] = [];
    let bar: HTMLElement | null = null;
    for (let at: Element | null = node; at && at !== scope; ) {
      const known = seen.get(at);
      if (known !== undefined) {
        bar = known;
        break;
      }
      path.push(at);
      // The first-call guide rises above the stack by design, never under
      // it, so it is no bar (Seller Home, robot 8c687b6a, 3 Nov 2026: at
      // 1440 the two lifted over each other in turn, 0.108 of a 0.13 shift).
      if (at.hasAttribute("data-guide-card")) break;
      if (at instanceof HTMLElement) {
        const style = getComputedStyle(at);
        const held =
          (style.position === "fixed" || style.position === "sticky") &&
          (style.bottom || "auto") !== "auto";
        if (
          at.hasAttribute("data-sheet-footer") ||
          at.hasAttribute("data-notice-bar") ||
          (held && at.getBoundingClientRect().height <= view * 0.4)
        ) {
          bar = at;
          break;
        }
      }
      at = at.parentElement;
    }
    for (const at of path) seen.set(at, bar);
    return bar;
  };
  let bottom = home.bottom;
  let lift = 0;
  let folds = false;
  // A chat composer can move with the page when focus scrolls it into view.
  // Keep the notice above it even after they no longer overlap; otherwise
  // focus and corner-room changes can send the stack back below the input.
  for (const bar of scope.querySelectorAll("[data-notice-bar]")) {
    const box = bar.getBoundingClientRect();
    if (
      box.height > 0 &&
      box.top > 0 &&
      box.top < view &&
      box.left < home.right &&
      home.left < box.right
    )
      lift = Math.max(lift, Math.ceil(view - box.top + BAR_GAP));
  }
  folds = lift > 0;
  bottom = Math.min(bottom, view - lift);
  // A bar above a bar (a Save row over a footer): a few rounds, never past
  // the top tenth of the window.
  for (
    let round = 0;
    round < 4 && bottom - home.height > view * 0.1;
    round += 1
  ) {
    let top = Infinity;
    for (let y = bottom - 4; y > bottom - home.height; y -= 16)
      for (const x of [
        home.left + 10,
        (home.left + home.right) / 2,
        home.right - 10,
      ]) {
        const hit = document
          .elementsFromPoint(x, y)
          .find((node) => !stack.contains(node));
        const bar = barAt(hit);
        if (!bar) continue;
        top = Math.min(top, bar.getBoundingClientRect().top);
        if (bar.dataset.sxFeature !== FLOATING_ADD) folds = true;
      }
    if (top >= bottom) break;
    lift = Math.ceil(view - top + BAR_GAP);
    bottom = view - lift;
  }
  return { lift, bar: folds };
}

/**
 * A phone's screen has no room to spare: a card floats over it and nothing
 * under it moves or grows (owner, 18 Dec 2026: "all such toasts break the
 * underlying UI"). Cards there fold to a pill on their own. The computer's
 * pages still keep room at their end.
 */
function floatsFree() {
  return window.innerWidth < 900;
}

/** The page's room for the stack (--sx-corner-h): its top to the window's
 *  bottom. On a phone only --sx-corner-top says where the stack reaches, for
 *  what floats above it and for where a focused control scrolls to. */
function keepCornerRoom(node: HTMLElement) {
  // Chat scrolls its transcript inside a fitted frame. Adding page-end room
  // there resizes the frame, which can scroll a focused input and move the
  // notice again. Its explicit composer avoidance already keeps input clear.
  const composer = document
    .querySelector("[data-notice-bar]")
    ?.getBoundingClientRect();
  if (
    composer &&
    composer.height > 0 &&
    composer.bottom > 0 &&
    composer.top < window.innerHeight
  ) {
    setCornerRoom(0);
    setCornerTop(0);
    return;
  }
  const box = stackBox(node);
  const top = box.height < 1 ? 0 : Math.ceil(window.innerHeight - box.top);
  setCornerTop(top);
  setCornerRoom(floatsFree() ? 0 : top);
}

function setCornerTop(top: number) {
  const style = document.documentElement.style;
  if (top > 0) style.setProperty("--sx-corner-top", `${top}px`);
  else style.removeProperty("--sx-corner-top");
}

/** Less room keeps what's on screen in place (end-hold.ts). */
function setCornerRoom(room: number) {
  const root = document.documentElement;
  const was = parseFloat(root.style.getPropertyValue("--sx-corner-h")) || 0;
  const set = () => {
    if (room > 0) root.style.setProperty("--sx-corner-h", `${room}px`);
    else root.style.removeProperty("--sx-corner-h");
  };
  if (room < was) keepEndInView(set);
  else set();
}

/**
 * While a sheet or dialog is open everything outside it is inert and under
 * it, so a card raised from inside it went unseen (orchestrator, 1 Nov 2026).
 * The stack follows the sheet on top.
 */
function useTopModal(): HTMLDialogElement | null {
  const [modal, setModal] = useState<HTMLDialogElement | null>(null);
  useEffect(() => {
    let timer = 0;
    const look = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setModal(topModal()), 0);
    };
    look();
    const observer = new MutationObserver(look);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["open"],
    });
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, []);
  return modal;
}

/**
 * The one place app-level problems appear: a small stack of cards in the
 * bottom corner (above the tab bar on phones). It also catches unexpected
 * script failures so they never surface as a developer panel.
 */
/** A line about a new lead, in any of its words. */
const NEW_LEAD = /^(new lead|new enquiry|\d+ new (leads|enquiries))\b/i;

/** A new-lead line in its parts: "New enquiry · Asha · Meta" or
 *  "New lead: Asha" → what it is, whose, and the rest. */
function leadParts(title: string): {
  what: string;
  name: string;
  rest: string | null;
} {
  const parts = title.includes(" · ")
    ? title.split(" · ")
    : title.includes(":")
      ? [
          title.slice(0, title.indexOf(":")),
          title.slice(title.indexOf(":") + 1),
        ]
      : ["New lead", title];
  return {
    what: parts[0].trim(),
    name: (parts[1] ?? "").trim() || parts[0].trim(),
    rest: parts.slice(2).join(" · ").trim() || null,
  };
}

/** Whose line it is: "New enquiry · Asha · Meta", "New lead: Asha" and "Asha
 *  is your lead now" are one lead. */
function leadNameOf(title: string): string | null {
  const own = /^(.+) is your lead now$/i.exec(title)?.[1];
  const name = own ?? (NEW_LEAD.test(title) ? leadParts(title).name : null);
  return !name || NO_NAME.test(name.trim())
    ? null
    : name.trim().toLocaleLowerCase();
}
/** What stands for a lead that came without a name: two of these in a row are
 *  two leads, so each has its own card. */
const NO_NAME =
  /^(someone|a lead|(unnamed|unknown|new) lead|no name|(new )?\S+ contact)$/i;
/** One lead, one card: Leads' own list and the bell can both bring the same
 *  lead; the one that comes second within this long waits in the bell. */
const SAME_LEAD_MS = 5 * 60_000;

// Someone types on a phone: the keyboard has half the screen, so a new lead
// waits for the box to be left (or in the bell) instead of covering the rest.
const TYPES =
  'textarea, [contenteditable="true"], input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="range"]):not([type="file"])';
const watchTyping = (listener: () => void) => {
  document.addEventListener("focusin", listener);
  document.addEventListener("focusout", listener);
  return () => {
    document.removeEventListener("focusin", listener);
    document.removeEventListener("focusout", listener);
  };
};
// The box first: asking the window's width lays the page out, on every tap that
// moves the focus.
const typingOnPhone = () =>
  Boolean(document.activeElement?.matches(TYPES)) && window.innerWidth < 900;
const notTyping = () => false;

/**
 * A new lead, on any page: a card that drops in at the top with a spring,
 * the lead's initials ringing, the action in reach, a thin bar running out
 * its seconds; then it shrinks into the bell, which rings as it catches it.
 * A swipe up sends it there at once (owner, 12 Dec 2026: "new leads should
 * get a top side popup with great animations and engaging instead of this
 * down toast"), and so does the next tap or scroll on the page: what is under
 * the card is free the moment someone goes on working.
 */
function LeadIsland({
  notice,
  leave,
  onShown,
}: {
  notice: Notice;
  /** How it goes; by default it leaves the notice list. */
  leave?: () => void;
  /** It is on screen: another line about the same lead needs no card. */
  onShown: (notice: Notice) => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  const key = seenKey(notice);
  const [tucking, setTucking] = useState(false);
  const [paused, setPaused] = useState(false);
  const start = useRef<number | null>(null);
  const [left] = useState(() => {
    const now = Date.now();
    if (!floatedAt.has(key)) floatedAt.set(key, now);
    return Math.max(0, FLOAT_MS - (now - (floatedAt.get(key) ?? now)));
  });
  const tuck = () => setTucking(true);
  // Its seconds run out, held while a finger or the pointer is on it: then
  // into the bell, which keeps it.
  const remaining = useRef(left);
  useEffect(() => {
    if (paused || tucking) return;
    const began = Date.now();
    const timer = window.setTimeout(() => setTucking(true), remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (Date.now() - began));
    };
  }, [paused, tucking]);
  // Its X is the notice's own (a new enquiry's Later), when it has one.
  const close = async () => {
    try {
      await notice.onDismiss?.();
    } catch {
      return;
    }
    forgetSeen(key);
    tuck();
  };
  useEffect(() => {
    if (!tucking) return;
    const timer = window.setTimeout(
      () => (leave ? leave() : dismissNotice(notice.id)),
      TUCK_MS,
    );
    return () => window.clearTimeout(timer);
  }, [tucking, notice.id, leave]);
  useEffect(() => onShown(notice), [notice, onShown]);
  useEffect(() => {
    if (tucking) return;
    const away = (event: Event) => {
      if (event.target instanceof Node && card.current?.contains(event.target))
        return;
      setTucking(true);
    };
    // The person's own hand: a finger that scrolls lands first, a mouse turns
    // its wheel. A list the app moves by itself never sends the card away.
    const listen = window.setTimeout(() => {
      document.addEventListener("pointerdown", away, true);
      document.addEventListener("wheel", away, {
        capture: true,
        passive: true,
      });
    }, FOLD_AFTER_MS);
    return () => {
      window.clearTimeout(listen);
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("wheel", away, true);
    };
  }, [tucking]);
  const { what, name, rest } = leadParts(notice.title);
  const opens =
    notice.action && !notice.action.href && /^open\b/i.test(notice.action.label)
      ? notice.action
      : null;
  const initials =
    name
      .split(/\s+/)
      .filter((part) => /^\p{L}/u.test(part))
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join("") || "•";
  return (
    <div
      ref={card}
      className={styles.island}
      data-lead-island=""
      aria-label={notice.title}
      data-tucking={tucking || undefined}
      data-paused={paused || undefined}
      role="status"
      style={{ "--island-left": `${left}ms` } as CSSProperties}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onPointerDown={(event) => {
        start.current = event.clientY;
      }}
      onPointerUp={(event) => {
        if (start.current !== null && event.clientY - start.current < -24) {
          trackControlGesture("shell_notice_island_dismiss", { kind: "close" });
          tuck();
        }
        start.current = null;
      }}
    >
      <span className={styles.islandAvatar} aria-hidden="true">
        {/* The seven seconds run out as a thin ring round the initials
            (owner, 12 Dec 2026: no loading bar under the card). */}
        <svg className={styles.islandTimer} viewBox="0 0 52 52">
          <circle className={styles.islandTrack} cx={26} cy={26} r={24} />
          <circle
            className={styles.islandRun}
            cx={26}
            cy={26}
            r={24}
            pathLength={100}
          />
        </svg>
        {initials}
      </span>
      <span className={styles.islandText}>
        <span className={styles.islandEyebrow}>
          {what}
          <span className={styles.islandWhen}>{notice.when ?? "now"}</span>
        </span>
        <strong className={styles.islandName}>{name}</strong>
        {rest || notice.message ? (
          <span className={styles.islandLine}>
            {[rest, notice.message].filter(Boolean).join(" · ")}
          </span>
        ) : null}
      </span>
      {/* On a phone a line that only opens the lead opens at a tap anywhere on
          it, as the phone's own notifications do: the name keeps the room a
          button took. A call keeps its button, so nobody rings by accident. */}
      {opens ? (
        <button
          data-sx-feature="shell_notice_center_run"
          type="button"
          className={styles.islandWhole}
          aria-label={opens.label}
          onClick={() => {
            tuck();
            opens.run();
          }}
        />
      ) : null}
      {notice.action ? (
        <span
          className={styles.islandAction}
          data-opens={opens ? "" : undefined}
        >
          <CardAction action={notice.action} onRun={tuck} />
        </span>
      ) : null}
      {opens ? (
        <ChevronRight
          className={styles.islandGo}
          size={20}
          aria-hidden="true"
        />
      ) : null}
      {notice.dismissLabel ? (
        <button
          data-sx-feature="shell_notice_center_close"
          type="button"
          className={styles.islandLater}
          onClick={() => void close()}
        >
          {notice.dismissLabel}
        </button>
      ) : (
        <button
          data-sx-feature="shell_notice_center_dismiss"
          type="button"
          className={styles.islandClose}
          aria-label="Dismiss"
          onClick={() => void close()}
        >
          <X size={15} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function NoticeCenter() {
  const list = useSyncExternalStore(
    subscribe,
    () => notices,
    () => EMPTY,
  );
  const asking = useSyncExternalStore(watchAsking, askingNow, notAsking);
  const [expanded, setExpanded] = useState(false);
  const [stack, setStack] = useState<HTMLDivElement | null>(null);
  // The stack's place for a page's own card (InCorner).
  const [own, setOwn] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    setOwnHost(own);
    return () => {
      if (ownHost === own) setOwnHost(null);
    };
  }, [own]);
  // How high the stack sits over a bar, for its glide down from a sheet.
  const lifted = useRef(0);
  const sheet = useTopModal();
  const pageDock = useSyncExternalStore(subscribeDock, () => dock, noDock);
  // A sheet on top takes every card; otherwise a phone page's dock takes the
  // new enquiries and work alerts, and the corner keeps the rest.
  const docking = sheet ? null : pageDock;
  const work = useNormalAlert();
  const typing = useSyncExternalStore(watchTyping, typingOnPhone, notTyping);
  const line = useSyncExternalStore(subscribeTopLine, topLineNow, noTopLine);
  const [said, setSaid] = useState<{ lead: string; id: string } | null>(null);
  const onShown = useCallback((notice: Notice) => {
    const lead = leadNameOf(notice.title);
    if (lead) setSaid({ lead, id: notice.id });
  }, []);
  useEffect(() => {
    if (!said) return;
    const timer = window.setTimeout(() => setSaid(null), SAME_LEAD_MS);
    return () => window.clearTimeout(timer);
  }, [said]);
  const repeats = (item: Notice) =>
    said !== null &&
    item.id !== said.id &&
    leadNameOf(item.title) === said.lead;
  const workLine = useMemo(() => (work ? fromAlert(work) : null), [work]);
  // The open list of notices already names every new lead: no card over it.
  const listed =
    workLine !== null &&
    leadNameOf(workLine.title) !== null &&
    sheet?.dataset.sxFeature === "shell_updates_bell_notifications_sheet";
  const workCard = workLine && !listed && !repeats(workLine) ? workLine : null;
  const workGone = useCallback(() => {
    if (work) clearAlert(work.id);
  }, [work]);
  // The second line about a lead just announced: the bell has it.
  const second = workLine !== null && workCard === null;
  useEffect(() => {
    if (second) workGone();
  }, [second, workGone]);
  // A card that left the list is gone for good: it arrives anew next time.
  useEffect(() => {
    const live = new Set(
      [...list, ...(workCard ? [workCard] : [])].map(seenKey),
    );
    for (const key of placed.keys()) if (!live.has(key)) placed.delete(key);
    const ids = new Set(
      [...list, ...(workCard ? [workCard] : [])].map((item) => item.id),
    );
    for (const id of inDockHere.keys())
      if (!ids.has(id)) {
        if (inDockHere.get(id)) asideHere.add(id);
        inDockHere.delete(id);
      }
  }, [list, workCard]);

  // The page keeps room for the stack, so content scrolls clear of it: the
  // band from the stack's top to the window's bottom, which the shell adds to
  // the end of the page (shell/lightbox-shell.module.css). No card, no room.
  // Each card is lifted into its row before it is drawn (placeCards), after
  // every change here and whenever a card's own size changes (a fold, a page's
  // own card).
  const cardSizes = useRef<{
    observer: ResizeObserver;
    seen: Set<Element>;
  } | null>(null);
  useEffect(() => {
    const node = stack;
    if (!node || typeof ResizeObserver === "undefined") return;
    const publish = () => keepCornerRoom(node);
    publish();
    // The cards are placed before they are drawn; the room they take moves
    // the page under them, so it is said in the next frame.
    const room = inNextFrame(publish);
    const observer = new ResizeObserver(() => {
      placeCards(node);
      room.ask();
    });
    const seen = new Set<Element>();
    cardSizes.current = { observer, seen };
    watchCards(observer, node, seen);
    window.addEventListener("resize", publish);
    return () => {
      room.cancel();
      observer.disconnect();
      cardSizes.current = null;
      window.removeEventListener("resize", publish);
      setCornerRoom(0);
      setCornerTop(0);
    };
  }, [stack]);
  useLayoutEffect(() => {
    if (!stack) return;
    placeCards(stack);
    keepCornerRoom(stack);
    const sizes = cardSizes.current;
    if (sizes) watchCards(sizes.observer, stack, sizes.seen);
  });

  // Inside a sheet the stack is a popover on its top layer (as the picker is),
  // so its cards show and answer taps, and the sheet's words keep room to
  // scroll clear of it (kit sheet: data-sheet-body, --sx-sheet-room, space
  // after the words that leaves a held Save row at the bottom). In a sheet or
  // on a page it sits above any bar under its corner, by the bar's measured
  // top: the sheet's footer, the lead's Save & Close row, a tab bar grown with
  // large text. Over a bar its cards fold to pills (orchestrator, 3 Nov 2026:
  // "… is your lead now" covered the lead sheet's Save bar).
  useEffect(() => {
    // A stack on its way out (its sheet closed) is left alone.
    if (!stack?.isConnected) return;
    const scope = sheet ?? document.body;
    if (sheet)
      try {
        if (!stack.matches(":popover-open")) stack.showPopover();
      } catch {
        // Without popovers it still sits inside the sheet, over its panel.
      }
    const across = (a: Seen, b: Seen) => a.left < b.right && b.left < a.right;
    let body: HTMLElement | null = null;
    let frame = 0;
    let watch = () => {};
    const place = () => {
      frame = 0;
      watch();
      // Gliding down from a sheet that closed: it is placed once it lands.
      if (stack.hasAttribute("data-glide")) return;
      const before = lifted.current;
      stack.style.removeProperty("--sx-stack-lift");
      const { lift, bar } = stack.textContent
        ? liftOverBars(stack, scope)
        : { lift: 0, bar: false };
      if (lift > 0) stack.style.setProperty("--sx-stack-lift", `${lift}px`);
      lifted.current = lift;
      setOverBar(bar);
      if (lift !== before) keepCornerRoom(stack);
      if (!sheet) return;
      body?.style.removeProperty("--sx-sheet-room");
      body = sheet.querySelector<HTMLElement>("[data-sheet-body]");
      if (!body) return;
      const box = stackBox(stack);
      const words = body.getBoundingClientRect();
      const room =
        !floatsFree() && box.height > 0 && across(box, words)
          ? Math.ceil(words.bottom - box.top + 12)
          : 0;
      if (room > 0) body.style.setProperty("--sx-sheet-room", `${room}px`);
    };
    // Out of a sheet that closed (the after-call sheet, with its Undo card),
    // the stack glides down from where it sat over the sheet's bar instead of
    // jumping (phone personas ph2-36, 1 Nov 2026: about 160 px within 2 s).
    const from = sheet ? 0 : lifted.current;
    let glide = 0;
    let landed = 0;
    if (from) {
      lifted.current = 0;
      stack.style.setProperty("--sx-stack-lift", `${from}px`);
      stack.setAttribute("data-glide", "");
      glide = requestAnimationFrame(() => {
        glide = requestAnimationFrame(() =>
          stack.style.removeProperty("--sx-stack-lift"),
        );
      });
      landed = window.setTimeout(() => {
        stack.removeAttribute("data-glide");
        place();
      }, 600);
    } else place();
    // A bar that comes or goes (Log a call opens its Save row) or scrolls
    // away with the words: next frame.
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(place);
    };
    const scrolled = { capture: true, passive: true } as const;
    window.addEventListener("scroll", schedule, scrolled);
    window.visualViewport?.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("scroll", schedule);
    // A screen that slid in: its fixed bars (Leads' Call band) reach their
    // place only as the motion ends, which moves no element, so measure again.
    window.addEventListener(SCREEN_SETTLED_EVENT, schedule);
    // The stack's own box holds still (placeCards): its cards' sizes move it.
    const sized =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(schedule);
    const watched = new Set<Element>();
    watch = () => {
      if (sized)
        watchCards(
          sized,
          stack,
          watched,
          scope.querySelectorAll("[data-notice-bar]"),
        );
    };
    watch();
    const changed = new MutationObserver(schedule);
    changed.observe(scope, { childList: true, subtree: true });
    window.addEventListener("resize", place);
    return () => {
      sized?.disconnect();
      changed.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", schedule, scrolled);
      window.visualViewport?.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("scroll", schedule);
      window.removeEventListener(SCREEN_SETTLED_EVENT, schedule);
      cancelAnimationFrame(frame);
      cancelAnimationFrame(glide);
      window.clearTimeout(landed);
      body?.style.removeProperty("--sx-sheet-room");
      stack.style.removeProperty("--sx-stack-lift");
      setOverBar(false);
    };
  }, [sheet, stack]);

  // Keeps the page's last twenty problems for a bug report (bug-report/).
  useEffect(() => installErrorRecorder(), []);
  // Ctrl B or ⌘B reports a problem from anywhere (bug-report/open.ts).
  useEffect(() => installReportShortcut(), []);

  useEffect(() => {
    let last = 0;
    const glitch = () => {
      // One card per burst; an error loop must not flood the screen.
      const now = Date.now();
      if (now - last < 4000) return;
      last = now;
      notify({
        id: "unexpected",
        tone: "error",
        title: "Something glitched on this screen",
        message: "Your calls and reports are safe. Reload to continue.",
        action: { label: "Reload", run: () => window.location.reload() },
      });
    };
    const onError = (event: ErrorEvent) => {
      // Resource and cross-origin script noise carry no error object.
      if (event.error) glitch();
    };
    const onRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason as { name?: string } | null;
      if (reason?.name === "AbortError") return;
      glitch();
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);

  // A new lead takes the top of any page (LeadIsland); in a sheet, the
  // sheet's own card as before.
  const newLeads =
    sheet || asking
      ? []
      : list.filter(
          (item) =>
            item.tone === "lead" &&
            item.dock !== true &&
            NEW_LEAD.test(item.title),
        );
  const islands = newLeads.filter((item) => !repeats(item));
  const secondCard = newLeads.find(repeats)?.id ?? null;
  useEffect(() => {
    if (secondCard) dismissNotice(secondCard);
  }, [secondCard]);
  const docks = (item: Notice) =>
    !newLeads.includes(item) &&
    (item.dock === true || DOCKED_TONES.has(item.tone));

  // New leads and work alerts float under the top bar; a page's own docked
  // lines (offline, setup, a release hold) stay in its flow.
  const floatsOver = (item: Notice) =>
    item.dock !== true && DOCKED_TONES.has(item.tone);
  const dockable = [...list.filter(docks), ...(workCard ? [workCard] : [])];
  placeLines(
    pageDock,
    dockable.map((item) => item.id),
    sheet !== null,
    (id) => dockable.some((item) => item.id === id && floatsOver(item)),
  );
  const inDock = (item: Notice) => inDockHere.get(item.id) === true;
  const docked = docking
    ? list.filter((item) => docks(item) && inDock(item))
    : [];
  const corner = (
    docking ? list.filter((item) => !docks(item) || !inDock(item)) : list
  )
    .filter((item) => !newLeads.includes(item))
    .filter((item) => !asking || !WAITS_FOR_ANSWER.has(item.tone));
  // A work alert about a new lead ("New lead: Asha") drops in at the top too.
  const islandWork =
    !sheet && !asking && workCard && NEW_LEAD.test(workCard.title)
      ? workCard
      : null;
  const workDocked = !islandWork && !!docking && !!workCard && inDock(workCard);
  const cornerWork = workDocked || islandWork ? null : workCard;
  const dockWork = workDocked ? workCard : null;
  const waiting = Math.max(0, corner.length - SHOWN);
  // Once no card waits, the next pile starts folded again.
  if (expanded && waiting === 0) setExpanded(false);
  // The newest first: a card arrives at the top of the stack, so the cards
  // already there never move (orchestrator, 1 Nov 2026: a card joining below
  // lifted the others, a layout shift); older ones wait under "+N more".
  const shownList = [...(expanded ? corner : corner.slice(-SHOWN))].reverse();
  const dockList = [...docked.slice(-SHOWN)].reverse();
  // In an open sheet, one card: the newest, else the work alert. A pile there
  // covered the sheet's own controls (orchestrator, 8 Nov 2026: three cards over
  // the lead sheet's actions at 363); the rest come back with the page's stack
  // once the sheet closes.
  // On a phone a sheet takes only what is said after it opened: a card from the
  // page waits there, under the sheet, instead of covering the sheet's own
  // buttons ("Not sent" lay over the chat's + sheet; owner, 18 Dec 2026).
  const [under, setUnder] = useState<{
    sheet: HTMLDialogElement | null;
    cards: Notice[];
    work?: string;
  }>({ sheet: null, cards: [] });
  if (under.sheet !== sheet)
    setUnder(
      !sheet
        ? { sheet, cards: [] }
        : under.sheet
          ? { ...under, sheet }
          : floatsFree()
            ? {
                sheet,
                // What is true of the whole app (offline, updating) still
                // shows over it: the sheet can't do its work either.
                cards: corner.filter((notice) => notice.dock !== true),
                work: cornerWork?.id,
              }
            : { sheet, cards: [] },
    );
  const inSheet = corner.filter((notice) => !under.cards.includes(notice));
  const sheetCard =
    sheet && inSheet.length ? inSheet[inSheet.length - 1] : null;
  // While a sheet holds the dock's lines (above), the dock keeps their room on
  // the page under it, so the page doesn't rise as a lead's sheet opens and
  // drop as it closes (QA robot 95abddab and 77641e07, 3 Nov 2026: 52 px each
  // way). Measured while the lines are in the dock.
  const dockRoom = useRef(0);
  const dockLines = docking ? dockList.length + (dockWork ? 1 : 0) : -1;
  useLayoutEffect(() => {
    if (!docking) return;
    const lines = docking.firstElementChild;
    if (!lines) {
      // Set aside as a sheet opens, before the stack has seen it: the room
      // stays held (tester report 203: the page shifted under the thumb).
      if (!topModal()) dockRoom.current = 0;
      return;
    }
    const style = getComputedStyle(lines);
    dockRoom.current =
      lines.getBoundingClientRect().height +
      (parseFloat(style.marginTop) || 0) +
      (parseFloat(style.marginBottom) || 0);
  }, [docking, dockLines]);
  useLayoutEffect(() => {
    if (!pageDock) return;
    const hold =
      (sheet !== null || (dockLines === 0 && topModal() !== null)) &&
      dockRoom.current > 0;
    pageDock.toggleAttribute("data-held", hold);
    if (hold)
      pageDock.style.setProperty(
        "--sx-dock-held",
        `${Math.round(dockRoom.current)}px`,
      );
    else pageDock.style.removeProperty("--sx-dock-held");
  }, [sheet, pageDock, dockLines]);

  return (
    <>
      {/* One corner, under nothing: never over the page header or the top bar
          (owner via the orchestrator, 31 Oct 2026). Work that needs the seller
          rides at its top (ui/alerts.tsx); a new card arrives at the top too.
          It never covers content either: the page keeps room for it, and a card
          folds to a pill once seen (31 Oct 2026). */}
      {/* Inside an open sheet, on its top layer; otherwise in the page. */}
      <StackHost sheet={sheet}>
        <div
          key={sheet ? "sheet" : "page"}
          ref={setStack}
          className={styles.stack}
          data-notice-stack=""
          aria-live="polite"
          data-capture-skip=""
          popover={sheet ? "manual" : undefined}
        >
          {cornerWork &&
          !sheetCard &&
          !(sheet && cornerWork.id === under.work) ? (
            <NoticeCard
              key={cornerWork.id}
              notice={cornerWork}
              leave={workGone}
            />
          ) : null}
          {(sheet ? (sheetCard ? [sheetCard] : []) : shownList).map(
            (notice) => (
              <NoticeCard key={notice.id} notice={notice} />
            ),
          )}
          {waiting > 0 && !sheet ? (
            <button
              data-sx-feature="shell_notice_center_expanded"
              type="button"
              className={styles.more}
              aria-expanded={expanded}
              onClick={() => setExpanded((now) => !now)}
            >
              {expanded ? "Show fewer" : `+${waiting} more`}
            </button>
          ) : null}
          {/* A page's own card (InCorner), nearest the corner. */}
          <div ref={setOwn} className={styles.own} data-corner-own="" />
        </div>
      </StackHost>
      {/* On a phone page with a dock: one line each, in the page's flow. */}
      {docking && (dockWork || dockList.length)
        ? createPortal(
            <div
              className={styles.docked}
              aria-live="polite"
              data-capture-skip=""
            >
              {dockWork ? (
                <NoticeCard
                  key={dockWork.id}
                  notice={dockWork}
                  leave={workGone}
                  docked
                  floats={floatsOver(dockWork)}
                />
              ) : null}
              {dockList.map((notice) => (
                <NoticeCard
                  key={notice.id}
                  notice={notice}
                  docked
                  floats={floatsOver(notice)}
                />
              ))}
            </div>,
            docking,
          )
        : null}
      {!typing && (islands.length || islandWork || line)
        ? createPortal(
            <IslandStage>
              {islands.length ? (
                <LeadIsland
                  key={islands[islands.length - 1].id}
                  notice={islands[islands.length - 1]}
                  onShown={onShown}
                />
              ) : islandWork ? (
                <LeadIsland
                  key={islandWork.id}
                  notice={islandWork}
                  leave={workGone}
                  onShown={onShown}
                />
              ) : (
                line
              )}
            </IslandStage>,
            document.body,
          )
        : null}
      {/* Urgent work: a centre card over the page, by design. */}
      <AlertHost />
    </>
  );
}

/** The room over the card (.islands), in px. */
const ISLAND_GAP = 8;

/** The top bar a page shows right now: the full-width bar at the very top
 *  (the shell's bar, or a page's own such as Ask Dipak's Chat | Mentor), or
 *  nothing once it has scrolled away. */
function topBarBottom(stage: HTMLElement): number {
  if (typeof document.elementsFromPoint !== "function") return 0;
  const inset = Number.parseFloat(
    getComputedStyle(stage).getPropertyValue("--island-safe"),
  );
  const safe = Number.isFinite(inset) ? inset : 0;
  const y = safe + 2;
  // On a wide screen a page's own bar is as wide as its column, not the window.
  const wide = Math.min(window.innerWidth * 0.6, 560);
  for (const element of document.elementsFromPoint(window.innerWidth / 2, y)) {
    if (stage.contains(element)) continue;
    const box = element.getBoundingClientRect();
    if (
      box.top <= y &&
      box.width >= wide &&
      box.height >= 40 &&
      box.height <= 140
    )
      return box.bottom;
  }
  return 0;
}

/** Back and Search, wherever a page has them. */
const BACK_OR_SEARCH =
  '[aria-label^="Back"], [aria-label^="Search"], input[type="search"]';

/** The top bar's end, or the end of a Back or Search that stands where the
 *  card would land (Notes' own search, just under the bar). */
function landingUnder(stage: HTMLElement): number {
  let top = topBarBottom(stage);
  const card = stage.getBoundingClientRect();
  for (const node of document.querySelectorAll(BACK_OR_SEARCH)) {
    const box = node.getBoundingClientRect();
    if (
      box.width > 0 &&
      box.bottom > top &&
      box.top < top + card.height + ISLAND_GAP &&
      box.left < card.right &&
      card.left < box.right
    ) {
      // A search box is the capsule round its input.
      const capsule = node.matches("input")
        ? node.parentElement?.getBoundingClientRect()
        : null;
      top =
        capsule && capsule.height <= 72
          ? Math.max(box.bottom, capsule.bottom)
          : box.bottom;
    }
  }
  return top;
}

/**
 * Where a card over the page may start (landingUnder): measured before it is
 * drawn, again while a page still opening draws its bar (on a slow phone some
 * seconds later), and on a resize. It takes the first place at once and
 * glides to a later one.
 */
function useLanding(
  spotRef: RefObject<HTMLElement | null>,
  on = true,
): { top: number | null; glides: boolean } {
  const [top, setTop] = useState<number | null>(null);
  const [glides, setGlides] = useState(false);
  useLayoutEffect(() => {
    const node = spotRef.current;
    if (!on || !node) return;
    setTop(landingUnder(node));
    const move = () => {
      // A line opened from its pill is another element in the same place.
      const now = spotRef.current;
      if (!now) return;
      setGlides(true);
      setTop(landingUnder(now));
    };
    const again = [400, 800, 1200, 2000, 3000, 4000].map((ms) =>
      window.setTimeout(move, ms),
    );
    window.addEventListener("resize", move);
    return () => {
      for (const timer of again) window.clearTimeout(timer);
      window.removeEventListener("resize", move);
    };
  }, [spotRef, on]);
  return { top, glides };
}

/**
 * Where a new lead lands: just under the page's top bar, so the menu, the
 * bell and a page's own switch (Ask Dipak's Chat | Mentor) stay in sight and
 * in reach; at the very top when no bar shows (owner, live bench 13 Dec 2026:
 * "it does not understand certain pages like Mentor mode"). A Back or Search
 * in its way stays free too.
 */
function IslandStage({ children }: { children: ReactNode }) {
  const stage = useRef<HTMLDivElement>(null);
  const { top, glides } = useLanding(stage);
  return (
    <div
      ref={stage}
      className={styles.islands}
      data-glides={glides || undefined}
      aria-live="polite"
      style={
        top
          ? ({ "--island-bar": `${Math.round(top)}px` } as CSSProperties)
          : undefined
      }
    >
      {children}
    </div>
  );
}

function StackHost({
  sheet,
  children,
}: {
  sheet: HTMLDialogElement | null;
  children: ReactNode;
}) {
  return sheet ? createPortal(children, sheet) : children;
}
