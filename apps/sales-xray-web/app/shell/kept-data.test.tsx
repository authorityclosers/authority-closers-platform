import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { announceWorkspaceChange } from "../workspace-change";
import {
  changeKept,
  dropKept,
  FORGET_WAIT_MS,
  forgetKept,
  keepData,
  KEPT_FOR_MS,
  KEPT_MOST,
  keptNow,
  readKept,
  setKeptStoreForTests,
  useKept,
  warmKept,
  type KeptStore,
} from "./kept-data";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Entry = Awaited<ReturnType<KeptStore["all"]>>[number];
const ASHA = JSON.stringify(["asha", "s1", "demo-homes"]);
const ASHA_ELSEWHERE = JSON.stringify(["asha", "s1", "demo-motors"]);
const RAVI = JSON.stringify(["ravi", "s2", "demo-homes"]);

/** The device: outlives a start of the app. */
let disk: Map<string, Entry>;
const device = (): KeptStore => ({
  all: async () => [...disk.values()],
  put: async (entry) => {
    disk.set(`${entry.owner} ${entry.name}`, entry);
  },
  drop: async (entries) => {
    for (const entry of entries) disk.delete(`${entry.owner} ${entry.name}`);
  },
  clear: async () => disk.clear(),
});
/** The app closed and opened again: memory gone, the device as it was. */
const restart = () => setKeptStoreForTests(device());

beforeEach(() => {
  disk = new Map();
  restart();
});
afterEach(() => setKeptStoreForTests(null));

it("shows a screen's last answer at once, and after the app starts again", async () => {
  expect(keptNow(ASHA, "home")).toBeNull();
  keepData(ASHA, "home", { calls: 12 });
  expect(keptNow(ASHA, "home")).toEqual({ calls: 12 });
  restart();
  expect(keptNow(ASHA, "home")).toBeNull();
  expect(await readKept(ASHA, "home")).toEqual({ calls: 12 });
  expect(keptNow(ASHA, "home")).toEqual({ calls: 12 });
});

it("never shows it to another person or in another company, and deletes it for them", async () => {
  keepData(ASHA, "home", { calls: 12 });
  expect(keptNow(RAVI, "home")).toBeNull();
  expect(keptNow(ASHA_ELSEWHERE, "home")).toBeNull();
  expect(keptNow(null, "home")).toBeNull();
  restart();
  expect(await readKept(RAVI, "home")).toBeNull();
  await Promise.resolve();
  expect(disk.size).toBe(0);
});

it("forgets everything at log out and when the company changes", async () => {
  keepData(ASHA, "home", { calls: 12 });
  await forgetKept();
  expect(keptNow(ASHA, "home")).toBeNull();
  expect(disk.size).toBe(0);
  keepData(ASHA, "home", { calls: 13 });
  announceWorkspaceChange("leaving");
  await Promise.resolve();
  expect(keptNow(ASHA, "home")).toBeNull();
  expect(disk.size).toBe(0);
});

it("lets log out go on when the device never answers", async () => {
  vi.useFakeTimers();
  setKeptStoreForTests({ ...device(), clear: () => new Promise(() => {}) });
  keepData(ASHA, "home", { calls: 12 });
  let over = false;
  const forgetting = forgetKept().then(() => {
    over = true;
  });
  expect(keptNow(ASHA, "home")).toBeNull();
  await vi.advanceTimersByTimeAsync(FORGET_WAIT_MS);
  await forgetting;
  expect(over).toBe(true);
  vi.useRealTimers();
});

it("drops a device read that comes back after a log out", async () => {
  keepData(ASHA, "home", { calls: 12 });
  const entries = [...disk.values()];
  let answer: (entries: Entry[]) => void = () => {};
  setKeptStoreForTests({
    ...device(),
    all: () => new Promise((resolve) => (answer = resolve)),
  });
  const reading = warmKept(ASHA);
  await forgetKept();
  answer(entries);
  await reading;
  expect(keptNow(ASHA, "home")).toBeNull();
});

it("counts anything older than a day as nothing, and keeps only the newest", async () => {
  keepData(ASHA, "old", 1, Date.now() - KEPT_FOR_MS - 1);
  expect(keptNow(ASHA, "old")).toBeNull();
  await forgetKept();
  for (let index = 0; index <= KEPT_MOST; index += 1)
    keepData(ASHA, `list:${index}`, index);
  expect(keptNow(ASHA, "list:0")).toBeNull();
  expect(keptNow(ASHA, "list:1")).toBe(1);
  expect(disk.size).toBe(KEPT_MOST);
});

it("gives a screen the value it started with", async () => {
  keepData(ASHA, "home", "yesterday");
  restart();
  const seen: (string | null)[] = [];
  function Screen({ owner }: { owner: string | null }) {
    const last = useKept<string>(owner, "home");
    seen.push(last);
    return <p>{last ?? "waiting"}</p>;
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(<Screen owner={ASHA} />));
  expect(seen[0]).toBeNull();
  expect(host.textContent).toBe("yesterday");
  await act(async () => keepData(ASHA, "home", "now"));
  expect(host.textContent).toBe("yesterday");
  await act(async () => root.render(<Screen owner={RAVI} />));
  expect(host.textContent).toBe("waiting");
  await act(async () => root.unmount());
});

it("changes what is kept once the device has it, as old as it was", async () => {
  const then = Date.now() - 60_000;
  keepData(ASHA, "calls", ["a", "b"], then);
  restart();
  void warmKept(ASHA);
  await changeKept<string[]>("calls", (kept) =>
    kept.filter((id) => id !== "a"),
  );
  expect(keptNow(ASHA, "calls")).toEqual(["b"]);
  expect([...disk.values()]).toMatchObject([{ at: then, value: ["b"] }]);
  await changeKept("never kept", () => ["c"]);
  expect(disk.size).toBe(1);
});

it("lets go of one screen's answers, here and on the device", async () => {
  keepData(ASHA, "home:desk", 1);
  keepData(ASHA, "home:queue", 2);
  keepData(ASHA, "calls:reports", 3);
  restart();
  void warmKept(ASHA);
  await dropKept("home:");
  expect(keptNow(ASHA, "home:desk")).toBeNull();
  expect(keptNow(ASHA, "calls:reports")).toBe(3);
  expect([...disk.values()].map(({ name }) => name)).toEqual(["calls:reports"]);
});
