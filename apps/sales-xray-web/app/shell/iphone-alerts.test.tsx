import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { requestSalesXrayLogout } from "../account-navigation";
import { AlertsCard } from "../leads/alerts-card";
import { noPhoneWords } from "../settings/notifications-client";
import { useComputerWindow } from "./computer-window";
import {
  allowIPhoneAlerts,
  hasIPhoneAlerts,
  iPhoneAlerts,
  stopIPhoneAlerts,
} from "./iphone-alerts";
import {
  forgetSentPushAddresses,
  keepPushAddress,
  PushKeeper,
  turnOnIPhoneAlerts,
} from "./push-keeper";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ADDRESS = `apns:${"0a".repeat(32)}`;

let root: Root;
let host: HTMLDivElement;
let phone: Record<string, unknown>;
let afterAsk: Record<string, unknown>;
let heard: Record<string, unknown>[];
let posts: Record<string, unknown>[];
let config: Record<string, unknown>;
let asked: string[];
let signOut: number;

/** The iPhone app's own channel, as PhoneAlerts.swift answers it. */
function iPhone() {
  const handler = {
    async postMessage(this: unknown, message: Record<string, unknown>) {
      // WebKit refuses the call on anything but the handler itself.
      if (this !== handler) throw new TypeError("Illegal invocation");
      heard.push(message);
      if (message.method === "enable") phone = afterAsk;
      return message.method === "status" || message.method === "enable"
        ? phone
        : {};
    },
  };
  vi.stubGlobal("webkit", { messageHandlers: { SXAlerts: handler } });
}

const answer = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const settle = () =>
  act(async () => {
    for (let i = 0; i < 40; i += 1) await Promise.resolve();
    await new Promise((done) => setTimeout(done, 0));
  });
const show = async (node: React.ReactNode) => {
  act(() => root.render(node));
  await settle();
};
const button = () => host.querySelector<HTMLButtonElement>("button")!;
const methods = () => heard.map((message) => message.method);

beforeEach(() => {
  forgetSentPushAddresses();
  localStorage.clear();
  heard = [];
  posts = [];
  config = { schema: "lead-desk/1", enabled: true, iphone: true };
  const base = { supported: true, version: "1.0.31" };
  phone = { ...base, allowed: false, asked: false, token: null };
  afterAsk = { ...base, allowed: true, asked: true, token: ADDRESS };
  signOut = 204;
  asked = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    asked.push(url);
    if (url === "/v1/auth/logout")
      return new Response(null, { status: signOut });
    if (!init?.body) return answer(config);
    posts.push({ url, ...JSON.parse(String(init.body)) });
    return answer({ registered: true });
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("says nothing in a browser or an iPhone app without the channel", async () => {
  expect(hasIPhoneAlerts()).toBe(false);
  expect(await iPhoneAlerts()).toBeNull();
  await stopIPhoneAlerts();
  await show(<AlertsCard />);
  expect(host.textContent).toBe("");
  expect(await keepPushAddress("person:tenant-a")).toBe("none");
  vi.stubGlobal("webkit", { messageHandlers: {} });
  expect(await allowIPhoneAlerts()).toBeNull();
});

it("shows and sends nothing while the server's switch is off", async () => {
  iPhone();
  config = { schema: "lead-desk/1", enabled: true };
  await show(<AlertsCard />);
  expect(host.textContent).toBe("");
  phone = afterAsk;
  expect(await keepPushAddress("person:tenant-a")).toBe("off");
  expect(posts).toEqual([]);
  expect(heard).toEqual([]);
});

it("explains first; Apple's question comes only from the button", async () => {
  iPhone();
  await show(<AlertsCard />);
  expect(host.textContent).toContain("Know the moment a lead comes in.");
  expect(host.textContent).not.toMatch(/android|google/i);
  expect(methods()).toEqual(["status"]);
  expect(button().textContent).toBe("Turn on alerts");
  act(() => button().click());
  await settle();
  expect(methods()).toEqual(["status", "enable"]);
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({
    token: ADDRESS,
    platform: "ios",
    app_version: "1.0.31",
  });
  expect(host.textContent).toBe("");
});

it("after a no it opens Settings, since Apple asks only once", async () => {
  iPhone();
  afterAsk = { ...phone, asked: true };
  await show(<AlertsCard />);
  act(() => button().click());
  await settle();
  expect(button().textContent).toBe("Open Settings");
  act(() => button().click());
  await settle();
  expect(methods()).toEqual(["status", "enable", "openSettings"]);
  expect(posts).toEqual([]);
});

it("keeps the address with the server, and never asks by itself", async () => {
  iPhone();
  await show(<PushKeeper accountKey="person:tenant-a" />);
  expect(posts).toEqual([]);
  phone = afterAsk;
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  await settle();
  expect(posts).toHaveLength(1);
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  await settle();
  expect(posts).toHaveLength(1);
  expect(methods()).not.toContain("enable");
});

it("puts the unread number on the icon, and takes it away when signed out", async () => {
  iPhone();
  const Window = ({ unread }: { unread: number }) => {
    useComputerWindow(unread, () => undefined);
    return null;
  };
  await show(<Window unread={3} />);
  expect(heard.at(-1)).toEqual({ method: "badge", count: 3 });
  await show(null);
  expect(heard.at(-1)).toEqual({ method: "badge", count: 0 });
  await stopIPhoneAlerts();
  expect(heard.at(-1)).toEqual({ method: "reset" });
});

it("the server forgets the phone before its person is signed out", async () => {
  iPhone();
  phone = afterAsk;
  expect(await keepPushAddress("person:tenant-a")).toBe("sent");
  await requestSalesXrayLogout();
  expect(posts.at(-1)).toMatchObject({
    url: "/v1/lead-desk/devices/forget",
    token: ADDRESS,
    platform: "ios",
  });
  expect(asked.slice(-2)).toEqual([
    "/v1/lead-desk/devices/forget",
    "/v1/auth/logout",
  ]);
  expect(methods().at(-1)).toBe("reset");
});

it("a recording that is going on ends with the sign-out, and only then", async () => {
  const told: unknown[] = [];
  vi.stubGlobal("webkit", {
    messageHandlers: {
      SXTools: {
        postMessage: async (message: { method: string }) => {
          told.push(message.method);
          return {};
        },
      },
    },
  });
  signOut = 500;
  await expect(requestSalesXrayLogout()).rejects.toThrow();
  expect(told).toEqual([]);
  signOut = 204;
  await requestSalesXrayLogout();
  expect(told).toEqual(["recordStop"]);
});

it("Settings turns alerts on too: Apple's question once, Settings after a no", async () => {
  expect(await turnOnIPhoneAlerts()).toBe("none");
  iPhone();
  config = { schema: "lead-desk/1", enabled: true };
  expect(await turnOnIPhoneAlerts()).toBe("none");
  expect(heard).toEqual([]);
  config = { ...config, iphone: true };
  const yes = afterAsk;
  afterAsk = { ...phone, asked: true };
  expect(await turnOnIPhoneAlerts()).toBe("off");
  expect(methods()).toEqual(["status", "enable"]);
  expect(await turnOnIPhoneAlerts()).toBe("off");
  expect(methods()).toEqual(["status", "enable", "status", "openSettings"]);
  expect(posts).toEqual([]);
  phone = afterAsk = yes;
  expect(await turnOnIPhoneAlerts()).toBe("on");
  expect(posts.at(-1)).toMatchObject({ token: ADDRESS, platform: "ios" });
  expect(noPhoneWords(false)).toContain("This phone isn't getting alerts yet");
});

it("sends the address again when the sign-out didn't happen", async () => {
  iPhone();
  phone = afterAsk;
  await keepPushAddress("person:tenant-a");
  signOut = 500;
  await expect(requestSalesXrayLogout()).rejects.toThrow();
  expect(methods()).not.toContain("reset");
  expect(await keepPushAddress("person:tenant-a")).toBe("sent");
});

it("a silent phone never holds a sign-out back", async () => {
  vi.stubGlobal("webkit", {
    messageHandlers: {
      SXAlerts: { postMessage: () => new Promise(() => undefined) },
    },
  });
  vi.useFakeTimers();
  const leaving = requestSalesXrayLogout();
  void leaving.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(3_000);
  vi.useRealTimers();
  await leaving;
  expect(asked).toEqual(["/v1/auth/logout"]);
});

it("signs out as before in a browser and an older app", async () => {
  await requestSalesXrayLogout();
  expect(asked).toEqual(["/v1/auth/logout"]);
});
