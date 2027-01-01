import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notices = vi.hoisted(() => ({
  shown: [] as Array<{ title: string; message?: string }>,
}));
vi.mock("../notice-center", async (load) => ({
  ...(await load<typeof import("../notice-center")>()),
  notify: (notice: { title: string; message?: string }) =>
    notices.shown.push(notice),
}));

const felt = vi.hoisted(() => ({ kinds: [] as string[] }));
vi.mock("../ui/haptics", async (load) => ({
  ...(await load<typeof import("../ui/haptics")>()),
  haptic: (kind: string) => felt.kinds.push(kind),
}));

import {
  replayWrites,
  resetWrites,
  setWriteIdentity,
} from "../sync/write-queue";
import {
  CallOutcome,
  CONFIRM_WAIT_MS,
  saveTrouble,
  stageAfterTalk,
} from "./lead-sheet";
import { LeadsError, type LeadDetail, type Stage } from "./leads-client";
import { missedReason, type NativeCall } from "./native-phone";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/link", () => ({
  default: ({ children }: { children: unknown }) => children,
}));

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  Element.prototype.scrollIntoView = () => undefined;
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function lead(stage: Stage): LeadDetail {
  return {
    lead: {
      lead_id: "11111111-1111-4111-8111-111111111111",
      revision: 3,
      name: "Ravi Kulkarni",
      company: null,
      city: null,
      language: null,
      interest: null,
      phone_last4: "3210",
      stage,
      stage_label: stage,
      source: "manual",
      source_label: "Added by hand",
      owner_person_id: null,
      owner_name: null,
      why: "",
      why_kind: "open",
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
    events: [],
    can_edit: true,
    can_assign: false,
    reps: [],
    call_mode: "phone",
  };
}

const heard = (result: NativeCall["result"]): NativeCall => ({
  leadId: "11111111-1111-4111-8111-111111111111",
  number: "+919876543210",
  startedMs: 1,
  endedMs: 9000,
  durationSeconds: 0,
  connected: false,
  result,
  recording: null,
  final: true,
});

const tile = (label: string) =>
  [...host.querySelectorAll("button")].find((button) =>
    button.textContent?.startsWith(label),
  )!;

async function show(detail: LeadDetail, call: NativeCall | null = null) {
  await act(async () =>
    root.render(
      <CallOutcome
        detail={detail}
        submitLabel="Save"
        attention={false}
        heard={call}
        beforeSave={async () => detail}
        onSaved={() => undefined}
      />,
    ),
  );
}

describe("the after-call sheet (UX study item 6)", () => {
  it("keeps This evening ahead when six has passed before Save", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 11, 23, 16, 0));
      const fetchMock = vi.fn<typeof fetch>(
        async () => new Response(JSON.stringify(lead("interested"))),
      );
      vi.stubGlobal("fetch", fetchMock);
      await show(lead("interested"));
      await act(async () => tile("We talked").click());
      await act(async () => tile("This evening").click());
      vi.setSystemTime(new Date(2026, 11, 23, 18, 20));
      await act(async () => tile("Save").click());
      const saved = fetchMock.mock.calls.find(([url]) =>
        String(url).endsWith("/dispose"),
      )!;
      const sent = JSON.parse(String(saved[1]?.body));
      expect(new Date(sent.follow_up_at)).toEqual(
        new Date(2026, 11, 23, 20, 20),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("never passes the next try's time off as the date picked for the next call", async () => {
    await show(lead("interested"));
    await act(async () => tile("We talked").click());
    await act(async () => tile("Pick date").click());
    await act(async () => tile("Not connected").click());
    await act(async () => tile("We talked").click());
    expect(tile("Pick date").getAttribute("aria-pressed")).toBe("false");
    expect(tile("Tomorrow morning").getAttribute("aria-pressed")).toBe("true");
  });

  it("chooses the lead's stage again after We talked", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify(lead("interested"))),
    );
    vi.stubGlobal("fetch", fetchMock);
    await show(lead("interested"));
    await act(async () => tile("We talked").click());
    expect(tile("Interested").getAttribute("aria-pressed")).toBe("true");
    // Not connected, then back: the stage comes back too.
    await act(async () => tile("Not connected").click());
    await act(async () => tile("Other reason").click());
    // Its reasons never repeat the heading (persona QA, 31 Oct 2026).
    expect(tile("Couldn't connect")).toBeDefined();
    expect(host.textContent).not.toContain("Call didn't go through");
    await act(async () => tile("We talked").click());
    expect(tile("Interested").getAttribute("aria-pressed")).toBe("true");
    await act(async () => tile("Save").click());
    // The save, not the read of "Interested in" values before it.
    const sent = fetchMock.mock.calls.find((call) =>
      String(call[0]).endsWith("/dispose"),
    );
    const body = JSON.parse(sent?.[1]?.body as string);
    expect(body).toMatchObject({ connected: true, stage: "interested" });
  });

  it.each([true, false])(
    "leaves the next step to the seller in the company app (its own screen: %s)",
    async (wrapUp) => {
      const agent = vi
        .spyOn(window.navigator, "userAgent", "get")
        .mockReturnValue("Android SalesXrayApp/1.0.219 SalesXrayCompany/1");
      const fetchMock = vi.fn<typeof fetch>(
        async () => new Response(JSON.stringify(lead("interested"))),
      );
      vi.stubGlobal("fetch", fetchMock);
      const saves = () =>
        fetchMock.mock.calls.filter(([url]) =>
          String(url).endsWith("/dispose"),
        );
      const detail = lead("interested");
      await act(async () =>
        root.render(
          <CallOutcome
            detail={detail}
            submitLabel="Save"
            attention={false}
            wrapUp={wrapUp}
            beforeSave={async () => detail}
            onSaved={() => undefined}
          />,
        ),
      );
      await act(async () => tile("We talked").click());
      expect(tile("Interested").getAttribute("aria-pressed")).toBe("false");
      await act(async () => tile("Save").click());
      expect(saves()).toHaveLength(0);
      expect(host.textContent).toContain("Pick what happens next to save");
      await act(async () => tile("Interested").click());
      await act(async () => tile("Save").click());
      expect(JSON.parse(String(saves()[0]?.[1]?.body))).toMatchObject({
        connected: true,
        stage: "interested",
      });
      agent.mockRestore();
    },
  );

  it("leaves the stage open for a new lead", async () => {
    await show(lead("new"));
    await act(async () => tile("We talked").click());
    expect(
      host.querySelectorAll(
        '[aria-label="What happens next"] [aria-pressed="true"]',
      ),
    ).toHaveLength(0);
  });

  // Owner, 22 Oct 2026: Save looked dead after We talked, and nothing said why.
  it("says what Save still needs, and saves nothing until it is picked", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify(lead("new"))),
    );
    vi.stubGlobal("fetch", fetchMock);
    await show(lead("new"));
    await act(async () => tile("We talked").click());
    const hint = () => host.querySelector('p[role="status"]');
    expect(hint()?.textContent).toBe("Pick what happens next to save");
    const save = tile("Save");
    expect(save.disabled).toBe(false);
    // Nothing is saved: the only read is the "Interested in" values.
    const saves = () =>
      fetchMock.mock.calls.filter(
        (call) => !String(call[0]).endsWith("/leads/interests"),
      );
    await act(async () => save.click());
    expect(saves()).toHaveLength(0);
    expect(hint()?.getAttribute("data-nudged")).toBe("true");
    // The missing step lights up, and again on the next tap.
    const step = () => host.querySelector("[data-nudge]");
    expect(step()?.getAttribute("data-nudge")).toBe("odd");
    expect(step()?.textContent).toContain("What happens next?");
    await act(async () => save.click());
    expect(step()?.getAttribute("data-nudge")).toBe("even");
    expect(saves()).toHaveLength(0);
  });

  it.each(["dialer", "lead_start"])(
    "omits phone evidence on both manual steps for %s",
    async (confirmation) => {
      await show(lead("new"), { ...heard("no_network"), confirmation });
      expect(host.textContent).not.toMatch(/time away|your phone says/i);
      await act(async () => tile("We talked").click());
      expect(host.textContent).toContain("What happens next");
      expect(host.textContent).not.toMatch(/time away|your phone says/i);
    },
  );
  it("pre-fills No network when the phone had none", async () => {
    await show(lead("new"), heard("no_network"));
    expect(tile("No network").getAttribute("aria-pressed")).toBe("true");
    expect(host.textContent).toContain("Your phone says it had no network.");
  });

  it("pre-fills Cut the call when they declined", async () => {
    await show(lead("follow_up"), heard("rejected"));
    expect(tile("Cut the call").getAttribute("aria-pressed")).toBe("true");
    expect(host.textContent).toContain("they cut the call");
  });

  it("keeps only open stages", () => {
    expect(stageAfterTalk("follow_up")).toBe("follow_up");
    expect(stageAfterTalk("interested")).toBe("interested");
    expect(stageAfterTalk("not_connected")).toBeNull();
    expect(stageAfterTalk("won")).toBeNull();
    expect(missedReason("no_network")).toBe("out_of_coverage");
  });
});

describe("what the next stage asks after a call (persona QA, 31 Oct 2026)", () => {
  const withMoves = () =>
    ({
      ...lead("new"),
      stage_choices: [
        {
          key: "meeting_scheduled",
          kind: "interested",
          label: "Meeting Scheduled",
          meaning: "A meeting is booked",
        },
        {
          key: "lost",
          kind: "lost",
          label: "Closed / Lost",
          meaning: "They said no",
        },
      ],
      moves: [
        {
          step: "meeting_scheduled",
          label: "Meeting Scheduled",
          kind: "interested",
          milestone: "appointment_booked",
          group: "active",
          action: "move",
          needs: ["meeting"],
          asks: [],
          reasons: [],
        },
        {
          step: "lost",
          label: "Closed / Lost",
          kind: "lost",
          group: "lost",
          action: "close",
          needs: ["reason"],
          asks: [],
          reasons: [{ key: "price", label: "Price or budget" }],
        },
      ],
    }) as unknown as LeadDetail;

  it("asks when the meeting is, and why it was lost, before Save", async () => {
    await show(withMoves());
    await act(async () => tile("We talked").click());
    await act(async () => tile("Meeting Scheduled").click());
    expect(host.textContent).toContain("When is the meeting?");
    expect(host.textContent).toContain("Pick when the meeting is to save");
    await act(async () => tile("Closed / Lost").click());
    expect(host.textContent).toContain("Why was it lost?");
    expect(host.textContent).not.toContain("When is the meeting?");
    expect(host.textContent).toContain("Pick why to save");
    await act(async () => tile("Price or budget").click());
    expect(host.textContent).not.toContain("Pick why to save");
  });
});

describe("a Won deal after a call (revenue targets, with the asks above)", () => {
  it("still asks for the deal amount before Save", async () => {
    await show({
      ...lead("new"),
      stage_choices: [
        { key: "won", kind: "won", label: "Won", meaning: "They bought" },
      ],
      moves: [
        {
          step: "won",
          label: "Won",
          kind: "won",
          milestone: "won",
          group: "won",
          action: "close",
          needs: ["amount"],
          asks: [],
          reasons: [],
        },
      ],
    } as unknown as LeadDetail);
    await act(async () => tile("We talked").click());
    await act(async () => tile("Won").click());
    expect(host.textContent).toContain("Deal amount (₹)");
    expect(host.textContent).toContain("Add the deal amount to save");
    expect(host.textContent).not.toContain("When is the meeting?");
    // A phone's number keypad has no L: digits, read back in rupees (ph1-14).
    const amount = host.querySelector<HTMLInputElement>(
      'input[inputmode="decimal"]',
    )!;
    expect(amount.placeholder).toBe("60,000");
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(amount, "150000");
      amount.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.textContent).toContain("₹1,50,000");
  });
});

describe("where the lead went after Save (persona QA, 31 Oct 2026)", () => {
  it("says the stage it moved to and its next call, under the lead's name", async () => {
    const after = {
      ...lead("interested"),
      lead: {
        ...lead("interested").lead,
        next_action_at: "2026-11-03T05:30:00.000Z",
      },
    } as LeadDetail;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(after))),
    );
    notices.shown.length = 0;
    await show(lead("new"));
    await act(async () => tile("We talked").click());
    await act(async () => tile("Interested").click());
    await act(async () => tile("Save").click());
    const said = notices.shown.at(-1);
    // Where it went, as the title (it fits a pill over the Call bar); when
    // and whom under it (Redmi QA batch 10, 13 Nov 2026).
    expect(said?.title).toBe(`Moved to ${after.lead.stage_label}`);
    expect(said?.message).toMatch(
      new RegExp(`^Next call .+ · ${after.lead.name}$`),
    );
  });
});

describe("Undo on the Save card (31 Oct 2026)", () => {
  it("takes it back with Undo while the server offers it", async () => {
    const after = {
      ...lead("interested"),
      undo_result: { event_id: "answer-1", until: "2026-11-03T05:35:00.000Z" },
    } as LeadDetail;
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify(after)),
    );
    vi.stubGlobal("fetch", fetchMock);
    notices.shown.length = 0;
    await show(lead("new"));
    await act(async () => tile("We talked").click());
    await act(async () => tile("Interested").click());
    await act(async () => tile("Save").click());
    const card = notices.shown.at(-1) as {
      action?: { label: string; run: () => void };
    };
    expect(card.action?.label).toBe("Undo");
    await act(async () => card.action?.run());
    const asked = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(asked.at(-1)).toContain("/results/answer-1/undo");
    expect(notices.shown.at(-1)?.title).toMatch(/^Undone: back to /);
  });
});

// QA robot J221 (2 Nov 2026): a save the phone kept and sent later (Send now)
// kept saying "Not sent yet", with no Undo. It ends as a first-try save does.
describe("a save the phone kept, sent later", () => {
  afterEach(() => {
    resetWrites();
    window.localStorage.clear();
  });

  it("says where the lead went, with Undo, once it arrives", async () => {
    setWriteIdentity("seller-1");
    const after = {
      ...lead("interested"),
      lead: {
        ...lead("interested").lead,
        revision: 4,
        next_action_at: "2026-11-03T05:30:00.000Z",
      },
      undo_result: { event_id: "answer-1", until: "2026-11-03T05:35:00.000Z" },
    } as LeadDetail;
    let online = false;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      if (!online) throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify(after));
    });
    vi.stubGlobal("fetch", fetchMock);
    notices.shown.length = 0;
    const saved = vi.fn();
    await act(async () =>
      root.render(
        <CallOutcome
          detail={lead("new")}
          submitLabel="Save"
          attention={false}
          beforeSave={async () => lead("new")}
          onSaved={saved}
        />,
      ),
    );
    await act(async () => tile("We talked").click());
    await act(async () => tile("Interested").click());
    await act(async () => tile("Save").click());
    expect(host.textContent).toContain("Not sent yet");
    expect(saved).not.toHaveBeenCalled();
    expect(notices.shown.some((notice) => /^Moved to/.test(notice.title))).toBe(
      false,
    );

    // Back online: Send now sends what the phone kept.
    online = true;
    await act(async () => {
      await replayWrites({ force: true });
    });
    await act(async () => {
      for (let index = 0; index < 8; index += 1) await Promise.resolve();
    });
    const card = notices.shown.at(-1) as {
      title: string;
      action?: { label: string };
    };
    expect(card.title).toBe("Moved to interested");
    expect(card.action?.label).toBe("Undo");
    expect(host.textContent).not.toContain("Not sent yet");
    expect(saved).toHaveBeenCalledTimes(1);
    // One answer: the same command id, refused once and then let through.
    const sends = fetchMock.mock.calls.filter((call) =>
      String(call[0]).endsWith("/dispose"),
    );
    expect(sends).toHaveLength(2);
    expect(
      new Set(sends.map((call) => JSON.parse(String(call[1]?.body)).command_id))
        .size,
    ).toBe(1);
  });

  // Production 161 (3 Nov 2026): taps landing twice on Save & Close. A second tap
  // before the next paint saves nothing more.
  it("saves once when Save is tapped twice in a row", async () => {
    setWriteIdentity("seller-1");
    const after = { ...lead("interested") } as LeadDetail;
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify(after)),
    );
    vi.stubGlobal("fetch", fetchMock);
    await act(async () =>
      root.render(
        <CallOutcome
          detail={lead("new")}
          submitLabel="Save"
          attention={false}
          beforeSave={async () => lead("new")}
          onSaved={() => undefined}
        />,
      ),
    );
    await act(async () => tile("We talked").click());
    await act(async () => tile("Interested").click());
    await act(async () => {
      const save = tile("Save");
      save.click();
      save.click();
    });
    const sends = fetchMock.mock.calls.filter((call) =>
      String(call[0]).endsWith("/dispose"),
    );
    expect(sends).toHaveLength(1);
  });

  // Production 161: the press on Save leaves the focus where it was, so the
  // phone's keyboard stays up until the save lands and the first tap hits.
  it("leaves the focus in place when Save is pressed", async () => {
    await act(async () =>
      root.render(
        <CallOutcome
          detail={lead("new")}
          submitLabel="Save"
          attention={false}
          beforeSave={async () => lead("new")}
          onSaved={() => undefined}
        />,
      ),
    );
    await act(async () => tile("We talked").click());
    await act(async () => tile("Interested").click());
    const save = tile("Save");
    let kept = true;
    await act(async () => {
      kept = save.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
      );
    });
    expect(kept).toBe(false);
    expect(save.hasAttribute("data-pressed")).toBe(true);
  });
});

// ph2-16 (phone personas, 1 Nov 2026): plain answers over the organisation's
// own stages, and "I didn't call".
describe("plain answers after a call", () => {
  const ownStages = () =>
    ({
      ...lead("new"),
      stage_choices: [
        {
          key: "discussion_incomplete",
          kind: "follow_up",
          label: "Discussion incomplete",
          meaning: "Talk again",
        },
        { key: "lost", kind: "lost", label: "Lost", meaning: "They said no" },
      ],
      moves: [
        {
          step: "discussion_incomplete",
          label: "Discussion incomplete",
          kind: "follow_up",
          group: "active",
          action: "move",
          needs: ["next_action"],
          asks: [],
          reasons: [],
        },
        {
          step: "lost",
          label: "Lost",
          kind: "lost",
          group: "lost",
          action: "close",
          needs: ["reason"],
          asks: [],
          reasons: [{ key: "not_interested", label: "Not interested" }],
        },
      ],
    }) as unknown as LeadDetail;

  it("lands Not interested and Call back on the organisation's own stages", async () => {
    await show(ownStages());
    await act(async () => tile("We talked").click());
    const quick = host.querySelector('[aria-label="Quick answers"]')!;
    expect(
      [...quick.querySelectorAll("button")].map((b) => b.textContent),
    ).toEqual(["Not interested", "Call back", "Send details"]);
    await act(async () => tile("Not interested").click());
    expect(tile("Lost").getAttribute("aria-pressed")).toBe("true");
    await act(async () => tile("Call back").click());
    expect(tile("Discussion incomplete").getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("closes the question with I didn't call, saving nothing", async () => {
    const onSkip = vi.fn();
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    await act(async () =>
      root.render(
        <CallOutcome
          detail={ownStages()}
          submitLabel="Save"
          attention={false}
          beforeSave={async () => ownStages()}
          onSaved={() => undefined}
          onSkip={onSkip}
        />,
      ),
    );
    await act(async () => tile("I didn't call").click());
    expect(onSkip).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// ph2-26 (phone QA, 1 Nov 2026): Undo took the answer's note out of sight.
describe("Undo keeps the answer's note", () => {
  it("says the note is kept in Notes", async () => {
    const after = {
      ...lead("interested"),
      undo_result: { event_id: "answer-2", until: "2026-11-03T05:35:00.000Z" },
    } as LeadDetail;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => new Response(JSON.stringify(after))),
    );
    notices.shown.length = 0;
    await show(lead("new"));
    await act(async () => tile("We talked").click());
    await act(async () => tile("Interested").click());
    const box = host.querySelector<HTMLTextAreaElement>(
      'textarea[placeholder="What they need, what you promised"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(box, "Wants the EMI sheet");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => tile("Save").click());
    const card = notices.shown.at(-1) as { action?: { run: () => void } };
    await act(async () => card.action?.run());
    expect(notices.shown.at(-1)?.message).toContain(
      "your note is kept in Notes",
    );
  });
});

// SX-AFTERCALL (19 Dec 2026): the phone's call log measured the call while the
// sheet was open, so "This call already has a measured result" refused the
// answer and nothing saved. The answer for the call may fail; the Save never.
describe("the phone measures the call while the sheet is open", () => {
  const call = (id: string, confirmation: string): LeadDetail["events"][0] =>
    ({
      kind: "call",
      at: "2026-12-19T12:51:21Z",
      event_id: id,
      app_call_id: `pin-${id}`,
      confirmation,
      connected: null,
      duration_seconds: 0,
    }) as LeadDetail["events"][0];
  const opened = (events: LeadDetail["events"]): LeadDetail => ({
    ...lead("interested"),
    events,
  });

  function server(confirm: () => Response) {
    const saved = {
      ...lead("interested"),
      lead: { ...lead("interested").lead, revision: 6 },
    } as LeadDetail;
    const fetchMock = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith("/confirmation")
        ? confirm()
        : new Response(JSON.stringify(saved)),
    );
    vi.stubGlobal("fetch", fetchMock);
    const sent = (end: string) =>
      fetchMock.mock.calls
        .filter((item) => String(item[0]).endsWith(end))
        .map((item) => ({
          url: String(item[0]),
          body: JSON.parse(String(item[1]?.body)),
        }));
    return { sent };
  }

  async function answer(detail: LeadDetail, onSaved: () => void) {
    await act(async () =>
      root.render(
        <CallOutcome
          detail={detail}
          submitLabel="Save"
          attention={false}
          beforeSave={async () => detail}
          onSaved={onSaved}
        />,
      ),
    );
  }

  it("saves the result, stage and follow-up when the answer is refused", async () => {
    const { sent } = server(
      () =>
        new Response(
          JSON.stringify({
            detail: "This call already has a measured result.",
          }),
          { status: 409 },
        ),
    );
    const saved = vi.fn();
    await answer(opened([call("call-1", "not_confirmed")]), saved);
    await act(async () => tile("We talked").click());
    await act(async () => tile("Interested").click());
    await act(async () => tile("Save").click());
    expect(sent("/confirmation")).toHaveLength(1);
    const [save] = sent("/dispose");
    // The sheet's own revision: the server lets the phone's writes through.
    expect(save.body).toMatchObject({
      connected: true,
      stage: "interested",
      expected_revision: 3,
    });
    expect(save.body.follow_up_at).toBeDefined();
    expect(saved).toHaveBeenCalledTimes(1);
    expect(host.textContent).not.toContain("measured result");
  });

  it("saves Not connected too, and when the network drops the answer", async () => {
    const { sent } = server(() => {
      throw new TypeError("Failed to fetch");
    });
    const saved = vi.fn();
    await answer(opened([call("call-1", "not_confirmed")]), saved);
    await act(async () => tile("Not connected").click());
    await act(async () => tile("Save").click());
    expect(sent("/dispose")[0]?.body).toMatchObject({
      connected: false,
      reason: "did_not_pick",
    });
    expect(saved).toHaveBeenCalledTimes(1);
  });

  // A line that stalls gives no answer at all, not a failure: Save goes on.
  it("saves the result when the confirmation gets no answer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { sent } = server(
        () => new Promise(() => undefined) as unknown as Response,
      );
      const saved = vi.fn();
      await answer(opened([call("call-1", "not_confirmed")]), saved);
      await act(async () => tile("We talked").click());
      await act(async () => tile("Interested").click());
      await act(async () => tile("Save").click());
      expect(sent("/confirmation")).toHaveLength(1);
      // Confirmed first, as on a good line, but only for a moment.
      expect(sent("/dispose")).toHaveLength(0);
      await act(async () => vi.advanceTimersByTimeAsync(CONFIRM_WAIT_MS));
      expect(CONFIRM_WAIT_MS).toBeLessThanOrEqual(3_000);
      expect(sent("/dispose")).toHaveLength(1);
      expect(saved).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers the second call to the same lead, not the first", async () => {
    const fresh = {
      ...lead("interested"),
      lead: { ...lead("interested").lead, revision: 5 },
    } as LeadDetail;
    const { sent } = server(() => new Response(JSON.stringify(fresh)));
    const saved = vi.fn();
    await answer(
      opened([call("call-2", "not_confirmed"), call("call-1", "call_log")]),
      saved,
    );
    await act(async () => tile("We talked").click());
    await act(async () => tile("Interested").click());
    await act(async () => tile("Save").click());
    expect(sent("/confirmation").map((item) => item.url)).toEqual([
      expect.stringContaining("/calls/call-2/confirmation"),
    ]);
    // The confirmation hands back a newer lead (5): someone may have changed
    // it meanwhile, so the save still goes on what the seller saw (3).
    expect(sent("/dispose")[0]?.body.expected_revision).toBe(3);
    expect(saved).toHaveBeenCalledTimes(1);
  });

  it("still says why when the save itself is refused", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (url) =>
        String(url).endsWith("/confirmation")
          ? new Response("{}", { status: 409 })
          : new Response(
              JSON.stringify({
                detail:
                  "This lead changed while you were on it. Check it and try again.",
              }),
              { status: 409 },
            ),
      ),
    );
    const saved = vi.fn();
    await answer(opened([call("call-1", "not_confirmed")]), saved);
    await act(async () => tile("We talked").click());
    await act(async () => tile("Interested").click());
    await act(async () => tile("Save").click());
    expect(saved).not.toHaveBeenCalled();
    expect(host.textContent).toContain(
      "This lead changed while you were on it",
    );
  });
});

// SX-AFTERCALL part 2: a Save still refused says so in a card, in plain
// words, with what to do next and a buzz; nothing the seller filled is lost.
describe("a Save the server refuses", () => {
  type Card = {
    tone: string;
    title: string;
    message?: string;
    action?: { label: string; run: () => void };
  };
  const cards = () => notices.shown as unknown as Card[];
  const refused = (status: number, detail: string) =>
    new Response(JSON.stringify({ detail }), { status });

  async function fill(detail: LeadDetail) {
    await act(async () =>
      root.render(
        <CallOutcome
          detail={detail}
          submitLabel="Save"
          attention={false}
          beforeSave={async () => detail}
          onSaved={() => undefined}
        />,
      ),
    );
    await act(async () => tile("We talked").click());
    await act(async () => tile("Interested").click());
    const note = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(note, "Wants the weekend batch");
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  beforeEach(() => {
    notices.shown.length = 0;
    felt.kinds.length = 0;
  });

  it("says someone changed the lead, reloads it and saves on the latest", async () => {
    const latest = {
      ...lead("interested"),
      lead: { ...lead("interested").lead, revision: 7 },
    } as LeadDetail;
    let saves = 0;
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).endsWith("/dispose"))
        return (saves += 1) === 1
          ? refused(
              409,
              "This lead changed while you were on it. Check it and try again.",
            )
          : new Response(JSON.stringify(latest));
      if (!init?.method || init.method === "GET")
        return new Response(JSON.stringify(latest));
      return new Response(JSON.stringify(latest));
    });
    vi.stubGlobal("fetch", fetchMock);
    await fill(lead("new"));
    await act(async () => tile("Save").click());
    const card = cards().at(-1)!;
    expect(card).toMatchObject({
      tone: "error",
      title: "Someone changed this lead",
    });
    expect(card.message).toContain("Your answer is still here");
    expect(card.action?.label).toBe("Reload");
    expect(felt.kinds).toEqual(["error"]);
    // The red line stays as well.
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "changed while you were on it",
    );
    await act(async () => card.action?.run());
    expect(cards().at(-1)?.title).toBe("This is the latest");
    // Nothing the seller filled is lost.
    expect(host.querySelector("textarea")?.value).toBe(
      "Wants the weekend batch",
    );
    expect(tile("Interested").getAttribute("aria-pressed")).toBe("true");
    await act(async () => tile("Save").click());
    const sends = fetchMock.mock.calls.filter((item) =>
      String(item[0]).endsWith("/dispose"),
    );
    expect(sends).toHaveLength(2);
    const body = JSON.parse(String(sends[1][1]?.body));
    expect(body).toMatchObject({
      expected_revision: 7,
      remark: "Wants the weekend batch",
      stage: "interested",
    });
  });

  it("says what to fix when the answer itself is refused", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () =>
        refused(422, "Pick a follow-up time that's still ahead."),
      ),
    );
    await fill(lead("new"));
    await act(async () => tile("Save").click());
    expect(cards().at(-1)).toMatchObject({
      tone: "error",
      title: "Not saved yet",
      message: "Pick a follow-up time that's still ahead.",
    });
    expect(cards().at(-1)?.action).toBeUndefined();
    expect(felt.kinds).toEqual(["error"]);
  });

  it("stays quiet when the phone keeps it to send later", async () => {
    setWriteIdentity("seller-1");
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await fill(lead("new"));
    await act(async () => tile("Save").click());
    expect(host.textContent).toContain("Not sent yet");
    expect(cards().some((card) => card.tone === "error")).toBe(false);
    expect(felt.kinds).toEqual([]);
    resetWrites();
    window.localStorage.clear();
  });

  it("words every refusal plainly, with a next step", () => {
    expect(saveTrouble(new LeadsError("Kept", 0, true))).toBeNull();
    expect(
      saveTrouble(
        new LeadsError(
          "Only the lead's owner or a manager can record this call.",
          403,
        ),
      ),
    ).toMatchObject({ title: "You can't save this call", next: null });
    expect(saveTrouble(new LeadsError("Gone", 404))?.title).toBe(
      "This lead is gone",
    );
    expect(
      saveTrouble(
        new LeadsError(
          "That stage changed. Reload the lead and try again.",
          422,
        ),
      )?.next,
    ).toBe("reload");
    expect(saveTrouble(new Error("boom"))).toMatchObject({
      title: "Not saved",
      next: "retry",
    });
  });
});

// SX-AFTERCALL part 3: "Interested in" picked with the same Save, optional.
describe("Interested in on the after-call question", () => {
  function server() {
    const fetchMock = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith("/leads/interests")
        ? new Response(
            JSON.stringify({
              values: ["Fictional Course A", "Fictional Course B"],
            }),
          )
        : new Response(JSON.stringify(lead("interested"))),
    );
    vi.stubGlobal("fetch", fetchMock);
    return () =>
      fetchMock.mock.calls
        .filter((item) => String(item[0]).endsWith("/dispose"))
        .map((item) => JSON.parse(String(item[1]?.body)));
  }

  it("offers the company's values after We talked and saves the pick", async () => {
    const saves = server();
    await show(lead("new"));
    expect(host.textContent).not.toContain("Interested in");
    await act(async () => tile("We talked").click());
    await act(async () => tile("Interested").click());
    expect(host.textContent).toContain("Interested in (optional)");
    await act(async () => tile("Fictional Course B").click());
    await act(async () => tile("Save").click());
    expect(saves()[0]).toMatchObject({ interest: "Fictional Course B" });
  });

  it("never holds up Save, and sends nothing when none is picked", async () => {
    const saves = server();
    await show(lead("new"));
    await act(async () => tile("We talked").click());
    await act(async () => tile("Interested").click());
    await act(async () => tile("Save").click());
    expect(saves()).toHaveLength(1);
    expect(saves()[0].interest).toBeUndefined();
  });

  it("takes one typed under Other", async () => {
    const saves = server();
    await show(lead("new"));
    await act(async () => tile("We talked").click());
    await act(async () => tile("Interested").click());
    await act(async () => tile("Other").click());
    const box = host.querySelector<HTMLInputElement>(
      'input[aria-label="Interested in"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(box, "Fictional Weekend Batch");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => tile("Save").click());
    expect(saves()[0]).toMatchObject({ interest: "Fictional Weekend Batch" });
  });

  it("leaves the lead's own value alone unless another is picked", async () => {
    const saves = server();
    const known = {
      ...lead("new"),
      lead: { ...lead("new").lead, interest: "Fictional Course A" },
    } as LeadDetail;
    await show(known);
    await act(async () => tile("We talked").click());
    await act(async () => tile("Interested").click());
    expect(tile("Fictional Course A").getAttribute("aria-pressed")).toBe(
      "true",
    );
    await act(async () => tile("Save").click());
    expect(saves()[0].interest).toBeUndefined();
  });
});
