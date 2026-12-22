"use client";

/**
 * Report a problem (owner, 23 Oct 2026: "bug catcher for everyone ... with the
 * greatest UX UI so any user can get that done").
 *
 * For every signed-in person, from any screen: You (the avatar on phones, the
 * gear on computers) → Report a problem; the command bar; Report on any error
 * corner card; and in the phone app, a shake. One sheet, one job, one primary
 * action at each step:
 * - Write: what went wrong (a draft per screen survives closing, a refresh
 *   and a closed app, and says so when it is back; Cancel asks before
 *   discarding it), "This stops my work",
 *   a picture of the screen taken on the device as the sheet opens (shown
 *   before it goes; none on screens with call details or messages) or one they
 *   choose, which they can mark up or blur, and an optional voice note. With
 *   it, quietly: the screen, app and device, and recent errors (scrubbed,
 *   never call content). Primary: "Send report". Ctrl+Enter (and Enter on a
 *   computer) sends too, asking "Send this report?" until "Don't ask again".
 * - Mark up: draw or blur on the picture, a step inside the sheet.
 * - Sent: "We'll tell you when it's fixed", or "Saved on this phone" with why
 *   it waits (Sales X-Ray updating, no answer, or no connection); it goes by
 *   itself as soon as it can (outbox.keepSending).
 * - Your reports: what they sent and where each stands.
 * A failure that cannot wait is a corner card with Try again; the sheet
 * keeps everything.
 */

import {
  Bug,
  Camera,
  CheckCircle2,
  CloudOff,
  ImagePlus,
  Maximize2,
  PenLine,
  TriangleAlert,
  Vibrate,
  X,
} from "lucide-react";
import dynamic from "next/dynamic";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { postFeedbackRequest } from "../feedback/feedback-client";
import { useInApp } from "../in-app-client";
import { askScreenshot, inPhoneApp } from "../leads/native-phone";
import { notify } from "../notice-center";
import { useCommandSource } from "../ui/command-registry";
import { tick } from "../ui/haptics";
import { Button } from "../ui/kit";
import { Sheet } from "../ui/sheet";
import {
  BugReportError,
  MAX_PICTURE_BYTES,
  PICTURE_TYPES,
  bugReportRequest,
  myReports,
  postBugReportNow,
  retryLater,
  savedWords,
  type MyReport,
  type ReportPicture,
} from "./bug-report-client";
import styles from "./bug-report.module.css";
import { captureScreen } from "./capture";
import { commandId } from "./command-id";
import { reportContext } from "./device";
import { MarkupEditor } from "./markup";
import { STATUS_WORDS, lookForFixes, rememberSent } from "./my-reports";
import {
  REPORT_PROBLEM_EVENT,
  openBugReport,
  reporterMounted,
  takeLeaving,
  takeWaitingReport,
  type ReportAbout,
} from "./open";
import {
  flush,
  keepNow,
  keepSending,
  list as waitingItems,
  type OutboxItem,
} from "./outbox";
import { holdState, subscribeHold } from "../release-hold";
import {
  keepDraft as keepStored,
  readDraft as readStored,
} from "../leads/drafts";
import { recentErrors } from "./recent-errors";
import { ReportButton } from "./report-button";
import { recentSteps } from "../telemetry";
import { scrubRoute } from "./scrub";
import { setShakeToReport, useShakeSetting, useShakeToReport } from "./shake";
import { VoiceNoteRow, type VoiceNote } from "./voice-note";
import {
  advancedAccess,
  advancedServer,
  requestAdvanced,
  type AdvancedAccess,
} from "./advanced-access";
import { enterSends, keySendAsks, stopAskingOnKeySend } from "./key-send";
import type { AdvancedSeed } from "./advanced-reporter";

// The large editor loads only when someone opens it.
const AdvancedReporter = dynamic(
  () => import("./advanced-reporter").then((module) => module.AdvancedReporter),
  { ssr: false },
);

/** Screens that can show call details or messages: no picture unless chosen. */
const PRIVATE_SCREENS = [
  /^\/analysis\/calls\/[^/]+/,
  /^\/chats(?:\/|$)/,
  /^\/review(?:\/|$)/,
];

export function privateScreen(path: string): boolean {
  return PRIVATE_SCREENS.some((pattern) => pattern.test(path));
}

type Picture =
  | { state: "none" }
  | { state: "taking" }
  | { state: "failed" }
  | { state: "ready"; picture: ReportPicture; url: string; marked: boolean };

type Step = "write" | "markup" | "sent" | "mine";
/** "bare": sent, but without the picture it should have carried (persona QA,
    31 Oct 2026: never "Sent" when the picture didn't go). */
type Outcome = "sent" | "bare" | "queued";

// What was typed about a screen stays for the next opening there until it is
// sent, cleared or discarded (X, Back or the scrim keep it; Cancel asks
// first). Each screen keeps its own, on this device too, so a refresh or a
// closed app never loses it (QA robot ac73fb5a, 2 Nov 2026: 40 characters gone
// on a refresh, with no warning).
type Draft = Readonly<{ words: string; blocksWork: boolean }>;
const drafts = new Map<string, Draft>();
let draftScreen = "";
function keepDraft(words: string, blocksWork: boolean) {
  drafts.set(draftScreen, { words, blocksWork });
  if (draftScreen) keepStored(draftScreen, words);
}
/** The draft about the screen at this address, which later keeps go to. */
function draftFor(path: string): Draft {
  draftScreen = `report:${scrubRoute(path)}`;
  return (
    drafts.get(draftScreen) ?? {
      words: readStored(draftScreen),
      blocksWork: false,
    }
  );
}

/** Forgets every draft; `reload` forgets only the page's copies, as a refresh does. */
export function forgetDraftForTests(reload = false) {
  if (!reload) keepDraft("", false);
  drafts.clear();
  draftScreen = "";
}

// Sending from the keyboard asks once, until "Don't ask again" (key-send.ts,
// shared with the advanced reporter).
export { KEY_SEND_STORE } from "./key-send";

const TITLES: Record<Step, string> = {
  write: "Report a problem",
  markup: "Mark up the picture",
  sent: "Thanks for telling us",
  mine: "Your reports",
};

function when(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const days = Math.floor((Date.now() - at.getTime()) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  return at.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** A saved report's own words, for its row while it waits. */
function waitingWords(item: OutboxItem): string {
  const words = (item.body as { words?: unknown } | null)?.words;
  return typeof words === "string" && words.trim() ? words : "Your report";
}

const holdingNow = () => holdState().holding;
const notHolding = () => false;

function MyReportsList() {
  const [items, setItems] = useState<MyReport[] | null>(null);
  const [failed, setFailed] = useState(false);
  // Saved on this device, not sent yet: listed first (phone personas ph1-44,
  // 1 Nov 2026: they weren't listed at all).
  const [waiting, setWaiting] = useState<OutboxItem[]>([]);
  const holding = useSyncExternalStore(subscribeHold, holdingNow, notHolding);
  useEffect(() => {
    const controller = new AbortController();
    myReports(controller.signal)
      .then(setItems)
      .catch(() => setFailed(true));
    void waitingItems().then((saved) =>
      setWaiting(saved.filter((item) => item.kind === "bug")),
    );
    return () => controller.abort();
  }, []);
  const saved = waiting.length ? (
    <ul className={styles.mine} aria-label="Waiting to send">
      {waiting.map((item) => (
        <li key={item.id} className={styles.mineRow}>
          <span className={styles.mineWords}>{waitingWords(item)}</span>
          <span className={styles.mineMeta}>
            <span className={styles.status} data-status="waiting">
              Waiting to send
            </span>
            <small>{when(new Date(item.at).toISOString())}</small>
          </span>
        </li>
      ))}
    </ul>
  ) : null;
  if (failed) {
    return (
      <>
        {saved}
        <p className={styles.fine} role="status">
          Your reports can&apos;t load right now. Try again in a moment.
        </p>
      </>
    );
  }
  if (items === null) {
    return (
      <>
        {saved}
        {holding ? (
          // A release, not a hang: what it waits for, in words.
          <p className={styles.fine} role="status">
            Sales XRay is updating. Your reports show as soon as it&apos;s back.
          </p>
        ) : (
          <div className={styles.mine} aria-busy="true">
            {[0, 1, 2].map((key) => (
              <span key={key} className={styles.mineSkeleton} />
            ))}
          </div>
        )}
      </>
    );
  }
  if (!items.length && !waiting.length) {
    return (
      <p className={styles.fine}>
        Nothing sent yet. When something goes wrong, report it here and
        we&apos;ll tell you when it&apos;s fixed.
      </p>
    );
  }
  return (
    <>
      {saved}
      <ul className={styles.mine}>
        {items.map((item) => (
          <li key={item.bugId} className={styles.mineRow}>
            <span className={styles.mineWords}>{item.words}</span>
            <span className={styles.mineMeta}>
              <span className={styles.status} data-status={item.status}>
                {STATUS_WORDS[item.status] ?? "Sent"}
              </span>
              <small>{when(item.statusAt)}</small>
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

export function BugReportSheet({
  open,
  about,
  preset = null,
  onClose,
  advanced = "off",
  onAdvanced,
  onRequestAdvanced,
}: {
  open: boolean;
  about: ReportAbout | null;
  /** A picture the phone app took of the screen before the sheet opened,
   *  or its answer still on the way. */
  preset?: Blob | Promise<Blob | null> | null;
  onClose: () => void;
  /** Whether this person may use the advanced reporter. */
  advanced?: AdvancedAccess;
  /** Opens the advanced reporter with what is written and taken so far. */
  onAdvanced?: (seed: AdvancedSeed) => void;
  /** Asks the owner to let this person use the advanced reporter. */
  onRequestAdvanced?: () => void;
}) {
  const inApp = useInApp();
  const shakeOn = useShakeSetting();
  const [words, setWords] = useState("");
  const [blocksWork, setBlocksWork] = useState(false);
  const [picture, setPicture] = useState<Picture>({ state: "none" });
  const [voice, setVoice] = useState<VoiceNote | null>(null);
  const [include, setInclude] = useState(true);
  const [sensitive, setSensitive] = useState(false);
  const [sending, setSending] = useState(false);
  // Set before anything is drawn: a second tap on Send while the first is
  // still on its way sends nothing more (production report 161, 3 Nov 2026).
  const inFlight = useRef(false);
  const [sendFailed, setSendFailed] = useState(false);
  const [pictureNote, setPictureNote] = useState<string | null>(null);
  const [route, setRoute] = useState("/");
  const [step, setStep] = useState<Step>("write");
  const [outcome, setOutcome] = useState<Outcome>("sent");
  // Why a saved report waits: an update, no answer, or no connection (ph1-44).
  const [savedWhy, setSavedWhy] = useState("");
  const [shownOpen, setShownOpen] = useState(false);
  // Bug 106 (29 Oct 2026): an old draft came back unseen and a tap put the
  // cursor mid-text, so new words merged into it. A restored draft now says
  // so, and the cursor goes to its end (on the first tap too, until typing).
  const [restored, setRestored] = useState(false);
  const [tapToEnd, setTapToEnd] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  // Sending from the keyboard asks first, until "Don't ask again" is ticked.
  const [asking, setAsking] = useState(false);
  const [dontAsk, setDontAsk] = useState(false);
  const command = useRef(commandId());
  const fileInput = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const textArea = useRef<HTMLTextAreaElement>(null);
  const opening = useRef(0);
  // The picture being taken for this opening, so Send can wait for it.
  const capturing = useRef<Promise<Blob | null> | null>(null);
  // Every picture's address made while the sheet is open (pictureUrl).
  const made = useRef<string[]>([]);
  const pictureUrl = (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    made.current.push(url);
    return url;
  };
  const wordsId = useId();
  const formId = useId();
  const askSendId = useId();

  // Each opening notes the screen it opened on (state follows the open prop).
  if (open !== shownOpen) {
    setShownOpen(open);
    if (open) {
      const path = window.location.pathname;
      const hidden = privateScreen(path);
      setRoute(scrubRoute(path + window.location.search));
      setSensitive(hidden);
      setInclude(!hidden);
      setPictureNote(null);
      setSendFailed(false);
      setStep("write");
      setPicture(hidden ? { state: "none" } : { state: "taking" });
      const draft = draftFor(path);
      setWords(draft.words);
      setBlocksWork(draft.blocksWork);
      const kept = draft.words.trim() !== "" || voice !== null;
      setRestored(kept);
      setTapToEnd(kept);
      setDiscarding(false);
      setAsking(false);
    }
  }

  // Then the picture is taken once the sheet is up, and the words get focus
  // with the cursor after anything already there.
  useEffect(() => {
    if (!open) return;
    const round = (opening.current += 1);
    const focus = window.setTimeout(() => {
      const area = textArea.current;
      if (!area) return;
      area.focus();
      area.setSelectionRange(area.value.length, area.value.length);
    }, 320);
    capturing.current = null;
    if (sensitive) return () => window.clearTimeout(focus);
    // The phone app's own picture when it took one, also when it came after
    // the sheet opened (it is of the screen before it); otherwise a copy of
    // the page.
    const start = window.setTimeout(
      () => {
        const taking = preset
          ? Promise.resolve(preset).then((shot) => shot ?? captureScreen())
          : captureScreen();
        capturing.current = taking;
        void taking.then((blob) => {
          if (round !== opening.current) return;
          const url = blob ? URL.createObjectURL(blob) : null;
          // Kept with the others until the sheet closes.
          if (url) made.current.push(url);
          setPicture(
            blob && url
              ? {
                  state: "ready",
                  picture: { blob, source: "auto" },
                  url,
                  marked: false,
                }
              : { state: "failed" },
          );
        });
      },
      preset ? 0 : 360,
    );
    return () => {
      window.clearTimeout(focus);
      window.clearTimeout(start);
    };
  }, [open, sensitive, preset]);

  // The question takes the focus, so Enter again (or Space) sends.
  useEffect(() => {
    if (asking) document.getElementById(askSendId)?.focus();
  }, [asking, askSendId]);

  // Every picture's address lives until the sheet has closed, then a moment
  // more: the preview, Mark up or blur and a re-render may still show an
  // earlier one (the test robot, 1 Nov 2026: a released preview failed to load
  // after moving pages with the reporter open).
  useEffect(() => {
    if (open) return;
    const urls = made.current;
    made.current = [];
    if (urls.length)
      window.setTimeout(
        () => urls.forEach((url) => URL.revokeObjectURL(url)),
        1000,
      );
  }, [open]);
  useEffect(() => {
    const list = made;
    return () => list.current.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  const choose = (file: File | undefined) => {
    if (!file) return;
    if (!(PICTURE_TYPES as readonly string[]).includes(file.type)) {
      setPictureNote("Choose a PNG, JPG or WebP picture.");
      return;
    }
    if (file.size > MAX_PICTURE_BYTES) {
      setPictureNote("Choose a picture under 4 MB.");
      return;
    }
    setPictureNote(null);
    setInclude(true);
    setPicture({
      state: "ready",
      picture: { blob: file, source: "upload" },
      url: pictureUrl(file),
      marked: false,
    });
  };

  const cleared = () => {
    keepDraft("", false);
    setWords("");
    setBlocksWork(false);
    setVoice(null);
    setRestored(false);
    setTapToEnd(false);
    setDiscarding(false);
    setAsking(false);
    command.current = commandId();
  };

  // Cancel throws the draft away, asking first when something was written.
  const cancel = () => {
    if (words.trim() || voice) {
      setDiscarding(true);
      return;
    }
    cleared();
    onClose();
  };

  // A voice note, marks on the picture or the error it came from say enough on
  // their own: words help, they are not a must.
  const said =
    words.trim() ||
    (voice
      ? "Voice note"
      : include && picture.state === "ready" && picture.marked
        ? "Marked on the picture"
        : (about?.title ?? ""));

  // Enter or Ctrl+Enter: the same send as the button, asking first unless the
  // person said not to. Nothing said, nothing sent.
  const sendFromKeys = () => {
    if (!said || sending) return;
    setDiscarding(false);
    if (!keySendAsks()) {
      setAsking(false);
      form.current?.requestSubmit();
      return;
    }
    if (asking) {
      document.getElementById(askSendId)?.focus();
      return;
    }
    setDontAsk(false);
    setAsking(true);
  };

  const sendAsked = () => {
    if (dontAsk) stopAskingOnKeySend();
    setAsking(false);
    form.current?.requestSubmit();
  };

  const send = async () => {
    const text = said;
    if (!text || sending || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setSendFailed(false);
    const id = command.current;
    let request: Record<string, unknown> | null = null;
    try {
      // A picture still being taken goes with the report: Send waits for it
      // (taking one gives up after 10 s) instead of going without it.
      let shot = include && picture.state === "ready" ? picture.picture : null;
      if (include && picture.state === "taking") {
        const blob = await (capturing.current ?? captureScreen());
        if (blob) shot = { blob, source: "auto" };
      }
      request = await bugReportRequest({
        commandId: id,
        words: about
          ? `${text}\n\n(About: ${about.title}${about.reference ? `, ref ${about.reference}` : ""})`
          : text,
        blocksWork,
        route,
        context: { ...(await reportContext()), trail: recentSteps() },
        errors: recentErrors(),
        picture: shot,
        voice: voice ? { blob: voice.blob, seconds: voice.seconds } : null,
      });
      const sent = await postBugReportNow(request);
      rememberSent(sent.bugId);
      tick();
      cleared();
      // Left out on purpose, or a private screen: plain "Sent". Otherwise a
      // report whose picture didn't go says so.
      const pictured = shot !== null && sent.picture !== "skipped";
      setOutcome(include && !sensitive && !pictured ? "bare" : "sent");
      setStep("sent");
      if (sent.voice === "skipped") {
        notify({
          id: "bug-report-partial",
          tone: "info",
          title: "Your report went without one part",
          message: "The voice note didn't go with it.",
        });
      }
    } catch (error) {
      // No connection: it waits on this phone and goes by itself later.
      if (request && retryLater(error) && (await keepNow("bug", id, request))) {
        tick();
        cleared();
        setSavedWhy(savedWords(error));
        setOutcome("queued");
        setStep("sent");
      } else {
        setSendFailed(true);
        notify({
          id: "bug-report-failed",
          tone: "error",
          title: "Your report didn't go",
          message:
            error instanceof BugReportError
              ? error.message
              : "Send again in a moment.",
          // Submit the current form so retry uses the latest draft and sending state.
          action: {
            label: "Try again",
            run: () => form.current?.requestSubmit(),
          },
          noReport: true,
        });
      }
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const ready = picture.state === "ready";
  const footer =
    step === "write" && asking ? (
      <div className={styles.discardAsk} role="alert">
        <span>Send this report?</span>
        <label className={styles.askAgain}>
          <input
            data-sx-feature="feedback_bug_report_dont_ask"
            type="checkbox"
            checked={dontAsk}
            onChange={(event) => setDontAsk(event.target.checked)}
          />
          Don&apos;t ask again
        </label>
        <Button
          data-sx-feature="feedback_bug_report_keep_editing"
          onClick={() => {
            setAsking(false);
            textArea.current?.focus();
          }}
        >
          Keep editing
        </Button>
        <Button
          data-sx-feature="feedback_bug_report_send"
          id={askSendId}
          variant="primary"
          disabled={!said || sending}
          onClick={sendAsked}
        >
          Send
        </Button>
      </div>
    ) : step === "write" && discarding ? (
      <div className={styles.discardAsk} role="alert">
        <span>Discard this report?</span>
        <Button
          data-sx-feature="feedback_bug_report_keep_editing"
          onClick={() => setDiscarding(false)}
        >
          Keep editing
        </Button>
        <Button
          data-sx-feature="feedback_bug_report_discard"
          variant="primary"
          onClick={() => {
            cleared();
            onClose();
          }}
        >
          Discard
        </Button>
      </div>
    ) : step === "write" ? (
      <>
        <Button data-sx-feature="feedback_bug_report_cancel" onClick={cancel}>
          Cancel
        </Button>
        <Button
          data-sx-feature="feedback_bug_report_send_report"
          data-sx-kind="submit"
          variant="primary"
          type="submit"
          form={formId}
          disabled={!said || sending}
          aria-busy={sending || undefined}
        >
          {sending ? "Sending…" : sendFailed ? "Try again" : "Send report"}
        </Button>
      </>
    ) : step === "sent" ? (
      <>
        <Button
          data-sx-feature="feedback_bug_report_your_reports"
          onClick={() => setStep("mine")}
        >
          Your reports
        </Button>
        <Button
          data-sx-feature="feedback_bug_report_done"
          variant="primary"
          onClick={onClose}
        >
          Done
        </Button>
      </>
    ) : step === "mine" ? (
      <>
        <Button
          data-sx-feature="feedback_bug_report_report_a_problem"
          onClick={() => setStep("write")}
        >
          Report a problem
        </Button>
        <Button
          data-sx-feature="feedback_bug_report_done"
          variant="primary"
          onClick={onClose}
        >
          Done
        </Button>
      </>
    ) : undefined;

  return (
    <Sheet
      data-sx-feature="feedback_bug_report_sheet"
      open={open}
      onClose={onClose}
      title={TITLES[step]}
      description={
        step === "write"
          ? "Tell us what went wrong. The team gets it straight away."
          : undefined
      }
      wide="center"
      footer={footer}
    >
      {step === "markup" && ready ? (
        <MarkupEditor
          source={picture.picture.blob}
          onCancel={() => setStep("write")}
          onDone={(marked) => {
            setPicture({
              state: "ready",
              picture: { blob: marked, source: picture.picture.source },
              url: pictureUrl(marked),
              marked: true,
            });
            setInclude(true);
            setStep("write");
          }}
        />
      ) : step === "sent" ? (
        <div className={styles.sent} role="status">
          <span
            className={styles.sentIcon}
            data-outcome={outcome}
            aria-hidden="true"
          >
            {outcome === "queued" ? (
              <CloudOff size={26} />
            ) : (
              <CheckCircle2 size={28} />
            )}
          </span>
          <strong>
            {outcome === "sent"
              ? "Sent. We'll tell you when it's fixed."
              : outcome === "bare"
                ? "Sent without a picture."
                : "Saved on this phone."}
          </strong>
          <p>
            {outcome === "sent"
              ? "The team sees it now. When it's fixed, a note appears here in the app."
              : outcome === "bare"
                ? "A picture of the screen couldn't be taken this time, so your words went on their own. When it's fixed, a note appears here in the app."
                : `${savedWhy} You can keep working.`}
          </p>
        </div>
      ) : step === "mine" ? (
        <MyReportsList />
      ) : (
        <form
          ref={form}
          id={formId}
          // Its own picture leaves the reporter out (capture.ts).
          data-bug-reporter=""
          className={styles.form}
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          {about ? (
            <p className={styles.about}>
              <TriangleAlert size={15} aria-hidden="true" />
              <span>About: {about.title}</span>
            </p>
          ) : null}
          <div className={styles.field}>
            <div className={styles.fieldHead}>
              <label className={styles.label} htmlFor={wordsId}>
                What went wrong?
              </label>
              {restored ? (
                <p className={styles.restored} role="status">
                  Draft restored ·
                  <button
                    data-sx-feature="feedback_bug_report_clear"
                    type="button"
                    className={styles.inlineAction}
                    onClick={() => {
                      cleared();
                      textArea.current?.focus();
                    }}
                  >
                    Clear
                  </button>
                </p>
              ) : null}
            </div>
            <textarea
              data-sx-feature="feedback_bug_report_what_did_you_do"
              id={wordsId}
              ref={textArea}
              className={styles.words}
              value={words}
              rows={4}
              maxLength={4000}
              autoCapitalize="sentences"
              placeholder="What did you do, and what happened instead?"
              onClick={(event) => {
                if (!tapToEnd) return;
                setTapToEnd(false);
                const area = event.currentTarget;
                area.setSelectionRange(area.value.length, area.value.length);
              }}
              onChange={(event) => {
                setWords(event.target.value);
                setTapToEnd(false);
                setDiscarding(false);
                setAsking(false);
                keepDraft(event.target.value, blocksWork);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.altKey)
                  return;
                // Enter that picks a word (Hindi, Marathi) is the keyboard's.
                if (event.nativeEvent.isComposing || event.keyCode === 229)
                  return;
                if (!event.ctrlKey && !event.metaKey && !enterSends()) return;
                event.preventDefault();
                sendFromKeys();
              }}
            />
          </div>
          <div className={styles.chips}>
            <button
              data-sx-feature="feedback_bug_report_this_stops_my_work"
              type="button"
              className={styles.chip}
              aria-pressed={blocksWork}
              onClick={() => {
                tick();
                setBlocksWork(!blocksWork);
                keepDraft(words, !blocksWork);
              }}
            >
              <TriangleAlert size={15} aria-hidden="true" />
              This stops my work
            </button>
            <VoiceNoteRow note={voice} onChange={setVoice} />
          </div>
          <div className={styles.picture} data-state={picture.state}>
            {ready && include ? (
              <>
                <button
                  data-sx-feature="feedback_bug_report_mark_up_or_blur"
                  type="button"
                  className={styles.thumbButton}
                  aria-label="Mark up or blur the picture"
                  onClick={() => setStep("markup")}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- a local blob preview */}
                  <img
                    className={styles.thumb}
                    src={picture.url}
                    alt="Picture of the screen that goes with your report"
                  />
                </button>
                <div className={styles.pictureWords}>
                  <strong>
                    {picture.picture.source === "auto"
                      ? "Picture of this screen"
                      : "Your picture"}
                  </strong>
                  <button
                    data-sx-feature="feedback_bug_report_step"
                    type="button"
                    className={styles.inlineAction}
                    onClick={() => setStep("markup")}
                  >
                    <PenLine size={13} aria-hidden="true" />
                    {picture.marked ? "Marked up · change" : "Mark up or blur"}
                  </button>
                </div>
                <button
                  data-sx-feature="feedback_bug_report_leave_the_picture_out"
                  type="button"
                  className={styles.remove}
                  aria-label="Leave the picture out"
                  onClick={() => setInclude(false)}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </>
            ) : picture.state === "taking" ? (
              <>
                <span className={styles.thumbLoading} aria-hidden="true" />
                <div className={styles.pictureWords}>
                  <strong>Taking a picture of this screen…</strong>
                  <small>You can start typing.</small>
                </div>
              </>
            ) : (
              <>
                <span className={styles.thumbEmpty} aria-hidden="true">
                  <Camera size={18} />
                </span>
                <div className={styles.pictureWords}>
                  <strong>No picture</strong>
                  <small>
                    {picture.state === "failed"
                      ? "Couldn't take one here. Choose a picture instead."
                      : sensitive && !ready
                        ? "This screen can show call details or messages, so no picture is taken."
                        : "Choose a picture if it helps."}
                  </small>
                </div>
                {ready ? (
                  <Button
                    data-sx-feature="feedback_bug_report_add_it_back"
                    variant="ghost"
                    onClick={() => setInclude(true)}
                  >
                    Add it back
                  </Button>
                ) : null}
              </>
            )}
          </div>
          <div className={styles.chips}>
            <button
              data-sx-feature="feedback_bug_report_choose_a_picture"
              type="button"
              className={styles.chip}
              onClick={() => fileInput.current?.click()}
            >
              <ImagePlus size={15} aria-hidden="true" />
              {ready && picture.picture.source === "upload"
                ? "Choose another picture"
                : "Choose a picture"}
            </button>
            <input
              data-sx-feature="feedback_bug_report_file_choose"
              ref={fileInput}
              className={styles.file}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(event) => {
                choose(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
            {advanced === "on" && onAdvanced ? (
              <button
                data-sx-feature="feedback_bug_report_open_advanced_reporter"
                type="button"
                className={styles.chip}
                onClick={() =>
                  onAdvanced({
                    words,
                    blocksWork,
                    about,
                    picture: ready && include ? picture.picture.blob : null,
                    source: ready ? picture.picture.source : "auto",
                    sensitive,
                  })
                }
              >
                <Maximize2 size={15} aria-hidden="true" />
                Open advanced reporter
              </button>
            ) : null}
            {inApp ? (
              <button
                data-sx-feature="feedback_bug_report_shake_to_report"
                type="button"
                className={styles.chip}
                aria-pressed={shakeOn}
                onClick={() => setShakeToReport(!shakeOn)}
              >
                <Vibrate size={15} aria-hidden="true" />
                Shake to report {shakeOn ? "on" : "off"}
              </button>
            ) : null}
          </div>
          {pictureNote ? (
            <small className={styles.note} role="alert">
              {pictureNote}
            </small>
          ) : null}
          <p className={styles.fine}>
            We also send which screen you were on, your app and device, and
            recent error messages. Never your calls.{" "}
            <button
              data-sx-feature="feedback_bug_report_your_reports"
              type="button"
              className={styles.inlineAction}
              onClick={() => setStep("mine")}
            >
              Your reports
            </button>
            {advanced === "off" && onRequestAdvanced ? (
              <>
                {" · "}
                <button
                  data-sx-feature="feedback_bug_report_request_advanced_reporter"
                  type="button"
                  className={styles.inlineAction}
                  onClick={onRequestAdvanced}
                >
                  Request advanced reporter
                </button>
              </>
            ) : advanced === "requested" ? (
              " · Advanced reporter asked for"
            ) : null}
          </p>
        </form>
      )}
    </Sheet>
  );
}

const COMMANDS = {
  commands: [
    {
      id: "bug-report:open",
      group: "Help",
      label: "Report a problem",
      hint: "Tell the team about a bug",
      keywords: "bug issue broken feedback support",
      icon: <Bug size={16} aria-hidden="true" />,
      run: () => openBugReport(),
    },
  ],
};

/** Send what waited offline: reports and feedback, oldest first. */
async function sendWaiting(
  item: OutboxItem,
): Promise<"sent" | "retry" | "drop"> {
  try {
    if (item.kind === "bug") {
      const sent = await postBugReportNow(item.body as Record<string, unknown>);
      rememberSent(sent.bugId);
    } else {
      await postFeedbackRequest(item.body as Record<string, unknown>);
    }
    return "sent";
  } catch (error) {
    return retryLater(error) ? "retry" : "drop";
  }
}

/**
 * Mounted once in the app frame: opens the sheet on REPORT_PROBLEM_EVENT (and
 * on a shake in the phone app), offers "Report a problem" in the command bar,
 * sends what waited offline, and says when a report has been fixed.
 */
export function BugReportHost() {
  const inApp = useInApp();
  const [open, setOpen] = useState(false);
  const [about, setAbout] = useState<ReportAbout | null>(null);
  const [preset, setPreset] = useState<Blob | Promise<Blob | null> | null>(
    null,
  );
  const [access, setAccess] = useState<AdvancedAccess>("off");
  const [advanced, setAdvanced] = useState<AdvancedSeed | null>(null);
  useEffect(() => reporterMounted(), []);
  // Asked again each time the reporter opens: an old or failed answer is
  // not the last word (advanced-access.ts).
  useEffect(() => {
    void advancedAccess().then(setAccess);
  }, [open]);
  // Ctrl Shift B (⌘⇧B) opens the advanced reporter straight away.
  useEffect(() => {
    if (access !== "on") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !(event.ctrlKey || event.metaKey) ||
        !event.shiftKey ||
        event.altKey ||
        event.key.toLowerCase() !== "b"
      )
        return;
      event.preventDefault();
      setOpen(false);
      const draft = draftFor(window.location.pathname);
      setAdvanced({
        words: draft.words,
        blocksWork: draft.blocksWork,
        about: null,
        picture: null,
        source: "auto",
        sensitive: privateScreen(window.location.pathname),
      });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [access]);
  useEffect(() => {
    let latest = 0;
    const show = (event: Event) => {
      const detail = (event as CustomEvent<ReportAbout | null>).detail ?? null;
      const round = (latest += 1);
      const reveal = (shot: Blob | Promise<Blob | null> | null) => {
        if (round !== latest) return;
        setAbout(detail);
        setPreset(shot);
        setOpen(true);
      };
      // In the phone app the phone takes the picture, before the sheet covers
      // the screen (a closing You menu gets a moment to leave first).
      if (!inPhoneApp() || privateScreen(window.location.pathname)) {
        reveal(null);
        return;
      }
      const take = () => {
        // A picture is optional. Older phone bridges can take two seconds
        // to answer; reporting must still open over a menu straight away.
        // A late picture is still of the screen as it was, phone bars and
        // all, so the sheet keeps waiting for it (at most the bridge's 2 s)
        // before it copies the page (Dipak, 20 Dec 2026: the copy came
        // out cut short).
        const asked = Promise.race([
          askScreenshot().catch(() => null),
          new Promise<null>((resolve) => {
            window.setTimeout(() => resolve(null), 2_100);
          }),
        ]);
        let timer: ReturnType<typeof setTimeout>;
        const deadline = new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 400);
        });
        void Promise.race([asked, deadline])
          .then((shot) => reveal(shot ?? asked))
          .finally(() => clearTimeout(timer));
      };
      // Asked from a sheet (You): the phone's picture waits until it has
      // closed, and a moment more for the screen to show it (phone personas,
      // 1 Nov 2026: the picture was the account menu), at most 1.2 s.
      const from = takeLeaving();
      const started = Date.now();
      const wait = () => {
        if (!from || !from.open || Date.now() - started > 1200)
          window.setTimeout(take, from ? 150 : 120);
        else window.setTimeout(wait, 50);
      };
      wait();
    };
    window.addEventListener(REPORT_PROBLEM_EVENT, show);
    // Asked for before this loaded (the frame loads it once the page is quiet).
    const waiting = takeWaitingReport();
    if (waiting)
      show(
        new CustomEvent<ReportAbout | null>(REPORT_PROBLEM_EVENT, {
          detail: waiting.about,
        }),
      );
    return () => {
      latest += 1;
      window.removeEventListener(REPORT_PROBLEM_EVENT, show);
    };
  }, []);
  useCommandSource("bug-report", COMMANDS);
  const onShake = useCallback(() => {
    tick();
    openBugReport();
  }, []);
  // Over a menu or another sheet too (bug #5, 25 Oct 2026); not over the reporter.
  useShakeToReport(inApp && !open && !advanced, onShake);

  useEffect(() => {
    // Whatever waits goes as soon as it can (outbox.keepSending, ph1-45).
    const stopSending = keepSending(async () => {
      const sent = await flush(sendWaiting);
      if (sent) {
        notify({
          id: "bug-report-outbox",
          tone: "success",
          title:
            sent === 1
              ? "Your saved report has gone to the team."
              : `${sent} saved reports have gone to the team.`,
        });
      }
      return (await waitingItems()).length;
    });
    // A little after the frame is up: say if a report has been fixed.
    const look = window.setTimeout(() => {
      void lookForFixes()
        .then((fixed) => {
          for (const report of fixed.slice(0, 2)) {
            notify({
              id: `bug-fixed-${report.bugId}`,
              tone: "success",
              title: `Solved: “${report.words.slice(0, 60)}${report.words.length > 60 ? "…" : ""}”`,
              message: "Thanks for reporting it. If it still happens, tell us.",
              timeout: 12_000,
              action: { label: "Report again", run: () => openBugReport() },
            });
          }
        })
        .catch(() => {});
    }, 8000);
    return () => {
      stopSending();
      window.clearTimeout(look);
    };
  }, []);

  return (
    <>
      <BugReportSheet
        open={open}
        about={about}
        preset={preset}
        onClose={() => setOpen(false)}
        advanced={access}
        onAdvanced={(seed) => {
          setOpen(false);
          setAdvanced(seed);
        }}
        onRequestAdvanced={
          advancedServer()
            ? () => {
                void requestAdvanced().then(
                  (state) => {
                    setAccess(state);
                    notify({
                      id: "bug-report-advanced",
                      tone: "success",
                      title:
                        "Asked. The owner decides; it shows here once you're in.",
                    });
                  },
                  (error: unknown) =>
                    notify({
                      id: "bug-report-advanced",
                      tone: "error",
                      title:
                        error instanceof BugReportError
                          ? error.message
                          : "Your request didn't go. Try again in a moment.",
                    }),
                );
              }
            : undefined
        }
      />
      {advanced ? (
        <AdvancedReporter
          open
          seed={advanced}
          onClose={() => setAdvanced(null)}
          onSent={() => keepDraft("", false)}
        />
      ) : null}
      {inApp || open || advanced ? null : <ReportButton />}
    </>
  );
}
