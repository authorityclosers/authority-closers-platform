// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({ app: true }));
vi.mock("../../leads/native-phone", () => ({ inPhoneApp: () => phone.app }));
vi.mock("../../telemetry", () => ({ track: () => {} }));
vi.mock("./old-calls-client", () => ({
  readHandled: () => new Set(),
  readLooked: () => null,
  scanOldCalls: vi.fn(),
}));
vi.mock("./old-calls-sheet", () => ({
  OldCallsSheet: ({
    open,
    entry,
    onClose,
  }: {
    open: boolean;
    entry: string;
    onClose: () => void;
  }) => (open ? <button onClick={onClose}>Look from {entry}</button> : null),
}));

import { OldCallsCard } from "./old-calls-card";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  phone.app = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.history.replaceState(null, "", "/");
});
const arrive = async (address: string) => {
  window.history.replaceState({ kept: 1 }, "", address);
  await act(async () => root.render(<OldCallsCard />));
};
const look = () =>
  [...host.querySelectorAll("button")].find((item) =>
    item.textContent?.startsWith("Look from"),
  );

it("starts the look when Settings asked for it, once", async () => {
  await arrive("/analysis/calls?day=today#old-calls");
  expect(look()?.textContent).toBe("Look from setup");
  // A refresh, or coming back, finds the card alone.
  expect(window.location.search + window.location.hash).toBe("?day=today");
  expect(window.history.state).toEqual({ kept: 1 });
  await act(async () => look()!.click());
  expect(look()).toBeUndefined();
  expect(host.querySelector("section")).not.toBeNull();
});

it("waits for a tap on any other visit, and shows nothing outside the app", async () => {
  await arrive("/analysis/calls");
  expect(look()).toBeUndefined();
  await act(async () => host.querySelector("button")!.click());
  expect(look()?.textContent).toBe("Look from calls");
  await act(async () => root.render(null));
  phone.app = false;
  await arrive("/analysis/calls#old-calls");
  expect(host.textContent).toBe("");
});
