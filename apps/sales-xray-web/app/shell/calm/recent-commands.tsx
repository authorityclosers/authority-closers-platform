import { AudioLines, MessagesSquare, UserRound } from "lucide-react";

import { plainPath } from "../../plain-path";
import type { Command } from "../../ui/command-bar";
import { recentAge, type Recent, type RecentKind } from "./recents";

const KINDS: Record<
  Exclude<RecentKind, "page">,
  { word: string; Icon: typeof UserRound }
> = {
  lead: { word: "Lead", Icon: UserRound },
  call: { word: "Call", Icon: AudioLines },
  chat: { word: "Chat", Icon: MessagesSquare },
};

/** As many as leave the quick actions whole in the sheet. */
const SHOWN = 3;

/** "now", "5 min ago", "3 h ago", "2 days ago", from the side list's "3h". */
function openedWords(at: number, now: number): string {
  const age = recentAge(at, now);
  if (age === "now") return "just now";
  const count = Number.parseInt(age, 10);
  if (age.endsWith("m")) return `${count} min ago`;
  if (age.endsWith("h")) return `${count} h ago`;
  return count === 1 ? "yesterday" : `${count} days ago`;
}

/** The New layout's search before a word is typed (12 Dec 2026: recents before
 *  shortcuts): the leads, calls and chats opened last, never the one on screen
 *  nor a page the menu beside it already holds. */
export function recentCommands(
  recents: readonly Recent[],
  here: string | null,
  go: (href: string) => void,
  now = Date.now(),
): Command[] {
  const path = (href: string) => plainPath(href.split(/[?#]/, 1)[0]);
  return recents
    .flatMap((recent) => {
      if (recent.kind === "page" || path(recent.href) === path(here ?? ""))
        return [];
      const { word, Icon } = KINDS[recent.kind];
      return [
        {
          id: `recent:${recent.href}`,
          group: "Recent",
          label: recent.title,
          hint: `${word}, opened ${openedWords(recent.at, now)}`,
          icon: <Icon size={17} />,
          run: () => go(recent.href),
        },
      ];
    })
    .slice(0, SHOWN);
}
