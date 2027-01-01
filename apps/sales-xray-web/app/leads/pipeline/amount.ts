/**
 * A deal's amount as it is typed. Apart from the stage sheet's parts
 * (blocks.tsx), so Home's targets read one without that sheet's code and look.
 */

const AMOUNT_MAX = 1_000_000_000_000;
const UNITS: Record<string, number> = {
  k: 1_000,
  thousand: 1_000,
  hazar: 1_000,
  hazaar: 1_000,
  हजार: 1_000,
  l: 100_000,
  lac: 100_000,
  lacs: 100_000,
  lakh: 100_000,
  lakhs: 100_000,
  लाख: 100_000,
  cr: 10_000_000,
  crore: 10_000_000,
  crores: 10_000_000,
  करोड: 10_000_000,
  कोटी: 10_000_000,
};

export const normalDigits = (text: string) =>
  text.replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - 0x0966));

// Digits in the groups they are written in: 2,50,000, 250,000 or 2 50 000.
const GROUPS = /^\d{1,3}(?:[,\s]\d{2,3})*[,\s]\d{3}(?!\d)/;

/** "2,5 lakh" is not 25 lakh, nor "50 60k" 5,060 thousand: digits set apart in
 *  no known way are two numbers or a decimal, so no amount is made of them. A
 *  comma left over in a plain number ("50,0000", one zero added) is no doubt. */
function oneNumber(text: string): boolean {
  const from = text.search(/\d/);
  const number = /^\d(?:[\d,\s]*\d)?/.exec(text.slice(from))?.[0] ?? "";
  // "2,5" is as likely 2.5: a comma never stands in so small a number.
  if (/^\d+,\d{1,2}$/.test(number) || /\d\.\d*[,\s]+\d/.test(text))
    return false;
  if (!/[,\s]/.test(number) || GROUPS.exec(number)?.[0] === number) return true;
  return !/\s/.test(number) && !/[a-z\u0900-\u097f]/.test(text.slice(from));
}

/** Rupees and paise from what is typed, by the one reader every form shares;
 *  `unit` false when no "lakh" or the like stood with the number. */
function read(text: string): { rupees: number; unit: boolean } | null {
  const written = normalDigits(text)
    .toLowerCase()
    // हज़ार and हजार, करोड़ and करोड are one word each.
    .normalize("NFD")
    .replace(/\u093c/g, "");
  const plain = written
    .replace(/[₹,\s]/g, "")
    .replace(/^(?:rs\.?|inr)/, "")
    .replace(/(?:\/-|rupees?|rs\.?)$/, "");
  const match = /^(\d+(?:\.\d+)?)([a-z\u0900-\u097f]*)$/.exec(plain);
  if (!match || !oneNumber(written)) return null;
  const unit = match[2] ? UNITS[match[2]] : 1;
  if (!unit) return null;
  return { rupees: Number(match[1]) * unit, unit: match[2] !== "" };
}

/** Whole rupees from what a seller types: "60,000", "₹1.5 L", "2 lakh",
 *  "1cr", "50,000/-", "2 लाख". Not from "2.5" alone: no deal is worth three
 *  rupees, so its lakh or thousand was left out. */
export function amountOf(text: string): number | null {
  const said = read(text);
  if (!said) return null;
  const { rupees, unit } = said;
  if (!unit && rupees < 1_000 && !Number.isInteger(rupees)) return null;
  const value = Math.round(rupees);
  return value >= 1 && value <= AMOUNT_MAX ? value : null;
}

/** The same to the paisa, for money that is paid: "1,180.50", "₹2.50". */
export function exactAmountOf(text: string): number | null {
  const said = read(text);
  const value = said ? Math.round(said.rupees * 100) / 100 : 0;
  return value > 0 && value <= AMOUNT_MAX ? value : null;
}
