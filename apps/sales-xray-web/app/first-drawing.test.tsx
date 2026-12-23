// @vitest-environment happy-dom
import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { act, type AnchorHTMLAttributes } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToReadableStream } from "react-dom/server.browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let pathname = "/";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push() {}, replace() {}, prefetch() {}, back() {} }),
  useSearchParams: () => new URLSearchParams(),
}));
// As the build draws a page: with the parts that come as their own files.
vi.mock("next/dynamic", async () => {
  const real = (await import(
    "next/dist/shared/lib/app-dynamic"
  )) as unknown as {
    default: { default?: unknown };
  };
  return { default: real.default.default ?? real.default };
});
vi.mock("next/link", () => ({
  default: ({
    prefetch,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & { prefetch?: boolean }) => (
    <a {...props} data-prefetch={String(prefetch)} />
  ),
}));

import { AppSession } from "./app-session";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The phone apps carry every page as it was drawn when the app was built, by
 * an address that ends in a slash. Two things must hold for each of them: it
 * is the page's own outline, not another one's, and nothing in it depends on
 * the day, or the app draws everything again from the next day on (23 Dec
 * 2026: Home waited as New analysis).
 */
const APP = __dirname;
const pages = (dir = APP): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory())
      return name.startsWith("[") || name === "review-fixture"
        ? []
        : pages(path);
    return name === "page.tsx"
      ? [
          `/${relative(APP, dir)
            .split(sep)
            .filter((part) => !/^\(.*\)$/.test(part))
            .join("/")}`,
        ]
      : [];
  });

const page = (
  <AppSession>
    <p>The page</p>
  </AppSession>
);
const draw = async (address: string, day: string) => {
  vi.setSystemTime(new Date(day));
  pathname = address;
  const stream = await renderToReadableStream(page);
  await stream.allReady;
  return new Response(stream).text();
};

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(() => new Promise(() => {})),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const BUILT = "2026-12-23T06:30:00Z";
const OPENED = "2027-02-07T19:00:00Z";

it("draws every page the same on whatever day, and as its own address without the slash", async () => {
  const all = pages();
  expect(all.length).toBeGreaterThan(50);
  const wrong: string[] = [];
  for (const one of all) {
    const slash = one === "/" ? one : `${one}/`;
    const built = await draw(slash, BUILT);
    if ((await draw(slash, OPENED)) !== built) wrong.push(`${one}: its day`);
    if ((await draw(one, BUILT)) !== built) wrong.push(`${one}: its slash`);
  }
  expect(wrong).toEqual([]);
}, 60_000);

it("opens Home on Home's own outlines in the phone apps, weeks after the build too", async () => {
  const built = await draw("/dashboard/", BUILT);
  for (const role of ["seller", "manager"])
    expect(built).toContain(`data-guess="${role}"`);
  expect(built).not.toContain('data-variant="studio"');

  vi.setSystemTime(new Date(OPENED));
  const host = document.createElement("div");
  host.innerHTML = built;
  document.body.append(host);
  const drawnAgain: string[] = [];
  let root!: Root;
  await act(async () => {
    root = hydrateRoot(host, page, {
      onRecoverableError: (error) => drawnAgain.push(String(error)),
    });
    await new Promise((done) => setTimeout(done, 20));
  });
  expect(drawnAgain).toEqual([]);
  await act(async () => root.unmount());
  host.remove();
});
