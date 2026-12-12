import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ui = vi.hoisted(() => ({ wide: false, current: "classic" }));
vi.mock("../shell/calm/desktop-ui", () => ({
  useDesktopUiState: () => ({ ...ui, enabled: true, person: null, off: false }),
}));
vi.mock("./dashboard-view", () => ({ DashboardView: () => <p>new home</p> }));
vi.mock("./classic/dashboard-view", () => ({
  DashboardView: () => <p>classic home</p>,
}));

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

  it("gives a phone the new Home", () => {
    expect(show()).toBe("new home");
  });

  it("keeps a Classic computer on Home as v1.122 shipped it", () => {
    ui.wide = true;
    expect(show()).toBe("classic home");
  });

  it("gives a computer on the New layout the new Home", () => {
    ui.wide = true;
    ui.current = "calm";
    expect(show()).toBe("new home");
  });
});
