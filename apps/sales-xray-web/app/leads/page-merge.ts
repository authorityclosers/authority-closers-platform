/**
 * A list's next page added to the rows already shown, each lead once (owner's
 * bug report, 31 Oct 2026: leads repeated after the first page). The server's
 * order now ends on the lead's id, so pages no longer overlap; a lead that
 * moves between two reads still shows once.
 */
export function withoutRepeats<Row extends { lead_id: string }>(
  rows: readonly Row[],
  next: readonly Row[],
): Row[] {
  const seen = new Set(rows.map((row) => row.lead_id));
  const added = next.filter((row) => {
    if (seen.has(row.lead_id)) return false;
    seen.add(row.lead_id);
    return true;
  });
  return [...rows, ...added];
}

/** The rows on screen, [from, to): counted from where the list stands and how
 *  tall it is. Only the top when it can't be measured. */
export function rowsOnScreen(
  list: { top: number; height: number } | null | undefined,
  count: number,
  screen: number,
): { from: number; to: number } {
  if (!list || list.height <= 0 || count <= 0) return { from: 0, to: 1 };
  const row = list.height / count;
  const from = Math.max(0, Math.floor(-list.top / row));
  const to = Math.ceil((screen - list.top) / row);
  return {
    from: Math.min(from, count - 1),
    to: Math.min(count, Math.max(to, from + 1)),
  };
}

/** The later pages (by number, the first is 0) those rows are on. */
export function pagesOnScreen(
  shown: { from: number; to: number },
  size: number,
): number[] {
  if (size <= 0) return [];
  const pages: number[] = [];
  for (
    let page = Math.floor(shown.from / size);
    page <= Math.floor((shown.to - 1) / size);
    page += 1
  )
    if (page > 0) pages.push(page);
  return pages;
}

/**
 * A quiet refresh of a list scrolled past its first page: the first page and
 * the pages on screen were read again, the rest stay as they were read. A
 * lead read again shows its new self wherever it was; one gone from a page
 * read again leaves the list, unless new arrivals above only pushed it past
 * that page's end.
 */
export function refreshedRows<Row extends { lead_id: string }>(
  before: readonly Row[],
  size: number,
  fresh: ReadonlyMap<number, readonly Row[]>,
): Row[] {
  const now = new Map<string, Row>();
  for (const rows of fresh.values())
    for (const row of rows) now.set(row.lead_id, row);
  const known = new Set(before.map((row) => row.lead_id));
  const arrived = (fresh.get(0) ?? []).filter(
    (row) => !known.has(row.lead_id),
  ).length;
  let rows: Row[] = [];
  const last = Math.max(
    Math.ceil(before.length / size),
    ...[...fresh.keys()].map((page) => page + 1),
  );
  for (let page = 0; page < last; page += 1) {
    const old = before.slice(page * size, (page + 1) * size);
    const read = fresh.get(page);
    rows = withoutRepeats(
      rows,
      read
        ? [...read, ...(arrived ? old.slice(-arrived) : [])]
        : old.map((row) => now.get(row.lead_id) ?? row),
    );
  }
  return rows;
}
