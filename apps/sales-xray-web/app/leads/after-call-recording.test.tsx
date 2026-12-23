import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AutoCaptureItem,
  NativeCall,
  PendingRecordings,
} from "./native-phone";

const currentTerms = "a".repeat(64);
const phone = vi.hoisted(() => ({
  inApp: true,
  listeners: new Set<(call: NativeCall) => void>(),
  status:
    vi.fn<() => Promise<import("./native-phone").AutoCaptureStatus | null>>(),
  readFile: vi.fn<() => Promise<File>>(),
  account: { tenantId: "tenant", personId: "person", sessionId: "session" },
  read: vi.fn<() => Promise<AutoCaptureItem[] | null>>(),
  decline: vi.fn<() => Promise<boolean | null>>(),
  pending: vi.fn<() => Promise<PendingRecordings | null>>(),
  logStatus:
    vi.fn<() => Promise<import("./native-phone").CallLogStatus | null>>(),
  setupOpen: vi.fn<() => Promise<boolean>>(),
  upload: vi.fn<typeof import("./simulated-call").runRecordingUpload>(),
  setup: vi.fn<() => Promise<import("./native-phone").SetupStatus | null>>(),
  health:
    vi.fn<() => Promise<import("./native-phone").RecordingHealth | null>>(),
  recorderOpen: vi.fn<() => Promise<boolean>>(),
  signals: new Set<(event: string) => void>(),
  fix: vi.fn<() => Promise<void>>(),
}));
vi.mock("./simulated-call", async (load) => ({
  ...(await load<typeof import("./simulated-call")>()),
  readUploadPolicy: async () => ({
    title: "Recording terms",
    description: "Test",
    policy_sha256: currentTerms,
  }),
  runRecordingUpload: phone.upload,
}));
vi.mock("../capture-setup/recording-check", async (load) => ({
  ...(await load<typeof import("../capture-setup/recording-check")>()),
  fixRecording: phone.fix,
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({ context: phone.account }),
}));
vi.mock("./native-phone", async (load) => ({
  ...(await load<typeof import("./native-phone")>()),
  inPhoneApp: () => phone.inApp,
  afterCallCaptureStates: phone.read,
  autoCaptureDecline: phone.decline,
  readLastCall: async () => null,
  autoCaptureStatus: phone.status,
  readPhoneRecording: phone.readFile,
  pendingRecordings: phone.pending,
  callLogStatus: phone.logStatus,
  setupOpen: phone.setupOpen,
  setupStatus: phone.setup,
  recordingHealth: phone.health,
  recorderOpen: phone.recorderOpen,
  onPhoneSignal: (listener: (event: string) => void) => {
    phone.signals.add(listener);
    return () => phone.signals.delete(listener);
  },
  onPhoneCall: (listener: (call: NativeCall) => void) => {
    phone.listeners.add(listener);
    return () => phone.listeners.delete(listener);
  },
}));

import { AfterCallRecording, recordingForCall } from "./after-call-recording";
import { reportSaid, WrapUpFrame } from "./wrap-up";
import { forgetRecorder, trackFor } from "./auto-capture-state";
import { CallOutcome, LeadCard, LeadSheet } from "./lead-sheet";
import type { LeadDetail, LeadEvent } from "./leads-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
const call: NativeCall = {
  appCallId: "pin-1",
  identity: "tenant:person",
  leadId: "lead-1",
  number: "",
  startedMs: 1000000,
  endedMs: 1072000,
  durationSeconds: 72,
  connected: true,
  result: "answered",
  recording: null,
  final: true,
};
const job: AutoCaptureItem = {
  id: "job-1",
  leadId: "lead-1",
  eventId: "event-1",
  state: "waiting",
  stamp: 1000100,
  seconds: 72,
  recordingMs: 72000,
  canCancel: true,
};
const button = () =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent === "Don't upload",
  );
async function show(value = call) {
  await act(async () => root.render(<AfterCallRecording call={value} />));
}
beforeEach(() => {
  vi.useFakeTimers();
  phone.inApp = true;
  phone.listeners.clear();
  phone.status.mockReset().mockResolvedValue(null);
  phone.readFile
    .mockReset()
    .mockRejectedValue(new Error("synthetic file must stay local"));
  phone.account = {
    tenantId: "tenant",
    personId: "person",
    sessionId: "session",
  };
  phone.read.mockReset().mockResolvedValue([{ ...job }]);
  phone.pending.mockReset().mockResolvedValue(null);
  phone.decline.mockReset().mockResolvedValue(true);
  phone.logStatus.mockReset().mockResolvedValue(null);
  phone.setupOpen.mockReset().mockResolvedValue(true);
  phone.setup.mockReset().mockResolvedValue(null);
  phone.health.mockReset().mockResolvedValue(null);
  phone.recorderOpen.mockReset().mockResolvedValue(true);
  phone.fix.mockReset().mockResolvedValue(undefined);
  phone.signals.clear();
  forgetRecorder();
  phone.upload.mockReset().mockImplementation(async ({ lead }) => lead);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the after-call recording choice", () => {
  const onePlus = {
    ...call,
    appCallId: "392be2b0-0000-4000-8000-000000000001",
    startedMs: Date.parse("2026-12-13T14:56:06Z"),
    durationSeconds: 35,
    confirmation: "call_log",
  };
  const original = {
    kind: "call",
    event_id: "b0db97c4-0000-4000-8000-000000000001",
    app_call_id: onePlus.appCallId,
    at: new Date(onePlus.startedMs).toISOString(),
    connected: true,
    duration_seconds: 35,
    confirmation: "call_log",
  } as LeadEvent;
  const leadDetail = {
    lead: {
      lead_id: call.leadId,
      revision: 1,
      name: "Ravi Fictional",
      stage: "new",
      stage_label: "New",
      source: "manual",
      source_label: "Added by hand",
      calls: 1,
      attempts: 1,
    },
    fields: [],
    source_fields: [],
    events: [original],
    can_edit: true,
    can_assign: false,
    reps: [],
    call_mode: "phone",
  } as unknown as LeadDetail;

  it.each(["found on the phone", "picked from files"])(
    "passes the same 35-second call pin when its recording is %s",
    async (source) => {
      Element.prototype.scrollIntoView = () => undefined;
      const file = new File(["synthetic"], "call.mp3", { type: "audio/mpeg" });
      const found = {
        source: "tree:synthetic",
        name: file.name,
        size: file.size,
        durationMs: 31_000,
        ext: "mp3",
        mime: file.type,
        supported: true,
      };
      phone.readFile.mockResolvedValue(file);
      phone.pending.mockResolvedValue({
        items: [
          {
            eventId: "previous-call",
            leadId: onePlus.leadId,
            startedMs: onePlus.startedMs - 20_000,
            seconds: 13,
            direction: "outgoing",
            recording: { ...found, name: "previous-call.mp3" },
            looking: false,
          },
        ],
        needsAllFiles: false,
        allFilesSupported: false,
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({}, { status: 404 })),
      );
      await act(async () =>
        root.render(
          <LeadCard
            detail={leadDetail}
            me={{
              person_id: "person",
              name: "Test",
              role: "member",
              can_manage: false,
            }}
            onChanged={() => undefined}
            outcome={null}
            afterCall={{ step: "recording" }}
            phoneCall={{
              ...onePlus,
              recording: source === "found on the phone" ? found : null,
            }}
          />,
        ),
      );
      expect(host.textContent).toContain("Called once, talked once");
      expect(host.textContent).not.toContain("previous-call.mp3");
      const action = (label: string) =>
        [...host.querySelectorAll("button")].find((item) =>
          item.textContent?.includes(label),
        )!;
      if (source === "found on the phone") {
        await act(async () => action("Analyse this call's recording").click());
      } else {
        const input = host.querySelector<HTMLInputElement>(
          'input[aria-label="Add the recording"]',
        )!;
        Object.defineProperty(input, "files", { value: [file] });
        await act(async () =>
          input.dispatchEvent(new Event("change", { bubbles: true })),
        );
      }
      const analyse = action("Analyse the call");
      expect(analyse.disabled).toBe(true);
      expect(phone.upload).not.toHaveBeenCalled();
      const terms = [
        ...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
      ].find((input) =>
        input.parentElement?.textContent?.includes("customer knows"),
      )!;
      await act(async () => terms.click());
      await act(async () => analyse.click());
      expect(phone.upload).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          file,
          consent: "accepted",
          appCall: { app_call_id: onePlus.appCallId, started_at: original.at },
        }),
      );
    },
  );

  it.each([false, true])(
    "checks the actual call history grant (%s)",
    async (historyAccess) => {
      phone.logStatus.mockResolvedValue({
        on: false,
        access: false,
        historyAccess,
        sims: [],
        sim: "",
        lastSyncMs: null,
        lastLogged: 0,
        state: "never",
      });
      await act(async () =>
        root.render(
          <CallOutcome
            detail={leadDetail}
            submitLabel="Save"
            heard={{
              ...onePlus,
              confirmation: "not_confirmed",
              connected: null,
            }}
            attention={false}
            beforeSave={async () => leadDetail}
            onSaved={() => undefined}
          />,
        ),
      );
      const settings = [...host.querySelectorAll("button")].find(
        (item) => item.textContent === "Open app settings",
      );
      if (historyAccess) {
        expect(host.textContent).toContain(
          "Your phone did not say whether the call was answered",
        );
        expect(settings).toBeUndefined();
      } else {
        expect(host.textContent).toContain("Call history is off");
        expect(host.textContent).not.toContain(
          "Your phone did not say whether the call was answered",
        );
        await act(async () => settings!.click());
        expect(phone.setupOpen).toHaveBeenCalledExactlyOnceWith("appSettings");
      }
    },
  );

  it("shows the file's duration and confirms only the native decline acknowledgement", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    await show();
    expect(host.textContent).toContain("Recording found · 1m 12s");
    await act(async () => button()!.click());
    expect(phone.decline).toHaveBeenCalledExactlyOnceWith(
      "job-1",
      "tenant:person",
    );
    expect(host.textContent).toContain("This recording won't be uploaded.");
    expect(button()).toBeUndefined();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(host.textContent).toContain("This recording won't be uploaded.");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("shows a too-late refusal without claiming cancellation or offering another attempt", async () => {
    phone.decline.mockResolvedValue(false);
    await show();
    await act(async () => button()!.click());
    expect(host.textContent).toContain("The upload could not be stopped.");
    expect(host.textContent).not.toContain("won't be uploaded");
    expect(button()).toBeUndefined();
  });
  it("allows a failed acknowledgement to be retried and prevents double submission", async () => {
    let finish!: (value: boolean | null) => void;
    phone.decline.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await show();
    const action = button()!;
    await act(async () => action.click());
    expect(action.disabled).toBe(true);
    await act(async () => action.click());
    expect(phone.decline).toHaveBeenCalledTimes(1);
    await act(async () => finish(null));
    expect(host.textContent).toContain("Could not stop the upload.");
    expect(button()?.disabled).toBe(false);
    phone.decline.mockResolvedValue(true);
    await act(async () => button()!.click());
    expect(host.textContent).toContain("won't be uploaded");
  });
  it.each(["uploading", "analysing", "report_ready", "held"])(
    "never offers decline after the queue is %s",
    async (state) => {
      phone.read.mockResolvedValue([{ ...job, state, canCancel: true }]);
      await show();
      expect(button()).toBeUndefined();
      expect(phone.decline).not.toHaveBeenCalled();
    },
  );
  it("restores a persisted cancellation on reopening", async () => {
    phone.read.mockResolvedValue([
      { ...job, state: "cancelled", canCancel: false },
    ]);
    await show();
    expect(host.textContent).toContain("This recording won't be uploaded.");
    expect(button()).toBeUndefined();
  });
  it.each(["call", "queue"])(
    "surfaces %s ambiguity and leaves the file for explicit manual attachment",
    async (source) => {
      phone.read.mockResolvedValue(
        source === "queue" ? [{ ...job, state: "ambiguous" }] : [],
      );
      await show({
        ...call,
        ...(source === "call" ? { recordingSkipped: "ambiguous" } : {}),
      });
      expect(host.textContent).toContain("More than one recording matches.");
      expect(host.textContent).toContain(
        "Save how the call went, then add the recording on the lead.",
      );
      expect(button()).toBeUndefined();
      expect(phone.decline).not.toHaveBeenCalled();
    },
  );
  it("does not guess among repeat-call jobs or borrow another lead's upload", async () => {
    phone.read.mockResolvedValue([
      { ...job },
      { ...job, id: "job-2", stamp: call.startedMs + 1000 },
    ]);
    await show();
    expect(button()).toBeUndefined();
    phone.read.mockResolvedValue([{ ...job, leadId: "other" }]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(button()).toBeUndefined();
  });
  it("keeps a known local decline available after a transient read failure", async () => {
    await show();
    phone.read.mockResolvedValue(null);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(button()).toBeDefined();
  });
  it("treats an older app or unavailable local read as unknown, never as no recording", async () => {
    phone.read.mockResolvedValue(null);
    await show();
    expect(host.textContent).toContain("Recording controls are unavailable.");
    expect(host.textContent).not.toContain("No recording found");
    expect(button()).toBeUndefined();
  });
  describe("with no recording for a call that is over", () => {
    type Health = import("./native-phone").RecordingHealth;
    const says = (health: Partial<Health>) =>
      phone.health.mockImplementation(
        async () => ({ checkedAt: Date.now(), ...health }) as Health,
      );
    const fix = (label: string) =>
      [...host.querySelectorAll("button")].find((b) => b.textContent === label);
    beforeEach(() => phone.read.mockResolvedValue([]));

    it("says why and offers the one thing that fixes it", async () => {
      says({ state: "not_recording", cause: "recorder_off" });
      await show();
      expect(host.querySelector('[role="status"]')?.textContent).toBe(
        "No recording yet · Auto record is off",
      );
      expect(host.textContent).not.toContain("add the recording on the lead");
      await act(async () => fix("Turn on Auto record")!.click());
      expect(phone.recorderOpen).toHaveBeenCalledExactlyOnceWith("settings");
      // Fixed and back in the app: the phone is asked again.
      says({ state: "ok" as Health["state"] });
      await act(async () => phone.signals.forEach((tell) => tell("resume")));
      expect(host.textContent).toContain("No recording found yet.");
      expect(fix("Turn on Auto record")).toBeUndefined();
    });
    it("opens a settings fix over the question, never away from it", async () => {
      says({ state: "off" });
      await show();
      expect(host.textContent).toContain("Automatic uploads are off");
      expect(host.querySelector("a")).toBeNull();
      await act(async () => fix("Turn uploads on")!.click());
      expect(phone.fix).toHaveBeenCalledOnce();
    });
    it("says a phone with no recorder has none", async () => {
      says({ state: "no_recorder" });
      await show();
      expect(host.textContent).toContain("This phone has no call recorder");
      expect(host.textContent).toContain("add the recording on the lead");
    });
    it("says nothing of it before the phone has answered", async () => {
      let answer!: (health: Health | null) => void;
      phone.health.mockReturnValue(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      await show();
      expect(host.textContent).toBe("Looking for the call recording…");
      await act(async () => answer(null));
      expect(host.textContent).toContain("No recording found yet.");
    });
    it("asks nothing while the phone still looks, or has the file", async () => {
      await show({ ...call, final: false });
      expect(phone.health).not.toHaveBeenCalled();
      phone.read.mockResolvedValue([{ ...job }]);
      await show({ ...call, appCallId: "pin-3" });
      expect(phone.health).not.toHaveBeenCalled();
    });
  });
  it("ignores a stale queue response after moving to another call and removes listeners on close", async () => {
    let finish!: (items: AutoCaptureItem[]) => void;
    phone.read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await show();
    phone.read.mockResolvedValue([]);
    await show({
      ...call,
      appCallId: "pin-2",
      leadId: "other",
      startedMs: 2000000,
    });
    await act(async () => finish([{ ...job }]));
    expect(button()).toBeUndefined();
    expect(host.textContent).not.toContain("Recording found");
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => root.render(null));
    expect(vi.getTimerCount()).toBe(0);
  });
  it("clears the old acknowledgement across calls and session changes", async () => {
    await show();
    await act(async () => button()!.click());
    await show({ ...call, appCallId: "pin-2" });
    expect(button()).toBeDefined();
    phone.account = { ...phone.account, sessionId: "new-session" };
    await show();
    expect(button()).toBeDefined();
  });
  it("renders nothing in a browser or for another account's call", async () => {
    phone.inApp = false;
    await show();
    expect(host.textContent).toBe("");
    phone.inApp = true;
    await show({ ...call, identity: "other:person" });
    expect(host.textContent).toBe("");
    expect(phone.read).not.toHaveBeenCalled();
  });
  it("wires the native call into the real lead sheet and declines without a server write", async () => {
    Element.prototype.scrollIntoView = () => undefined;
    const detail = {
      lead: {
        lead_id: call.leadId,
        revision: 1,
        name: "Ravi Kulkarni",
        company: null,
        city: null,
        language: null,
        interest: null,
        phone_last4: "0000",
        stage: "new",
        stage_label: "New",
        source: "manual",
        source_label: "Added by hand",
        owner_person_id: null,
        owner_name: null,
        why: "",
        why_kind: "open",
        next_action_at: null,
        created_at: "2026-12-04T00:00:00Z",
        attempts: 1,
        calls: 1,
        last_result: null,
        last_result_label: null,
        test_data: true,
      },
      phone: null,
      email: null,
      owner_reason: null,
      next_action_note: null,
      fields: [],
      source_fields: [],
      events: [],
      can_edit: true,
      can_assign: false,
      reps: [],
      call_mode: "phone",
    } as LeadDetail;
    const request = vi.fn(async (url: string) =>
      url.includes(`/leads/${call.leadId}`)
        ? Response.json(detail)
        : Response.json({ detail: "Not Found" }, { status: 404 }),
    );
    vi.stubGlobal("fetch", request);
    await act(async () =>
      root.render(
        <LeadSheet
          leadId={call.leadId}
          me={null}
          onClose={() => undefined}
          onChanged={() => undefined}
        />,
      ),
    );
    await act(async () =>
      phone.listeners.forEach((listener) => listener(call)),
    );
    for (let i = 0; i < 10; i++)
      await act(async () => {
        await Promise.resolve();
      });
    const dialog = document.querySelector(
      '[aria-label="After the call with Ravi Kulkarni"]',
    );
    expect(dialog?.textContent).toContain("Recording found · 1m 12s");
    expect(dialog?.contains(button()!)).toBe(true);
    const requestsBeforeDecline = request.mock.calls.length;
    await act(async () => button()!.click());
    expect(dialog?.textContent).toContain("This recording won't be uploaded.");
    expect(phone.decline).toHaveBeenCalledExactlyOnceWith(
      "job-1",
      "tenant:person",
    );
    expect(request.mock.calls.length).toBe(requestsBeforeDecline);
  });
  it.each([
    { on: null, terms: currentTerms, promised: false },
    { on: false, terms: currentTerms, promised: false },
    { on: true, terms: currentTerms, promised: true },
    { on: true, terms: null, promised: false },
    { on: true, terms: "b".repeat(64), promised: false },
    { on: true, terms: currentTerms, consentOff: true, promised: false },
    // On, and this phone doesn't allow what its uploads need: they wait.
    {
      on: true,
      terms: currentTerms,
      lacks: { callLogMatch: false },
      promised: false,
    },
    {
      on: true,
      terms: currentTerms,
      lacks: { notices: false },
      promised: false,
    },
    {
      on: true,
      terms: currentTerms,
      lacks: { recordings: false },
      promised: false,
    },
    {
      on: true,
      terms: currentTerms,
      lacks: { callLogSupported: false },
      promised: false,
    },
  ])(
    "only promises native automatic upload for local status $on, lacking $lacks, and current terms $promised",
    async ({ on, terms, consentOff, promised, lacks }) => {
      Element.prototype.scrollIntoView = () => undefined;
      phone.status.mockResolvedValue(
        on === null
          ? null
          : {
              supported: true,
              on,
              wifiOnly: true,
              unanswered: true,
              ...lacks,
            },
      );
      const found = {
        source: "tree:synthetic",
        name: "test-call.m4a",
        size: 100,
        durationMs: 72000,
        ext: "m4a",
        mime: "audio/mp4",
        supported: true,
      };
      const detail = {
        lead: {
          lead_id: call.leadId,
          revision: 1,
          name: "Ravi Kulkarni",
          stage: "new",
          stage_label: "New",
          source: "manual",
          source_label: "Added by hand",
          calls: 1,
          attempts: 1,
          why: "",
          why_kind: "open",
          test_data: true,
        },
        fields: [],
        source_fields: [],
        events: [],
        can_edit: true,
        can_assign: false,
        reps: [],
        call_mode: "phone",
      } as unknown as LeadDetail;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) =>
          url.includes("/call-ai/auto-analysis")
            ? Response.json({
                schema: "sales-xray-auto-analysis/1",
                state: consentOff ? "off" : "on",
                can_start: !consentOff,
                terms_sha256: terms,
              })
            : Response.json({ detail: "Not Found" }, { status: 404 }),
        ),
      );
      await act(async () =>
        root.render(
          <LeadCard
            detail={detail}
            me={{
              person_id: "person",
              name: "Test",
              role: "member",
              can_manage: false,
            }}
            onChanged={() => undefined}
            outcome={null}
            phoneCall={{ ...call, recording: found }}
          />,
        ),
      );
      for (let i = 0; i < 12; i++)
        await act(async () => {
          await Promise.resolve();
        });
      if (consentOff) {
        expect(phone.status).not.toHaveBeenCalled();
        expect(host.textContent).toContain("Turn on automatic analysis");
      } else {
        expect(phone.status).toHaveBeenCalled();
      }
      expect(phone.readFile).not.toHaveBeenCalled();
      expect(host.textContent).not.toContain("Analysis started automatically.");
      if (promised) {
        expect(host.textContent).toContain("Automatic upload on");
      } else {
        expect(host.textContent).not.toContain("Automatic upload on");
        const manual = [...host.querySelectorAll("button")].find((item) =>
          item.textContent?.includes("Analyse this call's recording"),
        );
        expect(manual).toBeDefined();
        await act(async () => manual!.click());
        expect(phone.readFile).toHaveBeenCalledExactlyOnceWith(found);
      }
    },
  );
  it("renders inside the wrap-up frame across outcome steps, and omits controls once saved", async () => {
    await act(async () =>
      root.render(
        <WrapUpFrame name="Ravi" call={call}>
          <p>Step one</p>
        </WrapUpFrame>,
      ),
    );
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Recording found · 1m 12s",
    );
    await act(async () =>
      root.render(
        <WrapUpFrame name="Ravi" call={call}>
          <p>Step two</p>
        </WrapUpFrame>,
      ),
    );
    expect(button()).toBeDefined();
    await act(async () =>
      root.render(
        <WrapUpFrame name="Ravi" call={call} asking={false}>
          <p>Saved</p>
        </WrapUpFrame>,
      ),
    );
    expect(document.querySelector('[aria-label="Call recording"]')).toBeNull();
  });
});

describe("after-call queue correlation", () => {
  it("requires one matching lead/time job with a known compatible talk duration", () => {
    expect(recordingForCall([job], call)).toEqual(job);
    for (const invalid of [
      { ...job, leadId: "other" },
      { ...job, stamp: call.startedMs + 90001 },
      { ...job, stamp: NaN },
      { ...job, seconds: 3 },
      { ...job, seconds: 0 },
      { ...job, seconds: Infinity },
    ])
      expect(recordingForCall([invalid], call)).toBeNull();
    expect(recordingForCall([job, { ...job, id: "other" }], call)).toBeNull();
    expect(
      recordingForCall([job], { ...call, durationSeconds: null }),
    ).toBeNull();
    expect(recordingForCall([job], { ...call, durationSeconds: 0 })).toBeNull();
    expect(recordingForCall([job], { ...call, startedMs: 0 })).toBeNull();
  });

  it("knows a short call's file, a few seconds longer than the talk", () => {
    const short = { ...call, durationSeconds: 20 };
    const file = (seconds: number) => ({ ...job, seconds });
    expect(recordingForCall([file(26)], short)).toEqual(file(26));
    expect(recordingForCall([file(13)], short)).toEqual(file(13));
    // More than 8 seconds off, or less than half of the call: another call's file.
    expect(recordingForCall([file(29)], short)).toBeNull();
    expect(
      recordingForCall([file(4)], { ...call, durationSeconds: 10 }),
    ).toBeNull();
    // A long call keeps its 15%.
    expect(
      recordingForCall([file(660)], { ...call, durationSeconds: 600 }),
    ).toEqual(file(660));
  });
});

describe("the saved report message after a local choice", () => {
  it("never asks to analyse a recording that isn't there", () => {
    const server = { state: "waiting", recording_expected: true } as Parameters<
      typeof trackFor
    >[1];
    for (const track of [null, trackFor(null, server)]) {
      expect(reportSaid(track, "Ravi").title).toBe(
        track ? "Looking for the recording" : "Checking for the recording",
      );
      expect(reportSaid(track, "Ravi").voice).toBe("rest");
    }
    const queued = trackFor(job, server);
    expect(reportSaid(queued, "Ravi").title).toBe(
      "Recording queued for upload",
    );
    const held = trackFor({ ...job, state: "held", hold: "consent" }, server);
    expect(reportSaid(held, "Ravi").title).toBe("Recording upload is paused");
  });
  it("does not promise a report for a declined recording", () => {
    const track = trackFor({ ...job, state: "cancelled" }, null, false);
    expect(reportSaid(track, "Ravi")).toEqual({
      title: "Recording kept on your phone",
      line: "This recording won't be uploaded, so there is no report for this call.",
      voice: "rest",
    });
  });
  it("requests an explicit file choice for native ambiguity", () => {
    const track = trackFor({ ...job, state: "ambiguous" }, null, false);
    expect(reportSaid(track, "Ravi").title).toBe(
      "Choose the recording for this call",
    );
    expect(reportSaid(track, "Ravi").line).toContain(
      "More than one file matched",
    );
  });
  it("preserves a confirmed server upload over stale native cancellation", () => {
    const track = trackFor(
      { ...job, state: "cancelled" },
      { state: "uploaded" } as Parameters<typeof trackFor>[1],
      false,
    );
    expect(reportSaid(track, "Ravi").title).toBe(
      "Your call report is on its way",
    );
    expect(reportSaid(track, "Ravi").voice).toBe("working");
  });
});
