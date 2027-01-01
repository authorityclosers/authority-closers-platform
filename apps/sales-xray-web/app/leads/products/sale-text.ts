/** What a lead wants, was offered or paid, as one line of its history. */

import { rupees } from "../money/money-words";

/** Lines about payments: the iPhone app shows none (event-text.ts). */
const PAYMENTS = new Set(["link", "link_off", "paid", "back", "other"]);
export const isPayment = (did: string) => PAYMENTS.has(did);

export function saleText(
  who: string,
  {
    did,
    words,
    amount,
  }: { did: string; words: string | null; amount: number | null },
  stage?: string | null,
): { title: string; detail?: string } {
  const sum = amount === null ? null : rupees(amount);
  const about = [words, sum].filter(Boolean).join(", ") || undefined;
  switch (did) {
    case "wants_none":
      return { title: `${who} took off what they want` };
    case "offered":
      return { title: `${who} sent an offer`, detail: about };
    case "link":
      return {
        title: `${who} asked them to pay ${sum ?? "online"}`,
        detail: words ?? undefined,
      };
    case "link_off":
      return {
        title: `${who} ended a payment link${sum ? ` for ${sum}` : ""}`,
        detail: words ?? undefined,
      };
    case "paid":
      return {
        title: `They paid ${sum ?? "online"}`,
        detail: [words, stage].filter(Boolean).join(", ") || undefined,
      };
    case "other":
      return {
        title: "They paid in another currency",
        detail: [words, "Not counted"].filter(Boolean).join(". "),
      };
    case "back":
      return {
        title: `${sum ?? "Money"} was given back`,
        detail: [words, stage].filter(Boolean).join(", ") || undefined,
      };
    default:
      return { title: `${who} put in what they want`, detail: about };
  }
}
