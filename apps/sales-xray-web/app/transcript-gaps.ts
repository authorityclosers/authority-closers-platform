import type { TranscriptSegment } from "./report-contract";

/**
 * The stretches of a call its transcript has no words for (a hold, a silence,
 * or a part that could not be heard): told where they stand, so a reader never
 * takes the words around one for the whole call. Pure.
 */
export const QUIET_MS = 2 * 60_000;

export type QuietStretch = Readonly<{
  /** The segment it stands before; null: after the last words. */
  before: string | null;
  start_ms: number;
  end_ms: number;
}>;

export function quietStretches(
  segments: readonly TranscriptSegment[],
  durationMs: number,
): QuietStretch[] {
  if (!segments.length) return [];
  const found: QuietStretch[] = [];
  let heard = 0;
  for (const segment of segments) {
    if (segment.start_ms - heard >= QUIET_MS)
      found.push({
        before: segment.id,
        start_ms: heard,
        end_ms: segment.start_ms,
      });
    heard = Math.max(heard, segment.end_ms);
  }
  if (durationMs - heard >= QUIET_MS)
    found.push({ before: null, start_ms: heard, end_ms: durationMs });
  return found;
}
