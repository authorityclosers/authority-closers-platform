/** What a number's messages cost in a month, in words (whatsapp/budget.py). The
 *  sums are our estimate: what is spent rounds up, what is left rounds down. */

export type WaMonthlyLimit = {
  /** Whole rupees a month; null: no limit. */
  rupees: number | null;
  used: number;
  /** Most of it is used. */
  near: boolean;
  /** Nothing more fits. */
  full: boolean;
  revision: number;
};
/** What a send to many leads would cost. */
export type WaCost = {
  rupees: number;
  /** Left under the month's limit; null: no limit. */
  left: number | null;
  fits: boolean;
};

const written = (whole: number) => `₹${whole.toLocaleString("en-IN")}`;
export const spent = (rupees: number) => written(Math.ceil(rupees));
const remaining = (rupees: number) => written(Math.floor(rupees));

/** "₹4 of ₹500 used", for the row and the screen. */
export function limitWords({ rupees, used }: WaMonthlyLimit): string {
  if (rupees === null)
    return used ? `No limit, ${spent(used)} used this month` : "No limit";
  return used
    ? `${spent(used)} of ${written(rupees)} used`
    : `${written(rupees)} a month, none used yet`;
}

/** What managers read once most of the month's limit is used; null before. */
export function nearWords(limit: WaMonthlyLimit): string | null {
  if (limit.rupees === null) return null;
  if (limit.full)
    return "This month’s limit is reached. Nothing more goes out until you raise it or a new month starts.";
  return limit.near
    ? `${spent(limit.used)} of this month’s ${written(limit.rupees)} is used. At the limit, messages stop.`
    : null;
}

/** What a send to many leads costs, said before it starts. */
export function costWords(cost: WaCost): string {
  const about = `Costs about ${spent(cost.rupees)}`;
  if (cost.left === null) return `${about}.`;
  if (cost.fits) return `${about}. ${remaining(cost.left)} is left this month.`;
  return cost.left < 1
    ? `${about}, and this month’s WhatsApp limit is reached. Raise the limit first.`
    : `${about}, but only ${remaining(cost.left)} is left this month. Choose fewer leads or raise the limit.`;
}

/** Whole rupees from what a person typed; null when it is no amount we take. */
export function typedRupees(text: string): number | null {
  const plain = text.replace(/[₹,\s]/g, "");
  if (!/^[0-9]{1,7}$/.test(plain)) return null;
  const amount = Number(plain);
  return amount >= 1 && amount <= 1_000_000 ? amount : null;
}
