// @vitest-environment happy-dom
import { act, Activity } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

const {
  HomeLoadWatch,
  homeKept,
  resetHomeReads,
  retryHome,
  useHomeBefore,
  useHomeRead,
} = await import("./home-load");
const { announceWorkspaceChange } = await import("../workspace-change");
const { setKeptStoreForTests } = await import("../shell/kept-data");
type KeptStore = import("../shell/kept-data").KeptStore;
const { WorkspaceAccessContext } = await import("../workspace-access");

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

// 23 Dec 2026: every start of the app drew outlines until the server answered.
type Kept = Awaited<ReturnType<KeptStore["all"]>>[number];
const ASHA = { personId: "asha", sessionId: "s1", tenantId: "demo-homes" };
/** What the device holds: it outlives a start of the app. */
let disk: Map<string, Kept>;
/** The app closed and opened again: memory gone, the device as it was. */
function restart() {
  resetHomeReads();
  setKeptStoreForTests({
    all: async () => [...disk.values()],
    put: async (entry) => {
      disk.set(`${entry.owner} ${entry.name}`, entry);
    },
    drop: async (entries) => {
      for (const { owner, name } of entries) disk.delete(`${owner} ${name}`);
    },
    clear: async () => disk.clear(),
  });
}
/** Overdue follow-ups, a number Home keeps. */
function Overdue({ read }: { read: () => Promise<unknown> }) {
  const { value, failed } = useHomeRead("overdue:team", read);
  return (
    <p data-failed={failed || undefined}>
      {value === null ? "…" : JSON.stringify(value)}
    </p>
  );
}
const open = (who: typeof ASHA | null, read: () => Promise<unknown>) =>
  act(async () =>
    root.render(
      <WorkspaceAccessContext.Provider
        value={{
          status: "ready",
          authenticated: true,
          context: who,
          retry: () => undefined,
        }}
      >
        <HomeLoadWatch />
        <Overdue read={read} />
      </WorkspaceAccessContext.Provider>,
    ),
  );
const close = () => act(async () => root.render(null));
const onItsWay = () => new Promise<never>(() => undefined);

describe("a new start of the app", () => {
  beforeEach(() => {
    vi.setSystemTime(new Date("2026-12-23T18:00:00+05:30"));
    disk = new Map();
    restart();
  });
  afterEach(() => setKeptStoreForTests(null));

  it("draws the last numbers before any answer, then the new ones", async () => {
    await open(ASHA, async () => 12);
    await close();
    restart();
    let land: (value: number) => void = () => undefined;
    await open(ASHA, () => new Promise<number>((resolve) => (land = resolve)));
    expect(host.textContent).toBe("12");
    await act(async () => land(15));
    expect(host.textContent).toBe("15");
  });

  it.each([
    ["person", { ...ASHA, personId: "ravi" }],
    ["session", { ...ASHA, sessionId: "s2" }],
    ["company", { ...ASHA, tenantId: "demo-motors" }],
  ])("never shows them to another %s", async (_, other) => {
    await open(ASHA, async () => 12);
    await close();
    // Signed in again in place, then after a new start.
    await open(other, onItsWay);
    expect(host.textContent).toBe("…");
    await close();
    restart();
    await open(other, onItsWay);
    expect(host.textContent).toBe("…");
    await act(async () => undefined);
    expect(disk.size).toBe(0);
  });

  it("never shows an earlier India day's numbers", async () => {
    vi.setSystemTime(new Date("2026-12-23T23:50:00+05:30"));
    await open(ASHA, async () => 12);
    // Left open past midnight in India: the next round waits for today's.
    vi.setSystemTime(new Date("2026-12-24T00:05:00+05:30"));
    await open(ASHA, onItsWay);
    await act(async () => retryHome());
    expect(host.textContent).toBe("…");
    await close();
    // Closed and opened again: the same.
    restart();
    await open(ASHA, onItsWay);
    expect(host.textContent).toBe("…");
  });

  // 25 Dec 2026: the morning's first start drew outlines over all of Home.
  it("opens a new day with what is not about today, and says from when it is", async () => {
    vi.setSystemTime(new Date("2026-12-23T18:40:00+05:30"));
    const Part = ({ at, read }: { at: string; read: typeof onItsWay }) => {
      const { value } = useHomeRead<number>(at, read);
      return <i>{`${at}=${value ?? "…"} `}</i>;
    };
    const home = (reads: Record<string, () => Promise<unknown>>) =>
      act(async () =>
        root.render(
          <WorkspaceAccessContext.Provider
            value={{
              status: "ready",
              authenticated: true,
              context: ASHA,
              retry: () => undefined,
            }}
          >
            <Before />
            {Object.entries(reads).map(([at, read]) => (
              <Part key={at} at={at} read={read as typeof onItsWay} />
            ))}
          </WorkspaceAccessContext.Provider>,
        ),
      );
    function Before() {
      const at = useHomeBefore();
      return <b>{at === null ? "now " : `${new Date(at).toISOString()} `}</b>;
    }
    await home({
      "money:all": async () => 40,
      "revenue:team": async () => 9,
      "effort:1": async () => 12,
    });
    await close();
    restart();
    vi.setSystemTime(new Date("2026-12-24T09:00:00+05:30"));
    let land: (value: number) => void = () => undefined;
    const waits = () => new Promise<number>((resolve) => (land = resolve));
    await home({
      "money:all": waits,
      "revenue:team": async () => 10,
      "effort:1": onItsWay,
    });
    // The money open stands; yesterday's calls are never today's.
    expect(host.textContent).toBe(
      "2026-12-23T13:10:00.000Z money:all=40 revenue:team=10 effort:1=… ",
    );
    await act(async () => land(41));
    expect(host.textContent).toBe(
      "now money:all=41 revenue:team=10 effort:1=… ",
    );
    await close();
    restart();
    // Another month's revenue is never this month's.
    vi.setSystemTime(new Date("2026-12-31T23:00:00+05:30"));
    await home({ "revenue:team": async () => 11 });
    await close();
    restart();
    vi.setSystemTime(new Date("2027-01-01T08:00:00+05:30"));
    await home({ "revenue:team": onItsWay });
    expect(host.textContent).toBe("now revenue:team=… ");
  });

  it("puts them away once the server says they are no longer theirs to see", async () => {
    await open(ASHA, async () => 12);
    await close();
    restart();
    await open(ASHA, () => Promise.reject({ status: 403 }));
    expect(host.textContent).toBe("…");
    await close();
    // Nor does the next start draw them.
    restart();
    await open(ASHA, onItsWay);
    expect(host.textContent).toBe("…");
  });

  it("says when the numbers behind them didn't load", async () => {
    await open(ASHA, async () => 12);
    await close();
    restart();
    await open(ASHA, () => Promise.reject(new Error("offline")));
    expect(host.textContent).toBe("12");
    expect(host.querySelector("[data-failed]")).not.toBeNull();
    await act(async () => vi.advanceTimersByTime(8_000));
    expect(mocks.notices.at(-1)?.title).toBe("Some numbers didn\u2019t load");
  });

  it("keeps an answer that came before the app knew who is here", async () => {
    const read = async () => 12;
    await open(null, read);
    expect(disk.size).toBe(0);
    await open(ASHA, read);
    await close();
    restart();
    await open(ASHA, onItsWay);
    expect(host.textContent).toBe("12");
  });

  it("lets an answer of nothing replace the number before it", async () => {
    await open(ASHA, async () => 12);
    await close();
    await open(ASHA, async () => null);
    expect(host.textContent).toBe("…");
    await close();
    restart();
    await open(ASHA, onItsWay);
    expect(host.textContent).toBe("…");
  });

  it("writes no full phone number on the device", async () => {
    await open(ASHA, async () => ({
      name: "00000 12345",
      phone: "+910000012345",
    }));
    expect(disk.size).toBe(1);
    expect(JSON.stringify([...disk.values()])).not.toMatch(/00000 ?12345/);
  });
});
