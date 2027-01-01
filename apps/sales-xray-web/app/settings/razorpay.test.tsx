// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({ iPhone: false }));
vi.mock("../in-app-client", async (original) => ({
  ...(await original<typeof import("../in-app-client")>()),
  useIPhoneApp: () => phone.iPhone,
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
}));

import type { PayAccount } from "../leads/products/pay-client";
import { RazorpayCard, RazorpayScreen } from "./razorpay";
import { subScreenAt } from "./settings-subscreens";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  phone.iPhone = false;
  vi.unstubAllGlobals();
});

const account = (part: Partial<PayAccount> = {}): PayAccount => ({
  connected: false,
  can_change: true,
  ready: true,
  key: null,
  test: false,
  since: null,
  by_name: null,
  webhook: null,
  events: [],
  heard_at: null,
  ...part,
});
const ON = account({
  connected: true,
  key: "rzp_live_…ab12",
  webhook: "https://app.example/hook",
  events: ["payment_link.paid"],
});
const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 6; turn += 1)
      await new Promise((done) => setTimeout(done, 0));
  });
async function draw(
  what: React.ReactNode,
  answer: (path: string, body: unknown) => unknown,
) {
  const calls: { path: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const path = String(input);
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : null;
      calls.push({ path, body });
      const said = answer(path, body);
      return said instanceof Response ? said : Response.json(said);
    }),
  );
  await act(async () => root.render(what));
  await settle();
  return calls;
}
const at = (feature: string) =>
  document.querySelector<HTMLButtonElement>(`[data-sx-feature="${feature}"]`);
const press = async (feature: string) => {
  await act(async () => at(feature)!.click());
  await settle();
};
const type = (field: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

it("has an address of its own in Settings", () => {
  expect(subScreenAt("/settings/apps/razorpay")?.title).toBe("Razorpay");
});

it("no card where the server has no such part", async () => {
  await draw(<RazorpayCard />, () =>
    Response.json({ detail: "Not Found" }, { status: 404 }),
  );
  expect(host.innerHTML).toBe("");
});

it("connects with both keys, then shows the secret of its messages once", async () => {
  const calls = await draw(<RazorpayScreen />, (path) =>
    path.endsWith("/connect")
      ? { account: ON, secret: "made-up-secret" }
      : { account: account(), links: [] },
  );
  const [id, key] = [...host.querySelectorAll("input")];
  await type(id, "not-a-key");
  await type(key, "made-up-key-secret");
  expect(at("settings_razorpay_connect")!.disabled).toBe(true);
  await type(id, "rzp_live_FICTIONAL12");
  await press("settings_razorpay_connect");
  expect(calls.at(-1)?.body).toEqual({
    key_id: "rzp_live_FICTIONAL12",
    key_secret: "made-up-key-secret",
  });
  expect(host.textContent).toContain("made-up-secret");
  // What was typed is gone from the page.
  expect(host.innerHTML).not.toContain("made-up-key-secret");
});

it("a lost secret is made anew, and the kept one is never asked for", async () => {
  const calls = await draw(<RazorpayScreen />, (path) =>
    path.endsWith("/hook")
      ? {
          account: { ...ON, webhook: "https://app.example/new-hook" },
          secret: "another-made-up-secret",
        }
      : { account: ON, links: [] },
  );
  expect(host.textContent).toContain("Lost it? Make a new one");
  await press("settings_razorpay_secret");
  expect(calls.at(-1)?.path).toBe("/v1/lead-desk/razorpay/hook");
  expect(host.textContent).toContain("another-made-up-secret");
  expect(host.textContent).toContain("https://app.example/new-hook");
  expect(host.textContent).toContain("isn’t shown again");
});

it("the iPhone app has no card and no keys", async () => {
  phone.iPhone = true;
  const say = () => ({ account: account(), links: [] });
  await draw(<RazorpayCard />, say);
  expect(host.innerHTML).toBe("");
  await draw(<RazorpayScreen />, say);
  expect(host.querySelector("input")).toBeNull();
  expect(host.textContent).toContain("isn’t in the iPhone app");
});

it("who may not change it sees how it stands and no keys", async () => {
  await draw(<RazorpayScreen />, () => ({
    account: account({ can_change: false }),
    links: [],
  }));
  expect(host.querySelector("input")).toBeNull();
  expect(host.textContent).toContain("An owner or an admin connects it.");
});

it("says what stays before it disconnects", async () => {
  const calls = await draw(<RazorpayScreen />, (path) =>
    path.endsWith("/disconnect")
      ? { account: account() }
      : { account: ON, links: [] },
  );
  await press("settings_razorpay_disconnect");
  expect(calls).toHaveLength(1);
  expect(host.textContent).toContain("Links that are out still work");
  await press("settings_razorpay_disconnect_yes");
  expect(calls.at(-1)?.path).toContain("/disconnect");
  expect(at("settings_razorpay_connect")).toBeTruthy();
});

it("other keys are another webhook: the step opens again and says what is left", async () => {
  const live = { ...ON, heard_at: new Date().toISOString() };
  const test = {
    ...ON,
    test: true,
    key: "rzp_test_…ab12",
    webhook: "https://app.example/test-hook",
  };
  await draw(<RazorpayScreen />, (path) =>
    path.endsWith("/connect")
      ? { account: test, secret: "made-up-test-secret" }
      : { account: live, links: [] },
  );
  expect(host.textContent).toContain("Razorpay tells us");
  expect(host.textContent).not.toContain("https://app.example/hook");
  await press("settings_razorpay_change");
  const [id, key] = [...host.querySelectorAll("input")];
  await type(id, "rzp_test_FICTIONAL12");
  await type(key, "made-up-key-secret");
  await press("settings_razorpay_connect");
  expect(host.textContent).not.toContain("Razorpay tells us");
  expect(host.textContent).toContain("one step left");
  expect(host.textContent).toContain("Open Razorpay below in Test Mode");
  expect(host.textContent).toContain("https://app.example/test-hook");
  expect(host.textContent).toContain("made-up-test-secret");
});
