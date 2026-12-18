// @vitest-environment happy-dom
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BURN_MS, heat, mayBurn, RiskFire } from "./risk-fire";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("data-sx-glass");
  document.body.replaceChildren();
});

const motion = (reduced: boolean) =>
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));

describe("the fire under Revenue at risk", () => {
  it("rises, then dies down to nothing", () => {
    expect(heat(0)).toBe(0);
    expect(heat(1_000)).toBe(1);
    expect(heat(BURN_MS - 900)).toBeLessThan(0.6);
    expect(heat(BURN_MS)).toBe(0);
  });

  it("stays out for reduced motion and for a phone on lite glass", () => {
    motion(true);
    expect(mayBurn()).toBe(false);
    motion(false);
    expect(mayBurn()).toBe(true);
    document.documentElement.setAttribute("data-sx-glass", "lite");
    expect(mayBurn()).toBe(false);
  });

  it("asks for its picture only once the card is on screen", async () => {
    motion(false);
    let show: (seen: boolean) => void = () => undefined;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(tell: (entries: { isIntersecting: boolean }[]) => void) {
          show = (isIntersecting) => tell([{ isIntersecting }]);
        }
        observe() {}
        disconnect() {}
      },
    );
    const asked: string[] = [];
    vi.stubGlobal(
      "Image",
      class {
        set src(url: string) {
          asked.push(url);
        }
      },
    );
    const host = document.createElement("section");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(<RiskFire />));
    expect(host.querySelector("canvas")?.getAttribute("aria-hidden")).toBe(
      "true",
    );
    show(false);
    expect(asked).toEqual([]);
    show(true);
    show(true);
    expect(asked).toEqual(["/home-fx/risk-fire-v1.webp"]);
    await act(async () => root.unmount());
  });

  it("ships its picture and its sound", () => {
    for (const file of ["risk-fire-v1.webp", "risk-fire-v1.mp3"])
      expect(existsSync(resolve(__dirname, "../../public/home-fx", file))).toBe(
        true,
      );
  });
});
