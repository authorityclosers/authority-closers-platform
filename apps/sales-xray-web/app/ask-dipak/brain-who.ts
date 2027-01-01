/** Who asked a question of the team's, in as few words as it takes. */
import type { TeamAsk } from "./founders-brain-client";

export const first = (name: string) => name.trim().split(/\s+/)[0] || name;

/** "Rohan", "Rohan and Isha", "Rohan and 2 more". */
export function whoOf(ask: TeamAsk): string {
  const [one = "A teammate", two] = ask.who.map(first);
  if (ask.people < 2) return one;
  return ask.people === 2 && two
    ? `${one} and ${two}`
    : `${one} and ${ask.people - 1} more`;
}
