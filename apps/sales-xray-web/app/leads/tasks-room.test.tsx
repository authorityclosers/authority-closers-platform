// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { TasksWait } from "./leads-skeleton";
import { useKeepTasksRoom } from "./tasks-room";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  window.localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const lists = () =>
  [...host.querySelectorAll<HTMLElement>('[class*="taskList"]')].map((list) => [
    list.childElementCount,
    list.style.height,
  ]);

it("waits with one short list the first time", async () => {
  await act(async () => root.render(<TasksWait />));
  expect(lists()).toEqual([[3, "224px"]]);
});

function Page({ rows }: { rows: number[] }) {
  const groups = useRef<HTMLDivElement>(null);
  useKeepTasksRoom(groups, rows.join());
  return (
    <div ref={groups}>
      {rows.map((count, list) => (
        <ol key={list}>
          {Array.from({ length: count }, (_, row) => (
            <li key={row} />
          ))}
        </ol>
      ))}
    </div>
  );
}

it("waits as tall as the lists stood last, a long one no further than a window", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.childElementCount * 80;
    },
  );
  await act(async () => root.render(<Page rows={[2, 20]} />));
  await act(async () => root.render(<TasksWait />));
  expect(lists()).toEqual([
    [2, "160px"],
    [9, "720px"],
  ]);
  // Its columns, as the page counts them.
  expect(host.querySelector("[data-count]")?.getAttribute("data-count")).toBe(
    "2",
  );
});

it("leaves the kept shape alone while the tasks are on their way", async () => {
  window.localStorage.setItem("sx:tasks-room", "1x76");
  await act(async () => root.render(<Page rows={[]} />));
  expect(window.localStorage.getItem("sx:tasks-room")).toBe("1x76");
});

it("waits with one short list where the kept shape cannot be read", async () => {
  window.localStorage.setItem("sx:tasks-room", "of 1 2 3");
  await act(async () => root.render(<TasksWait />));
  expect(lists()).toEqual([[3, "224px"]]);
});
