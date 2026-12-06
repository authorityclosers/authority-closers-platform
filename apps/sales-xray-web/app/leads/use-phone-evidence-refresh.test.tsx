import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import {
  notifyLeadEvidenceChanged,
  usePhoneEvidenceRefresh,
} from "./use-phone-evidence-refresh";
const phone = vi.hoisted(() => ({
  app: true,
  signal: null as null | ((event: string) => void),
}));
vi.mock("./native-phone", () => ({
  inPhoneApp: () => phone.app,
  onPhoneSignal: (callback: (event: string) => void) => {
    phone.signal = callback;
    return () => {
      phone.signal = null;
    };
  },
}));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
function Probe({
  lead,
  refresh,
}: {
  lead: string | null;
  refresh: () => void;
}) {
  usePhoneEvidenceRefresh(lead, refresh);
  return null;
}
beforeEach(() => {
  vi.useFakeTimers();
  phone.app = true;
  phone.signal = null;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
async function mount(lead: string | null, refresh: () => void) {
  await act(async () => root.render(<Probe lead={lead} refresh={refresh} />));
}
async function tick() {
  await act(async () => vi.advanceTimersByTime(160));
}
it("refreshes history after native evidence and coalesces resume/calls signals", async () => {
  const refresh = vi.fn();
  await mount("lead-a", refresh);
  await act(async () => {
    phone.signal?.("calls");
    phone.signal?.("resume");
  });
  await tick();
  expect(refresh).toHaveBeenCalledOnce();
});
it("waits until visible and ignores unrelated recording signals", async () => {
  const refresh = vi.fn();
  await mount("lead-a", refresh);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  await act(async () => {
    phone.signal?.("calls");
    phone.signal?.("recordings");
  });
  await tick();
  expect(refresh).not.toHaveBeenCalled();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await tick();
  expect(refresh).toHaveBeenCalledOnce();
});
it("cancels a stale lead's scheduled refresh and uses the latest callback", async () => {
  const first = vi.fn(),
    second = vi.fn();
  await mount("lead-a", first);
  await act(async () => phone.signal?.("calls"));
  await mount("lead-b", second);
  await tick();
  expect(first).not.toHaveBeenCalled();
  expect(second).not.toHaveBeenCalled();
  await act(async () => phone.signal?.("calls"));
  await tick();
  expect(second).toHaveBeenCalledOnce();
});
it("does not subscribe in a browser or without a lead", async () => {
  phone.app = false;
  const refresh = vi.fn();
  await mount("lead-a", refresh);
  expect(phone.signal).toBeNull();
  phone.app = true;
  await mount(null, refresh);
  expect(phone.signal).toBeNull();
});

it.each([true, false])(
  "scopes manual refreshes and cancels them on lead change (phone=%s)",
  async (app) => {
    phone.app = app;
    const refresh = vi.fn();
    await mount("lead-a", refresh);
    await act(async () => notifyLeadEvidenceChanged("lead-b"));
    await tick();
    expect(refresh).not.toHaveBeenCalled();
    await act(async () => notifyLeadEvidenceChanged("lead-a"));
    await mount("lead-b", refresh);
    await tick();
    expect(refresh).not.toHaveBeenCalled();
    await act(async () => notifyLeadEvidenceChanged("lead-b"));
    await tick();
    expect(refresh).toHaveBeenCalledOnce();
  },
);

it("defers a hidden browser attachment refresh until visible without refreshing unrelated resumes", async () => {
  phone.app = false;
  const refresh = vi.fn();
  await mount("lead-a", refresh);
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await tick();
  expect(refresh).not.toHaveBeenCalled();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  await act(async () => notifyLeadEvidenceChanged("lead-a"));
  await tick();
  expect(refresh).not.toHaveBeenCalled();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await tick();
  expect(refresh).toHaveBeenCalledOnce();
});
