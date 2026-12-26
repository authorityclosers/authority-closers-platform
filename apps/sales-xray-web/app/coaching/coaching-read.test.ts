import { afterEach, describe, expect, it, vi } from "vitest";
import {
  parseCallCoaching,
  readCoaching,
  requestedCall,
} from "./coaching-read";
import { fictionalCallCoaching } from "./coaching.fixture";

const callId = fictionalCallCoaching.submission_id;
afterEach(() => vi.unstubAllGlobals());
describe("call-specific coaching read", () => {
  it("keeps one call's identity, evidence and mission", () => {
    const parsed = parseCallCoaching(fictionalCallCoaching, callId)!;
    expect(parsed.evidence).toHaveLength(1);
    expect(parsed.mission?.origin_submission_id).toBe(callId);
    expect(parsed.lesson?.own_call?.submission_id).toBe(callId);
  });
  it("defaults missing optional fields without a page crash", () => {
    const raw = {
      ...fictionalCallCoaching,
      evidence: undefined,
      root_cause: undefined,
      limitations: undefined,
      practice: undefined,
      lesson: {
        ...fictionalCallCoaching.lesson,
        framework: undefined,
        checklist: undefined,
        own_call: null,
        when_not: undefined,
      },
    };
    const parsed = parseCallCoaching(raw, callId)!;
    expect(parsed.evidence).toEqual([]);
    expect(parsed.root_cause.gap_type).toBe("uncertain");
    expect(parsed.practice?.exercise).toContain("rehearse");
    expect(parsed.lesson?.framework).toEqual([]);
    expect(parsed.lesson?.when_not).toContain("boundary");
  });
  it("keeps a quoted strength and drops a malformed or foreign one alone", () => {
    const moment = fictionalCallCoaching.evidence[0];
    const strength = {
      title: "Asked for a consequence",
      explanation: "It made the problem specific.",
      evidence: [moment],
    };
    const kept = parseCallCoaching(
      { ...fictionalCallCoaching, strength },
      callId,
    )!;
    expect(kept.strength?.title).toBe("Asked for a consequence");
    expect(kept.strength?.evidence[0].submission_id).toBe(callId);
    for (const bad of [
      { ...strength, evidence: [] },
      { ...strength, title: "" },
      {
        ...strength,
        evidence: [{ ...moment, source_sha256: "b".repeat(64) }],
      },
      "not an object",
    ]) {
      const parsed = parseCallCoaching(
        { ...fictionalCallCoaching, strength: bad },
        callId,
      );
      expect(parsed?.focus?.label).toBe(fictionalCallCoaching.focus?.label);
      expect(parsed?.strength).toBeNull();
    }
    expect(
      parseCallCoaching(fictionalCallCoaching, callId)?.strength,
    ).toBeNull();
  });
  it("reads how many other suggestions the report holds, defaulting to none", () => {
    expect(
      parseCallCoaching(
        { ...fictionalCallCoaching, other_suggestions: 2 },
        callId,
      )?.other_suggestions,
    ).toBe(2);
    for (const bad of [undefined, -1, 1.5, "2", 99]) {
      const parsed = parseCallCoaching(
        { ...fictionalCallCoaching, other_suggestions: bad },
        callId,
      );
      expect(parsed?.other_suggestions).toBe(bad === 99 ? 20 : 0);
    }
  });
  it("rejects crossed call/mission/lesson sources and unparsed media", () => {
    for (const raw of [
      {
        ...fictionalCallCoaching,
        submission_id: "00000000-0000-0000-0000-000000000099",
      },
      { ...fictionalCallCoaching, authority: "official" },
      {
        ...fictionalCallCoaching,
        mission: {
          ...fictionalCallCoaching.mission,
          origin_submission_id: "00000000-0000-0000-0000-000000000099",
        },
      },
      {
        ...fictionalCallCoaching,
        evidence: [
          {
            ...fictionalCallCoaching.evidence[0],
            source_sha256: "c".repeat(64),
          },
        ],
      },
      {
        ...fictionalCallCoaching,
        lesson: {
          ...fictionalCallCoaching.lesson,
          own_call: {
            ...fictionalCallCoaching.evidence[0],
            recording_id: "00000000-0000-0000-0000-000000000099",
          },
        },
      },
      {
        ...fictionalCallCoaching,
        recommended_media: { url: "javascript:alert(1)" },
      },
    ])
      expect(parseCallCoaching(raw, callId)).toBeNull();
  });
  it("makes one selected-call request with no cache and returns network failures", async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(fictionalCallCoaching), {
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetch);
    expect((await readCoaching(callId)).data?.schema).toBe(
      "ac.sales-xray.call-coaching/1",
    );
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith(
      `/v1/me/coaching/calls/${callId}`,
      expect.objectContaining({
        cache: "no-store",
        credentials: "same-origin",
        redirect: "error",
      }),
    );
    fetch.mockRejectedValue(new Error("private diagnostic"));
    expect(await readCoaching(callId)).toEqual({
      data: null,
      error: "Coaching didn’t load. Try again.",
    });
  });
  it("waits for a slow answer as the app's other reads do, with one request", async () => {
    vi.useFakeTimers();
    try {
      // Node's own timer: made of the clock the test turns.
      vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        const gone = new AbortController();
        setTimeout(() => gone.abort(new DOMException("", "TimeoutError")), ms);
        return gone.signal;
      });
      const slow = (after: number) =>
        vi.fn(
          (_: string, init: RequestInit) =>
            new Promise<Response>((done, fail) => {
              init.signal!.addEventListener("abort", () =>
                fail(init.signal!.reason),
              );
              setTimeout(
                () => done(Response.json(fictionalCallCoaching)),
                after,
              );
            }),
        );
      const read = async (after: number) => {
        const fetch = slow(after);
        vi.stubGlobal("fetch", fetch);
        const answer = readCoaching(callId, {
          signal: new AbortController().signal,
        });
        await vi.advanceTimersByTimeAsync(60_000);
        expect(fetch).toHaveBeenCalledOnce();
        return answer;
      };
      expect((await read(12_000)).error).toBeNull();
      // Never for good.
      expect((await read(30_000)).error).toBe(
        "Coaching didn’t load. Try again.",
      );
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });
  it("does not send malformed call selectors or expose missing-route diagnostics", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    for (const value of [
      "../someone",
      "",
      "https://example.test",
      [callId],
      undefined,
    ])
      expect(requestedCall(value)).toBeNull();
    await readCoaching("../someone");
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValue(
      new Response("private upstream text", { status: 404 }),
    );
    const result = await readCoaching(callId);
    expect(result.data).toBeNull();
    expect(result).toMatchObject({ notYet: true });
    expect(result.error).toContain("No coaching for this call yet");
    expect(result.error).not.toContain("private upstream");
  });
});

describe("a teammate's coaching read", () => {
  const person = "11111111-1111-4111-8111-111111111111";
  const answer = (status: number, body: unknown) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify(body), {
            status,
            headers: { "content-type": "application/json" },
          }),
      ),
    );
  it("reads the server's 200 not-shared answer as it read the old 404", async () => {
    // 9 Nov 2026: the server answers 200 "not shared" where it answered 404.
    answer(200, {
      schema: "ac.sales-xray.coaching-not-shared/1",
      shared: false,
      message: "This coaching is not shared with you.",
    });
    const now = await readCoaching(`person:${person}`);
    answer(404, { detail: "This coaching is not shared with you." });
    const before = await readCoaching(`person:${person}`);
    expect(now).toEqual({
      data: null,
      error: "This coaching is not shared with you.",
    });
    expect(before).toEqual(now);
  });
});
