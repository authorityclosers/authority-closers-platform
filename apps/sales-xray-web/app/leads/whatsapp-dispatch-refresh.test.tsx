import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { WhatsAppSettings } from "./whatsapp-settings";
import type { WaStatus } from "./whatsapp-client";

vi.mock("../notice-center", () => ({ notify: vi.fn() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => null }));
vi.mock("./app-connect", () => ({ useAppConnect: () => vi.fn() }));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const initial: WaStatus = {
  configured: true,
  templates: [],
  numbers: [
    {
      id: "synthetic-number",
      displayNumber: "+12025550123",
      autoReplies: { firstReply: { on: false }, outOfHours: { on: false } },
      dispatchPolicy: {
        mode: "MANUAL_ONLY",
        allowlist: [],
        paused: false,
        revision: 7,
        enforced: true,
        globalStop: false,
      },
    },
  ],
};
let host: HTMLDivElement;
let root: Root;
let server: WaStatus;
let writes: Record<string, unknown>[];
beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  server = structuredClone(initial);
  writes = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      if (input.endsWith("/dispatch-policy")) {
        const command = JSON.parse(init!.body as string);
        writes.push(command);
        if (command.revision !== server.numbers[0].dispatchPolicy!.revision)
          return new Response(
            JSON.stringify({ detail: "Refresh before saving." }),
            { status: 409 },
          );
        server.numbers[0].dispatchPolicy = {
          ...server.numbers[0].dispatchPolicy!,
          mode: command.mode,
          allowlist: command.allowlist,
          paused: command.paused,
          revision: command.revision + 1,
        };
        return new Response(JSON.stringify(server), {
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(server), {
        headers: { "content-type": "application/json" },
      });
    }),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
function button(label: string) {
  return [...host.querySelectorAll("button")].find(
    (b) => b.textContent === label,
  )!;
}
async function mountAndRefresh(paused: boolean) {
  await act(async () => root.render(<WhatsAppSettings />));
  server.numbers[0].dispatchPolicy = {
    ...server.numbers[0].dispatchPolicy!,
    revision: 8,
    paused,
  };
  // Actual parent action obtains a complete fresh status, without unmounting the form.
  await act(async () => button("Check with Meta").click());
}

it("reconciles the actual parent badge, pause switch and pristine form", async () => {
  await mountAndRefresh(true);
  expect(host.textContent).toContain("Sends paused");
  expect(
    host.querySelector<HTMLInputElement>('input[role="switch"]')!.checked,
  ).toBe(true);
  expect(button("Save controls")).toBeUndefined();
  expect(button("Load latest controls")).toBeUndefined();
  expect(writes).toHaveLength(0);
});

it("uses a revision-only parent refresh for the next edit and next successful save", async () => {
  await mountAndRefresh(false);
  expect(button("Save controls")).toBeUndefined();
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[role="switch"]')!.click(),
  );
  await act(async () => button("Save controls").click());
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ paused: true, revision: 8 });
  expect(host.textContent).toContain("Controls saved");
  expect(button("Save controls")).toBeUndefined();
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[role="switch"]')!.click(),
  );
  await act(async () => button("Save controls").click());
  expect(writes[1]).toMatchObject({ paused: false, revision: 9 });
});

it("keeps unsaved edits blocked until the user explicitly loads fresh controls", async () => {
  await act(async () => root.render(<WhatsAppSettings />));
  const mode = host.querySelector<HTMLSelectElement>("select")!;
  await act(async () => {
    mode.value = "LIVE";
    mode.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const confirm = [
    ...host.querySelectorAll<HTMLInputElement>('input[role="switch"]'),
  ][1];
  await act(async () => confirm.click());
  expect(button("Save controls").disabled).toBe(false);
  server.numbers[0].dispatchPolicy = {
    ...server.numbers[0].dispatchPolicy!,
    revision: 8,
    paused: true,
  };
  await act(async () => button("Check with Meta").click());
  expect(mode.value).toBe("LIVE");
  expect(
    host.querySelector<HTMLInputElement>('input[role="switch"]')!.checked,
  ).toBe(false);
  expect(button("Save controls").disabled).toBe(true);
  await act(async () => button("Save controls").click());
  expect(writes).toHaveLength(0);
  expect(host.textContent).toContain("Your edits are kept");
  await act(async () => button("Load latest controls").click());
  expect(mode.value).toBe("MANUAL_ONLY");
  expect(
    host.querySelector<HTMLInputElement>('input[role="switch"]')!.checked,
  ).toBe(true);
  expect(button("Save controls")).toBeUndefined();
  expect(button("Load latest controls")).toBeUndefined();
  await act(async () => {
    mode.value = "LIVE";
    mode.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[role="switch"]')!.click(),
  );
  expect(button("Save controls").disabled).toBe(true);
});
