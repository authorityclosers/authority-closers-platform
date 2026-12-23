/**
 * Calls without a recording, in words. The calls a seller made and the
 * answered ones that came in are one count, and the sentence says how many
 * came in: the ones made alone are the number beside Home's Tried. Pure.
 */
export type Unrecorded = Readonly<{
  /** "5 calls", or "2 incoming calls" when all of them came in. */
  calls: string;
  /** ", 2 of them incoming", or nothing to add. */
  part: string;
  one: boolean;
}>;

/** Null when every call has its recording. */
export function unrecorded(made: number, incoming: number): Unrecorded | null {
  const all = made + incoming;
  if (all <= 0) return null;
  const one = all === 1;
  const noun = one ? "call" : "calls";
  if (made <= 0) return { calls: `${all} incoming ${noun}`, part: "", one };
  return {
    calls: `${all} ${noun}`,
    part: incoming > 0 ? `, ${incoming} of them incoming` : "",
    one,
  };
}
