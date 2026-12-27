/** Made-up facts and answers for "What the AI knows": it answers as the
 *  server does, and a change stands until the page is loaded again. */
import type { Knows, LeadMemory } from "../../ai-memory/client";

const ago = (hours: number) =>
  new Date(Date.now() - hours * 3_600_000).toISOString();
const fact = (
  id: string,
  label: string,
  value: string,
  words: string,
  hours: number,
  more: Partial<LeadMemory["facts"][number]> = {},
): LeadMemory["facts"][number] => ({
  id,
  label,
  value,
  words,
  channel: "whatsapp",
  at: ago(hours),
  due: null,
  by: null,
  before: null,
  ...more,
});

let memory: LeadMemory = {
  on: true,
  facts: [
    fact(
      "f1",
      "Wants",
      "2bhk school ke paas",
      "2bhk school ke paas chahiye",
      3,
    ),
    fact("f2", "Budget", "65 lakh", "65 lakh tak jaa sakte hain", 3, {
      before: "50 lakh",
    }),
    fact("f5", "Who decides", "Husband too", "", 50, { by: "Priya Example" }),
    fact("f3", "Doubt", "loan milega kya", "loan milega kya pata nahi", 27),
    fact(
      "f4",
      "We promised",
      "floor plan Monday tak",
      "floor plan Monday tak bhej dungi",
      27,
    ),
  ],
  writes: "Hinglish, short messages",
  sent: [
    { name: "Price list", at: ago(27) },
    { name: "Brochure", at: ago(50) },
  ],
  calls: [
    { label: "Main reason", value: "Wants to move before June", at: ago(70) },
  ],
};
let knows: Knows = {
  chats: true,
  brain: true,
  calls: false,
  hasBrain: true,
  hasCalls: false,
  canChange: true,
  answers: [
    {
      id: "q023",
      question: "Who is it for?",
      words:
        "Families buying their first home. We stay with them till the keys are in their hand. If a flat is wrong for you, I will tell you so myself, even when it is the last one on the floor. A family that trusts us sends the next family.",
      told: true,
      fits: true,
    },
    {
      id: "q058",
      question: "How soon do customers see a result?",
      words: "Most families shortlist in two visits. We never rush anyone.",
      told: false,
      fits: true,
    },
    {
      id: "q101",
      question: "What do you say about price?",
      words: "",
      told: false,
      fits: false,
    },
    {
      id: "q012",
      question: "What was the hardest year?",
      words: "The second one. We had one site and no office, only a phone.",
      told: false,
      fits: false,
    },
  ],
};

/** `path` without /v1/lead-desk; null when it is somebody else's. */
export function aiMemoryAnswer(
  method: string,
  path: string,
  body: Record<string, unknown>,
): unknown {
  if (path.startsWith("/ai-replies/knows")) {
    const answer = path.split("/answers/")[1];
    if (method === "PUT")
      knows = answer
        ? {
            ...knows,
            answers: knows.answers.map((one) =>
              one.id === answer ? { ...one, told: body.told === true } : one,
            ),
          }
        : { ...knows, [String(body.source)]: body.on === true };
    return knows;
  }
  const line = /^\/leads\/[^/]+\/ai-memory(?:\/([^/]+)(\/forget)?)?$/.exec(
    path,
  );
  if (!line) return null;
  const [, id, forget] = line;
  if (id)
    memory = {
      ...memory,
      facts: forget
        ? memory.facts.filter((one) => one.id !== id)
        : memory.facts.map((one) =>
            one.id === id
              ? {
                  ...one,
                  value: String(body.value),
                  words: "",
                  by: "Priya Example",
                  before: null,
                  at: new Date().toISOString(),
                }
              : one,
          ),
    };
  return memory;
}
