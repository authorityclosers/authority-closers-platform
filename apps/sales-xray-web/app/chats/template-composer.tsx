"use client";

/**
 * WhatsApp after 24 hours: an approved template, and only to someone who agreed
 * to hear from the business. As people asked for it (24 Dec 2026): one bar where
 * the reply box was, with the message that fits this moment as they will read
 * it. A tap opens it as a bubble; the name and the business are in it already,
 * and what is still open is written in the bubble itself, each part by its own
 * name. Before a yes this notes how they agreed; after a STOP it says so, and
 * nothing turns that into a yes but what they said, written down.
 */

import {
  Check,
  ChevronUp,
  LayoutTemplate,
  Phone,
  RefreshCw,
  SendHorizontal,
  X,
} from "lucide-react";
import Link from "next/link";
import { Fragment, useEffect, useRef, useState } from "react";

import { keepDraft, readDraft } from "../leads/drafts";
import { LeadsError } from "../leads/leads-client";
import type { useLeadLink } from "../leads/use-lead-link";
import { filled, type WaTemplate } from "../leads/whatsapp-client";
import { notify } from "../notice-center";
import { Picker } from "../ui/picker";
import {
  dayAndTime,
  readWaFiles,
  type ChatDetail,
  type ThreadAddress,
  type WaFile,
} from "./chats-client";
import styles from "./composer.module.css";
import { chatOf, enqueue, type Outgoing } from "./outbox";
import {
  partsFor,
  restOf,
  startValues,
  templateLabel,
  templatesFor,
} from "./template-parts";

type LinkProps = ReturnType<ReturnType<typeof useLeadLink>>;

const keyOf = (template: WaTemplate) => `${template.name}|${template.language}`;
const SETTINGS = "/settings/apps/whatsapp/templates";
const FILE_WORDS: Record<string, string> = {
  image: "photo",
  video: "video",
  document: "PDF",
};

/** The files a template with a photo, video or PDF on top can carry. */
function useTemplateFiles(kind: string | null): WaFile[] | null {
  const [files, setFiles] = useState<WaFile[] | null>(null);
  useEffect(() => {
    if (!kind) return;
    const controller = new AbortController();
    readWaFiles(controller.signal).then(setFiles, () => {
      if (!controller.signal.aborted) setFiles([]);
    });
    return () => controller.abort();
  }, [kind]);
  return files?.filter((file) => file.kind === kind) ?? null;
}

/** One part, written where it stands in the message. */
function Slot({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <span
      className={styles.slot}
      data-value={value || label}
      data-missing={value.trim() ? undefined : ""}
    >
      <input
        data-sx-feature="chats_template_composer_values"
        aria-label={label}
        placeholder={label}
        maxLength={200}
        size={1}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </span>
  );
}

type Kept = { picked: string | null; typed: Record<string, string[]> };

/** What was chosen and typed for this chat: closing it loses nothing. */
function readKept(key: string): Kept {
  try {
    const kept = JSON.parse(readDraft(key) || "{}") as Partial<Kept>;
    return { picked: kept.picked ?? null, typed: kept.typed ?? {} };
  } catch {
    return { picked: null, typed: {} };
  }
}

/** A second tap this soon is the same one: never a second template. */
const SAME_TAP_MS = 1500;
const clock = () => Date.now();

/** What this message costs, or that none is needed now; null: not known. */
export function priceLine(
  detail: Pick<ChatDetail, "freely">,
  template: Pick<WaTemplate, "cost">,
): string | null {
  if (detail.freely) return "You can write freely now.";
  return typeof template.cost === "number"
    ? `About ₹${template.cost.toFixed(2)} to send (our estimate).`
    : null;
}

/** When this very template went to them today: "Sent today, 1:48 pm". */
export function sentToday(
  messages: ChatDetail["messages"],
  name: string,
  now: Date = new Date(),
): string | null {
  const last = messages.findLast(
    (each) =>
      each.direction === "out" &&
      each.template === name &&
      each.status !== "failed",
  );
  const words = last ? dayAndTime(last.at, now) : "";
  return words.startsWith("today") ? `Sent ${words}` : null;
}

export type SentTemplate = NonNullable<Outgoing["template"]>;

/** The template as they will read it, its open parts written in place. */
export function TemplateBox({
  detail,
  to,
  leadName,
  manages = false,
  busy = false,
  onSend,
  onSent,
  onClose,
}: {
  detail: ChatDetail;
  to: ThreadAddress;
  leadName?: string | null;
  /** Owners and admins make templates. */
  manages?: boolean;
  busy?: boolean;
  /** Sent by the page around it (the lead's own page), which says whether it
   *  went; else by the outbox. */
  onSend?: (what: SentTemplate, words: string) => Promise<boolean>;
  onSent?: () => void;
  onClose?: () => void;
}) {
  const fitting = templatesFor(detail, leadName);
  // What isn't true of them now is never put forward; it can be picked by hand.
  const all = [...fitting, ...restOf(detail)];
  const draftKey = `chat-template:${chatOf(to)}`;
  const [kept] = useState(() => readKept(draftKey));
  const [pickedKey, setPickedKey] = useState<string | null>(kept.picked);
  const picked =
    all.find((template) => keyOf(template) === pickedKey) ?? fitting[0] ?? null;
  // What the person changed, per template; the rest fills itself.
  const [typed, setTyped] = useState<Record<string, string[]>>(kept.typed);
  useEffect(() => {
    const words = Object.values(typed).flat().some(Boolean);
    keepDraft(
      draftKey,
      words ? JSON.stringify({ picked: pickedKey, typed } satisfies Kept) : "",
    );
  }, [draftKey, pickedKey, typed]);
  const tapped = useRef(0);
  const [fileId, setFileId] = useState<string | null>(null);
  const files = useTemplateFiles(picked?.file ?? null);
  const file = files?.find((each) => each.id === fileId) ?? files?.[0] ?? null;
  const box = useRef<HTMLDivElement>(null);

  if (!all.length)
    return <NoTemplate manages={manages} talked={hasTalked(detail)} />;

  const head = (
    <div className={styles.templateHead}>
      <Picker
        data-sx-feature="chats_template_composer_template"
        title="Template"
        ariaLabel="Template"
        placeholder="Pick a template"
        value={picked ? keyOf(picked) : null}
        options={all.map((template) => ({
          key: keyOf(template),
          label: templateLabel(template, all),
        }))}
        onChange={(next) => next && setPickedKey(next)}
      />
      {onClose ? (
        <button
          data-sx-feature="chats_template_composer_close"
          type="button"
          className={styles.round}
          aria-label="Close the template"
          onClick={onClose}
        >
          <X size={20} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
  if (!picked) return <div className={styles.template}>{head}</div>;

  const key = keyOf(picked);
  const values = startValues(picked, detail, leadName).map(
    (value, index) => typed[key]?.[index] ?? value,
  );
  const parts = partsFor(picked);
  const price = priceLine(detail, picked);
  const already = sentToday(detail.messages, picked.name);
  // The first part nobody has written yet: Send waits for it.
  const open = parts.find((_, index) => !values[index]?.trim());
  // The one that fits next best, and round again after the last.
  const next = fitting[(fitting.indexOf(picked) + 1) % fitting.length];
  const shown = new Set<number>();
  const set = (index: number, value: string) =>
    setTyped((now) => {
      const next = [...(now[key] ?? [])];
      next[index] = value;
      return { ...now, [key]: next };
    });
  /** Words of the message with its open parts written in place. */
  const written = (text: string) =>
    text.split(/(\{\{\d{1,2}\}\}[.,!?;:)]*)/g).map((piece, at) => {
      const part = /^\{\{(\d+)\}\}(.*)$/.exec(piece);
      if (!part) return <Fragment key={at}>{piece}</Fragment>;
      const index = Number(part[1]) - 1;
      // Named twice in one message: written once, read twice.
      if (shown.has(index))
        return (
          <Fragment key={at}>
            {values[index] || "…"}
            {part[2]}
          </Fragment>
        );
      shown.add(index);
      return (
        // Its full stop stays beside it.
        <span key={at} className={styles.held}>
          <Slot
            label={parts[index]?.label ?? "What to say here"}
            value={values[index] ?? ""}
            onChange={(value) => set(index, value)}
          />
          {part[2]}
        </span>
      );
    });
  const send = () => {
    const empty = box.current?.querySelector<HTMLInputElement>(
      "[data-missing] input",
    );
    if (empty) {
      empty.focus();
      return;
    }
    if (picked.file && !file) return;
    if (clock() - tapped.current < SAME_TAP_MS) return;
    tapped.current = clock();
    const words = filled(picked.text, values);
    const template: SentTemplate = {
      name: picked.name,
      language: picked.language,
      values: values.map((value) => value.trim()),
      ...(file && picked.file ? { mediaId: file.id } : {}),
      ...(!detail.windowOpen && detail.way !== undefined
        ? { closed: true }
        : {}),
    };
    const clear = () => {
      setTyped({});
      keepDraft(draftKey, "");
    };
    if (onSend)
      void onSend(template, words).then((went) => {
        // Not gone: the next tap is a new try, not the same one.
        if (went) clear();
        else tapped.current = 0;
      });
    else {
      enqueue({
        to,
        kind: "text",
        text: words,
        template,
        numberId: detail.sendFrom,
      });
      clear();
    }
    onSent?.();
  };
  return (
    <div className={styles.template}>
      {head}
      {detail.about ? (
        <p className={styles.about} title={detail.about}>
          {detail.about}
        </p>
      ) : null}
      <div className={styles.templateBubble} ref={box}>
        {picked.file ? (
          files === null ? (
            <span className={styles.templateFile} aria-busy="true" />
          ) : files.length ? (
            <span className={styles.templateFile}>
              <Picker
                data-sx-feature="chats_template_composer_file"
                title={`Which ${FILE_WORDS[picked.file] ?? "file"}`}
                ariaLabel={`Which ${FILE_WORDS[picked.file] ?? "file"}`}
                value={file?.id ?? null}
                options={files.map((each) => ({
                  key: each.id,
                  label: each.label,
                }))}
                onChange={(next) => setFileId(next ?? null)}
              />
            </span>
          ) : (
            <span className={styles.templateFile} data-missing="">
              {`Needs a ${FILE_WORDS[picked.file] ?? "file"}: add one in WhatsApp settings.`}
            </span>
          )
        ) : null}
        {picked.title ? (
          <p>
            <strong>{written(picked.title)}</strong>
          </p>
        ) : null}
        <p>{written(picked.text)}</p>
      </div>
      {already ? <p className={styles.price}>{already}</p> : null}
      {price ? <p className={styles.price}>{price}</p> : null}
      <div className={styles.templateFoot}>
        {fitting.some((template) => template !== picked) ? (
          <button
            data-sx-feature="chats_template_composer_another"
            type="button"
            className={styles.another}
            onClick={() => setPickedKey(keyOf(next))}
          >
            <RefreshCw size={16} aria-hidden="true" />
            Another
          </button>
        ) : null}
        <button
          data-sx-feature="chats_template_composer_send"
          type="button"
          className={styles.templateSend}
          aria-label="Send template"
          title={open ? `Write first: ${open.label}` : "Send"}
          data-open={open ? "" : undefined}
          disabled={busy || (Boolean(picked.file) && !file)}
          onClick={send}
        >
          <SendHorizontal size={18} aria-hidden="true" />
          Send
        </button>
      </div>
    </div>
  );
}

const hasTalked = (detail: ChatDetail) =>
  detail.messages.some((each) => each.direction === "in");

function NoTemplate({
  manages,
  talked,
}: {
  manages: boolean;
  talked: boolean;
}) {
  return (
    <div className={styles.line}>
      <p>
        {talked
          ? "You can answer when they write again."
          : "No template is ready yet."}
        <small>
          {manages
            ? "Or make a follow-up template."
            : "Your manager can add a follow-up template."}
        </small>
      </p>
      {manages ? (
        <Link
          data-sx-feature="chats_template_composer_make"
          className={styles.lineGo}
          href={SETTINGS}
        >
          Make one
        </Link>
      ) : null}
    </div>
  );
}

/** Closed 24 hours: one bar with the message that fits; a tap opens it. */
export function TemplateBar(props: {
  detail: ChatDetail;
  to: ThreadAddress;
  leadName?: string | null;
  manages?: boolean;
  /** One is on its way already. */
  going?: boolean;
}) {
  const { detail, leadName, manages = false, going = false } = props;
  const [open, setOpen] = useState(false);
  const [best] = templatesFor(detail, leadName);
  if (!best && !restOf(detail).length)
    return <NoTemplate manages={manages} talked={hasTalked(detail)} />;
  if (open)
    return (
      <TemplateBox
        {...props}
        onSent={() => setOpen(false)}
        onClose={() => setOpen(false)}
      />
    );
  const last = detail.messages.at(-1);
  // One is with them already: a second says little more.
  const asked =
    going ||
    (last?.direction === "out" && last.template && last.status !== "failed");
  const parts = best ? partsFor(best) : [];
  const values = best
    ? startValues(best, detail, leadName).map(
        (value, index) =>
          value || `(${(parts[index]?.label ?? "…").toLowerCase()})`,
      )
    : [];
  return (
    <button
      data-sx-feature="chats_template_composer_open"
      type="button"
      className={styles.bar}
      aria-expanded={false}
      onClick={() => setOpen(true)}
    >
      <LayoutTemplate size={20} strokeWidth={2} aria-hidden="true" />
      <span>
        <strong>
          {asked ? "Waiting for their answer" : "Send a template"}
        </strong>
        <small>
          {asked
            ? "You can write freely once they reply"
            : best
              ? filled(best.text, values).replace(/\s+/g, " ")
              : "Pick the message"}
        </small>
      </span>
      <ChevronUp size={20} strokeWidth={2} aria-hidden="true" />
    </button>
  );
}

const YES = [
  "Said yes on a call",
  "Said yes in person",
  "Ticked it on our form",
];

function HowTheyAgreed({
  written,
  onSave,
}: {
  /** After a STOP: only in the seller's own words, none ready to tap. */
  written: boolean;
  onSave: (how: string) => Promise<void>;
}) {
  const [how, setHow] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await onSave(how.trim());
    } catch (reason) {
      notify({
        id: "chats-whatsapp",
        tone: "error",
        title: "Not saved",
        message:
          reason instanceof LeadsError
            ? reason.message
            : "That didn't work. Try again.",
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={styles.how}>
      {written ? null : (
        <div
          className={styles.howWays}
          role="group"
          aria-label="How they agreed"
        >
          {YES.map((each) => (
            <button
              key={each}
              data-sx-feature="chats_template_composer_how_way"
              type="button"
              aria-pressed={how === each}
              onClick={() => setHow(each)}
            >
              {each}
            </button>
          ))}
        </div>
      )}
      <div className={styles.howRow}>
        <input
          data-sx-feature="chats_template_composer_how_they_agreed"
          aria-label="How they agreed"
          placeholder="Where and when"
          maxLength={200}
          value={how}
          onChange={(event) => setHow(event.target.value)}
        />
        <button
          data-sx-feature="chats_template_composer_save"
          type="button"
          className={styles.lineGo}
          disabled={busy || how.trim().length < (written ? 4 : 1)}
          onClick={() => void save()}
        >
          <Check size={16} aria-hidden="true" />
          {busy ? "Saving" : "Save"}
        </button>
      </div>
    </div>
  );
}

/** No yes from them yet, or a STOP: what to do, in one line. */
export function OptInBox({
  stopped,
  final = false,
  callLink,
  onSave,
}: {
  stopped: boolean;
  /** The company asks first: only their own message opens it again. */
  final?: boolean;
  callLink?: LinkProps;
  /** Note how they agreed, in the seller's own words. */
  onSave: (how: string) => Promise<void>;
}) {
  const [asking, setAsking] = useState(false);
  return (
    <div className={styles.optIn}>
      <div className={styles.line}>
        <p>
          {stopped
            ? final
              ? "They asked you to stop. Only their own message can change that."
              : "They asked you to stop."
            : "Did they say yes to WhatsApp?"}
        </p>
        {stopped && callLink ? (
          <Link
            data-sx-feature="chats_stopped_call"
            className={styles.lineQuiet}
            {...callLink}
          >
            <Phone size={16} aria-hidden="true" />
            Call
          </Link>
        ) : null}
        {stopped && final ? null : (
          <button
            data-sx-feature="chats_template_composer_agreed"
            type="button"
            className={stopped ? styles.lineQuiet : styles.lineGo}
            aria-expanded={asking}
            onClick={() => setAsking((now) => !now)}
          >
            {stopped ? "They said yes again" : "Yes"}
          </button>
        )}
      </div>
      {asking && !(stopped && final) ? (
        <HowTheyAgreed written={stopped} onSave={onSave} />
      ) : null}
    </div>
  );
}
