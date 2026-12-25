/**
 * Whether the person is in the middle of something. A new version is never
 * taken, and no pop-up opens, while somebody types, records, plays a call, is
 * on a call, has a question or an unsent message open, or a file is on its way.
 */
import { dictating } from "../ask-dipak/use-dictation";
import { goingNow } from "../chats/outbox";
import { callToAnswer, dialledLead } from "../leads/pending-answer";
import { holdState } from "../release-hold";
import { writesNow } from "../sync/write-queue";

const EDITABLE =
  'textarea, input:not([type]), input[type="text"], input[type="email"], input[type="tel"], input[type="number"], input[type="password"], input[type="url"], input[type="date"], input[type="time"], [contenteditable=""], [contenteditable="true"]';
/** A search is not work: its words alone hold nothing back. */
const SEARCH = '[data-sx-search], [type="search"], [role="search"] *';

/** A choice made in a form that is not sent yet. A switch that saves at once
 *  stands outside a form. */
const CHOICE =
  'form select, form input[type="checkbox"], form input[type="radio"]';
/** A picked file is kept by its page only: that page stays as it is. A chat
 *  shows its file, photo or voice note over the reply box until it goes. */
const FILE = 'input[type="file"]:not([data-shows-file])';
const FILE_WAITS = "[data-file-waits]";

const words = (field: Element) =>
  field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
    ? field.value.trim()
    : (field.textContent ?? "").trim();

const typed = new Set<Element>();
const chosen = new Set<Element>();
/** The page a file was picked on, while it is still that page. */
let pickedOn: string | null = null;
const microphones = new Set<MediaStream>();
let touchedAt = -Infinity;
let tappedAt = -Infinity;
let watching = 0;
let stopWatching: (() => void) | null = null;

/** Listens for typing, touches and the microphone while the app is open. */
export function watchCalm(now: () => number = Date.now): () => void {
  if (++watching === 1) {
    const input = (event: Event) => {
      if (event.target instanceof Element && event.target.matches(EDITABLE))
        typed.add(event.target);
    };
    const change = (event: Event) => {
      const field = event.target;
      if (!(field instanceof Element)) return;
      if (field.matches(CHOICE)) chosen.add(field);
      if (field.matches(FILE) && (field as HTMLInputElement).files?.length)
        pickedOn = window.location.pathname;
    };
    // Sent: what was chosen is no longer waiting in the form.
    const submit = (event: Event) => {
      for (const field of chosen)
        if ((event.target as Element | null)?.contains(field))
          chosen.delete(field);
    };
    const touch = () => {
      touchedAt = now();
    };
    const click = () => {
      tappedAt = now();
      touch();
    };
    const options = { capture: true, passive: true } as const;
    document.addEventListener("input", input, options);
    document.addEventListener("change", change, options);
    document.addEventListener("submit", submit, options);
    document.addEventListener("click", click, options);
    const touches = ["pointerdown", "keydown", "wheel", "touchmove"] as const;
    for (const name of touches) document.addEventListener(name, touch, options);
    // Every recorder asks for the microphone here: its stream says when it ends.
    const devices = navigator.mediaDevices as MediaDevices | undefined;
    const ask = devices?.getUserMedia;
    if (devices && ask)
      devices.getUserMedia = async (wants) => {
        const stream = await ask.call(devices, wants);
        microphones.add(stream);
        return stream;
      };
    stopWatching = () => {
      document.removeEventListener("input", input, options);
      document.removeEventListener("change", change, options);
      document.removeEventListener("submit", submit, options);
      document.removeEventListener("click", click, options);
      for (const name of touches)
        document.removeEventListener(name, touch, options);
      if (devices && ask) devices.getUserMedia = ask;
      typed.clear();
      chosen.clear();
      pickedOn = null;
      microphones.clear();
      touchedAt = -Infinity;
      tappedAt = -Infinity;
    };
  }
  return () => {
    if (--watching === 0) stopWatching?.();
  };
}

/** When the screen was last touched, and when something on it was tapped. */
export const lastTouch = () => touchedAt;
export const lastTap = () => tappedAt;

function typing(): boolean {
  if (pickedOn !== null && pickedOn !== window.location.pathname)
    pickedOn = null;
  if (pickedOn !== null || document.querySelector(FILE_WAITS)) return true;
  for (const field of chosen) {
    if (field.isConnected) return true;
    chosen.delete(field);
  }
  for (const field of typed) {
    if (!field.isConnected) typed.delete(field);
    else if (words(field) && !field.matches(SEARCH)) return true;
  }
  const focused = document.activeElement;
  if (focused?.matches(EDITABLE)) return true;
  // A draft brought back from before counts as typed words.
  return [...document.querySelectorAll('textarea, [contenteditable="true"]')]
    .filter((field) => !(field as HTMLTextAreaElement).readOnly)
    .some((field) => words(field) !== "" && !field.matches(SEARCH));
}

function recording(): boolean {
  if (dictating()) return true;
  for (const stream of microphones) {
    if (stream.getTracks().some((track) => track.readyState === "live"))
      return true;
    microphones.delete(stream);
  }
  return false;
}

const playing = () =>
  (navigator.mediaSession as MediaSession | undefined)?.playbackState ===
    "playing" ||
  [...document.querySelectorAll<HTMLMediaElement>("audio, video")].some(
    (media) => !media.paused && !media.muted,
  );

export type Busy =
  | "typing"
  | "recording"
  | "playing"
  | "call"
  | "sending"
  | "sheet"
  | "release";

/** What holds a new version back now; null when nothing does. */
export function busyWith({
  account,
  uploading,
  now = Date.now(),
}: {
  /** This phone's seller, for the question after a call (answerAccount). */
  account: string | null;
  /** A file is on its way. */
  uploading: boolean;
  now?: number;
}): Busy | null {
  if (uploading) return "sending";
  // Marked as sent only by the server's answer; the queue itself survives.
  // Changes the phone's storage refused live in this page only.
  if (writesNow().sending || writesNow().storageFull) return "sending";
  if (goingNow()) return "sending";
  if (dialledLead(now) !== null || callToAnswer(account)) return "call";
  if (recording()) return "recording";
  if (typing()) return "typing";
  if (document.querySelector('dialog[open], [aria-modal="true"]'))
    return "sheet";
  if (playing()) return "playing";
  if (holdState().holding || holdState().kept > 0) return "release";
  return null;
}
