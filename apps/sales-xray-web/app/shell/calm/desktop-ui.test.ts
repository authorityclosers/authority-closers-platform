// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppCompatibilityProvider } from "../../app-compatibility-provider";
import { FEATURE_KEYS, type AppConfig } from "../../app-compatibility";
import { DESKTOP_UI_ATTRIBUTE, desktopUiInitScript } from "../shell-store";
import {
  readDesktopUiCookies,
  rememberWorkspaceDesktopUi,
  resolveDesktopUi,
  setViewerDesktopUi,
  useDesktopUi,
} from "./desktop-ui";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const config = (off: string[] = []): AppConfig =>
  ({
    min_app_version: { android: "0.0.0", ios: "0.0.0", desktop: "0.0.0" },
    recommended_app_version: {
      android: "0.0.0",
      ios: "0.0.0",
      desktop: "0.0.0",
    },
    features_off: off,
  }) as AppConfig;

let wide = true;
let changeListeners: Array<() => void> = [];
function stubWidth(isWide: boolean) {
  wide = isWide;
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      get matches() {
        return query === "(min-width: 900px)" && wide;
      },
      media: query,
      addEventListener: (_: string, listener: () => void) =>
        changeListeners.push(listener),
      removeEventListener: (_: string, listener: () => void) => {
        changeListeners = changeListeners.filter((item) => item !== listener);
      },
    })),
  );
}

function clearCookies() {
  for (const name of ["sx-ui", "sx-ui-ws", "sx-ui-off"])
    document.cookie = `${name}=; Max-Age=0; Path=/`;
}

function goTo(search: string) {
  window.history.replaceState(null, "", `/dashboard${search}`);
}

const runInit = () => new Function(desktopUiInitScript())();
const attribute = () =>
  document.documentElement.getAttribute(DESKTOP_UI_ATTRIBUTE);

beforeEach(() => {
  clearCookies();
  goTo("");
  changeListeners = [];
  stubWidth(true);
  document.documentElement.removeAttribute(DESKTOP_UI_ATTRIBUTE);
});
afterEach(() => {
  clearCookies();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("resolution order", () => {
  it("is global kill, then the viewer, then the workspace, then classic", () => {
    expect(
      resolveDesktopUi({ killed: false, viewer: null, workspace: null }),
    ).toBe("classic");
    expect(
      resolveDesktopUi({ killed: false, viewer: null, workspace: "calm" }),
    ).toBe("calm");
    expect(
      resolveDesktopUi({ killed: false, viewer: "classic", workspace: "calm" }),
    ).toBe("classic");
    expect(
      resolveDesktopUi({ killed: false, viewer: "calm", workspace: "classic" }),
    ).toBe("calm");
    expect(
      resolveDesktopUi({ killed: true, viewer: "calm", workspace: "calm" }),
    ).toBe("classic");
  });

  it("reads only known values from the cookies", () => {
    expect(
      readDesktopUiCookies("a=1; sx-ui=calm; sx-ui-ws=classic; sx-ui-off=1"),
    ).toEqual({ viewer: "calm", workspace: "classic", off: true });
    expect(readDesktopUiCookies("sx-ui=dark; sx-ui-ws=")).toEqual({
      viewer: null,
      workspace: null,
      off: false,
    });
    expect(readDesktopUiCookies("xsx-ui=calm")).toEqual({
      viewer: null,
      workspace: null,
      off: false,
    });
  });

  it("is a registered feature key, so the global kill can name it", () => {
    expect(FEATURE_KEYS).toContain("desktop_calm");
  });
});

describe("pre-paint script", () => {
  it("is classic by default", () => {
    runInit();
    expect(attribute()).toBe("classic");
  });

  it("?ui=calm sets the viewer cookie and paints calm on a wide window", () => {
    goTo("?ui=calm");
    runInit();
    expect(readDesktopUiCookies(document.cookie).viewer).toBe("calm");
    expect(attribute()).toBe("calm");
  });

  it("never paints calm below 900 px, even with the switch on", () => {
    stubWidth(false);
    goTo("?ui=calm");
    runInit();
    expect(readDesktopUiCookies(document.cookie).viewer).toBe("calm");
    expect(attribute()).toBe("classic");
  });

  it("follows the workspace mirror, and the viewer's classic beats it", () => {
    document.cookie = "sx-ui-ws=calm; Path=/";
    runInit();
    expect(attribute()).toBe("calm");
    goTo("?ui=classic");
    runInit();
    expect(attribute()).toBe("classic");
    goTo("?ui=auto");
    runInit();
    expect(readDesktopUiCookies(document.cookie).viewer).toBeNull();
    expect(attribute()).toBe("calm");
  });

  it("paints classic when the kill was seen, whatever the cookies say", () => {
    document.cookie = "sx-ui=calm; Path=/";
    document.cookie = "sx-ui-off=1; Path=/";
    runInit();
    expect(attribute()).toBe("classic");
  });

  it("is classic without matchMedia", () => {
    vi.stubGlobal("matchMedia", undefined);
    goTo("?ui=calm");
    runInit();
    expect(attribute()).toBe("classic");
  });
});

describe("useDesktopUi", () => {
  let root: Root;
  let host: HTMLDivElement;
  let seen: boolean[];

  function Probe() {
    seen.push(useDesktopUi());
    return null;
  }

  async function mount(off: string[] = []) {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => config(off) }),
    );
    await act(async () =>
      root.render(
        createElement(AppCompatibilityProvider, null, createElement(Probe)),
      ),
    );
    await act(async () => {});
  }
  const last = () => seen[seen.length - 1];

  beforeEach(() => {
    seen = [];
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("is false by default (classic)", async () => {
    await mount();
    expect(last()).toBe(false);
    expect(attribute()).toBe("classic");
  });

  it("is true with the viewer cookie on a wide window, and follows a resize", async () => {
    setViewerDesktopUi("calm");
    await mount();
    expect(last()).toBe(true);
    expect(attribute()).toBe("calm");
    await act(async () => {
      wide = false;
      changeListeners.forEach((listener) => listener());
    });
    expect(last()).toBe(false);
    expect(attribute()).toBe("classic");
  });

  it("follows the workspace setting until the viewer chooses classic", async () => {
    rememberWorkspaceDesktopUi("calm");
    await mount();
    expect(last()).toBe(true);
    await act(async () => setViewerDesktopUi("classic"));
    expect(last()).toBe(false);
    await act(async () => setViewerDesktopUi(null));
    expect(last()).toBe(true);
  });

  it("is false on a narrow window, whatever the switch says", async () => {
    stubWidth(false);
    setViewerDesktopUi("calm");
    rememberWorkspaceDesktopUi("calm");
    await mount();
    expect(seen.every((value) => value === false)).toBe(true);
  });

  it("is false under the global kill, and remembers it for the next paint", async () => {
    setViewerDesktopUi("calm");
    await mount(["desktop_calm"]);
    expect(last()).toBe(false);
    expect(readDesktopUiCookies(document.cookie).off).toBe(true);
    runInit();
    expect(attribute()).toBe("classic");
    // Lifted: the remembered kill is cleared.
    await act(async () => root.unmount());
    root = createRoot(host);
    await mount([]);
    expect(readDesktopUiCookies(document.cookie).off).toBe(false);
    expect(last()).toBe(true);
  });
});
