// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  appVersion,
  audioFormat,
  cpuMs,
  cpuTier,
  deviceClass,
  deviceModel,
  deviceTier,
  keepCpuMs,
  modelLabel,
  network,
  noteSignIn,
  readBand,
  readCpuMs,
  releaseLabel,
  routeTemplate,
  safePayload,
  screenOf,
  WIDE_EVENTS,
  sizeBand,
  takeSignIn,
  timingBand,
  TELEMETRY_EVENT_NAMES,
  TelemetryClient,
  userAgentModel,
  waitBand,
  type EventContext,
  type SignInMethod,
} from "./telemetry";

const SESSION = "11111111-1111-4111-8111-111111111111";
let calls: Array<{ url: string; body: unknown }>;
let taxonomy: string[] | null;
let replay: string | null;
let ingestStatus: number;

function client(enabled = true, context?: () => EventContext) {
  let n = 0;
  return new TelemetryClient(
    {
      fetch: vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        const path = String(url);
        calls.push({
          url: path,
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        if (path === "/v1/telemetry/taxonomy")
          return taxonomy
            ? Response.json({
                events: taxonomy.map((event_name) => ({ event_name })),
                ...(replay === null ? {} : { session_replay: replay }),
              })
            : new Response("{}", { status: 404 });
        return new Response("{}", { status: ingestStatus });
      }) as unknown as typeof fetch,
      now: () => new Date("2026-10-11T05:00:00Z"),
      id: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
      ...(context ? { context } : {}),
    },
    enabled,
  );
}

const sent = () =>
  calls
    .filter((call) => call.url === "/v1/telemetry/events")
    .flatMap(
      (call) =>
        (call.body as { events: Array<Record<string, unknown>> }).events,
    );

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  taxonomy = [...TELEMETRY_EVENT_NAMES];
  replay = null;
  ingestStatus = 202;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("sends typed events in one batch, bound to the signed-in session", async () => {
  const telemetry = client();
  telemetry.track("sx.upload_started", {
    size_band: "under_5mb",
    format: "wav",
  });
  telemetry.setSession(SESSION);
  telemetry.track("sx.clip_played", { kind: "preview" });
  await vi.runAllTimersAsync();
  expect(sent()).toEqual([
    expect.objectContaining({
      event_name: "sx.upload_started",
      event_version: "1.0",
      occurred_at: "2026-10-11T05:00:00.000Z",
      session_id: SESSION,
      route: null,
      payload: { size_band: "under_5mb", format: "wav" },
    }),
    expect.objectContaining({
      event_name: "sx.clip_played",
      payload: { kind: "preview" },
    }),
  ]);
});

it("sends only what the server lists, and nothing when it lists nothing", async () => {
  taxonomy = ["sx.clip_played"];
  const telemetry = client();
  telemetry.setSession(SESSION);
  telemetry.track("sx.mission_started", {});
  telemetry.track("sx.clip_played", { kind: "full" });
  await vi.runAllTimersAsync();
  expect(sent().map((event) => event.event_name)).toEqual(["sx.clip_played"]);

  calls = [];
  taxonomy = null;
  const off = client();
  off.setSession(SESSION);
  off.track("sx.clip_played", { kind: "full" });
  await vi.runAllTimersAsync();
  off.track("sx.clip_played", { kind: "full" });
  await vi.runAllTimersAsync();
  expect(sent()).toEqual([]);
  // The taxonomy is read once; telemetry then stays off for the page.
  expect(calls.filter((call) => call.url.endsWith("taxonomy"))).toHaveLength(1);
});

it("starts no read while the page is being left; sends on exit once the list is known", async () => {
  const telemetry = client();
  telemetry.setSession(SESSION);
  telemetry.track("sx.sign_out", {});
  await telemetry.flush(true);
  expect(calls).toEqual([]);
  await vi.runAllTimersAsync();
  expect(sent().map((event) => event.event_name)).toEqual(["sx.sign_out"]);

  calls = [];
  telemetry.track("sx.sign_out", {});
  await telemetry.flush(true);
  expect(calls.map((call) => call.url)).toEqual(["/v1/telemetry/events"]);
});

it("switches off for the page when the server refuses a batch (no consent policy yet)", async () => {
  ingestStatus = 403;
  const telemetry = client();
  telemetry.setSession(SESSION);
  telemetry.track("sx.sign_out", {});
  await vi.runAllTimersAsync();
  telemetry.track("sx.sign_out", {});
  await vi.runAllTimersAsync();
  expect(
    calls.filter((call) => call.url === "/v1/telemetry/events"),
  ).toHaveLength(1);
});

it("never sends personal or free text payloads", () => {
  expect(safePayload({ kind: "preview", read_ms: 1200 })).toBe(true);
  expect(safePayload({ email: "a" })).toBe(false);
  expect(safePayload({ call_name: "Discovery" })).toBe(false);
  expect(safePayload({ surface: "Asha Menon's call" })).toBe(false);
  expect(safePayload({ code: "a@b.example" })).toBe(false);
  expect(safePayload({ seconds: Number.NaN })).toBe(false);
  const telemetry = client();
  telemetry.setSession(SESSION);
  telemetry.track("sx.prospect_edited", { field: "Ledgerly Pvt Ltd" });
  expect(calls).toEqual([]);
});

it("drops queued events of another session, never re-labelling them", async () => {
  const telemetry = client();
  telemetry.setSession(SESSION);
  telemetry.track("sx.mission_completed", {});
  telemetry.setSession("22222222-2222-4222-8222-222222222222");
  await vi.runAllTimersAsync();
  expect(sent()).toEqual([]);
});

it("stays silent when disabled (server render, tests)", async () => {
  const telemetry = client(false);
  telemetry.setSession(SESSION);
  telemetry.track("sx.clip_played", { kind: "full" });
  await vi.runAllTimersAsync();
  expect(calls).toEqual([]);
});

it("reports sizes, formats and waits in bands, not exact values", () => {
  expect(sizeBand(1_000_000)).toBe("under_5mb");
  expect(sizeBand(12 * 1024 ** 2)).toBe("5_to_20mb");
  expect(sizeBand(30 * 1024 ** 2)).toBe("over_20mb");
  expect(audioFormat("Call with Rohan.MP3")).toBe("mp3");
  expect(audioFormat("call.mpeg")).toBe("mp3");
  expect(audioFormat("call.amr")).toBe("other");
  expect(waitBand(90_000)).toBe("under_2m");
  expect(waitBand(4 * 60_000)).toBe("2_to_5m");
  expect(waitBand(Number.NaN)).toBe("unknown");
});

const CALL = "3F2B7D10-AAAA-4BBB-8CCC-0123456789AB";

it("sends a report's call apart from its payload, with the page, device and app", async () => {
  const telemetry = client(true, () => ({
    route: routeTemplate(`/analysis/calls/${CALL}`),
    device: "phone",
    app: "android",
  }));
  telemetry.setSession(SESSION);
  telemetry.track("sx.section_read", {
    call_id: CALL,
    section: "analysis",
    skill: "d07",
    read_band: "5_30s",
    dwell_ms: 12_400,
  });
  // A malformed id is left off; the event still counts.
  telemetry.track("sx.full_report_requested", {
    call_id: "not-a-call",
    surface: "report",
  });
  await vi.runAllTimersAsync();
  expect(sent()).toEqual([
    expect.objectContaining({
      event_name: "sx.section_read",
      route: "/analysis/calls/[callId]",
      call_id: CALL.toLowerCase(),
      payload: {
        section: "analysis",
        skill: "d07",
        read_band: "5_30s",
        dwell_ms: 12_400,
        device: "phone",
        app: "android",
      },
    }),
    expect.objectContaining({
      event_name: "sx.full_report_requested",
      payload: { surface: "report", device: "phone", app: "android" },
    }),
  ]);
  expect(sent()[1]).not.toHaveProperty("call_id");
  expect(JSON.stringify(sent())).not.toContain(`calls/${CALL}`);
});

it("names pages by their templates, never their ids, and bands reads and screens", () => {
  expect(routeTemplate("/")).toBe("/");
  expect(routeTemplate("/leads/")).toBe("/leads");
  expect(routeTemplate("/prospects/5d1c")).toBe("/prospects/[prospectId]");
  expect(routeTemplate("/settings/lead-rules")).toBe("/settings/[section]");
  expect(routeTemplate("/organisation/people/abc")).toBe(
    "/organisation/people/[personId]",
  );
  expect(routeTemplate("/login")).toBe("/login");
  expect(routeTemplate("/login/password/")).toBe("/login/password");
  expect(screenOf("/login/password")).toBe("signin");
  expect(routeTemplate("/settings/group/some_group")).toBe(
    "/settings/group/[group]",
  );
  expect(routeTemplate("/analysis/calls/a/b")).toBeNull();
  expect(readBand(4_999)).toBe("under_5s");
  expect(readBand(5_000)).toBe("5_30s");
  expect(readBand(30_000)).toBe("30_120s");
  expect(readBand(120_000)).toBe("over_120s");
  expect(deviceClass(390)).toBe("phone");
  expect(deviceClass(820)).toBe("tablet");
  expect(deviceClass(1440)).toBe("desktop");
});

it("says how capable the device and network are, and the app's version", () => {
  expect(deviceTier(8, 8)).toBe("high");
  expect(deviceTier(8, 4)).toBe("mid");
  expect(deviceTier(4, 8)).toBe("low");
  expect(deviceTier(8, 2)).toBe("low");
  expect(deviceTier(6, undefined)).toBe("mid");
  expect(deviceTier(undefined, undefined)).toBe("unknown");
  expect(network({ effectiveType: "slow-2g", type: "cellular" }, true)).toEqual(
    {
      net: "slow_2g",
      link: "cellular",
    },
  );
  expect(network(undefined, false)).toEqual({
    net: "unknown",
    link: "offline",
  });
  expect(appVersion("Mozilla/5.0 (Linux) SalesXrayApp/0.3.88 Chrome")).toBe(
    "0.3.88",
  );
  expect(appVersion("Mozilla/5.0 Chrome")).toBeNull();
  expect(screenOf("/leads")).toBe("leads");
  expect(screenOf("/leads", "?lead=abc")).toBe("lead");
  expect(screenOf("/analysis/calls/3f2b7d10-aaaa")).toBe("report");
  expect(screenOf("/login")).toBe("signin");
  expect(screenOf("/ask-dipak")).toBe("askdipak");
  expect(screenOf("/reports")).toBe("reports");
  expect(screenOf("/reports/leakage")).toBe("reports");
});

it("carries where an event ran and stops automatic capture when nothing is recorded", async () => {
  const telemetry = client(true, () => ({
    route: "/leads",
    device: "phone",
    app: "android",
    tier: "low",
    net: "4g",
    link: "wifi",
    appVersion: "0.3.88",
  }));
  telemetry.setSession(SESSION);
  expect(telemetry.active()).toBe(true);
  telemetry.track("sx.screen_viewed", { screen: "leads", nav: "first" });
  await vi.runAllTimersAsync();
  expect(sent()[0]?.payload).toEqual({
    screen: "leads",
    nav: "first",
    device: "phone",
    app: "android",
    tier: "low",
    net: "4g",
    link: "wifi",
    app_version: "0.3.88",
  });

  // The server lists nothing for someone who turned it off: capture stops,
  // until Settings, Privacy asks again.
  calls = [];
  taxonomy = [];
  const off = client(true);
  off.setSession(SESSION);
  off.track("sx.sign_out", {});
  await vi.runAllTimersAsync();
  expect(off.active()).toBe(false);
  off.refresh();
  expect(off.active()).toBe(true);
});

it("says whether this person is recorded only once the server has answered", async () => {
  const telemetry = client(true);
  // Nobody signed in yet: unknown, so the phone app is told nothing.
  expect(await telemetry.collecting()).toBeNull();
  telemetry.setSession(SESSION);
  expect(await telemetry.collecting()).toBe(true);

  taxonomy = [];
  const off = client(true);
  off.setSession(SESSION);
  expect(await off.collecting()).toBe(false);

  // No answer (an error, offline) decides nothing, and the next ask reads again.
  taxonomy = null;
  const failing = client(true);
  failing.setSession(SESSION);
  expect(await failing.collecting()).toBeNull();
  taxonomy = ["sx.app_launch"];
  expect(await failing.collecting()).toBe(true);
  await expect(client(false).collecting()).resolves.toBeNull();
});

it("takes the phone app's daily profile, its largest event, with where it ran", async () => {
  const telemetry = client(true, () => ({
    route: "/leads",
    device: "phone",
    app: "android",
    tier: "mid",
    net: "4g",
    link: "cellular",
    appVersion: "1.0.26",
  }));
  telemetry.setSession(SESSION);
  telemetry.track("sx.device_profile", {
    android: 14,
    maker: "xiaomi",
    model_label: "m1906g7g",
    webview: "130",
    ram_tier: "4",
    memory_class: 256,
    low_ram: "no",
    storage_free: "4to16",
    store: "play",
  });
  await vi.runAllTimersAsync();
  expect(Object.keys(sent()[0]?.payload as object)).toHaveLength(15);
});

it("times the CPU test as the best of five passes, and tiers it", () => {
  // Each pass reads the clock twice; the third pass is the quickest.
  const passes = [9, 8, 4.04, 7, 6];
  const clock: number[] = [];
  let at = 0;
  for (const pass of passes) clock.push(at, (at += pass));
  expect(cpuMs(() => clock.shift() ?? 0)).toBe(4);
  expect(cpuTier(1.2)).toBe("high");
  expect(cpuTier(3)).toBe("mid");
  expect(cpuTier(5.9)).toBe("mid");
  expect(cpuTier(6)).toBe("low");
  expect(cpuTier(Number.NaN)).toBe("unknown");
});

it("keeps the device's CPU test a week, and nothing it can't read", () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  };
  const day = 24 * 3_600_000;
  expect(readCpuMs(storage, 0)).toBeNull();
  keepCpuMs(storage, 7.4, 1_000);
  expect(readCpuMs(storage, 1_000 + 6 * day)).toBe(7.4);
  expect(readCpuMs(storage, 1_000 + 7 * day)).toBeNull();
  expect(readCpuMs(storage, 0)).toBeNull();
  store.set("sx-cpu", "{not json");
  expect(readCpuMs(storage, 1_000)).toBeNull();
  store.set("sx-cpu", JSON.stringify({ ms: "7", at: 1_000 }));
  expect(readCpuMs(storage, 1_000)).toBeNull();
  expect(readCpuMs(null, 1_000)).toBeNull();
  const refusing = {
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
  };
  expect(() => keepCpuMs(refusing, 3, 0)).not.toThrow();
});

it("names an Android phone's model as a label, from its hint or its user agent", async () => {
  const webView =
    "Mozilla/5.0 (Linux; Android 12; Redmi Note 8 Pro Build/SP1A.210812.016; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36 SalesXrayApp/1.0.30";
  expect(userAgentModel(webView)).toBe("redmi-note-8-pro");
  expect(
    userAgentModel(
      "Mozilla/5.0 (Linux; Android 14; SM-A155F) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36",
    ),
  ).toBe("sm-a155f");
  // Chrome's reduced user agent hides the model as "K".
  const reduced =
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36";
  expect(userAgentModel(reduced)).toBeNull();
  expect(modelLabel("  M1906G7G ")).toBe("m1906g7g");
  expect(modelLabel("Galaxy A05s (2023)")).toBe("galaxy-a05s-2023");
  expect(modelLabel("x".repeat(40))).toHaveLength(32);
  expect(modelLabel("")).toBeNull();
  const hinted = (model: string | Error) => ({
    userAgent: reduced,
    userAgentData: {
      getHighEntropyValues: async () => {
        if (model instanceof Error) throw model;
        return { model };
      },
    },
  });
  expect(await deviceModel(hinted("Redmi 13C") as never)).toBe("redmi-13c");
  expect(await deviceModel(hinted(new Error("no")) as never)).toBeNull();
  expect(
    await deviceModel({
      userAgent: webView,
      userAgentData: undefined,
    } as never),
  ).toBe("redmi-note-8-pro");
  // Computers and iPhones say nothing.
  expect(
    await deviceModel({
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130",
    } as never),
  ).toBeNull();
});

it("labels the web build by its commit's first 12 characters", () => {
  expect(releaseLabel("0F3C2A9B1D4E5F60718293A4B5C6D7E8F9012345")).toBe(
    "0f3c2a9b1d4e",
  );
  expect(releaseLabel("ci-0f3c2a9b1d4e5f60718293a4b5c6d7e8f9012345")).toBe(
    "ci-0f3c2a9b1d4e",
  );
  expect(releaseLabel("v1.00.0")).toBe("v1.00.0");
  expect(releaseLabel("")).toBeNull();
  expect(releaseLabel(undefined)).toBeNull();
  expect(releaseLabel("local build")).toBeNull();
});

it("sends a sign-in once the new session arrives, once, and only a fresh one", async () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  };
  noteSignIn("pulse", storage, 1_000);
  expect(takeSignIn(storage, 1_000 + 9 * 60_000)).toBe("pulse");
  expect(takeSignIn(storage, 1_000 + 9 * 60_000)).toBeNull();
  noteSignIn("google", storage, 1_000);
  expect(takeSignIn(storage, 1_000 + 11 * 60_000)).toBeNull();
  store.set("sx-sign-in", JSON.stringify({ method: "magic_link", at: 1_000 }));
  expect(takeSignIn(storage, 1_000)).toBeNull();

  let pending: SignInMethod | null = "email_code";
  const telemetry = new TelemetryClient(
    {
      fetch: vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(url),
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        return String(url) === "/v1/telemetry/taxonomy"
          ? Response.json({
              events: TELEMETRY_EVENT_NAMES.map((event_name) => ({
                event_name,
              })),
            })
          : new Response("{}", { status: 202 });
      }) as unknown as typeof fetch,
      now: () => new Date("2026-10-27T05:00:00Z"),
      id: () => "00000000-0000-4000-8000-000000000001",
      signIn: () => {
        const method = pending;
        pending = null;
        return method;
      },
    },
    true,
  );
  telemetry.setSession(null);
  expect(pending).toBe("email_code");
  telemetry.setSession(SESSION);
  telemetry.setSession(SESSION);
  await vi.runAllTimersAsync();
  expect(sent()).toEqual([
    expect.objectContaining({
      event_name: "sx.sign_in",
      session_id: SESSION,
      payload: { method: "email_code" },
    }),
  ]);
});

describe("Microsoft Clarity's project, from the same server answer", () => {
  it("is given only to a signed-in person the server records, where there is a project", async () => {
    vi.useRealTimers();
    const telemetry = client();
    replay = "z4fyjboxqs";
    // Signed out: nothing, and nothing asked.
    expect(await telemetry.sessionReplay()).toBeNull();
    telemetry.setSession(SESSION);
    expect(await telemetry.sessionReplay()).toBe("z4fyjboxqs");
    // Turned off (the server lists no events): never, whatever else the answer says.
    taxonomy = [];
    telemetry.refresh();
    expect(await telemetry.sessionReplay()).toBeNull();
    // No project in this environment, or something that isn't one: never.
    taxonomy = [...TELEMETRY_EVENT_NAMES];
    for (const value of [null, "<script>"]) {
      replay = value;
      telemetry.refresh();
      expect(await telemetry.sessionReplay()).toBeNull();
    }
  });

  it("tells a listener once someone signs in, and not before", async () => {
    vi.useRealTimers();
    const telemetry = client();
    replay = "z4fyjboxqs";
    const heard: string[] = [];
    const stop = telemetry.whenReplay((project) => heard.push(project));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(heard).toEqual([]);
    telemetry.setSession(SESSION);
    await vi.waitFor(() => expect(heard).toEqual(["z4fyjboxqs"]));
    stop();
    telemetry.setSession(null);
    telemetry.setSession(SESSION);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(heard).toEqual(["z4fyjboxqs"]);
  });
});

it("flushes at 50 events without sampling, or after ten seconds", async () => {
  const telemetry = client();
  telemetry.setSession(SESSION);
  for (let i = 0; i < 49; i++)
    telemetry.track("sx.tap", {
      target: "button",
      zone: "r1c1",
      screen: "leads",
    });
  await vi.advanceTimersByTimeAsync(9_999);
  expect(sent()).toHaveLength(0);
  telemetry.track("sx.tap", {
    target: "button",
    zone: "r1c1",
    screen: "leads",
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(sent()).toHaveLength(50);
  telemetry.track("sx.sign_out", {});
  await vi.advanceTimersByTimeAsync(10_000);
  expect(sent()).toHaveLength(51);
});

it("uses beacon only after consent taxonomy, drains batches and falls back when refused", async () => {
  const beacon = vi.fn(() => true);
  const fetcher = vi.fn(async () =>
    Response.json({ events: [{ event_name: "sx.sign_out" }] }),
  );
  const telemetry = new TelemetryClient(
    {
      fetch: fetcher,
      beacon,
      now: () => new Date(),
      id: () => crypto.randomUUID(),
    },
    true,
  );
  telemetry.setSession(SESSION);
  telemetry.track("sx.sign_out", {});
  await telemetry.flush(true);
  expect(beacon).not.toHaveBeenCalled();
  expect(await telemetry.collecting()).toBe(true);
  for (let i = 0; i < 100; i++) telemetry.track("sx.sign_out", {});
  await telemetry.flush(true);
  await Promise.resolve();
  await Promise.resolve();
  expect(beacon).toHaveBeenCalledTimes(3);
  expect(beacon.mock.calls[0]).toEqual([
    "/v1/telemetry/events",
    expect.any(Blob),
  ]);
  beacon.mockReturnValue(false);
  telemetry.track("sx.sign_out", {});
  await telemetry.flush(true);
  expect(fetcher).toHaveBeenLastCalledWith(
    "/v1/telemetry/events",
    expect.objectContaining({ keepalive: true }),
  );
});

it("never beacons when the server disables collection", async () => {
  const beacon = vi.fn(() => true);
  const telemetry = new TelemetryClient(
    {
      fetch: vi.fn(async () => Response.json({ events: [] })),
      beacon,
      now: () => new Date(),
      id: () => crypto.randomUUID(),
    },
    true,
  );
  telemetry.setSession(SESSION);
  expect(await telemetry.collecting()).toBe(false);
  telemetry.track("sx.sign_out", {});
  await telemetry.flush(true);
  expect(beacon).not.toHaveBeenCalled();
});

it.each([
  [0, "lt100"],
  [99, "lt100"],
  [100, "100_300"],
  [299, "100_300"],
  [300, "300_1000"],
  [999, "300_1000"],
  [1000, "1000_3000"],
  [2999, "1000_3000"],
  [3000, "3000_10000"],
  [9999, "3000_10000"],
  [10000, "ge10000"],
])("buckets %i ms as %s", (ms, band) => {
  expect(timingBand(Number(ms))).toBe(band);
});

it("privacy refresh clears unsent events and invalidates an in-flight consent answer", async () => {
  let answer: (response: Response) => void = () => {};
  const fetcher = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        answer = resolve;
      }),
  );
  const beacon = vi.fn(() => true);
  const telemetry = new TelemetryClient(
    {
      fetch: fetcher,
      beacon,
      now: () => new Date(),
      id: () => crypto.randomUUID(),
    },
    true,
  );
  telemetry.setSession(SESSION);
  telemetry.track("sx.sign_out", {});
  const pending = telemetry.flush();
  telemetry.refresh();
  answer(Response.json({ events: [{ event_name: "sx.sign_out" }] }));
  await pending;
  await telemetry.flush(true);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(beacon).not.toHaveBeenCalled();
});

it("retries a 503 with the same event IDs and bounded backoff", async () => {
  vi.useFakeTimers();
  const c = client();
  c.setSession(SESSION);
  c.track("sx.sign_out", {});
  ingestStatus = 503;
  await c.flush();
  const first = calls.filter((call) => call.url === "/v1/telemetry/events")[0];
  await c.flush();
  expect(
    calls.filter((call) => call.url === "/v1/telemetry/events"),
  ).toHaveLength(1);
  ingestStatus = 202;
  await vi.advanceTimersByTimeAsync(10_000);
  const batches = calls.filter((call) => call.url === "/v1/telemetry/events");
  expect(batches).toHaveLength(2);
  expect(batches[1].body).toEqual(first.body);
  vi.useRealTimers();
});

it("sends the phone's whole capture scan, about 50 keys (20 Nov 2026: none ever arrived)", () => {
  const scan: Record<string, string | number> = {
    outcome: "ran",
    kind: "folder",
    rec: "on",
    call_log: "yes",
    calls: 4,
    calls_matched: 3,
  };
  for (let i = 1; i <= 8; i++) {
    scan[`f${i}`] = `folder_${i}`;
    scan[`f${i}_state`] = "found";
    scan[`f${i}_age_s`] = 3600;
  }
  expect(Object.keys(scan).length).toBeGreaterThan(16);
  expect(safePayload(scan)).toBe(false);
  expect(safePayload(scan, WIDE_EVENTS["sx.capture_scan"])).toBe(true);
  // Every other event keeps the 16-key cap.
  expect(Object.keys(WIDE_EVENTS)).toEqual(["sx.capture_scan"]);
});

it("normalizes queued and new control values when the taxonomy supplies codes", async () => {
  const batches: Array<{ payload: { value: string } }[]> = [];
  const telemetry = new TelemetryClient(
    {
      fetch: async (url, init) => {
        if (String(url).endsWith("/taxonomy"))
          return Response.json({
            events: [
              {
                event_name: "sx.feature_used",
                allowed_values: { value: ["mine", "custom", "other"] },
              },
            ],
          });
        batches.push(JSON.parse(String(init?.body)).events);
        return new Response(null, { status: 202 });
      },
      now: () => new Date(),
      id: () => crypto.randomUUID(),
    },
    true,
  );
  telemetry.track("sx.feature_used", {
    feature: "chats_filter_owner",
    value: "unlisted",
  });
  telemetry.setSession(SESSION);
  await telemetry.flush();
  telemetry.track("sx.feature_used", {
    feature: "chats_filter_owner",
    value: "also_unlisted",
  });
  telemetry.track("sx.feature_used", {
    feature: "chats_filter_owner",
    value: "custom",
  });
  await telemetry.flush();
  expect(
    batches.map((batch) => batch.map((event) => event.payload.value)),
  ).toEqual([["other"], ["other", "custom"]]);
});

it("sends a bounded unknown value when an older taxonomy omits the enum", async () => {
  const telemetry = client();
  telemetry.setSession(SESSION);
  telemetry.track("sx.feature_used", {
    feature: "chats_filter_owner",
    value: "unlisted",
  });
  await telemetry.flush();
  expect(sent()).toEqual([
    expect.objectContaining({
      payload: { feature: "chats_filter_owner", value: "unlisted" },
    }),
  ]);
});

it("splits a rejected batch and saves good events from both halves", async () => {
  const requests: string[][] = [];
  const stored: string[] = [];
  const telemetry = new TelemetryClient(
    {
      fetch: async (url, init) => {
        if (String(url).endsWith("/taxonomy"))
          return Response.json({ events: [{ event_name: "sx.feature_used" }] });
        const features = (
          JSON.parse(String(init?.body)).events as {
            payload: { feature: string };
          }[]
        ).map((event) => event.payload.feature);
        requests.push(features);
        if (features.includes("bad"))
          return new Response(null, { status: 422 });
        stored.push(...features);
        return new Response(null, { status: 202 });
      },
      now: () => new Date(),
      id: () => crypto.randomUUID(),
    },
    true,
  );
  telemetry.setSession(SESSION);
  for (const feature of ["one", "bad", "two", "three"])
    telemetry.track("sx.feature_used", { feature });
  await telemetry.flush();
  expect(requests).toEqual([
    ["one", "bad", "two", "three"],
    ["one", "bad"],
    ["one"],
    ["bad"],
    ["two", "three"],
  ]);
  expect(stored).toEqual(["one", "two", "three"]);
  expect(telemetry.active()).toBe(true);
});

it.each(["Android", "iPhone"])(
  "keeps web analytics and replay off in the %s company app",
  async (platform) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      platform + " SalesXrayApp/2 SalesXrayCompany/1",
    );
    replay = "sample123";
    const c = client();
    const listener = vi.fn();
    const setItem = vi.fn();
    noteSignIn("google", { setItem });
    c.whenReplay(listener);
    c.setSession(SESSION);
    c.track("sx.clip_played", { kind: "preview" });
    await vi.runAllTimersAsync();
    await c.flush(true);
    expect(c.active()).toBe(false);
    expect(await c.collecting()).toBe(false);
    expect(await c.sessionReplay()).toBeNull();
    expect(listener).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  },
);
