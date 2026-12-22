import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({
  inApp: true,
  rows: [] as unknown[],
  kept: [] as Record<string, unknown>[],
  done: [] as { identity: string; key: string }[],
}));

vi.mock("./native-phone", () => ({
  inPhoneApp: () => phone.inApp,
  keepAnswerOnPhone: async (row: Record<string, unknown>) => {
    phone.kept.push(row);
    return true;
  },
  readAnswersOnPhone: async () => phone.rows,
  answerDoneOnPhone: async (identity: string, key: string) => {
    phone.done.push({ identity, key });
  },
}));

import {
  ANSWER_KEEP_MS,
  ANSWER_STATE_EVENT,
  answerKey,
  clearAnswerState,
  keepAnswerState,
  parsePicks,
  readAnswerState,
  restoreAnswerStates,
} from "./after-call-draft";

const ME = "tenant-1:person-1";
const NOW = Date.parse("2026-12-11T10:00:00Z");
const CALL = {
  key: "lead-1:call-1",
  leadId: "lead-1",
  appCallId: "call-1",
  startedMs: NOW - 120_000,
};

beforeEach(() => {
  localStorage.clear();
  phone.inApp = true;
  phone.rows = [];
  phone.kept = [];
  phone.done = [];
});
afterEach(() => vi.restoreAllMocks());

describe("the after-call question's picks (B03)", () => {
  it("names each call's question by its app call id, its start, or Log a call", () => {
    expect(answerKey("lead-1", { appCallId: "call-1", startedMs: 5 })).toBe(
      "lead-1:call-1",
    );
    expect(answerKey("lead-1", { startedMs: 5 })).toBe("lead-1:5");
    expect(answerKey("lead-1", null)).toBe("lead-1:log");
  });

  it("keeps what they are interested in, typed or picked", () => {
    keepAnswerState(
      ME,
      CALL,
      { talk: "talked", interest: "Weekend batch", interestOther: true },
      NOW,
    );
    expect(readAnswerState(ME, CALL.key, NOW + 1_000)).toMatchObject({
      interest: "Weekend batch",
      interestOther: true,
    });
  });

  it("keeps the picks here and on the phone, for this person only", () => {
    keepAnswerState(
      ME,
      CALL,
      { talk: "talked", stage: "follow_up", step: null, note: "Send prices" },
      NOW,
    );
    const back = readAnswerState(ME, CALL.key, NOW + 1_000);
    expect(back?.talk).toBe("talked");
    expect(back?.note).toBe("Send prices");
    expect(readAnswerState("tenant-1:someone-else", CALL.key, NOW)).toBeNull();
    expect(readAnswerState(null, CALL.key, NOW)).toBeNull();
    expect(phone.kept).toHaveLength(1);
    expect(phone.kept[0]).toMatchObject({
      identity: ME,
      key: CALL.key,
      leadId: "lead-1",
      appCallId: "call-1",
      savedAt: NOW,
    });
    // Nothing that isn't a pick, and never a phone number.
    expect(JSON.stringify(phone.kept[0])).not.toMatch(/\+?91\d{10}/);
  });

  it("forgets a saved or skipped answer here and on the phone", () => {
    keepAnswerState(ME, CALL, { talk: "missed", reason: "busy" }, NOW);
    clearAnswerState(ME, CALL.key);
    expect(readAnswerState(ME, CALL.key, NOW)).toBeNull();
    expect(phone.done).toEqual([{ identity: ME, key: CALL.key }]);
  });

  it("lets old picks age out", () => {
    keepAnswerState(ME, CALL, { talk: "talked" }, NOW);
    expect(readAnswerState(ME, CALL.key, NOW + ANSWER_KEEP_MS + 1)).toBeNull();
  });

  it("drops anything malformed instead of guessing", () => {
    expect(
      parsePicks({
        talk: "maybe",
        reason: 4,
        quick: "yes",
        note: "kept",
        meeting: { pick: "tomorrow_11" },
        stage: "interested",
      }),
    ).toEqual({ note: "kept", stage: "interested" });
    expect(parsePicks(null)).toEqual({});
    localStorage.setItem("sx-after-call-state:v1", "not json");
    expect(readAnswerState(ME, CALL.key, NOW)).toBeNull();
  });

  it("takes the phone's newer copy at launch, after a kill lost this page's", async () => {
    // This page's storage reached the disk with the first pick only.
    keepAnswerState(ME, CALL, { talk: "talked" }, NOW);
    phone.rows = [
      {
        identity: ME,
        key: CALL.key,
        leadId: "lead-1",
        appCallId: "call-1",
        savedAt: NOW + 5_000,
        state: { talk: "talked", stage: "interested", note: "Visit Sunday" },
      },
      // Another call's question, only on the phone.
      {
        identity: ME,
        key: "lead-2:call-2",
        leadId: "lead-2",
        savedAt: NOW + 6_000,
        state: { talk: "missed", reason: "busy" },
      },
      // Someone else's row never comes in.
      {
        identity: "tenant-1:other",
        key: "lead-3:call-3",
        leadId: "lead-3",
        savedAt: NOW,
        state: { talk: "talked" },
      },
    ];
    const heard = vi.fn();
    window.addEventListener(ANSWER_STATE_EVENT, heard);
    expect(await restoreAnswerStates(ME, NOW + 10_000)).toBe(2);
    window.removeEventListener(ANSWER_STATE_EVENT, heard);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(readAnswerState(ME, CALL.key, NOW + 10_000)).toMatchObject({
      stage: "interested",
      note: "Visit Sunday",
    });
    expect(readAnswerState(ME, "lead-2:call-2", NOW + 10_000)?.reason).toBe(
      "busy",
    );
    expect(readAnswerState("tenant-1:other", "lead-3:call-3", NOW)).toBeNull();
  });

  it("keeps this page's copy when it is the newer one, and does nothing in a browser", async () => {
    keepAnswerState(ME, CALL, { talk: "missed" }, NOW + 9_000);
    phone.rows = [
      {
        identity: ME,
        key: CALL.key,
        leadId: "lead-1",
        savedAt: NOW,
        state: { talk: "talked" },
      },
    ];
    expect(await restoreAnswerStates(ME, NOW + 10_000)).toBe(0);
    expect(readAnswerState(ME, CALL.key, NOW + 10_000)?.talk).toBe("missed");
    phone.inApp = false;
    expect(await restoreAnswerStates(ME, NOW + 10_000)).toBe(0);
  });
});
