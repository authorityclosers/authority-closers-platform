import { CALLS_PAGE_NAME } from "./calls-page-name";
import { act, Fragment, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
const { navigateToAccount, replaceToLogin } = vi.hoisted(() => ({
  navigateToAccount: vi.fn(),
  replaceToLogin: vi.fn(),
}));
const place = vi.hoisted(() => ({ path: "/" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: navigateToAccount,
    replace: replaceToLogin,
    prefetch: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => place.path,
}));
import Page from "./page";
import { AppSession } from "./app-session";
import {
  AcquisitionStudio,
  analysisMinutesOut,
  minutesBlockedReason,
  minutesOutNotice,
  minutesLimitError,
  ADD_MINUTES_HREF,
  remainingAllowanceLabel,
} from "./acquisition-studio";
import { AcquisitionError } from "./acquisition-client";
import { keepData, keptNow } from "./shell/kept-data";
import { IN_APP_ATTRIBUTE } from "./in-app";
import { NoticeCenter } from "./notice-center";
import {
  UploadSessionProvider,
  UploadSessionStore,
} from "./hooks/upload-session";
import { UploadIndicator } from "./shell/upload-indicator";
import { PendingAnalysisProvider } from "./pending-analysis";
import {
  WorkspaceAccessContext,
  WorkspaceAccessProvider,
  type WorkspaceAccessValue,
} from "./workspace-access";
import { STATUS_READ_TIMEOUT_MS } from "./observe-submission";
import * as sourcePlaybackContext from "./source-playback-context";
import * as processingReviewPort from "./processing-review-port";
import { formatClock, spokenClipRange } from "./lightbox/time";
import {
  allowance,
  entry,
  envelope,
  plan,
  policy,
  progress,
  submissionId,
  recordingId,
  transcript,
} from "../tests/acquisition-fixture";
import { StandInXhr } from "../tests/stand-in-xhr";
import { OPEN_ADD_EVENT } from "./shell/shell-store";

const secondSubmissionId = "22222222-2222-4222-8222-222222222222";
const secondReportSummary =
  "The second saved call has its own verified report.";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
// The measured waveform has its own tests (analysis-wave.test.tsx); here it
// stays out of the fetch sequence the plan polls use.
vi.mock("./analysis-wave", async (original) => ({
  ...(await original<typeof import("./analysis-wave")>()),
  useMeasuredWave: () => null,
}));
vi.mock("./upload-check", () => ({
  UploadCheck: ({ onToken }: { onToken: (token: string) => void }) => (
    <button onClick={() => onToken("synthetic-one-use-challenge")}>
      Complete upload check
    </button>
  ),
}));
let root: Root, container: HTMLDivElement;
let calls: Array<{ path: string; init: RequestInit }>;
let existing: boolean,
  workspaceUnauthorized: boolean,
  accepted: boolean,
  claimed: boolean,
  failedUpload: boolean,
  sessionUnauthorized: boolean,
  savedSubmissionUnauthorized: boolean,
  processingMode: "running" | "held" | null,
  lookupUnavailable: boolean,
  deletionDenied: boolean;
let reportBody: unknown;
let activeReportSubmissionId: string;
let entryBody: unknown;
let libraryBody: unknown;
let quoteBody: unknown;
let savedPlanBody: unknown;
let progressOverride: unknown;
let planFailure: { status: number; body: unknown } | null;
let planFailureOnce: boolean;
let quoteFailure: { status: number; body: unknown } | null;
let analysisPaused: boolean;
let savedLookupDelayed: boolean;
let savedLookupUnavailable: boolean;
// A report being made again: its reads answer 404 until it's written.
let reportGone: boolean;
let sourcePutAttempted: boolean;
let lostSourceUpload: { id: string; sha: string } | null;
let resolveDeferredSourcePut: ((value: Response) => void) | null;
let deferSourcePut: boolean;
let sourcePutLosesResponse: boolean;
let sourceUploadIntent: boolean;
let generatedId: string;
let earlierReportSubmissionId: string | null;
const response = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
const authenticatedWorkspaceAccess: WorkspaceAccessValue = {
  status: "ready",
  authenticated: true,
  context: {
    personId: "person-1",
    sessionId: "session-1",
    tenantId: "tenant-1",
  },
  retry: () => {},
};
const flush = async () => {
  await act(async () => {
    for (let n = 0; n < 15; n++) await Promise.resolve();
  });
};
function button(text: string) {
  const found = [...container.querySelectorAll("button")].find((element) =>
    element.textContent?.includes(text),
  );
  expect(found, text).toBeDefined();
  return found!;
}
async function click(text: string) {
  await act(async () => button(text).click());
  await flush();
}
/** Opens the picker with this id and chooses the row with this key. */
/** Taps one choice in a row of choices (the report's language). */
async function pick(id: string, key: string) {
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(`#${id} button[data-key="${key}"]`)!
      .click(),
  );
  await flush();
}
async function clickReportSection(text: string) {
  const found = container.querySelector<HTMLAnchorElement>(
    `[aria-label="Explore your sales report"] a[aria-label="${text}"]`,
  );
  expect(found, text).toBeDefined();
  await act(async () => found!.click());
  await flush();
}
let claimEnabled = true;
async function mount() {
  const calls = new URLSearchParams(window.location.search).getAll("call");
  const page = await Page({
    searchParams: Promise.resolve({
      call: calls.length > 1 ? calls : calls[0],
    }),
  });
  await act(async () => root.render(page));
  await flush();
}
async function mountWithUploadSession() {
  const calls = new URLSearchParams(window.location.search).getAll("call");
  const page = await Page({
    searchParams: Promise.resolve({
      call: calls.length > 1 ? calls : calls[0],
    }),
  });
  await act(async () =>
    root.render(
      <UploadSessionProvider>
        <UploadIndicator />
        {page}
      </UploadSessionProvider>,
    ),
  );
  await flush();
}
async function navigateToSavedCallWithUploadSession(callId: string) {
  const page = await Page({
    searchParams: Promise.resolve({ call: callId }),
  });
  await act(async () =>
    root.render(
      <UploadSessionProvider>
        <UploadIndicator />
        {page}
      </UploadSessionProvider>,
    ),
  );
  await flush();
}
async function navigateToCall(callId: string) {
  window.history.replaceState(null, "", `/?call=${callId}`);
  const page = await Page({
    searchParams: Promise.resolve({ call: callId }),
  });
  await act(async () => root.render(page));
  await flush();
}
/** Soft navigation to the New analysis link: same mounted tree, new props. */
async function navigateToNewCall() {
  window.history.replaceState(null, "", "/?new=1");
  const page = await Page({ searchParams: Promise.resolve({ new: "1" }) });
  await act(async () => root.render(page));
  await flush();
}
async function mountWithAccountAccess() {
  const calls = new URLSearchParams(window.location.search).getAll("call");
  const page = await Page({
    searchParams: Promise.resolve({
      call: calls.length > 1 ? calls : calls[0],
    }),
  });
  await act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider value={authenticatedWorkspaceAccess}>
        {page}
      </WorkspaceAccessContext.Provider>,
    ),
  );
  await flush();
}
async function mountWithObservedUploadAccess() {
  const calls = new URLSearchParams(window.location.search).getAll("call");
  const page = await Page({
    searchParams: Promise.resolve({
      call: calls.length > 1 ? calls : calls[0],
    }),
  });
  await act(async () =>
    root.render(
      <UploadSessionProvider>
        <WorkspaceAccessProvider value={authenticatedWorkspaceAccess}>
          {page}
        </WorkspaceAccessProvider>
        <UploadIndicator />
      </UploadSessionProvider>,
    ),
  );
  await flush();
}
async function mountWithAppSession() {
  const calls = new URLSearchParams(window.location.search).getAll("call");
  const page = await Page({
    searchParams: Promise.resolve({
      call: calls.length > 1 ? calls : calls[0],
    }),
  });
  await act(async () =>
    root.render(
      <UploadSessionProvider>
        <AppSession>{page}</AppSession>
      </UploadSessionProvider>,
    ),
  );
  await flush();
}
async function select() {
  sourcePutAttempted = false;
  lostSourceUpload = null;
  const input =
    container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new File(["synthetic"], "Sales call.wav", { type: "audio/wav" });
  Object.defineProperty(file, "arrayBuffer", {
    value: async () => new ArrayBuffer(10),
  });
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () =>
    input.dispatchEvent(new Event("change", { bubbles: true })),
  );
  await flush();
}
async function consent() {
  sourceUploadIntent = true;
  await act(async () =>
    container
      .querySelector<HTMLInputElement>('input[type="checkbox"]')!
      .click(),
  );
  await flush();
}

const quotes = () =>
  calls.filter(
    ({ path, init }) =>
      path.endsWith(`/submissions/${submissionId}/plan/quote`) &&
      init.method === "POST",
  );
const accepts = () =>
  calls.filter(
    ({ path, init }) =>
      path.endsWith(`/submissions/${submissionId}/plan`) &&
      init.method === "POST",
  );
async function settleAll() {
  for (let n = 0; n < 6; n++) await flush();
}
async function analyseThenOpenAnotherCall() {
  deferSourcePut = true;
  await mountWithUploadSession();
  await select();
  await consent();
  await click("Complete upload check");
  await click("Analyse my call");
  await navigateToSavedCallWithUploadSession(secondSubmissionId);
}
async function saveDeferredSource() {
  resolveDeferredSourcePut?.(
    response(
      {
        ...progress,
        duration_ms: 5000,
        allowance,
        earlier_report_submission_id: earlierReportSubmissionId,
      },
      202,
    ),
  );
  await settleAll();
}

/** Reduced motion: the report shows at once, without the reveal's beat. */
function stubMotion(reduce: boolean) {
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: reduce && query.includes("prefers-reduced-motion"),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
      }) as unknown as MediaQueryList,
  );
}

beforeEach(() => {
  navigateToAccount.mockReset();
  replaceToLogin.mockReset();
  vi.useFakeTimers();
  stubMotion(true);
  calls = [];
  existing = false;
  workspaceUnauthorized = false;
  place.path = "/";
  accepted = false;
  claimEnabled = true;
  claimed = false;
  failedUpload = false;
  sessionUnauthorized = false;
  savedSubmissionUnauthorized = false;
  processingMode = null;
  lookupUnavailable = false;
  deletionDenied = false;
  reportBody = envelope;
  activeReportSubmissionId = submissionId;
  entryBody = entry;
  libraryBody = { submissions: [], next_cursor: null };
  quoteBody = plan;
  savedPlanBody = null;
  progressOverride = undefined;
  planFailure = null;
  planFailureOnce = false;
  quoteFailure = null;
  analysisPaused = false;
  savedLookupDelayed = false;
  savedLookupUnavailable = false;
  reportGone = false;
  sourcePutAttempted = false;
  lostSourceUpload = null;
  resolveDeferredSourcePut = null;
  deferSourcePut = false;
  sourcePutLosesResponse = false;
  sourceUploadIntent = false;
  generatedId = submissionId;
  earlierReportSubmissionId = null;
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:synthetic-only");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.stubGlobal("crypto", {
    randomUUID: () => generatedId,
    subtle: { digest: async () => new Uint8Array(32).buffer },
  });
  // The file goes by XMLHttpRequest (it says how much has gone): here it asks
  // the same stand-in server as every fetch below.
  vi.stubGlobal("XMLHttpRequest", StandInXhr);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit = {}) => {
      calls.push({ path, init });
      if (savedLookupDelayed && path.endsWith(`/submissions/${submissionId}`)) {
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        });
      }
      if (
        savedLookupUnavailable &&
        path.endsWith(`/submissions/${submissionId}`)
      )
        return response({}, 503);
      if (path === "/v1/me/workspaces" && workspaceUnauthorized)
        return response({}, 401);
      if (path === "/v1/me/workspaces")
        return response({
          person_id: "person-1",
          session_id: "session-1",
          selected_tenant_id: "tenant-1",
          workspaces: [{ tenant_id: "tenant-1", name: "Synthetic Academy" }],
        });
      if (path === "/v1/me/sales-xray-workspaces")
        return response({
          selected_tenant_id: "tenant-1",
          workspaces: [
            {
              tenant_id: "tenant-1",
              kind: "personal",
              name: "Personal",
              role: null,
              sales_xray_enabled: true,
            },
          ],
        });
      if (path === "/v1/me/sales-xray-profile/write-eligibility")
        return new Response(null, { status: 204 });
      if (path === "/v1/auth/email-code/config?surface=sales_xray")
        return response({}, 503);
      if (path.endsWith("/entry")) return response(entryBody);
      if (path === "/v1/conversation/workspace")
        return response({
          authenticated: false,
          intake_enabled: false,
          sign_in_url: "/login",
          message: "Sign in to open your account-only studio.",
        });
      if (path.endsWith("/availability"))
        return response({ paused: analysisPaused });
      if (path.endsWith("/submissions")) return response(libraryBody);
      if (path.endsWith("/upload-policy")) return response(policy);
      if (path.endsWith("/session")) {
        if (init.method === "POST") {
          existing = true;
          return response({ state: "guest", allowance }, 201);
        }
        if (sessionUnauthorized) return response({}, 401);
        return existing
          ? response({
              state: claimed ? "claim_required" : "guest",
              allowance,
              claim_available: claimed,
              claim_enabled: claimEnabled,
            })
          : response({}, 401);
      }
      if (path.endsWith("/source") && init.method === "PUT") {
        sourcePutAttempted = true;
        if (deferSourcePut)
          return new Promise<Response>((resolve) => {
            resolveDeferredSourcePut = resolve;
          });
        if (sourcePutLosesResponse) {
          sourcePutLosesResponse = false;
          // The server accepted this source, but the client lost its response.
          lostSourceUpload = { id: generatedId, sha: "0".repeat(64) };
          return Promise.reject(new TypeError("Failed to fetch"));
        }
        if (failedUpload) return response({}, 503);
        return response(
          {
            ...progress,
            submission_id: generatedId,
            recording_id: recordingId,
            source_sha256: "0".repeat(64),
            earlier_report_submission_id: earlierReportSubmissionId,
            duration_ms: 5000,
            allowance: {
              ...allowance,
              committed_seconds: 5,
              available_seconds: 5995,
            },
          },
          202,
        );
      }
      if (path.endsWith("/plan/quote"))
        return quoteFailure
          ? response(quoteFailure.body, quoteFailure.status)
          : response(quoteBody, 201);
      if (path.endsWith("/plan")) {
        if (init.method !== "POST")
          return savedPlanBody ? response(savedPlanBody) : response({}, 404);
        if (planFailure) {
          const failure = planFailure;
          if (planFailureOnce) {
            planFailure = null;
            planFailureOnce = false;
          }
          return response(failure.body, failure.status);
        }
        accepted = true;
        return response(
          { ...plan, accepted: true, state: "active", current_stage: "C2" },
          202,
        );
      }
      if (
        reportGone &&
        (path.endsWith("/report") || path.endsWith("/transcript"))
      )
        return response({ detail: "Your sales report is not ready yet." }, 404);
      if (path.endsWith("/report"))
        return response(
          activeReportSubmissionId === secondSubmissionId
            ? {
                ...envelope,
                submission_id: secondSubmissionId,
                report: {
                  ...envelope.report,
                  content: {
                    ...envelope.report.content,
                    summary: secondReportSummary,
                  },
                },
              }
            : reportBody,
        );
      if (path.endsWith("/transcript")) return response(transcript);
      if (path.endsWith("/claim")) {
        claimed = false;
        return response({ state: "claimed", allowance });
      }
      if (
        lostSourceUpload &&
        path.endsWith(`/submissions/${lostSourceUpload.id}`) &&
        init.method !== "DELETE"
      )
        return response({
          ...progress,
          submission_id: lostSourceUpload.id,
          source_sha256: lostSourceUpload.sha,
          duration_ms: 5000,
        });
      if (
        sourceUploadIntent &&
        !sourcePutAttempted &&
        /\/submissions\/[0-9a-f-]{36}$/.test(String(path)) &&
        init.method !== "DELETE"
      )
        return response({}, 404);
      if (
        path.endsWith(`/submissions/${submissionId}`) &&
        init.method !== "DELETE" &&
        progressOverride
      )
        return response(progressOverride);
      if (
        path.endsWith(`/submissions/${submissionId}`) &&
        init.method !== "DELETE" &&
        savedSubmissionUnauthorized
      )
        return response({}, 401);
      if (path.endsWith(`/submissions/${submissionId}`)) {
        activeReportSubmissionId = submissionId;
        return init.method === "DELETE"
          ? deletionDenied
            ? response({}, 404)
            : response({ id: recordingId, state: "deleting" }, 202)
          : lookupUnavailable
            ? response({}, 404)
            : response(
                processingMode === "held"
                  ? {
                      ...progress,
                      state: "held",
                      local_state: "failed",
                      has_report: false,
                      current_stage: "C4",
                      failure_code: "stage_uncertain",
                      stages: [
                        { stage: "C2", state: "completed" },
                        { stage: "C4", state: "completed" },
                        { stage: "C4", state: "uncertain" },
                      ],
                    }
                  : processingMode === "running"
                    ? {
                        ...progress,
                        state: "active",
                        local_state: "completed",
                        automatic_progression: true,
                        has_report: false,
                        stages: [
                          { stage: "C2", state: "running" },
                          { stage: "C4", state: "queued" },
                        ],
                      }
                    : {
                        ...progress,
                        has_report: accepted,
                        state: accepted ? "report_ready" : "ready",
                      },
              );
      }
      if (path.endsWith(`/submissions/${secondSubmissionId}`)) {
        activeReportSubmissionId = secondSubmissionId;
        return response({
          ...progress,
          submission_id: secondSubmissionId,
          has_report: true,
          state: "report_ready",
        });
      }
      throw new Error("Unexpected test request");
    }),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  // A test that ran as the phone app leaves the app's mark on the page.
  document.documentElement.removeAttribute(IN_APP_ATTRIBUTE);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});
// What + opens comes on its own: it is here before the page around it closes.
afterAll(() => vi.dynamicImportSettled());

it("keeps the new account home clear of empty recent-call panels", async () => {
  await mountWithAccountAccess();
  expect(
    container.querySelector(
      '[aria-label="Sales XRay navigation"] [aria-current="page"]',
    )?.textContent,
    // A computer's sidebar says the job (IA-fix R11, 11 Dec 2026).
  ).toBe("Upload calls");
  expect(container.querySelector(".calls-library-preview")).toBeNull();
  expect(container.textContent).not.toContain("No saved calls yet");
  expect(container.textContent).not.toContain("No recent activity");
  expect(
    calls.filter(({ path }) => path.endsWith("/submissions")),
  ).toHaveLength(1);
});

it("keeps account-only sign-in without acquisition history while entry is disabled", async () => {
  entryBody = { ...entry, enabled: false };
  await mount();
  expect(container.querySelector(".calls-library-preview")).toBeNull();
  expect(
    calls.filter(({ path }) => path.endsWith("/submissions")),
  ).toHaveLength(0);
  expect(
    container.querySelector('.studio-availability a[href="/login"]')
      ?.textContent,
  ).toContain("Sign in with AC");
  expect(container.querySelector('input[type="file"]')).not.toBeNull();
});

it("shows real account recent calls on home and opens the selected saved report", async () => {
  libraryBody = {
    submissions: [
      {
        submission_id: secondSubmissionId,
        created_at: "2026-09-25T08:30:00Z",
        duration_seconds: 61,
        state: "completed",
        has_report: true,
      },
    ],
    next_cursor: null,
  };
  await mountWithAccountAccess();
  const preview = container.querySelector(".calls-library-preview");
  expect(preview?.textContent).toContain("Recent calls");
  expect(preview?.textContent).toContain("Report ready");
  // The Dashboard's rows: the length the server measured, as a clock.
  expect(preview?.textContent).toContain("1:01");
  expect(preview?.textContent).not.toMatch(/About|Estimated|PRIVATE/);
  expect(
    preview?.querySelector('a[href="/analysis/calls"]')?.textContent,
  ).toContain("View all calls");
  expect(container.querySelectorAll("main")).toHaveLength(1);
  await act(async () =>
    preview
      ?.querySelector<HTMLAnchorElement>(
        `a[href="/analysis/calls/${secondSubmissionId}/story"]`,
      )
      ?.click(),
  );
  expect(navigateToAccount).toHaveBeenCalledWith(
    `/analysis/calls/${secondSubmissionId}/story`,
  );
  expect(localStorage.getItem("ac.xray.submission.v1")).toBe(
    secondSubmissionId,
  );
  expect(calls.some(({ init }) => init.method === "POST")).toBe(false);
});

it("is the one sign-in page for someone signed out: no file box, no upload, no app frame", async () => {
  workspaceUnauthorized = true;
  await mountWithAppSession();
  await act(async () =>
    vi.waitFor(() =>
      expect(container.textContent).toContain("Sign in or create your account"),
    ),
  );
  expect(container.querySelector('input[type="file"]')).toBeNull();
  expect(container.querySelectorAll("main")).toHaveLength(1);
  expect(container.querySelector('nav[aria-label="Main"]')).toBeNull();
  expect(calls.some(({ init }) => init.method !== "GET")).toBe(false);
});

it("opens account access on guest file selection and keeps Analyze gated without a guest upload", async () => {
  workspaceUnauthorized = true;
  place.path = "/analysis/new";
  await mountWithAppSession();
  await select();
  await act(async () =>
    vi.waitFor(() => expect(container.textContent).toContain("Sales call.wav")),
  );
  expect(button("Back to your call")).toBeTruthy();
  expect(
    calls.some(
      ({ path, init }) => path.endsWith("/source") && init.method === "PUT",
    ),
  ).toBe(false);
  expect(
    calls.some(
      ({ path, init }) => path.endsWith("/session") && init.method === "POST",
    ),
  ).toBe(false);

  await click("Back to your call");
  await flush();
  expect(container.textContent).toContain("Sales call.wav");
  expect(container.textContent).not.toContain("Complete upload check");
  await consent();
  expect(button("Analyse my call").disabled).toBe(false);
  await click("Analyse my call");
  expect(button("Back to your call")).toBeTruthy();
  expect(
    calls.some(
      ({ path, init }) => path.endsWith("/source") && init.method === "PUT",
    ),
  ).toBe(false);
  expect(
    calls.some(
      ({ path, init }) => path.endsWith("/session") && init.method === "POST",
    ),
  ).toBe(false);
});

it("keeps a fresh standalone call focused on upload without empty dashboards or sample rails", async () => {
  await mount();
  expect(container.textContent).toContain("Add a call to review");
  // No redundant "01 · Your call" step header before any call exists, and the
  // allowance is the verified session value.
  expect(
    container.querySelector('[aria-label="Current analysis step"]'),
  ).toBeNull();
  expect(container.textContent).not.toContain("Select a recording to begin");
  // No minutes on a user's screen, confirmed or not (simplify pass, 2 Nov 2026).
  expect(container.textContent).not.toMatch(
    /analysis time|trial allowance|\d+m \d\ds/,
  );
  expect(container.textContent).not.toMatch(/\d+%/);
  // One upload target with its real policy limits.
  expect(
    container.querySelectorAll('[aria-label="Add sales call audio files"]'),
  ).toHaveLength(1);
  // One keyboard stop for choosing a file, the visible Choose a file; the
  // pickers behind it are never Tab stops no one can see (the test robot,
  // a9e8d053, 1 Nov 2026).
  const pickers = [
    ...container.querySelectorAll<HTMLInputElement>('input[type="file"]'),
  ];
  expect(pickers.length).toBeGreaterThan(0);
  for (const picker of pickers) {
    expect(picker.tabIndex).toBe(-1);
    expect(picker.getAttribute("aria-hidden")).toBe("true");
  }
  expect(
    [...container.querySelectorAll("button")].filter(
      (item) => item.textContent?.trim() === "Choose a file",
    ),
  ).toHaveLength(1);
  expect(
    container.querySelector('[aria-label="Supported audio file limits"]')
      ?.textContent,
  ).toMatch(/up to \d+ MB/i);
  expect(container.querySelector('a[href="/analysis/calls"]')).not.toBeNull();
  for (const text of [
    "No saved calls yet",
    "No recent activity",
    "Sample insight",
    "Upload your first call",
    "Invite your team",
  ]) {
    expect(container.textContent).not.toContain(text);
  }
  expect(
    container.querySelector('[aria-label="Getting started and help"]'),
  ).toBeNull();

  await select();
  expect(container.textContent).toContain("Sales call.wav");
  expect(
    container.querySelector('[aria-label="Getting started and help"]'),
  ).toBeNull();
  expect(button("Analyse my call").disabled).toBe(true);
  expect(calls.filter(({ init }) => init.method === "PUT")).toHaveLength(0);
});

it("gives New analysis its notice dock at the top of the studio's own scroller", async () => {
  // The test robot, a9e8d053 (1 Nov 2026): on a phone the corner cards lifted
  // the first-call guide over Choose a file. The page fits the phone and the
  // studio scrolls itself, so the dock sits inside that scroller, never above
  // it, and the room kept for the guide stays below the scroller.
  await act(async () =>
    root.render(<AcquisitionStudio requestedCallId={null} noticeDock />),
  );
  await flush();
  const main = container.querySelector(".studio-main");
  expect(main?.firstElementChild?.hasAttribute("data-notice-dock")).toBe(true);
  // Other studios (the start page, a saved report) keep the corner.
  await mount();
  expect(container.querySelector("[data-notice-dock]")).toBeNull();
});

it("keeps one source upload alive across client navigation and shows the confirmed result", async () => {
  deferSourcePut = true;
  await mountWithUploadSession();
  await select();
  await consent();
  await click("Complete upload check");
  await click("Analyse my call");
  await flush();

  expect(
    calls.filter(
      ({ path, init }) => path.endsWith("/source") && init.method === "PUT",
    ),
  ).toHaveLength(1);
  expect(resolveDeferredSourcePut).toBeTypeOf("function");

  await navigateToSavedCallWithUploadSession(secondSubmissionId);
  expect(
    container.querySelector('[data-upload-indicator="uploading"]'),
  ).not.toBeNull();
  expect(container.textContent).toContain("Sending your call");
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).not.toBeNull();
  expect(container.textContent).toContain(secondReportSummary);
  expect(
    container.querySelector('[aria-label="Dismiss upload status"]'),
  ).toBeNull();

  resolveDeferredSourcePut?.(
    response(
      {
        ...progress,
        duration_ms: 5000,
        allowance: {
          ...allowance,
          committed_seconds: 5,
          available_seconds: 5995,
        },
      },
      202,
    ),
  );
  await flush();

  await settleAll();
  // The root store, not the unmounted intake, owns the start this click
  // authorized: one quote and one acceptance for the saved call.
  expect(
    container.querySelector(
      '[data-upload-indicator="saved"][data-analysis-start="accepted"]',
    ),
  ).not.toBeNull();
  expect(container.textContent).toContain("Your call report is on its way");
  expect(quotes()).toHaveLength(1);
  expect(accepts()).toHaveLength(1);
  expect(
    container.querySelector(
      'a[href="/analysis/calls/' + submissionId + '/story"]',
    ),
  ).not.toBeNull();
  expect(container.textContent).toContain(secondReportSummary);
  expect(localStorage.getItem("ac.xray.submission.v1")).toBe(submissionId);
  expect(
    container.querySelector('[aria-label="Dismiss upload status"]'),
  ).not.toBeNull();
  expect(
    calls.filter(
      ({ path, init }) => path.endsWith("/source") && init.method === "PUT",
    ),
  ).toHaveLength(1);
});

it("tells the screen how much of the file has gone while it is sent, and nothing once it is saved", async () => {
  deferSourcePut = true;
  const runs = vi.spyOn(UploadSessionStore.prototype, "run");
  await mountWithUploadSession();
  await select();
  await consent();
  await click("Complete upload check");
  await click("Analyse my call");
  const store = runs.mock.contexts[0] as UploadSessionStore;
  runs.mockRestore();
  expect(store.getSnapshot()).toMatchObject({ phase: "uploading" });
  expect(store.getArrived()).toBeNull();
  await act(async () => StandInXhr.last!.tell(1, 4));
  expect(store.getArrived()).toBe(0.25);
  await saveDeferredSource();
  await settleAll();
  expect(store.getArrived()).toBeNull();
});

it.each(["analyse", "view", "escape"] as const)(
  "handles the earlier-report %s choice",
  async (choice) => {
    earlierReportSubmissionId = secondSubmissionId;
    sourceUploadIntent = true;
    await mountWithUploadSession();
    await select();
    await consent();
    await click("Complete upload check");
    await click("Analyse my call");
    const dialog = container.querySelector<HTMLDialogElement>("dialog[open]");
    expect(dialog).not.toBeNull();
    const link = dialog?.querySelector<HTMLAnchorElement>("a[href]");
    expect(link?.textContent).toBe("View earlier report");
    expect(link?.getAttribute("href")).toBe(
      `/analysis/calls/${secondSubmissionId}`,
    );
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    const title = dialog?.querySelector("h2");
    expect(title?.textContent).toBe("You've analysed this recording before.");
    expect(dialog?.getAttribute("aria-labelledby")).toBe(title?.id);
    expect(document.activeElement).toBe(link);
    expect(calls.some(({ path }) => path.endsWith("/plan/quote"))).toBe(false);

    if (choice === "view") {
      await act(async () => link?.click());
    } else if (choice === "escape") {
      await act(async () =>
        dialog?.dispatchEvent(new Event("cancel", { cancelable: true })),
      );
    } else {
      const analyse = button("Analyse again");
      analyse.focus();
      await act(async () =>
        dialog?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
        ),
      );
      expect(document.activeElement).toBe(link);
      await click("Analyse again");
    }
    await flush();
    expect(container.querySelector("dialog[open]")).toBeNull();
    expect(calls.some(({ path }) => path.endsWith("/plan/quote"))).toBe(
      choice === "analyse",
    );
    if (choice === "escape") {
      expect(accepts()).toHaveLength(0);
      await click("Start analysis");
      expect(accepts()).toHaveLength(1);
    }
  },
);

it.each(["during upload", "with dialog open"])(
  "settles an earlier-report choice on navigation %s and permits another upload",
  async (when) => {
    earlierReportSubmissionId = secondSubmissionId;
    deferSourcePut = when === "during upload";
    await mountWithUploadSession();
    await select();
    await consent();
    await click("Complete upload check");
    await click("Analyse my call");
    if (!deferSourcePut)
      expect(container.querySelector("dialog[open]")).not.toBeNull();

    // Keep the shell's store mounted while the route's studio unmounts.
    await act(async () =>
      root.render(
        <UploadSessionProvider>
          <UploadIndicator />
          <p>Another page</p>
        </UploadSessionProvider>,
      ),
    );
    if (deferSourcePut) await saveDeferredSource();
    await settleAll();
    expect(
      container.querySelector('[data-analysis-start="needs_action"]'),
    ).not.toBeNull();
    expect(container.textContent).toContain(
      "Your recording is saved. Analysis has not started.",
    );
    expect(quotes()).toHaveLength(0);
    expect(accepts()).toHaveLength(0);
    const leave = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(false);

    generatedId = secondSubmissionId;
    earlierReportSubmissionId = null;
    deferSourcePut = false;
    localStorage.clear();
    await mountWithUploadSession();
    await select();
    await consent();
    await click("Analyse my call");
    expect(
      calls.filter(
        ({ path, init }) => path.endsWith("/source") && init.method === "PUT",
      ),
    ).toHaveLength(2);
    expect(container.textContent).not.toContain(
      "Another recording is still uploading",
    );
  },
);

it("dismisses a pending earlier-report choice when the store aborts on sign-out", async () => {
  const runs = vi.spyOn(UploadSessionStore.prototype, "run");
  earlierReportSubmissionId = secondSubmissionId;
  await mountWithUploadSession();
  await select();
  await consent();
  await click("Complete upload check");
  await click("Analyse my call");
  expect(container.querySelector("dialog[open]")).not.toBeNull();
  const store = runs.mock.contexts[0] as UploadSessionStore;
  await act(async () => store.completeSignOut());
  await settleAll();
  expect(container.querySelector("dialog[open]")).toBeNull();
  expect(quotes()).toHaveLength(0);
  expect(accepts()).toHaveLength(0);
});

it("waits for native file checks after navigating away mid-upload, then starts once across remounts", async () => {
  await analyseThenOpenAnotherCall();
  progressOverride = { ...progress, local_state: "running" };
  await saveDeferredSource();

  expect(
    container.querySelector('[data-analysis-start="checking"]'),
  ).not.toBeNull();
  expect(container.textContent).toContain("Checking your recording");
  expect(quotes()).toHaveLength(0);
  expect(
    container.querySelector('[aria-label="Dismiss upload status"]'),
  ).toBeNull();

  // Opening the saved call remounts the studio. It mirrors the root-owned
  // start and must neither settle it nor quote on its own.
  await navigateToSavedCallWithUploadSession(submissionId);
  await settleAll();
  expect(quotes()).toHaveLength(0);
  progressOverride = undefined;
  await act(async () => {
    vi.advanceTimersByTime(3_000);
  });
  await settleAll();
  await navigateToSavedCallWithUploadSession(secondSubmissionId);
  await settleAll();

  expect(quotes()).toHaveLength(1);
  expect(accepts()).toHaveLength(1);
  expect(
    container.querySelector('[data-analysis-start="accepted"]'),
  ).not.toBeNull();
});

it("reconciles a lost root-owned acceptance with the owner plan and never posts it again", async () => {
  planFailure = { status: 503, body: {} };
  savedPlanBody = {
    ...plan,
    accepted: true,
    state: "active",
    current_stage: "C2",
  };
  await analyseThenOpenAnotherCall();
  await saveDeferredSource();

  expect(quotes()).toHaveLength(1);
  expect(accepts()).toHaveLength(1);
  expect(
    calls.some(
      ({ path, init }) =>
        path.endsWith(`/submissions/${submissionId}/plan`) && !init.method,
    ),
  ).toBe(true);
  expect(
    container.querySelector('[data-analysis-start="accepted"]'),
  ).not.toBeNull();
});

it("settles never-ready native checks to a visible action and keeps the saved call", async () => {
  await analyseThenOpenAnotherCall();
  progressOverride = { ...progress, local_state: "running" };
  await saveDeferredSource();
  for (let n = 0; n < 41; n++) {
    await act(async () => {
      vi.advanceTimersByTime(3_000);
    });
    await flush();
  }
  await settleAll();

  expect(
    container.querySelector('[data-analysis-start="needs_action"]'),
  ).not.toBeNull();
  expect(container.textContent).toContain("file checks are still running");
  expect(container.textContent).not.toContain("Not sure it arrived");
  expect(quotes()).toHaveLength(0);
  expect(accepts()).toHaveLength(0);
  expect(
    container.querySelector(
      'a[href="/analysis/calls/' + submissionId + '/story"]',
    ),
  ).not.toBeNull();
  expect(localStorage.getItem("ac.xray.submission.v1")).toBe(submissionId);
});

it("never recreates the Analyse authorization after a full reload", async () => {
  await analyseThenOpenAnotherCall();
  // A reload discards the document, including the root store and its File.
  await act(async () => root.unmount());
  root = createRoot(container);
  await navigateToSavedCallWithUploadSession(submissionId);
  await settleAll();
  await act(async () => {
    vi.advanceTimersByTime(6_000);
  });
  await settleAll();

  expect(quotes()).toHaveLength(0);
  expect(accepts()).toHaveLength(0);
  expect(container.querySelector("[data-analysis-start]")).toBeNull();
});

it("reconciles the locally hashed source after a lost PUT response without a second PUT", async () => {
  sourcePutLosesResponse = true;
  await mountWithObservedUploadAccess();
  await select();
  await consent();
  await click("Complete upload check");
  await click("Analyse my call");
  await settleAll();

  expect(
    calls.filter(
      ({ path, init }) => path.endsWith("/source") && init.method === "PUT",
    ),
  ).toHaveLength(1);
  const sourcePutIndex = calls.findIndex(
    ({ path, init }) => path.endsWith("/source") && init.method === "PUT",
  );
  const sourceReadIndices = calls.flatMap(({ path, init }, index) =>
    path.endsWith(`/submissions/${submissionId}`) && init.method !== "DELETE"
      ? [index]
      : [],
  );
  expect(sourceReadIndices.some((index) => index < sourcePutIndex)).toBe(true);
  expect(
    sourceReadIndices.some(
      (index) => index > sourcePutIndex && !calls[index]?.init.signal?.aborted,
    ),
  ).toBe(true);
  expect(localStorage.getItem("ac.xray.submission.v1")).toBe(submissionId);

  await navigateToSavedCallWithUploadSession(secondSubmissionId);
  expect(
    container.querySelector('[data-upload-indicator="saved"]'),
  ).not.toBeNull();
  expect(
    container.querySelector(
      'a[href="/analysis/calls/' + submissionId + '/story"]',
    ),
  ).not.toBeNull();
  expect(
    calls.filter(
      ({ path, init }) => path.endsWith("/source") && init.method === "PUT",
    ),
  ).toHaveLength(1);
});

it("holds 'Your report is ready' for a beat, then the report rises in where the panel was", async () => {
  stubMotion(false);
  await mountWithAccountAccess();
  await select();
  await consent();
  await click("Complete upload check");
  await click("Analyse my call");
  await flush();
  const panel = container.querySelector('[aria-label="Analysis progress"]');
  expect(panel?.querySelector("h2")?.textContent).toBe("Your report is ready");
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).toBeNull();
  await act(async () => {
    vi.advanceTimersByTime(1_100);
  });
  await flush();
  expect(
    container.querySelector('[aria-label="Analysis progress"]'),
  ).toBeNull();
  const report = container.querySelector('[aria-label="Sales call report"]');
  expect(report).not.toBeNull();
  expect(report?.hasAttribute("data-reveal")).toBe(true);
});

it("keeps one analysis panel, and its wave, from sending to the report's beat", async () => {
  // Owner, 19 Oct: an old waveform flashed as the screen changed. The panel
  // was drawn again when the upload finished and again when the result came.
  stubMotion(false);
  deferSourcePut = true;
  await mountWithAccountAccess();
  await select();
  await consent();
  await click("Complete upload check");
  await click("Analyse my call");
  const panel = container.querySelector('[aria-label="Analysis progress"]');
  expect(panel?.textContent).toContain("Sending your call");
  const wave = panel?.querySelector("[data-wave-phase], [class*='wave']");
  await saveDeferredSource();
  const after = container.querySelector('[aria-label="Analysis progress"]');
  expect(after).toBe(panel);
  expect(after?.textContent).not.toContain("Sending your call");
  if (wave) expect(after?.contains(wave)).toBe(true);
});

it("starts the privacy details open in the iPhone app, closed elsewhere", async () => {
  // App Review 5.1.2(i): the AI provider is named before the person agrees.
  const details = () =>
    container.querySelector<HTMLDetailsElement>(
      'details[data-sx-feature="analysis_studio_privacy_details"]',
    );
  const agent = vi.spyOn(navigator, "userAgent", "get");
  agent.mockReturnValue(
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 SalesXrayApp/0.3",
  );
  try {
    await mountWithAccountAccess();
    await select();
    expect(details()?.open).toBe(true);
    agent.mockReturnValue("Mozilla/5.0 (Linux; Android 15) SalesXrayApp/1.0");
    await mountWithAccountAccess();
    await select();
    expect(details()?.open).toBe(false);
  } finally {
    agent.mockRestore();
  }
});

it("uses one upload consent, auto-accepts the same call's quote, then shows the report", async () => {
  await mountWithAccountAccess();
  expect(
    container.querySelector('[aria-label="Sales XRay navigation"]'),
  ).not.toBeNull();
  expect(container.querySelector('a[href="/analysis/calls"]')).not.toBeNull();
  expect(container.querySelector('a[href="/account"]')?.textContent).toBe(
    "Account",
  );
  expect(container.querySelectorAll("main")).toHaveLength(1);
  const sidebarToggle = container.querySelector<HTMLButtonElement>(
    '[aria-label="Collapse sidebar navigation"]',
  );
  expect(sidebarToggle).not.toBeNull();
  await act(async () => sidebarToggle!.click());
  await flush();
  expect(
    container.querySelector('[aria-label="Expand sidebar navigation"]'),
  ).not.toBeNull();
  const expandToggle = container.querySelector<HTMLButtonElement>(
    '[aria-label="Expand sidebar navigation"]',
  );
  // One toggle in one place: the same button, named for what it does now.
  expect(expandToggle).toBe(sidebarToggle);
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        '[aria-label="Expand sidebar navigation"]',
      )!
      .click(),
  );
  await flush();
  await select();
  expect(
    container.querySelector('a[href="https://app.authorityclosers.com/terms"]'),
  ).not.toBeNull();
  expect(
    container.querySelector(
      'a[href="https://app.authorityclosers.com/privacy"]',
    ),
  ).not.toBeNull();
  expect(button("Analyse my call").disabled).toBe(true);
  await consent();
  expect(button("Analyse my call").disabled).toBe(true);
  await click("Complete upload check");
  await click("Analyse my call");
  expect(container.querySelector("dialog[open]")).toBeNull();
  expect(calls.filter((call) => call.init.method === "PUT")).toHaveLength(1);
  expect(
    calls.filter((call) => call.path.endsWith("/plan/quote")),
  ).toHaveLength(1);
  expect(
    calls.filter(
      (call) => call.path.endsWith("/plan") && call.init.method === "POST",
    ),
  ).toHaveLength(1);
  await flush();
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).not.toBeNull();
  expect(container.querySelectorAll("main")).toHaveLength(1);
  expect(container.querySelector(".studio-steps")?.textContent).toContain(
    "Report ready",
  );
  expect(
    container.querySelector('[aria-label="Current analysis step"] strong')
      ?.textContent,
  ).toBe("Report ready");
  expect(container.querySelector(".studio-report-summary")).toBeNull();
  expect(container.textContent).not.toContain("Remaining analysis time");
  expect(container.textContent).not.toContain("free audio minutes");
  expect(container.textContent).not.toContain(
    "AI draft · not yet reviewed by Dipak",
  );
  expect(container.querySelectorAll(".studio-report-metric")).toHaveLength(0);
  expect(container.textContent).toContain("Overview & Score");
  expect(container.textContent).toContain(
    "Draft coaching; not adjudicated by Dipak.",
  );
  expect(container.textContent).toContain(`Source: ${envelope.source_label}.`);
  // Header, disclosure and sections read on one light report surface.
  expect(
    container
      .querySelector('[aria-label="Sales call report"]')
      ?.getAttribute("data-lx-surface"),
  ).toBe("light");
  // Download and deletion stay reachable in the overflow, not the header row.
  const overflow = container.querySelector(
    '[role="group"][aria-label="Report actions"] details',
  );
  expect(
    overflow?.querySelector('summary[aria-label="More report actions"]'),
  ).not.toBeNull();
  expect(overflow?.textContent).toContain("Download report");
  expect(overflow?.textContent).toContain("Delete call");
  expect(container.textContent).not.toContain("Your call, clearly.");
  expect(container.textContent).not.toMatch(/\d\d:\d\d\.\d{3}/);
  expect(
    container.querySelector('[role="group"][aria-label="Report actions"]'),
  ).not.toBeNull();
  expect(container.querySelector(".studio-report")?.textContent).toContain(
    "Source:",
  );
  expect(container.querySelector(".studio-report")?.textContent).toContain(
    "Speaker labels",
  );
  expect(container.textContent).toContain("Sign in to save");
  expect(container.textContent).toContain("Download report");
  // A finished call opens on the six-part Report.
  expect(
    container.querySelector("[data-report-modes]")?.getAttribute("data-view"),
  ).toBe("story");
  expect(
    container.querySelectorAll('[aria-label="Explore your sales report"] a'),
  ).toHaveLength(3);
  expect(localStorage.getItem("ac.xray.submission.v1")).toBe(submissionId);
  for (const call of calls) {
    expect(call.init.credentials).toBe("same-origin");
    // The file's own request goes by XMLHttpRequest, which refuses a redirect
    // once it has answered (upload-transport.test.ts).
    if (call.init.method !== "PUT") expect(call.init.redirect).toBe("error");
  }
  await clickReportSection("Final Call Outcome");
  expect(
    container.querySelector('[data-xray-part="outcome"]')?.textContent,
  ).toContain("Next Steps");
  // Every original turn remains readable, including the legacy miss's quote.
  await click("Transcript");
  expect(
    document.querySelector('[aria-label="Transcript reader"]')?.textContent,
  ).toContain("कल timing discuss करूया.");
});

it.each([
  [
    403,
    { detail: "This recording's approved provider allowance is used." },
    "This analysis allowance has been used",
  ],
  [
    403,
    { detail: "private-provider-context" },
    "Analysis approval is unavailable",
  ],
  [
    401,
    { detail: "private-provider-context" },
    "guest session is no longer active",
  ],
])(
  "preserves the uploaded call after plan denial %s %# and offers the right recovery",
  async (status, body, expected) => {
    planFailure = { status, body };
    await mount();
    await select();
    await consent();
    await click("Complete upload check");
    await click("Analyse my call");
    await flush();
    const alert = container.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain(expected);
    expect(alert.textContent).not.toContain("private-provider-context");
    expect(alert.querySelector('a[href="/login"]') !== null).toBe(
      status === 401,
    );
    if (status === 403) expect(alert.textContent).not.toContain("Sign in");
    expect(container.textContent).not.toContain("Remaining analysis time");
    expect(localStorage.getItem("ac.xray.submission.v1")).toBe(submissionId);
    expect(container.querySelector("audio")?.getAttribute("src")).toContain(
      submissionId,
    );
    expect(
      container.querySelector('[aria-label="Sales call report"]'),
    ).toBeNull();
    const mutations = () =>
      calls.filter(({ init }) =>
        ["POST", "PUT", "DELETE"].includes(init.method ?? ""),
      );
    const before = mutations().length;
    await act(async () => vi.advanceTimersByTimeAsync(12000));
    await flush();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      expected,
    );
    await click("Check again");
    expect(mutations()).toHaveLength(before);
    expect(
      calls.filter(
        ({ path, init }) => path.endsWith("/plan") && init.method === "POST",
      ),
    ).toHaveLength(1);
    expect(calls.filter(({ init }) => init.method === "PUT")).toHaveLength(1);
    expect(localStorage.getItem("ac.xray.submission.v1")).toBe(submissionId);
  },
);

it("refreshes one stale plan into an explicit review without retrying acceptance", async () => {
  planFailure = {
    status: 403,
    body: { detail: "Approve the current displayed processing plan." },
  };
  planFailureOnce = true;
  await mount();
  await select();
  await consent();
  await click("Complete upload check");
  await click("Analyse my call");

  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).toContain("Ready to continue");
  expect(button("Continue analysis").disabled).toBe(false);
  expect(calls.filter(({ path }) => path.endsWith("/plan/quote"))).toHaveLength(
    2,
  );
  expect(
    calls.filter(
      ({ path, init }) => path.endsWith("/plan") && init.method === "POST",
    ),
  ).toHaveLength(1);
});

it("shows a clean visitor no trial minutes", async () => {
  await mount();
  expect(container.textContent).not.toContain("trial allowance");
  expect(container.textContent).not.toContain("unavailable until your session");
});

it("never shows a signed-in account the guest trial cap while its balance loads", async () => {
  await mountWithAccountAccess();
  expect(container.textContent).not.toContain("trial allowance");
  expect(container.textContent).not.toContain("Remaining analysis time");
});

// The box is a per-call attestation (26 Oct 2026): it never comes back
// ticked, even for the same workspace and the same terms.
it("asks for the tick again on the next upload in the same workspace", async () => {
  await mountWithAccountAccess();
  await select();
  await consent();
  const box = () =>
    container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(box().checked).toBe(true);
  await act(async () => root.unmount());
  root = createRoot(container);
  await mountWithAccountAccess();
  await select();
  expect(box().checked).toBe(false);
  expect(button("Analyse my call").disabled).toBe(true);
});

it("clears consent when the selected file changes", async () => {
  await mount();
  await select();
  await consent();

  const input =
    container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const changed = new File(["different synthetic call"], "Second call.m4a", {
    type: "audio/mp4",
  });
  Object.defineProperty(changed, "arrayBuffer", {
    value: async () => new ArrayBuffer(12),
  });
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [changed],
  });
  await act(async () =>
    input.dispatchEvent(new Event("change", { bubbles: true })),
  );
  await flush();

  expect(button("Analyse my call").disabled).toBe(true);
  expect(calls.filter(({ init }) => init.method === "PUT")).toHaveLength(0);
  expect(
    calls.filter(
      ({ path, init }) => path.endsWith("/plan") && init.method === "POST",
    ),
  ).toHaveLength(0);
});

it("rejects an audio file above the provider limit before creating a session", async () => {
  await mount();
  const input =
    container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const oversized = new File(["synthetic"], "Oversized call.wav", {
    type: "audio/wav",
  });
  Object.defineProperty(oversized, "size", {
    configurable: true,
    value: 32 * 1024 ** 2 + 1,
  });
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [oversized],
  });
  await act(async () =>
    input.dispatchEvent(new Event("change", { bubbles: true })),
  );
  await flush();

  // It says the file is too big, and by how much (bug report 201).
  expect(container.textContent).toContain(
    "This file is too big: 33.6 MB. The most is 33.5 MB.",
  );
  expect(
    calls.some(
      (call) => call.path.endsWith("/session") && call.init.method === "POST",
    ),
  ).toBe(false);
});

it("does not treat the advertised trial allowance as confirmed for a saved selector after 401", async () => {
  sessionUnauthorized = true;
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  expect(container.textContent).not.toContain("Remaining analysis time");
  expect(container.textContent).not.toContain("Up to 100m trial allowance");
});

it("keeps a saved selector opaque when its creating session is unavailable", async () => {
  savedSubmissionUnauthorized = true;
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();

  expect(container.textContent).toContain(
    "That saved call belongs to another browser session",
  );
  expect(replaceToLogin).not.toHaveBeenCalled();
  expect(calls.some((call) => call.path.endsWith("/report"))).toBe(false);
  expect(calls.some((call) => call.path.endsWith("/transcript"))).toBe(false);
  expect(
    calls.some(
      (call) => call.path.endsWith("/source") && call.init.method === "GET",
    ),
  ).toBe(false);
  expect(localStorage.getItem("ac.xray.submission.v1")).toBe(submissionId);
  expect(calls.some(({ init }) => init.method === "DELETE")).toBe(false);
});

it("opens a normally saved call when its session remains valid", async () => {
  existing = true;
  accepted = true;
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();

  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).not.toBeNull();
  expect(calls.some((call) => call.path.endsWith("/report"))).toBe(true);
  expect(container.textContent).not.toContain("Start a new call");
});

it("re-reads a scored report until its Brain 4.0 read (the 18 skills) is in, then stops", async () => {
  existing = true;
  accepted = true;
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  const content = envelope.report.content as Record<string, unknown>;
  const scored = {
    version: "report-structure/1",
    review_status: "ai_draft_not_dipak_reviewed",
  };
  const withStructure = (structure: Record<string, unknown>) => ({
    ...envelope,
    report: { ...envelope.report, content: { ...content, structure } },
  });
  const reads = () =>
    calls.filter((call) => call.path.endsWith("/report")).length;
  const wait = async (ms: number) => {
    await act(async () => {
      vi.advanceTimersByTime(ms);
    });
    await flush();
  };
  reportBody = withStructure(scored);
  await mount();
  const opened = reads();
  // Scores in, the 18-skill read not yet: one quiet re-read every 20 s.
  await wait(20_000);
  expect(reads()).toBe(opened + 1);
  reportBody = withStructure({
    ...scored,
    brain4: { status: "beta", version: "brain4-review/1", dimensions: [] },
  });
  await wait(20_000);
  expect(reads()).toBe(opened + 2);
  // The read is in: no more re-reads.
  await wait(120_000);
  expect(reads()).toBe(opened + 2);
});

it("keeps a deep-linked call neutral until its owner read returns, then opens its report", async () => {
  existing = true;
  accepted = true;
  window.history.replaceState(null, "", `/?call=${submissionId}`);
  let releaseSavedRead!: () => void;
  const savedReadGate = new Promise<void>((resolve) => {
    releaseSavedRead = resolve;
  });
  const originalFetch = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (...args) => {
    const [path, init] = args;
    if (
      String(path).endsWith(`/submissions/${submissionId}`) &&
      init?.method !== "DELETE"
    )
      await savedReadGate;
    return originalFetch(...args);
  });

  await mount();
  expect(container.querySelector('[data-stage="opening"]')).not.toBeNull();
  expect(container.textContent).toContain("Opening your saved call");
  expect(container.textContent).not.toContain("Add a call to review");
  expect(container.querySelector('input[type="file"]')).toBeNull();
  expect(
    calls.filter(({ init }) => init.method && init.method !== "GET"),
  ).toHaveLength(0);

  await act(async () => releaseSavedRead());
  await flush();
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).not.toBeNull();
  expect(container.querySelector('[data-stage="opening"]')).toBeNull();
  expect(
    calls.filter(({ init }) => init.method && init.method !== "GET"),
  ).toHaveLength(0);
  expect(calls.some(({ path }) => path.endsWith("/upload-policy"))).toBe(false);
  expect(calls.some(({ path }) => path.endsWith("/entry"))).toBe(false);
  expect(calls.some(({ path }) => path.endsWith("/session"))).toBe(false);
  // The canonical owner read is reused; no duplicate before report/transcript.
  const reportRead = calls.findIndex(({ path }) => path.endsWith("/report"));
  expect(
    calls
      .slice(0, reportRead)
      .filter(({ path }) => path.endsWith(`/submissions/${submissionId}`)),
  ).toHaveLength(1);
});

it("drops the prior report before restoring a different call selector", async () => {
  existing = true;
  accepted = true;
  await navigateToCall(submissionId);
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).not.toBeNull();

  let releaseSavedRead!: () => void;
  const savedReadGate = new Promise<void>((resolve) => {
    releaseSavedRead = resolve;
  });
  const originalFetch = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (...args) => {
    const [path, init] = args;
    if (
      String(path).endsWith(`/submissions/${secondSubmissionId}`) &&
      init?.method !== "DELETE"
    )
      await savedReadGate;
    return originalFetch(...args);
  });
  await navigateToCall(secondSubmissionId);
  expect(container.querySelector('[data-stage="opening"]')).not.toBeNull();
  expect(container.textContent).not.toContain(envelope.report.content.summary);
  expect(container.textContent).not.toContain(secondReportSummary);

  await act(async () => releaseSavedRead());
  await flush();
  expect(container.textContent).toContain(secondReportSummary);
  expect(container.textContent).not.toContain(envelope.report.content.summary);
  expect(
    calls.filter(({ init }) => init.method && init.method !== "GET"),
  ).toHaveLength(0);
});

it("soft navigation from an open saved report to New analysis shows a fresh upload screen", async () => {
  existing = true;
  accepted = true;
  await navigateToCall(submissionId);
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).not.toBeNull();
  expect(
    container.querySelector('[aria-label="Call audio player"]'),
  ).not.toBeNull();
  const savedReads = calls.filter(({ path }) =>
    path.includes(`/submissions/${submissionId}`),
  ).length;

  await navigateToNewCall();
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).toBeNull();
  expect(
    container.querySelector('[aria-label="Call audio player"]'),
  ).toBeNull();
  expect(container.textContent).not.toContain(envelope.report.content.summary);
  expect(
    container.querySelector<HTMLInputElement>('input[type="file"]')?.disabled,
  ).toBe(false);
  expect(
    calls.filter(({ path }) => path.includes(`/submissions/${submissionId}`)),
  ).toHaveLength(savedReads);
  // The saved call itself is untouched: no writes, and still remembered.
  expect(
    calls.filter(({ init }) => init.method && init.method !== "GET"),
  ).toHaveLength(0);
  expect(localStorage.getItem("ac.xray.submission.v1")).toBe(submissionId);

  // Back/reopen restores the same saved report in the same mounted view.
  await navigateToCall(submissionId);
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).not.toBeNull();
  expect(container.textContent).toContain(envelope.report.content.summary);
  expect(
    calls.filter(({ init }) => init.method && init.method !== "GET"),
  ).toHaveLength(0);
});

it("a stale saved-call read that settles after New analysis cannot restore its report", async () => {
  existing = true;
  accepted = true;
  await navigateToCall(submissionId);
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).not.toBeNull();

  let releaseSavedRead!: () => void;
  const savedReadGate = new Promise<void>((resolve) => {
    releaseSavedRead = resolve;
  });
  const originalFetch = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (...args) => {
    const [path, init] = args;
    if (
      String(path).endsWith(`/submissions/${secondSubmissionId}`) &&
      init?.method !== "DELETE"
    )
      await savedReadGate;
    return originalFetch(...args);
  });
  await navigateToCall(secondSubmissionId);
  expect(container.querySelector('[data-stage="opening"]')).not.toBeNull();

  await navigateToNewCall();
  await act(async () => releaseSavedRead());
  await flush();
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).toBeNull();
  expect(container.querySelector('[data-stage="opening"]')).toBeNull();
  expect(container.textContent).not.toContain(envelope.report.content.summary);
  expect(container.textContent).not.toContain(secondReportSummary);
  expect(
    container.querySelector<HTMLInputElement>('input[type="file"]')?.disabled,
  ).toBe(false);
  expect(calls.some(({ path }) => path.endsWith("/report"))).toBe(true);
  expect(
    calls.filter(
      ({ path }) =>
        path.includes(`/submissions/${secondSubmissionId}/`) &&
        path.endsWith("/report"),
    ),
  ).toHaveLength(0);
  expect(
    calls.filter(({ init }) => init.method && init.method !== "GET"),
  ).toHaveLength(0);
});

it("desktop and mobile Analyse navigation explicitly starts a new call", async () => {
  await mount();
  const desktop = container.querySelector<HTMLAnchorElement>(
    'aside[aria-label="Sales XRay navigation"] a[aria-label="Upload calls"]',
  );
  expect(desktop?.getAttribute("href")).toBe("/analysis/new");
  // Phones: a visitor's New goes straight there; a signed-in + (floating
  // bottom right since 12 Dec 2026) asks first, and its Add a call goes there.
  const nav = container.querySelector(
    'nav[aria-label="Mobile Sales XRay navigation"]',
  )!;
  const visitorNew = nav.querySelector('a[aria-label="New analysis"]');
  const add = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Add a lead, a call or a task"]',
  );
  if (visitorNew) {
    expect(visitorNew.getAttribute("href")).toBe("/analysis/new");
    return;
  }
  await act(async () => add?.click());
  const addCall = Array.from(
    document.querySelectorAll<HTMLAnchorElement>("dialog a"),
  ).find((link) => link.textContent?.includes("Add a call"));
  expect(addCall?.getAttribute("href")).toBe("/analysis/new");
});

it("explicit new-call entry skips remembered work and claim prompts without mutating either", async () => {
  existing = true;
  claimed = true;
  accepted = true;
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  window.history.replaceState(null, "", "/?new=1");
  await mount();
  expect(container.querySelector('input[type="file"]')).not.toBeNull();
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).toBeNull();
  expect(container.textContent).not.toContain("Save to my account");
  expect(calls.some(({ path }) => path.includes("/submissions/"))).toBe(false);
  expect(
    calls.filter(({ init }) => init.method && init.method !== "GET"),
  ).toHaveLength(0);
  expect(localStorage.getItem("ac.xray.submission.v1")).toBe(submissionId);
});

it("an explicit saved-call link still restores its call even with a stale new-call marker", async () => {
  existing = true;
  accepted = true;
  window.history.replaceState(null, "", `/?new=1&call=${submissionId}`);
  await mount();
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).not.toBeNull();
  expect(calls.some(({ path }) => path.endsWith("/report"))).toBe(true);
  expect(
    calls.filter(({ init }) => init.method && init.method !== "GET"),
  ).toHaveLength(0);
});

it("generic failed lookup with no parsed submission can escape and remains new after reload", async () => {
  existing = true;
  progressOverride = { malformed: true };
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  window.history.replaceState(null, "", `/?call=${submissionId}`);
  await mount();
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  await click("Start a new call");
  expect(window.location.search).toBe("?new=1");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(
    container.querySelector<HTMLInputElement>('input[type="file"]')?.disabled,
  ).toBe(false);
  const readCount = calls.filter(({ path }) =>
    path.includes("/submissions/"),
  ).length;
  await act(async () => root.render(null));
  await mount();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(
    calls.filter(({ path }) => path.includes("/submissions/")),
  ).toHaveLength(readCount);
  expect(
    calls.filter(({ init }) => init.method && init.method !== "GET"),
  ).toHaveLength(0);
  expect(localStorage.getItem("ac.xray.submission.v1")).toBe(submissionId);
});

it("consumes new-call intent when a new upload begins so reload can recover that attempt", async () => {
  existing = true;
  window.history.replaceState(null, "", "/?new=1");
  await mount();
  await select();
  await consent();
  await click("Analyse my call");
  expect(new URLSearchParams(window.location.search).has("new")).toBe(false);
  expect(localStorage.getItem("ac.xray.submission.v1")).toBe(submissionId);
  expect(calls.filter(({ init }) => init.method === "PUT")).toHaveLength(1);
});

it("keeps the next staged file ready after starting another call", async () => {
  existing = true;
  await mount();
  const input =
    container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const first = new File(["first"], "Discovery.wav", { type: "audio/wav" });
  const second = new File(["second"], "Follow-up.m4a", { type: "audio/mp4" });
  Object.defineProperty(first, "arrayBuffer", {
    value: async () => new ArrayBuffer(10),
  });
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [first, second],
  });
  await act(async () =>
    input.dispatchEvent(new Event("change", { bubbles: true })),
  );
  await flush();
  const added = () =>
    container.querySelectorAll('[aria-label="Added audio files"] li');
  expect(added()).toHaveLength(2);
  // The standalone sheet's inspector replaces the guide rail, even for queues.
  expect(
    container.querySelector('[aria-label="Added files and next steps"]'),
  ).toBeNull();
  const chosenFile = () =>
    container.querySelector(
      '[aria-label="Added audio files"] li[data-selected="true"]',
    )?.textContent;
  expect(chosenFile()).toContain("Discovery.wav");
  await consent();
  await click("Analyse my call");
  expect(calls.filter(({ init }) => init.method === "PUT")).toHaveLength(1);
  await click("Analyse another call");
  expect(added()).toHaveLength(1);
  expect(
    container.querySelector('[aria-label="Added files and next steps"]'),
  ).toBeNull();
  expect(chosenFile()).toContain("Follow-up.m4a");
});

it("never offers an analysed file again after leaving New analysis and coming back (3 Nov 2026 regression, U2)", async () => {
  window.history.replaceState(null, "", "/analysis/new");
  const withStores = (children: ReactNode) => (
    <UploadSessionProvider>
      <PendingAnalysisProvider>
        <UploadIndicator />
        {children}
      </PendingAnalysisProvider>
    </UploadSessionProvider>
  );
  const studio = await Page({ searchParams: Promise.resolve({}) });
  await act(async () => root.render(withStores(studio)));
  await flush();
  await select();
  expect(container.textContent).toContain("Sales call.wav");
  await consent();
  await click("Complete upload check");
  await click("Analyse my call");
  await settleAll();
  expect(
    calls.filter(
      ({ path, init }) => path.endsWith("/source") && init.method === "PUT",
    ),
  ).toHaveLength(1);

  // Home, then + → Add a call: a fresh studio over the same root stores.
  await act(async () => root.render(withStores(<p>Home</p>)));
  window.history.replaceState(null, "", "/analysis/new");
  const again = await Page({ searchParams: Promise.resolve({}) });
  await act(async () => root.render(withStores(again)));
  await settleAll();
  expect(
    container.querySelector('[aria-label="Added audio files"]'),
  ).toBeNull();
  expect(container.querySelector('li[data-selected="true"]')).toBeNull();
  expect(
    container.querySelector<HTMLInputElement>('input[type="file"]')?.disabled,
  ).toBe(false);
});

// The phone app's own web copy ends its paths with "/".
it.each(["/analysis/new", "/analysis/new/"])(
  "starts a new call when + → Add a call links to the page its report is shown on, at %s (3 Nov 2026 regression, U3)",
  async (address) => {
    window.history.replaceState(null, "", address);
    await mountWithAccountAccess();
    await select();
    await consent();
    await click("Complete upload check");
    await click("Analyse my call");
    await settleAll();
    expect(
      container.querySelector('[aria-label="Sales call report"]'),
    ).not.toBeNull();

    // The + sheet's Add a call: a link to this very address, which the router
    // ignores, so the page itself must leave the report.
    const addCall = document.createElement("a");
    addCall.href = "/analysis/new";
    addCall.addEventListener("click", (event) => event.preventDefault());
    document.body.append(addCall);
    await act(async () => addCall.click());
    await settleAll();
    addCall.remove();
    expect(
      container.querySelector('[aria-label="Sales call report"]'),
    ).toBeNull();
    expect(
      container.querySelector<HTMLInputElement>('input[type="file"]')?.disabled,
    ).toBe(false);
  },
);

it("names a saved call's player by that call, never by a file waiting in New analysis (3 Nov 2026 regression, U4)", async () => {
  await mount();
  await select();
  existing = true;
  accepted = true;
  await navigateToCall(submissionId);
  const title = container.querySelector(
    '[aria-label="Call audio player"] strong',
  );
  expect(title?.textContent).toBeTruthy();
  expect(title?.textContent).not.toBe("Sales call.wav");
});

it("captures new-call intent before delayed bootstrap reads can mistake an in-flight upload for saved work", async () => {
  existing = true;
  progressOverride = { malformed: true };
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  const originalFetch = vi.mocked(fetch).getMockImplementation()!;
  let releaseEntry!: () => void;
  let releaseUpload!: () => void;
  const entryGate = new Promise<void>((resolve) => {
    releaseEntry = resolve;
  });
  const uploadGate = new Promise<void>((resolve) => {
    releaseUpload = resolve;
  });
  vi.mocked(fetch).mockImplementation(async (...args) => {
    const [path, init] = args;
    if (String(path).endsWith("/entry")) await entryGate;
    if (String(path).endsWith("/source") && init?.method === "PUT")
      await uploadGate;
    return originalFetch(...args);
  });
  progressOverride = undefined;
  lookupUnavailable = true;
  await click("Analyse another call");
  await select();
  await consent();
  await click("Analyse my call");
  expect(window.location.search).toBe("");
  const savedReads = calls.filter(({ path }) =>
    path.endsWith(`/submissions/${submissionId}`),
  ).length;
  await act(async () => releaseEntry());
  await flush();
  expect(
    calls.filter(({ path }) => path.endsWith(`/submissions/${submissionId}`)),
  ).toHaveLength(savedReads);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).not.toContain(
    "This saved call cannot be opened",
  );
  lookupUnavailable = false;
  await act(async () => releaseUpload());
  await flush();
});

it("offers a retry after a saved-call timeout without losing its opaque selector", async () => {
  existing = true;
  savedLookupDelayed = true;
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  await act(async () => vi.advanceTimersByTimeAsync(12_000));
  await flush();
  expect(container.textContent).toContain(
    "Sales XRay is taking longer than expected",
  );
  expect(localStorage.getItem("ac.xray.submission.v1")).toBe(submissionId);
  expect(
    calls.filter(
      ({ init }) => init.method === "PUT" || init.method === "DELETE",
    ),
  ).toHaveLength(0);
  savedLookupDelayed = false;
  accepted = true;
  await click("Check again");
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).not.toBeNull();
});

it("lets a guest start a new upload without clearing a stale opaque selector", async () => {
  savedSubmissionUnauthorized = true;
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();

  await click("Start a new call");
  expect(localStorage.getItem("ac.xray.submission.v1")).toBe(submissionId);
  expect(
    container.querySelector<HTMLInputElement>('input[type="file"]')?.disabled,
  ).toBe(false);
  generatedId = secondSubmissionId;
  await select();
  await consent();
  await click("Complete upload check");
  await click("Analyse my call");

  expect(
    calls.filter(
      ({ path, init }) => path.endsWith("/session") && init.method === "POST",
    ),
  ).toHaveLength(1);
  expect(calls.filter(({ init }) => init.method === "PUT")).toHaveLength(1);
  expect(calls.some(({ init }) => init.method === "DELETE")).toBe(false);
  expect(localStorage.getItem("ac.xray.submission.v1")).toBe(
    secondSubmissionId,
  );
});

it.each([[0], [45], [600000]])(
  "never shows a confirmed %s-second allowance as minutes",
  (seconds) => {
    const confirmed = {
      allowance_seconds: Math.max(allowance.allowance_seconds, seconds),
      committed_seconds: Math.max(allowance.allowance_seconds - seconds, 0),
      available_seconds: seconds,
    };
    expect(
      remainingAllowanceLabel(confirmed, allowance.allowance_seconds, false),
    ).toBeNull();
  },
);

it("sends a signed-in seller with no minutes left to Plans, never a guest", () => {
  const empty = {
    allowance_seconds: 6000,
    committed_seconds: 6000,
    available_seconds: 0,
  };
  const some = { ...empty, committed_seconds: 5940, available_seconds: 60 };
  const tooLong = new AcquisitionError(403, "trial_allowance_insufficient");
  expect(analysisMinutesOut(true, empty, "")).toBe(true);
  expect(analysisMinutesOut(true, some, "")).toBe(false);
  expect(analysisMinutesOut(true, some, tooLong)).toBe(true);
  expect(analysisMinutesOut(true, { ...empty, unlimited: true }, "")).toBe(
    false,
  );
  expect(analysisMinutesOut(true, null, "")).toBe(false);
  expect(analysisMinutesOut(false, empty, tooLong)).toBe(false);
  expect(tooLong.message).toContain("remaining analysis minutes");
  // The same copy shows in the Google Play app: no plans, prices or buying.
  expect(tooLong.message).not.toMatch(/plan|₹|price|cost|buy/i);
});

it("says minutes ran out in New analysis's dock on a phone, never a corner card over the guide", () => {
  // The test robot, a9e8d053 (1 Nov 2026): the corner card lifted the
  // first-call guide over Choose a file at 360 px.
  const seePlans = vi.fn();
  const web = minutesOutNotice(true, seePlans);
  expect(web).toMatchObject({
    id: "analysis-minutes-out",
    dock: true,
    timeout: 0,
    title: "Analysis minutes used up",
  });
  // Issue 243: one clear step to more minutes.
  expect(web.action?.label).toBe("Get more minutes");
  web.action?.run();
  expect(seePlans).toHaveBeenCalledOnce();
  const play = minutesOutNotice(false, seePlans);
  expect(play).toMatchObject({
    id: "analysis-minutes-out",
    dock: true,
    title: "Analysis minutes used up",
  });
  expect(play.action).toBeUndefined();
  expect(`${play.title} ${play.message}`).not.toMatch(/plan|₹|price|buy/i);
});

it("says used-up minutes once on New analysis, with the way to more, before and after a file is chosen", async () => {
  const before = { ...allowance };
  Object.assign(allowance, {
    allowance_seconds: 6000,
    committed_seconds: 6000,
    available_seconds: 0,
  });
  existing = true;
  try {
    await act(async () =>
      root.render(
        <WorkspaceAccessContext.Provider
          value={{
            ...authenticatedWorkspaceAccess,
            workspaces: [
              {
                tenant_id: "tenant-1",
                kind: "personal",
                name: "Personal",
                role: null,
                sales_xray_enabled: true,
              },
            ],
          }}
        >
          <AcquisitionStudio noticeDock />
          <NoticeCenter />
        </WorkspaceAccessContext.Provider>,
      ),
    );
    await settleAll();
    const times = (words: string) =>
      (document.body.textContent?.split(words).length ?? 1) - 1;
    const said = () => [
      times("Analysis minutes used up"),
      times("Get more minutes"),
    ];
    // The notice gives a page that is still opening a moment first.
    const wait = () => act(async () => vi.advanceTimersByTime(3000));
    await wait();
    expect(said()).toEqual([1, 1]);
    await select();
    await wait();
    expect(said()).toEqual([1, 1]);
  } finally {
    Object.assign(allowance, before);
  }
});

it("says why under Choose a file where no minutes can be bought here, never as a card too", () => {
  // Redmi QA on the owner's production build, 13 Nov 2026: a member out of
  // minutes could still choose a file, and the corner card covered the button.
  expect(minutesBlockedReason(true, false, null)).toBe(
    "Analysis minutes used up. Ask your workspace owner for more minutes.",
  );
  expect(
    minutesBlockedReason(
      true,
      false,
      "Call analysis isn't on for this organisation yet. Ask your owner.",
    ),
  ).toBe("Call analysis isn't on for this organisation yet. Ask your owner.");
  // Someone who can get more here keeps Choose a file and See plans.
  expect(minutesBlockedReason(true, true, null)).toBeNull();
  expect(minutesBlockedReason(false, false, null)).toBeNull();
  expect(minutesBlockedReason(true, false, null)).not.toMatch(
    /plan|₹|price|buy/i,
  );
});

it("does not present a legacy tester flag as a plan or finite balance", () => {
  expect(
    remainingAllowanceLabel(
      {
        allowance_seconds: 3600,
        committed_seconds: 7200,
        available_seconds: 0,
        unlimited: true,
      },
      3600,
      false,
    ),
  ).toBeNull();
});

it("gives guests their owner-checked call link instead of promising an account library", async () => {
  existing = true;
  processingMode = "running";
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  const link = container.querySelector(
    `[aria-label="Analysis progress"] a[href="/analysis/calls/${submissionId}"]`,
  );
  expect(link?.textContent).toContain("This call’s link");
  expect(
    container.querySelector(
      '[aria-label="Analysis progress"] a[href="/analysis/calls"]',
    ),
  ).toBeNull();
  expect(container.textContent).toContain(
    "while your session and call remain available",
  );
});

it("shows the live processing stages without inventing a percentage", async () => {
  existing = true;
  processingMode = "running";
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  // One true headline with a realistic estimate; the steps move on their own.
  expect(container.querySelector('[role="status"] h2')?.textContent).toBe(
    "Listening to your call",
  );
  expect(container.textContent).toContain("Usually 2–3 minutes");
  expect(
    container.querySelector('[aria-label="Processing stages"]'),
  ).not.toBeNull();
  expect(container.querySelector('[data-phase="working"]')).not.toBeNull();
  expect(container.querySelector('[data-mobile-fit="true"]')).not.toBeNull();
  expect(container.querySelector('[data-compact-busy="true"]')).toBeNull();
  expect(container.querySelector('[data-stage="C2"] small')?.textContent).toBe(
    "In progress",
  );
  expect(container.querySelector('[data-stage="C4"] small')?.textContent).toBe(
    "Queued",
  );
  expect(container.querySelector('[data-stage="C5"] small')?.textContent).toBe(
    "",
  );
  expect(container.textContent).not.toContain("LAST CONFIRMED STATUS");
  expect(container.textContent).not.toMatch(/\b\d+%\b/);
  expect(container.textContent).not.toMatch(/\b\d+\s*\/\s*\d+\b/);
});

it("keeps status refresh read-only and starts a saved upload with one retry action", async () => {
  quoteFailure = { status: 503, body: {} };
  await mount();
  await select();
  await consent();
  await click("Complete upload check");
  await click("Analyse my call");
  expect(calls.filter(({ path }) => path.endsWith("/plan/quote"))).toHaveLength(
    1,
  );
  const before = calls.filter(({ init }) =>
    ["POST", "PUT", "DELETE"].includes(init.method ?? ""),
  ).length;
  quoteFailure = null;
  await click("Check again");
  await act(async () => vi.advanceTimersByTimeAsync(12_000));
  await flush();
  expect(
    calls.filter(({ init }) =>
      ["POST", "PUT", "DELETE"].includes(init.method ?? ""),
    ),
  ).toHaveLength(before);
  expect(container.textContent).toContain("Ready to start");
  expect(container.textContent).not.toContain(
    "Analysis can continue after you leave",
  );
  await click("Start analysis");
  expect(calls.filter(({ path }) => path.endsWith("/plan/quote"))).toHaveLength(
    2,
  );
  expect(
    calls.filter(
      ({ path, init }) => path.endsWith("/plan") && init.method === "POST",
    ),
  ).toHaveLength(1);
  const quotes = calls.filter(({ path }) => path.endsWith("/plan/quote"));
  expect(quotes[1].init.headers).toEqual(quotes[0].init.headers);
  expect(calls.filter(({ init }) => init.method === "PUT")).toHaveLength(1);
  expect(container.textContent).not.toContain("Continue analysis");
});

it("restores an unapproved call without quoting or accepting, including later status checks", async () => {
  existing = true;
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  await act(async () => vi.advanceTimersByTimeAsync(3_000));
  await flush();
  expect(container.textContent).toContain("Ready to start");
  expect(
    container.querySelector('[data-hero-stage="ready"] h1')?.textContent,
  ).toBe("Ready to analyse");
  expect(container.textContent).not.toContain("We're processing your call");
  expect(container.textContent).toContain("Start analysis to get your report");
  expect(
    calls.filter(({ init }) =>
      ["POST", "PUT", "DELETE"].includes(init.method ?? ""),
    ),
  ).toHaveLength(0);
});

it("finishes the one-click start when ordinary progress changes during quoting", async () => {
  const original = vi.mocked(fetch).getMockImplementation()!;
  let finishQuote!: (value: Response) => void;
  vi.mocked(fetch).mockImplementation(async (path, init = {}) => {
    if (String(path).endsWith("/plan/quote")) {
      calls.push({ path: String(path), init });
      return new Promise<Response>((resolve) => {
        finishQuote = resolve;
      });
    }
    return original(path, init);
  });
  await mount();
  await select();
  await consent();
  await click("Complete upload check");
  await click("Analyse my call");
  expect(calls.filter(({ path }) => path.endsWith("/plan/quote"))).toHaveLength(
    1,
  );
  progressOverride = { ...progress, state: "active" };
  await act(async () => vi.advanceTimersByTimeAsync(3_000));
  await flush();
  expect(container.textContent).not.toContain("Ready to start");
  await act(async () => finishQuote(response(plan)));
  await flush();
  expect(
    calls.filter(
      ({ path, init }) => path.endsWith("/plan") && init.method === "POST",
    ),
  ).toHaveLength(1);
  expect(calls.filter(({ path }) => path.endsWith("/plan/quote"))).toHaveLength(
    1,
  );
  expect(container.textContent).not.toContain("Continue analysis");
});

async function beginDelayedPlanQuote() {
  const original = vi.mocked(fetch).getMockImplementation()!;
  let finishQuote!: (value: Response) => void;
  vi.mocked(fetch).mockImplementation(async (path, init = {}) => {
    if (String(path).endsWith("/plan/quote")) {
      calls.push({ path: String(path), init });
      return new Promise<Response>((resolve) => {
        finishQuote = resolve;
      });
    }
    return original(path, init);
  });
  await mount();
  await select();
  await consent();
  await click("Complete upload check");
  await click("Analyse my call");
  expect(quotes()).toHaveLength(1);
  expect(accepts()).toHaveLength(0);
  return async () => {
    await act(async () => finishQuote(response(plan)));
    await flush();
  };
}

it.each([{ local_state: "running" }, { automatic_progression: true }])(
  "accepts a slow quote once after the progress poll changes %j",
  async (change) => {
    const finishQuote = await beginDelayedPlanQuote();
    progressOverride = { ...progress, ...change };
    // The 3 s observation poll changes a real auto-start effect dependency.
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    await flush();
    await act(async () => vi.advanceTimersByTimeAsync(67_000));
    await flush();
    await finishQuote();
    expect(accepts()).toHaveLength(1);
    expect(quotes()).toHaveLength(1);
    expect(JSON.parse(accepts()[0].init.body as string)).toMatchObject({
      plan_id: plan.id,
      plan_fingerprint: plan.plan_fingerprint,
    });
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    await flush();
    expect(accepts()).toHaveLength(1);
    expect(quotes()).toHaveLength(1);
  },
);

it.each(["paused", "read-only"])(
  "keeps a slow quote for explicit continuation when %s at resolution",
  async (gate) => {
    let readOnly = false;
    const originalReview = processingReviewPort.useProcessingReview;
    vi.spyOn(processingReviewPort, "useProcessingReview").mockImplementation(
      (id) => ({ ...originalReview(id), readOnly }),
    );
    const finishQuote = await beginDelayedPlanQuote();
    analysisPaused = gate === "paused";
    readOnly = gate === "read-only";
    // Availability polls every 15 s; the review port updates on render.
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    await flush();
    await finishQuote();
    expect(accepts()).toHaveLength(0);
    expect(button("Continue analysis").disabled).toBe(true);
    await click("Continue analysis");
    expect(accepts()).toHaveLength(0);

    analysisPaused = false;
    readOnly = false;
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    await flush();
    expect(button("Continue analysis").disabled).toBe(false);
    expect(accepts()).toHaveLength(0);
    await click("Continue analysis");
    expect(quotes()).toHaveLength(1);
    expect(accepts()).toHaveLength(1);
    expect(JSON.parse(accepts()[0].init.body as string)).toMatchObject({
      plan_id: plan.id,
      plan_fingerprint: plan.plan_fingerprint,
    });
  },
);

it.each(["unmount", "another call"])(
  "does not accept a delayed quote after %s ends the consent binding",
  async (change) => {
    const finishQuote = await beginDelayedPlanQuote();
    if (change === "unmount") await act(async () => root.render(null));
    else await navigateToCall(secondSubmissionId);
    await finishQuote();
    expect(quotes()[0].init.signal?.aborted).toBe(true);
    expect(accepts()).toHaveLength(0);
    expect(quotes()).toHaveLength(1);
  },
);

it.each(["paused", "read-only"])(
  "accepts a slow quote once if the %s gate clears before it returns",
  async (gate) => {
    let readOnly = false;
    const originalReview = processingReviewPort.useProcessingReview;
    vi.spyOn(processingReviewPort, "useProcessingReview").mockImplementation(
      (id) => ({ ...originalReview(id), readOnly }),
    );
    const finishQuote = await beginDelayedPlanQuote();
    analysisPaused = gate === "paused";
    readOnly = gate === "read-only";
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    await flush();
    expect(accepts()).toHaveLength(0);
    analysisPaused = false;
    readOnly = false;
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    await flush();
    expect(accepts()).toHaveLength(0);
    await finishQuote();
    expect(accepts()).toHaveLength(1);
    expect(quotes()).toHaveLength(1);
  },
);

it("reconciles a lost acceptance response without a second acceptance or upload", async () => {
  planFailure = { status: 503, body: {} };
  savedPlanBody = {
    ...plan,
    accepted: true,
    state: "active",
    current_stage: "C2",
  };
  await mount();
  await select();
  await consent();
  await click("Complete upload check");
  await click("Analyse my call");
  expect(
    calls.filter(
      ({ path, init }) => path.endsWith("/plan") && init.method === "POST",
    ),
  ).toHaveLength(1);
  // Reconciled by reading the plan (the progress panel also reads it for its
  // live stage); never by a second acceptance.
  expect(
    calls.filter(({ path, init }) => path.endsWith("/plan") && !init.method)
      .length,
  ).toBeGreaterThanOrEqual(1);
  expect(calls.filter(({ init }) => init.method === "PUT")).toHaveLength(1);
  expect(container.textContent).not.toContain("This request did not finish");
  expect(container.textContent).not.toContain("Continue analysis");
});

it.each([{ id: secondSubmissionId }, { plan_fingerprint: "c".repeat(64) }])(
  "does not mistake a different saved plan binding %j for successful acceptance",
  async (mismatch) => {
    planFailure = { status: 503, body: {} };
    savedPlanBody = {
      ...plan,
      ...mismatch,
      accepted: true,
      state: "active",
      current_stage: "C2",
    };
    await mount();
    await select();
    await consent();
    await click("Complete upload check");
    await click("Analyse my call");
    expect(container.textContent).toContain("This request did not finish");
    expect(
      calls.filter(
        ({ path, init }) => path.endsWith("/plan") && init.method === "POST",
      ),
    ).toHaveLength(1);
    expect(button("Retry analysis")).toBeDefined();
  },
);

it("coalesces retry clicks and reuses the same acceptance identity", async () => {
  planFailure = { status: 503, body: {} };
  await mount();
  await select();
  await consent();
  await click("Complete upload check");
  await click("Analyse my call");
  planFailure = null;
  const retry = button("Retry analysis");
  await act(async () => {
    retry.click();
    retry.click();
  });
  await flush();
  const starts = calls.filter(
    ({ path, init }) => path.endsWith("/plan") && init.method === "POST",
  );
  expect(starts).toHaveLength(2);
  expect(starts[1].init.body).toEqual(starts[0].init.body);
  expect(starts[1].init.headers).toEqual(starts[0].init.headers);
  expect(calls.filter(({ path }) => path.endsWith("/plan/quote"))).toHaveLength(
    1,
  );
  expect(calls.filter(({ init }) => init.method === "PUT")).toHaveLength(1);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("retains confirmed work during a refresh failure and clears the connection warning on success", async () => {
  existing = true;
  processingMode = "running";
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  vi.mocked(fetch).mockResolvedValueOnce(response({}, 503));
  await act(async () => vi.advanceTimersByTimeAsync(3_000));
  await flush();
  expect(container.textContent).toContain("We can't check on it right now");
  expect(container.textContent).not.toContain("Request a fresh plan");
  expect(
    container.querySelector(
      '[aria-label="Analysis progress"][data-paused="true"]',
    ),
  ).toBeNull();
  expect(container.querySelector('[data-stage="C2"] small')?.textContent).toBe(
    "In progress",
  );
  await act(async () => vi.advanceTimersByTimeAsync(6_000));
  await flush();
  expect(container.textContent).not.toContain("We can't check on it right now");
  expect(container.textContent).not.toContain("This request did not finish");
  expect(
    calls.filter(({ init }) =>
      ["POST", "PUT", "DELETE"].includes(init.method ?? ""),
    ),
  ).toHaveLength(0);
});

it("keeps checking a call on screen through repeated misses, and after the third offers a retry in the same place", async () => {
  existing = true;
  processingMode = "running";
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  const lookups = () =>
    calls.filter(({ path }) => path.endsWith(`/submissions/${submissionId}`))
      .length;
  savedLookupUnavailable = true;
  // Misses at +3 s and +6 s change only the line under the headline.
  for (const wait of [3_000, 6_000]) {
    await act(async () => vi.advanceTimersByTimeAsync(wait));
    await flush();
  }
  expect(container.textContent).toContain("We can't check on it right now");
  expect(container.textContent).not.toContain("Try again");
  // The third (+12 s) adds the way on; no card lies over the steps.
  await act(async () => vi.advanceTimersByTimeAsync(12_000));
  await flush();
  const screen = container.querySelector('[aria-label="Analysis progress"]')!;
  expect(screen.textContent).toContain("We can't check on it right now");
  expect(screen.textContent).toContain("this page keeps checking");
  expect(screen.textContent).toContain("Try again");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).not.toContain(
    "Can’t refresh this call’s status",
  );
  expect(container.querySelector('[data-stage="C2"] small')?.textContent).toBe(
    "In progress",
  );
  expect(container.textContent).not.toContain("Could not open your saved call");
  // It is still checking: the next read follows 24 s later.
  const before = lookups();
  await act(async () => vi.advanceTimersByTimeAsync(24_000));
  await flush();
  expect(lookups()).toBe(before + 1);
  savedLookupUnavailable = false;
  await click("Try again");
  expect(container.textContent).not.toContain("Try again");
  expect(container.textContent).not.toContain("We can't check on it right now");
  expect(
    calls.filter(({ init }) =>
      ["POST", "PUT", "DELETE"].includes(init.method ?? ""),
    ),
  ).toHaveLength(0);
});

it("moves deletion into the progress menu and confirms it in place", async () => {
  existing = true;
  processingMode = "running";
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  expect(container.textContent).not.toContain("Privacy & support");
  await click("Delete this call…");
  const confirm = container.querySelector(
    '[aria-label="Analysis progress"] [role="alert"]',
  );
  expect(confirm?.textContent).toContain(
    "Remove this recording and its report?",
  );
  await click("Keep call");
  expect(
    container.querySelector('[aria-label="Analysis progress"] [role="alert"]'),
  ).toBeNull();
  expect(calls.filter(({ init }) => init.method === "DELETE")).toHaveLength(0);
});

it("keeps interactive progress controls outside the live status announcer", async () => {
  existing = true;
  processingMode = "running";
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  const panel = container.querySelector('[aria-label="Analysis progress"]')!;
  expect(panel.getAttribute("role")).toBeNull();
  expect(panel.querySelector('[role="status"] button')).toBeNull();
  expect(panel.querySelector('[role="status"] a')).toBeNull();
  expect(
    panel.querySelector('summary[aria-label="More actions"]'),
  ).not.toBeNull();
  expect(container.textContent).not.toContain("Check status");
});

it("bounds a hung status read and retries it by itself (GET only) without losing confirmed stages", async () => {
  existing = true;
  processingMode = "running";
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  savedLookupDelayed = true;
  await act(async () => vi.advanceTimersByTimeAsync(3_000));
  await flush();
  await act(async () => vi.advanceTimersByTimeAsync(STATUS_READ_TIMEOUT_MS));
  await flush();
  expect(container.textContent).toContain("We can't check on it right now");
  expect(container.querySelector('[data-stage="C2"] small')?.textContent).toBe(
    "In progress",
  );
  savedLookupDelayed = false;
  // After one miss the next check waits 6 s.
  await act(async () => vi.advanceTimersByTimeAsync(6_000));
  await flush();
  expect(container.textContent).not.toContain("We can't check on it right now");
  expect(
    calls.filter(({ init }) =>
      ["POST", "PUT", "DELETE"].includes(init.method ?? ""),
    ),
  ).toHaveLength(0);
});

// Re-run (11 Dec): a report being made again (Get full report, Try again)
// answers 404 until it's written. The phone stopped checking and showed it
// only on reopen; it now keeps checking quietly and shows it in place.
function rerunCall() {
  existing = true;
  processingMode = "running";
  window.history.replaceState(null, "", `/?call=${submissionId}`);
}
const submissionReads = () =>
  calls.filter(
    ({ path, init }) =>
      path.endsWith(`/submissions/${submissionId}`) && init.method !== "DELETE",
  ).length;
const reportReads = () =>
  calls.filter(({ path }) => path.endsWith("/report")).length;
async function wait(ms: number) {
  await act(async () => vi.advanceTimersByTimeAsync(ms));
  await flush();
}
function setVisibility(state: () => DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: state,
  });
}

it("keeps checking a report being made again past 36 s, quietly, then shows it in place", async () => {
  rerunCall();
  await mount();
  expect(
    container.querySelector('[aria-label="Analysis progress"]'),
  ).not.toBeNull();
  // The status says the report is there, but its reads still answer 404.
  processingMode = null;
  accepted = true;
  reportGone = true;
  await wait(3_000);
  expect(reportReads()).toBe(1);
  // 2 s, 3 s, 5 s, then every 10 s: 60 s in all, well past 36 s.
  for (const ms of [2_000, 3_000, 5_000, 10_000, 10_000, 10_000, 10_000]) {
    const reads = reportReads();
    await wait(ms);
    expect(reportReads()).toBe(reads + 1);
  }
  // The same in-progress screen: no corner card, no recovery view.
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).not.toContain("Could not open your saved call");
  expect(container.textContent).not.toContain("Saved call unavailable");
  expect(container.textContent).not.toContain("We can't check on it right now");
  expect(container.querySelector('[data-stage="C2"] small')?.textContent).toBe(
    "In progress",
  );
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).toBeNull();
  // Written 10 s later: the next check shows it in place, with no reopen.
  reportGone = false;
  await wait(10_000);
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).not.toBeNull();
  // Ready: the checks stop.
  const reads = submissionReads();
  await wait(60_000);
  expect(submissionReads()).toBe(reads);
  expect(
    calls.filter(({ init }) =>
      ["POST", "PUT", "DELETE"].includes(init.method ?? ""),
    ),
  ).toHaveLength(0);
});

it("stops checking a report being made again when the server says it failed", async () => {
  rerunCall();
  await mount();
  processingMode = null;
  accepted = true;
  reportGone = true;
  await wait(3_000);
  // A real failed state from the server, not a 404.
  progressOverride = {
    ...progress,
    state: "active",
    local_state: "failed",
    has_report: false,
    run_state: "failed",
    minute_state: "released",
    retry_available: true,
    stages: [{ stage: "C2", state: "completed" }],
  };
  await wait(2_000);
  expect(container.textContent).toContain("This call wasn't analysed");
  const reads = submissionReads();
  for (let n = 0; n < 6; n++) await wait(10_000);
  expect(submissionReads()).toBe(reads);
});

it("pauses the checks while the page is hidden and checks at once when it's back", async () => {
  rerunCall();
  await mount();
  let state: DocumentVisibilityState = "hidden";
  setVisibility(() => state);
  try {
    const reads = submissionReads();
    for (let n = 0; n < 6; n++) await wait(10_000);
    expect(submissionReads()).toBe(reads);
    state = "visible";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await flush();
    expect(submissionReads()).toBe(reads + 1);
    // And it carries on by itself.
    await wait(3_000);
    expect(submissionReads()).toBe(reads + 2);
  } finally {
    delete (document as { visibilityState?: unknown }).visibilityState;
  }
});

it("gives a report that never becomes readable 10 minutes, then answers as before and stops", async () => {
  rerunCall();
  await mount();
  processingMode = null;
  accepted = true;
  reportGone = true;
  for (let n = 0; n < 54; n++) await wait(10_000);
  expect(container.textContent).not.toContain("Could not open your saved call");
  for (let n = 0; n < 12; n++) await wait(10_000);
  expect(container.textContent).toContain("Could not open your saved call");
  const reads = reportReads();
  for (let n = 0; n < 6; n++) await wait(10_000);
  expect(reportReads()).toBe(reads);
});

it("opens a call whose report is still being written, then shows it once readable", async () => {
  existing = true;
  accepted = true;
  reportGone = true;
  window.history.replaceState(null, "", `/?call=${submissionId}`);
  await mount();
  expect(container.textContent).not.toContain("Saved call unavailable");
  expect(container.textContent).not.toContain("Could not open your saved call");
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).toBeNull();
  reportGone = false;
  await wait(2_000);
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).not.toBeNull();
});

it("ignores an old observation after unmount and replacement of the studio", async () => {
  existing = true;
  processingMode = "running";
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  let finishOld!: (value: Response) => void;
  vi.mocked(fetch).mockImplementationOnce(
    () =>
      new Promise<Response>((resolve) => {
        finishOld = resolve;
      }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(3_000));
  await flush();
  // Deliberately ignore fetch cancellation to verify the mounted UI guard.
  await act(async () =>
    root.render(
      <Fragment key="replacement-studio">
        <AcquisitionStudio />
      </Fragment>,
    ),
  );
  await flush();
  progressOverride = {
    ...progress,
    state: "active",
    automatic_progression: true,
    stages: [
      { stage: "C2", state: "completed" },
      { stage: "C4", state: "running" },
    ],
  };
  await act(async () => vi.advanceTimersByTimeAsync(3_000));
  await flush();
  await act(async () =>
    finishOld(
      response({
        ...progress,
        state: "held",
        stages: [{ stage: "C2", state: "uncertain" }],
      }),
    ),
  );
  await flush();
  expect(container.querySelector('[data-stage="C4"] small')?.textContent).toBe(
    "In progress",
  );
  expect(container.textContent).not.toContain("Analysis paused");
  expect(
    calls.filter(({ init }) =>
      ["POST", "PUT", "DELETE"].includes(init.method ?? ""),
    ),
  ).toHaveLength(0);
});

it.each([
  ["en", "English", "en"],
  ["hi-Deva+en", "Hindi + English", "hi-Deva_en"],
  ["mr-Deva+en", "Marathi + English", "mr-Deva_en"],
])(
  "starts %s analysis with a server-valid request key and preserves the language through a legacy acceptance response",
  async (language, label, languageKey) => {
    entryBody = {
      ...entry,
      report_languages: ["en", "hi-Deva+en", "mr-Deva+en"],
      report_language_default: "en",
    };
    quoteBody = {
      ...plan,
      report_language: language,
      coaching_prompt_revision: "coaching-v4",
    };
    savedPlanBody = {
      ...(quoteBody as object),
      accepted: true,
      state: "completed",
      report_ready: true,
      report_run_id: envelope.run_id,
    };
    await mount();
    await select();
    const languages = container.querySelector<HTMLElement>("#report-language")!;
    // English is always written; a second language is one tap, not a menu.
    expect(languages.dataset.value).toBe("en");
    if (language !== "en") {
      await pick("report-language", language);
      expect(languages.dataset.value).toBe(language);
      // A second tap takes the second language away; English always stays.
      await pick("report-language", language);
      expect(languages.dataset.value).toBe("en");
      await pick("report-language", language);
    }
    await consent();
    await click("Complete upload check");
    await click("Analyse my call");
    const quote = calls.find(({ path }) => path.endsWith("/plan/quote"))!;
    expect(JSON.parse(String(quote.init.body))).toEqual({
      report_language: language,
    });
    const key = (quote.init.headers as Record<string, string>)[
      "Idempotency-Key"
    ];
    // Same contract as GuestOwnership.ensure_processing_continuation. A `+`
    // here caused a 422 before an otherwise valid language quote could run.
    expect(key).toMatch(/^[A-Za-z0-9_.:-]{1,128}$/);
    expect(key).toBe(`report-plan:${submissionId}:${languageKey}`);
    expect(container.textContent).toContain(`Report language: ${label}`);
    expect(
      calls.filter(
        ({ path, init }) => path.endsWith("/plan") && init.method === "POST",
      ),
    ).toHaveLength(1);
  },
);

it("restores the saved report language instead of today's default without another quote", async () => {
  existing = true;
  accepted = true;
  entryBody = {
    ...entry,
    report_languages: ["en", "hi-Deva+en", "mr-Deva+en"],
    report_language_default: "en",
  };
  savedPlanBody = {
    ...plan,
    accepted: true,
    report_language: "hi-Deva+en",
    coaching_prompt_revision: "coaching-v4",
    report_ready: true,
    report_run_id: envelope.run_id,
    state: "completed",
  };
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  expect(container.textContent).toContain("Report language: Hindi + English");
  expect(
    calls.filter(({ init }) => ["POST", "PUT"].includes(init.method ?? "")),
  ).toHaveLength(0);
});

it("does not label a completed report using a plan for another report run", async () => {
  existing = true;
  accepted = true;
  entryBody = {
    ...entry,
    report_languages: ["en", "hi-Deva+en"],
    report_language_default: "en",
  };
  savedPlanBody = {
    ...plan,
    accepted: true,
    report_language: "hi-Deva+en",
    coaching_prompt_revision: "coaching-v4",
    report_ready: true,
    report_run_id: recordingId,
    state: "completed",
  };
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).not.toBeNull();
  expect(container.textContent).not.toContain("Report language:");
  expect(
    calls.filter(({ init }) => ["POST", "PUT"].includes(init.method ?? "")),
  ).toHaveLength(0);
});

it("reconciles a committed acceptance after its response is interrupted without accepting twice", async () => {
  entryBody = {
    ...entry,
    report_languages: ["en"],
    report_language_default: "en",
  };
  quoteBody = {
    ...plan,
    report_language: "en",
    coaching_prompt_revision: "coaching-v3",
  };
  savedPlanBody = {
    ...(quoteBody as object),
    accepted: true,
    state: "active",
    current_stage: "C2",
  };
  const original = vi.mocked(fetch).getMockImplementation()!;
  let finishAccept!: (value: Response) => void;
  vi.mocked(fetch).mockImplementation(async (path, init = {}) => {
    if (String(path).endsWith("/plan") && init.method === "POST") {
      calls.push({ path: String(path), init });
      accepted = true;
      processingMode = "running";
      return new Promise<Response>((resolve) => {
        finishAccept = resolve;
      });
    }
    return original(path, init);
  });
  await mount();
  await select();
  await consent();
  await click("Complete upload check");
  await click("Analyse my call");
  await act(async () => vi.advanceTimersByTimeAsync(3_000));
  await flush();
  expect(
    container.querySelector('[aria-label="Analysis progress"]'),
  ).not.toBeNull();
  expect(container.textContent).not.toContain("Ready to continue");
  await act(async () =>
    finishAccept(response({ ...plan, accepted: true, state: "active" })),
  );
  await flush();
  expect(
    calls.filter(
      ({ path, init }) => path.endsWith("/plan") && init.method === "POST",
    ),
  ).toHaveLength(1);
  expect(calls.filter(({ path }) => path.endsWith("/plan/quote"))).toHaveLength(
    1,
  );
});

it("keeps the completed report language when an older acceptance response arrives", async () => {
  entryBody = {
    ...entry,
    report_languages: ["en"],
    report_language_default: "en",
  };
  quoteBody = {
    ...plan,
    report_language: "en",
    coaching_prompt_revision: "coaching-v4",
  };
  savedPlanBody = {
    ...(quoteBody as object),
    accepted: true,
    state: "completed",
    report_ready: true,
    report_run_id: envelope.run_id,
  };
  const original = vi.mocked(fetch).getMockImplementation()!;
  let finishAccept!: (value: Response) => void;
  vi.mocked(fetch).mockImplementation(async (path, init = {}) => {
    if (String(path).endsWith("/plan") && init.method === "POST") {
      calls.push({ path: String(path), init });
      accepted = true;
      return new Promise<Response>((resolve) => {
        finishAccept = resolve;
      });
    }
    return original(path, init);
  });
  await mount();
  await select();
  await consent();
  await click("Complete upload check");
  await click("Analyse my call");
  await act(async () => vi.advanceTimersByTimeAsync(3_000));
  await flush();
  expect(container.textContent).toContain("Report language: English");
  await act(async () => finishAccept(response({ ...plan, accepted: true })));
  await flush();
  expect(container.textContent).toContain("Report language: English");
  expect(accepts()).toHaveLength(1);
  expect(quotes()).toHaveLength(1);
});

it("requires review if the returned frozen plan differs from the requested language", async () => {
  entryBody = {
    ...entry,
    report_languages: ["en", "hi-Deva+en"],
    report_language_default: "hi-Deva+en",
  };
  quoteBody = {
    ...plan,
    report_language: "en",
    coaching_prompt_revision: "coaching-v3",
  };
  await mount();
  await select();
  await consent();
  await click("Complete upload check");
  await click("Analyse my call");
  expect(container.textContent).toContain("Report language: English");
  expect(container.textContent).toContain("Ready to continue");
  expect(
    calls.filter(
      ({ path, init }) => path.endsWith("/plan") && init.method === "POST",
    ),
  ).toHaveLength(0);
});

it("keeps one steady headline through a long wait without changing progress, identity or submitting more work", async () => {
  existing = true;
  processingMode = "running";
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  await act(async () => vi.advanceTimersByTimeAsync(60_001));
  await flush();
  // No "no update yet" worry line: the estimate and the live steps say it.
  expect(container.querySelector("[data-update-delayed]")).toBeNull();
  expect(container.querySelector('[role="status"] h2')?.textContent).toBe(
    "Listening to your call",
  );
  expect(container.querySelector('[data-stage="C2"] small')?.textContent).toBe(
    "In progress",
  );
  expect(container.querySelector('[data-stage="C4"] small')?.textContent).toBe(
    "Queued",
  );
  expect(container.querySelector('[data-paused="true"]')).toBeNull();
  expect(
    container.querySelector('a[href="/analysis/calls"]')?.textContent,
  ).toBeTruthy();
  expect(localStorage.getItem("ac.xray.submission.v1")).toBe(submissionId);
  expect(
    calls.filter(({ init }) => init.method && init.method !== "GET"),
  ).toHaveLength(0);

  progressOverride = {
    ...progress,
    state: "active",
    local_state: "completed",
    automatic_progression: true,
    has_report: false,
    stages: [
      { stage: "C2", state: "completed" },
      { stage: "C4", state: "running" },
    ],
  };
  await act(async () => vi.advanceTimersByTimeAsync(3_000));
  await flush();
  expect(container.querySelector('[data-stage="C2"] small')?.textContent).toBe(
    "Done",
  );
  expect(container.querySelector('[data-stage="C4"] small')?.textContent).toBe(
    "In progress",
  );

  progressOverride = { ...progress, has_report: true };
  await act(async () => vi.advanceTimersByTimeAsync(3_000));
  await flush();
  expect(container.querySelector("[data-update-delayed]")).toBeNull();
  expect(
    container.querySelector("[data-report-modes]")?.getAttribute("data-view"),
  ).toBe("story");
});

it("replaces delayed guidance with real paused recovery without restarting analysis", async () => {
  existing = true;
  processingMode = "running";
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  await act(async () => vi.advanceTimersByTimeAsync(60_001));
  processingMode = "held";
  await act(async () => vi.advanceTimersByTimeAsync(3_000));
  await flush();
  expect(container.querySelector("[data-update-delayed]")).toBeNull();
  expect(container.textContent).toContain("Analysis paused");
  expect(container.textContent).toContain(
    "The transcript and part of the analysis are saved with this call",
  );
  expect(
    calls.filter(({ init }) => init.method && init.method !== "GET"),
  ).toHaveLength(0);
});

it("shows saved completed work when an uncertain stage pauses processing", async () => {
  existing = true;
  processingMode = "held";
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  expect(container.textContent).toContain("Analysis paused");
  expect(container.textContent).not.toContain("YOUR NEXT CALL CAN BE BETTER");
  expect(container.textContent).not.toContain("WHAT YOU’LL GET");
  expect(container.textContent).toContain(
    "It stopped part-way. Your recording is saved.",
  );
  expect(container.textContent).toContain(
    "The transcript and part of the analysis are saved with this call",
  );
  expect(container.querySelector('[data-stage="C2"] small')?.textContent).toBe(
    "Done",
  );
  expect(container.querySelector('[data-stage="C4"] small')?.textContent).toBe(
    "Paused",
  );
  // A step that hasn't begun has its own sign and no words, not "Not started".
  expect(container.querySelector('[data-stage="C5"] small')?.textContent).toBe(
    "",
  );
  expect(container.textContent).not.toContain("fresh plan");
  expect(container.textContent).not.toContain("Review and continue analysis");
  expect(container.textContent).not.toContain("Upload the recording again");
  expect(container.querySelector('[data-paused="true"]')).not.toBeNull();
});

it("explains provider credential pauses without exposing the raw failure", async () => {
  existing = true;
  progressOverride = {
    ...progress,
    state: "held",
    local_state: "failed",
    current_stage: "C2",
    failure_code: "conversation_broker_service_identity_unavailable",
    stages: [
      { stage: "C2", state: "uncertain" },
      { stage: "C4", state: "not_started" },
      { stage: "C5", state: "not_started" },
    ],
  };
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  expect(container.textContent).toContain(
    "The approved provider credentials are unavailable.",
  );
  expect(container.textContent).not.toContain(
    "conversation_broker_service_identity_unavailable",
  );
});

it("says a failed run once: the panel's Analysis failed and Try again, no corner card", async () => {
  existing = true;
  progressOverride = {
    ...progress,
    state: "active",
    local_state: "failed",
    has_report: false,
    run_state: "failed",
    minute_state: "released",
    retry_available: true,
    stages: [{ stage: "C2", state: "not_started" }],
  };
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  expect(container.textContent).toContain("This call wasn't analysed");
  expect(container.textContent).toContain(
    "Your recording is saved and your minutes are back.",
  );
  expect(button("Try again")).toBeDefined();
  expect(container.textContent).not.toContain("This analysis needs attention");
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it.each([
  "conversation_provider_http_503",
  "conversation_broker_service_identity_unavailable",
])(
  "keeps the reason and Try again of a held call that failed with %s",
  async (failure_code) => {
    existing = true;
    progressOverride = {
      ...progress,
      state: "held",
      local_state: "completed",
      has_report: false,
      run_state: "failed",
      minute_state: "released",
      retry_available: true,
      failure_code,
      stages: [
        { stage: "C2", state: "completed" },
        { stage: "C4", state: "failed" },
      ],
    };
    localStorage.setItem("ac.xray.submission.v1", submissionId);
    await mount();
    expect(container.textContent).toContain("This call wasn't analysed");
    expect(container.textContent).toContain(
      "Your recording is saved and your minutes are back.",
    );
    expect(button("Try again")).toBeDefined();
    // A new quote never starts a run that failed, and closes its Try again.
    expect(container.textContent).not.toContain("fresh plan");
    expect(container.textContent).not.toContain("Review and continue analysis");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(
      calls.filter(({ init }) => init.method && init.method !== "GET"),
    ).toHaveLength(0);
  },
);

it("gives a colleague's short call another call to analyse, never a quote", async () => {
  existing = true;
  progressOverride = {
    ...progress,
    state: "held",
    local_state: "completed",
    has_report: false,
    run_state: "failed",
    minute_state: "released",
    retry_available: false,
    ai_skip: { reason: "short_call", level: null, can_upgrade: false },
    stages: [
      { stage: "C2", state: "completed" },
      { stage: "C4", state: "completed" },
    ],
  };
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  expect(container.textContent).toContain("Short call, no report");
  expect(container.textContent).not.toContain("Review and continue analysis");
  expect(button("Analyse another call")).toBeDefined();
});

it("says so when a finished report can't be read any more, with a way on", async () => {
  existing = true;
  progressOverride = {
    ...progress,
    state: "completed",
    local_state: "completed",
    has_report: false,
    run_state: "queued",
    minute_state: null,
    retry_available: false,
    stages: [
      { stage: "C2", state: "completed" },
      { stage: "C4", state: "completed" },
      { stage: "C5", state: "completed" },
    ],
  };
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "This analysis needs attention",
  );
  expect(container.textContent).toContain(
    "Your call is saved, and so is everything that was finished.",
  );
  expect(container.textContent).not.toContain("Starting soon");
  expect(button("Analyse again")).toBeDefined();
  expect(button("Check again")).toBeDefined();
});

function reloadHeldCall() {
  existing = true;
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  progressOverride = {
    ...progress,
    state: "held",
    local_state: "completed",
    has_report: false,
    stages: [
      { stage: "C2", state: "completed" },
      { stage: "C4", state: "uncertain" },
    ],
  };
}

it("lets a reloaded held call request one quote, then requires explicit approval", async () => {
  reloadHeldCall();
  await mount();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.querySelector('[data-stage="C2"] small')?.textContent).toBe(
    "Done",
  );
  await act(async () => vi.advanceTimersByTimeAsync(12000));
  await flush();
  expect(calls.filter(({ init }) => init.method === "POST")).toHaveLength(0);
  const review = button("Review and continue analysis");
  await act(async () => {
    review.click();
    review.click();
  });
  await flush();
  const quotes = calls.filter(({ path }) => path.endsWith("/plan/quote"));
  expect(quotes).toHaveLength(1);
  expect(quotes[0].path).toBe(
    `/v1/conversation/acquisition/submissions/${submissionId}/plan/quote`,
  );
  expect(quotes[0].init.method).toBe("POST");
  expect(quotes[0].init.body).toBeUndefined();
  expect(container.textContent).not.toContain(plan.cost_label);
  expect(container.textContent).not.toContain(plan.stages[0].provider);
  expect(container.textContent).not.toContain(plan.stages[0].model);
  expect(container.textContent).toContain(plan.stages[0].privacy_notice);
  expect(button("Continue analysis").disabled).toBe(false);
  await click("Continue analysis");
  const starts = calls.filter(
    ({ path, init }) => path.endsWith("/plan") && init.method === "POST",
  );
  expect(starts).toHaveLength(1);
  expect(localStorage.getItem("ac.xray.submission.v1")).toBe(submissionId);
  expect(container.querySelector("audio")?.getAttribute("src")).toContain(
    `/submissions/${submissionId}/source`,
  );
  expect(starts[0].path).toBe(
    `/v1/conversation/acquisition/submissions/${submissionId}/plan`,
  );
  expect(JSON.parse(String(starts[0].init.body))).toEqual({
    plan_id: plan.id,
    plan_fingerprint: plan.plan_fingerprint,
    privacy_revision: plan.privacy_revision,
    accepted: true,
  });
  expect(calls.filter(({ init }) => init.method === "PUT")).toHaveLength(0);
  expect(
    calls.filter(
      ({ path, init }) => path.endsWith("/session") && init.method === "POST",
    ),
  ).toHaveLength(0);
});

it("keeps a reloaded held call, with no minutes shown, when a new quote is denied", async () => {
  reloadHeldCall();
  quoteFailure = { status: 409, body: { detail: "private-provider-context" } };
  await mount();
  expect(container.textContent).not.toContain("Remaining analysis time");
  await click("Review and continue analysis");
  // Said by the call's own screen, with the way on in its foot: no card lies
  // over the steps.
  const screen = container.querySelector('[aria-label="Analysis progress"]')!;
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
  const alert = screen.querySelector('[role="alert"]');
  expect(alert?.querySelector("h2")?.textContent).toBeTruthy();
  expect(screen.querySelector('[data-stage="C2"]')).toBeNull();
  expect(
    screen.querySelectorAll('[data-sx-feature="analysis_studio_error"]'),
  ).toHaveLength(1);
  expect(alert?.textContent).not.toContain("private-provider-context");
  expect(localStorage.getItem("ac.xray.submission.v1")).toBe(submissionId);
  expect(container.querySelector("audio")?.getAttribute("src")).toContain(
    `/submissions/${submissionId}/source`,
  );
  expect(container.textContent).not.toContain("Remaining analysis time");
  expect(calls.filter(({ path }) => path.endsWith("/plan/quote"))).toHaveLength(
    1,
  );
  expect(
    calls.filter(
      ({ path, init }) => path.endsWith("/plan") && init.method === "POST",
    ),
  ).toHaveLength(0);
  expect(calls.filter(({ init }) => init.method === "PUT")).toHaveLength(0);
});

it("keeps an expired held quote explicit and does not accept it", async () => {
  reloadHeldCall();
  vi.setSystemTime(new Date(4102444800 * 1000 + 1_000));
  await mount();
  await click("Review and continue analysis");
  await flush();

  expect(container.textContent).toContain("This step is available until");
  expect(button("Continue analysis").disabled).toBe(true);
  expect(
    calls.filter(
      ({ path, init }) => path.endsWith("/plan") && init.method === "POST",
    ),
  ).toHaveLength(0);
});

it("disables recovery for a reloaded held call while analysis is paused", async () => {
  reloadHeldCall();
  analysisPaused = true;
  await mount();
  expect(button("Review and continue analysis").disabled).toBe(true);
  await click("Review and continue analysis");
  expect(calls.filter(({ init }) => init.method === "POST")).toHaveLength(0);
});

it.each([
  {
    reason: "a later uncertain transcription",
    state: "held",
    stages: [
      { stage: "C2", state: "completed" },
      { stage: "C2", state: "uncertain" },
    ],
  },
  { reason: "no completed transcription", state: "held", stages: [] },
  {
    reason: "processing that is still active",
    state: "active",
    stages: [
      { stage: "C2", state: "completed" },
      { stage: "C4", state: "running" },
    ],
  },
])("does not offer held recovery with $reason", async ({ state, stages }) => {
  reloadHeldCall();
  progressOverride = {
    ...progress,
    state,
    local_state: "completed",
    has_report: false,
    automatic_progression: true,
    stages,
  };
  await mount();
  expect(container.textContent).not.toContain("Review and continue analysis");
  expect(calls.filter(({ init }) => init.method === "POST")).toHaveLength(0);
});

it.each(["failed", "cancelled"])(
  "keeps a %s source check static and never claims a transcript",
  async (state) => {
    existing = true;
    localStorage.setItem("ac.xray.submission.v1", submissionId);
    progressOverride = {
      ...progress,
      state,
      local_state: state,
      has_report: false,
      stages: [],
    };
    await mount();
    expect(container.querySelector('[role="status"] h3')?.textContent).toBe(
      "Your call needs attention",
    );
    expect(
      container.querySelector('[data-phase][data-paused="true"]'),
    ).not.toBeNull();
    expect(container.textContent).not.toContain(
      "The transcript is saved with this call",
    );
  },
);

it("lets a guest analyse another call after a failed call without clearing its resume pointer", async () => {
  existing = true;
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  progressOverride = {
    ...progress,
    state: "failed",
    local_state: "failed",
    has_report: false,
    stages: [],
  };
  await mount();

  expect(button("Analyse another call")).toBeDefined();
  await click("Analyse another call");

  expect(
    container.querySelector<HTMLInputElement>('input[type="file"]')?.disabled,
  ).toBe(false);
  expect(localStorage.getItem("ac.xray.submission.v1")).toBe(submissionId);
  expect(container.querySelector("audio")).toBeNull();
  expect(calls.filter(({ init }) => init.method === "PUT")).toHaveLength(0);
});

it("keeps an uncertain transcription honest about missing completed work", async () => {
  existing = true;
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  progressOverride = {
    ...progress,
    state: "held",
    local_state: "completed",
    has_report: false,
    stages: [{ stage: "C2", state: "uncertain" }],
  };
  await mount();
  expect(container.querySelector('[data-stage="C2"] small')?.textContent).toBe(
    "Paused",
  );
  expect(container.textContent).not.toContain(
    "The transcript is saved with this call",
  );
  expect(container.textContent).not.toContain("Review and continue analysis");
  expect(
    calls.some(
      (call) => call.path.endsWith("/plan") && call.init.method === "POST",
    ),
  ).toBe(false);
});

it("describes completed C4 chunks as saved work without claiming the entire stage is finished", async () => {
  existing = true;
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  progressOverride = {
    ...progress,
    state: "active",
    local_state: "completed",
    has_report: false,
    automatic_progression: true,
    stages: [
      { stage: "C2", state: "completed" },
      { stage: "C4", state: "uncertain" },
      { stage: "C4", state: "completed" },
    ],
  };
  await mount();
  expect(container.querySelector('[data-stage="C4"] small')?.textContent).toBe(
    "Work saved",
  );
  expect(container.querySelector('svg[data-paused="true"]')).toBeNull();
  // The step's own label says it; no second line repeats it while working.
  expect(container.querySelector('[data-paused="true"]')).toBeNull();
});

it("replays the same upload only after a retry lookup confirms no submission", async () => {
  existing = true;
  failedUpload = true;
  await mount();
  await select();
  await consent();
  await click("Analyse my call");
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  failedUpload = false;
  lookupUnavailable = true;
  const retryStart = calls.length;
  await click("Analyse my call");
  expect(calls[retryStart].path).toBe(
    `/v1/conversation/acquisition/submissions/${submissionId}`,
  );
  const puts = calls.filter((call) => call.init.method === "PUT");
  expect(puts).toHaveLength(2);
  expect(puts[0].path).toBe(puts[1].path);
  expect(puts[0].init.headers).toEqual(puts[1].init.headers);
});

it("recovers a committed upload after a lost response and a 31-minute wait without another PUT or plan", async () => {
  existing = true;
  failedUpload = true;
  progressOverride = {
    ...progress,
    state: "active",
    automatic_progression: true,
    stages: [{ stage: "C2", state: "queued" }],
  };
  await mount();
  await select();
  await consent();
  await click("Analyse my call");
  await act(async () => vi.advanceTimersByTimeAsync(31 * 60_000));
  const retryStart = calls.length;
  await click("Analyse my call");
  expect(calls[retryStart].path).toBe(
    `/v1/conversation/acquisition/submissions/${submissionId}`,
  );
  expect(calls.filter((call) => call.init.method === "PUT")).toHaveLength(1);
  expect(calls.some((call) => call.path.endsWith("/plan/quote"))).toBe(false);
  expect(
    calls.some(
      (call) => call.path.endsWith("/plan") && call.init.method === "POST",
    ),
  ).toBe(false);
  expect(container.querySelector('[data-stage="C2"] small')?.textContent).toBe(
    "Queued",
  );
});

it.each(["mismatch", "denied", "malformed", "unavailable"])(
  "does not replay upload when retry reconciliation is %s",
  async (failure) => {
    existing = true;
    failedUpload = true;
    await mount();
    await select();
    await consent();
    await click("Analyse my call");
    if (failure === "mismatch")
      progressOverride = { ...progress, source_sha256: "a".repeat(64) };
    else if (failure === "malformed") progressOverride = { state: "active" };
    else if (failure === "denied") savedSubmissionUnauthorized = true;
    else {
      const original = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation(async (path, init) =>
        String(path).endsWith(`/submissions/${submissionId}`)
          ? response({}, 503)
          : original(path, init),
      );
    }
    await click("Analyse my call");
    expect(calls.filter((call) => call.init.method === "PUT")).toHaveLength(1);
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(
      calls.some(
        (call) => call.path.endsWith("/plan") && call.init.method === "POST",
      ),
    ).toBe(false);
  },
);

it("reload fetches the retained call and refuses a mismatched report", async () => {
  existing = true;
  accepted = true;
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  reportBody = { ...envelope, recording_id: submissionId };
  await mount();
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).toBeNull();
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(calls.some((call) => call.init.method === "PUT")).toBe(false);
});

it("opens account access from a withheld report insight without another upload", async () => {
  existing = true;
  accepted = true;
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  const previewSections = Object.fromEntries(
    [
      "strengths",
      "improvements",
      "missed_opportunities",
      "objection_analysis",
      "closing_analysis",
      "golden_moments",
      "prospect_interpretations",
      "rewatch",
      "ethics_notes",
    ].map((key) => {
      const content = envelope.report.content as Record<string, unknown>;
      const overview = content.overview as Record<string, unknown>;
      const visible = ((content[key] ?? overview[key]) as unknown[]).length;
      const hidden = key === "strengths" || visible > 1 ? 1 : 0;
      return [
        key,
        {
          visible_count: visible,
          total_count: visible + hidden,
          hidden_count: hidden,
        },
      ];
    }),
  );
  reportBody = {
    ...envelope,
    report: {
      ...envelope.report,
      preview: { version: "guest-findings-v1", sections: previewSections },
    },
  };
  await mount();
  // Withheld findings show only a count and the sign-in action.
  await click("Unlock with a free account");
  expect(navigateToAccount).toHaveBeenCalledWith("/login");
  expect(calls.some((call) => call.init.method === "PUT")).toBe(false);
  expect(localStorage.getItem("ac.xray.submission.v1")).toBe(submissionId);
});

it.each([true, false])(
  "keeps the report available without a personal save when returning is %s",
  async (returning) => {
    existing = true;
    claimed = returning;
    accepted = true;
    claimEnabled = false;
    localStorage.setItem("ac.xray.submission.v1", submissionId);
    await mount();
    expect(container.textContent).not.toContain("Save to my account");
    expect(container.textContent).not.toContain("Sign in to save");
    expect(calls.some((c) => c.path.endsWith("/claim"))).toBe(false);
    expect(calls.some((c) => c.path.endsWith("/report"))).toBe(true);
  },
);
it("login return offers an explicit claim before reading the saved report", async () => {
  existing = true;
  claimed = true;
  accepted = true;
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  expect(container.textContent).toContain("Save to my account");
  expect(calls.some((call) => call.path.endsWith("/claim"))).toBe(false);
  expect(calls.some((call) => call.path.endsWith("/report"))).toBe(false);
  await click("Save to my account");
  expect(calls.filter((call) => call.path.endsWith("/claim"))).toHaveLength(1);
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).not.toBeNull();
});

it("opens an explicitly selected account call despite an unrelated guest claim", async () => {
  existing = true;
  claimed = true;
  accepted = true;
  localStorage.setItem("ac.xray.submission.v1", recordingId);
  window.history.replaceState(null, "", `/?call=${submissionId}`);
  await mount();
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).not.toBeNull();
  expect(container.textContent).not.toContain("Save to my account");
  expect(calls.some((call) => call.path.endsWith("/claim"))).toBe(false);
  expect(calls.some((call) => call.init.method === "PUT")).toBe(false);
  expect(localStorage.getItem("ac.xray.submission.v1")).toBe(submissionId);
  await click("Analyse another call");
  expect(new URLSearchParams(window.location.search).has("call")).toBe(false);
  expect(container.querySelector('input[type="file"]')).not.toBeNull();
});

it("keeps report audio in the fixed dock without remounting the saved source", async () => {
  existing = true;
  claimed = true;
  accepted = true;
  window.history.replaceState(null, "", `/?call=${submissionId}`);
  await mountWithAccountAccess();
  expect(
    container.querySelector(
      '[aria-label="Sales XRay navigation"] [aria-current="page"]',
    )?.textContent,
  ).toBe(CALLS_PAGE_NAME);
  // The phone names the page: a report, not "New analysis" or "Calls".
  expect(container.querySelector("[data-page-title]")?.textContent).toBe(
    "Report",
  );
  const savedAudio = container.querySelector(
    '[aria-label="Call audio player"] audio',
  );
  const source = savedAudio?.getAttribute("src");
  expect(source).toContain(`/submissions/${submissionId}/source`);
  expect(container.querySelector("#acquisition-saved-audio audio")).toBeNull();
  expect(container.querySelectorAll("audio")).toHaveLength(1);
  expect(
    container.querySelector('[aria-label="Seek recording"]'),
  ).not.toBeNull();
  expect(container.querySelector('[aria-label="Call audio player"]')).toBe(
    savedAudio?.closest('[aria-label="Call audio player"]'),
  );
  expect(savedAudio?.getAttribute("src")).toBe(source);
  // A saved call opens straight on the three-part Report, nothing hidden.
  expect(
    container.querySelector("[data-report-modes]")?.getAttribute("data-view"),
  ).toBe("story");
  expect(
    container.querySelectorAll("[data-report-mode-section][hidden]"),
  ).toHaveLength(0);
  expect(
    [
      ...container.querySelectorAll<HTMLAnchorElement>(
        '[aria-label="Explore your sales report"] a',
      ),
    ].map((link) => link.getAttribute("aria-label")),
  ).toEqual(["Overview & Score", "AI Coaching Score", "Final Call Outcome"]);
  const play = vi
    .spyOn(HTMLMediaElement.prototype, "play")
    .mockResolvedValue(undefined);
  await clickReportSection("Final Call Outcome");
  expect(
    container
      .querySelector('[data-report-mode-section="outcome"]')
      ?.hasAttribute("hidden"),
  ).toBe(false);
  // Prospect's Information is its own section now, not part of the Report.
  expect(container.querySelector("[data-prospect-snapshot]")).toBeNull();
  const prospectSource = envelope.report.content.strengths[0].evidence[0];
  // The play chip shows its time; its accessible name says what it plays.
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        `[aria-label="Play ${formatClock(prospectSource.start_ms)}: Biggest strength"]`,
      )!
      .click(),
  );
  await flush();
  expect((savedAudio as HTMLAudioElement).currentTime).toBe(
    prospectSource.start_ms / 1000,
  );
  expect(play).toHaveBeenCalledOnce();
  await clickReportSection("AI Coaching Score");
  expect(
    container.querySelector('[aria-label="Call audio player"] audio'),
  ).toBe(savedAudio);
  expect(savedAudio?.getAttribute("src")).toBe(source);
  expect(calls.some((call) => call.init.method === "PUT")).toBe(false);
  expect(calls.some((call) => call.path.endsWith("/accept"))).toBe(false);
});

it("stops an excerpt at its cited end and lets the dock resume the full call", async () => {
  existing = true;
  claimed = true;
  accepted = true;
  // The classic Reading view keeps every original clip control.
  window.history.replaceState(null, "", `/?call=${submissionId}&view=reading`);
  await mount();
  const audio = container.querySelector<HTMLAudioElement>(
    '[aria-label="Call audio player"] audio',
  )!;
  let paused = true;
  let currentTime = 0;
  Object.defineProperty(audio, "paused", {
    configurable: true,
    get: () => paused,
  });
  Object.defineProperty(audio, "currentTime", {
    configurable: true,
    get: () => currentTime,
    set: (value: number) => {
      currentTime = value;
    },
  });
  const play = vi
    .spyOn(HTMLMediaElement.prototype, "play")
    .mockImplementation(async () => {
      paused = false;
      audio.dispatchEvent(new Event("play"));
    });
  const pause = vi
    .spyOn(HTMLMediaElement.prototype, "pause")
    .mockImplementation(() => {
      paused = true;
      audio.dispatchEvent(new Event("pause"));
    });
  const evidence = envelope.report.content.strengths[0].evidence[0];
  const excerpt = container.querySelector<HTMLButtonElement>(
    `[aria-label="Play source moment, ${spokenClipRange(evidence.start_ms, evidence.end_ms)}"]`,
  )!;

  await act(async () => excerpt.click());
  await flush();
  expect(currentTime).toBe(evidence.start_ms / 1000);
  expect(paused).toBe(false);
  expect(play).toHaveBeenCalledOnce();

  currentTime = evidence.end_ms / 1000;
  await act(async () => audio.dispatchEvent(new Event("timeupdate")));
  await flush();
  expect(paused).toBe(true);
  expect(pause).toHaveBeenCalledOnce();

  const fullCallPlay = container.querySelector<HTMLButtonElement>(
    '[aria-label="Play recording"]',
  )!;
  await act(async () => fullCallPlay.click());
  await flush();
  expect(play).toHaveBeenCalledTimes(2);
  expect(paused).toBe(false);

  currentTime = evidence.end_ms / 1000 + 1;
  await act(async () => audio.dispatchEvent(new Event("timeupdate")));
  await flush();
  expect(paused).toBe(false);
  expect(pause).toHaveBeenCalledOnce();

  const contextual = container.querySelector<HTMLButtonElement>(
    'button[aria-label^="Play with context, 00:01 to 00:03"]',
  );
  expect(contextual?.getAttribute("aria-label")).toContain("00:01 to 00:03");
  await act(async () => contextual?.click());
  await flush();
  expect(currentTime).toBe(1);
  expect(paused).toBe(false);
  expect(play).toHaveBeenCalledTimes(3);

  currentTime = 3.3;
  await act(async () => audio.dispatchEvent(new Event("timeupdate")));
  await flush();
  expect(currentTime).toBe(3.3);
  expect(paused).toBe(true);
  expect(pause).toHaveBeenCalledTimes(2);

  await act(async () => fullCallPlay.click());
  await flush();
  expect(play).toHaveBeenCalledTimes(4);
  expect(paused).toBe(false);
  currentTime = 4.2;
  await act(async () => audio.dispatchEvent(new Event("timeupdate")));
  await flush();
  expect(paused).toBe(false);
  expect(pause).toHaveBeenCalledTimes(2);
});

it("toggles every visible clip control against the one shared player", async () => {
  existing = true;
  claimed = true;
  accepted = true;
  // The classic Reading view keeps every original clip control.
  window.history.replaceState(null, "", `/?call=${submissionId}&view=reading`);
  await mount();
  const audio = container.querySelector<HTMLAudioElement>(
    '[aria-label="Call audio player"] audio',
  )!;
  let paused = true;
  let currentTime = 0;
  Object.defineProperty(audio, "paused", {
    configurable: true,
    get: () => paused,
  });
  Object.defineProperty(audio, "currentTime", {
    configurable: true,
    get: () => currentTime,
    set: (value: number) => {
      currentTime = value;
    },
  });
  const play = vi
    .spyOn(HTMLMediaElement.prototype, "play")
    .mockImplementation(async () => {
      paused = false;
      audio.dispatchEvent(new Event("play"));
    });
  const pause = vi
    .spyOn(HTMLMediaElement.prototype, "pause")
    .mockImplementation(() => {
      paused = true;
      audio.dispatchEvent(new Event("pause"));
    });
  const tick = async (seconds: number) => {
    currentTime = seconds;
    await act(async () => audio.dispatchEvent(new Event("timeupdate")));
    await flush();
  };
  const press = async (target: HTMLButtonElement | null) => {
    expect(target).not.toBeNull();
    await act(async () => target!.click());
    await flush();
  };
  // Keep = 00:02.5–00:03.3 and Change = 00:01.0–00:02.2; the saved context
  // range 00:01.0–00:03.3 overlaps both.
  const keep = envelope.report.content.strengths[0].evidence[0];
  const change = envelope.report.content.improvements[0].evidence[0];
  const control = (verb: "Play" | "Pause", item: typeof keep) =>
    container.querySelector<HTMLButtonElement>(
      `[aria-label="${verb} source moment, ${spokenClipRange(item.start_ms, item.end_ms)}"]`,
    );

  // Keep is a valid 800 ms clip: shown as a location, never "00:02–00:03"
  // or "00:02–00:02", while its canonical milliseconds still bound playback.
  expect(control("Play", keep)?.textContent).toContain(
    "at 00:02 · under 1 second",
  );
  expect(container.textContent).not.toMatch(/(\d\d:\d\d)–\1/);
  await press(control("Play", keep));
  expect(currentTime).toBe(keep.start_ms / 1000);
  expect(control("Pause", keep)?.getAttribute("aria-pressed")).toBe("true");
  expect(control("Pause", keep)?.textContent).toContain("Pause");
  // Only the clip that started playback claims it.
  expect(control("Play", change)).not.toBeNull();

  // Pausing mid-clip keeps the position; the same control resumes in place.
  await tick(2.9);
  await press(control("Pause", keep));
  expect(pause).toHaveBeenCalledOnce();
  expect(paused).toBe(true);
  expect(currentTime).toBe(2.9);
  expect(control("Play", keep)?.getAttribute("aria-pressed")).toBe("false");
  await press(control("Play", keep));
  expect(play).toHaveBeenCalledTimes(2);
  expect(currentTime).toBe(2.9);
  expect(control("Pause", keep)).not.toBeNull();

  // The cited end stops playback; the next press restarts at the cited start.
  await tick(keep.end_ms / 1000);
  expect(paused).toBe(true);
  expect(control("Play", keep)).not.toBeNull();
  await press(control("Play", keep));
  expect(currentTime).toBe(keep.start_ms / 1000);
  expect(play).toHaveBeenCalledTimes(3);

  // Full-recording play from the dock releases clip ownership.
  await press(control("Pause", keep));
  const dockPlay = container.querySelector<HTMLButtonElement>(
    '[aria-label="Call audio player"] button[aria-label="Play recording"]',
  );
  await press(dockPlay);
  expect(paused).toBe(false);
  await tick(2.9);
  expect(control("Play", keep)).not.toBeNull();
  expect(container.querySelector('[data-clip-playing="true"]')).toBeNull();

  // Context playback is its own clip: its control pauses the same element.
  await press(
    container.querySelector<HTMLButtonElement>(
      'button[aria-label^="Play with context,"]',
    ),
  );
  expect(currentTime).toBe(1);
  const contextPause = container.querySelector<HTMLButtonElement>(
    'button[aria-label^="Pause context playback,"]',
  );
  expect(contextPause?.getAttribute("aria-pressed")).toBe("true");
  expect(control("Play", change)).not.toBeNull();
  await press(contextPause);
  expect(paused).toBe(true);
  expect(currentTime).toBe(1);
});

it("keeps the current evidence stop boundary when contextual playback revalidation fails", async () => {
  existing = true;
  claimed = true;
  accepted = true;
  // The classic Reading view keeps every original clip control.
  window.history.replaceState(null, "", `/?call=${submissionId}&view=reading`);
  await mount();
  const audio = container.querySelector<HTMLAudioElement>(
    '[aria-label="Call audio player"] audio',
  )!;
  let currentTime = 0;
  let paused = true;
  Object.defineProperty(audio, "paused", {
    configurable: true,
    get: () => paused,
  });
  Object.defineProperty(audio, "currentTime", {
    configurable: true,
    get: () => currentTime,
    set: (value: number) => {
      currentTime = value;
    },
  });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => {
    paused = false;
  });
  const pause = vi
    .spyOn(HTMLMediaElement.prototype, "pause")
    .mockImplementation(() => {
      paused = true;
    });
  const exactEvidence = envelope.report.content.improvements[0].evidence[0];
  const exactButton = container.querySelector<HTMLButtonElement>(
    `[aria-label="Play source moment, ${spokenClipRange(exactEvidence.start_ms, exactEvidence.end_ms)}"]`,
  );
  expect(exactButton).not.toBeNull();
  await act(async () => exactButton?.click());
  expect(currentTime).toBe(exactEvidence.start_ms / 1000);
  expect(paused).toBe(false);

  const contextualButton = container.querySelector<HTMLButtonElement>(
    'button[aria-label^="Play with context,"]',
  );
  expect(contextualButton).not.toBeNull();
  const revalidate = vi
    .spyOn(sourcePlaybackContext, "revalidateContextualSourcePlayback")
    .mockReturnValue(null);
  await act(async () => contextualButton?.click());
  revalidate.mockRestore();
  expect(container.textContent).toContain(
    "This transcript context no longer matches the saved report",
  );
  expect(currentTime).toBe(exactEvidence.start_ms / 1000);
  expect(paused).toBe(false);

  currentTime = exactEvidence.end_ms / 1000;
  await act(async () => audio.dispatchEvent(new Event("timeupdate")));
  await flush();
  expect(paused).toBe(true);
  expect(pause).toHaveBeenCalledOnce();
});

it("does not expose a report when an explicit call selector is denied", async () => {
  existing = true;
  claimed = true;
  accepted = true;
  lookupUnavailable = true;
  window.history.replaceState(null, "", `/?call=${submissionId}`);
  await mount();
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).toBeNull();
  expect(container.textContent).toContain("Saved call unavailable");
  // One calm card that starts with its title (no small caps "SAVED CALL" label).
  expect(
    container.querySelector('[aria-labelledby="existing-call-entry-heading"]')
      ?.textContent,
  ).toMatch(/^Saved call unavailable/);
  expect(calls.some((call) => call.path.endsWith("/report"))).toBe(false);
  expect(calls.some((call) => call.path.endsWith("/claim"))).toBe(false);
});

it("requires explicit deletion and waits for server acceptance", async () => {
  existing = true;
  accepted = true;
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  localStorage.setItem(`ac.xray.facts.v1:${submissionId}`, "{}");
  localStorage.setItem(`ac.xray.speakers.v1:${submissionId}`, "{}");
  localStorage.setItem(
    `ac.xray.promises-done.v1:${submissionId}`,
    '["s1:I will send the fictional brochure."]',
  );
  // What this device keeps of Calls for the next start of the app.
  const row = (id: string) => ({ id, ready: true, needsReview: false });
  keepData("me", "calls:reports", {
    rows: [row(submissionId), row("another-call")],
    complete: true,
    counts: { calls: 2, ready: 2, needs: 0 },
  });
  await mount();
  await click("Delete call");
  expect(calls.some((call) => call.init.method === "DELETE")).toBe(false);
  await click("Delete recording and report");
  expect(keptNow("me", "calls:reports")).toEqual({
    rows: [row("another-call")],
    complete: true,
    counts: { calls: 1, ready: 1, needs: 0 },
  });
  expect(localStorage.getItem("ac.xray.submission.v1")).toBeNull();
  expect(localStorage.getItem(`ac.xray.facts.v1:${submissionId}`)).toBeNull();
  expect(
    localStorage.getItem(`ac.xray.speakers.v1:${submissionId}`),
  ).toBeNull();
  expect(
    localStorage.getItem(`ac.xray.promises-done.v1:${submissionId}`),
  ).toBeNull();
  expect(container.textContent).toContain("Deletion requested");
});

it("keeps an explicit deletion-only recovery when a saved call is unavailable", async () => {
  existing = true;
  lookupUnavailable = true;
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  await mount();
  expect(
    container.querySelector('[aria-label="Sales call report"]'),
  ).toBeNull();
  expect(container.textContent).toContain("Saved call unavailable");
  expect(container.textContent).not.toContain(envelope.report.content.summary);
  await click("Delete call");
  expect(calls.some((call) => call.init.method === "DELETE")).toBe(false);
  await click("Delete recording and report");
  expect(
    calls.some(
      (call) =>
        call.init.method === "DELETE" &&
        call.path.endsWith(`/submissions/${submissionId}`),
    ),
  ).toBe(true);
  expect(localStorage.getItem("ac.xray.submission.v1")).toBeNull();
  expect(container.textContent).toContain("Deletion requested");
});

it("can forget a saved selector when owner-authorized deletion is denied", async () => {
  existing = true;
  lookupUnavailable = true;
  deletionDenied = true;
  localStorage.setItem("ac.xray.submission.v1", submissionId);
  localStorage.setItem(`ac.xray.facts.v1:${submissionId}`, "{}");
  localStorage.setItem(`ac.xray.speakers.v1:${submissionId}`, "{}");
  localStorage.setItem(`ac.xray.promises-done.v1:${submissionId}`, "[]");
  await mount();
  await click("Delete call");
  await click("Delete recording and report");
  expect(localStorage.getItem("ac.xray.submission.v1")).toBe(submissionId);
  expect(localStorage.getItem(`ac.xray.facts.v1:${submissionId}`)).toBe("{}");
  expect(localStorage.getItem(`ac.xray.speakers.v1:${submissionId}`)).toBe(
    "{}",
  );
  expect(localStorage.getItem(`ac.xray.promises-done.v1:${submissionId}`)).toBe(
    "[]",
  );
  expect(button("Forget this saved call on this device")).toBeDefined();
  await click("Forget this saved call on this device");
  expect(localStorage.getItem("ac.xray.submission.v1")).toBeNull();
  expect(container.textContent).toContain("Add a call to review");
  expect(
    container.querySelector<HTMLInputElement>('input[type="file"]')?.disabled,
  ).toBe(false);
});

it("a page's own + (the Leads header on a computer) opens the same Add sheet (Dipak's handoff, item 41)", async () => {
  await mount();
  const signedIn = container.querySelector(
    'button[aria-label="Add a lead, a call or a task"]',
  );
  await act(async () => {
    window.dispatchEvent(new Event(OPEN_ADD_EVENT));
  });
  const addCall = Array.from(
    document.querySelectorAll<HTMLAnchorElement>("dialog a"),
  ).find((link) => link.textContent?.includes("Add a call"));
  // Signed out there is no Add sheet to open.
  expect(addCall?.getAttribute("href") ?? null).toBe(
    signedIn ? "/analysis/new" : null,
  );
});

it("says call analysis isn't on yet where no minutes were ever given, never 'exhausted'", () => {
  const none = {
    allowance_seconds: 0,
    committed_seconds: 0,
    available_seconds: 0,
  };
  expect(remainingAllowanceLabel(none, null, false)).toBe(
    "Call analysis isn't on for your account yet.",
  );
  expect(remainingAllowanceLabel(none, null, false, "member")).toBe(
    "Call analysis isn't on for this organisation yet. Ask your owner.",
  );
  expect(remainingAllowanceLabel(none, null, false, "payer")).toBe(
    "Call analysis isn't on for this organisation yet.",
  );
  // Minutes given and all used: the out-of-minutes notice says so, not this line.
  expect(
    remainingAllowanceLabel(
      { allowance_seconds: 600, committed_seconds: 600, available_seconds: 0 },
      null,
      false,
      "member",
    ),
  ).toBeNull();
});

it("knows the minutes limit, and sends Get more minutes to Plan & billing's Add minutes (issue 243)", () => {
  expect(ADD_MINUTES_HREF).toBe("/settings/plan#add-minutes");
  expect(
    minutesLimitError(
      new AcquisitionError(403, "trial_allowance_insufficient"),
    ),
  ).toBe(true);
  expect(minutesLimitError(new AcquisitionError(403, "plan_permission"))).toBe(
    false,
  );
  expect(minutesLimitError("Something else")).toBe(false);
});
