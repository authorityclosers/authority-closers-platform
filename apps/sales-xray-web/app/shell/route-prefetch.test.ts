import { afterEach, expect, it, vi } from "vitest";

import { EARLY_CONVERSATION_KEY } from "../early-reads";
import { PREFETCH_PLACES, prefetchPlace } from "./route-prefetch";
import { TAB_PLACES } from "./tab-places";

afterEach(() => {
  vi.restoreAllMocks();
  window.sessionStorage.clear();
  window.localStorage.clear();
  delete (window as { __sxEarly?: unknown }).__sxEarly;
});

it("prefetches the five tabs first, the busiest at the front, then the places under them", () => {
  expect(PREFETCH_PLACES).toEqual([
    "/leads",
    "/dashboard",
    "/analysis/calls",
    "/growth",
    "/ask-dipak",
    "/chats",
    "/analysis/new",
  ]);
  expect(new Set(PREFETCH_PLACES.slice(0, 5))).toEqual(new Set(TAB_PLACES));
});

it("brings a tab's whole page before the tap, other places their outline", () => {
  const router = { prefetch: vi.fn() };
  prefetchPlace(router, "/growth");
  expect(router.prefetch).toHaveBeenLastCalledWith("/growth", {
    kind: "full",
  });
  prefetchPlace(router, "/organisation");
  expect(router.prefetch).toHaveBeenLastCalledWith("/organisation");
});

it("asks for a place once while Next still holds it, and never the page on screen", () => {
  const router = { prefetch: vi.fn() };
  prefetchPlace(router, "/prospects?x=1");
  prefetchPlace(router, "/prospects?x=1");
  expect(router.prefetch).toHaveBeenCalledOnce();
  prefetchPlace(router, window.location.pathname);
  prefetchPlace(router, "https://example.com/elsewhere");
  prefetchPlace(router, "//example.com/elsewhere");
  expect(router.prefetch).toHaveBeenCalledOnce();
});

it("starts a pressed tab's first reads, never the session's again", () => {
  window.localStorage.setItem(EARLY_CONVERSATION_KEY, "1");
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response("{}", { status: 200 }));
  prefetchPlace({ prefetch: vi.fn() }, "/analysis/calls", true);
  const urls = fetch.mock.calls.map(([url]) => String(url));
  expect(urls).toEqual([
    "/v1/conversation/acquisition/submissions?include_owners=true&order=reports_first&include_summary=true&include_leads=true",
  ]);
  // Pressed again at once: the answer on its way is used.
  prefetchPlace({ prefetch: vi.fn() }, "/analysis/calls", true);
  expect(fetch).toHaveBeenCalledOnce();
});

it("starts no reads before this tab has seen Sales XRay on", () => {
  const fetch = vi.spyOn(globalThis, "fetch");
  prefetchPlace({ prefetch: vi.fn() }, "/dashboard", true);
  expect(fetch).not.toHaveBeenCalled();
});
