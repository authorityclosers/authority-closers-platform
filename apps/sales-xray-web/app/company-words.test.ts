import { afterEach, expect, it, vi } from "vitest";

import { companyWords } from "./company-words";

const company = (on: boolean) =>
  vi
    .spyOn(window.navigator, "userAgent", "get")
    .mockReturnValue(
      on ? "Android SalesXrayApp/1.0.219 SalesXrayCompany/1" : "Browser",
    );
afterEach(() => vi.restoreAllMocks());

const answer = {
  lead: { stage: "not_connected", stage_label: "Not connected" },
  events: [{ reason_label: "Did not pick", note: "Not connected" }],
  calls: [{ stage: "Not connected" }],
  stages: [{ key: "x", label: "Meeting booked" }],
};

it("has one name for a call nobody answered, and leaves the seller's words", () => {
  company(true);
  expect(companyWords(answer)).toEqual({
    lead: { stage: "not_connected", stage_label: "No answer" },
    events: [{ reason_label: "No answer", note: "Not connected" }],
    calls: [{ stage: "No answer" }],
    stages: [{ key: "x", label: "Meeting booked" }],
  });
});
it("changes nothing on the website", () => {
  company(false);
  expect(companyWords(answer)).toBe(answer);
});
