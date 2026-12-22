import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vitest";

import ScreenError from "./error";
import GlobalError from "./global-error";
import NotFound from "./not-found";
import { TRY_AGAIN_MS, tryScreenAgain } from "./try-screen-again";

// The test robot, 31 Oct 2026: offline, axe found Next's bare error document
// with no title and no language. The app's own has both, and a retry.
it("is a whole page with a title, its language and a retry", () => {
  const html = renderToString(
    <GlobalError error={new Error("fictional")} reset={() => {}} />,
  );
  expect(html).toMatch(/<html[^>]* lang="en"/);
  expect(html).toContain("<title>Sales XRay · Authority Closers</title>");
  expect(html).toContain("This screen didn’t load");
  expect(html).toContain("Try again");
  // Owner, 12 Dec 2026: the dropped call, not a plain card, and never "check
  // your connection" when the app itself broke.
  expect(html).toContain("Oops, the line dropped");
  expect(html).not.toContain("Check your connection");
});

it("draws its one filled action in the family deep green, white words in both themes", () => {
  // The QA robot, 8 Nov 2026: Go to Home was ink on surface, a white pill in
  // dark. v1.98: the teal turned a light mint with dark words in dark, so it
  // takes the family's deep-green pill, as every other main button.
  const css = readFileSync(
    join(process.cwd(), "app/error-page.module.css"),
    "utf8",
  );
  const primary = css.match(/\n\.primary \{([^}]*)\}/)?.[1] ?? "";
  expect(primary).toContain("background: var(--sx-gloss);");
  expect(primary).toContain("color: var(--sx-gloss-ink);");
  expect(primary).not.toContain("--lx-ink");
});

it("gives each error screen one action", () => {
  const reset = () => {};
  const error = new Error("fictional");
  for (const screen of [
    <ScreenError key="screen" error={error} reset={reset} />,
    <GlobalError key="app" error={error} reset={reset} />,
    <NotFound key="missing" />,
  ]) {
    const html = renderToString(screen);
    expect(html.match(/<(?:button|a) /g)).toHaveLength(1);
  }
});

it("draws the screen again first, and starts the app afresh if it fails again", () => {
  const reset = vi.fn();
  const reload = vi.fn();
  tryScreenAgain(reset, undefined, reload, 1_000);
  expect([reset.mock.calls.length, reload.mock.calls.length]).toEqual([1, 0]);
  tryScreenAgain(reset, undefined, reload, 5_000);
  expect([reset.mock.calls.length, reload.mock.calls.length]).toEqual([1, 1]);
  // Much later it is a new failure: in place again.
  const later = 5_000 + TRY_AGAIN_MS;
  tryScreenAgain(reset, undefined, reload, later);
  expect([reset.mock.calls.length, reload.mock.calls.length]).toEqual([2, 1]);
  // A release replaced the screen's files: the first tap starts it afresh.
  const gone = Object.assign(new Error("Failed to load chunk /a.js"), {
    name: "ChunkLoadError",
  });
  tryScreenAgain(reset, gone, reload, later + TRY_AGAIN_MS);
  expect([reset.mock.calls.length, reload.mock.calls.length]).toEqual([2, 2]);
});
