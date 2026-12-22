import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import manifest from "../manifest";
import {
  RECORDING_KINDS,
  handOverRecording,
  onHandedRecordings,
  takeHandedRecordings,
} from "../report-library/upload-handoff";
import { useComputerWindow } from "./computer-window";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Launch = {
  targetURL?: string;
  files?: { getFile: () => Promise<File> }[];
};

let root: Root;
let host: HTMLElement;
let launch: (value: Launch) => void;
const openPlace = vi.fn();
const badge = { set: vi.fn(), clear: vi.fn() };

function Window({ unread }: { unread: number }) {
  useComputerWindow(unread, openPlace);
  return null;
}
const show = (unread: number) =>
  act(async () => root.render(<Window unread={unread} />));
const installed = (yes: boolean) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: yes && query === "(display-mode: standalone)",
  }));
const file = (name: string) => new File(["sound"], name);

beforeEach(() => {
  host = document.createElement("div");
  root = createRoot(host);
  takeHandedRecordings();
  badge.set.mockResolvedValue(undefined);
  badge.clear.mockResolvedValue(undefined);
  Object.assign(navigator, {
    setAppBadge: badge.set,
    clearAppBadge: badge.clear,
  });
  vi.stubGlobal("launchQueue", {
    setConsumer: (consumer: (value: Launch) => void) => {
      launch = consumer;
    },
  });
  window.history.replaceState(null, "", "/growth");
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  Reflect.deleteProperty(navigator, "setAppBadge");
  Reflect.deleteProperty(navigator, "clearAppBadge");
});

it("carries the unread count on the installed app's icon, and none in a tab or signed out", async () => {
  installed(false);
  await show(4);
  expect(badge.set).not.toHaveBeenCalled();

  installed(true);
  await show(7);
  expect(badge.set).toHaveBeenLastCalledWith(7);
  await show(0);
  expect(badge.clear).toHaveBeenCalledTimes(1);
  await show(2);
  await act(async () => root.render(null));
  expect(badge.clear).toHaveBeenCalledTimes(2);
});

it("takes a recording opened with it to New analysis, in the open window", async () => {
  installed(true);
  await show(0);
  const heard = vi.fn();
  const stop = onHandedRecordings(heard);
  await act(async () =>
    launch({
      targetURL: `${window.location.origin}/analysis/new`,
      files: [
        { getFile: async () => file("first.mp3") },
        { getFile: async () => Promise.reject(new Error("moved")) },
        { getFile: async () => file("second.m4a") },
      ],
    }),
  );
  expect(openPlace).toHaveBeenCalledExactlyOnceWith("/analysis/new");
  expect(heard).toHaveBeenCalledTimes(1);
  expect(takeHandedRecordings().map((taken) => taken.name)).toEqual([
    "first.mp3",
    "second.m4a",
  ]);
  stop();
  handOverRecording(file("third.wav"));
  expect(heard).toHaveBeenCalledTimes(1);
});

it("only comes forward for the icon alone, and goes where its menu says", async () => {
  installed(true);
  await show(0);
  const { origin } = window.location;
  await act(async () => launch({ targetURL: `${origin}/` }));
  await act(async () => launch({ targetURL: `${origin}/growth` }));
  await act(async () => launch({ targetURL: "https://elsewhere.test/leads" }));
  await act(async () => launch({}));
  expect(openPlace).not.toHaveBeenCalled();
  await act(async () => launch({ targetURL: `${origin}/leads?tab=tasks` }));
  expect(openPlace).toHaveBeenCalledExactlyOnceWith("/leads?tab=tasks");
});

it("offers itself for every recording the upload takes", () => {
  const { file_handlers, launch_handler } = manifest();
  const [handler] = file_handlers!;
  expect(handler.action).toBe("/analysis/new");
  const endings = Object.values(handler.accept).flat();
  for (const kind of RECORDING_KINDS)
    expect(endings).toContain(`.${kind.toLowerCase()}`);
  expect(launch_handler).toEqual({ client_mode: ["focus-existing", "auto"] });
});
