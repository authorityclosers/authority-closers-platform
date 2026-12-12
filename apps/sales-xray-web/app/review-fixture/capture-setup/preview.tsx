"use client";

/**
 * Call capture setup with fictional data, for phone-width screenshots (wb-ci
 * --visual, the Redmi). The screens' API calls and the phone app's answers are
 * made up here; nothing leaves the browser and no permission is asked.
 *
 * `?step=profile|consent|recordings|recorder|private|background|autostart|uploads|done`
 * opens that step in the phone app (an organisation's seller); `&agreed=1` shows
 * the consent step for someone who agreed before; `?step=done-private` is the
 * last screen on a phone whose Phone app is Google's (recordings not working:
 * Set up recording or Not now, never finished). `?step=web` is the web's
 * last step, `?step=update` an app too old, `?step=personal` a personal
 * workspace's first screen, and `?view=team` Team's Call capture list.
 * `?view=walk&step=welcome|alerts|calls|recordings|battery|analyse|test_call|all_set`
 * is phone setup's one-ask walk after sign-in (owner, 20 Nov 2026, style C);
 * `&family=xiaomi|samsung|oppo|pixel` picks the phone, `&stuck=1` the screen
 * after Android stopped asking, `&phase=autostart` the battery's second page,
 * `&test=waiting|missing` the test call's later states. `?view=missing` is
 * the line on Calls and Reports for calls with no recording (`&day=2026-10-29`:
 * as the bell's reminder opens it, its calls listed).
 *
 * `?view=frames` is the walk's storyboard (owner, 12 Dec 2026: "I am not able
 * to select and point out each single frame"): every screen, the Not now
 * plea and the granted tick at fixed milliseconds, side by side, each frozen
 * with its animations paused at that moment, so any frame can be picked and
 * pointed at, the way design teams spec a transition frame by frame.
 */

import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import type { CaptureSetup } from "../../capture-setup/capture-setup-client";
import { CaptureSetupFlow } from "../../capture-setup/capture-setup-flow";
import type { CaptureStep } from "../../capture-setup/capture-setup-rules";
import { SetupWalk, WalkCheer } from "../../capture-setup/setup-walk";
import walkStyles from "../../capture-setup/setup-walk.module.css";
import type { AskStep, WalkStep } from "../../capture-setup/setup-walk-steps";
import { parseSetup, type SetupStatus } from "../../leads/native-phone";
import { MissingLine } from "../../capture-setup/recording-check";
import { CaptureSetupPanel } from "../../organisation/capture-setup-panel";
import onboarding from "../../leads/phone-onboarding.module.css";

const SHA = "a".repeat(64);
const DAY = 86_400_000;
// A fixed clock for the shots: 30 Oct 2026, 10:00 India time.
const NOW = Date.UTC(2026, 9, 30, 4, 30);

const TEAM = [
  ["301", "Asha Fictional", "not_started", null, null],
  ["302", "Ravi Fictional", "declined", NOW - DAY / 2, null],
  ["303", "Meera Fictional", "phone_pending", NOW - 2 * DAY, null],
  ["304", "Karan Fictional", "set_up", NOW - DAY, "Redmi 13"],
  ["305", "Neha Fictional", "set_up", NOW - 3 * DAY, "Galaxy A15"],
  // Two phones, the newer one with call recording off (ph1-46): never Ready.
  ["306", "Rohan Fictional", "recording_off", NOW - DAY, "Redmi 13"],
] as const;

function answer(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function read(name: string) {
  return new URLSearchParams(window.location.search).get(name);
}

/** What the fictional phone says, for the step asked for. */
function phone(step: string) {
  const recorderOff = step === "recorder";
  const google = step === "private" || step === "done-private";
  const folder = !["recordings", "private"].includes(step);
  const battery = !["background", "recordings", "recorder", "private"].includes(
    step,
  );
  return {
    setup: {
      checks: {
        calls: true,
        notifications: step !== "uploads",
        recordings: folder,
        recorder: !recorderOff,
        battery,
        autostart: step !== "autostart" && battery,
      },
      family: "xiaomi",
      model: "Redmi 13",
      autostartNeeded: true,
      version: "1.0.50-fictional",
      device: "install-fictional-1",
      recorderProfile: {
        kind: google ? "private" : "folder",
        maker: "xiaomi",
        dialerLabel: google ? "Phone by Google" : "Phone (Xiaomi)",
        recording: recorderOff ? "off" : "on",
        // The folder Android's picker opens at, named on the folder step (SX-AUTOUPLOAD, 25 Nov 2026).
        folders:
          step === "recordings"
            ? [
                {
                  path: "MIUI/sound_recorder/call_rec",
                  state: "hidden",
                  recordings: 12,
                },
              ]
            : [],
        otherDialers: [],
        newestMs: Date.now() - 12 * 60_000,
      },
      needsAllFiles: !folder,
      allFilesSupported: false,
      folderPickSupported: true,
      folderPicked: folder,
      truecaller: false,
      callLogSupported: false,
      store: "play",
      blocked: {},
    },
    capture: {
      supported: true,
      on: step === "done" || step === "done-private",
      wifiOnly: false,
      health: "off",
    },
  };
}

function install() {
  if (typeof window === "undefined") return true;
  const step = read("step") ?? "profile";
  const where = step === "web" ? "web" : "app";
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/capture-setup/team"))
      return answer({
        schema: "sales-xray-capture-setup-team/1",
        people: TEAM.map(([id, name, state, at, model]) => ({
          person_id: `00000000-0000-4000-8000-000000000${id}`,
          name,
          role: "member",
          state,
          at: at ? new Date(at).toISOString() : null,
          phone: model,
          ...(state === "recording_off"
            ? {
                phones: ["Redmi 13", "Nord CE 2 5G"],
                recording: {
                  state: "off",
                  last_at: null,
                  fix: "recorder",
                  phone: "Nord CE 2 5G",
                },
                // Each phone with its own line (ph1-55).
                devices: [
                  {
                    device: "install-fictional-2",
                    name: "Nord CE 2 5G",
                    recording: { state: "off", last_at: null, fix: "recorder" },
                    call_log_off: false,
                  },
                  {
                    device: "install-fictional-1",
                    name: "Redmi 13",
                    recording: {
                      state: "ok",
                      last_at: new Date(NOW - 12 * 60_000).toISOString(),
                      fix: null,
                    },
                    call_log_off: false,
                  },
                ],
              }
            : {}),
        })),
      });
    if (url.includes("/capture-setup"))
      return answer({ ...setupFor(step), consent: "on" });
    if (url.includes("/auto-analysis"))
      return answer({
        schema: "sales-xray-auto-analysis/1",
        state: read("agreed") ? "on" : "ask",
        since: read("agreed") ? new Date(NOW - 5 * DAY).toISOString() : null,
        can_start: Boolean(read("agreed")),
        notice: {
          version: "auto-analysis-2026-10-26",
          language: "en",
          title: "Analyse my calls automatically",
          text: "When I record a sales call with Sales X-Ray in Fictional Homes, the customer knows the call is recorded. Sales X-Ray may analyse each call I record here as soon as it arrives, at my organisation's AI setting. I can turn this off in Settings, Privacy, at any time.",
          policy_sha256: SHA,
        },
      });
    if (url.includes("/upload-policy"))
      return answer({
        schema: "ac.sales-xray.private-upload-consent/1",
        max_cost_paise: 0,
        policy_sha256: SHA,
        title: "Private call upload",
        description: "Fictional upload terms for review.",
        privacy_details:
          "Recordings and reports stay in your workspace. Fictional terms for review only.",
        maximum_file_bytes: 100_000_000,
        maximum_call_seconds: 7200,
        retention_days: 365,
      });
    if (url.includes("/v1/me/sales-xray-profile"))
      return answer({
        name: step === "profile" ? null : "Asha Fictional",
        email: "asha@example.test",
        phone_number_e164: null,
        phone_verified: false,
        profile_complete: step !== "profile",
        revision: 1,
      });
    return real(input, init);
  };
  if (where === "web") return true;
  const answers = phone(step === "update" ? "profile" : step);
  const listeners = new Set<(event: { data: string }) => void>();
  Object.assign(window, {
    SXPhone: {
      addEventListener: (
        _type: string,
        listener: (event: { data: string }) => void,
      ) => listeners.add(listener),
      postMessage: (data: string) => {
        const request = JSON.parse(data) as { id: string; method: string };
        const result =
          request.method === "autoCaptureStatus"
            ? step === "update"
              ? null
              : answers.capture
            : request.method === "setupOpen" ||
                request.method === "recorderOpen"
              ? { opened: false }
              : answers.setup;
        setTimeout(() => {
          for (const listener of listeners)
            listener({
              data: JSON.stringify({
                id: request.id,
                ok: result !== null,
                result,
                error: "phone_error",
              }),
            });
        }, 0);
      },
    },
  });
  return true;
}

function setupFor(step: string): CaptureSetup {
  return {
    schema: "sales-xray-capture-setup/1",
    workspace: step === "personal" ? "personal" : "organisation",
    required: step !== "personal",
    profile_complete: step !== "profile",
    consent: step === "personal" ? "unavailable" : "ask",
    declined_at: null,
    ask_again_at: null,
    phones: [],
  };
}

const STARTS: Record<string, CaptureStep> = {
  profile: "profile",
  consent: "consent",
  personal: "consent",
  recordings: "recordings",
  recorder: "recordings",
  private: "recordings",
  background: "background",
  autostart: "background",
  uploads: "uploads",
  done: "done",
  "done-private": "done",
  web: "phone",
  update: "phone",
};

// Phone setup's walk on a fictional phone (owner, 20 Nov 2026, style C).
const WALK: WalkStep[] = [
  "welcome",
  "alerts",
  "phone",
  "call_log",
  "contacts",
  "recordings",
  "battery",
  "analyse",
  "test_call",
  "all_set",
];

const PHONES: Record<string, { model: string; folder: string }> = {
  xiaomi: {
    model: "Redmi 13",
    folder: "/storage/emulated/0/MIUI/sound_recorder/call_rec",
  },
  samsung: {
    model: "Galaxy A15",
    folder: "/storage/emulated/0/Recordings/Call",
  },
  oppo: {
    model: "Oppo A78",
    folder: "/storage/emulated/0/Music/Recordings/Call Recordings",
  },
  pixel: { model: "Pixel 8", folder: "" },
};

function walkPhone(family: string): SetupStatus {
  const phone = PHONES[family] ?? PHONES.xiaomi!;
  return parseSetup({
    checks: { calls: false, notifications: false },
    family: family === "pixel" ? "other" : family,
    model: phone.model,
    version: "1.0.60",
    device: "install-fictional-walk",
    autostartNeeded: family === "xiaomi" || family === "oppo",
    folderPickSupported: true,
    callLogSupported: true,
    recorderProfile: {
      kind: family === "pixel" ? "private" : "folder",
      dialerLabel: family === "pixel" ? "Google's Phone app" : "Phone",
      recording: "on",
      folders: phone.folder
        ? [{ path: phone.folder, state: "found", recordings: 12 }]
        : [],
    },
  }) as SetupStatus;
}

/**
 * One screen of the walk, its buttons inert; with &play=1 each button
 * "grants" its screen, so the whole walk runs, ticks and all.
 */
function WalkFixture() {
  const step = (read("step") ?? "welcome") as WalkStep;
  const status = walkPhone(read("family") ?? "xiaomi");
  const stuck = read("stuck") === "1";
  const test = read("test");
  const play = read("play") === "1";
  const [granted, setGranted] = useState<ReadonlySet<AskStep>>(new Set());
  return (
    <div
      className={`${onboarding.page} ${walkStyles.walk}`}
      style={{ position: "static", minHeight: "100dvh" }}
    >
      <SetupWalk
        start={WALK.includes(step) ? step : "welcome"}
        steps={WALK}
        // At the end: all done, or (&almost=1) something put off.
        stillOpen={(each) =>
          play
            ? !granted.has(each)
            : step !== "all_set" || read("almost") === "1"
        }
        status={status}
        settingsFor={(each) => stuck && each === "contacts"}
        batteryPhase={read("phase") === "autostart" ? "autostart" : "battery"}
        test={test === "waiting" || test === "missing" ? test : "ready"}
        consent={{
          // Fictional organisation in the fixture; the real words come sealed from the server.
          words:
            "When I record a sales call with Sales X-Ray in Fictional Homes, the customer knows the call is recorded. Sales X-Ray may analyse each call I record here as soon as it arrives, at my organisation's AI setting. I can turn this off in Settings, Privacy, at any time.",
          terms:
            "Recordings and reports stay in your workspace. Fictional terms for review only.",
        }}
        busy={false}
        laterLabel={(each) => `Not now: ${each}`}
        onAsk={(each) =>
          play &&
          window.setTimeout(
            () => setGranted((value) => new Set([...value, each])),
            450,
          )
        }
        onLater={(each) =>
          play && setGranted((value) => new Set([...value, each]))
        }
        onNoCalls={() => undefined}
        onShown={() => undefined}
        onEnd={() => undefined}
      />
    </div>
  );
}

/** Long enough for every entrance to have finished. */
const SETTLED = 2400;

/** One phone-sized frame, its animations paused at `at` ms. */
function Frame({
  label,
  at,
  focus,
  children,
}: {
  label: string;
  at: number;
  /** Only what matches this is held at `at`; the rest has finished. */
  focus?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const freeze = () =>
      ref.current?.getAnimations({ subtree: true }).forEach((each) => {
        each.pause();
        const target = (each.effect as KeyframeEffect | null)?.target;
        each.currentTime =
          focus && target && !target.closest(focus) ? SETTLED : at;
      });
    freeze();
    // Effects mount a beat later (the tick): freeze those too.
    const again = window.setTimeout(freeze, 250);
    return () => window.clearTimeout(again);
  }, [at, focus]);
  return (
    <figure data-frame={label} style={{ margin: 0, display: "grid", gap: 8 }}>
      <div
        style={{
          width: 393 * 0.6,
          height: 852 * 0.6,
          overflow: "hidden",
          borderRadius: 22,
          boxShadow: "var(--sx-shadow-2)",
        }}
      >
        {/* A transform makes the frame hold its own fixed layers (the tick). */}
        <div
          ref={ref}
          style={{
            width: 393,
            height: 852,
            transform: "scale(0.6)",
            transformOrigin: "0 0",
          }}
        >
          {children}
        </div>
      </div>
      <figcaption
        style={{
          color: "var(--sx-ink-2)",
          fontSize: "var(--sx-text-sm)",
          fontWeight: 600,
          lineHeight: "var(--sx-leading-20)",
          textAlign: "center",
        }}
      >
        {label}
      </figcaption>
    </figure>
  );
}

/** A still walk screen for the storyboard. */
function StillWalk({
  step,
  open,
  plead,
  stuck = false,
}: {
  step: WalkStep;
  open: boolean;
  plead?: AskStep;
  stuck?: boolean;
}) {
  return (
    <div
      className={`${onboarding.page} ${walkStyles.walk}`}
      style={{
        position: "relative",
        zIndex: "auto",
        height: 852,
        overflow: "hidden",
      }}
    >
      <SetupWalk
        start={step}
        steps={WALK}
        stillOpen={() => open}
        status={walkPhone("xiaomi")}
        settingsFor={(each) => stuck && each === step}
        batteryPhase="battery"
        test="ready"
        consent={{
          // Fictional organisation in the fixture; the real words come sealed from the server.
          words:
            "When I record a sales call with Sales X-Ray in Fictional Homes, the customer knows the call is recorded. Sales X-Ray may analyse each call I record here as soon as it arrives, at my organisation's AI setting. I can turn this off in Settings, Privacy, at any time.",
          terms:
            "Recordings and reports stay in your workspace. Fictional terms for review only.",
        }}
        busy={false}
        laterLabel={(each) => `Not now: ${each}`}
        pleadFor={plead}
        onAsk={() => undefined}
        onLater={() => undefined}
        onNoCalls={() => undefined}
        onShown={() => undefined}
        onEnd={() => undefined}
      />
    </div>
  );
}

/** Every frame of the walk on one sheet, frozen. */
function FramesFixture() {
  const screens: [string, WalkStep, { plead?: AskStep; stuck?: boolean }][] = [
    ["Welcome", "welcome", {}],
    ["Alerts", "alerts", {}],
    ["Alerts · Not now, once", "alerts", { plead: "alerts" }],
    ["Phone", "phone", {}],
    ["Call logs", "call_log", {}],
    ["Contacts", "contacts", {}],
    ["Contacts · Android stopped asking", "contacts", { stuck: true }],
    ["Calls folder", "recordings", {}],
    ["Battery", "battery", {}],
    ["Analyse calls (consent)", "analyse", {}],
    ["Test call", "test_call", {}],
  ];
  const tick = [0, 90, 180, 320, 520, 900, 1100];
  return (
    <div style={{ display: "grid", gap: 32, padding: 24 }}>
      <section style={{ display: "grid", gap: 12 }}>
        <h1
          style={{
            margin: 0,
            fontSize: "var(--sx-text-xl)",
            fontWeight: 750,
          }}
        >
          Phone setup · every screen
        </h1>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 20 }}>
          {screens.map(([label, step, more]) => (
            <Frame key={label} label={label} at={SETTLED}>
              <StillWalk step={step} open {...more} />
            </Frame>
          ))}
          <Frame label="All set" at={SETTLED}>
            <StillWalk step="all_set" open={false} />
          </Frame>
        </div>
      </section>
      <section style={{ display: "grid", gap: 12 }}>
        <h1
          style={{
            margin: 0,
            fontSize: "var(--sx-text-xl)",
            fontWeight: 750,
          }}
        >
          Granted · the tick, frame by frame
        </h1>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 20 }}>
          {tick.map((at) => (
            <Frame
              key={at}
              label={`Alerts on · ${at} ms`}
              at={at}
              focus='[role="status"]'
            >
              <StillWalk step="phone" open />
              <WalkCheer
                step="alerts"
                done={{ count: 1, total: 8 }}
                onDone={() => undefined}
                quiet
              />
            </Frame>
          ))}
        </div>
      </section>
      <section style={{ display: "grid", gap: 12 }}>
        <h1
          style={{
            margin: 0,
            fontSize: "var(--sx-text-xl)",
            fontWeight: 750,
          }}
        >
          Not now · the head-shake, frame by frame
        </h1>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 20 }}>
          {[0, 120, 240, 360, 640].map((at) => (
            <Frame
              key={at}
              label={`Plea · ${at} ms`}
              at={at}
              focus='[data-plead], [role="status"]'
            >
              <StillWalk step="alerts" open plead="alerts" />
            </Frame>
          ))}
        </div>
      </section>
    </div>
  );
}

const unchanging = () => () => undefined;

export function CaptureSetupPreview() {
  useState(install);
  const query = useSyncExternalStore(
    unchanging,
    () => window.location.search,
    () => null,
  );
  if (query === null) return null;
  const params = new URLSearchParams(query);
  if (params.get("view") === "frames")
    return (
      <main data-capture-setup-fixture="">
        <FramesFixture />
      </main>
    );
  if (params.get("view") === "walk" || params.get("view") === "permissions")
    return (
      <main data-capture-setup-fixture="" style={{ minHeight: "100dvh" }}>
        <WalkFixture />
      </main>
    );
  if (params.get("view") === "missing")
    return (
      <main data-capture-setup-fixture="" style={{ minHeight: "100dvh" }}>
        <MissingFixture day={params.get("day")} />
      </main>
    );
  if (params.get("view") === "team")
    return (
      <main style={{ padding: 16, maxWidth: 720, margin: "0 auto" }}>
        <CaptureSetupPanel />
      </main>
    );
  const step = params.get("step") ?? "profile";
  const setup = setupFor(step === "update" ? "consent" : step);
  // The flow is a full-screen dialog; the page under it fills the screen too.
  return (
    <main data-capture-setup-fixture="" style={{ minHeight: "100dvh" }}>
      <CaptureSetupFlow
        setup={
          step === "consent" || step === "personal" || step === "profile"
            ? setup
            : { ...setup, consent: params.get("agreed") ? "on" : setup.consent }
        }
        phone={step === "web" ? null : { status: null }}
        inApp={step !== "web"}
        required={step !== "personal"}
        organisation={step === "personal" ? null : "Fictional Homes"}
        startAt={STARTS[step] ?? "profile"}
        onFinish={() => undefined}
        onDeclined={() => undefined}
        onClose={() => undefined}
      />
    </main>
  );
}

/** The no-recording line on Calls and Reports (fictional calls). */
function MissingFixture({ day }: { day: string | null }) {
  return (
    <div style={{ padding: 16 }}>
      <MissingLine
        day={day}
        onFix={() => undefined}
        missing={{
          calls: 2,
          tried: 9,
          latest_at: new Date(NOW - 40 * 60_000).toISOString(),
          items: [
            {
              event_id: "00000000-0000-4000-8000-000000000501",
              lead_id: "00000000-0000-4000-8000-000000000401",
              lead_name: "Rohan Fictional",
              at: new Date(NOW - 40 * 60_000).toISOString(),
              seconds: 95,
            },
            {
              event_id: "00000000-0000-4000-8000-000000000502",
              lead_id: "00000000-0000-4000-8000-000000000402",
              lead_name: "Priya Fictional",
              at: new Date(NOW - 3 * 3_600_000).toISOString(),
              seconds: 42,
            },
          ],
        }}
      />
    </div>
  );
}
