import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { WaWay } from "../leads/whatsapp-client";
import { WayOn } from "./way-on";

const NOW = new Date("2027-01-12T09:00:00Z");
const LINK = "https://wa.me/910000000000?text=Hi";
const HELD: WaWay = {
  key: "write_first",
  messageId: "m1",
  link: LINK,
  text: "Hi Fictional Homes, I'd like to know more.",
  againAt: "2027-01-13T09:00:00Z",
};
const CALL = { href: "/leads?lead=l1&call=1" };

let root: Root;
let host: HTMLDivElement;
const copied = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  copied.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: copied },
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.querySelectorAll("dialog").forEach((node) => node.remove());
  Reflect.deleteProperty(navigator, "share");
  Reflect.deleteProperty(navigator, "clipboard");
  vi.unstubAllGlobals();
});

const show = (way: WaWay, manages = false) =>
  act(async () =>
    root.render(
      <WayOn
        way={way}
        name="Asha"
        manages={manages}
        callLink={CALL}
        now={NOW}
      />,
    ),
  );
const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (node) => node.textContent?.trim() === name,
  )!;
const links = () =>
  [...host.querySelectorAll("a")].map((node) => node.textContent);

it("an offer held back: what happened, when it may be tried, and their own first message", async () => {
  await show(HELD);
  expect(host.textContent).toContain("WhatsApp held this one back");
  expect(host.textContent).toContain("If they write first, you can chat");
  // Honest: nothing is promised to go later.
  expect(host.textContent).toContain("won’t go again by itself");
  expect(host.textContent).toContain("you can try from");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(links()).toEqual(["Call"]);
  await act(async () => button("Let them write first").click());
  const sheet = document.querySelector("dialog")!;
  expect(sheet.textContent).toContain("Asha can scan this");
  expect(sheet.textContent).toContain(HELD.text!);
  expect(sheet.querySelector("svg title")?.textContent).toContain("WhatsApp");
  // No share sheet on this device: the link is copied.
  expect(button("Share link")).toBeUndefined();
  await act(async () => button("Copy link").click());
  expect(copied).toHaveBeenCalledWith(LINK);
  expect(button("Copied")).toBeTruthy();
});

it("shares the link where the phone can, and copies it when sharing fails", async () => {
  const share = vi.fn().mockRejectedValueOnce(new Error("no app"));
  Object.defineProperty(navigator, "share", {
    configurable: true,
    value: share,
  });
  await show(HELD);
  await act(async () => button("Let them write first").click());
  await act(async () => button("Share link").click());
  expect(share).toHaveBeenCalledWith({ url: LINK });
  expect(copied).toHaveBeenCalledWith(LINK);
});

it("says nothing of a later try once its day has come", async () => {
  await show({ ...HELD, againAt: "2027-01-12T08:00:00Z" });
  expect(host.textContent).not.toContain("try from");
});

it("no link to the number: call is what is left", async () => {
  await show({ ...HELD, link: null });
  expect(button("Let them write first")).toBeUndefined();
  expect(links()).toEqual(["Call"]);
});

it("every other no has one sentence and its own way on", async () => {
  await show({ key: "call", messageId: "m1" });
  expect(host.textContent).toContain("This number isn’t on WhatsApp");
  expect(links()).toEqual(["Call"]);

  await show({ key: "payment", messageId: "m1" });
  expect(host.textContent).toContain("Your owner can add one");
  expect(links()).toEqual(["Call"]);
  await show({ key: "payment", messageId: "m1" }, true);
  expect(links()).toEqual(["Add it", "Call"]);

  await show({ key: "test_mode", messageId: "m1" });
  expect(host.textContent).toContain("Your owner can finish its setup");
  await show({ key: "test_mode", messageId: "m1" }, true);
  expect(host.querySelector("a")?.getAttribute("href")).toBe(
    "/settings/apps/whatsapp",
  );
});
