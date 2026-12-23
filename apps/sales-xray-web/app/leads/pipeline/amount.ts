/**
 * A deal's amount as it is typed. Apart from the stage sheet's parts
 * (blocks.tsx), so Home's targets read one without that sheet's code and look.
 */

const AMOUNT_MAX = 1_000_000_000_000;
const UNITS: Record<string, number> = {
  k: 1_000,
  l: 100_000,
  lac: 100_000,
  lakh: 100_000,
  lakhs: 100_000,
  cr: 10_000_000,
  crore: 10_000_000,
  crores: 10_000_000,
};

/** Whole rupees from what a seller types: "60,000", "₹1.5 L", "2 lakh", "1cr". */
export function amountOf(text: string): number | null {
  const plain = text
    .toLowerCase()
    .replace(/[₹,\s]/g, "")
    .replace(/^rs\.?/, "");
  const match = /^(\d+(?:\.\d+)?)([a-z]*)$/.exec(plain);
  if (!match) return null;
  const unit = match[2] ? UNITS[match[2]] : 1;
  if (!unit) return null;
  const value = Math.round(Number(match[1]) * unit);
  return value >= 1 && value <= AMOUNT_MAX ? value : null;
}
