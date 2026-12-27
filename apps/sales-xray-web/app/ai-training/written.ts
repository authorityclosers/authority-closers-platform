import { tryStatus, type AiDraft } from "../leads/ai-replies-client";

const EVERY = 2_000;
const LONGEST = 60_000;

/** The answer once it is written; "late" when that takes too long. */
export async function written<Draft extends AiDraft>(
  found: Draft,
  gone: () => boolean,
  /** The first look; a rule may have settled it at once. */
  wait = EVERY,
): Promise<Draft | "late"> {
  const until = Date.now() + LONGEST;
  while (found.status === "queued" && found.replyId && !gone()) {
    if (Date.now() > until) return "late";
    await new Promise((resolve) => setTimeout(resolve, wait));
    wait = EVERY;
    if (!gone()) found = (await tryStatus(found.replyId)) as Draft;
  }
  return found;
}
