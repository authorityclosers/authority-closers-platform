// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { callDate } from "../call-status";
import { unnamedCallName } from "../call-label";
import ScreenError from "../error";
import { keepData, keptNow, setKeptStoreForTests } from "../shell/kept-data";
import { SectionBoundary } from "./section-boundary";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let broken = true;

function Fragile() {
  if (broken) throw new RangeError("Invalid time value");
  return <p>Team calls loaded</p>;
}

beforeEach(() => {
  broken = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

it("leaves one quiet line with Try again, and the rest of the page stays", async () => {
  await act(async () => {
    root.render(
      <>
        <h1>Organisation</h1>
        <SectionBoundary name="Team calls">
          <Fragile />
        </SectionBoundary>
      </>,
    );
  });
  expect(host.querySelector("h1")?.textContent).toBe("Organisation");
  const line = host.querySelector("[data-section-error]");
  expect(line?.getAttribute("data-section-error")).toBe("Team calls");
  expect(line?.textContent).toContain("Team calls couldn't be shown.");
  expect(line?.textContent).toContain("The rest of this page is up to date.");
  // The dev site names the fault.
  expect(line?.textContent).toContain("RangeError: Invalid time value");

  broken = false;
  await act(async () => host.querySelector("button")?.click());
  expect(host.textContent).toContain("Team calls loaded");
  expect(host.querySelector("[data-section-error]")).toBeNull();
});

it("starts again when its reset key changes (a new page)", async () => {
  const render = (key: string) =>
    root.render(
      <SectionBoundary
        name="This screen"
        note="Your calls are safe."
        resetKey={key}
      >
        <Fragile />
      </SectionBoundary>,
    );
  await act(async () => render("/calls"));
  expect(host.textContent).toContain("Your calls are safe.");
  broken = false;
  await act(async () => render("/dashboard"));
  expect(host.textContent).toContain("Team calls loaded");
});

it("never throws on a date a server sent wrong", () => {
  expect(callDate("yesterday")).toBe("Date unknown");
  expect(unnamedCallName("")).toBe("Sales call");
  expect(unnamedCallName("2026-10-09T10:15:00Z")).toMatch(/^Sales call · /);
});

it("lets go of what this device keeps when a screen breaks on it, so the next try reads afresh", async () => {
  const cleared = vi.fn(async () => undefined);
  setKeptStoreForTests({
    all: async () => [],
    put: async () => undefined,
    drop: async () => undefined,
    clear: cleared,
  });
  const OWNER = JSON.stringify(["asha", "s1", "demo-homes"]);
  // Whole outside, damaged inside.
  const Total = () => {
    const kept = keptNow<{ rows: { count: number }[] }>(OWNER, "growth:7");
    return <p>{kept ? kept.rows[0].count.toFixed(0) : "Read afresh"}</p>;
  };
  try {
    keepData(OWNER, "growth:7", { rows: [null] });
    await act(async () =>
      root.render(
        <SectionBoundary name="Growth">
          <Total />
        </SectionBoundary>,
      ),
    );
    expect(host.querySelector("[data-section-error]")).not.toBeNull();
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).toBe("Read afresh");
    expect(cleared).toHaveBeenCalledTimes(1);

    // A whole screen: gone before "Ring again" is even tapped.
    keepData(OWNER, "growth:7", { rows: [null] });
    await act(async () =>
      root.render(
        <ScreenError error={new Error("fictional")} reset={() => {}} />,
      ),
    );
    expect(keptNow(OWNER, "growth:7")).toBeNull();
    expect(cleared).toHaveBeenCalledTimes(2);

    // A release that replaced the app's files says nothing about the copies.
    keepData(OWNER, "growth:7", { rows: [] });
    await act(async () =>
      root.render(
        <ScreenError
          key="files"
          error={Object.assign(new Error("Failed to load chunk /a.js"), {
            name: "ChunkLoadError",
          })}
          reset={() => {}}
        />,
      ),
    );
    expect(keptNow(OWNER, "growth:7")).not.toBeNull();
  } finally {
    setKeptStoreForTests(null);
  }
});
