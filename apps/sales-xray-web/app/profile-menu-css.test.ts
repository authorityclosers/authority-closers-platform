import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const css = readFileSync(
  join(process.cwd(), "app/profile-menu.module.css"),
  "utf8",
);

// Owner, 10 Dec 2026: profile pictures "don't show well". On computers your
// face fills the top bar's 32 px circle; phones never see this rule.
it("fills the top bar's circle with your face, on computers only", () => {
  const block = css.match(/@media \(min-width: 900px\) \{([\s\S]*?)\n\}/)?.[1];
  expect(block).toBeDefined();
  const face = block?.match(
    /\.headerTrigger \.avatarInitials \{([^}]*)\}/,
  )?.[1];
  expect(face).toMatch(/width:\s*100%/);
  expect(face).toMatch(/height:\s*100%/);
  expect(face).toMatch(/overflow:\s*hidden/);
  const button = block?.match(/\n  \.headerTrigger \{([^}]*)\}/)?.[1];
  expect(button).toMatch(/border:\s*0/);
  // Outside the media rule nothing changed: the phone's rules stay as they were.
  const outside = css.replace(block ?? "", "");
  expect(outside).toMatch(/\.headerTrigger \.avatarInitials \{\s*width: 26px;/);
});

it("draws the circle quiet while there is nothing to put in it", () => {
  const empty = css.match(
    /\.headerTrigger \.avatarInitials:empty \{([^}]*)\}/,
  )?.[1];
  expect(empty).toMatch(/background:\s*var\(--lx-sunken\)/);
});
