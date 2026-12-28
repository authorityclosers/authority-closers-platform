// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const address = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(address.query),
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
}));

import type { AdEvent } from "../leads/journey/journey-client";
import { MetaPart } from "./meta-part";
import { canRetry, eventName, fateOf } from "./meta-words";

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
  address.query = "";
  vi.unstubAllGlobals();
});

const sent = (part: Partial<AdEvent> = {}): AdEvent => ({
  id: "event-1",
  provider: "meta",
  leadId: "lead-1",
  leadName: "Asha Fictional",
  stageLabel: "Won",
  eventName: "Won",
  status: "delivered",
  attempts: 1,
  eventTime: new Date().toISOString(),
  deliveredAt: null,
  error: null,
  test: false,
  ...part,
});
const site = (id: string, pixel: string | null) => ({
  site_id: id,
  host: `${id}.example.com`,
  label: id,
  status: "active",
  pages: [],
  test: false,
  tags: { meta_pixel: pixel },
});
const websites = (...sites: object[]) => ({
  on: true,
  key: "k",
  script_url: "https://app.example/sx.js",
  snippet: null,
  period_days: 30,
  sites,
  now: new Date().toISOString(),
  company_pixel: "910000000000000",
});
const stages = (recent: AdEvent[] = [], destination: object | null = {}) => ({
  version: 7,
  settling: 0,
  sendsAt: null,
  recent,
  providers: [
    {
      id: "meta",
      name: "Meta",
      destination,
      matches: [
        {
          stageKey: "won",
          stageLabel: "Won",
          kind: "won",
          suggested: "Won",
          saved: "Won",
          state: "on",
          words: null,
        },
        {
          stageKey: "lost",
          stageLabel: "Lost",
          kind: "lost",
          suggested: "Lost",
          saved: null,
          state: "off",
          words: null,
        },
      ],
    },
  ],
});
type Call = { path: string; method: string; body: unknown };
function server(answer: (call: Call) => unknown) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const call = {
        path: String(input),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      };
      calls.push(call);
      return Response.json(answer(call));
    }),
  );
  return calls;
}
const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 6; turn += 1)
      await new Promise((done) => setTimeout(done, 0));
  });
const draw = async () => {
  await act(async () => root.render(<MetaPart round="1" />));
  await settle();
};
const all = (feature: string) => [
  ...document.querySelectorAll<HTMLElement>(`[data-sx-feature="${feature}"]`),
];
const press = async (feature: string, at = 0) => {
  await act(async () => all(feature)[at].click());
  await settle();
};
const type = (feature: string, value: string) =>
  act(async () => {
    const field = all(feature)[0] as HTMLInputElement;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

it("from a website's tags its own sheet opens, with the ID the test found", async () => {
  address.query = "site=s2&id=910000000000007";
  const calls = server(({ path }) =>
    path.includes("/websites")
      ? websites(site("s1", null), site("s2", "910000000000002"))
      : stages(),
  );
  await draw();
  const field = all("meta_site_pixel_type")[0] as HTMLInputElement;
  expect(field.value).toBe("910000000000007");
  // Written, not saved: a person says so.
  expect(calls.every((one) => one.method === "GET")).toBe(true);
  await press("meta_site_save");
  expect(calls.at(-1)).toMatchObject({
    method: "PUT",
    body: { meta_pixel: "910000000000007" },
  });
  // What is no Pixel ID is not written at all.
  act(() => root.unmount());
  root = createRoot(host);
  address.query = "site=s1&id=<b>1</b>";
  await draw();
  expect((all("meta_site_pixel_type")[0] as HTMLInputElement).value).toBe("");
});

it("each website says whose Pixel runs there, and takes one of its own", async () => {
  const calls = server(({ path }) =>
    path.includes("/websites")
      ? websites(site("one", null), site("two", "910000000000002"))
      : stages(),
  );
  await draw();
  expect(all("meta_site_pixel")[0].textContent).toContain("the company’s");
  expect(all("meta_site_pixel")[1].textContent).toContain("910000000000002");
  await press("meta_site_pixel");
  await type("meta_site_pixel_type", "12345");
  expect((all("meta_site_save")[0] as HTMLButtonElement).disabled).toBe(true);
  await type("meta_site_pixel_type", "910000000000009");
  await press("meta_site_save");
  expect(calls.find((one) => one.method === "PUT")).toMatchObject({
    path: "/v1/lead-desk/websites/one/tags",
    body: { meta_pixel: "910000000000009" },
  });
});

it("only the stage that was changed is saved", async () => {
  const calls = server(({ path }) =>
    path.includes("/websites") ? websites(site("one", null)) : stages(),
  );
  await draw();
  expect(all("meta_stage")[1].textContent).toContain("Nothing");
  await press("meta_stage");
  await press("meta_stage_off");
  expect(calls.find((one) => one.method === "PUT")?.body).toEqual({
    expectedVersion: 7,
    events: { won: null },
  });
});

it("a failed event says why, and goes once more", async () => {
  const calls = server(({ path }) =>
    path.includes("/websites")
      ? websites()
      : path.endsWith("/retry")
        ? stages([sent({ status: "pending" })])
        : stages([sent({ status: "rejected", error: "meta_190" })]),
  );
  await draw();
  expect(host.textContent).toContain("Meta is signed out");
  await press("meta_event_retry");
  expect(calls.at(-1)?.path).toContain("/journey/ads/events/event-1/retry");
  expect(host.textContent).toContain("On its way");
});

it("nothing of it stands before Meta is connected", async () => {
  server(({ path }) =>
    path.includes("/websites") ? websites() : stages([], null),
  );
  await draw();
  expect(host.textContent).toBe("");
});

it("every ending has plain words, and only a lost one goes again", () => {
  expect(fateOf(sent())).toEqual({ tone: "good", title: "Meta got it" });
  expect(fateOf(sent({ status: "dropped", error: "moved" })).why).toBe(
    "The lead had moved on by then.",
  );
  expect(fateOf(sent({ status: "dead_letter", error: "a_new_code" })).why).toBe(
    "Meta couldn’t use what was sent.",
  );
  expect(canRetry(sent({ status: "dropped" }))).toBe(false);
  expect(canRetry(sent({ status: "dead_letter" }))).toBe(true);
  expect(eventName("  Site   visit ")).toBe("Site visit");
  expect(eventName("भेट")).toBeNull();
});
