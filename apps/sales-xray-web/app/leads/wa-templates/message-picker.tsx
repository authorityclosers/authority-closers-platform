"use client";

/**
 * Choosing an approved message, everywhere one is chosen: each is shown as the
 * person will read it, not by a code name. `MessageChoice` is the list itself
 * (inside a sheet that is already open); `MessagePicker` is the field that
 * opens it. `MessageParts` fills in what only a person knows; their name and
 * the business fill themselves in. `FileChoice` picks the file a message with
 * a picture, a video or a PDF sends.
 */
import { Check, ChevronRight, FileUp } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Sheet } from "../../ui/sheet";
import { LeadsError } from "../leads-client";
import type { WaTemplate } from "../whatsapp-client";
import { MessageBubble } from "./bubble";
import { addMedia, readMedia, type WaMedia } from "./client";
import { example } from "./message-list";
import {
  blanksOf,
  fill,
  KIND_WORDS,
  keyOf,
  languageName,
  readable,
} from "./rules";
import styles from "./wa-templates.module.css";

/** Nobody we have talked with already is welcomed again, as long as there is
 *  another message to send. */
export function fitting(
  templates: WaTemplate[],
  talked: boolean,
): WaTemplate[] {
  const rest = templates.filter(
    (item) => !/(?:^|_)welcome|^greet/i.test(item.name),
  );
  return talked && rest.length ? rest : templates;
}

export function MessageChoice({
  templates,
  value,
  onPick,
}: {
  /** Approved ones. */
  templates: WaTemplate[];
  /** keyOf the one chosen now. */
  value?: string | null;
  onPick: (template: WaTemplate) => void;
}) {
  const names = [...new Set(templates.map((item) => item.name))];
  return (
    <ul className={styles.choices}>
      {names.map((name) => (
        <Choice
          key={name}
          items={templates.filter((item) => item.name === name)}
          value={value}
          onPick={onPick}
        />
      ))}
    </ul>
  );
}

function Choice({
  items,
  value,
  onPick,
}: {
  items: WaTemplate[];
  value?: string | null;
  onPick: (template: WaTemplate) => void;
}) {
  const chosen = items.find((item) => keyOf(item) === value);
  const [language, setLanguage] = useState(
    (chosen ?? items.find((item) => item.language.startsWith("en")) ?? items[0])
      .language,
  );
  const item = items.find((each) => each.language === language) ?? items[0];
  const picked = keyOf(item) === value;
  return (
    <li className={styles.choice} data-picked={picked || undefined}>
      <button
        type="button"
        aria-pressed={picked}
        disabled={!!item.cannot}
        data-sx-feature="whatsapp_message_pick"
        onClick={() => onPick(item)}
      >
        <span className={styles.choiceHead}>
          <strong>{readable(item.name)}</strong>
          {item.category === "MARKETING" ? (
            <small>{KIND_WORDS.MARKETING}</small>
          ) : null}
          {picked ? <Check size={20} aria-hidden="true" /> : null}
        </span>
        <MessageBubble
          text={example(item)}
          title={item.title}
          footer={item.footer}
          buttons={item.buttons}
          file={item.file}
        />
        {item.cannot ? <small>{item.cannot}</small> : null}
      </button>
      {items.length > 1 ? (
        <div className={styles.languages} role="group" aria-label="Language">
          {items.map((each) => (
            <button
              key={each.language}
              type="button"
              aria-pressed={each === item}
              data-sx-feature="whatsapp_message_pick_language"
              onClick={() => {
                setLanguage(each.language);
                if (chosen) onPick(each);
              }}
            >
              {languageName(each.language)}
            </button>
          ))}
        </div>
      ) : null}
    </li>
  );
}

export function MessagePicker({
  templates,
  value,
  title = "Pick a message",
  onPick,
}: {
  templates: WaTemplate[];
  value?: string | null;
  title?: string;
  onPick: (template: WaTemplate) => void;
}) {
  const [open, setOpen] = useState(false);
  const picked = templates.find((item) => keyOf(item) === value);
  const several =
    picked && templates.filter((item) => item.name === picked.name).length > 1;
  return (
    <>
      <button
        type="button"
        className={styles.pick}
        aria-haspopup="dialog"
        disabled={!templates.length}
        data-sx-feature="whatsapp_message_picker"
        onClick={() => setOpen(true)}
      >
        <span>
          {picked
            ? `${readable(picked.name)}${several ? `, ${languageName(picked.language)}` : ""}`
            : templates.length
              ? title
              : "No approved message yet"}
        </span>
        <ChevronRight size={16} aria-hidden="true" />
      </button>
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={title}
        wide="center"
      >
        <MessageChoice
          templates={templates}
          value={value}
          onPick={(item) => {
            onPick(item);
            setOpen(false);
          }}
        />
      </Sheet>
    </>
  );
}

/* ---------- Its parts ---------- */

/** What is known already: their name and the business. */
export const startValues = (
  template: Pick<WaTemplate, "parts" | "blanks">,
  known: { name?: string | null; business?: string | null },
): string[] =>
  blanksOf(template).map((part) =>
    part.means === "other" ? "" : (known[part.means] ?? ""),
  );

export function MessageParts({
  template,
  values,
  only,
  onChange,
}: {
  template: WaTemplate;
  values: string[];
  /** "other": the name and the business are filled in for each person. */
  only?: "other";
  onChange: (values: string[]) => void;
}) {
  const parts = blanksOf(template);
  if (!parts.some((part) => !only || part.means === only)) return null;
  return (
    <div className={styles.examples}>
      {parts.map((part, index) =>
        only && part.means !== only ? null : (
          <label key={index} className={styles.field}>
            <span>{part.label}</span>
            <input
              data-sx-feature="whatsapp_message_part"
              value={values[index] ?? ""}
              maxLength={200}
              placeholder={part.example}
              onChange={(event) => {
                const next = parts.map((_, at) => values[at] ?? "");
                next[index] = event.target.value;
                onChange(next);
              }}
            />
          </label>
        ),
      )}
    </div>
  );
}

/** The message with what is filled in so far; a part still missing shows its
 *  own name. */
export const soFar = (template: WaTemplate, values: string[]): string =>
  fill(
    template.text,
    blanksOf(template).map(
      (part, index) => values[index]?.trim() || `[${part.label}]`,
    ),
  );

/* ---------- Its file ---------- */

const TAKES: Record<string, { accept: string; words: string }> = {
  image: { accept: "image/jpeg,image/png", words: "picture" },
  video: { accept: "video/mp4", words: "video" },
  document: { accept: "application/pdf", words: "PDF" },
};

export function FileChoice({
  kind,
  value,
  onPick,
}: {
  /** "image", "video" or "document". */
  kind: string;
  value: string | null;
  onPick: (file: WaMedia) => void;
}) {
  const [files, setFiles] = useState<WaMedia[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const take = TAKES[kind] ?? TAKES.document;
  useEffect(() => {
    const controller = new AbortController();
    readMedia(controller.signal).then(setFiles, () => {
      if (!controller.signal.aborted) setFiles([]);
    });
    return () => controller.abort();
  }, []);
  const add = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setSaid(null);
    try {
      const kept = await addMedia(file);
      setFiles((now) => [kept, ...(now ?? [])]);
      if (kept.kind === kind) onPick(kept);
      else setSaid(`This message sends a ${take.words}. Pick one.`);
    } catch (reason) {
      setSaid(
        reason instanceof LeadsError
          ? reason.message
          : "The file didn’t arrive. Try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={styles.files} role="group" aria-label={`The ${take.words}`}>
      {(files ?? [])
        .filter((file) => file.kind === kind)
        .map((file) => (
          <button
            key={file.id}
            type="button"
            aria-pressed={file.id === value}
            data-sx-feature="whatsapp_message_file"
            onClick={() => onPick(file)}
          >
            <span>{file.label}</span>
            {file.id === value ? <Check size={16} aria-hidden="true" /> : null}
          </button>
        ))}
      <button
        type="button"
        disabled={busy || files === null}
        data-sx-feature="whatsapp_message_file_add"
        onClick={() => input.current?.click()}
      >
        <FileUp size={16} aria-hidden="true" />
        <span>{busy ? "Adding…" : `Add a ${take.words}`}</span>
      </button>
      <input
        ref={input}
        type="file"
        hidden
        accept={take.accept}
        data-sx-feature="whatsapp_message_file_input"
        onChange={(event) => {
          void add(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      {said ? (
        <p className={styles.problem} role="alert">
          {said}
        </p>
      ) : null}
    </div>
  );
}
