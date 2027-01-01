/**
 * Made-up chats for the demo of Ask Dipak: a list with today's and older ones,
 * and a reply to any question sent: with &founder=1 (and always from Founders
 * Brain's "Try it") the founder's own answer with Dipak's tip, else a sample
 * of guidance. &chat=none shows a person's first visit; &card=quiz (or any
 * other card) answers every question with that card. &talk=1 opens a practice
 * talk with a made-up buyer, long enough for a score. &asks=1 is a seller's
 * chat with the founder's answer to his question, and one he can still ask.
 */
import { sampleBrain } from "./sample-brain";
import { sampleCards } from "./sample-cards";

type Turn = Record<string, unknown> & {
  id: string;
  role: string;
  text: string;
};
type Thread = {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  messages: Turn[];
};

const ago = (hours: number) =>
  new Date(Date.now() - hours * 3_600_000).toISOString();

const LIST: readonly (readonly [string, number])[] = [
  ["The buyer says another vendor is cheaper", 1],
  ["How do I ask for the decision?", 5],
  ["A lead went quiet after the quotation", 27],
  ["What do I say in the first minute?", 52],
  ["He wants to ask his partner first", 190],
];

let threads: Thread[] | null = null;

const TALK: readonly (readonly [string, string])[] = [
  [
    "Practise with me. Be a buyer who likes it but finds the price too high. You start.",
    "This is too costly for us.",
  ],
  ["Compared with what?", "Another company quoted half of it."],
  ["What did they include for that?", "Only the setup, I think."],
  ["Who trains your people after that?", "Hmm. We would do it ourselves."],
  ["Shall I show you what that takes in a week?", "Fine, but keep it short."],
];

function talk(): Thread {
  return {
    id: "00000000-0000-4000-9000-0000000000f1",
    title: "Practice with a buyer",
    created_at: ago(0.2),
    updated_at: ago(0.1),
    messages: TALK.flatMap(([mine, theirs], at) => [
      { id: `m${at}`, role: "user", text: mine },
      {
        id: `t${at}`,
        role: "assistant",
        source: "ai",
        practice: true,
        label: "Practice buyer",
        text: theirs,
        language: "en",
      },
    ]),
  };
}

const wantsAsks = () =>
  new URLSearchParams(window.location.search).get("asks") === "1";

/** A chat where the founder answered one question and may get another. */
function asked(): Thread {
  const turn = (id: string, text: string, more: object = {}): Turn => ({
    id,
    role: "assistant",
    source: "ai",
    label: "Dipak (AI) · Sample guidance",
    language: "en",
    text,
    ...more,
  });
  return {
    id: "00000000-0000-4000-9000-000000000009",
    title: "Can I give EMI on ten chairs?",
    created_at: ago(3),
    updated_at: ago(0.1),
    messages: [
      { id: "q1", role: "user", text: "Can I give EMI on ten chairs?" },
      turn("r1", "Say you will check, and by when. Do not promise it yet.", {
        founder_asked: {
          id: "made-up-1",
          question: "Can I give EMI on ten chairs?",
          asked_at: ago(3),
          answered: true,
          answer: "Yes, three months without extra cost, from ten chairs on.",
          by: "Kavya Nair",
          answered_at: ago(0.1),
          only_you: false,
        },
      }),
      { id: "q2", role: "user", text: "Can they visit the workshop?" },
      turn("r2", "Offer a day and a time, and say who will meet them.", {
        ask_founder: true,
        suggestions: [{ id: "PB04", text: "What if it really is the budget?" }],
      }),
    ],
  };
}

function begin(): Thread[] {
  const practice =
    new URLSearchParams(window.location.search).get("talk") === "1";
  const list: Thread[] = LIST.map(([title, hours], at) => ({
    id: `00000000-0000-4000-9000-00000000000${at}`,
    title,
    created_at: ago(hours),
    updated_at: ago(hours),
    messages: [
      { id: `u${at}`, role: "user", text: title },
      {
        id: `a${at}`,
        role: "assistant",
        source: "ai",
        label: "Dipak (AI) · Sample guidance",
        text: "Ask what they compare it with before you answer.\n\nThen say one thing only you do.",
        language: "en",
        suggestions: [{ id: "PB04", text: "What if it really is the budget?" }],
      },
    ],
  }));
  return [
    ...(practice ? [talk()] : []),
    ...(wantsAsks() ? [asked()] : []),
    ...list,
  ];
}

let made = 0;
const uid = () => `00000000-0000-4000-a000-${String(++made).padStart(12, "0")}`;

/** The founder's stored answer with that very question, if there is one. */
function founderSays(question: string) {
  const brain = sampleBrain("") as {
    questions?: { id: string; text: string; answer: string | null }[];
  };
  const answered = brain.questions?.filter((item) => item.answer) ?? [];
  return (
    answered.find((item) => item.text === question) ??
    (new URLSearchParams(window.location.search).get("founder") === "1"
      ? answered[2]
      : undefined)
  );
}

export async function sampleChats(
  path: string,
  init?: RequestInit,
): Promise<unknown> {
  threads ??= begin();
  if (path === "" || path === "/saved")
    return {
      conversations:
        path === ""
          ? [...threads].map((item) => ({ ...item, messages: undefined }))
          : [],
    };
  const id = path.split("/")[1];
  const thread = threads.find((item) => item.id === id);
  if (init?.method !== "POST") return thread ?? null;
  const sent = JSON.parse(String(init.body)) as {
    text: string;
    request_id: string;
    more?: boolean;
  };
  const open: Thread = thread ?? {
    id,
    title: sent.text,
    created_at: ago(0),
    updated_at: ago(0),
    messages: [],
  };
  if (!thread) threads = [open, ...threads];
  await new Promise((done) => setTimeout(done, 700));
  const founder = sent.more ? undefined : founderSays(sent.text);
  open.messages = [
    ...open.messages,
    { id: uid(), role: "user", text: sent.text, request_id: sent.request_id },
    ...(founder
      ? [
          {
            id: uid(),
            role: "assistant",
            source: "founder",
            language: "en",
            text: founder.answer!,
            founder_question: founder.text,
            founder_question_id: founder.id,
          },
          {
            id: uid(),
            role: "assistant",
            source: "approved",
            tip: true,
            language: "en",
            lesson_id: "PB03",
            text: "Ask what they compare it with before you answer. Then say one thing only you do.",
            suggestions: [
              { id: "PB04", text: "What if it really is the budget?" },
              { id: "DM02", text: "He wants to ask his partner. What now?" },
            ],
          },
        ]
      : [
          {
            id: uid(),
            role: "assistant",
            source: "ai",
            label: "Dipak (AI) · Sample guidance",
            language: "en",
            text:
              sampleCards[
                new URLSearchParams(window.location.search).get("card") ?? ""
              ] ??
              "Slow down and ask one question first.\n\nThen repeat their words back before you answer.",
            suggestions: [
              { id: "PB04", text: "What if it really is the budget?" },
            ],
          },
        ]),
  ];
  open.updated_at = ago(0);
  return open;
}
