import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { FigureCard, type More } from "./metric-pager";

const figures = (connected: string | null, missed: string | null) =>
  [
    { key: "connected", label: "Connected", value: connected },
    { key: "not_connected", label: "Not connected", value: missed },
  ] as unknown as More[];

// Owner, live bench, 18 Dec 2026: "the layout below gets pushed" when Home's
// numbers card turned from Today to Calls.
describe("Home's numbers deck keeps one height", () => {
  it("keeps the pick-up line's place while loading and on a day with no calls", () => {
    const waiting = renderToStaticMarkup(
      <FigureCard figures={figures(null, null)} />,
    );
    const none = renderToStaticMarkup(
      <FigureCard figures={figures("0", "0")} />,
    );
    const some = renderToStaticMarkup(
      <FigureCard figures={figures("45", "76")} />,
    );
    expect(waiting).toContain("data-empty");
    expect(waiting).not.toContain("No calls");
    expect(none).toContain("data-empty");
    expect(none).toContain("No calls");
    expect(some).not.toContain("data-empty");
    expect(some).toContain("37%");
  });

  it("never sizes the deck to the panel in front", () => {
    const source = readFileSync(
      join(process.cwd(), "app/dashboard/team-floor.tsx"),
      "utf8",
    );
    const deck = source.slice(source.indexOf("function TopDeck({"));
    const body = deck.slice(0, deck.indexOf("\n}\n"));
    expect(body).not.toContain("style.height");
    expect(body).not.toContain("--deck-");
    // The nudge leans with snapping off, so it can't land on the next panel.
    expect(body).toContain('"scroll-snap-type", "none"');
  });
});
