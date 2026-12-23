// Today's tasks on a Home that stays open from one day into the next.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ListedTask } from "../leads/leads-client";
import { useTodayTasks as useClassicTasks } from "./classic/seller-home";
import { resetHomeReads as resetClassicReads } from "./classic/home-load";
import { resetHomeReads } from "./home-load";
import { useTodayTasks } from "./seller-home";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let asked: number;

const titles = (tasks: ListedTask[] | null) => tasks?.map((task) => task.title);
function Phone() {
  return <p>{titles(useTodayTasks().tasks)}</p>;
}
function Classic() {
  return <p>{titles(useClassicTasks().tasks)}</p>;
}

beforeEach(() => {
  asked = 0;
  resetHomeReads();
  resetClassicReads();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-12-23T18:20:00Z"));
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () => {
      asked += 1;
      const title =
        Date.now() < Date.parse("2026-12-23T18:30:00Z")
          ? "Ring the bank"
          : "Send the plan";
      return Response.json({
        tasks: [{ task_id: title, title, status: "open" }],
        counts: { overdue: 0 },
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
  vi.useRealTimers();
});

it.each([
  ["phone", Phone],
  ["Classic", Classic],
])("reads the new day's tasks after midnight in India: %s", async (_, Home) => {
  const draw = async () => {
    await act(async () => root.render(<Home />));
    await act(async () => new Promise((done) => setTimeout(done, 0)));
  };
  await draw();
  expect(host.textContent).toBe("Ring the bank");
  await draw();
  expect(asked).toBe(1);
  // 00:10 in India: whatever draws Home again brings today's.
  vi.setSystemTime(Date.parse("2026-12-23T18:40:00Z"));
  await draw();
  expect(host.textContent).toBe("Send the plan");
  expect(asked).toBe(2);
});
