import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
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
import { LaunchKeeper } from "./launch-keeper";

const router = { push: vi.fn() };
const Keeper = () => (
  <AppRouterContext.Provider value={router as never}>
    <LaunchKeeper />
  </AppRouterContext.Provider>
);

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
const setConsumer = vi.fn((consumer: (value: Launch) => void) => {
  launch = consumer;
});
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
  vi.stubGlobal("launchQueue", { setConsumer });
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

it("hands a lead's own link on whole, with what stands after the #", async () => {
  installed(true);
  const assign = vi
    .spyOn(window.location, "assign")
    .mockImplementation(() => {});
  await show(0);
  const { origin } = window.location;
  // From another page, and to the page on screen.
  for (const place of ["/leads#lead=l-1", "/growth#lead=l-1"]) {
    await act(async () => launch({ targetURL: origin + place }));
    expect(assign).toHaveBeenLastCalledWith(origin + place);
  }
  expect(openPlace).not.toHaveBeenCalled();
  assign.mockRestore();
});

it("also opens what was asked for while a page without the app frame shows", async () => {
  installed(true);
  await act(async () => root.render(<Keeper />));
  const { origin } = window.location;
  await act(async () => launch({ targetURL: `${origin}/` }));
  expect(router.push).not.toHaveBeenCalled();
  await act(async () =>
    launch({
      targetURL: `${origin}/analysis/new`,
      files: [{ getFile: async () => file("first.mp3") }],
    }),
  );
  expect(router.push).toHaveBeenCalledExactlyOnceWith("/analysis/new");
  expect(takeHandedRecordings().map((taken) => taken.name)).toEqual([
    "first.mp3",
  ]);
});

it("leaves it to the app frame while that is on screen", async () => {
  installed(true);
  const place = `${window.location.origin}/leads?tab=tasks`;
  const both = (frame: boolean) =>
    act(async () =>
      root.render(
        <>
          {frame ? <Window unread={0} /> : null}
          <Keeper />
        </>,
      ),
    );
  await both(true);
  await act(async () => launch({ targetURL: place }));
  expect(openPlace).toHaveBeenCalledExactlyOnceWith("/leads?tab=tasks");
  expect(router.push).not.toHaveBeenCalled();

  // The frame has gone, as on the sign-in page: the root layout's own takes over.
  await both(false);
  await act(async () => launch({ targetURL: place }));
  expect(openPlace).toHaveBeenCalledTimes(1);
  expect(router.push).toHaveBeenCalledExactlyOnceWith("/leads?tab=tasks");

  await both(true);
  await act(async () => launch({ targetURL: place }));
  expect(openPlace).toHaveBeenCalledTimes(2);
  expect(router.push).toHaveBeenCalledTimes(1);
});

it("has nothing to do with a browser tab or a phone app", async () => {
  installed(false);
  await act(async () => root.render(<Keeper />));
  expect(setConsumer).not.toHaveBeenCalled();
  await act(async () => root.render(null));

  installed(true);
  document.documentElement.setAttribute("data-sx-app", "");
  await act(async () => root.render(<Keeper />));
  document.documentElement.removeAttribute("data-sx-app");
  expect(setConsumer).not.toHaveBeenCalled();
  await act(async () => root.render(null));

  vi.stubGlobal("launchQueue", undefined);
  await act(async () => root.render(<Keeper />));
  expect(router.push).not.toHaveBeenCalled();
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
