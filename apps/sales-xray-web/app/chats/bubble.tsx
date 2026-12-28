"use client";

/**
 * One message, as people know it from WhatsApp: what it answers, its photo or
 * file, its words with links and phone numbers to tap, the time and its ticks.
 * One that didn't go says why under it, with one tap to send it again.
 */

import {
  Camera,
  ChevronDown,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  MapPin,
  Mic,
  Paperclip,
  Pencil,
  Phone,
  RotateCcw,
  Sticker,
  Trash2,
  UserRound,
  Video,
} from "lucide-react";
import Link from "next/link";
import { Fragment, type ReactNode } from "react";

import type { useLeadLink } from "../leads/use-lead-link";
import {
  attachmentLabel,
  clockTime,
  hasMedia,
  notSentWords,
  type ChatChannel,
  type ChatMessage,
} from "./chats-client";
import styles from "./chats.module.css";
import { Answers } from "./message-look";
import { MessageMedia } from "./message-media";
import { useBubbleTouch } from "./message-menu";
import { Ticks } from "./ticks";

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
  contacts: UserRound,
  share: ExternalLink,
  story_reply: Camera,
  story_mention: Camera,
};

/** What came in without being a message of theirs. */
const WHAT: Record<string, string> = {
  form: "Form",
  order: "Order",
  edit: "Edited message",
  number: "New number",
};

/** What WhatsApp keeps to itself, and what to do about it. */
const UNSHOWN: Record<string, string> = {
  poll: "They sent a poll. WhatsApp doesn't pass it on: ask them to write it.",
  unshown:
    "They edited a message or sent something WhatsApp doesn't pass on. Ask them what changed.",
  revoked: "They deleted a message. WhatsApp doesn't say which one.",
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

const LINKS =
  /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+\.[^\s<>"']+|\+?\d[\d\s().-]{8,16}\d)/gi;

/** The words, with their links and phone numbers to tap. */
export function linked(text: string) {
  return text.split(LINKS).map((piece, at) => {
    if (at % 2 === 0) return <Fragment key={at}>{piece}</Fragment>;
    if (/^(https?:|www\.)/i.test(piece)) {
      // The full stop after a link ends the sentence, not the address.
      const address = piece.replace(/[.,;:!?)\]]+$/, "");
      return (
        <Fragment key={at}>
          <a
            data-sx-feature="chats_message_link"
            href={/^www\./i.test(address) ? `https://${address}` : address}
            target="_blank"
            rel="noopener noreferrer"
          >
            {address}
          </a>
          {piece.slice(address.length)}
        </Fragment>
      );
    }
    const digits = piece.replace(/\D/g, "");
    // Ten to thirteen digits are a phone number; a price or a date isn't.
    if (
      digits.length < 10 ||
      digits.length > 13 ||
      /\d{1,2}[-.]\d{1,2}[-.]\d{4}/.test(piece)
    )
      return <Fragment key={at}>{piece}</Fragment>;
    return (
      <a
        key={at}
        data-sx-feature="chats_message_phone"
        href={`tel:${piece.trim().startsWith("+") ? "+" : ""}${digits}`}
      >
        {piece}
      </a>
    );
  });
}

/** Words between stars that touch them, as WhatsApp writes bold: no letter or
 *  digit of any script stands against the stars outside. The end of an emoji
 *  (U+FE0F, U+20E3) counts as a mark, and is none here. */
const BOLD =
  /(^|[^\p{L}\p{M}\p{N}*]|\uFE0F|\u20E3)\*([^\s*](?:[^*\n]*[^\s*])?)\*(?=$|[^\p{L}\p{M}\p{N}*])/gu;

/** The words as WhatsApp shows them: bold where they wrote *words*. */
function written(text: string) {
  const links = [...text.matchAll(LINKS)].map(
    (link) => [link.index, link.index + link[0].length] as const,
  );
  const out: ReactNode[] = [];
  let from = 0;
  for (const found of text.matchAll(BOLD)) {
    const star = found.index + found[1].length;
    const close = found.index + found[0].length - 1;
    // A star in the middle of a link is the link's own.
    if (
      links.some(
        ([start, end]) =>
          (start < star && star < end) ||
          (start < close && /[^.,;:!?)\]]/.test(text.slice(close + 1, end))),
      )
    )
      continue;
    out.push(
      <Fragment key={star}>{linked(text.slice(from, star))}</Fragment>,
      <strong key={`b${star}`}>{linked(found[2])}</strong>,
    );
    from = found.index + found[0].length;
  }
  return [...out, <Fragment key="end">{linked(text.slice(from))}</Fragment>];
}

/** A place they sent: its name, and the map one tap away. */
function Place({ message }: { message: ChatMessage }) {
  const { place, text } = message;
  const where = place ? `${place.latitude},${place.longitude}` : text;
  const name = place?.name || (place ? null : text) || "Location";
  const words = (
    <>
      <MapPin size={20} aria-hidden="true" />
      <span>
        <strong>{name}</strong>
        <small>{place?.address || (where ? "Open the map" : "")}</small>
      </span>
    </>
  );
  return where ? (
    <a
      data-sx-feature="chats_message_place"
      className={styles.fileChip}
      href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(where)}`}
      target="_blank"
      rel="noopener noreferrer"
    >
      {words}
      <ExternalLink size={16} aria-hidden="true" />
    </a>
  ) : (
    <span className={styles.fileChip}>{words}</span>
  );
}

/** A contact they sent: the name, and each number to call. */
function Contacts({ message }: { message: ChatMessage }) {
  return (message.contacts ?? []).map((contact, at) => (
    <span key={at} className={styles.contact}>
      <strong>
        <UserRound size={18} aria-hidden="true" />
        {/* One without a name is named by its number, which stands below. */}
        {contact.name && !contact.phones?.includes(contact.name)
          ? contact.name
          : "Contact"}
      </strong>
      {[...new Set(contact.phones)].map((phone) => (
        <a
          key={phone}
          data-sx-feature="chats_message_contact_call"
          href={`tel:${phone.replace(/[^\d+]/g, "")}`}
        >
          {phone}
        </a>
      ))}
    </span>
  ));
}

export type BubbleActs = {
  /** One that didn't go: once more, as it was. */
  onRetry?: () => void;
  /** Held for a price, day or promise: back into the box, or (the owner) as it is. */
  onCorrect?: () => void;
  onAsItIs?: () => void;
  /** Taken back before it went. */
  onRemove?: () => void;
  /** An automatic message that didn't go: reach the lead by phone instead. */
  callLink?: ReturnType<ReturnType<typeof useLeadLink>>;
  /** Held by the outreach limits: the lead's page can send past them. */
  leadLink?: ReturnType<ReturnType<typeof useLeadLink>>;
  /** Reactions, Reply and Copy; none where the chat can't take them. */
  onMenu?: () => void;
  onReply?: () => void;
};

export function Bubble({
  channel,
  message,
  first,
  last,
  fresh = false,
  onRetry,
  onCorrect,
  onAsItIs,
  onRemove,
  callLink,
  leadLink,
  onMenu,
  onReply,
}: {
  channel: ChatChannel;
  message: ChatMessage;
  first: boolean;
  last: boolean;
  /** Came while the chat was open: it rises into its place. */
  fresh?: boolean;
} & BubbleActs) {
  const touch = useBubbleTouch(onMenu ? { onMenu, onReply } : null);
  const gone = message.deleted;
  const what = message.what && !gone ? WHAT[message.what] : undefined;
  const place = !gone && message.kind === "location";
  const cards = message.kind === "contacts" && !!message.contacts?.length;
  const media =
    !gone && !message.localUrl && !message.local && !place && hasMedia(message);
  // Its words and what it answers keep to the picture's width.
  const pictured =
    media && (message.kind === "image" || message.kind === "video");
  const unshown =
    message.direction === "in" && message.what
      ? UNSHOWN[message.what]
      : undefined;
  const attachment =
    gone || what || unshown || media || place || cards || message.localUrl
      ? null
      : (message.filename ?? attachmentLabel(message.kind));
  const Icon = ATTACHMENT_ICONS[message.kind] ?? Paperclip;
  const out = message.direction === "out";
  const failed = message.status === "failed";
  const local = message.local;
  const who = message.auto
    ? (AUTO[message.auto] ?? "Automatic reply")
    : out
      ? (message.by ?? null)
      : null;
  // A reaction whose message isn't here: a quiet line, never a message.
  if (message.kind === "reaction")
    return message.text ? (
      <li className={styles.quietLine}>
        {out ? "You reacted" : "They reacted"} {message.text}
      </li>
    ) : null;
  return (
    <li
      className={styles.bubbleRow}
      data-dir={message.direction}
      data-first={first || undefined}
      data-last={last || undefined}
      data-fresh={fresh ? "" : undefined}
      data-message={message.id}
    >
      <div
        className={styles.bubble}
        data-failed={failed || undefined}
        data-reacted={message.reactions?.length ? "" : undefined}
        data-pictured={pictured ? "" : undefined}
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
        {what ? <span className={styles.bubbleTag}>{what}</span> : null}
        {media ? <MessageMedia channel={channel} message={message} /> : null}
        {place ? <Place message={message} /> : null}
        {cards ? <Contacts message={message} /> : null}
        {attachment ? (
          <span className={styles.attachment}>
            <Icon size={16} aria-hidden="true" />
            <span>{attachment}</span>
          </span>
        ) : null}
        {/* A contact card says its name itself. */}
        {message.text && !place && !cards ? (
          <p className={styles.bubbleText}>
            {written(message.text)}
            {/* The row of our list they tapped, as they read it. */}
            {message.line && !out ? (
              <small className={styles.bubbleLine}>{message.line}</small>
            ) : null}
          </p>
        ) : null}
        {!message.text &&
        !attachment &&
        !media &&
        !place &&
        !cards &&
        !message.localUrl ? (
          <p className={styles.bubbleText} data-quiet>
            {gone
              ? out
                ? "You deleted this message"
                : "They deleted this message"
              : message.kind === "comment"
                ? "(comment removed)"
                : (unshown ?? "A message this app can't show")}
          </p>
        ) : null}
        <span className={styles.bubbleMeta}>
          {who ? <span className={styles.bubbleWho}>{who}</span> : null}
          {message.humanAgent ? <span>Answered personally</span> : null}
          {local?.stuck ? (
            <span>{local.line ? "Trying again" : "Waiting for internet"}</span>
          ) : null}
          {local?.state === "ask" ? <span>Not sent yet</span> : null}
          {message.edited ? <span>Edited</span> : null}
          <time dateTime={message.at}>{clockTime(message.at)}</time>
          {out && !gone ? (
            <Ticks
              status={message.played ? "played" : message.status}
              size={14}
            />
          ) : null}
        </span>
        {out && !gone && message.options?.length ? (
          <Answers
            choices={message.options.map((one) => ({
              title: one.title,
              line: one.line ?? undefined,
            }))}
            opens={message.opens}
            list={Boolean(message.opens)}
          />
        ) : null}
        {message.reactions?.length ? (
          <span
            className={styles.reactions}
            aria-label={`Reactions: ${message.reactions.map((each) => each.emoji).join(" ")}`}
          >
            {message.reactions.map((each) => each.emoji).join("")}
          </span>
        ) : null}
      </div>
      {failed || local?.state === "ask" ? (
        <p
          className={styles.failedLine}
          data-ask={failed && !local?.held ? undefined : ""}
          data-held={local?.held ? "" : undefined}
          role={local && failed ? "alert" : undefined}
        >
          {failed ? (
            <span>
              {local?.held ? message.error : notSentWords(message.error)}
            </span>
          ) : message.error ? (
            // Somebody answered them meanwhile: read that first.
            <span role="status">{message.error}</span>
          ) : null}
          {onCorrect ? (
            <button
              data-sx-feature="say_held_correct"
              type="button"
              className={styles.retryButton}
              onClick={onCorrect}
            >
              <Pencil size={13} aria-hidden="true" />
              Correct it
            </button>
          ) : null}
          {onAsItIs ? (
            <button
              data-sx-feature="say_held_as_it_is"
              type="button"
              className={styles.retryButton}
              onClick={onAsItIs}
            >
              Send as it is
            </button>
          ) : null}
          {onRetry ? (
            <button
              data-sx-feature="chats_thread_send_again"
              type="button"
              className={styles.retryButton}
              onClick={onRetry}
            >
              <RotateCcw size={13} aria-hidden="true" />
              {failed ? "Send again" : "Send now"}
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
          {leadLink ? (
            <Link
              data-sx-feature="chats_thread_limits_lead"
              className={styles.retryButton}
              {...leadLink}
            >
              <UserRound size={13} aria-hidden="true" />
              Open the lead
            </Link>
          ) : null}
          {onRemove ? (
            <button
              data-sx-feature="chats_thread_remove"
              type="button"
              className={styles.retryButton}
              data-quiet=""
              onClick={onRemove}
            >
              <Trash2 size={13} aria-hidden="true" />
              Remove
            </button>
          ) : null}
        </p>
      ) : null}
    </li>
  );
}
