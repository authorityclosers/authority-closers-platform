import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { WaNumber } from "./whatsapp-client";
import { WhatsAppDispatchPolicy } from "./whatsapp-dispatch-policy";

vi.mock("../notice-center", () => ({ notify: vi.fn() }));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const NUMBER: WaNumber = {
  id: "test-number",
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
};
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function mount(number = NUMBER) {
  await act(async () =>
    root.render(<WhatsAppDispatchPolicy number={number} onSaved={() => {}} />),
  );
}
async function select(value: string) {
  const field = host.querySelector("select")!;
  await act(async () => {
    field.value = value;
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
function save() {
  return [...host.querySelectorAll("button")].find(
    (b) => b.textContent === "Save controls",
  )!;
}

it("requires confirmation before live sends and submits the checked revision once on double tap", async () => {
  const fetcher = vi.fn().mockImplementation(() => new Promise(() => {}));
  vi.stubGlobal("fetch", fetcher);
  await mount();
  await select("LIVE");
  expect(save().disabled).toBe(true);
  const switches = host.querySelectorAll<HTMLInputElement>(
    'input[role="switch"]',
  );
  await act(async () => switches[1].click());
  expect(save().disabled).toBe(false);
  await act(async () => {
    save().click();
    save().click();
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
  const command = JSON.parse(fetcher.mock.calls[0][1].body);
  expect(command).toMatchObject({
    mode: "LIVE",
    confirmLive: true,
    revision: 7,
  });
  expect(host.textContent).not.toContain("MANUAL_ONLY");
});

it("rejects suffix test numbers inline without an API call", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  await mount();
  await select("ALLOWLIST_ONLY");
  const input = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(input, "5550123");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => save().click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "country code",
  );
  expect(fetcher).not.toHaveBeenCalled();
});

it("shows the global stop and the rollout state without implying sends changed", async () => {
  await mount({
    ...NUMBER,
    dispatchPolicy: { ...NUMBER.dispatchPolicy!, globalStop: true },
  });
  expect(host.textContent).toContain("All sends stopped");
  await act(async () =>
    root.render(
      <WhatsAppDispatchPolicy
        number={{
          ...NUMBER,
          dispatchPolicy: { ...NUMBER.dispatchPolicy!, enforced: false },
        }}
        onSaved={() => {}}
      />,
    ),
  );
  expect(host.textContent).toContain("Current send rules stay in place");
});

it("can leave test-phone mode after entering an invalid number", async () => {
  const fetcher = vi.fn().mockImplementation(() => new Promise(() => {}));
  vi.stubGlobal("fetch", fetcher);
  await mount();
  await select("ALLOWLIST_ONLY");
  const input = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(input, "5550123");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await select("DRY_RUN");
  await act(async () => save().click());
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({
    mode: "DRY_RUN",
    allowlist: [],
  });
});
