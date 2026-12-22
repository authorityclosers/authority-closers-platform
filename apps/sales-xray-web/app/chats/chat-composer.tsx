"use client";

/**
 * The reply box of a chat. On a phone, as people know it from WhatsApp (owner,
 * live bench, 18 Dec 2026): + for photos, files and templates, the words, and
 * one round button that is a microphone while nothing is typed and Send once
 * there is something to send. A photo or file waits above the box with its
 * caption until Send; nothing goes on a pick alone. Files and voice notes show
 * only where the server takes them (`can`). A computer has the words and Send.
 */

import {
  FileText,
  Image as ImageIcon,
  Mic,
  Plus,
  SendHorizontal,
  Trash2,
  Video,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";

import { olderThan, VOICE_APP_VERSION } from "../bug-report/voice-note";
import { askFeedback } from "../feedback/ask";
import { isIPhoneApp } from "../in-app";
import { keepDraft, readDraft } from "../leads/drafts";
import { LeadsError } from "../leads/leads-client";
import { inPhoneApp, phoneStatus } from "../leads/native-phone";
import { dismissNotice, notify } from "../notice-center";
import { useOnPhone } from "../ui/desk";
import { AiChip, useLeadAiState } from "./ai-chip";
import { AttachSheet, type Picked } from "./attach-sheet";
import {
  attachmentLabel,
  composerState,
  fileSize,
  sendPhoneFile,
  sendWaFile,
  type ChatDetail,
  type ChatMessage,
} from "./chats-client";
import styles from "./chats.module.css";
import { OptInBox, TemplateComposer } from "./template-composer";
import { canRecord, useRecorder, VOICE_MAX_SECONDS } from "./use-recorder";

export type Delivery = {
  /** Runs a send once every message written before it has had its answer. */
  inTurn: <T>(send: () => Promise<T>) => Promise<T>;
  /** Its "Sending…" bubble. */
  onPending: (message: ChatMessage) => void;
  /** The chat as the server has it now; `id` is the bubble it answers. */
  onSent: (next: ChatDetail | null, id?: string) => void;
  /** The request failed: that bubble goes. */
  onGone: (id: string) => void;
};

let sends = 0;

/**
 * Send: a "Sending…" bubble at once, then the server's answer (queued, sent
 * or refused, with Meta's reason). Several can be on their way: they go in
 * the order they were written. Throws when the request itself failed, after
 * taking the bubble back.
 */
export async function deliver(
  send: (text: string) => Promise<ChatDetail | null>,
  words: string,
  { inTurn, onSent, onPending, onGone }: Delivery,
  shown: Partial<ChatMessage> = {},
): Promise<ChatDetail | null> {
  const id = `pending-${++sends}`;
  onPending({
    id,
    direction: "out",
    kind: "text",
    text: words || null,
    status: "queued",
    at: new Date().toISOString(),
    ...shown,
  });
  try {
    const next = await inTurn(() => send(words));
    dismissNotice("chats-send");
    onSent(next, id);
    askFeedback("chats_used");
    return next;
  } catch (reason) {
    onGone(id);
    throw reason;
  }
}

export function notSent(reason: unknown) {
  notify({
    id: "chats-send",
    tone: "error",
    title: "Not sent",
    message:
      reason instanceof LeadsError
        ? reason.message
        : "That didn't go. Try again.",
  });
}

function LeadDraft({
  detail,
  leadId,
  onDraft,
}: {
  detail: ChatDetail;
  leadId: string;
  onDraft: (text: string) => void;
}) {
  const ai = useLeadAiState(leadId);
  return (
    <AiChip
      ai={ai}
      leadId={leadId}
      channel={detail.channel}
      accountId={detail.accountId}
      onDraft={onDraft}
    />
  );
}

const kindOf = (picked: Picked): string =>
  "saved" in picked
    ? picked.saved.kind
    : (/^(image|video|audio)\//.exec(picked.file.type)?.[1] ?? "document");

const clock = (seconds: number) => {
  const whole = Math.min(VOICE_MAX_SECONDS, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

const KIND_ICONS: Record<string, LucideIcon> = {
  image: ImageIcon,
  video: Video,
  audio: Mic,
};

/** The file waiting to go, over the box. */
function Waiting({
  picked,
  preview,
  onDrop,
}: {
  picked: Picked;
  preview: string | null;
  onDrop: () => void;
}) {
  const kind = kindOf(picked);
  const Icon = KIND_ICONS[kind] ?? FileText;
  const [name, size] =
    "saved" in picked
      ? [picked.saved.label, picked.saved.sizeBytes]
      : [picked.voice ? "Voice note" : picked.file.name, picked.file.size];
  return (
    <div className={styles.waiting}>
      {preview && kind === "image" ? (
        // eslint-disable-next-line @next/next/no-img-element -- a photo still on this phone
        <img src={preview} alt="" />
      ) : (
        <Icon size={24} strokeWidth={1.9} aria-hidden="true" />
      )}
      <span>
        <strong>{name}</strong>
        <small>{fileSize(size)}</small>
      </span>
      <button
        data-sx-feature="chats_composer_drop"
        type="button"
        aria-label="Remove the file"
        onClick={onDrop}
      >
        <X size={20} aria-hidden="true" />
      </button>
    </div>
  );
}

export function Composer({
  detail,
  leadId,
  leadName,
  draftKey,
  sendReply,
  quote,
  onQuoteDone,
  inTurn,
  onSent,
  onPending,
  onGone,
}: {
  detail: ChatDetail;
  leadId: string | null;
  leadName?: string | null;
  /** This chat's own draft on this device (leads/drafts.ts). */
  draftKey: string;
  sendReply: (text: string, replyToId?: string) => Promise<ChatDetail | null>;
  /** The message being answered. */
  quote: ChatMessage | null;
  onQuoteDone: () => void;
} & Delivery) {
  // What is typed waits in its chat: a call, another chat or Back never loses
  // it. Sending empties the box, and the draft with it.
  const [text, setText] = useState(() => readDraft(draftKey));
  useEffect(() => {
    keepDraft(draftKey, text);
  }, [draftKey, text]);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  /** A send that failed after the person left this chat: its words wait here. */
  const keepIfGone = (words: string) => {
    if (here.current || !words) return;
    const since = readDraft(draftKey);
    keepDraft(draftKey, since ? `${words}\n${since}` : words);
  };
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  /** Words that came back to the box because they never left, oldest first. */
  const unsent = useRef("");
  const voice = useRecorder();
  const state = composerState(detail);
  const phone = useOnPhone();
  const rich = phone && Boolean(leadId) && detail.channel === "whatsapp";
  const takesFiles = Boolean(detail.can?.includes("files"));
  // + opens only on something to send: a file, or an approved template.
  const adds = rich && (takesFiles || detail.templates.length > 0);
  // WhatsApp gives a sound no caption: words typed beside one stay in the box.
  const silent = picked !== null && kindOf(picked) === "audio";

  // The box grows with its words up to its CSS limit, then scrolls inside;
  // browsers with field-sizing do this alone.
  useLayoutEffect(() => {
    const field = box.current;
    if (
      !phone ||
      !field ||
      globalThis.CSS?.supports?.("field-sizing", "content")
    )
      return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }, [text, phone]);

  // Answering a message: the words come next.
  useEffect(() => {
    if (quote) box.current?.focus();
  }, [quote]);

  const take = (next: Picked | null) => {
    setPreview((old) => {
      if (old) URL.revokeObjectURL(old);
      return next && "file" in next && kindOf(next) === "image"
        ? URL.createObjectURL(next.file)
        : null;
    });
    setPicked(next);
  };

  const shownQuote = quote
    ? {
        replyTo: {
          id: quote.id,
          text: quote.text,
          kind: quote.kind,
          direction: quote.direction,
          by: quote.by,
        },
      }
    : {};

  const go = async (
    words: string,
    send: (words: string) => Promise<ChatDetail | null>,
    shown: Partial<ChatMessage>,
    restore: () => void,
  ) => {
    setBusy(true);
    setText("");
    try {
      const next = await deliver(
        send,
        words,
        { inTurn, onSent, onPending, onGone },
        { ...shown, ...shownQuote },
      );
      const last = next?.messages[next.messages.length - 1];
      if (last?.direction === "out" && last.status === "failed") {
        restore();
        return false;
      }
      take(null);
      onQuoteDone();
      return true;
    } catch (reason) {
      restore();
      keepIfGone(words);
      notSent(reason);
      return false;
    } finally {
      setBusy(false);
    }
  };

  // Words alone never hold the box: the next message can be written and sent
  // while this one is still on its way. One WhatsApp refuses stays in the
  // chat with its reason and Send again; one that never left comes back to
  // the box, before anything written since.
  const say = async (words: string) => {
    setText("");
    unsent.current = "";
    try {
      await deliver(sendReply, words, { inTurn, onSent, onPending, onGone });
    } catch (reason) {
      // Two that never left stand in the order they were written.
      const before =
        unsent.current && box.current?.value.startsWith(unsent.current)
          ? unsent.current
          : "";
      const back = before ? `${before}\n${words}` : words;
      unsent.current = back;
      setText((now) => {
        const since =
          before && now.startsWith(before)
            ? now.slice(before.length).replace(/^\n/, "")
            : now;
        return [back, since].filter((part) => part.trim()).join("\n");
      });
      keepIfGone(words);
      notSent(reason);
    }
  };

  const send = async () => {
    const words = text.trim();
    if (busy || (!words && !picked)) return;
    const file = picked;
    const replyToId = quote?.id;
    if (!file && !quote) {
      await say(words);
      return;
    }
    if (!file || !leadId) {
      await go(
        words,
        (typed) => sendReply(typed, replyToId),
        {},
        () => setText(words),
      );
      return;
    }
    // Shown as going out at once; it comes back to the box if it fails.
    setPicked(null);
    const sent = await go(
      silent ? "" : words,
      (typed) =>
        "file" in file
          ? sendPhoneFile(leadId, file.file, {
              text: typed,
              voice: file.voice,
              replyToId,
            })
          : sendWaFile(leadId, file.saved.id, typed, replyToId),
      { kind: kindOf(file), ...(preview ? { localUrl: preview } : {}) },
      () => {
        setText(words);
        setPicked(file);
      },
    );
    if (sent && silent) setText(words);
  };

  const record = async () => {
    // The Android app before 1.0.35 can't give a page the microphone.
    // An iPhone counts its own versions.
    const phone =
      inPhoneApp() && !isIPhoneApp(navigator.userAgent, window)
        ? await phoneStatus()
        : null;
    if (
      !canRecord() ||
      (phone?.version && olderThan(phone.version, VOICE_APP_VERSION))
    ) {
      notify({
        id: "chats-voice",
        tone: "error",
        title: "Can't record here",
        message: "Update the app to send voice notes.",
      });
      return;
    }
    try {
      await voice.start();
    } catch (reason) {
      notify({
        id: "chats-voice",
        tone: "error",
        title: "No microphone",
        message:
          reason instanceof DOMException && reason.name === "NotFoundError"
            ? "This device has no microphone."
            : "Allow the microphone for Sales XRay in your settings.",
      });
    }
  };

  const sendVoice = async () => {
    const note = await voice.finish();
    if (!note || !leadId) return;
    const replyToId = quote?.id;
    await go(
      "",
      () => sendPhoneFile(leadId, note.file, { voice: true, replyToId }),
      { kind: "audio" },
      // Recorded once is enough: it waits over the box for another Send.
      () => take({ file: note.file, voice: true }),
    );
  };

  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends on a keyboard; on a touch screen Enter is a new line.
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      window.matchMedia("(pointer: fine)").matches
    ) {
      event.preventDefault();
      void send();
    }
  };

  const recording = voice.state.status !== "idle";
  const ready = Boolean(text.trim() || picked);
  const speaks = rich && Boolean(detail.can?.includes("voice"));
  return (
    <div className={styles.composer} data-notice-bar={phone ? "" : undefined}>
      {state.line ? (
        <p className={styles.windowLine} data-tone={state.tone}>
          {state.line}
        </p>
      ) : null}
      {leadId && detail.channel === "whatsapp" && !detail.windowOpen ? (
        detail.optedIn ? (
          <TemplateComposer
            detail={detail}
            leadId={leadId}
            leadName={leadName}
            onSent={onSent}
          />
        ) : (
          <OptInBox leadId={leadId} onSaved={onSent} />
        )
      ) : null}
      {leadId && state.canWrite ? (
        <LeadDraft detail={detail} leadId={leadId} onDraft={setText} />
      ) : null}
      {state.canWrite && quote && !busy ? (
        <div className={styles.answering}>
          <span className={styles.quote}>
            <strong>
              {quote.direction === "out" ? (quote.by ?? "You") : "Reply to"}
            </strong>
            <span>
              {quote.text || attachmentLabel(quote.kind) || "Message"}
            </span>
          </span>
          <button
            data-sx-feature="chats_composer_quote_drop"
            type="button"
            aria-label="Stop replying to this message"
            onClick={onQuoteDone}
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {state.canWrite && picked ? (
        <Waiting picked={picked} preview={preview} onDrop={() => take(null)} />
      ) : null}
      {state.canWrite && recording ? (
        <div className={styles.composeBox} data-recording="">
          <button
            data-sx-feature="chats_voice_discard"
            type="button"
            className={styles.addButton}
            aria-label="Delete the voice note"
            onClick={voice.discard}
          >
            <Trash2 size={22} strokeWidth={2} aria-hidden="true" />
          </button>
          <span className={styles.recording} role="status">
            <time>{clock(voice.seconds)}</time>
            <span aria-hidden="true">
              {Array.from({ length: voice.bars }, (_, index) => {
                const level =
                  voice.levels[index - voice.bars + voice.levels.length] ?? 0;
                return (
                  <i key={index} style={{ height: `${4 + level * 24}px` }} />
                );
              })}
            </span>
            <span className={styles.srOnly}>Recording</span>
          </span>
          <button
            data-sx-feature="chats_voice_send"
            type="button"
            className={styles.sendButton}
            aria-label="Send the voice note"
            disabled={voice.state.status !== "recording"}
            onClick={() => void sendVoice()}
          >
            <SendHorizontal size={18} aria-hidden="true" />
          </button>
        </div>
      ) : state.canWrite ? (
        <div className={styles.composeBox}>
          {adds ? (
            <button
              data-sx-feature="chats_composer_add"
              type="button"
              className={styles.addButton}
              aria-label={
                takesFiles ? "Add a photo, file or template" : "Send a template"
              }
              aria-haspopup="dialog"
              disabled={busy}
              onClick={() => setAdding(true)}
            >
              <Plus size={26} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : null}
          <textarea
            ref={box}
            data-sx-feature="chats_composer_message"
            aria-label={picked && !silent ? "Add a caption" : "Write a reply"}
            placeholder={picked && !silent ? "Add a caption" : "Write a reply"}
            rows={1}
            value={text}
            maxLength={
              picked && !silent
                ? 1024
                : detail.channel === "instagram"
                  ? 1000
                  : detail.channel === "messenger"
                    ? 2000
                    : 4096
            }
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKey}
          />
          {ready || !speaks ? (
            <button
              data-sx-feature="chats_composer_send"
              type="button"
              className={styles.sendButton}
              aria-label="Send"
              title="Send"
              disabled={busy || !ready}
              // The keyboard stays up for the next message, as on WhatsApp.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void send()}
            >
              <SendHorizontal size={18} aria-hidden="true" />
            </button>
          ) : (
            <button
              data-sx-feature="chats_voice_record"
              type="button"
              className={styles.micButton}
              aria-label="Record a voice note"
              title="Record a voice note"
              disabled={busy}
              onClick={() => void record()}
            >
              <Mic size={22} strokeWidth={2} aria-hidden="true" />
            </button>
          )}
        </div>
      ) : null}
      {adds && leadId ? (
        <AttachSheet
          open={adding}
          onClose={() => setAdding(false)}
          detail={detail}
          leadId={leadId}
          leadName={leadName}
          onPick={take}
          onSent={onSent}
        />
      ) : null}
    </div>
  );
}
