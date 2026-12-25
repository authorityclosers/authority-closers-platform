"use client";

/**
 * A message as the person will see it in their WhatsApp: on the chat's paper,
 * in a white bubble with its tail and time, the buttons under it. Every place
 * that writes, lists or picks a template shows this one.
 */
import { FileText, Image as Picture, Play, Reply } from "lucide-react";
import { Fragment, type ReactNode } from "react";

import styles from "./wa-templates.module.css";

const STYLED =
  /(https?:\/\/[^\s]+|\*[^*\n]+\*|(?<![\p{L}\p{N}])_[^_\n]+_(?![\p{L}\p{N}])|~[^~\n]+~)/u;

/** *bold*, _italic_, ~struck~ and links, as WhatsApp draws them. */
export function asWritten(text: string): ReactNode[] {
  return text.split(STYLED).map((piece, index) => {
    if (index % 2 === 0) return <Fragment key={index}>{piece}</Fragment>;
    if (piece.startsWith("http"))
      return (
        <span key={index} className={styles.link}>
          {piece}
        </span>
      );
    const inside = piece.slice(1, -1);
    if (piece[0] === "*") return <strong key={index}>{inside}</strong>;
    if (piece[0] === "_") return <em key={index}>{inside}</em>;
    return <s key={index}>{inside}</s>;
  });
}

const FILES: Record<string, { icon: typeof FileText; words: string }> = {
  document: { icon: FileText, words: "PDF" },
  image: { icon: Picture, words: "Picture" },
  video: { icon: Play, words: "Video" },
};

export function MessageBubble({
  text,
  title,
  footer,
  buttons = [],
  file,
  fileName,
  empty,
}: {
  /** The words with every part in place. */
  text: string;
  title?: string | null;
  footer?: string | null;
  buttons?: string[];
  file?: string | null;
  fileName?: string | null;
  /** Shown while nothing is written yet. */
  empty?: string;
}) {
  const kind = file ? FILES[file] : undefined;
  return (
    <div className={styles.paper} data-wa-paper="">
      <div className={styles.message}>
        <div
          className={styles.bubble}
          data-buttons={buttons.length || undefined}
        >
          {kind ? (
            <span className={styles.file} data-kind={file}>
              <kind.icon size={22} aria-hidden="true" />
              <span>{fileName || kind.words}</span>
            </span>
          ) : null}
          {title ? <strong className={styles.title}>{title}</strong> : null}
          <p className={styles.words} data-empty={text ? undefined : ""}>
            {text ? asWritten(text) : empty}
            <span className={styles.timeRoom} aria-hidden="true" />
          </p>
          {footer ? <small className={styles.footer}>{footer}</small> : null}
          <time className={styles.time}>10:24 am</time>
        </div>
        {buttons.map((words) => (
          <span key={words} className={styles.answer}>
            <Reply size={16} aria-hidden="true" />
            {words}
          </span>
        ))}
      </div>
    </div>
  );
}
