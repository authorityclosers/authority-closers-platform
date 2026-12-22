/** A face's letters and tone: the same for one name on every screen. */

/** "Priya" for Priya Deshmukh: the first word of a name. */
export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || name;
}

/** "AS" for Ashwini Salunkhe, and for Ashwini Salunkhe 4732: a number after a
 *  name is no letter of it. Null when no lead names the call. */
export function initials(name: string | null): string | null {
  const all = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!all.length) return null;
  const named = all.filter((word) => /^\p{L}/u.test(word));
  const words = named.length ? named : all;
  const letters =
    words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return letters
    .map((word) => Array.from(word)[0] ?? "")
    .join("")
    .toLocaleUpperCase();
}

const AVATAR_TONES = ["good", "info", "action", "calls", "problem"] as const;

export function avatarTone(name: string): string {
  let sum = 0;
  for (const char of name) sum = (sum + (char.codePointAt(0) ?? 0)) % 9973;
  return AVATAR_TONES[sum % AVATAR_TONES.length];
}
