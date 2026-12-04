import { describe, expect, it } from "vitest";

import { parseSetup } from "../leads/native-phone";
import type { CaptureSetup } from "./capture-setup-client";
import {
  failingStep,
  finishedPhone,
  isGatedRoute,
  markRecordingsLater,
  phoneFacts,
  phoneReady,
  recordingsReady,
  savedWhen,
  setupRequired,
  stepsFor,
  stepsWith,
} from "./capture-setup-rules";

// Owner, 30 Oct 2026: "simple clicks and disclosure one by one ... kind of
// compulsory before moving into the app ... all our old as well as new users".

const NOW = Date.UTC(2026, 9, 30, 4, 30);
const DEVICE = "install-fictional-1";

const setup = (extra: Partial<CaptureSetup> = {}): CaptureSetup => ({
  schema: "sales-xray-capture-setup/1",
  workspace: "organisation",
  required: true,
  profile_complete: true,
  consent: "on",
  declined_at: null,
  ask_again_at: null,
  phones: [],
  ...extra,
});

const status = (checks: Record<string, boolean>, extra = {}) =>
  parseSetup({
    checks: {
      calls: true,
      notifications: true,
      recordings: true,
      recorder: true,
      battery: true,
      autostart: true,
      ...checks,
    },
    verification: {
      available: true,
      passed: true,
      state: "verified",
      requestedAt: NOW - 20000,
      provedAt: NOW,
      callSeconds: 10,
      recordingsFound: 1,
    },
    family: "xiaomi",
    model: "Redmi 13",
    autostartNeeded: true,
    version: "1.0.50",
    device: DEVICE,
    folderPickSupported: true,
    folderPicked: true,
    recorderProfile: {
      kind: "folder",
      maker: "xiaomi",
      dialerLabel: "Phone",
      recording: "on",
      folders: [],
      newestMs: NOW - 5 * 60_000,
    },
    ...extra,
  });

const on = { supported: true, on: true, wifiOnly: false };
const ready = phoneFacts(status({}), on)!;

describe("isGatedRoute", () => {
  it("covers Home, Leads and Calls and leaves Settings and Team open", () => {
    for (const path of [
      "/",
      "/dashboard/",
      "/leads",
      "/leads/notes",
      "/prospects/00000000-0000-4000-8000-000000000001",
      "/analysis/calls",
      "/analysis/calls/00000000-0000-4000-8000-000000000001",
    ])
      expect(isGatedRoute(path), path).toBe(true);
    for (const path of [
      "/settings",
      "/settings/privacy",
      "/organisation",
      "/account",
      "/chats",
      null,
    ])
      expect(isGatedRoute(path), String(path)).toBe(false);
  });
});

describe("setupRequired", () => {
  it("holds a seller until name, phone and agreement are in, on the web too", () => {
    expect(setupRequired(setup({ profile_complete: false }), null, NOW)).toBe(
      true,
    );
    expect(setupRequired(setup({ consent: "ask" }), null, NOW)).toBe(true);
    expect(setupRequired(setup({ consent: "off" }), null, NOW)).toBe(true);
    // The web has nothing more to do once both are in.
    expect(setupRequired(setup(), null, NOW)).toBe(false);
  });

  it("holds each phone until it finished, so a fresh install goes through it again", () => {
    expect(setupRequired(setup(), ready, NOW)).toBe(true);
    const finished = setup({
      phones: [
        {
          device: DEVICE,
          model: "Redmi 13",
          app_version: "1.0.50",
          at: new Date(NOW).toISOString(),
          recordings: true,
          background: true,
          uploads: true,
        },
      ],
    });
    expect(setupRequired(finished, ready, NOW)).toBe(false);
    expect(
      setupRequired(finished, { ...ready, device: "install-fresh" }, NOW),
    ).toBe(true);
  });

  it("asks nothing on a phone finished in another workspace once this one's consent is on (ph2-15)", () => {
    // Persona QA, 1 Nov 2026: a workspace switch ran all five steps again,
    // and after every restart.
    const elsewhere = setup({ finished_devices: [DEVICE] });
    expect(setupRequired(elsewhere, ready, NOW)).toBe(false);
    expect(setupRequired({ ...elsewhere, consent: "ask" }, ready, NOW)).toBe(
      true,
    );
    // Another install of the same person is a phone of its own.
    expect(
      setupRequired(elsewhere, { ...ready, device: "install-fresh" }, NOW),
    ).toBe(true);
  });

  it("lets a no stand for a day, then asks again", () => {
    const said = setup({
      consent: "ask",
      declined_at: new Date(NOW).toISOString(),
      ask_again_at: new Date(NOW + 86_400_000).toISOString(),
    });
    expect(setupRequired(said, ready, NOW + 3_600_000)).toBe(false);
    expect(setupRequired(said, ready, NOW + 86_400_001)).toBe(true);
  });

  it("never requires it of Viewers, Finance or a personal workspace", () => {
    expect(
      setupRequired(setup({ required: false, consent: "ask" }), ready, NOW),
    ).toBe(false);
    expect(
      setupRequired(
        setup({
          workspace: "personal",
          required: false,
          consent: "unavailable",
        }),
        ready,
        NOW,
      ),
    ).toBe(false);
  });

  it("asks only for the first two steps in an app too old to upload by itself", () => {
    const old = phoneFacts(status({}), null);
    expect(old?.captureSupported).toBe(false);
    expect(setupRequired(setup(), old, NOW)).toBe(false);
    expect(stepsFor(setup({ consent: "ask" }), old)).toEqual([
      "consent",
      "phone",
    ]);
  });
});

describe("a phone finished without recordings (orchestrator, 1 Nov 2026)", () => {
  // A seller's phone finished with no recordings folder, counted as done for
  // good, and sent no recording in a week.
  const finish = (recordings: boolean) =>
    setup({
      phones: [
        {
          device: DEVICE,
          model: "Nord CE 2 5G",
          app_version: "1.0.63",
          at: new Date(NOW).toISOString(),
          recordings,
          background: false,
          uploads: true,
        },
      ],
    });
  const noFolder = { ...ready, folderPicked: false };
  const untested = { ...ready, newestMs: null, testCall: false };

  it("is never done: the recording check opens again at the next open", () => {
    expect(setupRequired(finish(false), noFolder, NOW)).toBe(true);
    expect(stepsFor(finish(false), noFolder)).toEqual([
      "consent",
      "recordings",
      "done",
    ]);
    // Google's Phone app keeps its recordings private: asked again too.
    expect(
      setupRequired(finish(false), { ...ready, privateDialler: true }, NOW),
    ).toBe(true);
  });

  it("asks again when a finished phone's recordings stop", () => {
    expect(setupRequired(finish(true), ready, NOW)).toBe(false);
    expect(setupRequired(finish(true), noFolder, NOW)).toBe(true);
    expect(
      setupRequired(finish(true), { ...ready, recorderOff: true }, NOW),
    ).toBe(true);
  });

  it("finishes a phone only with a recording found, and records one that works later by itself", () => {
    expect(recordingsReady(ready)).toBe(true);
    expect(recordingsReady(untested)).toBe(false);
    expect(finishedPhone(noFolder).recordings).toBe(false);
    expect(finishedPhone(untested).recordings).toBe(false);
    // Went through it before, and a call's recording was found since: nothing
    // to show (the gate records the phone).
    expect(phoneReady(finish(false), ready)).toBe(true);
    expect(setupRequired(finish(false), ready, NOW)).toBe(false);
  });

  it("lets Not now at the end stand for a day, then asks again", () => {
    markRecordingsLater(DEVICE, NOW);
    try {
      expect(setupRequired(finish(false), noFolder, NOW + 3_600_000)).toBe(
        false,
      );
      expect(setupRequired(finish(false), noFolder, NOW + 86_400_001)).toBe(
        true,
      );
      // Another install is a phone of its own.
      expect(
        setupRequired(
          finish(false),
          { ...noFolder, device: "install-fresh" },
          NOW + 3_600_000,
        ),
      ).toBe(true);
    } finally {
      window.localStorage.clear();
    }
  });
});

describe("stepsFor", () => {
  it("shows all five steps on a phone that has nothing yet, in the owner's order", () => {
    const fresh = phoneFacts(
      status(
        { notifications: false, battery: false, autostart: false },
        { folderPicked: false },
      ),
      { supported: true, on: false, wifiOnly: true },
    );
    expect(
      stepsFor(setup({ profile_complete: false, consent: "ask" }), fresh),
    ).toEqual([
      "profile",
      "consent",
      "recordings",
      "background",
      "uploads",
      "done",
    ]);
  });

  it("always shows the disclosure, even to someone set up before", () => {
    expect(stepsFor(setup(), ready)).toEqual(["consent", "done"]);
  });

  it("asks for the recorder when the folder is chosen but recording is off", () => {
    const off = phoneFacts(
      status(
        { recorder: false },
        {
          verification: null,
          recorderProfile: {
            kind: "folder",
            maker: "xiaomi",
            dialerLabel: "Phone",
            recording: "off",
            folders: [],
          },
        },
      ),
      on,
    )!;
    expect(off.recorderOff).toBe(true);
    expect(stepsFor(setup(), off)).toEqual(["consent", "recordings", "done"]);
  });

  it("skips the phone's own steps when it finished in another workspace (ph2-15)", () => {
    const restricted = phoneFacts(status({ battery: false }), {
      ...on,
      on: false,
    })!;
    // Only this workspace's consent, then done: no battery or uploads again.
    expect(
      stepsFor(
        setup({ consent: "ask", finished_devices: [DEVICE] }),
        restricted,
      ),
    ).toEqual(["consent", "done"]);
    // Its folder gone since: the recording check shows again.
    expect(
      stepsFor(setup({ consent: "ask", finished_devices: [DEVICE] }), {
        ...restricted,
        folderPicked: false,
      }),
    ).toEqual(["consent", "recordings", "background", "uploads", "done"]);
    // Run again from Settings where it finished: the phone's steps show, to fix them.
    const here = setup({
      finished_devices: [DEVICE],
      phones: [
        {
          device: DEVICE,
          model: "Redmi 13",
          app_version: "1.0.50",
          at: new Date(NOW).toISOString(),
          recordings: true,
          background: false,
          uploads: false,
        },
      ],
    });
    expect(stepsFor(here, restricted)).toEqual([
      "consent",
      "background",
      "uploads",
      "done",
    ]);
    // What the gate records for the new workspace's Team: never a number.
    expect(finishedPhone(restricted)).toEqual({
      device: DEVICE,
      model: "Redmi 13",
      family: "xiaomi",
      app_version: "1.0.50",
      recordings: true,
      background: false,
      uploads: false,
    });
  });

  it("ends the recording list with a test call until a recording is found (teardown #6)", () => {
    const untested = phoneFacts(
      status(
        {},
        {
          verification: null,
          recorderProfile: {
            kind: "folder",
            maker: "xiaomi",
            dialerLabel: "Phone",
            recording: "on",
            folders: [],
          },
        },
      ),
      on,
    )!;
    expect(untested.newestMs).toBeNull();
    expect(stepsFor(setup(), untested)).toEqual([
      "consent",
      "recordings",
      "done",
    ]);
    // A recording found, or the phone's own test call: nothing to test.
    expect(stepsFor(setup(), { ...untested, testCall: true })).toEqual([
      "consent",
      "done",
    ]);
  });

  it("ends the web's steps with finishing on the phone", () => {
    expect(
      stepsFor(setup({ profile_complete: false, consent: "ask" }), null),
    ).toEqual(["profile", "consent", "phone"]);
  });

  it("leaves uploads out of a personal workspace, which can't upload by itself", () => {
    const personal = setup({
      workspace: "personal",
      required: false,
      consent: "unavailable",
    });
    const off = phoneFacts(status({}), { ...on, on: false })!;
    expect(stepsFor(personal, off)).toEqual(["consent", "done"]);
    expect(stepsFor(personal, null)).toEqual(["consent"]);
  });
});

describe("failingStep", () => {
  it("opens the step that fails on this phone, the recording check first", () => {
    // Competitor teardown #13, 1 Nov 2026: Fix on the no-recording line.
    expect(failingStep(null)).toBe("phone");
    expect(failingStep({ ...ready, captureSupported: false })).toBe("phone");
    expect(failingStep({ ...ready, folderPicked: false, battery: false })).toBe(
      "recordings",
    );
    expect(failingStep({ ...ready, recorderOff: true })).toBe("recordings");
    expect(failingStep({ ...ready, battery: false })).toBe("background");
    expect(failingStep({ ...ready, autostart: false })).toBe("background");
    expect(failingStep({ ...ready, uploadsOn: false })).toBe("uploads");
    // Everything on, yet calls have no recording: the check and its test call.
    expect(failingStep(ready)).toBe("recordings");
  });

  it("adds the phone step a fix asked for in its place, even on a phone that looks set", () => {
    expect(stepsWith(["consent", "done"], "recordings")).toEqual([
      "consent",
      "recordings",
      "done",
    ]);
    expect(stepsWith(["consent", "uploads", "done"], "background")).toEqual([
      "consent",
      "background",
      "uploads",
      "done",
    ]);
    expect(stepsWith(["consent", "recordings", "done"], "recordings")).toEqual([
      "consent",
      "recordings",
      "done",
    ]);
    // The web has no phone steps; nothing asked, nothing added.
    expect(stepsWith(["consent", "phone"], "recordings")).toEqual([
      "consent",
      "phone",
    ]);
    expect(stepsWith(["consent", "done"])).toEqual(["consent", "done"]);
  });
});

describe("savedWhen", () => {
  it("says when the newest recording was saved, in plain words", () => {
    expect(savedWhen(NOW - 20_000, NOW)).toBe("less than a minute ago");
    expect(savedWhen(NOW - 60_000, NOW)).toBe("a minute ago");
    expect(savedWhen(NOW - 12 * 60_000, NOW)).toBe("12 minutes ago");
    expect(savedWhen(NOW - 3 * 3_600_000, NOW)).toBe("3 hours ago");
    expect(savedWhen(Date.UTC(2026, 9, 28, 6), NOW)).toBe("on 28 Oct");
    expect(savedWhen(null, NOW)).toBeNull();
    expect(savedWhen(NOW + 1, NOW)).toBeNull();
  });
});

// Phone QA on v1.36 (3 Nov 2026): the checklist's battery Done, then Battery
// and Autostart again with Skip for now.
it("counts the checklist's battery Done as the phone's battery", () => {
  const unseen = status({ battery: false });
  expect(phoneFacts(unseen, on)?.battery).toBe(false);
  expect(phoneFacts(unseen, on, { battery: true })?.battery).toBe(true);
});

it("never treats an old file, old tick or local-storage tick as explicit proof", () => {
  const legacy = phoneFacts(
    status({ testCall: true }, { verification: null }),
    on,
  )!;
  window.localStorage.setItem(`sx-test-call:${DEVICE}`, "old-local-tick");
  expect(recordingsReady(legacy)).toBe(false);
  expect(finishedPhone(legacy, true).recordings).toBe(false);
  window.localStorage.clear();
});
it("does not ask no-recorder phones to set up again, but never marks recording working", () => {
  const manual = { ...ready, noRecorder: true };
  expect(setupRequired(setup(), manual, NOW)).toBe(false);
  expect(recordingsReady(manual)).toBe(false);
  expect(finishedPhone(manual).recordings).toBe(false);
  expect(stepsFor(setup(), manual)).toEqual(["consent", "done"]);
});
