import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// Dipak's Xiaomi at large text, 18 Dec 2026: "Call Hitendra +91 75071 17864"
// took three lines beside Log a call, and a call's "Fix recording" ran past
// the card so the whole page grew wider than the phone.
const lead = readFileSync(
  join(process.cwd(), "app/leads/lead-page.module.css"),
  "utf8",
);
const capture = readFileSync(
  join(process.cwd(), "app/capture-guard/capture-guard.module.css"),
  "utf8",
);
const block = lead.slice(lead.indexOf("/* The call dock at large text"));

it("keeps Call on one line and lets Log a call take its own row when they do not fit", () => {
  expect(block).toMatch(/flex-wrap: wrap;/);
  expect(block).toMatch(/> :not\(\.dockLog\) \{[^}]*min-width: max-content;/);
  expect(block).toMatch(/\.callWords > span \{\s*white-space: nowrap;/);
  // A calling round keeps its own stacked layout.
  expect(block).toContain('[data-dock-holds="log"]');
});

// 25 Dec 2026: Log a call in a row of its own took 64 px more of a small phone
// at large text. Where the two do not fit, it keeps its place beside Call as
// its mark alone; its words stay for a screen reader, and the row that says
// what just happened (data-news) keeps them in sight.
it("keeps Log a call beside Call at large text, as its mark alone", () => {
  const narrow = lead.slice(lead.indexOf("@container (max-width: 18.4em)"));
  expect(narrow).toMatch(
    /\.dockLog:not\(\[data-news\]\) \.dockWords \{[^}]*clip-path: inset\(50%\);/,
  );
  expect(narrow).toMatch(
    /> \.dockLog:not\(\[data-news\]\) \{\s*flex: 0 0 56px;/,
  );
  expect(lead).toMatch(
    /\[data-one\] \.dock \[data-dock-holds="log"\] \{\s*container-type: inline-size;/,
  );
  const sheet = readFileSync(
    join(process.cwd(), "app/leads/lead-sheet.tsx"),
    "utf8",
  );
  expect(sheet).toContain("<span className={page.dockWords}>Log a call</span>");
});

// Still three lines on his phone after v1.156.0: the dock's layout no longer
// leans on :has(); the lead card names what the dock holds.
it("lays out the call dock from the lead card's data-dock-holds, without :has()", () => {
  const dockRules = lead
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("}")
    .filter((rule) => /primaryDock|dock-holds/.test(rule));
  expect(dockRules.length).toBeGreaterThan(4);
  for (const rule of dockRules) expect(rule).not.toContain(":has(");
  const sheet = readFileSync(
    join(process.cwd(), "app/leads/lead-sheet.tsx"),
    "utf8",
  );
  expect(sheet).toContain(
    'primarySlot.setAttribute("data-dock-holds", dockHolds)',
  );
  expect(sheet).toMatch(/onSkip \? "round" : "log"/);
});

it("lets a call's recording state and its fix wrap on a phone instead of widening the page", () => {
  const phone = capture.slice(
    capture.indexOf("/* The recording state and its fix on one line"),
  );
  expect(phone).toMatch(/\.track \{\s*flex-wrap: wrap;/);
});
