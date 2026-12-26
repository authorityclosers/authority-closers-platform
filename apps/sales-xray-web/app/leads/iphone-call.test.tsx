// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { usePhoneAppCall } from "./lead-sheet";
import type { NativeCall } from "./native-phone";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

function Lead({ onCall }: { onCall: (call: NativeCall) => void }) {
  usePhoneAppCall("lead-1", onCall);
  return null;
}

it("asks how it went once, after the iPhone says the call ended", async () => {
  const call = {
    leadId: "lead-1",
    startedMs: Date.now() - 60_000,
    endedMs: null as number | null,
    durationSeconds: 40,
    connected: true,
    result: "answered",
  };
  let last: unknown = null;
  vi.stubGlobal("webkit", {
    messageHandlers: { SXTools: { postMessage: async () => last } },
  });
  const heard = vi.fn();
  const host = document.createElement("div");
  let root = createRoot(host);
  const settle = () => act(async () => void (await Promise.resolve()));
  act(() => root.render(<Lead onCall={heard} />));
  await settle();
  const tell = (detail: unknown) =>
    act(() => {
      window.dispatchEvent(new CustomEvent("sx-iphone", { detail }));
    });
  tell({ call });
  expect(heard).not.toHaveBeenCalled();
  last = { ...call, endedMs: Date.now() };
  tell({ call: last });
  expect(heard).toHaveBeenCalledTimes(1);

  // The lead opened again: the phone still has the call, nobody is asked twice.
  act(() => root.unmount());
  root = createRoot(host);
  act(() => root.render(<Lead onCall={heard} />));
  await settle();
  expect(heard).toHaveBeenCalledTimes(1);
  act(() => root.unmount());
});
