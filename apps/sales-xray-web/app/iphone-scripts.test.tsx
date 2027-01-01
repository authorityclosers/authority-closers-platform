import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { ClarityGate, resetClarityForTest, startClarity } from "./clarity";
import { telemetry } from "./telemetry";

afterEach(() => {
  resetClarityForTest();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  ["iPhone SalesXrayApp/1", false],
  ["iPhone SalesXrayApp/2 SalesXrayCompany/1", false],
  ["Android SalesXrayApp/2 SalesXrayCompany/1", false],
  ["Macintosh", true],
] as const)(
  "loads no advertising or replay scripts on %s even with replay enabled",
  async (ua, bridge) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
    if (bridge) vi.stubGlobal("Capacitor", { getPlatform: () => "ios" });
    vi.spyOn(telemetry, "whenReplay").mockImplementation((next) => {
      next("sample123");
      return () => undefined;
    });
    const before = Array.from(document.scripts);
    const root = createRoot(document.createElement("div"));
    try {
      await act(async () => root.render(<ClarityGate />));
      startClarity("sample123");
      expect(Array.from(document.scripts)).toEqual(before);
      expect(window).not.toHaveProperty("clarity");
    } finally {
      await act(async () => root.unmount());
    }
  },
);

// The website tag installer supplies a snippet as text for external sites.
// Review any new script entry point together with the iPhone test above.
it("keeps the website tag bundle and advertising loaders out of app pages", () => {
  const loaders: string[] = [];
  function inspect(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "review-fixture") inspect(path);
        continue;
      }
      if (!/\.[jt]sx?$/.test(path) || /\.(test|spec)\./.test(path)) continue;
      const source = readFileSync(path, "utf8");
      if (
        /createElement\(\s*["']script["']|<script\b|["']next\/script["']/.test(
          source,
        )
      )
        loaders.push(path);
      if (
        /https?:\/\/(?:connect\.facebook\.net|www\.googletagmanager\.com|snap\.licdn\.com|analytics\.tiktok\.com|bat\.bing\.com|[^/]+\.clarity\.ms)\/|["'`]\/sx\.js["'`]/.test(
          source,
        )
      )
        expect(path).toBe("app/clarity.tsx");
    }
  }
  inspect("app");
  expect(loaders.sort()).toEqual([
    "app/clarity.tsx",
    "app/leads/google-picker.ts",
    "app/leads/websites/install-guide.ts",
    "app/plans/hosted-checkout.ts",
    "app/pre-paint-script.tsx",
    "app/upload-check.tsx",
  ]);
});
