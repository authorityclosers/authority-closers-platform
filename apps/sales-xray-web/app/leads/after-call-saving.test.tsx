// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { NativeCall } from "./native-phone";

vi.mock("next/link", () => ({
  default: ({ children }: { children: unknown }) => children,
}));
vi.mock("../notice-center", async (load) => ({
  ...(await load<typeof import("../notice-center")>()),
  notify: () => undefined,
  dismissNotice: () => undefined,
}));
vi.mock("../workspace-access", async (original) => ({
  ...(await original<typeof import("../workspace-access")>()),
  useWorkspaceAccess: () => ({
    context: { personId: "person-1", tenantId: "tenant-1" },
  }),
}));
const phone = vi.hoisted(() => ({
  listeners: new Set<(call: unknown) => void>(),
}));
vi.mock("./native-phone", async (original) => ({
  ...(await original<typeof import("./native-phone")>()),
  inPhoneApp: () => true,
  readLastCall: () => new Promise(() => undefined),
  forgetCall: async () => undefined,
  onPhoneCall: (listener: (call: unknown) => void) => {
    phone.listeners.add(listener);
    return () => phone.listeners.delete(listener);
  },
}));

import {
  replayWrites,
  resetWrites,
  setWriteIdentity,
  unsentWrites,
} from "../sync/write-queue";
import { resetBackCloseForTests } from "../ui/back-close";
import { LeadSheet, SLOW_SAVE_MS } from "./lead-sheet";
import type { LeadDetail } from "./leads-client";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const LEAD = "11111111-1111-4111-8111-111111111111";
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

let onServer: LeadDetail;
/** The answer to the save, given when the test says so. */
let answer: ((response: Response) => void) | null;
let readsFail: boolean;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  phone.listeners.clear();
  resetWrites();
  setWriteIdentity("person-1:tenant-1");
  onServer = lead(3);
  answer = null;
  readsFail = false;
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (url) => {
      if (String(url).endsWith("/dispose"))
        return new Promise<Response>((resolve) => {
          answer = resolve;
        });
      if (readsFail) throw new TypeError("Failed to fetch");
      return /\/leads\/[0-9a-f-]{36}(\/|$)/.test(String(url))
        ? Response.json(onServer)
        : Response.json({ values: [], items: [] });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  vi.useRealTimers();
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
const button = (words: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent?.trim() === words,
  )!;
const screen = () => document.querySelector("[data-wrap-up]");
const saves = () =>
  vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => String(url).endsWith("/dispose"));

/** Back from a call nobody took: it holds nobody, only its question asks. */
async function missedCall() {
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
  const call: NativeCall = {
    leadId: LEAD,
    number: "+910000000000",
    startedMs: Date.now() - 20_000,
    endedMs: Date.now() - 1_000,
    durationSeconds: 0,
    connected: false,
    result: "no_answer",
    recording: null,
    final: true,
  };
  await act(async () => phone.listeners.forEach((listener) => listener(call)));
  await flush();
}

it("keeps the question on screen from the tap to the Saved screen", async () => {
  await missedCall();
  await act(async () => button("Save").click());
  await flush();
  expect(saves()).toHaveLength(1);
  // It is on this phone and on its way: the screen stays, and says so.
  expect(screen()?.textContent).toContain("How did the call with");
  expect(button("Saving…").disabled).toBe(true);

  onServer = lead(4, { stage: "not_connected", stage_label: "Not Connected" });
  await act(async () => answer!(Response.json(onServer)));
  await flush();
  expect(screen()?.textContent).toContain("Saved");
  expect(screen()?.textContent).toContain("Not Connected");
  expect(unsentWrites()).toEqual([]);
});

it("says why a save was refused, on the same screen", async () => {
  await missedCall();
  await act(async () => button("Save").click());
  await flush();
  await act(async () =>
    answer!(
      Response.json(
        { detail: "Pick a time that's still ahead." },
        { status: 422 },
      ),
    ),
  );
  await flush();
  expect(screen()?.querySelector('[role="alert"]')?.textContent).toBe(
    "Not saved yet. Pick a time that's still ahead.",
  );
  expect(button("Save").disabled).toBe(false);
});

it("says on a slow line that the answer is on this phone, and sends it once", async () => {
  await missedCall();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => button("Save").click());
  await flush();
  expect(screen()?.textContent).not.toContain("safe on this phone");
  await act(async () => vi.advanceTimersByTimeAsync(SLOW_SAVE_MS));
  expect(screen()?.textContent).toContain(
    "Your answer is safe on this phone and goes by itself.",
  );
  // A second tap meanwhile saves nothing twice.
  await act(async () => button("Saving…").click());
  // No answer in time: the seller goes on, and it waits here.
  await act(async () => vi.advanceTimersByTimeAsync(10_000));
  await flush();
  expect(screen()?.textContent).toContain("Saved on this phone");
  expect(saves()).toHaveLength(1);
  expect(unsentWrites()).toHaveLength(1);
});

it("shows where the lead went once it can be read, when the answer got in on a bad line", async () => {
  await missedCall();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await act(async () => button("Save").click());
  await flush();
  await act(async () => vi.advanceTimersByTimeAsync(10_000));
  await flush();
  expect(screen()?.textContent).toContain("Saved on this phone");

  readsFail = true;
  onServer = lead(4, { stage: "not_connected", stage_label: "Not Connected" });
  let sent: Promise<void> | undefined;
  await act(async () => {
    sent = replayWrites({ force: true });
  });
  await act(async () => {
    answer!(Response.json(onServer));
    await sent;
  });
  await flush();
  expect(unsentWrites()).toEqual([]);
  readsFail = false;
  await act(async () => vi.advanceTimersByTimeAsync(5_000));
  await flush();
  expect(screen()?.textContent).toContain("Not Connected");
  expect(screen()?.textContent).not.toContain("on this phone");
});

it("doesn't say an answer is stored when this phone refused it", async () => {
  await missedCall();
  const refuses = vi
    .spyOn(window.localStorage, "setItem")
    .mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await act(async () => button("Save").click());
    await flush();
    await act(async () => vi.advanceTimersByTimeAsync(SLOW_SAVE_MS));
    expect(screen()?.textContent).toContain("Keep Sales XRay open");
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    await flush();
    expect(screen()?.textContent).toContain("Keep Sales XRay open");
    expect(screen()?.textContent).not.toContain("Saved on this phone");
  } finally {
    refuses.mockRestore();
  }
});

it("gives the keyboard back to Log a call when its question is closed", async () => {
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
  button("Log a call").focus();
  await act(async () => button("Log a call").click());
  await flush();
  expect(screen()?.contains(document.activeElement)).toBe(true);
  // The tapped answer goes with its step: still on this screen.
  button("We talked").focus();
  await act(async () => button("We talked").click());
  await flush();
  expect(screen()?.contains(document.activeElement)).toBe(true);
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>('[aria-label="Change how it went"]')!
      .click(),
  );
  await flush();
  await act(async () => button("I didn't call").click());
  await act(async () => new Promise((done) => setTimeout(done, 50)));
  expect(screen()).toBeNull();
  expect(document.activeElement).toBe(button("Log a call"));
});

it("leaves the focus to a tapped note, which opens the phone's keyboard", async () => {
  // A touch screen: the lead draws again as a field is about to be typed in.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(pointer: coarse)",
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  await missedCall();
  button("We talked").focus();
  await act(async () => button("We talked").click());
  await act(async () => new Promise((done) => setTimeout(done, 20)));
  const from = document.activeElement as HTMLElement;
  expect(from.getAttribute("role")).toBe("dialog");
  // As a browser does it: the old focus goes, the page hears of it with the
  // focus nowhere, then the tapped field gets it, unless something else has it.
  const note = screen()!.querySelector("textarea")!;
  act(() => {
    from.blur();
    from.dispatchEvent(
      new FocusEvent("focusout", { bubbles: true, relatedTarget: note }),
    );
  });
  expect(document.activeElement).toBe(document.body);
  note.focus();
  await act(async () => new Promise((done) => setTimeout(done, 20)));
  expect(document.activeElement).toBe(note);
});

it("asks nothing again when the seller goes back to the lead while it is saved", async () => {
  await missedCall();
  await act(async () => button("Save").click());
  await flush();
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>(
        '[aria-label="Back to Fictional Meera"]',
      )!
      .click(),
  );
  await flush();
  expect(screen()).toBeNull();
  // No second question under way, so nothing can be saved twice.
  expect(document.body.textContent).not.toContain("How did it go?");
  expect(button("Save & Close")).toBeUndefined();
  expect(button("Log a call")).toBeDefined();

  onServer = lead(4, { stage: "not_connected", stage_label: "Not Connected" });
  await act(async () => answer!(Response.json(onServer)));
  await flush();
  expect(screen()?.textContent).toContain("Not Connected");
  expect(saves()).toHaveLength(1);
});

it("asks again on the lead when a save it was left with is refused", async () => {
  await missedCall();
  await act(async () => button("Save").click());
  await flush();
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>(
        '[aria-label="Back to Fictional Meera"]',
      )!
      .click(),
  );
  await flush();
  await act(async () =>
    answer!(
      Response.json(
        { detail: "Pick a time that's still ahead." },
        { status: 422 },
      ),
    ),
  );
  await flush();
  expect(document.body.textContent).toContain("How did it go?");
  expect(button("Save & Close").disabled).toBe(false);
});
