export type CaptureCoverage = {
  periods: {
    days: number;
    answered: number;
    found: number;
    rate: number | null;
  }[];
  truncated: boolean;
  notes: {
    unmatched_calls: number;
    dials_without_outcome: number;
    no_sync_24h: boolean;
  };
};
const record = (raw: unknown): raw is Record<string, unknown> =>
  typeof raw === "object" && raw !== null;
const count = (raw: unknown): raw is number =>
  typeof raw === "number" && Number.isInteger(raw) && raw >= 0;
export function parseCaptureCoverage(raw: unknown): CaptureCoverage | null {
  if (
    !record(raw) ||
    !Array.isArray(raw.periods) ||
    raw.periods.length !== 3 ||
    typeof raw.truncated !== "boolean" ||
    !record(raw.notes)
  )
    return null;
  if (
    !count(raw.notes.unmatched_calls) ||
    !count(raw.notes.dials_without_outcome) ||
    typeof raw.notes.no_sync_24h !== "boolean"
  )
    return null;
  if (
    !raw.periods.every(
      (p: unknown, i: number) =>
        record(p) &&
        p.days === [7, 30, 90][i] &&
        count(p.answered) &&
        count(p.found) &&
        p.found <= p.answered &&
        (p.answered === 0
          ? p.rate === null
          : typeof p.rate === "number" &&
            Number.isFinite(p.rate) &&
            p.rate >= 0 &&
            p.rate <= 100),
    )
  )
    return null;
  return raw as CaptureCoverage;
}
