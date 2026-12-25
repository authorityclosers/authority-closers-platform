import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// Owner bug 165 (3 Nov 2026, his OnePlus): at large text, Leads' view tabs ran
// past their row on a phone. There they step down to fit the row, which is
// their measure; at a phone's own text size they are as before.
const css = readFileSync(
  join(process.cwd(), "app/leads/work-views.module.css"),
  "utf8",
);

it("keeps the view tabs within their row on a phone, at any text size", () => {
  expect(css).toMatch(
    /\[aria-label="Work views"\] \[role="tab"\] \{\s*font-size: min\(var\(--sx-text-sm\), 4\.5cqi\);/,
  );
  expect(css).toMatch(
    /:has\(> \[role="tablist"\]\[aria-label="Work views"\]\) \{\s*container-type: inline-size;/,
  );
});

// Owner bug 197 (10 Nov 2026): in Select, the Call band covered the ticked
// leads' bar and its buttons. While the bar is up, the band steps aside.
it("puts the Call band aside while leads are being selected", () => {
  expect(css).toMatch(
    /\.splitList:has\(\[data-select-bar\]\) \.callBand \{\s*display: none;/,
  );
  const bar = readFileSync(
    join(process.cwd(), "app/leads/delete-leads.tsx"),
    "utf8",
  );
  expect(bar).toMatch(/aria-label="Selected leads"\s*data-select-bar=""/);
});

// 24 Dec 2026: asked for by class or by tag, every row that came or went in a
// scroll had the whole list styled again on a small phone.
it("knows a list with leads, and one with more to load, by names no row carries", () => {
  const asked = [...css.matchAll(/\.splitList((?::has|:not)[^{]*)\{/g)].map(
    (found) => found[1],
  );
  expect(asked.length).toBeGreaterThan(3);
  for (const rule of asked) expect(rule).not.toMatch(/\[class|:has\(\s*\w/);
  const read = (file: string) =>
    readFileSync(join(process.cwd(), "app/leads", file), "utf8");
  expect(read("list-view.tsx")).toMatch(
    /data-has-leads=\{rows\.length \? "" : undefined\}/,
  );
  expect(read("list-view.tsx")).toMatch(/data-more-leads=""/);
  for (const file of ["list-view.tsx", "day-groups.tsx", "desk-view.tsx"])
    expect(read(file).match(/styles\.leadList\}/g)?.length).toBe(
      read(file).match(/data-has-leads=/g)?.length,
    );
});

// 25 Dec 2026: the head's ground faded for half a second when the theme came,
// so in dark a light slab stood behind the tabs. On a phone it has no ground
// at the top, and never fades one.
it("gives a phone's head no ground at the top, and never fades one", () => {
  const block = css.slice(css.indexOf("[data-one] .head {"));
  const rule = block.slice(0, block.indexOf("}"));
  expect(rule).toMatch(/background: none;/);
  expect(rule).toMatch(
    /transition-property: margin, padding, box-shadow, top;/,
  );
  expect(rule).not.toMatch(/transition[^;]*background/);
  expect(css).toMatch(/:global\(\[data-scrolled\]\) \[data-one\] \.head \{/);
});
