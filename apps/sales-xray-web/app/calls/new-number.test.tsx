// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const push = vi.fn();
vi.mock("../shell/app-router", () => ({ useAppRouter: () => ({ push }) }));
/** The code asked for that is not the Calls page's own. */
const asked = vi.hoisted(() => [] as string[]);
vi.mock("../leads/capture-dialogs", () => {
  asked.push("Add lead");
  return {
    AddLeadDialog: (props: {
      initial: { phone: string };
      onAdded: (leadId: string) => void;
    }) => (
      <button type="button" onClick={() => props.onAdded("lead-1")}>
        {`Add ${props.initial.phone}`}
      </button>
    ),
  };
});
const NUMBER = "+910000000012";
vi.mock("../leads/native-phone", async (original) => ({
  ...(await original<typeof import("../leads/native-phone")>()),
  inPhoneApp: () => true,
  unknownCalls: async () => [
    { number: NUMBER, direction: "missed", seconds: 0, lastMs: 0, count: 1 },
  ],
  forgetUnknown: async () => [],
}));
vi.mock("../leads/phone-log-card", () => ({ PhoneLogCard: () => null }));
vi.mock("../leads/recorded-calls", () => ({ RecordedCallsCard: () => null }));
vi.mock("./old-calls/old-calls-card", () => ({ OldCallsCard: () => null }));

import { takeHandedLead } from "../leads/lead-handoff";
import { PhoneCalls } from "./phone-calls";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ items: [], next_before: null, counts: {} }),
    ),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("asks for the Add lead form only when a new number is saved, and opens it on that number", async () => {
  await act(async () => root.render(<PhoneCalls />));
  const press = (words: string) =>
    act(async () =>
      Array.from(host.querySelectorAll("button"))
        .find((button) => button.textContent === words)!
        .click(),
    );
  await vi.waitFor(() => expect(host.textContent).toContain("Save as a lead?"));
  expect(asked).toEqual([]);

  await press("Save");
  await act(async () => {
    await vi.waitFor(() => expect(host.textContent).toContain(`Add ${NUMBER}`));
  });
  expect(asked).toEqual(["Add lead"]);

  await press(`Add ${NUMBER}`);
  expect(host.textContent).not.toContain(`Add ${NUMBER}`);
  expect(takeHandedLead()?.leadId).toBe("lead-1");
  expect(push).toHaveBeenCalledWith("/leads");
});
