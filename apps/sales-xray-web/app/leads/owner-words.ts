/**
 * Who a lead is with, in plain words (owner, 18 Oct: "0 open leads (fewest)"
 * and "Move to…" were "not that intuitive"). The lead rules store a short
 * note when they pick an owner (lead_desk/allocation.py); leads keep that
 * note, so it is reworded here when shown, old leads included.
 */

const VERB: Readonly<Record<string, string>> = {
  speaks: "speak",
  covers: "cover",
  sells: "sell",
};

function joined(parts: string[]): string {
  return parts.length < 2
    ? (parts[0] ?? "")
    : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLocaleLowerCase() + text.slice(1);
}

function upperFirst(text: string): string {
  return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}

function reword(text: string): string {
  const moved = /^Moved by (.+?)\.?$/.exec(text);
  if (moved) return `Reassigned by ${moved[1]}.`;
  // The lead rules' own reasons (lead_desk/routing.py), never their shorthand
  // (Redmi QA on production, 14 Nov 2026: "webhook: asha fictional (rule 1)").
  const routed = /^.*: (.+?) \(rule (\d+)\)\.?$/.exec(text);
  if (routed)
    return `Given to ${routed[1]
      .split(/\s+/)
      .map(upperFirst)
      .join(" ")} by lead rule ${routed[2]}.`;
  if (
    /^Rule \d+: .+ away or at their limit, given by the lead rules\.?$/i.test(
      text,
    )
  )
    return "Given out by the lead rules: the people its rule names were away or full.";
  if (/^No routing rule matched; given by the lead rules\.?$/i.test(text))
    return "Given out by the lead rules.";
  const gap =
    /^Nobody free speaks (.+?); \d+ open leads?, the fewest\.?$/i.exec(text);
  if (gap)
    return `Picked automatically: nobody free speaks ${gap[1]}, so it went to whoever had the fewest open leads.`;
  const rules = /^(.*?)(?:,\s*)?\d+ open leads?( \(fewest\))?\.?$/i.exec(text);
  if (!rules) return text;
  const clauses = rules[1]
    .split(/,\s*/)
    .map((part) => lowerFirst(part.trim()))
    .filter(Boolean);
  const relaxed = clauses.filter((part) => part.startsWith("nobody free"));
  const fits = clauses
    .filter((part) => !part.startsWith("nobody free"))
    .map((part) => part.replace(/^(\w+)/, (verb) => VERB[verb] ?? verb));
  fits.push(
    rules[2]
      ? "had the fewest open leads"
      : "were the only seller who could take it",
  );
  const sentence = `Picked automatically because they ${joined(fits)}.`;
  return relaxed.length
    ? `${sentence} ${upperFirst(joined(relaxed))}.`
    : sentence;
}

/** The lead rules' note for an owner, reworded for people; null when none.
 *  `you`: the owner is the viewer, whose name reads "You" beside it; `byYou`:
 *  the viewer moved the lead. */
export function ownerNote(
  reason: string | null | undefined,
  you = false,
  byYou = false,
): string | null {
  const text = reason?.trim();
  if (!text) return null;
  const late = /^No call in (\d+) minutes?\.\s*/i.exec(text);
  const rest = late ? text.slice(late[0].length) : text;
  const note = [
    late ? `Moved on after ${late[1]} min with no call.` : "",
    byYou && /^Moved by ./.test(rest)
      ? "Reassigned by you."
      : rest
        ? reword(rest)
        : "",
  ]
    .filter(Boolean)
    .join(" ");
  if (!note) return null;
  return you ? note.replace("because they ", "because you ") : note;
}

/**
 * How fast somebody first got in touch, or that nobody has called yet. The
 * server's first contact is a call, a message or the owner's own note, so it is
 * never called a call here; `tried`: there are calls it did not count as one.
 */
export function firstContactWords(
  minutes: number | null | undefined,
  cameIn: string,
  tried = false,
): string {
  if (minutes == null)
    return tried ? `Came in ${cameIn}` : `Not called yet · came in ${cameIn}`;
  if (minutes < 1) return "First contact within a minute of coming in";
  if (minutes < 60) return `First contact ${minutes} min after it came in`;
  const hours = Math.round(minutes / 60);
  if (hours < 48)
    return `First contact ${hours} hour${hours === 1 ? "" : "s"} after it came in`;
  return `First contact ${Math.round(hours / 24)} days after it came in`;
}

/** One quiet line of a lead's notes: a mark parts them, never a full stop too. */
export const inOneLine = (notes: readonly (string | null | undefined)[]) =>
  notes
    .filter((note): note is string => !!note)
    .map((note) => note.replace(/\.$/, ""))
    .join(" · ");
