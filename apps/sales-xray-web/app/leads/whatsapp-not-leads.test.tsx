import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { WaNotLeads } from "./whatsapp-client";
import { WhatsAppNotLeads } from "./whatsapp-not-leads";

vi.mock("../notice-center", () => ({ notify: vi.fn() }));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Fictional numbers.
const SAVED: WaNotLeads = {
  revision: 2,
  entries: [{ number: "+919811100022", label: "Partner" }],
  team: 3,
  canEdit: true,
};
let host: HTMLDivElement;
let root: Root;
let writes: Record<string, unknown>[];
let server: WaNotLeads;
let refuse: number | null;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  writes = [];
  server = structuredClone(SAVED);
  refuse = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      expect(input).toBe("/v1/lead-desk/whatsapp/not-leads");
      if (refuse) return json({ detail: "Not for you." }, refuse);
      if (init?.method === "PUT") {
        const command = JSON.parse(String(init.body));
        writes.push(command);
        server = {
          ...server,
          revision: server.revision + 1,
          entries: command.entries.map(
            (item: { number: string; label?: string | null }) => ({
              number: item.number.startsWith("+")
                ? item.number
                : `+91${item.number.replace(/\D/g, "")}`,
              label: item.label ?? null,
            }),
          ),
        };
      }
      return json(server);
    }),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function mount() {
  await act(async () => root.render(<WhatsAppNotLeads />));
}
function button(label: string) {
  return [...host.querySelectorAll("button")].find(
    (b) => b.textContent === label,
  )!;
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("lists the saved numbers and says the team's own numbers are left out", async () => {
  await mount();
  expect(host.textContent).toContain("Not leads");
  expect(host.textContent).toContain("Partner");
  expect(host.textContent).toContain("+919811100022");
  expect(host.textContent).toContain("3 from their profiles");
  expect(host.textContent).toContain("aren't changed");
});

it("adds and removes numbers, then saves once with the revision and a command id", async () => {
  await mount();
  const [number, label] = [...host.querySelectorAll("input")];
  await type(number, "98111 00033");
  await type(label, "Test phone");
  await act(async () => button("Add number").click());
  expect(host.textContent).toContain("Test phone");
  await act(async () => button("Remove").click()); // the Partner row
  const list = () => host.querySelector('ul[aria-label="Not leads"]')!;
  expect(list().textContent).not.toContain("Partner");
  expect(list().textContent).toContain("Test phone");
  await act(async () => {
    button("Save Not leads").click();
    button("Save Not leads")?.click();
  });
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    entries: [{ number: "98111 00033", label: "Test phone" }],
    expectedRevision: 2,
  });
  expect(String(writes[0].commandId)).toMatch(/^[0-9a-f-]{36}$/);
  expect(host.textContent).toContain("+919811100033");
  expect(host.textContent).toContain("Not leads saved.");
});

it("refuses a short or repeated number without an API call", async () => {
  await mount();
  const [number] = [...host.querySelectorAll("input")];
  await type(number, "12345");
  await act(async () => button("Add number").click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "full phone number",
  );
  await type(number, "098111 00022");
  await act(async () => button("Add number").click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "already",
  );
  expect(writes).toHaveLength(0);
});

it("shows nothing to someone who isn't an owner or admin", async () => {
  refuse = 403;
  await mount();
  expect(host.textContent).toBe("");
});
