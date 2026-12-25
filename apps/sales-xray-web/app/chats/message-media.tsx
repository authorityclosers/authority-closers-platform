"use client";

/**
 * A message's photo, voice note, video or file, shown in the bubble
 * (orchestrator, 20 Oct: attachments shown, not just named). The file comes
 * from Meta through Sales Xray when the chat is open (/v1/lead-desk/chats/
 * media): never stored, never Meta's own link, and nothing reads it on the
 * way. Each kind keeps a fixed size while it loads, so the chat doesn't jump.
 * One that doesn't show asks why first: a file Meta no longer has says so; on a
 * weak line it is only one more try away (24 Dec 2026).
 */

import { Download, FileText, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { LeadsError } from "../leads/leads-client";
import { SlideText } from "../report-library/call-parts";
import { Sheet } from "../ui/sheet";
import {
  fileSize,
  hasMedia,
  mediaUrl,
  readMediaInfo,
  type ChatChannel,
  type ChatMessage,
  type MediaInfo,
} from "./chats-client";
import styles from "./chats.module.css";

/** Why a file doesn't show: it is gone for good, or it just didn't load. */
type Trouble = "gone" | "line" | null;

const whyNot = (reason: unknown): Trouble =>
  reason instanceof LeadsError && [404, 410].includes(reason.status)
    ? "gone"
    : "line";

function useTrouble(channel: ChatChannel, message: ChatMessage) {
  const [trouble, setTrouble] = useState<Trouble>(null);
  const [round, setRound] = useState(0);
  return {
    trouble,
    round,
    setTrouble,
    ask: () =>
      void readMediaInfo(channel, message.id).then(
        () => setTrouble("line"),
        (reason: unknown) => setTrouble(whyNot(reason)),
      ),
    again: () => {
      setTrouble(null);
      setRound((now) => now + 1);
    },
  };
}

function Missing({
  label,
  message,
  trouble,
  onAgain,
}: {
  label: string;
  message: ChatMessage;
  trouble: Exclude<Trouble, null>;
  onAgain: () => void;
}) {
  return (
    <span className={styles.attachment}>
      <FileText size={16} aria-hidden="true" />
      <span>
        {trouble === "line"
          ? `${label} didn't load.`
          : message.direction === "out"
            ? `${label} is no longer kept.`
            : `${label} is no longer kept. Ask them to send it again.`}
      </span>
      {trouble === "line" ? (
        <button
          data-sx-feature="chats_message_media_again"
          type="button"
          className={styles.mediaRetry}
          onClick={onAgain}
        >
          <RotateCcw size={14} aria-hidden="true" />
          Try again
        </button>
      ) : null}
    </span>
  );
}

function Photo({
  channel,
  message,
  sticker,
}: {
  channel: ChatChannel;
  message: ChatMessage;
  sticker: boolean;
}) {
  const { trouble, round, ask, again } = useTrouble(channel, message);
  const [open, setOpen] = useState(false);
  const label = sticker ? "Sticker" : "Photo";
  if (trouble)
    return (
      <Missing
        label={label}
        message={message}
        trouble={trouble}
        onAgain={again}
      />
    );
  return (
    <>
      <button
        data-sx-feature="chats_message_media_async"
        type="button"
        className={sticker ? styles.mediaSticker : styles.mediaPhoto}
        aria-label={`Open the ${label.toLowerCase()}`}
        onClick={() => setOpen(true)}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- a private, signed-in file, not a static asset */}
        <img
          key={round}
          src={mediaUrl(channel, message.id, { preview: !sticker })}
          alt={message.text ? `${label}: ${message.text}` : label}
          loading="lazy"
          decoding="async"
          onError={ask}
        />
      </button>
      {sticker ? null : (
        <Sheet
          data-sx-feature="chats_message_media_sheet"
          open={open}
          onClose={() => setOpen(false)}
          title={label}
          hideTitle
        >
          <div className={styles.mediaViewer}>
            {/* eslint-disable-next-line @next/next/no-img-element -- as above */}
            <img src={mediaUrl(channel, message.id)} alt={label} />
          </div>
        </Sheet>
      )}
    </>
  );
}

/** A player passed by while scrolling reads nothing. */
const LOOKED_AT_MS = 300;

/**
 * True once a player has been looked at: only then does it read the file's
 * start, for its length and first picture. In a chat full of voice notes the
 * ones out of view cost nothing.
 */
function useLookedAt(shown: boolean) {
  const player = useRef<HTMLAudioElement & HTMLVideoElement>(null);
  const [looked, setLooked] = useState(false);
  useEffect(() => {
    const target = player.current;
    if (looked || !shown || !target) return;
    if (typeof IntersectionObserver === "undefined") return;
    let timer = 0;
    const watch = new IntersectionObserver((entries) => {
      window.clearTimeout(timer);
      if (entries.at(-1)?.isIntersecting)
        timer = window.setTimeout(() => setLooked(true), LOOKED_AT_MS);
    });
    watch.observe(target);
    return () => {
      window.clearTimeout(timer);
      watch.disconnect();
    };
  }, [looked, shown]);
  return { player, preload: looked ? "metadata" : "none" } as const;
}

function Player({
  channel,
  message,
  video,
}: {
  channel: ChatChannel;
  message: ChatMessage;
  video: boolean;
}) {
  const { trouble, ask, again } = useTrouble(channel, message);
  const { player, preload } = useLookedAt(!trouble);
  const label = video ? "Video" : "Voice note";
  if (trouble)
    return (
      <Missing
        label={label}
        message={message}
        trouble={trouble}
        onAgain={again}
      />
    );
  return video ? (
    <video
      ref={player}
      data-sx-feature="chats_message_media_video"
      className={styles.mediaVideo}
      src={mediaUrl(channel, message.id)}
      controls
      playsInline
      preload={preload}
      aria-label={label}
      onError={ask}
    />
  ) : (
    <audio
      ref={player}
      data-sx-feature="chats_message_media_audio"
      className={styles.mediaAudio}
      src={mediaUrl(channel, message.id)}
      controls
      preload={preload}
      aria-label={label}
      onError={ask}
    />
  );
}

function FileChip({
  channel,
  message,
}: {
  channel: ChatChannel;
  message: ChatMessage;
}) {
  const [info, setInfo] = useState<MediaInfo | null>(null);
  const { trouble, round, setTrouble, again } = useTrouble(channel, message);
  useEffect(() => {
    const controller = new AbortController();
    readMediaInfo(channel, message.id, controller.signal)
      .then(setInfo)
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setTrouble(whyNot(reason));
      });
    return () => controller.abort();
  }, [channel, message.id, round, setTrouble]);
  const name =
    message.filename ??
    info?.name ??
    (message.kind === "document" ? "Document" : "File");
  const size = fileSize(info?.size ?? null);
  if (trouble)
    return (
      <Missing
        label={message.filename ?? "File"}
        message={message}
        trouble={trouble}
        onAgain={again}
      />
    );
  return (
    <a
      data-sx-feature="chats_message_media_file"
      className={styles.fileChip}
      href={mediaUrl(channel, message.id)}
      download={message.filename ?? info?.name ?? undefined}
    >
      <FileText size={20} aria-hidden="true" />
      <span>
        <strong>
          <SlideText>{name}</SlideText>
        </strong>
        <small>{size ?? " "}</small>
      </span>
      <Download size={16} aria-hidden="true" />
    </a>
  );
}

/** The file part of a bubble; nothing for a message without one. */
export function MessageMedia({
  channel,
  message,
}: {
  channel: ChatChannel;
  message: ChatMessage;
}) {
  if (!hasMedia(message)) return null;
  switch (message.kind) {
    case "image":
    case "sticker":
      return (
        <Photo
          channel={channel}
          message={message}
          sticker={message.kind === "sticker"}
        />
      );
    case "audio":
    case "video":
      return (
        <Player
          channel={channel}
          message={message}
          video={message.kind === "video"}
        />
      );
    default:
      return <FileChip channel={channel} message={message} />;
  }
}
