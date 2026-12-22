const WHOLE = new Intl.NumberFormat("en-IN");

/** Cut, not rounded up: 99,960 reads "99.9K", never "100K". */
const cut = (value: number, unit: number) =>
  WHOLE.format(Math.floor((value / unit) * 10) / 10);

/** A count that keeps its place: whole to 9,999, then "45K", "1.3 L", "2 Cr". */
export function shortCount(value: number): string {
  if (value < 10_000) return WHOLE.format(value);
  if (value < 100_000) return `${cut(value, 1000)}K`;
  if (value < 10_000_000) return `${cut(value, 100_000)} L`;
  return `${cut(value, 10_000_000)} Cr`;
}
