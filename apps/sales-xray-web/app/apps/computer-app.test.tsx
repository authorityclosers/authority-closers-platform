import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ComputerApp, installHint } from "./computer-app";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.2 Safari/605.1.15";
const FIREFOX =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0";
const PHONE =
  "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const as = (userAgent: string) =>
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
const button = () => host.querySelector("button");

/** The browser's own install prompt, as Chrome and Edge hand it over. */
function offer() {
  const prompt = vi.fn(async () => undefined);
  const event = Object.assign(
    new Event("beforeinstallprompt", { cancelable: true }),
    { prompt, userChoice: Promise.resolve({ outcome: "accepted" }) },
  );
  window.dispatchEvent(event);
  return { event, prompt };
}

it("names the place each browser keeps its install", () => {
  expect(installHint(CHROME)).toContain("right end of the address bar");
  expect(installHint(SAFARI)).toBe(
    "In the menu bar, choose File, then Add to Dock.",
  );
  expect(installHint(FIREFOX)).toContain("Chrome, Edge or Safari");
});

it("says where the install is when the browser has not offered one", async () => {
  as(CHROME);
  await act(async () => root.render(<ComputerApp />));
  expect(host.textContent).not.toContain("address bar");
  await act(async () => button()?.click());
  expect(host.querySelector('[role="status"]')?.textContent).toContain(
    "address bar",
  );
});

it("opens the browser's own install once, then says Installed", async () => {
  as(CHROME);
  await act(async () => root.render(<ComputerApp />));
  let sent!: ReturnType<typeof offer>;
  await act(async () => {
    sent = offer();
  });
  expect(sent.event.defaultPrevented).toBe(true);
  await act(async () => button()?.click());
  expect(sent.prompt).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[role="status"]')).toBeNull();
  await act(async () => {
    window.dispatchEvent(new Event("appinstalled"));
  });
  expect(host.textContent).toContain("Installed");
  expect(button()).toBeNull();
});

it("leaves a phone's own banner alone and sends the person to a computer", async () => {
  as(PHONE);
  await act(async () => root.render(<ComputerApp />));
  let sent!: ReturnType<typeof offer>;
  await act(async () => {
    sent = offer();
  });
  expect(sent.event.defaultPrevented).toBe(false);
  expect(button()).toBeNull();
  expect(host.textContent).toContain("on your computer");
});
