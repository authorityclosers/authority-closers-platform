// @vitest-environment happy-dom
/** The practice screens against a small server with fictional people and marks. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ChatMessage } from "../chat-state";
import { parseView, takeAsk } from "../nav";
import { Practice } from "./practice";
import { MentorComposer } from "../mentor-composer";
import { PracticeTop, ScoreDoor } from "./score-door";
import { forgetPractice } from "./stage";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const me = vi.hoisted(() => ({ role: "member", kind: "organisation" }));
vi.mock("next/navigation", () => ({ usePathname: () => "/ask-dipak" }));
vi.mock("../../workspace-access", () => ({
  useWorkspaceAccess: () => ({
    context: { personId: "p1", tenantId: "t1", sessionId: "s1" },
    workspaces: [{ tenant_id: "t1", kind: me.kind, role: me.role }],
  }),
}));

const CHAT = "00000000-0000-4000-8000-00000000c0a1";
const IMRAN = "00000000-0000-4000-8000-0000000000b1";
const BASE = "/v1/sales-xray/ask-dipak/practice";
type Sent = { path: string; body: Record<string, string> | null };
let sent: Sent[];
let answers: Record<string, (body: Sent["body"]) => unknown>;
let root: Root;
let host: HTMLDivElement;

const question = (at: number, result: unknown = null) => ({
  lesson_id: `PB0${at}`,
  title: `Lesson ${at}`,
  situation: `Situation ${at}\n\nWhat do you say?`,
  answers: ["a", "b", "c"].map((id) => ({ id, text: `Answer ${id}${at}` })),
  result,
});
const mine = {
  week: "2026-12-21",
  pinned: [{ lesson_id: "PB03", title: "Price question" }],
  test: null,
  role_play: null,
  given: [],
  role_play_on: true,
  turns_needed: 4,
  buyers: ["busy", "price"].map((id) => ({
    id,
    name: id,
    line: `I am ${id}`,
    ask: `Practise with me, ${id}`,
    lesson_id: "PB03",
  })),
};
const imran = {
  person_id: IMRAN,
  name: "Imran Shaikh",
  photo_url: null,
  pinned: ["Price question"],
  test: { week: "2026-12-21", done: true, right: 2, answered: 5, total: 5 },
  role_plays: 0,
  given_open: 0,
  help: "2 of 5 in this week’s test",
};

beforeEach(() => {
  me.role = "member";
  me.kind = "organisation";
  sent = [];
  answers = {};
  forgetPractice();
  takeAsk();
  window.history.replaceState(null, "", "/ask-dipak");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const body = init?.body
        ? (JSON.parse(String(init.body)) as Sent["body"])
        : null;
      if (init?.method === "POST") sent.push({ path, body });
      const found = await answers[path]?.(body);
      return found instanceof Response
        ? found
        : new Response(JSON.stringify(found ?? { detail: "Nothing here." }), {
            status: found ? 200 : 404,
          });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const settle = () =>
  act(async () => new Promise((done) => setTimeout(done, 0)));
const back = vi.fn();
async function show(query: string) {
  const view = parseView(new URLSearchParams(query));
  if (view.kind !== "practice") throw new Error(query);
  await act(async () => root.render(<Practice view={view} back={back} />));
  await settle();
}
const page = () => document.querySelector("[data-practice]")!;
const words = () => page().textContent ?? "";
const title = () => page().querySelector("h1")?.textContent;
async function tap(feature: string, at = 0) {
  const button = page().querySelectorAll<HTMLElement>(
    `[data-sx-feature="${feature}"]`,
  )[at];
  if (!button) throw new Error(`${feature} is not in: ${words()}`);
  await act(async () => button.click());
  await settle();
}
const refuse = (status: number, detail: string) =>
  new Response(JSON.stringify({ detail }), { status });

it("asks one question at a time and says why at once", async () => {
  const week = { week: "2026-12-21", state: "open", total: 5 };
  const asked = [1, 2, 3, 4, 5].map((at) => question(at));
  answers[`${BASE}/test`] = () => ({
    test: { ...week, answered: 0, right: 0, questions: asked },
  });
  answers[`${BASE}/test/answers`] = (body) => ({
    test: {
      ...week,
      answered: 1,
      right: 0,
      questions: [
        question(1, {
          picked: body!.choice,
          fits: "c",
          right: false,
          reason: "Good, but it guesses.",
          remember: "Ask first.",
        }),
        ...asked.slice(1),
      ],
    },
  });
  await show("practice=test");
  expect(title()).toBe("Situation 1");
  // Nothing tells which one fits before the tap.
  expect(words()).not.toContain("fits");
  await tap("practice_test_answer");
  expect(sent.at(-1)).toEqual({
    path: `${BASE}/test/answers`,
    body: { lesson_id: "PB01", choice: "a" },
  });
  expect(title()).toBe("This fits better");
  expect(words()).toContain("Answer c1");
  expect(words()).toContain("Good, but it guesses.");
  expect(page().querySelectorAll('[data-piece="learn"]')).toHaveLength(1);
  await tap("practice_test_next");
  expect(title()).toBe("Situation 2");
});

it("keeps the question when an answer was not saved", async () => {
  answers[`${BASE}/test`] = () => ({
    test: {
      week: "2026-12-21",
      state: "open",
      answered: 0,
      right: 0,
      total: 5,
      questions: [1, 2, 3, 4, 5].map((at) => question(at)),
    },
  });
  answers[`${BASE}/test/answers`] = () =>
    refuse(409, "A new week has started.");
  await show("practice=test");
  await tap("practice_test_answer");
  expect(title()).toBe("Situation 1");
  expect(page().querySelector('[role="alert"]')!.textContent).toBe(
    "A new week has started.",
  );
});

it("shows the reason also when only the answer to a tap was lost", async () => {
  const open = {
    week: "2026-12-21",
    state: "open",
    answered: 0,
    right: 0,
    total: 5,
    questions: [1, 2, 3, 4, 5].map((at) => question(at)),
  };
  answers[`${BASE}/test`] = () => ({ test: open });
  await show("practice=test");
  answers[`${BASE}/test/answers`] = () => {
    answers[`${BASE}/test`] = () => ({
      test: {
        ...open,
        answered: 1,
        right: 1,
        questions: [finished("").questions[0], ...open.questions.slice(1)],
      },
    });
    throw new TypeError("network");
  };
  await tap("practice_test_answer");
  expect(title()).toBe("That fits");
  await tap("practice_test_next");
  expect(title()).toBe("Situation 2");
  expect(page().querySelector('[role="alert"]')!.textContent).toBe("");
});

const finished = (week: string) => ({
  week,
  state: "done",
  answered: 5,
  right: 5,
  total: 5,
  questions: [1, 2, 3, 4, 5].map((at) =>
    question(at, {
      picked: "a",
      fits: "a",
      right: true,
      reason: "Yes.",
      remember: "Ask first.",
    }),
  ),
});

it("names the week by its date on its own Monday and Tuesday too", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    for (const now of ["2026-12-28T06:00:00Z", "2026-12-29T06:00:00Z"]) {
      vi.setSystemTime(new Date(now));
      answers[`${BASE}/test`] = () => ({ test: finished("2026-12-28") });
      await show("practice=test");
      expect(title()).toBe("5 of 5 right");
      expect(words()).toContain("Week of28 Dec");
    }
  } finally {
    vi.useRealTimers();
  }
});

it("does not let a slow read take an answer back", async () => {
  const open = {
    week: "2026-12-21",
    state: "open",
    answered: 0,
    right: 0,
    total: 5,
    questions: [1, 2, 3, 4, 5].map((at) => question(at)),
  };
  answers[`${BASE}/test`] = () => ({ test: open });
  await show("practice=test");
  act(() => root.render(null));
  // Opened again: the test of before stands there while the new read is slow.
  let arrive: (answer: unknown) => void = () => undefined;
  answers[`${BASE}/test`] = () => new Promise((done) => (arrive = done));
  answers[`${BASE}/test/answers`] = () => ({
    test: {
      ...open,
      answered: 1,
      right: 1,
      questions: [finished("").questions[0], ...open.questions.slice(1)],
    },
  });
  await show("practice=test");
  await tap("practice_test_answer");
  expect(title()).toBe("That fits");
  await act(async () => arrive({ test: open }));
  await settle();
  expect(title()).toBe("That fits");
});

it("puts a given lesson first and closes it in one tap", async () => {
  answers[BASE] = () => ({
    ...mine,
    given: [
      {
        task_id: "t-1",
        lesson_id: "OB03",
        title: "Think-about-it question",
        by: "Meera Iyer",
        day: "2099-12-28",
        state: "open",
        late: false,
      },
    ],
  });
  answers[`${BASE}/given/t-1/done`] = () => ({ done: true });
  await show("practice=today");
  expect(title()).toBe("Think-about-it question");
  expect(words()).toContain("From Meera Iyer");
  await tap("practice_today_given_done");
  expect(sent.at(-1)!.path).toBe(`${BASE}/given/t-1/done`);
  expect(title()).toBe("Five questions. Two minutes.");
});

it("starts the chosen buyer in the chat, and says kindly when that is off", async () => {
  answers[BASE] = () => mine;
  await show("practice=buyers");
  await tap("practice_buyers_pick", 0);
  expect(title()).toBe("“I am busy”");
  await tap("practice_buyers_start");
  expect(takeAsk()).toBe("Practise with me, busy");

  forgetPractice();
  answers[BASE] = () => ({ ...mine, role_play_on: false });
  await act(async () => root.unmount());
  root = createRoot(host);
  await show("practice=buyers");
  expect(title()).toBe("Buyers aren’t switched on here yet");
  expect(
    page().querySelector('[data-sx-feature="practice_buyers_start"]'),
  ).toBe(null);
});

const play = { buyer: "price", buyer_id: "price", turns: 4, turns_needed: 4 };

it("shows a score with one line each and one thing to try", async () => {
  answers[BASE] = () => mine;
  answers[`${BASE}/role-play/${CHAT}`] = () => ({
    ...play,
    state: "scored",
    score: {
      right: 7,
      total: 10,
      try_next: "Shall we talk on Friday?",
      things: [2, 2, 1, 2, 0].map((level, at) => ({
        id: `t${at}`,
        name: `Thing ${at}`,
        level,
        line: `Line ${at}`,
      })),
    },
  });
  await show(`practice=score&id=${CHAT}`);
  expect(title()).toBe("Shall we talk on Friday?");
  expect(words()).toContain("7of 10");
  expect(page().querySelectorAll('[data-piece="good"]')).toHaveLength(3);
  expect(page().querySelectorAll('[data-piece="part"]')).toHaveLength(1);
  expect(words()).toContain("Your manager sees the marks, never the talk.");
});

it.each([
  ["too_short", "A little more talk first"],
  ["off", "Scores aren’t switched on here yet"],
  ["later", "No score this time"],
])("gives no figure when the talk is %s", async (state, said) => {
  answers[BASE] = () => mine;
  answers[`${BASE}/role-play/${CHAT}`] = () => ({
    ...play,
    turns: 2,
    state,
    score: null,
  });
  await show(`practice=score&id=${CHAT}`);
  expect(title()).toBe(said);
  expect(words()).not.toMatch(/of 10/);
  await tap("practice_score_way_on");
  expect(sent.length).toBe(state === "later" ? 2 : 1);
});

const own = {
  id: "own:b1",
  name: "Shop owner",
  line: "Kami kara.",
  ask: "Practise with me. Be our buyer: Shop owner. You start.",
  lesson_id: "PB03",
  own: true,
};
const fact = (state: string, said: string, more = {}) => ({
  kind: "price",
  state,
  said,
  approved: "₹199 each",
  question: "What does it cost?",
  must: true,
  ...more,
});

it("puts the company's own buyer first and starts that one", async () => {
  answers[BASE] = () => ({ ...mine, buyers: [own, ...mine.buyers] });
  await show("practice=buyers");
  expect(title()).toBe("“Kami kara.”");
  await tap("practice_buyers_start");
  expect(takeAsk()).toBe(own.ask);
});

it("shows each fact in the seller's words, and a wrong must-know is practised again", async () => {
  answers[BASE] = () => ({ ...mine, buyers: [own, ...mine.buyers] });
  const told = {
    ...play,
    buyer: "Shop owner",
    buyer_id: "own:b1",
    state: "off",
    score: null,
    facts: {
      checks: true,
      again: true,
      said: [
        fact("right", "100 copies are ₹19,900"),
        fact("wrong", "₹180 per copy for you"),
        fact("unsure", "around 200", { approved: "" }),
      ],
    },
  };
  answers[`${BASE}/role-play/${CHAT}`] = () => told;
  await show(`practice=score&id=${CHAT}`);
  expect(title()).toBe("Practice with Shop ownerPractise again");
  expect(words()).toContain("Next time say: ₹199 each");
  expect(words()).toContain(
    "“₹180 per copy for you”Wrong. Approved: ₹199 each.",
  );
  expect(words()).toContain("“around 200”Not sure. Look it up.");
  // Without the AI the facts stand, and the screen says what is missing.
  expect(words()).toContain("No marks: the AI is off now.");
  expect(words()).toContain("Practice only.");
  await tap("practice_score_try_again");
  expect(takeAsk()).toBe(own.ask);

  forgetPractice();
  answers[`${BASE}/role-play/${CHAT}`] = () => ({
    ...told,
    state: "tomorrow",
    facts: { checks: true, again: false, said: [] },
  });
  await act(async () => root.unmount());
  root = createRoot(host);
  await show(`practice=score&id=${CHAT}`);
  expect(title()).toBe("Practice with Shop ownerWell practised");
  expect(words()).toContain("You named no price, date or promise.");
  expect(words()).toContain("The next one is tomorrow.");
});

it("says on top of the chat that it is practice", async () => {
  const messages = [
    { id: "1", role: "user", text: own.ask },
    {
      id: "2",
      role: "assistant",
      text: "Kami kara.",
      practice: true,
      source: "ai",
      buyer_card: { id: "b1", name: "Shop owner", version: 1 },
    },
    { id: "3", role: "user", text: "Hello sir" },
  ] as unknown as ChatMessage[];
  await act(async () => root.render(<PracticeTop messages={messages} />));
  expect(host.textContent).toBe("Practice with Shop owner. Not a real buyer.");
  await act(async () =>
    root.render(
      <PracticeTop
        messages={
          [{ id: "1", role: "assistant", text: "Hi", practice: true }] as never
        }
      />,
    ),
  );
  expect(host.innerHTML).toBe("");
});

it("says heard, or not heard yet, beside the seller's own word", async () => {
  const lesson = (id: string, more: object) => ({
    question_id: id,
    title: `Skill ${id}`,
    part: "a price objection",
    calls_heard: 0,
    moments: [],
    own: { yes: 2, partly: 0, not_yet: 0, no_opportunity: 0 },
    ...more,
  });
  answers["/v1/me/coaching/heard"] = () => ({
    days: 28,
    calls_read: 9,
    lessons: [
      lesson("PB03", {
        state: "heard",
        calls_heard: 1,
        moments: [
          {
            submission_id: "call-1",
            call: "Mr. Rao",
            at: "2026-12-22T10:10:00+05:30",
            start_ms: 221_000,
            end_ms: 231_000,
            heard: true,
            quote: "Compared with what?",
          },
        ],
      }),
      lesson("DM02", { state: "not_heard" }),
      lesson("CF01", { state: "cannot_hear", part: null }),
    ],
  });
  await show("practice=heard");
  // A skill no report can hear is not counted against anybody.
  expect(title()).toBe("1 of 2 heard in real calls");
  expect(words()).toContain("Heard in 1 call");
  expect(words()).toContain("3:41");
  expect(words()).toContain("Not heard yet");
  expect(words()).toContain("You said yes after 2 calls");
  expect(words()).not.toMatch(/fail/i);
  expect(
    page()
      .querySelector('[data-sx-feature="practice_heard_call_open"]')!
      .getAttribute("href"),
  ).toBe("/analysis/calls/call-1");

  // The moment plays where it is told, and stops where it ends.
  const start = vi
    .spyOn(HTMLMediaElement.prototype, "play")
    .mockResolvedValue(undefined);
  const stop = vi
    .spyOn(HTMLMediaElement.prototype, "pause")
    .mockReturnValue(undefined);
  await tap("practice_heard_play");
  const audio = page().querySelector("audio")!;
  expect(audio.getAttribute("src")).toBe(
    "/v1/conversation/acquisition/submissions/call-1/source#t=221",
  );
  expect(start).toHaveBeenCalledTimes(1);
  expect(page().querySelector("[data-loud]")).not.toBe(null);
  Object.defineProperty(audio, "currentTime", { value: 231, writable: true });
  await act(async () => {
    audio.dispatchEvent(new Event("timeupdate", { bubbles: true }));
  });
  expect(stop).toHaveBeenCalled();
  expect(page().querySelector("[data-loud]")).toBe(null);
  start.mockRejectedValue(new Error("gone"));
  await tap("practice_heard_play");
  expect(words()).toContain("The sound didn’t open. Open the call instead.");
  vi.restoreAllMocks();
});

it("never shows an earlier score of the same chat first", async () => {
  answers[BASE] = () => mine;
  const path = `${BASE}/role-play/${CHAT}`;
  answers[path] = () => ({
    ...play,
    turns: 2,
    state: "too_short",
    score: null,
  });
  await show(`practice=score&id=${CHAT}`);
  expect(title()).toBe("A little more talk first");
  await show("practice=buyers");
  const view = parseView(new URLSearchParams(`practice=score&id=${CHAT}`));
  await act(async () => {
    root.render(<Practice view={view as never} back={back} />);
    await Promise.resolve();
    expect(title() ?? "").not.toBe("A little more talk first");
  });
  await settle();
});

it("starts an owner with the person to help first", async () => {
  me.role = "owner";
  answers[`${BASE}/team`] = () => ({
    week: "2026-12-21",
    can_give: true,
    people: [imran, { ...imran, person_id: "p-2", name: "Rohit", help: null }],
    missed_most: null,
  });
  // An owner's own address is the team's.
  await show("practice=today");
  expect(title()).toBe("Start with Imran");
  expect(words()).toContain("Practises Price question");
  await tap("practice_team_help_first");
  expect(window.location.search).toBe(`?practice=give&id=${IMRAN}`);
});

it("lets an owner who sells practise too, one tap from the team", async () => {
  me.role = "owner";
  answers[`${BASE}/team`] = () => ({
    week: "2026-12-21",
    can_give: true,
    people: [],
    missed_most: null,
  });
  await show("practice=team");
  expect(title()).toBe("Nobody sells here yet");
  await tap("practice_team_my_own");
  expect(window.location.search).toBe("?practice=mine");
  answers[BASE] = () => mine;
  await show("practice=mine");
  expect(title()).toBe("Five questions. Two minutes.");
});

it("gives one lesson for one day, once", async () => {
  me.role = "manager";
  const page_ = {
    ...imran,
    can_give: true,
    can_hear: false,
    tests: [],
    role_play_marks: [],
    given: [],
  };
  answers[`${BASE}/team/${IMRAN}`] = () => page_;
  answers[`${BASE}/team`] = () => ({
    week: "2026-12-21",
    can_give: true,
    people: [imran],
    missed_most: { lesson_id: "NX02", title: "Next-step question", people: 2 },
  });
  let tries = 0;
  answers[`${BASE}/give`] = (body) =>
    (tries += 1) === 1
      ? refuse(503, "Try again in a moment.")
      : {
          given: {
            task_id: "t-9",
            lesson_id: body!.lesson_id,
            title: "Next-step question",
            by: "Meera",
            day: body!.day,
            state: "open",
            late: false,
          },
        };
  await show(`practice=give&id=${IMRAN}`);
  expect(words()).toContain("Missed most this week");
  await tap("practice_give_pick_lesson");
  expect(title()).toBe("By when should Imran read it?");
  await tap("practice_give_pick_day", 2);
  await tap("practice_give_send");
  expect(words()).toContain("Try again in a moment.");
  await tap("practice_give_send");
  expect(title()).toBe("Imran has it");
  // The second try is the same gift.
  expect(sent).toHaveLength(2);
  expect(sent[0]).toEqual(sent[1]);
  expect(sent[0].body).toMatchObject({ person_id: IMRAN, lesson_id: "NX02" });
});

it("does not offer to try again what this person may not see", async () => {
  answers[`${BASE}/team`] = () => refuse(403, "Only owners see this.");
  await show("practice=team");
  expect(title()).toBe("Only owners see this.");
  await tap("practice_failed_way_on");
  expect(back).toHaveBeenCalled();
});

it("shows how far a talk is from a score, then the way to it", async () => {
  const said = (count: number) =>
    Array.from({ length: count + 1 }, (_, at) => [
      { id: `u${at}`, role: "user", text: "Hm" },
      {
        id: `a${at}`,
        role: "assistant",
        text: "No.",
        practice: true,
        source: "ai",
      },
    ]).flat() as ChatMessage[];
  const door = (count: number, chat: string | undefined = CHAT) =>
    act(async () =>
      root.render(
        <ScoreDoor chat={chat} messages={said(count)} waiting={false} />,
      ),
    );
  await door(3);
  expect(host.textContent).toBe("1 more answer for a score");
  await door(4);
  await act(async () => host.querySelector("button")!.click());
  expect(window.location.search).toBe(`?practice=score&id=${CHAT}`);
});

it("asks for an answer to the buyer, not for a question to Dipak", async () => {
  const box = async (toBuyer: boolean) => {
    await act(async () =>
      root.render(
        <MentorComposer compact toBuyer={toBuyer} onSend={() => undefined} />,
      ),
    );
    return host.querySelector("textarea")!.placeholder;
  };
  expect(await box(true)).toBe("Answer the buyer");
  expect(await box(false)).toBe("Ask Dipak anything");
});
