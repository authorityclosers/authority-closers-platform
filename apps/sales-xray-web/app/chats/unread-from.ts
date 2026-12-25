import { asks } from "./ai-words";
import type { ChatDetail, ChatThread } from "./chats-client";

export type UnreadFrom = { id: string; count: number };

/** The first message that came since the last opening: the list counted
 *  `unread`, and what came after its own newest one is new too. None when all
 *  were read. */
export function unreadFrom(
  chat: Pick<ChatDetail, "messages">,
  unread: number,
  list: Partial<Pick<ChatThread, "lastId" | "lastAt">>,
): UnreadFrom | null {
  const known = chat.messages.findIndex(
    (message) => message.id === list.lastId,
  );
  const since = Date.parse(list.lastAt ?? "");
  const later = chat.messages.filter((message, at) =>
    known >= 0 ? at > known : Date.parse(message.at) > since,
  );
  // Answered from another device meanwhile: read there, up to that answer.
  const answered = later.findLastIndex(
    (message) => message.direction === "out" && !message.auto,
  );
  const count =
    (answered < 0 ? unread : 0) + later.slice(answered + 1).filter(asks).length;
  const theirs = chat.messages.filter(asks);
  const from = theirs[theirs.length - Math.min(count, theirs.length)];
  return count && from ? { id: from.id, count } : null;
}
