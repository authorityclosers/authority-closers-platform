const STEPS = [
  [10_000_000, "Cr"],
  [100_000, "L"],
  [1000, "K"],
] as const;

/**
 * A number short enough for a phone: 999, 1.2K, 1.2L, 3.4Cr. The letters are
 * ours: older phone browsers write a thousand the Indian way as "1T", which
 * people read as a different unit, and newer ones as "1K".
 */
export function shortNumber(value: number, digits = 1, gap = ""): string {
  const plain = new Intl.NumberFormat("en-IN", {
    maximumFractionDigits: digits,
  });
  const at = STEPS.findIndex(([from]) => Math.abs(value) >= from);
  if (at < 0) return plain.format(value);
  const [from, letters] = STEPS[at];
  const short = Number((value / from).toFixed(digits));
  const next = STEPS[at - 1];
  // 99,980 rounds to a hundred thousand: say 1L, not 100K.
  if (next && Math.abs(short) * from >= next[0])
    return `${short < 0 ? "-" : ""}1${gap}${next[1]}`;
  return `${plain.format(short)}${gap}${letters}`;
}
