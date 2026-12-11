import { findApps, normal, type Findable } from "./nav-catalog";

function withinOneEdit(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 1) return false;
  const first = [...a].findIndex((letter, index) => letter !== b[index]);
  if (first < 0) return true;
  const rest = a.slice(first + 1);
  return (
    rest === b.slice(first + 1) ||
    (a.length === b.length + 1 && rest === b.slice(first)) ||
    (a.length + 1 === b.length && a.slice(first) === b.slice(first + 1)) ||
    (a[first] === b[first + 1] &&
      a[first + 1] === b[first] &&
      a.slice(first + 2) === b.slice(first + 2))
  );
}

export function findWithTypos<T extends Findable>(
  items: readonly T[],
  query: string,
): T[] {
  const ranked = findApps(items, query);
  const terms = normal(query).split(" ").filter(Boolean);
  if (ranked.length || !terms.some((term) => term.length >= 3)) return ranked;
  return items.filter((item) => {
    const words = normal([item.label, ...(item.words ?? [])].join(" ")).split(
      " ",
    );
    return terms.every((term) =>
      words.some(
        (word) =>
          word.startsWith(term) ||
          (term.length >= 3 &&
            [term.length - 1, term.length, term.length + 1].some((length) =>
              withinOneEdit(term, word.slice(0, length)),
            )),
      ),
    );
  });
}
