/**
 * A made-up Founders Brain for the demo screen (?view=brain): a fictional
 * maker of office chairs with a few answers given, two of them today. The
 * server's rules in small, so an answer saved here comes back like a real one.
 * &brain=full 171 questions, 65 answered, three of its own, and what the
 * team asked · quiet the same without a question of the team ·
 * old the same demo from a server without private and own answers ·
 * first nothing answered · done today's five are given · all every
 * question · seller reading only · off.
 * &yes=1 with the training switched on: who said yes, what waits.
 */
import { sampleYesFacts } from "./sample-training";

type Question = {
  id: string;
  number: number;
  day: number;
  part: string;
  intro: string | null;
  topic: string;
  text: string;
  answer: string | null;
  answered_at: string | null;
  edited: boolean;
  skipped: boolean;
};

const DAYS: readonly (readonly [string, string, string, readonly string[]])[] =
  [
    [
      "The founder’s story and the values behind a sale",
      "How the company began",
      "It’s my first day. How did you get here?",
      [
        "Why did you start this company?",
        "What gave you the idea for the first chair?",
        "What would you never do to win an order?",
        "Which early customer do you still talk about?",
      ],
    ],
    [
      "The customer’s problem and buying decision",
      "Meet the customer",
      "Now I’d like to meet the person we help.",
      [
        "Who is our best customer?",
        "What has usually gone wrong before they call us?",
        "Who else has a say before they buy?",
        "What makes a customer decide this week and not next month?",
      ],
    ],
    [
      "The right product and the evidence behind it",
      "Learn what we sell",
      "Show me what we sell that could help.",
      [
        "Which chair do you recommend first, and why?",
        "What can I promise about how long a chair lasts?",
        "Which result can I show a new customer?",
      ],
    ],
    [
      "The first enquiry, call and recommendation",
      "My first customer call",
      "A new enquiry just came in. What do you do?",
      [
        "What do you say in the first minute of a call?",
        "What must I ask before I recommend a chair?",
        "How do you end a call that went well?",
      ],
    ],
    [
      "Prices, discounts and customer concerns",
      "Explain the price",
      "They ask how much it will cost.",
      [
        "How do you explain the price of a full office?",
        "What do I say when another company is cheaper?",
        "How much discount can I give on my own?",
      ],
    ],
    [
      "Follow-up, payment and handover",
      "Follow up and ask for a decision",
      "We’ve finished the call. What next?",
      [
        "When do you call again after a quotation?",
        "How do we take the advance payment?",
        "What happens after a customer says yes?",
      ],
    ],
    [
      "Practice, feedback and working independently",
      "Let me try the call",
      "This time, you play the customer.",
      [
        "Which customer should I practise with first?",
        "How will you know that I am ready to work alone?",
      ],
    ],
  ];

const ANSWERS: Record<number, string> = {
  1: "My father had a bad back and no chair in our shop helped him. I built one for him in the garage. His doctor asked for two more.",
  2: "A tailor. He measured my father before he cut anything, so I measured him before I built anything.",
  5: "An office of ten to fifty people that is moving. They buy in one go and they decide fast.\nNot a home with one chair.",
  9: "The Classic. It fits nine people out of ten, and we have it in stock.",
  12: "I say my name, then I ask who sits longest in their office. I never start with the price.",
};

/** A brain of the real size, 171 questions in the guide's seven parts, 65
 *  answered. */
const SIZES = [22, 22, 26, 26, 29, 29, 17];
const KNOWN = [18, 17, 13, 10, 5, 0, 2];
/** The guide's own words for the questions a long talk here comes to, so its
 *  answers land where they would for a founder. */
const GUIDE: Record<number, string> = {
  47: "Which product or service sells the most, and why?",
  73: "How fast should I call a new lead?",
  97: "What is the standard price?",
  100: "Are there any extra charges the customer should know about?",
  108: "“Why does it cost so much?” How would you answer?",
  110: "What’s the biggest discount I can give without approval?",
  113: "When do I need approval for a discount?",
  129: "There’s no reply. When do I try again?",
  131: "After how many unanswered attempts do I stop?",
  136: "“Can I pay in parts?” What payment plan can I offer?",
  141: "What should I tell them about returns or the warranty?",
  142: "“When will I get it?” What delivery date can I promise?",
};
/** What follows a part's first questions; round again when it is long. */
const MORE = [
  [
    "Who was our first customer?",
    "What nearly made us stop?",
    "Which promise do we never break?",
    "What are we proudest of?",
  ],
  [
    "Who is our best customer?",
    "What do they worry about before they buy?",
    "Who else decides with them?",
    "When is someone not a fit for us?",
  ],
  [
    "What do we do that others do not?",
    "What breaks first, and what do we do then?",
    "Which chair for someone who sits all day?",
  ],
  [
    "What do I say in the first minute?",
    "What do I ask before I speak of the chair?",
    "How do I end the first call?",
  ],
  [
    "When do I say the price?",
    "What do I say when they ask for less?",
    "How do they pay?",
  ],
  [
    "When do I call again?",
    "What do I write after the call?",
    "When do I stop?",
  ],
  [
    "Show me how you start a call.",
    "Show me how you answer “too costly”.",
    "Show me how you ask for the order.",
  ],
];
const LINES = [
  "The Classic is ₹8,400. Delivery is free above five chairs.",
  "Say the price once, then stop talking. Let the customer speak first.",
  "डिलीवरी चार दिन में होती है। पुणे के बाहर सात दिन लगते हैं।",
  "आम्ही पाच वर्षांची हमी देतो. चाक आणि गॅस पंप तुटला तर आम्ही घरी येऊन बदलतो.",
  "Up to five percent on your own. More than that, call me first.",
  "We measure the person first, then we talk about the chair.",
];
function full(): Question[] {
  let number = 0;
  return DAYS.flatMap(([, part, intro, texts], at) =>
    Array.from({ length: SIZES[at] }, (_, index): Question => {
      number += 1;
      const known = index < KNOWN[at];
      return {
        id: `q${String(number).padStart(3, "0")}`,
        number,
        day: at + 1,
        part,
        intro,
        topic: part,
        text:
          GUIDE[number] ??
          texts[index] ??
          MORE[at][(index - texts.length) % MORE[at].length],
        answer: known
          ? ((number < 3 ? ANSWERS[number] : null) ??
            LINES[(index + at) % LINES.length])
          : null,
        answered_at: known
          ? new Date(Date.now() - (number + 30) * 3_600_000).toISOString()
          : null,
        edited: false,
        skipped: false,
      };
    }),
  );
}

type Own = {
  id: string;
  topic: string;
  question: string;
  answer: string;
  owner_only: boolean;
  updated_at: string;
};
let own: Own[] = [
  {
    id: "own-1",
    topic: "Price",
    question: "How much discount can I give on ten chairs?",
    answer:
      "Seven percent on ten chairs, and free delivery.\nNever say it before they ask.",
    owner_only: false,
    updated_at: "2026-12-20T10:00:00Z",
  },
  {
    id: "own-2",
    topic: "Price",
    question: "What is our lowest price for a big order?",
    answer: "₹6,900 a chair above fifty. Only I decide this.",
    owner_only: true,
    updated_at: "2026-12-21T10:00:00Z",
  },
  {
    id: "own-3",
    topic: "Product",
    question: "पट्टा तुटला तर काय करायचं?",
    answer: "फोटो मागवा. दोन दिवसांत नवीन पट्टा मोफत पाठवतो.",
    owner_only: false,
    updated_at: "2026-12-22T10:00:00Z",
  },
];
const hidden = new Set(["q003"]);

const ago = (hours: number) =>
  new Date(Date.now() - hours * 3_600_000).toISOString();
type Ask = {
  id: string;
  question: string;
  who: string[];
  times: number;
  asked_at: string;
  only_them: boolean;
  answer: string | null;
  to: "everyone" | "askers";
};
/** Asked by a made-up team; the third is about a discount. */
let asks: Ask[] = [
  {
    id: "ask-1",
    question: "Can I give EMI on ten chairs?",
    who: ["Rohan Kulkarni", "Isha Mehta", "Dev Patil"],
    times: 6,
    asked_at: ago(2),
    only_them: false,
    answer: null,
    to: "everyone",
  },
  {
    id: "ask-2",
    question: "Is the fabric washable?",
    who: ["Isha Mehta", "Rohan Kulkarni"],
    times: 4,
    asked_at: ago(26),
    only_them: false,
    answer: null,
    to: "everyone",
  },
  {
    id: "ask-3",
    question: "Kya main school ko 12% discount de sakta hoon?",
    who: ["Dev Patil"],
    times: 1,
    asked_at: ago(5),
    only_them: true,
    answer: null,
    to: "everyone",
  },
  {
    id: "ask-4",
    question: "Do we take old chairs back?",
    who: ["Rohan Kulkarni"],
    times: 2,
    asked_at: ago(70),
    only_them: false,
    answer:
      "Yes, ₹300 for each old chair, against a new one. We pick them up on the day of delivery.",
    to: "everyone",
  },
];
/** A seller sees only his own. */
let mine: {
  id: string;
  question: string;
  asked_at: string;
  answered: boolean;
  answer: string | null;
  by: string | null;
  answered_at: string | null;
  only_you: boolean;
}[] = [
  {
    id: "mine-1",
    question: "Kya main school ko 12% discount de sakta hoon?",
    asked_at: ago(9),
    answered: true,
    answer: "Haan, 12% theek hai, par sirf is school ke liye. Order aaj lena.",
    by: "Kavya Nair",
    answered_at: ago(1),
    only_you: true,
  },
  {
    id: "mine-2",
    question: "Is the fabric washable?",
    asked_at: ago(26),
    answered: false,
    answer: null,
    by: null,
    answered_at: null,
    only_you: false,
  },
];

/** What waits for the founder, or the seller's own. */
const askedNow = (edits: boolean, quiet: boolean) => {
  if (!edits) return { mine: mine.map((item) => ({ ...item })) };
  if (quiet) return { waiting: [], answered: [] };
  const shown = asks.map((item) => ({
    id: item.id,
    question: item.question,
    who: item.who,
    times: item.times,
    asked_at: item.asked_at,
    only_them: item.only_them,
    also: item.id === "ask-1" ? ["Kya das kursi par EMI de sakte hain?"] : [],
    people: item.who.length,
  }));
  return {
    waiting: shown.filter((_, at) => !asks[at].answer),
    answered: asks.flatMap((item, at) =>
      item.answer
        ? [
            {
              ...shown[at],
              answer: item.answer,
              only_them: item.to === "askers",
              by: "Kavya Nair",
              answered_at: ago(1),
            },
          ]
        : [],
    ),
  };
};

let questions: Question[] | null = null;

function begin(state: string | null): Question[] {
  let number = 0;
  const now = Date.now();
  const asked = DAYS.flatMap(([, part, intro, texts], at) =>
    texts.map((text): Question => {
      number += 1;
      const answer =
        state === "first"
          ? null
          : (ANSWERS[number] ??
            (state === "all" || (state === "done" && number < 8)
              ? "We measure first, then we talk about the price."
              : null));
      const today =
        state === "done" ? number < 6 : number === 1 || number === 2;
      return {
        id: `q${String(number).padStart(3, "0")}`,
        number,
        day: at + 1,
        part,
        intro,
        topic: part,
        text,
        answer,
        answered_at: answer
          ? new Date(
              now - (today ? number * 60_000 : 4 * 86_400_000),
            ).toISOString()
          : null,
        edited: false,
        skipped: false,
      };
    }),
  );
  return asked;
}

/** The demo's answer to one request of the brain's three routes. */
export function sampleBrain(
  path: string,
  init?: RequestInit,
  query = "",
): unknown {
  const state = new URLSearchParams(window.location.search).get("brain");
  if (state === "off") return { enabled: false };
  const big = state === "full" || state === "seller" || state === "quiet";
  questions ??= big ? full() : begin(state);
  const edits = state !== "seller";
  const old = state === "old";
  if (!big && state !== null) own = [];
  const seen = own.filter((item) => edits || !item.owner_only);
  if (path.endsWith("/talk")) {
    const { pieces } = JSON.parse(String(init?.body)) as {
      pieces: {
        text: string;
        question_id: string | null;
        question: string;
        topic: string;
        owner_only: boolean;
      }[];
    };
    for (const piece of pieces) {
      const one = questions.find((item) => item.id === piece.question_id);
      if (one) {
        one.edited = Boolean(one.answer);
        one.answer = one.answer ? `${one.answer}\n\n${piece.text}` : piece.text;
        one.answered_at = new Date().toISOString();
        if (piece.owner_only) hidden.add(one.id);
      } else
        own = [
          {
            id: `own-${own.length + 10}`,
            topic: piece.topic,
            question: piece.question,
            answer: piece.text,
            owner_only: piece.owner_only,
            updated_at: new Date().toISOString(),
          },
          ...own,
        ];
    }
  }
  if (path.includes("/asks")) {
    const [, , , , , id, verb] = path.split("/");
    const body = init?.body
      ? (JSON.parse(String(init.body)) as {
          question?: string;
          text?: string;
          to?: "everyone" | "askers";
          anyway?: boolean;
        })
      : {};
    if (!id) {
      const question = body.question ?? "";
      const there = own.find(
        (item) =>
          !item.owner_only &&
          /discount/i.test(question + item.question) &&
          /ten chairs/i.test(question) &&
          /ten chairs/i.test(item.question),
      );
      if (there && !body.anyway)
        return { known: { question: there.question, answer: there.answer } };
      const ask = {
        id: `mine-${mine.length + 10}`,
        question,
        asked_at: new Date().toISOString(),
        answered: false,
        answer: null,
        by: null,
        answered_at: null,
        only_you: false,
      };
      mine = [ask, ...mine];
      return { ask };
    }
    if (verb === "back") mine = mine.filter((item) => item.id !== id);
    if (verb === "away") asks = asks.filter((item) => item.id !== id);
    if (verb === "answer")
      asks = asks.map((item) =>
        item.id === id
          ? {
              ...item,
              question: body.question ?? item.question,
              answer: body.text ?? null,
              to: body.to ?? "everyone",
            }
          : item,
      );
  }
  if (path.endsWith("/search")) {
    const words = (
      new URLSearchParams(query)
        .get("q")
        ?.toLowerCase()
        .match(/[\p{L}\p{M}\d]+/gu) ?? []
    ).filter((word) => word.length > 3);
    const all = [
      ...seen.map((item) => ({ ...item, kind: "own" })),
      ...questions
        .filter((item) => item.answer && (edits || !hidden.has(item.id)))
        .map((item) => ({
          id: item.id,
          kind: "asked",
          topic: item.part,
          question: item.text,
          answer: item.answer,
          owner_only: hidden.has(item.id),
        })),
    ];
    const score = (item: { question: string; answer: string | null }) =>
      words.filter((word) =>
        `${item.question} ${item.answer}`.toLowerCase().includes(word),
      ).length;
    return {
      hits: all
        .filter((item) => score(item) > 0)
        .sort((a, b) => score(b) - score(a))
        .slice(0, 8),
    };
  }
  if (path.includes("/own")) {
    const body = init?.body
      ? (JSON.parse(String(init.body)) as Partial<Own>)
      : {};
    const id = path.split("/")[5];
    if (path.endsWith("/archive")) own = own.filter((item) => item.id !== id);
    else if (id)
      own = own.map((item) => (item.id === id ? { ...item, ...body } : item));
    else
      own = [
        {
          id: `own-${own.length + 10}`,
          topic: "",
          question: "",
          answer: "",
          owner_only: false,
          updated_at: new Date().toISOString(),
          ...body,
        },
        ...own,
      ];
    return own.find((item) => item.id === id) ?? own[0] ?? {};
  }
  const id = path.split("/").at(-1);
  const one = questions.find((item) => item.id === id);
  if (init?.method === "PUT" && one) {
    if (path.includes("/skips/")) one.skipped = !one.answer;
    else {
      one.edited = Boolean(one.answer);
      const body = JSON.parse(String(init.body)) as {
        text: string;
        owner_only?: boolean;
      };
      one.answer = body.text;
      if (body.owner_only) hidden.add(one.id);
      else if (body.owner_only === false) hidden.delete(one.id);
      one.answered_at = new Date().toISOString();
      one.skipped = false;
    }
  }
  const open = questions.filter((item) => !item.answer);
  const known =
    questions.length -
    open.length -
    (edits
      ? 0
      : questions.filter((item) => item.answer && hidden.has(item.id)).length);
  return {
    enabled: true,
    can_edit: state !== "seller",
    title: "Founder’s Brain",
    framing: "Imagine I joined your sales team this morning.",
    per_sitting: 5,
    days: DAYS.map(([theme], at) => ({ day: at + 1, theme })),
    questions: questions.map((item) =>
      edits || !hidden.has(item.id)
        ? { ...item }
        : { ...item, answer: null, answered_at: null },
    ),
    next: (open.find((item) => !item.skipped) ?? open[0])?.id ?? null,
    answered: known,
    total: questions.length,
    ...(old
      ? {}
      : {
          own: seen,
          asks: askedNow(edits, state === "quiet" || !big),
          owner_only: edits ? [...hidden] : [],
          counts: {
            answered: known,
            total: questions.length,
            own: seen.length,
          },
          ...(edits &&
          new URLSearchParams(window.location.search).get("yes") === "1"
            ? {
                yes: sampleYesFacts([
                  ...seen.map((item) => `own:${item.id}`),
                  ...questions
                    .filter((item) => item.answer)
                    .map((item) => item.id),
                ]),
              }
            : {}),
        }),
  };
}
