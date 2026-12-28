import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { fictionalCoaching } from "../coaching/coaching.fixture";
import { NEW_COMPANY_PATH } from "../welcome/setup-state";
import { resetHomeReads } from "./home-load";
import { PersonalHome } from "./personal-home";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
const reads = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.useFakeTimers();
  resetHomeReads();
  reads.mockReset();
  vi.stubGlobal("fetch", reads);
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

const draw = (completed: number) =>
  act(async () =>
    root.render(
      <PersonalHome
        summary={{
          total: completed,
          completed,
          processing: 0,
          needsAttention: 2,
        }}
        activity={null}
        recent={[]}
        viewerId="person-1"
        reading={false}
        onRetry={() => {}}
      />,
    ),
  );
const plate = (key: string) =>
  host.querySelector(`[data-plate="${key}"]:not([hidden])`);
const later = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(600);
  });

it("reads what to practise once, until there is another report", async () => {
  reads.mockImplementation(async () => Response.json(fictionalCoaching));
  await draw(3);
  // Its place is there before its words.
  expect(plate("practice")).not.toBeNull();
  await later();
  expect(plate("practice")?.textContent).toContain(
    fictionalCoaching.focus!.label,
  );
  expect(plate("practice")?.querySelector("a")?.getAttribute("href")).toBe(
    "/coaching",
  );
  await act(async () => root.render(null));
  await draw(3);
  await later();
  expect(reads).toHaveBeenCalledTimes(1);
  await draw(4);
  await later();
  expect(reads).toHaveBeenCalledTimes(2);
});

it("keeps the way to practice when it did not load", async () => {
  reads.mockImplementation(async () => new Response("{}", { status: 503 }));
  await draw(3);
  await later();
  expect(plate("practice")?.textContent).toContain("Your practice");
  expect(plate("practice")?.querySelector("a")).not.toBeNull();
});

it("asks nothing about practice before the first report", async () => {
  await draw(0);
  await later();
  expect(plate("practice")).toBeNull();
  expect(reads).not.toHaveBeenCalled();
});

it("opens making a company", async () => {
  await draw(0);
  expect(plate("company")?.querySelector("a")?.getAttribute("href")).toBe(
    NEW_COMPANY_PATH,
  );
});
