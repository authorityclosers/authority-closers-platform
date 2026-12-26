// @vitest-environment happy-dom
/**
 * A cold open of Leads, measured: which reads go out before the first lead
 * row is on screen (owner, 12 Dec 2026: ~20 reads at once on one small API).
 * The real page with its shell and the app-wide watchers, the fictional
 * organisation's answers (review-fixture), each answer a little late as on a
 * network; every case starts from a fresh app (no module kept its reads).
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/leads",
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({
    push: () => undefined,
    replace: () => undefined,
    prefetch: () => undefined,
    back: () => undefined,
    refresh: () => undefined,
  }),
}));
vi.mock("next/link", async () => {
  const { createElement } = await import("react");
  return {
    default: (
      props: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
        href: string;
        prefetch?: unknown;
        onNavigate?: unknown;
      },
    ) => {
      const anchor: Record<string, unknown> = { ...props };
      delete anchor.prefetch;
      delete anchor.onNavigate;
      return createElement("a", anchor);
    },
  };
});

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Read = { path: string; beforeRow: boolean; beforeList: boolean };
let host: HTMLDivElement;
let unmount: (() => Promise<void>) | null = null;
let reads: Read[] = [];
/** When the sides' numbers were answered, if they were. */
let sidesAt: number | null = null;
/** The list's first page has been answered. */
let listAnswered = false;
/** Both sides' numbers, as the server answers /v1/lead-desk/sides. */
const SIDES = {
  inbound: { leads: 12, new: 6, to_call: 12, follow_ups: 6 },
  cold: { imported: 3, unworked: 1, attempted: 2 },
};

/** A lead row of the opening list is on screen. */
const rowShown = () =>
  /Asha Fictional|Ravi Sample/.test(host?.textContent ?? "");

beforeEach(() => {
  vi.resetModules();
  reads = [];
  sidesAt = null;
  listAnswered = false;
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/leads");
  // Anything the fixture doesn't answer: a quiet 404, as an older server.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ detail: "none" }, { status: 404 })),
  );
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(async () => {
  await unmount?.();
  unmount = null;
  host.remove();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Open Leads from nothing; `delay` per answer, `/sides` held if asked. */
async function open({
  delay,
  hold = [],
}: {
  delay: number;
  /** Reads (path prefixes) that never answer. */
  hold?: string[];
}) {
  const { act, createElement: h, useState } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { AppCompatibilityProvider } = await import(
    "../app-compatibility-provider"
  );
  const { ConsentRenewal } = await import("../consent-renewal");
  const { WorkspaceLeadsPrompt } = await import("../workspace-leads-prompt");
  const { FixtureWorkspace } = await import(
    "../review-fixture/leads/leads-preview"
  );
  const { LeadsRoute } = await import("./leads-page");
  // The app's own reads run as in production (many are off under test);
  // only after the modules loaded, so React stays the development build.
  vi.stubEnv("NODE_ENV", "production");
  // The page starts now: its reads that can wait, wait for its first paint
  // (shell/after-first-paint.ts, when this build has it).
  const scheduler = Object.values(
    import.meta.glob<{
      resetFirstPaintForTests: (open: boolean, wait?: number) => void;
    }>("../shell/after-first-paint.ts"),
  )[0];
  // Only the first rows open it here, however slow this machine is today
  // (the wait itself: after-first-paint.test.ts).
  (await scheduler?.())?.resetFirstPaintForTests(false, 60_000);
  // What is asked together is answered together: with a clock each, a few
  // milliseconds apart, a machine could draw between the desk's answer and the
  // list's (seen once on CI, 23 Dec 2026).
  let next: Promise<void> | null = null;
  const together = () =>
    (next ??= new Promise((done) =>
      window.setTimeout(() => {
        next = null;
        done();
      }, delay),
    ));
  function Spy() {
    // Installed while the first render runs: before any effect reads.
    useState(() => {
      const inner = window.fetch.bind(window);
      window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        const path = url.replace(/^https?:\/\/[^/]+/, "");
        reads.push({
          path,
          beforeRow: !rowShown(),
          beforeList: !listAnswered,
        });
        if (hold.some((held) => path.startsWith(held)))
          return new Promise<Response>(() => undefined);
        // The sides' numbers, a little late (the fixture keeps them for the
        // desktop layout's fresh=1 only).
        if (path.startsWith("/v1/lead-desk/sides"))
          return together().then(() => {
            sidesAt = Date.now();
            return Response.json(SIDES);
          });
        return together().then(() => {
          if (path.startsWith("/v1/lead-desk/leads?")) listAnswered = true;
          return inner(input, init);
        });
      };
      return true;
    });
    return null;
  }
  const root = createRoot(host);
  unmount = () => act(async () => root.unmount());
  await act(async () =>
    root.render(
      h(
        AppCompatibilityProvider,
        null,
        h(
          FixtureWorkspace,
          null,
          h(Spy),
          h(LeadsRoute),
          h(ConsentRenewal),
          h(WorkspaceLeadsPrompt),
        ),
      ),
    ),
  );
  const started = Date.now();
  while (!rowShown() && Date.now() - started < 12_000)
    await act(() => new Promise((done) => setTimeout(done, 25)));
  return { shownAfter: Date.now() - started, rowAt: Date.now(), act };
}

const before = () => reads.filter((read) => read.beforeRow).map((r) => r.path);
/** What was asked while the list's first page was awaited: how long a slow
 *  machine then takes to draw the rows makes no difference to it. */
const beforeList = () =>
  reads.filter((read) => read.beforeList).map((r) => r.path);
/** Each address asked more than once, with how often. */
const twice = (paths: string[]) =>
  Object.entries(
    paths.reduce<Record<string, number>>(
      (count, path) => ({ ...count, [path]: (count[path] ?? 0) + 1 }),
      {},
    ),
  ).filter(([, count]) => count > 1);

/** The API's reads (not the app's own static files). */
const api = (path: string) => path.startsWith("/v1/");

/**
 * The API's reads asked more than once. The profile may go twice on a slow
 * machine (the first-run check and the frame read it at different moments;
 * seen only on CI, releases 1.126.0 and 1.126.1): not a read the rows wait for.
 */
const repeatedReads = () =>
  twice(reads.map((read) => read.path).filter(api)).filter(
    ([path, count]) => !(path === "/v1/me/sales-xray-profile" && count <= 2),
  );

function report(label: string) {
  const all = reads.map((read) => read.path);
  console.info(
    `[cold-open ${label}] before first row: ${before().length}, repeated before it: ${JSON.stringify(twice(before()))}\n  ${before().join("\n  ")}\n[cold-open ${label}] all within 3 s after: ${all.length}, repeated: ${JSON.stringify(twice(all))}`,
  );
}

it.each([20, 400])(
  "counts the reads before the first lead row on a first visit (answers in %i ms)",
  async (delay) => {
    const { act, rowAt } = await open({ delay });
    expect(rowShown()).toBe(true);
    // Nothing kept on this device: the rows wait for the sides' numbers
    // (they answer well inside the short wait), so nothing shifts after.
    expect(sidesAt).not.toBeNull();
    expect(rowAt).toBeGreaterThanOrEqual(sidesAt!);
    // Let the reads that wait go too, then say what went when.
    await act(() => new Promise((done) => setTimeout(done, 3000)));
    report(`first visit, ${delay} ms`);
    // Only the desk, the first page and the sides go before the rows;
    // everything else follows them.
    expect(beforeList()).toEqual([
      "/v1/lead-desk",
      "/v1/lead-desk/sides?scope=team",
      "/v1/lead-desk/leads?scope=team&side=inbound&view=to_call",
    ]);
    // The rest still goes, once each. The profile may go twice on a slow
    // machine (the first-run check and the frame read it at different
    // moments; seen only on CI, release PR 799): not a read the rows wait for.
    expect(reads.length).toBeGreaterThan(20);
    expect(repeatedReads()).toEqual([]);
  },
  30_000,
);

it.each([20, 400])(
  "counts the reads before the first lead row on a return (this device kept the desk and list; answers in %i ms)",
  async (delay) => {
    // The visit before: the desk, the list and the sides are kept here.
    await open({ delay: 0 });
    await unmount?.();
    unmount = null;
    vi.unstubAllEnvs();
    vi.resetModules();
    reads = [];
    window.sessionStorage.clear();
    const { act } = await open({ delay });
    expect(rowShown()).toBe(true);
    await act(() => new Promise((done) => setTimeout(done, 3000)));
    report(`return, ${delay} ms`);
    // This device's last rows are drawn before anything is asked; then the
    // desk and the list are read again quietly.
    expect(before()).toEqual([]);
    expect(reads.map((read) => read.path)).toEqual(
      expect.arrayContaining([
        "/v1/lead-desk",
        "/v1/lead-desk/leads?scope=team&side=inbound&view=to_call",
      ]),
    );
    expect(repeatedReads()).toEqual([]);
  },
  30_000,
);

it("without the sides' numbers draws no guess, then both sides, and never waits for the stages, the team or the pipelines", async () => {
  const { shownAfter } = await open({
    delay: 20,
    hold: [
      "/v1/lead-desk/sides",
      "/v1/lead-desk/journey",
      "/v1/lead-desk/team",
      "/v1/lead-desk/pipelines",
    ],
  });
  expect(rowShown()).toBe(true);
  // Which side this person's Leads opens on is not known (26 Dec 2026): the
  // outline, then both sides together, never one side by the network's speed.
  expect(shownAfter).toBeGreaterThanOrEqual(7500);
  expect(reads.map((read) => read.path)).toContain(
    "/v1/lead-desk/leads?scope=team&view=to_call",
  );
}, 30_000);
