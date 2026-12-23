// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fix = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("./recording-check", () => ({ fixRecording: fix }));
const iPhone = vi.hoisted(() => ({ on: false }));
vi.mock("../in-app-client", () => ({ useIPhoneApp: () => iPhone.on }));

import { leaveTo } from "../shell/leave-to";
import { useFixRecordingLink } from "./fix-recording-link";
import { PERMISSIONS_ATTRIBUTE } from "./permissions-rules";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function Gate({ ready = true, path }: { ready?: boolean; path: string }) {
  useFixRecordingLink(ready, path);
  return null;
}

let root: Root;
const at = (address: string) => window.history.replaceState(null, "", address);
const show = (path: string, ready = true) =>
  act(async () => root.render(<Gate path={path} ready={ready} />));
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

beforeEach(() => {
  vi.useFakeTimers();
  fix.mockClear();
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.documentElement.removeAttribute(PERMISSIONS_ATTRIBUTE);
  at("/");
  vi.useRealTimers();
});

describe("the link to this phone's own fix", () => {
  it("opens it from the phone alert's address, once", async () => {
    at("/leads?tab=mine#fix-recording");
    await show("/leads");
    await wait(300);
    expect(fix).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe("");
    expect(window.location.search).toBe("?tab=mine");
    await show("/calls");
    await show("/leads");
    await wait(300);
    expect(fix).toHaveBeenCalledTimes(1);
  });

  it("opens it from the bell: on Leads already, and from another page once Leads is there", async () => {
    at("/leads");
    await show("/leads");
    const push = vi.fn();
    leaveTo("/leads#fix-recording", { push });
    await wait(300);
    expect(push).not.toHaveBeenCalled();
    expect(fix).toHaveBeenCalledTimes(1);

    at("/dashboard");
    await show("/dashboard");
    leaveTo("/leads#fix-recording", { push });
    expect(push).toHaveBeenCalledWith("/leads");
    await wait(300);
    expect(fix).toHaveBeenCalledTimes(1);
    at("/leads");
    await show("/leads");
    await wait(300);
    expect(fix).toHaveBeenCalledTimes(2);
  });

  it("waits for the permission screens, and leaves it to them when they ask", async () => {
    document.documentElement.setAttribute(PERMISSIONS_ATTRIBUTE, "");
    at("/leads#fix-recording");
    await show("/leads");
    await wait(1_000);
    expect(fix).not.toHaveBeenCalled();
    document.documentElement.removeAttribute(PERMISSIONS_ATTRIBUTE);
    await wait(300);
    expect(fix).toHaveBeenCalledTimes(1);

    document.documentElement.setAttribute(PERMISSIONS_ATTRIBUTE, "");
    at("/leads#fix-recording");
    window.dispatchEvent(new Event("hashchange"));
    await wait(10_000);
    document.documentElement.removeAttribute(PERMISSIONS_ATTRIBUTE);
    await wait(10_000);
    expect(fix).toHaveBeenCalledTimes(1);
  });

  it("opens Leads alone in the iPhone app", async () => {
    iPhone.on = true;
    try {
      at("/leads#fix-recording");
      await show("/leads");
      await wait(300);
      expect(fix).not.toHaveBeenCalled();
    } finally {
      iPhone.on = false;
    }
  });

  it("does nothing in a browser, or for Leads' other links", async () => {
    at("/leads#fix-recording");
    await show("/leads", false);
    await wait(300);
    at("/leads#phone-setup");
    await show("/leads");
    await wait(300);
    expect(fix).not.toHaveBeenCalled();
  });
});
