// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
import { AiControl } from "./ai-control";
import { normalizeAiControl, type AiControlData } from "./ai-control-data";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const DATA: AiControlData = {
  environment: "staging",
  sealing: true,
  connections: [],
  usage: [],
  features: [
    {
      id: "ask_dipak",
      name: "Ask Dipak",
      revision: 0,
      targets: [],
      frozen: false,
      deterministic: true,
    },
    {
      id: "call_report",
      name: "Call report",
      revision: 0,
      targets: [],
      frozen: true,
      deterministic: false,
    },
    {
      id: "lead_desk_ai",
      name: "Lead replies",
      revision: 0,
      targets: [],
      frozen: false,
      deterministic: false,
    },
  ],
};
let host: HTMLDivElement, root: Root;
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
const button = (label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
async function input(element: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

it("requires a successful connection test before save and clears the credential after save", async () => {
  const requests: { path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit) => {
      requests.push({ path, body: JSON.parse(init.body as string) });
      return new Response(
        JSON.stringify(
          path.endsWith("test") ? { receipt: "test-proof" } : { ok: true },
        ),
        { status: 200 },
      );
    }),
  );
  await act(async () => root.render(<AiControl data={DATA} tab="hub" />));
  expect(button("Save key").disabled).toBe(true);
  const password = host.querySelector<HTMLInputElement>(
    'input[type="password"]',
  )!;
  await input(password, "fictional-secret-never-retained");
  await input(
    host.querySelector<HTMLInputElement>('input[list="ai-models"]')!,
    "test-model",
  );
  await act(async () => button("Test connection").click());
  expect(button("Save key").disabled).toBe(false);
  await act(async () => button("Save key").click());
  expect(password.value).toBe("");
  expect(button("Save key").disabled).toBe(true);
  expect(host.textContent).not.toContain("fictional-secret-never-retained");
  expect(requests.map((r) => r.path)).toEqual([
    "/v1/admin/providers/control/test",
    "/v1/admin/providers/control/save",
  ]);
  expect(requests[1].body.receipt).toBe("test-proof");
});

it.each([
  ["deepgram", "nova-3"],
  ["elevenlabs", "scribe_v2"],
])(
  "tests and saves %s with its native model and clears the key on provider change",
  async (kind, model) => {
    const requests: { path: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init: RequestInit) => {
        requests.push({ path, body: JSON.parse(init.body as string) });
        return new Response(
          JSON.stringify(
            path.endsWith("test") ? { receipt: "speech-proof" } : { ok: true },
          ),
          { status: 200 },
        );
      }),
    );
    await act(async () => root.render(<AiControl data={DATA} tab="hub" />));
    const select = host.querySelector("select")!;
    await act(async () => {
      select.value = kind;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(
      host.querySelector<HTMLInputElement>('input[list="ai-models"]')!.value,
    ).toBe(model);
    expect(host.textContent).toContain("generated silence");
    const password = host.querySelector<HTMLInputElement>(
      'input[type="password"]',
    )!;
    await input(password, "synthetic-speech-key");
    await act(async () => button("Test connection").click());
    expect(button("Save key").disabled).toBe(false);
    await act(async () => button("Save key").click());
    expect(requests[0].body).toMatchObject({ kind, provider: kind, model });
    expect(requests[1].body.receipt).toBe("speech-proof");
    expect(password.value).toBe("");
    await input(password, "another-synthetic-key");
    await act(async () => {
      select.value = "openai";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(password.value).toBe("");
    expect(button("Save key").disabled).toBe(true);
  },
);

it("keeps protected features explicit and does not invent Ask Dipak AI calls", async () => {
  await act(async () => root.render(<AiControl data={DATA} tab="routing" />));
  expect(host.textContent).toContain("No AI request is added");
  expect(host.textContent).toContain("Requires a new approved call plan");
  expect(host.textContent).toContain("Execution is pending");
  expect(host.querySelectorAll("button").length).toBe(2);
});

it("shows unknown cost and points legacy usage to the existing ledger", async () => {
  await act(async () =>
    root.render(
      <AiControl
        data={{
          ...DATA,
          usage: [
            {
              day: "2026-12-02",
              connection_id: "retired",
              feature: "lead_desk_ai",
              attempts: 1,
              input_tokens: null,
              output_tokens: null,
              cost_usd: null,
              unknown_cost: 1,
            },
          ],
        }}
        tab="usage"
      />,
    ),
  );
  expect(host.textContent).toContain("Cost unknown");
  expect(host.textContent).toContain("1 unpriced");
  expect(host.querySelector('a[href="/ai-spend"]')).not.toBeNull();
});

it("projects connection fields without carrying secrets from unexpected server properties", () => {
  const data = normalizeAiControl({
    ...DATA,
    connections: [
      {
        id: "c",
        provider: "openai",
        hint: "1234",
        models: [],
        key: "fictional-secret",
      },
    ],
  });
  expect(JSON.stringify(data)).not.toContain("fictional-secret");
});

it("shows an unavailable state when an older server has no control schema", async () => {
  await act(async () =>
    root.render(<AiControl data={normalizeAiControl({})} tab="hub" />),
  );
  expect(host.textContent).toContain("AI settings unavailable");
  expect(host.querySelector('input[type="password"]')).toBeNull();
  expect(host.textContent).not.toContain("No providers saved");
});
