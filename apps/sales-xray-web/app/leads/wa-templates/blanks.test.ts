import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// Every page loads the two clients (the bell, the tab bar's counts). They took
// the whole template maker with them for four small functions (25 Dec 2026).
it.each([
  "chats/chats-client.ts",
  "leads/whatsapp-client.ts",
  "leads/wa-templates/blanks.ts",
])("%s brings no template code to every page", (file) => {
  const source = readFileSync(join(process.cwd(), "app", file), "utf8");
  const brought = [
    ...source.matchAll(/^import (?!type )[\s\S]*?from "([^"]+)"/gm),
  ].map((found) => found[1]);
  expect(
    brought.filter((from) =>
      /template-parts|wa-templates\/(?!blanks)|^\.\/rules/.test(from!),
    ),
  ).toEqual([]);
});
