// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { talkSent } from "./shell/iphone-tools";
import { TalkRecorder, clock } from "./talk-recorder";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let kept: { id: string; bytes: number; startedMs: number } | null;
let state: string;
let microphone: string;
let calls: string[];

beforeEach(() => {
  kept = null;
  state = "idle";
  microphone = "on";
  calls = [];
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  vi.stubGlobal("webkit", {
    messageHandlers: {
      SXTools: {
        postMessage: async ({ method }: { method: string }) => {
          calls.push(method);
          if (method === "status") return { recorder: true, microphone };
          if (method === "recordStart") state = "recording";
          if (method === "recordStop") {
            state = "idle";
            kept = { id: "one", bytes: 3, startedMs: Date.now() };
          }
          if (method === "recordWaiting") return kept;
          if (method === "recordRead") return { data: btoa("abc"), eof: true };
          if (method === "recordDiscard") kept = null;
          return { state, seconds: 65, level: 0.5 };
        },
      },
    },
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const settle = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 20));
  });
const press = async (name: string) => {
  const button = [...host.querySelectorAll("button")].find((item) =>
    item.textContent?.includes(name),
  );
  expect(button, name).toBeTruthy();
  act(() => button!.click());
  await settle();
};
const draw = async (onFile: (file: File) => void) => {
  act(() =>
    root.render(
      <TalkRecorder owner="me:here" disabled={false} onFile={onFile} />,
    ),
  );
  await settle();
};

it("shows nothing outside the iPhone app", async () => {
  vi.unstubAllGlobals();
  await draw(vi.fn());
  expect(host.innerHTML).toBe("");
});

it("records, hands the file over, and lets it go only when that file has arrived", async () => {
  const onFile = vi.fn();
  await draw(onFile);
  expect(calls).not.toContain("microphone");
  await press("Record a meeting");
  expect(host.textContent).toContain("1:05");
  await press("Done");
  expect(onFile).toHaveBeenCalledTimes(1);
  const file = onFile.mock.calls[0][0] as File;

  await act(() => talkSent(new File(["x"], "another.mp3")));
  expect(calls).not.toContain("recordDiscard");
  expect(host.textContent).toContain("still on this phone");
  await act(() => talkSent(file));
  await settle();
  expect(calls).toContain("recordDiscard");
  expect(host.textContent).toContain("Record a meeting");
});

it("lets it go also when New analysis was left while it went up", async () => {
  const onFile = vi.fn();
  await draw(onFile);
  await press("Record a meeting");
  await press("Done");
  act(() => root.render(null));
  await talkSent(onFile.mock.calls[0][0] as File);
  expect(calls).toContain("recordDiscard");
});

it("offers one left on the phone, and deletes it only after a second tap", async () => {
  kept = { id: "one", bytes: 3, startedMs: Date.now() };
  await draw(vi.fn());
  await press("Delete");
  expect(calls).not.toContain("recordDiscard");
  await press("Keep it");
  await press("Delete");
  await press("Delete");
  expect(calls).toContain("recordDiscard");
  expect(host.textContent).toContain("Record a meeting");
});

it("says that the microphone is off, with the way to Settings", async () => {
  microphone = "off";
  await draw(vi.fn());
  await press("Record a meeting");
  expect(host.textContent).toContain("The microphone is off");
  await press("Open Settings");
  expect(calls).toContain("openSettings");
});

it("writes the time as people do", () => {
  expect([clock(7), clock(760), clock(3729)]).toEqual([
    "0:07",
    "12:40",
    "1:02:09",
  ]);
});
