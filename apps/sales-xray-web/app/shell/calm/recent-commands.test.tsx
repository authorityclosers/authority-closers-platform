import { expect, it, vi } from "vitest";

import { recentCommands } from "./recent-commands";

it("offers the leads, calls and chats opened last, without the one on screen", () => {
  const now = Date.parse("2026-12-23T12:00:00Z");
  const ago = (minutes: number) => now - minutes * 60_000;
  const go = vi.fn();
  const list = recentCommands(
    [
      { href: "/leads/a?from=list", title: "Asha", kind: "lead", at: ago(0) },
      { href: "/leads/b", title: "Bhavin", kind: "lead", at: ago(5) },
      { href: "/leads?tab=board", title: "Board", kind: "page", at: ago(9) },
      { href: "/analysis/c", title: "Call one", kind: "call", at: ago(1440) },
      { href: "/chats/d", title: "Divya", kind: "chat", at: ago(4320) },
      { href: "/leads/e", title: "Esha", kind: "lead", at: ago(4320) },
    ],
    "/leads/a",
    go,
    now,
  );
  expect(list.map(({ label, hint }) => [label, hint])).toEqual([
    ["Bhavin", "Lead, opened 5 min ago"],
    ["Call one", "Call, opened yesterday"],
    ["Divya", "Chat, opened 3 days ago"],
  ]);
  list[0].run();
  expect(go).toHaveBeenCalledWith("/leads/b");
});
