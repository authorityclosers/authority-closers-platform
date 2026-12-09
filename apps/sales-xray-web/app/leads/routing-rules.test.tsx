import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { Routing } from "./routing-client";
import { RoutingRules } from "./routing-rules";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// Who gets which leads (owner #39 and #42, 27 Oct 2026; Lead OS's routing
// rules): rules as sentences, edited in a sheet, saved at once, and tried.
let root: Root;
let host: HTMLDivElement;
let status = 200;
const sent: { method: string; url: string; body?: unknown }[] = [];

const PRIYA = "aaaaaaaa-0000-4000-8000-000000000001";
const RAHUL = "bbbbbbbb-0000-4000-8000-000000000002";

const routing = (over: Partial<Routing> = {}): Routing => ({
  schema: "lead-desk/1",
  revision: 7,
  can_edit: true,
  value_answer: "budget",
  rules: [
    {
      id: "r1",
      name: "Big budgets",
      enabled: true,
      when: [
        { field: "source", values: ["meta"] },
        { field: "value", op: "at_least", low: 100000, high: null },
      ],
      give_to: [PRIYA, RAHUL],
    },
  ],
  sources: {
    meta: "Facebook and Instagram lead ads",
    webhook: "Website forms and other apps",
  },
  people: [
    {
      person_id: PRIYA,
      name: "Priya Example",
      available: true,
      open_leads: 12,
      max_open: 50,
    },
    {
      person_id: RAHUL,
      // Arrives in lower case; shown with capitals.
      name: "rahul example",
      available: false,
      open_leads: 3,
      max_open: null,
    },
  ],
  questions: [
    {
      key: "budget",
      label: "Your budget",
      answered: 40,
      examples: ["50 lakh", "1 crore"],
    },
  ],
  forms: [
    {
      id: "1111111111111111",
      name: "Hiring form",
      status: "ACTIVE",
      leads: 12,
      page_id: "p1",
      page_name: "Fictional Estates",
    },
    {
      id: "2222222222222222",
      name: "Sales form",
      status: "ACTIVE",
      leads: 40,
      page_id: "p1",
      page_name: "Fictional Estates",
    },
    {
      id: "3333333333333333",
      name: "Old sales form",
      status: "ARCHIVED",
      leads: null,
      page_id: "p1",
      page_name: "Fictional Estates",
    },
    {
      id: "4444444444444444",
      name: "Sales enquiry",
      status: "ACTIVE",
      leads: 3,
      page_id: "p2",
      page_name: "Fictional Homes",
    },
  ],
  ...over,
});

beforeEach(() => {
  sent.length = 0;
  status = 200;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    sent.push({ method, url, body });
    if (String(url).includes("/people/characters"))
      return Response.json({ characters: [] });
    if (status !== 200) return Response.json({ detail: "No." }, { status });
    if (url.endsWith("/routing-rules/try"))
      return Response.json({
        person_id: PRIYA,
        name: "Priya Example",
        rule: 1,
        rule_name: "Big budgets",
        why: "Value ₹2,00,000 ≥ ₹1,00,000: Priya (rule 1)",
        passed_over: [],
      });
    if (method === "PUT")
      return Response.json(
        routing({
          revision: 8,
          rules: body.rules,
          value_answer: body.value_answer,
        }),
      );
    return Response.json(routing());
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const settle = async () =>
  act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
  });

const button = (label: string) =>
  [...document.querySelectorAll("button")].find(
    (item) => item.textContent?.trim() === label,
  );

const byLabel = (label: string) =>
  document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;

const type = async (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

// A picker found by its name; then the row with this key.
const pick = async (name: string, key: string) => {
  const picker = [
    ...document.querySelectorAll<HTMLButtonElement>(
      'button[aria-haspopup="listbox"]',
    ),
  ].find((item) => item.textContent?.startsWith(name))!;
  await act(async () => picker.click());
  await act(async () =>
    picker
      .parentElement!.querySelector<HTMLElement>(
        `[role="option"][data-key="${key}"]`,
      )!
      .click(),
  );
};

const show = async () => {
  await act(async () => root.render(<RoutingRules />));
  await settle();
};

it("reads each rule as one plain sentence", async () => {
  await show();
  const rule = host.querySelector("li")!;
  expect(rule.querySelector("strong")!.textContent).toBe(
    "Any form → Priya Example and Rahul Example",
  );
  expect(rule.textContent).toContain("In turn");
  // What the simple row doesn't say stays visible, and the rule's own name.
  expect(rule.textContent).toContain(
    "Source is Facebook and Instagram lead ads",
  );
  expect(rule.textContent).toContain("Value ₹1,00,000 or more");
  expect(rule.textContent).toContain("Called “Big budgets”");
});

it("stays away where the server doesn't offer it", async () => {
  status = 403;
  await show();
  expect(host.innerHTML).toBe("");
});

it("waits for Save, then saves every rule at once with the revision", async () => {
  await show();
  const toggle = host.querySelector<HTMLInputElement>('input[role="switch"]')!;
  await act(async () => toggle.click());
  expect(host.textContent).toContain("You have changes that aren't saved yet.");
  await act(async () => button("Save")!.click());
  await settle();
  const put = sent.find((item) => item.method === "PUT")!;
  expect(put.url).toBe("/v1/lead-desk/routing-rules");
  expect(put.body).toMatchObject({
    expected_revision: 7,
    value_answer: "budget",
    rules: [{ id: "r1", enabled: false }],
  });
  expect(host.textContent).toContain("Rules saved. New leads follow them now.");
});

it("adds a rule in two steps, a form then a person, and names it", async () => {
  await show();
  await act(async () => button("Add a rule")!.click());
  expect(button("Done")!.disabled).toBe(true);
  await act(async () => formBox("Hiring form").click());
  expect(button("Done")!.disabled).toBe(true);
  const rahul = [...document.querySelectorAll("label")].find((label) =>
    label.textContent?.includes("Rahul Example"),
  )!;
  await act(async () => rahul.querySelector("input")!.click());
  expect(button("Done")!.disabled).toBe(false);
  await act(async () => button("Done")!.click());
  const rules = [...host.querySelectorAll("li")].map(
    (item) => item.textContent,
  );
  expect(rules[1]).toContain("Hiring form → Rahul Example");
  expect(rules[1]).not.toContain("Called");
  await act(async () => button("Save")!.click());
  await settle();
  const put = sent.find((item) => item.method === "PUT")!;
  expect((put.body as { rules: unknown[] }).rules[1]).toEqual({
    id: null,
    name: "Hiring form → Rahul Example",
    enabled: true,
    when: [{ field: "form", values: ["1111111111111111"] }],
    give_to: [RAHUL],
  });
});

it("keeps the other conditions under More conditions, closed unless used", async () => {
  await show();
  await act(async () => button("Add a rule")!.click());
  const more = () => document.querySelector("details")!;
  expect(more().open).toBe(false);
  expect(more().querySelector("summary")!.textContent).toBe("More conditions");
  await act(async () => button("Cancel")!.click());
  await act(async () =>
    byLabel("Edit Any form → Priya Example and Rahul Example").click(),
  );
  expect(more().open).toBe(true);
  expect(more().querySelector("summary")!.textContent).toBe(
    "More conditions (2)",
  );
});

it("deletes a rule from the list, and moves rules up and down", async () => {
  await show();
  await act(async () => button("Add a rule")!.click());
  await act(async () => formBox("Hiring form").click());
  await act(async () =>
    [...document.querySelectorAll("label")]
      .find((label) => label.textContent?.includes("Rahul Example"))!
      .querySelector("input")!
      .click(),
  );
  await act(async () => button("Done")!.click());
  const lines = () =>
    [...host.querySelectorAll("li strong")].map((item) => item.textContent);
  expect(lines()).toEqual([
    "Any form → Priya Example and Rahul Example",
    "Hiring form → Rahul Example",
  ]);
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '[aria-label="Move Hiring form → Rahul Example up"]',
      )!
      .click(),
  );
  expect(lines()[0]).toBe("Hiring form → Rahul Example");
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '[aria-label="Delete Hiring form → Rahul Example"]',
      )!
      .click(),
  );
  expect(lines()).toEqual(["Any form → Priya Example and Rahul Example"]);
  expect(host.textContent).toContain("You have changes that aren't saved yet.");
  await act(async () => button("Discard")?.click());
});

it("keeps both amounts across value choices, and saves a new rule with no id", async () => {
  await show();
  await act(async () => button("Add a rule")!.click());
  await act(async () => document.querySelector("summary")!.click());
  await type(
    document.querySelector<HTMLInputElement>(
      'input[placeholder="Sales Executive dec → Ankita"]',
    )!,
    "Middle budgets",
  );
  await act(async () => button("Add a condition")!.click());
  await pick("What to check", "value");
  const from = () =>
    document.querySelector<HTMLInputElement>(
      'input[aria-label="From, in rupees"]',
    );
  const upTo = () =>
    document.querySelector<HTMLInputElement>(
      'input[aria-label="Up to, in rupees"]',
    );
  expect(upTo()).toBeNull();
  await type(from()!, "₹50,000");
  await act(async () => button("Under")!.click());
  expect(from()).toBeNull();
  await type(upTo()!, "20000");
  await act(async () => button("Between")!.click());
  expect(from()!.value).toBe("50,000");
  expect(upTo()!.value).toBe("20,000");
  expect(document.body.textContent).toContain(
    "The first amount must be the smaller one.",
  );
  await type(upTo()!, "200000");
  expect(document.body.textContent).toContain("Value ₹50,000 to ₹2,00,000");
  const rahul = [...document.querySelectorAll("label")].find((label) =>
    label.textContent?.includes("Rahul Example"),
  )!;
  await act(async () => rahul.querySelector("input")!.click());
  await act(async () => button("Done")!.click());
  await act(async () => button("Save")!.click());
  await settle();
  const put = sent.find((item) => item.method === "PUT")!;
  expect((put.body as { rules: unknown[] }).rules[1]).toEqual({
    id: null,
    name: "Middle budgets",
    enabled: true,
    when: [{ field: "value", op: "between", low: 50000, high: 200000 }],
    give_to: [RAHUL],
  });
});

it("says whose a sample lead would be, and why", async () => {
  await show();
  await type(
    host.querySelector<HTMLInputElement>('input[aria-label="Value"]')!,
    "2 lakh",
  );
  await act(async () => button("Who gets it?")!.click());
  await settle();
  const tried = sent.find((item) => item.url.endsWith("/try"))!;
  expect(tried.body).toMatchObject({ source: "meta", value: "2 lakh" });
  expect(host.textContent).toContain("Priya Example · rule 1, Big budgets");
  expect(host.textContent).toContain(
    "Value ₹2,00,000 ≥ ₹1,00,000: Priya (rule 1)",
  );
});

it("keeps the changes when someone else saved first", async () => {
  await show();
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[role="switch"]')!.click(),
  );
  status = 409;
  await act(async () => button("Save")!.click());
  await settle();
  expect(host.textContent).toContain("Someone else saved the rules first.");
  expect(host.textContent).toContain("You have changes that aren't saved yet.");
});

const formBox = (name: string) =>
  [...document.querySelectorAll<HTMLLabelElement>("label")]
    .find((label) => label.querySelector("strong")?.textContent === name)!
    .querySelector<HTMLInputElement>("input")!;

it("picks forms by name, searched and grouped by Page, and saves their ids", async () => {
  await show();
  await act(async () => button("Add a rule")!.click());
  // Grouped by Page; the archived form is hidden until asked for.
  const sheet = document.querySelector('[role="group"][aria-label="Form"]')!;
  expect(sheet.textContent).toContain("Fictional Estates");
  expect(sheet.textContent).toContain("Fictional Homes");
  expect(sheet.textContent).toContain("Hiring form");
  expect(sheet.textContent).not.toContain("Old sales form");
  await type(
    document.querySelector<HTMLInputElement>(
      'input[aria-label="Search forms"]',
    )!,
    "sales",
  );
  expect(sheet.textContent).not.toContain("Hiring form");
  expect(sheet.textContent).toContain("2 shown");
  await act(async () => button("Select all 2 shown")!.click());
  expect(sheet.textContent).toContain("2 of 4 selected");
  await act(async () => formBox("Sales enquiry").click());
  expect(sheet.textContent).toContain("1 of 4 selected");
  await act(async () =>
    [...document.querySelectorAll("label")]
      .find((label) => label.textContent?.includes("Rahul Example"))!
      .querySelector("input")!
      .click(),
  );
  await act(async () => button("Done")!.click());
  expect(host.textContent).toContain("Sales form → Rahul Example");
  await act(async () => button("Save")!.click());
  await settle();
  const put = sent.find((item) => item.method === "PUT")!;
  expect((put.body as { rules: unknown[] }).rules[1]).toEqual({
    id: null,
    name: "Sales form → Rahul Example",
    enabled: true,
    when: [{ field: "form", values: ["2222222222222222"] }],
    give_to: [RAHUL],
  });
});

it("keeps a rule's own name, and the form beside other conditions", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json(
      routing({
        rules: [
          {
            id: "r3",
            name: "Form: Hiring form → Priya",
            enabled: true,
            when: [
              { field: "city", values: ["Pune"] },
              { field: "form", values: ["1111111111111111"] },
            ],
            give_to: [PRIYA],
          },
        ],
      }),
    ),
  );
  await show();
  const rule = host.querySelector("li")!;
  expect(rule.querySelector("strong")!.textContent).toBe(
    "Hiring form → Priya Example",
  );
  expect(rule.textContent).toContain("City is Pune");
  expect(rule.textContent).not.toContain("Called");
  await act(async () => byLabel("Edit Hiring form → Priya Example").click());
  await act(async () => formBox("Sales form").click());
  await act(async () => button("Done")!.click());
  expect(host.textContent).toContain("Hiring form and Sales form → Priya");
  expect(host.textContent).toContain("City is Pune");
});

it("shows a saved form the Page no longer lists, so it can be dropped", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json(
      routing({
        rules: [
          {
            id: "r2",
            name: "Gone form",
            enabled: true,
            when: [{ field: "form", values: ["9999999999999999"] }],
            give_to: [PRIYA],
          },
        ],
      }),
    ),
  );
  await show();
  expect(host.textContent).toContain("Form 9999999999999999 → Priya Example");
  await act(async () => button("Edit")!.click());
  const stale = formBox("Form 9999999999999999");
  expect(stale.checked).toBe(true);
  expect(document.body.textContent).toContain("No longer listed");
  await act(async () => stale.click());
  expect(button("Done")!.disabled).toBe(true);
});

it("tries a lead from a form", async () => {
  await show();
  await type(
    host.querySelector<HTMLInputElement>('input[aria-label="Lead form"]')!,
    "2222222222222222",
  );
  await act(async () => button("Who gets it?")!.click());
  await settle();
  expect(sent.find((item) => item.url.endsWith("/try"))!.body).toMatchObject({
    form: "2222222222222222",
  });
});
