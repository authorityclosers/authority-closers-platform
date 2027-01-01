// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ children }: { children: unknown }) => children,
}));
vi.mock("../notice-center", () => ({
  notify: () => undefined,
  dismissNotice: () => undefined,
}));

import { resetBackCloseForTests } from "../ui/back-close";
import { CallNext } from "./call-next";
import {
  AUTO_LOGGED,
  daytimeRetry,
  inTeamHours,
  LeadSheet,
  talkedNext,
} from "./lead-sheet";
import { reportSaid, WrapUpDone } from "./wrap-up";
import type { LeadDetail, LeadEvent } from "./leads-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ONE = "11111111-1111-4111-8111-111111111111";
const TWO = "22222222-2222-4222-8222-222222222222";
// The open lead's history (a call the phone logged, for the after-call tests).
let history: LeadEvent[] = [];

function detail(leadId: string, name: string): LeadDetail {
  return {
    lead: {
      lead_id: leadId,
      revision: 3,
      name,
      company: null,
      city: "Pune",
      language: null,
      interest: null,
      phone_last4: "3210",
      stage: "new",
      stage_label: "New",
      source: "manual",
      source_label: "Added by hand",
      owner_person_id: null,
      owner_name: null,
      why: "Call back now",
      why_kind: "due",
      next_action_at: null,
      created_at: "2026-10-18T04:00:00Z",
      attempts: 1,
      calls: 1,
      last_result: null,
      last_result_label: null,
      test_data: true,
    },
    phone: "+919876543210",
    email: null,
    owner_reason: null,
    next_action_note: null,
    fields: [],
    source_fields: [],
    events: leadId === ONE ? history : [],
    can_edit: true,
    can_assign: false,
    reps: [],
    call_mode: "phone",
  };
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  history = [];
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith(`/leads/${ONE}`) && !init?.method)
        return Response.json(detail(ONE, "Ravi Kulkarni"));
      if (url.endsWith(`/leads/${ONE}/dispose`))
        return Response.json(detail(ONE, "Ravi Kulkarni"));
      if (url.includes(`/next?skip=${ONE}`))
        return Response.json(detail(TWO, "Asha Fictional"));
      return Response.json({ detail: "Not Found" }, { status: 404 });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetBackCloseForTests();
  vi.unstubAllGlobals();
});

async function flush() {
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
}
const tile = (label: string) =>
  [...document.querySelectorAll("button")].find((button) =>
    button.textContent?.startsWith(label),
  )!;

// Dipak's Home + Leads handoff (31 Oct 2026, items 16-17): from Call Next, a
// missed call goes on through the list; a one-off call closes the question and
// stays on the lead (J213, 1 Nov 2026: a note or a follow-up often comes
// next). Since the wrap-up screen (round-2 board 1, 20 Nov 2026) the question
// is a screen of its own with four answers, and a one-off call ends on Saved
// with Back to the lead. No answer saves in its own tap (22 Dec 2026).
it.each([false, true])(
  "after a call opened with queue %s, a missed call saves",
  async (queue) => {
    const onNext = vi.fn();
    const onClose = vi.fn();
    await act(async () =>
      root.render(
        <LeadSheet
          leadId={ONE}
          me={null}
          onClose={onClose}
          onChanged={() => undefined}
          onNext={onNext}
          queue={queue}
        />,
      ),
    );
    await flush();
    // No call yet: the question waits behind its light chip.
    await act(async () => tile("Log a call").click());
    expect(document.querySelector("[data-wrap-up]")).not.toBeNull();
    expect(tile("I didn't call")).toBeDefined();
    await act(async () => tile("Not connected").click());
    await flush();
    expect(document.body.textContent).not.toContain("Step 2 of 2");
    expect(onClose).not.toHaveBeenCalled();
    if (queue) {
      expect(onNext).toHaveBeenCalledWith(ONE);
    } else {
      expect(onNext).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain("Saved");
      await act(async () => tile("Back to Ravi").click());
      // Still on the lead, the question answered and gone.
      expect(document.body.textContent).toContain("Ravi Kulkarni");
      expect(document.body.textContent).not.toContain("How did the call");
      expect(tile("Log a call")).toBeDefined();
    }
    expect(document.querySelector('[class*="nextUp"]')).toBeNull();
  },
);

it("asks once when opened to log a call, then stays on the lead", async () => {
  const onClose = vi.fn();
  await act(async () =>
    root.render(
      <LeadSheet
        leadId={ONE}
        me={null}
        intent="log"
        onClose={onClose}
        onChanged={() => undefined}
      />,
    ),
  );
  await flush();
  expect(document.body.textContent).toContain("How did the call with Ravi go?");
  await act(async () => tile("Not connected").click());
  await flush();
  await act(async () => tile("Back to Ravi").click());
  expect(onClose).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("Ravi Kulkarni");
  expect(document.body.textContent).not.toContain("How did the call");
});

// One shared "Call next" (Liquid Glass split, 22 Oct 2026): the same card wherever it sits.
it("has the founder's answers after a call too, only where they are on", async () => {
  const door = () => host.querySelector('[data-sx-feature="say_open"]');
  const after = (more: object) =>
    act(async () =>
      root.render(
        <WrapUpDone
          saved={{ ...detail(ONE, "Ravi Fictional"), ...more } as LeadDetail}
          talked={false}
          reportExpected={false}
          onBack={() => undefined}
        />,
      ),
    );
  await after({});
  expect(door()).toBeNull();
  await after({ say: { hold: false, price: null } });
  expect(door()?.textContent).toBe("What do I say?");
});

it("says plainly when nobody else is due", async () => {
  await act(async () =>
    root.render(<CallNext lead={null} saved onCall={() => undefined} />),
  );
  expect(host.textContent).toBe("Saved. Nobody else is due now.");
  await act(async () =>
    root.render(
      <CallNext
        lead={detail(TWO, "Asha Fictional")}
        onCall={() => undefined}
      />,
    ),
  );
  expect(host.textContent).toContain("Next up: Asha Fictional");
  expect(host.textContent).not.toContain("Saved.");
});

// "How did it go?" only after a real call (owner, 23 Oct 2026).
it("keeps the question behind a light chip until a real call", async () => {
  await act(async () =>
    root.render(
      <LeadSheet
        leadId={ONE}
        me={null}
        onClose={() => undefined}
        onChanged={() => undefined}
      />,
    ),
  );
  await flush();
  expect(host.textContent).not.toContain("How did the call");
  expect(document.body.textContent).not.toContain("How did the call");
  await act(async () => tile("Log a call").click());
  expect(document.body.textContent).toContain("How did the call with Ravi go?");
});

it("asks straight away after a call the phone logged with talk time", async () => {
  history = [
    {
      kind: "call",
      at: new Date(Date.now() - 3 * 60_000).toISOString(),
      actor_name: null,
      stage: null,
      stage_label: null,
      reason: null,
      reason_label: null,
      connected: true,
      note: null,
      next_action_at: null,
      owner_name: null,
      previous_owner_name: null,
      allocation_reason: null,
      source_label: null,
      submission_id: null,
      simulated: null,
      duration_seconds: 82,
      via: "phone",
      direction: "outgoing",
    },
  ];
  await act(async () =>
    root.render(
      <LeadSheet
        leadId={ONE}
        me={null}
        onClose={() => undefined}
        onChanged={() => undefined}
      />,
    ),
  );
  await flush();
  const text = document.body.textContent ?? "";
  // The wrap-up screen asks, the phone's talk time under the lead's name.
  expect(document.querySelector("[data-wrap-up]")).not.toBeNull();
  // The phone says they talked: straight to step 2, one tap back to change.
  expect(text).toContain("Step 2 of 2");
  expect(text).toContain("What happens next?");
  expect(text).toContain("Talked 1\u00a0min 22\u00a0s · just now");
  expect(text).toContain(
    "Your phone says you talked for 1\u00a0min 22\u00a0s.",
  );
  // One quiet line above the step: the call history logged it already (Play
  // review video, 13 Dec 2026).
  const logged = document.querySelector(
    '[data-sx-feature="wrap_up_auto_logged"]',
  );
  expect(logged?.textContent).toBe(
    "Call logged automatically from call history. Add notes (optional).",
  );
  expect(logged?.textContent).toBe(AUTO_LOGGED);
  expect(logged?.nextElementSibling?.textContent).toContain("Step 2 of 2");
  expect(tile("Log a call")).toBeUndefined();
});

// ph2-13 (phone personas, 1 Nov 2026): a round opens the lead's card first,
// with Call and Skip; Skip goes on to the next lead and saves nothing.
it.each([true, false])(
  "offers Skip beside Call only in a round (%s)",
  async (queue) => {
    const onNext = vi.fn();
    const fetchMock = vi.mocked(fetch);
    await act(async () =>
      root.render(
        <LeadSheet
          leadId={ONE}
          me={null}
          onClose={() => undefined}
          onChanged={() => undefined}
          onNext={onNext}
          queue={queue}
        />,
      ),
    );
    await flush();
    const skip = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Skip",
    );
    if (!queue) {
      expect(skip).toBeUndefined();
      return;
    }
    const calls = fetchMock.mock.calls.length;
    await act(async () => skip!.click());
    // Skip sends the lead to the round's end (competitor teardown 2).
    expect(onNext).toHaveBeenCalledWith(ONE, true);
    // Nothing saved: no request beyond the lead's own read.
    expect(
      fetchMock.mock.calls
        .slice(calls)
        .filter(
          ([, init]) => (init as RequestInit | undefined)?.method === "POST",
        ),
    ).toHaveLength(0);
  },
);

// QA robot bbc3aca3 (1 Nov 2026): "is your lead now" opened a lead that had
// moved on, and the sheet offered a Try again that could never work.
it("says a lead that moved off your desk has, with Close and no Try again", async () => {
  const onClose = vi.fn();
  await act(async () =>
    root.render(
      <LeadSheet
        leadId="33333333-3333-4333-8333-333333333333"
        me={null}
        onClose={onClose}
        onChanged={() => undefined}
      />,
    ),
  );
  await flush();
  expect(document.body.textContent).toContain(
    "This lead isn't on your desk any more",
  );
  expect(tile("Try again")).toBeUndefined();
  await act(async () => tile("Close").click());
  expect(onClose).toHaveBeenCalledTimes(1);
});

// After a call: two big answers. Not connected asks no date and no next step;
// why it didn't connect is in reach, each reason one tap.
it("asks two things after a call, the reasons one tap away", async () => {
  await openQuestion();
  const group = document.querySelector('[aria-label="How did the call go?"]')!;
  expect(
    [...group.querySelectorAll("button")].map((b) => b.textContent),
  ).toEqual(["We talked", "Not connected"]);
  for (const label of ["Busy", "Switched off", "Wrong number", "Other reason"])
    expect(tile(label), label).toBeDefined();
  expect(document.querySelector('[aria-label="When"]')).toBeNull();
  expect(document.body.textContent).not.toContain("Next try");
  await act(async () => tile("Busy").click());
  await flush();
  expect(disposeCalls()).toHaveLength(1);
  const body = sentBody();
  expect(body).toMatchObject({ connected: false, reason: "busy" });
  // Planned by the app, in the working day.
  expect(new Date(body.follow_up_at).getTime()).toBeGreaterThan(Date.now());
  expect(document.body.textContent).toContain("Saved");
});

// v1.93 (round-2 board 1, option B, owner 22 Nov 2026: "Yes, build them"):
// step 2 starts ready to save, the likely next step chosen and the follow-up
// time filled; the other stages one tap down; one back arrow.
it("starts step 2 ready: Interested chosen, tomorrow's time, one way back", async () => {
  await act(async () =>
    root.render(
      <LeadSheet
        leadId={ONE}
        me={null}
        intent="log"
        onClose={() => undefined}
        onChanged={() => undefined}
      />,
    ),
  );
  await flush();
  // One tap may be all: nothing says there are two steps yet.
  expect(document.body.textContent).not.toContain("Step 1 of 2");
  // A call logged by hand: nothing says the call history logged it.
  expect(document.body.textContent).not.toContain(AUTO_LOGGED);
  await act(async () => tile("We talked").click());
  expect(document.body.textContent).toContain("Step 2 of 2");
  const group = document.querySelector('[aria-label="Next step"]')!;
  expect(
    [...group.querySelectorAll("button")].map((b) => b.textContent),
  ).toEqual(["Interested", "Send details", "Call back", "Not interested"]);
  expect(group.querySelector('[aria-pressed="true"]')?.textContent).toBe(
    "Interested",
  );
  // Nothing missing to say: Save is ready.
  expect(document.body.textContent).not.toContain("to save");
  expect(
    document.querySelectorAll('button[aria-label="Change how it went"]'),
  ).toHaveLength(1);
  expect(tile("Tomorrow").getAttribute("aria-pressed")).toBe("true");
  // The organisation's other stages, one tap down.
  expect(document.querySelector('[aria-label="What happens next"]')).toBeNull();
  await act(async () => tile("Change stage").click());
  // Only the stages none of the four is, under "Stage", none lit twice
  // (v1.93 judge round 2); the toggle keeps its words.
  const others = document.querySelector('[aria-label="What happens next"]')!;
  expect(
    [...others.querySelectorAll("button")].map((b) => b.textContent),
  ).toEqual(["Won"]);
  expect(others.querySelector('[aria-pressed="true"]')).toBeNull();
  expect(others.parentElement?.textContent).toMatch(/^Stage/);
  expect(tile("Change stage").getAttribute("aria-expanded")).toBe("true");
  await act(async () => tile("Save").click());
  await flush();
  const sent = vi
    .mocked(fetch)
    .mock.calls.find(([url]) => String(url).endsWith("/dispose"));
  const body = JSON.parse(String(sent?.[1]?.body));
  expect(body).toMatchObject({ connected: true, stage: "interested" });
  expect(new Date(body.follow_up_at).getTime()).toBeGreaterThan(Date.now());
  expect(document.body.textContent).toContain("Saved");
});

it("says only what it knows of the report on its way", () => {
  expect(reportSaid(null, "Ravi")).toEqual({
    title: "Checking for the recording",
    line: null,
    voice: "rest",
  });
  expect(
    reportSaid(
      { done: 3, label: "Uploading", stuck: false, recording: "arrived" },
      "Ravi",
    ),
  ).toEqual({
    title: "Recording found",
    line: "Sending it now",
    voice: "working",
  });
  const making = {
    done: 4,
    label: "Analysing",
    stuck: false,
    recording: "arrived",
  } as const;
  // Neither the step nor the time left is made up before the server says it.
  expect(reportSaid(making, "Ravi")).toEqual({
    title: "Your call report is on its way",
    line: null,
    voice: "working",
  });
  const said = (step: number | null, etaSeconds: number | null) =>
    reportSaid(making, "Ravi", { step, etaSeconds, state: "making" });
  expect(said(0, 110)).toMatchObject({
    title: "Listening to your call",
    line: "Ready in about 2 min",
  });
  expect(said(1, 60)).toMatchObject({
    title: "Finding what matters",
    line: "Ready in about 1 min",
  });
  expect(said(2, 20)).toMatchObject({
    title: "Writing your report",
    line: "Almost ready",
  });
  expect(said(2, null).line).toBeNull();
  // The call's own read may know it is ready, or stopped, before the phone's.
  expect(
    reportSaid(making, "Ravi", {
      step: null,
      etaSeconds: null,
      state: "ready",
    }),
  ).toMatchObject({ title: "Your call report is ready", voice: "done" });
  for (const stopped of [
    reportSaid({ ...making, stuck: true }, "Ravi"),
    reportSaid(making, "Ravi", { step: 1, etaSeconds: 60, state: "stopped" }),
  ])
    expect(stopped).toEqual({
      title: "The report isn't finished",
      line: "The call is saved. You can open it from Ravi's page.",
      voice: "rest",
    });
  expect(
    reportSaid(
      {
        done: 0,
        label: "No recording after 30 minutes",
        stuck: false,
        ended: true,
        recording: "not found",
      },
      "Ravi",
    ).title,
  ).toBe("No recording for this call");
});

it("ends a talk on Saved with its report's state and one Call next lead", async () => {
  const saved = {
    ...detail(ONE, "Ravi Kulkarni"),
    lead: { ...detail(ONE, "Ravi Kulkarni").lead, stage_label: "Interested" },
  };
  const onCallNext = vi.fn();
  await act(async () =>
    root.render(
      <WrapUpDone
        saved={saved}
        talked
        reportExpected
        onCallNext={onCallNext}
        onBack={() => undefined}
      />,
    ),
  );
  expect(host.textContent).toContain("Checking for the recording");
  expect(host.textContent).not.toContain("Analyse");
  const next = tile("Call next lead");
  expect(next.className).toMatch(/primary/);
  expect(tile("Back to Ravi").className).toMatch(/secondary/);
  await act(async () => next.click());
  expect(onCallNext).toHaveBeenCalledTimes(1);
  // Undo sits on the Saved screen itself, only while the server offers it.
  expect(tile("Undo")).toBeUndefined();
  const onUndo = vi.fn();
  await act(async () =>
    root.render(
      <WrapUpDone
        saved={saved}
        talked
        reportExpected
        onUndo={onUndo}
        onBack={() => undefined}
      />,
    ),
  );
  await act(async () => tile("Undo").click());
  expect(onUndo).toHaveBeenCalledTimes(1);
});

// v1.93 judge round 3: a missed call's next try fell at 4 am (the desk's own
// gap). It is chosen in the working day and sent as the follow-up.
it("puts a missed call's next try in the working day", () => {
  const at = (iso: string) => new Date(iso);
  // 2 pm, first try: in 1 hour, inside the day.
  expect(daytimeRetry(0, at("2026-11-23T14:00:00")).pick).toBe("hour");
  // 8 pm, first try: 9 pm is late, so tomorrow 10:00 (the Tomorrow chip).
  expect(daytimeRetry(0, at("2026-11-23T20:00:00")).pick).toBe("morning");
  // 4 am, later try: 4 am tomorrow is early, so 10:00 that morning (the
  // Tomorrow chip).
  const early = daytimeRetry(2, at("2026-11-23T04:02:00"));
  expect(early.pick).toBe("morning");
  expect(early.custom).toBe("2026-11-24T10:00");
  // 9 pm, later try: tomorrow morning, never skipping tomorrow.
  expect(daytimeRetry(2, at("2026-11-23T21:00:00")).pick).toBe("morning");
  // 3 pm, later try: the same time tomorrow, inside the day.
  expect(daytimeRetry(2, at("2026-11-23T15:00:00")).custom).toBe(
    "2026-11-24T15:00",
  );
});

const disposeCalls = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(
      ([url, init]) =>
        String(url).endsWith("/dispose") && init?.method === "POST",
    );

async function openQuestion() {
  await act(async () =>
    root.render(
      <LeadSheet
        leadId={ONE}
        me={null}
        intent="log"
        onClose={() => undefined}
        onChanged={() => undefined}
      />,
    ),
  );
  await flush();
}

// Dipak for Kavita's sellers (22 Dec 2026): about nine calls in ten end
// unanswered. No answer ("Not received") saves in its own tap: one request,
// no step 2, no time to pick; the next try is the working-day one step 2
// would have chosen (v1.93 judge round 3: never 4 am).
it("saves Not connected in one tap, one request, the next try in the working day", async () => {
  await openQuestion();
  await act(async () => tile("Not connected").click());
  await flush();
  const sent = disposeCalls();
  expect(sent).toHaveLength(1);
  const body = JSON.parse(String(sent[0][1]?.body));
  expect(body).toMatchObject({ connected: false, reason: "did_not_pick" });
  expect(body.stage).toBeUndefined();
  expect(body.step).toBeUndefined();
  const when = new Date(body.follow_up_at);
  const minutes = when.getHours() * 60 + when.getMinutes();
  expect(minutes).toBeGreaterThanOrEqual(9 * 60 + 30);
  expect(minutes).toBeLessThanOrEqual(19 * 60 + 30);
  expect(when.getTime()).toBeGreaterThan(Date.now());
  // Never a second screen or a time picker: straight to Saved.
  expect(document.body.textContent).not.toContain("When to try again?");
  expect(document.querySelector('[aria-label="When"]')).toBeNull();
  expect(document.body.textContent).toContain("Saved");
});

it("saves Wrong number in one tap too, with no next try", async () => {
  await openQuestion();
  await act(async () => tile("Wrong number").click());
  await flush();
  const sent = disposeCalls();
  expect(sent).toHaveLength(1);
  const body = JSON.parse(String(sent[0][1]?.body));
  expect(body).toMatchObject({ connected: false, reason: "invalid_number" });
  expect(body.follow_up_at).toBeUndefined();
  expect(document.body.textContent).not.toContain("Save and move on");
  expect(document.body.textContent).toContain("Saved");
});

it("sends one request when Not connected is tapped twice", async () => {
  await openQuestion();
  await act(async () => {
    tile("Not connected").click();
    tile("Not connected").click();
  });
  await flush();
  expect(disposeCalls()).toHaveLength(1);
});

it("keeps the answer chosen, Save one tap away, when the one-tap save is refused", async () => {
  const served = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) =>
    String(url).endsWith("/dispose")
      ? Response.json(
          { detail: "This lead changed while you were on it." },
          { status: 409 },
        )
      : served(url, init),
  );
  await openQuestion();
  await act(async () => tile("Not connected").click());
  await flush();
  expect(disposeCalls()).toHaveLength(1);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Someone changed this lead",
  );
  // Nothing lost: No answer is chosen, its next try shown, Save one tap away.
  expect(tile("Not connected").getAttribute("aria-pressed")).toBe("true");
  expect(document.body.textContent).toMatch(/Next try .*\d{1,2}:\d{2}/);
  expect(document.querySelector('[aria-label="When"]')).toBeNull();
  vi.mocked(fetch).mockImplementation(served);
  await act(async () => tile("Save").click());
  await flush();
  const sent = disposeCalls();
  expect(sent).toHaveLength(2);
  expect(JSON.parse(String(sent[1][1]?.body))).toMatchObject({
    connected: false,
    reason: "did_not_pick",
  });
  expect(document.body.textContent).toContain("Saved");
});

// The rarer reasons are behind Other reason; the app still plans the next try, and
// Change is there for another time.
it("opens every reason behind Other reason, ready to save once one is picked", async () => {
  await openQuestion();
  await act(async () => tile("Other reason").click());
  expect(disposeCalls()).toHaveLength(0);
  await act(async () => tile("Couldn't connect").click());
  expect(document.body.textContent).toMatch(/Next try .*\d{1,2}:\d{2}/);
  await act(async () => tile("Change").click());
  await act(async () => tile("In 30 min").click());
  await act(async () => tile("Save").click());
  await flush();
  const sent = disposeCalls();
  expect(sent).toHaveLength(1);
  const body = JSON.parse(String(sent[0][1]?.body));
  expect(body).toMatchObject({ connected: false, reason: "not_connected" });
  const ahead = new Date(body.follow_up_at).getTime() - Date.now();
  expect(ahead).toBeGreaterThan(28 * 60_000);
  expect(ahead).toBeLessThanOrEqual(30 * 60_000);
});

it("says when the next try is on Saved, and Change moves it", async () => {
  const onNextTry = vi.fn(async () => null);
  const at = new Date();
  at.setDate(at.getDate() + 1);
  at.setHours(10, 0, 0, 0);
  const base = detail(ONE, "Ravi Kulkarni");
  await act(async () =>
    root.render(
      <WrapUpDone
        saved={{
          ...base,
          lead: {
            ...base.lead,
            stage_label: "Not Connected",
            next_action_at: at.toISOString(),
          },
        }}
        talked={false}
        reportExpected
        onNextTry={onNextTry}
        onBack={() => undefined}
      />,
    ),
  );
  expect(host.textContent).toMatch(/Not Connected · next try tomorrow 10:00/);
  // No report to wait for: nobody talked.
  expect(host.textContent).not.toContain("report");
  await act(async () => tile("Change").click());
  await act(async () => tile("In 15 min").click());
  await act(async () => tile("Set next try").click());
  expect(onNextTry).toHaveBeenCalledTimes(1);
  const [picked] = onNextTry.mock.calls[0] as unknown as [Date];
  expect(picked.getTime() - Date.now()).toBeGreaterThan(14 * 60_000);
  expect(tile("Set next try")).toBeUndefined();
});

// v1.93.1 (owner, 22 Nov 2026): the next try uses the team's real hours, in the
// team's clock, skipping days off; never before the team opens.
it("puts the next try in the team's own hours, skipping days off", () => {
  const ist = (wall: string) => new Date(`${wall}+05:30`);
  const monSat = {
    days: [0, 1, 2, 3, 4, 5],
    start: "09:30",
    end: "19:30",
    timezone: "Asia/Kolkata",
  };
  // Inside the hours: kept as it is.
  expect(inTeamHours(ist("2026-11-27T15:00:00"), monSat)).toEqual(
    ist("2026-11-27T15:00:00"),
  );
  // Saturday night: Sunday is off, so Monday 10:00.
  expect(inTeamHours(ist("2026-11-28T21:00:00"), monSat)).toEqual(
    ist("2026-11-30T10:00:00"),
  );
  // The company is off on Monday and Tuesday too: Wednesday 10:00, in any clock.
  const festival = { ...monSat, days_off: ["2026-11-30", "2026-12-01"] };
  expect(inTeamHours(ist("2026-11-28T21:00:00"), festival)).toEqual(
    ist("2026-12-02T10:00:00"),
  );
  expect(inTeamHours(ist("2026-11-30T15:00:00"), festival)).toEqual(
    ist("2026-12-02T10:00:00"),
  );
  // More days off than a week has: still the first day they work again.
  const closed = Array.from({ length: 12 }, (_, day) =>
    new Date(Date.UTC(2026, 10, 27 + day)).toISOString().slice(0, 10),
  );
  expect(
    inTeamHours(ist("2026-11-27T15:00:00"), { ...monSat, days_off: closed }),
  ).toEqual(ist("2026-12-09T10:00:00"));
  // Early morning: that day's 10:00, after the 9:30 opening.
  expect(inTeamHours(ist("2026-11-27T04:02:00"), monSat)).toEqual(
    ist("2026-11-27T10:00:00"),
  );
  // A team that opens at 10:30: never before it opens.
  expect(
    inTeamHours(ist("2026-11-27T06:00:00"), { ...monSat, start: "10:30" }),
  ).toEqual(ist("2026-11-27T10:30:00"));
  // A missed call on Saturday at 7 pm: 8 pm is closed, Monday 10:00.
  const missed = daytimeRetry(0, ist("2026-11-28T19:00:00"), monSat);
  expect(new Date(missed.custom).getTime()).toBe(
    new Date(
      inTeamHours(ist("2026-11-30T10:00:00"), monSat).getTime(),
    ).setSeconds(0, 0),
  );
  // After a talk on the day before Christmas, a day off: the day after it.
  const eve = talkedNext(ist("2026-12-24T15:00:00"), {
    ...monSat,
    days_off: ["2026-12-25"],
  });
  expect(new Date(eve.custom).getTime()).toBe(
    ist("2026-12-26T10:00:00").getTime(),
  );
  // After a talk on Friday, with a Monday to Friday team: Monday 10:00.
  const weekdays = { ...monSat, days: [0, 1, 2, 3, 4] };
  const talked = talkedNext(ist("2026-11-27T15:00:00"), weekdays);
  expect(talked.pick).toBe("custom");
  expect(new Date(talked.custom).getTime()).toBe(
    ist("2026-11-30T10:00:00").getTime(),
  );
  // A team that calls two days a week: both closed cost it the whole week.
  const weekend = {
    ...monSat,
    days: [5, 6],
    days_off: ["2026-12-26", "2026-12-27"],
  };
  expect(inTeamHours(ist("2026-12-22T21:00:00"), weekend)).toEqual(
    ist("2027-01-02T10:00:00"),
  );
});

// v1.94 (the real-iPhone check, 22 Nov 2026): with the keyboard up, the
// wrap-up fits what is still seen, so Save rides just above the keyboard.
it("fits the wrap-up to the visual viewport while the keyboard is up", async () => {
  const view = new EventTarget() as EventTarget & {
    height: number;
    offsetTop: number;
  };
  view.height = 844;
  view.offsetTop = 0;
  vi.stubGlobal("visualViewport", view);
  Object.defineProperty(window, "innerHeight", {
    value: 844,
    configurable: true,
  });
  await act(async () =>
    root.render(
      <LeadSheet
        leadId={ONE}
        me={null}
        intent="log"
        onClose={() => undefined}
        onChanged={() => undefined}
      />,
    ),
  );
  await flush();
  const layer = document.querySelector<HTMLElement>("[data-wrap-up]")!;
  expect(layer.style.height).toBe("");
  view.height = 420;
  view.offsetTop = 60;
  await act(async () => view.dispatchEvent(new Event("resize")));
  expect(layer.style.top).toBe("60px");
  expect(layer.style.height).toBe("420px");
  view.height = 844;
  view.offsetTop = 0;
  await act(async () => view.dispatchEvent(new Event("resize")));
  expect(layer.style.height).toBe("");
});

// v1.94 (the real-iPhone check): Back from the wrap-up keeps the question on
// the lead (the W2 rule) and the Call band with it.
it("keeps the Call band when the question waits on the lead", async () => {
  await act(async () =>
    root.render(
      <LeadSheet
        leadId={ONE}
        me={null}
        intent="log"
        onClose={() => undefined}
        onChanged={() => undefined}
      />,
    ),
  );
  await flush();
  expect(document.querySelector("[data-call-band]")).toBeNull();
  await act(async () =>
    (
      document.querySelector(
        'button[aria-label="Back to Ravi Kulkarni"]',
      ) as HTMLButtonElement
    ).click(),
  );
  expect(document.querySelector("[data-wrap-up]")).toBeNull();
  expect(document.body.textContent).toContain("How did the call with Ravi go?");
  expect(document.querySelector("[data-call-band]")).not.toBeNull();
});

const sentBody = () => JSON.parse(String(disposeCalls()[0]?.[1]?.body));
/** The lead as a server that reads `follow_up_chosen` (or not) gives it. */
function serve(reads: boolean) {
  const served = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) =>
    String(url).endsWith(`/leads/${ONE}`) && !init?.method
      ? Response.json({
          ...detail(ONE, "Ravi Kulkarni"),
          ...(reads ? { takes_follow_up_chosen: true } : {}),
        })
      : served(url, init),
  );
}

// The next call's time left as the question opened gives way to a day the
// customer named on the call: the answer says nobody chose it.
it("says the next call's time was left as it opened, or was picked", async () => {
  serve(true);
  await openQuestion();
  await act(async () => tile("We talked").click());
  await act(async () => tile("Save").click());
  await flush();
  expect(sentBody()).toMatchObject({
    connected: true,
    follow_up_chosen: false,
  });
});

it("sends a picked time as the seller's own, This evening's days included", async () => {
  serve(true);
  await openQuestion();
  await act(async () => tile("We talked").click());
  await act(async () => tile("In 2 days").click());
  await act(async () => tile("Save").click());
  await flush();
  const body = sentBody();
  expect(body.follow_up_chosen).toBeUndefined();
  const wanted = new Date();
  wanted.setDate(wanted.getDate() + 2);
  wanted.setHours(10, 0, 0, 0);
  expect(new Date(body.follow_up_at).getTime()).toBe(wanted.getTime());
});

it("says nothing of it to a server that doesn't read it yet", async () => {
  serve(false);
  await openQuestion();
  await act(async () => tile("We talked").click());
  await act(async () => tile("Save").click());
  await flush();
  expect(sentBody()).not.toHaveProperty("follow_up_chosen");
});
