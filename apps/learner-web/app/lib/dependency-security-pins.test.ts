import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const repositoryRoot = path.resolve(__dirname, "../../../..");

function readJson(relativePath: string) {
  return JSON.parse(
    readFileSync(path.join(repositoryRoot, relativePath), "utf8"),
  ) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  };
}

describe("patched image runtime dependency policy", () => {
  it("pins the reviewed Next and ESLint releases across every web app", () => {
    for (const manifestPath of [
      "apps/learner-web/package.json",
      "apps/admin-web/package.json",
      "apps/coach-web/package.json",
      "apps/sales-xray-web/package.json",
    ]) {
      const manifest = readJson(manifestPath);
      expect(manifest.dependencies?.next).toBe("16.4.6");
      expect(manifest.devDependencies?.["eslint-config-next"]).toBe("16.3.3");
    }

    const operations = readJson(
      "packages/typescript/operations-web/package.json",
    );
    expect(operations.peerDependencies?.next).toBe("16.4.6");
  });

  it("keeps the vulnerable Next and sharp releases out of the lockfile", () => {
    const workspace = readFileSync(
      path.join(repositoryRoot, "pnpm-workspace.yaml"),
      "utf8",
    );
    const lockfile = readFileSync(
      path.join(repositoryRoot, "pnpm-lock.yaml"),
      "utf8",
    );

    expect(workspace).toMatch(/^  sharp: 0\.35\.5$/m);
    expect(lockfile).toMatch(/^  next@16\.4\.6:$/m);
    expect(lockfile).toMatch(/^  sharp@0\.35\.5:$/m);
    expect(lockfile).not.toContain("next@16.2.11");
    expect(lockfile).not.toContain("sharp@0.35.0");
    // 21 Oct 2026: 16.3.6 (image optimisation SSRF) and sharp 0.35.4 (librsvg) are out too.
    expect(lockfile).not.toContain("next@16.3.6");
    expect(lockfile).not.toContain("sharp@0.35.4");
    // 27 Oct 2026: 16.3.8 (use cache and image optimiser RCE, Server Actions DoS) is out too.
    expect(lockfile).not.toContain("next@16.3.8");
    expect(lockfile).not.toMatch(/^  next@16\.4\.[0-4]:$/m);
  });
});
