"use client";

/**
 * Call capture setup, one screen at a time (owner, 30 Oct 2026: "simple clicks
 * and disclosure one by one"). Each screen has one sentence on why, one primary
 * button, and Android's own screen when one is needed; it goes on by itself.
 *
 * 1. Your name and phone (the profile the upload's write-eligibility check reads).
 * 2. What Sales X-Ray captures and why, then the owner's approved consent words
 *    (auto-analysis), never pre-ticked. "Not now" is recorded and asked again.
 * 3. The call recordings folder (Android's folder picker), with the recorder's
 *    switch when it is off.
 * 4. Running in the background: battery, and Autostart on phones that need it.
 * 5. Uploads on (the app's own confirmation shows the words again), then
 *    "You're set" with the last recording found, recorded for Team.
 *
 * The web shows 1 and 2, then "finish on your phone". The look is "Set up this
 * phone"'s (phone-onboarding.module.css): a full screen, buttons in thumb reach.
 */

import { CALLS_PAGE_NAME } from "../calls-page-name";
import {
  BatteryCharging,
  CheckCircle2,
  CircleDashed,
  Mic,
  Power,
  ShieldCheck,
  Smartphone,
  UploadCloud,
  UserRound,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  normalizeProfilePhoneInput,
  readAccountProfile,
  updateAccountProfile,
  validE164Phone,
  type AccountProfileRecord,
} from "../account-profile-client";
import {
  acquisition,
  parsePolicy,
  type UploadPolicy,
} from "../acquisition-client";
import { PLAY_LISTING } from "../app-compatibility-provider";
import { openBugReport } from "../bug-report/open";
import { markPhoneOnboarded } from "../leads/phone-onboarding";
import styles from "../leads/phone-onboarding.module.css";
import { recorderGuide } from "../leads/phone-setup-words";
import {
  askNotifications,
  autoCaptureSetup,
  buzz,
  captureForSetup,
  forgetCaptureForSetup,
  onPhoneSignal,
  openDialer,
  pickRecordingsFolder,
  recorderOpen,
  setupMark,
  setupOpen,
  setupStatus,
  type SetupStatus,
} from "../leads/native-phone";
import { notify } from "../notice-center";
import {
  chooseAutoAnalysis,
  readAutoAnalysis,
  type AutoAnalysis,
} from "../settings/auto-analysis-client";
import { useBackClose } from "../ui/back-close";
import { Button, Skeleton } from "../ui/kit";
import { Picker } from "../ui/picker";
import { recordCaptureSetup, type CaptureSetup } from "./capture-setup-client";
import {
  finishedPhone,
  markRecordingsLater,
  markTestCall,
  phoneFacts,
  recordingProven,
  recordingsReady,
  savedWhen,
  stepsFor,
  stepsWith,
  type CaptureStep,
  type PhoneFacts,
  uploadsCanWait,
} from "./capture-setup-rules";
import own from "./capture-setup.module.css";
import { batterySaidDone } from "./permissions-rules";
import { named } from "./product-name";

type Phone = { status: SetupStatus | null; facts: PhoneFacts | null };

/** One step's screen: icon, title, the why, then its buttons. */
function Screen({
  icon: Icon,
  title,
  titleId,
  line,
  children,
  actions,
}: {
  icon: LucideIcon;
  title: string;
  titleId: string;
  line?: ReactNode;
  children?: ReactNode;
  actions: ReactNode;
}) {
  return (
    <>
      <div className={styles.body}>
        <span className={styles.icon}>
          <Icon size={28} aria-hidden="true" />
        </span>
        <h1
          id={titleId}
          className={`${styles.title} ${own.title}`}
          tabIndex={-1}
        >
          {named(title)}
        </h1>
        {line ? (
          <p className={styles.line}>
            {typeof line === "string" ? named(line) : line}
          </p>
        ) : null}
        {children}
      </div>
      <div className={styles.actions}>
        {actions}
        {/* Persona QA, 31 Oct 2026: a seller stuck on a setup screen can say so. */}
        <button
          data-sx-feature="capture_setup_flow_report_a_problem"
          type="button"
          className={own.report}
          onClick={() =>
            openBugReport({ title: `Call capture setup: ${title}` })
          }
        >
          Report a problem
        </button>
      </div>
    </>
  );
}

const message = (reason: unknown) =>
  reason instanceof Error && reason.message ? reason.message : "Try again.";

/** Step 1: the name and phone the upload's check needs. */
function ProfileStep({
  titleId,
  onDone,
}: {
  titleId: string;
  onDone: () => void;
}) {
  const [profile, setProfile] = useState<AccountProfileRecord | null>(null);
  const [failed, setFailed] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [issue, setIssue] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    readAccountProfile(controller.signal).then(
      (found) => {
        setProfile(found);
        setName(found.name ?? "");
        setPhone(found.phone_number_e164 ?? "");
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, []);

  const save = async () => {
    if (!profile) return;
    const fullName = name.trim().replace(/\s+/g, " ");
    const number = normalizeProfilePhoneInput(phone, "IN");
    if (!fullName) return setIssue("Add your name.");
    if (!validE164Phone(number))
      return setIssue(
        "Add your mobile number: 10 digits, or + and the country code.",
      );
    setIssue(null);
    setSaving(true);
    try {
      await updateAccountProfile({
        full_name: fullName,
        phone_number_e164: number,
        expected_revision: profile.revision,
      });
      onDone();
    } catch {
      setIssue("Not saved. Check the number and try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Screen
      icon={UserRound}
      title="Your name and phone"
      titleId={titleId}
      line="Your team sees who made each call, and Sales XRay uploads calls only for a seller with a name and phone number."
      actions={
        <Button
          data-sx-feature="capture_setup_flow_save"
          variant="primary"
          disabled={!profile || saving}
          aria-busy={saving || undefined}
          onClick={() => void save()}
        >
          {saving ? "Saving…" : "Save and continue"}
        </Button>
      }
    >
      {failed ? (
        <p className={own.note} role="status">
          Your profile couldn&apos;t load. Check your connection, then open this
          page again.
        </p>
      ) : !profile ? (
        <Skeleton height={120} />
      ) : (
        <form
          className={own.form}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label>
            <span>Your name</span>
            <input
              data-sx-feature="capture_setup_flow_name"
              value={name}
              autoComplete="name"
              maxLength={200}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label>
            <span>Your mobile number</span>
            <input
              data-sx-feature="capture_setup_flow_option_98765_43210"
              value={phone}
              inputMode="tel"
              autoComplete="tel"
              maxLength={20}
              placeholder="98765 43210"
              onChange={(event) => setPhone(event.target.value)}
            />
            <small>10 digits, or + and the country code.</small>
          </label>
          {issue ? (
            <p className={own.issue} role="alert">
              {issue}
            </p>
          ) : null}
        </form>
      )}
    </Screen>
  );
}

/** What is captured and why, in plain words, around the owner's sealed sentence. */
const CAPTURES = [
  "Sales XRay checks the recordings folder you choose, also when the app is closed.",
  "It uploads only calls with your leads: the lead's number and the call's time must match. Other calls and files stay on your phone.",
  "You get 60 seconds to Undo each upload.",
  `Each call is analysed for its report, at your organisation's AI setting. Audio is encrypted and can be deleted from ${CALLS_PAGE_NAME}.`,
];

/** Step 2: the disclosure, then agreeing (the standing consent) or not now. */
function ConsentStep({
  titleId,
  setup,
  personal,
  onAgreed,
  onDeclined,
}: {
  titleId: string;
  setup: CaptureSetup;
  personal: boolean;
  onAgreed: () => void;
  onDeclined: (next: CaptureSetup) => void;
}) {
  const [view, setView] = useState<AutoAnalysis | null>(null);
  const [terms, setTerms] = useState<UploadPolicy | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (personal) return;
    const controller = new AbortController();
    Promise.all([
      readAutoAnalysis(controller.signal),
      acquisition("/upload-policy", { signal: controller.signal }).then(
        parsePolicy,
      ),
    ]).then(
      ([next, policy]) => {
        setView(next);
        setTerms(policy);
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [personal]);

  if (personal)
    return (
      <Screen
        icon={ShieldCheck}
        title="Your calls in your own workspace"
        titleId={titleId}
        line="Calls upload by themselves in an organisation's workspace. Here, Sales XRay finds each lead call's recording on this phone, and you choose to upload it."
        actions={
          <Button
            data-sx-feature="setup_consent_continue"
            variant="primary"
            onClick={onAgreed}
          >
            Continue
          </Button>
        }
      />
    );

  const agreed = view?.state === "on" || setup.consent === "on";
  const notice = view?.notice;
  const agree = async () => {
    if (!notice || !terms) return;
    setSaving(true);
    try {
      await chooseAutoAnalysis({
        decision: "granted",
        notice,
        uploadPolicySha256: terms.policy_sha256,
      });
      buzz("done");
      onAgreed();
    } catch (reason) {
      notify({
        id: "capture-setup",
        tone: "error",
        title: "Not saved",
        message: message(reason),
      });
    } finally {
      setSaving(false);
    }
  };
  const decline = async () => {
    setSaving(true);
    try {
      onDeclined(await recordCaptureSetup({ outcome: "declined" }));
    } catch (reason) {
      notify({
        id: "capture-setup",
        tone: "error",
        title: "Not saved",
        message: message(reason),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Screen
      icon={ShieldCheck}
      title="What Sales XRay captures"
      titleId={titleId}
      line="So every call with a lead gets its report, without you uploading it."
      actions={
        agreed ? (
          <Button
            data-sx-feature="setup_consent_continue"
            variant="primary"
            onClick={onAgreed}
          >
            Continue
          </Button>
        ) : (
          <>
            <Button
              data-sx-feature="capture_setup_flow_i_agree"
              variant="primary"
              disabled={saving || !notice || !terms}
              aria-busy={saving || undefined}
              onClick={() => void agree()}
            >
              I agree
            </Button>
            <Button
              data-sx-feature="setup_consent_decline"
              variant="ghost"
              disabled={saving}
              onClick={() => void decline()}
            >
              Not now
            </Button>
          </>
        )
      }
    >
      <ul className={own.captures}>
        {CAPTURES.map((line) => (
          <li key={line}>{named(line)}</li>
        ))}
      </ul>
      {failed ? (
        <p className={own.note} role="status">
          The consent words couldn&apos;t load. Check your connection, then open
          this page again.
        </p>
      ) : !notice ? (
        <Skeleton height={96} />
      ) : agreed ? (
        // Someone who agreed sees their date and goes on; the words stay one
        // tap away instead of a second wall (phone personas, v1.21, 1 Nov 2026).
        <details className={own.agreedWords}>
          <summary data-sx-feature="capture_setup_flow_read_what_you_agreed">
            Read what you agreed to
          </summary>
          <div className={own.words}>
            <strong>{notice.title}</strong>
            <p>{notice.text}</p>
            {terms?.privacy_details ? (
              <small>{terms.privacy_details}</small>
            ) : null}
          </div>
        </details>
      ) : (
        <div className={own.words}>
          <strong>{notice.title}</strong>
          <p>{notice.text}</p>
          {terms?.privacy_details ? (
            <small>{terms.privacy_details}</small>
          ) : null}
        </div>
      )}
      {agreed ? (
        <p className={own.note}>
          You agreed
          {view?.since || setup.consent_since
            ? ` on ${new Date(
                String(view?.since ?? setup.consent_since),
              ).toLocaleDateString("en-IN", {
                day: "numeric",
                month: "short",
                timeZone: "Asia/Kolkata",
              })}`
            : ""}
          . Turn it off any time in Settings, Privacy.
        </p>
      ) : (
        <p className={own.note}>
          Not now keeps calls on your phone. We&apos;ll ask again tomorrow.
        </p>
      )}
    </Screen>
  );
}

/** A recording's length as a clock: 0:10. */
const clock = (ms: number) => {
  const seconds = Math.max(1, Math.round(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/** The phone's own word in a sentence: "Redmi" for a Redmi 13, else its maker. */
function phoneWord(model: string, family: string): string {
  const first = model.trim().split(/\s+/)[0] ?? "";
  return /^(redmi|poco|galaxy|pixel|oneplus|nord|iqoo|realme|vivo|oppo)$/i.test(
    first,
  )
    ? first
    : (BRAND[family] ?? "phone");
}

/** A test call's recording is looked for this long after the seller comes back. */
const TEST_WAIT_MS = 45_000;

type TestCall = { started: number; found: number | null; gaveUp: boolean };

type RecordingItem = {
  key: "recorder" | "folder" | "test";
  label: string;
  done: boolean;
  say: string;
};

/**
 * Step 3: recording as one checked list (competitor teardown #6, 1 Nov 2026):
 * the Phone app's switch, the recordings folder, then a 10-second test call
 * the seller places, until a recording is found. Each line checks itself and
 * says what is still missing; a Phone app that keeps recordings private says
 * so first.
 */
function RecordingsStep({
  titleId,
  phone,
  leave,
  refresh,
  onDone,
  onSkip,
}: {
  titleId: string;
  phone: Phone;
  leave: (after: () => Promise<void>) => void;
  refresh: () => Promise<Phone>;
  onDone: () => void;
  /** Skip the test call: on, and no closing "isn't working yet" screen. */
  onSkip: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [test, setTest] = useState<TestCall | null>(null);
  const [now] = useState(() => Date.now());
  const look = useRef(refresh);
  useEffect(() => {
    look.current = refresh;
  });

  // A test call is out: its recording is looked for every few seconds and when
  // the app comes back, until it is found or the seller has been back a while.
  const waitingFrom =
    test && test.found === null && !test.gaveUp ? test.started : null;
  useEffect(() => {
    if (waitingFrom === null) return;
    let stopped = false;
    let giveUp: number | undefined;
    const check = async () => {
      const next = await look.current();
      const newest = next.facts?.newestMs ?? null;
      if (stopped || newest === null || newest < waitingFrom) return;
      if (next.facts) markTestCall(next.facts.device);
      setTest((value) => (value ? { ...value, found: newest } : value));
    };
    const timer = window.setInterval(() => void check(), 4_000);
    const stop = onPhoneSignal((event) => {
      if (event !== "resume") return;
      void check();
      giveUp ??= window.setTimeout(
        () =>
          setTest((value) =>
            value && value.found === null ? { ...value, gaveUp: true } : value,
          ),
        TEST_WAIT_MS,
      );
    });
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.clearTimeout(giveUp);
      stop();
    };
  }, [waitingFrom]);

  const facts = phone.facts;
  const status = phone.status;
  if (!facts || !status) return null;
  const guide = recorderGuide(status.recorder, status.family);
  const dialer = status.recorder?.dialerLabel ?? "your Phone app";
  const Dialer = dialer.charAt(0).toUpperCase() + dialer.slice(1);

  if (facts.privateDialler)
    return (
      <Screen
        icon={Mic}
        title={`${Dialer} keeps recordings private here`}
        titleId={titleId}
        line={guide.lead}
        actions={
          <>
            {status.recorder?.switchTo ? (
              <Button
                data-sx-feature="capture_setup_flow_choose_the_phone_app"
                variant="primary"
                onClick={() => {
                  void recorderOpen("defaultDialer").then((opened) => {
                    if (opened)
                      leave(async () => {
                        const next = await refresh();
                        if (!next.facts?.privateDialler)
                          setNote("Now pick its recordings folder.");
                      });
                  });
                }}
              >
                Choose the Phone app
              </Button>
            ) : null}
            <Button
              data-sx-feature="capture_setup_flow_continue_without_recordings"
              variant={status.recorder?.switchTo ? "ghost" : "primary"}
              onClick={onDone}
            >
              Continue without recordings
            </Button>
          </>
        }
      >
        <ol className={styles.steps}>
          {guide.steps.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ol>
        {note ? <p className={own.note}>{note}</p> : null}
      </Screen>
    );

  const recorderOn =
    !facts.recorderOff &&
    (status.recorder?.recording === "on" || status.checks.recorder === true);
  const tested = test?.found ?? null;
  const proven = tested !== null || recordingProven(facts);
  const when = savedWhen(facts.newestMs, now);
  const testSay =
    tested !== null
      ? `Test recording found ✓${facts.newestDurationMs ? ` ${clock(facts.newestDurationMs)}` : ""}`
      : proven
        ? when
          ? `Last call recording found ${when}.`
          : "A call recording was found."
        : !test
          ? "Call anyone for 10 seconds from your Phone app (a friend, or your own voicemail), then come back."
          : !test.gaveUp
            ? "Looking for the test recording…"
            : recorderOn
              ? `No recording arrived in the folder you chose. Check ${dialer} records all calls, or choose the folder again, then test again.`
              : `No recording arrived: turn on Call recording in ${dialer} for all calls, then test again.`;
  const items: RecordingItem[] = [
    {
      key: "recorder",
      label: `Call recording on in ${dialer}`,
      done: recorderOn,
      say: recorderOn
        ? "On."
        : facts.recorderOff
          ? "Off: calls aren't saved yet."
          : "This phone can't say: check it records all calls.",
    },
    {
      key: "folder",
      label: "Recordings folder chosen",
      done: facts.folderPicked,
      // Name the folder and the two taps (SX-AUTOUPLOAD, 25 Nov 2026: sellers picked "Recordings" while the
      // dialer saved to "Music/Recordings/Call Recordings", so nothing ever uploaded; judged design U2).
      say: facts.folderPicked
        ? "Chosen."
        : folderHint(status.recorder?.folders),
    },
    { key: "test", label: "10-second test call", done: proven, say: testSay },
  ];
  const left = items.filter((item) => !item.done).length;
  const first = items.find((item) => !item.done)?.key ?? null;

  const chooseFolder = () => {
    setBusy(true);
    setNote(null);
    void pickRecordingsFolder().then(async (picked) => {
      const next = picked ? await refresh() : phone;
      setBusy(false);
      if (!next.facts?.folderPicked)
        setNote("No folder chosen yet. Tap Choose the folder again.");
    });
  };
  const startTest = () => {
    setTest({ started: Date.now(), found: null, gaveUp: false });
    openDialer();
  };

  let actions: ReactNode;
  if (first === "recorder")
    actions = (
      <>
        <Button
          data-sx-feature="capture_setup_flow_open_call_recording_settings"
          variant="primary"
          onClick={() => {
            void setupOpen("recorder").then((opened) => {
              if (!opened) {
                setNote(
                  "Open your Phone app's settings yourself, then come back.",
                );
                return;
              }
              // A switch the phone can read is checked on the way back; one it
              // can't counts as done once the seller has been there.
              leave(async () => {
                if (status.recorder?.recording !== "off")
                  await setupMark("recorder", true);
                await refresh();
              });
            });
          }}
        >
          Open call recording settings
        </Button>
        <Button
          data-sx-feature="capture_setup_flow_up_mark"
          variant="ghost"
          onClick={() => {
            void setupMark("recorder", true).then(() => refresh());
          }}
        >
          It&apos;s on
        </Button>
      </>
    );
  else if (first === "folder")
    actions = (
      <Button
        data-sx-feature="capture_setup_flow_choose_the_folder"
        variant="primary"
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={chooseFolder}
      >
        Choose the folder
      </Button>
    );
  else if (first === "test")
    actions = (
      <>
        {/* Skip beside the dialer, never under the fold (Redmi QA on
            production, 10 Nov 2026: at 130% text it showed only after a
            scroll, so the test call felt forced). */}
        <span className={own.pair}>
          {!test || test.gaveUp ? (
            <Button
              data-sx-feature="capture_setup_flow_start_test"
              variant="primary"
              onClick={startTest}
            >
              {test ? "Test again" : "Open the dialer"}
            </Button>
          ) : null}
          <Button
            data-sx-feature="capture_setup_flow_skip_the_test_call"
            variant="ghost"
            aria-label="Skip the test call"
            onClick={onSkip}
          >
            Skip
          </Button>
        </span>
        {test?.gaveUp && recorderOn ? (
          <Button
            data-sx-feature="capture_setup_flow_choose_the_folder_again"
            variant="ghost"
            disabled={busy}
            onClick={chooseFolder}
          >
            Choose the folder again
          </Button>
        ) : null}
      </>
    );
  else
    actions = (
      <Button
        data-sx-feature="setup_recordings_continue"
        variant="primary"
        onClick={onDone}
      >
        Continue
      </Button>
    );

  return (
    <Screen
      icon={Mic}
      title={
        left
          ? `Your ${phoneWord(facts.model, facts.family)} can record · ${left === 1 ? "1 step" : `${left} steps`}`
          : "Recording works"
      }
      titleId={titleId}
      line="Each step checks itself."
      actions={actions}
    >
      <ul className={own.checks} aria-label="Recording setup">
        {items.map((item) => (
          <li key={item.key} data-on={item.done ? "" : undefined}>
            {item.done ? (
              <CheckCircle2 size={18} aria-hidden="true" />
            ) : (
              <CircleDashed size={18} aria-hidden="true" />
            )}
            <span>
              {item.label}
              <span className={own.hidden}>
                {item.done ? " done" : " not done"}
              </span>
              <span
                className={own.why}
                role={item.key === "test" ? "status" : undefined}
              >
                {named(item.say)}
              </span>
            </span>
          </li>
        ))}
      </ul>
      {first === "recorder" ? (
        <ol className={styles.steps}>
          {guide.steps.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ol>
      ) : null}
      {note ? (
        <p className={own.issue} role="status">
          {note}
        </p>
      ) : null}
    </Screen>
  );
}

const BRAND: Record<string, string> = {
  xiaomi: "Xiaomi",
  samsung: "Samsung",
  vivo: "Vivo",
  oppo: "Oppo",
  realme: "Realme",
  oneplus: "OnePlus",
  huawei: "Huawei",
};

/** Step 4: battery, then Autostart on the brands that stop apps. */
function BackgroundStep({
  titleId,
  phone,
  leave,
  refresh,
  onDone,
}: {
  titleId: string;
  phone: Phone;
  leave: (after: () => Promise<void>) => void;
  refresh: () => Promise<Phone>;
  onDone: () => void;
}) {
  const [tried, setTried] = useState(false);
  // Some phones never report the change: after one try the seller may go on.
  const [pastBattery, setPastBattery] = useState(false);
  const facts = phone.facts;
  if (!facts) return null;
  const autostartLeft = facts.autostartNeeded && !facts.autostart;
  // App info's own switch, for when Allow shows nothing: a Play build may not
  // ask Android's question, whose dialog then closes before it shows (Redmi
  // Note 8 Pro on Android 13, persona QA, 31 Oct 2026). HyperOS opens its own
  // Battery saver list either way (Redmi 13) and leaves the app on "Battery saver".
  const where =
    facts.family === "xiaomi"
      ? "tap Battery saver, then No restrictions"
      : "tap Battery or App battery usage, then Unrestricted";
  const afterBattery = async () => {
    const next = (await refresh()).facts;
    if (next?.battery && !(next.autostartNeeded && !next.autostart)) onDone();
  };
  const skipBattery = () => (autostartLeft ? setPastBattery(true) : onDone());

  if (!facts.battery && !pastBattery)
    return (
      <Screen
        icon={BatteryCharging}
        title="Let Sales XRay run in the background"
        titleId={titleId}
        line={
          facts.family === "xiaomi"
            ? "So calls upload when the app is closed, not only when you open it. On the next screen, choose No restrictions."
            : "So calls upload when the app is closed, not only when you open it. It uses very little battery."
        }
        actions={
          tried ? (
            <>
              <Button
                data-sx-feature="capture_setup_flow_open_app_info"
                variant="primary"
                onClick={() => {
                  // App info itself: any key the phone doesn't know opens it.
                  void setupOpen("appInfo").then((opened) => {
                    if (opened) leave(afterBattery);
                  });
                }}
              >
                Open App info
              </Button>
              <Button
                data-sx-feature="setup_battery_skip"
                variant="ghost"
                onClick={skipBattery}
              >
                Skip for now
              </Button>
            </>
          ) : (
            <Button
              data-sx-feature="capture_setup_flow_allow"
              variant="primary"
              onClick={() => {
                setTried(true);
                void setupOpen("battery").then((opened) => {
                  if (opened) leave(afterBattery);
                });
              }}
            >
              Allow
            </Button>
          )
        }
      >
        {tried ? (
          <p className={own.note} role="status">
            Not allowed yet. If nothing opened, open App info, then {where}.
          </p>
        ) : null}
      </Screen>
    );

  return (
    <Screen
      icon={Power}
      title="Turn on Autostart"
      titleId={titleId}
      line={`${BRAND[facts.family] ?? "Your"} phones stop apps after a restart unless Autostart is on. Switch Sales XRay on, then come back.`}
      actions={
        <>
          <Button
            data-sx-feature="capture_setup_flow_open_autostart"
            variant="primary"
            onClick={() => {
              void setupOpen("autostart").then((opened) => {
                // Android can't tell an app whether Autostart is on: coming back
                // counts. A phone with no Autostart list (App info opened
                // instead, or nothing) has nothing to switch on.
                const mark = async () => {
                  await setupMark("autostart", true);
                  await refresh();
                  onDone();
                };
                if (opened) leave(mark);
                else void mark();
              });
            }}
          >
            Open Autostart
          </Button>
          <Button
            data-sx-feature="setup_autostart_skip"
            variant="ghost"
            onClick={onDone}
          >
            Skip for now
          </Button>
        </>
      }
    >
      <p className={own.note}>
        If App info opens instead of a list, this phone has no Autostart switch.
        Press Back: nothing else to do there.
      </p>
    </Screen>
  );
}

/** Step 5: upload notices (Undo needs them), then uploads on. */
function UploadsStep({
  titleId,
  phone,
  leave,
  refresh,
  onDone,
  onProblem,
  onLater,
  required = false,
  organisation = null,
}: {
  titleId: string;
  phone: Phone;
  leave: (after: () => Promise<void>) => void;
  refresh: () => Promise<Phone>;
  onDone: () => void;
  onProblem: (step: "profile" | "consent") => void;
  /** Not now: into the app, asked again tomorrow. Absent for whoever can't skip this step. */
  onLater?: () => void;
  /** An organisation's seller, who can't skip this step. */
  required?: boolean;
  organisation?: string | null;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const facts = phone.facts;
  // Any network unless the seller picks Wi-Fi only (owner, bug 120, 3 Nov 2026).
  const [wifiOnly, setWifiOnly] = useState(facts?.wifiOnly ?? false);
  if (!facts) return null;

  const turnOn = async () => {
    setBusy(true);
    setNote(null);
    try {
      const status = await autoCaptureSetup(true, wifiOnly);
      await refresh();
      if (status.on) onDone();
      else setNote("Uploads are still off. Tap Turn uploads on, then Turn on.");
    } catch (reason) {
      const code = reason instanceof Error ? reason.message : "";
      if (code === "profile_required") onProblem("profile");
      else if (code === "standing_consent_required") onProblem("consent");
      else
        setNote(
          "Uploads didn't turn on. Check that the folder is still chosen, then try again.",
        );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen
      icon={UploadCloud}
      title="Turn uploads on"
      titleId={titleId}
      // A required step says why it can't be skipped: Back here leaves the app
      // (bug sweep N1, 8 Nov 2026: it closed with no word of why).
      line={
        required && !onLater
          ? `${organisation ?? "Your company"} asks every seller to turn this on. Calls with your leads then upload by themselves, with 60 seconds to Undo each one.`
          : facts.privateDialler
            ? "Your Phone app keeps its recordings private, so calls from this phone don't upload yet. You can turn this on now or later."
            : "Calls with your leads upload by themselves. A notice gives you 60 seconds to Undo each one."
      }
      actions={
        <>
          {!facts.notifications ? (
            <Button
              data-sx-feature="capture_setup_flow_allow_upload_notices"
              variant="primary"
              disabled={busy}
              onClick={() => {
                if (facts.notificationsBlocked) {
                  void setupOpen("notifications").then((opened) => {
                    if (opened) leave(async () => void (await refresh()));
                  });
                  return;
                }
                setBusy(true);
                void askNotifications()
                  .then(() => refresh())
                  .finally(() => setBusy(false));
              }}
            >
              Allow upload notices
            </Button>
          ) : (
            <Button
              data-sx-feature="capture_setup_flow_turn_uploads_on"
              variant="primary"
              disabled={busy}
              aria-busy={busy || undefined}
              onClick={() => void turnOn()}
            >
              Turn uploads on
            </Button>
          )}
          {onLater ? (
            <Button
              data-sx-feature="setup_uploads_later"
              variant="ghost"
              disabled={busy}
              onClick={onLater}
            >
              Not now
            </Button>
          ) : null}
        </>
      }
    >
      <label className={own.choice}>
        <span>Upload using</span>
        <Picker
          data-sx-feature="capture_setup_flow_upload_using"
          sxKeys={["any", "wifi"]}
          title="Upload using"
          value={wifiOnly ? "wifi" : "any"}
          options={[
            { key: "any", label: "Wi-Fi or mobile data" },
            { key: "wifi", label: "Wi-Fi only" },
          ]}
          disabled={busy}
          onChange={(key) => setWifiOnly(key === "wifi")}
        />
      </label>
      {note ? (
        <p className={own.issue} role="status">
          {note}
        </p>
      ) : null}
    </Screen>
  );
}

/** The last screen: what is on, and the newest recording this phone found. */
function DoneStep({
  titleId,
  phone,
  setup,
  personal,
  onDone,
  onRecordings,
  onLater,
  skippedTest = false,
}: {
  titleId: string;
  phone: Phone;
  setup: CaptureSetup;
  personal: boolean;
  /** The seller skipped the test call in this run. */
  skippedTest?: boolean;
  onDone: (next: CaptureSetup | null) => void;
  /** Back to the recording check, when recordings don't work yet. */
  onRecordings: () => void;
  /** Not now with recordings not working: asked again tomorrow. */
  onLater: () => void;
}) {
  const facts = phone.facts;
  const [saved, setSaved] = useState<CaptureSetup | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [now] = useState(() => Date.now());
  const key = useRef<string | null>(null);
  // An organisation's phone finishes only with its recordings working
  // (orchestrator, 1 Nov 2026: one finished with no folder, counted as done for
  // good, and its seller sent no recording in a week).
  const stuck = !personal && facts !== null && !recordingsReady(facts);
  // Just skipped the test call: straight on, as Not now would (owner's S2, 10
  // Nov 2026), with no screen saying recording isn't working yet.
  const skipEnd = stuck && skippedTest;
  const ended = useRef(false);
  useEffect(() => {
    if (!skipEnd || ended.current) return;
    ended.current = true;
    onLater();
  }, [skipEnd, onLater]);

  // Recorded for Team as soon as the screen shows, once recordings work.
  useEffect(() => {
    if (personal || !facts || stuck) return;
    key.current ??= crypto.randomUUID();
    let alive = true;
    recordCaptureSetup(
      { outcome: "completed", phone: finishedPhone(facts) },
      key.current,
    ).then(
      (next) => {
        if (!alive) return;
        setSaved(next);
        buzz("done");
      },
      () => {
        if (alive) setFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [personal, facts, attempt, stuck]);

  if (!facts || skipEnd) return null;
  const when = savedWhen(facts.newestMs, now);
  const recordings = facts.folderPicked && !facts.privateDialler;
  // Each line, and what a line left undone means for the seller (persona QA,
  // 31 Oct 2026: "You're set" with two empty ticks and no word on why).
  const lines: [string, boolean, string][] = [
    ["Your name and phone", setup.profile_complete !== false, ""],
    ...(personal
      ? []
      : ([["Agreed to call capture", true, ""]] as [
          string,
          boolean,
          string,
        ][])),
    // The folder line says only whether a folder was chosen (phone personas,
    // v1.21: it stayed empty after one was, because the Phone app keeps its
    // own recordings private); that gets a line of its own.
    [
      "Recordings folder chosen",
      facts.folderPicked,
      "Not chosen yet. Add a call's recording on its lead, or go through this setup again from Settings.",
    ],
    ...(facts.privateDialler
      ? ([
          [
            "Phone app shares its recordings",
            false,
            "Your Phone app keeps its recordings private. Add a call's recording on its lead.",
          ],
        ] as [string, boolean, string][])
      : recordings
        ? ([
            [
              "Test recording found",
              recordingProven(facts),
              "Not yet. Call anyone for 10 seconds from your Phone app: Sales XRay finds the recording by itself.",
            ],
          ] as [string, boolean, string][])
        : []),
    [
      "Runs in the background",
      facts.battery && (!facts.autostartNeeded || facts.autostart),
      "Not yet. Calls upload when you open Sales XRay.",
    ],
    // Which lead a recording belongs to: only a company's calls upload by themselves.
    ...(personal || facts.callHistory === null
      ? []
      : ([
          [
            "Call history allowed",
            facts.callHistory,
            "Not yet. Calls wait on your phone until you allow it in Settings, Call uploads.",
          ],
        ] as [string, boolean, string][])),
    ...(personal
      ? []
      : ([
          [
            "Uploads on",
            facts.uploadsOn,
            "Not yet. Calls stay on your phone until uploads are on.",
          ],
        ] as [string, boolean, string][])),
  ];
  const left = lines.filter(([, on]) => !on).length;
  return (
    <Screen
      icon={stuck ? Mic : CheckCircle2}
      title={
        stuck
          ? "Recording isn't working yet"
          : left
            ? "Almost set"
            : "You're set"
      }
      titleId={titleId}
      line={
        stuck
          ? facts.privateDialler
            ? "Your Phone app keeps call recordings to itself, so none reach Sales XRay yet."
            : !facts.folderPicked
              ? "No recordings folder is chosen, so no call's recording reaches Sales XRay yet."
              : facts.recorderOff
                ? "Call recording is off in your Phone app, so calls aren't saved yet."
                : "No call recording was found yet. A 10-second test call checks it."
          : !recordings
            ? "You can start working. What's left is below."
            : when
              ? `Last call recording found ${when}.`
              : "No call recording found yet. Call a lead: its recording uploads by itself."
      }
      actions={
        stuck ? (
          <>
            <Button
              data-sx-feature="capture_setup_flow_set_up_recording"
              variant="primary"
              onClick={onRecordings}
            >
              Set up recording
            </Button>
            <Button
              data-sx-feature="setup_complete_later"
              variant="ghost"
              onClick={onLater}
            >
              Not now
            </Button>
          </>
        ) : failed && !saved ? (
          <Button
            data-sx-feature="capture_setup_flow_try_again"
            variant="primary"
            onClick={() => {
              setFailed(false);
              setAttempt((value) => value + 1);
            }}
          >
            Try again
          </Button>
        ) : (
          <Button
            data-sx-feature="capture_setup_flow_start_working"
            variant="primary"
            disabled={!personal && !saved}
            onClick={() => onDone(saved)}
          >
            Start working
          </Button>
        )
      }
    >
      <ul className={own.checks}>
        {lines.map(([label, on, why]) => (
          <li key={label} data-on={on ? "" : undefined}>
            {on ? (
              <CheckCircle2 size={18} aria-hidden="true" />
            ) : (
              <CircleDashed size={18} aria-hidden="true" />
            )}
            <span>
              {label}
              <span className={own.hidden}>{on ? " done" : " not done"}</span>
              {!on && why ? (
                <span className={own.why}>{named(why)}</span>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      {failed && !saved ? (
        <p className={own.issue} role="status">
          This couldn&apos;t be saved. Check your connection and try again.
        </p>
      ) : null}
    </Screen>
  );
}

/** What the phone step says: on the web, finish on the phone; in the app,
 *  update only when this build really can't upload (bug report #164: the
 *  Google Play app was told to update from Google Play when the phone was
 *  only slow to answer). */

/** "Not yet: Android opens MIUI / sound_recorder / call_rec (12 recordings). Tap Use this folder, then Allow." */
export function folderHint(
  folders: ReadonlyArray<{ path: string; recordings: number }> | undefined,
): string {
  const found = folders?.find((folder) => folder.recordings > 0);
  if (!found) return "Not yet: Android opens it for you.";
  const path = found.path.split("/").filter(Boolean).join(" / ");
  const count =
    found.recordings === 1 ? "1 recording" : `${found.recordings} recordings`;
  return `Not yet: Android opens ${path} (${count}). Tap Use this folder, then Allow.`;
}

export function phoneStepWords(
  inApp: boolean,
  status: SetupStatus | null,
): { title: string; line: string; play: string | null } {
  if (!inApp)
    return {
      title: "Now finish on your phone",
      line: "Calls are captured on the phone you call from. Open Sales XRay there to choose the recordings folder, let it run in the background and turn uploads on.",
      play: "Get Sales XRay on Google Play",
    };
  if (!status)
    return {
      title: "Your phone didn't answer in time",
      line: "Sales XRay couldn't check this phone just now. Close this and tap Fix recording again in a moment.",
      play: null,
    };
  if (!status.folderPickSupported)
    return {
      title: "This phone can't share recordings",
      line: "This phone's Android version is too old for Sales XRay to read call recordings. Calls are still logged.",
      play: null,
    };
  return {
    title: "Update Sales XRay",
    line: "This version can't upload calls by itself. Update it from Google Play, then open it again.",
    play: "Update on Google Play",
  };
}

/** The web's last screen, an app too old to upload calls by itself, or a phone that didn't answer. */
function PhoneStep({
  titleId,
  inApp,
  status,
  onDone,
}: {
  titleId: string;
  inApp: boolean;
  status: SetupStatus | null;
  onDone: () => void;
}) {
  const words = phoneStepWords(inApp, status);
  return (
    <Screen
      icon={Smartphone}
      title={words.title}
      titleId={titleId}
      line={words.line}
      actions={
        <Button
          data-sx-feature="setup_phone_continue"
          variant="primary"
          onClick={onDone}
        >
          Continue
        </Button>
      }
    >
      {words.play ? (
        <a
          data-sx-feature="capture_setup_flow_play"
          className={own.link}
          href={PLAY_LISTING}
          target="_blank"
          rel="noreferrer"
        >
          {words.play}
        </a>
      ) : null}
    </Screen>
  );
}

export function CaptureSetupFlow({
  setup: first,
  phone: start,
  inApp,
  required,
  role = null,
  organisation,
  onFinish,
  onDeclined,
  onClose,
  startAt,
  switchBack = null,
}: {
  setup: CaptureSetup;
  /** The phone app's answer when the flow opened; null on the web. */
  phone: { status: SetupStatus | null } | null;
  inApp: boolean;
  /** An organisation's seller: no close, and Not now is recorded. */
  required: boolean;
  /** Their role in this workspace: owners and admins may leave uploads for later. */
  role?: string | null;
  organisation: string | null;
  onFinish: (next: CaptureSetup | null) => void;
  /** The workspace the seller came from: always one tap away (ph2-15). */
  switchBack?: { name: string; run: () => void } | null;
  onDeclined: (next: CaptureSetup) => void;
  onClose: () => void;
  /** Review fixtures, and a fix (the no-recording line on Calls and Reports):
      open at this step; a phone step is added when this phone looks set. */
  startAt?: CaptureStep;
}) {
  const personal = first.workspace === "personal";
  const [setup, setSetup] = useState(first);
  const [phone, setPhone] = useState<Phone>(() => ({
    status: start?.status ?? null,
    facts: null,
  }));
  const [steps, setSteps] = useState<CaptureStep[] | null>(null);
  const [index, setIndex] = useState(0);
  const [away, setAway] = useState(false);
  // The seller skipped the test call in this run: no closing screen saying
  // recording isn't working yet (owner's S2, 10 Nov 2026: fewer steps).
  const [skippedTest, setSkippedTest] = useState(false);
  const afterAway = useRef<(() => Promise<void>) | null>(null);
  const titleId = useId();

  const refresh = useCallback(async (): Promise<Phone> => {
    if (!inApp) return { status: null, facts: null };
    // Back from Android's screens: read the phone afresh.
    forgetCaptureForSetup();
    const [status, capture] = await Promise.all([
      setupStatus(),
      captureForSetup(),
    ]);
    const next = {
      status,
      facts: phoneFacts(status, capture, { battery: batterySaidDone() }),
    };
    setPhone(next);
    return next;
  }, [inApp]);

  // The steps, from what the server and this phone say when it opens.
  useEffect(() => {
    let alive = true;
    void (async () => {
      const [status, capture] = inApp
        ? await Promise.all([setupStatus(), captureForSetup()])
        : [null, null];
      if (!alive) return;
      // The checklist's battery Done counts here too (permissions-rules).
      const facts = phoneFacts(status, capture, { battery: batterySaidDone() });
      setPhone({ status, facts });
      const planned = stepsWith(stepsFor(first, facts), startAt);
      setSteps(planned);
      if (startAt) setIndex(Math.max(0, planned.indexOf(startAt)));
    })();
    return () => {
      alive = false;
    };
  }, [first, inApp, startAt]);

  // Back from one of Android's screens: read the phone again, then go on.
  useEffect(() => {
    if (!away) return;
    return onPhoneSignal((event) => {
      if (event !== "resume") return;
      setAway(false);
      const then = afterAway.current;
      afterAway.current = null;
      void then?.();
    });
  }, [away]);
  const leave = useCallback((after: () => Promise<void>) => {
    afterAway.current = after;
    setAway(true);
  }, []);

  const next = useCallback(() => {
    setIndex((at) => at + 1);
  }, []);
  // Back closes an optional run; a required one stays until it is done or declined.
  useBackClose(!required, onClose);

  // A modal dialog, above the page and its sheets.
  const frame = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = frame.current;
    if (node && !node.open) node.showModal?.();
  }, [steps]);

  const step = steps?.[index];
  // Each step starts at its title: a screen reader says it, and no button is
  // lit before anyone tapped.
  useEffect(() => {
    if (step) document.getElementById(titleId)?.focus({ preventScroll: true });
  }, [step, titleId]);
  // Past the last step (the web's steps end without "done").
  useEffect(() => {
    if (steps && index >= steps.length) onFinish(setup);
  }, [steps, index, setup, onFinish]);
  if (!steps || !step) return null;

  const problem = (fix: "profile" | "consent" | "recordings") => {
    // A refusal from the phone, or recordings not working at the end: that
    // step again, then back here.
    setSteps([...steps.slice(0, index), fix, ...steps.slice(index)]);
  };

  // Not now: into the app, and this phone asks again a day later.
  const later = (title: string, words: string) => {
    if (phone.facts) markRecordingsLater(phone.facts.device);
    if (inApp) markPhoneOnboarded();
    notify({ id: "capture-setup", tone: "info", title, message: words });
    onFinish(setup);
  };

  let screen: ReactNode;
  switch (step) {
    case "profile":
      screen = (
        <ProfileStep
          titleId={titleId}
          onDone={() => {
            setSetup((value) => ({ ...value, profile_complete: true }));
            next();
          }}
        />
      );
      break;
    case "consent":
      screen = (
        <ConsentStep
          titleId={titleId}
          setup={setup}
          personal={personal}
          onAgreed={() => {
            setSetup((value) =>
              personal ? value : { ...value, consent: "on" },
            );
            next();
          }}
          onDeclined={(saved) => {
            notify({
              id: "capture-setup",
              tone: "info",
              title: "Calls stay on your phone",
              message:
                "We'll ask again tomorrow. Turn call capture on any time in Settings, Privacy.",
            });
            onDeclined(saved);
          }}
        />
      );
      break;
    case "recordings":
      screen = (
        <RecordingsStep
          titleId={titleId}
          phone={phone}
          leave={leave}
          refresh={refresh}
          onDone={next}
          onSkip={() => {
            setSkippedTest(true);
            next();
          }}
        />
      );
      break;
    case "background":
      screen = (
        <BackgroundStep
          titleId={titleId}
          phone={phone}
          leave={leave}
          refresh={refresh}
          onDone={next}
        />
      );
      break;
    case "uploads":
      screen = (
        <UploadsStep
          titleId={titleId}
          phone={phone}
          leave={leave}
          refresh={refresh}
          onDone={next}
          onProblem={problem}
          onLater={
            required && phone.facts && uploadsCanWait(role, phone.facts)
              ? () =>
                  // Only the notices may be missing: this turns nothing off.
                  phone.facts?.uploadsOn
                    ? later(
                        "Uploads stay on",
                        "We'll ask about the rest tomorrow. Change it any time in Settings, Selling.",
                      )
                    : later(
                        "Uploads are off",
                        "Calls stay on your phone. We'll ask again tomorrow, or turn it on any time in Settings, Selling.",
                      )
              : undefined
          }
          required={required}
          organisation={organisation}
        />
      );
      break;
    case "done":
      screen = (
        <DoneStep
          titleId={titleId}
          phone={phone}
          setup={setup}
          personal={personal}
          skippedTest={skippedTest}
          onDone={(saved) => {
            // This phone went through what "Set up this phone" asks: it never asks again by itself.
            if (inApp) markPhoneOnboarded();
            onFinish(saved ?? setup);
          }}
          onRecordings={() => problem("recordings")}
          onLater={() =>
            later(
              "Recording isn't set up",
              "We'll ask again tomorrow. Set it up any time in Settings, Selling.",
            )
          }
        />
      );
      break;
    case "phone":
      screen = (
        <PhoneStep
          titleId={titleId}
          inApp={inApp}
          status={phone.status}
          onDone={next}
        />
      );
      break;
  }

  return (
    <dialog
      data-sx-feature="capture_setup_flow_page_dialog"
      ref={frame}
      className={styles.page}
      aria-labelledby={titleId}
      data-step={step}
      onCancel={(event) => {
        event.preventDefault();
        if (!required) onClose();
      }}
    >
      <div className={styles.top}>
        {steps.length > 1 ? (
          <ol
            className={own.bars}
            aria-label={`Step ${index + 1} of ${steps.length}`}
          >
            {steps.map((item, at) => (
              <li
                key={`${item}-${at}`}
                data-on={at <= index ? "" : undefined}
              />
            ))}
          </ol>
        ) : (
          <span />
        )}
        {required ? (
          organisation ? (
            <span className={own.where}>{organisation}</span>
          ) : null
        ) : (
          <button
            data-sx-feature="capture_setup_flow_close_call_capture_setup"
            type="button"
            className={styles.close}
            aria-label="Close call capture setup"
            onClick={onClose}
          >
            <X size={20} aria-hidden="true" />
          </button>
        )}
      </div>
      {away ? (
        <p className={own.away} role="status">
          Waiting for you to come back…
        </p>
      ) : null}
      {screen}
      {!required && step !== "done" ? (
        <div className={own.skip}>
          <Button
            data-sx-feature="capture_setup_flow_skip"
            variant="ghost"
            onClick={next}
          >
            Skip
          </Button>
        </div>
      ) : null}
      {switchBack ? (
        <div className={own.skip}>
          <Button
            data-sx-feature="capture_setup_flow_switch_back_to"
            variant="ghost"
            onClick={switchBack.run}
          >
            Switch back to {switchBack.name}
          </Button>
        </div>
      ) : null}
    </dialog>
  );
}
