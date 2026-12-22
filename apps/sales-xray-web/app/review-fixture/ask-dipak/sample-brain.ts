/**
 * A made-up Founders Brain for the demo screen (?view=brain): a fictional
 * maker of office chairs with a few answers given, two of them today. The
 * server's rules in small, so an answer saved here comes back like a real one.
 * &brain=first nothing answered · done today's five are given · all every
 * question · seller reading only · off.
 */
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
export function sampleBrain(path: string, init?: RequestInit): unknown {
  const state = new URLSearchParams(window.location.search).get("brain");
  if (state === "off") return { enabled: false };
  questions ??= begin(state);
  const id = path.split("/").at(-1);
  const one = questions.find((item) => item.id === id);
  if (init?.method === "PUT" && one) {
    if (path.includes("/skips/")) one.skipped = !one.answer;
    else {
      one.edited = Boolean(one.answer);
      one.answer = (JSON.parse(String(init.body)) as { text: string }).text;
      one.answered_at = new Date().toISOString();
      one.skipped = false;
    }
  }
  const open = questions.filter((item) => !item.answer);
  return {
    enabled: true,
    can_edit: state !== "seller",
    title: "Founder’s Brain",
    framing: "Imagine I joined your sales team this morning.",
    per_sitting: 5,
    days: DAYS.map(([theme], at) => ({ day: at + 1, theme })),
    questions: questions.map((item) => ({ ...item })),
    next: (open.find((item) => !item.skipped) ?? open[0])?.id ?? null,
    answered: questions.length - open.length,
    total: questions.length,
  };
}
