import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, it } from "vitest";

import { isShellRoute } from "./app-session";

const APP = __dirname;

/** Pages outside the app's frame: public ones, and those that bring their
 *  own session. Every other page needs the frame's. */
const OUTSIDE = [
  // Before signing in, and the site's own pages.
  "/account-closed",
  "/analysis/sample",
  "/apps",
  "/auth/complete",
  "/connect",
  "/connect/reflex",
  "/contact",
  "/data-deletion",
  "/delivery",
  "/developers",
  "/login",
  "/login/password",
  "/pricing",
  "/privacy",
  "/refunds",
  "/terms",
  "/testers",
  "/welcome",
  // A redirect, or the purchase pages' own session (app-session.tsx).
  "/account/billing",
  "/account/billing/return",
  "/billing",
  "/plans",
  // They bring their own.
  "/coaching/guide",
  "/provider-review",
  "/review",
  "/review/figures",
  // Pictures for the team, never on the live site.
  "/organisation/review",
  "/organisation/review/pulse-consent",
];

const UUID = "0b6e7c52-3f0e-4a8e-9a55-2d4f1c9e8b10";

function pages(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory())
      return entry.name === "review-fixture"
        ? []
        : pages(join(folder, entry.name));
    return entry.name === "page.tsx"
      ? [`/${relative(APP, folder)}`.replace(/\/$/, "")]
      : [];
  });
}

// Performance, Alerts, Chats and Older each stayed a skeleton until somebody
// added their address: such a page is never told who is signed in.
it("gives every page of the app its signed-in frame", () => {
  const addresses = pages(APP).map((page) => page || "/");
  expect(addresses).toContain("/leads/older");
  const missing = addresses.filter(
    (page) =>
      !OUTSIDE.includes(page) &&
      !isShellRoute(
        page
          .replace(/\[(callId|prospectId|personId)\]/, UUID)
          .replace("[section]", "team")
          .replace("[...screen]", "whatsapp")
          .replace("[group]", "leads"),
      ),
  );
  expect(missing).toEqual([]);
  // Nothing on the list that is gone.
  expect(OUTSIDE.filter((page) => !addresses.includes(page))).toEqual([]);
});
