"use client";

/**
 * The reply box of a chat, as people know it from WhatsApp (owner, live bench,
 * 18 Dec 2026; the same on a computer since 24 Dec): + for photos, files and
 * templates, the words, and one round button that is a microphone while nothing
 * is typed and Send once there is something to send. A photo or file waits above
 * the box with its caption until Send; nothing goes on a pick alone. Files and
 * voice notes show only where the server takes them (`can`).
 *
 * Send hands the message to the outbox (outbox.ts) and the box is free at once.
 * Where nothing can go, one line says why instead of a box to write in.
 */

import {
  FileText,
  GraduationCap,
  Image as ImageIcon,
  Mic,
  PencilLine,
  Phone,
  Plus,
  SendHorizontal,
  Trash2,
  Video,
  X,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";

import { olderThan, VOICE_APP_VERSION } from "../bug-report/voice-note";
import { isIPhoneApp } from "../in-app";
import { answerChat, type AiOffer } from "../leads/ai-replies-client";
import { inPhoneApp, phoneStatus } from "../leads/native-phone";
import { LeadsError } from "../leads/leads-client";
import { SayDoor } from "../leads/say/say-door";
import { useLeadLink } from "../leads/use-lead-link";
import { dismissNotice, notify } from "../notice-center";
import { useOnPhone } from "../ui/desk";
import { AiChip } from "./ai-chip";
import { AiTurn, lineOf } from "./ai-turn";
import turnStyles from "./ai-turn.module.css";
import { aboutNow, useReplyBox } from "./ai-words";
import { AttachSheet, checked, type Picked } from "./attach-sheet";
import {
  attachmentLabel,
  composerState,
  fileSize,
  readThread,
  recordOptIn,
  type ChatDetail,
  type ChatMessage,
  type ThreadAddress,
} from "./chats-client";
import styles from "./chats.module.css";
import reply from "./composer.module.css";
import { EarlierWords } from "./earlier-words";
import { FollowUpChip, OwedChip } from "./follow-up-chip";
import { showDoing } from "./here";
import {
  chatOf,
  enqueue,
  nudge,
  onAnswered,
  onCorrected,
  useOutgoing,
} from "./outbox";
import { OtherDraft } from "./other-draft";
import { QuickChip, QuickReplies } from "./quick-replies";
import { ReadyDraft } from "./ready-draft";
import { askedWith, saidNow } from "./said";
import { OptInBox, TemplateBar } from "./template-composer";
import { WayOn } from "./way-on";
import { ThingsChip, ThingsSheet, useShelf, type Along } from "./things-sheet";
import {
  ready as readyThings,
  whyNot,
  written as asSent,
} from "./things-client";
import slab from "./turn-slab.module.css";
import { useChatAi } from "./use-chat-ai";
import { useFold } from "./use-fold";
import { markMore, useMore } from "./use-more";
import { canRecord, useRecorder, VOICE_MAX_SECONDS } from "./use-recorder";

/** A ready answer that has just come under the finger: this soon nobody has read
 *  it, so the tap was for what stood there before. */
const UNREAD_MS = 400;
const VOICE_NOTICE = "chats-voice";

/** WhatsApp's own limit for the words under a photo or file. */
const CAPTION_MOST = 1024;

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
    <div className={styles.waiting} data-file-waits="">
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

/** The settings screen that ends it; the number's own page for the rest. */
const FIX_AT: Record<string, string> = {
  budget: "limit",
  paused: "sending",
  people_only: "sending",
  test_phones: "sending",
  dry_run: "sending",
};
/** Who can change it: said to those who can't. */
const WHO_CAN = / An owner or admin can [^.]*\.$/;

type Fix = { href: string; label: string };

/** What stands where the box would: why nothing can go, and who can fix it. */
function Held({
  held,
  manages,
  leadId,
}: {
  held: NonNullable<ChatDetail["held"]>;
  manages: boolean;
  leadId?: string | null;
}) {
  const leadLink = useLeadLink();
  const fix: (Partial<ReturnType<typeof leadLink>> & Fix) | null =
    held.key === "number_hidden" || held.key === "no_phone"
      ? leadId
        ? { ...leadLink(leadId), label: "Open the lead" }
        : null
      : held.key === "bin"
        ? manages
          ? { href: "/leads/shelf?shelf=bin", label: "Open the Bin" }
          : null
        : manages && held.key !== "stopped"
          ? {
              href: ["/settings/apps/whatsapp", FIX_AT[held.key]]
                .filter(Boolean)
                .join("/"),
              label: held.key === "budget" ? "Raise it" : "Fix it",
            }
          : null;
  return (
    <div className={reply.line} data-held={held.key}>
      <p>{fix ? held.words.replace(WHO_CAN, "") : held.words}</p>
      {fix ? (
        <Link
          data-sx-feature="chats_composer_held_fix"
          className={reply.lineGo}
          href={fix.href}
          onClick={fix.onClick}
        >
          {fix.label}
        </Link>
      ) : null}
    </div>
  );
}

/** Which answer this is: what it says and what goes along. */
const answerOf = (offer: AiOffer) =>
  JSON.stringify([
    offer.text,
    offer.thing?.id ?? null,
    (offer.buttons ?? []).map((one) => one.title),
  ]);

/** The whole message, where more than words goes. */
const alongOf = (offer: AiOffer): Along | null =>
  offer.thing || offer.buttons?.length
    ? {
        words: offer.text,
        thing: offer.thing ?? null,
        choices: (offer.buttons ?? []).map((one) => ({
          title: one.title,
          ...(one.thing ? { thing: one.thing } : {}),
        })),
      }
    : null;

/** A finger on the round button: what stood there, and what was on the screen. */
type Press = { on: string; seenId?: string };

const IN_THE_BIN = { key: "bin", words: "This lead is in the Bin." };

export function Composer({
  detail,
  to,
  leadName,
  binned = false,
  manages = false,
  draftKey,
  oldDraftKey,
  quote,
  onQuoteDone,
  onChat,
  stuck = false,
  templateGoing = false,
  aiWrites = false,
}: {
  detail: ChatDetail;
  /** The conversation, for everything sent from here. */
  to: ThreadAddress;
  leadName?: string | null;
  binned?: boolean;
  /** Owners and admins: they can fix a number or make a template. */
  manages?: boolean;
  /** This chat's own draft on this device (leads/drafts.ts). */
  draftKey: string;
  /** Where an earlier version kept it: taken over once. */
  oldDraftKey?: string;
  /** The message being answered. */
  quote: ChatMessage | null;
  onQuoteDone: () => void;
  /** The chat as the server has it, after a yes was noted. */
  onChat: (next: ChatDetail) => void;
  /** A message here waits for the line: an empty Send tries it now. */
  stuck?: boolean;
  /** A template of ours is on its way in this chat. */
  templateGoing?: boolean;
  /** AI writes an answer here now: the light in the glass says it. */
  aiWrites?: boolean;
}) {
  const leadId = to.leadId;
  const leadLink = useLeadLink();
  // Ours on their way from this device: one that is going answers them already.
  const chat = chatOf(to);
  const going = useOutgoing(chat);
  const mine = useMemo(() => new Set(going.map((one) => one.id)), [going]);
  const moving = going.some(
    (one) => one.state === "waiting" || one.state === "sending",
  );
  // WhatsApp didn't take the last one: the way on, until another is on its way.
  const wayOn = moving ? null : detail.way;
  // What is typed waits in its chat: a call, another chat or Back never loses
  // it. Sending empties the box, and the draft with it. AI's words there belong
  // to the message they answer (ai-words.ts).
  const written = useReplyBox(draftKey, detail.messages, {
    oldKey: oldDraftKey,
    mine,
  });
  const { text, write, went } = written;
  useEffect(
    () =>
      onAnswered((entry, next) => {
        if (entry.chat === chat && next) went(next.messages);
      }),
    [chat, went],
  );
  const [adding, setAdding] = useState(false);
  const [quick, setQuick] = useState(false);
  const tools = useFold();
  const [picked, setPicked] = useState<Picked | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  // The microphone takes Send's place the moment a message went: the second tap
  // of a double tap starts no recording.
  const wentAt = useRef(0);
  const voice = useRecorder();
  const state = composerState(detail);
  const phone = useOnPhone();
  const whatsapp = Boolean(leadId) && detail.channel === "whatsapp";
  const takesFiles = whatsapp && Boolean(detail.can?.includes("files"));
  // + opens only on something to send: a file, or an approved template.
  const adds = whatsapp && (takesFiles || detail.templates.length > 0);
  // WhatsApp gives a sound no caption: words typed beside one stay in the box.
  const silent = picked !== null && kindOf(picked) === "audio";
  const held = binned && leadId ? IN_THE_BIN : detail.held;

  const newest = detail.messages.at(-1)?.id;
  // Their words can change under the same message: what stood ready goes.
  const said = saidNow(detail.messages);
  const { ai, fits, put, again } = useChatAi(leadId, detail.channel, said);
  // For a server that looks whether somebody answered meanwhile (outbox.ts).
  const seenId = ai?.turns?.[detail.channel]?.state ? newest : undefined;
  const seenNow = seenId;
  // Said once, as they came back; it stays until they do something here.
  const meanwhile = ai?.meanwhile?.[detail.channel]?.words;
  const [cameBackTo, setCameBackTo] = useState<string | null | undefined>();
  if (cameBackTo === undefined && ai) setCameBackTo(meanwhile ?? null);
  // The ready answer they took, sent or changed: it doesn't come back. Another
  // one, for other words of theirs, does.
  const [taken, setTaken] = useState<{
    id: string;
    asked: string;
    answer: string;
  } | null>(null);
  // AI's words left the box by themselves: another answer may stand there now.
  const [leftBefore, setLeftBefore] = useState(written.left);
  if (leftBefore !== written.left) {
    setLeftBefore(written.left);
    setTaken(null);
  }
  const take = (offer: AiOffer | null | undefined) =>
    setTaken(
      offer
        ? {
            id: offer.messageId,
            asked: askedWith(detail.messages, offer.messageId),
            answer: answerOf(offer),
          }
        : null,
    );
  // The shelf (things-sheet.tsx): from the chip, or straight to one message.
  const [sending, setSending] = useState<{
    /** Each opening starts afresh; one that closes keeps what it showed. */
    round: number;
    open: boolean;
    start: Along | null;
    /** What stood on the screen it covers. */
    seenId?: string;
    said?: string;
  }>({ round: 0, open: false, start: null });
  const openThings = (start: Along | null = null) =>
    setSending((was) => ({
      round: was.round + 1,
      open: true,
      start,
      seenId,
      said,
    }));
  const takesThings = whatsapp && Boolean(detail.can?.includes("things"));
  // A draft somebody asked for here: it stands until something new is said.
  const [drafted, setDrafted] = useState<{
    said?: string;
    offer: AiOffer;
  } | null>(null);
  // Their tap asks for one thing: it stands ready with or without AI.
  // Not one they took back, nor while another message waits for the answer.
  const last = detail.messages.at(-1);
  const waits = ai?.turns?.[detail.channel]?.newestId;
  const tapped =
    takesThings &&
    last?.direction === "in" &&
    !last.deleted &&
    (!waits || waits === last.id)
      ? (last.thing ?? null)
      : null;
  const offered = takesThings ? ai?.offers?.[detail.channel] : undefined;
  const { shelf } = useShelf(
    Boolean(tapped && tapped !== "pay" && ai !== undefined && !offered),
  );
  const wanted = tapped
    ? readyThings(shelf).find((one) => one.id === tapped && !one.personOnly)
    : undefined;
  // The server's answer, read for the words that stand here now, and only once
  // the message it answers is on the screen.
  const standsFor = (offer: AiOffer | undefined) =>
    fits &&
    offer &&
    detail.messages.some((message) => message.id === offer.messageId)
      ? offer
      : undefined;
  const readyNow: AiOffer | undefined =
    (drafted && drafted.said === said ? drafted.offer : undefined) ??
    standsFor(offered) ??
    (wanted && last
      ? { messageId: last.id, text: wanted.words, byAi: false, thing: wanted }
      : undefined) ??
    standsFor(ai?.readyNow?.[detail.channel]);

  // Writing, recording or picking a file: AI waits. An empty box, or leaving,
  // ends it (here.ts).
  const busyWith =
    voice.state.status !== "idle"
      ? "recording"
      : adding || sending.open
        ? "choosing"
        : null;
  useEffect(() => {
    showDoing(busyWith);
  }, [busyWith]);

  // The box grows with its words up to its CSS limit, then scrolls inside;
  // browsers with field-sizing do this alone.
  useLayoutEffect(() => {
    const field = box.current;
    if (!field || globalThis.CSS?.supports?.("field-sizing", "content")) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }, [text, phone]);
  // After the box has grown: while more follows below, its edge is soft.
  useMore(box, text);

  // Answering a message: the words come next.
  useEffect(() => {
    if (quote) box.current?.focus();
  }, [quote]);

  const attach = (next: Picked | null) => {
    setPreview((old) => {
      if (old) URL.revokeObjectURL(old);
      return next && "file" in next && kindOf(next) === "image"
        ? URL.createObjectURL(next.file)
        : null;
    });
    setPicked(next);
    if (next) box.current?.focus();
  };

  const answering = quote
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

  // The queue has it, on this device, before the box is emptied: from here on
  // it goes by itself, once (outbox.ts).
  const send = (press: Press | null = null) => {
    // The words left while the finger was on Send.
    if (press && press.on !== "words") return;
    const seenId = press ? press.seenId : seenNow;
    const words = text.trim();
    if (!words && !picked) {
      if (stuck) nudge();
      return;
    }
    const common = {
      to,
      numberId: detail.sendFrom,
      seenId,
      ...answering,
    };
    // AI's words as they came are for that one message, as a ready answer is:
    // the server looks again, once, whether they wrote or were answered since.
    // Not behind one of ours that is just going: that is no other answer.
    const asItCame = written.untouched && !moving ? { ready: true } : undefined;
    // Too long for a caption: the words follow the file as their own message.
    const apart = picked !== null && !silent && words.length > CAPTION_MOST;
    const caption = silent || apart ? "" : words;
    if (!picked)
      enqueue({
        ...common,
        kind: "text",
        text: words,
        humanAgent: detail.humanAgent,
        ...asItCame,
      });
    else if ("file" in picked)
      enqueue(
        {
          ...common,
          kind: kindOf(picked),
          text: caption,
          upload: true,
          voice: picked.voice,
          filename: picked.voice ? undefined : picked.file.name,
        },
        picked.file,
      );
    else
      enqueue({
        ...common,
        kind: kindOf(picked),
        text: caption,
        savedId: picked.saved.id,
        filename: picked.saved.label,
      });
    if (apart)
      enqueue({
        to,
        numberId: detail.sendFrom,
        seenId,
        kind: "text",
        text: words,
      });
    wentAt.current = Date.now();
    dismissNotice(VOICE_NOTICE);
    if (!silent) write("");
    showDoing(null);
    setCameBackTo(null);
    take(readyNow);
    attach(null);
    onQuoteDone();
  };

  /** A message of the shelf: what the customer gets is built by the server. */
  const sendAlong = (
    { words, thing, choices, offer }: Along,
    ready = false,
    seenId = seenNow,
  ) => {
    const { kind, body, pin } = asSent(words, thing, choices);
    const common = { to, numberId: detail.sendFrom, seenId, ...answering };
    enqueue(
      whatsapp
        ? {
            ...common,
            kind,
            text: words,
            shows: body,
            ...(thing ? { thing: thing.id, mark: thing.mark } : {}),
            ...(offer && thing ? { offer } : {}),
            ...(choices.length ? { options: choices } : {}),
            ...(thing?.file?.kind === "document"
              ? { filename: thing.file.filename }
              : {}),
            ...(pin && typeof thing?.place?.latitude === "number"
              ? {
                  place: {
                    latitude: thing.place.latitude,
                    longitude: thing.place.longitude ?? 0,
                    name: thing.place.name,
                    address: thing.place.address,
                  },
                }
              : {}),
            ...(ready ? { ready: true } : {}),
          }
        : {
            ...common,
            kind: "text",
            text: body,
            humanAgent: detail.humanAgent,
          },
    );
    wentAt.current = Date.now();
    take(readyNow);
    setCameBackTo(null);
    onQuoteDone();
  };

  /** A picture or an offer made for them just now, with its words. */
  const sendMade = (file: File, words = "", offerId?: string) => {
    const common = { to, numberId: detail.sendFrom, seenId: seenNow };
    const apart = words.length > CAPTION_MOST;
    enqueue(
      {
        ...common,
        ...answering,
        kind: file.type.startsWith("image/") ? "image" : "document",
        text: apart ? "" : words,
        upload: true,
        filename: file.name,
        ...(offerId ? { offerId } : {}),
      },
      file,
    );
    if (apart) enqueue({ ...common, kind: "text", text: words });
    wentAt.current = Date.now();
    onQuoteDone();
  };

  /** Words stand in the box, so AI waits, as with typed ones. */
  const stands = () => {
    showDoing("typing");
    box.current?.focus();
  };
  /** A ready message joins what is typed; it never replaces it. */
  const add = (words: string) => {
    written.join(words);
    stands();
  };
  /** A draft, for the message that was the newest when it was asked for; else
   *  why that one doesn't wait any more. */
  const addDraft = (words: string, messageId?: string) => {
    const put = written.draft(
      words,
      aboutNow(detail.messages, messageId, mine),
    );
    if (!put) stands();
    return put;
  };
  const addOffer = (offer: AiOffer) => {
    const late = written.late(aboutNow(detail.messages, offer.messageId, mine));
    if (late) return late;
    setTaken(null);
    setDrafted({ said, offer });
    if (written.untouched) write("");
    return null;
  };

  // A held message of this chat comes back to be corrected.
  const putBack = useRef(add);
  useEffect(() => {
    putBack.current = add;
  });
  useEffect(
    () =>
      onCorrected((entry) => {
        if (entry.chat === chat) putBack.current(entry.text);
      }),
    [chat],
  );

  const onPaste = (event: ClipboardEvent) => {
    const file = event.clipboardData?.files?.[0];
    if (!file || !takesFiles) return;
    event.preventDefault();
    void checked(file).then((fits) => fits && attach({ file: fits }));
  };

  const record = async () => {
    if (Date.now() - wentAt.current < 600) return;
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
        id: VOICE_NOTICE,
        tone: "error",
        title: "Update the app to send voice notes",
        timeout: 8000,
      });
      return;
    }
    try {
      await voice.start();
      dismissNotice(VOICE_NOTICE);
    } catch (reason) {
      // What to do, in the line that stays when the card folds.
      notify({
        id: VOICE_NOTICE,
        tone: "error",
        title:
          reason instanceof DOMException && reason.name === "NotFoundError"
            ? "This device has no microphone"
            : "Allow the microphone in your settings",
        timeout: 8000,
      });
    }
  };

  const sendVoice = async () => {
    const note = await voice.finish();
    if (!note) return;
    enqueue(
      {
        to,
        numberId: detail.sendFrom,
        kind: "audio",
        text: "",
        upload: true,
        voice: true,
        seenId,
        ...answering,
      },
      note.file,
    );
    onQuoteDone();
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
      send();
    }
  };

  const agreed = async (how: string) => {
    if (!leadId) return;
    try {
      onChat(await recordOptIn(leadId, how, detail.noAt));
    } catch (reason) {
      // They wrote a new no meanwhile: it stands here before a yes is noted.
      if (reason instanceof LeadsError && reason.status === 409)
        void readThread({ ...to, leadId })
          .then((next) => next && onChat(next))
          .catch(() => undefined);
      throw reason;
    }
  };
  const recording = voice.state.status !== "idle";
  const open = state.canWrite && !held && !(whatsapp && detail.stopped);
  const ready = Boolean(text.trim() || picked);
  // Only over an empty box, and only for the newest thing they wrote.
  const standing =
    open &&
    !recording &&
    !picked &&
    !text &&
    readyNow &&
    !going.some(
      (one) => one.state !== "failed" || one.text === readyNow.text,
    ) &&
    (readyNow.messageId !== taken?.id ||
      (taken.asked !== askedWith(detail.messages, taken.id) &&
        taken.answer !== answerOf(readyNow)))
      ? readyNow
      : null;
  const whole = standing ? alongOf(standing) : null;
  // WhatsApp's limits, said while it stands here and not after Send.
  const wrong = whole ? whyNot(whole.words, whole.thing, whole.choices) : null;
  // What a tap on the round button is for, as it stood when the finger came down.
  const on = standing ? `ready:${answerOf(standing)}` : ready ? "words" : "";
  const pressed = useRef<Press | null>(null);
  const press = () => {
    pressed.current = { on, seenId };
  };
  const released = () => {
    const was = pressed.current;
    pressed.current = null;
    return was;
  };
  // Since when this answer stands there; the one that stood there on opening
  // the chat took nothing's place.
  const cameAt = useRef(0);
  const opened = useRef(false);
  useEffect(() => {
    cameAt.current = opened.current && standing ? Date.now() : 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `on` names it
  }, [on]);
  useEffect(() => {
    if (ai !== undefined) opened.current = true;
  }, [ai]);
  const sendReady = () => {
    const was = released();
    if (!standing || (was && was.on !== on)) return;
    if (Date.now() - cameAt.current < UNREAD_MS) return;
    if (whole) return wrong ? openThings(whole) : sendAlong(whole, true);
    enqueue({
      to,
      numberId: detail.sendFrom,
      ...answering,
      kind: "text",
      text: standing.text,
      humanAgent: detail.humanAgent,
      seenId,
      ready: true,
    });
    wentAt.current = Date.now();
    take(standing);
    setCameBackTo(null);
    onQuoteDone();
  };
  const editReady = () => {
    if (!standing) return;
    if (whole) return openThings(whole);
    const words = standing.text;
    take(standing);
    written.draft(words, aboutNow(detail.messages, standing.messageId, mine));
    showDoing("typing");
    const field = box.current;
    field?.focus();
    // The cursor stands behind the last word, once the box has them.
    requestAnimationFrame(() =>
      field?.setSelectionRange(words.length, words.length),
    );
  };
  const followUp = leadId ? ai?.followUp?.[detail.channel] : undefined;
  const owed = leadId ? ai?.owed?.[detail.channel] : undefined;
  /** The small cross on a promise of ours: nobody is offered it any more. */
  const putAway = async (messageId: string) => {
    if (!leadId) return;
    try {
      put(await answerChat(leadId, detail.channel, "put_away", messageId));
    } catch (reason) {
      notify({
        id: "chats-follow-up",
        tone: "error",
        title: "Not changed",
        message:
          reason instanceof LeadsError && reason.status
            ? reason.message
            : "That didn't work. Try again.",
      });
      again();
    }
  };
  const speaks = whatsapp && Boolean(detail.can?.includes("voice"));
  // Things to send stand beside the words while those are short; with a second
  // line, or a chat that needs somebody, they go down to the other helpers.
  const turn = lineOf(ai, detail.channel);
  const news =
    cameBackTo && turn && !turn.note && turn.tone !== "waiting"
      ? cameBackTo
      : null;
  const roomy =
    ai === undefined ||
    (!!turn &&
      !turn.note &&
      !news &&
      turn.tone !== "waiting" &&
      // A teammate's name needs the room itself.
      !turn.turn.name &&
      !turn.turn.writing);
  const goesOut =
    takesThings || !whatsapp ? (
      <ThingsChip onOpen={() => openThings()} />
    ) : (
      <QuickChip onOpen={() => setQuick(true)} />
    );
  // AI didn't know it: the answer can be taught, once, for everybody.
  const teaches =
    turn?.tone === "waiting" &&
    ai?.canTeach &&
    (turn.turn.why === "unsure" || turn.turn.why === "blocked_reply");
  return (
    <div
      className={`${styles.composer} ${slab.slab}`}
      data-reply-area=""
      data-notice-bar={phone ? "" : undefined}
      data-closed={open ? undefined : ""}
    >
      {open && cameBackTo && !news ? (
        <p className={turnStyles.meanwhile}>{cameBackTo}</p>
      ) : null}
      {open && leadId ? (
        <AiTurn
          ai={ai}
          leadId={leadId}
          channel={detail.channel}
          me={detail.fill?.me}
          writes={aiWrites}
          news={news}
          beside={roomy ? goesOut : null}
          shows={(id) => detail.messages.some((message) => message.id === id)}
          onAi={put}
          onStale={again}
        />
      ) : null}
      {/* A STOP first, then what else keeps a message here; then the box. */}
      {whatsapp && detail.stopped && leadId && !binned ? (
        <OptInBox
          stopped
          final={!!detail.stopFinal}
          callLink={leadLink(leadId, true)}
          onSave={agreed}
        />
      ) : held ? (
        <Held held={held} manages={manages} leadId={to.leadId} />
      ) : whatsapp && leadId && !state.canWrite ? (
        detail.optedIn ? (
          <>
            {wayOn ? (
              <WayOn
                way={wayOn}
                name={leadName}
                manages={manages}
                callLink={leadLink(leadId, true)}
              />
            ) : null}
            {!wayOn ||
            (wayOn.key === "write_first" && detail.templates.length) ? (
              <TemplateBar
                detail={detail}
                to={to}
                leadName={leadName}
                manages={manages}
                going={templateGoing}
              />
            ) : null}
          </>
        ) : (
          <OptInBox stopped={false} onSave={agreed} />
        )
      ) : !state.canWrite ? (
        <div className={reply.line}>
          <p>{state.line}</p>
          {leadId ? (
            <Link
              data-sx-feature="chats_composer_call"
              className={reply.lineGo}
              {...leadLink(leadId, true)}
            >
              <Phone size={16} aria-hidden="true" />
              Call
            </Link>
          ) : null}
        </div>
      ) : null}
      {open && (leadId || state.line) ? (
        <div className={slab.tools} ref={tools}>
          <div className={reply.helpers}>
            {leadId ? (
              <>
                {teaches ? (
                  <Link
                    data-sx-feature="chats_ai_teach"
                    data-first=""
                    className={reply.quickChip}
                    href={`/settings/ai-replies/asked?${new URLSearchParams({ lead: leadId, channel: detail.channel })}`}
                  >
                    <GraduationCap
                      size={16}
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                    Teach AI
                  </Link>
                ) : null}
                <FollowUpChip
                  leadId={leadId}
                  asked={followUp}
                  said={said}
                  onSet={again}
                  onAway={putAway}
                />
                <OwedChip
                  leadId={leadId}
                  owed={owed}
                  said={said}
                  onSet={again}
                  onAway={putAway}
                />
                <AiChip
                  ai={ai}
                  leadId={leadId}
                  channel={detail.channel}
                  accountId={detail.accountId}
                  said={said}
                  onDraft={addDraft}
                  onOffer={takesThings ? addOffer : undefined}
                  empty={!text || written.untouched}
                  inBox={written.fromAi}
                  stands={!!standing}
                  ended={fits ? ai?.ended?.[detail.channel] : undefined}
                  idle={moving}
                  onNone={again}
                />
                {roomy ? null : goesOut}
                {ai?.say ? (
                  <SayDoor
                    lead={leadId}
                    on
                    className={reply.quickChip}
                    onWords={add}
                  />
                ) : null}
              </>
            ) : null}
            {state.line ? (
              <span className={reply.left} data-tone={state.tone}>
                {state.line}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
      {open && quote ? (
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
      {open && written.other && !recording ? (
        <OtherDraft
          words={written.other}
          onUse={() => {
            written.useOther();
            stands();
          }}
          onDrop={written.dropOther}
        />
      ) : open && written.earlier && !recording ? (
        <EarlierWords onClear={() => write("")} />
      ) : null}
      {open && picked ? (
        <Waiting
          picked={picked}
          preview={preview}
          onDrop={() => attach(null)}
        />
      ) : null}
      {open && recording ? (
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
      ) : open ? (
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
              onClick={() => setAdding(true)}
            >
              <Plus size={26} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : null}
          {standing ? (
            <ReadyDraft
              ready={standing}
              wrong={wrong}
              onEdit={editReady}
              onOwn={() => {
                take(standing);
                box.current?.focus();
              }}
            />
          ) : null}
          <span
            className={standing ? reply.under : `${styles.field} ${slab.field}`}
            data-edge=""
          >
            <textarea
              ref={box}
              data-sx-feature="chats_composer_message"
              aria-label={picked && !silent ? "Add a caption" : "Write a reply"}
              placeholder={
                picked && !silent ? "Add a caption" : "Write a reply"
              }
              rows={1}
              value={text}
              maxLength={
                picked && !silent
                  ? CAPTION_MOST
                  : detail.channel === "instagram"
                    ? 1000
                    : detail.channel === "messenger"
                      ? 2000
                      : 4096
              }
              onChange={(event) => {
                write(event.target.value);
                showDoing(event.target.value ? "typing" : null);
              }}
              onKeyDown={onKey}
              onPaste={onPaste}
              onScroll={(event) => markMore(event.currentTarget)}
            />
          </span>
          {standing ? (
            <button
              data-sx-feature="chats_ready_send"
              type="button"
              className={styles.sendButton}
              aria-label={wrong ? "Shorten it first" : "Send this answer"}
              title={wrong ? "Shorten it first" : "Send this answer"}
              onPointerDown={press}
              onMouseDown={(event) => event.preventDefault()}
              onClick={sendReady}
            >
              {wrong ? (
                <PencilLine size={18} aria-hidden="true" />
              ) : (
                <SendHorizontal size={18} aria-hidden="true" />
              )}
            </button>
          ) : ready || stuck || !speaks ? (
            <button
              data-sx-feature="chats_composer_send"
              type="button"
              className={styles.sendButton}
              aria-label="Send"
              title="Send"
              disabled={!ready && !stuck}
              onPointerDown={press}
              // The keyboard stays up for the next message, as on WhatsApp.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => send(released())}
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
              onPointerDown={press}
              onClick={() => {
                // Send stood here when the finger came down.
                if (!released()?.on) void record();
              }}
            >
              <Mic size={22} strokeWidth={2} aria-hidden="true" />
            </button>
          )}
        </div>
      ) : null}
      {open && leadId ? (
        <ThingsSheet
          key={sending.round}
          open={sending.open}
          start={sending.start}
          onClose={() => setSending((was) => ({ ...was, open: false }))}
          detail={detail}
          leadId={leadId}
          leadName={leadName}
          onWords={add}
          onFile={takesFiles ? sendMade : undefined}
          // It covered the chat: what came meanwhile is read first.
          onSend={(what) =>
            sendAlong(
              what,
              Boolean(sending.start) && sending.said !== said,
              sending.seenId,
            )
          }
        />
      ) : null}
      {open && leadId && whatsapp && !takesThings ? (
        <QuickReplies
          open={quick}
          onClose={() => setQuick(false)}
          detail={detail}
          leadName={leadName}
          onPick={add}
        />
      ) : null}
      {open && adds ? (
        <AttachSheet
          open={adding}
          onClose={() => setAdding(false)}
          detail={detail}
          to={to}
          leadName={leadName}
          manages={manages}
          onPick={attach}
        />
      ) : null}
    </div>
  );
}
