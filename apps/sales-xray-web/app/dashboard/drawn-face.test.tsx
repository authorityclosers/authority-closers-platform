import { act } from "react";
import { createRoot } from "react-dom/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

import type { SellerEffort } from "../performance/performance-client";
import { Face } from "./team-floor";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

it("the kit that draws faces is not in Home's own code", () => {
  const floor = readFileSync(join(__dirname, "team-floor.tsx"), "utf8");
  expect(floor).not.toMatch(/from "@dicebear/);
  expect(floor).toMatch(/import\("\.\/drawn-face"\)/);
});

it("a face without a photo keeps its place, then is drawn", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const seller = {
    person_id: "11111111-1111-4111-8111-111111111111",
    name: "Asha Fictional",
    photo_url: null,
  } as unknown as SellerEffort;
  act(() => root.render(<Face seller={seller} />));
  // One picture from the first moment, so nothing moves when it comes.
  expect(host.querySelectorAll("img")).toHaveLength(1);
  await vi.waitFor(
    async () => {
      await act(async () => undefined);
      expect(host.querySelector("img[data-character]")).not.toBeNull();
    },
    { timeout: 15_000 },
  );
  expect(host.querySelectorAll("img")).toHaveLength(1);
  expect(host.querySelector("img")!.getAttribute("aria-label")).toBe(
    "Asha Fictional",
  );
  await act(async () => root.unmount());
  host.remove();
}, 20_000);
