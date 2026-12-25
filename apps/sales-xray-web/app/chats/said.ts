/**
 * What an answer was written for. WhatsApp lets people change a message, or take
 * it back, under the same id: an answer that stood ready for the old words is
 * none for the new ones. The server reads words the same way
 * (lead_desk/ai_replies/changed.py): capitals, spaces and punctuation change
 * nothing, a point between two digits and a per cent sign do.
 */

import type { ChatMessage } from "./chats-client";

export type Said = Pick<ChatMessage, "id" | "direction"> & {
  text?: string | null;
  deleted?: boolean;
};

const digit = (sign: string | undefined) => !!sign && /\d/.test(sign);

export const plain = (text: string | null | undefined): string =>
  (text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\p{P}/gu, (sign, at: number, whole: string) =>
      sign === "%" ||
      (sign !== "," && digit(whole[at - 1]) && digit(whole[at + 1]))
        ? sign
        : "",
    )
    .replace(/[\p{Z}\p{C}\ufe0f]/gu, "");

/** The newest message and the words of theirs that an answer reads. */
export function saidNow(messages: readonly Said[]): string | undefined {
  const newest = messages.at(-1);
  if (!newest) return undefined;
  return JSON.stringify([
    newest.id,
    ...messages
      .slice(-10)
      .filter((one) => one.direction === "in")
      .map((one) => (one.deleted ? null : plain(one.text))),
  ]);
}

/** The words of theirs that wait with this message: it, and those right before
 *  it with no answer between. */
export function askedWith(messages: readonly Said[], id: string) {
  const at = messages.findIndex((one) => one.id === id);
  const run: (string | null)[] = [];
  for (let i = at; i >= 0 && messages[i].direction === "in"; i -= 1)
    run.push(messages[i].deleted ? null : plain(messages[i].text));
  return JSON.stringify(run);
}
