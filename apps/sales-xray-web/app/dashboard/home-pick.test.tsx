import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ui = vi.hoisted(() => ({ wide: false, current: "classic" }));
/** How often the Classic Home's code was asked for. */
const asked = vi.hoisted(() => ({ classic: 0 }));
vi.mock("../shell/calm/desktop-ui", () => ({
  useDesktopUiState: () => ({ ...ui, enabled: true, person: null, off: false }),
}));
vi.mock("./dashboard-view", () => ({ DashboardView: () => <p>new home</p> }));
vi.mock("./classic/dashboard-view", () => {
  asked.classic += 1;
  return { DashboardView: () => <p>classic home</p> };
});
vi.mock("./loading", () => ({ default: () => <p>outline</p> }));

import { HomePick } from "./home-pick";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const show = () => {
  act(() => root.render(<HomePick initial={null} />));
  return host.textContent;
};
const shown = (words: string) =>
  act(async () => {
    await vi.waitFor(() => expect(host.textContent).toBe(words));
  });

describe("HomePick (sx-uiux gate, 12 Dec 2026)", () => {
  beforeEach(() => {
    ui.wide = false;
    ui.current = "classic";
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("gives a phone the new Home, and never the Classic one's code", () => {
    expect(show()).toBe("new home");
    expect(asked.classic).toBe(0);
  });

  it("gives a computer on the New layout the new Home alone too", () => {
    ui.wide = true;
    ui.current = "calm";
    expect(show()).toBe("new home");
    expect(asked.classic).toBe(0);
  });

  it("keeps a Classic computer on Home as v1.122 shipped it", async () => {
    ui.wide = true;
    // The page's own outline holds its place until its code is here.
    expect(show()).toBe("outline");
    await shown("classic home");
    expect(asked.classic).toBe(1);
  });
});
