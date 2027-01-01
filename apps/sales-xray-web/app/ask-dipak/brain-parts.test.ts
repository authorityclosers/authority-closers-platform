/** What the brain shows of an answer is cut from the founder's own words. */
import { expect, it } from "vitest";

import {
  answeredToday,
  linesOf,
  litOf,
  newAnswers,
  questionsFor,
  type BrainPart,
  type OpenBrain,
} from "./brain-parts";

const brain = (
  questions: { id: string; text: string; at?: string; answer?: string }[],
) =>
  ({
    enabled: true,
    can_edit: true,
    title: "",
    framing: "",
    per_sitting: 5,
    days: [{ day: 1, theme: "The founder’s story" }],
    questions: questions.map((item, index) => ({
      id: item.id,
      number: index + 1,
      day: 1,
      part: "Part",
      intro: null,
      topic: "Topic",
      text: item.text,
      answer: item.answer ?? null,
      answered_at: item.at ?? null,
      skipped: false,
    })),
    next: null,
    answered: 0,
    total: questions.length,
  }) as unknown as OpenBrain;

it("cuts an answer at the ends of its sentences and changes no word", () => {
  const answer =
    "My father had a bad back. I built him a chair! हम पहले नापते हैं। फिर दाम बताते हैं।";
  const lines = linesOf(answer);
  expect(lines).toEqual([
    "My father had a bad back.",
    "I built him a chair!",
    "हम पहले नापते हैं।",
    "फिर दाम बताते हैं।",
  ]);
  for (const line of lines) expect(answer).toContain(line);
});

it("shows at most four lines, and a short answer as it is", () => {
  expect(linesOf("One. Two. Three. Four. Five. Six.").length).toBeLessThan(5);
  expect(linesOf("Since 2019")).toEqual(["Since 2019"]);
});

it("offers the questions a thought shares words with, the closest first", () => {
  const asked = brain([
    { id: "a", text: "How much discount can I give on my own?" },
    { id: "b", text: "Who is our best customer?" },
    { id: "c", text: "How do we take the advance payment?" },
  ]);
  expect(
    questionsFor("Never give a discount above ten percent", asked).map(
      (item) => item.id,
    ),
  ).toEqual(["a"]);
  expect(questionsFor("zzz", asked)).toEqual([]);
  // The rare word decides, not the one every question has.
  const more = brain([
    { id: "a", text: "Who is our best customer?" },
    { id: "b", text: "What does a customer ask first?" },
    { id: "c", text: "What do customers pay in advance?" },
    { id: "d", text: "How much discount can I give?" },
  ]);
  expect(
    questionsFor("A customer who asks for a discount buys less", more)[0].id,
  ).toBe("d");
});

it("counts today's answers by this device's day, and what came since a visit", () => {
  const now = new Date(2026, 11, 22, 19, 0);
  const asked = brain([
    {
      id: "a",
      text: "A?",
      answer: "Yes",
      at: new Date(2026, 11, 22, 0, 5).toISOString(),
    },
    {
      id: "b",
      text: "B?",
      answer: "Yes",
      at: new Date(2026, 11, 21, 23, 55).toISOString(),
    },
    { id: "c", text: "C?" },
  ]);
  expect(answeredToday(asked, now)).toBe(1);
  expect(
    newAnswers(asked, new Date(2026, 11, 22).getTime()).map((item) => item.id),
  ).toEqual(["a"]);
});

it("lights a part as full as its line in the list says", () => {
  const part = (answered: number, of: number, own: number) =>
    ({
      answered,
      questions: Array.from({ length: of }),
      own: Array.from({ length: own }),
    }) as unknown as BrainPart;
  const [none, some, own, all] = litOf([
    part(0, 3, 0),
    part(1, 4, 1),
    part(0, 3, 3),
    part(3, 3, 2),
  ]);
  expect([none, some, all]).toEqual([0, 0.25, 1]);
  // Their own answers let it glow; the three questions still wait.
  expect(own).toBeGreaterThan(0);
  expect(own).toBeLessThan(0.1);
});
