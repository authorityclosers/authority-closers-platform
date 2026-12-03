/** First-time lesson missions must be saved before the focus route can activate them. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { COPY } from "./copy";
import { LessonScreen } from "./lesson-screen";
import { primeLessons, resetLessons } from "./lessons";
import { loadProgress, resetProgress, useProgress } from "./progress";
import { SELLER_LESSONS } from "./test-lessons";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const notices = vi.hoisted(() => [] as { action: { run: () => void } }[]);
vi.mock("../notice-center", () => ({
  notify: (notice: { action: { run: () => void } }) => notices.push(notice),
}));

let host: HTMLDivElement;
let root: Root;
let ticked: boolean;
let active: boolean;
let progressStatus: number;
let focusStatus: number;
let writes: string[];
let releaseSave: (() => void) | undefined;
let holdSave: boolean;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const progress = () => ({ saved: [], missions: ticked ? ["PB03"] : [] });
const growth = () => ({
  max_active: 6,
  active: active ? ["PB03"] : [],
  missions: ticked
    ? [
        {
          question_id: "PB03",
          title: "Fictional price lesson",
          mission: "Fictional next-call mission",
          ticked,
          active,
          done_calls: 0,
          not_done_calls: 0,
        },
      ]
    : [],
});

function Screen() {
  return (
    <LessonScreen
      id="PB03"
      progress={useProgress()}
      picked={0}
      tried={[]}
      onPick={() => {}}
      deepOpen={false}
      onDeep={() => {}}
      open={() => {}}
      back={() => {}}
    />
  );
}

beforeEach(async () => {
  resetProgress();
  resetLessons();
  primeLessons(SELLER_LESSONS);
  notices.length = 0;
  ticked = active = holdSave = false;
  progressStatus = focusStatus = 200;
  writes = [];
  releaseSave = undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace("/v1/sales-xray/ask-dipak", "");
      if (path === "/growth") return json(growth());
      if (path === "/progress") return json(progress());
      const body = JSON.parse(String(init?.body));
      if (path === "/progress/PB03") {
        writes.push(`save:${body.on}`);
        if (holdSave)
          await new Promise<void>((resolve) => {
            releaseSave = resolve;
          });
        if (progressStatus !== 200) return json({}, progressStatus);
        ticked = body.on;
        // The real progress route deactivates an unticked mission as well.
        if (!ticked) active = false;
        return json(progress());
      }
      if (path === "/focus/PB03") {
        writes.push(`focus:${body.active}`);
        if (focusStatus !== 200)
          return json({ detail: "Fictional focus failure" }, focusStatus);
        if (body.active && !ticked)
          return json({ detail: "Tick this mission first" }, 422);
        active = body.active;
        return json(growth());
      }
      throw new Error(`Unexpected request: ${path}`);
    }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    await loadProgress();
    root.render(<Screen />);
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const button = (label: string) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const click = async (label: string) => {
  await act(async () => button(label).click());
};
const finishSave = async () => {
  await act(async () => releaseSave!());
};

it("waits for a delayed first save before activating and blocks another tap", async () => {
  holdSave = true;
  await click(COPY.markMission);
  expect(writes).toEqual(["save:true"]);
  expect(active).toBe(false);
  expect(button(COPY.undoMission).disabled).toBe(true);
  await click(COPY.undoMission);
  expect(writes).toEqual(["save:true"]);
  await finishSave();
  expect(writes).toEqual(["save:true", "focus:true"]);
  expect(active).toBe(true);
  expect(notices).toHaveLength(0);
  expect(button(COPY.undoMission).disabled).toBe(false);
});

it("does not activate after a failed save; retry saves and activates together", async () => {
  progressStatus = 503;
  await click(COPY.markMission);
  expect(writes).toEqual(["save:true"]);
  expect(ticked).toBe(false);
  expect(active).toBe(false);
  expect(button(COPY.markMission).disabled).toBe(false);
  expect(notices).toHaveLength(1);
  progressStatus = 200;
  await act(async () => notices[0].action.run());
  expect(writes).toEqual(["save:true", "save:true", "focus:true"]);
  expect(ticked).toBe(true);
  expect(active).toBe(true);
});

it("offers a retry when activation fails after the mission was saved", async () => {
  focusStatus = 503;
  await click(COPY.markMission);
  expect(ticked).toBe(true);
  expect(active).toBe(false);
  expect(notices).toHaveLength(1);
  focusStatus = 200;
  await act(async () => notices[0].action.run());
  expect(active).toBe(true);
  expect(writes).toEqual([
    "save:true",
    "focus:true",
    "save:true",
    "focus:true",
  ]);
});

it("keeps a saved mission and the existing explanation when active capacity is full", async () => {
  focusStatus = 409;
  await click(COPY.markMission);
  expect(ticked).toBe(true);
  expect(active).toBe(false);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    COPY.missionFull,
  );
  expect(notices).toHaveLength(0);
  expect(button(COPY.undoMission).disabled).toBe(false);
});

it("serializes undo after a successful activation, keeping the control disabled while saving", async () => {
  await click(COPY.markMission);
  expect(active).toBe(true);
  holdSave = true;
  await click(COPY.undoMission);
  expect(writes).toEqual(["save:true", "focus:true", "save:false"]);
  expect(button(COPY.markMission).disabled).toBe(true);
  await click(COPY.markMission);
  expect(writes).toHaveLength(3);
  await finishSave();
  expect(writes).toEqual([
    "save:true",
    "focus:true",
    "save:false",
    "focus:false",
  ]);
  expect(ticked).toBe(false);
  expect(active).toBe(false);
  expect(button(COPY.markMission).disabled).toBe(false);
});

it("leaves an active mission active when undo cannot be saved, then retries the full undo", async () => {
  await click(COPY.markMission);
  progressStatus = 503;
  await click(COPY.undoMission);
  expect(writes).toEqual(["save:true", "focus:true", "save:false"]);
  expect(ticked).toBe(true);
  expect(active).toBe(true);
  expect(notices).toHaveLength(1);
  progressStatus = 200;
  await act(async () => notices[0].action.run());
  expect(writes.slice(-2)).toEqual(["save:false", "focus:false"]);
  expect(ticked).toBe(false);
  expect(active).toBe(false);
});
