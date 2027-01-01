import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ModelWorld, type ModelWorldProps } from "./model-world";
import type { StageOptions } from "./stage";

const stage = vi.hoisted(() => ({
  started: [] as StageOptions[],
  shown: [] as unknown[],
  stopped: 0,
}));
vi.mock("./stage", () => ({
  startStage: async (options: StageOptions) => {
    stage.started.push(options);
    options.onReady();
    return {
      show: (next: unknown) => stage.shown.push(next),
      stop: () => (stage.stopped += 1),
    };
  },
}));

let root: Root;
let host: HTMLElement;
const show = (props: ModelWorldProps) =>
  act(async () => root.render(<ModelWorld {...props} />));
const wait = (ms: number) =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const model = () => host.querySelector("[data-model]")!;
const pictures = () =>
  [...host.querySelectorAll("image")].map((image) =>
    image.getAttribute("href")!.replace(/^.*\/|\.webp.*$/g, ""),
  );
const load = () =>
  act(async () => {
    host
      .querySelector("image[class*=picture]")!
      .dispatchEvent(new Event("load"));
  });
const phone = (reduced: boolean) => {
  vi.stubGlobal("WebGL2RenderingContext", class {});
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(stage, { started: [], shown: [], stopped: 0 });
  document.documentElement.dataset.theme = "dark";
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  sessionStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("shows only the still with reduced motion, with the words on it", async () => {
  phone(true);
  await show({ world: null, stage: "nothing", name: "Neelmoti Homes" });
  expect(pictures()).toEqual(["empty-dark"]);
  await load();
  await show({
    world: "property",
    stage: "price",
    name: "Neelmoti Homes",
    price: "₹45 lakh",
  });
  // The picture before stays until the next one is here.
  expect(pictures()).toEqual(["empty-dark", "property-chosen-dark"]);
  expect(host.textContent).toBe("");
  await load();
  expect(pictures()).toEqual(["property-chosen-dark", "plate-dark"]);
  expect(host.textContent).toContain("₹45 lakh");
  await wait(5_000);
  expect(stage.started).toHaveLength(0);
  expect(model().getAttribute("data-model")).toBe("still");
});

it("has no plate without a price and moves the flag to the good call", async () => {
  phone(true);
  await show({ world: "solar", stage: "ready", flag: 3 });
  await load();
  expect(pictures()).toEqual(["solar-ready-dark", "flag-dark"]);
  const flag = [...host.querySelectorAll("image")].at(-1)!;
  expect(Number(flag.getAttribute("x"))).toBeGreaterThan(10);
});

it("starts the live scene later, tells it each answer, loads no more stills", async () => {
  phone(false);
  await show({ world: null, stage: "nothing" });
  expect(stage.started).toHaveLength(0);
  await wait(400);
  expect(stage.started).toHaveLength(1);
  expect(model().getAttribute("data-model")).toBe("live");
  await show({ world: "loans", stage: "chosen" });
  expect(stage.shown.at(-1)).toMatchObject({ world: "loans", step: "chosen" });
  expect(pictures()).toEqual(["empty-dark"]);
});

it("goes back to the still by itself and doesn't try again in this visit", async () => {
  phone(false);
  await show({ world: "clinic", stage: "chosen" });
  await wait(400);
  await show({ world: "clinic", stage: "ready" });
  await act(async () => stage.started[0].onGiveUp());
  expect(model().getAttribute("data-model")).toBe("still");
  expect(pictures()).toContain("clinic-ready-dark");
  await act(async () => root.unmount());
  root = createRoot(host);
  await show({ world: "clinic", stage: "ready" });
  await wait(2_000);
  expect(stage.started).toHaveLength(1);
});

it("builds a new scene in the other theme and stops the old one", async () => {
  phone(false);
  await show({ world: "factory", stage: "chosen" });
  await wait(400);
  await act(async () => {
    document.documentElement.dataset.theme = "light";
    await vi.advanceTimersByTimeAsync(400);
  });
  await wait(400);
  expect(stage.stopped).toBe(1);
  expect(stage.started.map(({ theme }) => theme)).toEqual(["dark", "light"]);
});

it("stands still on any phone when asked to, without a flag at -1", async () => {
  phone(false);
  await show({ world: "neutral", stage: "ready", flag: -1, still: true });
  await load();
  expect(pictures()).toEqual(["neutral-ready-dark"]);
  await wait(5_000);
  expect(stage.started).toHaveLength(0);
  expect(model().getAttribute("data-model")).toBe("still");
});
