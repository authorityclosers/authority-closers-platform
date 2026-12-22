/**
 * Calls (Reports V4) on a phone (Dipak's spec, sections 20-22 and 25, "Mobile
 * usability"): every control can be tapped (44 px or more), text is in rem so
 * it grows with the phone's font size, the calendar's seven columns shrink to
 * fit a narrow screen, long names wrap instead of widening the page, and the
 * sheet's two buttons stay in reach while it scrolls.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(__dirname, "report-library.module.css"), "utf8");

/** The declarations of one rule, by its exact selector. */
function rule(selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`).exec(css);
  if (!match) throw new Error(`no rule for ${selector}`);
  return Object.fromEntries(
    match[1]
      .split(";")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [property, ...value] = line.split(":");
        return [property.trim(), value.join(":").trim()];
      }),
  );
}

const px = (value: string | undefined) =>
  Number(/^(\d+)px$/.exec(value ?? "")?.[1] ?? NaN);

describe("touch targets (section 21)", () => {
  for (const [selector, property] of [
    [".tab", "min-height"],
    [".primary,\n.secondary", "min-height"],
    [".textButton", "min-height"],
    [".search", "min-height"],
    [".filters", "min-height"],
    [".chip", "min-height"],
    [".chip button", "height"],
    [".chip button", "width"],
    [".save", "height"],
    [".save", "width"],
    [".calendarMove", "height"],
    [".calendarMove", "width"],
    [".day", "height"],
    [".slot", "min-height"],
    [".quiet", "min-height"],
    [".back", "min-height"],
    [".callLog", "min-height"],
  ] as const)
    it(`${selector.replace("\n", " ")} ${property} is at least 44 px`, () => {
      expect(px(rule(selector)[property])).toBeGreaterThanOrEqual(44);
    });
});

describe("text and layout", () => {
  it("sizes every text in rem tokens, never fixed pixels", () => {
    const sizes = [...css.matchAll(/font-size:\s*([^;]+);/g)].map((m) => m[1]);
    expect(sizes.length).toBeGreaterThan(10);
    for (const size of sizes)
      expect(size).toMatch(/^var\(--sx-text-[a-z0-9]+\)$/);
  });

  it("fits the calendar's seven days in any width", () => {
    expect(rule(".calendarRow")["grid-template-columns"]).toBe(
      "repeat(7, minmax(0, 1fr))",
    );
    expect(rule(".day").width).toBe("100%");
    expect(rule(".day")["min-width"]).toBe("0");
  });

  it("wraps long names instead of widening the page", () => {
    expect(rule(".rowName")["overflow-wrap"]).toBe("anywhere");
    expect(rule(".rowMeta")["overflow-wrap"]).toBe("anywhere");
    expect(rule(".heroText h2")["overflow-wrap"]).toBe("anywhere");
    expect(rule(".row")["grid-template-columns"]).toBe(
      "40px minmax(0, 1fr) 44px 16px",
    );
    // No clipped labels: nothing in the list hides its overflow.
    expect(css).not.toMatch(/text-overflow:\s*ellipsis/);
    expect(css).not.toMatch(/-webkit-line-clamp/);
  });

  it("keeps the sheet's buttons in reach while it scrolls", () => {
    expect(rule(".sheetActions").position).toBe("sticky");
    // Down to the sheet's own end, past its foot room: nothing shows under them.
    expect(rule(".sheetActions").bottom).toBe("calc(-1 * var(--edge-end))");
    expect(rule(".sheetActions").margin).toContain("var(--edge-end)");
  });

  it("respects reduced motion", () => {
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });
});

it("gives the day's ask about automatic reports a place for both answers", () => {
  const ask = readFileSync(
    join(process.cwd(), "app/capture-setup/recording-check.tsx"),
    "utf8",
  );
  expect(ask).toContain('aria-label="Automatic analysis"');
  const rules = css.split('section[aria-label="Automatic analysis"] p {');
  // A phone: the words, then two equal answers. A computer: one row.
  expect(rules[1]).toMatch(
    /^\s*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/,
  );
  expect(rules[2]).toMatch(
    /^\s*grid-template-columns:\s*minmax\(0, 1fr\) auto auto/,
  );
});

it("reads a seller's short name whole on a small phone with large text", () => {
  // The list decides, not each row's own field: every row alike.
  expect(css).not.toMatch(/\.chipOwner \{[^}]*container/);
  expect(css).toMatch(/\.list \{\s*container: calls-list \/ inline-size;/);
  expect(css).toMatch(
    /@container calls-list \(max-width: calc\(194px \+ 7\.6rem\)\) \{\s*\.chipOwner \.ownerFace \{\s*display: none;/,
  );
});
