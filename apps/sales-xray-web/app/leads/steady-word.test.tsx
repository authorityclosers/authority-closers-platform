// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { SteadyWord } from "./steady-word";

const read = (file: string) =>
  readFileSync(join(process.cwd(), "app/leads", file), "utf8");

it("keeps the room of both words, and says only the one that counts now", () => {
  for (const busy of [false, true]) {
    const box = document.createElement("div");
    box.innerHTML = renderToStaticMarkup(
      <SteadyWord busy={busy} rest="Undo" going="Undoing…" />,
    );
    expect(box.textContent).toBe(busy ? "Undoing…" : "Undo");
    const word = box.firstElementChild as HTMLElement;
    expect(word.dataset).toMatchObject({ rest: "Undo", busy: "Undoing…" });
  }
  const css = read("steady-word.module.css");
  // One cell for all three, the two that only keep room unseen and unheard.
  expect(css).toMatch(
    /\.word > span,\s*\.word::before,\s*\.word::after \{\s*grid-area: 1 \/ 1;/,
  );
  expect(css).toMatch(
    /\.word::before,\s*\.word::after \{\s*visibility: hidden;/,
  );
});

// Sized by their words, with something beside or under them.
it.each([
  ["lead-sheet.tsx", ["Undoing…", "Moving…"]],
  ["after-call-recording.tsx", ["Stopping upload…"]],
  ["give-lead.tsx", ["Giving…"]],
  ["outreach.tsx", ["Allowing…", "Setting…"]],
  ["delete-leads.tsx", ["Moving…"]],
])("%s: a word that changes doesn't change the button", (file, words) => {
  const code = read(file);
  for (const word of words) {
    expect(code).toContain(`going="${word}"`);
    expect(code).not.toContain(`? "${word}"`);
  }
});
