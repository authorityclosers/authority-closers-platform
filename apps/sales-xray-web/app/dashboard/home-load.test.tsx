// @vitest-environment happy-dom
import { act, Activity } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  notices: [] as Array<{
    id: string;
    title: string;
    action?: { run: () => void };
  }>,
  dismissed: [] as string[],
}));
vi.mock("../notice-center", () => ({
  notify: (notice: {
    id: string;
    title: string;
    action?: { run: () => void };
  }) => mocks.notices.push(notice),
  dismissNotice: (id: string) => mocks.dismissed.push(id),
}));

const { HomeLoadWatch, homeKept, resetHomeReads, retryHome, useHomeRead } =
  await import("./home-load");
const { announceWorkspaceChange } = await import("../workspace-change");

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let answers: Array<() => Promise<number>>;

function Figure() {
  const { value, failed } = useHomeRead("figure", () => answers.shift()!());
  return (
    <p data-failed={failed || undefined}>{value === null ? "…" : value}</p>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  resetHomeReads();
  mocks.notices.length = 0;
  mocks.dismissed.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

// Persona QA, 31 Oct 2026: Home sat on grey boxes for ever when /v1 failed.
it("keeps the last good answer, says so after 8 s, and reads again on Retry", async () => {
  answers = [async () => 12];
  await act(async () =>
    root.render(
      <>
        <HomeLoadWatch />
        <Figure />
      </>,
    ),
  );
  expect(host.textContent).toBe("12");
  // A second mount whose read fails shows the last good answer, not a box.
  await act(async () => root.render(<HomeLoadWatch />));
  answers = [async () => Promise.reject(new Error("offline")), async () => 15];
  await act(async () =>
    root.render(
      <>
        <HomeLoadWatch />
        <Figure />
      </>,
    ),
  );
  expect(host.textContent).toBe("12");
  expect(host.querySelector("[data-failed]")).not.toBeNull();
  // Nothing at once: the card comes after 8 s.
  expect(mocks.notices).toEqual([]);
  await act(async () => vi.advanceTimersByTime(8_000));
  const card = mocks.notices.at(-1)!;
  // It names what is missing (owner, 11 Dec 2026), here a read called figure.
  expect(card.title).toBe("Some numbers didn\u2019t load");
  // Retry reads again; the card goes once all is in.
  await act(async () => card.action!.run());
  expect(host.textContent).toBe("15");
  expect(mocks.dismissed).toContain("home-load");
});

// 22 Dec 2026: Home asked for the same thing twice when two of its parts
// showed it.
it("makes one request for two parts that show the same thing", async () => {
  const signals: AbortSignal[] = [];
  let land: (value: number) => void = () => undefined;
  const read = vi.fn((signal: AbortSignal) => {
    signals.push(signal);
    return new Promise<number>((resolve) => {
      land = resolve;
    });
  });
  const Part = () => <p>{useHomeRead("shared", read).value ?? "…"}</p>;
  await act(async () =>
    root.render(
      <>
        <Part key="a" />
        <Part key="b" />
      </>,
    ),
  );
  expect(read).toHaveBeenCalledTimes(1);
  // One of them leaves: the other still gets its answer.
  await act(async () => root.render(<Part key="b" />));
  expect(signals[0].aborted).toBe(false);
  await act(async () => land(7));
  expect(host.textContent).toBe("7");
  // The next round asks again, once.
  await act(async () => retryHome());
  expect(read).toHaveBeenCalledTimes(2);
  // Nobody is left waiting for it: the request ends.
  await act(async () => root.render(null));
  expect(signals[1].aborted).toBe(true);
});

it("never shows one workspace's answer in another", async () => {
  const lands: Array<(value: number) => void> = [];
  const read = () =>
    new Promise<number>((resolve) => {
      lands.push(resolve);
    });
  const Part = () => <p>{useHomeRead("figure", read).value ?? "…"}</p>;
  await act(async () => root.render(<Part />));
  await act(async () => announceWorkspaceChange("arrived"));
  expect(lands).toHaveLength(2);
  await act(async () => lands[0](3));
  expect(host.textContent).toBe("…");
  expect(homeKept("figure")).toBeNull();
  await act(async () => lands[1](8));
  expect(host.textContent).toBe("8");
});

// 22 Dec 2026: Home stays mounted while another tab is open. Its wait had run
// out on the first visit, so every return said "still loading" at once.
it("waits its own 8 s on every return to a kept Home before it says a word", async () => {
  answers = [async () => 12, () => new Promise<number>(() => undefined)];
  const show = (mode: "visible" | "hidden") =>
    act(async () =>
      root.render(
        <Activity mode={mode}>
          <HomeLoadWatch />
          <Figure />
        </Activity>,
      ),
    );
  await show("visible");
  await act(async () => vi.advanceTimersByTime(9_000));
  expect(mocks.notices).toHaveLength(0);
  await show("hidden");
  await show("visible");
  expect(answers).toHaveLength(0);
  await act(async () => vi.advanceTimersByTime(7_000));
  expect(host.textContent).toBe("12");
  expect(mocks.notices).toHaveLength(0);
  await act(async () => vi.advanceTimersByTime(1_100));
  expect(mocks.notices).toHaveLength(1);
});

// 22 Dec 2026: a number that didn't load on another page, or on the lead type
// shown before, is no gap on Home. The Classic layout's Home keeps its own reads.
const homes = [
  ["Home", await import("./home-load")],
  ["the Classic Home", await import("./classic/home-load")],
] as const;

it.each(homes)(
  "forgets a failed read with the part that asked for it: %s",
  async (_, home) => {
    home.resetHomeReads();
    const Part = ({ at }: { at: string }) => (
      <p>
        {home.useHomeRead(at, async () => {
          if (at === "elsewhere") throw new Error("offline");
          return 4;
        }).value ?? "…"}
      </p>
    );
    await act(async () => root.render(<Part key="elsewhere" at="elsewhere" />));
    expect(host.textContent).toBe("…");
    // Home opens, and everything on it loads.
    await act(async () =>
      root.render(
        <>
          <home.HomeLoadWatch />
          <Part key="home" at="home" />
        </>,
      ),
    );
    await act(async () => vi.advanceTimersByTime(9_000));
    expect(host.textContent).toBe("4");
    expect(mocks.notices).toEqual([]);
  },
);

it.each(homes)(
  "ends the note once the part whose number is missing has gone: %s",
  async (_, home) => {
    home.resetHomeReads();
    const Part = () => (
      <p>
        {home.useHomeRead("figure", async () => {
          throw new Error("offline");
        }).value ?? "…"}
      </p>
    );
    await act(async () =>
      root.render(
        <>
          <home.HomeLoadWatch />
          <Part />
        </>,
      ),
    );
    await act(async () => vi.advanceTimersByTime(8_000));
    expect(mocks.notices).toHaveLength(1);
    mocks.dismissed.length = 0;
    await act(async () => root.render(<home.HomeLoadWatch />));
    expect(mocks.dismissed).toEqual(["home-load"]);
  },
);
