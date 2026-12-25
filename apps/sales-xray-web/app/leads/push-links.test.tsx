// @vitest-environment happy-dom
/**
 * A push's links into Leads (11 Dec 2026): #lead=…&report=<call> opens that
 * call's report; #lead=…&after_call=<call> opens the lead with that call's
 * after-call sheet on top. Unknown ids open just the lead; no link acts twice.
 */
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ readLead: vi.fn() }));
vi.mock("./leads-client", async (original) => ({
  ...(await original<typeof import("./leads-client")>()),
  readLead: reads.readLead,
}));

import {
  isNewestCall,
  leadHasCall,
  linkedAfterCall,
  linkedLead,
  linkedReport,
  type LeadEvent,
} from "./leads-client";
import {
  forgetPushLinks,
  isPushLink,
  linkedChat,
  markPushLink,
  pushLinkDone,
  useChatLink,
  useReportLink,
} from "./push-links";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const LEAD = "00000000-0000-4000-8000-000000000201";
const CALL = "00000000-0000-4000-8000-000000000501";
const OLDER = "00000000-0000-4000-8000-000000000502";
const EVENT = "00000000-0000-4000-8000-000000000701";
const call = (submission: string | null, event: string | null = null) =>
  ({
    kind: "call",
    at: "2026-12-11T10:00:00Z",
    submission_id: submission,
    event_id: event,
  }) as LeadEvent;
const note = { kind: "note", at: "2026-12-11T11:00:00Z" } as LeadEvent;
// History, newest first: a note, the newest call, an older call.
const EVENTS = [note, call(CALL, EVENT), call(OLDER)];

describe("reading the links", () => {
  it("finds the lead and the report's call", () => {
    expect(linkedReport(`#lead=${LEAD}&report=${CALL}`)).toEqual({
      leadId: LEAD,
      submissionId: CALL,
    });
    // The lead link itself is as it was.
    expect(linkedLead(`#lead=${LEAD}&report=${CALL}`)).toEqual({
      leadId: LEAD,
      call: false,
    });
  });

  it("reads the newest link of an address that names two", () => {
    const two = `#lead=${CALL}&report=${OLDER}#lead=${LEAD}`;
    expect(linkedLead(two)?.leadId).toBe(LEAD);
    expect(linkedReport(two)).toBeNull();
    expect(linkedReport(`#lead=${OLDER}#lead=${LEAD}&report=${CALL}`)).toEqual({
      leadId: LEAD,
      submissionId: CALL,
    });
    expect(linkedAfterCall(`${two}&after_call=${CALL}`)).toBe(CALL);
    expect(
      linkedChat(`#lead=${OLDER}#lead=${LEAD}&chat=whatsapp`)?.leadId,
    ).toBe(LEAD);
  });

  it("finds the after-call link's call", () => {
    expect(linkedAfterCall(`#lead=${LEAD}&after_call=${CALL}`)).toBe(CALL);
    expect(linkedAfterCall(`#lead=${LEAD}`)).toBeNull();
  });

  it("is only a push link with a lead and a real id", () => {
    for (const hash of [
      `#report=${CALL}`,
      `#lead=nope&report=${CALL}`,
      `#lead=${LEAD}&report=not-a-call`,
      `#lead=${LEAD}&after_call=1`,
      `#lead=${LEAD}`,
    ]) {
      expect(linkedReport(hash)).toBeNull();
      expect(linkedAfterCall(hash)).toBeNull();
      expect(isPushLink(hash)).toBe(false);
    }
  });

  it("knows a lead's calls, and which one is its newest", () => {
    expect(leadHasCall(EVENTS, CALL)).toBe(true);
    expect(leadHasCall(EVENTS, OLDER)).toBe(true);
    expect(leadHasCall(EVENTS, EVENT)).toBe(false);
    expect(isNewestCall(EVENTS, CALL)).toBe(true);
    expect(isNewestCall(EVENTS, EVENT)).toBe(true);
    expect(isNewestCall(EVENTS, OLDER)).toBe(false);
    expect(isNewestCall([note], CALL)).toBe(false);
  });
});

describe("a link acts once", () => {
  beforeEach(() => forgetPushLinks());

  it("is done once acted on, until a new address comes", () => {
    const hash = `#lead=${LEAD}&after_call=${CALL}`;
    expect(pushLinkDone(hash)).toBe(false);
    markPushLink(hash);
    expect(pushLinkDone(hash)).toBe(true);
    forgetPushLinks();
    expect(pushLinkDone(hash)).toBe(false);
  });

  it("leaves plain lead alerts as they were", () => {
    markPushLink(`#lead=${LEAD}`);
    expect(pushLinkDone(`#lead=${LEAD}`)).toBe(false);
  });
});

describe("the report link", () => {
  let host: HTMLDivElement;
  let root: Root;
  const replace = vi.fn();
  const seen: boolean[] = [];

  function Probe({ hash }: { hash: string }) {
    seen.push(useReportLink(hash, replace));
    return null;
  }

  beforeEach(() => {
    forgetPushLinks();
    replace.mockReset();
    reads.readLead.mockReset();
    seen.length = 0;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  const mount = (hash: string) =>
    act(async () =>
      root.render(
        <StrictMode>
          <Probe hash={hash} />
        </StrictMode>,
      ),
    );

  it("opens that call's report itself, replacing Leads, once", async () => {
    reads.readLead.mockResolvedValue({ events: EVENTS });
    const hash = `#lead=${LEAD}&report=${CALL}`;
    await mount(hash);
    expect(seen[0]).toBe(true);
    expect(reads.readLead).toHaveBeenCalledWith(LEAD, expect.any(AbortSignal));
    expect(replace).toHaveBeenCalledExactlyOnceWith(
      `/analysis/calls/${CALL}/story`,
    );
    expect(pushLinkDone(hash)).toBe(true);
    // Back, or Leads opened again with the same address: no loop.
    await act(async () => root.unmount());
    root = createRoot(host);
    await mount(hash);
    expect(replace).toHaveBeenCalledTimes(1);
    expect(seen.at(-1)).toBe(false);
  });

  it("opens just the lead for a call that isn't the lead's", async () => {
    reads.readLead.mockResolvedValue({ events: EVENTS });
    await mount(`#lead=${LEAD}&report=00000000-0000-4000-8000-000000000999`);
    expect(replace).not.toHaveBeenCalled();
    expect(seen.at(-1)).toBe(false);
  });

  it("opens just the lead when the lead doesn't read", async () => {
    reads.readLead.mockRejectedValue(new Error("gone"));
    await mount(`#lead=${LEAD}&report=${CALL}`);
    expect(replace).not.toHaveBeenCalled();
    expect(seen.at(-1)).toBe(false);
  });

  it("does nothing for a link without a report", async () => {
    await mount(`#lead=${LEAD}&after_call=${CALL}`);
    expect(reads.readLead).not.toHaveBeenCalled();
    expect(seen.every((pending) => pending === false)).toBe(true);
  });
});

describe("a customer's message", () => {
  it("opens the chat in place of Leads, once, and never the lead under it", async () => {
    expect(linkedChat(`#lead=${LEAD}`)).toBeNull();
    expect(linkedChat(`#lead=${LEAD}&chat=whatsapp`)).toEqual({
      leadId: LEAD,
      channel: "whatsapp",
    });
    expect(linkedChat(`#lead=${LEAD}&chat=instagram`)?.channel).toBe(
      "instagram",
    );
    const replace = vi.fn();
    let under: boolean | null = null;
    function Page({ hash }: { hash: string }) {
      under = useChatLink(hash, replace);
      return null;
    }
    const host = document.createElement("div");
    const page = createRoot(host);
    const link = `#lead=${LEAD}&chat=whatsapp&turn=71`;
    await act(async () => page.render(<Page hash={link} />));
    await act(async () => page.render(<Page hash={link} />));
    expect(replace).toHaveBeenCalledOnce();
    expect(replace).toHaveBeenCalledWith(`/chats#chat=whatsapp:${LEAD}`);
    expect(under).toBe(true);
    await act(async () => page.unmount());
  });
});
