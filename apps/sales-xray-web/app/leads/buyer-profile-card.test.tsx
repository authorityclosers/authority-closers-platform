import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LeadsError } from "./leads-client";
import { BuyerProfileCard } from "./buyer-profile-card";
import {
  buyerBudget,
  readBuyerProfile,
  saveBuyerProfile,
  undoBuyerProfile,
  type BuyerView,
} from "./buyer-profile-client";

vi.mock("./buyer-profile-client", async (original) => ({
  ...(await original<typeof import("./buyer-profile-client")>()),
  readBuyerProfile: vi.fn(),
  saveBuyerProfile: vi.fn(),
  undoBuyerProfile: vi.fn(),
}));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const value: BuyerView = {
  lead_id: "fictional-buyer",
  revision: 4,
  event_id: "fictional-event",
  field_sources: { budget_min: "form" },
  can_edit: true,
  can_undo: true,
  profile: {
    bhk_preferences: ["2_bhk"],
    budget_min: 8000000,
    budget_max: 10000000,
    purchase_timeline: "60_90_days",
    finance_readiness: "loan_required",
    buyer_persona: null,
    buying_purpose: null,
    preferred_location: "Fictional Pune",
    current_location: null,
    occupation: null,
  },
};
let host: HTMLDivElement, root: Root;
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent?.trim() === name,
  )!;
const field = (name: string) =>
  [...document.querySelectorAll("label")]
    .find((node) => node.textContent?.startsWith(name))!
    .querySelector("input")!;
async function fill(name: string, text: string) {
  await act(async () => {
    const input = field(name);
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function submit() {
  await act(async () => {
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(readBuyerProfile).mockResolvedValue(value);
  vi.mocked(saveBuyerProfile).mockResolvedValue({ ...value, revision: 5 });
  vi.mocked(undoBuyerProfile).mockResolvedValue({
    ...value,
    revision: 5,
    can_undo: false,
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.resetAllMocks();
});
async function render() {
  await act(async () =>
    root.render(
      <BuyerProfileCard
        leadId={value.lead_id}
        revision={4}
        onChanged={vi.fn()}
      />,
    ),
  );
}

it("shows the actual profile, exact lakh/crore budget and form provenance", async () => {
  await render();
  expect(host.textContent).toContain("₹80 lakh – ₹1 crore");
  expect(host.textContent).toContain("Home loan required");
  expect(host.textContent).toContain("Includes answers from the lead form");
  expect(host.textContent).not.toContain("Score");
  expect(
    buyerBudget({ ...value.profile, budget_min: null, budget_max: 8000000 }),
  ).toBe("Up to ₹80 lakh");
  expect(
    buyerBudget({ ...value.profile, budget_min: 10000001, budget_max: null }),
  ).toBe("From ₹1.0000001 crore");
});

it("submits only changed fields, explicit clears and its opening revision", async () => {
  await render();
  await act(async () => button("Edit buyer profile").click());
  expect(
    [...document.querySelectorAll("select")].map((select) =>
      select.getAttribute("aria-label"),
    ),
  ).toEqual([
    "Purchase timeline",
    "Finance readiness",
    "Buyer persona",
    "Buying purpose",
  ]);
  await fill("Maximum budget", "");
  await fill("Occupation", "Fictional architect");
  await submit();
  expect(saveBuyerProfile).toHaveBeenCalledWith(
    value,
    { budget_max: null, occupation: "Fictional architect" },
    expect.any(String),
  );
  expect(document.querySelector("dialog")).toBeNull();
});

it("keeps the draft and exact retry id after a dropped response", async () => {
  vi.mocked(saveBuyerProfile).mockRejectedValueOnce(
    new Error("Connection lost. Retry the same edit."),
  );
  await render();
  await act(async () => button("Edit buyer profile").click());
  await fill("Occupation", "Fictional architect");
  await submit();
  const first = vi.mocked(saveBuyerProfile).mock.calls[0];
  expect(field("Occupation").value).toBe("Fictional architect");
  expect(document.querySelector("dialog")?.textContent).toContain(
    "Connection lost",
  );
  await submit();
  expect(vi.mocked(saveBuyerProfile).mock.calls[1]).toEqual(first);
});

it("refuses reversed budgets locally and retains a conflict draft", async () => {
  await render();
  await act(async () => button("Edit buyer profile").click());
  await fill("Minimum budget", "20000000");
  await submit();
  expect(saveBuyerProfile).not.toHaveBeenCalled();
  expect(document.querySelector("dialog")?.textContent).toContain(
    "Minimum budget must not exceed",
  );
  await fill("Minimum budget", "9000000");
  vi.mocked(saveBuyerProfile).mockRejectedValueOnce(
    new LeadsError(
      "This lead changed. Reload before saving the buyer profile.",
      409,
    ),
  );
  await submit();
  expect(field("Minimum budget").value).toBe("9000000");
  expect(document.querySelector("dialog")?.textContent).toContain(
    "This lead changed",
  );
  vi.mocked(readBuyerProfile).mockResolvedValue({
    ...value,
    revision: 6,
    profile: { ...value.profile, occupation: "Latest saved architect" },
  });
  await act(async () => button("Close draft and reload").click());
  expect(document.querySelector("dialog")).toBeNull();
  expect(host.textContent).toContain("Latest saved architect");
});

it("shows no editing controls to read-only members", async () => {
  vi.mocked(readBuyerProfile).mockResolvedValue({
    ...value,
    can_edit: false,
    can_undo: false,
  });
  await render();
  expect(host.textContent).toContain("Fictional Pune");
  expect(button("Edit buyer profile")).toBeUndefined();
  expect(button("Undo latest profile edit")).toBeUndefined();
});

it("undoes with the actual event and revision", async () => {
  await render();
  await act(async () => button("Undo latest profile edit").click());
  expect(undoBuyerProfile).toHaveBeenCalledWith(value, expect.any(String));
  expect(button("Undo latest profile edit")).toBeUndefined();
});

it("recovers a failed initial read through the shared retry control", async () => {
  vi.mocked(readBuyerProfile).mockRejectedValueOnce(
    new Error("Fictional outage"),
  );
  await render();
  expect(host.textContent).toContain("Fictional outage");
  await act(async () => button("Try again").click());
  expect(host.textContent).toContain("₹80 lakh – ₹1 crore");
});

it("ignores an older profile read arriving after a successful save", async () => {
  await render();
  let finish: (next: BuyerView) => void = () => undefined;
  vi.mocked(readBuyerProfile).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () =>
    root.render(
      <BuyerProfileCard
        leadId={value.lead_id}
        revision={5}
        onChanged={vi.fn()}
      />,
    ),
  );
  await act(async () => button("Edit buyer profile").click());
  await fill("Occupation", "Newest profile");
  vi.mocked(saveBuyerProfile).mockResolvedValue({
    ...value,
    revision: 6,
    profile: { ...value.profile, occupation: "Newest profile" },
  });
  await submit();
  await act(async () =>
    finish({
      ...value,
      revision: 5,
      profile: { ...value.profile, occupation: "Older snapshot" },
    }),
  );
  expect(host.textContent).toContain("Newest profile");
  expect(host.textContent).not.toContain("Older snapshot");
});
