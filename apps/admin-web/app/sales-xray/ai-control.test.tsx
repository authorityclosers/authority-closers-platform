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
      deterministic: false,
      selectable: true,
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

it("offers only selectable feature controls and keeps other features on defaults", async () => {
  await act(async () => root.render(<AiControl data={DATA} tab="routing" />));
  expect(host.textContent).toContain("Default: approved lesson library");
  expect(host.textContent).toContain("Uses default.");
  expect(host.querySelectorAll("select").length).toBe(1);
  expect(button("Save route").disabled).toBe(true);
  expect(button("Test this feature").disabled).toBe(true);
});

it("saves a tested provider/model, requires save before feature test and restores default", async () => {
  const requests: { path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit) => {
      requests.push({ path, body: JSON.parse(init.body as string) });
      return new Response(
        JSON.stringify({ ok: true, revision: requests.length }),
        { status: 200 },
      );
    }),
  );
  const connection = {
    id: "fictional-connection",
    provider: "Example provider",
    kind: "openai",
    base_url: null,
    hint: "1234",
    models: ["first-model", "second-model"],
    tested: true,
    legacy: false,
  };
  await act(async () =>
    root.render(
      <AiControl data={{ ...DATA, connections: [connection] }} tab="routing" />,
    ),
  );
  const provider = host.querySelector("select")!;
  await act(async () => {
    provider.value = connection.id;
    provider.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(button("Save route").disabled).toBe(false);
  expect(button("Test this feature").disabled).toBe(true);
  const model = host.querySelectorAll("select")[1];
  await act(async () => {
    model.value = "second-model";
    model.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => button("Save route").click());
  expect(requests[0].body).toMatchObject({
    feature: "ask_dipak",
    expected_revision: 0,
    targets: [{ connection_id: connection.id, model: "second-model" }],
  });
  expect(button("Test this feature").disabled).toBe(false);
  await act(async () => button("Test this feature").click());
  expect(requests[1].path).toBe("/v1/admin/providers/control/feature_test");
  expect(requests[1].body.expected_revision).toBe(1);
  await act(async () => {
    provider.value = "";
    provider.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => button("Save route").click());
  expect(requests[2].body.targets).toEqual([]);
  expect(host.textContent).toContain("Default restored");
  expect(button("Test this feature").disabled).toBe(true);
});

it("keeps a retired provider identifiable, shows unknown cost and links the existing ledger", async () => {
  await act(async () =>
    root.render(
      <AiControl
        data={{
          ...DATA,
          usage: [
            {
              day: "2026-12-02",
              connection_id: "retired",
              provider: "Example provider",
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
  expect(host.textContent).toContain("Example provider");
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
