// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../notice-center", () => ({
  notify: vi.fn(),
  dismissNotice: vi.fn(),
}));
vi.mock("../../telemetry", () => ({ track: vi.fn(), trackOnce: vi.fn() }));

import { AppCompatibilityProvider } from "../../app-compatibility-provider";
import { dismissNotice, notify, type Notice } from "../../notice-center";
import { track, trackOnce } from "../../telemetry";
import {
  WorkspaceAccessContext,
  type WorkspaceAccessValue,
} from "../../workspace-access";
import { readDesktopUiCookies, useDesktopUi } from "../calm/desktop-ui";
import { parseLayoutView } from "./layout-client";
import {
  LAYOUT_INVITE_ID,
  LAYOUT_INVITE_TITLE,
  LayoutChoice,
  LayoutSync,
  TeamLayoutSetting,
} from "./layout-choice";
import { forgetLayout } from "./layout-store";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Server = {
  mine: "classic" | "calm" | null;
  team: "classic" | "calm" | "choose";
  invite: boolean;
  can_set_team: boolean;
};

let server: Server;
let answered: boolean;
let calls: Array<{ method: string; url: string; body: unknown }>;
let killed: string[];

function stubFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      if (url === "/v1/app/config")
        return {
          ok: true,
          status: 200,
          json: async () => ({
            min_app_version: {
              android: "0.0.0",
              ios: "0.0.0",
              desktop: "0.0.0",
            },
            recommended_app_version: {
              android: "0.0.0",
              ios: "0.0.0",
              desktop: "0.0.0",
            },
            features_off: killed,
          }),
        };
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });
      if (url === "/v1/lead-desk/layout" && method === "PUT")
        server = { ...server, mine: body.ui, invite: false };
      if (url === "/v1/lead-desk/layout/invite") {
        answered = true;
        server = { ...server, invite: false };
      }
      if (url === "/v1/lead-desk/settings/layout")
        server = {
          ...server,
          team: body.ui,
          invite: body.ui === "choose" && server.mine === null && !answered,
        };
      return { ok: true, status: 200, json: async () => server };
    }),
  );
}

let wide = true;
function stubWidth(isWide: boolean) {
  wide = isWide;
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      get matches() {
        return query === "(min-width: 900px)" && wide;
      },
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })),
  );
}

function access(
  role: string | null = "member",
  kind: "organisation" | "personal" = "organisation",
): WorkspaceAccessValue {
  return {
    status: "ready",
    authenticated: true,
    workspaces: [
      { tenant_id: "t-1", kind, role, name: "Fictional Homes" },
    ] as never,
    context: { personId: "p-1", sessionId: "s-1", tenantId: "t-1" },
    retry: () => {},
  };
}

function clearCookies() {
  for (const name of ["sx-ui", "sx-ui-me", "sx-ui-ws", "sx-ui-off"])
    document.cookie = `${name}=; Max-Age=0; Path=/`;
}

let root: Root;
let host: HTMLDivElement;

async function render(node: ReactNode, value = access()) {
  await act(async () =>
    root.render(
      createElement(
        AppCompatibilityProvider,
        null,
        createElement(WorkspaceAccessContext.Provider, { value }, node),
      ),
    ),
  );
  await act(async () => {});
  await act(async () => {});
}

const radio = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
    (button) => button.textContent?.startsWith(name),
  );
const checked = () =>
  [...host.querySelectorAll('[role="radio"][aria-checked="true"]')].map(
    (button) => button.textContent,
  );
const layoutCalls = () => calls.filter((call) => call.url !== "/v1/app/config");
const features = () =>
  vi
    .mocked(track)
    .mock.calls.map(([, payload]) => (payload as { feature: string }).feature);

function Shell() {
  // The shell's own reader, as lightbox-shell mounts it.
  return createElement(
    "output",
    { "data-calm": String(useDesktopUi()) },
    createElement(LayoutSync),
  );
}

beforeEach(() => {
  clearCookies();
  forgetLayout();
  server = { mine: null, team: "classic", invite: false, can_set_team: false };
  answered = false;
  calls = [];
  killed = [];
  stubWidth(true);
  stubFetch();
  vi.mocked(notify).mockClear();
  vi.mocked(dismissNotice).mockClear();
  vi.mocked(track).mockClear();
  vi.mocked(trackOnce).mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  clearCookies();
  forgetLayout();
  vi.unstubAllGlobals();
});

describe("hidden below 900 px and under the global kill", () => {
  it("draws nothing and reads nothing on a phone, whatever the company says", async () => {
    stubWidth(false);
    server = { mine: null, team: "choose", invite: true, can_set_team: true };
    await render(
      [
        createElement(LayoutChoice, { key: "a", variant: "menu" }),
        createElement(LayoutChoice, { key: "b", variant: "settings" }),
        createElement(TeamLayoutSetting, { key: "c" }),
        createElement(LayoutSync, { key: "d" }),
      ],
      access("owner"),
    );
    expect(host.innerHTML).toBe("");
    expect(layoutCalls()).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain("sx-ui");
  });

  it("draws nothing while the new layout is switched off for everyone", async () => {
    killed = ["desktop_calm"];
    await render(
      [
        createElement(LayoutChoice, { key: "a", variant: "menu" }),
        createElement(TeamLayoutSetting, { key: "b" }),
      ],
      access("owner"),
    );
    expect(host.querySelector('[role="radio"]')).toBeNull();
  });

  it("draws nothing signed out", async () => {
    await render(createElement(LayoutChoice, { variant: "menu" }), {
      ...access(),
      authenticated: false,
    });
    expect(host.innerHTML).toBe("");
    expect(layoutCalls()).toEqual([]);
  });
});

describe("the choice", () => {
  it("offers Classic and New, one plain line each, in plain words", async () => {
    await render(createElement(LayoutChoice, { variant: "settings" }));
    expect(host.textContent).toContain("Layout");
    expect(radio("Classic")?.textContent).toContain("The layout you know.");
    expect(radio("New")?.textContent).toContain(
      "Everything one click away from a labelled menu.",
    );
    // No testing words anywhere.
    expect(host.textContent).not.toMatch(/\?ui|calm|cookie/i);
    expect(checked()).toEqual([expect.stringContaining("Classic")]);
  });

  it("follows the company default until the person picks, and mirrors it for the first paint", async () => {
    server = { mine: null, team: "calm", invite: false, can_set_team: false };
    document.cookie = "sx-ui-me=classic; Path=/";
    await render(createElement(LayoutChoice, { variant: "menu" }));
    expect(layoutCalls()).toEqual([
      { method: "GET", url: "/v1/lead-desk/layout", body: undefined },
    ]);
    expect(readDesktopUiCookies(document.cookie)).toMatchObject({
      workspace: "calm",
      person: null,
    });
    expect(checked()).toEqual([expect.stringContaining("New")]);
  });

  it("keeps a pick on the person's settings and applies it at once", async () => {
    const picked = vi.fn();
    await render([
      createElement(LayoutChoice, {
        key: "a",
        variant: "menu",
        onPicked: picked,
      }),
      createElement(Shell, { key: "b" }),
    ]);
    expect(host.querySelector("output")?.dataset.calm).toBe("false");
    await act(async () => radio("New")?.click());
    await act(async () => {});
    expect(layoutCalls()).toContainEqual({
      method: "PUT",
      url: "/v1/lead-desk/layout",
      body: { ui: "calm" },
    });
    expect(readDesktopUiCookies(document.cookie).person).toBe("calm");
    // No reload: the shell's reader changed with it.
    expect(host.querySelector("output")?.dataset.calm).toBe("true");
    expect(document.documentElement.getAttribute("data-ui")).toBe("calm");
    expect(picked).toHaveBeenCalledTimes(1);
    expect(features()).toEqual(["layout_new"]);
  });

  it("follows a pick made on another computer", async () => {
    document.cookie = "sx-ui-me=classic; Path=/";
    server = {
      mine: "calm",
      team: "classic",
      invite: false,
      can_set_team: false,
    };
    await render(createElement(Shell));
    expect(readDesktopUiCookies(document.cookie).person).toBe("calm");
    expect(host.querySelector("output")?.dataset.calm).toBe("true");
  });

  it("offers Back to classic in the menu while the new layout is on", async () => {
    server = {
      mine: "calm",
      team: "classic",
      invite: false,
      can_set_team: false,
    };
    await render(createElement(LayoutChoice, { variant: "menu" }));
    const back = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Back to classic",
    );
    expect(back).toBeTruthy();
    await act(async () => back?.click());
    await act(async () => {});
    expect(layoutCalls()).toContainEqual({
      method: "PUT",
      url: "/v1/lead-desk/layout",
      body: { ui: "classic" },
    });
    expect(readDesktopUiCookies(document.cookie).person).toBe("classic");
    expect(host.textContent).not.toContain("Back to classic");
    expect(features()).toEqual(["layout_classic"]);
  });

  it("has no Back to classic in Settings: the two options say it", async () => {
    server = {
      mine: "calm",
      team: "classic",
      invite: false,
      can_set_team: false,
    };
    await render(createElement(LayoutChoice, { variant: "settings" }));
    expect(host.textContent).not.toContain("Back to classic");
    expect(checked()).toEqual([expect.stringContaining("New")]);
  });

  it("keeps the pick on this computer in a personal workspace", async () => {
    await render(
      createElement(LayoutChoice, { variant: "menu" }),
      access(null, "personal"),
    );
    await act(async () => radio("New")?.click());
    expect(readDesktopUiCookies(document.cookie).person).toBe("calm");
    expect(layoutCalls()).toEqual([]);
  });
});

describe("the one-time invite", () => {
  const shown = () => vi.mocked(notify).mock.calls.map(([notice]) => notice);
  const invite = () => shown().find((notice) => notice.id === LAYOUT_INVITE_ID);

  it("shows once, in plain words, where the company lets each person choose", async () => {
    server = { mine: null, team: "choose", invite: true, can_set_team: false };
    await render(createElement(Shell));
    const notice = invite() as Notice;
    expect(notice.title).toBe(LAYOUT_INVITE_TITLE);
    expect(notice.title).toBe("Try the new layout");
    expect(notice.message).toMatch(/^Everything one click away\./);
    expect(notice.action?.label).toBe("Try it");
    // The card folds to one line after some seconds: the way in stays on it.
    expect(notice.pillAction).toBe(true);
    expect(notice.dismissLabel).toBe("Not now");
    expect(notice.message).toMatch(/go back to the classic layout/);
    expect(trackOnce).toHaveBeenCalledWith(
      "layout-invite:t-1",
      "sx.feature_used",
      { feature: "layout_banner_shown" },
    );
    expect(shown()).toHaveLength(1);
  });

  it("Try it switches at once and keeps the pick", async () => {
    server = { mine: null, team: "choose", invite: true, can_set_team: false };
    await render(createElement(Shell));
    await act(async () => invite()?.action?.run());
    await act(async () => {});
    expect(layoutCalls()).toContainEqual({
      method: "PUT",
      url: "/v1/lead-desk/layout",
      body: { ui: "calm" },
    });
    expect(host.querySelector("output")?.dataset.calm).toBe("true");
    expect(dismissNotice).toHaveBeenCalledWith(LAYOUT_INVITE_ID);
    expect(features()).toEqual(["layout_new"]);
  });

  it("Not now is kept, so it never shows again", async () => {
    server = { mine: null, team: "choose", invite: true, can_set_team: false };
    await render(createElement(Shell));
    await act(async () => invite()?.onDismiss?.());
    expect(layoutCalls()).toContainEqual({
      method: "PUT",
      url: "/v1/lead-desk/layout/invite",
      body: { answer: "not_now" },
    });
    expect(features()).toEqual(["layout_banner_dismissed"]);
    expect(host.querySelector("output")?.dataset.calm).toBe("false");
    // The next visit (another computer too) asks the server again: no invite.
    await act(async () => root.unmount());
    forgetLayout();
    vi.mocked(notify).mockClear();
    root = createRoot(host);
    await render(createElement(Shell));
    expect(invite()).toBeUndefined();
  });

  it("never shows for Classic or New company defaults, or to someone who picked", async () => {
    for (const next of [
      { mine: null, team: "classic", invite: false },
      { mine: null, team: "calm", invite: false },
      { mine: "classic", team: "choose", invite: false },
    ] as const) {
      server = { ...next, can_set_team: false };
      forgetLayout();
      await render(createElement(Shell));
      expect(invite()).toBeUndefined();
      await act(async () => root.unmount());
      root = createRoot(host);
    }
  });
});

describe("the company default", () => {
  it("is for owners and admins only", async () => {
    for (const role of ["manager", "member", "viewer", "finance"]) {
      forgetLayout();
      await render(createElement(TeamLayoutSetting), access(role));
      expect(host.innerHTML).toBe("");
      await act(async () => root.unmount());
      root = createRoot(host);
    }
  });

  it("offers Classic, New and Let each person choose, and saves the pick", async () => {
    server = { mine: null, team: "classic", invite: false, can_set_team: true };
    await render(createElement(TeamLayoutSetting), access("admin"));
    expect(host.textContent).toContain("Layout for your team");
    expect(
      [...host.querySelectorAll('[role="radio"]')].map(
        (button) => button.querySelector("span + span")?.textContent,
      ),
    ).toEqual(["Classic", "New", "Let each person choose"]);
    expect(host.textContent).toContain("phones stay as they are");
    await act(async () => radio("Let each person choose")?.click());
    await act(async () => {});
    expect(layoutCalls()).toContainEqual({
      method: "PUT",
      url: "/v1/lead-desk/settings/layout",
      body: { ui: "choose" },
    });
    expect(checked()).toEqual([
      expect.stringContaining("Let each person choose"),
    ]);
    // Choose is classic for the first paint until each person picks.
    expect(readDesktopUiCookies(document.cookie).workspace).toBe("classic");
    await act(async () => radio("New")?.click());
    await act(async () => {});
    expect(readDesktopUiCookies(document.cookie).workspace).toBe("calm");
  });
});

describe("the server's answer", () => {
  it("is read strictly", () => {
    expect(parseLayoutView(null)).toEqual({
      mine: null,
      team: "classic",
      invite: false,
      can_set_team: false,
    });
    expect(
      parseLayoutView({
        mine: "dark",
        team: "everyone",
        invite: "yes",
        can_set_team: 1,
      }),
    ).toEqual({
      mine: null,
      team: "classic",
      invite: false,
      can_set_team: false,
    });
    expect(
      parseLayoutView({
        mine: "calm",
        team: "choose",
        invite: true,
        can_set_team: true,
      }),
    ).toEqual({
      mine: "calm",
      team: "choose",
      invite: true,
      can_set_team: true,
    });
  });
});
