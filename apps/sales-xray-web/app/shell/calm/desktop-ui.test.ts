// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppCompatibilityProvider } from "../../app-compatibility-provider";
import { FEATURE_KEYS, type AppConfig } from "../../app-compatibility";
import { DESKTOP_UI_ATTRIBUTE, desktopUiInitScript } from "../shell-store";
import {
  chooseDesktopUi,
  readDesktopUiCookies,
  rememberPersonDesktopUi,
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
  for (const name of ["sx-ui", "sx-ui-me", "sx-ui-ws", "sx-ui-off"])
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

  it("puts the person's own pick before the company default (owner, 11 Dec 2026)", () => {
    const at = (
      person: "calm" | "classic" | null,
      workspace: "calm" | "classic" | null,
      viewer: "calm" | "classic" | null = null,
      killed = false,
    ) => resolveDesktopUi({ killed, viewer, person, workspace });
    expect(at(null, null)).toBe("classic");
    expect(at(null, "calm")).toBe("calm");
    expect(at("classic", "calm")).toBe("classic");
    expect(at("calm", "classic")).toBe("calm");
    expect(at("calm", null)).toBe("calm");
    // The testing cookie still comes first, and the kill beats everything.
    expect(at("calm", "calm", "classic")).toBe("classic");
    expect(at("calm", "calm", "calm", true)).toBe("classic");
  });

  it("reads only known values from the cookies", () => {
    expect(
      readDesktopUiCookies(
        "a=1; sx-ui=calm; sx-ui-me=classic; sx-ui-ws=classic; sx-ui-off=1",
      ),
    ).toEqual({
      viewer: "calm",
      person: "classic",
      workspace: "classic",
      off: true,
    });
    expect(readDesktopUiCookies("sx-ui=dark; sx-ui-ws=; sx-ui-me=new")).toEqual(
      {
        viewer: null,
        person: null,
        workspace: null,
        off: false,
      },
    );
    expect(readDesktopUiCookies("xsx-ui=calm; xsx-ui-me=calm")).toEqual({
      viewer: null,
      person: null,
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

  it("paints the person's own pick before the company default", () => {
    document.cookie = "sx-ui-ws=calm; Path=/";
    document.cookie = "sx-ui-me=classic; Path=/";
    runInit();
    expect(attribute()).toBe("classic");
    document.cookie = "sx-ui-ws=classic; Path=/";
    document.cookie = "sx-ui-me=calm; Path=/";
    runInit();
    expect(attribute()).toBe("calm");
    // The testing cookie still comes first.
    goTo("?ui=classic");
    runInit();
    expect(attribute()).toBe("classic");
    // Never below 900 px.
    goTo("?ui=auto");
    stubWidth(false);
    runInit();
    expect(attribute()).toBe("classic");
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

  it("follows the person's pick at once, and a pick clears the testing cookie", async () => {
    rememberWorkspaceDesktopUi("classic");
    setViewerDesktopUi("classic");
    await mount();
    expect(last()).toBe(false);
    await act(async () => chooseDesktopUi("calm"));
    expect(last()).toBe(true);
    expect(attribute()).toBe("calm");
    expect(readDesktopUiCookies(document.cookie)).toMatchObject({
      viewer: null,
      person: "calm",
    });
    // Mirrored from the person's settings: another computer's pick arrives.
    await act(async () => rememberPersonDesktopUi("classic"));
    expect(last()).toBe(false);
    // No pick of their own: the company default again.
    await act(async () => rememberWorkspaceDesktopUi("calm"));
    await act(async () => rememberPersonDesktopUi(null));
    expect(last()).toBe(true);
  });

  it("is false on a narrow window, whatever the switch says", async () => {
    stubWidth(false);
    setViewerDesktopUi("calm");
    rememberPersonDesktopUi("calm");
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
