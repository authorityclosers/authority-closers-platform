// @vitest-environment happy-dom
import React from "react";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { describe, afterEach, beforeEach, expect, it, vi } from "vitest";

import { keptAccess, rememberAccess, startAgainForTests } from "./last-access";
import { StandaloneStudio } from "./standalone-studio";
import { readSalesXrayWorkspaces } from "./sales-xray-workspaces";

// Keep the existing identity/profile chooser cases isolated from the directory.
// The real directory and automatic Personal selection have their own integration tests.
vi.mock("./sales-xray-workspaces", async (original) => ({
  ...(await original<typeof import("./sales-xray-workspaces")>()),
  readSalesXrayWorkspaces: vi.fn(),
}));
import { AppSession } from "./app-session";
import { usePendingAnalysis } from "./pending-analysis";
import { useWorkspaceAccess } from "./workspace-access";

let authSelectedFile: { name: string; size: number } | null = null;
let authPending: ReturnType<typeof usePendingAnalysis> = null;
let pathname = "/";
vi.mock("./account-auth", () => ({
  AccountAuth: ({
    selectedFile,
    onAuthenticated,
    onCancel,
  }: {
    selectedFile: { name: string; size: number } | null;
    onAuthenticated: () => void;
    onCancel?: (selectedFile: { name: string; size: number }) => void;
  }) => {
    authPending = usePendingAnalysis();
    authSelectedFile = selectedFile;
    return (
      <section data-testid="inline-account-auth">
        <span>{selectedFile?.name ?? "No selected file"}</span>
        <button type="button" onClick={onAuthenticated}>
          Complete sign in
        </button>
        {selectedFile && onCancel && (
          <button type="button" onClick={() => onCancel(selectedFile)}>
            Back to your call
          </button>
        )}
      </section>
    );
  },
}));
vi.mock("./profile-menu", () => ({
  PROFILE_UPDATED_EVENT: "sales-xray:profile-updated",
  ProfileMenu: () => null,
}));
// Call capture setup, the permissions checklist and the recording check have their own tests;
// these count the session's own reads.
vi.mock("./capture-setup/capture-setup-gate", () => ({
  CaptureSetupGate: () => null,
}));
vi.mock("./capture-setup/permissions-gate", () => ({
  PermissionsGate: () => null,
}));
vi.mock("./capture-setup/recording-check", () => ({
  RecordingLine: () => null,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("./shell/page-skeleton", () => ({
  PageSkeleton: ({ variant }: { variant: string }) => (
    <div data-testid="page-skeleton" data-variant={variant} />
  ),
}));
vi.mock("./acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="acquisition-shell">{children}</div>
  ),
}));

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const personId = "person-1";
const sessionId = "session-1";
const firstTenantId = "tenant-1";
const secondTenantId = "tenant-2";

function workspaceChoices(selected_tenant_id: string | null = null) {
  return {
    person_id: personId,
    session_id: sessionId,
    selected_tenant_id,
    workspaces: [
      { tenant_id: firstTenantId, name: "Synthetic Sales Academy" },
      { tenant_id: secondTenantId, name: "Second Synthetic Academy" },
    ],
  };
}

function response(body: unknown, status = 200) {
  if (body && typeof body === "object" && "workspaces" in body) {
    const choices = body as ReturnType<typeof workspaceChoices>;
    vi.mocked(readSalesXrayWorkspaces).mockResolvedValueOnce({
      selected_tenant_id: choices.selected_tenant_id,
      workspaces: choices.workspaces.map((item) => ({
        ...item,
        kind: "organisation",
        role: "member",
        sales_xray_enabled: true,
      })),
    });
  }
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

let root: Root;
let container: HTMLDivElement;
let fetchMock: ReturnType<typeof vi.fn>;
// What the signed-in account's consent read answers (see the stub below).
let consentStatus: "current" | "renewal_required" = "current";

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** Page outlines arrive with their page's own code (next/dynamic): waits up to
 *  3 s, as a cold import took about 930 ms on ac (Leads 2, 8 Nov 2026), past the
 *  old 500 ms. It returns once the outline is drawn, so a warm run is no slower. */
async function outline(selector: string) {
  for (
    let tries = 0;
    tries < 300 && !container.querySelector(selector);
    tries++
  )
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
}

async function mount(openingExistingCall = false) {
  await act(async () =>
    root.render(
      <StandaloneStudio openingExistingCall={openingExistingCall}>
        <div data-testid="call-studio">Conversation studio</div>
      </StandaloneStudio>,
    ),
  );
  await flush();
}

beforeEach(() => {
  vi.mocked(readSalesXrayWorkspaces).mockReset();
  // What the app last confirmed (last-access.ts) belongs to one test only.
  sessionStorage.clear();
  localStorage.clear();
  startAgainForTests();
  pathname = "/";
  consentStatus = "current";
  authSelectedFile = null;
  authPending = null;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  fetchMock = vi.fn();
  // The shell's logo read (organisation workspaces) is outside these access
  // checks; it answers "no logo" and stays out of the recorded calls. So does
  // the Terms card's consent read (consent-renewal.tsx).
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path === "/v1/organisation/branding"
      ? Promise.resolve(response({}, 404))
      : path === "/v1/me/consent"
        ? Promise.resolve(
            Response.json({
              status: consentStatus,
              current_version: "synthetic-terms-v1",
              document: {
                version: "synthetic-terms-v1",
                acknowledgement: "I accept the synthetic terms.",
                terms_path: "/terms",
                privacy_path: "/privacy",
              },
            }),
          )
        : (fetchMock as unknown as typeof fetch)(path, init),
  );
});

function profileRecord(complete = true) {
  return {
    name: complete ? "Synthetic Person" : null,
    email: "person@example.invalid",
    phone_number_e164: complete ? "+12025550123" : null,
    phone_verified: complete,
    profile_complete: complete,
    revision: 1,
  };
}

function noContent() {
  return new Response(null, { status: 204 });
}

function stubObjectUrls() {
  const revokeUrl = vi.fn();
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: vi.fn(() => "blob:synthetic-auth-flow"),
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: revokeUrl,
  });
  return revokeUrl;
}

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("asks a signed-in session for the current Terms, and a signed-out one nothing", async () => {
  consentStatus = "renewal_required";
  fetchMock.mockResolvedValueOnce(response({}, 401));
  await mount();
  expect(container.querySelector('[role="dialog"]')).toBeNull();

  await act(async () => root.unmount());
  container.innerHTML = "";
  root = createRoot(container);
  fetchMock.mockClear();
  fetchMock.mockResolvedValueOnce(response(workspaceChoices(firstTenantId)));
  await mount();
  const dialog = container.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain("I accept the synthetic terms.");
  // The page is still there behind the card.
  expect(container.querySelector('[data-testid="call-studio"]')).not.toBeNull();
});

it("shows a signed-out session the sign-in page and a selected one its screen, without context activation", async () => {
  fetchMock.mockResolvedValueOnce(response({}, 401));
  await mount();
  expect(container.querySelector('[data-testid="call-studio"]')).toBeNull();
  expect(
    container.querySelector('[data-testid="inline-account-auth"]'),
  ).not.toBeNull();
  expect(fetchMock).toHaveBeenCalledWith(
    "/v1/me/workspaces",
    expect.objectContaining({
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
    }),
  );
  expect(fetchMock).toHaveBeenCalledOnce();

  await act(async () => root.unmount());
  container.innerHTML = "";
  root = createRoot(container);
  fetchMock.mockClear();
  fetchMock.mockResolvedValueOnce(response(workspaceChoices(firstTenantId)));
  await mount();
  expect(container.querySelector('[data-testid="call-studio"]')).not.toBeNull();
  expect(fetchMock).toHaveBeenCalledOnce();
});

it.each(["/dashboard/", "/analysis/new/", "/analysis/calls/"])(
  "requires workspace selection on the static-export route %s",
  async (route) => {
    pathname = route;
    fetchMock.mockResolvedValueOnce(response(workspaceChoices()));
    await act(async () =>
      root.render(
        <AppSession>
          <div data-testid="protected-page">Account content</div>
        </AppSession>,
      ),
    );
    await flush();
    expect(
      container.querySelector('[data-testid="protected-page"]'),
    ).toBeNull();
    expect(container.textContent).toContain("Where do you want to work?");
    expect(container.querySelectorAll("button[data-tenant-id]")).toHaveLength(
      2,
    );
    // The places, and whose they are: nothing of a company is read.
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/v1/me/workspaces",
      "/v1/me/sales-xray-profile",
    ]);
  },
);

it("leaves the static-export login route outside the workspace chooser", async () => {
  pathname = "/login/";
  await act(async () =>
    root.render(
      <AppSession>
        <div data-testid="login-page">Sign in</div>
      </AppSession>,
    ),
  );
  await flush();
  expect(container.querySelector('[data-testid="login-page"]')).not.toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("does not announce a confirmed session while access is still pending", async () => {
  const pending = deferred<Response>();
  fetchMock.mockReturnValueOnce(pending.promise);
  await mount();
  // New analysis's own upload screen, busy, while the session is checked.
  await outline('[role="status"][aria-label="Loading New analysis"]');
  expect(
    container.querySelector(
      '[role="status"][aria-label="Loading New analysis"]',
    ),
  ).not.toBeNull();
  expect(container.textContent).not.toContain("Session found");
  pending.resolve(response({}, 401));
  await flush();
  expect(
    container.querySelector('[data-testid="inline-account-auth"]'),
  ).not.toBeNull();
});

it("draws the page's own skeleton while access is checked", async () => {
  // Load the dashboard module before polling the mounted skeleton.
  await import("./dashboard/dashboard-skeleton");
  for (const [path, label] of [
    ["/organisation", "Loading organisation"],
    ["/dashboard", "Loading your dashboard"],
    ["/coaching", "Loading Coaching"],
    ["/settings/team", "Loading settings"],
  ] as const) {
    pathname = path;
    const pending = deferred<Response>();
    fetchMock.mockReturnValueOnce(pending.promise);
    await mount();
    await outline(`[role="status"][aria-label="${label}"]`);
    expect(
      container.querySelector(`[role="status"][aria-label="${label}"]`),
    ).not.toBeNull();
    expect(container.querySelector('[data-testid="page-skeleton"]')).toBeNull();
    await act(async () => root.render(<></>));
  }
  // Four cold imports at up to 3 s each.
}, 15_000);

it("opens Leads on its own outline while access is checked, never the upload screen's", async () => {
  for (const path of ["/leads", "/leads/"]) {
    pathname = path;
    fetchMock.mockReturnValueOnce(deferred<Response>().promise);
    await mount();
    expect(
      container.querySelector('[aria-busy="true"][aria-label="Loading leads"]'),
    ).not.toBeNull();
    // One frame, not one inside another.
    expect(
      container.querySelectorAll('[data-testid="acquisition-shell"]'),
    ).toHaveLength(1);
    expect(container.querySelector('[data-testid="page-skeleton"]')).toBeNull();
    await act(async () => root.render(<></>));
  }
});

it("keeps a requested saved call on a neutral access-check surface", async () => {
  const pending = deferred<Response>();
  fetchMock.mockReturnValueOnce(pending.promise);
  await mount(true);
  await outline('[data-testid="page-skeleton"]');
  expect(
    container.querySelector('[data-testid="page-skeleton"]'),
  ).not.toBeNull();
  expect(container.querySelector('[data-testid="call-studio"]')).toBeNull();
  pending.resolve(response(workspaceChoices(firstTenantId)));
  await flush();
  expect(container.querySelector('[data-testid="call-studio"]')).not.toBeNull();
});

it("never auto-selects a sole workspace and posts only a listed tenant on explicit choice", async () => {
  const choices = {
    ...workspaceChoices(),
    workspaces: [{ tenant_id: firstTenantId, name: "Only Synthetic Academy" }],
  };
  fetchMock.mockResolvedValueOnce(response(choices));
  await mount();
  expect(container.querySelector('[data-testid="call-studio"]')).toBeNull();
  const button = container.querySelector<HTMLButtonElement>(
    `button[data-tenant-id="${firstTenantId}"]`,
  );
  expect(button?.textContent).toContain("Only Synthetic Academy");
  expect(
    fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"),
  ).toHaveLength(0);

  fetchMock.mockResolvedValueOnce(response({ tenant_id: firstTenantId }));
  await act(async () => button?.click());
  await flush();
  const posts = fetchMock.mock.calls.filter(
    ([, init]) => init?.method === "POST",
  );
  expect(posts).toHaveLength(1);
  const [path, init] = posts[0] as [string, RequestInit];
  expect(path).toBe("/v1/context");
  expect(init.credentials).toBe("same-origin");
  expect(JSON.parse(String(init.body))).toEqual({ tenant_id: firstTenantId });
  expect(container.querySelector('[data-testid="call-studio"]')).not.toBeNull();
});

it("dismisses a late context response after unmount", async () => {
  const contextRequest = deferred<Response>();
  fetchMock.mockResolvedValueOnce(response(workspaceChoices()));
  await mount();
  fetchMock.mockReturnValueOnce(contextRequest.promise);
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        `button[data-tenant-id="${firstTenantId}"]`,
      )
      ?.click(),
  );
  expect(container.querySelector('[data-testid="call-studio"]')).toBeNull();
  await act(async () => root.unmount());
  contextRequest.resolve(response({ tenant_id: firstTenantId }));
  await flush();
  expect(container.querySelector('[data-testid="call-studio"]')).toBeNull();
  const contextInit = fetchMock.mock.calls.find(
    ([url]) => url === "/v1/context",
  )?.[1] as RequestInit;
  expect(contextInit.signal).toBeInstanceOf(AbortSignal);
  expect(contextInit.signal?.aborted).toBe(true);
});

it("keeps the studio closed after a forbidden context selection", async () => {
  fetchMock.mockResolvedValueOnce(response(workspaceChoices()));
  await mount();
  fetchMock.mockResolvedValueOnce(
    response({ detail: "sensitive denial" }, 403),
  );
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        `button[data-tenant-id="${secondTenantId}"]`,
      )
      ?.click(),
  );
  await flush();
  expect(container.querySelector('[data-testid="call-studio"]')).toBeNull();
  // Said in that company's own row; the others stay to tap.
  expect(
    container.querySelector(`button[data-tenant-id="${secondTenantId}"]`)
      ?.textContent,
  ).toContain("You can’t open this one");
  expect(container.textContent).not.toContain("sensitive denial");
  expect(
    fetchMock.mock.calls.some(([path]) =>
      String(path).startsWith("/v1/conversation"),
    ),
  ).toBe(false);
});

it("retains the same selected File through sign-in refresh and workspace choice", async () => {
  // Reached signed out, with the app still behind it.
  pathname = "/analysis/sample";
  const createUrl = vi.fn(() => "blob:synthetic-selected-file");
  const revokeUrl = vi.fn();
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: createUrl,
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: revokeUrl,
  });
  const observed: {
    pending: ReturnType<typeof usePendingAnalysis>;
    access: ReturnType<typeof useWorkspaceAccess>;
  } = { pending: null, access: null };
  function StudioProbe() {
    const pending = usePendingAnalysis();
    const access = useWorkspaceAccess();
    useEffect(() => {
      observed.pending = pending;
      observed.access = access;
    }, [pending, access]);
    return (
      <p data-testid="file-name">
        {pending?.selection?.file.name ?? "No file"}
      </p>
    );
  }
  fetchMock.mockResolvedValueOnce(response({}, 401));
  await act(async () =>
    root.render(
      <StandaloneStudio>
        <StudioProbe />
      </StandaloneStudio>,
    ),
  );
  await flush();
  const file = new File([new Uint8Array([1, 2, 3])], "synthetic.wav", {
    type: "audio/wav",
  });
  const queued = new File([new Uint8Array([4, 5, 6])], "queued.wav", {
    type: "audio/wav",
  });
  await act(async () => observed.pending?.addFiles([file, queued]));
  const intentId = authPending?.selection?.intentId;
  expect(authPending?.selection?.file).toBe(file);
  expect(authPending?.stagedFiles[1]).toBe(queued);

  fetchMock.mockResolvedValueOnce(response({}, 503));
  await act(async () => observed.access?.retry());
  await flush();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Workspace access could not be checked",
  );
  expect(authPending?.selection?.file).toBe(file);
  expect(authPending?.stagedFiles[1]).toBe(queued);
  expect(revokeUrl).not.toHaveBeenCalled();

  fetchMock.mockResolvedValueOnce(response(workspaceChoices()));
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((button) => button.textContent?.includes("Try again"))
      ?.click(),
  );
  await flush();
  expect(container.querySelector('[data-testid="file-name"]')).toBeNull();
  expect(revokeUrl).not.toHaveBeenCalled();

  fetchMock.mockResolvedValueOnce(response({ tenant_id: firstTenantId }));
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        `button[data-tenant-id="${firstTenantId}"]`,
      )
      ?.click(),
  );
  await flush();
  expect(observed.pending?.selection?.file).toBe(file);
  expect(observed.pending?.stagedFiles[1]).toBe(queued);
  expect(observed.pending?.selection?.intentId).toBe(intentId);
  expect(observed.access?.context).toEqual({
    personId,
    sessionId,
    tenantId: firstTenantId,
    role: "member",
  });
  expect(createUrl).toHaveBeenCalledOnce();
  expect(revokeUrl).not.toHaveBeenCalled();
});

it("requires account access before analysis and carries the original File through sign-in, profile, and workspace choice", async () => {
  // Reached signed out, with the app still behind it.
  pathname = "/analysis/sample";
  const revokeUrl = stubObjectUrls();
  const observed: {
    pending: ReturnType<typeof usePendingAnalysis>;
    access: ReturnType<typeof useWorkspaceAccess>;
  } = { pending: null, access: null };
  function StudioProbe() {
    const pending = usePendingAnalysis();
    const access = useWorkspaceAccess();
    useEffect(() => {
      observed.pending = pending;
      observed.access = access;
    }, [pending, access]);
    return <p data-testid="studio-probe">{pending?.selection?.file.name}</p>;
  }

  fetchMock.mockResolvedValueOnce(response({}, 401));
  await act(async () =>
    root.render(
      <StandaloneStudio>
        <StudioProbe />
      </StandaloneStudio>,
    ),
  );
  await flush();
  const file = new File(["synthetic-audio"], "private-call.wav", {
    type: "audio/wav",
  });
  const queued = new File(["queued-audio"], "next-call.wav", {
    type: "audio/wav",
  });
  await act(async () => observed.pending?.addFiles([file, queued]));
  const intentId = authPending?.selection?.intentId;
  expect(authPending?.selection?.file).toBe(file);
  expect(container.querySelector('[data-testid="studio-probe"]')).toBeNull();
  expect(
    container.querySelector('[data-testid="inline-account-auth"]'),
  ).not.toBeNull();
  expect(authSelectedFile).toBe(file);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revokeUrl).not.toHaveBeenCalled();

  await act(async () =>
    [
      ...container.querySelectorAll<HTMLButtonElement>(
        '[data-testid="inline-account-auth"] button',
      ),
    ]
      .find((button) => button.textContent === "Back to your call")
      ?.click(),
  );
  expect(
    container.querySelector('[data-testid="inline-account-auth"]'),
  ).toBeNull();
  expect(
    container.querySelector('[data-testid="studio-probe"]'),
  ).not.toBeNull();
  expect(observed.pending?.selection?.file).toBe(file);
  expect(observed.pending?.stagedFiles[1]).toBe(queued);
  expect(revokeUrl).not.toHaveBeenCalled();

  await act(async () => {
    expect(observed.access?.requestAnalysisAccess?.()).toBe(false);
  });
  expect(
    container.querySelector('[data-testid="inline-account-auth"]'),
  ).not.toBeNull();
  expect(authSelectedFile).toBe(file);

  const eligibility = deferred<Response>();
  fetchMock.mockResolvedValueOnce(response(workspaceChoices()));
  fetchMock.mockResolvedValueOnce(response(profileRecord()));
  fetchMock.mockReturnValueOnce(eligibility.promise);
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        '[data-testid="inline-account-auth"] button',
      )
      ?.click(),
  );
  await flush();
  await act(async () =>
    vi.waitFor(() =>
      expect(
        container.querySelector("#account-profile-heading"),
      ).not.toBeNull(),
    ),
  );
  expect(container.textContent).toContain(file.name);
  expect(container.querySelector('[data-testid="studio-probe"]')).toBeNull();
  expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
    "/v1/me/workspaces",
    "/v1/me/workspaces",
    "/v1/me/sales-xray-profile",
    "/v1/me/sales-xray-profile/write-eligibility",
  ]);

  eligibility.resolve(noContent());
  await flush();
  expect(container.querySelector(`#account-profile-heading`)).toBeNull();
  expect(
    container.querySelector(`[data-tenant-id="${firstTenantId}"]`),
  ).not.toBeNull();
  fetchMock.mockResolvedValueOnce(response({ tenant_id: firstTenantId }));
  fetchMock.mockResolvedValueOnce(noContent());
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        `button[data-tenant-id="${firstTenantId}"]`,
      )
      ?.click(),
  );
  await flush();
  expect(observed.pending?.selection?.file).toBe(file);
  expect(observed.pending?.stagedFiles[1]).toBe(queued);
  expect(observed.pending?.selection?.intentId).toBe(intentId);
  expect(observed.access?.requestAnalysisAccess?.()).toBe(true);
  expect(revokeUrl).not.toHaveBeenCalled();
});

it("opens the profile gate after direct sign-in from file selection", async () => {
  // Reached signed out, with the app still behind it.
  pathname = "/analysis/sample";
  stubObjectUrls();
  const observed: { pending: ReturnType<typeof usePendingAnalysis> } = {
    pending: null,
  };
  function StudioProbe() {
    const pending = usePendingAnalysis();
    useEffect(() => {
      observed.pending = pending;
    }, [pending]);
    return <p>{pending?.selection?.file.name}</p>;
  }

  fetchMock.mockResolvedValueOnce(response({}, 401));
  await act(async () =>
    root.render(
      <StandaloneStudio>
        <StudioProbe />
      </StandaloneStudio>,
    ),
  );
  await flush();
  const file = new File(["synthetic-audio"], "direct-sign-in.wav", {
    type: "audio/wav",
  });
  await act(async () => observed.pending?.selectFile(file));
  expect(authSelectedFile).toBe(file);
  expect(
    container.querySelector('[data-testid="inline-account-auth"]'),
  ).not.toBeNull();

  const eligibility = deferred<Response>();
  fetchMock.mockResolvedValueOnce(response(workspaceChoices(firstTenantId)));
  fetchMock.mockResolvedValueOnce(response(profileRecord()));
  fetchMock.mockReturnValueOnce(eligibility.promise);
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        '[data-testid="inline-account-auth"] button',
      )
      ?.click(),
  );
  await flush();
  expect(container.querySelector("#account-profile-heading")).not.toBeNull();
  expect(container.textContent).toContain(file.name);
  expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
    "/v1/me/workspaces",
    "/v1/me/workspaces",
    "/v1/me/sales-xray-profile",
    "/v1/me/sales-xray-profile/write-eligibility",
  ]);
  eligibility.resolve(noContent());
  await flush();
});

it("waits for canonical profile eligibility before an authenticated upload can continue", async () => {
  const revokeUrl = stubObjectUrls();
  const observed: {
    pending: ReturnType<typeof usePendingAnalysis>;
    access: ReturnType<typeof useWorkspaceAccess>;
  } = { pending: null, access: null };
  function StudioProbe() {
    const pending = usePendingAnalysis();
    const access = useWorkspaceAccess();
    useEffect(() => {
      observed.pending = pending;
      observed.access = access;
    }, [pending, access]);
    return <p data-testid="studio-probe">{pending?.selection?.file.name}</p>;
  }
  fetchMock.mockResolvedValueOnce(response(workspaceChoices(firstTenantId)));
  await act(async () =>
    root.render(
      <StandaloneStudio>
        <StudioProbe />
      </StandaloneStudio>,
    ),
  );
  await flush();
  const file = new File(["synthetic-audio"], "account-call.wav", {
    type: "audio/wav",
  });
  fetchMock.mockResolvedValueOnce(response({}, 403));
  await act(async () => observed.pending?.selectFile(file));
  await flush();
  const intentId = observed.pending?.selection?.intentId;
  expect(
    fetchMock.mock.calls.filter(
      ([path]) => path === "/v1/me/sales-xray-profile/write-eligibility",
    ),
  ).toHaveLength(1);
  fetchMock.mockResolvedValueOnce(response(profileRecord()));
  fetchMock.mockResolvedValueOnce(response({}, 403));
  await act(async () => {
    expect(observed.access?.requestAnalysisAccess?.()).toBe(false);
  });
  await flush();
  expect(container.querySelector("#account-profile-heading")).not.toBeNull();
  expect(container.textContent).toContain(
    "has not confirmed call review access",
  );
  expect(container.querySelector('[data-testid="studio-probe"]')).toBeNull();
  expect(revokeUrl).not.toHaveBeenCalled();

  fetchMock.mockResolvedValueOnce(response(profileRecord()));
  fetchMock.mockResolvedValueOnce(noContent());
  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.includes("Check access again"))
      ?.click(),
  );
  await flush();
  expect(
    container.querySelector('[data-testid="studio-probe"]'),
  ).not.toBeNull();
  expect(observed.pending?.selection?.file).toBe(file);
  expect(observed.pending?.selection?.intentId).toBe(intentId);
  expect(observed.access?.requestAnalysisAccess?.()).toBe(true);
  expect(revokeUrl).not.toHaveBeenCalled();
  expect(
    fetchMock.mock.calls.some(([path]) =>
      String(path).startsWith("/v1/conversation"),
    ),
  ).toBe(false);
});

it("uses a settled canonical 204 preflight for the first authenticated Analyze click", async () => {
  const revokeUrl = stubObjectUrls();
  const observed: {
    pending: ReturnType<typeof usePendingAnalysis>;
    access: ReturnType<typeof useWorkspaceAccess>;
  } = { pending: null, access: null };
  function StudioProbe() {
    const pending = usePendingAnalysis();
    const access = useWorkspaceAccess();
    useEffect(() => {
      observed.pending = pending;
      observed.access = access;
    }, [pending, access]);
    return <p data-testid="studio-probe">{pending?.selection?.file.name}</p>;
  }
  fetchMock.mockResolvedValueOnce(response(workspaceChoices(firstTenantId)));
  await act(async () =>
    root.render(
      <StandaloneStudio>
        <StudioProbe />
      </StandaloneStudio>,
    ),
  );
  await flush();
  const file = new File(["synthetic-audio"], "eligible-call.wav", {
    type: "audio/wav",
  });
  fetchMock.mockResolvedValueOnce(noContent());
  await act(async () => observed.pending?.selectFile(file));
  await flush();
  expect(observed.access?.requestAnalysisAccess?.()).toBe(true);
  expect(
    container.querySelector('[data-testid="studio-probe"]'),
  ).not.toBeNull();
  expect(container.querySelector("#account-profile-heading")).toBeNull();
  expect(observed.pending?.selection?.file).toBe(file);
  expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
    "/v1/me/workspaces",
    "/v1/me/sales-xray-profile/write-eligibility",
  ]);
  expect(revokeUrl).not.toHaveBeenCalled();
});

it("does not reuse a 204 for another File or accept a late preflight after the profile gate opens", async () => {
  stubObjectUrls();
  const observed: {
    pending: ReturnType<typeof usePendingAnalysis>;
    access: ReturnType<typeof useWorkspaceAccess>;
  } = { pending: null, access: null };
  function StudioProbe() {
    const pending = usePendingAnalysis();
    const access = useWorkspaceAccess();
    useEffect(() => {
      observed.pending = pending;
      observed.access = access;
    }, [pending, access]);
    return <p data-testid="studio-probe">{pending?.selection?.file.name}</p>;
  }
  fetchMock.mockResolvedValueOnce(response(workspaceChoices(firstTenantId)));
  await act(async () =>
    root.render(
      <StandaloneStudio>
        <StudioProbe />
      </StandaloneStudio>,
    ),
  );
  await flush();
  const first = new File(["one"], "first-call.wav", { type: "audio/wav" });
  const second = new File(["two"], "second-call.wav", { type: "audio/wav" });
  fetchMock.mockResolvedValueOnce(noContent());
  await act(async () => observed.pending?.selectFile(first));
  await flush();
  expect(observed.access?.requestAnalysisAccess?.()).toBe(true);

  const late = deferred<Response>();
  fetchMock.mockReturnValueOnce(late.promise);
  await act(async () => observed.pending?.selectFile(second));
  await flush();
  fetchMock.mockResolvedValueOnce(response(profileRecord()));
  fetchMock.mockResolvedValueOnce(response({}, 403));
  let allowed = true;
  await act(async () => {
    allowed = observed.access?.requestAnalysisAccess?.() ?? true;
  });
  expect(allowed).toBe(false);
  await flush();
  expect(container.querySelector("#account-profile-heading")).not.toBeNull();
  expect(container.textContent).toContain(second.name);
  late.resolve(noContent());
  await flush();
  expect(container.querySelector("#account-profile-heading")).not.toBeNull();
  expect(container.querySelector('[data-testid="studio-probe"]')).toBeNull();
  expect(
    fetchMock.mock.calls.filter(
      ([path]) => path === "/v1/me/sales-xray-profile/write-eligibility",
    ),
  ).toHaveLength(3);
});

it("keeps Academy embeds on their existing identity workspace contract", async () => {
  fetchMock.mockResolvedValueOnce(response(workspaceChoices(firstTenantId)));
  await act(async () =>
    root.render(
      <StandaloneStudio variant="embedded">
        <div data-testid="academy-studio" />
      </StandaloneStudio>,
    ),
  );
  await flush();
  expect(
    container.querySelector('[data-testid="academy-studio"]'),
  ).not.toBeNull();
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(readSalesXrayWorkspaces).not.toHaveBeenCalled();
});

// v1.96 device polish, lane P: on a backend 502 Leads swapped to the waiting
// shell. A tab keeps the frame it last confirmed and checks again quietly.
it("keeps the frame this tab confirmed when the check fails for a moment", async () => {
  fetchMock.mockResolvedValueOnce(response(workspaceChoices(firstTenantId)));
  await mount();
  await outline('[data-testid="call-studio"]');
  expect(container.querySelector('[data-testid="call-studio"]')).not.toBeNull();
  await act(async () => root.unmount());
  root = createRoot(container);
  fetchMock.mockResolvedValueOnce(response({}, 502));
  await mount();
  await outline('[data-testid="call-studio"]');
  expect(container.querySelector('[data-testid="call-studio"]')).not.toBeNull();
  expect(container.textContent).not.toContain(
    "Workspace access could not be checked",
  );
});

describe("the one signed-out page", () => {
  const page = () => container.querySelector('[data-testid="call-studio"]');
  const door = () =>
    container.querySelector('[data-testid="inline-account-auth"]');

  it.each([
    "/",
    "/dashboard/",
    "/analysis/calls",
    "/leads",
    "/leads/money",
    "/reports/campaigns",
    "/reports/campaigns/tracking/",
    "/ask-dipak",
    "/chats",
    "/settings/team",
    "/organisation/invites",
  ])("stands alone at %s, and the address stays", async (route) => {
    pathname = route;
    fetchMock.mockResolvedValueOnce(response({}, 401));
    await mount();
    expect(door()).not.toBeNull();
    expect(page()).toBeNull();
    // No bar, no floating plus, no header: nothing of the app's frame.
    expect(container.querySelector("nav, header, aside")).toBeNull();
    expect(localStorage.getItem("sx.door")).toBe("out");
  });

  it.each(["/analysis/sample/", "/analysis/new"])(
    "leaves %s open to everyone",
    async (route) => {
      pathname = route;
      localStorage.setItem("sx.door", "out");
      fetchMock.mockResolvedValueOnce(response({}, 401));
      await mount();
      expect(page()).not.toBeNull();
      expect(door()).toBeNull();
    },
  );

  it("is there before the server answers on a device that was signed out", async () => {
    pathname = "/leads";
    localStorage.setItem("sx.door", "out");
    const check = deferred<Response>();
    fetchMock.mockReturnValueOnce(check.promise);
    await mount();
    const first = door();
    expect(first).not.toBeNull();
    // The same page through the answer: what was typed is still there.
    check.resolve(response({}, 401));
    await flush();
    expect(door()).toBe(first);
  });

  it("gives way at once when that device turns out to be signed in", async () => {
    pathname = "/leads";
    localStorage.setItem("sx.door", "out");
    fetchMock.mockResolvedValueOnce(response(workspaceChoices(firstTenantId)));
    await mount();
    expect(door()).toBeNull();
    expect(page()).not.toBeNull();
    expect(localStorage.getItem("sx.door")).toBe("in");
  });
});

/** Whose workspace each start of a screen was drawn for. */
async function mountScreen(drawn: (string | null)[]) {
  function Screen() {
    const tenant = useWorkspaceAccess()?.context?.tenantId ?? null;
    useEffect(() => {
      drawn.push(tenant);
      // Once for each time the screen starts.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return null;
  }
  await act(async () =>
    root.render(
      <StandaloneStudio>
        <Screen />
      </StandaloneStudio>,
    ),
  );
  await flush();
}

// 22 Dec 2026: every start waited for the access check before it drew anything.
it("opens at once on the workspace this device last confirmed, and leaves it for the sign-in page once signed out", async () => {
  pathname = "/dashboard";
  rememberAccess(workspaceChoices(firstTenantId));
  startAgainForTests();
  const check = deferred<Response>();
  fetchMock.mockReturnValueOnce(check.promise);
  const drawn: (string | null)[] = [];
  await mountScreen(drawn);
  expect(drawn).toEqual([firstTenantId]);
  check.resolve(response({}, 401));
  await flush();
  // Signed out, no screen starts at all: the sign-in page stands alone.
  expect(drawn).toEqual([firstTenantId]);
  expect(
    container.querySelector('[data-testid="inline-account-auth"]'),
  ).not.toBeNull();
  expect(keptAccess()).toBeNull();
});

it("starts every screen again when the check finds another workspace than it opened on", async () => {
  pathname = "/dashboard";
  rememberAccess(workspaceChoices(firstTenantId));
  startAgainForTests();
  const check = deferred<Response>();
  fetchMock.mockReturnValueOnce(check.promise);
  const drawn: (string | null)[] = [];
  await mountScreen(drawn);
  expect(drawn).toEqual([firstTenantId]);
  check.resolve(response(workspaceChoices(secondTenantId)));
  await flush();
  expect(drawn).toEqual([firstTenantId, secondTenantId]);
  expect(keptAccess()).toMatchObject({ selected_tenant_id: secondTenantId });
});

it("tells its screens who is here is confirmed only once the server has said so", async () => {
  pathname = "/chats";
  rememberAccess(workspaceChoices(firstTenantId));
  startAgainForTests();
  const said: string[] = [];
  function Screen() {
    const access = useWorkspaceAccess();
    const now = `${access?.context?.tenantId ?? "nobody"} ${access?.confirmed}`;
    useEffect(() => {
      said.push(now);
    }, [now]);
    return null;
  }
  const screen = () =>
    act(async () =>
      root.render(
        <StandaloneStudio>
          <Screen />
        </StandaloneStudio>,
      ),
    );
  // The server can't say: the frame stands, still not confirmed.
  fetchMock.mockResolvedValueOnce(response({}, 502));
  await screen();
  await flush();
  expect(said).toEqual([`${firstTenantId} false`]);
  await act(async () => root.unmount());
  root = createRoot(container);
  said.length = 0;
  const check = deferred<Response>();
  fetchMock.mockReturnValueOnce(check.promise);
  await screen();
  await flush();
  expect(said).toEqual([`${firstTenantId} false`]);
  check.resolve(response(workspaceChoices(firstTenantId)));
  await flush();
  expect(said).toEqual([`${firstTenantId} false`, `${firstTenantId} true`]);
});

// The test robot (0320c84e, 2 Nov 2026): each automatic retry dropped Home to
// its bare skeleton while the read was out. A failed check keeps its notice
// until the read answers.
it("keeps its could-not-be-checked notice while it tries again", async () => {
  fetchMock.mockResolvedValueOnce(response({}, 503));
  await act(async () =>
    root.render(
      <StandaloneStudio>
        <p>Home</p>
      </StandaloneStudio>,
    ),
  );
  await flush();
  const notice = () =>
    container.querySelector('[role="alert"]')?.textContent ?? "";
  expect(notice()).toContain("Workspace access could not be checked");
  let answer: (value: Response) => void = () => {};
  fetchMock.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      answer = resolve;
    }),
  );
  await act(async () =>
    [...container.querySelectorAll("button")]
      .find((button) => button.textContent?.includes("Try again"))
      ?.click(),
  );
  await flush();
  expect(notice()).toContain("Workspace access could not be checked");
  await act(async () => answer(response({}, 503)));
  await flush();
  expect(notice()).toContain("Workspace access could not be checked");
});
