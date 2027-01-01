/** How a payment link stands, in one short line. */

import { rupees } from "../money/money-words";
import type { PayLink } from "./products-client";

const DAY = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  timeZone: "Asia/Kolkata",
});
/** A day never breaks between its number and its month. */
const day = (at: string | null) =>
  at ? DAY.format(new Date(at)).replaceAll(" ", "\u00a0") : null;

export function linkWords(link: PayLink): string {
  const said = (() => {
    switch (link.state) {
      case "paid":
        return link.back
          ? `${rupees(link.paid - link.back)} paid, ${rupees(link.back)} given back`
          : `${rupees(link.paid)} paid`;
      case "part":
        return `${rupees(link.paid)} of ${rupees(link.amount)} paid`;
      case "back":
        return `${rupees(link.back)} given back`;
      case "ended":
        return `${rupees(link.amount)}, link ended`;
      default:
        return `${rupees(link.amount)} asked, not paid yet`;
    }
  })();
  const far = (link.other ?? []).map(
    (one) => `${one.amount} ${one.back ? "given back" : "paid, not counted"}`,
  );
  return [link.test ? `Test: ${said}` : said, ...far].join(", ");
}

/** When and by whom, under it. */
export function linkAbout(link: PayLink): string {
  const at =
    link.state === "paid" || link.state === "part" || link.state === "back"
      ? day(link.paid_at)
      : day(link.made_at);
  const until =
    link.state === "open" && link.ends_at
      ? `works until\u00a0${day(link.ends_at)}`
      : null;
  // Commas: a sign between the parts would begin the next line.
  return [link.words || null, at, link.by_name, until]
    .filter(Boolean)
    .join(", ");
}
