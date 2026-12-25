// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import type { WaStatus } from "../leads/whatsapp-client";
import { forgetApps, useWhatsApp } from "./apps-store";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  forgetApps();
  vi.unstubAllGlobals();
});

const status = (word: string): WaStatus => ({
  configured: true,
  numbers: [],
  templates: [
    {
      name: "visit_time",
      language: "en",
      category: "UTILITY",
      status: word,
      text: "",
      parts: 0,
    },
  ],
});

it("never lets a look that began earlier undo what was just saved", async () => {
  let answer: (value: Response) => void = () => undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>((done) => (answer = done))),
  );
  let read: ReturnType<typeof useWhatsApp> | null = null;
  function Screen() {
    read = useWhatsApp();
    return <p>{read.value?.templates[0]?.status}</p>;
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(<Screen />));
  await act(async () => read!.set(status("PENDING")));
  await act(async () => answer(Response.json(status("REJECTED"))));
  expect(host.textContent).toBe("PENDING");
  // The next look counts again.
  await act(async () => read!.again());
  await act(async () => answer(Response.json(status("APPROVED"))));
  expect(host.textContent).toBe("APPROVED");
  await act(async () => root.unmount());
});
