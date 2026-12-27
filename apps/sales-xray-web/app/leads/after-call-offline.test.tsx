// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Shown = { title: string; action?: { label: string; run: () => void } };
const notices = vi.hoisted(() => ({ shown: [] as Shown[] }));
vi.mock("next/link", () => ({
  default: ({ children }: { children: unknown }) => children,
}));
vi.mock("../notice-center", async (load) => ({
  ...(await load<typeof import("../notice-center")>()),
  notify: (notice: Shown) => notices.shown.push(notice),
  dismissNotice: () => undefined,
}));
vi.mock("../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    context: { personId: "person-1", tenantId: "tenant-1" },
  }),
}));

import {
  replayWrites,
  resetWrites,
  setWriteIdentity,
  unsentWrites,
} from "../sync/write-queue";
import { setKeptStoreForTests } from "../shell/kept-data";
import { resetBackCloseForTests } from "../ui/back-close";
import { keepDraft, readDraft } from "./drafts";
import { LeadSheet, NoteBox } from "./lead-sheet";
import { KEPT_MESSAGE, type LeadDetail } from "./leads-client";
import type { NativeCall } from "./native-phone";
import {
  callToAnswer,
  leadOpened,
  leadStaysShut,
  rememberCallToAnswer,
} from "./pending-answer";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ACCOUNT = "tenant-1:person-1";
const LEAD = "11111111-1111-4111-8111-111111111111";

const ended = (): NativeCall => ({
  leadId: LEAD,
  number: "+910000000000",
  startedMs: Date.now() - 120_000,
  endedMs: Date.now() - 30_000,
  durationSeconds: 90,
  connected: true,
  result: "answered",
  recording: null,
  final: true,
});

const lead = (revision: number, more: object = {}): LeadDetail =>
  ({
    lead: {
      lead_id: LEAD,
      revision,
      name: "Fictional Meera",
      stage: "new",
      stage_label: "New",
      source: "manual",
      source_label: "Added by hand",
      created_at: "2026-12-20T04:30:00.000Z",
      next_action_at: null,
      attempts: 0,
      calls: 1,
      ...more,
    },
    phone: "+910000000000",
    fields: [],
    source_fields: [],
    events: [],
    can_edit: true,
    reps: [],
    call_mode: "phone",
  }) as unknown as LeadDetail;

let online = false;
/** The server's no to a save, while it says no. */
let refusal: { status: number; detail: string } | null = null;
let onServer: LeadDetail;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  setKeptStoreForTests(null);
  leadOpened(LEAD);
  resetWrites();
  setWriteIdentity("person-1:tenant-1");
  notices.shown.length = 0;
  online = false;
  refusal = null;
  onServer = lead(3);
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (url, init) => {
      const write = (init?.method ?? "GET") !== "GET";
      if (write && !online) throw new TypeError("Failed to fetch");
      if (write && refusal)
        return Response.json(
          { detail: refusal.detail },
          { status: refusal.status },
        );
      if (write)
        onServer = {
          ...lead(4, {
            stage: "not_connected",
            stage_label: "Not Connected",
            next_action_at: "2026-12-23T04:30:00.000Z",
          }),
          undo_result: { event_id: "answer-1", until: "2026-12-23T04:30:00Z" },
        } as unknown as LeadDetail;
      if (/\/leads\/[0-9a-f-]{36}(\/|$)/.test(String(url)))
        return Response.json(onServer);
      return Response.json({ values: [], items: [] });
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
  resetWrites();
  vi.unstubAllGlobals();
});

async function flush() {
  for (let round = 0; round < 4; round++)
    await act(async () => {
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
}
const button = (label: string) =>
  [...document.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === label,
  )!;

async function open() {
  await act(async () =>
    root.render(
      <LeadSheet
        leadId={LEAD}
        me={null}
        onClose={() => undefined}
        onChanged={() => undefined}
      />,
    ),
  );
  await flush();
}

// Without internet an answer is safe on the phone once it is given: the seller
// goes on at once, and hears where the lead went when it arrives.
it("lets the seller go once the answer is safe on the phone, and tells where the lead went when it arrives", async () => {
  const call = ended();
  rememberCallToAnswer(ACCOUNT, call);
  await open();
  expect(document.body.textContent).toContain("How did the call with");
  await act(async () => button("Not connected").click());
  await flush();

  // Nobody is held, the answer waits here, and the screen says so.
  expect(callToAnswer(ACCOUNT)).toBeNull();
  expect(unsentWrites()).toEqual([
    expect.objectContaining({ label: "A call result", state: "waiting" }),
  ]);
  expect(document.body.textContent).toContain("Saved on this phone");
  expect(document.body.textContent).toContain("No answer · next call");
  expect(document.body.textContent).not.toContain("How did the call with");
  // The phone's second report of the same call doesn't ask again.
  expect(rememberCallToAnswer(ACCOUNT, call)).toBe(false);

  await act(async () => button("Back to Fictional").click());
  await flush();
  expect(document.body.textContent).not.toContain("How did the call with");

  online = true;
  await act(async () => replayWrites({ force: true }));
  await flush();
  expect(unsentWrites()).toEqual([]);
  const said = notices.shown.at(-1);
  expect(said?.title).toBe("Moved to Not Connected");
  expect(said?.action?.label).toBe("Undo");
});

// Android may close the app during the call: it starts again without internet,
// and the called lead isn't on the phone to draw its question on.
it("lets the seller go while the called lead doesn't open, and asks by itself once it does", async () => {
  const answer = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockRejectedValue(new TypeError("Failed to fetch"));
  rememberCallToAnswer(ACCOUNT, ended());
  await open();
  expect(document.body.textContent).toContain("This lead didn't open");
  // Nothing is answered by it: the call still waits.
  const call = callToAnswer(ACCOUNT)!;
  expect(call.leadId).toBe(LEAD);
  expect(leadStaysShut(call)).toBe(true);

  vi.mocked(fetch).mockImplementation(answer);
  await act(async () => window.dispatchEvent(new Event("online")));
  await flush();
  expect(document.body.textContent).toContain("How did the call with");
  // On screen, it holds the seller as always.
  expect(leadStaysShut(call, Date.now() + 60_000)).toBe(false);
});

// 25 Dec 2026: every screen opens ready, without internet too.
it("opens a lead opened before in this visit when it can't be read again, and reads it once it can", async () => {
  await open();
  await act(async () => root.render(null));
  const answer = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockRejectedValue(new TypeError("Failed to fetch"));
  await open();
  expect(document.body.textContent).toContain("StageNew");
  expect(document.body.textContent).not.toContain("This lead didn't open");
  // It says so, and Try again reads it: still no luck, said once more.
  const said = () =>
    notices.shown.filter(({ title }) => title === "This lead didn't refresh");
  expect(said()).toHaveLength(1);
  await act(async () => said()[0].action!.run());
  await flush();
  expect(said()).toHaveLength(2);
  onServer = lead(4, {
    stage: "not_connected",
    stage_label: "Not Connected",
  });
  vi.mocked(fetch).mockImplementation(answer);
  await act(async () => window.dispatchEvent(new Event("online")));
  await flush();
  expect(document.body.textContent).toContain("StageNot Connected");
});

it("takes a lead away once the server says it is gone", async () => {
  await open();
  await act(async () => root.render(null));
  vi.mocked(fetch).mockImplementation(async () =>
    Response.json({ detail: "Not found" }, { status: 404 }),
  );
  await open();
  expect(document.body.textContent).not.toContain("StageNew");
});

it("opens the question after a call at its top, with the lead's name in view", async () => {
  const moved = vi.fn();
  Element.prototype.scrollIntoView = moved;
  rememberCallToAnswer(ACCOUNT, ended());
  await open();
  expect(document.body.textContent).toContain("How did the call with");
  expect(moved).not.toHaveBeenCalled();
});

it("doesn't offer the note of a kept answer a second time", async () => {
  keepDraft(`after-call:${LEAD}`, "Asked for the fee sheet");
  rememberCallToAnswer(ACCOUNT, ended());
  await open();
  await act(async () => button("Not connected").click());
  await flush();
  expect(unsentWrites()[0].body).toContain("Asked for the fee sheet");
  expect(readDraft(`after-call:${LEAD}`)).toBe("");
});

it("empties the note box once the note waits on the phone", async () => {
  await act(async () =>
    root.render(<NoteBox leadId={LEAD} onSaved={() => undefined} />),
  );
  const box = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(box, "Wants the weekend batch");
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(readDraft(`note:${LEAD}`)).toBe("Wants the weekend batch");
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('button[aria-label="Add note"]')!
      .click(),
  );
  await flush();
  expect(unsentWrites()[0].body).toContain("Wants the weekend batch");
  expect(box.value).toBe("");
  expect(readDraft(`note:${LEAD}`)).toBe("");
  expect(host.textContent).toContain("Saved on this phone");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it.each([true, false])(
  "keeps what is typed while a note saves (internet: %s)",
  async (reaches) => {
    online = reaches;
    const type = (words: string) =>
      act(async () => {
        const box = host.querySelector("textarea")!;
        Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          "value",
        )!.set!.call(box, words);
        box.dispatchEvent(new Event("input", { bubbles: true }));
      });
    const answer = vi.mocked(fetch).getMockImplementation()!;
    let arrive = () => undefined as void;
    vi.mocked(fetch).mockImplementationOnce(async (url, init) => {
      await new Promise<void>((resolve) => {
        arrive = resolve;
      });
      return answer(url, init);
    });
    await act(async () =>
      root.render(<NoteBox leadId={LEAD} onSaved={() => undefined} />),
    );
    await type("Wants the weekend batch");
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('button[aria-label="Add note"]')!
        .click(),
    );
    await type("Wants the weekend batch and a parking space");
    await act(async () => arrive());
    await flush();
    expect(host.querySelector("textarea")!.value).toBe("and a parking space");
    expect(readDraft(`note:${LEAD}`)).toBe("and a parking space");
  },
);

// A message on hold offers the next call for when it is OK again: kept on this
// phone it is set, and the sheet closes as after a save.
it("sets a held message's follow-up on this phone, and closes the sheet", async () => {
  const answer = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) =>
    String(url).includes("/outreach")
      ? Response.json({
          channel: "whatsapp",
          verdict: "block",
          reasons: [],
          words: "Last touched today",
          next_ok_at: new Date(Date.now() + 86_400_000).toISOString(),
        })
      : answer(url, init),
  );
  await open();
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('button[aria-label^="WhatsApp"]')!
      .click(),
  );
  await flush();
  const set = () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) =>
      item.textContent?.startsWith("Set follow-up for"),
    );
  await act(async () => set()!.click());
  await flush();
  expect(unsentWrites()).toEqual([
    expect.objectContaining({ label: "A follow-up", state: "waiting" }),
  ]);
  expect(notices.shown.at(-1)).toMatchObject({
    tone: "info",
    message: KEPT_MESSAGE,
  });
  expect(notices.shown.at(-1)?.title).toMatch(/^Follow-up set for /);
  expect(set()?.closest("dialog")?.open ?? false).toBe(false);
});

// The move is made with its own answer: the lead read again afterwards may fail
// on a bad line, and the lead still shows where it went.
it("says a lead moved, and shows its new stage, when it can't be read again yet", async () => {
  online = true;
  onServer = {
    ...lead(3),
    moves: [
      {
        step: "interested",
        label: "Interested",
        kind: "interested",
        group: "active",
        action: "move",
        needs: [],
        asks: [],
        reasons: [],
      },
    ],
  } as unknown as LeadDetail;
  let reads = true;
  const answer = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (String(url).endsWith("/stage")) {
      reads = false;
      return Response.json({
        leadId: LEAD,
        revision: 4,
        stage: "interested",
        step: "interested",
        stepLabel: "Interested",
        stageAt: "2026-12-23T04:30:00Z",
        meetingId: null,
      });
    }
    if (!reads) throw new TypeError("Failed to fetch");
    return answer(url, init);
  });
  await open();
  const stage = () =>
    document
      .querySelector('button[aria-label^="Stage: "]')
      ?.getAttribute("aria-label");
  expect(stage()).toMatch(/^Stage: New\b/);
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('button[aria-label^="Stage: "]')!
      .click(),
  );
  const press = (words: string) =>
    act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>("dialog[open] button")]
        .find((item) => item.textContent?.startsWith(words))!
        .click(),
    );
  await press("Interested");
  await press("Move to Interested");
  await flush();
  expect(notices.shown.map((notice) => notice.title)).toEqual([
    "Moved to Interested",
  ]);
  expect(stage()).toMatch(/^Stage: Interested\b/);

  // The rest comes by itself with the next read.
  reads = true;
  onServer = lead(4, { stage: "interested", stage_label: "Keen buyer" });
  await vi.waitFor(
    async () => {
      await flush();
      expect(stage() ?? document.body.textContent).toContain("Keen buyer");
    },
    { timeout: 10_000, interval: 50 },
  );
  expect(document.querySelector("dialog[open]")).toBeNull();
});

// The question is the whole screen: a card lay over the line that says why
// (360 light, 22 Dec 2026), so the line says it all and carries the next step.
it("says above Save why an answer wasn't taken, with Reload there and no card over it", async () => {
  online = true;
  refusal = { status: 409, detail: "This lead changed." };
  rememberCallToAnswer(ACCOUNT, ended());
  await open();
  await act(async () => button("Not connected").click());
  await flush();
  const line = () => document.querySelector('[role="alert"]');
  expect(line()?.textContent).toContain("Someone changed this lead.");
  expect(line()?.textContent).toContain("Reload to see the latest, then Save.");
  expect(notices.shown).toEqual([]);

  // The answer is still in it, and goes on the lead as it is now.
  refusal = null;
  onServer = lead(7);
  await act(async () => button("Reload").click());
  await flush();
  expect(line()).toBeNull();
  await act(async () => button("Save").click());
  await flush();
  const sent = vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => String(url).endsWith("/dispose"))
    .map(([, init]) => JSON.parse(String(init?.body)));
  expect(sent.at(-1)).toMatchObject({
    connected: false,
    reason: "did_not_pick",
    expected_revision: 7,
  });
});

it("says the server's own reason above Save, with nothing to reload", async () => {
  online = true;
  refusal = { status: 422, detail: "Pick a time that's still ahead." };
  rememberCallToAnswer(ACCOUNT, ended());
  await open();
  await act(async () => button("Not connected").click());
  await flush();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe(
    "Not saved yet. Pick a time that's still ahead.",
  );
  expect(button("Reload")).toBeUndefined();
  expect(notices.shown).toEqual([]);
});

// 360 light at 130% text, 22 Dec 2026: the long question squeezed the header to
// 56 px, so the lead's name met the screen's edge and the next line its words.
it("gives the header its whole height above a long question", () => {
  const css = readFileSync(
    join(process.cwd(), "app/leads/wrap-up.module.css"),
    "utf8",
  );
  expect(css.match(/\n\.screen\s*\{([^}]*)\}/)?.[1]).toMatch(
    /flex-direction:\s*column/,
  );
  expect(css.match(/\n\.head\s*\{([^}]*)\}/)?.[1]).toMatch(/flex:\s*none/);
});
