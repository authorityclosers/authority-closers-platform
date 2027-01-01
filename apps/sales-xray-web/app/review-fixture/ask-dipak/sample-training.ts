/**
 * A made-up new seller's week for the demo screens (?view=train and the brain's
 * "yes" screens): the fictional maker of office chairs of sample-brain.ts. The
 * server's rules in small, saved for this visit only.
 * &train=owner three people in training, a day without answers · first the
 * proposal, nothing saved · off the owner may turn it on · seller day 2 of
 * the week · new the first day · changed one answer changed · ready ·
 * calling ready and let through · early let through early.
 */
import type {
  Managed,
  Mine,
  PathCheck,
  PathDay,
  PathFact,
  PathQuestion,
  Standing,
  Trainee,
} from "../../ask-dipak/training/client";
import type {
  FileLook,
  Review,
  Waiting,
  Yes,
} from "../../ask-dipak/founders-brain-client";

const ago = (hours: number) =>
  new Date(Date.now() - hours * 3_600_000).toISOString();

const TITLES = [
  "Our story and what we sell",
  "Who buys, and who does not",
  "Price, payment and dates",
  "The first talk",
  "The call",
  "When they bargain or wait",
  "Follow-up and payment",
];
/** Day, question, the founder's words, the right pick and two wrong ones. */
const KNOWN: readonly (readonly [
  number,
  string,
  string,
  string?,
  string?,
  string?,
])[] = [
  [
    1,
    "How did the company begin?",
    "My father had a bad back and no chair in our shop helped him. I built one for him in the garage. His doctor asked for two more.",
    "With one chair for the founder’s father",
    "With an order from a big office",
    "With a loan and a factory",
  ],
  [
    1,
    "Which chair do you recommend first?",
    "The Classic. It fits nine people out of ten, and we have it in stock.",
    "The Classic",
    "The most costly one we have",
    "The one they ask for",
  ],
  [
    1,
    "What do we never promise?",
    "That a chair heals a back. We say it helps you sit well. For pain they see a doctor.",
    "That a chair heals a back",
    "That it helps you sit well",
    "That we deliver it",
  ],
  [
    2,
    "Who is our best customer?",
    "An office of ten to fifty people that is moving. They buy in one go and they decide fast.\nNot a home with one chair.",
    "An office of ten to fifty people that is moving",
    "A home with one chair",
    "A shop that wants samples",
  ],
  [
    2,
    "Who else has a say before they buy?",
    "The one who pays the bills. Ask for their name in the first call.",
    "The one who pays the bills",
    "Nobody, the owner decides alone",
    "The newest person in the office",
  ],
  [
    2,
    "When is someone not a fit for us?",
    "When they need the chairs tomorrow, or fewer than three outside our city. Say it kindly and send them to a shop near them.",
    "When they need the chairs tomorrow",
    "When they ask many questions",
    "When they have ten people",
  ],
  [
    3,
    "What does the Classic cost?",
    "The Classic is ₹8,400. Delivery is free above five chairs.",
    "₹8,400, free delivery above five chairs",
    "₹8,400, and delivery always costs extra",
    "I must ask the office for every price",
  ],
  [
    3,
    "When will they get it?",
    "In our city in four days. Outside it takes seven. Never say tomorrow.",
    "Four days in our city, seven outside",
    "Tomorrow, if they pay today",
    "Whenever they want",
  ],
  [
    3,
    "How do they pay?",
    "Half with the order, half on the day of delivery. Send the link from the app.",
    "Half with the order, half on delivery",
    "All of it after a month",
    "In cash to the driver only",
  ],
  [
    4,
    "What do you say in the first minute?",
    "I say my name, then I ask who sits longest in their office. I never start with the price.",
  ],
  [
    4,
    "What must I ask before I recommend a chair?",
    "How many people, how many hours a day, and by when. Write down all three.",
  ],
  [
    6,
    "What do I say when another company is cheaper?",
    "Ask what the other chair weighs and how long its guarantee is. Then speak of our five years. Never speak badly of them.",
  ],
];
const keyOf = (at: number) => `own:${String(at).padStart(32, "0")}`;
const facts: Record<string, PathFact> = Object.fromEntries(
  KNOWN.map(([day, question, answer], at) => [
    keyOf(at),
    {
      topic: TITLES[day - 1],
      question,
      answer,
      words: `w${at}`,
      by: "Kavya Nair",
      at: ago(30 + at),
      day,
    },
  ]),
);
let checks: Record<string, PathCheck> = Object.fromEntries(
  KNOWN.flatMap(([, question, , right, ...wrong], at) =>
    right
      ? [
          [
            keyOf(at),
            { question, right, wrong: wrong as string[], rests: false },
          ],
        ]
      : [],
  ),
);

let people: Trainee[] = [
  {
    id: "p1",
    name: "Rohan Kulkarni",
    since: ago(40),
    state: "learning",
    ready_at: null,
    calling: null,
    day: 3,
    steps: 12,
    steps_done: 6,
    must: 4,
    must_right: 1,
    missing: [
      "What does the Classic cost?",
      "When will they get it?",
      "How do they pay?",
    ],
    new: [],
    asked: 6,
    first_try: 4,
    wrong_first: [
      "Who else has a say before they buy?",
      "What do we never promise?",
    ],
    last: ago(3),
  },
  {
    id: "p2",
    name: "Isha Mehta",
    since: ago(200),
    state: "ready",
    ready_at: ago(20),
    calling: null,
    day: 7,
    steps: 12,
    steps_done: 12,
    must: 4,
    must_right: 4,
    missing: [],
    new: [],
    asked: 9,
    first_try: 8,
    wrong_first: ["When will they get it?"],
    last: ago(20),
  },
  {
    id: "p3",
    name: "Dev Patil",
    since: ago(60),
    state: "early",
    ready_at: null,
    calling: { by: "Kavya Nair", at: ago(30), early: false },
    day: 3,
    steps: 12,
    steps_done: 11,
    must: 4,
    must_right: 3,
    // Added after he was ready.
    missing: ["How do they pay?"],
    new: ["How do they pay?"],
    asked: 8,
    first_try: 8,
    wrong_first: [],
    last: ago(26),
  },
];
let team = [
  { id: "p4", name: "Neha Joshi" },
  { id: "p5", name: "Arjun Rao" },
];
let version = "v1";
let days = TITLES.map((title, at) => ({
  title,
  steps: KNOWN.flatMap(([day], index) =>
    day === at + 1 && index !== 10 ? [keyOf(index)] : [],
  ),
}));
let must = [2, 6, 7, 8].map(keyOf);

const manage = (): Managed => {
  const placed = new Set(days.flatMap(({ steps }) => steps));
  return {
    approves: true,
    owner: true,
    version,
    waiting: review().items.length,
    short: 0,
    days: days.map((day, at) => ({
      day: at + 1,
      ...day,
      checks: day.steps.some((key) => checks[key]) ? [3] : [],
    })),
    must,
    facts,
    rests: {},
    spare: Object.keys(facts).filter((key) => !placed.has(key)),
    checks,
    people,
    team,
  };
};

/** What the seller did in this visit, over what the state begins with. */
const read = new Set<string>();
const picked = new Map<string, { picked: string; right: boolean }>();
let begun = false;
let told = false;

function begin(state: string) {
  if (begun) return;
  begun = true;
  const upTo = state === "new" ? 0 : state === "seller" ? 1 : 7;
  const early = state === "early" ? 2 : upTo;
  KNOWN.forEach(([day, , , right], at) => {
    if (day > early && !(state === "seller" && at === 3)) return;
    if (state === "again" && keyOf(at) === must.at(-1)) return;
    read.add(keyOf(at));
    if (right && day <= early)
      picked.set(keyOf(at), { picked: "b", right: true });
  });
}

function mine(state: string): Mine {
  begin(state);
  const shown = days.map((day, at): PathDay => {
    const asked = day.steps.flatMap((key): PathQuestion[] => {
      const check = checks[key];
      const pick = picked.get(key);
      return check
        ? [
            {
              key,
              question: check.question,
              must: must.includes(key),
              options: [
                { id: "a", text: check.wrong[0] },
                { id: "b", text: check.right },
                { id: "c", text: check.wrong[1] },
              ],
              result: pick ? { ...pick, answer: facts[key].answer } : null,
            },
          ]
        : [];
    });
    return {
      day: at + 1,
      title: day.title,
      minutes: 2 + day.steps.length,
      done:
        day.steps.every((key) => read.has(key)) &&
        asked.every(({ result }) => result),
      steps: day.steps.map((key) => ({
        key,
        question: facts[key].question,
        answer: facts[key].answer,
        words: facts[key].words,
        must: must.includes(key),
        read: read.has(key),
      })),
      checks: asked.length ? [asked] : [],
    };
  });
  const list = shown.filter(({ steps }) => steps.length);
  const right = must.filter((key) => picked.get(key)?.right).length;
  const steps = list.flatMap((day) => day.steps).filter((one) => !one.read);
  const questions = list
    .flatMap((day) => day.checks.flat())
    .filter(({ result }) => !result);
  const ready = !steps.length && !questions.length && right === must.length;
  return {
    state: ready
      ? "ready"
      : state === "early" || state === "again"
        ? "early"
        : "learning",
    new: state === "again" && !ready ? [facts[must.at(-1) ?? ""].question] : [],
    calling:
      state === "calling" || state === "early" || state === "again"
        ? { by: "Kavya Nair", at: ago(5), early: state === "early" }
        : null,
    day: list.find((day) => !day.done)?.day ?? 8,
    days: list,
    changed:
      state === "changed" && !told
        ? [
            {
              key: keyOf(6),
              question: "What does the Classic cost?",
              answer:
                "The Classic is ₹8,900 from today. Delivery stays free above five chairs.",
              words: "new",
            },
          ]
        : [],
    left: {
      steps: steps.length,
      questions: questions.length,
      must: must.length - right,
    },
    must: { total: must.length, right },
  };
}

const params = () => new URLSearchParams(window.location.search);
const OWNERS = ["owner", "first", "off"];
let switched: boolean | null = null;

function standing(): Standing {
  const state = params().get("train") ?? "off";
  const on = switched ?? state !== "off";
  if (OWNERS.includes(state))
    return on
      ? { on, can_switch: true, manages: true, mine: null }
      : { on, can_switch: true };
  return { on: true, mine: mine(state) };
}

const change = (id: string, part: Partial<Trainee>) => {
  people = people.map((one) => (one.id === id ? { ...one, ...part } : one));
};

export function sampleTraining(path: string, init?: RequestInit): unknown {
  const [, , , , what, id, verb] = path.split("/").map(decodeURIComponent);
  const body = init?.body
    ? (JSON.parse(String(init.body)) as Record<string, never>)
    : ({} as Record<string, never>);
  const state = params().get("train") ?? "off";
  if (state === "first" && version === "v1") {
    version = "";
    people = [];
    must = [];
    checks = {};
  }
  if (what === "switch") switched = Boolean(body.on);
  if (what === "read") {
    if (body.words === "new") told = true;
    read.add(String(body.key));
  }
  if (what === "answers") {
    const right = body.choice === "b";
    picked.set(body.key, { picked: String(body.choice), right });
    if (right) read.add(String(body.key));
  }
  if (what === "plan") {
    days = body.days;
    must = body.must;
    version = `v${Date.now()}`;
  }
  if (what === "questions") {
    if (verb === "remove")
      checks = Object.fromEntries(
        Object.entries(checks).filter(([key]) => key !== id),
      );
    else
      checks = {
        ...checks,
        [id]: { ...(body as unknown as PathCheck), rests: false },
      };
  }
  if (what === "people") {
    const one = team.find((person) => person.id === id);
    if (verb === "start" && one) {
      people = [
        {
          ...people[0],
          ...one,
          state: "learning",
          calling: null,
          ready_at: null,
          day: 1,
          steps: 11,
          steps_done: 0,
          must: must.length,
          must_right: 0,
          missing: must.map((key) => facts[key].question),
          new: [],
          asked: 0,
          first_try: 0,
          wrong_first: [],
          since: ago(0),
          last: null,
        },
        ...people,
      ];
      team = team.filter((person) => person !== one);
    }
    if (verb === "stop") people = people.filter((person) => person.id !== id);
    if (verb === "call") {
      const now = people.find((person) => person.id === id);
      const early = now?.state !== "ready";
      change(id, {
        calling: body.on ? { by: "Kavya Nair", at: ago(0), early } : null,
        state: !early ? "ready" : body.on ? "early" : "learning",
      });
    }
  }
  return !what || what === "switch" || what === "read" || what === "answers"
    ? standing()
    : manage();
}

/* ---------- What waits for a yes, and a file ---------- */
let waiting: Waiting[] = [
  {
    key: keyOf(6),
    kind: "own",
    topic: "Price",
    question: "What does the Classic cost?",
    answer:
      "The Classic is ₹8,900 from January. Delivery stays free above five chairs.",
    owner_only: false,
    last_day: null,
    by: "Dev Patil",
    file: false,
    at: ago(3),
    seen: "s1",
    live: false,
    old: {
      answer: "The Classic is ₹8,400. Delivery is free above five chairs.",
      owner_only: false,
      last_day: null,
      ended: false,
    },
  },
  {
    key: keyOf(20),
    kind: "own",
    topic: "Price",
    question: "Which offer runs this month?",
    answer: "A footrest free with every four chairs.",
    owner_only: false,
    last_day: "2027-01-31",
    by: null,
    file: true,
    at: ago(1),
    seen: "s2",
    live: false,
    old: null,
  },
  {
    key: keyOf(21),
    kind: "own",
    topic: "Price",
    question: "What is our lowest price for fifty chairs?",
    answer: "₹6,900 a chair. Only I decide this.",
    owner_only: true,
    last_day: null,
    by: null,
    file: true,
    at: ago(1),
    seen: "s3",
    live: false,
    old: null,
  },
  {
    key: keyOf(22),
    kind: "own",
    topic: "Service",
    question: "पट्टा तुटला तर काय करायचं?",
    answer: "फोटो मागवा. दोन दिवसांत नवीन पट्टा मोफत पाठवतो.",
    owner_only: false,
    last_day: null,
    by: null,
    file: true,
    at: ago(1),
    seen: "s4",
    live: false,
    old: null,
  },
];
let approvers = [
  { id: "a1", name: "Dev Patil", on: false },
  { id: "a2", name: "Meera Shah", on: true },
];
const review = (): Review => ({ items: waiting, approves: true, approvers });

const LOOK: FileLook = {
  new: waiting.slice(1).map((item) => ({ ...item, old: null })),
  changed: [
    {
      topic: "Price",
      question: "What does the Classic cost?",
      answer:
        "The Classic is ₹8,900 from January. Delivery stays free above five chairs.",
      owner_only: false,
      last_day: null,
      old: "The Classic is ₹8,400. Delivery is free above five chairs.",
    },
  ],
  same: 31,
  stays: 2,
  unread: [
    { line: 14, why: "The answer is empty or longer than 4,000 letters." },
    { line: 27, why: "Last day: write it like 31/01/2027." },
  ],
};

/** The brain's own "yes" routes; undefined for any other. */
export function sampleYes(path: string, init?: RequestInit): unknown {
  const at = path.slice("/v1/sales-xray/founders-brain".length);
  if (!/^\/(review|approvers|file)/.test(at)) return undefined;
  if (at.startsWith("/file/look")) return LOOK;
  if (at.startsWith("/file/keep")) return { ...review(), kept: 4 };
  const body = init?.body
    ? (JSON.parse(String(init.body)) as {
        items?: { key: string }[];
        key?: string;
        people?: string[];
      })
    : {};
  const gone = new Set([body.key, ...(body.items ?? []).map(({ key }) => key)]);
  if (at !== "/review") waiting = waiting.filter(({ key }) => !gone.has(key));
  if (body.people)
    approvers = approvers.map((one) => ({
      ...one,
      on: body.people!.includes(one.id),
    }));
  return review();
}

/** Beside the made-up brain's own answers: who said yes, and a last day. */
export const sampleYesFacts = (keys: readonly string[]): Yes => ({
  approves: true,
  owner: true,
  waiting: waiting.length,
  drafts: waiting.length,
  ended: 0,
  facts: Object.fromEntries(
    keys.map((key, at) => [
      key,
      {
        by: "Kavya Nair",
        at: ago(40 + at),
        last_day: at === 0 ? "2027-01-31" : null,
        ended: false,
        seen: `f${at}`,
        draft: false,
      },
    ]),
  ),
});
