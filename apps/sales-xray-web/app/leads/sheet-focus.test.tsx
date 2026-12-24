// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { resetBackCloseForTests } from "../ui/back-close";
import { Sheet } from "../ui/sheet";
import { ActionSheet } from "./action-sheet";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetBackCloseForTests();
  vi.useRealTimers();
});

const press = (words: string) =>
  act(async () => {
    const item = [
      ...document.querySelectorAll<HTMLButtonElement>("button"),
    ].find((one) => one.textContent === words)!;
    item.focus();
    item.click();
    await vi.advanceTimersByTimeAsync(500);
  });

/** As the lead's page does: More, then a row of it opens the next sheet, which
 *  the page takes away when it closes. */
function Page({ kind }: { kind: "sheet" | "action" }) {
  const [more, setMore] = useState(false);
  const [task, setTask] = useState(false);
  const Next = kind === "sheet" ? Sheet : ActionSheet;
  return (
    <>
      <button type="button" onClick={() => setMore(true)}>
        More
      </button>
      <button type="button" onClick={() => setTask(true)}>
        Task
      </button>
      <Sheet open={more} title="More" onClose={() => setMore(false)}>
        <button
          type="button"
          onClick={() => {
            setMore(false);
            setTask(true);
          }}
        >
          Add task
        </button>
      </Sheet>
      {task ? (
        <Next open title="Add task" onClose={() => setTask(false)}>
          <button type="button" onClick={() => setTask(false)}>
            Done
          </button>
        </Next>
      ) : null}
    </>
  );
}

it.each(["sheet", "action"] as const)(
  "gives focus back when an open one is taken off the page (%s)",
  async (kind) => {
    await act(async () => root.render(<Page kind={kind} />));
    await press("Task");
    await press("Done");
    expect(document.querySelector("dialog[open]")).toBeNull();
    expect(document.activeElement?.textContent).toBe("Task");
  },
);

it.each(["sheet", "action"] as const)(
  "gives focus back to More when a row of More opened it (%s)",
  async (kind) => {
    await act(async () => root.render(<Page kind={kind} />));
    await press("More");
    await press("Add task");
    await press("Done");
    expect(document.querySelector("dialog[open]")).toBeNull();
    expect(document.activeElement?.textContent).toBe("More");
  },
);
