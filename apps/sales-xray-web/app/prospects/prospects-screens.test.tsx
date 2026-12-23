import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  WorkspaceAccessContext,
  type WorkspaceAccessValue,
} from "../workspace-access";
import * as prospectsClient from "../prospects-client";
import { ProspectsListView } from "./prospects-list-view";
import { ProspectDetailView } from "./prospect-detail-view";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));

// The latest call's Report read has its own tests; these screens use the
// prospect payload only, so no extra network read happens here.
vi.mock("../prospect-latest-call", () => ({
  useLatestCallReport: () => ({ state: "none", latest: undefined }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string;
    children: React.ReactNode;
  }) => (
    <a {...props} href={href} data-next-client-link="true">
      {children}
    </a>
  ),
}));

let root: Root;
let host: HTMLDivElement;

const mockAccess: WorkspaceAccessValue = {
  status: "ready",
  authenticated: true,
  context: {
    personId: "22222222-2222-4222-8222-222222222222",
    sessionId: "33333333-3333-4333-8333-333333333333",
    tenantId: "44444444-4444-4444-8444-444444444444",
  },
  retry: vi.fn(),
};

const mockProspectSummary: prospectsClient.ProspectSummary = {
  prospect_id: "11111111-1111-4111-8111-111111111111",
  name: "Acme Corp Prospect",
  revision: 2,
  owner_person_id: "22222222-2222-4222-8222-222222222222",
  stage: null,
  tags: [],
  photo_url: null,
  contact: null,
  fields: [],
  buyer_intent: null,
  next_step: null,
  last_promise: null,
  call_count: 2,
  last_call: "2026-10-05T00:00:00+00:00",
};

const mockCall: prospectsClient.ProspectCall = {
  submission_id: "33333333-3333-4333-8333-333333333333",
  recording_id: "44444444-4444-4444-8444-444444444444",
  created_at: "2026-10-05T00:00:00+00:00",
  duration_seconds: 180,
  display_name: "Follow-up Discussion",
  state: "report_ready",
  has_report: true,
  score: null,
  call_url: "/analysis/calls/33333333-3333-4333-8333-333333333333",
  report_url: "/analysis/calls/33333333-3333-4333-8333-333333333333",
  snapshot: {
    snapshot_id: "55555555-5555-4555-8555-555555555555",
    snapshot_kind: "c5_checkpoint",
    source_revision: 1,
    source_sha256:
      "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    run_id: null,
    transcript_revision: "scribe-response-r1",
    review_status: "draft_not_dipak_adjudicated",
    interpretations: [
      {
        source: {
          text: "The buyer asks about pricing and implementation timeline.",
          evidence: [
            {
              segment_id: "s1",
              quote:
                "how fast can we get started and what are the license tiers?",
              start_ms: 12000,
              end_ms: 18500,
            },
          ],
        },
        possible_concern:
          "Buyer is evaluating near-term onboarding feasibility.",
        interpretation_kind: "inference",
      },
    ],
  },
};

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(["list", "profile"] as const)("Prospects %s access", (page) => {
  const render = (access: WorkspaceAccessValue | null) =>
    root.render(
      <WorkspaceAccessContext.Provider value={access}>
        {page === "list" ? (
          <ProspectsListView />
        ) : (
          <ProspectDetailView prospectId={mockProspectSummary.prospect_id} />
        )}
      </WorkspaceAccessContext.Provider>,
    );

  it("replaces a stalled read's skeleton with a corner retry and loads fresh data once retried", async () => {
    vi.useFakeTimers();
    const payload =
      page === "list"
        ? {
            schema: "ac.sales-xray.prospects/1",
            prospects: [mockProspectSummary],
            total: 1,
            stage_filters: [],
            next_offset: null,
          }
        : {
            schema: "ac.sales-xray.prospects/1",
            prospect: mockProspectSummary,
            calls: [mockCall],
            next_offset: null,
            promises: [],
            next_steps: [],
            buyer_intent_history: [],
          };
    const fetch = vi
      .fn()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce(new Response(JSON.stringify(payload)));
    vi.stubGlobal("fetch", fetch);
    await act(async () => render(mockAccess));
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
    await act(async () =>
      vi.advanceTimersByTimeAsync(prospectsClient.PROSPECT_READ_TIMEOUT_MS),
    );
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
    const corner = host.querySelector('[role="alert"]')!;
    expect(corner.textContent).toContain(
      "Prospect information is unavailable. Try again.",
    );
    expect(host.textContent).not.toContain(mockProspectSummary.name);
    expect(fetch).toHaveBeenCalledOnce();
    await act(async () =>
      corner.querySelector<HTMLButtonElement>("button")!.click(),
    );
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
    expect(host.textContent).toContain(mockProspectSummary.name);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("offers sign-in without reading private data and uses the workspace account action", async () => {
    const list = vi.spyOn(prospectsClient, "fetchProspectsList");
    const detail = vi.spyOn(prospectsClient, "fetchProspectDetail");
    const requestAccountSignIn = vi.fn();
    await act(async () =>
      render({
        status: "unauthenticated",
        authenticated: false,
        context: null,
        retry: vi.fn(),
        requestAccountSignIn,
      }),
    );
    expect(host.textContent).toContain("Sign in to see your prospects");
    const link = host.querySelector<HTMLAnchorElement>('a[href="/login"]')!;
    expect(link.textContent).toBe("Sign in");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => link.dispatchEvent(click));
    expect(click.defaultPrevented).toBe(true);
    expect(requestAccountSignIn).toHaveBeenCalledOnce();
    expect(list).not.toHaveBeenCalled();
    expect(detail).not.toHaveBeenCalled();
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
    expect(host.querySelector('[aria-label="Search prospects"]')).toBeNull();
  });

  it("keeps a direct login destination when no workspace sign-in action exists", async () => {
    await act(async () =>
      render({
        status: "unauthenticated",
        authenticated: false,
        context: null,
        retry: vi.fn(),
      }),
    );
    expect(host.querySelector('a[href="/login"]')?.textContent).toBe("Sign in");
  });

  it.each(["unknown", "loading", "selecting"] as const)(
    "shows a skeleton during %s access without claiming the visitor is signed out",
    async (state) => {
      const list = vi.spyOn(prospectsClient, "fetchProspectsList");
      const detail = vi.spyOn(prospectsClient, "fetchProspectDetail");
      await act(async () =>
        render(
          state === "unknown"
            ? null
            : {
                status: state,
                authenticated: state === "loading" ? null : true,
                context: null,
                retry: vi.fn(),
              },
        ),
      );
      expect(
        host.querySelector(
          '[aria-label="Checking prospect access"][aria-busy="true"]',
        ),
      ).not.toBeNull();
      expect(host.textContent).not.toContain("Sign in");
      expect(host.textContent).not.toContain("unavailable");
      expect(list).not.toHaveBeenCalled();
      expect(detail).not.toHaveBeenCalled();
      await act(async () =>
        render({
          status: "unauthenticated",
          authenticated: false,
          context: null,
          retry: vi.fn(),
        }),
      );
      expect(host.querySelector('[aria-busy="true"]')).toBeNull();
      expect(host.textContent).toContain("Sign in to see your prospects");
    },
  );

  it("offers workspace retry on a service failure without showing login or private data", async () => {
    const retry = vi.fn();
    const list = vi.spyOn(prospectsClient, "fetchProspectsList");
    const detail = vi.spyOn(prospectsClient, "fetchProspectDetail");
    await act(async () =>
      render({
        status: "unavailable",
        authenticated: true,
        context: null,
        retry,
      }),
    );
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Workspace access is unavailable.",
    );
    expect(host.textContent).not.toContain("Sign in");
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click(),
    );
    expect(retry).toHaveBeenCalledOnce();
    expect(list).not.toHaveBeenCalled();
    expect(detail).not.toHaveBeenCalled();
  });

  it("hides a loaded customer immediately on sign-out and cancels its scoped reads", async () => {
    const list = vi
      .spyOn(prospectsClient, "fetchProspectsList")
      .mockResolvedValue({
        schema: "ac.sales-xray.prospects/1",
        prospects: [mockProspectSummary],
        total: 1,
        stage_filters: [],
        next_offset: null,
      });
    const detail = vi
      .spyOn(prospectsClient, "fetchProspectDetail")
      .mockResolvedValue({
        schema: "ac.sales-xray.prospects/1",
        prospect: mockProspectSummary,
        calls: [mockCall],
        next_offset: null,
        promises: [],
        next_steps: [],
        buyer_intent_history: [],
      });
    await act(async () => render(mockAccess));
    expect(host.textContent).toContain(mockProspectSummary.name);
    const calls = page === "list" ? list.mock.calls : detail.mock.calls;
    const signal = calls[0][0]!.signal;
    await act(async () =>
      render({
        status: "unauthenticated",
        authenticated: false,
        context: null,
        retry: vi.fn(),
      }),
    );
    expect(signal?.aborted).toBe(true);
    expect(host.textContent).not.toContain(mockProspectSummary.name);
    expect(host.textContent).not.toContain(mockCall.display_name);
    expect(host.textContent).toContain("Sign in to see your prospects");
    expect(list.mock.calls.length + detail.mock.calls.length).toBe(1);
  });
});

describe("ProspectsListView", () => {
  it("renders empty state when no prospects exist", async () => {
    vi.spyOn(prospectsClient, "fetchProspectsList").mockResolvedValueOnce({
      schema: "ac.sales-xray.prospects/1",
      prospects: [],
      total: 0,
      stage_filters: [],
      next_offset: null,
    });

    await act(async () => {
      root.render(
        <WorkspaceAccessContext.Provider value={mockAccess}>
          <ProspectsListView />
        </WorkspaceAccessContext.Provider>,
      );
    });

    expect(
      host.querySelector('[data-testid="empty-prospects"]'),
    ).not.toBeNull();
    // v1.96 device polish: plain words and one way on, no search over nothing.
    expect(host.textContent).toContain("No prospects yet");
    expect(host.textContent).toContain("Save one from any call report.");
    expect(host.querySelector('a[href="/analysis/calls"]')?.textContent).toBe(
      "Open my calls",
    );
    expect(
      host
        .querySelector<HTMLInputElement>('input[type="search"]')
        ?.closest("[hidden]"),
    ).not.toBeNull();
    expect(host.textContent).not.toContain("appear here automatically");
  });

  it("lists prospects with their faces, and no stage column while nobody has a stage", async () => {
    vi.spyOn(prospectsClient, "fetchProspectsList").mockResolvedValueOnce({
      schema: "ac.sales-xray.prospects/1",
      prospects: [mockProspectSummary],
      total: 1,
      stage_filters: [],
      next_offset: null,
    });

    await act(async () => {
      root.render(
        <WorkspaceAccessContext.Provider value={mockAccess}>
          <ProspectsListView />
        </WorkspaceAccessContext.Provider>,
      );
    });

    expect(host.textContent).toContain("Acme Corp Prospect");
    expect(host.textContent).toContain("2 calls");
    // No stage is stored yet: no empty column, and no filter that matches all.
    expect(host.textContent).not.toContain("Stage");
    // Nobody has said a problem: no empty column for it either.
    expect(host.textContent).not.toContain("Main problem");
    expect(host.querySelector('[aria-label="Stage filters"]')).toBeNull();
    // Initials for Acme Corp Prospect
    expect(host.textContent).toContain("AC");
  });

  it("shows one scannable row per prospect: who, main problem, stage, next step and last call, never an ID", async () => {
    vi.spyOn(prospectsClient, "fetchProspectsList").mockResolvedValueOnce({
      schema: "ac.sales-xray.prospects/1",
      prospects: [
        {
          ...mockProspectSummary,
          origin: "detected",
          confirmed_at: null,
          profile_fields: {
            role: {
              state: "known",
              value: { kind: "text", text: "Founder" },
              basis: "person",
              locked: true,
              set_at: "2026-10-11T00:00:00Z",
            },
            main_pain: {
              state: "known",
              value: { kind: "text", text: "Sales depend on the founder" },
              basis: "person",
              locked: true,
              set_at: "2026-10-11T00:00:00Z",
            },
          },
        },
      ],
      total: 1,
      stage_filters: [],
      next_offset: null,
    });

    await act(async () => {
      root.render(
        <WorkspaceAccessContext.Provider value={mockAccess}>
          <ProspectsListView />
        </WorkspaceAccessContext.Provider>,
      );
    });

    const row = host.querySelector<HTMLAnchorElement>(
      `[data-testid="prospect-row-${mockProspectSummary.prospect_id}"]`,
    )!;
    expect(row.getAttribute("href")).toBe(
      `/prospects/${mockProspectSummary.prospect_id}`,
    );
    expect(row.textContent).toContain("Founder");
    expect(row.textContent).toContain("Not confirmed");
    expect(row.textContent).toContain("Sales depend on the founder");
    // Nothing said about a next step yet: a dash, never made-up words.
    expect(row.textContent).toContain("–");
    expect(row.textContent).toContain("2 calls");
    expect(row.textContent).not.toContain(mockProspectSummary.prospect_id);
  });

  it("handles missing stage filter toggle", async () => {
    const listSpy = vi
      .spyOn(prospectsClient, "fetchProspectsList")
      .mockResolvedValue({
        schema: "ac.sales-xray.prospects/1",
        prospects: [],
        total: 0,
        stage_filters: ["Discovery"],
        next_offset: null,
      });

    await act(async () => {
      root.render(
        <WorkspaceAccessContext.Provider value={mockAccess}>
          <ProspectsListView />
        </WorkspaceAccessContext.Provider>,
      );
    });

    expect(listSpy).toHaveBeenCalledWith(
      expect.objectContaining({ stage: null }),
    );

    const missingBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Missing stage",
    );
    expect(missingBtn).toBeDefined();

    await act(async () => {
      missingBtn!.click();
    });

    expect(listSpy).toHaveBeenCalledWith(
      expect.objectContaining({ stage: "__missing__" }),
    );
  });

  /** The list as it answers, and a word typed into its search. */
  const showList = () =>
    act(async () =>
      root.render(
        <WorkspaceAccessContext.Provider value={mockAccess}>
          <ProspectsListView />
        </WorkspaceAccessContext.Provider>,
      ),
    );
  const search = (words: string) =>
    act(async () => {
      const input = host.querySelector<HTMLInputElement>(
        'input[type="search"]',
      )!;
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, words);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const page = (
    over: Partial<prospectsClient.ProspectListPage>,
  ): prospectsClient.ProspectListPage => ({
    schema: "ac.sales-xray.prospects/1",
    prospects: [mockProspectSummary],
    total: 1,
    stage_filters: [],
    next_offset: null,
    ...over,
  });

  it("keeps the list while a search is on its way, then shows who was found", async () => {
    let answer: (found: prospectsClient.ProspectListPage) => void = () => {};
    vi.spyOn(prospectsClient, "fetchProspectsList")
      .mockResolvedValueOnce(page({}))
      .mockImplementationOnce(
        () => new Promise((resolve) => (answer = resolve)),
      )
      // Cleared again: the list is read, not called empty.
      .mockImplementationOnce(() => new Promise(() => {}));
    await showList();
    await search("zoya");
    expect(host.textContent).toContain(mockProspectSummary.name);
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
    await act(async () => answer(page({ prospects: [], total: 0 })));
    expect(host.textContent).toContain("Nobody by that name");
    await search("");
    expect(host.textContent).not.toContain("No prospects yet");
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
  });

  it("keeps the people it has when more can't be read, and asks for more again", async () => {
    const more = {
      ...mockProspectSummary,
      prospect_id: "99999999-9999-4999-8999-999999999999",
      name: "Second Example",
    };
    const read = vi
      .spyOn(prospectsClient, "fetchProspectsList")
      .mockResolvedValueOnce(page({ total: 2, next_offset: 1 }))
      .mockRejectedValueOnce(new Error("Prospects didn't load. Try again."))
      .mockResolvedValueOnce(page({ prospects: [more], total: 2 }));
    await showList();
    const press = (words: string) =>
      act(async () =>
        [...host.querySelectorAll("button")]
          .find((button) => button.textContent?.trim() === words)!
          .click(),
      );
    await press("Load more prospects");
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(host.textContent).toContain(mockProspectSummary.name);
    await press("Try again");
    expect(read).toHaveBeenLastCalledWith(
      expect.objectContaining({ offset: 1 }),
    );
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain(mockProspectSummary.name);
    expect(host.textContent).toContain("Second Example");
  });

  it("renders error state with retry button on fetch failure", async () => {
    vi.spyOn(prospectsClient, "fetchProspectsList").mockRejectedValueOnce(
      new Error("Saved prospects could not be loaded."),
    );

    await act(async () => {
      root.render(
        <WorkspaceAccessContext.Provider value={mockAccess}>
          <ProspectsListView />
        </WorkspaceAccessContext.Provider>,
      );
    });

    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(host.textContent).toContain("Saved prospects could not be loaded.");
    expect(host.querySelector('[role="alert"] button')?.textContent).toContain(
      "Try again",
    );
    expect(host.textContent).not.toContain("No prospects yet");
  });

  it.each(["tenantId", "sessionId"])(
    "hides prior customers and cancels pagination immediately when %s changes",
    async (field) => {
      let finishOld: (
        page: prospectsClient.ProspectListPage,
      ) => void = () => {};
      const oldPage = {
        schema: "ac.sales-xray.prospects/1",
        prospects: [mockProspectSummary],
        total: 24,
        stage_filters: [],
        next_offset: 20,
      };
      const fetcher = vi
        .spyOn(prospectsClient, "fetchProspectsList")
        .mockResolvedValueOnce(oldPage)
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishOld = resolve;
            }),
        )
        .mockImplementationOnce(() => new Promise(() => {}));
      const render = (value: WorkspaceAccessValue) =>
        root.render(
          <WorkspaceAccessContext.Provider value={value}>
            <ProspectsListView />
          </WorkspaceAccessContext.Provider>,
        );
      await act(async () => render(mockAccess));
      expect(host.textContent).toContain(mockProspectSummary.name);
      const loadMore = Array.from(host.querySelectorAll("button")).find(
        (button) => button.textContent === "Load more prospects",
      );
      await act(async () => loadMore!.click());
      const oldSignal = fetcher.mock.calls[1][0]!.signal;
      await act(async () =>
        render({
          ...mockAccess,
          context: {
            ...mockAccess.context!,
            [field]: "55555555-5555-4555-8555-555555555555",
          },
        }),
      );
      expect(oldSignal?.aborted).toBe(true);
      expect(host.textContent).not.toContain(mockProspectSummary.name);
      expect(host.textContent).not.toContain("24 recorded");
      expect(
        host.querySelector('[aria-label="Loading prospects"]'),
      ).not.toBeNull();
      expect(host.querySelector('[role="feed"]')).toBeNull();
      await act(async () => finishOld(oldPage));
      expect(host.textContent).not.toContain(mockProspectSummary.name);
    },
  );
});

describe("ProspectDetailView", () => {
  const detailData: prospectsClient.ProspectDetail = {
    schema: "ac.sales-xray.prospects/1",
    prospect: mockProspectSummary,
    calls: [mockCall],
    next_offset: null,
    promises: [],
    next_steps: [],
    buyer_intent_history: [],
  };

  const showPerson = () =>
    act(async () =>
      root.render(
        <WorkspaceAccessContext.Provider value={mockAccess}>
          <ProspectDetailView prospectId="11111111-1111-4111-8111-111111111111" />
        </WorkspaceAccessContext.Provider>,
      ),
    );
  const press = (words: string) =>
    act(async () =>
      [...host.querySelectorAll("button")]
        .find((button) => button.textContent?.trim() === words)!
        .click(),
    );

  it("says once that a prospect didn't load, never that they aren't here", async () => {
    vi.spyOn(prospectsClient, "fetchProspectDetail")
      .mockRejectedValueOnce(new Error("This prospect didn't load. Try again."))
      .mockResolvedValueOnce(detailData);
    await showPerson();
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(host.textContent).toContain("This prospect didn't load.");
    expect(host.textContent).not.toContain("isn't here");
    expect(host.querySelector('a[href="/prospects"]')).not.toBeNull();
    await press("Try again");
    expect(host.textContent).toContain("Acme Corp Prospect");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("keeps the person on the page when more of their calls can't be read", async () => {
    const read = vi
      .spyOn(prospectsClient, "fetchProspectDetail")
      .mockResolvedValueOnce({ ...detailData, next_offset: 1 })
      .mockRejectedValueOnce(new Error("This prospect didn't load. Try again."))
      .mockResolvedValueOnce({
        ...detailData,
        calls: [
          {
            ...mockCall,
            submission_id: "66666666-6666-4666-8666-666666666666",
            display_name: "First Discussion",
          },
        ],
      });
    await showPerson();
    await press("Load more calls");
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(host.textContent).toContain("Acme Corp Prospect");
    expect(host.textContent).toContain("Follow-up Discussion");
    await press("Try again");
    expect(read).toHaveBeenLastCalledWith(
      expect.objectContaining({ offset: 1 }),
    );
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Follow-up Discussion");
    expect(host.textContent).toContain("First Discussion");
  });

  it("renders prospect header with name, initials and visibly missing fields", async () => {
    vi.spyOn(prospectsClient, "fetchProspectDetail").mockResolvedValueOnce(
      detailData,
    );

    await act(async () => {
      root.render(
        <WorkspaceAccessContext.Provider value={mockAccess}>
          <ProspectDetailView prospectId="11111111-1111-4111-8111-111111111111" />
        </WorkspaceAccessContext.Provider>,
      );
    });

    expect(host.textContent).toContain("Acme Corp Prospect");
    expect(host.querySelectorAll("[data-prospect-section]")).toHaveLength(6);
    expect(
      host.querySelector('[aria-label="Prospect\'s Information"]'),
    ).not.toBeNull();
    expect(
      host.querySelector('[data-prospect-section="3"]')?.textContent,
    ).toContain("Willingness to invest");
    expect(host.textContent).toContain("Unknown");
    expect(host.textContent).not.toContain("Revision 2");
    expect(host.textContent).not.toContain("Buyer readiness");
    expect(host.textContent).not.toContain("Score");
  });

  it("renders authorized calls with status, duration and call links without score or readiness slots", async () => {
    vi.spyOn(prospectsClient, "fetchProspectDetail").mockResolvedValueOnce(
      detailData,
    );

    await act(async () => {
      root.render(
        <WorkspaceAccessContext.Provider value={mockAccess}>
          <ProspectDetailView prospectId="11111111-1111-4111-8111-111111111111" />
        </WorkspaceAccessContext.Provider>,
      );
    });

    // The calls stand open beside the facts, with how many there are.
    expect(host.querySelector("#prospect-calls")?.textContent).toBe("Calls2");
    expect(host.textContent).toContain("Follow-up Discussion");
    expect(host.textContent).toContain("3 min");
    // A finished call needs no status label; internal states never show.
    expect(host.textContent).not.toContain("State:");
    expect(host.textContent).not.toContain("Score");
    expect(host.textContent).not.toContain("Buyer readiness");

    const callLink = host.querySelector<HTMLAnchorElement>(
      'a[aria-label="View call 33333333-3333-4333-8333-333333333333"]',
    );
    expect(callLink?.getAttribute("href")).toBe(
      "/analysis/calls/33333333-3333-4333-8333-333333333333",
    );

    const reportLink = host.querySelector<HTMLAnchorElement>(
      'a[aria-label="Open report for call 33333333-3333-4333-8333-333333333333"]',
    );
    expect(reportLink?.getAttribute("href")).toBe(
      "/analysis/calls/33333333-3333-4333-8333-333333333333",
    );
  });

  it.each(["tenantId", "sessionId"])(
    "hides the previous customer while the selected %s is loading",
    async (field) => {
      let finish: (detail: prospectsClient.ProspectDetail) => void = () => {};
      const fetch = vi
        .spyOn(prospectsClient, "fetchProspectDetail")
        .mockResolvedValueOnce(detailData)
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        );
      const render = (value: WorkspaceAccessValue) =>
        root.render(
          <WorkspaceAccessContext.Provider value={value}>
            <ProspectDetailView prospectId={mockProspectSummary.prospect_id} />
          </WorkspaceAccessContext.Provider>,
        );
      await act(async () => render(mockAccess));
      expect(host.textContent).toContain("Acme Corp Prospect");
      await act(async () =>
        render({
          ...mockAccess,
          context: {
            ...mockAccess.context!,
            [field]: "55555555-5555-4555-8555-555555555555",
          },
        }),
      );
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(host.textContent).not.toContain("Acme Corp Prospect");
      expect(
        host.querySelector('[aria-label="Loading prospect information"]'),
      ).not.toBeNull();
      await act(async () =>
        finish({
          ...detailData,
          calls: [],
          prospect: {
            ...mockProspectSummary,
            name: "Current workspace customer",
          },
        }),
      );
      expect(host.textContent).toContain("Current workspace customer");
      expect(host.textContent).not.toContain("Acme Corp Prospect");
    },
  );

  it("keeps provenance hashes off the page and shows the call's concern once, as Inferred", async () => {
    vi.spyOn(prospectsClient, "fetchProspectDetail").mockResolvedValueOnce(
      detailData,
    );

    await act(async () => {
      root.render(
        <WorkspaceAccessContext.Provider value={mockAccess}>
          <ProspectDetailView prospectId="11111111-1111-4111-8111-111111111111" />
        </WorkspaceAccessContext.Provider>,
      );
    });

    expect(
      host.querySelector(
        '[data-testid="call-snapshot-55555555-5555-4555-8555-555555555555"]',
      ),
    ).toBeNull();
    expect(host.textContent).not.toContain("scribe-response-r1");
    expect(host.textContent).not.toContain("Per-call hypothesis");
    const holding = host.querySelector('[data-prospect-section="5"]')!;
    const concern = [...holding.querySelectorAll("[data-fact-label]")].find(
      (fact) => fact.textContent?.includes("Possible concern"),
    );
    expect(concern?.getAttribute("data-fact-label")).toBe("Inferred");
  });
});
