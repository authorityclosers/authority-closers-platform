import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceAccessValue } from "../workspace-access";
import { CoachingPage, CoachingSkeleton, CoachingStory } from "./coaching-page";
import {
  fictionalCallCoaching,
  fictionalClip,
  fictionalCoaching,
} from "./coaching.fixture";
import { CallCoachingStory } from "./call-coaching";
import { requestedSkill } from "./focus-request";
import { headSaid } from "../shell/phone-head";

const mocks = vi.hoisted(() => ({
  access: null as WorkspaceAccessValue | null,
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => mocks.access,
}));
vi.mock("../acquisition-shell", () => ({
  AcquisitionShell: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mocks.access = null;
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
describe("Coaching story", () => {
  it("says the report's advice once on the focus card, and whole as the mission", () => {
    const { focus, lesson, mission } = fictionalCoaching;
    host.innerHTML = renderToStaticMarkup(
      <CoachingStory
        coaching={{
          ...fictionalCoaching,
          mission: {
            ...mission!,
            behavior: `Try the report's suggested change: ${focus!.explanation}`,
          },
        }}
      />,
    );
    const card = host.querySelector("#coaching-focus")!.textContent!;
    expect(card.split(focus!.explanation)).toHaveLength(2);
    // The box "On your next call" holds the advice itself, not a pointer to it.
    expect(card).not.toContain("Try the report's suggested change");
    expect(
      [...host.querySelectorAll("#coaching-focus span")].some(
        (span) => span.textContent === focus!.explanation,
      ),
    ).toBe(true);
    expect(host.querySelector("#mission")!.textContent).toContain(
      `Try the report's suggested change: ${focus!.explanation}`,
    );
    // The lesson doesn't give the advice as what the call did, beside itself.
    const advice = lesson!.own_call!.observation;
    host.innerHTML = renderToStaticMarkup(
      <CoachingStory
        coaching={{
          ...fictionalCoaching,
          lesson: {
            ...lesson!,
            better_direction: `Try the report's suggested change: ${advice}`,
          },
        }}
      />,
    );
    const pair = [
      ...host.querySelectorAll("#coaching-better [data-kind=better]"),
    ][0]!.parentElement!.textContent!;
    expect(pair.split(advice)).toHaveLength(2);
    expect(pair).toContain("Read the moment above.");
    // A mission in its own words stays whole.
    host.innerHTML = renderToStaticMarkup(
      <CoachingStory coaching={fictionalCoaching} />,
    );
    expect(host.querySelector("#coaching-focus")!.textContent).toContain(
      mission!.behavior,
    );
  });

  it("links a call's focus to its original moments only when they exist", () => {
    for (const theirs of [false, true]) {
      const coaching = {
        ...fictionalCallCoaching,
        ...(theirs
          ? { sandbox: true, rep_person_id: fictionalCoaching.person_id }
          : {}),
      };
      host.innerHTML = renderToStaticMarkup(
        <CallCoachingStory coaching={coaching} />,
      );
      const shortcut = host.querySelector<HTMLAnchorElement>(
        '#coaching-focus a[href="#coaching-why"]',
      )!;
      const moments = host.querySelector<HTMLElement>("#coaching-why")!;
      expect(shortcut.textContent?.trim()).toBe("See the moments");
      expect(shortcut.getAttribute("aria-controls")).toBe(moments.id);
      expect(moments.tabIndex).toBe(-1);
      expect(moments.getAttribute("aria-labelledby")).toBe(
        `${moments.id}-heading`,
      );
      expect(
        [...moments.querySelectorAll("blockquote")].map(
          (quote) => quote.textContent,
        ),
      ).toEqual(coaching.evidence.map((moment) => moment.quote));
      expect(host.querySelector("audio")).toBeNull();
      for (const unavailable of [
        { ...coaching, evidence: [] },
        { ...coaching, focus: null },
      ]) {
        expect(
          renderToStaticMarkup(<CallCoachingStory coaching={unavailable} />),
        ).not.toContain("See the moments");
      }
    }
  });

  it("offers the existing lesson from each ready focus without inventing one for an incomplete call", () => {
    const ready = [
      <CoachingStory key="personal" coaching={fictionalCoaching} />,
      <CoachingStory key="rep" coaching={fictionalCoaching} readOnly />,
      <CallCoachingStory key="call" coaching={fictionalCallCoaching} />,
    ];
    for (const story of ready) {
      host.innerHTML = renderToStaticMarkup(story);
      const shortcut = host.querySelector<HTMLAnchorElement>(
        '#coaching-focus a[href="#coaching-better"]',
      )!;
      const lesson = host.querySelector<HTMLElement>("#coaching-better")!;
      expect(shortcut.textContent?.trim()).toBe("See the lesson");
      expect(shortcut.getAttribute("aria-controls")).toBe(lesson.id);
      expect(lesson.tabIndex).toBe(-1);
      expect(lesson.textContent).toContain(fictionalCoaching.lesson!.title);
      expect(lesson.querySelector("details")!.open).toBe(false);
      const mission = host.querySelector<HTMLElement>(
        "#mission, #call-mission",
      )!;
      expect(mission.tabIndex).toBe(-1);
      expect(mission.textContent).toContain(
        fictionalCoaching.mission!.behavior,
      );
      expect(lesson.getAttribute("aria-labelledby")).toBe(
        `${lesson.id}-heading`,
      );
      expect(host.querySelector("audio")).toBeNull();
    }
    for (const story of [
      <CoachingStory
        key="personal"
        coaching={{ ...fictionalCoaching, lesson: null }}
      />,
      <CallCoachingStory
        key="call"
        coaching={{ ...fictionalCallCoaching, lesson: null }}
      />,
    ]) {
      const html = renderToStaticMarkup(story);
      expect(html).not.toContain("See the lesson");
      expect(html).not.toContain('id="coaching-better"');
    }
  });

  it("restores and focuses a rep's calls after searching or filtering, with or without a current focus", async () => {
    const calls = Array.from({ length: 10 }, (_, index) => ({
      submission_id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      call_label: `Fictional call ${index + 1}`,
      created_at: "2026-10-01T10:00:00Z",
      state:
        index === 8
          ? ("pending" as const)
          : index === 9
            ? ("unavailable" as const)
            : ("ready" as const),
      focus_label: null,
    }));
    const button = (name: string) =>
      [...host.querySelectorAll("button")].find(
        (control) => control.textContent === name,
      )!;
    for (const sandbox of [false, true]) {
      for (const hasFocus of [false, true]) {
        await act(async () =>
          root.render(
            <CoachingStory
              key={`${sandbox}:${hasFocus}`}
              coaching={{
                ...fictionalCoaching,
                sandbox,
                focus: hasFocus ? fictionalCoaching.focus : null,
                calls,
                progress: [
                  {
                    submission_id: calls[0].submission_id,
                    created_at: calls[0].created_at,
                    state: "suggested",
                    after_mission: true,
                  },
                ],
              }}
              readOnly
            />,
          ),
        );
        const section = host.querySelector<HTMLElement>("#coaching-calls")!;
        const search = section.querySelector<HTMLInputElement>("input")!;
        const shortcut = host.querySelector<HTMLAnchorElement>(
          'nav[aria-label="This rep’s calls"] a[href="#coaching-calls"]',
        )!;
        expect(shortcut.getAttribute("aria-controls")).toBe(section.id);
        if (hasFocus) {
          await act(async () => button("On this skill").click());
          expect(section.querySelectorAll("li")).toHaveLength(1);
        }
        await act(async () => {
          Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value",
          )!.set!.call(search, "missing call");
          search.dispatchEvent(new Event("input", { bubbles: true }));
        });
        expect(section.querySelectorAll("li")).toHaveLength(0);
        await act(async () => shortcut.click());
        expect(search.value).toBe("");
        expect(document.activeElement).toBe(section);
        if (hasFocus)
          expect(button("All calls").getAttribute("aria-pressed")).toBe("true");
        expect(section.querySelector('[role="status"]')?.textContent).toBe(
          "10 calls",
        );
        expect(
          [...section.querySelectorAll("li")].map((row) =>
            row.querySelector("a")!.getAttribute("href"),
          ),
        ).toEqual(
          calls.map((call) =>
            sandbox && call.state === "ready"
              ? `/coaching?call=${call.submission_id}`
              : `/analysis/calls/${call.submission_id}`,
          ),
        );
        await act(async () => button("Show all 10 calls").click());
        await act(async () => shortcut.click());
        expect(button("Show all 10 calls").getAttribute("aria-expanded")).toBe(
          "false",
        );
        expect(document.activeElement).toBe(section);
        expect(host.textContent).not.toContain("Who sees your coaching");
        expect(host.textContent).not.toContain("Not completely");
      }
    }
  });

  it("opens progress's saved skill calls, focuses the list and keeps each viewer's destinations", async () => {
    const calls = Array.from({ length: 10 }, (_, index) => ({
      submission_id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      call_label: `Fictional call ${index + 1}`,
      created_at: "2026-10-01T10:00:00Z",
      state: index === 8 ? ("pending" as const) : ("ready" as const),
      focus_label: "This call's separate focus",
    }));
    const progress = calls.slice(0, 9).map((call, index) => ({
      submission_id: call.submission_id,
      created_at: call.created_at,
      state:
        index === 7
          ? ("not_covered" as const)
          : index === 1
            ? ("no_suggestion" as const)
            : ("suggested" as const),
      after_mission: true,
    }));
    const button = (name: string) =>
      [...host.querySelectorAll("button")].find(
        (control) => control.textContent === name,
      )!;
    for (const readOnly of [false, true]) {
      await act(async () =>
        root.render(
          <CoachingStory
            key={String(readOnly)}
            coaching={{ ...fictionalCoaching, calls, progress }}
            readOnly={readOnly}
            sharing={{
              available: false,
              shared: false,
              revision: 0,
              reaches: [],
            }}
          />,
        ),
      );
      const section = host.querySelector<HTMLElement>("#coaching-calls")!;
      const links = () =>
        [...section.querySelectorAll("li")].map(
          (row) => row.querySelector("a")!,
        );
      expect(links()).toHaveLength(10);
      const shortcut = button("See calls on this skill");
      expect(shortcut.closest("#coaching-progress")).not.toBeNull();
      expect(shortcut.getAttribute("aria-controls")).toBe(section.id);
      await act(async () => shortcut.click());
      expect(document.activeElement).toBe(section);
      expect(button("On this skill").getAttribute("aria-pressed")).toBe("true");
      expect(links()).toHaveLength(7);
      expect(links().map((link) => link.getAttribute("href"))).toEqual(
        calls
          .slice(0, 7)
          .map((call) =>
            readOnly
              ? `/analysis/calls/${call.submission_id}`
              : `/coaching?call=${call.submission_id}`,
          ),
      );
      expect(section.querySelector('[role="status"]')?.textContent).toBe(
        "7 calls",
      );
      expect(section.textContent).toContain("Skill used, nothing to fix");
      expect(section.textContent).not.toContain("Fictional call 8");
      expect(section.textContent).not.toContain("Fictional call 9");
      expect(section.textContent).not.toContain("Fictional call 10");
      await act(async () => button("Show all 7 calls").click());
      await act(async () => shortcut.click());
      expect(button("Show all 7 calls").getAttribute("aria-expanded")).toBe(
        "false",
      );
      expect(document.activeElement).toBe(section);
      await act(async () => button("All calls").click());
      expect(links()).toHaveLength(10);
      expect(section.textContent).toContain("Analysing…");
      expect(section.textContent).toContain("This call's separate focus");
    }
  });

  it("offers no progress shortcut for missing, unavailable or no-opportunity calls", () => {
    const call = {
      submission_id: "00000000-0000-4000-8000-000000000001",
      call_label: "Fictional call",
      created_at: "2026-10-01T10:00:00Z",
      state: "ready" as const,
      focus_label: null,
    };
    const point = {
      submission_id: call.submission_id,
      created_at: call.created_at,
      state: "suggested" as const,
      after_mission: true,
    };
    for (const overrides of [
      { progress: [] },
      { calls: [] },
      { calls: [{ ...call, state: "pending" as const }] },
      { calls: [{ ...call, state: "unavailable" as const }] },
      { progress: [{ ...point, state: "not_covered" as const }] },
      { progress: [{ ...point, submission_id: "missing-call" }] },
      { focus: null },
    ]) {
      const html = renderToStaticMarkup(
        <CoachingStory
          coaching={{
            ...fictionalCoaching,
            calls: [call],
            progress: [point],
            ...overrides,
          }}
          readOnly
        />,
      );
      expect(html).not.toContain("See calls on this skill");
    }
  });

  it("does not reuse a server result from a different session of the same person", async () => {
    mocks.access = {
      status: "ready",
      authenticated: true,
      context: {
        personId: fictionalCallCoaching.person_id,
        tenantId: fictionalCallCoaching.tenant_id,
        sessionId: "00000000-0000-0000-0000-000000000071",
      },
      retry: vi.fn(),
    };
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response("private diagnostic", { status: 403 }));
    vi.stubGlobal("fetch", fetch);
    await act(async () =>
      root.render(
        <CoachingPage
          callId={fictionalCallCoaching.submission_id}
          initialResult={{
            data: {
              ...fictionalCallCoaching,
              session_id: "00000000-0000-0000-0000-000000000072",
            },
            error: null,
          }}
        />,
      ),
    );
    expect(host.textContent).not.toContain("Ask one impact question.");
    expect(fetch).toHaveBeenCalledOnce();
  });
  it("does not turn an invalid call's retry into a My coaching read", async () => {
    mocks.access = {
      status: "ready",
      authenticated: true,
      context: {
        personId: fictionalCallCoaching.person_id,
        tenantId: fictionalCallCoaching.tenant_id,
        sessionId: "session-a",
      },
      retry: vi.fn(),
    };
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await act(async () =>
      root.render(
        <CoachingPage
          invalidCall
          initialResult={{ data: null, error: "This link doesn’t work." }}
        />,
      ),
    );
    const retry = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Try again"),
    )!;
    await act(async () => retry.click());
    expect(fetch).not.toHaveBeenCalled();
    expect(host.textContent).toContain("This link doesn’t work.");
  });
  it("points an AC Sandbox importer with no own calls to the fictional team", () => {
    const empty = {
      ...fictionalCoaching,
      state: "not_enough_evidence" as const,
      analysed_calls: 0,
      focus: null,
      mission: null,
      practice: null,
      lesson: null,
      evidence: [],
      calls: [],
      sandbox_reps: 60,
    };
    const html = renderToStaticMarkup(<CoachingStory coaching={empty} />);
    expect(html).toContain("See 60 fictional reps’ coaching");
    expect(html).toContain('href="/coaching?view=team"');
    expect(html).toContain("Your own coaching follows your own calls");
    const plain = renderToStaticMarkup(
      <CoachingStory coaching={{ ...empty, sandbox_reps: 0 }} />,
    );
    expect(plain).not.toContain("fictional reps");
    // Sharing can always be stopped, focus or not.
    expect(plain).toContain("Who sees your coaching");
    // Another rep's empty view speaks about them, with no action of the viewer's.
    const theirs = renderToStaticMarkup(
      <CoachingStory coaching={{ ...empty, sandbox_reps: 0 }} readOnly />,
    );
    expect(theirs).toContain("What they should work on now");
    expect(theirs).not.toContain("Analyse a call");
    expect(theirs).not.toContain("Who sees your coaching");
  });
  // Team coaching, and a teammate's, only where the server answers it: an
  // organisation's owners and admins (team-coaching-access.ts). A Seller or a
  // Sales manager asking for them gets their own coaching, never a 403.
  const sellerAccess = (role: "member" | "manager" = "member") =>
    ({
      status: "ready",
      authenticated: true,
      context: {
        personId: fictionalCoaching.person_id,
        tenantId: fictionalCoaching.tenant_id,
        sessionId: "session-a",
      },
      workspaces: [
        {
          tenant_id: fictionalCoaching.tenant_id,
          kind: "organisation",
          name: "Fictional Homes",
          role,
          sales_xray_enabled: true,
        },
      ],
      retry: vi.fn(),
    }) as WorkspaceAccessValue;
  it("gives a Seller their own coaching for Team coaching or a teammate's, with no way to Team", async () => {
    mocks.access = sellerAccess();
    const fetch = vi.fn().mockImplementation(
      async () =>
        new Response(JSON.stringify(fictionalCoaching), {
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const urls = () => fetch.mock.calls.map(([url]) => String(url));
    await act(async () => root.render(<CoachingPage key="team" team />));
    await act(async () => {});
    expect(
      urls().filter((url) => url.endsWith("/v1/me/coaching")),
    ).toHaveLength(1);
    expect(host.querySelectorAll("section[data-coaching-pillar]")).toHaveLength(
      6,
    );
    expect(host.querySelector('a[href="/coaching?view=team"]')).toBeNull();
    expect(host.textContent).not.toContain("Team coaching");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await act(async () =>
      root.render(
        <CoachingPage
          key="person"
          sharedPersonId="00000000-0000-4000-8000-0000000000aa"
        />,
      ),
    );
    await act(async () => {});
    expect(
      urls().filter((url) => url.endsWith("/v1/me/coaching")),
    ).toHaveLength(2);
    expect(host.textContent).not.toContain("Back to team");
    expect(host.querySelector('a[href="/coaching?view=team"]')).toBeNull();
    // A Sales manager sees the team elsewhere, but the server reads Team
    // coaching only for owners and admins: their own coaching too.
    mocks.access = sellerAccess("manager");
    await act(async () => root.render(<CoachingPage key="manager" team />));
    await act(async () => {});
    expect(
      urls().filter((url) => url.endsWith("/v1/me/coaching")),
    ).toHaveLength(3);
    expect(host.querySelector('a[href="/coaching?view=team"]')).toBeNull();
    // A personal workspace has no team: its own coaching too.
    mocks.access = {
      ...sellerAccess(),
      workspaces: [
        {
          tenant_id: fictionalCoaching.tenant_id,
          kind: "personal",
          name: "Asha",
          role: null,
          sales_xray_enabled: true,
        },
      ],
    };
    await act(async () => root.render(<CoachingPage key="personal" team />));
    await act(async () => {});
    expect(
      urls().filter((url) => url.endsWith("/v1/me/coaching")),
    ).toHaveLength(4);
    expect(
      urls().some(
        (url) => url.includes("/coaching/team") || url.includes("/people/"),
      ),
    ).toBe(false);
  });
  it("offers a Seller no way to the fictional team's coaching", () => {
    mocks.access = sellerAccess();
    const html = renderToStaticMarkup(
      <CoachingStory
        coaching={{
          ...fictionalCoaching,
          state: "not_enough_evidence" as const,
          analysed_calls: 0,
          focus: null,
          mission: null,
          practice: null,
          lesson: null,
          evidence: [],
          calls: [],
          sandbox_reps: 60,
        }}
      />,
    );
    expect(html).not.toContain("fictional reps");
    expect(html).not.toContain('href="/coaching?view=team"');
    expect(html).toContain("Analyse a call");
  });
  it("says “their” across another rep's coaching and “your” on your own", () => {
    const progress = [
      {
        submission_id: "00000000-0000-4000-8000-0000000000c1",
        created_at: "2026-09-01T10:00:00Z",
        state: "suggested" as const,
        after_mission: true,
      },
    ];
    const theirs = renderToStaticMarkup(
      <CoachingStory coaching={{ ...fictionalCoaching, progress }} readOnly />,
    );
    for (const words of [
      "What they should work on now",
      "Their highest-priority improvement.",
      "On their next call",
      "From their calls",
      "using their own calls",
      "Try this on their next call",
      "Their next-call mission",
      "See how they’re improving",
      "Their calls on this skill",
      "Since their mission started",
      "See the next stage of their development.",
    ])
      expect(theirs).toContain(words);
    for (const words of [
      "What you should work on now",
      "On your next call",
      "From your calls",
      "Your next-call mission",
      "See how you’re improving",
      "Your calls on this skill",
      "Your call ·",
    ])
      expect(theirs).not.toContain(words);
    expect(theirs).toContain('aria-label="Moments from their calls"');
    expect(theirs).not.toContain("Your report brought you here");
    const calls = [
      {
        submission_id: "00000000-0000-4000-8000-0000000000c2",
        call_label: "Fictional call",
        created_at: "2026-09-02T10:00:00Z",
        state: "ready" as const,
        focus_label: "Explain value first",
      },
    ];
    // A shared real rep's calls open their reports (a call's own coaching is
    // only ever the rep's); a fictional rep's calls open its Coaching.
    const shared = renderToStaticMarkup(
      <CoachingStory coaching={{ ...fictionalCoaching, calls }} readOnly />,
    );
    expect(shared).toContain(
      'href="/analysis/calls/00000000-0000-4000-8000-0000000000c2"',
    );
    expect(shared).not.toContain("/coaching?call=");
    const fictional = renderToStaticMarkup(
      <CoachingStory
        coaching={{ ...fictionalCoaching, calls, sandbox: true }}
        readOnly
      />,
    );
    expect(fictional).toContain(
      'href="/coaching?call=00000000-0000-4000-8000-0000000000c2"',
    );
    const mine = renderToStaticMarkup(
      <CoachingStory coaching={{ ...fictionalCoaching, progress }} />,
    );
    expect(mine).toContain("What you should work on now");
    expect(mine).toContain("From your calls");
    expect(mine).toContain("Since your mission started");
    expect(mine).not.toContain("Their next-call mission");
    expect(mine).toContain('aria-label="Moments from your calls"');
    // One sentence for screen readers, not a row per progress dot.
    expect(mine).toContain(
      "Your calls on this skill, oldest first: 1 needed work.",
    );
    expect(theirs).toContain(
      "Their calls on this skill, oldest first: 1 needed work.",
    );
  });
  it("labels a fictional AC Sandbox call and leads back to Team, not a report", () => {
    const html = renderToStaticMarkup(
      <CallCoachingStory
        coaching={{ ...fictionalCallCoaching, sandbox: true }}
      />,
    );
    expect(html).toContain("Fictional AC Sandbox");
    expect(html).toContain("Back to team coaching");
    expect(html).not.toContain("/analysis/calls/");
    const withRep = renderToStaticMarkup(
      <CallCoachingStory
        coaching={{
          ...fictionalCallCoaching,
          sandbox: true,
          rep_person_id: "00000000-0000-4000-8000-0000000000aa",
          rep_name: "Rohan Kendrekar",
        }}
      />,
    );
    expect(withRep).toContain("Rohan Kendrekar’s coaching across calls");
    // A fictional rep's call says "their"; the importer's own calls say "your".
    expect(withRep).toContain("What they should work on now");
    expect(withRep).toContain("Their next-call mission");
    expect(withRep).toContain(
      "Rohan Kendrekar’s coaching follows all their calls.",
    );
    expect(withRep).not.toContain("My coaching follows all your calls");
    expect(withRep).not.toContain("On your next call");
    expect(withRep).toContain(
      "/coaching?person=00000000-0000-4000-8000-0000000000aa",
    );
  });
  it("opens a fictional rep's coaching under their name, read-only", async () => {
    const person = "00000000-0000-4000-8000-0000000000aa";
    mocks.access = {
      status: "ready",
      authenticated: true,
      context: {
        personId: fictionalCoaching.person_id,
        tenantId: fictionalCoaching.tenant_id,
        sessionId: "00000000-0000-4000-8000-000000000003",
      },
      workspaces: [],
      retry: () => {},
    } as unknown as WorkspaceAccessValue;
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await act(async () =>
      root.render(
        <CoachingPage
          sharedPersonId={person}
          initialResult={{
            data: {
              ...fictionalCoaching,
              person_id: person,
              session_id: null,
              sandbox: true,
              person_name: "Rohan Kendrekar",
            },
            error: null,
          }}
        />,
      ),
    );
    expect(host.querySelector("h1")?.textContent).toBe("Rohan Kendrekar");
    expect(host.textContent).toContain("Fictional AC Sandbox rep");
    // The top bar draws Back and the name (shell/phone-lead.test.tsx).
    expect(headSaid()).toMatchObject({
      title: "Rohan Kendrekar",
      up: "/coaching?view=team",
      from: "Back to team",
    });
    expect(host.textContent).not.toContain("Saving your agreement");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("renders a single call's four pillars with no invented pattern or mastery gate", () => {
    const html = renderToStaticMarkup(
      <CallCoachingStory coaching={fictionalCallCoaching} />,
    );
    expect(html).toContain("What you should work on now");
    expect(html).toContain("What happened on this call");
    expect(html).toContain("Here’s what better looks like");
    expect(html).toContain("Try this on your next call");
    expect(html.match(/data-active-mission/g)).toHaveLength(1);
    expect(html).not.toContain("Not Enough Evidence");
    expect(html).not.toContain("Compare one more evidence moment");
    expect(html).not.toContain("<audio");
  });
  it("shows a synthetic monologue once when the lesson repeats it as an observation", () => {
    const quote =
      "One long fictional seller monologue, without an extra lesson finding. ".repeat(
        20,
      );
    const moment = {
      ...fictionalCallCoaching.evidence[0],
      quote,
      observation: quote,
    };
    const call = {
      ...fictionalCallCoaching,
      evidence: [moment],
      lesson: { ...fictionalCallCoaching.lesson!, own_call: moment },
    };
    const html = renderToStaticMarkup(<CallCoachingStory coaching={call} />);
    const container = document.createElement("div");
    container.innerHTML = html;
    expect(container.querySelector("blockquote")?.textContent).toBe(quote);
    expect(container.textContent?.split(quote)).toHaveLength(2);
    expect(container.textContent).toContain("Read the moment above.");
    expect(container.textContent).toContain("Read full quote");
    expect(container.textContent).toContain(call.mission!.behavior);
  });
  it("server data renders before account bootstrap and hydration does not fetch twice", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const props = {
      callId: fictionalCallCoaching.submission_id,
      initialResult: { data: fictionalCallCoaching, error: null } as const,
    };
    await act(async () => root.render(<CoachingPage {...props} />));
    expect(host.textContent).toContain("Ask one impact question.");
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
    mocks.access = {
      status: "ready",
      authenticated: true,
      context: {
        personId: fictionalCallCoaching.person_id,
        tenantId: fictionalCallCoaching.tenant_id,
        sessionId: "session-a",
      },
      retry: vi.fn(),
    };
    await act(async () => root.render(<CoachingPage {...props} />));
    expect(host.textContent).toContain("Ask one impact question.");
    expect(fetch).not.toHaveBeenCalled();
    mocks.access = {
      ...mocks.access,
      context: { ...mocks.access.context!, sessionId: "session-b" },
    };
    fetch.mockResolvedValue(new Response("private error", { status: 403 }));
    await act(async () => root.render(<CoachingPage {...props} />));
    expect(host.textContent).not.toContain("Ask one impact question.");
    expect(fetch).toHaveBeenCalledOnce();
  });
  it("heads one call's focus as one call, with no reason it can't give", () => {
    const html = renderToStaticMarkup(
      <CoachingStory
        coaching={{
          ...fictionalCoaching,
          focus: { ...fictionalCoaching.focus!, status: "provisional" },
        }}
      />,
    );
    expect(html).toContain("What happened on this call");
    for (const words of [
      "Why this keeps happening",
      "Why this focus",
      "Likely reason",
      "Compare the situations in two calls.",
    ])
      expect(html).not.toContain(words);
    // What was said on the call still stands there.
    expect(html).toContain("The handover consequence remained unclear.");
  });
  it("keeps six pillars in narrative order, one mission and honest unknown progress", () => {
    const html = renderToStaticMarkup(
      <CoachingStory coaching={fictionalCoaching} />,
    );
    const headings = [
      "What you should work on now",
      "Why this keeps happening",
      "Here’s what better looks like",
      "Try this on your next call",
      "See how you’re improving",
      "Where we go from here",
    ];
    let previous = -1;
    for (const heading of headings) {
      const position = html.indexOf(heading);
      expect(position).toBeGreaterThan(previous);
      previous = position;
    }
    expect(html.match(/data-active-mission/g)).toHaveLength(1);
    // A row with no answer is left out.
    expect(html).not.toContain("Not clear yet");
    expect(html).not.toContain("enough evidence to say why");
    expect(html).toContain("Not Enough Evidence");
    // Regression said honestly; no trend arrow without a known trend.
    expect(html).toContain("Not enough calls on this skill to tell yet");
    expect(html).not.toContain("Improving ↑");
    expect(html).not.toContain("autoplay");
    expect(html).not.toContain("<audio");
    expect(html).toContain("हैंडओवर");
    expect(html).toContain("कामाला");
    // Spec 12.6: agree / not completely, after the evidence; sharing below.
    expect(html.indexOf("Not completely")).toBeGreaterThan(
      html.indexOf("Where we go from here"),
    );
    expect(html).toContain("Who sees your coaching");
    // A fictional or shared rep's view is read-only: nothing to save.
    const readOnly = renderToStaticMarkup(
      <CoachingStory coaching={fictionalCoaching} readOnly />,
    );
    expect(readOnly).not.toContain("Not completely");
    expect(readOnly).not.toContain("Who sees your coaching");
  });
  it("teaches in the spec's order and keeps the text short beside a clip", () => {
    const position = (html: string, text: string) => {
      const at = html.indexOf(text);
      expect(at).toBeGreaterThan(-1);
      return at;
    };
    const wording = fictionalCoaching.lesson!.example_wording[0];
    const withClip = renderToStaticMarkup(
      <CoachingStory
        coaching={{ ...fictionalCoaching, media_clips: [fictionalClip] }}
      />,
    );
    const order = [
      fictionalCoaching.lesson!.quick_idea,
      'aria-label="Framework"',
      "Better direction",
      fictionalClip.title,
      "Read the full lesson",
      wording,
    ].map((text) => position(withClip, text));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    const textOnly = renderToStaticMarkup(
      <CoachingStory coaching={fictionalCoaching} />,
    );
    // The full lesson ends with the same active mission (spec 6.6).
    expect(position(textOnly, "Your next-call mission")).toBeGreaterThan(
      position(textOnly, "Quick checklist"),
    );
    expect(position(textOnly, wording)).toBeLessThan(
      position(textOnly, "Read the full lesson"),
    );
  });
  it("says an authored lesson's mission once in the lesson, not as its idea too", () => {
    // AC Sandbox's dataset gives one sentence as idea, better direction and mission.
    const mission =
      "Before describing the offer, ask for one recent example and one consequence of the problem.";
    const lesson = {
      ...fictionalCoaching.lesson!,
      quick_idea: mission,
      good_looks_like: `${mission.slice(0, -1)} `,
      better_direction: mission,
      next_call_connection: mission,
    };
    const html = renderToStaticMarkup(
      <CoachingStory coaching={{ ...fictionalCoaching, lesson }} />,
    );
    const start = html.indexOf('id="coaching-better"');
    const pillar = html.slice(start, html.indexOf('id="mission"', start));
    expect(start).toBeGreaterThan(-1);
    // Better direction, then the full lesson's closing mission (spec 6.6).
    expect(pillar.split(mission.slice(0, -1)).length - 1).toBe(2);
    expect(pillar).not.toContain("What good looks like");
    const distinct = renderToStaticMarkup(
      <CoachingStory coaching={fictionalCoaching} />,
    );
    expect(distinct).toContain(fictionalCoaching.lesson!.quick_idea);
    expect(distinct).toContain("What good looks like");
  });
  it("offers this call's quoted strength last in the lesson, playable", () => {
    const moment = fictionalCallCoaching.evidence[0];
    const html = renderToStaticMarkup(
      <CallCoachingStory
        coaching={{
          ...fictionalCallCoaching,
          strength: {
            title: "Asked for a consequence",
            explanation: "It made the problem specific.",
            evidence: [{ ...moment, quote: "What happened because of it?" }],
          },
        }}
      />,
    );
    const at = (text: string) => html.indexOf(text);
    expect(at("Use your strength")).toBeGreaterThan(at("Better direction"));
    expect(at("Use your strength")).toBeLessThan(at("Read the full lesson"));
    expect(html).toContain("What happened because of it?");
    expect(html).not.toContain("<audio");
    expect(
      renderToStaticMarkup(
        <CallCoachingStory coaching={fictionalCallCoaching} />,
      ),
    ).not.toContain("Use your strength");
  });
  it("names the call a My coaching strength came from, never a trait", () => {
    const moment = fictionalCoaching.evidence[0];
    const html = renderToStaticMarkup(
      <CoachingStory
        coaching={{
          ...fictionalCoaching,
          strength: {
            title: "Asked a follow-up",
            explanation: "It made the problem specific.",
            evidence: [moment],
          },
        }}
      />,
    );
    expect(html).toContain("Use your strength");
    expect(html).toContain("One call doesn’t prove a strength yet.");
    expect(html.lastIndexOf(moment.call_label)).toBeGreaterThan(
      html.indexOf("Use your strength"),
    );
  });
  it("says the report holds more suggestions while coaching keeps one", () => {
    const html = renderToStaticMarkup(
      <CallCoachingStory
        coaching={{ ...fictionalCallCoaching, other_suggestions: 2 }}
      />,
    );
    expect(html).toContain(
      "2 more suggestions there; Coaching keeps one focus",
    );
    expect(
      renderToStaticMarkup(
        <CallCoachingStory coaching={fictionalCallCoaching} />,
      ),
    ).not.toContain("more suggestion");
  });
  it("marks a call whose focus also came up on other calls, and only that call", () => {
    const row = (id: string, recurring: boolean | null) => ({
      submission_id: id,
      call_label: `Call ${id.slice(-1)}`,
      created_at: "2026-10-01T10:00:00Z",
      state: "ready" as const,
      focus_label: "Explore the consequence",
      recurring,
    });
    const html = renderToStaticMarkup(
      <CoachingStory
        coaching={{
          ...fictionalCoaching,
          calls: [
            row("00000000-0000-0000-0000-000000000091", true),
            row("00000000-0000-0000-0000-000000000092", false),
            row("00000000-0000-0000-0000-000000000093", null),
          ],
        }}
      />,
    );
    expect(html.match(/Also on other calls/g)).toHaveLength(1);
  });
  it("opens with the three newest calls on one column until asked", async () => {
    const calls = Array.from({ length: 5 }, (_, index) => ({
      submission_id: `00000000-0000-0000-0000-00000000009${index}`,
      call_label: `Call ${index + 1}`,
      created_at: `2026-10-0${index + 1}T10:00:00Z`,
      state: "ready" as const,
      focus_label: null,
    }));
    await act(async () =>
      root.render(<CoachingStory coaching={{ ...fictionalCoaching, calls }} />),
    );
    const list = host.querySelector('[aria-label="Your recent calls"]')!;
    expect(list.querySelectorAll("li")).toHaveLength(5);
    expect(list.parentElement!.hasAttribute("data-expanded")).toBe(false);
    const more = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Show all 5 calls",
    )!;
    await act(async () => more.click());
    expect(list.parentElement!.hasAttribute("data-expanded")).toBe(true);
    expect(host.textContent).not.toContain("Show all 5 calls");
  });
  it("shows what this skill's calls said since the mission, never success", () => {
    const html = renderToStaticMarkup(
      <CoachingStory
        coaching={{
          ...fictionalCoaching,
          progress: [
            {
              submission_id: fictionalCoaching.evidence[0].submission_id,
              created_at: "2026-10-09T10:00:00Z",
              state: "suggested",
              after_mission: false,
            },
            {
              submission_id: fictionalCoaching.evidence[1].submission_id,
              created_at: "2026-10-10T10:00:00Z",
              state: "no_suggestion",
              after_mission: true,
            },
            {
              submission_id: "00000000-0000-4000-8000-0000000000c3",
              created_at: "2026-10-11T10:00:00Z",
              state: "not_covered",
              after_mission: true,
            },
          ],
        }}
      />,
    );
    // The third call gave no chance to use the skill, so it isn't counted.
    expect(html).toContain(
      "Since your mission started: 1 of 1 call on this skill needed no fix. Too early to call it a change.",
    );
    expect(html.match(/data-mission-start/g)).toHaveLength(1);
    // The legend names the bar, and only when the bar is drawn.
    expect(html.match(/Mission started</g)).toHaveLength(1);
    expect(html).toContain("Not Enough Evidence");
    const before = renderToStaticMarkup(
      <CoachingStory
        coaching={{
          ...fictionalCoaching,
          progress: [
            {
              submission_id: fictionalCoaching.evidence[0].submission_id,
              created_at: "2026-10-09T10:00:00Z",
              state: "suggested",
              after_mission: false,
            },
          ],
        }}
      />,
    );
    expect(before).not.toContain("data-mission-start");
    expect(before).not.toContain("Mission started<");
  });
  it("leaves the loading frame once access settles: ready reads once, signed out asks to sign in", async () => {
    const loading = {
      status: "loading",
      authenticated: null,
      context: null,
      retry: vi.fn(),
    } as WorkspaceAccessValue;
    const fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(fictionalCoaching), {
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetch);
    const coachingReads = () =>
      fetch.mock.calls.filter(([url]) =>
        String(url).endsWith("/v1/me/coaching"),
      ).length;
    // Loading: the skeleton, and no read before the account is confirmed.
    mocks.access = loading;
    await act(async () => root.render(<CoachingPage />));
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    // Ready: one read, then the learner's six pillars and no skeleton.
    mocks.access = {
      status: "ready",
      authenticated: true,
      context: {
        personId: fictionalCoaching.person_id,
        tenantId: fictionalCoaching.tenant_id,
        sessionId: "session-a",
      },
      retry: vi.fn(),
    };
    await act(async () => root.render(<CoachingPage />));
    await act(async () => {});
    expect(coachingReads()).toBe(1);
    expect(host.querySelectorAll("section[data-coaching-pillar]")).toHaveLength(
      6,
    );
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
    // Loading again, then signed out: the sign-in card, never skeletons.
    mocks.access = loading;
    await act(async () => root.render(<CoachingPage key="signed-out" />));
    mocks.access = {
      ...loading,
      status: "unauthenticated",
      authenticated: false,
    };
    await act(async () => root.render(<CoachingPage key="signed-out" />));
    expect(host.textContent).toContain("Sign in for your Coaching");
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
    expect(coachingReads()).toBe(1);
  });
  it("ends a failed or missing read on the unavailable card, never on skeletons", async () => {
    mocks.access = {
      status: "ready",
      authenticated: true,
      context: {
        personId: fictionalCoaching.person_id,
        tenantId: fictionalCoaching.tenant_id,
        sessionId: "session-a",
      },
      retry: vi.fn(),
    };
    for (const [answer, notYet] of [
      [() => Promise.resolve(new Response("", { status: 404 })), true],
      [() => Promise.resolve(new Response("", { status: 409 })), true],
      [() => Promise.resolve(new Response("", { status: 500 })), false],
      [() => Promise.reject(new TypeError("network down")), false],
    ] as const) {
      vi.stubGlobal("fetch", vi.fn(answer));
      for (const callId of [null, fictionalCallCoaching.submission_id]) {
        await act(async () =>
          root.render(<CoachingPage key={`${callId}`} callId={callId} />),
        );
        await act(async () => {});
        expect(host.querySelector('[aria-busy="true"]')).toBeNull();
        // One call without coaching yet is no fault: said calmly, one way on.
        const calm = notYet && callId !== null;
        expect(host.textContent).toContain(
          calm ? "No coaching for this call yet" : "Coaching didn’t load",
        );
        expect(host.querySelector('[role="alert"]') === null).toBe(calm);
        if (calm) {
          expect(host.textContent).not.toContain("Try again");
          expect(
            host.querySelector(`a[href="/analysis/calls/${callId}"]`)
              ?.textContent,
          ).toContain("Open the call");
        }
      }
    }
  });
  it("has a loading skeleton and makes no request without a confirmed account", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await act(async () => root.render(<CoachingPage />));
    expect(host.textContent).toContain("My coaching");
    expect(fetch).not.toHaveBeenCalled();
    expect(renderToStaticMarkup(<CoachingSkeleton />)).toContain(
      'aria-label="Loading Coaching"',
    );
    expect(renderToStaticMarkup(<CoachingSkeleton />)).toContain(
      'aria-busy="true"',
    );
  });
  it("accepts a report focus as context while keeping the one active mission", () => {
    const before = structuredClone(fictionalCoaching.mission);
    const html = renderToStaticMarkup(
      <CoachingStory
        coaching={fictionalCoaching}
        requestedFocus="qualification"
      />,
    );
    expect(html).toContain("Your report brought you here for Qualification");
    expect(html.match(/data-active-mission/g)).toHaveLength(1);
    expect(fictionalCoaching.mission).toEqual(before);
    for (const input of [
      "unknown",
      "__proto__",
      "constructor",
      ["qualification"],
      null,
    ])
      expect(requestedSkill(input)).toBeUndefined();
    expect(requestedSkill("qualification")).toBe("qualification");
  });
  it("rejects a stale workspace response and clears prior learner data on context change", async () => {
    mocks.access = {
      status: "ready",
      authenticated: true,
      context: {
        personId: fictionalCoaching.person_id,
        tenantId: fictionalCoaching.tenant_id,
        sessionId: "session-a",
      },
      retry: vi.fn(),
    };
    const response = () =>
      new Response(JSON.stringify(fictionalCoaching), {
        headers: { "content-type": "application/json" },
      });
    const fetch = vi.fn().mockImplementation(async () => response());
    vi.stubGlobal("fetch", fetch);
    await act(async () => root.render(<CoachingPage />));
    expect(host.textContent).toContain("Ask one impact question.");
    mocks.access = {
      ...mocks.access,
      context: {
        ...mocks.access.context!,
        tenantId: "00000000-0000-0000-0000-000000000099",
      },
    };
    await act(async () => root.render(<CoachingPage />));
    expect(host.textContent).not.toContain("Ask one impact question.");
    expect(host.textContent).toContain("Your workspace changed. Try again.");
  });
  it("shows a corner recovery card with Try again after a network failure", async () => {
    mocks.access = {
      status: "ready",
      authenticated: true,
      context: {
        personId: fictionalCoaching.person_id,
        tenantId: fictionalCoaching.tenant_id,
        sessionId: "session-a",
      },
      retry: vi.fn(),
    };
    const fetch = vi
      .fn()
      .mockRejectedValue(new Error("private upstream diagnostic"));
    vi.stubGlobal("fetch", fetch);
    await act(async () => root.render(<CoachingPage />));
    expect(host.querySelector('aside[role="alert"]')?.textContent).toContain(
      "Try again",
    );
    expect(host.textContent).not.toContain("private upstream diagnostic");
  });
});
