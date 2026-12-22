// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ListView } from "./list-view";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/link", () => ({
  default: ({ children }: { children: unknown }) => children,
}));
vi.mock("../notice-center", () => ({
  notify: vi.fn(),
  dismissNotice: () => undefined,
}));

// Report #27, 26 Oct 2026: a list that didn't load says so calmly, and tries again.
let host: HTMLDivElement;
let root: Root;
let down: boolean;
beforeEach(() => {
  down = true;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => {
      if (down) throw new TypeError("Failed to fetch");
      return Response.json({
        schema: "lead-desk/1",
        leads: [],
        total: 0,
        next_offset: null,
      });
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const settle = () =>
  act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });

it("a list that didn't load offers Try again, which asks once more", async () => {
  await act(async () =>
    root.render(
      <ListView
        canManage
        stage="open"
        stageLabel="Open"
        scope="team"
        query=""
        onOpen={() => undefined}
        version={0}
        onAdd={() => undefined}
      />,
    ),
  );
  await settle();
  const status = host.querySelector(
    '[role="status"]:not([aria-label="Lead sync"])',
  );
  expect(status?.textContent).toContain("Sales XRay isn't answering");
  expect(status?.textContent).toContain("Your leads are safe.");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  const retry = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Try again",
  );
  expect(retry).toBeDefined();

  down = false;
  await act(async () => retry!.click());
  await settle();
  expect(host.textContent).not.toContain("Your leads are safe.");
  expect(host.textContent).toContain("No leads yet");
});

// 360 light, 22 Dec 2026: the card said "Try again" three times without
// internet, and offered it to someone who may not see the leads.
it("says Try again once, and not at all to someone who may not see these leads", async () => {
  const show = (version: number) =>
    act(async () =>
      root.render(
        <ListView
          canManage={false}
          stage="open"
          stageLabel="Open"
          scope="mine"
          query=""
          onOpen={() => undefined}
          version={version}
          onAdd={() => undefined}
        />,
      ),
    );
  await show(0);
  await settle();
  expect(host.textContent?.match(/try again/gi)).toHaveLength(1);

  vi.mocked(fetch).mockImplementation(async () =>
    Response.json({ detail: "You can't see these leads." }, { status: 403 }),
  );
  await show(1);
  await settle();
  expect(host.textContent).toContain("You can't see these leads.");
  expect(host.textContent).toContain("Ask your manager");
  expect(host.textContent).not.toMatch(/try again/i);
});

it("asks again after a workspace change even when the list filters are identical", async () => {
  down = false;
  const render = (workspace: string) =>
    act(async () =>
      root.render(
        <ListView
          canManage
          stage="open"
          stageLabel="Open"
          scope="team"
          query=""
          onOpen={() => undefined}
          version={0}
          layoutOwner={workspace}
        />,
      ),
    );
  await render("fictional-cedar");
  await settle();
  expect(fetch).toHaveBeenCalledTimes(1);
  let answer!: (response: Response) => void;
  vi.mocked(fetch).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  await render("fictional-maple");
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[aria-label="Loading leads"]')).not.toBeNull();
  await act(async () =>
    answer(Response.json({ leads: [], total: 0, next_offset: null })),
  );
  await settle();
  expect(host.querySelector('[aria-label="Loading leads"]')).toBeNull();
});
