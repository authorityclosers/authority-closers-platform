import { useRef, type CSSProperties } from "react";

import { TestMark } from "../welcome/start/test-mark";
import { useSlide } from "./use-slide";

/** Endings of a company's name that name nothing by themselves. */
const FORM = /^(?:llp|llc|ltd|limited|pvt|private|inc|co)\.?$/i;
/** The letters the small upper line holds at a size one can still read, on a
 *  360 px phone, and those the large lower line holds while it stays large. */
const UPPER = 18;
const LOWER = 13;

/**
 * A company's name on the two lines of a phone's bar: its last word, large,
 * under the others (owner's chosen Home, 14 Nov 2026). "LLP" or "Pvt Ltd" is
 * no word to write large, so it keeps the word before it. A name whose upper
 * line would shrink past reading (23 Dec 2026) shares its words out instead,
 * so both lines stay about one length.
 */
export function companyLines(name: string): [string | null, string] {
  const words = name.trim().split(/\s+/);
  const upper = (at: number) => words.slice(0, at).join(" ");
  const lower = (at: number) => words.slice(at).join(" ");
  const longer = (at: number) => Math.max(upper(at).length, lower(at).length);
  let at = words.length - 1;
  while (at > 0 && FORM.test(words[at]) && lower(at - 1).length <= LOWER)
    at -= 1;
  while (at > 1 && upper(at).length > UPPER && longer(at - 1) < longer(at))
    at -= 1;
  return [at ? upper(at) : null, lower(at)];
}

/** Each line's length sizes it to the room beside the buttons. */
const letters = (words: string) =>
  ({ "--sx-home-chars": Math.max(1, words.length) }) as CSSProperties;

const widestLine = (box: HTMLElement) =>
  Math.max(0, ...Array.from(box.children, (line) => line.scrollWidth));

/** The company's name in a phone's bar. A line that is still too long at its
 *  smallest size slides, and both lines go together. */
export function CompanyName({
  name,
  test = false,
}: {
  name: string;
  /** Made to try things out: said before the name, on the small line. */
  test?: boolean;
}) {
  const room = useRef<HTMLSpanElement>(null);
  const [upper, lower] = companyLines(name);
  useSlide(room, room, name, widestLine);
  return (
    <span ref={room}>
      {upper || test ? (
        <small style={letters(`${upper ?? ""}${test ? "       " : ""}`)}>
          {/* Before the name: after this line it would stand in its middle. */}
          {test ? <TestMark /> : null}
          {upper}
        </small>
      ) : null}
      <b style={letters(lower)}>{lower}</b>
    </span>
  );
}
