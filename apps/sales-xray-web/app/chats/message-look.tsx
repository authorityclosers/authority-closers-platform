"use client";

/**
 * A message as the customer will get it: the file, the place, the words with
 * their link, and the answers to tap. The same look before Send, on the shelf
 * in Settings and under an answer that stands ready.
 */

import {
  AtSign,
  CalendarCheck,
  Clock,
  FileText,
  Globe,
  Image as ImageIcon,
  Link2,
  List,
  MapPin,
  MessageCircleQuestion,
  Reply,
  Star,
  Type,
  Video,
  Wallet,
  X,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { fileSize } from "./chats-client";
import styles from "./things.module.css";
import {
  asList,
  fileUrl,
  OPEN_WORDS,
  written,
  type Choice,
  type Thing,
} from "./things-client";

/** The things every shelf starts with, each by its own sign. */
const OWN: Record<string, LucideIcon> = {
  hours: Clock,
  website: Globe,
  instagram: AtSign,
  reviews: Star,
  booking: CalendarCheck,
  pay: Wallet,
};
const FILES: Record<string, LucideIcon> = { image: ImageIcon, video: Video };
const KINDS: Record<Thing["kind"], LucideIcon> = {
  file: FileText,
  link: Link2,
  place: MapPin,
  text: Type,
};

export function ThingIcon({
  thing,
  size = 20,
}: {
  thing: Pick<Thing, "id" | "kind" | "file" | "question" | "takes">;
  size?: number;
}) {
  const kind =
    thing.file?.kind ?? (thing.takes?.length === 1 && thing.takes[0]);
  const Icon = thing.question
    ? MessageCircleQuestion
    : (OWN[thing.id] ?? ((kind && FILES[kind]) || KINDS[thing.kind]));
  return <Icon size={size} strokeWidth={1.9} aria-hidden="true" />;
}

function TheFile({ file }: { file: NonNullable<Thing["file"]> }) {
  if (file.kind === "image")
    return (
      // eslint-disable-next-line @next/next/no-img-element -- the company's own file, behind its sign-in
      <img
        className={styles.picture}
        src={file.src ?? fileUrl(file.id)}
        alt=""
      />
    );
  if (file.kind === "video")
    return (
      <video
        className={styles.picture}
        src={fileUrl(file.id)}
        preload="metadata"
        controls
        playsInline
        aria-label={file.filename}
      />
    );
  return (
    <span className={styles.paper}>
      <FileText size={24} strokeWidth={1.9} aria-hidden="true" />
      <span>
        <strong>{file.filename}</strong>
        <small>{fileSize(file.size)}</small>
      </span>
    </span>
  );
}

/** The answers under a message, as WhatsApp draws them: up to three buttons, or
 *  one that opens a list. */
export function Answers({
  choices,
  opens = OPEN_WORDS,
  list = asList(choices),
  onDrop,
}: {
  choices: Pick<Choice, "title" | "line">[];
  opens?: string | null;
  list?: boolean;
  /** Before it is sent: each can be taken away. */
  onDrop?: (at: number) => void;
}) {
  if (!choices.length) return null;
  return (
    <ul className={styles.answers} aria-label="Answers they can tap">
      {list ? (
        <li>
          <List size={16} aria-hidden="true" />
          {opens || OPEN_WORDS}
        </li>
      ) : null}
      {choices.map((one, at) => (
        <li key={at} data-row={list ? "" : undefined}>
          {list ? null : <Reply size={16} aria-hidden="true" />}
          <span>
            {one.title}
            {one.line ? <small>{one.line}</small> : null}
          </span>
          {onDrop ? (
            <button
              data-sx-feature="chats_things_answer_drop"
              type="button"
              aria-label={`Take “${one.title}” away`}
              onClick={() => onDrop(at)}
            >
              <X size={16} aria-hidden="true" />
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function MessageLook({
  words,
  thing,
  choices = [],
  onDrop,
  children,
}: {
  words: string;
  thing: Thing | null;
  choices?: Choice[];
  onDrop?: (at: number) => void;
  /** Instead of the words: the box to change them. */
  children?: ReactNode;
}) {
  const { pin, body } = written(words, thing, choices);
  const fixed = thing && !thing.file ? thing.fixed : null;
  return (
    <div className={styles.look}>
      {thing?.file ? <TheFile file={thing.file} /> : null}
      {pin && thing?.place ? (
        <span className={styles.paper}>
          <MapPin size={24} strokeWidth={1.9} aria-hidden="true" />
          <span>
            <strong>{thing.place.name}</strong>
            <small>{thing.place.address || "On the map"}</small>
          </span>
        </span>
      ) : null}
      {children}
      {children ? (
        fixed && !pin ? (
          <p className={styles.fixed}>{fixed}</p>
        ) : null
      ) : body ? (
        <p>{body}</p>
      ) : null}
      <Answers choices={choices} onDrop={onDrop} />
    </div>
  );
}
