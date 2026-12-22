// @vitest-environment happy-dom
/* eslint-disable @next/next/no-html-link-for-pages -- Stand-ins for next/link, which draws the same <a>. */
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Moving through Settings on a phone (owner, 18 Dec 2026): one layer a screen,
// the address kept in step, nothing asked of the router.
const seen = vi.hoisted(() => ({ opened: [] as string[], push: vi.fn() }));
vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    usePathname: () =>
      useSyncExternalStore(
        (tell) => {
          window.addEventListener("test:path", tell);
          return () => window.removeEventListener("test:path", tell);
        },
        () => window.location.pathname,
      ),
    useRouter: () => ({ push: seen.push }),
  };
});
vi.mock("./settings-hub", () => ({
  SettingsHub: () => (
    <ul>
      <li>
        <a href="/settings/team">Team</a>
      </li>
      <li>
        <a href="/settings/apps">Apps</a>
      </li>
      <li>
        <a href="/leads">Leads</a>
      </li>
    </ul>
  ),
  SettingsGroupView: () => <p>group</p>,
}));
vi.mock("./sections", () => ({
  SettingsSectionView: ({ id, screen }: { id: string; screen?: string }) => {
    useEffect(() => {
      seen.opened.push(screen ? `${id}/${screen}` : id);
    }, [id, screen]);
    return (
      <p data-section-view={id}>
        {id}
        {screen ? null : <a href="/settings/apps/whatsapp">WhatsApp</a>}
      </p>
    );
  },
}));
// One screen inside a section, whatever the real list holds.
vi.mock("./settings-subscreens", async (original) => {
  const real = await original<typeof import("./settings-subscreens")>();
  return {
    ...real,
    subScreenAt: (path: string | null) =>
      real.subScreenAt(path, [
        { section: "apps", slug: "whatsapp", title: "WhatsApp" },
      ]),
  };
});

import {
  cameFromTheApp,
  markStep,
  resetStepsForTests,
} from "../shell/step-back";
import { OVERLAY_DEPTH_KEY } from "../ui/back-close";
import { SettingsStack } from "./settings-stack";
import { hasScreen, loadSections } from "./settings-screens";
import {
  KEEP,
  aim,
  moveTo,
  oneScreen,
  settle,
  top,
} from "./settings-stack-state";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const width = (desk: boolean) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(min-width: 900px)" ? desk : query.includes("reduced"),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
beforeEach(async () => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  seen.opened = [];
  window.scrollTo = vi.fn() as never;
  await loadSections();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const open = async (path: string) => {
  window.history.replaceState(null, "", path);
  await act(async () =>
    root.render(
      <SettingsStack
        routePath={path}
        frame={(at, content, onTop) => (
          <section data-at-path={at} data-top={onTop || undefined}>
            <header>
              <a
                href={at.split("/").slice(0, -1).join("/")}
                data-settings-back=""
              >
                Back
              </a>
              <h1 tabIndex={-1}>{at}</h1>
            </header>
            {content}
          </section>
        )}
      >
        <p>
          router
          <a href="/settings/team">Team</a>
          <a href="/settings/apps">Apps</a>
          <a href="/leads">Leads</a>
        </p>
      </SettingsStack>,
    ),
  );
};
const tap = async (selector: string) => {
  const link = [...host.querySelectorAll<HTMLAnchorElement>(selector)].find(
    (item) => item.closest("[data-top]"),
  )!;
  let kept = false;
  await act(async () => {
    const event = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
    });
    link.dispatchEvent(event);
    kept = event.defaultPrevented;
    window.dispatchEvent(new Event("test:path"));
  });
  return kept;
};
const onTop = () =>
  host.querySelector("[data-top]")?.getAttribute("data-at-path");

it("opens a section over the list and changes the address without the router", async () => {
  width(false);
  await open("/settings");
  expect(host.textContent).toContain("router");
  expect(await tap('a[href="/settings/team"]')).toBe(true);
  expect(window.location.pathname).toBe("/settings/team");
  expect(onTop()).toBe("/settings/team");
  expect(seen.opened).toContain("team");
  expect(seen.push).not.toHaveBeenCalled();
  // The list stays underneath, asleep.
  expect(host.querySelector('[data-at-path="/settings"]')).not.toBeNull();
  // Readers land on the new screen's name.
  expect(document.activeElement?.textContent).toBe("/settings/team");
});

it("goes to Settings from a section opened by its address", async () => {
  width(false);
  await open("/settings/team");
  expect(await tap("a[data-settings-back]")).toBe(true);
  expect(window.location.pathname).toBe("/settings");
  expect(onTop()).toBe("/settings");
});

it("stays the visit's first page after going up in its place, where the browser cannot list its history", async () => {
  width(false);
  resetStepsForTests();
  await open("/settings/team");
  markStep();
  expect(await tap("a[data-settings-back]")).toBe(true);
  expect(window.location.pathname).toBe("/settings");
  // The list shows: nothing of the app is before it, so Back goes up again.
  markStep();
  expect(cameFromTheApp()).toBe(false);
});

it("opens a screen inside a section, and goes back to the section", async () => {
  width(false);
  await open("/settings");
  await tap('a[href="/settings/apps"]');
  expect(await tap('a[href="/settings/apps/whatsapp"]')).toBe(true);
  expect(window.location.pathname).toBe("/settings/apps/whatsapp");
  expect(onTop()).toBe("/settings/apps/whatsapp");
  expect(seen.opened).toEqual(["apps", "apps/whatsapp"]);
  expect(hasScreen("/settings/apps/nothing")).toBe(false);
  // Opened by its address: the way back is still its section.
  await act(async () => root.unmount());
  root = createRoot(host);
  await open("/settings/apps/whatsapp");
  expect(await tap("a[data-settings-back]")).toBe(true);
  expect(window.location.pathname).toBe("/settings/apps");
  expect(onTop()).toBe("/settings/apps");
  const up = moveTo(oneScreen("/settings/apps/whatsapp"), "/settings/apps");
  expect(up.motion?.kind).toBe("pop");
});

it("closes what is open on a setting before it leaves the setting", async () => {
  width(false);
  await open("/settings");
  await tap('a[href="/settings/team"]');
  // A sheet or a part of the page has its own step of Back (back-close.ts).
  window.history.pushState(
    { ...window.history.state, [OVERLAY_DEPTH_KEY]: 1 },
    "",
  );
  const back = vi
    .spyOn(window.history, "back")
    .mockImplementation(() => undefined);
  expect(await tap("a[data-settings-back]")).toBe(true);
  expect(back).toHaveBeenCalledTimes(1);
  expect(onTop()).toBe("/settings/team");
  back.mockRestore();
});

it("leaves other links, and a computer, to the router", async () => {
  width(false);
  await open("/settings");
  expect(await tap('a[href="/leads"]')).toBe(false);
  await act(async () => root.unmount());
  root = createRoot(host);
  width(true);
  await open("/settings");
  expect(await tap('a[href="/settings/team"]')).toBe(false);
  expect(host.querySelectorAll("[data-settings-layer]")).toHaveLength(1);
});

it("knows which way a move goes, and keeps the screens you left", () => {
  let stack = oneScreen("/settings");
  const list = top(stack).key;
  stack = moveTo(stack, "/settings/team");
  expect(stack.motion?.kind).toBe("push");
  expect(aim(stack).path).toBe("/settings/team");
  const team = top(stack).key;
  stack = moveTo(settle(stack), "/settings");
  expect(stack.motion?.kind).toBe("pop");
  expect(aim(stack).key).toBe(list);
  // It slides away on top until the move ends, then sleeps.
  expect(top(stack).key).toBe(team);
  stack = settle(stack);
  expect(stack.entries.map((entry) => entry.path)).toEqual(["/settings"]);
  expect(stack.kept.map((entry) => entry.key)).toEqual([team]);
  // Opened again: the same screen, as it was.
  expect(top(moveTo(stack, "/settings/team")).key).toBe(team);
  // The profile never sleeps in the page, and only a few screens do.
  stack = settle(moveTo(moveTo(stack, "/settings/profile"), "/settings"));
  expect(stack.kept.map((entry) => entry.path)).not.toContain(
    "/settings/profile",
  );
  for (const id of ["apps", "plan", "email", "sounds", "help", "stages"])
    stack = settle(moveTo(moveTo(stack, `/settings/${id}`), "/settings"));
  expect(stack.kept).toHaveLength(KEEP);
  // Settings is under everything, even a section opened by its address.
  const direct = moveTo(oneScreen("/settings/apps"), "/settings");
  expect(direct.motion?.kind).toBe("pop");
  // Deeper, then two steps back at once.
  let deep = settle(moveTo(oneScreen("/settings"), "/settings/apps"));
  deep = settle(moveTo(deep, "/settings/sources"));
  deep = moveTo(deep, "/settings");
  expect(deep.motion?.kind).toBe("pop");
  expect(settle(deep).entries).toHaveLength(1);
});
