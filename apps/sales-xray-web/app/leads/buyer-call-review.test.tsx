import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BuyerCallReview } from "./buyer-call-review";
import { LeadsError } from "./leads-client";
import {
  EMPTY_BUYER_PROFILE,
  readBuyerRequirements,
  reviewBuyerRequirements,
  type BuyerRequirements,
  type BuyerView,
} from "./buyer-profile-client";

vi.mock("./buyer-profile-client", async (original) => ({
  ...(await original<typeof import("./buyer-profile-client")>()),
  readBuyerRequirements: vi.fn(),
  reviewBuyerRequirements: vi.fn(),
}));
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const value: BuyerView = {
  lead_id: "fictional-lead",
  revision: 4,
  profile: { ...EMPTY_BUYER_PROFILE, budget_max: 10000000 },
  field_sources: {},
  can_edit: true,
  can_undo: false,
  event_id: null,
};
const requirements: BuyerRequirements = {
  lead_id: value.lead_id,
  revision: 4,
  can_review: true,
  limited: false,
  items: [
    {
      object_id: "fictional-object",
      recording_id: "fictional-call",
      token: "f".repeat(64),
      at: "2026-12-04T01:00:00Z",
      label: "Buyer budget",
      values: { budget_min: 8000000, budget_max: 8000000 },
      transcript_revision: "fictional-revision",
      evidence: [
        {
          segment_id: "buyer1",
          quote: "I want 2 BHK with 80 lakh budget.",
          start_ms: 0,
          end_ms: 6000,
          speaker: "buyer",
        },
      ],
    },
  ],
};
let host: HTMLDivElement, root: Root;
const close = vi.fn(),
  saved = vi.fn(),
  reload = vi.fn();
const button = (text: string) =>
  [...document.querySelectorAll("button")].find(
    (node) => node.textContent?.trim() === text,
  )!;
async function render() {
  await act(async () =>
    root.render(
      <BuyerCallReview
        value={value}
        onSaved={saved}
        onClose={close}
        onReload={reload}
      />,
    ),
  );
}
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(readBuyerRequirements).mockResolvedValue(requirements);
  vi.mocked(reviewBuyerRequirements).mockResolvedValue({
    ...value,
    revision: 5,
    can_undo: true,
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.resetAllMocks();
});

it("shows saved evidence and current values, with nothing preselected and no values supplied in Apply", async () => {
  await render();
  expect(host.textContent).toContain(requirements.items[0].evidence[0].quote);
  expect(host.textContent).toContain("Saved: ₹1 crore");
  expect(host.textContent).toContain("From call: ₹80 lakh");
  expect(button("Apply selected").disabled).toBe(true);
  expect(reviewBuyerRequirements).not.toHaveBeenCalled();
  await act(async () =>
    host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
  );
  await act(async () => button("Apply selected").click());
  expect(reviewBuyerRequirements).toHaveBeenCalledWith(
    value,
    { "fictional-object": "f".repeat(64) },
    expect.any(String),
  );
  expect(saved).toHaveBeenCalledWith(
    expect.objectContaining({ revision: 5, can_undo: true }),
  );
  expect(close).toHaveBeenCalledTimes(1);
});

it("retains selection and exact retry id after a lost acknowledgement", async () => {
  vi.mocked(reviewBuyerRequirements).mockRejectedValueOnce(
    new Error("Try the same review again."),
  );
  await render();
  await act(async () => host.querySelector<HTMLInputElement>("input")!.click());
  await act(async () => button("Apply selected").click());
  expect(host.querySelector<HTMLInputElement>("input")!.checked).toBe(true);
  expect(host.textContent).toContain("Try the same review again.");
  await act(async () => button("Apply selected").click());
  expect(vi.mocked(reviewBuyerRequirements).mock.calls[0]).toEqual(
    vi.mocked(reviewBuyerRequirements).mock.calls[1],
  );
});

it("keeps a conflicted review open and asks to reload before applying", async () => {
  vi.mocked(reviewBuyerRequirements).mockRejectedValue(
    new LeadsError("This call changed.", 409),
  );
  await render();
  await act(async () => host.querySelector<HTMLInputElement>("input")!.click());
  await act(async () => button("Apply selected").click());
  expect(close).not.toHaveBeenCalled();
  expect(button("Apply selected").disabled).toBe(true);
  await act(async () => button("Close review and reload").click());
  expect(reload).toHaveBeenCalledTimes(1);
});

it("recovers a failed read and renders an honest empty state", async () => {
  vi.mocked(readBuyerRequirements).mockRejectedValueOnce(
    new Error("Saved call read failed."),
  );
  await render();
  expect(host.textContent).toContain("Saved call read failed.");
  vi.mocked(readBuyerRequirements).mockResolvedValue({
    ...requirements,
    items: [],
  });
  await act(async () => button("Try again").click());
  expect(host.textContent).toContain(
    "No saved call requirements to review yet",
  );
  expect(button("Apply selected").disabled).toBe(true);
});

it("refuses a preview from a different lead revision", async () => {
  vi.mocked(readBuyerRequirements).mockResolvedValue({
    ...requirements,
    revision: 5,
  });
  await render();
  expect(host.textContent).toContain("This lead changed");
  expect(host.querySelector("input")).toBeNull();
  expect(button("Apply selected").disabled).toBe(true);
});
