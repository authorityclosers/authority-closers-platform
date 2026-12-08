// @vitest-environment node
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";

// 8 Dec 2026: every Meta connect and every Google/Meta callback reached the API
// twice, ~1 s apart. The first request carried Service-Worker-Navigation-Preload,
// the second did not: the worker returned from "fetch" without respondWith() for
// /v1 navigations, so Chrome dropped its preload request and sent another. Meta's
// code works once, so the second callback was a 502 after a good connect.
const SW = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../../public/sw.js"),
  "utf8",
);

function load() {
  const handlers: Record<string, (event: unknown) => void> = {};
  const fetchSpy = vi.fn(async () => ({ network: true }));
  const scope = {
    self: {
      location: {
        href: "https://app.test/sw.js?v=abc",
        origin: "https://app.test",
      },
      addEventListener: (name: string, fn: (event: unknown) => void) => {
        handlers[name] = fn;
      },
    },
    URL,
    fetch: fetchSpy,
    caches: {},
  };
  runInNewContext(SW, scope);
  return { fire: handlers.fetch!, fetchSpy };
}

function navigation(path: string, preloaded: unknown) {
  const answered: Promise<unknown>[] = [];
  const event = {
    request: {
      method: "GET",
      mode: "navigate",
      url: `https://app.test${path}`,
      headers: { has: () => false },
    },
    preloadResponse: Promise.resolve(preloaded),
    respondWith: (answer: Promise<unknown>) => void answered.push(answer),
  };
  return { event, answered };
}

const PATHS = [
  "/v1/lead-desk/meta/connect?return_to=%2Fsettings%2Fapps",
  "/v1/lead-desk/meta/callback?code=c&state=s",
  "/v1/auth/google/start",
  "/v1/auth/google/callback?code=c&state=s",
  "/login",
  "/oauth/return",
];

it.each(PATHS)(
  "answers %s from the browser's preload, never a second request",
  async (path) => {
    const { fire, fetchSpy } = load();
    const preload = { preload: true };
    const { event, answered } = navigation(path, preload);
    fire(event);
    // Not answering is what made Chrome send the page's request again.
    expect(answered).toHaveLength(1);
    expect(await answered[0]).toBe(preload);
    expect(fetchSpy).not.toHaveBeenCalled();
  },
);

it("asks the network once when there was no preload", async () => {
  const { fire, fetchSpy } = load();
  const { event, answered } = navigation("/v1/auth/google/start", undefined);
  fire(event);
  expect(await answered[0]).toEqual({ network: true });
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});

it("leaves other origins and non-navigations alone", () => {
  const { fire } = load();
  const other = navigation("/v1/x", undefined);
  other.event.request.url = "https://elsewhere.test/v1/x";
  fire(other.event);
  const post = navigation("/v1/x", undefined);
  post.event.request.method = "POST";
  fire(post.event);
  expect(other.answered).toHaveLength(0);
  expect(post.answered).toHaveLength(0);
});
