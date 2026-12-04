import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const addLead = vi.fn();
const matchLead = vi.fn();
vi.mock("./leads-client", async (original) => ({
  ...(await original<typeof import("./leads-client")>()),
  addLead: (...args: unknown[]) => addLead(...args),
  matchLead: (...args: unknown[]) => matchLead(...args),
}));
const notices = vi.hoisted(() => ({
  shown: [] as Array<{ title: string; message?: string }>,
}));
vi.mock("../notice-center", async (load) => ({
  ...(await load<typeof import("../notice-center")>()),
  notify: (notice: { title: string; message?: string }) =>
    notices.shown.push(notice),
}));

import { resetBackCloseForTests } from "../ui/back-close";
import { AddLeadDialog } from "./capture-dialogs";
import { LeadsError } from "./leads-client";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;

async function mount(canManage = false, onClose = () => {}) {
  const onAdded = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <AddLeadDialog
        open
        canManage={canManage}
        onClose={onClose}
        onAdded={onAdded}
      />,
    ),
  );
  return { onAdded, dialog: host.querySelector("dialog")! };
}

const labels = (dialog: HTMLElement) =>
  Array.from(dialog.querySelectorAll("label > span:first-child"), (span) =>
    span.textContent?.trim(),
  );

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

beforeEach(() => {
  // Keep telemetry and pipeline reads local; individual tests supply their API responses.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({})),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetBackCloseForTests();
  addLead.mockReset();
  matchLead.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.documentElement.lang = "en";
});

const press = (dialog: HTMLElement, text: string) =>
  Array.from(dialog.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === text,
  )!;

// The orchestrator's ease-of-use wave, 22 Oct 2026: no duplicate leads.
it("says while a number is typed that it is already a lead, and opens it", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  matchLead.mockResolvedValue({
    found: true,
    lead_id: "lead-9",
    name: "asha fictional",
    stage_label: "Call back",
    owner_name: "rahul example",
    yours: false,
  });
  const { dialog, onAdded } = await mount(true);
  const phone = dialog.querySelectorAll("input")[1];
  await act(async () => type(phone, "98765 43210"));
  await act(async () => vi.advanceTimersByTimeAsync(450));
  expect(matchLead).toHaveBeenCalledTimes(1);
  const note = dialog.querySelector('[role="status"]');
  expect(note?.textContent).toContain(
    "Already a lead: Asha Fictional · Call back · with Rahul Example",
  );
  await act(async () => press(dialog, "Open").click());
  expect(onAdded).toHaveBeenCalledWith("lead-9");
});

it("never offers to add a number a teammate already has", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  matchLead.mockResolvedValue({ found: true });
  const { dialog } = await mount();
  await act(async () =>
    type(dialog.querySelectorAll("input")[1], "98765 43210"),
  );
  await act(async () => vi.advanceTimersByTimeAsync(450));
  expect(dialog.textContent).toContain("Already a lead on a teammate's desk.");
  expect(press(dialog, "Add lead").disabled).toBe(true);
});

it("asks before throwing away what was typed", async () => {
  const onClose = vi.fn();
  const { dialog } = await mount(false, onClose);
  // Nothing typed: Cancel closes at once.
  await act(async () => press(dialog, "Cancel").click());
  expect(onClose).toHaveBeenCalledTimes(1);
  await act(async () => type(dialog.querySelectorAll("input")[0], "Asha"));
  await act(async () => press(dialog, "Cancel").click());
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(dialog.textContent).toContain("Discard this lead?");
  await act(async () => press(dialog, "Keep editing").click());
  expect(dialog.textContent).not.toContain("Discard this lead?");
  await act(async () => press(dialog, "Cancel").click());
  await act(async () => press(dialog, "Discard").click());
  expect(onClose).toHaveBeenCalledTimes(2);
});

// Owner, 22 Oct: adding a lead must be low effort.
it("asks only for a name and a phone; the rest waits behind More details", async () => {
  const { dialog } = await mount();
  expect(labels(dialog)).toEqual(["Name", "Phone"]);
  const phone = dialog.querySelectorAll("input")[1];
  expect(phone.type).toBe("tel");
  const more = Array.from(dialog.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === "More details",
  )!;
  await act(async () => more.click());
  expect(labels(dialog)).toEqual(
    expect.arrayContaining(["Interested in", "City", "Email", "Note"]),
  );
});

it("adds the lead from the keyboard's Enter and hands its id back", async () => {
  addLead.mockResolvedValue({ lead: { lead_id: "lead-1" } });
  const { dialog, onAdded } = await mount();
  const [name, phone] = Array.from(dialog.querySelectorAll("input"));
  await act(async () => {
    type(name, "Asha Fictional");
    type(phone, "98765 43210");
  });
  await act(async () =>
    dialog
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(addLead).toHaveBeenCalledTimes(1);
  expect(addLead.mock.calls[0][0]).toMatchObject({
    name: "Asha Fictional",
    phone: "98765 43210",
    source: "manual",
    assign: "me",
  });
  expect(onAdded).toHaveBeenCalledWith("lead-1");
});

it("says what is missing instead of sending an empty lead", async () => {
  const { dialog } = await mount();
  await act(async () =>
    dialog
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(addLead).not.toHaveBeenCalled();
  expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(
    "Add a name or a phone number.",
  );
});

it("lets owners and admins choose who gets it", async () => {
  const { dialog } = await mount(true);
  expect(dialog.querySelector('[aria-label="Who gets it"]')).not.toBeNull();
});

// d208a435 (simulation lab; orchestrator, 1 Nov 2026): a number already a lead
// joins it (the API's 201); Add lead says so and opens that lead.
it("says a number was already a lead, and opens that lead", async () => {
  addLead.mockResolvedValue({
    lead: {
      lead_id: "lead-7",
      name: "Asha Fictional",
      stage_label: "Call back",
    },
    events: [{ kind: "repeat" }],
  });
  const { dialog, onAdded } = await mount();
  const [name, phone] = Array.from(dialog.querySelectorAll("input"));
  await act(async () => {
    type(name, "Asha Fictional");
    type(phone, "98765 43210");
  });
  await act(async () =>
    dialog
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(onAdded).toHaveBeenCalledWith("lead-7");
  expect(notices.shown.at(-1)?.title).toBe(
    "Already a lead: Asha Fictional · Call back",
  );
});

const submitLead = (dialog: HTMLElement) =>
  act(async () => {
    dialog
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });

it.each([
  ["en", "Enter a phone number with 10 digits, or with its country code."],
  ["hi-IN", "10 अंकों का फ़ोन नंबर डालें, या देश के कोड के साथ नंबर डालें।"],
  ["mr-IN", "10 अंकी फोन नंबर टाका, किंवा देशाच्या कोडसह नंबर टाका."],
])(
  "shows a short phone inline in %s, keeps the draft and lets it be corrected",
  async (language, message) => {
    document.documentElement.lang = language;
    const { dialog, onAdded } = await mount();
    const [name, phone] = Array.from(dialog.querySelectorAll("input"));
    await act(async () => {
      type(name, "Fictional Buyer");
      type(phone, "199");
    });
    await submitLead(dialog);
    expect(addLead).not.toHaveBeenCalled();
    expect(onAdded).not.toHaveBeenCalled();
    expect(name.value).toBe("Fictional Buyer");
    expect(phone.value).toBe("199");
    expect(phone.getAttribute("aria-invalid")).toBe("true");
    const error = document.getElementById(
      phone.getAttribute("aria-describedby")!,
    );
    expect(error?.textContent).toBe(message);
    expect(error?.closest("label")?.querySelector("input")).toBe(phone);
    expect(error?.closest('[role="alert"]')).not.toBeNull();
    expect(document.activeElement).toBe(phone);
    await act(async () => type(phone, "+91 98765 43210"));
    expect(phone.hasAttribute("aria-invalid")).toBe(false);
    expect(dialog.querySelector('[role="alert"]')).toBeNull();
    addLead.mockResolvedValue({ lead: { lead_id: "corrected" } });
    await submitLead(dialog);
    expect(addLead).toHaveBeenCalledTimes(1);
    expect(onAdded).toHaveBeenCalledWith("corrected");
  },
);

it.each(["", "98765 43210", "+65 6123 4567", "0044 20 7946 0958"])(
  "still submits a name-only lead or a valid phone %s",
  async (number) => {
    addLead.mockResolvedValue({ lead: { lead_id: "valid" } });
    const { dialog, onAdded } = await mount();
    const [name, phone] = Array.from(dialog.querySelectorAll("input"));
    await act(async () => {
      type(name, "Fictional Buyer");
      type(phone, number);
    });
    await submitLead(dialog);
    expect(addLead).toHaveBeenCalledTimes(1);
    expect(onAdded).toHaveBeenCalledWith("valid");
    expect(dialog.querySelector('[role="alert"]')).toBeNull();
  },
);

it.each(["en", "hi", "mr"])(
  "shows an actual HTTP 422 phone response by the field in %s and allows retry",
  async (language) => {
    document.documentElement.lang = language;
    const client =
      await vi.importActual<typeof import("./leads-client")>("./leads-client");
    addLead.mockImplementation(client.addLead);
    const posts = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          {
            detail:
              "Enter a phone number with 10 digits, or with its country code.",
          },
          { status: 422 },
        ),
      )
      .mockResolvedValueOnce(Response.json({ lead: { lead_id: "after-422" } }));
    const fetcher = vi.fn((path: string, init?: RequestInit) =>
      path === "/v1/lead-desk/field-catalog"
        ? Promise.resolve(
            Response.json({
              token: "a".repeat(64),
              fields: [],
              workspace: { choice: { pack_id: null }, can_manage: false },
            }),
          )
        : posts(path, init),
    );
    vi.stubGlobal("fetch", fetcher);
    const { dialog, onAdded } = await mount();
    const [name, phone] = Array.from(dialog.querySelectorAll("input"));
    await act(async () => {
      type(name, "Fictional Buyer");
      type(phone, "0000000000");
    });
    await submitLead(dialog);
    expect(posts.mock.calls[0][0]).toBe("/v1/lead-desk/leads");
    expect(onAdded).not.toHaveBeenCalled();
    expect(
      dialog
        .querySelector('[role="alert"]')
        ?.closest("label")
        ?.querySelector("input"),
    ).toBe(phone);
    expect(phone.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(phone);
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(
      language === "hi"
        ? "10 अंकों का फ़ोन नंबर डालें, या देश के कोड के साथ नंबर डालें।"
        : language === "mr"
          ? "10 अंकी फोन नंबर टाका, किंवा देशाच्या कोडसह नंबर टाका."
          : "Enter a phone number with 10 digits, or with its country code.",
    );
    await act(async () => type(phone, "98765 43210"));
    await submitLead(dialog);
    expect(posts).toHaveBeenCalledTimes(2);
    expect(
      fetcher.mock.calls.filter(
        ([path]) => path === "/v1/lead-desk/field-catalog",
      ),
    ).toHaveLength(1);
    expect(onAdded).toHaveBeenCalledWith("after-422");
  },
);

it("keeps a new phone-specific server message intact", async () => {
  const message = "This phone number is not supported. Check the country code.";
  addLead.mockRejectedValue(new LeadsError(message, 422));
  const { dialog } = await mount();
  await act(async () =>
    type(dialog.querySelectorAll("input")[1], "+99912345678"),
  );
  await submitLead(dialog);
  expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(message);
  expect(dialog.querySelector('[aria-invalid="true"]')).toBe(
    dialog.querySelectorAll("input")[1],
  );
});

it("keeps unrelated server refusals as form errors", async () => {
  addLead.mockRejectedValue(
    new LeadsError("Choose a pipeline you can use.", 422),
  );
  const { dialog } = await mount();
  await act(async () =>
    type(dialog.querySelectorAll("input")[0], "Fictional Buyer"),
  );
  await submitLead(dialog);
  expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(
    "Choose a pipeline you can use.",
  );
  expect(dialog.querySelector('[role="alert"]')?.closest("label")).toBeNull();
  expect(dialog.querySelector('[aria-invalid="true"]')).toBeNull();
});

it("does not attach a late phone refusal to an edited phone", async () => {
  let refuse!: (reason: unknown) => void;
  addLead.mockImplementation(
    () =>
      new Promise((_, reject) => {
        refuse = reject;
      }),
  );
  const { dialog } = await mount();
  const [name, phone] = Array.from(dialog.querySelectorAll("input"));
  await act(async () => {
    type(name, "Fictional Buyer");
    type(phone, "0000000000");
  });
  await submitLead(dialog);
  await act(async () => {
    type(phone, "98765 43210");
    name.focus();
    refuse(
      new LeadsError(
        "Enter a phone number with 10 digits, or with its country code.",
        422,
      ),
    );
  });
  expect(phone.value).toBe("98765 43210");
  expect(phone.hasAttribute("aria-invalid")).toBe(false);
  expect(dialog.querySelector('[role="alert"]')).toBeNull();
  expect(document.activeElement).toBe(name);
});

it("keeps a custom phone rejection on its labelled error without invalidating the main phone", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo) =>
      String(input).split("?")[0] === "/v1/lead-desk/field-catalog"
        ? Response.json({
            token: "a".repeat(64),
            workspace: {
              tenant_id: "11111111-1111-4111-8111-111111111111",
              revision: 1,
              can_manage: false,
              offer_choice: false,
              suggestion: null,
              features: {},
              words: {},
              choice: {
                pack_id: "other",
                subtype: "general",
                pack_version: 1,
                features: {},
                prompt_dismissed: true,
              },
            },
            fields: [
              {
                revision: 1,
                definition: {
                  key: "custom.emergency_phone",
                  label: "Emergency phone",
                  type: "phone",
                  group: "Extra contacts",
                  options: [],
                  subtypes: [],
                  sensitive: false,
                  visible_to: [],
                  archived: false,
                },
              },
            ],
          })
        : Response.json({}),
    ),
  );
  matchLead.mockResolvedValue({ found: false });
  const message =
    "Emergency phone: Enter a phone number with its country code.";
  addLead
    .mockRejectedValueOnce(new LeadsError(message, 422))
    .mockResolvedValueOnce({ lead: { lead_id: "custom-phone-fixed" } });
  const { dialog, onAdded } = await mount();
  const inputs = [
    ...dialog.querySelectorAll<HTMLInputElement>('input[type="tel"]'),
  ];
  expect(inputs).toHaveLength(2);
  await act(async () => {
    type(dialog.querySelector<HTMLInputElement>("input")!, "Fictional contact");
    type(inputs[0], "+65 6123 4567");
    type(inputs[1], "199");
  });
  await act(async () =>
    dialog
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(dialog.querySelector('[role="alert"]')?.textContent).toContain(
    message,
  );
  expect(inputs[0].getAttribute("aria-invalid")).not.toBe("true");
  expect(inputs[0].value).toBe("+65 6123 4567");
  expect(inputs[1].value).toBe("199");
  await act(async () => type(inputs[1], "+44 7700 900077"));
  await act(async () =>
    dialog
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  expect(addLead.mock.calls[1][0].custom_fields).toEqual({
    "custom.emergency_phone": "+44 7700 900077",
  });
  expect(onAdded).toHaveBeenCalledWith("custom-phone-fixed");
});
