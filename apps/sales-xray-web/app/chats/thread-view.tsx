"use client";

/**
 * One conversation, the way people know chats: bubbles, a day line between
 * days, sent / delivered / read ticks, and a reply box that knows Meta's
 * 24-hour window and says plainly why it can't send when it can't. Photos,
 * voice notes, videos and files show in the bubble (message-media.tsx). A
 * message goes out as "Sending…" and turns into ticks, or into the reason it
 * didn't go with a "Send again".
 */

import {
  ArrowLeft,
  Camera,
  ChevronDown,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  MapPin,
  Mic,
  Paperclip,
  Phone,
  RotateCcw,
  Smile,
  Sticker,
  UserRound,
  Video,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import Link from "next/link";

import { LeadsError } from "../leads/leads-client";
import { dismissNotice, notify } from "../notice-center";
import { SlideText } from "../report-library/call-parts";
import { useOnPhone } from "../ui/desk";
import { Skeleton } from "../ui/kit";
import { ChatAvatar } from "./channel-mark";
import {
  attachmentLabel,
  clockTime,
  composerState,
  dayGroups,
  hasMedia,
  readThread,
  sendTeamReply,
  sendReaction,
  sendText,
  TEAM_CHAT_LABEL,
  threadKey,
  type ChatChannel,
  type ChatDetail,
  type ChatMessage,
  type ChatThread,
} from "./chats-client";
import { Composer, deliver, notSent, type Delivery } from "./chat-composer";
import styles from "./chats.module.css";
import { MessageMedia } from "./message-media";
import { MessageMenu, useBubbleTouch } from "./message-menu";
import { Ticks } from "./ticks";
import { useLeadLink } from "../leads/use-lead-link";

// The open chat reads again every 10 s while in view (a shared server).
const POLL_MS = 10 * 1000;
const MIN_GAP_MS = 5 * 1000;
const SENDING_EVERY_MS = 2 * 1000;
const SENDING_FOR_MS = 60 * 1000;
const STICK_PX = 96;
/** How long the day stays over the messages once they stop moving. */
const DAY_SHOWS_MS = 900;
/** A day line moved further than this from its own place covers a message. */
const DAY_REST_PX = 14;

const AUTO: Record<string, string> = {
  first_reply: "Automatic first reply",
  out_of_hours: "Automatic after-hours reply",
  comment_reply: "Private reply to their comment",
  ai: "AI reply",
};

const ATTACHMENT_ICONS: Record<string, typeof Paperclip> = {
  image: ImageIcon,
  video: Video,
  audio: Mic,
  document: FileText,
  file: FileText,
  sticker: Sticker,
  location: MapPin,
  share: ExternalLink,
  story_reply: Camera,
  story_mention: Camera,
  reaction: Smile,
};

/** The message being answered, small, above the answer. */
export function Quote({ of }: { of: NonNullable<ChatMessage["replyTo"]> }) {
  return (
    <span className={styles.quote}>
      <strong>{of.direction === "out" ? (of.by ?? "You") : "They said"}</strong>
      <span>{of.text || attachmentLabel(of.kind) || "Message"}</span>
    </span>
  );
}

function Bubble({
  channel,
  message,
  first,
  last,
  onRetry,
  callLink,
  onMenu,
  onReply,
}: {
  channel: ChatChannel;
  message: ChatMessage;
  first: boolean;
  last: boolean;
  /** A written message that didn't go: send the same words again. */
  onRetry?: () => void;
  /** An automatic message that didn't go: reach the lead by phone instead. */
  callLink?: ReturnType<ReturnType<typeof useLeadLink>>;
  /** Reactions, Reply and Copy; none where the chat can't take them. */
  onMenu?: () => void;
  onReply?: () => void;
}) {
  const touch = useBubbleTouch(onMenu ? { onMenu, onReply } : null);
  const media = !message.localUrl && hasMedia(message);
  const attachment = media ? null : attachmentLabel(message.kind);
  const Icon = ATTACHMENT_ICONS[message.kind] ?? Paperclip;
  const out = message.direction === "out";
  const who = message.auto
    ? (AUTO[message.auto] ?? "Automatic reply")
    : out
      ? (message.by ?? null)
      : null;
  return (
    <li
      className={styles.bubbleRow}
      data-dir={message.direction}
      data-first={first || undefined}
      data-last={last || undefined}
    >
      <div
        className={styles.bubble}
        data-failed={message.status === "failed" || undefined}
        data-reacted={message.reactions?.length ? "" : undefined}
        data-holds={onMenu ? "" : undefined}
        {...touch}
      >
        {onMenu ? (
          <button
            data-sx-feature="chats_message_menu"
            type="button"
            className={styles.bubbleMore}
            aria-label="Message options"
            aria-haspopup="dialog"
            onClick={onMenu}
          >
            <ChevronDown size={16} aria-hidden="true" />
          </button>
        ) : null}
        {message.replyTo ? <Quote of={message.replyTo} /> : null}
        {message.localUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- a photo still on this phone
          <img className={styles.localPhoto} src={message.localUrl} alt="" />
        ) : null}
        {message.kind === "comment" ? (
          <span className={styles.bubbleTag}>Comment on your post</span>
        ) : null}
        {message.template ? (
          <span className={styles.bubbleTag}>Template</span>
        ) : null}
        {media ? <MessageMedia channel={channel} message={message} /> : null}
        {attachment ? (
          <span className={styles.attachment}>
            <Icon size={16} aria-hidden="true" />
            {attachment}
          </span>
        ) : null}
        {message.text ? (
          <p className={styles.bubbleText}>{message.text}</p>
        ) : null}
        {!message.text && !attachment && !media ? (
          <p className={styles.bubbleText} data-quiet>
            {message.kind === "comment"
              ? "(comment removed)"
              : "A message this app can't show"}
          </p>
        ) : null}
        <span className={styles.bubbleMeta}>
          {who ? <span className={styles.bubbleWho}>{who}</span> : null}
          {message.humanAgent ? <span>Answered personally</span> : null}
          {message.status === "queued" ? (
            <span className={styles.sending}>Sending…</span>
          ) : (
            <time dateTime={message.at}>{clockTime(message.at)}</time>
          )}
          {out ? <Ticks status={message.status} size={14} /> : null}
        </span>
        {message.reactions?.length ? (
          <span
            className={styles.reactions}
            aria-label={`Reactions: ${message.reactions.map((each) => each.emoji).join(" ")}`}
          >
            {message.reactions.map((each) => each.emoji).join("")}
          </span>
        ) : null}
      </div>
      {message.status === "failed" ? (
        <p className={styles.failedLine}>
          Not sent{message.error ? `: ${message.error}` : "."}
          {onRetry ? (
            <button
              data-sx-feature="chats_thread_send_again"
              type="button"
              className={styles.retryButton}
              onClick={onRetry}
            >
              <RotateCcw size={13} aria-hidden="true" />
              Send again
            </button>
          ) : callLink ? (
            <Link
              data-sx-feature="chats_thread_call_instead"
              className={styles.retryButton}
              {...callLink}
            >
              <Phone size={13} aria-hidden="true" />
              Call instead
            </Link>
          ) : null}
        </p>
      ) : null}
    </li>
  );
}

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

export function ThreadView({
  thread,
  leadShown = false,
  onLead,
  onBack,
  onChanged,
  onSeen,
}: {
  thread: Pick<
    ChatThread,
    "key" | "channel" | "leadId" | "accountId" | "waId"
  > &
    Partial<Pick<ChatThread, "leadName" | "place" | "binned">>;
  /** The lead's panel is open beside the chat. */
  leadShown?: boolean;
  /** Show or hide the lead (a sheet on phones). */
  onLead?: () => void;
  onBack: () => void;
  /** Something was sent: the list reads again. */
  onChanged: () => void;
  /** Read up to this message (its time) while on screen: the read mark. */
  onSeen?: (at: string, accountId: string | null) => void;
}) {
  const leadLink = useLeadLink();
  const [detail, setDetail] = useState<ChatDetail | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // Messages on their way, oldest first, under the ones the server has.
  const [pending, setPending] = useState<ChatMessage[]>([]);
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const { channel, leadId, accountId, waId } = thread;
  const findingTeamChat = !leadId && !waId && thread.leadName === undefined;

  const [menu, setMenu] = useState<ChatMessage | null>(null);
  const [quote, setQuote] = useState<ChatMessage | null>(null);
  const [round, setRound] = useState(0);
  const again = () => setRound((value) => value + 1);
  // A read that started before a send must not undo the sent message: each
  // send moves the epoch on, and older answers are dropped (orchestrator's
  // dev pass, 20 Oct: the new bubble vanished until a later poll).
  const epoch = useRef(0);
  const readAt = useRef(0);

  useEffect(() => {
    if (findingTeamChat) return;
    const controller = new AbortController();
    const started = epoch.current;
    readAt.current = Date.now();
    readThread({ channel, leadId, accountId, waId }, controller.signal)
      .then((next) => {
        if (started !== epoch.current) return;
        setDetail(next);
        setFailed(next ? null : "This chat isn't here any more.");
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setFailed(
          reason instanceof LeadsError
            ? reason.message
            : "This chat didn't load. Try again.",
        );
      });
    return () => controller.abort();
  }, [channel, leadId, accountId, waId, findingTeamChat, round]);

  // New messages while it is open: every 10 s in view, none while hidden, and
  // once on coming back (at most every 5 s).
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible")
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
      if (document.visibilityState === "visible")
        setRound((value) => value + 1);
    }, SENDING_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [sending]);

  // The newest message on screen is read (while the page is in view).
  const seenRef = useRef(onSeen);
  useEffect(() => {
    seenRef.current = onSeen;
  });
  const newest = detail?.messages[detail.messages.length - 1]?.at ?? null;
  const shownAccount = detail?.accountId ?? null;
  useEffect(() => {
    if (newest && document.visibilityState === "visible")
      seenRef.current?.(newest, shownAccount);
  }, [newest, shownAccount]);

  const count = (detail?.messages.length ?? 0) + pending.length;
  useLayoutEffect(() => {
    const box = scroller.current;
    if (box && stick.current) box.scrollTop = box.scrollHeight;
  }, [count]);

  const phone = useOnPhone();
  const loaded = detail !== null;
  // On a phone the keyboard opening or the reply box growing takes room from the
  // messages, and a photo or file fills its bubble once it has loaded: the
  // newest stays in view, as on WhatsApp.
  useEffect(() => {
    const box = scroller.current;
    if (!phone || !box || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => {
      if (stick.current) box.scrollTop = box.scrollHeight;
    });
    watch.observe(box);
    for (const child of Array.from(box.children)) watch.observe(child);
    return () => watch.disconnect();
  }, [phone, loaded, count]);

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
    stick.current =
      box.scrollHeight - box.scrollTop - box.clientHeight < STICK_PX;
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

  const messages = [...(detail?.messages ?? []), ...pending];
  const delivery: Delivery = {
    inTurn: (send) => {
      const turn = line.current.then(send);
      line.current = turn.catch(() => undefined);
      return turn;
    },
    onPending: (message) => {
      epoch.current += 1;
      stick.current = true;
      setPending((now) => [...now, message]);
    },
    onSent: (next, id) => {
      epoch.current += 1;
      if (id) setPending((now) => now.filter((one) => one.id !== id));
      if (next) setDetail(next);
      onChanged();
    },
    onGone: (id) => {
      epoch.current += 1;
      setPending((now) => now.filter((one) => one.id !== id));
    },
  };
  // Holding or swiping a message on a phone, where the server takes it.
  const can = phone && leadId ? (detail?.can ?? []) : [];
  const answers = can.includes("replies");
  const reacts = can.includes("reactions");
  const react = (message: ChatMessage, emoji: string) => {
    if (!leadId) return;
    const turn = ++epoch.current;
    const show = (reactions: ChatMessage["reactions"]) =>
      setDetail((now) =>
        now
          ? {
              ...now,
              messages: now.messages.map((each) =>
                each.id === message.id ? { ...each, reactions } : each,
              ),
            }
          : now,
      );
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
  const sendReply =
    detail && (leadId || waId)
      ? (words: string, replyToId?: string) =>
          leadId
            ? sendText(leadId, detail, words, replyToId)
            : sendTeamReply(thread, words)
      : null;
  const retry = (words: string) => {
    // One more tap while it goes again doesn't send it twice.
    if (!detail || !sendReply || pending.some((one) => one.text === words))
      return;
    if (waId && !composerState(detail).canWrite) return;
    deliver(sendReply, words, delivery).catch(notSent);
  };
  // Undefined while the list loads; empty when the chat is older than it.
  const name = thread.leadName;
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
            <strong>
              {/* A long name slides to its end on a phone, never cut. */}
              {phone ? (
                <SlideText>{name || "This chat"}</SlideText>
              ) : (
                name || "This chat"
              )}
            </strong>
          )}
          <small>
            {waId ? (
              TEAM_CHAT_LABEL
            ) : phone ? (
              <SlideText>
                {placeWords(detail?.place ?? thread.place, true)}
              </SlideText>
            ) : (
              placeWords(detail?.place ?? thread.place, leadShown)
            )}
          </small>
        </span>
        {thread.binned ? (
          <span className={styles.channelTag}>In the Bin</span>
        ) : null}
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
      </header>
      <div
        ref={scroller}
        className={styles.messages}
        onScroll={onScroll}
        aria-live="polite"
        aria-busy={!detail && !failed}
      >
        {detail ? (
          <ol className={styles.days}>
            {dayGroups(messages).map((group) => (
              <li key={group.day}>
                <p className={styles.dayLine} data-day="">
                  <span>{group.day}</span>
                </p>
                <ol className={styles.bubbles}>
                  {group.items.map((item) => (
                    <Bubble
                      key={item.message.id}
                      channel={channel}
                      message={item.message}
                      first={item.first}
                      last={item.last}
                      {...((answers || reacts) &&
                      !pending.includes(item.message) &&
                      item.message.status !== "failed"
                        ? {
                            onMenu: () => setMenu(item.message),
                            ...(answers
                              ? { onReply: () => setQuote(item.message) }
                              : {}),
                          }
                        : {})}
                      onRetry={
                        item.message.direction === "out" &&
                        item.message.status === "failed" &&
                        item.message.kind === "text" &&
                        item.message.text &&
                        !item.message.auto &&
                        (!waId || composerState(detail).canWrite)
                          ? () => retry(item.message.text ?? "")
                          : undefined
                      }
                      callLink={
                        leadId && item.message.auto
                          ? leadLink(leadId, true)
                          : undefined
                      }
                    />
                  ))}
                </ol>
              </li>
            ))}
          </ol>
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
      {detail && sendReply ? (
        <Composer
          detail={detail}
          leadId={leadId}
          leadName={name}
          draftKey={`chat:${leadId ? threadKey(channel, leadId, detail.accountId) : thread.key}`}
          sendReply={sendReply}
          quote={quote}
          onQuoteDone={() => setQuote(null)}
          {...delivery}
        />
      ) : (
        <div className={styles.composer} aria-hidden="true">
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
