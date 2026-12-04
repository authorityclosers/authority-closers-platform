import { afterEach, describe, expect, it, vi } from "vitest";
import type { NativeCall } from "./native-phone";

import {
  afterCallCaptureStates,
  autoCaptureDecline,
  drainPhoneTelemetry,
  inPhoneApp,
  missedReason,
  onPhoneCall,
  parseCall,
  phoneStatus,
  readLastCall,
  readPendingCalls,
  setCallAccount,
  readPhoneRecording,
  signInOnPhone,
  startPhoneCall,
  tellPhoneTelemetry,
} from "./native-phone";

type Listener = (event: { data: unknown }) => void;

/** A stand-in for the app's SXPhone object that answers like the phone. */
function fakePhone(
  answer: (message: {
    id: string;
    method: string;
    args: Record<string, unknown>;
  }) => unknown,
) {
  const listeners: Listener[] = [];
  const sent: { method: string; args: Record<string, unknown> }[] = [];
  const phone = {
    addEventListener: (_: string, listener: Listener) =>
      listeners.push(listener),
    postMessage: (data: string) => {
      const message = JSON.parse(data) as {
        id: string;
        method: string;
        args: Record<string, unknown>;
      };
      sent.push({ method: message.method, args: message.args });
      const result = answer(message);
      queueMicrotask(() =>
        listeners.forEach((listener) =>
          listener({
            data: JSON.stringify({ id: message.id, ok: true, result }),
          }),
        ),
      );
    },
    emit: (payload: unknown) =>
      listeners.forEach((listener) =>
        listener({ data: JSON.stringify(payload) }),
      ),
  };
  vi.stubGlobal("SXPhone", phone);
  return { phone, sent };
}

afterEach(() => {
  setCallAccount(null);
  vi.unstubAllGlobals();
});

describe("the phone app's channel", () => {
  it("is absent in a browser, so Call stays a tel: link", async () => {
    expect(inPhoneApp()).toBe(false);
    expect(await readLastCall("lead-1")).toBeNull();
  });

  it("places the call and reads the finished call back", async () => {
    const { sent } = fakePhone((message) =>
      message.method === "lastCall"
        ? {
            leadId: "lead-1",
            number: "+919876543210",
            startedMs: 1000,
            endedMs: 223000,
            durationSeconds: 221.6,
            connected: true,
            result: "answered",
            recording: {
              source: "media:content://1",
              name: "Asha_2410.m4a",
              size: 1200,
              durationMs: 221000,
              ext: "m4a",
              mime: "audio/mp4",
              supported: true,
            },
            final: true,
          }
        : {},
    );
    expect(inPhoneApp()).toBe(true);
    await startPhoneCall({
      leadId: "lead-1",
      number: "+919876543210",
      name: "Asha",
    });
    const call = await readLastCall("lead-1");
    expect(sent.map((item) => item.method)).toEqual(["call", "lastCall"]);
    expect(call).toMatchObject({
      connected: true,
      durationSeconds: 222,
      final: true,
    });
    expect(call?.recording?.name).toBe("Asha_2410.m4a");
  });

  it("hears when a call ends", () => {
    const { phone } = fakePhone(() => ({}));
    const heard: string[] = [];
    const stop = onPhoneCall((call) =>
      heard.push(`${call.leadId}:${call.result}`),
    );
    phone.emit({
      event: "call",
      call: { leadId: "lead-2", result: "no_answer", connected: false },
    });
    stop();
    phone.emit({ event: "call", call: { leadId: "lead-3", result: "busy" } });
    expect(heard).toEqual(["lead-2:no_answer"]);
  });

  it("reads a recording in pieces into one file", async () => {
    const pieces = [btoa("abc"), btoa("de")];
    fakePhone((message) => {
      const index = (message.args.offset as number) === 0 ? 0 : 1;
      return { data: pieces[index], eof: index === 1 };
    });
    const file = await readPhoneRecording({
      source: "media:content://1",
      name: "call.m4a",
      size: 5,
      durationMs: 1000,
      ext: "m4a",
      mime: "audio/mp4",
      supported: true,
    });
    expect(file.name).toBe("call.m4a");
    expect(await file.text()).toBe("abcde");
  });
});

describe("reading the phone's answer", () => {
  it("keeps a call the phone placed with no network", () => {
    expect(
      parseCall({ leadId: "x", result: "no_network", connected: false }),
    ).toMatchObject({ result: "no_network", connected: false });
  });

  it("keeps only well-formed calls", () => {
    expect(parseCall(null)).toBeNull();
    expect(parseCall({ result: "answered" })).toBeNull();
    expect(
      parseCall({ leadId: "x", result: "odd", durationSeconds: -3 }),
    ).toMatchObject({
      result: "unknown",
      durationSeconds: null,
      connected: null,
      recording: null,
      final: false,
    });
  });

  it("maps what the phone saw to a reason", () => {
    expect(missedReason("no_answer")).toBe("did_not_pick");
    expect(missedReason("busy")).toBe("busy");
    expect(missedReason("rejected")).toBe("disconnected");
    expect(missedReason("failed")).toBe("not_connected");
    expect(missedReason("no_network")).toBe("out_of_coverage");
    expect(missedReason("answered")).toBeNull();
  });
});

describe("the phone's own sign-in (Google sheet, Facebook app)", () => {
  function signInPhone(reply: {
    ok: boolean;
    result?: unknown;
    error?: string;
  }) {
    const listeners: Listener[] = [];
    const sent: { method: string; args: Record<string, unknown> }[] = [];
    vi.stubGlobal("SXPhone", {
      addEventListener: (_: string, listener: Listener) =>
        listeners.push(listener),
      postMessage: (data: string) => {
        const message = JSON.parse(data) as {
          id: string;
          method: string;
          args: Record<string, unknown>;
        };
        sent.push({ method: message.method, args: message.args });
        const answer =
          message.method === "status"
            ? {
                ok: true,
                result: {
                  signIn: true,
                  nativeSignIn: ["google", "facebook", "apple", 7],
                },
              }
            : reply;
        queueMicrotask(() =>
          listeners.forEach((listener) =>
            listener({ data: JSON.stringify({ id: message.id, ...answer }) }),
          ),
        );
      },
    });
    return sent;
  }

  it("reads which providers the app signs in with by itself", async () => {
    signInPhone({ ok: true });
    expect((await phoneStatus())?.nativeSignIn).toEqual(["google", "facebook"]);
  });

  it("asks the app with the server's nonce and client id and gets the token back", async () => {
    const sent = signInPhone({ ok: true, result: { token: "id.token.value" } });
    expect(
      await signInOnPhone({
        provider: "google",
        nonce: "nonce-1",
        clientId: "web-client-id",
      }),
    ).toEqual({ token: "id.token.value" });
    expect(sent).toEqual([
      {
        method: "nativeSignIn",
        args: {
          provider: "google",
          nonce: "nonce-1",
          clientId: "web-client-id",
        },
      },
    ]);
  });

  it.each([
    ["cancelled", "cancelled"],
    ["no_account", "no_account"],
    ["unavailable", "unavailable"],
    ["something_else", "failed"],
  ])("maps the app's %s to %s", async (error, expected) => {
    signInPhone({ ok: false, error });
    expect(
      await signInOnPhone({ provider: "facebook", nonce: "n", appId: "1" }),
    ).toEqual({ error: expected });
  });

  it("is unavailable in a browser", async () => {
    expect(await signInOnPhone({ provider: "google", nonce: "n" })).toEqual({
      error: "unavailable",
    });
  });
});

describe("the phone app's own telemetry (app 1.0.26+)", () => {
  it("takes what the app collected, keeping names and plain values only", async () => {
    const { sent } = fakePhone(() => ({
      on: true,
      events: [
        { name: "sx.app_launch", fields: { start: "cold", ms: 2400 } },
        {
          name: "sx.app_frames",
          fields: { frames: 900, slow: Number.NaN, nested: { a: 1 } },
        },
        { fields: { start: "warm" } },
        null,
        ...Array.from({ length: 60 }, () => ({
          name: "sx.device_state",
          fields: { battery_saver: "no" },
        })),
      ],
    }));
    const events = await drainPhoneTelemetry();
    expect(sent).toEqual([{ method: "telemetry", args: {} }]);
    expect(events[0]).toEqual({
      name: "sx.app_launch",
      fields: { start: "cold", ms: 2400 },
    });
    expect(events[1]).toEqual({
      name: "sx.app_frames",
      fields: { frames: 900 },
    });
    // At most fifty are read at once; nameless ones are dropped.
    expect(events).toHaveLength(48);
  });

  it("tells the app the switch, and an older app that can't answer changes nothing", async () => {
    const { sent } = fakePhone(() => ({ ok: true }));
    await tellPhoneTelemetry(false);
    expect(sent).toEqual([{ method: "telemetryConsent", args: { on: false } }]);
    vi.unstubAllGlobals();
    expect(await drainPhoneTelemetry()).toEqual([]);
    await expect(tellPhoneTelemetry(true)).resolves.toBeUndefined();
  });
});

it("passes the authenticated call scope and ignores a different account's native replay", async () => {
  const scope = "tenant:person";
  const record = {
    leadId: "lead-1",
    number: "+919876543210",
    startedMs: 1000,
    endedMs: 2000,
    appCallId: "pin",
    identity: scope,
    confirmation: "not_confirmed",
  };
  const { phone, sent } = fakePhone(() => [
    record,
    { ...record, identity: "other:person" },
  ]);
  setCallAccount(scope);
  const received: NativeCall[] = [];
  const stop = onPhoneCall((call) => received.push(call));
  expect(await readPendingCalls(scope)).toHaveLength(1);
  expect(sent[0].args).toEqual({ identity: scope });
  phone.emit({ event: "call", call: { ...record, identity: "other:person" } });
  expect(received).toHaveLength(0);
  phone.emit({ event: "call", call: record });
  expect(received).toHaveLength(1);
  stop();
});

describe("local after-call recording controls", () => {
  const scope = "tenant:person";
  it("reads metadata and declines through the native channel without sending audio", async () => {
    setCallAccount(scope);
    const { sent } = fakePhone(({ method }) =>
      method === "autoCaptureLocalStates"
        ? {
            items: [
              {
                id: "job-1",
                leadId: "lead-1",
                state: "waiting",
                stamp: 1000,
                seconds: 72,
                recordingMs: 72000,
                canCancel: true,
                source: "private",
                number: "private",
              },
            ],
          }
        : { declined: true },
    );
    expect(await afterCallCaptureStates(scope)).toEqual([
      {
        id: "job-1",
        eventId: "",
        leadId: "lead-1",
        state: "waiting",
        stamp: 1000,
        seconds: 72,
        recordingMs: 72000,
        canCancel: true,
      },
    ]);
    expect(await autoCaptureDecline("job-1", scope)).toBe(true);
    expect(sent).toEqual([
      { method: "autoCaptureLocalStates", args: { identity: scope } },
      { method: "autoCaptureDecline", args: { id: "job-1", identity: scope } },
    ]);
  });
  it("requires a boolean durable acknowledgement and preserves a too-late refusal", async () => {
    setCallAccount(scope);
    fakePhone(() => ({ declined: "true" }));
    expect(await autoCaptureDecline("job-1", scope)).toBeNull();
    fakePhone(() => ({ declined: false }));
    expect(await autoCaptureDecline("job-1", scope)).toBe(false);
  });
  it("does nothing for a browser, an empty job, or another account", async () => {
    expect(await afterCallCaptureStates(scope)).toBeNull();
    const { sent } = fakePhone(() => ({ declined: true }));
    expect(await autoCaptureDecline("job-1", scope)).toBeNull();
    setCallAccount(scope);
    expect(await autoCaptureDecline("", scope)).toBeNull();
    expect(await afterCallCaptureStates("other:person")).toBeNull();
    expect(sent).toEqual([]);
  });
  it("drops old replies even when the seller switches away and back to the same account", async () => {
    setCallAccount(scope);
    fakePhone(() => ({ items: [], declined: true }));
    const read = afterCallCaptureStates(scope);
    const decline = autoCaptureDecline("job-1", scope);
    setCallAccount("other:person");
    setCallAccount(scope);
    expect(await read).toBeNull();
    expect(await decline).toBeNull();
  });
  it("rejects malformed queue rows and never trusts canCancel for an uploading job", async () => {
    setCallAccount(scope);
    fakePhone(() => ({
      items: [
        null,
        {},
        { id: "bad", leadId: "lead", state: "waiting", stamp: -1 },
        {
          id: "one",
          leadId: "lead",
          state: "uploading",
          stamp: 1000,
          canCancel: true,
          recordingMs: -10,
        },
      ],
    }));
    expect(await afterCallCaptureStates(scope)).toEqual([
      {
        id: "one",
        eventId: "",
        leadId: "lead",
        state: "uploading",
        stamp: 1000,
        seconds: 0,
        recordingMs: 0,
        canCancel: false,
      },
    ]);
    fakePhone(() => ({}));
    expect(await afterCallCaptureStates(scope)).toBeNull();
  });
  it("keeps the native ambiguity reason on the call", () => {
    expect(
      parseCall({ leadId: "lead", recordingSkipped: "ambiguous" })
        ?.recordingSkipped,
    ).toBe("ambiguous");
  });
});

describe("identity-bound recording health", () => {
  const health = {
    available: true,
    supported: true,
    state: "permission_lost",
    cause: "folder_access_lost",
    title: "Folder access lost",
    body: "Pick the folder again",
    fix: "folder",
    consecutiveMisses: 3,
    checkedAt: 1234,
    lastFoundAt: null,
  };
  it("keeps health reads local and ignores another identity", async () => {
    const { sent } = fakePhone(() => health);
    setCallAccount("org:one");
    const { recordingHealth } = await import("./native-phone");
    expect(await recordingHealth("org:two")).toBeNull();
    expect(sent).toHaveLength(0);
    expect(await recordingHealth("org:one")).toMatchObject({
      title: "Folder access lost",
      consecutiveMisses: 3,
    });
    expect(sent).toEqual([
      { method: "captureHealth", args: { identity: "org:one" } },
    ]);
  });
  it("rejects responses across an account switch away and back", async () => {
    const { recordingHealth } = await import("./native-phone");
    fakePhone(() => {
      setCallAccount("org:two");
      setCallAccount("org:one");
      return health;
    });
    setCallAccount("org:one");
    expect(await recordingHealth("org:one", "captureHealthBind")).toBeNull();
  });
  it("fails closed for old/unavailable/malformed bridge replies", async () => {
    const { parseRecordingHealth } = await import("./native-phone");
    for (const raw of [
      null,
      {},
      { ...health, available: false },
      { ...health, state: "invented" },
      { ...health, fix: "arbitrary" },
      { ...health, checkedAt: NaN },
      { ...health, consecutiveMisses: -1 },
    ])
      expect(parseRecordingHealth(raw)).toBeNull();
  });
});

describe("explicit recording verification", () => {
  const attempt = {
    available: true,
    passed: false,
    state: "waiting",
    requestedAt: 1000,
    provedAt: null,
    callSeconds: null,
    recordingsFound: 3,
    countLimited: false,
    latestFile: "phone-only.m4a",
    latestAt: 900,
    hoursSinceLatest: 2,
  };
  it("accepts the unsupported dialer and current classification without pretending it records", async () => {
    const { parseRecorder, recorderStatus } = await import("./native-phone");
    const raw = {
      kind: "unsupported",
      maker: "vivo",
      dialerLabel: "Truecaller",
      classification: "non_recording",
      guide: "vivo",
      recheckSupported: true,
    };
    expect(parseRecorder(raw)).toMatchObject(raw);
    fakePhone(() => raw);
    expect(await recorderStatus()).toMatchObject(raw);
  });
  it("never turns old setup ticks, file ages or malformed proof into verification", async () => {
    const { parseSetup, parseRecordingVerification } = await import(
      "./native-phone"
    );
    expect(
      parseSetup({
        checks: { testCall: true },
        recorderProfile: { kind: "folder", newestMs: Date.now() },
      })?.verification,
    ).toBeNull();
    for (const raw of [
      { passed: true },
      { ...attempt, passed: true },
      { ...attempt, recordingsFound: 501 },
      {
        ...attempt,
        passed: true,
        state: "verified",
        provedAt: 2000,
        callSeconds: 9,
      },
      {
        ...attempt,
        passed: true,
        state: "verified",
        provedAt: 500,
        callSeconds: 12,
      },
    ])
      expect(parseRecordingVerification(raw)).toBeNull();
    expect(
      parseRecordingVerification({
        ...attempt,
        state: "verified",
        passed: true,
        provedAt: 2000,
        callSeconds: 10,
      })?.passed,
    ).toBe(true);
  });
  it("uses only the bound account for begin/status/detection; metadata is never sent", async () => {
    const { setupTest } = await import("./native-phone");
    const { sent } = fakePhone(() => attempt);
    setCallAccount("tenant:person");
    for (const method of [
      "setupTestBegin",
      "setupTestStatus",
      "setupTestDetection",
    ] as const)
      expect(await setupTest("tenant:person", method)).toMatchObject(attempt);
    expect(sent).toEqual(
      ["setupTestBegin", "setupTestStatus", "setupTestDetection"].map(
        (method) => ({ method, args: { identity: "tenant:person" } }),
      ),
    );
    expect(await setupTest("tenant:other", "setupTestBegin")).toBeNull();
    expect(sent).toHaveLength(3);
  });
  it("drops verification returned after switching away and back", async () => {
    const { setupTest } = await import("./native-phone");
    fakePhone(() => attempt);
    setCallAccount("tenant:person");
    const pending = setupTest("tenant:person", "setupTestDetection");
    setCallAccount("tenant:other");
    setCallAccount("tenant:person");
    expect(await pending).toBeNull();
  });
  it("does not use an unscoped setupStatus proof from a previously bound native account", async () => {
    const { setupStatus } = await import("./native-phone");
    fakePhone(({ method }) =>
      method === "setupStatus"
        ? {
            checks: { testCall: true },
            verification: {
              ...attempt,
              state: "verified",
              passed: true,
              provedAt: 2000,
              callSeconds: 12,
            },
          }
        : { available: false },
    );
    setCallAccount("tenant:other");
    const status = await setupStatus();
    expect(status?.verification).toBeNull();
    expect(status?.checks.testCall).toBe(false);
    expect(status?.captureHealth).toBeNull();
  });
});

it("normalizes the checklist test tick to explicit proof even outside capture setup", async () => {
  const { parseSetup } = await import("./native-phone");
  expect(parseSetup({ checks: { testCall: true } })?.checks.testCall).toBe(
    false,
  );
});
