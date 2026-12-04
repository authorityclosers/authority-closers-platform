// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { announceWorkspaceChange } from "../workspace-change";
import type { Catalog, DefinitionView, LeadFields } from "./pack-client";

const api = vi.hoisted(() => ({
  catalog: null as Catalog | null,
  saveChoice: vi.fn(),
  readPacks: vi.fn(),
  readLeadFields: vi.fn(),
  saveLeadFields: vi.fn(),
  reload: vi.fn(),
}));
vi.mock("./pack-client", async (original) => ({
  ...(await original<typeof import("./pack-client")>()),
  useCatalog: () => ({ catalog: api.catalog, error: null, reload: api.reload }),
  readPacks: () => api.readPacks(),
  saveChoice: (...args: unknown[]) => api.saveChoice(...args),
  readLeadFields: (...args: unknown[]) => api.readLeadFields(...args),
  saveLeadFields: (...args: unknown[]) => api.saveLeadFields(...args),
}));
import { FieldExport } from "./field-export";
import { BusinessSettings } from "./business-settings";
import { FieldInputs, LeadPackFields } from "./pack-fields";
import { valuesForApi } from "./pack-client";
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const field = (
  key: string,
  type: DefinitionView["definition"]["type"] = "text",
): DefinitionView => ({
  revision: 0,
  definition: {
    key,
    label: key,
    type,
    group: "Requirements",
    options: [],
    subtypes: [],
    sensitive: false,
    visible_to: [],
    archived: false,
  },
});
const catalog = (): Catalog => ({
  token: "a".repeat(64),
  fields: [],
  workspace: {
    tenant_id: "11111111-1111-4111-8111-111111111111",
    revision: 0,
    choice: {
      pack_id: null,
      subtype: null,
      pack_version: 1,
      features: {},
      prompt_dismissed: false,
    },
    can_manage: true,
    offer_choice: true,
    suggestion: "real_estate",
    features: null,
    words: null,
  },
});
const packs = [
  {
    id: "real_estate",
    version: 1,
    name: "Real estate",
    icon: "building",
    subtypes: [
      { id: "developer", name: "Builder / developer", note: "Own projects" },
    ],
    words: {},
    stage_profiles: { developer: "real_estate" },
    features: [],
  },
  {
    id: "education",
    version: 1,
    name: "Education",
    icon: "book",
    subtypes: [{ id: "coaching", name: "Coaching", note: "Courses" }],
    words: {},
    stage_profiles: { coaching: "education" },
    features: [],
  },
];
const button = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === name)!;
async function render(node: React.ReactNode) {
  await act(async () => {
    root.render(node);
  });
}
async function click(name: string) {
  await act(async () => button(name).click());
}
beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  api.catalog = catalog();
  api.readPacks.mockResolvedValue({ version: 1, packs });
  api.saveChoice.mockResolvedValue({});
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("offers one dismissible admin card without changing business or features", async () => {
  await render(<BusinessSettings />);
  expect(host.textContent).toContain("What business are you in?");
  expect(host.textContent).toContain(
    "Your current pipeline suggests Real estate",
  );
  expect(api.saveChoice).not.toHaveBeenCalled();
  expect(host.querySelector('[aria-pressed="true"]')).toBeNull();
  await click("Not now");
  expect(api.saveChoice).toHaveBeenCalledOnce();
  expect(api.saveChoice.mock.calls[0][1]).toMatchObject({
    pack_id: null,
    prompt_dismissed: true,
    features: {},
  });
  api.catalog = {
    ...catalog(),
    workspace: {
      ...catalog().workspace,
      offer_choice: false,
      choice: { ...catalog().workspace.choice, prompt_dismissed: true },
    },
  };
  await render(<BusinessSettings />);
  expect(host.textContent).toBe("");
});

it("keeps the one-time card invisible to members", async () => {
  api.catalog = {
    ...catalog(),
    workspace: {
      ...catalog().workspace,
      can_manage: false,
      offer_choice: false,
    },
  };
  await render(<BusinessSettings />);
  expect(host.textContent).toBe("");
  expect(api.readPacks).not.toHaveBeenCalled();
});

it("requires both explicit business and sub-type before saving", async () => {
  await render(<BusinessSettings />);
  await click("Choose business");
  expect(button("Use this business type").disabled).toBe(true);
  await click("Education");
  expect(button("Use this business type").disabled).toBe(true);
  await click("Coaching");
  expect(button("Use this business type").disabled).toBe(false);
  expect(
    [
      ...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    ].every((i) => !i.checked),
  ).toBe(true);
  await click("Use this business type");
  expect(api.saveChoice.mock.calls[0][1]).toMatchObject({
    pack_id: "education",
    subtype: "coaching",
  });
});

it("never submits an open editor into a newly selected workspace", async () => {
  await render(<BusinessSettings />);
  await click("Choose business");
  await click("Real estate");
  await click("Builder / developer");
  await act(async () => announceWorkspaceChange("arrived"));
  await render(<BusinessSettings />);
  await click("Use this business type");
  expect(api.saveChoice).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "workspace changed",
  );
});

it("labels typed controls and keeps tag delimiters editable until submission", async () => {
  const onChange = vi.fn();
  const fields = [
    field("custom.tags", "tags"),
    field("custom.amount", "money_inr"),
    field("custom.project", "link_project"),
  ];
  await render(
    <FieldInputs
      fields={fields}
      values={{ "custom.tags": "A, ", "custom.amount": "80 lakh" }}
      onChange={onChange}
    />,
  );
  expect(
    host.querySelector<HTMLInputElement>(
      'input[placeholder="Separate values with commas"]',
    )?.value,
  ).toBe("A, ");
  expect(
    host.querySelector<HTMLInputElement>(
      'input[placeholder="80 lakh or 1.2 crore"]',
    )?.value,
  ).toBe("80 lakh");
  expect(host.querySelectorAll("label[for]")).toHaveLength(3);
  expect(
    valuesForApi(fields, {
      "custom.tags": "A, B, ",
      "custom.amount": "80 lakh",
    }),
  ).toEqual({ "custom.tags": ["A", "B"], "custom.amount": "80 lakh" });
});

it("preserves a field draft after a server rejection and surfaces it inline", async () => {
  api.catalog = { ...catalog(), fields: [field("custom.note")] };
  const view: LeadFields = {
    revision: 0,
    lead_revision: 1,
    catalog_token: "a".repeat(64),
    fields: api.catalog.fields,
    values: { "custom.note": "Keep me" },
    can_edit: true,
  };
  api.readLeadFields.mockResolvedValue(view);
  api.saveLeadFields.mockRejectedValue(
    new Error("The lead or its fields changed. Reload before saving."),
  );
  await render(<LeadPackFields leadId="lead-one" onChanged={vi.fn()} />);
  await click("Edit fields");
  await click("Save fields");
  expect(host.querySelector<HTMLInputElement>("input")?.value).toBe("Keep me");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "changed",
  );
});

it("withholds late private-field answers after a workspace change", async () => {
  api.catalog = { ...catalog(), fields: [field("custom.private")] };
  let finish!: (value: LeadFields) => void;
  api.readLeadFields.mockReturnValue(
    new Promise<LeadFields>((resolve) => {
      finish = resolve;
    }),
  );
  await render(<LeadPackFields leadId="lead-one" onChanged={vi.fn()} />);
  await act(async () => {
    announceWorkspaceChange("arrived");
    finish({
      revision: 1,
      lead_revision: 2,
      catalog_token: "a".repeat(64),
      fields: api.catalog!.fields,
      values: { "custom.private": "Fictional private answer" },
      can_edit: true,
    });
  });
  expect(host.textContent).not.toContain("Fictional private answer");
});

it("does not repeat a dismissed offer in settings, but lets the admin reopen it", async () => {
  api.catalog!.workspace.offer_choice = false;
  api.catalog!.workspace.choice.prompt_dismissed = true;
  await render(<BusinessSettings settings />);
  expect(host.textContent).toBe("Business type");
  await click("Business type");
  expect(button("Use this business type").disabled).toBe(true);
  expect(api.saveChoice).not.toHaveBeenCalled();
});

it("returns the existing stage suggestion only after explicit pack save", async () => {
  const onDone = vi.fn();
  await render(<BusinessSettings force onDone={onDone} />);
  expect(onDone).not.toHaveBeenCalled();
  await click("Real estate");
  await click("Builder / developer");
  await click("Use this business type");
  expect(onDone).toHaveBeenCalledExactlyOnceWith("real_estate");
});

it("lets signup defer business without applying a pack or stage profile", async () => {
  const onDone = vi.fn();
  await render(<BusinessSettings force onDone={onDone} />);
  await click("Not now");
  expect(api.saveChoice.mock.calls[0][1]).toMatchObject({
    pack_id: null,
    prompt_dismissed: true,
  });
  expect(onDone).toHaveBeenCalledExactlyOnceWith(null);
});

it("withholds an export response that arrives after workspace selection changes", async () => {
  let finish!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    ),
  );
  const create = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = create;
    },
  );
  const safeCatalog = { ...catalog(), fields: [field("custom.note")] };
  await render(<FieldExport ids={["lead-one"]} catalog={safeCatalog} />);
  await click("Export page fields");
  await act(async () => {
    announceWorkspaceChange("arrived");
    finish(
      new Response(
        "lead_id,name,custom.note\nlead-one,Fictional,Private old workspace",
      ),
    );
  });
  expect(create).not.toHaveBeenCalled();
  expect(button("Export page fields").disabled).toBe(false);
});

it("retains the opening revisions when a catalog refresh arrives during editing", async () => {
  api.catalog = { ...catalog(), fields: [field("custom.note")] };
  const opening: LeadFields = {
    revision: 1,
    lead_revision: 2,
    catalog_token: "a".repeat(64),
    fields: api.catalog.fields,
    values: { "custom.note": "Opening value" },
    can_edit: true,
  };
  api.readLeadFields.mockResolvedValue(opening);
  api.saveLeadFields.mockRejectedValue(
    new Error("The lead changed. Reload before saving."),
  );
  await render(<LeadPackFields leadId="lead-one" onChanged={vi.fn()} />);
  await click("Edit fields");
  api.readLeadFields.mockResolvedValue({
    ...opening,
    revision: 2,
    lead_revision: 3,
    catalog_token: "b".repeat(64),
    values: { "custom.note": "New concurrent value" },
  });
  api.catalog = { ...api.catalog, token: "b".repeat(64) };
  await render(<LeadPackFields leadId="lead-one" onChanged={vi.fn()} />);
  expect(host.querySelector<HTMLInputElement>("input")?.value).toBe(
    "Opening value",
  );
  await click("Save fields");
  expect(api.saveLeadFields.mock.calls[0][1]).toMatchObject({
    revision: 1,
    lead_revision: 2,
    catalog_token: "a".repeat(64),
  });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "changed",
  );
});

it("renders no extra lead-field surface or private read without configured fields", async () => {
  await render(<LeadPackFields leadId="lead-one" onChanged={vi.fn()} />);
  expect(host.textContent).toBe("");
  expect(api.readLeadFields).not.toHaveBeenCalled();
});

it("withholds a private loaded view and open draft after visible roles change in the same workspace", async () => {
  api.catalog = { ...catalog(), fields: [field("custom.private_a")] };
  api.readLeadFields.mockResolvedValue({
    revision: 1,
    lead_revision: 2,
    catalog_token: "a".repeat(64),
    fields: api.catalog.fields,
    values: { "custom.private_a": "Fictional private old role" },
    can_edit: true,
  });
  await render(<LeadPackFields leadId="lead-one" onChanged={vi.fn()} />);
  await click("Edit fields");
  expect(host.querySelector<HTMLInputElement>("input")?.value).toBe(
    "Fictional private old role",
  );
  api.catalog = {
    ...api.catalog,
    token: "b".repeat(64),
    fields: [field("custom.private_b")],
  };
  api.readLeadFields.mockReturnValue(new Promise(() => {}));
  await render(<LeadPackFields leadId="lead-one" onChanged={vi.fn()} />);
  expect(host.querySelector("input")).toBeNull();
  expect(host.textContent).not.toContain("Fictional private old role");
  expect(host.textContent).not.toContain("custom.private_a");
});

it("hides the editor when a refreshed role can only read the lead", async () => {
  api.catalog = { ...catalog(), fields: [field("custom.note")] };
  const view: LeadFields = {
    revision: 1,
    lead_revision: 2,
    catalog_token: "a".repeat(64),
    fields: api.catalog.fields,
    values: { "custom.note": "Fictional current value" },
    can_edit: true,
  };
  api.readLeadFields.mockResolvedValue(view);
  await render(<LeadPackFields leadId="lead-one" onChanged={vi.fn()} />);
  await click("Edit fields");
  api.catalog = { ...api.catalog, token: "b".repeat(64) };
  api.readLeadFields.mockResolvedValue({
    ...view,
    catalog_token: "b".repeat(64),
    can_edit: false,
  });
  await render(<LeadPackFields leadId="lead-one" onChanged={vi.fn()} />);
  expect(host.querySelector("input")).toBeNull();
  expect(host.textContent).toContain("Fictional current value");
  expect(button("Edit fields")).toBeUndefined();
});

it("does not replace a new role's editor with a late save from the previous role", async () => {
  api.catalog = { ...catalog(), fields: [field("custom.private_a")] };
  const old: LeadFields = {
    revision: 1,
    lead_revision: 2,
    catalog_token: "a".repeat(64),
    fields: api.catalog.fields,
    values: { "custom.private_a": "Fictional old role" },
    can_edit: true,
  };
  api.readLeadFields.mockResolvedValue(old);
  let finish!: (view: LeadFields) => void;
  api.saveLeadFields.mockReturnValue(
    new Promise<LeadFields>((resolve) => {
      finish = resolve;
    }),
  );
  const onChanged = vi.fn();
  await render(<LeadPackFields leadId="lead-one" onChanged={onChanged} />);
  await click("Edit fields");
  await click("Save fields");
  api.catalog = {
    ...api.catalog,
    token: "b".repeat(64),
    fields: [field("custom.private_b")],
  };
  api.readLeadFields.mockResolvedValue({
    ...old,
    catalog_token: "b".repeat(64),
    fields: api.catalog.fields,
    values: { "custom.private_b": "Fictional new role" },
  });
  await render(<LeadPackFields leadId="lead-one" onChanged={onChanged} />);
  await click("Edit fields");
  expect(button("Save fields").disabled).toBe(false);
  await act(async () => finish(old));
  expect(host.querySelector<HTMLInputElement>("input")?.value).toBe(
    "Fictional new role",
  );
  expect(onChanged).not.toHaveBeenCalled();
});

it("offers a refresh when the detail and catalog were read across a configuration change", async () => {
  api.catalog = { ...catalog(), fields: [field("custom.note")] };
  api.readLeadFields.mockResolvedValue({
    revision: 1,
    lead_revision: 2,
    catalog_token: "b".repeat(64),
    fields: api.catalog.fields,
    values: { "custom.note": "Fictional newer catalog" },
    can_edit: true,
  });
  await render(<LeadPackFields leadId="lead-one" onChanged={vi.fn()} />);
  expect(host.textContent).not.toContain("Fictional newer catalog");
  await click("Refresh fields");
  expect(api.reload).toHaveBeenCalledOnce();
  api.catalog = { ...api.catalog, token: "b".repeat(64) };
  await render(<LeadPackFields leadId="lead-one" onChanged={vi.fn()} />);
  expect(host.textContent).toContain("Fictional newer catalog");
});

it("keeps separators and quotes inside typed tag values through an edit and save", async () => {
  const { formatTagInput } = await import("./pack-client");
  const values = ["Physics, Chemistry", 'He said "yes"', "A; B"];
  const fields = [field("custom.tags", "tags")];
  await render(
    <FieldInputs
      fields={fields}
      values={{ "custom.tags": values }}
      onChange={vi.fn()}
    />,
  );
  expect(host.querySelector<HTMLInputElement>("input")?.value).toBe(
    formatTagInput(values),
  );
  expect(
    valuesForApi(fields, { "custom.tags": formatTagInput(values) }),
  ).toEqual({ "custom.tags": values });
  const multiline = ["First\nsecond"];
  expect(
    valuesForApi(fields, { "custom.tags": formatTagInput(multiline) }),
  ).toEqual({ "custom.tags": multiline });
});

it("shows the server's export refusal so the user can change the request", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        { detail: "Export fewer leads at a time." },
        { status: 413 },
      ),
    ),
  );
  await render(
    <FieldExport
      ids={["lead-one"]}
      catalog={{ ...catalog(), fields: [field("custom.note")] }}
    />,
  );
  await click("Export page fields");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Export fewer leads at a time.",
  );
  expect(button("Export page fields").disabled).toBe(false);
});
