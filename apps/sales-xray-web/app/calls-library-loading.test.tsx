// @vitest-environment happy-dom
/**
 * Calls never says "No calls yet" before its first answer (robot 48381a47,
 * a9001bc8, 22f8aaea and 79499de5, 1 Nov 2026: on slow answers the empty
 * state showed while calls were on their way, then the page jumped). While the
 * sign-in is still being checked and while a slow list is on its way, the
 * skeleton holds the page; only an answer with no calls shows the empty state.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const address = vi.hoisted(() => ({ search: new URLSearchParams() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => address.search,
  usePathname: () => "/analysis/calls",
}));
vi.mock("./profile-menu", () => ({ ProfileMenu: () => null }));
vi.mock("./capture-setup/recording-check", () => ({
  RecordingLine: () => null,
}));

import { CallsLibrary } from "./calls-library";
import { CALLS_PAGE_NAME } from "./calls-page-name";
import { UploadSessionProvider } from "./hooks/upload-session";
import {
  WorkspaceAccessProvider,
  type WorkspaceAccessValue,
} from "./workspace-access";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const context = {
  personId: "11111111-1111-4111-8111-111111111111",
  sessionId: "22222222-2222-4222-8222-222222222222",
  tenantId: "33333333-3333-4333-8333-333333333333",
};
const SKELETON = '[aria-label="Loading your calls"]';

let root: Root;
let host: HTMLDivElement;

const access = (
  value: Partial<WorkspaceAccessValue>,
): WorkspaceAccessValue => ({
  status: "ready",
  authenticated: true,
  context,
  retry: () => {},
  ...value,
});

function render(value: WorkspaceAccessValue, insights = false) {
  root.render(
    <UploadSessionProvider>
      <WorkspaceAccessProvider value={value}>
        <CallsLibrary insights={insights} />
      </WorkspaceAccessProvider>
    </UploadSessionProvider>,
  );
}

async function flush() {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
  });
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  localStorage.clear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("holds the skeleton until the first answer, never a false No calls yet", async () => {
  const waiting: ((answer: Response) => void)[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo) =>
      String(input).includes("/acquisition/submissions?")
        ? new Promise<Response>((resolve) => waiting.push(resolve))
        : Promise.resolve(new Response("{}", { status: 404 })),
    ),
  );

  // Still finding out who is signed in.
  await act(async () =>
    render(access({ status: "loading", authenticated: null, context: null })),
  );
  expect(host.querySelector(SKELETON)).not.toBeNull();
  expect(host.textContent).not.toContain("No calls yet");

  // Signed in, and the list is slow.
  await act(async () => render(access({})));
  await flush();
  expect(waiting.length).toBeGreaterThan(0);
  expect(host.querySelector(SKELETON)).not.toBeNull();
  expect(host.textContent).not.toContain("No calls yet");

  // The answer has no calls: now, and only now, it says so.
  await act(async () => {
    for (const answer of waiting)
      answer(
        new Response(JSON.stringify({ submissions: [], next_cursor: null }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
  });
  await flush();
  expect(host.querySelector("h2#calls-library-empty")?.textContent).toBe(
    "No calls yet",
  );
  expect(host.querySelector(SKELETON)).toBeNull();
});

// Robot f543ab73 (1 Nov 2026): opened from a number on Home (a day's calls),
// Your calls (the phone's) comes first; the saved calls follow once it has
// answered, so nothing below it moves as it fills in, and their empty card
// never says "No calls yet" under a list of calls.
it("shows the saved calls once Your calls has answered, so nothing below it moves", async () => {
  address.search = new URLSearchParams("day=today");
  const week: ((answer: Response) => void)[] = [];
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo) => {
      const url = String(input);
      if (url.includes("/lead-desk/activity"))
        return new Promise<Response>((resolve) => week.push(resolve));
      if (url.includes("/acquisition/submissions?"))
        return Promise.resolve(json({ submissions: [], next_cursor: null }));
      return Promise.resolve(new Response("{}", { status: 404 }));
    }),
  );
  const team = access({
    workspaces: [
      {
        tenant_id: context.tenantId,
        kind: "organisation",
        name: "Fictional Team",
        role: "member",
        sales_xray_enabled: true,
      },
    ],
  });
  await act(async () => render(team, true));
  await flush();
  const header = host.querySelector("h1#calls-library-title")?.parentElement
    ?.parentElement as HTMLElement;
  expect(week.length).toBeGreaterThan(0);
  expect(header.style.display).toBe("none");
  expect(host.querySelector("h2#calls-library-empty")).toBeNull();

  await act(async () => {
    for (const answer of week) answer(json({ items: [], next_before: null }));
  });
  await flush();
  expect(header.style.display).toBe("");
  expect(host.querySelector("h2#calls-library-empty")?.textContent).toBe(
    "No call reports yet",
  );
  address.search = new URLSearchParams();
});

// Flow 2, G1 (13 Nov 2026): the Reports tab opens on the reports, at once; the
// phone's own calls follow under them, a tap away from the top.
it.each([
  ["with no report yet", 0],
  ["with a report", 1],
])(
  "opens the Reports tab on the saved calls, the phone's calls after them, %s",
  async (_name, saved) => {
    address.search = new URLSearchParams();
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo) => {
        const url = String(input);
        // The phone's calls still reading: the reports don't wait for them.
        if (url.includes("/lead-desk/activity"))
          return new Promise<Response>(() => undefined);
        if (url.includes("/acquisition/submissions?"))
          return Promise.resolve(
            json({
              submissions: [
                {
                  submission_id: "44444444-4444-4444-8444-444444444444",
                  created_at: "2026-10-31T06:30:00Z",
                  duration_seconds: 61,
                  state: "processing",
                  has_report: false,
                },
              ].slice(0, saved),
              next_cursor: null,
            }),
          );
        return Promise.resolve(new Response("{}", { status: 404 }));
      }),
    );
    const team = access({
      workspaces: [
        {
          tenant_id: context.tenantId,
          kind: "organisation",
          name: "Fictional Team",
          role: "member",
          sales_xray_enabled: true,
        },
      ],
    });
    await act(async () => render(team, true));
    await flush();
    const title = host.querySelector("h1#calls-library-title");
    // The page's heading is its tab's name (calls-page-name.ts).
    expect(title?.textContent).toBe(CALLS_PAGE_NAME);
    const header = title?.parentElement?.parentElement as HTMLElement;
    expect(header.style.display).toBe("");
    expect(host.querySelector("h2#calls-library-empty")?.textContent).toBe(
      saved ? undefined : "No call reports yet",
    );
    const yours = host.querySelector("#your-calls-title");
    expect(yours).not.toBeNull();
    expect(
      title!.compareDocumentPosition(yours!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const scrolled = vi.fn();
    (yours as HTMLElement).scrollIntoView = scrolled;
    const jump = host.querySelector<HTMLButtonElement>(
      '[data-jump="your-calls"]',
    );
    // With no reports your calls are in view already: a tap would do nothing
    // (26 Dec 2026).
    if (!saved) return expect(jump).toBeNull();
    expect(jump?.textContent).toBe("Your calls");
    await act(async () => jump?.click());
    expect(scrolled).toHaveBeenCalled();
  },
);

// Robot 4bd92bb9 and f02eecc0 (1 Nov 2026): previewing a call with no report
// reads no report and no call record, so nothing answers 404.
it("previews a call with no report without asking for its report", async () => {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo) => {
      const url = String(input);
      asked.push(url);
      if (url.includes("/acquisition/submissions?"))
        return Promise.resolve(
          new Response(
            JSON.stringify({
              submissions: [
                {
                  submission_id: "44444444-4444-4444-8444-444444444444",
                  created_at: "2026-10-31T06:30:00Z",
                  duration_seconds: 61,
                  state: "processing",
                  has_report: false,
                },
              ],
              next_cursor: null,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      return Promise.resolve(new Response("{}", { status: 404 }));
    }),
  );
  await act(async () => render(access({}), true));
  await flush();
  const preview = host.querySelector<HTMLButtonElement>(
    'button[aria-label^="Preview"]',
  );
  expect(preview).not.toBeNull();
  await act(async () => preview?.click());
  await flush();
  expect(asked.some((url) => /\/call-record|\/report$/.test(url))).toBe(false);
  expect(host.textContent).toContain("View progress");
});
