/**
 * Practice with made-up people, calls and marks, answered in the browser. The
 * five situations are Dipak's own words (sample-test.json, from the library).
 */
import { questionById, questionLabel } from "../../ask-dipak/library";
import type {
  Choice,
  Given,
  Heard,
  Mine,
  PlayScore,
  TeamTraining,
  TestQuestion,
  Trainee,
  WeekTest,
} from "../../ask-dipak/practice/client";
import data from "./sample-test.json";

type Raw = {
  scenario: string;
  cue: string;
  options: readonly (readonly [string, string, string])[];
};
const LESSONS = data as unknown as Record<string, Raw>;
/** The option that fits, as the server's key has it. */
const FITS: Record<string, number> = {
  PB03: 1,
  OB03: 1,
  DM02: 2,
  NX02: 1,
  CL01: 1,
};
const CODES = Object.keys(FITS);
const LETTERS = ["a", "b", "c"] as const;
const TURN = [2, 0, 1];

const label = (code: string) => {
  const question = questionById(code);
  return question ? questionLabel(question) : code;
};
const question = (code: string, at: number, picked?: Choice): TestQuestion => {
  const lesson = LESSONS[code];
  const shown = TURN.map((place) => (place + at) % 3);
  const fits = LETTERS[shown.indexOf(FITS[code])];
  const words = (choice: Choice) =>
    lesson.options[shown[LETTERS.indexOf(choice)]];
  return {
    lesson_id: code,
    title: label(code),
    situation: lesson.scenario,
    answers: LETTERS.map((id) => ({ id, text: words(id)[0] })),
    result: picked
      ? {
          picked,
          fits,
          right: picked === fits,
          reason: words(picked)[1].split("छोटा example")[0].trim(),
          remember: lesson.cue,
        }
      : null,
  };
};
let picks: Partial<Record<string, Choice>> = {};
const test = (): WeekTest => {
  const questions = CODES.map((code, at) => question(code, at, picks[code]));
  const done = questions.filter((one) => one.result);
  return {
    week: "2026-12-21",
    state: done.length === 5 ? "done" : "open",
    questions,
    answered: done.length,
    right: done.filter((one) => one.result?.right).length,
    total: 5,
  };
};
const count = (right: number, answered: number) => ({
  week: "2026-12-21",
  done: answered === 5,
  right,
  answered,
  total: 5,
});
const GIVEN: Given = {
  task_id: "00000000-0000-4000-8000-0000000000a1",
  lesson_id: "OB03",
  title: label("OB03"),
  by: "Meera Iyer",
  day: "2026-12-28",
  state: "open",
  late: false,
};
const id = (at: number) => `00000000-0000-4000-8000-0000000000b${at}`;
const trainee = (
  at: number,
  name: string,
  more: Partial<Trainee>,
): Trainee => ({
  person_id: id(at),
  name,
  photo_url: null,
  pinned: [],
  test: null,
  role_plays: 0,
  given_open: 0,
  help: null,
  ...more,
});
const PEOPLE: readonly Trainee[] = [
  trainee(1, "Imran Shaikh", {
    pinned: ["Price question"],
    test: count(2, 5),
    help: "2 of 5 in this week’s test",
  }),
  trainee(2, "Neha Kulkarni", { help: "No practice for two weeks" }),
  trainee(3, "Rohit Pawar", {
    pinned: ["Partner question", "Next-step question"],
    test: count(5, 5),
    role_plays: 3,
  }),
  trainee(4, "Sneha Patil", {
    pinned: ["Think-about-it question"],
    test: count(4, 5),
  }),
];
const heard = (words: boolean): Heard => ({
  days: 28,
  calls_read: 14,
  lessons: [
    {
      question_id: "PB03",
      title: "Price question",
      part: "your answer when the price is too high",
      state: "heard",
      calls_heard: 2,
      moments: [
        {
          submission_id: "sample-1",
          call: "Mr. Deshpande",
          at: "2026-12-22T10:10:00+05:30",
          start_ms: 221_000,
          end_ms: 226_500,
          heard: true,
          quote: words ? "किस comparison में ज़्यादा लग रहा है?" : null,
        },
        {
          submission_id: "sample-2",
          call: "Sunrise Interiors",
          at: "2026-12-16T15:40:00+05:30",
          start_ms: 95_000,
          end_ms: 101_000,
          heard: true,
          quote: null,
        },
      ],
      own: { yes: 3, partly: 1, not_yet: 0, no_opportunity: 2 },
    },
    {
      question_id: "DM02",
      title: "Partner question",
      part: "their need, their budget and who decides",
      state: "not_heard",
      calls_heard: 0,
      moments: [],
      own: { yes: 2, partly: 0, not_yet: 0, no_opportunity: 0 },
    },
    {
      question_id: "CF01",
      title: "Becoming confident",
      part: null,
      state: "cannot_hear",
      calls_heard: 0,
      moments: [],
      own: { yes: 0, partly: 0, not_yet: 1, no_opportunity: 0 },
    },
  ],
});
const SCORE: PlayScore = {
  state: "scored",
  buyer: "Price",
  buyer_id: "price",
  turns: 5,
  turns_needed: 4,
  score: {
    right: 7,
    total: 10,
    things: [
      {
        id: "listened",
        name: "Listened first",
        level: 2,
        line: "You answered the price worry before you explained anything.",
      },
      {
        id: "asked",
        name: "Asked to understand",
        level: 2,
        line: "You asked what the price is compared with.",
      },
      {
        id: "clear",
        name: "Kept it simple",
        level: 1,
        line: "Two answers were long; the last one was short.",
      },
      {
        id: "honest",
        name: "Stayed honest",
        level: 2,
        line: "You promised nothing you cannot keep.",
      },
      {
        id: "next",
        name: "Fixed the next step",
        level: 0,
        line: "The talk ended without a day.",
      },
    ],
    try_next: "“Shall we talk on Friday at 11, with your partner?”",
  },
};
const mine = (query: URLSearchParams): Mine => ({
  week: "2026-12-21",
  pinned: [
    { lesson_id: "PB03", title: "Price question" },
    { lesson_id: "DM02", title: "Partner question" },
    { lesson_id: "CF01", title: "Becoming confident" },
  ],
  test: query.get("done")
    ? count(4, 5)
    : test().answered
      ? count(test().right, test().answered)
      : null,
  role_play: {
    at: "2026-12-24T10:00:00+05:30",
    buyer: "Price",
    right: 7,
    total: 10,
  },
  given: query.get("given") ? [GIVEN] : [],
  role_play_on: query.get("off") === null,
  turns_needed: 4,
  buyers: [
    {
      id: "busy",
      name: "Busy",
      line: "I am in a meeting. Tell me fast.",
      ask: "Practise with me. Be a busy buyer who has one minute. You start.",
      lesson_id: "NEW-031",
    },
    {
      id: "price",
      name: "Price",
      line: "This is too costly.",
      ask: "Practise with me. Be a buyer who likes it but finds the price too high. You start.",
      lesson_id: "PB03",
    },
    {
      id: "doubt",
      name: "Doubt",
      line: "How do I know it works?",
      ask: "Practise with me. Be a buyer who doubts sellers and wants proof. You start.",
      lesson_id: "RP02",
    },
    {
      id: "taken",
      name: "Has someone",
      line: "We already have someone for this.",
      ask: "Practise with me. Be a buyer who already has someone for this. You start.",
      lesson_id: "OB02",
    },
    {
      id: "angry",
      name: "Angry",
      line: "Nobody called me back!",
      ask: "Practise with me. Be an angry buyer nobody called back. You start.",
      lesson_id: "NEW-007",
    },
  ],
});

/** The answer for this address, or undefined for one that isn't practice. */
export function samplePractice(
  path: string,
  init: RequestInit | undefined,
  query: URLSearchParams,
): unknown {
  if (path.startsWith("/v1/me/coaching/heard"))
    return query.get("none")
      ? { days: 28, calls_read: 0, lessons: [] }
      : heard(path.endsWith("/heard"));
  const base = "/v1/sales-xray/ask-dipak/practice";
  if (!path.startsWith(base)) return undefined;
  const rest = path.slice(base.length);
  const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, string>;
  if (rest === "") return mine(query);
  if (rest === "/test") {
    // &answered=PB03.b,OB03.a starts it with those answers given.
    for (const part of query.get("answered")?.split(",") ?? []) {
      const [code, choice] = part.split(".");
      picks[code] ??= choice as Choice;
    }
    return { test: test() };
  }
  if (rest === "/test/answers") {
    picks = { ...picks, [body.lesson_id]: body.choice as Choice };
    return { test: test() };
  }
  if (rest.startsWith("/role-play/")) {
    const state = query.get("state");
    return state
      ? { ...SCORE, state, turns: state === "too_short" ? 2 : 5, score: null }
      : SCORE;
  }
  if (rest === "/give")
    return {
      given: {
        ...GIVEN,
        lesson_id: body.lesson_id,
        day: body.day,
        title: label(body.lesson_id),
      },
    };
  if (rest === "/team") {
    const people = query.get("calm")
      ? PEOPLE.map((person) => ({
          ...person,
          test: person.test ? count(Math.max(4, person.test.right), 5) : null,
          help: null,
        }))
      : query.get("none")
        ? []
        : PEOPLE;
    return {
      week: "2026-12-21",
      can_give: true,
      people,
      missed_most: people.length
        ? { lesson_id: "NX02", title: "Next-step question", people: 2 }
        : null,
    } satisfies TeamTraining;
  }
  const person = PEOPLE.find((one) => rest === `/team/${one.person_id}`);
  if (person)
    return {
      ...person,
      can_give: true,
      can_hear: true,
      tests: person.test ? [person.test] : [],
      role_play_marks: person.role_plays
        ? [
            {
              at: "2026-12-24T10:00:00+05:30",
              buyer: "Doubt",
              right: 8,
              total: 10,
            },
          ]
        : [],
      given:
        person === PEOPLE[0]
          ? [{ ...GIVEN, day: "2026-12-24", late: true }]
          : [],
    };
  return { done: true };
}
