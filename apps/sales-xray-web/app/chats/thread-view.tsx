"use client";

/**
 * One conversation, the way people know chats: bubbles (bubble.tsx), a day line
 * between days, a line where the unread ones start, and a reply box that says
 * what to do when nothing can be written (chat-composer.tsx). A message stands
 * here the moment it is sent, with a clock, and the outbox (outbox.ts) sees it
 * through; its ticks, or the reason it didn't go, take the clock's place.
 */

import {
  ArrowDown,
  ArrowLeft,
  Phone,
  UserRound,
  UserRoundPlus,
} from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import Link from "next/link";

import { askFeedback } from "../feedback/ask";
import { displayName } from "../display-name";
import { editLead, LeadsError, readLead } from "../leads/leads-client";
import { useRoleHere } from "../leads/say/use-role-here";
import { useLeadLink } from "../leads/use-lead-link";
import { dismissNotice, notify } from "../notice-center";
import { keepNewest } from "../shell/kept-data";
import { useLastAnswer } from "../shell/last-answer";
import { Slide } from "../ui/one/one";
import { useOnPhone } from "../ui/desk";
import { Skeleton } from "../ui/kit";
import { Bubble, type BubbleActs } from "./bubble";
import { ChatAvatar } from "./channel-mark";
import {
  composerState,
  dayGroups,
  noWhatsApp,
  readEarlier,
  readThread,
  selfNamed,
  sendReaction,
  TEAM_CHAT_LABEL,
  threadKey,
  type ChatDetail,
  type ChatMessage,
  type ChatThread,
  type ThreadAddress,
} from "./chats-client";
import { Composer } from "./chat-composer";
import { useManagesChats } from "./chats-skeleton";
import styles from "./chats.module.css";
import turnSlab from "./turn-slab.module.css";
import { liveNow, stir, useLiveChat } from "./live";
import { MessageMenu } from "./message-menu";
import { NotTeam } from "./not-team";
import {
  asMessage,
  chatOf,
  correct,
  enqueue,
  onAnswered,
  onCrossed,
  previewOf,
  retry,
  sentAgain,
  useOutgoing,
  withdraw,
  type Outgoing,
} from "./outbox";
import { TypingBubble } from "./typing-bubble";
import { unreadFrom, type UnreadFrom } from "./unread-from";

export { Quote } from "./bubble";

// The open chat is told of its news (live.ts) and reads all of it only then, and
// once a minute; every 6 s while in view where nobody tells it.
const POLL_MS = 6 * 1000;
const FULL_READ_MS = 60 * 1000;
const MIN_GAP_MS = 4 * 1000;
const SENDING_EVERY_MS = 2 * 1000;
const SENDING_FOR_MS = 60 * 1000;
const STICK_PX = 96;
/** How long the day stays over the messages once they stop moving. */
const DAY_SHOWS_MS = 900;
/** A day line moved further than this from its own place covers a message. */
const DAY_REST_PX = 14;

function MessagesSkeleton() {
  return (
    <div className={styles.messagesSkeleton} aria-hidden="true">
      {[62, 44, 70, 38, 56].map((width, index) => (
        <span key={index} data-dir={index % 2 ? "out" : "in"}>
          <Skeleton width={`${width}%`} height={index === 2 ? 52 : 36} />
        </span>
      ))}
    </div>
  );
}

/** "WhatsApp · +91 …": on a phone the avatar's mark already names the app, so
 *  the number or Page alone, whole. */
function placeWords(place: string | null | undefined, phone: boolean): string {
  if (!place) return "\u00a0";
  return phone ? place.split(" · ").slice(1).join(" · ") || place : place;
}

const REACTION_NOTICE = "chats-reaction";

/** A reaction that didn't go, said as that: never "message not sent". */
function notReacted(reason?: unknown) {
  notify({
    id: REACTION_NOTICE,
    tone: "error",
    title: "Reaction not sent",
    message:
      reason instanceof LeadsError
        ? reason.message
        : reason
          ? "It didn't go. Try again."
          : "WhatsApp didn't take it. Try again.",
  });
}

/**
 * What stands in the chat: the server's messages with what is on its way. One
 * sent again stands once, in its own place; a photo keeps showing from this
 * device after it went, so nothing blinks.
 */
function together(server: ChatMessage[], mine: Outgoing[]): ChatMessage[] {
  const gone = sentAgain();
  const there = new Set(server.map((message) => message.commandId));
  const again = new Map(mine.map((entry) => [entry.again, entry]));
  const shown = server
    .filter((message) => !gone.has(message.id))
    .map((message) => {
      const entry = again.get(message.id);
      if (entry) {
        const { status, error, local } = asMessage(entry);
        return { ...message, status, error, local };
      }
      const localUrl = message.commandId && previewOf(message.commandId);
      return localUrl ? { ...message, localUrl } : message;
    });
  const own = mine
    .filter((entry) => !entry.again && !there.has(entry.id))
    .map(asMessage);
  const refused = own.filter((message) => message.status === "failed");
  return [
    ...(refused.length
      ? [...shown, ...refused].sort(
          (a, b) => new Date(a.at).getTime() - new Date(b.at).getTime(),
        )
      : shown),
    ...own.filter((message) => message.status !== "failed"),
  ];
}

const GLIDE_MS = 260;
/** Something new under the newest: the talk moves up to make room, never in a
 *  jump. */
function glide(box: HTMLElement, by: number) {
  if (
    by <= 0 ||
    by > box.clientHeight ||
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  )
    return;
  for (const part of Array.from(box.children))
    part.animate?.(
      [{ transform: `translateY(${by}px)` }, { transform: "none" }],
      { duration: GLIDE_MS, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
}

/** The chat as this screen holds it: the server's newest ones, and those before
 *  them that were read here, which a newer answer no longer carries. */
type Held = { detail: ChatDetail; past: ChatMessage[]; older: boolean };

function hold(before: Held | null, next: ChatDetail): Held {
  if (!before) return { detail: next, past: [], older: Boolean(next.older) };
  const fresh = new Set(next.messages.map((message) => message.id));
  const start = next.messages[0]?.at;
  const past = start
    ? [...before.past, ...before.detail.messages].filter(
        (message) =>
          // Meta's times are whole seconds: the ones beside the first stay too.
          !fresh.has(message.id) && new Date(message.at) <= new Date(start),
      )
    : before.past;
  return {
    detail: next,
    past,
    older: before.past.length ? before.older : Boolean(next.older),
  };
}

const KEPT_CHAT = "chat:";
/** The last chats opened, each with its newest messages. */
const KEPT_CHATS_MOST = 10;
const isDetail = (value: unknown) => {
  const detail = value as ChatDetail;
  return (
    Array.isArray(detail.others) &&
    detail.messages.every(
      (message) =>
        typeof message.id === "string" && !Number.isNaN(Date.parse(message.at)),
    )
  );
};

export function ThreadView({
  thread,
  leadShown = false,
  onLead,
  onBack,
  onChanged,
  onSeen,
  onMadeLead,
}: {
  thread: Pick<
    ChatThread,
    "key" | "channel" | "leadId" | "accountId" | "waId"
  > &
    Partial<
      Pick<
        ChatThread,
        | "leadName"
        | "place"
        | "binned"
        | "unread"
        | "unnamed"
        | "lastId"
        | "lastAt"
      >
    >;
  /** The lead's panel is open beside the chat. */
  leadShown?: boolean;
  /** Show or hide the lead (a sheet on phones). */
  onLead?: () => void;
  onBack: () => void;
  /** Something was sent: the list reads again. */
  onChanged: () => void;
  /** Read up to this message (its time) while on screen: the read mark. */
  onSeen?: (at: string, accountId: string | null) => void;
  /** A chat under Team & partners became this lead's. */
  onMadeLead?: (leadId: string) => void;
}) {
  const leadLink = useLeadLink();
  const manages = useManagesChats() === true;
  const owns = useRoleHere() === "owner";
  // The Not leads list is the owners' and admins'.
  const setsUp = useManagesChats("org.manage") === true;
  const [read, setHeld] = useState<Held | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  /** Said by the server (given to somebody else, gone), not by a bad line. */
  const [told, setTold] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const { channel, leadId, accountId, waId } = thread;
  const findingTeamChat = !leadId && !waId && thread.leadName === undefined;
  // Messenger and Instagram: the Page the server answered for; WhatsApp: the
  // number of the list's row, for a server that doesn't pick it itself.
  const answersAs =
    channel === "whatsapp" ? accountId : (read?.detail.accountId ?? accountId);
  const to: ThreadAddress = { channel, leadId, accountId: answersAs, waId };
  const chat = chatOf(to);
  const mine = useOutgoing(chat);
  // The chat as it stood last, until it is read again: its words, without the
  // files' own addresses once the app was closed.
  const { last, keep, refused, owner } = useLastAnswer<ChatDetail>(
    leadId ? `${KEPT_CHAT}${channel}:${leadId}:${accountId ?? ""}` : null,
    isDetail,
  );
  const before = useMemo(
    () =>
      last
        ? // Ready messages are not kept on the device.
          hold(null, { ...last, templates: last.templates ?? [] })
        : null,
    [last],
  );
  const held = read ?? (told ? null : before);
  const detail = held?.detail ?? null;
  const here = read !== null;

  const [menu, setMenu] = useState<ChatMessage | null>(null);
  const [quote, setQuote] = useState<ChatMessage | null>(null);
  const [round, setRound] = useState(0);
  const again = () => setRound((value) => value + 1);
  // A read that started before a send must not undo the sent message: each
  // send moves the epoch on, and older answers are dropped (orchestrator's
  // dev pass, 20 Oct: the new bubble vanished until a later poll).
  const epoch = useRef(0);
  const readAt = useRef(0);
  const setDetail = useCallback(
    (next: ChatDetail) => setHeld((before) => hold(before, next)),
    [],
  );

  // Where the unread ones start, as the list counted them at the opening.
  // Opened from an alert, the chat may be here before the list is.
  const unread = thread.unread ?? null;
  const [mark, setMark] = useState<UnreadFrom | null | undefined>(undefined);
  if (mark === undefined && read && unread !== null)
    setMark(unreadFrom(read.detail, unread, thread));

  // Who waits for the read on its way (live.ts): told once it is on the screen.
  const waiting = useRef<((came: boolean) => void)[]>([]);
  useEffect(() => {
    if (findingTeamChat) return;
    const controller = new AbortController();
    const started = epoch.current;
    readAt.current = Date.now();
    let came = false;
    readThread({ channel, leadId, accountId, waId }, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        setFailed(next ? null : "This chat isn't here any more.");
        setTold(!next);
        if (!next || started !== epoch.current) return;
        came = true;
        keep(next);
        keepNewest(owner, KEPT_CHAT, KEPT_CHATS_MOST);
        setDetail(next);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        if (refused(reason)) setHeld(null);
        setTold(
          reason instanceof LeadsError && [403, 404].includes(reason.status),
        );
        setFailed(
          reason instanceof LeadsError && reason.status
            ? reason.message
            : "This chat didn't load. Try again.",
        );
      })
      .finally(() => {
        // A newer read took over: that one tells them.
        if (controller.signal.aborted) return;
        for (const tell of waiting.current.splice(0)) tell(came);
      });
    return () => controller.abort();
  }, [
    channel,
    leadId,
    accountId,
    waId,
    findingTeamChat,
    round,
    setDetail,
    keep,
    refused,
    owner,
  ]);

  // Only what was read now: the last visit's copy is no answer to "is it here".
  const known = useRef<ChatMessage[]>([]);
  useEffect(() => {
    known.current = read?.detail.messages ?? [];
  }, [read]);
  const writing = useLiveChat(leadId, channel, !thread.binned, {
    read: () =>
      new Promise((done) => {
        waiting.current.push(done);
        setRound((value) => value + 1);
      }),
    has: (id) => known.current.some((message) => message.id === id),
  });

  // One of ours went: the server's chat takes the place of its bubble.
  const changed = useRef(onChanged);
  useEffect(() => {
    changed.current = onChanged;
  });
  useEffect(
    () =>
      onAnswered((entry, next) => {
        if (entry.chat !== chat) return;
        epoch.current += 1;
        if (next) setDetail(next);
        changed.current();
        askFeedback("chats_used");
      }),
    [chat, setDetail],
  );
  // Ours didn't go because an answer went first: show that one now.
  useEffect(
    () =>
      onCrossed((entry) => {
        if (entry.chat === chat) setRound((value) => value + 1);
      }),
    [chat],
  );
  // Sent: the newest is what they look at.
  const latest = mine.at(-1)?.id;
  const lastSent = useRef(latest);
  useEffect(() => {
    // One that was waiting here already is no reason to drop the first read.
    if (!latest || latest === lastSent.current) return;
    lastSent.current = latest;
    stir();
    stick.current = true;
    setMark(null);
  }, [latest]);

  // New messages while nobody tells of them, none while hidden, and once on
  // coming back (at most every 4 s).
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (
        document.visibilityState === "visible" &&
        (!liveNow() || Date.now() - readAt.current >= FULL_READ_MS)
      )
        setRound((value) => value + 1);
    }, POLL_MS);
    const back = () => {
      if (
        document.visibilityState === "visible" &&
        Date.now() - readAt.current > MIN_GAP_MS
      )
        setRound((value) => value + 1);
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, []);

  // A message still sending (queued on the server): read again every 2 s
  // until it is sent or refused, for up to a minute.
  const sending =
    detail?.messages.some(
      (message) => message.direction === "out" && message.status === "queued",
    ) ?? false;
  useEffect(() => {
    if (!sending) return;
    const started = Date.now();
    const timer = window.setInterval(() => {
      if (Date.now() - started > SENDING_FOR_MS) {
        window.clearInterval(timer);
        return;
      }
      if (document.visibilityState === "visible" && !liveNow())
        setRound((value) => value + 1);
    }, SENDING_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [sending]);

  const messages = held
    ? together([...held.past, ...held.detail.messages], mine)
    : [];

  // Away from the newest: a button leads back, with how many came meanwhile.
  const [away, setAway] = useState(false);
  const newest = detail?.messages[detail.messages.length - 1]?.at ?? null;
  const [seenTo, setSeenTo] = useState<string | null>(null);
  const missed =
    away && seenTo
      ? messages.filter(
          (message) =>
            message.direction === "in" &&
            new Date(message.at) > new Date(seenTo),
        ).length
      : 0;

  // The newest message on screen is read (while the page is in view, and only
  // once they are down there: reading above leaves it unread).
  const seenRef = useRef(onSeen);
  useEffect(() => {
    seenRef.current = onSeen;
  });
  const shownAccount = detail?.accountId ?? null;
  useEffect(() => {
    if (!here || !newest || away || document.visibilityState !== "visible")
      return;
    seenRef.current?.(newest, shownAccount);
    queueMicrotask(() => setSeenTo(newest));
  }, [here, newest, away, shownAccount, round]);

  // Theirs is the newest: only then an answer can still be on its way.
  const theirsLast = here && messages.at(-1)?.direction === "in";
  const writes =
    detail && writing.typing
      ? `${writing.typing} is typing`
      : detail && writing.ai && theirsLast
        ? "AI is typing"
        : null;
  // What comes after the chat was read here rises into its place.
  const [stoodTo, setStoodTo] = useState<number | null>(null);
  if (stoodTo === null && here) setStoodTo(Date.parse(newest ?? "") || 0);
  const count = messages.length;
  // Earlier messages came in above: what is being read stays where it is.
  const above = useRef<number | null>(null);
  const markLine = useRef<HTMLLIElement>(null);
  const placed = useRef(false);
  const tall = useRef(0);
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const grew = box.scrollHeight - tall.current;
    tall.current = box.scrollHeight;
    if (above.current !== null) {
      box.scrollTop += box.scrollHeight - above.current;
      above.current = null;
      return;
    }
    if (!placed.current && count) {
      // The last visit's copy stands at its end; the unread ones are found
      // once the chat itself is here.
      placed.current = here;
      // They read further up in the copy already: what they read stays.
      if (!stick.current) return;
      const line = markLine.current;
      box.scrollTop = box.scrollHeight;
      // Unread ones that don't fit: start at the first of them.
      if (line) {
        const over =
          box.getBoundingClientRect().top +
          48 -
          line.getBoundingClientRect().top;
        if (over > 0) {
          box.scrollTop -= over;
          stick.current = false;
          queueMicrotask(() => setAway(true));
        }
      }
      return;
    }
    if (!stick.current) return;
    box.scrollTop = box.scrollHeight;
    glide(box, grew);
  }, [count, here, writes]);

  const [earlier, setEarlier] = useState<"idle" | "reading" | "failed">("idle");
  const readBefore = async () => {
    const oldest = held && [...held.past, ...held.detail.messages][0];
    if (!leadId || !oldest || earlier === "reading") return;
    setEarlier("reading");
    try {
      const more = await readEarlier(leadId, oldest.id);
      above.current = scroller.current?.scrollHeight ?? null;
      setHeld((now) => {
        if (!now) return now;
        const known = new Set(
          [...now.past, ...now.detail.messages].map((message) => message.id),
        );
        const fresh = more.messages.filter((message) => !known.has(message.id));
        if (!fresh.length) above.current = null;
        return {
          ...now,
          past: [...fresh, ...now.past],
          older: more.older && fresh.length > 0,
        };
      });
      setEarlier("idle");
    } catch {
      setEarlier("failed");
    }
  };

  const phone = useOnPhone();
  const loaded = detail !== null;
  // The keyboard opening or the reply box growing takes room from the
  // messages, and a photo or file fills its bubble once it has loaded: the
  // newest stays in view, as on WhatsApp.
  const boxSize = useRef("");
  useEffect(() => {
    const box = scroller.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => {
      boxSize.current = `${box.clientWidth}x${box.clientHeight}`;
      tall.current = box.scrollHeight;
      if (stick.current) box.scrollTop = box.scrollHeight;
    });
    watch.observe(box);
    for (const child of Array.from(box.children)) watch.observe(child);
    return () => watch.disconnect();
  }, [loaded, count, writes]);

  // iPhones lay the keyboard over the page: the chat keeps that much room free,
  // so the reply box stands on the keyboard. Android shrinks the page itself.
  const pane = useRef<HTMLElement>(null);
  useEffect(() => {
    const view = window.visualViewport;
    if (!phone || !view) return;
    const fit = () => {
      const covered = window.innerHeight - view.height;
      const open = view.scale === 1 && covered > 80;
      pane.current?.style.setProperty(
        "--chat-keyboard",
        open ? `${Math.round(covered)}px` : "0px",
      );
      if (open && view.offsetTop > 0) window.scrollTo(0, 0);
    };
    view.addEventListener("resize", fit);
    view.addEventListener("scroll", fit);
    return () => {
      view.removeEventListener("resize", fit);
      view.removeEventListener("scroll", fit);
    };
  }, [phone]);

  const resting = useRef(0);
  useEffect(() => () => window.clearTimeout(resting.current), []);
  const onScroll = () => {
    const box = scroller.current;
    if (!box) return;
    // A window dragged narrower tells of a scroll when its next size is there
    // already: the words are taller, nobody moved. Who was at the newest stays.
    // A size the observer above has seen is no news: that scroll is their own.
    const size = `${box.clientWidth}x${box.clientHeight}`;
    const resized = boxSize.current !== "" && boxSize.current !== size;
    boxSize.current = size;
    if (!resized || !stick.current) {
      stick.current =
        box.scrollHeight - box.scrollTop - box.clientHeight < STICK_PX;
      setAway(!stick.current);
    }
    // The day over the messages shows while they move, then leaves.
    box.dataset.moving = "";
    window.clearTimeout(resting.current);
    resting.current = window.setTimeout(() => {
      for (const line of box.querySelectorAll<HTMLElement>("[data-day]")) {
        const top = line.getBoundingClientRect().top;
        const start = line.parentElement?.getBoundingClientRect().top ?? top;
        line.toggleAttribute("data-over", top - start > DAY_REST_PX);
      }
      delete box.dataset.moving;
    }, DAY_SHOWS_MS);
  };

  const toNewest = () => {
    const box = scroller.current;
    if (!box) return;
    stick.current = true;
    setAway(false);
    setMark(null);
    box.scrollTo?.({
      top: box.scrollHeight,
      behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
    });
  };
  // Holding, swiping or its small arrow, where the server takes it.
  const state = detail && composerState(detail);
  const can =
    leadId && !thread.binned && !detail?.stopped && !detail?.held
      ? (detail?.can ?? [])
      : [];
  const answers = can.includes("replies");
  const reacts = can.includes("reactions");
  const react = (message: ChatMessage, emoji: string) => {
    if (!leadId) return;
    const turn = ++epoch.current;
    const show = (reactions: ChatMessage["reactions"]) =>
      setHeld((now) => {
        if (!now) return now;
        const put = (each: ChatMessage) =>
          each.id === message.id ? { ...each, reactions } : each;
        return {
          ...now,
          past: now.past.map(put),
          detail: { ...now.detail, messages: now.detail.messages.map(put) },
        };
      });
    const before = message.reactions ?? [];
    show([
      ...before.filter((one) => one.direction === "in"),
      ...(emoji ? [{ emoji, direction: "out" as const }] : []),
    ]);
    sendReaction(leadId, message.id, emoji).then(
      ({ chat, refused }) => {
        // Something else was sent meanwhile: its answer is the newer one.
        if (turn === epoch.current) {
          epoch.current += 1;
          setDetail(chat);
        } else {
          if (refused) show(before);
          again();
        }
        if (refused) notReacted();
        else dismissNotice(REACTION_NOTICE);
      },
      (reason: unknown) => {
        show(before);
        notReacted(reason);
      },
    );
  };
  /** What can be done with one message, by where it stands. */
  const acts = (message: ChatMessage): BubbleActs => {
    const { local } = message;
    const entry = local && mine.find((each) => each.id === local.id);
    if (entry?.held)
      return {
        // Only words go back into the box; a file or a template is sent anew.
        onCorrect:
          entry.kind === "text" && entry.text && !entry.thing && !entry.template
            ? () => correct(entry.id)
            : undefined,
        onAsItIs: owns ? () => retry(entry.id, true) : undefined,
        onRemove: () => withdraw(entry.id),
      };
    if (entry)
      return {
        onRetry:
          !entry.lost &&
          !entry.useless &&
          (entry.state === "failed" || entry.state === "ask")
            ? () => retry(entry.id)
            : undefined,
        onRemove:
          entry.state === "failed" || entry.state === "ask" || local.stuck
            ? () => withdraw(entry.id)
            : undefined,
        leadLink: entry.limits && leadId ? leadLink(leadId) : undefined,
      };
    // Nothing left to answer.
    if (message.deleted) return {};
    if (message.status !== "failed")
      return answers || reacts
        ? {
            onMenu: () => setMenu(message),
            ...(answers ? { onReply: () => setQuote(message) } : {}),
          }
        : {};
    if (message.direction !== "out") return {};
    // The way on stands where the box was: not a second time under it.
    if (detail?.way?.messageId === message.id && !message.again) return {};
    const free = !thread.binned && !detail?.held && !detail?.stopped;
    const unreachable = noWhatsApp(message.error);
    const callLink =
      leadId && (message.auto || unreachable)
        ? leadLink(leadId, true)
        : undefined;
    if (unreachable || message.useless) return { callLink };
    // A template may go when the 24 hours are over; words can't.
    if (!free || !(message.template || state?.canWrite)) return { callLink };
    if (message.again)
      return {
        onRetry: () =>
          enqueue({
            to,
            kind: message.kind,
            text: message.text ?? "",
            again: message.id,
          }),
      };
    if (
      message.again === undefined &&
      message.kind === "text" &&
      message.text &&
      !message.template &&
      !message.auto
    )
      return {
        onRetry: () =>
          enqueue({
            to,
            kind: "text",
            text: message.text ?? "",
            humanAgent: detail?.humanAgent,
            numberId: detail?.sendFrom,
            replaces: message.id,
          }),
      };
    return { callLink };
  };

  // Their WhatsApp name on a lead that is only a number: one tap keeps it.
  const [naming, setNaming] = useState(false);
  const profile =
    thread.unnamed && detail?.profile ? displayName(detail.profile) : null;
  const saveName = async () => {
    if (!leadId || !profile) return;
    setNaming(true);
    try {
      const { lead } = await readLead(leadId);
      await editLead(lead, { name: profile });
      onChanged();
      notify({
        id: "chats-name",
        tone: "success",
        title: `Saved as ${profile}`,
      });
    } catch (reason) {
      setNaming(false);
      notify({
        id: "chats-name",
        tone: "error",
        title: "Name not saved",
        message:
          reason instanceof LeadsError
            ? reason.message
            : "That didn't work. Try again.",
      });
    }
  };
  // Undefined while the list loads; empty when the chat is older than it.
  const name =
    profile && thread.leadName !== undefined
      ? selfNamed(profile)
      : thread.leadName;
  return (
    <section
      ref={pane}
      className={styles.thread}
      aria-label={name ? `Chat with ${name}` : "Chat"}
    >
      <header className={styles.threadHead}>
        <button
          data-sx-feature="chats_thread_back_to_chats"
          type="button"
          className={styles.backButton}
          aria-label="Back to chats"
          title="Back to chats"
          onClick={onBack}
        >
          <ArrowLeft size={18} aria-hidden="true" />
        </button>
        <ChatAvatar name={name || "?"} channel={channel} size={36} />
        <span className={styles.threadTitle}>
          {name === undefined ? (
            <Skeleton width={140} height={14} />
          ) : (
            <strong className={phone ? styles.headSlides : undefined}>
              {/* A long name slides to its end on a phone, never cut. */}
              {phone ? (
                <Slide>{name || "This chat"}</Slide>
              ) : (
                name || "This chat"
              )}
            </strong>
          )}
          <small
            className={
              phone && !profile && !waId ? styles.headSlides : undefined
            }
          >
            {profile ? (
              <button
                data-sx-feature="chats_thread_save_name"
                type="button"
                className={styles.saveName}
                disabled={naming}
                onClick={() => void saveName()}
              >
                <UserRoundPlus size={14} aria-hidden="true" />
                {naming ? "Saving" : "Save this name"}
              </button>
            ) : waId ? (
              TEAM_CHAT_LABEL
            ) : phone ? (
              <Slide>{placeWords(detail?.place ?? thread.place, true)}</Slide>
            ) : (
              placeWords(detail?.place ?? thread.place, leadShown)
            )}
          </small>
        </span>
        {leadId ? (
          <Link
            data-sx-feature="chats_thread_call"
            className={styles.headCall}
            {...leadLink(leadId, true)}
            aria-label={name ? `Call ${name}` : "Call"}
          >
            <Phone size={20} strokeWidth={2} aria-hidden="true" />
          </Link>
        ) : null}
        {leadId ? (
          <button
            data-sx-feature="chats_thread_lead"
            type="button"
            className={styles.headAction}
            aria-pressed={leadShown}
            onClick={onLead}
          >
            <UserRound size={15} aria-hidden="true" />
            <span>Lead</span>
          </button>
        ) : null}
        {!leadId && waId && setsUp && onMadeLead ? (
          <NotTeam to={to} onMade={onMadeLead} />
        ) : null}
      </header>
      <div className={styles.talk}>
        {detail && failed ? (
          <p className={styles.offline} role="status">
            {told ? failed : "Connection lost. Trying again."}
          </p>
        ) : null}
        <div
          ref={scroller}
          className={styles.messages}
          onScroll={onScroll}
          aria-live="polite"
          aria-busy={!detail && !failed}
        >
          {detail ? (
            <>
              {here && held?.older && leadId && channel === "whatsapp" ? (
                <button
                  data-sx-feature="chats_thread_earlier"
                  type="button"
                  className={styles.earlier}
                  disabled={earlier === "reading"}
                  onClick={() => void readBefore()}
                >
                  {earlier === "failed"
                    ? "Didn't load. Try again"
                    : "Earlier messages"}
                </button>
              ) : null}
              <ol className={styles.days}>
                {dayGroups(messages).map((group, at, all) => (
                  // An older one of ours may wait under today's: that day twice.
                  <li
                    key={
                      all.findIndex((each) => each.day === group.day) === at
                        ? group.day
                        : `${group.day}, ${at}`
                    }
                  >
                    <p className={styles.dayLine} data-day="">
                      <span>{group.day}</span>
                    </p>
                    <ol className={styles.bubbles}>
                      {group.items.map(({ message, first, last }) => (
                        <Fragment key={message.commandId ?? message.id}>
                          {mark?.id === message.id ? (
                            <li ref={markLine} className={styles.unreadLine}>
                              <span>
                                {mark.count} new message
                                {mark.count === 1 ? "" : "s"}
                              </span>
                            </li>
                          ) : null}
                          <Bubble
                            channel={channel}
                            message={message}
                            first={first}
                            last={last}
                            fresh={
                              stoodTo !== null &&
                              Date.parse(message.at) > stoodTo
                            }
                            {...acts(message)}
                          />
                        </Fragment>
                      ))}
                    </ol>
                  </li>
                ))}
              </ol>
              {writes ? (
                <TypingBubble words={writes} ai={!writing.typing} />
              ) : null}
            </>
          ) : failed ? (
            <div className={styles.listEmpty}>
              <p className={styles.emptyTitle}>{failed}</p>
              <button
                data-sx-feature="chats_thread_try_again"
                type="button"
                className={styles.linkButton}
                onClick={again}
              >
                Try again
              </button>
            </div>
          ) : (
            <MessagesSkeleton />
          )}
        </div>
        {away ? (
          <button
            data-sx-feature="chats_thread_to_newest"
            type="button"
            className={styles.toNewest}
            aria-label={
              missed
                ? `${missed} new message${missed === 1 ? "" : "s"}, go to the newest`
                : "Go to the newest message"
            }
            onClick={toNewest}
          >
            <ArrowDown size={20} strokeWidth={2} aria-hidden="true" />
            {missed ? <span>{missed > 99 ? "99+" : missed}</span> : null}
          </button>
        ) : null}
      </div>
      {detail && (leadId || waId) ? (
        <Composer
          // The yes, the STOP or the 24 hours changed: what was typed stays.
          key={chat}
          detail={detail}
          to={to}
          leadName={name}
          binned={thread.binned}
          manages={manages}
          aiWrites={writing.ai && theirsLast}
          draftKey={
            leadId
              ? channel === "whatsapp"
                ? `chat:${threadKey(channel, leadId)}`
                : `chat:${threadKey(channel, leadId, detail.accountId)}`
              : `chat:${thread.key}`
          }
          oldDraftKey={
            leadId && channel === "whatsapp"
              ? `chat:${threadKey(channel, leadId, detail.accountId)}`
              : undefined
          }
          quote={quote}
          onQuoteDone={() => setQuote(null)}
          onChat={(next) => {
            epoch.current += 1;
            setDetail(next);
            onChanged();
          }}
          stuck={mine.some(
            (entry) => entry.state === "waiting" && entry.tries > 0,
          )}
          templateGoing={mine.some(
            (entry) => entry.template && entry.state !== "failed",
          )}
        />
      ) : (
        <div
          className={`${styles.composer} ${turnSlab.slab}`}
          data-reply-area=""
          aria-hidden="true"
        >
          <div className={turnSlab.turnRoom} />
          <div className={styles.composeBox} data-placeholder />
        </div>
      )}
      <MessageMenu
        message={menu}
        onClose={() => setMenu(null)}
        onReply={answers ? setQuote : undefined}
        onReact={reacts ? react : undefined}
      />
    </section>
  );
}
