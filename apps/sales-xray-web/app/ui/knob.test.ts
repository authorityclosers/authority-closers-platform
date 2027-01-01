import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";

// A page's own rule once painted the whole 44 px of a switch green: a fat
// oval round its 30 px track (28 Dec 2026).
it("lets only the switch itself paint a switch", () => {
  const painted = readdirSync("app", { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".css"))
    .filter((file) =>
      /role="switch"\](:[\w-]+)*\s*[{,]/.test(
        readFileSync(`app/${file}`, "utf8"),
      ),
    );
  expect(painted).toEqual([]);
});
