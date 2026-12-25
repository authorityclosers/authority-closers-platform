import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

/** What the pages around Home and Leads keep on a computer: read from their
 *  own style sheets, so a later change to one of them says so. */
const css = (file: string) =>
  readFileSync(join(process.cwd(), "app", file), "utf8");
const block = (text: string, start: string) => {
  const at = text.indexOf(start);
  expect(at, start).toBeGreaterThan(-1);
  return text.slice(at, text.indexOf("\n}\n", at));
};

it("ends the board with the window and keeps each stage's name in sight", () => {
  const board = css("leads/pipeline/pipeline.module.css");
  expect(board).toMatch(/\.board \{\s*max-height: max\(440px, calc\(100dvh/);
  expect(board).toMatch(/\.columnHead \{\s*position: sticky;/);
});

it("stops a card reached by the keyboard under its stage's name", () => {
  expect(css("leads/pipeline/pipeline.module.css")).toMatch(
    /\.column \{\s*flex: 0 0 248px;\s*scroll-padding-top: 68px;/,
  );
});

it("draws the waiting board's first cards where the real ones land", () => {
  // 60 px of head over the column's own 12 px: 48 px in the outline.
  expect(css("leads/pipeline/pipeline.module.css")).toMatch(
    /\.columnHead \{\s*position: sticky;[^}]*min-height: 60px;/,
  );
  expect(
    block(
      css("leads/leads-skeleton.module.css"),
      "@media (min-width: 900px) {\n  .stages",
    ),
  ).toMatch(/\.column > span \{\s*min-height: 48px;/);
});

it("stands Upcoming under Overdue where the tasks have two columns", () => {
  expect(
    block(
      css("leads/tasks-page.module.css"),
      "@container tasks-page (min-width: 44rem)",
    ),
  ).toMatch(/\[data-bucket="today"\] \{\s*grid-row: 1 \/ span 2;/);
});

it("floats no Ask over the topics on a computer", () => {
  expect(css("ask-dipak/places.module.css")).toMatch(
    /@media \(min-width: 900px\) \{\s*\.askDock \{\s*display: none;/,
  );
});

it("tells an unread notice by weight and colour, with no dot", () => {
  const bell = css("shell/updates-bell.module.css");
  expect(bell).not.toMatch(/data-unread="true"\] \.icon::after/);
  expect(bell).toMatch(/data-unread="false"\] \.words strong/);
});

it("gives the report's cards one dark ground on a computer only", () => {
  const report = css("xray-report/xray.module.css");
  const dark = report.indexOf(':global(:root[data-theme="dark"]) .xr {');
  expect(dark).toBeGreaterThan(-1);
  expect(report.slice(report.lastIndexOf("@media", dark), dark)).toMatch(
    /^@media \(min-width: 900px\) \{\s*$/,
  );
});

it("lightens the report's small words with their ground in the dark", () => {
  const dark = block(
    css("xray-report/xray.module.css"),
    ':global(:root[data-theme="dark"]) .xr {',
  );
  for (const word of ["red", "purple", "muted"])
    expect(dark).toMatch(
      new RegExp(`--xr-${word}: color-mix\\(in oklab, var\\(--lx-ink\\)`),
    );
});

it("keeps the report switch's signs their own width on a computer", () => {
  expect(css("report-modes.module.css")).toMatch(
    /\.toolbar > button > svg \{\s*flex: none;/,
  );
});

it("draws Older's table as a card like Leads', not on the bare page", () => {
  expect(css("shell/calm/older/older.module.css")).toMatch(
    /\.tableWrap \{[^}]*background: var\(--sx-surface\);\s*box-shadow: var\(--sx-tile-depth\);/,
  );
});

it("keeps Insights' period in place when Filter opens", () => {
  expect(css("organisation/insights/insights.module.css")).toMatch(
    /\.filters:has\(> \.filterDetails\[open\]\) \{\s*align-items: flex-start;/,
  );
});

it("writes MCP and API in the green made for the dark card", () => {
  expect(css("settings/developers.module.css")).toMatch(
    /\.tag \{[^}]*color: var\(--lx-strength-on-film\);/,
  );
});

it("keeps your leave off the card's edge and the switch free of a dot", () => {
  expect(css("leads/leave-control.module.css")).toMatch(
    /:global\(\[data-panel\]\) > \.control \{[^}]*padding: 10px 14px;/,
  );
  expect(css("ui/state-switch.module.css")).toMatch(
    /@media \(min-width: 900px\) \{\s*\.row \.dot \{\s*display: none;/,
  );
});

it("lets a long skill in Insights take a second line", () => {
  expect(css("organisation/insights/insights.module.css")).toMatch(
    /\.skillList \.skillName \{\s*white-space: normal;/,
  );
});

it("never breaks a word of an objection to keep its share beside it", () => {
  const sheet = css("organisation/insights/insights.module.css");
  expect(sheet).toMatch(
    /\.page \.barRow \{[^}]*grid-template-columns: minmax\(min-content, 1fr\) auto;/,
  );
  expect(sheet).toMatch(/\.barRow \.barValue \{\s*flex-wrap: wrap;/);
});

it("gives a card with no neighbour in Insights the whole line", () => {
  expect(css("organisation/insights/insights.module.css")).toMatch(
    /@media \(min-width: 1100\.02px\) \{\s*\.grid > :only-child \{\s*grid-column: 1 \/ -1;/,
  );
});

it("shows a person's whole line in Insights", () => {
  expect(css("organisation/insights/insights.module.css")).toMatch(
    /\.personMeta \{(?![^}]*nowrap)[^}]*overflow-wrap: anywhere;/,
  );
});

it("draws a hint's plain link in the app's colour and the stages line whole", () => {
  expect(css("leads/leads.module.css")).toMatch(
    /\.hint a:not\(\[class\]\) \{\s*color: var\(--sx-accent-words, var\(--sx-accent\)\);/,
  );
  expect(css("leads/journey/journey-strip.module.css")).not.toMatch(
    /\.text small \{[^}]*nowrap/,
  );
});
